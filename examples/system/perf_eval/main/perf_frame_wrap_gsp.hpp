/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

#include "esp_gsp.h"

#include "perf_flush_account.hpp"

// GSP-side flush-layer counters exposed by perf_frame_wrap_gsp.cpp (linked
// only into the GSP build, together with the --wrap esp_lcd_panel_draw_bitmap
// shim). The wrap counters run on the GSP render task; readers on the carrier
// task take window deltas for fps / flush_rate derivations.
//
// Accounting rule: esp_lcd_panel_draw_bitmap takes half-open coordinates
// (x_end/y_end exclusive), and the valid-frame counters (flush_count,
// px_total, frame_count, the latency endpoint) count a draw only after the
// panel call returned ESP_OK on a non-empty region — a failed or empty submit
// commits nothing and never closes a first-frame window. One LCD return
// publishes attempted, accepted and rejected together (record-only
// diagnostics). A call that straddles a sample window belongs entirely to
// the window where it completed. Readers that derive rejections take one
// perf_gsp_flush_sample(); two separate getter calls are not one snapshot.
// us_total is part of that same publication.
void perf_gsp_wrap_reset_window();
brookesia::perf_eval::PerfFlushTotals perf_gsp_flush_sample();
uint64_t perf_gsp_flushes_attempted();
uint64_t perf_gsp_flush_count();
uint64_t perf_gsp_frame_count();
// Frames whose completion time falls in [start_us, end_us). A late sampler
// does not pull in frames that completed after end_us. False means a completion
// inside the window was still unpublished when the confirm budget ran out;
// *frames is left unchanged and the caller omits the FPS sample.
bool perf_gsp_frames_between(int64_t start_us, int64_t end_us, uint64_t *frames);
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

// Publishes the bench session for scene attribution when identity is still
// the instance the owner has published. A stale handle is rejected. The LCD
// path reads the session only while a request is bound to a scene and that
// borrow is still live. It does not take the session lock.
bool perf_gsp_note_session(esp_gsp_handle_t handle, uint64_t identity, uint32_t *epoch);

// Returns the deltas since the matching perf_gsp_tap_window_open() call.
// Only the carrier task calls these, one open per close.
GspTapWindow perf_gsp_tap_window_close(esp_gsp_handle_t handle);

} // namespace brookesia::perf_eval
