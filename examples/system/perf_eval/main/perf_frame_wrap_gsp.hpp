/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

#include "esp_gsp.h"

// GSP-side flush-layer counters exposed by perf_frame_wrap_gsp.cpp (linked
// only into the GSP build, together with the --wrap esp_lcd_panel_draw_bitmap
// shim). The wrap counters run on the GSP render task; readers on the carrier
// task take window deltas for fps / flush_rate derivations.
//
// Accounting rule: esp_lcd_panel_draw_bitmap takes half-open coordinates
// (x_end/y_end exclusive), and the valid-frame counters (flush_count,
// px_total, frame_count, the latency endpoint) count a draw only after the
// panel call returned ESP_OK on a non-empty region — a failed or empty submit
// commits nothing and never closes a first-frame window. flushes_attempted
// counts every submit on the same return as the accept (record-only,
// diagnostics), so a call that straddles a sample window belongs entirely
// to the window where it completed. us_total accumulates the real call's
// wall time for every submit.
void perf_gsp_wrap_reset_window();
uint64_t perf_gsp_flushes_attempted();
uint64_t perf_gsp_flush_count();
uint64_t perf_gsp_frame_count();
uint64_t perf_gsp_px_total();
uint64_t perf_gsp_us_total();

namespace brookesia::perf_eval {

// Per-tap frame-source window (the P1 drift analysis's verification plan,
// items 1-2): the driver opens the window on the carrier task when the tap
// window starts and closes it when the tap's endpoints have been collected;
// the close returns the deltas that accumulated inside the window. The wrap
// side stays untouched — open/close are plain relaxed loads of the same
// counters the fps derivations read, so the instrumented path stays
// lock-free and allocation-free. render_busy_delta_us comes from
// esp_gsp_render_stats() on the bench session's handle (cumulative per
// handle, diffed between the two calls); -1 marks an unavailable reading
// (null handle, session gone between open and close).
struct GspTapWindow {
    uint64_t flush_delta;       // draw_bitmap calls inside the window
    uint64_t px_delta;          // pixels written inside the window
    uint64_t us_total_delta;    // draw_bitmap wall time inside the window
    int64_t render_busy_delta_us; // render-task frame production time, -1 = unavailable
};

// Snapshots the window anchor (wrap counters + esp_gsp_render_stats busy).
void perf_gsp_tap_window_open(esp_gsp_handle_t handle);

// Returns the deltas since the matching perf_gsp_tap_window_open() call.
// Only the carrier task calls these, one open per close.
GspTapWindow perf_gsp_tap_window_close(esp_gsp_handle_t handle);

} // namespace brookesia::perf_eval
