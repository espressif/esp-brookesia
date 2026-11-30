/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// LVGL common-suite drivers for the bake-off benchmark (the bake-off scenario contract): the
// six common scenarios the legacy flow does not already cover. The legacy
// flow owns lifecycle_leak, feedback_delay and steady_state (same names and
// parameters, reused verbatim); these six run after the legacy steady_state
// block with logs pressed to WARN, each one self-contained so it depends on
// nothing from the flow's locals — own document instances, own bench-app
// sessions, own fixtures — and tears them down before returning.
//
// Measurement discipline (v1.8 section 1.2 + design note A): every latency
// goes through the shared flush-layer endpoint (perf_frame_latency.hpp) with
// a 2 x refresh period x 10 timeout recorded as -1 plus a logged miss count;
// submit_ms is the synchronous call's wall time; fps and flush_rate are
// window deltas of the probe counters; warmup iterations never emit samples.
//
// The scenario begin/end markers are direct stdout writes, not ESP_LOG: the
// flow presses the log to WARN before these drivers run, and the completed
// marker already uses the same direct-write channel precisely because ESP_LOG
// is not guaranteed there. The host log assertions grep the marker text, not
// the log-level prefix.
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_lv_adapter.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lvgl.h"

#include "brookesia/system_core.hpp"

#include "perf_bench.hpp"
#include "perf_common.hpp"
#include "perf_eval_app.hpp"
#include "perf_eval_res.hpp"
#include "perf_frame_latency.hpp"
#include "perf_push_cadence.hpp"
#include "perf_frame_probe.hpp"

using esp_brookesia::system::core::AppId;
using esp_brookesia::system::core::System;
using Emitter = brookesia::perf_eval::bench::Emitter;
using MetricSet = brookesia::perf_eval::bench::MetricSet;

namespace brookesia::perf_eval {
namespace {

const char *TAG = "PerfEval";

// Same corpus location the flow materialised at boot; the drivers only read
// the staged files and the embedded document bytes.
constexpr const char *kAppDir = "apps/brookesia.general.settings/res";
const std::string kResDir = std::string("/littlefs/perf_eval/") + kAppDir;

// Latency-poll timeout (frame-source task contract): 2 x declared refresh
// period x 10. A collect that runs past it is a miss (-1, counted, logged).
constexpr int64_t kLatencyTimeoutMs = 2 * static_cast<int64_t>(LV_DEF_REFR_PERIOD) * 10;

// Tag base for pushed binding values so repeated runs never compare equal
// strings (a binding push whose text never changes draws no new frame).
constexpr uint32_t kPushTagBase = 900000;

// mixed_load teardown adapter-lock retry bound. The scenario loops' 100 ms
// tick window can lose the race against an in-flight render frame (S31
// composite frames run ~310 ms), so the teardown retries once with the same
// 5 s bound the legacy flow's teardown paths use (kTeardownLockTimeoutMs in
// perf_eval_lvgl.cpp). A second timeout is logged at ERROR and the tap
// fixture is left allocated — deleting LVGL objects without the lock would
// race the adapter's indev/render task (esp_lv_adapter_lock must precede any
// LVGL object access), so a bounded, loudly logged leak is the safe fallback.
constexpr uint32_t kMixedTeardownLockTimeoutMs = 5000;

int64_t now_ms()
{
    return esp_timer_get_time() / 1000;
}

std::string fetch_root_json()
{
    const PerfEvalResEntry *root = perf_eval_res_find((std::string(kAppDir) + "/root.json").c_str());
    if (root == nullptr) {
        return {};
    }
    return std::string(reinterpret_cast<const char *>(root->data), perf_eval_res_size(root));
}

// Polls the shared latency endpoint armed by the caller. Returns the elapsed
// milliseconds, or -1.0 (and counts the miss) when the first px>0 flush has
// not landed within kLatencyTimeoutMs.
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
};

// One push window's accounting: ticks are the enqueue rounds made (the
// submit-time average divides by them), attempted counts the component
// updates those rounds tried to write (ticks x kPushBatch here) and accepted
// counts the ones the gui binding calls actually took (a failed call accepts
// nothing). The update-rate metrics are computed from accepted so a rejected
// update never inflates the throughput.
struct PushWindow {
    uint32_t ticks;
    uint32_t attempted;
    uint32_t accepted;
};

FrameWindow frame_window()
{
    return {frame_probe_frame_count(), frame_probe_flush_count()};
}

// The legacy flow leaves its stopped bench-app record behind (stop_app only
// unloads the document); installing another instance with the same manifest id
// would be rejected, so clear any previous record first.
void uninstall_existing_bench(System &sys)
{
    for (const auto &app : sys.list_apps()) {
        if (app.manifest.id == "perf_eval_bench") {
            (void)sys.uninstall_app(app.app_id);
        }
    }
}

// Installs, starts and drives the bench app to /debug, where the push paths
// live. Returns the app id, or INVALID after logging the failure.
AppId start_bench_app(System &sys, const std::string &doc_json)
{
    uninstall_existing_bench(sys);
    auto app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
    app->set_document(doc_json, kResDir);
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
    auto to_debug = sys.gui_trigger_screen_flow(installed.value(), "settings_content",
                    "settings.open.debug");
    if (!to_debug) {
        ESP_LOGE(TAG, "flow to /debug failed: %s", to_debug.error().c_str());
    }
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
}

void make_push_batch(std::vector<esp_brookesia::gui::BindingValueUpdate> &batch, uint32_t tag)
{
    batch.clear();
    const char *paths[3] = {
        "/debug/page/switch_caption",
        "/debug/page/memory_caption",
        "/debug/page/thread_caption"
    };
    for (int32_t b = 0; b < 3; ++b) {
        char text[24];
        snprintf(text, sizeof(text), "b%lu:%u", (unsigned long)tag, (unsigned)b);
        batch.push_back({paths[b], "labelProps.text", text});
    }
}

// Drives the pushes of one window at the given rate, accumulating the enqueue
// wall time and the accepted/attempted accounting. Single mode reports
// acceptance per component (one gui_set_binding_value call each); batch mode
// reports it per call - the API returns one status for the whole vector, so a
// successful batch call credits all kPushBatch updates and a failed one
// credits none (component-level acceptance is not distinguishable through
// the batch call). A first failure is logged once per run so a persistently
// failing binding cannot spam the log at the push rate; the accepted count
// still shows the effect in every window.
uint32_t lvgl_push_tick(System &sys, AppId app_id, bool single_mode, uint32_t &push_tag,
                        std::vector<esp_brookesia::gui::BindingValueUpdate> &batch,
                        double &submit_sum_us)
{
    static bool push_failure_logged = false;
    auto count_failure = [&]() {
        if (!push_failure_logged) {
            push_failure_logged = true;
            ESP_LOGW(TAG, "push binding update failed (further failures not logged)");
        }
    };
    make_push_batch(batch, push_tag++);
    uint32_t accepted = 0;
    const int64_t t0 = esp_timer_get_time();
    if (single_mode) {
        for (const auto &one : batch) {
            if (sys.gui_set_binding_value(app_id, one.absolute_path, one.key,
                                          one.value).has_value()) {
                ++accepted;
            } else {
                count_failure();
            }
        }
    } else if (sys.gui_set_binding_values(app_id, batch).has_value()) {
        accepted += kPushBatch;
    } else {
        count_failure();
    }
    submit_sum_us += static_cast<double>(esp_timer_get_time() - t0);
    return accepted;
}

PushWindow push_window(System &sys, AppId app_id, uint32_t rate_hz, bool single_mode,
                       uint32_t &push_tag, int64_t window_us,
                       std::vector<esp_brookesia::gui::BindingValueUpdate> &batch,
                       double &submit_sum_us)
{
    const int64_t period_us = 1000000LL / rate_hz;
    const int64_t window_end = esp_timer_get_time() + window_us;
    int64_t deadline = esp_timer_get_time();
    uint32_t ticks = 0;
    uint32_t accepted = 0;
    submit_sum_us = 0.0;
    while (esp_timer_get_time() < window_end) {
        accepted += lvgl_push_tick(sys, app_id, single_mode, push_tag, batch, submit_sum_us);
        ++ticks;
        deadline += period_us;
        const int64_t now_us = esp_timer_get_time();
        if (deadline > now_us) {
            vTaskDelay(pdMS_TO_TICKS((deadline - now_us) / 1000));
        } else {
            deadline = now_us;
        }
    }
    return {ticks, ticks * kPushBatch, accepted};
}

} // namespace

// ---------------------------------------------------------------------------
// startup (contract: first_present_ms P95, submit_ms): 40 full app start
// cycles after 3 warmup cycles. Each cycle installs and starts a fresh bench
// app — the start call parses the whole document and mounts the flow's
// initial screen — and the latency endpoint closes on the first px>0 flush
// that paints it. stop+uninstall restore the boot basis per cycle.
// ---------------------------------------------------------------------------
void run_lvgl_startup(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioStartup); fflush(stdout);
    // The legacy flow leaves its stopped bench-app record behind; without this
    // pre-clean every install in this driver is rejected and the scenario
    // degrades to 40 samples of -1 (the device smoke caught exactly that).
    uninstall_existing_bench(sys);
    const std::string doc = fetch_root_json();
    uint32_t misses = 0;
    int32_t sample = 0;
    for (uint32_t cycle = 0; cycle < kWarmupRounds + kStartupCycles; ++cycle) {
        const bool warmup = cycle < kWarmupRounds;
        auto app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
        app->set_document(doc, kResDir);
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
        vTaskDelay(pdMS_TO_TICKS(200));
    }
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioStartup, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// scene_cycle (contract: switch_ms P95, fps, submit_ms): 60 mount switches
// over 6 laps of the settings screens, unmounting each screen so every switch
// rebuilds it. The 1 s settle after each switch feeds the fps window; the
// switch's own paint is the latency endpoint instead.
// ---------------------------------------------------------------------------
void run_lvgl_scene_cycle(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioSceneCycle); fflush(stdout);
    const std::string doc = fetch_root_json();
    auto doc_id = sys.system_gui_load_json("/", doc, kResDir);
    if (!doc_id) {
        ESP_LOGE(TAG, "scene_cycle: doc load failed: %s", doc_id.error().c_str());
        return;
    }
    uint32_t misses = 0;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        (void)sys.system_gui_mount_screen(doc_id.value(), "/settings_home");
        vTaskDelay(pdMS_TO_TICKS(kSceneCycleSettleMs));
        (void)sys.system_gui_unmount_screen(doc_id.value(), "/settings_home");
    }
    int32_t sample = 0;
    for (uint32_t round = 0; round < kSceneCycleLaps && sample < kSceneCycleSwitches; ++round) {
        for (size_t i = 0; i < perf_eval_res_screen_count && sample < kSceneCycleSwitches; ++i) {
            const PerfEvalResScreen &sc = perf_eval_res_screens[i];
            if (std::strcmp(sc.dir, kAppDir) != 0) {
                continue;
            }
            const std::string screen_path = std::string("/") + sc.screen_id;
            frame_latency_arm();
            const int64_t t0 = now_ms();
            auto mounted = sys.system_gui_mount_screen(doc_id.value(), screen_path);
            const double submit_ms = static_cast<double>(now_ms() - t0);
            const double switch_ms = poll_latency_ms(misses);
            const FrameWindow w0 = frame_window();
            vTaskDelay(pdMS_TO_TICKS(kSceneCycleSettleMs));
            const FrameWindow w1 = frame_window();
            ms.reset();
            ms.add(kMetricSwitchMs, mounted.has_value() ? switch_ms : -1.0);
            ms.add(kMetricFps, static_cast<double>(w1.frames - w0.frames));
            ms.add(kMetricSubmitMs, submit_ms);
            em.sample(kScenarioSceneCycle, sample, ms);
            ++sample;
            (void)sys.system_gui_unmount_screen(doc_id.value(), screen_path);
            vTaskDelay(pdMS_TO_TICKS(50));
        }
    }
    // The document tree stays loaded until system_gui_unload (the Runtime
    // keeps it after the screens are unmounted - unmounting releases the
    // screen, not the document), so the driver must unload its document
    // before returning or the temp document outlives the scenario and skews
    // every later SRAM reading. The only earlier exit is the failed load
    // above, where no document exists to unload.
    if (!sys.system_gui_unload(doc_id.value())) {
        ESP_LOGE(TAG, "scene_cycle: document unload failed; the Runtime keeps the"
                 " loaded tree, so subsequent SRAM readings include the leaked"
                 " document");
    }
    printf("PerfEval: scenario %s end (samples=%d misses=%u)\n", kScenarioSceneCycle, (int)sample, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// open_fixed (contract: open_ms P95, submit_ms): 40 samples, each the mean of
// 4 mount/unmount repeats of the same heavy screen, so the distribution is
// homogeneous (the legacy mount_fixed_screen rationale).
// ---------------------------------------------------------------------------
void run_lvgl_open_fixed(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioOpenFixed); fflush(stdout);
    const std::string doc = fetch_root_json();
    auto doc_id = sys.system_gui_load_json("/", doc, kResDir);
    if (!doc_id) {
        ESP_LOGE(TAG, "open_fixed: doc load failed: %s", doc_id.error().c_str());
        return;
    }
    const std::string screen_path = "/debug";
    uint32_t misses = 0;
    for (uint32_t w = 0; w < kWarmupRounds; ++w) {
        (void)sys.system_gui_mount_screen(doc_id.value(), screen_path);
        vTaskDelay(pdMS_TO_TICKS(100));
        (void)sys.system_gui_unmount_screen(doc_id.value(), screen_path);
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    for (uint32_t i = 0; i < kOpenFixedSamples; ++i) {
        double lat_sum = 0.0;
        double submit_sum = 0.0;
        bool all_ok = true;
        for (uint32_t r = 0; r < kOpenFixedRepeats; ++r) {
            frame_latency_arm();
            const int64_t t0 = now_ms();
            auto mounted = sys.system_gui_mount_screen(doc_id.value(), screen_path);
            submit_sum += static_cast<double>(now_ms() - t0);
            const double open_ms = poll_latency_ms(misses);
            (void)sys.system_gui_unmount_screen(doc_id.value(), screen_path);
            vTaskDelay(pdMS_TO_TICKS(50));
            if (!mounted.has_value() || open_ms < 0.0) {
                all_ok = false;
            }
            lat_sum += std::max(open_ms, 0.0);
        }
        ms.reset();
        ms.add(kMetricOpenMs, all_ok ? lat_sum / kOpenFixedRepeats : -1.0);
        ms.add(kMetricSubmitMs, submit_sum / kOpenFixedRepeats);
        em.sample(kScenarioOpenFixed, static_cast<int32_t>(i), ms);
    }
    // Same leak rule as scene_cycle: the Runtime keeps the document tree
    // until system_gui_unload (unmounting the screen does not release it),
    // so the driver unloads its document before returning or the temp
    // document outlives the scenario and skews every later SRAM reading. The
    // only earlier exit is the failed load above, where no document exists
    // to unload.
    if (!sys.system_gui_unload(doc_id.value())) {
        ESP_LOGE(TAG, "open_fixed: document unload failed; the Runtime keeps the"
                 " loaded tree, so subsequent SRAM readings include the leaked"
                 " document");
    }
    printf("PerfEval: scenario %s end (misses=%u)\n", kScenarioOpenFixed, (unsigned)misses); fflush(stdout);
}

// ---------------------------------------------------------------------------
// push_load (contract: submit_ms, updates_per_s, fps, flush_rate,
// sram_free_kb): 100 Hz batched pushes of 3 binding updates for 210 s, one
// sample per second.
// ---------------------------------------------------------------------------
void run_lvgl_push_load(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioPushLoad); fflush(stdout);
    const std::string doc = fetch_root_json();
    const AppId app_id = start_bench_app(sys, doc);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    std::vector<esp_brookesia::gui::BindingValueUpdate> batch;
    batch.reserve(kPushBatch);
    uint32_t push_tag = kPushTagBase;
    double submit_sum_us = 0.0;
    // Warmup: three seconds of pushes that emit nothing.
    (void)push_window(sys, app_id, kPushRateHz, false, push_tag, 3000000LL, batch, submit_sum_us);
    for (uint32_t second = 0; second < kPushSeconds; ++second) {
        const FrameWindow w0 = frame_window();
        const PushWindow window = push_window(sys, app_id, kPushRateHz, false, push_tag, 1000000LL,
                                              batch, submit_sum_us);
        const FrameWindow w1 = frame_window();
        ms.reset();
        ms.add(kMetricSubmitMs, window.ticks > 0 ? submit_sum_us / window.ticks / 1000.0 : -1.0);
        // Throughput counts only accepted updates: a binding call that was
        // rejected never lands on the screen, so it must not count as
        // delivered work (the attempted rate rides along as a record-only
        // diagnostic so the gap stays visible).
        ms.add(kMetricUpdatesPerS, static_cast<double>(window.accepted));
        ms.add(kMetricUpdatesAttemptedPerS, static_cast<double>(window.attempted));
        ms.add(kMetricFps, static_cast<double>(w1.frames - w0.frames));
        ms.add(kMetricFlushRate, static_cast<double>(w1.flushes - w0.flushes));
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
// update rates in batch and single mode, 4 rounds x 10 s per rung, exactly
// like the legacy binding_stress ladder. After the ladder, a confirmation
// phase pushes at the highest held rate for 40 one-second windows, emitting
// the actually achieved throughput as saturated_updates_per_s (a rate held
// once is a claim; 40 measured seconds at that rate is the reported value).
// ---------------------------------------------------------------------------
void run_lvgl_push_ladder(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioPushLadder); fflush(stdout);
    const std::string doc = fetch_root_json();
    const AppId app_id = start_bench_app(sys, doc);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    std::vector<esp_brookesia::gui::BindingValueUpdate> batch;
    batch.reserve(kPushBatch);
    uint32_t push_tag = kPushTagBase + 100000;
    double submit_sum_us = 0.0;
    int32_t saturated[2] = {-1, -1};
    int32_t sample = 0;
    // Warmup: one batch round at the entry rate.
    (void)push_window(sys, app_id, kLadderRates[0], false, push_tag,
                      kLadderRoundSeconds * 1000000LL, batch, submit_sum_us);
    for (uint32_t mode = 0; mode < 2; ++mode) {
        const char *mode_name = (mode == 0) ? "batch" : "single";
        for (uint32_t r = 0; r < kLadderRatesCount; ++r) {
            const uint32_t rate = kLadderRates[r];
            bool rung_ok = true;
            ESP_LOGI(TAG, "%s: mode=%s rate=%u", kScenarioPushLadder, mode_name, rate);
            for (uint32_t round = 0; round < kLadderRounds; ++round) {
                const FrameWindow w0 = frame_window();
                const PushWindow window = push_window(sys, app_id, rate, mode == 1, push_tag,
                                                      kLadderRoundSeconds * 1000000LL, batch,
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
    // achieved throughput (the same window shape as push_load, so the CV gate
    // sees a real distribution rather than a single claim). The confirm mode
    // must be a mode that actually PASSED: batch when batch held the winning
    // rung, single when only single held it. When no mode held any rung the
    // ladder is fully retracted: the confirm pass still runs (batch, entry
    // rate) so the log keeps the measured fallback throughput as a diagnostic,
    // but saturated_valid (emitted beside every saturated_updates_per_s
    // sample) is then 0.0 and the cross comparison must not treat the value
    // as a saturated-throughput cell (the push_ladder contract in
    // perf_suite.hpp defines this case).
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
        const PushWindow window = push_window(sys, app_id, static_cast<uint32_t>(held),
                                              confirm_single_mode, push_tag,
                                              1000000LL, batch, submit_sum_us);
        const FrameWindow w1 = frame_window();
        ms.reset();
        ms.add(kMetricSaturatedValid, ladder_valid ? 1.0 : 0.0);
        // Saturated throughput counts only the updates the binding call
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
// batched push plus one screen-flow switch every 2 s for 210 s, without
// animations (the no-animation clause is shared with the GSP driver). Input
// dispatch latency comes from a driver-owned synthetic indev tapping a
// top-layer button that survives the screen switches — the legacy feedback
// indev is deleted at the end of its scenario, and its screen-scoped target
// would not survive the flow switches anyway. One tap and one switch land in
// every other second, so both latency metrics collect >= 30 values over the
// 210 s window.
//
// The push target stays the three /debug captions in make_push_batch, one
// gui_set_binding_values call per tick. That call's status is whole-vector
// (all three updates or none) and means the update was queued: enqueue does
// not check whether /debug is mounted, so a walk onto display/sound/more
// does not turn accepted into zero. /debug is the mounted, flushing screen
// for about one of the four 2 s slots, and that duty cycle is the LVGL fps
// bimodality. GSP mixed_load pushes the active scene's mounted title on
// every tick. The two stimuli are a declared measurement note; this driver
// does not retarget the push, because that would fork the published series.
// ---------------------------------------------------------------------------
void bind_flow_source(uint32_t generation)
{
    // The flow hides this page and moves the target page in front of the
    // same root. Read the page under the adapter lock, then drop the lock
    // before the flow so the GUI task can mount the target.
    uintptr_t source = 0;
    if (esp_lv_adapter_lock(kTickLockTimeoutMs) == ESP_OK) {
        source = frame_probe_mounted_page(lv_screen_active());
        esp_lv_adapter_unlock();
    }
    if (source == 0) {
        ESP_LOGE(TAG, "mixed_load: mounted page was not captured; switch_ms stays open");
        return;
    }
    frame_latency_bind_source(generation, source);
}

namespace {

struct MixedTapContext {
    std::atomic<bool> armed{false};
    std::atomic<bool> pressed_reported{false};
    std::atomic<bool> release_req{false};
    std::atomic<bool> released{false};
    std::atomic<int64_t> press_us{0};
    std::atomic<int64_t> event_us{0};
};

MixedTapContext g_mixed_tap;

void mixed_tap_read_cb(lv_indev_t *indev, lv_indev_data_t *data)
{
    (void)indev;
    if (g_mixed_tap.armed.load(std::memory_order_relaxed) &&
            !g_mixed_tap.pressed_reported.load(std::memory_order_relaxed)) {
        data->point.x = kDisplayW - 34;
        data->point.y = kDisplayH - 28;
        data->state = LV_INDEV_STATE_PRESSED;
        g_mixed_tap.press_us.store(esp_timer_get_time(), std::memory_order_relaxed);
        g_mixed_tap.pressed_reported.store(true, std::memory_order_release);
        return;
    }
    if (g_mixed_tap.pressed_reported.load(std::memory_order_relaxed) &&
            g_mixed_tap.release_req.load(std::memory_order_relaxed) &&
            !g_mixed_tap.released.load(std::memory_order_relaxed)) {
        data->point.x = kDisplayW - 34;
        data->point.y = kDisplayH - 28;
        data->state = LV_INDEV_STATE_RELEASED;
        g_mixed_tap.released.store(true, std::memory_order_release);
    }
}

void mixed_tap_event_cb(lv_event_t *event)
{
    (void)event;
    g_mixed_tap.event_us.store(esp_timer_get_time(), std::memory_order_relaxed);
}

// One full tap: arm, wait for the PRESSED callback stamp, measure, release.
double mixed_tap_once(uint32_t &misses)
{
    g_mixed_tap.pressed_reported.store(false, std::memory_order_relaxed);
    g_mixed_tap.released.store(false, std::memory_order_relaxed);
    g_mixed_tap.release_req.store(false, std::memory_order_relaxed);
    g_mixed_tap.event_us.store(0, std::memory_order_relaxed);
    g_mixed_tap.armed.store(true, std::memory_order_release);
    const int64_t deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
    double dispatch_ms = -1.0;
    while (esp_timer_get_time() < deadline) {
        const int64_t press = g_mixed_tap.press_us.load(std::memory_order_relaxed);
        const int64_t event = g_mixed_tap.event_us.load(std::memory_order_acquire);
        if (press != 0 && event > press) {
            dispatch_ms = static_cast<double>(event - press) / 1000.0;
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(2));
    }
    g_mixed_tap.armed.store(false, std::memory_order_relaxed);
    g_mixed_tap.release_req.store(true, std::memory_order_release);
    vTaskDelay(pdMS_TO_TICKS(50));
    if (dispatch_ms < 0.0) {
        ++misses;
    }
    return dispatch_ms;
}

// Measured-window tap. The press wait and the release settle keep the push
// cadence, and both stop at the sample window. press_us is copied from the
// indev callback so gesture stamps start at the real press, not at arm time.
template <typename Pump>
double mixed_tap_paced(uint32_t &misses, PushCadence &cadence, Pump &&pump)
{
    g_mixed_tap.pressed_reported.store(false, std::memory_order_relaxed);
    g_mixed_tap.released.store(false, std::memory_order_relaxed);
    g_mixed_tap.release_req.store(false, std::memory_order_relaxed);
    g_mixed_tap.event_us.store(0, std::memory_order_relaxed);
    g_mixed_tap.press_us.store(0, std::memory_order_relaxed);
    g_mixed_tap.armed.store(true, std::memory_order_release);
    const int64_t deadline = esp_timer_get_time() + kLatencyTimeoutMs * 1000;
    double dispatch_ms = -1.0;
    while (esp_timer_get_time() < deadline &&
            esp_timer_get_time() < cadence.window_end_us) {
        const int64_t press = g_mixed_tap.press_us.load(std::memory_order_relaxed);
        if (press != 0 && cadence.press_us == 0) {
            cadence.press_us = press;
        }
        const int64_t event = g_mixed_tap.event_us.load(std::memory_order_acquire);
        if (press != 0 && event > press) {
            dispatch_ms = static_cast<double>(event - press) / 1000.0;
            break;
        }
        cadence_wait_until(cadence, esp_timer_get_time() + 2000, pump);
    }
    g_mixed_tap.armed.store(false, std::memory_order_relaxed);
    g_mixed_tap.release_req.store(true, std::memory_order_release);
    cadence_wait_until(cadence, esp_timer_get_time() + 50 * 1000, pump);
    if (dispatch_ms < 0.0) {
        ++misses;
    }
    return dispatch_ms;
}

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

// gui_trigger_screen_flow waits on the GUI input task. Posting it here keeps
// that wait off the carrier, which continues to enqueue binding pushes until
// the sample window ends.
struct FlowJob {
    System *sys;
    AppId app_id;
    char action[48];
    uint32_t generation;
    std::atomic<uint32_t> state;
    bool ok;
    TaskHandle_t task;
};

void flow_job_worker(void *arg)
{
    auto *job = static_cast<FlowJob *>(arg);
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        const uint32_t state = job->state.load(std::memory_order_acquire);
        if (state == 4) {
            job->state.store(5, std::memory_order_release);
            vTaskDelete(nullptr);
        }
        if (state != 1 || job->sys == nullptr) {
            continue;
        }
        // Bind before the flow. The first flush whose mounted page is no
        // longer this one belongs to the page the flow mounts.
        bind_flow_source(job->generation);
        job->ok = job->sys->gui_trigger_screen_flow(
                      job->app_id, "settings_content", job->action).has_value();
        job->state.store(2, std::memory_order_release);
    }
}

void flow_job_wait(FlowJob &job)
{
    if (job.task == nullptr) {
        return;
    }
    while (job.state.load(std::memory_order_acquire) == 1) {
        vTaskDelay(1);
    }
}

void flow_job_stop(FlowJob &job)
{
    if (job.task == nullptr) {
        return;
    }
    flow_job_wait(job);
    job.state.store(4, std::memory_order_release);
    xTaskNotifyGive(job.task);
    while (job.state.load(std::memory_order_acquire) != 5) {
        vTaskDelay(1);
    }
    job.task = nullptr;
}

} // namespace

void run_lvgl_mixed_load(System &sys, Emitter &em, MetricSet &ms)
{
    printf("PerfEval: scenario %s begin\n", kScenarioMixedLoad); fflush(stdout);
    const std::string doc = fetch_root_json();
    const AppId app_id = start_bench_app(sys, doc);
    if (app_id == esp_brookesia::system::core::INVALID_APP_ID) {
        return;
    }
    // Tap fixture: a top-layer button survives every flow switch. Created and
    // torn down under the adapter lock, same discipline as the legacy
    // feedback fixture.
    lv_obj_t *tap_btn = nullptr;
    lv_indev_t *tap_indev = nullptr;
    if (esp_lv_adapter_lock(kTickLockTimeoutMs) == ESP_OK) {
        tap_btn = lv_btn_create(lv_layer_top());
        if (tap_btn != nullptr) {
            // Bottom-right corner fixture, derived from the panel size: the
            // P4 Golden Case boards resolve these to the original 968/554.
            lv_obj_set_pos(tap_btn, kDisplayW - 56, kDisplayH - 46);
            lv_obj_set_size(tap_btn, 44, 36);
            lv_obj_add_event_cb(tap_btn, mixed_tap_event_cb, LV_EVENT_PRESSED, nullptr);
        }
        tap_indev = lv_indev_create();
        if (tap_indev != nullptr) {
            lv_indev_set_type(tap_indev, LV_INDEV_TYPE_POINTER);
            lv_indev_set_read_cb(tap_indev, mixed_tap_read_cb);
            lv_indev_set_display(tap_indev, lv_display_get_default());
        }
        esp_lv_adapter_unlock();
    }
    if (tap_btn == nullptr || tap_indev == nullptr) {
        ESP_LOGE(TAG, "mixed_load: tap fixture unavailable; dispatch metric skipped");
    }

    std::vector<esp_brookesia::gui::BindingValueUpdate> batch;
    batch.reserve(kPushBatch);
    const char *switch_screens[4] = {"debug", "display", "sound", "more"};
    uint32_t push_tag = kPushTagBase + 500000;
    double submit_sum_us = 0.0;
    uint32_t dispatch_misses = 0;
    uint32_t switch_misses = 0;
    // Warmup: three seconds of pushes plus one tap and one switch, no samples.
    (void)push_window(sys, app_id, kMixedPushHz, false, push_tag, 3000000LL, batch, submit_sum_us);
    if (tap_btn != nullptr && tap_indev != nullptr) {
        (void)mixed_tap_once(dispatch_misses);
    }
    (void)sys.gui_trigger_screen_flow(app_id, "settings_content", "settings.open.display");
    vTaskDelay(pdMS_TO_TICKS(300));
    const int64_t origin_us = esp_timer_get_time();
    const int64_t push_period_us = 1000000LL / kMixedPushHz;
    FlowJob flow_job {};
    flow_job.sys = &sys;
    flow_job.app_id = app_id;
    flow_job.action[0] = '\0';
    flow_job.state.store(0, std::memory_order_relaxed);
    if (xTaskCreate(flow_job_worker, "perf_flow", 16384, &flow_job, 4,
                    &flow_job.task) != pdPASS) {
        flow_job.task = nullptr;
        ESP_LOGE(TAG, "mixed_load: screen-flow task was not created; switches run inline");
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
        auto push_once = [&]() {
            (void)lvgl_push_tick(sys, app_id, false, push_tag, batch, submit_sum_us);
            ++ticks;
        };
        double dispatch_ms = -1.0;
        double switch_ms = -1.0;
        const bool action_second = (second % kMixedSwitchEveryS == 0);
        // A request that finished after its own deadline is still that
        // request. Drop the worker back to idle without folding the late
        // result into this second, and without waiting.
        if (flow_job.task != nullptr &&
                flow_job.state.load(std::memory_order_acquire) == 2) {
            flow_job.state.store(0, std::memory_order_release);
        }
        if (action_second) {
            // Tap then switch inside this same second. The push cadence runs
            // through the press wait, the release settle and the first-frame
            // wait, so the fps window includes the contention interval.
            if (tap_btn != nullptr && tap_indev != nullptr) {
                dispatch_ms = mixed_tap_paced(dispatch_misses, cadence, push_once);
            }
            // No worker, or the previous request still owns it. The sample
            // task does not run the flow: that call blocks past the deadline
            // and the next window loses its push beats. This second is a miss.
            const bool worker_busy = flow_job.task != nullptr &&
                                     flow_job.state.load(std::memory_order_acquire) == 1;
            const bool post_switch = flow_job.task != nullptr && !worker_busy;
            if (!post_switch) {
                ++switch_misses;
            }
            static uint32_t switch_generation = 0;
            const char *screen = switch_screens[(second / kMixedSwitchEveryS) % 4];
            bool switched_ok = false;
            if (post_switch) {
                // Start the clock on this task. The worker binds the generation
                // to the page mounted immediately before the flow. The root screen
                // stays put, so a flush of that page cannot close switch_ms.
                // Pushes continue through the wait.
                if (++switch_generation == 0) {
                    switch_generation = 1;
                }
                frame_latency_begin_request(switch_generation);
                // The worker blocks in gui_trigger_screen_flow. This loop
                // keeps the 20 ms pushes until that request finishes or the
                // sample window ends.
                flow_job.generation = switch_generation;
                std::snprintf(flow_job.action, sizeof(flow_job.action),
                              "settings.open.%s", screen);
                flow_job.ok = false;
                flow_job.state.store(1, std::memory_order_release);
                cadence.switch_begin_us = esp_timer_get_time();
                xTaskNotifyGive(flow_job.task);
                cadence_overlap_request(cadence, [&] {
                    return flow_job.state.load(std::memory_order_acquire) == 2;
                }, push_once);
                if (flow_job.state.load(std::memory_order_acquire) == 2) {
                    cadence.switch_end_us = esp_timer_get_time();
                }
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
            if (flow_job.task != nullptr) {
                job_state = flow_job.state.load(std::memory_order_acquire);
            }
            const bool request_open = job_state == 1;
            if (take_finished_request(job_state)) {
                switched_ok = flow_job.ok;
                flow_job.state.store(0, std::memory_order_release);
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
        const bool fps_ok = frame_probe_frames_between(window_start, window_end, &closed_frames);
        if (action_second) {
            log_mixed_action(second, esp_timer_get_time() - window_start, cadence);
        }
        ms.reset();
        if (fps_ok) {
            ms.add(kMetricFps, static_cast<double>(closed_frames));
        }
        ms.add(kMetricSubmitMs, ticks > 0 ? submit_sum_us / ticks / 1000.0 : -1.0);
        if (action_second) {
            ms.add(kMetricEventDispatchMs, dispatch_ms);
            ms.add(kMetricSwitchMs, switch_ms);
        }
        ms.add(kMetricSramFreeKb,
               static_cast<double>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)) / 1024.0);
        em.sample(kScenarioMixedLoad, static_cast<int32_t>(second), ms);
        if (second % 30 == 0 || !fps_ok) {
            if (fps_ok) {
                ESP_LOGI(TAG, "%s: s=%u fps=%.1f", kScenarioMixedLoad, second,
                         static_cast<double>(closed_frames));
            } else {
                ESP_LOGW(TAG, "%s: s=%u fps invalid (close not confirmed)", kScenarioMixedLoad, second);
            }
        }
    }
    flow_job_stop(flow_job);
    // Teardown under the adapter lock, same discipline as creation. Deleting
    // the indev/button without the lock is not a fallback: the adapter's LVGL
    // task runs the indev reads and rendering under this same lock, so an
    // unlocked lv_indev_delete/lv_obj_delete would race an in-flight cycle.
    // The 100 ms tick bound can lose that race, so retry once with the 5 s
    // teardown bound; if even that fails, log at ERROR and leave the fixture
    // allocated — a bounded, loudly logged leak — and continue the normal
    // end-of-scenario path.
    esp_err_t lock_err = esp_lv_adapter_lock(kTickLockTimeoutMs);
    if (lock_err != ESP_OK) {
        lock_err = esp_lv_adapter_lock(kMixedTeardownLockTimeoutMs);
    }
    if (lock_err == ESP_OK) {
        if (tap_indev != nullptr) {
            lv_indev_delete(tap_indev);
        }
        if (tap_btn != nullptr) {
            lv_obj_delete(tap_btn);
        }
        esp_lv_adapter_unlock();
    } else if (tap_indev != nullptr || tap_btn != nullptr) {
        ESP_LOGE(TAG, "mixed_load: adapter lock timeout at teardown; tap fixture "
                 "(indev/button) left allocated - mixed_load is the final"
                 " driver, so the stray indev runs only until the flow's"
                 " own final teardown");
    } else {
        ESP_LOGE(TAG, "mixed_load: adapter lock timeout at teardown (no fixture "
                 "was allocated)");
    }
    stop_bench_app(sys, app_id);
    printf("PerfEval: scenario %s end (dispatch_misses=%u switch_misses=%u)\n",
           kScenarioMixedLoad, (unsigned)dispatch_misses, (unsigned)switch_misses);
    fflush(stdout);
}

} // namespace brookesia::perf_eval
