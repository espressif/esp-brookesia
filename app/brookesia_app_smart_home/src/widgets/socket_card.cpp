/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void SocketCard::card_click_cb(lv_event_t *e)
{
    auto *self = static_cast<SocketCard *>(lv_event_get_user_data(e));
    /* Ignore clicks bubbled from child controls so a tap toggles exactly once. */
    if (self->suppress_ || lv_event_get_target_obj(e) != self->root_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.on = !state.on;
        if (!state.on) {
            state.value = 0;
        }
    });
    self->apply_state(self->state_);
}

void SocketCard::build_body(lv_obj_t *body)
{
    /* Column: ON/OFF + power readout on top, a thin load bar below.
     * 42 + 4 + 6 = 52px fits the 64px body. Tap the card to toggle. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 4, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 2, 0);

    state_label_ = lv_label_create(info);
    lv_obj_add_style(state_label_, &theme_.style_value, 0);

    power_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(power_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(power_label_, theme_.color(theme_.text_ter), 0);

    power_bar_ = lv_bar_create(body);
    lv_obj_set_size(power_bar_, LV_PCT(100), 6);
    lv_bar_set_range(power_bar_, 0, 2000);
    lv_obj_set_style_bg_color(power_bar_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(power_bar_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(power_bar_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(power_bar_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(power_bar_, 3, LV_PART_MAIN);
    lv_obj_set_style_radius(power_bar_, 3, LV_PART_INDICATOR);

    lv_obj_add_event_cb(root_, &SocketCard::card_click_cb, LV_EVENT_CLICKED, this);
}

void SocketCard::on_state(const EntityState &state)
{
    lv_label_set_text(state_label_, state.on ? "ON" : "OFF");
    lv_obj_set_style_text_color(state_label_, theme_.color(accent()), 0);
    lv_label_set_text_fmt(power_label_, "%.0f %s", state.on ? state.value : 0.0,
                          state.unit.empty() ? "W" : state.unit.c_str());
    lv_bar_set_value(power_bar_, state.on ? static_cast<int>(state.value) : 0, LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
