/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

const char *SensorCard::symbol() const
{
    return cfg_.initial.unit == "%" ? LV_SYMBOL_TINT : LV_SYMBOL_LOOP;
}

void SensorCard::build_body(lv_obj_t *body)
{
    value_label_ = lv_label_create(body);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    chart_ = lv_chart_create(body);
    lv_obj_set_size(chart_, 160, 56);
    lv_chart_set_type(chart_, LV_CHART_TYPE_LINE);
    lv_chart_set_update_mode(chart_, LV_CHART_UPDATE_MODE_SHIFT);
    lv_obj_set_style_bg_color(chart_, theme_.color(theme_.card), 0);
    lv_obj_set_style_bg_opa(chart_, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(chart_, 0, 0);
    lv_obj_set_style_pad_all(chart_, 2, 0);
    lv_obj_set_style_size(chart_, 0, 0, LV_PART_INDICATOR);
    /* Subtle horizontal grid so the trend reads as a chart, not a floating line. */
    lv_chart_set_div_line_count(chart_, 3, 0);
    lv_obj_set_style_line_color(chart_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_line_width(chart_, 1, LV_PART_MAIN);
    series_ = lv_chart_add_series(chart_, theme_.color(theme_.success), LV_CHART_AXIS_PRIMARY_Y);
}

void SensorCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(value_label_, "%.1f%s", state.value, state.unit.c_str());

    const int count = state.history.size() < 2 ? 2 : static_cast<int>(state.history.size());
    lv_chart_set_point_count(chart_, count);
    for (int i = 0; i < count; ++i) {
        const double v = i < static_cast<int>(state.history.size()) ? state.history[i] : state.value;
        lv_chart_set_value_by_id(chart_, series_, i, static_cast<lv_coord_t>(v));
    }
    lv_chart_refresh(chart_);
}

} // namespace esp_brookesia::app::smart_home
