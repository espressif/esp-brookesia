/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// Default worker priority still gets one legal step above it. A worker
// already at configMAX_PRIORITIES - 1 does not, and the helper must not
// hand back the illegal worker + 1 value that xTaskCreate would clamp.
#include "perf_sample_priority.hpp"

#include <cstdio>

namespace {

int fail(const char *what)
{
    std::fprintf(stderr, "sample_priority_test: %s\n", what);
    return 1;
}

} // namespace

int main()
{
    using brookesia::perf_eval::sample_priority_above;
    // ESP-IDF 6.0 and 6.2 FreeRTOSConfig.h set configMAX_PRIORITIES to 25,
    // so the highest legal task priority is 24. The system worker default
    // is BROOKESIA_SYSTEM_CORE_WORKER_PRIORITY 10.
    constexpr unsigned kMaxPriorities = 25;
    constexpr unsigned kDefaultWorker = 10;
    constexpr unsigned kHighestLegal = kMaxPriorities - 1U;

    unsigned priority = 99;
    if (!sample_priority_above(kDefaultWorker, kMaxPriorities, &priority) || priority != kDefaultWorker + 1U) {
        return fail("default worker did not yield worker + 1");
    }
    if (priority >= kMaxPriorities) {
        return fail("default sample priority is not legal");
    }

    // One below the ceiling is still a legal step: 23 -> 24.
    priority = 99;
    if (!sample_priority_above(kHighestLegal - 1U, kMaxPriorities, &priority) || priority != kHighestLegal) {
        return fail("worker at configMAX_PRIORITIES - 2 lost its legal step");
    }

    // The ceiling itself has no step above it. The out-parameter must stay
    // untouched, so a caller cannot pass 25 into xTaskCreate by mistake.
    priority = 99;
    if (sample_priority_above(kHighestLegal, kMaxPriorities, &priority)) {
        return fail("worker at configMAX_PRIORITIES - 1 was accepted");
    }
    if (priority != 99) {
        return fail("rejected call wrote a priority");
    }

    priority = 99;
    if (sample_priority_above(kHighestLegal + 8U, kMaxPriorities, &priority) || priority != 99) {
        return fail("worker above the ceiling was accepted");
    }
    if (sample_priority_above(kDefaultWorker, kMaxPriorities, nullptr)) {
        return fail("null out-parameter was accepted");
    }
    if (sample_priority_above(0U, 1U, &priority)) {
        return fail("configMAX_PRIORITIES below 2 was accepted");
    }

    std::printf("PRIORITY_OK\n");
    return 0;
}
