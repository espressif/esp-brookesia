/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void MotionCard::build_body(lv_obj_t *body)
{
    /* Read-only binary presence: a large Detected/Clear word over a caption.
     * 28 + 2 + 12 = 42px fits the 64px body with room to breathe. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 2, 0);

    status_label_ = lv_label_create(body);
    lv_obj_add_style(status_label_, &theme_.style_value, 0);

    lv_obj_t *caption = lv_label_create(body);
    lv_label_set_text(caption, "Occupancy sensor");
    lv_obj_set_style_text_font(caption, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(caption, theme_.color(theme_.text_ter), 0);
}

void MotionCard::on_state(const EntityState &state)
{
    lv_label_set_text(status_label_, state.on ? "Detected" : "Clear");
    lv_obj_set_style_text_color(status_label_, theme_.color(accent()), 0);
}

} // namespace esp_brookesia::app::smart_home
