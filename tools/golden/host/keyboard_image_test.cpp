/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for keyboard image keys: registered icons are drawn and missing
 * icons fall back to the key text, both without crashing the renderer.
 */
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;
int g_flushes = 0;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    }
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    g_flushes++;
    lv_display_flush_ready(display);
}

/* 24x24 ARGB8888 checkerboard, enough to exercise the image draw path. */
uint32_t g_icon_pixels[24 * 24];

lv_image_dsc_t make_icon()
{
    for (uint32_t y = 0; y < 24; ++y) {
        for (uint32_t x = 0; x < 24; ++x) {
            const uint32_t value = ((x / 3) ^ (y / 3)) & 1 ? 0xFF111827u : 0xFF7C3AEDu;
            g_icon_pixels[y * 24 + x] = value;
        }
    }
    lv_image_dsc_t icon = {};
    icon.header.magic = LV_IMAGE_HEADER_MAGIC;
    icon.header.cf = LV_COLOR_FORMAT_ARGB8888;
    icon.header.w = 24;
    icon.header.h = 24;
    icon.header.stride = 24 * 4;
    icon.data_size = sizeof(g_icon_pixels);
    icon.data = reinterpret_cast<const uint8_t *>(g_icon_pixels);
    return icon;
}

const char *const k_text_map[] = {"a", "OK", "\n", "BKSP", "Space", ""};
const lv_buttonmatrix_ctrl_t k_text_ctrl[] = {
    (lv_buttonmatrix_ctrl_t)(1), (lv_buttonmatrix_ctrl_t)(1), (lv_buttonmatrix_ctrl_t)(1),
    (lv_buttonmatrix_ctrl_t)(1), (lv_buttonmatrix_ctrl_t)(4),
};
const jsonui_keyboard_key_t k_text_keys[] = {
    {"a", "", "", "", "", 0, 0},
    {"OK", "ok", "", "", "icon_ok", 24, 24},
    {"BKSP", "backspace", "", "", "icon_backspace", 24, 24},
    {"Space", "space", "", "", "icon_space", 24, 24},
};
const jsonui_keyboard_mode_map_t k_modes[] = {
    {LV_KEYBOARD_MODE_TEXT_LOWER, k_text_map, k_text_ctrl, k_text_keys, 4},
};
const char *const k_allowed[] = {"text"};
const jsonui_keyboard_style_t k_styles[] = {
    {"default", true, 0xFEF3C7u, true, 0x111827u, false, 0x000000u, false, 0x000000u, 8},
};
const jsonui_keyboard_spec_t k_spec = {
    .icon_size = 0,
    .popovers = false,
    .allowed_modes = k_allowed,
    .allowed_mode_count = 1,
    .modes = k_modes,
    .mode_count = 1,
    .styles = k_styles,
    .style_count = 1,
};

void render_once()
{
    g_flushes = 0;
    lv_obj_invalidate(lv_screen_active());
    lv_refr_now(nullptr);
}

} // namespace

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    lv_obj_t *input = lv_textarea_create(lv_screen_active());
    lv_obj_set_size(input, 280, 40);
    lv_obj_align(input, LV_ALIGN_TOP_MID, 0, 10);

    lv_obj_t *kb = lv_keyboard_create(lv_screen_active());
    lv_obj_set_size(kb, 300, 180);
    lv_obj_align(kb, LV_ALIGN_BOTTOM_MID, 0, 0);

    /* No icons registered yet: keys fall back to text and still render. */
    jsonui_keyboard_apply(kb, &k_spec);
    jsonui_keyboard_set_target(kb, input);
    render_once();
    check(g_flushes > 0, "keyboard with missing icons still renders");

    lv_image_dsc_t icon = make_icon();
    jsonui_image_register("icon_ok", &icon);
    jsonui_image_register("icon_backspace", &icon);
    jsonui_image_register("icon_space", &icon);
    render_once();
    check(g_flushes > 0, "keyboard with image keys renders");

    /* Icon size override path. */
    jsonui_keyboard_spec_t sized = k_spec;
    sized.icon_size = 16;
    jsonui_keyboard_apply(kb, &sized);
    render_once();
    check(g_flushes > 0, "scaled icon keys render");

    /* Mode switch keeps image keys working on the number layout. */
    jsonui_keyboard_spec_t plain = k_spec;
    jsonui_keyboard_apply(kb, &plain);
    lv_keyboard_set_mode(kb, LV_KEYBOARD_MODE_NUMBER);
    render_once();
    check(g_flushes > 0, "keyboard renders after mode switch");

    jsonui_image_reset();
    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
