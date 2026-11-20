/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// GSP-side flush-layer frame source (the bake-off frame-source design): the link wraps
// esp_lcd_panel_draw_bitmap, so every pixel write the GSP render path submits
// passes through here. The shim only accumulates relaxed atomics — it runs on
// the GSP render task, where a lock or an allocation would deadlock or
// perturb the very frame it is timing — then forwards to the real call.
//
// Area convention: esp_lcd_panel_draw_bitmap takes HALF-OPEN coordinates
// (x_end/y_end are exclusive — esp_lcd_panel_ops.h: "x_end is not
// included"), so the committed area is (x_end-x_start)*(y_end-y_start) and a
// full 800x480 frame is exactly 384000 px; a region with x_end<=x_start or
// y_end<=y_start is empty and commits 0 px (the same clamp covers the old
// degenerate-region underflow case: an empty span can no longer underflow
// into a phantom ~2^32-wide area).
//
// Accounting rule: flush_count/px_total/frame_count and the shared latency
// endpoint count a draw only AFTER the panel call returns ESP_OK — a frame
// is a draw the panel actually accepted, so a failed LCD call commits no
// pixels, counts no frame and never closes a first-frame latency window
// (the armed window stays open for the next accepted frame). flushes_attempted
// counts every submit on that same return, record-only, so a call that
// starts in one sample window and returns in the next is entirely the
// completion window's event. attempted minus accepted is then the submits
// that returned a failure (or an empty region) inside the window, not a
// successful call that straddled the boundary. us_total wraps the real call
// as before and accumulates for every submit.
//
// Frame rule: on this pipeline every accepted draw_bitmap write commits a
// full frame buffer (the smoke captures showed one full-screen flush per
// repaint), so a px>0 accepted flush IS a completed frame and fps
// derivations are plain window deltas of frame_count — the same flush-layer
// footing as the LVGL FrameProbe's px>0 REFR_READY cycles.
#include "perf_frame_wrap_gsp.hpp"

#include <atomic>
#include <cstdint>

#include "esp_timer.h"
#include "esp_lcd_panel_ops.h"
#include "esp_gsp_debug.h"

#include "perf_frame_latency.hpp"

namespace {

struct GspWrapProbe {
    std::atomic<uint64_t> flushes_attempted{0};
    std::atomic<uint64_t> flush_count{0};
    std::atomic<uint64_t> px_total{0};
    std::atomic<uint64_t> us_total{0};
    std::atomic<uint64_t> frame_count{0};
    // Shared latency endpoint (perf_frame_latency.hpp): armed by the carrier
    // task, closed by the first px>0 write that completes after the arm.
    std::atomic<int64_t> lat_request_us{0};
    std::atomic<int64_t> lat_first_px_us{0};
    std::atomic<bool> lat_armed{false};
};

GspWrapProbe g_wrap;

// Per-tap window anchor (GspTapWindow in the header). Written and read only
// by the carrier task — the drivers open and close on their own task, one
// open per close — so plain members are enough; no locks, no allocation.
struct GspTapAnchor {
    uint64_t flush;
    uint64_t px;
    uint64_t us;
    int64_t busy_us;
    bool busy_valid;
};

GspTapAnchor g_tap_anchor {};

uint64_t wrap_delta(uint64_t current, uint64_t anchor)
{
    // Unsigned wrap-safety: the 64-bit counters only wrap after centuries at
    // the observed rates, but a counter that restarted (fresh session) must
    // not surface as a ~2^64 delta.
    return current >= anchor ? current - anchor : 0;
}

} // namespace

extern "C" esp_err_t __real_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
);

extern "C" esp_err_t __wrap_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
)
{
    const int64_t now = esp_timer_get_time();
    // Half-open area (see the file header): the committed rectangle is
    // (x_end-x_start) x (y_end-y_start) — end-exclusive, so the degenerate
    // and exactly-boundary regions (x_end<=x_start or y_end<=y_start) are the
    // same expression and clamp to 0 px before the multiply.
    const uint32_t px =
        (x_end > x_start && y_end > y_start)
        ? static_cast<uint32_t>(x_end - x_start) *
        static_cast<uint32_t>(y_end - y_start)
        : 0;

    const esp_err_t ret =
        __real_esp_lcd_panel_draw_bitmap(panel, x_start, y_start, x_end, y_end, color_data);
    // Attempted and accepted are both attributed to this return. Counting
    // the attempt before the call put a successful submit that straddled a
    // sample boundary into two windows (one false rejection, then a negative
    // difference). A failure still increments only this counter.
    // Post-accept accounting: the valid-frame counters and the latency
    // endpoint only see a draw the panel actually took (ESP_OK) and one that
    // committed pixels. The endpoint stamps the COMPLETION time, so a failed
    // LCD call never closes a first-frame window and the armed window stays
    // open for the next accepted frame (the first-CAS pairing with
    // frame_latency_arm is unchanged: arm resets lat_first_px_us to 0 and the
    // first accepted completion CASes its stamp in).
    g_wrap.flushes_attempted.fetch_add(1, std::memory_order_relaxed);
    if (ret == ESP_OK && px > 0) {
        g_wrap.flush_count.fetch_add(1, std::memory_order_relaxed);
        g_wrap.px_total.fetch_add(px, std::memory_order_relaxed);
        g_wrap.frame_count.fetch_add(1, std::memory_order_relaxed);
        const int64_t done = esp_timer_get_time();
        if (g_wrap.lat_armed.load(std::memory_order_relaxed)) {
            int64_t expected = 0;
            g_wrap.lat_first_px_us.compare_exchange_strong(expected, done, std::memory_order_relaxed);
        }
    }
    // The us_total span keeps wrapping the real call as before and
    // accumulates for every submit: it measures the LCD path's wall time, not
    // frame validity.
    int64_t span = esp_timer_get_time() - now;
    if (span < 0) {
        span = 0;
    } else if (span > (1 << 30)) {
        span = (1 << 30);
    }
    g_wrap.us_total.fetch_add(static_cast<uint32_t>(span), std::memory_order_relaxed);
    return ret;
}

void perf_gsp_wrap_reset_window()
{
    g_wrap.frame_count.store(0, std::memory_order_relaxed);
}

uint64_t perf_gsp_flush_count()
{
    return g_wrap.flush_count.load(std::memory_order_relaxed);
}

uint64_t perf_gsp_flushes_attempted()
{
    return g_wrap.flushes_attempted.load(std::memory_order_relaxed);
}

uint64_t perf_gsp_frame_count()
{
    return g_wrap.frame_count.load(std::memory_order_relaxed);
}

uint64_t perf_gsp_px_total()
{
    return g_wrap.px_total.load(std::memory_order_relaxed);
}

uint64_t perf_gsp_us_total()
{
    return g_wrap.us_total.load(std::memory_order_relaxed);
}

void brookesia::perf_eval::frame_latency_arm()
{
    g_wrap.lat_request_us.store(esp_timer_get_time(), std::memory_order_relaxed);
    g_wrap.lat_first_px_us.store(0, std::memory_order_relaxed);
    g_wrap.lat_armed.store(true, std::memory_order_release);
}

double brookesia::perf_eval::frame_latency_collect_ms()
{
    if (!g_wrap.lat_armed.load(std::memory_order_acquire)) {
        return -1.0;
    }
    const int64_t first_px = g_wrap.lat_first_px_us.load(std::memory_order_relaxed);
    if (first_px == 0) {
        return -1.0;
    }
    g_wrap.lat_armed.store(false, std::memory_order_relaxed);
    const int64_t request = g_wrap.lat_request_us.load(std::memory_order_relaxed);
    return static_cast<double>(first_px - request) / 1000.0;
}

void brookesia::perf_eval::frame_latency_cancel()
{
    g_wrap.lat_armed.store(false, std::memory_order_relaxed);
}

void brookesia::perf_eval::perf_gsp_tap_window_open(esp_gsp_handle_t handle)
{
    g_tap_anchor.flush = perf_gsp_flush_count();
    g_tap_anchor.px = perf_gsp_px_total();
    g_tap_anchor.us = perf_gsp_us_total();
    if (handle != nullptr) {
        uint32_t frames = 0;
        uint64_t busy_us = 0;
        esp_gsp_render_stats(handle, &frames, &busy_us);
        g_tap_anchor.busy_us = static_cast<int64_t>(busy_us);
        g_tap_anchor.busy_valid = true;
    } else {
        g_tap_anchor.busy_us = -1;
        g_tap_anchor.busy_valid = false;
    }
}

brookesia::perf_eval::GspTapWindow brookesia::perf_eval::perf_gsp_tap_window_close(
    esp_gsp_handle_t handle)
{
    GspTapWindow window {};
    window.flush_delta = wrap_delta(perf_gsp_flush_count(), g_tap_anchor.flush);
    window.px_delta = wrap_delta(perf_gsp_px_total(), g_tap_anchor.px);
    window.us_total_delta = wrap_delta(perf_gsp_us_total(), g_tap_anchor.us);
    window.render_busy_delta_us = -1;
    if (g_tap_anchor.busy_valid && handle != nullptr) {
        uint32_t frames = 0;
        uint64_t busy_us = 0;
        esp_gsp_render_stats(handle, &frames, &busy_us);
        const int64_t busy = static_cast<int64_t>(busy_us);
        // Same guard as the wrap counters: a session restart between open and
        // close resets the cumulative counter and must read as unavailable.
        window.render_busy_delta_us = busy >= g_tap_anchor.busy_us
                                      ? busy - g_tap_anchor.busy_us : -1;
    }
    return window;
}
