/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// The LVGL sample task has to run one step above the system worker, because
// screen mount does not yield. FreeRTOS treats a priority at or above
// configMAX_PRIORITIES as illegal: xTaskCreate asserts, and with assertions
// disabled the kernel clamps the value back to the highest legal priority.
// A worker that already sits there leaves no legal step above it, so the
// caller must refuse to create the task instead of passing worker + 1.
#pragma once

namespace brookesia::perf_eval {

// max_priorities is configMAX_PRIORITIES. Legal priorities are
// 0 .. max_priorities - 1. On success, *priority is worker + 1 and is still
// inside that range. On failure *priority is left unchanged.
inline bool sample_priority_above(unsigned worker, unsigned max_priorities, unsigned *priority)
{
    if (priority == nullptr || max_priorities < 2U || worker >= max_priorities - 1U) {
        return false;
    }
    *priority = worker + 1U;
    return true;
}

} // namespace brookesia::perf_eval
