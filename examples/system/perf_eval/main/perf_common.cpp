/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "perf_common.hpp"

#include <string>

#include "esp_heap_caps.h"

using brookesia::perf_eval::bench::MetricSet;

std::string core_affinity_json()
{
    return std::string("{\"display_task_core\":") + std::to_string(DISPLAY_CORE) +
           ",\"service_manager_workers\":[" + std::to_string(CONFIG_BROOKESIA_SERVICE_MANAGER_WORKER_0_CORE_ID) +
           "," + std::to_string(CONFIG_BROOKESIA_SERVICE_MANAGER_WORKER_1_CORE_ID) + "," +
           std::to_string(CONFIG_BROOKESIA_SERVICE_MANAGER_WORKER_2_CORE_ID) + "]}";
}

void add_heap_shape_metrics(MetricSet &metrics, uint32_t caps, const HeapShapeKeys &keys)
{
    multi_heap_info_t info;
    heap_caps_get_info(&info, caps);
    double frag_rate_pct = 0.0;
    if (info.total_free_bytes > 0) {
        frag_rate_pct = 100.0 * (1.0 - static_cast<double>(info.largest_free_block) /
                                 static_cast<double>(info.total_free_bytes));
    }
    metrics.add(keys.frag_rate_pct, frag_rate_pct);
    metrics.add(keys.free_block_count, static_cast<double>(info.free_blocks));
    const size_t heap_payload = info.total_free_bytes + info.total_allocated_bytes;
    metrics.add(keys.largest_block_pct,
                heap_payload > 0 ? 100.0 * static_cast<double>(info.largest_free_block) /
                static_cast<double>(heap_payload) : 0.0);
}
