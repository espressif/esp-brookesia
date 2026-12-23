/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host lifecycle test for the MARS-7 / T4 `control_center` template.
 *
 * Creates and destroys the AOT page 10 rounds and checks:
 *   - `<screen>_page_create(parent)` returns a page with children each round;
 *   - deleting the page leaves no child behind on the active screen;
 *   - live heap bytes do not grow across the 10 rounds.
 *
 * Build-only / host. No device. No JSON runtime linked.
 *
 * The numeric metric only counts live allocations: AddressSanitizer's
 * `__sanitizer_get_current_allocated_bytes` when built with `-fsanitize=address`,
 * otherwise LVGL's own heap monitor. glibc `mallinfo2().uordblks` is deliberately
 * NOT used: freed chunks parked in tcache keep counting as "in use", which looks
 * like growth even when every allocation is freed. Without a real metric the
 * numeric check is INCOMPLETE, never a PASS.
 */
#include <cstdio>
#include <cstdlib>

#if defined(__SANITIZE_ADDRESS__)
extern "C" size_t __sanitizer_get_current_allocated_bytes(void);
#endif

#include "lvgl.h"

#include "jsonui_control_center.h"

namespace {

constexpr int32_t kWidth = 800;
constexpr int32_t kHeight = 480;
constexpr int kDefaultRounds = 10;
uint8_t g_buffer[kWidth * kHeight * 2];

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

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

enum class HeapMetric {
    Sanitizer,
    Lvgl,
    None,
};

HeapMetric heap_metric()
{
#if defined(__SANITIZE_ADDRESS__)
    return HeapMetric::Sanitizer;
#elif LV_USE_MEM_MONITOR
    lv_mem_monitor_t mon {};
    lv_mem_monitor(&mon);
    /* LV_STDLIB_CLIB leaves the monitor untouched; a zero monitor is NO_DATA. */
    if (mon.total_size > 0 && mon.free_size <= mon.total_size && mon.used_cnt > 0) {
        return HeapMetric::Lvgl;
    }
    return HeapMetric::None;
#else
    return HeapMetric::None;
#endif
}

size_t heap_in_use(HeapMetric metric)
{
    switch (metric) {
#if defined(__SANITIZE_ADDRESS__)
    case HeapMetric::Sanitizer:
        return __sanitizer_get_current_allocated_bytes();
#endif
#if LV_USE_MEM_MONITOR
    case HeapMetric::Lvgl: {
        lv_mem_monitor_t mon {};
        lv_mem_monitor(&mon);
        return mon.total_size - mon.free_size;
    }
#endif
    default:
        return 0;
    }
}

bool create_and_destroy_round()
{
    lv_obj_t *screen = lv_screen_active();
    lv_obj_t *page = control_center_page_create(screen);
    bool ok = page != nullptr;
    if (ok) {
        lv_obj_update_layout(page);
        ok = lv_obj_get_child_count(page) > 0;
    }
    if (page != nullptr) {
        lv_obj_delete(page);
    }
    lv_obj_update_layout(screen);
    ok = ok && lv_obj_get_child_count(screen) == 0;
    return ok;
}

} // namespace

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_buffer, nullptr, sizeof(g_buffer), LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    control_center_init(nullptr);

    int rounds = kDefaultRounds;
    if (const char *env = std::getenv("LIFECYCLE_ROUNDS")) {
        const int parsed = std::atoi(env);
        if (parsed > 0) {
            rounds = parsed;
        }
    }
    const HeapMetric metric = heap_metric();

    /* Warm up lazy font/style allocations, then measure a stable baseline. */
    check(create_and_destroy_round(), "warm-up round creates and destroys a page");
    const size_t baseline = heap_in_use(metric);

    bool rounds_ok = true;
    for (int round = 0; round < rounds; ++round) {
        rounds_ok = create_and_destroy_round() && rounds_ok;
        std::printf("round %d heap in use=%zu\n", round + 1, heap_in_use(metric));
    }

    char message[128];
    std::snprintf(message, sizeof(message), "%d rounds create/destroy leave no child on the active screen", rounds);
    check(rounds_ok, message);
    std::snprintf(message, sizeof(message), "after %d rounds the active screen has 0 children", rounds);
    check(lv_obj_get_child_count(lv_screen_active()) == 0, message);

    const size_t after = heap_in_use(metric);
    std::printf("heap metric=%s before=%zu after=%zu\n",
                metric == HeapMetric::Sanitizer ? "asan" : metric == HeapMetric::Lvgl ? "lvgl" : "none",
                baseline, after);
    if (metric == HeapMetric::None) {
        incomplete("no live-heap metric available (build with -fsanitize=address); NOT a PASS");
    } else {
        std::snprintf(message, sizeof(message), "%d rounds create/destroy: no live-heap growth vs baseline", rounds);
        check(after <= baseline, message);
    }

    lv_deinit();

    if (g_failures != 0) {
        std::printf("lifecycle_test: %d FAILURE(S), %d INCOMPLETE\n", g_failures, g_incomplete);
        return 1;
    }
    if (g_incomplete != 0) {
        std::printf("lifecycle_test: FUNCTIONAL PASS, %d INCOMPLETE metric(s)\n", g_incomplete);
        return 2;
    }
    std::printf("lifecycle_test: PASS\n");
    return 0;
}
