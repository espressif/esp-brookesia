/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void IlluminanceCard::build_body(lv_obj_t *body)
{
    /* Big lux reading on the left, a 270-degree arc gauge on the right. The arc
     * is a read-only indicator (knob hidden, not clickable) so it never swallows
     * taps or accepts drag input. 56px arc fits the 64px body. */
    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(info, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(info, 2, 0);

    value_label_ = lv_label_create(info);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    lv_obj_t *caption = lv_label_create(info);
    lv_label_set_text(caption, "Illuminance");
    lv_obj_set_style_text_font(caption, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(caption, theme_.color(theme_.text_ter), 0);

    arc_ = lv_arc_create(body);
    lv_obj_set_size(arc_, 56, 56);
    lv_arc_set_range(arc_, 0, 1000);
    lv_arc_set_bg_angles(arc_, 135, 45);
    lv_obj_set_style_arc_color(arc_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_arc_width(arc_, 6, LV_PART_MAIN);
    lv_obj_set_style_arc_color(arc_, theme_.color(theme_.primary_light), LV_PART_INDICATOR);
    lv_obj_set_style_arc_width(arc_, 6, LV_PART_INDICATOR);
    lv_obj_set_style_arc_rounded(arc_, true, LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(arc_, LV_OPA_TRANSP, LV_PART_KNOB);
    lv_obj_set_style_pad_all(arc_, 0, LV_PART_KNOB);
    lv_obj_remove_flag(arc_, LV_OBJ_FLAG_CLICKABLE);
}

void IlluminanceCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(value_label_, "%.0f %s", state.value,
                          state.unit.empty() ? "lx" : state.unit.c_str());
    int level = static_cast<int>(state.value);
    if (level < 0) {
        level = 0;
    } else if (level > 1000) {
        level = 1000;
    }
    lv_arc_set_value(arc_, level);
}

} // namespace esp_brookesia::app::smart_home
