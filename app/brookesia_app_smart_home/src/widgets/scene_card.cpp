/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void SceneCard::activate_cb(lv_event_t *e)
{
    auto *self = static_cast<SceneCard *>(lv_event_get_user_data(e));
    /* Ignore clicks bubbled from child controls so a tap toggles exactly once. */
    if (self->suppress_ || lv_event_get_target_obj(e) != self->root_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.on = !state.on;
    });
    self->apply_state(self->state_);
}

void SceneCard::build_body(lv_obj_t *body)
{
    status_label_ = lv_label_create(body);
    lv_obj_add_style(status_label_, &theme_.style_value, 0);
    lv_obj_add_event_cb(root_, &SceneCard::activate_cb, LV_EVENT_CLICKED, this);
}

void SceneCard::on_state(const EntityState &state)
{
    lv_label_set_text(status_label_, state.on ? "ON" : "OFF");
    lv_obj_set_style_text_color(status_label_, theme_.color(accent()), 0);
}

} // namespace esp_brookesia::app::smart_home
