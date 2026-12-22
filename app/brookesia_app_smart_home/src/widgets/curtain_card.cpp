/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void CurtainCard::slider_cb(lv_event_t *e)
{
    auto *self = static_cast<CurtainCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    const int percent = lv_slider_get_value(lv_event_get_target_obj(e));
    self->commit_state([percent](EntityState & state) {
        state.percent = percent;
    });
    lv_label_set_text_fmt(self->pct_label_, "%d%%", percent);
}

void CurtainCard::build_body(lv_obj_t *body)
{
    pct_label_ = lv_label_create(body);
    lv_obj_add_style(pct_label_, &theme_.style_value, 0);

    slider_ = lv_slider_create(body);
    lv_obj_set_size(slider_, 150, 6);
    lv_obj_set_flex_grow(slider_, 1);
    lv_slider_set_range(slider_, 0, 100);
    lv_obj_set_style_bg_color(slider_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(slider_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(slider_, 3, LV_PART_MAIN);
    lv_obj_set_style_bg_color(slider_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(slider_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(slider_, 3, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(slider_, theme_.color(theme_.text), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(slider_, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_pad_all(slider_, 3, LV_PART_KNOB);
    lv_obj_set_style_radius(slider_, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_add_event_cb(slider_, &CurtainCard::slider_cb, LV_EVENT_VALUE_CHANGED, this);
}

void CurtainCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(pct_label_, "%d%%", state.percent);
    lv_slider_set_value(slider_, state.percent, LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
