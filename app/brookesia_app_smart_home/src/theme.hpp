/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

#include "lvgl.h"

namespace esp_brookesia::app::smart_home {

/* Design tokens parsed from layout.json plus a small set of globally reused
 * lv_style_t objects. Sharing styles across every card keeps RAM flat and the
 * look consistent; per-card code only overrides what is genuinely unique. */
struct Theme {
    uint32_t bg = 0x121212;
    uint32_t card = 0x262626;
    uint32_t border = 0x3D3D3D;
    uint32_t primary = 0xFFA726;
    uint32_t primary_light = 0xFFE082;
    uint32_t text = 0xFFFFFF;
    uint32_t text_sec = 0xE0E0E0;
    uint32_t text_ter = 0xBDBDBD;
    uint32_t success = 0x69F0AE;
    uint32_t off = 0x78909C;
    int card_radius = 12;
    lv_opa_t card_opa = LV_OPA_COVER;

    lv_style_t style_card;
    lv_style_t style_flat;
    lv_style_t style_title;
    lv_style_t style_value;
    lv_style_t style_btn_primary;
    lv_style_t style_btn_neutral;
    bool styles_built = false;

    /* (Re)build the shared styles from the current tokens. Call only while no
     * live object references the styles (before page build / after teardown). */
    void build_styles();
    void reset_styles();

    lv_color_t color(uint32_t hex) const
    {
        return lv_color_hex(hex);
    }
};

} // namespace esp_brookesia::app::smart_home
