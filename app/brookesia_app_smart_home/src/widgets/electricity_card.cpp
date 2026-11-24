/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void ElectricityCard::build_body(lv_obj_t *body)
{
    /* Read-only mains monitor: power headline + voltage/current row + load bar.
     * 30 + 4 + 16 + 4 + 6 = 60px fits the 64px body. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 4, 0);

    value_label_ = lv_label_create(body);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    va_label_ = lv_label_create(body);
    lv_obj_set_style_text_font(va_label_, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(va_label_, theme_.color(theme_.text_sec), 0);

    power_bar_ = lv_bar_create(body);
    lv_obj_set_size(power_bar_, LV_PCT(100), 6);
    lv_bar_set_range(power_bar_, 0, 3000);
    lv_obj_set_style_bg_color(power_bar_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(power_bar_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(power_bar_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(power_bar_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(power_bar_, 3, LV_PART_MAIN);
    lv_obj_set_style_radius(power_bar_, 3, LV_PART_INDICATOR);
}

void ElectricityCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(value_label_, "%.0f W", state.value);
    lv_label_set_text_fmt(va_label_, "%.0f V  %.1f A", state.voltage, state.current);
    lv_bar_set_value(power_bar_, static_cast<int>(state.value), LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
