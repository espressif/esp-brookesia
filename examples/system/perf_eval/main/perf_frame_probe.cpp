/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "perf_frame_probe.hpp"

#include <algorithm>
#include <atomic>
#include <cstdint>

#include "esp_log.h"
#include "esp_timer.h"
#include "lvgl.h"

#include "perf_frame_close.hpp"
#include "perf_frame_latency.hpp"

namespace {

static const char *TAG = "PerfEval";

// ---------------------------------------------------------------------------
// v1.8 section 3.2 frame-level probe. Hooks the same display events
// DisplaySource counts (REFR_READY / FLUSH_FINISH), but keeps per-frame
// timestamps and per-frame flush pixels instead of counters only. Writers run
// in the LVGL service task inside display event callbacks; the 1 Hz sampling
// task consumes completed slots through acquire on the write cursor. The slot
// ring stays lock-free. The close log inserts the completion time under its
// own mutex in the same critical section as the clock, before the slot
// stores. Closing a window does not wait on this task.
// REFR_START/READY bracket every refresh
// cycle attempt (lv_refr.c sends both around refr_invalid_areas), and
// FLUSH_START/FINISH bracket each partial-buffer write with the area as the
// event param, which is where the area-ratio numerator comes from.
// 128 slots: a 1 Hz sampling window holds at most ~70 frames at the declared
// 15 ms refresh period, so 128 covers a full window with headroom while the
// per-call scratch arrays stay a few kB on the carrier task stack.
constexpr uint32_t kFrameRingSize = 128;

struct FrameSlot {
    std::atomic<int64_t> render_us{0};
    std::atomic<int64_t> ready_us{0};
    std::atomic<uint32_t> flush_px{0};
    std::atomic<uint32_t> flush_us{0};
};

struct FrameProbe {
    std::atomic<int64_t> refr_start_us{0};
    std::atomic<int64_t> flush_start_us{0};
    std::atomic<bool> flush_open{false};
    std::atomic<uint32_t> window_px{0};
    std::atomic<uint32_t> window_us{0};
    std::atomic<uint64_t> px_total{0};
    std::atomic<uint32_t> write_idx{0};
    std::atomic<uint64_t> ready_count{0};
    // Completion times for mixed_load's FPS window. ready_count is the live
    // total; closed answers how many of those completions fell in a window
    // even when the sampler reads after the deadline.
    brookesia::perf_eval::FrameClose closed;
    // Flush-event counter for the common suite's flush_rate metric: one
    // FLUSH_FINISH per partial-buffer write, diffed over sampling windows
    // exactly like ready_count is for fps. Pure addition.
    std::atomic<uint64_t> flush_count{0};
    // Presented tier: the display service's frame-presented signal (panel
    // FrameDone) counted and timestamped, so a phase can diff submitted vs
    // presented throughput the v1.8 two-tier semantic asks for.
    std::atomic<uint64_t> presented_count{0};
    std::atomic<int64_t> last_presented_us{0};
    // Touch-feedback attribution (section 3.1): armed by the synthetic read
    // callback the moment it first reports the press, consumed by the first
    // REFR_READY pass that actually flushed pixels. press_us and pending are
    // written together; submitted_us is cleared at arm time and by the sampling
    // task after it has read the pair.
    std::atomic<int64_t> feedback_press_us{0};
    std::atomic<int64_t> feedback_submitted_us{0};
    std::atomic<bool> feedback_pending{false};
    // Synthetic-input state machine, driven by the feedback_delay scenario's
    // read callback in the LVGL service task: armed by the carrier task, the
    // first read after arm reports PRESSED (and stamps feedback_press_us), the
    // first read after fb_release_req reports RELEASED.
    std::atomic<bool> fb_armed{false};
    std::atomic<bool> fb_reported{false};
    std::atomic<bool> fb_release_req{false};
    std::atomic<bool> fb_released{false};
    lv_point_t fb_point{512, 300};
    // Stamped by the PRESSED event callback (indev processing done, visual
    // change issued); the gap from feedback_press_us is event_dispatch_ms.
    std::atomic<int64_t> fb_event_cb_us{0};
    // presented_count snapshot taken by the read callback at press time; the
    // first presented frame past this count is the press frame's presented tier.
    std::atomic<uint64_t> fb_presented_at_press{0};
    // Shared latency endpoint (perf_frame_latency.hpp): armed by the carrier
    // task, closed by the first px>0 FLUSH_FINISH that lands after the arm.
    // first_px_us of 0 means "not seen yet"; a successful collect flips armed
    // off. Pure addition to the probe: no existing field changes semantics.
    // FLUSH_START copies one binding, including the request slot.
    // FLUSH_FINISH CASes that slot and no later request's slot.
    brookesia::perf_eval::FrameLatencyEndpoint latency;
    std::atomic<uint32_t> flush_seen_generation{0};
    std::atomic<uint32_t> flush_sampled_generation{0};
    std::atomic<uint32_t> flush_request_id{0};
    std::atomic<uint8_t> flush_slot{0};
    std::atomic<bool> flush_sample_ok{false};
    FrameSlot ring[kFrameRingSize];
    uint32_t read_idx = 0;
    int32_t disp_w = 0;
    int32_t disp_h = 0;
};

FrameProbe g_frames;

void probe_sample_binding(uintptr_t drawn, bool drawn_valid)
{
    brookesia::perf_eval::FrameLatencyBinding binding;
    if (!g_frames.latency.load(&binding)) {
        g_frames.flush_sample_ok.store(false, std::memory_order_relaxed);
        return;
    }
    g_frames.flush_sampled_generation.store(binding.generation, std::memory_order_relaxed);
    g_frames.flush_request_id.store(binding.request_id, std::memory_order_relaxed);
    g_frames.flush_slot.store(binding.slot, std::memory_order_relaxed);
    g_frames.flush_seen_generation.store(
        brookesia::perf_eval::frame_latency_carry_binding(binding, drawn_valid, drawn),
        std::memory_order_relaxed);
    g_frames.flush_sample_ok.store(true, std::memory_order_relaxed);
}

} // namespace

uintptr_t frame_probe_mounted_page(lv_obj_t *root)
{
    if (root == nullptr) {
        return 0;
    }
    const int32_t count = static_cast<int32_t>(lv_obj_get_child_count(root));
    return brookesia::perf_eval::frame_latency_mounted_page(
               count,
    [root](int32_t index) {
        return reinterpret_cast<uintptr_t>(lv_obj_get_child(root, index));
    },
    [root](int32_t index) {
        lv_obj_t *child = lv_obj_get_child(root, index);
        return child == nullptr || lv_obj_has_flag(child, LV_OBJ_FLAG_HIDDEN);
    });
}

void frame_probe_install(lv_display_t *disp)
{
    if (disp == nullptr) {
        return;
    }
    g_frames.disp_w = lv_display_get_horizontal_resolution(disp);
    g_frames.disp_h = lv_display_get_vertical_resolution(disp);
    lv_display_add_event_cb(disp, [](lv_event_t *event) {
        (void)event;
        g_frames.refr_start_us.store(esp_timer_get_time(), std::memory_order_relaxed);
    }, LV_EVENT_REFR_START, nullptr);
    lv_display_add_event_cb(disp, [](lv_event_t *event) {
        (void)event;
        // px-first: every FLUSH_FINISH of this cycle has already landed, and the
        // exchange clears the accumulators for the next cycle.
        const uint32_t px = g_frames.window_px.exchange(0, std::memory_order_relaxed);
        const uint32_t flush_us = g_frames.window_us.exchange(0, std::memory_order_relaxed);
        // lv_refr.c sends REFR_START/READY on every refresh-timer pass, including
        // ones with nothing invalidated (inv_p == 0 jumps straight to
        // refr_finish); those idle passes render nothing and must stay out of
        // the frame-time distribution, the FPS numerator, and the area mean.
        if (px == 0 && flush_us == 0) {
            return;
        }
        // Completion time and the ring insert are one critical section. The
        // slot stores below are not part of it, so closing the window does
        // not wait for them.
        const int64_t now = g_frames.closed.begin([] { return esp_timer_get_time(); });
        // Feedback attribution consumes only a cycle that actually drew: an idle
        // timer pass between the press and its frame must not swallow the flag.
        if (px > 0 && g_frames.feedback_pending.load(std::memory_order_acquire)) {
            g_frames.feedback_pending.store(false, std::memory_order_relaxed);
            g_frames.feedback_submitted_us.store(
                now - g_frames.feedback_press_us.load(std::memory_order_relaxed),
                std::memory_order_relaxed);
        }
        const uint32_t idx = g_frames.write_idx.load(std::memory_order_relaxed);
        FrameSlot &slot = g_frames.ring[idx % kFrameRingSize];
        slot.render_us.store(now - g_frames.refr_start_us.load(std::memory_order_relaxed),
                             std::memory_order_relaxed);
        slot.ready_us.store(now, std::memory_order_relaxed);
        slot.flush_px.store(px, std::memory_order_relaxed);
        slot.flush_us.store(flush_us, std::memory_order_relaxed);
        g_frames.write_idx.store(idx + 1, std::memory_order_release);
        g_frames.ready_count.fetch_add(1, std::memory_order_relaxed);
    }, LV_EVENT_REFR_READY, nullptr);
    lv_display_add_event_cb(disp, [](lv_event_t *event) {
        (void)event;
        g_frames.flush_start_us.store(esp_timer_get_time(), std::memory_order_relaxed);
        const uintptr_t page = frame_probe_mounted_page(lv_screen_active());
        probe_sample_binding(page, page != 0);
        g_frames.flush_open.store(true, std::memory_order_relaxed);
    }, LV_EVENT_FLUSH_START, nullptr);
    lv_display_add_event_cb(disp, [](lv_event_t *event) {
        const int64_t now = esp_timer_get_time();
        const auto *area = static_cast<const lv_area_t *>(lv_event_get_param(event));
        const uint32_t px = area != nullptr
                            ? static_cast<uint32_t>(lv_area_get_width(area)) *
                            static_cast<uint32_t>(lv_area_get_height(area))
                            : 0;
        // The slot and request id were copied at FLUSH_START. The CAS writes
        // that slot even if a newer request was published during the transfer.
        if (px > 0 && g_frames.flush_sample_ok.load(std::memory_order_relaxed)) {
            brookesia::perf_eval::FrameLatencyBinding sampled;
            sampled.generation = g_frames.flush_sampled_generation.load(std::memory_order_relaxed);
            sampled.request_id = g_frames.flush_request_id.load(std::memory_order_relaxed);
            sampled.slot = g_frames.flush_slot.load(std::memory_order_relaxed);
            const uint32_t seen_generation =
                g_frames.flush_seen_generation.load(std::memory_order_relaxed);
            g_frames.latency.commit_first_frame(sampled, seen_generation, now);
        }
        g_frames.flush_count.fetch_add(1, std::memory_order_relaxed);
        g_frames.window_px.fetch_add(px, std::memory_order_relaxed);
        g_frames.px_total.fetch_add(px, std::memory_order_relaxed);
        if (g_frames.flush_open.exchange(false, std::memory_order_relaxed)) {
            const int64_t span = now - g_frames.flush_start_us.load(std::memory_order_relaxed);
            g_frames.window_us.fetch_add(static_cast<uint32_t>(std::min<int64_t>(span, 1 << 30)),
                                         std::memory_order_relaxed);
        }
    }, LV_EVENT_FLUSH_FINISH, nullptr);
}

// Discards ring history, so a phase's first sample only sees frames it caused
// rather than the tail of the previous phase's churn.
void frame_probe_reset_window()
{
    g_frames.read_idx = g_frames.write_idx.load(std::memory_order_acquire);
}

// Consumes frames completed since the previous call and appends the section 3.2
// metric set. T_refresh is the median inter-READY period of the same window: the
// declared 15 ms period is only a ceiling, the real cadence is set by whoever
// drives process_timers, and the jank/overrun/bucket thresholds are defined
// against the measured period. Returns false without adding anything when fewer
// than two frames completed in the window, so an idle second reports fps 0
// instead of a frame_time distribution over empty cycles.
bool frame_probe_add_window_metrics(brookesia::perf_eval::bench::MetricSet &metrics)
{
    const uint32_t written = g_frames.write_idx.load(std::memory_order_acquire);
    double render_ms[kFrameRingSize] = {0.0};
    int64_t ready_us[kFrameRingSize] = {0};
    uint32_t n = 0;
    uint64_t px_sum = 0;
    uint64_t us_sum = 0;
    for (uint32_t i = g_frames.read_idx; i != written && n < kFrameRingSize; ++i) {
        const FrameSlot &slot = g_frames.ring[i % kFrameRingSize];
        ready_us[n] = slot.ready_us.load(std::memory_order_relaxed);
        render_ms[n] = static_cast<double>(slot.render_us.load(std::memory_order_relaxed)) / 1000.0;
        px_sum += slot.flush_px.load(std::memory_order_relaxed);
        us_sum += slot.flush_us.load(std::memory_order_relaxed);
        ++n;
    }
    g_frames.read_idx = written;
    if (n < 2) {
        return false;
    }

    double period_ms[kFrameRingSize] = {0.0};
    uint32_t pn = 0;
    for (uint32_t i = 1; i < n; ++i) {
        if (ready_us[i] > ready_us[i - 1]) {
            period_ms[pn++] = static_cast<double>(ready_us[i] - ready_us[i - 1]) / 1000.0;
        }
    }
    if (pn == 0) {
        return false;
    }
    std::sort(period_ms, period_ms + pn);
    const double refresh_ms = period_ms[pn / 2];

    std::sort(render_ms, render_ms + n);
    double sum = 0.0;
    uint32_t jank = 0;
    uint32_t frozen = 0;
    uint32_t b_lt15 = 0;
    uint32_t b_15_25 = 0;
    uint32_t b_25_3 = 0;
    uint32_t b_ge3 = 0;
    double overrun_sum = 0.0;
    uint32_t overrun_cnt = 0;
    for (uint32_t i = 0; i < n; ++i) {
        sum += render_ms[i];
        const double t = render_ms[i];
        if (t > refresh_ms) {
            jank++;
            overrun_sum += t - refresh_ms;
            overrun_cnt++;
        }
        if (t >= 700.0) {
            frozen++;
        }
        if (t < 1.5 * refresh_ms) {
            b_lt15++;
        } else if (t < 2.5 * refresh_ms) {
            b_15_25++;
        } else if (t < 3.0 * refresh_ms) {
            b_25_3++;
        } else {
            b_ge3++;
        }
    }
    const double wall_s = static_cast<double>(ready_us[n - 1] - ready_us[0]) / 1e6;
    const double frame_px = static_cast<double>(g_frames.disp_w) *
                            static_cast<double>(g_frames.disp_h);
    // A refresh cycle cannot repaint more than a couple of screens worth of
    // pixels (tearing double-buffer writes the same area twice), so an average
    // above that is a corrupted window, not a measurement: an unset resolution
    // or a torn slot read turned one sample into 1e8 % of a screen in a run
    // where every other sample was exactly 100 %. Dropping the window keeps the
    // bogus value out of the aggregate and out of the gate.
    if (frame_px <= 0.0 || (static_cast<double>(px_sum) / static_cast<double>(n)) > 2.0 * frame_px) {
        ESP_LOGW(TAG, "frame window rejected: implausible flushed area (%llu px over %u frames, screen %.0f px)",
                 static_cast<unsigned long long>(px_sum), (unsigned)n, frame_px);
        return false;
    }

    metrics.add("frame_time_ms_mean", sum / static_cast<double>(n));
    metrics.add("frame_time_ms_p95",
                render_ms[std::min<uint32_t>(n - 1, static_cast<uint32_t>(n * 0.95))]);
    // Window p99 as the graded frame_time_ms: the threshold judge takes p99 over
    // the per-sample series, so p99-of-window-p99 tracks the overall long tail.
    metrics.add("frame_time_ms",
                render_ms[std::min<uint32_t>(n - 1, static_cast<uint32_t>(n * 0.99))]);
    metrics.add("jank_rate_pct", 100.0 * static_cast<double>(jank) / static_cast<double>(n));
    metrics.add("hitch_ratio_ms_s",
                wall_s > 0.0 ? (overrun_sum / wall_s) : 0.0);
    metrics.add("frame_overrun_mean_ms",
                overrun_cnt > 0 ? overrun_sum / static_cast<double>(overrun_cnt) : 0.0);
    metrics.add("frozen_frame_count", static_cast<double>(frozen));
    metrics.add("refresh_area_ratio_pct",
                100.0 * (static_cast<double>(px_sum) / static_cast<double>(n)) / frame_px);
    metrics.add("refresh_period_ms", refresh_ms);
    metrics.add("flush_time_ms_mean",
                static_cast<double>(us_sum) / static_cast<double>(n) / 1000.0);
    metrics.add("frames_lt1_5x_pct", 100.0 * static_cast<double>(b_lt15) / static_cast<double>(n));
    metrics.add("frames_1_5_2_5x_pct", 100.0 * static_cast<double>(b_15_25) / static_cast<double>(n));
    metrics.add("frames_2_5_3x_pct", 100.0 * static_cast<double>(b_25_3) / static_cast<double>(n));
    metrics.add("frames_ge3x_pct", 100.0 * static_cast<double>(b_ge3) / static_cast<double>(n));
    return true;
}

// ---------------------------------------------------------------------------
// Touch-feedback accessors. Each function carries the exact operation(s) the
// monolith performed inline on the field; see perf_frame_probe.hpp.
// ---------------------------------------------------------------------------
uint64_t frame_probe_presented_count()
{
    return g_frames.presented_count.load(std::memory_order_relaxed);
}

int64_t frame_probe_last_presented_us()
{
    return g_frames.last_presented_us.load(std::memory_order_relaxed);
}

int32_t frame_probe_fb_point_x()
{
    return g_frames.fb_point.x;
}

int32_t frame_probe_fb_point_y()
{
    return g_frames.fb_point.y;
}

void frame_probe_fb_set_point(int32_t x, int32_t y)
{
    g_frames.fb_point.x = x;
    g_frames.fb_point.y = y;
}

bool frame_probe_fb_armed()
{
    return g_frames.fb_armed.load(std::memory_order_acquire);
}

bool frame_probe_fb_reported()
{
    return g_frames.fb_reported.load(std::memory_order_relaxed);
}

bool frame_probe_fb_release_req()
{
    return g_frames.fb_release_req.load(std::memory_order_acquire);
}

bool frame_probe_fb_released()
{
    return g_frames.fb_released.load(std::memory_order_relaxed);
}

int64_t frame_probe_feedback_submitted_us()
{
    return g_frames.feedback_submitted_us.load(std::memory_order_acquire);
}

int64_t frame_probe_fb_event_cb_us()
{
    return g_frames.fb_event_cb_us.load(std::memory_order_relaxed);
}

int64_t frame_probe_feedback_press_us()
{
    return g_frames.feedback_press_us.load(std::memory_order_relaxed);
}

uint64_t frame_probe_fb_presented_at_press()
{
    return g_frames.fb_presented_at_press.load(std::memory_order_relaxed);
}

void frame_probe_fb_stamp_press()
{
    g_frames.feedback_press_us.store(esp_timer_get_time(), std::memory_order_relaxed);
    // Presented-tier baseline: every frame presented before this read is
    // history; the first presented past this count is the press frame.
    g_frames.fb_presented_at_press.store(
        g_frames.presented_count.load(std::memory_order_relaxed),
        std::memory_order_relaxed);
    // pending goes live with the press stamp, so the first px>0 frame after
    // this read is the one the delay is measured against; frames completed
    // before the press can never consume the flag.
    g_frames.feedback_pending.store(true, std::memory_order_release);
    g_frames.fb_reported.store(true, std::memory_order_release);
}

void frame_probe_fb_mark_released()
{
    g_frames.fb_released.store(true, std::memory_order_release);
}

void frame_probe_fb_stamp_event_cb()
{
    g_frames.fb_event_cb_us.store(esp_timer_get_time(), std::memory_order_relaxed);
}

void frame_probe_fb_arm_tap()
{
    g_frames.fb_reported.store(false, std::memory_order_relaxed);
    g_frames.fb_released.store(false, std::memory_order_relaxed);
    g_frames.fb_release_req.store(false, std::memory_order_relaxed);
    g_frames.feedback_submitted_us.store(0, std::memory_order_relaxed);
    g_frames.fb_event_cb_us.store(0, std::memory_order_relaxed);
    g_frames.fb_armed.store(true, std::memory_order_release);
}

void frame_probe_fb_release_tap()
{
    g_frames.fb_armed.store(false, std::memory_order_relaxed);
    g_frames.fb_release_req.store(true, std::memory_order_release);
}

void frame_probe_note_presented()
{
    g_frames.presented_count.fetch_add(1, std::memory_order_relaxed);
    g_frames.last_presented_us.store(esp_timer_get_time(),
                                     std::memory_order_relaxed);
}

// ---------------------------------------------------------------------------
// Shared latency endpoint (perf_frame_latency.hpp): the LVGL-side
// implementation. The GSP build gets the identical API from
// perf_frame_wrap_gsp.cpp; only one of the two TUs is linked per build.
void brookesia::perf_eval::frame_latency_arm()
{
    frame_latency_arm_generation(0);
}

void brookesia::perf_eval::frame_latency_begin_request(uint32_t generation)
{
    g_frames.latency.begin_request(generation, esp_timer_get_time());
}

void brookesia::perf_eval::frame_latency_bind_target(uint32_t generation, uintptr_t scene)
{
    g_frames.latency.bind(generation, scene, kBindTarget);
}

void brookesia::perf_eval::frame_latency_bind_source(uint32_t generation, uintptr_t scene)
{
    g_frames.latency.bind(generation, scene, kBindSource);
}

void brookesia::perf_eval::frame_latency_arm_generation(uint32_t generation)
{
    g_frames.latency.arm_generation(generation, esp_timer_get_time());
}

double brookesia::perf_eval::frame_latency_collect_ms()
{
    return g_frames.latency.collect_ms();
}

double brookesia::perf_eval::frame_latency_collect_ms_before(int64_t deadline_us)
{
    return g_frames.latency.collect_ms_before(deadline_us);
}

void brookesia::perf_eval::frame_latency_cancel()
{
    g_frames.latency.cancel();
}

// ---------------------------------------------------------------------------
// Window counters for the common suite's fps / flush_rate derivations (the
// frame-source task exposed only the presented tier; Task 4 flagged these two
// as the common-suite dependency). flush_count counts FLUSH_FINISH events and
// frame_count is the ready_count alias (px>0 refresh cycles completed).
uint64_t frame_probe_frame_count()
{
    return g_frames.ready_count.load(std::memory_order_relaxed);
}

bool frame_probe_frames_between(int64_t start_us, int64_t end_us, uint64_t *frames)
{
    const auto window = g_frames.closed.confirm(start_us, end_us);
    if (!window.confirmed || frames == nullptr) {
        return window.confirmed;
    }
    *frames = window.frames;
    return true;
}

uint64_t frame_probe_flush_count()
{
    return g_frames.flush_count.load(std::memory_order_relaxed);
}
