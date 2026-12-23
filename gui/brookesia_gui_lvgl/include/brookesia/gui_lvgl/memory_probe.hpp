/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstddef>
#include <cstdint>

/**
 * @file memory_probe.hpp
 *
 * @brief LVGL heap/object counting probe (resource no-growth evidence).
 *
 * The contract (docs/jsonui_platform_development/03_data_theme_resources_performance.md
 * §8.17, judged by `tools/verification/lvgl_counting_probe.py`) is one line per
 * snapshot:
 *
 *     LVGL_PROBE v=1 monitor=counting context=before heap_used=<n> \
 *     heap_peak=<n> objects=<n> task=<name> stack_hwm=<words>
 *
 * Monitor selection follows the LVGL stdlib setting:
 *   - `LV_STDLIB_CUSTOM`: this component provides the allocator core
 *     (`lv_malloc_core`/`lv_free_core`/...) and counts live/peak bytes, so
 *     `heap_used` is a real allocator number (`monitor=counting`);
 *   - `LV_STDLIB_BUILTIN`: `lv_mem_monitor()` publishes used/peak bytes
 *     (`monitor=builtin`);
 *   - `LV_STDLIB_CLIB`: the probe never invents numbers, it only prints
 *
 *     LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB
 *
 *     and the judge keeps the resource life cycle INCOMPLETE.
 *
 * `objects` is the number of live LVGL objects reachable from every display
 * (active screen + bottom/top/sys layers), so a page that is deleted but still
 * mounted is counted, and a page deleted twice cannot hide.
 *
 * Allocator accounting invariant: byte counters (`heap_used`/`heap_peak`) and
 * the block counter behind `lv_mem_monitor_t::used_cnt` are independent. A
 * growing or shrinking `realloc()` moves bytes only; `used_cnt` changes exactly
 * by `+1` on `malloc()` and `-1` on `free()`, so `used_cnt` returns to its
 * baseline after `malloc -> realloc -> free`. Anything that judges no-growth on
 * `used_cnt` (e.g. `jsonui_resource_test`) can rely on that; the host contract
 * test is `native_launcher_evidence --allocator-selftest`.
 */
namespace esp_brookesia::gui::lvgl {

struct MemoryProbeSample {
    const char *monitor = nullptr;  // "counting" / "builtin"; nullptr = no data
    std::size_t heap_used = 0;      // live LVGL heap bytes (0 when not counting)
    std::size_t heap_peak = 0;      // peak LVGL heap bytes (0 when not counting)
    std::uint32_t objects = 0;      // live LVGL objects in all display trees
};

/** @brief Whether the current build publishes LVGL heap counters. */
bool memory_probe_counting_available();

/** @brief Sample the LVGL heap and object counters without printing. */
MemoryProbeSample memory_probe_sample();

/**
 * @brief Print exactly one `LVGL_PROBE v=1` line for a life cycle context.
 *
 * @param context  `before` or `after` (the judge rejects anything else).
 * @param task     Task that owns the sample, e.g. `lv_adapter`/`gui_worker`/`touch`.
 * @param stack_hwm_words Stack high-water mark of that task in words. On host
 *                        there is no FreeRTOS task; pass the live stack usage
 *                        reported by the harness (documented as such).
 * @return 0 on success (the line was written), -1 on an invalid context.
 */
int memory_probe_print(const char *context, const char *task, unsigned stack_hwm_words);

} // namespace esp_brookesia::gui::lvgl
