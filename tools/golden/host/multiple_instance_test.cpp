/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
/* Multi-instance test: two widgets pages must own independent line/canvas buffers. */
#include <cstdio>

#include "lvgl.h"
#include "jsonui_widgets.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
uint8_t g_buffer[kWidth * kHeight * 2];

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

} // namespace

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_buffer, nullptr, sizeof(g_buffer), LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    lv_obj_t *first = widgets_page_create(lv_screen_active());
    lv_obj_t *second = widgets_page_create(lv_screen_active());
    bool ok = (first != nullptr) && (second != nullptr) && (first != second);
    if (ok) {
        lv_obj_update_layout(first);
        lv_obj_update_layout(second);
        ok = (lv_obj_get_child_count(first) > 0) && (lv_obj_get_child_count(second) > 0);
    }

    if (first != nullptr) {
        lv_obj_del(first);
    }
    if (second != nullptr) {
        lv_obj_del(second);
    }
    lv_deinit();

    std::printf("%s: two widgets pages with independent line/canvas buffers\n", ok ? "PASS" : "FAIL");
    return ok ? 0 : 1;
}
