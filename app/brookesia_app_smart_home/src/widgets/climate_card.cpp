/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"
#include "modal.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

constexpr const char *kModes[] = {"heat", "cool", "auto", "off"};

int clamp_setpoint(int value)
{
    if (value < 16) {
        return 16;
    }
    if (value > 30) {
        return 30;
    }
    return value;
}

} // namespace

void ClimateCard::adjust_cb(lv_event_t *e)
{
    auto *self = static_cast<ClimateCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    lv_obj_t *btn = lv_event_get_target_obj(e);
    self->state_.setpoint = clamp_setpoint(self->state_.setpoint + (btn == self->minus_ ? -1 : 1));
    self->write_store();
    self->apply_state(self->state_);
}

void ClimateCard::long_press_cb(lv_event_t *e)
{
    auto *self = static_cast<ClimateCard *>(lv_event_get_user_data(e));
    self->open_modal();
}

void ClimateCard::arc_cb(lv_event_t *e)
{
    auto *self = static_cast<ClimateCard *>(lv_event_get_user_data(e));
    self->state_.setpoint = clamp_setpoint(lv_arc_get_value(lv_event_get_target_obj(e)));
    lv_label_set_text_fmt(self->temp_label_, "%d°C", self->state_.setpoint);
    self->write_store();
}

void ClimateCard::mode_cb(lv_event_t *e)
{
    auto *self = static_cast<ClimateCard *>(lv_event_get_user_data(e));
    lv_obj_t *btn = lv_event_get_target_obj(e);
    const int index = static_cast<int>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(btn)));
    self->state_.mode = kModes[index];
    lv_label_set_text(self->mode_label_, self->state_.mode.c_str());
    self->write_store();
}

void ClimateCard::build_body(lv_obj_t *body)
{
    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 2, 0);

    temp_label_ = lv_label_create(info);
    lv_obj_add_style(temp_label_, &theme_.style_value, 0);

    mode_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(mode_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(mode_label_, theme_.color(theme_.text_ter), 0);

    lv_obj_t *ctrl = flat_container(body);
    lv_obj_set_size(ctrl, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(ctrl, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(ctrl, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(ctrl, 8, 0);

    /* Large plain-text +/- glyphs (not the thin symbol font) so the temperature
     * adjust markers read clearly at arm's length on the panel. */
    minus_ = lv_button_create(ctrl);
    lv_obj_set_size(minus_, 44, 44);
    lv_obj_add_style(minus_, &theme_.style_btn_neutral, 0);
    lv_obj_t *ml = lv_label_create(minus_);
    lv_label_set_text(ml, "-");
    lv_obj_set_style_text_font(ml, &lv_font_montserrat_28, 0);
    lv_obj_center(ml);

    lv_obj_t *plus = lv_button_create(ctrl);
    lv_obj_set_size(plus, 44, 44);
    lv_obj_add_style(plus, &theme_.style_btn_primary, 0);
    lv_obj_t *pl = lv_label_create(plus);
    lv_label_set_text(pl, "+");
    lv_obj_set_style_text_font(pl, &lv_font_montserrat_28, 0);
    lv_obj_center(pl);

    lv_obj_add_event_cb(minus_, &ClimateCard::adjust_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(plus, &ClimateCard::adjust_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(root_, &ClimateCard::long_press_cb, LV_EVENT_LONG_PRESSED, this);
}

void ClimateCard::on_state(const EntityState &state)
{
    lv_label_set_text_fmt(temp_label_, "%d°C", state.setpoint);
    lv_label_set_text(mode_label_, state.mode.c_str());
    lv_color_t mode_color = theme_.color(theme_.text_ter);
    if (state.mode == "heat") {
        mode_color = theme_.color(theme_.primary);
    }
    else if (state.mode == "cool") {
        mode_color = theme_.color(theme_.success);
    }
    else if (state.mode == "off") {
        mode_color = theme_.color(theme_.off);
    }
    lv_obj_set_style_text_color(mode_label_, mode_color, 0);
}

void ClimateCard::open_modal()
{
    Modal modal = open_modal_dialog(theme_, cfg_.title.c_str(), 360, 380);
    lv_obj_set_flex_align(modal.content, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER,
                         LV_FLEX_ALIGN_CENTER);

    lv_obj_t *arc = lv_arc_create(modal.content);
    lv_obj_set_size(arc, 220, 220);
    lv_arc_set_range(arc, 16, 30);
    lv_arc_set_value(arc, state_.setpoint);
    lv_arc_set_bg_angles(arc, 135, 45);
    lv_obj_set_style_arc_color(arc, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_arc_width(arc, 8, LV_PART_MAIN);
    lv_obj_set_style_arc_color(arc, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_arc_width(arc, 8, LV_PART_INDICATOR);
    lv_obj_set_style_arc_rounded(arc, true, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(arc, theme_.color(theme_.primary), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(arc, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(arc, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_all(arc, 4, LV_PART_KNOB);
    lv_obj_add_event_cb(arc, &ClimateCard::arc_cb, LV_EVENT_VALUE_CHANGED, this);

    lv_obj_t *modes = flat_container(modal.content);
    lv_obj_set_size(modes, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_layout(modes, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(modes, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(modes, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER,
                         LV_FLEX_ALIGN_CENTER);
    for (int i = 0; i < 4; ++i) {
        lv_obj_t *btn = lv_button_create(modes);
        lv_obj_set_size(btn, 70, 34);
        const bool active = state_.mode == kModes[i];
        lv_obj_add_style(btn, active ? &theme_.style_btn_primary : &theme_.style_btn_neutral, 0);
        lv_obj_t *label = lv_label_create(btn);
        lv_label_set_text(label, kModes[i]);
        lv_obj_set_style_text_font(label, &lv_font_montserrat_12, 0);
        lv_obj_center(label);
        lv_obj_set_user_data(btn, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
        lv_obj_add_event_cb(btn, &ClimateCard::mode_cb, LV_EVENT_CLICKED, this);
    }
}

} // namespace esp_brookesia::app::smart_home
