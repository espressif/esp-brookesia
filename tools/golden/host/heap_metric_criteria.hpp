/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * LVGL-free criteria for the resource-lifecycle numeric no-growth gate.
 * Kept free of any LVGL header so the decision itself can be unit-tested
 * without an LVGL build (see heap_metric_criteria_test.cpp).
 */
#pragma once

#include <cstddef>

namespace jsonui_resource_criteria {

/* LV_STDLIB_CLIB leaves lv_mem_monitor_t zero-filled after lv_init(); that is
 * NO_DATA, not "zero bytes used". A monitor publishes usable numbers only when
 * it reports a non-zero total heap with a consistent free size.
 *
 * used_cnt is deliberately NOT consulted: it is a block count that is not
 * trustworthy until the allocator's realloc accounting is corrected, and it
 * may legitimately be zero when a test path uses no heap blocks at all. */
inline bool metric_usable(std::size_t total_size, std::size_t free_size)
{
    return total_size > 0 && free_size <= total_size;
}

/* no-growth is measured in bytes, not block counts: total - free. */
inline std::size_t used_bytes(std::size_t total_size, std::size_t free_size)
{
    return metric_usable(total_size, free_size) ? total_size - free_size : 0;
}

} // namespace jsonui_resource_criteria
