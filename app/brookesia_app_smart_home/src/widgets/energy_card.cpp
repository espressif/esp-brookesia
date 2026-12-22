/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void EnergyCard::build_body(lv_obj_t *body)
{
    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(info, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    value_label_ = lv_label_create(info);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    lv_obj_t *caption = lv_label_create(info);
    lv_label_set_text(caption, "Consumption");
    lv_obj_set_style_text_font(caption, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(caption, theme_.color(theme_.text_ter), 0);

    chart_ = lv_chart_create(body);
    lv_obj_set_size(chart_, 360, 56);
    lv_chart_set_type(chart_, LV_CHART_TYPE_BAR);
    lv_chart_set_update_mode(chart_, LV_CHART_UPDATE_MODE_SHIFT);
    lv_obj_set_style_bg_color(chart_, theme_.color(theme_.card), 0);
    lv_obj_set_style_bg_opa(chart_, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(chart_, 0, 0);
    lv_obj_set_style_pad_all(chart_, 2, 0);
    lv_obj_set_style_radius(chart_, 6, 0);
    lv_chart_set_div_line_count(chart_, 3, 0);
    lv_obj_set_style_line_color(chart_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_line_width(chart_, 1, LV_PART_MAIN);
    lv_obj_set_style_bg_color(chart_, theme_.color(theme_.primary), LV_PART_ITEMS);
    lv_obj_set_style_bg_opa(chart_, LV_OPA_COVER, LV_PART_ITEMS);
    lv_obj_set_style_radius(chart_, 2, LV_PART_ITEMS);
    series_ = lv_chart_add_series(chart_, theme_.color(theme_.primary), LV_CHART_AXIS_PRIMARY_Y);
}

void EnergyCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(value_label_, "%.1f %s", state.value,
                          state.unit.empty() ? "kWh" : state.unit.c_str());

    const int count = state.history.size() < 2 ? 2 : static_cast<int>(state.history.size());
    lv_chart_set_point_count(chart_, count);
    for (int i = 0; i < count; ++i) {
        const double v = i < static_cast<int>(state.history.size()) ? state.history[i] : state.value;
        lv_chart_set_value_by_id(chart_, series_, i, static_cast<lv_coord_t>(v));
    }
    lv_chart_refresh(chart_);
}

} // namespace esp_brookesia::app::smart_home
