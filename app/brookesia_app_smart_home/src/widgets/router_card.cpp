/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void RouterCard::build_body(lv_obj_t *body)
{
    /* Read-only router health: Online/Offline + uptime over a load bar.
     * 42 + 4 + 6 = 52px fits the 64px body. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 4, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 2, 0);

    status_label_ = lv_label_create(info);
    lv_obj_add_style(status_label_, &theme_.style_value, 0);

    uptime_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(uptime_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(uptime_label_, theme_.color(theme_.text_ter), 0);

    load_bar_ = lv_bar_create(body);
    lv_obj_set_size(load_bar_, LV_PCT(100), 6);
    lv_bar_set_range(load_bar_, 0, 100);
    lv_obj_set_style_bg_color(load_bar_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(load_bar_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(load_bar_, theme_.color(theme_.success), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(load_bar_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(load_bar_, 3, LV_PART_MAIN);
    lv_obj_set_style_radius(load_bar_, 3, LV_PART_INDICATOR);
}

void RouterCard::on_state(const EntityState &state)
{
    lv_label_set_text(status_label_, state.on ? "Online" : "Offline");
    lv_obj_set_style_text_color(status_label_, theme_.color(accent()), 0);
    lv_label_set_text_fmt(uptime_label_, "Uptime %.1f h", state.on ? state.value : 0.0);
    lv_bar_set_value(load_bar_, state.on ? state.percent : 0, LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
