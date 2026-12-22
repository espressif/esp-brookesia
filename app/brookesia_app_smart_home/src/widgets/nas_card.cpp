/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void NasCard::build_body(lv_obj_t *body)
{
    /* Read-only storage monitor: used-percent headline + capacity caption over a
     * fill bar. 42 + 4 + 6 = 52px fits the 64px body. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 4, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 2, 0);

    value_label_ = lv_label_create(info);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    caption_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(caption_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(caption_label_, theme_.color(theme_.text_ter), 0);

    used_bar_ = lv_bar_create(body);
    lv_obj_set_size(used_bar_, LV_PCT(100), 6);
    lv_bar_set_range(used_bar_, 0, 100);
    lv_obj_set_style_bg_color(used_bar_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(used_bar_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(used_bar_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(used_bar_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(used_bar_, 3, LV_PART_MAIN);
    lv_obj_set_style_radius(used_bar_, 3, LV_PART_INDICATOR);
}

void NasCard::on_state(const EntityState &state)
{
    int pct = state.percent;
    if (pct < 0) {
        pct = 0;
    } else if (pct > 100) {
        pct = 100;
    }
    lv_label_set_text_fmt(value_label_, "%d%%", pct);
    lv_label_set_text_fmt(caption_label_, "%.1f %s used", state.value,
                          state.unit.empty() ? "TB" : state.unit.c_str());
    lv_bar_set_value(used_bar_, pct, LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
