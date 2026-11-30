/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// GSP common-suite drivers for the bake-off benchmark (the bake-off scenario contract) plus the
// gsp_only app_session_cycle. The drivers run inside the bench app's own GSP
// session (the framework-mandated shell is stopped by the app start; it
// relaunches only in app_session_cycle where that is the measured event), and
// every latency endpoint is the shared flush-layer wrap
// (perf_frame_wrap_gsp.cpp) with the same shape as the LVGL drivers:
// frame_latency_arm() -> action -> frame_latency_collect_ms(), -1 on timeout
// with a logged miss count; submit_ms is the synchronous call's wall time;
// fps and flush_rate are window deltas of the wrap counters; warmup
// iterations never emit samples.
//
// Scene and object keys come from the generated bundle header
// (perf_eval_settings_gsp.h, SYMBOL perf_eval_settings). push_load and
// push_ladder push three text components of the settings_wifi scene per tick
// (the kPushKeys array below); mixed_load pushes ONE component per tick — the
// ACTIVE scene's header title (kSceneTitleKeys) — so every push lands on the
// single mounted title of the active scene.
//
// The scenario begin/end markers are direct stdout writes, not ESP_LOG: the
// LVGL flow presses the log to WARN before its drivers run and the completed
// marker already uses the direct-write channel, so the marker contract is
// kept backend-independent and immune to log-level policy. The host log
// assertions grep the marker text, not the log-level prefix.
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "esp_gsp_debug.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "brookesia/gui_gsp/app_host.hpp"
#include "brookesia/system_core.hpp"

#define GSP_BUNDLE_ENABLE_RAW_IDS 1
#include "perf_eval_settings_gsp.h"

#include "perf_bench.hpp"
#include "perf_common.hpp"
#include "perf_eval_app.hpp"
#include "perf_frame_latency.hpp"
#include "perf_frame_wrap_gsp.hpp"
#include "perf_push_cadence.hpp"
#include "perf_gsp_surface.hpp"

using esp_brookesia::system::core::AppId;
using esp_brookesia::system::core::System;
using Emitter = brookesia::perf_eval::bench::Emitter;
using MetricSet = brookesia::perf_eval::bench::MetricSet;

namespace brookesia::perf_eval {
namespace {

const char *TAG = "PerfEval";

// Latency-poll timeout for the GSP endpoint. The LVGL drivers derive theirs
// from LV_DEF_REFR_PERIOD; the GSP command queue has no declared period, so a
// fixed ceiling that clears any realistic scene commit (observed far under
// 200 ms in the smoke runs) marks the miss instead.
constexpr int64_t kLatencyTimeoutMs = 500;

// Tag base for pushed text so repeated runs never write equal strings (a
// set_text whose payload never changes draws no new frame).
constexpr uint32_t kPushTagBase = 800000;

// The settings scene walk: every scene the bundle carries, in bundle order
// (the wifi_connect scene included — the walk needs 9 scenes so the 7-lap
// sweep reaches the contract's 60 switches).
constexpr uint16_t kGspScenes[] = {
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_MY_DEVICE,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_DISPLAY,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI_CONNECT,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_SOUND,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_LANGUAGE,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_THEME,
    GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_TIME_ZONE,
};
constexpr uint32_t kGspSceneCount = sizeof(kGspScenes) / sizeof(kGspScenes[0]);

int64_t now_ms()
{
    return esp_timer_get_time() / 1000;
}

// Polls the shared wrap endpoint armed by the caller.
double poll_latency_ms(uint32_t &misses)
{
    const int64_t deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
    while (esp_timer_get_time() < deadline) {
        const double ms = frame_latency_collect_ms();
        if (ms >= 0.0) {
            return ms;
        }
        vTaskDelay(pdMS_TO_TICKS(2));
    }
    frame_latency_cancel();
    ++misses;
    return -1.0;
}

struct FrameWindow {
    uint64_t frames;
    uint64_t flushes;
    uint64_t flushes_attempted;
};

// One push window's accounting (the GSP twin of the LVGL driver's
// PushWindow): ticks are the enqueue rounds made (the submit-time average
// divides by them), attempted counts the component updates those rounds
// tried to write (ticks x components_per_tick) and accepted counts the ones
// whose set_text returned success. The update-rate metrics are computed from
// accepted so a rejected set_text never inflates the throughput.
struct GspPushWindow {
    uint32_t ticks;
    uint32_t attempted;
    uint32_t accepted;
};

FrameWindow frame_window()
{
    // One completion snapshot. Subtracting attempted and accepted from two
    // getter calls could still land between the two numbers of one return.
    const auto sample = perf_gsp_flush_sample();
    return {sample.frames, sample.accepted, sample.attempted};
}

// The running bench app's GSP probe (event stamps written by on_action).
esp_brookesia::perf_eval::PerfEvalApp::GspEventProbe *bench_probe = nullptr;

// The legacy flow leaves its stopped bench-app record behind; clear any
// previous record before installing a fresh instance.
void uninstall_existing_bench(System &sys)
{
    for (const auto &app : sys.list_apps()) {
        if (app.manifest.id == "perf_eval_bench") {
            (void)sys.uninstall_app(app.app_id);
        }
    }
}

// Installs and starts the GSP bench app (stopping the framework shell as a
// side effect, the framework-mandated session swap) and registers the event
// probe. INVALID on failure.
AppId start_bench_app(System &sys)
{
    uninstall_existing_bench(sys);
    auto app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
    auto installed = sys.install_app(app);
    if (!installed) {
        ESP_LOGE(TAG, "bench app install failed: %s", installed.error().c_str());
        return esp_brookesia::system::core::INVALID_APP_ID;
    }
    auto started = sys.start_app(installed.value());
    if (!started) {
        ESP_LOGE(TAG, "bench app start failed: %s", started.error().c_str());
        (void)sys.uninstall_app(installed.value());
        return esp_brookesia::system::core::INVALID_APP_ID;
    }
    bench_probe = &app->gsp_probe();
    // Let the first scene commit land before any driver starts measuring.
    vTaskDelay(pdMS_TO_TICKS(1200));
    return installed.value();
}

void stop_bench_app(System &sys, AppId app_id)
{
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    (void)sys.stop_app(app_id);
    (void)sys.uninstall_app(app_id);
    bench_probe = nullptr;
}

// Drives the set_text pushes of one window at the given rate, accumulating
// the enqueue wall time and the accepted/attempted accounting. Returns the
// push accounting: ticks are the enqueue rounds made, attempted the component
// updates those rounds tried, accepted the component updates whose set_text
// returned success. Each push tick writes exactly components_per_tick
// components read from keys[0..components_per_tick - 1]: batch mode writes
// them in one pass, single mode writes each component as its own esp_gsp call
// (the same contrast the LVGL ladder makes). The caller owns the count:
// push_load/push_ladder pass the full three-key kPushKeys array (the
// kPushBatch default), mixed_load passes 1 because the active scene's title
// is its only mounted push component — passing a larger count there would
// read keys past the caller's one-element array.
// One push tick. Returns how many component updates the surface accepted.
// set_text failures are surfaced once: a persistently failing key would
// otherwise spam the log at the push rate (the accepted/attempted split
// still shows the effect in every window).
uint32_t gsp_push_tick(PerfEvalGspSurface &surface, const gsp_component_key_t *keys,
                       bool single_mode, uint32_t &push_tag, uint32_t components_per_tick,
                       double &submit_sum_us)
{
    static bool set_text_failure_logged = false;
    auto push_text = [&](gsp_component_key_t key, const char *text) -> bool {
        auto pushed = surface.set_text(key, text);
        if (pushed.has_value())
        {
            return true;
        }
        if (!set_text_failure_logged)
        {
            set_text_failure_logged = true;
            ESP_LOGW(TAG, "push set_text failed on key %lu: %s (further failures not logged)",
                     static_cast<unsigned long>(key), pushed.error().c_str());
        }
        return false;
    };
    uint32_t accepted = 0;
    const int64_t t0 = esp_timer_get_time();
    if (single_mode) {
        for (uint32_t b = 0; b < components_per_tick; ++b) {
            char text[24];
            snprintf(text, sizeof(text), "w%lu:%u", (unsigned long)push_tag, (unsigned)b);
            if (push_text(keys[b], text)) {
                ++accepted;
            }
            ++push_tag;
        }
    } else {
        for (uint32_t b = 0; b < components_per_tick; ++b) {
            char text[24];
            snprintf(text, sizeof(text), "w%lu:%u", (unsigned long)push_tag, (unsigned)b);
            if (push_text(keys[b], text)) {
                ++accepted;
            }
        }
        ++push_tag;
    }
    submit_sum_us += static_cast<double>(esp_timer_get_time() - t0);
    return accepted;
}

GspPushWindow gsp_push_window(PerfEvalGspSurface &surface, const gsp_component_key_t *keys,
                              uint32_t rate_hz, bool single_mode, uint32_t &push_tag,
                              int64_t window_us, double &submit_sum_us,
                              uint32_t components_per_tick = kPushBatch)
{
    const int64_t period_us = 1000000LL / rate_hz;
    const int64_t window_end = esp_timer_get_time() + window_us;
    int64_t deadline = esp_timer_get_time();
    // The 10 s ladder rounds are longer than the watchdog timeout: reset
    // inside the window roughly every second so only a genuine wedge (a
    // blocking set_text) can trip it.
    int64_t next_wdt_reset = esp_timer_get_time() + 1000000LL;
    uint32_t ticks = 0;
    uint32_t accepted = 0;
    submit_sum_us = 0.0;
    while (esp_timer_get_time() < window_end) {
        accepted += gsp_push_tick(surface, keys, single_mode, push_tag,
                                  components_per_tick, submit_sum_us);
        ++ticks;
        deadline += period_us;
        const int64_t now_us = esp_timer_get_time();
        if (esp_timer_get_time() >= next_wdt_reset) {
            esp_task_wdt_reset();
            next_wdt_reset = esp_timer_get_time() + 1000000LL;
        }
        if (deadline > now_us) {
            vTaskDelay(pdMS_TO_TICKS((deadline - now_us) / 1000));
        } else {
            deadline = now_us;
        }
    }
    esp_task_wdt_reset();
    return {ticks, ticks * components_per_tick, accepted};
}


// One full tap with the wifi_probe.ipp sequence: press, hold ~80 ms, release,
// then wait for the framework CALL event. The dispatch metric runs from the
// RELEASE inject to the CALL event: the 80 ms press-hold dwell is harness
// gesture shape, not framework latency, so it is excluded (the smoke capture
// showed event_dispatch_ms ~= 82.5 ms while the dwell-free feedback_delay_ms
// endpoint read ~3.8 ms in the same samples). Returns the release->event
// elapsed milliseconds, or -1.0 (counted) when no event arrived.
double gsp_tap_dispatch(esp_gsp_handle_t handle, int16_t x, int16_t y, uint32_t &misses)
{
    if (bench_probe == nullptr || handle == nullptr) {
        return -1.0;
    }
    bench_probe->last_action_us.store(0, std::memory_order_relaxed);
    if (esp_gsp_inject_touch(handle, x, y, true) != ESP_GSP_OK) {
        ++misses;
        return -1.0;
    }
    vTaskDelay(pdMS_TO_TICKS(80));
    const int64_t release_t0 = esp_timer_get_time();
    if (esp_gsp_inject_touch(handle, x, y, false) != ESP_GSP_OK) {
        ++misses;
        return -1.0;
    }
    const int64_t deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
    while (esp_timer_get_time() < deadline &&
            bench_probe->last_action_us.load(std::memory_order_acquire) == 0) {
        vTaskDelay(pdMS_TO_TICKS(2));
    }
    const int64_t action = bench_probe->last_action_us.load(std::memory_order_relaxed);
    if (action == 0 || action <= release_t0) {
        // A stamp at or before the release inject means a press-dispatched
        // CALL or a stamp that raced the clear above: not a measured
        // dispatch, and recording it would archive a negative "valid" ms.
        ++misses;
        return -1.0;
    }
    return static_cast<double>(action - release_t0) / 1000.0;
}

// mixed_load's tap. The 80 ms hold and the CALL wait keep issuing pushes, and
// neither wait runs past the sample window. The release inject still happens
// if the window ended during the hold, so a press is not left down.
template <typename Pump>
double gsp_tap_dispatch_paced(esp_gsp_handle_t handle, int16_t x, int16_t y,
                              uint32_t &misses, PushCadence &cadence, Pump &&pump)
{
    if (bench_probe == nullptr || handle == nullptr) {
        return -1.0;
    }
    bench_probe->last_action_us.store(0, std::memory_order_relaxed);
    if (esp_gsp_inject_touch(handle, x, y, true) != ESP_GSP_OK) {
        ++misses;
        return -1.0;
    }
    const int64_t press_us = esp_timer_get_time();
    cadence.press_us = press_us;
    cadence_wait_until(cadence, press_us + 80 * 1000, pump);
    const int64_t release_t0 = esp_timer_get_time();
    if (esp_gsp_inject_touch(handle, x, y, false) != ESP_GSP_OK) {
        ++misses;
        return -1.0;
    }
    const int64_t deadline = release_t0 + kLatencyTimeoutMs * 1000;
    while (esp_timer_get_time() < deadline &&
            esp_timer_get_time() < cadence.window_end_us &&
            bench_probe->last_action_us.load(std::memory_order_acquire) == 0) {
        cadence_wait_until(cadence, esp_timer_get_time() + 2000, pump);
    }
    const int64_t action = bench_probe->last_action_us.load(std::memory_order_relaxed);
    if (action == 0 || action <= release_t0) {
        ++misses;
        return -1.0;
    }
    return static_cast<double>(action - release_t0) / 1000.0;
}

// First-frame wait that keeps the push cadence and stops at the sample
// window. A frame that lands after the window is a miss for this second.
template <typename Pump>
double poll_latency_paced(uint32_t &misses, PushCadence &cadence, Pump &&pump)
{
    const int64_t deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
    while (esp_timer_get_time() < deadline &&
            esp_timer_get_time() < cadence.window_end_us) {
        // The loop condition already observed now < window_end. A first frame
        // can still complete after that deadline before this read, so the
        // probe's completion time decides the window, not the earlier check.
        const double ms = frame_latency_collect_ms_before(cadence.window_end_us);
        if (ms >= 0.0) {
            cadence.first_frame_us = esp_timer_get_time();
            return ms;
        }
        cadence_wait_until(cadence, esp_timer_get_time() + 2000, pump);
    }
    frame_latency_cancel();
    ++misses;
    return -1.0;
}

// show_scene blocks in esp_gsp_goto_scene. Running it on this task lets the
// carrier keep the 20 ms push cadence, and the call stays a normal GSP
// setter (safe from any task) rather than a direct render from the carrier.
struct SceneJob {
    PerfEvalGspSurface *surface;
    uint16_t scene;
    uint32_t generation;
    std::atomic<uint32_t> state;
    bool ok;
    TaskHandle_t task;
};

void scene_job_worker(void *arg)
{
    auto *job = static_cast<SceneJob *>(arg);
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        const uint32_t state = job->state.load(std::memory_order_acquire);
        if (state == 4) {
            job->state.store(5, std::memory_order_release);
            vTaskDelete(nullptr);
        }
        if (state != 1 || job->surface == nullptr) {
            continue;
        }
        // Bind this request to the target scene immediately before the
        // switch. A flush of the old scene, including one that starts after
        // the carrier's request, keeps the previous generation.
        frame_latency_bind_target(job->generation, job->scene);
        job->ok = job->surface->show_scene(job->scene).has_value();
        job->state.store(2, std::memory_order_release);
    }
}

void scene_job_wait(SceneJob &job)
{
    if (job.task == nullptr) {
        return;
    }
    while (job.state.load(std::memory_order_acquire) == 1) {
        esp_task_wdt_reset();
        vTaskDelay(1);
    }
}

void scene_job_stop(SceneJob &job)
{
    if (job.task == nullptr) {
        return;
    }
    scene_job_wait(job);
    job.state.store(4, std::memory_order_release);
    xTaskNotifyGive(job.task);
    while (job.state.load(std::memory_order_acquire) != 5) {
        esp_task_wdt_reset();
        vTaskDelay(1);
    }
    job.task = nullptr;
}

} // namespace

// ---------------------------------------------------------------------------
// startup (contract: first_present_ms P95, submit_ms): 40 full app start
// cycles after 3 warmup cycles. The start call stops the framework shell,
// opens the app's own GSP session and loads the bundle's initial scene; the
// latency endpoint closes on the first px>0 write that paints it. The shell
// relaunch that the stop call triggers afterwards is framework behaviour and
// deliberately not part of the measured window (it is measured in
// app_session_cycle).
// ---------------------------------------------------------------------------
void run_gsp_startup(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioStartup); fflush(stdout);
    uint32_t misses = 0;
    int32_t sample = 0;
    for (uint32_t cycle = 0; cycle < kWarmupRounds + kStartupCycles; ++cycle) {
        const bool warmup = cycle < kWarmupRounds;
        uninstall_existing_bench(sys);
        auto app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
        auto installed = sys.install_app(app);
        if (!installed) {
            ESP_LOGE(TAG, "startup: install failed: %s", installed.error().c_str());
            if (!warmup) {
                ms.reset();
                ms.add(kMetricFirstPresentMs, -1.0);
                ms.add(kMetricSubmitMs, -1.0);
                em.sample(kScenarioStartup, sample++, ms);
            }
            continue;
        }
        bench_probe = &app->gsp_probe();
        // Endpoint hygiene: the previous cycle's stop triggers a shell
        // relaunch whose teardown write lands ~415 ms after the stop —
        // inside the old 400 ms settle, so the armed window's first flush
        // was that shell write instead of the bench app's own paint (the
        // first-flush attribution flip the v3 evidence exposed: normal
        // cycles reported ~15-23 ms where the bench's own paint is
        // ~510 ms). A 700 ms pre-arm settle lets the shell's paint land
        // BEFORE the arm, so the armed window's first flush is the bench
        // app's own first-scene paint. The settle is pre-submit hygiene,
        // not a measured window.
        vTaskDelay(pdMS_TO_TICKS(700));
        frame_latency_arm();
        const int64_t t0 = now_ms();
        auto started = sys.start_app(installed.value());
        const double submit_ms = static_cast<double>(now_ms() - t0);
        const double first_present = poll_latency_ms(misses);
        if (!warmup) {
            ms.reset();
            ms.add(kMetricFirstPresentMs, first_present);
            ms.add(kMetricSubmitMs, submit_ms);
            em.sample(kScenarioStartup, sample++, ms);
        }
        (void)sys.stop_app(installed.value());
        (void)sys.uninstall_app(installed.value());
        bench_probe = nullptr;
        esp_task_wdt_reset();
        // Settle: the framework relaunches the shell on stop; the next cycle's
        // start must find it idle, not mid-relaunch.
        vTaskDelay(pdMS_TO_TICKS(400));
    }
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioStartup, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// scene_cycle (contract: switch_ms P95, fps, submit_ms; record-only extra:
// scene_ack_ms): 60 goto_scene switches over the settings scenes with a 1 s
// settle per switch. switch_ms closes on the first paint of the new scene;
// scene_ack_ms is the framework's own SCENE_CHANGED event reaching on_action.
// ---------------------------------------------------------------------------
void run_gsp_scene_cycle(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioSceneCycle); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    uint32_t misses = 0;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        (void)surface.show_scene(kGspScenes[w % kGspSceneCount]);
        vTaskDelay(pdMS_TO_TICKS(kSceneCycleSettleMs));
    }
    int32_t sample = 0;
    for (uint32_t round = 0; round < kSceneCycleLaps + 1 && sample < kSceneCycleSwitches; ++round) {
        for (uint32_t i = 0; i < kGspSceneCount && sample < kSceneCycleSwitches; ++i) {
            const uint16_t scene = kGspScenes[i];
            if (bench_probe != nullptr) {
                bench_probe->last_scene_changed_us.store(0, std::memory_order_relaxed);
            }
            frame_latency_arm();
            const int64_t request_us = esp_timer_get_time();
            auto switched = surface.show_scene(scene);
            const double submit_ms = static_cast<double>(esp_timer_get_time() - request_us) / 1000.0;
            const double switch_ms = poll_latency_ms(misses);
            // scene_ack: the framework's SCENE_CHANGED event stamp since the
            // goto_scene request (0 before the stamp means the event has not
            // arrived; the window rides the 1 s settle below). The stamp
            // fires for scene CHANGES — it does not fire for a session's
            // initial scene load, which is why the startup driver does not
            // use it.
            double scene_ack_ms = -1.0;
            if (bench_probe != nullptr) {
                const int64_t ack_deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
                while (esp_timer_get_time() < ack_deadline &&
                        bench_probe->last_scene_changed_us.load(std::memory_order_acquire) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(2));
                }
                const int64_t ack = bench_probe->last_scene_changed_us.load(std::memory_order_relaxed);
                scene_ack_ms = ack != 0 ? static_cast<double>(ack - request_us) / 1000.0 : -1.0;
            }
            const FrameWindow w0 = frame_window();
            vTaskDelay(pdMS_TO_TICKS(kSceneCycleSettleMs));
            const FrameWindow w1 = frame_window();
            ms.reset();
            ms.add(kMetricSwitchMs, switched.has_value() ? switch_ms : -1.0);
            ms.add(kMetricFps, static_cast<double>(w1.frames - w0.frames));
            ms.add(kMetricSubmitMs, submit_ms);
            ms.add(kMetricSceneAckMs, scene_ack_ms);
            em.sample(kScenarioSceneCycle, sample, ms);
            ++sample;
            esp_task_wdt_reset();
        }
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (samples=%d misses=%u)\n", kScenarioSceneCycle, (int)sample, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// open_fixed (contract: open_ms P95, submit_ms): 40 samples, each the mean of
// 4 goto_scene repeats of the heaviest settings scene (wifi_connect, chosen
// after the generated header existed — the plan's component-count decision
// point), unloading back to home between repeats.
// ---------------------------------------------------------------------------
void run_gsp_open_fixed(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioOpenFixed); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    const uint16_t heavy_scene = GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI_CONNECT;
    uint32_t misses = 0;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        (void)surface.show_scene(heavy_scene);
        vTaskDelay(pdMS_TO_TICKS(150));
        (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    for (uint32_t i = 0; i < kOpenFixedSamples; ++i) {
        double lat_sum = 0.0;
        double submit_sum = 0.0;
        bool all_ok = true;
        for (uint32_t r = 0; r < kOpenFixedRepeats; ++r) {
            frame_latency_arm();
            const int64_t t0 = now_ms();
            auto opened = surface.show_scene(heavy_scene);
            submit_sum += static_cast<double>(now_ms() - t0);
            const double open_ms = poll_latency_ms(misses);
            (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
            vTaskDelay(pdMS_TO_TICKS(50));
            if (!opened.has_value() || open_ms < 0.0) {
                all_ok = false;
            }
            lat_sum += std::max(open_ms, 0.0);
        }
        ms.reset();
        esp_task_wdt_reset();
        ms.add(kMetricOpenMs, all_ok ? lat_sum / kOpenFixedRepeats : -1.0);
        ms.add(kMetricSubmitMs, submit_sum / kOpenFixedRepeats);
        em.sample(kScenarioOpenFixed, static_cast<int32_t>(i), ms);
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioOpenFixed, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// lifecycle_leak (contract: sram/psram free+leak+peak): 100 scene-level
// open/close cycles (home -> wifi -> home), heap sampled per cycle.
// sram/psram_peak_kb follow the LVGL driver's definition — heap total minus
// the leak window's minimum free (tracked at both the mounted-dwell and the
// per-cycle post-home samples) — so the two backends' peak cells share one
// definition. The screen-level vs scene-level difference is a declared
// measurement-note item in the report, not a deviation.
// ---------------------------------------------------------------------------
void run_gsp_lifecycle_leak(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioLifecycleLeak); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    const uint16_t scene = GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        (void)surface.show_scene(scene);
        vTaskDelay(pdMS_TO_TICKS(100));
        (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    const double sram_base =
        static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0;
    const double psram_base =
        static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)) / 1024.0;
    // Minimum free across the whole leak window: the mounted wifi scene is
    // where usage peaks, so the dwell sample is tracked too, not only the
    // per-cycle post-home sample. SIZE_MAX seeds the first comparison; a
    // PSRAM-less board reports free 0, which collapses its peak to 0.
    size_t sram_min_free = SIZE_MAX;
    size_t psram_min_free = SIZE_MAX;
    // One sample before the first switch: show_scene is async, so
    // unmount/mount churn around the first switch and tail allocations from
    // the previous stage otherwise go unobserved until the +100 ms dwell.
    const size_t sram_before = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    const size_t psram_before = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
    if (sram_before < sram_min_free) {
        sram_min_free = sram_before;
    }
    if (psram_before < psram_min_free) {
        psram_min_free = psram_before;
    }
    for (uint32_t i = 0; i < kLeakCycles; ++i) {
        (void)surface.show_scene(scene);
        vTaskDelay(pdMS_TO_TICKS(100));
        // Free sizes while the scene is mounted — the window's usage peak.
        const size_t sram_mounted = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
        const size_t psram_mounted = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
        if (sram_mounted < sram_min_free) {
            sram_min_free = sram_mounted;
        }
        if (psram_mounted < psram_min_free) {
            psram_min_free = psram_mounted;
        }
        (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
        vTaskDelay(pdMS_TO_TICKS(50));
        const size_t sram_free_raw = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
        const size_t psram_free_raw = heap_caps_get_free_size(MALLOC_CAP_SPIRAM);
        if (sram_free_raw < sram_min_free) {
            sram_min_free = sram_free_raw;
        }
        if (psram_free_raw < psram_min_free) {
            psram_min_free = psram_free_raw;
        }
        const double sram_free = static_cast<double>(sram_free_raw) / 1024.0;
        const double psram_free = static_cast<double>(psram_free_raw) / 1024.0;
        ms.reset();
        ms.add(kMetricSramFreeKb, sram_free);
        ms.add(kMetricPsramFreeKb, psram_free);
        ms.add(kMetricSramLeakKb, sram_base - sram_free);
        ms.add(kMetricPsramLeakKb, psram_base - psram_free);
        esp_task_wdt_reset();
        // Peak memory is the memory actually in use at the worst moment of the
        // leak window, not the smallest free figure that moment left behind:
        // total minus the window's min-free keeps the field name, the
        // lower_better direction and the absolute budget meaningful — the LVGL
        // lifecycle driver's rationale, so the same contract cell is defined
        // the same way on both backends.
        ms.add(kMetricSramPeakKb,
               static_cast<double>(heap_caps_get_total_size(MALLOC_CAP_INTERNAL)) / 1024.0 -
               static_cast<double>(sram_min_free) / 1024.0);
        ms.add(kMetricPsramPeakKb,
               static_cast<double>(heap_caps_get_total_size(MALLOC_CAP_SPIRAM)) / 1024.0 -
               static_cast<double>(psram_min_free) / 1024.0);
        em.sample(kScenarioLifecycleLeak, static_cast<int32_t>(i), ms);
        if (i % 25 == 0) {
            ESP_LOGI(TAG, "%s: cycle=%u sram_delta=%.1f kB", kScenarioLifecycleLeak, i,
                     sram_base - sram_free);
        }
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end\n", kScenarioLifecycleLeak); fflush(stdout);
}

// ---------------------------------------------------------------------------
// push_load (contract: submit_ms, updates_per_s, fps, flush_rate,
// sram_free_kb): 100 Hz batched pushes of 3 wifi-list text components for
// 210 s, one sample per second. The pushed keys are three text components of
// the settings_wifi scene picked from the generated header (the plan's
// component-key selection).
// ---------------------------------------------------------------------------
void run_gsp_push_load(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioPushLoad); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI);
    vTaskDelay(pdMS_TO_TICKS(500));
    // The pushed components: the wifi list's first three SSID caption slots
    // (text components of the settings_wifi scene, from the generated header —
    // the plan's component-key selection).
    static const gsp_component_key_t kPushKeys[kPushBatch] = {
        GSP_SETTINGS_WIFI_OBJ_KEY_WIFI_STATUS,
        GSP_SETTINGS_WIFI_OBJ_KEY_CONNECTION_STATUS,
        GSP_SETTINGS_WIFI_OBJ_KEY_PAGINATION,
    };
    uint32_t push_tag = kPushTagBase;
    double submit_sum_us = 0.0;
    // Warmup: three seconds of pushes that emit nothing.
    (void)gsp_push_window(surface, kPushKeys, kPushRateHz, false, push_tag, 3000000LL,
                          submit_sum_us);
    for (uint32_t second = 0; second < kPushSeconds; ++second) {
        const FrameWindow w0 = frame_window();
        const GspPushWindow window = gsp_push_window(surface, kPushKeys, kPushRateHz, false,
                                     push_tag, 1000000LL, submit_sum_us);
        const FrameWindow w1 = frame_window();
        ms.reset();
        ms.add(kMetricSubmitMs, window.ticks > 0 ? submit_sum_us / window.ticks / 1000.0 : -1.0);
        // Throughput counts only accepted set_text calls: an update the
        // surface rejected never reaches the render queue, so it must not
        // count as delivered work (the attempted rate rides along as a
        // record-only diagnostic so the gap stays visible).
        ms.add(kMetricUpdatesPerS, static_cast<double>(window.accepted));
        ms.add(kMetricUpdatesAttemptedPerS, static_cast<double>(window.attempted));
        ms.add(kMetricFps, static_cast<double>(w1.frames - w0.frames));
        ms.add(kMetricFlushRate, static_cast<double>(w1.flushes - w0.flushes));
        ms.add(kMetricFlushesAttemptedPerS,
               static_cast<double>(w1.flushes_attempted - w0.flushes_attempted));
        ms.add(kMetricSramFreeKb,
               static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0);
        em.sample(kScenarioPushLoad, static_cast<int32_t>(second), ms);
        if (second % 30 == 0) {
            ESP_LOGI(TAG, "%s: s=%u fps=%.1f", kScenarioPushLoad, second,
                     static_cast<double>(w1.frames - w0.frames));
        }
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end\n", kScenarioPushLoad); fflush(stdout);
}

// ---------------------------------------------------------------------------
// push_ladder (contract: fps, submit_ms, saturated_updates_per_s): stepped
// rates in batch and single mode, 4 rounds x 10 s per rung, then a 40-second
// confirmation phase at the highest held rate emitting the achieved
// throughput (identical shape to the LVGL ladder driver).
// ---------------------------------------------------------------------------
void run_gsp_push_ladder(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioPushLadder); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI);
    vTaskDelay(pdMS_TO_TICKS(500));
    // The pushed components: the wifi list's first three SSID caption slots
    // (text components of the settings_wifi scene, from the generated header —
    // the plan's component-key selection).
    static const gsp_component_key_t kPushKeys[kPushBatch] = {
        GSP_SETTINGS_WIFI_OBJ_KEY_WIFI_STATUS,
        GSP_SETTINGS_WIFI_OBJ_KEY_CONNECTION_STATUS,
        GSP_SETTINGS_WIFI_OBJ_KEY_PAGINATION,
    };
    uint32_t push_tag = kPushTagBase + 100000;
    int32_t saturated[2] = {-1, -1};
    int32_t sample = 0;
    double submit_sum_us = 0.0;
    // Warmup: one batch round at the entry rate.
    (void)gsp_push_window(surface, kPushKeys, kLadderRates[0], false, push_tag,
                          kLadderRoundSeconds * 1000000LL, submit_sum_us);
    for (uint32_t mode = 0; mode < 2; ++mode) {
        const char *mode_name = (mode == 0) ? "batch" : "single";
        for (uint32_t r = 0; r < kLadderRatesCount; ++r) {
            const uint32_t rate = kLadderRates[r];
            bool rung_ok = true;
            ESP_LOGI(TAG, "%s: mode=%s rate=%u", kScenarioPushLadder, mode_name, rate);
            for (uint32_t round = 0; round < kLadderRounds; ++round) {
                const FrameWindow w0 = frame_window();
                const GspPushWindow window = gsp_push_window(surface, kPushKeys, rate, mode == 1,
                                             push_tag,
                                             kLadderRoundSeconds * 1000000LL,
                                             submit_sum_us);
                const FrameWindow w1 = frame_window();
                const double fps = static_cast<double>(w1.frames - w0.frames) / kLadderRoundSeconds;
                ms.reset();
                ms.add(kMetricFps, fps);
                ms.add(kMetricSubmitMs,
                       window.ticks > 0 ? submit_sum_us / window.ticks / 1000.0 : -1.0);
                em.sample(kScenarioPushLadder, sample++, ms);
                if (fps < 40.0) {
                    rung_ok = false;
                }
            }
            if (rung_ok) {
                saturated[mode] = static_cast<int32_t>(rate);
            } else {
                break;
            }
        }
    }
    // Confirmation phase at the highest held rate: 40 one-second windows of
    // achieved throughput (identical shape to the LVGL ladder driver). The
    // confirm mode must be a mode that actually PASSED: batch when batch held
    // the winning rung, single when only single held it. When no mode held
    // any rung the ladder is fully retracted: the confirm pass still runs
    // (batch, entry rate) so the log keeps the measured fallback throughput
    // as a diagnostic, but saturated_valid (emitted beside every
    // saturated_updates_per_s sample) is then 0.0 and the cross comparison
    // must not treat the value as a saturated-throughput cell (the
    // push_ladder contract in perf_suite.hpp defines this case).
    const bool ladder_valid = saturated[0] >= 0 || saturated[1] >= 0;
    const bool confirm_single_mode = saturated[1] > saturated[0];
    int32_t held = std::max(saturated[0], saturated[1]);
    if (held < 0) {
        held = static_cast<int32_t>(kLadderRates[0]);
    }
    ESP_LOGI(TAG, "%s: saturated batch=%d single=%d; confirming at %d upd/s mode=%s valid=%d",
             kScenarioPushLadder, saturated[0], saturated[1], held,
             confirm_single_mode ? "single" : "batch", ladder_valid ? 1 : 0);
    for (uint32_t second = 0; second < kLadderRounds * 10; ++second) {
        const FrameWindow w0 = frame_window();
        const GspPushWindow window = gsp_push_window(surface, kPushKeys,
                                     static_cast<uint32_t>(held),
                                     confirm_single_mode, push_tag, 1000000LL,
                                     submit_sum_us);
        const FrameWindow w1 = frame_window();
        ms.reset();
        ms.add(kMetricSaturatedValid, ladder_valid ? 1.0 : 0.0);
        // Saturated throughput counts only the set_text calls the surface
        // accepted, the same rule as push_load's updates_per_s.
        ms.add(kMetricSaturatedUpdatesPerS, static_cast<double>(window.accepted));
        ms.add(kMetricFps, static_cast<double>(w1.frames - w0.frames));
        ms.add(kMetricSubmitMs, window.ticks > 0 ? submit_sum_us / window.ticks / 1000.0 : -1.0);
        em.sample(kScenarioPushLadder, sample++, ms);
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (samples=%d)\n", kScenarioPushLadder, (int)sample); fflush(stdout);
}

// ---------------------------------------------------------------------------
// mixed_load (contract: fps, submit_ms, event_dispatch_ms, switch_ms): 50 Hz
// push plus one scene switch every 2 s for 210 s, no animations. Each sample
// is one fixed second of the monotonic clock. The tap (including its 80 ms
// hold) and the screen switch happen inside that second, and the 20 ms push
// cadence keeps running through both, so the measured fps and the gesture
// share the contention interval. The action log line records the window's
// wall time and the push offsets between the press and the first frame.
// Input dispatch latency: esp_gsp_inject_touch on the ACTIVE scene's actionable
// header control (home: header_exit; every other scene: header_back — the
// kTapPoints table, keyed per board from the generated scene corpora), with
// the dispatch endpoint running
// from the release inject to the framework's CALL event stamp in on_action —
// the 80 ms press-hold dwell is harness gesture shape, not framework latency.
// The smoke phase verifies the tap lands. There is no runtime fallback: the
// tap table is static, and a full-miss run is the signal to retarget the
// table (a manual, rebuild-included procedure) - the firmware never switches
// the target control itself.
// Record-only extras on the action seconds: tap_px_delta / tap_flush_delta
// (wrap-counter deltas over the press-inject-to-CALL window) and
// tap_render_busy_ms (the esp_gsp_render_stats busy delta over the window).
// ---------------------------------------------------------------------------
void run_gsp_mixed_load(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioMixedLoad); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
    vTaskDelay(pdMS_TO_TICKS(500));
    // Push target: the ACTIVE scene's header title, one component per tick
    // (both push windows below pass components_per_tick=1 — pushing the
    // 3-key batch here would read two keys past the single title element the
    // window actually owns). Every settings scene carries one header title
    // (the generated header exposes all nine keys), so every push lands on
    // the mounted, visible title of the active scene and flushes. This is
    // NOT the same stimulus as the LVGL mixed_load: the LVGL driver pushes
    // /debug binding paths (three per tick, one batched call) that are
    // mounted only for ~2 s of each 8 s screen walk (that stimulus
    // difference is what makes the LVGL fps bimodal), so the two sides'
    // push-to-flush duty cycles differ by construction — a declared
    // measurement-note item for the report's fairness/measurement-note table.
    static const gsp_component_key_t kSceneTitleKeys[kGspSceneCount] = {
        GSP_SETTINGS_HOME_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_MY_DEVICE_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_DISPLAY_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_WIFI_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_WIFI_CONNECT_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_SOUND_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_LANGUAGE_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_THEME_OBJ_KEY_HEADER_TITLE,
        GSP_SETTINGS_TIME_ZONE_OBJ_KEY_HEADER_TITLE,
    };
    esp_gsp_handle_t handle = nullptr;
    if (auto *host = esp_brookesia::gui::gsp::AppHost::current(); host != nullptr) {
        handle = host->handle();
    }
    // Touch targets: every settings scene carries an actionable header button
    // inside the full-width header bar, and the tap points are keyed per
    // board from the generated scene corpora (app/brookesia_app_settings/
    // gsp/, verified against the *_<display-width>.json of the target board):
    // the P4 Golden Case boards (1024x600 corpus) put home's header_exit at
    // 860,13 140x48 (center 930,37) and the other eight scenes' header_back
    // at 16,9 88x56 (center 60,37); the S31 Korvo1 board (800x480 corpus)
    // puts header_exit at 672,10 109x38 (center 726,29 — the P4 point is off
    // the 800-wide panel) and header_back at 12,7 69x45, whose rect contains
    // the shared (60,37) point (the control's own center is 46,29). So the
    // tap lands on the ACTIVE scene whatever the switch cycle selected (no
    // runtime fallback - a full-miss run means retargeting the static table
    // manually; see the header note).
    struct SceneTapPoint {
        int16_t x;
        int16_t y;
    };
#if CONFIG_ESP_BOARD_ESP32_S31_KORVO1
    static constexpr SceneTapPoint kTapPoints[kGspSceneCount] = {
        {726, 29},  // home: header_exit (800x480 corpus center)
        {60, 37},   // my_device: header_back (inside its 12,7 69x45 rect)
        {60, 37},   // display
        {60, 37},   // wifi
        {60, 37},   // wifi_connect
        {60, 37},   // sound
        {60, 37},   // language
        {60, 37},   // theme
        {60, 37},   // time_zone
    };
#else
    static constexpr SceneTapPoint kTapPoints[kGspSceneCount] = {
        {930, 37},  // home: header_exit (1024x600 corpus center)
        {60, 37},   // my_device: header_back (16,9 88x56 center)
        {60, 37},   // display
        {60, 37},   // wifi
        {60, 37},   // wifi_connect
        {60, 37},   // sound
        {60, 37},   // language
        {60, 37},   // theme
        {60, 37},   // time_zone
    };
#endif
    uint32_t push_tag = kPushTagBase + 500000;
    uint32_t dispatch_misses = 0;
    uint32_t switch_misses = 0;
    uint32_t switch_idx = 0;
    double submit_sum_us = 0.0;
    // Warmup: three seconds of one-title pushes (home is the active scene
    // here, so kSceneTitleKeys[0] is its single mounted component) plus one
    // tap and one switch.
    (void)gsp_push_window(surface, &kSceneTitleKeys[0], kMixedPushHz, true,
                          push_tag, 3000000LL, submit_sum_us, 1);
    if (bench_probe != nullptr && handle != nullptr) {
        (void)gsp_tap_dispatch(handle, kTapPoints[0].x, kTapPoints[0].y, dispatch_misses);
        vTaskDelay(pdMS_TO_TICKS(100));
    }
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI);
    vTaskDelay(pdMS_TO_TICKS(300));
    // Pushes before the first measured switch target the wifi scene the
    // warmup just mounted. Each switch below moves the index onto the scene
    // just requested, including during the first-frame wait.
    uint32_t active_index = 0;
    for (uint32_t i = 0; i < kGspSceneCount; ++i) {
        if (kGspScenes[i] == GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_WIFI) {
            active_index = i;
            break;
        }
    }
    const int64_t origin_us = esp_timer_get_time();
    const int64_t push_period_us = 1000000LL / kMixedPushHz;
    SceneJob scene_job {};
    scene_job.surface = &surface;
    scene_job.state.store(0, std::memory_order_relaxed);
    if (xTaskCreate(scene_job_worker, "perf_scene", 8192, &scene_job, 4,
                    &scene_job.task) != pdPASS) {
        scene_job.task = nullptr;
        ESP_LOGE(TAG, "mixed_load: scene task was not created; switches run inline");
    }

    for (uint32_t second = 0; second < kMixedSeconds; ++second) {
        const int64_t window_start = origin_us + static_cast<int64_t>(second) * 1000000LL;
        const int64_t window_end = window_start + 1000000LL;
        while (esp_timer_get_time() + 1000 < window_start) {
            vTaskDelay(pdMS_TO_TICKS((window_start - esp_timer_get_time()) / 1000));
        }
        while (esp_timer_get_time() < window_start) {
            vTaskDelay(1);
        }
        PushCadence cadence {};
        cadence_open(cadence, window_start, window_end, push_period_us);
        uint32_t ticks = 0;
        submit_sum_us = 0.0;
        // One component per tick: the scene that is active at the moment of
        // the push. The key is read live so a switch mid-window retargets
        // the rest of the second, and the 20 ms cadence does not stop while
        // the tap's 80 ms hold or the first-frame wait is in progress.
        auto push_once = [&]() {
            const gsp_component_key_t title_key = kSceneTitleKeys[active_index];
            (void)gsp_push_tick(surface, &title_key, true, push_tag, 1, submit_sum_us);
            ++ticks;
        };
        double dispatch_ms = -1.0;
        double switch_ms = -1.0;
        GspTapWindow tap_window {};
        const bool action_second = (second % kMixedSwitchEveryS == 0);
        // A request that finished after its own deadline is still that
        // request. Drop the worker back to idle without folding the late
        // result into this second, and without waiting.
        if (scene_job.task != nullptr &&
                scene_job.state.load(std::memory_order_acquire) == 2) {
            scene_job.state.store(0, std::memory_order_release);
        }
        if (action_second) {
            // Tap then switch inside this same second. The dispatch endpoint
            // is the framework CALL event, the switch endpoint the first paint.
            // At switch_idx 0 the active scene is the manually mounted wifi
            // scene, so the tap index does not name wifi's row for the first
            // taps (the index is exact from the second switch onward); every
            // non-home row is the same {60,37} back-target on both boards, so
            // the early taps still land.
            const SceneTapPoint &tap =
                kTapPoints[(switch_idx + kGspSceneCount - 1) % kGspSceneCount];
            perf_gsp_tap_window_open(handle);
            dispatch_ms = gsp_tap_dispatch_paced(handle, tap.x, tap.y, dispatch_misses,
                                                 cadence, push_once);
            tap_window = perf_gsp_tap_window_close(handle);
            // No worker, or the previous request still owns it. The sample
            // task does not run show_scene: that call blocks past the deadline
            // and the next window loses its push beats. This second is a miss.
            const bool worker_busy = scene_job.task != nullptr &&
                                     scene_job.state.load(std::memory_order_acquire) == 1;
            const bool post_switch = scene_job.task != nullptr && !worker_busy;
            if (!post_switch) {
                ++switch_misses;
            }
            static uint32_t switch_generation = 0;
            const uint16_t scene = kGspScenes[switch_idx % kGspSceneCount];
            bool switched_ok = false;
            if (post_switch) {
                // Start the clock on this task. The worker binds the generation
                // to the target scene immediately before show_scene, so a flush
                // of the old scene cannot close switch_ms. Pushes continue
                // through the wait.
                if (++switch_generation == 0) {
                    switch_generation = 1;
                }
                frame_latency_begin_request(switch_generation);
                active_index = switch_idx % kGspSceneCount;
                // Post the scene and keep pushing until the request finishes
                // or this second ends. The worker, not this loop, blocks in
                // show_scene.
                scene_job.generation = switch_generation;
                scene_job.scene = scene;
                scene_job.ok = false;
                scene_job.state.store(1, std::memory_order_release);
                xTaskNotifyGive(scene_job.task);
                cadence_overlap_request(cadence, [&] {
                    return scene_job.state.load(std::memory_order_acquire) == 2;
                }, push_once);
                ++switch_idx;
                if (esp_timer_get_time() < cadence.window_end_us) {
                    switch_ms = poll_latency_paced(switch_misses, cadence, push_once);
                } else {
                    // Pair the probe's completion time with this window. A
                    // first frame that landed after the deadline is a miss,
                    // even if this read happens to see it.
                    switch_ms = frame_latency_collect_ms_before(cadence.window_end_us);
                    if (switch_ms < 0.0) {
                        frame_latency_cancel();
                        ++switch_misses;
                    } else {
                        cadence.first_frame_us = esp_timer_get_time();
                    }
                }
            }
            // Harvest a finished request. State 1 is still that request:
            // waiting here would read this second's end frame count after
            // the deadline and open the next second late. The task itself
            // is reaped after the sample loop.
            uint32_t job_state = 0;
            if (scene_job.task != nullptr) {
                job_state = scene_job.state.load(std::memory_order_acquire);
            }
            const bool request_open = job_state == 1;
            if (take_finished_request(job_state)) {
                switched_ok = scene_job.ok;
                scene_job.state.store(0, std::memory_order_release);
            }
            if (!switched_ok && !request_open) {
                switch_ms = -1.0;
            }
        }
        cadence_wait_until(cadence, window_end, push_once);
        // Closing does not wait. A completion already in the ring is counted
        // by its timestamp. The sample is omitted when the writer still holds
        // the lock, a stamp is claimed but not inserted, or the ring has
        // lost part of this window. The next window's pushes stay on their clock.
        uint64_t closed_frames = 0;
        const bool fps_ok = perf_gsp_frames_between(window_start, window_end, &closed_frames);
        const int64_t window_us = esp_timer_get_time() - window_start;
        if (action_second) {
            log_mixed_action(second, window_us, cadence);
        }
        ms.reset();
        if (fps_ok) {
            ms.add(kMetricFps, static_cast<double>(closed_frames));
        }
        ms.add(kMetricSubmitMs, ticks > 0 ? submit_sum_us / ticks / 1000.0 : -1.0);
        if (action_second) {
            ms.add(kMetricEventDispatchMs, dispatch_ms);
            ms.add(kMetricSwitchMs, switch_ms);
            // Extras ride only a live session: without the handle no tap was
            // injected and the deltas would describe an empty interval.
            if (handle != nullptr) {
                ms.add(kMetricTapPxDelta, static_cast<double>(tap_window.px_delta));
                ms.add(kMetricTapFlushDelta, static_cast<double>(tap_window.flush_delta));
                ms.add(kMetricTapRenderBusyMs,
                       tap_window.render_busy_delta_us < 0
                       ? -1.0 : static_cast<double>(tap_window.render_busy_delta_us) / 1000.0);
            } else {
                ms.add(kMetricTapPxDelta, -1.0);
                ms.add(kMetricTapFlushDelta, -1.0);
                ms.add(kMetricTapRenderBusyMs, -1.0);
            }
        }
        ms.add(kMetricSramFreeKb,
               static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0);
        em.sample(kScenarioMixedLoad, static_cast<int32_t>(second), ms);
        esp_task_wdt_reset();
        if (second % 30 == 0 || !fps_ok) {
            if (fps_ok) {
                ESP_LOGI(TAG, "%s: s=%u fps=%.1f", kScenarioMixedLoad, second,
                         static_cast<double>(closed_frames));
            } else {
                ESP_LOGW(TAG, "%s: s=%u fps invalid (close not confirmed)", kScenarioMixedLoad, second);
            }
        }
    }
    scene_job_stop(scene_job);
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (dispatch_misses=%u switch_misses=%u)\n",
           kScenarioMixedLoad, (unsigned)dispatch_misses, (unsigned)switch_misses);
    fflush(stdout);
}

// ---------------------------------------------------------------------------
// feedback_delay (contract: feedback_delay_ms P95, event_dispatch_ms): 40
// synthetic taps on the home scene's header_exit button (the per-board
// kTapPoint — an actionable, always-visible header control, its geometry
// taken from the target board's generated scene corpus); the delay endpoint
// is the first px>0 write after the inject,
// the dispatch endpoint runs from the release inject to the framework's CALL
// event. Press and release per tap, same as the LVGL tap cycle.
// Record-only extras: tap_px_delta / tap_flush_delta (wrap-counter deltas
// over the arm-to-collect window) and tap_render_busy_ms (the
// esp_gsp_render_stats busy delta over the same window) — the P1 drift
// analysis's full-vs-partial press-frame readout.
// ---------------------------------------------------------------------------
void run_gsp_feedback_delay(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioFeedbackDelay); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
    vTaskDelay(pdMS_TO_TICKS(500));
    esp_gsp_handle_t handle = nullptr;
    if (auto *host = esp_brookesia::gui::gsp::AppHost::current(); host != nullptr) {
        handle = host->handle();
    }
    // Tap target: the home scene's header_exit (actionable, always visible;
    // the tap point is keyed per board from the generated scene corpora —
    // P4 1024x600: 860,13 140x48 -> center 930,37; S31 800x480: 672,10 109x38
    // -> center 726,29). 40 taps on one static scene — the capture plan's
    // retarget-fallback decision did not trigger.
#if CONFIG_ESP_BOARD_ESP32_S31_KORVO1
    constexpr int16_t kTapX = 726;
    constexpr int16_t kTapY = 29;
#else
    constexpr int16_t kTapX = 930;
    constexpr int16_t kTapY = 37;
#endif
    uint32_t misses = 0;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        if (handle != nullptr) {
            (void)gsp_tap_dispatch(handle, kTapX, kTapY, misses);
        }
    }
    for (uint32_t i = 0; i < kFeedbackTaps; ++i) {
        double feedback_ms = -1.0;
        double dispatch_ms = -1.0;
        if (handle != nullptr) {
            // Arm the flush endpoint before the press; the dispatch endpoint
            // rides the same tap through the helper (press -> 80 ms hold ->
            // release), measured from the release inject to the CALL event.
            // The tap window opens on the same arm and closes after both
            // endpoints: its deltas cover the tap's whole frame train (the
            // press frame, the release frame and any aux writes between the
            // injects — the P1 analysis's full-vs-partial press-frame
            // readout, with flush_delta decomposing the train).
            frame_latency_arm();
            perf_gsp_tap_window_open(handle);
            dispatch_ms = gsp_tap_dispatch(handle, kTapX, kTapY, misses);
            feedback_ms = poll_latency_ms(misses);
        }
        const GspTapWindow tap_window = perf_gsp_tap_window_close(handle);
        ms.reset();
        esp_task_wdt_reset();
        ms.add(kMetricFeedbackDelayMs, feedback_ms);
        ms.add(kMetricEventDispatchMs, dispatch_ms);
        // Extras ride only a live session: without the handle no tap was
        // injected and the deltas would describe an empty interval.
        if (handle != nullptr) {
            ms.add(kMetricTapPxDelta, static_cast<double>(tap_window.px_delta));
            ms.add(kMetricTapFlushDelta, static_cast<double>(tap_window.flush_delta));
            ms.add(kMetricTapRenderBusyMs,
                   tap_window.render_busy_delta_us < 0
                   ? -1.0 : static_cast<double>(tap_window.render_busy_delta_us) / 1000.0);
        } else {
            ms.add(kMetricTapPxDelta, -1.0);
            ms.add(kMetricTapFlushDelta, -1.0);
            ms.add(kMetricTapRenderBusyMs, -1.0);
        }
        em.sample(kScenarioFeedbackDelay, static_cast<int32_t>(i), ms);
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioFeedbackDelay, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// steady_state (contract: free/largest/frag for both heaps,
// stack_hwm_worker0_kb; record-only extras: stack_hwm_gsp_render_kb and the
// not-collected oom_events, a constant 0.0 with no backing counter): 300 s at
// 1 Hz on the parked home scene. Stack names come from the carrier's boot task
// inventory (esp_gsp is the GSP render task; worker0 resolves the service
// manager worker exactly like the legacy flow does).
// ---------------------------------------------------------------------------
void run_gsp_steady_state(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioSteadyState); fflush(stdout);
    const AppId app_id = start_bench_app(sys);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    PerfEvalGspSurface surface;
    surface.disable_swipe();
    (void)surface.show_scene(GSP_PERF_EVAL_SETTINGS_SCENE_SETTINGS_HOME);
    vTaskDelay(pdMS_TO_TICKS(500));
    const bool psram_ready = heap_caps_get_free_size(MALLOC_CAP_SPIRAM) > 0;
    TaskHandle_t render_task = xTaskGetHandle("esp_gsp");
    TaskHandle_t worker0_task = xTaskGetHandle("worker0");
    if (worker0_task == nullptr) {
        worker0_task = xTaskGetHandle(CONFIG_BROOKESIA_SERVICE_MANAGER_WORKER_NAME "0");
    }
    for (uint32_t i = 0; i < kSteadySeconds; ++i) {
        ms.reset();
        ms.add(kMetricSramFreeKb,
               static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0);
        ms.add(kMetricSramLargestKb,
               static_cast<double>(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL)) / 1024.0);
        if (psram_ready) {
            ms.add(kMetricPsramFreeKb,
                   static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)) / 1024.0);
            ms.add(kMetricPsramLargestKb,
                   static_cast<double>(heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM)) / 1024.0);
        }
        add_heap_shape_metrics(ms, MALLOC_CAP_INTERNAL, kSramShapeKeys);
        if (psram_ready) {
            add_heap_shape_metrics(ms, MALLOC_CAP_SPIRAM, kPsramShapeKeys);
        }
        if (render_task != nullptr) {
            ms.add(kMetricStackHwmGspRenderKb,
                   static_cast<double>(uxTaskGetStackHighWaterMark(render_task)) / 1024.0);
        }
        if (worker0_task != nullptr) {
            ms.add(kMetricStackHwmWorker0Kb,
                   static_cast<double>(uxTaskGetStackHighWaterMark(worker0_task)) / 1024.0);
        }
        // oom_events is omitted. IDF exposes no readable failed-allocation
        // count, and a constant 0.0 is indistinguishable from a real zero.
        // Coverage treats a missing sample as not collected.
        em.sample(kScenarioSteadyState, static_cast<int32_t>(i), ms);
        esp_task_wdt_reset();
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end\n", kScenarioSteadyState); fflush(stdout);
}

// ---------------------------------------------------------------------------
// app_session_cycle (gsp_only, record-only: sram/psram_leak_kb,
// shell_relaunch_ms, bundle_session_footprint_kb, gsp_session_stop_ms): 36
// full app start/stop cycles. The shell relaunch is measured from the wrap
// arm right after the stop and uninstall calls (a few ms past the stop call
// itself, so relaunch_ms reads slightly short of the stop-to-paint span —
// semantics kept as captured) to the shell's first paint (its own px>0 write
// after the app session closed); the bundle footprint is the PSRAM the
// session holds, taken as the stopped-state free minus the running-state
// free right after the first paint.
// ---------------------------------------------------------------------------
void run_gsp_app_session_cycle(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioAppSessionCycle); fflush(stdout);
    uint32_t misses = 0;
    for (uint32_t cycle = 0; cycle < kWarmupRounds + kAppSessionCycles; ++cycle) {
        const bool warmup = cycle < kWarmupRounds;
        uninstall_existing_bench(sys);
        const double sram_before =
            static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0;
        const double psram_before =
            static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)) / 1024.0;
        auto app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
        auto installed = sys.install_app(app);
        if (!installed) {
            ESP_LOGE(TAG, "app_session_cycle: install failed: %s", installed.error().c_str());
            continue;
        }
        bench_probe = &app->gsp_probe();
        auto started = sys.start_app(installed.value());
        if (!started) {
            ESP_LOGE(TAG, "app_session_cycle: start failed: %s", started.error().c_str());
            (void)sys.uninstall_app(installed.value());
            bench_probe = nullptr;
            continue;
        }
        vTaskDelay(pdMS_TO_TICKS(600));
        const double psram_running =
            static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)) / 1024.0;
        const double footprint = std::max(0.0, psram_before - psram_running);
        // Stop the session and measure both the stop call and the shell's
        // first paint after it (the framework relaunches the shell on stop).
        const int64_t stop_t0 = now_ms();
        auto stopped = sys.stop_app(installed.value());
        const double stop_ms = static_cast<double>(now_ms() - stop_t0);
        (void)sys.uninstall_app(installed.value());
        bench_probe = nullptr;
        // The shell paint closes the relaunch window. The wrap arm actually
        // runs HERE — after the stop and uninstall calls, not at the stop
        // call as an earlier comment claimed — so the stop/uninstall wall
        // time (a few ms) elapses before the armed window opens and
        // relaunch_ms reads slightly short of the true stop-to-shell-paint
        // span. Measurement semantics unchanged (the captured rehearsal
        // reports used exactly this arm point); only this comment was
        // corrected.
        frame_latency_arm();
        const double relaunch_ms = poll_latency_ms(misses);
        if (!warmup) {
            const double sram_after =
                static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0;
            const double psram_after =
                static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)) / 1024.0;
            ms.reset();
            ms.add(kMetricSramLeakKb, sram_before - sram_after);
            ms.add(kMetricPsramLeakKb, psram_before - psram_after);
            ms.add(kMetricShellRelaunchMs, relaunch_ms);
            ms.add(kMetricBundleSessionFootprintKb, footprint);
            ms.add(kMetricGspSessionStopMs, stopped.has_value() ? stop_ms : -1.0);
            em.sample(kScenarioAppSessionCycle, static_cast<int32_t>(cycle - kWarmupRounds), ms);
        }
        esp_task_wdt_reset();
        vTaskDelay(pdMS_TO_TICKS(300));
    }
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioAppSessionCycle, (unsigned)misses); fflush(stdout);
}

} // namespace brookesia::perf_eval
