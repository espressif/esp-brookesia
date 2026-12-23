/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host resource-lifecycle test for the JSON UI AOT resource layer
 * (jsonui_image_*; generated `<doc>_resource_load`; preload eager/lazy/ondemand
 * classification is produced by emit_resources and validated separately).
 *
 * Verifies, per docs/jsonui_platform_development/03 §3.3 + §5.3 and
 * POC-DATA-TARGET / DR-05:
 *   - registration ("eager"/lazy load) makes a handle resolve;
 *   - release (jsonui_image_reset) invalidates the handle (get -> NULL);
 *   - lazy loader triggers on first use and re-registers;
 *   - `<doc>_resource_load` returns false for NULL/unknown ids (missing
 *     resource is detectable / fail-fast, not silently faked);
 *   - 10 load/release rounds leave no live handle;
 *   - numeric no-growth is PASS only when LVGL publishes a usable heap metric,
 *     otherwise it is NO_DATA/INCOMPLETE (never inferred from zero counters);
 *   - generated `<doc>_resource_load` exists and rejects unknown ids.
 *
 * Build-only / host. No device. No JSON runtime linked.
 */
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>

#include "lvgl.h"

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "heap_metric_criteria.hpp"

/* Generated from tools/jsonui_codegen/samples/image (jsonui_aot_only_image). */
extern "C" bool image_resource_load(const char *id);

namespace {

int g_failures = 0;
int g_incomplete = 0;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    }
}

void incomplete(const char *message)
{
    std::printf("[INCOMPLETE] %s\n", message);
    g_incomplete++;
}

/* 1x1 RGB565 image; pixel storage is caller-owned, registry only borrows it. */
uint8_t g_pixel[2] = {0, 0};
lv_image_dsc_t g_dsc = {};

void make_dsc()
{
    std::memset(&g_dsc, 0, sizeof(g_dsc));
    g_dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
    g_dsc.header.cf = LV_COLOR_FORMAT_RGB565;
    g_dsc.header.w = 1;
    g_dsc.header.h = 1;
    g_dsc.header.stride = 2;
    g_dsc.data = g_pixel;
    g_dsc.data_size = sizeof(g_pixel);
}

size_t heap_used()
{
    lv_mem_monitor_t mon {};
    lv_mem_monitor(&mon);
    /* no-growth is measured in bytes (total - free), not in block counts.
     * used_cnt is not used: it is unreliable until the allocator realloc
     * accounting is corrected, and a zero used_cnt is not evidence of no use. */
    return jsonui_resource_criteria::used_bytes(mon.total_size, mon.free_size);
}

bool heap_metric_available()
{
    lv_mem_monitor_t mon {};
    lv_mem_monitor(&mon);
    /* Runtime criterion: has the monitor published usable numbers? The old
     * #if !LV_USE_MEM_MONITOR compile switch was wrong because that macro is a
     * screen widget only built for LV_STDLIB_BUILTIN and is 0 for CLIB/CUSTOM.
     * total_size > 0 means numbers were published; used_cnt is deliberately
     * NOT required. Under CLIB the monitor stays zero-filled -> NO_DATA. */
    return jsonui_resource_criteria::metric_usable(mon.total_size, mon.free_size);
}

bool lazy_loader(const char *id)
{
    if (id != nullptr && std::strcmp(id, "lazy_logo") == 0) {
        jsonui_image_register("lazy_logo", &g_dsc);
        return true;
    }
    return false;
}

void test_load_release()
{
    jsonui_image_reset();
    check(jsonui_image_get("logo") == nullptr, "unknown id resolves to NULL before load");
    jsonui_image_register("logo", &g_dsc);
    check(jsonui_image_get("logo") == &g_dsc, "registered id resolves to handle (load)");
    jsonui_image_reset(); /* release */
    check(jsonui_image_get("logo") == nullptr, "after release handle is invalid (get -> NULL)");
    check(jsonui_image_get(nullptr) == nullptr, "NULL id resolves to NULL");
}

void test_missing_resource_fail_fast()
{
    jsonui_image_reset();
    check(jsonui_image_get("definitely_missing") == nullptr, "missing resource is NULL, not faked");
    check(jsonui_image_get("") == nullptr, "empty id is NULL");
    check(!image_resource_load(nullptr), "generated resource_load rejects NULL id");
    check(!image_resource_load("definitely_missing"), "generated resource_load rejects unknown id");
}

void test_lazy()
{
    jsonui_image_reset();
    jsonui_image_set_lazy_loader(lazy_loader);
    check(jsonui_image_get("lazy_logo") == &g_dsc, "lazy loader registers on first use");
    check(jsonui_image_get("lazy_logo") == &g_dsc, "lazy-registered id resolves on second use");
    jsonui_image_reset();
    check(jsonui_image_get("lazy_logo") == nullptr, "reset clears lazy loader + registry");
}

void test_ten_rounds_no_growth()
{
    jsonui_image_reset();
    /* Warm up allocator state, then measure a stable baseline. */
    jsonui_image_register("logo", &g_dsc);
    jsonui_image_reset();
    const size_t before = heap_used();
    size_t peak_after_warmup = before;

    for (int round = 0; round < 10; ++round) {
        jsonui_image_register("logo", &g_dsc);
        (void)jsonui_image_get("logo");
        jsonui_image_reset();
        const size_t now = heap_used();
        if (round == 0) {
            peak_after_warmup = now; /* allocator may retain a freed block once */
        }
    }
    const size_t after = heap_used();
    std::printf("heap metric before=%zu after=%zu (peak_after_warmup=%zu)\n",
                before, after, peak_after_warmup);
    if (heap_metric_available()) {
        check(after <= before, "10 load/release rounds: no LVGL heap growth vs baseline");
    } else {
        incomplete("10-round numeric no-growth: NO_DATA (LVGL heap monitor unavailable)");
    }
    check(jsonui_image_get("logo") == nullptr, "after 10 rounds no live handle remains");
}

#if LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
void test_custom_allocator_overflow_safety()
{
    const size_t before = heap_used();
    const size_t overflow_size = std::numeric_limits<size_t>::max();
    check(lv_malloc(overflow_size) == nullptr, "lv_malloc rejects size_t overflow");
    check(heap_used() == before, "failed overflow lv_malloc leaves heap_used unchanged");

    void *block = lv_malloc(64);
    check(block != nullptr, "baseline allocation succeeds before overflow realloc");
    if (block != nullptr) {
        std::memset(block, 0x5A, 64);
        const size_t with_block = heap_used();
        check(lv_realloc(block, overflow_size) == nullptr, "lv_realloc rejects size_t overflow");
        check(heap_used() == with_block, "failed overflow lv_realloc leaves heap_used unchanged");
        check(static_cast<const uint8_t *>(block)[0] == 0x5A &&
              static_cast<const uint8_t *>(block)[63] == 0x5A,
              "failed overflow lv_realloc preserves original block contents");
        lv_free(block);
    }
    check(heap_used() == before, "freeing original block restores heap_used");
}
#endif

} // namespace

int main()
{
    lv_init();
    make_dsc();

    test_load_release();
    test_missing_resource_fail_fast();
    test_lazy();
    test_ten_rounds_no_growth();
#if LV_USE_STDLIB_MALLOC == LV_STDLIB_CUSTOM
    test_custom_allocator_overflow_safety();
#endif

    jsonui_image_reset();

    if (g_failures != 0) {
        std::printf("resource_test: %d FAILURE(S), %d INCOMPLETE\n", g_failures, g_incomplete);
        return 1;
    }
    if (g_incomplete != 0) {
        std::printf("resource_test: FUNCTIONAL PASS, %d INCOMPLETE metric(s)\n", g_incomplete);
        return 2;
    }
    std::printf("resource_test: ALL PASS\n");
    return 0;
}
