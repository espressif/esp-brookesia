/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void ScriptPanelCard::script_click_cb(lv_event_t *e)
{
    auto *self = static_cast<ScriptPanelCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    lv_obj_t *btn = lv_event_get_target_obj(e);
    lv_obj_t *label = lv_obj_get_child(btn, 0);
    const char *name = label ? lv_label_get_text(label) : "";

    /* Scripts are momentary triggers: highlight the last-run button and report
     * it, rather than latching an on/off state. Reset every button first. */
    const uint32_t count = lv_obj_get_child_cnt(self->buttons_row_);
    for (uint32_t i = 0; i < count; ++i) {
        lv_obj_t *child = lv_obj_get_child(self->buttons_row_, i);
        lv_obj_set_style_bg_color(child, self->theme_.color(self->theme_.border), 0);
        lv_obj_set_style_text_color(child, self->theme_.color(self->theme_.text), 0);
    }
    lv_obj_set_style_bg_color(btn, self->theme_.color(self->theme_.primary), 0);
    lv_obj_set_style_text_color(btn, self->theme_.color(self->theme_.bg), 0);

    lv_label_set_text_fmt(self->status_label_, "Running: %s", name);
    lv_obj_set_style_text_color(self->status_label_, self->theme_.color(self->theme_.primary_light), 0);
}

void ScriptPanelCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 6, 0);

    buttons_row_ = flat_container(body);
    lv_obj_set_size(buttons_row_, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_layout(buttons_row_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(buttons_row_, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(buttons_row_, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(buttons_row_, 8, 0);

    /* Cap at four buttons so the row fits the span-2 body width. */
    const size_t limit = cfg_.scripts.size() < 4 ? cfg_.scripts.size() : 4;
    for (size_t i = 0; i < limit; ++i) {
        lv_obj_t *btn = lv_button_create(buttons_row_);
        lv_obj_add_style(btn, &theme_.style_btn_neutral, 0);
        lv_obj_set_size(btn, LV_SIZE_CONTENT, 30);
        lv_obj_set_style_pad_hor(btn, 12, 0);
        lv_obj_set_style_pad_ver(btn, 0, 0);
        lv_obj_set_style_radius(btn, 8, 0);
        lv_obj_t *label = lv_label_create(btn);
        lv_label_set_text(label, cfg_.scripts[i].name.c_str());
        lv_obj_set_style_text_font(label, &lv_font_montserrat_14, 0);
        lv_obj_add_event_cb(btn, &ScriptPanelCard::script_click_cb, LV_EVENT_CLICKED, this);
    }

    status_label_ = lv_label_create(body);
    lv_obj_set_style_text_font(status_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(status_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_text(status_label_, "Tap a script to run");
}

void ScriptPanelCard::on_state(const EntityState &state)
{
    /* The panel has no single subscribed entity; buttons are config-driven and
     * feedback is local, so there is nothing to refresh from the store. */
    (void)state;
}

} // namespace esp_brookesia::app::smart_home
