/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "perf_trace.h"

#if PANEL_PERF_TRACE

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "lvgl.h"

namespace {

constexpr uint32_t kPeriodMs = 5000;
constexpr const char *kTag = "panel_perf";

uint32_t g_samples = 0;
uint64_t g_frame_total_us = 0;

void sample(lv_timer_t *)
{
    const int64_t begin = esp_timer_get_time();
    /* A forced full refresh is the pessimistic frame cost: every visible
     * widget redraws. Timer callbacks run inside lv_timer_handler, which is
     * the LVGL task context, so forcing a refresh here is safe. */
    lv_refr_now(nullptr);
    const int64_t end = esp_timer_get_time();
    const uint64_t frame_us = static_cast<uint64_t>(end - begin);
    g_frame_total_us += frame_us;
    ++g_samples;
    const uint64_t avg_us = g_frame_total_us / g_samples;
    ESP_LOGI(kTag,
             "PERF frame_us=%llu avg_us=%llu redraw=%u heap_free=%u heap_min=%u psram_free=%u",
             static_cast<unsigned long long>(frame_us),
             static_cast<unsigned long long>(avg_us),
             static_cast<unsigned>(g_samples),
             static_cast<unsigned>(esp_get_free_heap_size()),
             static_cast<unsigned>(esp_get_minimum_free_heap_size()),
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)));
}

} // namespace

void perf_trace_start()
{
    lv_timer_create(sample, kPeriodMs, nullptr);
}

#endif // PANEL_PERF_TRACE
