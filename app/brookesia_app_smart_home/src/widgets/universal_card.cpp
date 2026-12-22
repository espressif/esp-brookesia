/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

#include <cstdio>

namespace esp_brookesia::app::smart_home {
namespace {

/* Map a friendly JSON icon name to an LVGL symbol so secondary development stays
 * readable ({"icon": "wifi"}) instead of embedding raw FontAwesome UTF-8 bytes. */
const char *icon_symbol(const std::string &name)
{
    if (name == "wifi") {
        return LV_SYMBOL_WIFI;
    }
    if (name == "bell") {
        return LV_SYMBOL_BELL;
    }
    if (name == "eye") {
        return LV_SYMBOL_EYE_OPEN;
    }
    if (name == "home") {
        return LV_SYMBOL_HOME;
    }
    if (name == "power") {
        return LV_SYMBOL_POWER;
    }
    if (name == "bolt" || name == "charge") {
        return LV_SYMBOL_CHARGE;
    }
    if (name == "drop" || name == "water") {
        return LV_SYMBOL_TINT;
    }
    if (name == "audio") {
        return LV_SYMBOL_AUDIO;
    }
    if (name == "video") {
        return LV_SYMBOL_VIDEO;
    }
    if (name == "battery") {
        return LV_SYMBOL_BATTERY_FULL;
    }
    if (name == "warning") {
        return LV_SYMBOL_WARNING;
    }
    if (name == "list") {
        return LV_SYMBOL_LIST;
    }
    if (name == "refresh") {
        return LV_SYMBOL_REFRESH;
    }
    if (name == "gps") {
        return LV_SYMBOL_GPS;
    }
    if (name == "file") {
        return LV_SYMBOL_FILE;
    }
    if (name == "drive") {
        return LV_SYMBOL_DRIVE;
    }
    if (name == "folder") {
        return LV_SYMBOL_DIRECTORY;
    }
    if (name == "mail") {
        return LV_SYMBOL_ENVELOPE;
    }
    if (name == "call") {
        return LV_SYMBOL_CALL;
    }
    if (name == "edit") {
        return LV_SYMBOL_EDIT;
    }
    if (name == "trash") {
        return LV_SYMBOL_TRASH;
    }
    if (name == "bluetooth") {
        return LV_SYMBOL_BLUETOOTH;
    }
    if (name == "keyboard") {
        return LV_SYMBOL_KEYBOARD;
    }
    if (name == "usb") {
        return LV_SYMBOL_USB;
    }
    if (name == "image") {
        return LV_SYMBOL_IMAGE;
    }
    if (name == "ok") {
        return LV_SYMBOL_OK;
    }
    if (name == "play") {
        return LV_SYMBOL_PLAY;
    }
    if (name == "loop") {
        return LV_SYMBOL_LOOP;
    }
    return LV_SYMBOL_SETTINGS;
}

} // namespace

const char *UniversalCard::symbol() const
{
    return icon_symbol(cfg_.icon);
}

void UniversalCard::card_click_cb(lv_event_t *e)
{
    auto *self = static_cast<UniversalCard *>(lv_event_get_user_data(e));
    if (self->suppress_ || lv_event_get_target_obj(e) != self->root_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.on = !state.on;
    });
    self->apply_state(self->state_);
}

void UniversalCard::build_body(lv_obj_t *body)
{
    if (!cfg_.groups.empty()) {
        build_groups(body);
        return;
    }

    value_label_ = lv_label_create(body);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);

    status_label_ = lv_label_create(body);
    lv_obj_set_style_text_font(status_label_, &lv_font_montserrat_14, 0);

    lv_obj_add_event_cb(root_, &UniversalCard::card_click_cb, LV_EVENT_CLICKED, this);
}

void UniversalCard::on_state(const EntityState &state)
{
    if (!cfg_.groups.empty()) {
        render_groups();
        return;
    }
    lv_label_set_text_fmt(value_label_, "%.1f%s", state.value, state.unit.c_str());
    lv_label_set_text(status_label_, state.on ? "ON" : "OFF");
    lv_obj_set_style_text_color(status_label_, theme_.color(accent()), 0);
}

void UniversalCard::build_groups(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 6, 0);

    /* Cap at two groups of three items so the rows fit the span-2 body. */
    const size_t group_limit = cfg_.groups.size() < 2 ? cfg_.groups.size() : 2;
    size_t index = 0;
    for (size_t g = 0; g < group_limit; ++g) {
        const auto &group = cfg_.groups[g];
        lv_obj_t *row = flat_container(body);
        lv_obj_set_size(row, LV_PCT(100), LV_SIZE_CONTENT);
        lv_obj_set_layout(row, LV_LAYOUT_FLEX);
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(row, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(row, 12, 0);

        if (!group.name.empty()) {
            lv_obj_t *gname = lv_label_create(row);
            lv_label_set_text(gname, group.name.c_str());
            lv_obj_set_style_text_font(gname, &lv_font_montserrat_12, 0);
            lv_obj_set_style_text_color(gname, theme_.color(theme_.text_ter), 0);
            lv_obj_set_width(gname, 64);
            lv_label_set_long_mode(gname, LV_LABEL_LONG_DOT);
        }

        const size_t entity_limit = group.entities.size() < 3 ? group.entities.size() : 3;
        for (size_t e = 0; e < entity_limit; ++e) {
            const auto &ref = group.entities[e];
            GroupItem item;
            item.entity_id = ref.entity_id;
            item.toggleable = ref.entity_id.rfind("switch.", 0) == 0 ||
                              ref.entity_id.rfind("light.", 0) == 0;

            lv_obj_t *cell = flat_container(row);
            lv_obj_set_size(cell, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
            lv_obj_set_layout(cell, LV_LAYOUT_FLEX);
            lv_obj_set_flex_flow(cell, LV_FLEX_FLOW_ROW);
            lv_obj_set_flex_align(cell, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER,
                                  LV_FLEX_ALIGN_CENTER);
            lv_obj_set_style_pad_column(cell, 5, 0);
            if (item.toggleable) {
                lv_obj_add_flag(cell, LV_OBJ_FLAG_CLICKABLE);
                lv_obj_set_user_data(cell, reinterpret_cast<void *>(static_cast<intptr_t>(index)));
                lv_obj_add_event_cb(cell, &UniversalCard::item_click_cb, LV_EVENT_CLICKED, this);
            }

            item.icon = lv_label_create(cell);
            lv_label_set_text(item.icon, item.toggleable ? LV_SYMBOL_POWER : LV_SYMBOL_SETTINGS);
            lv_obj_set_style_text_font(item.icon, &lv_font_montserrat_14, 0);

            lv_obj_t *name = lv_label_create(cell);
            lv_label_set_text(name, ref.name.c_str());
            lv_obj_set_style_text_font(name, &lv_font_montserrat_12, 0);
            lv_obj_set_style_text_color(name, theme_.color(theme_.text_sec), 0);

            item.value = lv_label_create(cell);
            lv_obj_set_style_text_font(item.value, &lv_font_montserrat_14, 0);

            group_items_.push_back(std::move(item));
            ++index;
        }
    }
    render_groups();
}

void UniversalCard::render_groups()
{
    for (auto &item : group_items_) {
        const EntityState st = store_.get(item.entity_id);
        if (item.toggleable) {
            lv_label_set_text(item.value, st.on ? "On" : "Off");
            lv_obj_set_style_text_color(item.value,
                                        theme_.color(st.on ? theme_.primary : theme_.text_ter), 0);
            lv_obj_set_style_text_color(item.icon,
                                        theme_.color(st.on ? theme_.primary : theme_.off), 0);
        } else {
            /* One decimal, trailing ".0" trimmed. */
            char buf[24];
            std::snprintf(buf, sizeof(buf), "%.1f", st.value);
            std::string text(buf);
            if (text.size() >= 2 && text.compare(text.size() - 2, 2, ".0") == 0) {
                text.erase(text.size() - 2);
            }
            lv_label_set_text_fmt(item.value, "%s%s", text.c_str(), st.unit.c_str());
            lv_obj_set_style_text_color(item.value, theme_.color(theme_.text), 0);
            lv_obj_set_style_text_color(item.icon, theme_.color(theme_.text_sec), 0);
        }
    }
    if (offline_) {
        lv_obj_add_flag(offline_, LV_OBJ_FLAG_HIDDEN);
    }
}

void UniversalCard::item_click_cb(lv_event_t *e)
{
    auto *self = static_cast<UniversalCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    lv_obj_t *cell = lv_event_get_target_obj(e);
    const size_t index = static_cast<size_t>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(cell)));
    if (index >= self->group_items_.size()) {
        return;
    }
    auto &item = self->group_items_[index];
    if (!item.toggleable) {
        return;
    }
    const auto updated = self->store_.update(item.entity_id, [](EntityState & state) {
        state.on = !state.on;
    });
    if (!updated) {
        return;
    }
    /* Already on the LVGL thread: refresh every card subscribed to this entity
     * (this grouping card and the entity's own card) so they stay in sync. */
    for (BaseCard *card : self->registry_.find(item.entity_id)) {
        card->apply_state(*updated);
    }
}

} // namespace esp_brookesia::app::smart_home
