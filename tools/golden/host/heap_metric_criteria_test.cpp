/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Direct unit test for the LVGL-free resource-lifecycle criteria. No LVGL
 * header and no LVGL link are needed; compile with the host C++ compiler alone:
 *   g++ -std=c++23 -Itools/golden/host \
 *       tools/golden/host/heap_metric_criteria_test.cpp \
 *       -o build/heap_metric_criteria_test
 *   ./build/heap_metric_criteria_test
 */
#include "heap_metric_criteria.hpp"

#include <cstdio>

namespace {

int g_failures = 0;

void check(bool condition, const char *message)
{
    std::printf("[%s] %s\n", condition ? "PASS" : "FAIL", message);
    if (!condition) {
        ++g_failures;
    }
}

} // namespace

int main()
{
    using namespace jsonui_resource_criteria;

    /* CLIB: monitor stays zero-filled -> NO_DATA (must never become PASS). */
    check(!metric_usable(0, 0), "0/0 -> NO_DATA (total_size == 0)");
    check(used_bytes(0, 0) == 0, "0/0 -> used_bytes 0");

    /* Usable numbers published -> gate is enabled; metric is total - free. */
    check(metric_usable(100, 40), "100/40 -> usable (total_size > 0)");
    check(used_bytes(100, 40) == 60, "100/40 -> used_bytes 60");

    /* Zero used bytes is still a valid metric: no used_cnt > 0 requirement. */
    check(metric_usable(100, 100), "100/100 -> usable without used_cnt > 0");
    check(used_bytes(100, 100) == 0, "100/100 -> used_bytes 0");

    /* Inconsistent monitor -> fail closed. */
    check(!metric_usable(0, 40), "0/40 -> NO_DATA (no total_size)");
    check(!metric_usable(100, 140), "100/140 -> not usable (free > total)");
    check(used_bytes(100, 140) == 0, "100/140 -> used_bytes 0 (fail closed)");

    if (g_failures != 0) {
        std::printf("heap_metric_criteria_test: %d FAILURE(S)\n", g_failures);
        return 1;
    }
    std::printf("heap_metric_criteria_test: ALL PASS\n");
    return 0;
}
