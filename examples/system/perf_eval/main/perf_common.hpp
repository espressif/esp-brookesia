/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <string>

#include "perf_bench.hpp"
#include "perf_suite.hpp"

// The generated build-info header carries the board id stamped at configure
// time; kBoardId is read by emit_metadata() and by both flow entry points.
#include "perf_eval_build_info.h"

// DISPLAY_CORE is shared by core_affinity_json() here and by the LVGL flow's
// task creation sites, so the macro lives in this header instead of one TU.
#ifndef DISPLAY_CORE
#if CONFIG_BROOKESIA_GUI_LVGL_DISPLAY_SOURCE_TASK_CORE_ID >= 0
#define DISPLAY_CORE CONFIG_BROOKESIA_GUI_LVGL_DISPLAY_SOURCE_TASK_CORE_ID
#else
#define DISPLAY_CORE 0
#endif
#endif

// Bounded adapter-lock wait: an unbounded wait can keep a stopping tick task
// alive forever, which would defeat the exit join below.
inline constexpr uint32_t kTickLockTimeoutMs = 100;

inline constexpr const char *kBoardId = PERF_EVAL_BOARD_ID;

// Display constants of the Golden Case board: emit_metadata() and the backend
// flows report them, so they are shared rather than restated per flow.
inline constexpr int32_t kDisplayW = 1024;
inline constexpr int32_t kDisplayH = 600;

// v1.8 section 3.3 heap-shape rows: fragmentation rate, free-block count and
// largest-block share for one heap, from a single heap_caps_get_info() snapshot
// (stack local, no allocation). The largest-block share is taken against the
// whole heap payload (free + allocated); taken against free bytes alone it
// would be the exact complement of the fragmentation rate and carry nothing.
struct HeapShapeKeys {
    const char *frag_rate_pct;
    const char *free_block_count;
    const char *largest_block_pct;
};

inline constexpr HeapShapeKeys kSramShapeKeys {
    "sram_frag_rate_pct", "sram_free_block_count", "sram_largest_block_pct"
};
inline constexpr HeapShapeKeys kPsramShapeKeys {
    "psram_frag_rate_pct", "psram_free_block_count", "psram_largest_block_pct"
};

void add_heap_shape_metrics(brookesia::perf_eval::bench::MetricSet &metrics, uint32_t caps,
                            const HeapShapeKeys &keys);

std::string core_affinity_json();

// Flow entry points, dispatched by app_main() in perf_eval_main.cpp.
// emit_metadata()/emit_metadata_gsp() stay in perf_eval_main.cpp until the
// GSP drivers task branches them; the GSP flow calls the _gsp variant.
void perf_eval_lvgl_main(void *arg);
void perf_eval_gsp_main(void *arg);
void emit_metadata();
void emit_metadata_gsp();
