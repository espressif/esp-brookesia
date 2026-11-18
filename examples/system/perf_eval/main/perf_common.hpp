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

// Display size of the benchmark target: emit_metadata() and the backend flows
// report them, so they are shared rather than restated per flow. The values
// follow the board fragment (1024x600 on the P4 Golden Case boards, 800x480 on
// the S31 Korvo1 board); the scene corpora are sized to match per board.
inline constexpr int32_t kDisplayW = CONFIG_PERF_EVAL_DISPLAY_WIDTH;
inline constexpr int32_t kDisplayH = CONFIG_PERF_EVAL_DISPLAY_HEIGHT;

// Touch driver of the benchmark target, read by both metadata emitters so the
// cross parity gate's whole-object touch comparison passes on every board:
// the P4 Golden Case boards carry a GT911, the S31 Korvo1 board a GT1151
// (the board device setup instantiates the matching esp_lcd_touch chip).
// The first configure pass (no sdkconfig yet) takes the GT911 branch with
// the P4 default, same as the board selection symbols above.
#if CONFIG_ESP_BOARD_ESP32_S31_KORVO1
inline constexpr const char *kTouchDriver = "gt1151";
#else
inline constexpr const char *kTouchDriver = "gt911";
#endif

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

// Common-suite benchmark drivers (the bake-off scenario contract), LVGL-only, defined
// in perf_scenarios_lvgl.cpp and called from perf_eval_lvgl.cpp after the
// legacy steady_state block. Each driver owns its app/document sessions so it
// does not depend on the flow's locals; sys is the started System. Emitter and
// MetricSet come from perf_bench.hpp above.
namespace esp_brookesia::system::core {
class System;
}

namespace brookesia::perf_eval {
void run_lvgl_startup(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                      bench::MetricSet &ms);
void run_lvgl_scene_cycle(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                          bench::MetricSet &ms);
void run_lvgl_open_fixed(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                         bench::MetricSet &ms);
void run_lvgl_push_load(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                        bench::MetricSet &ms);
void run_lvgl_push_ladder(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                          bench::MetricSet &ms);
void run_lvgl_mixed_load(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                         bench::MetricSet &ms);

// GSP common-suite drivers (the bake-off scenario contract), defined in
// perf_scenarios_gsp.cpp and called from perf_eval_gsp.cpp in the exam order.
// The GSP implementations of lifecycle_leak / feedback_delay / steady_state
// are the shared scenarios' GSP side; app_session_cycle is gsp_only.
void run_gsp_startup(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                     bench::MetricSet &ms);
void run_gsp_scene_cycle(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                         bench::MetricSet &ms);
void run_gsp_open_fixed(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                        bench::MetricSet &ms);
void run_gsp_lifecycle_leak(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                            bench::MetricSet &ms);
void run_gsp_push_load(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                       bench::MetricSet &ms);
void run_gsp_push_ladder(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                         bench::MetricSet &ms);
void run_gsp_mixed_load(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                        bench::MetricSet &ms);
void run_gsp_feedback_delay(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                            bench::MetricSet &ms);
void run_gsp_steady_state(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                          bench::MetricSet &ms);
void run_gsp_app_session_cycle(esp_brookesia::system::core::System &sys, bench::Emitter &em,
                               bench::MetricSet &ms);
} // namespace brookesia::perf_eval
