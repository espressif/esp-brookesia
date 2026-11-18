/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

// Shared latency endpoint for the bake-off's common suite (values fixed by the bake-off scenario contract
// note A): every latency metric on both backends measures from the request to
// the first pixel-bearing flush that completes afterwards. On the LVGL build
// the endpoint is the FrameProbe's FLUSH_FINISH handler in
// perf_frame_probe.cpp; on the GSP build it is the --wrap
// esp_lcd_panel_draw_bitmap shim in perf_frame_wrap_gsp.cpp. Exactly one of
// the two translation units is linked per build, so both provide this API.
//
// Instrumentation rule (v1.8 section 3.1): the callers run on the carrier
// task, the endpoints run on the backend's render path — everything is a
// relaxed atomic store or load, no locks, no allocation.
namespace brookesia::perf_eval {

// Records the request timestamp and clears the pending endpoint.
void frame_latency_arm();

// Returns the elapsed milliseconds from the arm to the first px>0 flush that
// completed after it, or -1.0 while that flush has not happened yet. A
// successful collect disarms; a -1 return keeps the arm live so a polling
// driver can call again until its own timeout.
double frame_latency_collect_ms();

// Drops a pending measurement without consuming it.
void frame_latency_cancel();

} // namespace brookesia::perf_eval
