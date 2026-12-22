/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "theme.hpp"

namespace esp_brookesia::app::smart_home {

void Theme::build_styles()
{
    reset_styles();

    lv_style_init(&style_card);
    lv_style_set_bg_color(&style_card, color(card));
    lv_style_set_bg_opa(&style_card, card_opa);
    lv_style_set_radius(&style_card, card_radius);
    lv_style_set_border_width(&style_card, 1);
    lv_style_set_border_color(&style_card, color(border));
    lv_style_set_pad_all(&style_card, 14);
    lv_style_set_pad_row(&style_card, 6);

    lv_style_init(&style_flat);
    lv_style_set_bg_opa(&style_flat, LV_OPA_TRANSP);
    lv_style_set_border_width(&style_flat, 0);
    lv_style_set_pad_all(&style_flat, 0);
    lv_style_set_radius(&style_flat, 0);

    lv_style_init(&style_title);
    lv_style_set_text_font(&style_title, &lv_font_montserrat_14);
    lv_style_set_text_color(&style_title, color(text_sec));

    lv_style_init(&style_value);
    lv_style_set_text_font(&style_value, &lv_font_montserrat_28);
    lv_style_set_text_color(&style_value, color(text));

    lv_style_init(&style_btn_primary);
    lv_style_set_bg_color(&style_btn_primary, color(primary));
    lv_style_set_bg_opa(&style_btn_primary, LV_OPA_COVER);
    lv_style_set_radius(&style_btn_primary, 8);
    lv_style_set_border_width(&style_btn_primary, 0);
    lv_style_set_shadow_width(&style_btn_primary, 0);
    lv_style_set_text_color(&style_btn_primary, color(bg));

    lv_style_init(&style_btn_neutral);
    lv_style_set_bg_color(&style_btn_neutral, color(border));
    lv_style_set_bg_opa(&style_btn_neutral, LV_OPA_COVER);
    lv_style_set_radius(&style_btn_neutral, 8);
    lv_style_set_border_width(&style_btn_neutral, 0);
    lv_style_set_shadow_width(&style_btn_neutral, 0);
    lv_style_set_text_color(&style_btn_neutral, color(text));

    styles_built = true;
}

void Theme::reset_styles()
{
    if (!styles_built) {
        return;
    }
    lv_style_reset(&style_card);
    lv_style_reset(&style_flat);
    lv_style_reset(&style_title);
    lv_style_reset(&style_value);
    lv_style_reset(&style_btn_primary);
    lv_style_reset(&style_btn_neutral);
    styles_built = false;
}

} // namespace esp_brookesia::app::smart_home
