/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"
#include "modal.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

lv_obj_t *slider_row(lv_obj_t *parent, Theme &theme, const char *text, int value,
                     lv_event_cb_t cb, void *user_data)
{
    lv_obj_t *label = lv_label_create(parent);
    lv_label_set_text(label, text);
    lv_obj_add_style(label, &theme.style_title, 0);

    lv_obj_t *slider = lv_slider_create(parent);
    lv_obj_set_size(slider, LV_PCT(100), 6);
    lv_slider_set_range(slider, 0, 100);
    lv_slider_set_value(slider, value, LV_ANIM_OFF);
    lv_obj_set_style_bg_color(slider, theme.color(theme.off), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(slider, LV_OPA_40, LV_PART_MAIN);
    lv_obj_set_style_radius(slider, 3, LV_PART_MAIN);
    lv_obj_set_style_bg_color(slider, theme.color(theme.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(slider, 3, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(slider, theme.color(theme.text), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_pad_all(slider, 3, LV_PART_KNOB);
    lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_add_event_cb(slider, cb, LV_EVENT_VALUE_CHANGED, user_data);
    return slider;
}

} // namespace

void LightCard::card_click_cb(lv_event_t *e)
{
    auto *self = static_cast<LightCard *>(lv_event_get_user_data(e));
    /* Ignore clicks bubbled from child controls so a tap toggles exactly once. */
    if (self->suppress_ || lv_event_get_target_obj(e) != self->root_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.on = !state.on;
    });
    self->apply_state(self->state_);
}

void LightCard::long_press_cb(lv_event_t *e)
{
    auto *self = static_cast<LightCard *>(lv_event_get_user_data(e));
    /* Only long-press on the card itself opens the modal; a long press that
     * started on the slider must not interrupt dragging. */
    if (lv_event_get_target_obj(e) != self->root_) {
        return;
    }
    self->open_modal();
}

void LightCard::brightness_cb(lv_event_t *e)
{
    auto *self = static_cast<LightCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    const int brightness = static_cast<int>(lv_slider_get_value(lv_event_get_target_obj(e)));
    self->commit_state([brightness](EntityState & state) {
        state.brightness = brightness;
    });
    lv_label_set_text_fmt(self->brightness_label_, "Brightness %d%%", brightness);
}

void LightCard::color_temp_cb(lv_event_t *e)
{
    auto *self = static_cast<LightCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    const int color_temp = static_cast<int>(lv_slider_get_value(lv_event_get_target_obj(e)));
    self->commit_state([color_temp](EntityState & state) {
        state.color_temp = color_temp;
    });
}

void LightCard::build_body(lv_obj_t *body)
{
    /* Column: state + brightness readout on top, inline brightness slider
     * below so brightness is adjustable directly, without discovering the
     * long-press modal. 47 + 4 + 6 = 57px fits the 64px body. On/off is
     * toggled by tapping the card (card_click_cb); no separate switch. */
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 4, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);

    state_label_ = lv_label_create(info);
    lv_obj_add_style(state_label_, &theme_.style_value, 0);

    brightness_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(brightness_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(brightness_label_, theme_.color(theme_.text_ter), 0);

    brightness_slider_ = lv_slider_create(body);
    lv_obj_set_size(brightness_slider_, LV_PCT(100), 6);
    lv_slider_set_range(brightness_slider_, 0, 100);
    lv_slider_set_value(brightness_slider_, state_.brightness, LV_ANIM_OFF);
    lv_obj_set_style_bg_color(brightness_slider_, theme_.color(theme_.off), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(brightness_slider_, LV_OPA_40, LV_PART_MAIN);
    lv_obj_set_style_radius(brightness_slider_, 3, LV_PART_MAIN);
    /* No default theme is initialized, so the fill needs an explicit opaque
     * background or the indicator stays invisible. */
    lv_obj_set_style_bg_color(brightness_slider_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(brightness_slider_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(brightness_slider_, 3, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(brightness_slider_, theme_.color(theme_.text), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(brightness_slider_, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_pad_all(brightness_slider_, 3, LV_PART_KNOB);
    lv_obj_set_style_radius(brightness_slider_, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_add_event_cb(brightness_slider_, &LightCard::brightness_cb, LV_EVENT_VALUE_CHANGED, this);

    lv_obj_add_event_cb(root_, &LightCard::card_click_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(root_, &LightCard::long_press_cb, LV_EVENT_LONG_PRESSED, this);
}

void LightCard::on_state(const EntityState &state)
{
    lv_label_set_text(state_label_, state.on ? "ON" : "OFF");
    lv_obj_set_style_text_color(state_label_, theme_.color(accent()), 0);
    lv_label_set_text_fmt(brightness_label_, "Brightness %d%%", state.brightness);
    lv_slider_set_value(brightness_slider_, state.brightness, LV_ANIM_OFF);
}

void LightCard::open_modal()
{
    Modal modal = open_modal_dialog(theme_, root_, cfg_.title.c_str(), 360, 300);
    slider_row(modal.content, theme_, "Brightness", state_.brightness,
               &LightCard::brightness_cb, this);
    slider_row(modal.content, theme_, "Color Temperature", state_.color_temp,
               &LightCard::color_temp_cb, this);
}

} // namespace esp_brookesia::app::smart_home
