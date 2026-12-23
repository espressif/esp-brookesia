/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * LVGL heap/object counting probe. See memory_probe.hpp for the contract.
 *
 * This file is compiled into brookesia_gui_lvgl unconditionally:
 *   - with LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM it also provides the LVGL
 *     allocator core (lv_malloc_core/lv_free_core/...) and counts live/peak
 *     bytes, so `heap_used` is a real allocator number;
 *   - with LV_STDLIB_CLIB it never invents numbers: memory_probe_print() emits
 *     only the `no_data=LV_STDLIB_CLIB` declaration.
 */
#include "brookesia/gui_lvgl/memory_probe.hpp"

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>

#include "lvgl.h"

namespace {

#if LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
constexpr const char *kMonitorName = "counting";
#elif LV_USE_STDLIB_MALLOC == LV_STDLIB_BUILTIN
constexpr const char *kMonitorName = "builtin";
#else
constexpr const char *kMonitorName = nullptr;
#endif

constexpr bool kCountingAvailable = kMonitorName != nullptr;

std::atomic<std::size_t> g_heap_live{0};
std::atomic<std::size_t> g_heap_peak{0};

#if LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
std::atomic<std::size_t> g_live_blocks {0};

// Bytes and block counts are accounted separately on purpose: realloc() resizes
// an existing block, so it changes bytes only and must never move the block
// count. Coupling the two (the earlier account_alloc()/account_free() pair)
// left a ghost block behind for every growing realloc, which made
// lv_mem_monitor_t::used_cnt drift and poisoned any no-growth judgement that
// reads it.
void account_bytes_alloc(std::size_t size)
{
    const std::size_t live = g_heap_live.fetch_add(size) + size;
    std::size_t peak = g_heap_peak.load();
    while (live > peak && !g_heap_peak.compare_exchange_weak(peak, live)) {
    }
}

void account_bytes_free(std::size_t size)
{
    g_heap_live.fetch_sub(size);
}

void account_block_alloc()
{
    g_live_blocks.fetch_add(1);
}

void account_block_free()
{
    g_live_blocks.fetch_sub(1);
}
#endif // LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM

} // namespace

namespace esp_brookesia::gui::lvgl {
namespace {

std::uint32_t count_object_tree(const lv_obj_t *object)
{
    if (object == nullptr) {
        return 0;
    }
    std::uint32_t count = 1;
    const std::uint32_t children = lv_obj_get_child_count(object);
    for (std::uint32_t index = 0; index < children; ++index) {
        count += count_object_tree(lv_obj_get_child(object, static_cast<std::int32_t>(index)));
    }
    return count;
}

std::uint32_t count_display_objects()
{
    std::uint32_t total = 0;
    for (lv_display_t *display = lv_display_get_next(nullptr); display != nullptr;
            display = lv_display_get_next(display)) {
        total += count_object_tree(lv_display_get_screen_active(display));
        total += count_object_tree(lv_display_get_layer_bottom(display));
        total += count_object_tree(lv_display_get_layer_top(display));
        total += count_object_tree(lv_display_get_layer_sys(display));
    }
    return total;
}

} // namespace

bool memory_probe_counting_available()
{
    return kCountingAvailable;
}

MemoryProbeSample memory_probe_sample()
{
    MemoryProbeSample sample{};
    sample.objects = count_display_objects();
    if constexpr (LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM) {
        sample.monitor = kMonitorName;
        sample.heap_used = g_heap_live.load();
        sample.heap_peak = g_heap_peak.load();
    } else if constexpr (LV_USE_STDLIB_MALLOC == LV_STDLIB_BUILTIN) {
        // LVGL's built-in allocator publishes used/peak bytes; a zero-sized
        // monitor means no heap is available yet, so it stays no-data.
        lv_mem_monitor_t monitor{};
        lv_mem_monitor(&monitor);
        if (monitor.total_size > 0) {
            sample.monitor = kMonitorName;
            sample.heap_used = monitor.total_size - monitor.free_size;
            sample.heap_peak = monitor.max_used;
        }
    }
    return sample;
}

int memory_probe_print(const char *context, const char *task, unsigned stack_hwm_words)
{
    if (context == nullptr ||
            (std::strcmp(context, "before") != 0 && std::strcmp(context, "after") != 0)) {
        return -1;
    }
    const char *name = (task == nullptr || task[0] == '\0') ? "unknown" : task;
    const MemoryProbeSample sample = memory_probe_sample();
    if (sample.monitor != nullptr) {
        std::printf("LVGL_PROBE v=1 monitor=%s context=%s heap_used=%zu heap_peak=%zu "
                    "objects=%u task=%s stack_hwm=%u\n",
                    sample.monitor, context, sample.heap_used, sample.heap_peak,
                    static_cast<unsigned>(sample.objects), name, stack_hwm_words);
    } else {
        std::printf("LVGL_PROBE v=1 monitor=clib context=%s no_data=LV_STDLIB_CLIB\n", context);
    }
    std::fflush(stdout);
    return 0;
}

} // namespace esp_brookesia::gui::lvgl

#if LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
/*
 * LVGL allocator core for LV_STDLIB_CUSTOM. Each block carries its own size so
 * heap_used/heap_peak are exact allocator numbers, not estimates. These symbols
 * are only required (and only defined here) for the CUSTOM stdlib setting; the
 * default CLIB build keeps LVGL's own src/stdlib/clib implementation.
 */
namespace {

struct alignas(std::max_align_t) AllocHeader {
    std::size_t size;
};

} // namespace

extern "C" {

    void lv_mem_init(void)
    {
    }

    void lv_mem_deinit(void)
    {
    }

    lv_mem_pool_t lv_mem_add_pool(void *mem, size_t bytes)
    {
        LV_UNUSED(mem);
        LV_UNUSED(bytes);
        return nullptr;
    }

    void lv_mem_remove_pool(lv_mem_pool_t pool)
    {
        LV_UNUSED(pool);
    }

    void *lv_malloc_core(size_t size)
    {
        if (size > std::numeric_limits<std::size_t>::max() - sizeof(AllocHeader)) {
            return nullptr;
        }
        auto *header = static_cast<AllocHeader *>(std::malloc(sizeof(AllocHeader) + size));
        if (header == nullptr) {
            return nullptr;
        }
        header->size = size;
        account_bytes_alloc(size);
        account_block_alloc();
        return header + 1;
    }

    void *lv_realloc_core(void *data, size_t new_size)
    {
        if (data == nullptr) {
            return lv_malloc_core(new_size);
        }
        if (new_size > std::numeric_limits<std::size_t>::max() - sizeof(AllocHeader)) {
            return nullptr;
        }
        auto *header = static_cast<AllocHeader *>(data) - 1;
        const std::size_t old_size = header->size;
        auto *resized = static_cast<AllocHeader *>(std::realloc(header, sizeof(AllocHeader) + new_size));
        if (resized == nullptr) {
            return nullptr;
        }
        resized->size = new_size;
        // One block before, one block after: only the byte counters move.
        if (new_size >= old_size) {
            account_bytes_alloc(new_size - old_size);
        } else {
            account_bytes_free(old_size - new_size);
        }
        return resized + 1;
    }

    void lv_free_core(void *data)
    {
        if (data == nullptr) {
            return;
        }
        auto *header = static_cast<AllocHeader *>(data) - 1;
        account_bytes_free(header->size);
        account_block_free();
        std::free(header);
    }

    void lv_mem_monitor_core(lv_mem_monitor_t *mon)
    {
        if (mon == nullptr) {
            return;
        }
        const std::size_t live = g_heap_live.load();
        const std::size_t peak = g_heap_peak.load();
        const std::size_t blocks = g_live_blocks.load();
        mon->total_size = peak;
        mon->free_cnt = 0;
        mon->free_size = peak - live;
        mon->free_biggest_size = peak - live;
        mon->used_cnt = blocks;
        mon->max_used = peak;
        mon->used_pct = peak == 0 ? 0 : static_cast<uint8_t>(live * 100 / peak);
        mon->frag_pct = 0;
    }

    lv_result_t lv_mem_test_core(void)
    {
        return LV_RESULT_OK;
    }

} // extern "C"
#endif // LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
