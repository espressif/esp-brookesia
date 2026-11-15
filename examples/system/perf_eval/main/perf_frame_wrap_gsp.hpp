/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

// GSP-side flush-layer counters exposed by perf_frame_wrap_gsp.cpp (linked
// only into the GSP build, together with the --wrap esp_lcd_panel_draw_bitmap
// shim). The wrap counters run on the GSP render task; readers on the carrier
// task take window deltas for fps / flush_rate derivations.
void perf_gsp_wrap_reset_window();
uint64_t perf_gsp_flush_count();
uint64_t perf_gsp_frame_count();
uint64_t perf_gsp_px_total();
uint64_t perf_gsp_us_total();
