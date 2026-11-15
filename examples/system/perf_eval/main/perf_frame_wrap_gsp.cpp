/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// GSP-side flush-layer frame source (design section 6.3): the link wraps
// esp_lcd_panel_draw_bitmap, so every pixel write the GSP render path submits
// passes through here. The shim only accumulates relaxed atomics — it runs on
// the GSP render task, where a lock or an allocation would deadlock or
// perturb the very frame it is timing — then forwards to the real call.
//
// Grouping rule: draw_bitmap calls spaced more than kFrameGapMs apart belong
// to different frames, which puts the wrap-side "frame" on the same
// flush-layer footing as the LVGL FrameProbe's REFR_READY cycle. A frame is
// counted when it STARTS (first write of a burst), so fps derivations are
// plain window deltas of frame_count.
#include "perf_frame_wrap_gsp.hpp"

#include <atomic>
#include <cstdint>

#include "esp_timer.h"
#include "esp_lcd_panel_ops.h"

#include "perf_frame_latency.hpp"

namespace {

// Adjacent draw_bitmap calls more than this far apart start a new frame. 20 ms
// clears the declared refresh cadence on either backend (15-33 ms) while
// keeping partial-buffer writes of one frame grouped (sub-millisecond gaps).
constexpr int64_t kFrameGapMs = 20;

struct GspWrapProbe {
    std::atomic<uint64_t> flush_count{0};
    std::atomic<uint64_t> px_total{0};
    std::atomic<uint64_t> us_total{0};
    std::atomic<int64_t> last_call_us{0};
    std::atomic<uint64_t> frame_count{0};
    // Shared latency endpoint (perf_frame_latency.hpp): armed by the carrier
    // task, closed by the first px>0 write that completes after the arm.
    std::atomic<int64_t> lat_request_us{0};
    std::atomic<int64_t> lat_first_px_us{0};
    std::atomic<bool> lat_armed{false};
};

GspWrapProbe g_wrap;

} // namespace

extern "C" esp_err_t __real_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
);

extern "C" esp_err_t __wrap_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
)
{
    const int64_t now = esp_timer_get_time();
    const uint32_t px = static_cast<uint32_t>(x_end - x_start + 1) *
                        static_cast<uint32_t>(y_end - y_start + 1);

    g_wrap.flush_count.fetch_add(1, std::memory_order_relaxed);
    g_wrap.px_total.fetch_add(px, std::memory_order_relaxed);
    const int64_t last = g_wrap.last_call_us.exchange(now, std::memory_order_relaxed);
    if (last == 0 || (now - last) > kFrameGapMs * 1000) {
        g_wrap.frame_count.fetch_add(1, std::memory_order_relaxed);
    }
    if (g_wrap.lat_armed.load(std::memory_order_relaxed) && px > 0) {
        int64_t expected = 0;
        g_wrap.lat_first_px_us.compare_exchange_strong(expected, now, std::memory_order_relaxed);
    }

    const esp_err_t ret =
        __real_esp_lcd_panel_draw_bitmap(panel, x_start, y_start, x_end, y_end, color_data);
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
    g_wrap.last_call_us.store(0, std::memory_order_relaxed);
    g_wrap.frame_count.store(0, std::memory_order_relaxed);
}

uint64_t perf_gsp_flush_count()
{
    return g_wrap.flush_count.load(std::memory_order_relaxed);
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
