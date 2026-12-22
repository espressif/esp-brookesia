/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void LightOverviewCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 2, 0);

    /* Cap at four rows so the list fits the span-2 body (4 x ~14px + 3 x 2 = 62). */
    const size_t limit = cfg_.members.size() < 4 ? cfg_.members.size() : 4;
    for (size_t i = 0; i < limit; ++i) {
        const auto &ref = cfg_.members[i];
        LightRow row;
        row.entity_id = ref.entity_id;

        lv_obj_t *line = flat_container(body);
        lv_obj_set_size(line, LV_PCT(100), LV_SIZE_CONTENT);
        lv_obj_set_layout(line, LV_LAYOUT_FLEX);
        lv_obj_set_flex_flow(line, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(line, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(line, 8, 0);
        lv_obj_add_flag(line, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_user_data(line, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
        lv_obj_add_event_cb(line, &LightOverviewCard::row_click_cb, LV_EVENT_CLICKED, this);

        row.icon = lv_label_create(line);
        lv_label_set_text(row.icon, LV_SYMBOL_POWER);
        lv_obj_set_style_text_font(row.icon, &lv_font_montserrat_12, 0);

        lv_obj_t *name = lv_label_create(line);
        lv_label_set_text(name, ref.name.c_str());
        lv_obj_set_style_text_font(name, &lv_font_montserrat_12, 0);
        lv_obj_set_style_text_color(name, theme_.color(theme_.text_sec), 0);
        lv_obj_set_flex_grow(name, 1);
        lv_label_set_long_mode(name, LV_LABEL_LONG_DOT);

        row.value = lv_label_create(line);
        lv_obj_set_style_text_font(row.value, &lv_font_montserrat_12, 0);

        rows_.push_back(std::move(row));
    }
    render_rows();
}

void LightOverviewCard::on_state(const EntityState &state)
{
    render_rows();
}

void LightOverviewCard::render_rows()
{
    for (auto &row : rows_) {
        const EntityState st = store_.get(row.entity_id);
        lv_label_set_text(row.value, st.on ? "On" : "Off");
        lv_obj_set_style_text_color(row.value,
                                    theme_.color(st.on ? theme_.primary : theme_.text_ter), 0);
        lv_obj_set_style_text_color(row.icon,
                                    theme_.color(st.on ? theme_.primary : theme_.off), 0);
    }
    if (offline_) {
        lv_obj_add_flag(offline_, LV_OBJ_FLAG_HIDDEN);
    }
}

void LightOverviewCard::row_click_cb(lv_event_t *e)
{
    auto *self = static_cast<LightOverviewCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    lv_obj_t *line = lv_event_get_target_obj(e);
    const size_t index = static_cast<size_t>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(line)));
    if (index >= self->rows_.size()) {
        return;
    }
    const auto &row = self->rows_[index];
    const auto updated = self->store_.update(row.entity_id, [](EntityState & state) {
        state.on = !state.on;
    });
    if (!updated) {
        return;
    }
    /* Already on the LVGL thread: refresh every card subscribed to this light so
     * the overview and the light's own card stay in sync. */
    for (BaseCard *card : self->registry_.find(row.entity_id)) {
        card->apply_state(*updated);
    }
}

} // namespace esp_brookesia::app::smart_home
