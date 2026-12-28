/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "detail_page.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#include "card_base.h"
#include "config_page.h"
#include "detail_stack.h"
#include "panel_ui_context.h"

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#include "panel_copy.h"
#include "panel_theme.h"
#include "panel_theme_lvgl.h"

using namespace card_ui;

namespace {

lv_obj_t *detail_button_base(lv_obj_t *parent, uint32_t bg, int w, int h)
{
    lv_obj_t *button = lv_button_create(parent);
    lv_obj_remove_flag(button, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_size(button, w, h);
    lv_obj_set_style_radius(button, panel_theme::kRadiusPill, 0);
    lv_obj_set_style_bg_color(button, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(button, LV_OPA_COVER, 0);
    lv_obj_set_style_shadow_width(button, 0, 0);
    return button;
}

uint32_t detail_text_color(uint32_t bg)
{
    /* Light surfaces take ink text; saturated accents take white. */
    if (bg == panel_theme::kSurface || bg == panel_theme::kSunken || bg == panel_theme::kHairline) {
        return panel_theme::kInk;
    }
    return panel_theme::kSurface;
}

enum class DetailLayoutKind {
    NumericSlider,
    Climate,
    Scene,
    Media,
    Switch,
    Security,
    Sensor,
    Generic,
};

DetailLayoutKind detail_layout_kind(const char *entity_id)
{
    if (has_prefix(entity_id, "light") || has_prefix(entity_id, "fan") || has_prefix(entity_id, "cover")) {
        return DetailLayoutKind::NumericSlider;
    }
    if (has_prefix(entity_id, "climate")) {
        return DetailLayoutKind::Climate;
    }
    if (has_prefix(entity_id, "scene")) {
        return DetailLayoutKind::Scene;
    }
    if (has_prefix(entity_id, "media")) {
        return DetailLayoutKind::Media;
    }
    if (has_prefix(entity_id, "switch")) {
        return DetailLayoutKind::Switch;
    }
    if (has_prefix(entity_id, "alarm") || has_prefix(entity_id, "security")) {
        return DetailLayoutKind::Security;
    }
    if (has_prefix(entity_id, "sensor")) {
        return DetailLayoutKind::Sensor;
    }
    return DetailLayoutKind::Generic;
}

struct DetailViewState {
    const lv_card_inst_t *inst = nullptr;
    panel_theme::Domain domain = panel_theme::Domain::Light;
    DetailLayoutKind layout_kind = DetailLayoutKind::Generic;
    char entity_id[64] = {};
    lv_obj_t *page = nullptr;
    lv_obj_t *title_label = nullptr;
    lv_obj_t *chip_icon = nullptr;
    lv_obj_t *arc = nullptr;
    lv_obj_t *center_label = nullptr;
    lv_obj_t *slider = nullptr;
    lv_obj_t *sw = nullptr;
    lv_obj_t *mode_btns[3] = {nullptr, nullptr, nullptr};
    lv_obj_t *sensor_val[2] = {nullptr, nullptr};
};

DetailViewState *s_active_detail = nullptr;

void apply_detail_state(DetailViewState *view)
{
    if (!view || !view->inst) {
        return;
    }
    const lv_card_inst_t *inst = view->inst;
    if (view->arc) {
        int32_t arc_value = clamp_value(inst->value_num, 0, 100);
        if (has_prefix(inst->entity_id, "climate")) {
            const int32_t tenths = clamp_value(inst->value_num, 160, 300);
            arc_value = (tenths - 160) * 100 / 140;
        }
        lv_arc_set_value(view->arc, arc_value);
        lv_obj_set_style_arc_color(
            view->arc, lv_color_hex(inst->online ? accent_for(inst->entity_id, inst->on) : panel_theme::kHairline),
            LV_PART_INDICATOR);
    }
    if (view->center_label) {
        char buffer[32];
        if (has_prefix(inst->entity_id, "climate")) {
            const int64_t raw = inst->value_num;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(buffer, sizeof(buffer), "%s%llu.%llu", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10));
        } else {
            std::snprintf(buffer, sizeof(buffer), "%ld", (long)inst->value_num);
        }
        lv_label_set_text(view->center_label, buffer);
    }
    if (view->slider) {
        const int32_t v = clamp_value(inst->value_num, 0, 100);
        if (lv_slider_get_value(view->slider) != v) {
            lv_slider_set_value(view->slider, v, LV_ANIM_OFF);
        }
        lv_obj_set_style_bg_color(
            view->slider, lv_color_hex(inst->online ? accent_for(inst->entity_id, inst->on) : panel_theme::kHairline),
            LV_PART_INDICATOR);
    }
    if (view->sw) {
        if (inst->on) {
            lv_obj_add_state(view->sw, LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(view->sw, LV_STATE_CHECKED);
        }
    }
    static const char *const kModeNames[3] = {"cool", "heat", "auto"};
    for (int i = 0; i < 3; ++i) {
        if (!view->mode_btns[i]) {
            continue;
        }
        const bool active = inst->last.mode && std::strcmp(inst->last.mode, kModeNames[i]) == 0;
        const uint32_t bg = active ? panel_theme::accent(panel_theme::Domain::Climate) : panel_theme::kSunken;
        lv_obj_set_style_bg_color(view->mode_btns[i], lv_color_hex(bg), 0);
        lv_obj_t *lbl = lv_obj_get_child(view->mode_btns[i], 0);
        if (lbl) {
            lv_obj_set_style_text_color(lbl, lv_color_hex(detail_text_color(bg)), 0);
        }
    }
    if (view->sensor_val[0] || view->sensor_val[1]) {
        char values[2][32];
        if (std::strcmp(inst->entity_id, "sensor.temperature") == 0) {
            const int64_t raw = inst->last.primary_value;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(values[0], 32, "%s%llu.%llu %s", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10),
                          inst->last.unit ? inst->last.unit : "");
        } else {
            std::snprintf(values[0], 32, "%ld %s", (long)inst->last.primary_value, inst->last.unit ? inst->last.unit : "");
        }
        if (std::strcmp(inst->entity_id, "sensor.living_air") == 0) {
            const int64_t raw = inst->last.secondary_value;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(values[1], 32, "%s%llu.%llu°", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10));
        } else {
            std::snprintf(values[1], 32, "%ld", (long)inst->last.secondary_value);
        }
        for (int i = 0; i < 2; ++i) {
            if (view->sensor_val[i]) {
                lv_label_set_text(view->sensor_val[i], values[i]);
            }
        }
    }
}

void detail_view_on_delete(lv_event_t *e)
{
    auto *view = static_cast<DetailViewState *>(lv_event_get_user_data(e));
    if (s_active_detail == view) {
        s_active_detail = nullptr;
    }
    delete view;
}

} // namespace

void detail_refresh_for(const lv_card_inst_t *inst)
{
    if (!inst || !s_active_detail || s_active_detail->inst != inst) {
        return;
    }
    const panel_theme::Domain new_domain = panel_theme::domain_for(inst->entity_id);
    const DetailLayoutKind new_layout = detail_layout_kind(inst->entity_id);
    if (new_layout != s_active_detail->layout_kind || new_domain != s_active_detail->domain) {
        /* Incompatible detail layout or domain rebind (e.g. climate <-> light,
         * or switch <-> toggle within Domain::Toggle): replace the detail page
         * in-place on the detail stack so any config overlay above it still pops cleanly. */
        lv_obj_t *old_page = s_active_detail->page;
        s_active_detail = nullptr;
        auto &stack = panel_ui_context().stack;
        int old_idx = -1;
        for (int i = 0; i < stack.depth; ++i) {
            if (stack.pages[i] == old_page) {
                old_idx = i;
                for (int j = i; j + 1 < stack.depth; ++j) {
                    stack.pages[j] = stack.pages[j + 1];
                }
                stack.pages[stack.depth - 1] = nullptr;
                --stack.depth;
                break;
            }
        }
        if (old_page) {
            lv_obj_delete_async(old_page);
        }
        detail_open(const_cast<lv_card_inst_t *>(inst));
        if (old_idx >= 0 && old_idx < stack.depth - 1 && s_active_detail && s_active_detail->page) {
            lv_obj_t *new_page = stack.pages[stack.depth - 1];
            for (int j = stack.depth - 1; j > old_idx; --j) {
                stack.pages[j] = stack.pages[j - 1];
            }
            stack.pages[old_idx] = new_page;
            if (stack.pages[old_idx + 1]) {
                lv_obj_move_to_index(new_page, lv_obj_get_index(stack.pages[old_idx + 1]));
            }
        }
        return;
    }
    if (std::strcmp(s_active_detail->entity_id, inst->entity_id) != 0) {
        std::snprintf(s_active_detail->entity_id, sizeof(s_active_detail->entity_id), "%s", inst->entity_id);
        if (s_active_detail->title_label) {
            char pretty[48];
            pretty_title(inst->entity_id, pretty, sizeof(pretty));
            lv_label_set_text(s_active_detail->title_label, pretty);
        }
        if (s_active_detail->chip_icon) {
            lv_label_set_text(s_active_detail->chip_icon, icon_for(inst->entity_id));
        }
    }
    apply_detail_state(s_active_detail);
}

lv_obj_t *detail_button(lv_obj_t *parent, const char *text, uint32_t bg, int w, int h)
{
    lv_obj_t *button = detail_button_base(parent, bg, w, h);
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, text);
    style_text(label, detail_text_color(bg), panel_theme_font(panel_theme::TypeRole::Label));
    lv_obj_center(label);
    return button;
}

lv_obj_t *detail_icon_button(lv_obj_t *parent, const char *symbol, uint32_t bg, int w, int h)
{
    lv_obj_t *button = detail_button_base(parent, bg, w, h);
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, symbol);
    style_text(label, detail_text_color(bg), panel_theme_font(panel_theme::TypeRole::IconSmall));
    lv_obj_center(label);
    return button;
}

lv_obj_t *detail_back_button(lv_obj_t *parent, int w, int h)
{
    lv_obj_t *button = detail_button_base(parent, panel_theme::kSunken, w, h);
    lv_obj_set_flex_flow(button, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(button, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(button, panel_theme::kSpace1, 0);
    lv_obj_t *icon = lv_label_create(button);
    lv_label_set_text(icon, LV_SYMBOL_LEFT);
    style_text(icon, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::IconSmall));
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, panel_copy::kBack);
    style_text(label, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Label));
    return button;
}

void detail_step(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *button = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (!inst || !button) {
        return;
    }
    const int32_t delta = static_cast<int32_t>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(button)));
    inst->value_num += delta;
    detail_refresh_for(inst);
    emit_action(inst, "set_value", inst->value_num);
}

void detail_slider(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *slider = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (inst && slider) {
        inst->value_num = lv_slider_get_value(slider);
        detail_refresh_for(inst);
        emit_action(inst, "set_level", inst->value_num);
    }
}

void detail_mode(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *button = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (!inst || !button || !inst->cb) {
        return;
    }
    lv_obj_t *label = lv_obj_get_child(button, 0);
    const char *text = label ? lv_label_get_text(label) : "";
    char mode_buf[16];
    std::snprintf(mode_buf, sizeof(mode_buf), "%s", text);
    for (char *p = mode_buf; *p; ++p) {
        if (*p >= 'A' && *p <= 'Z') {
            *p = static_cast<char>(*p - 'A' + 'a');
        }
    }
    std::snprintf(inst->last_mode, sizeof(inst->last_mode), "%s", mode_buf);
    inst->last.mode = inst->last_mode;
    detail_refresh_for(inst);
    panel_ui_action_t act{};
    act.entity_id = inst->entity_id;
    act.action = "set_mode";
    act.value = inst->value_num;
    act.mode = mode_buf;
    inst->cb(&act, inst->ctx);
}

void detail_toggle(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    if (inst) {
        inst->on = !inst->on;
        detail_refresh_for(inst);
        emit_action(inst, "toggle", inst->on ? 1 : 0);
    }
}

void detail_switch_changed(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *sw = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (inst && sw) {
        inst->on = lv_obj_has_state(sw, LV_STATE_CHECKED);
        detail_refresh_for(inst);
        emit_action(inst, "toggle", inst->on ? 1 : 0);
    }
}

void detail_open(lv_card_inst_t *inst)
{
    PANEL_UI_LOGI("detail", "open %s", inst ? inst->entity_id : "?");
    if (!inst || panel_ui_context().stack.depth >= kDetailStackMax) {
        return;
    }
    lv_obj_t *page = lv_obj_create(lv_layer_top());
    if (!detail_push(panel_ui_context().stack, page)) {
        lv_obj_delete(page);
        return;
    }
    auto *view = new DetailViewState{};
    view->inst = inst;
    view->domain = panel_theme::domain_for(inst->entity_id);
    view->layout_kind = detail_layout_kind(inst->entity_id);
    std::snprintf(view->entity_id, sizeof(view->entity_id), "%s", inst->entity_id);
    view->page = page;
    s_active_detail = view;
    lv_obj_add_event_cb(page, detail_view_on_delete, LV_EVENT_DELETE, view);
    lv_obj_set_size(page, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(page, lv_color_hex(panel_theme::kCanvas), 0);
    lv_obj_set_style_bg_opa(page, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(page, 0, 0);
    lv_obj_set_style_radius(page, 0, 0);
    lv_obj_set_style_pad_all(page, panel_theme::kSpace6, 0);
    lv_obj_set_flex_flow(page, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(page, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(page, panel_theme::kSpace4, 0);
    lv_obj_remove_flag(page, LV_OBJ_FLAG_SCROLLABLE);

    /* White content panel: one surface frame for the whole detail page. */
    lv_obj_t *panel = lv_obj_create(page);
    style_flat(panel);
    lv_obj_set_style_bg_color(panel, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_opa(panel, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(panel, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_border_width(panel, 0, 0);
    lv_obj_set_style_pad_all(panel, panel_theme::kSpace6, 0);
    lv_obj_set_flex_flow(panel, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(panel, panel_theme::kSpace4, 0);
    lv_obj_set_width(panel, lv_pct(100));
    lv_obj_set_flex_grow(panel, 1);

    lv_obj_t *head = lv_obj_create(panel);
    style_flat(head);
    lv_obj_set_size(head, lv_pct(100), 52);
    lv_obj_set_flex_flow(head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(head, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(head, panel_theme::kSpace3, 0);
    lv_obj_t *chip = lv_obj_create(head);
    lv_obj_set_size(chip, 44, 44);
    lv_obj_set_style_radius(chip, panel_theme::kRadiusChip, 0);
    const panel_theme::Domain chip_domain = panel_theme::domain_for(inst->entity_id);
    const bool chip_by_on = chip_domain == panel_theme::Domain::Light || chip_domain == panel_theme::Domain::Fan ||
                            chip_domain == panel_theme::Domain::Scene || chip_domain == panel_theme::Domain::Media ||
                            chip_domain == panel_theme::Domain::Security || chip_domain == panel_theme::Domain::Toggle;
    const bool chip_on = inst->online && (chip_by_on ? inst->on : true);
    lv_obj_set_style_bg_color(chip,
                              lv_color_hex(chip_on ? panel_theme::tint(chip_domain, true) : panel_theme::kSunken),
                              0);
    lv_obj_set_style_bg_opa(chip, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(chip, 0, 0);
    lv_obj_t *chip_icon = lv_label_create(chip);
    lv_label_set_text(chip_icon, icon_for(inst->entity_id));
    style_text(chip_icon,
               !inst->online ? panel_theme::kInk3
               : (chip_on ? panel_theme::accent(chip_domain) : panel_theme::kInk2),
               panel_theme_font(panel_theme::TypeRole::IconLarge));
    lv_obj_center(chip_icon);
    view->chip_icon = chip_icon;
    lv_obj_t *title = lv_label_create(head);
    char pretty[48];
    pretty_title(inst->entity_id, pretty, sizeof(pretty));
    lv_label_set_text(title, pretty);
    style_text(title, inst->online ? panel_theme::kInk : panel_theme::kInk3,
               panel_theme_font(panel_theme::TypeRole::Title));
    lv_obj_set_flex_grow(title, 1);
    view->title_label = title;
    lv_obj_t *back = detail_back_button(head, 120, 44);
    lv_obj_add_event_cb(back, detail_close, LV_EVENT_CLICKED, nullptr);

    /* big value + arc for numeric domains */
    lv_obj_t *stage = lv_obj_create(panel);
    style_flat(stage);
    lv_obj_set_size(stage, lv_pct(100), 340);
    lv_obj_set_flex_flow(stage, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(stage, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(stage, 32, 0);

    const bool numeric = has_prefix(inst->entity_id, "light") || has_prefix(inst->entity_id, "fan") ||
                         has_prefix(inst->entity_id, "cover") || has_prefix(inst->entity_id, "climate");
    if (numeric) {
        lv_obj_t *arc = lv_arc_create(stage);
        lv_obj_set_size(arc, 260, 260);
        lv_arc_set_rotation(arc, 135);
        lv_arc_set_bg_angles(arc, 0, 270);
        lv_arc_set_range(arc, 0, 100);
        int32_t arc_value = clamp_value(inst->value_num, 0, 100);
        if (has_prefix(inst->entity_id, "climate")) {
            const int32_t tenths = clamp_value(inst->value_num, 160, 300);
            arc_value = (tenths - 160) * 100 / 140; /* 16.0..30.0 C */
        }
        lv_arc_set_value(arc, arc_value);
        lv_obj_remove_style(arc, nullptr, LV_PART_KNOB);
        lv_obj_remove_flag(arc, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_style_arc_width(arc, 14, LV_PART_MAIN);
        lv_obj_set_style_arc_width(arc, 14, LV_PART_INDICATOR);
        lv_obj_set_style_arc_color(arc, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
        lv_obj_set_style_arc_color(
            arc, lv_color_hex(inst->online ? accent_for(inst->entity_id, inst->on) : panel_theme::kHairline),
            LV_PART_INDICATOR);
        lv_obj_set_style_arc_rounded(arc, true, LV_PART_INDICATOR);
        lv_obj_t *center = lv_label_create(arc);
        char buffer[32];
        if (has_prefix(inst->entity_id, "climate")) {
            const int64_t raw = inst->value_num;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(buffer, sizeof(buffer), "%s%llu.%llu", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10));
        } else {
            std::snprintf(buffer, sizeof(buffer), "%ld", (long)inst->value_num);
        }
        lv_label_set_text(center, buffer);
        style_text(center, inst->online ? panel_theme::kInk : panel_theme::kInk3,
                   panel_theme_font(panel_theme::TypeRole::Display));
        lv_obj_center(center);
        view->arc = arc;
        view->center_label = center;
    }

    lv_obj_t *side = lv_obj_create(stage);
    style_flat(side);
    lv_obj_set_size(side, 360, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(side, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(side, 12, 0);

    if (has_prefix(inst->entity_id, "light") || has_prefix(inst->entity_id, "fan") ||
            has_prefix(inst->entity_id, "cover")) {
        lv_obj_t *slider = lv_slider_create(side);
        lv_obj_remove_flag(slider, LV_OBJ_FLAG_GESTURE_BUBBLE);
        lv_obj_set_ext_click_area(slider, 6);
        lv_obj_set_width(slider, lv_pct(100));
        lv_obj_set_height(slider, 12);
        lv_slider_set_range(slider, 0, 100);
        lv_slider_set_value(slider, clamp_value(inst->value_num, 0, 100), LV_ANIM_OFF);
        lv_obj_set_style_bg_color(slider, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
        lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_bg_color(
            slider, lv_color_hex(inst->online ? accent_for(inst->entity_id, inst->on) : panel_theme::kHairline),
            LV_PART_INDICATOR);
        lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_INDICATOR);
        lv_obj_set_style_bg_color(slider, lv_color_hex(panel_theme::kInk), LV_PART_KNOB);
        lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_KNOB);
        lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_MAIN);
        lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
        lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_KNOB);
        lv_obj_set_style_pad_hor(slider, 7, LV_PART_MAIN);
        lv_obj_add_event_cb(slider, detail_slider, LV_EVENT_VALUE_CHANGED, inst);
        set_controls_enabled(slider, inst->online);
        view->slider = slider;
    }
    if (has_prefix(inst->entity_id, "climate")) {
        lv_obj_t *row = lv_obj_create(side);
        style_flat(row);
        lv_obj_set_size(row, lv_pct(100), 60);
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        lv_obj_set_style_pad_column(row, 16, 0);
        const char *modes[3] = {panel_copy::kCool, panel_copy::kHeat, panel_copy::kAuto};
        for (int i = 0; i < 3; ++i) {
            lv_obj_t *button = detail_button(row, modes[i], panel_theme::kSunken, 100, 48);
            lv_obj_add_event_cb(button, detail_mode, LV_EVENT_CLICKED, inst);
            set_controls_enabled(button, inst->online);
            view->mode_btns[i] = button;
        }
        lv_obj_t *steps = lv_obj_create(side);
        style_flat(steps);
        lv_obj_set_size(steps, lv_pct(100), 60);
        lv_obj_set_flex_flow(steps, LV_FLEX_FLOW_ROW);
        lv_obj_set_style_pad_column(steps, 16, 0);
        lv_obj_t *minus = detail_icon_button(steps, LV_SYMBOL_MINUS, panel_theme::kHairline, 80, 52);
        lv_obj_t *plus = detail_icon_button(steps, LV_SYMBOL_PLUS, panel_theme::accent(panel_theme::Domain::Climate), 80, 52);
        lv_obj_set_user_data(minus, reinterpret_cast<void *>(static_cast<intptr_t>(-10)));
        lv_obj_set_user_data(plus, reinterpret_cast<void *>(static_cast<intptr_t>(10)));
        lv_obj_add_event_cb(minus, detail_step, LV_EVENT_CLICKED, inst);
        lv_obj_add_event_cb(plus, detail_step, LV_EVENT_CLICKED, inst);
        set_controls_enabled(minus, inst->online);
        set_controls_enabled(plus, inst->online);
    }
    if (has_prefix(inst->entity_id, "scene")) {
        lv_obj_t *run = detail_button(side, panel_copy::kRunScene, panel_theme::accent(panel_theme::Domain::Scene), 220, 56);
        lv_obj_add_event_cb(run, detail_toggle, LV_EVENT_CLICKED, inst);
        set_controls_enabled(run, inst->online);
    }
    if (has_prefix(inst->entity_id, "media")) {
        lv_obj_t *play = detail_icon_button(side, LV_SYMBOL_PLAY, panel_theme::accent(panel_theme::Domain::Media), 220, 56);
        lv_obj_add_event_cb(play, detail_toggle, LV_EVENT_CLICKED, inst);
        set_controls_enabled(play, inst->online);
    }
    if (has_prefix(inst->entity_id, "switch")) {
        /* Toggle entities have no other control: face switch became this
         * detail switch when cards went info-only. */
        lv_obj_t *sw = lv_switch_create(side);
        lv_obj_remove_flag(sw, LV_OBJ_FLAG_GESTURE_BUBBLE);
        lv_obj_set_ext_click_area(sw, 6);
        lv_obj_set_size(sw, 120, 36);
        lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
        lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kSwitchOn), LV_PART_INDICATOR);
        lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kSurface), LV_PART_KNOB);
        lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_INDICATOR);
        lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_KNOB);
        lv_obj_set_style_pad_all(sw, 3, LV_PART_KNOB);
        lv_obj_set_style_width(sw, 26, LV_PART_KNOB);
        lv_obj_set_style_height(sw, 26, LV_PART_KNOB);
        lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_MAIN);
        lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
        lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_KNOB);
        lv_obj_set_style_border_width(sw, 1, LV_PART_KNOB);
        lv_obj_set_style_border_color(sw, lv_color_hex(panel_theme::kHairline), LV_PART_KNOB);
        if (inst->on) {
            lv_obj_add_state(sw, LV_STATE_CHECKED);
        }
        lv_obj_add_event_cb(sw, detail_switch_changed, LV_EVENT_VALUE_CHANGED, inst);
        set_controls_enabled(sw, inst->online);
        view->sw = sw;
    }
    if (has_prefix(inst->entity_id, "alarm") || has_prefix(inst->entity_id, "security")) {
        lv_obj_t *arm = detail_button(side, panel_copy::kArmDisarm, panel_theme::accent(panel_theme::Domain::Security), 220, 56);
        lv_obj_add_event_cb(arm, detail_toggle, LV_EVENT_CLICKED, inst);
        set_controls_enabled(arm, inst->online);
    }
    lv_obj_t *configure = detail_button(side, panel_copy::kConfigure, panel_theme::kSunken, 160, 44);
    lv_obj_add_event_cb(configure, [](lv_event_t *ev) {
        config_open(static_cast<lv_card_inst_t *>(lv_event_get_user_data(ev)));
    }, LV_EVENT_CLICKED, inst);

    if (numeric) {
        lv_obj_t *history = detail_button(side, panel_copy::kHistory, panel_theme::kSunken, 160, 44);
        lv_obj_add_event_cb(history, [](lv_event_t *e) {
            auto *inst2 = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
            if (!inst2 || panel_ui_context().stack.depth >= kDetailStackMax) {
                return;
            }
            lv_obj_t *sub = lv_obj_create(lv_layer_top());
            if (!detail_push(panel_ui_context().stack, sub)) {
                lv_obj_delete(sub);
                return;
            }
            lv_obj_set_size(sub, lv_pct(100), lv_pct(100));
            lv_obj_set_style_bg_color(sub, lv_color_hex(panel_theme::kCanvas), 0);
            lv_obj_set_style_bg_opa(sub, LV_OPA_COVER, 0);
            lv_obj_set_style_border_width(sub, 0, 0);
            lv_obj_set_style_radius(sub, 0, 0);
            lv_obj_set_style_pad_all(sub, panel_theme::kSpace6, 0);
            lv_obj_set_flex_flow(sub, LV_FLEX_FLOW_COLUMN);
            lv_obj_set_style_pad_row(sub, panel_theme::kSpace4, 0);
            lv_obj_t *head2 = lv_obj_create(sub);
            style_flat(head2);
            lv_obj_set_size(head2, lv_pct(100), 48);
            lv_obj_set_flex_flow(head2, LV_FLEX_FLOW_ROW);
            lv_obj_set_flex_align(head2, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
            lv_obj_t *t2 = lv_label_create(head2);
            lv_label_set_text(t2, panel_copy::kHistory);
            style_text(t2, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Title));
            lv_obj_t *back2 = detail_back_button(head2, 120, 44);
            lv_obj_add_event_cb(back2, detail_close, LV_EVENT_CLICKED, nullptr);
            lv_obj_t *chart = lv_chart_create(sub);
            lv_obj_set_size(chart, lv_pct(100), 300);
            lv_obj_set_style_bg_opa(chart, LV_OPA_TRANSP, 0);
            lv_obj_set_style_border_width(chart, 0, 0);
            lv_chart_set_type(chart, LV_CHART_TYPE_LINE);
            lv_chart_set_point_count(chart, 24);
            lv_chart_set_range(chart, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
            lv_chart_series_t *series = lv_chart_add_series(chart, lv_color_hex(accent_for(inst2->entity_id, inst2->on)), LV_CHART_AXIS_PRIMARY_Y);
            for (int i = 0; i < 24; ++i) {
                lv_chart_set_next_value(chart, series, 40 + (i * 7) % 35);
            }
        }, LV_EVENT_CLICKED, inst);
    }

    if (has_prefix(inst->entity_id, "sensor")) {
        const char *names[] = {panel_copy::kValue, panel_copy::kSecondary};
        char values[2][32];
        if (std::strcmp(inst->entity_id, "sensor.temperature") == 0) {
            const int64_t raw = inst->last.primary_value;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(values[0], 32, "%s%llu.%llu %s", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10),
                          inst->last.unit ? inst->last.unit : "");
        } else {
            std::snprintf(values[0], 32, "%ld %s", (long)inst->last.primary_value, inst->last.unit ? inst->last.unit : "");
        }
        if (std::strcmp(inst->entity_id, "sensor.living_air") == 0) {
            const int64_t raw = inst->last.secondary_value;
            const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            std::snprintf(values[1], 32, "%s%llu.%llu°", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10));
        } else {
            std::snprintf(values[1], 32, "%ld", (long)inst->last.secondary_value);
        }
        for (int i = 0; i < 2; ++i) {
            lv_obj_t *row = lv_obj_create(side);
            style_flat(row);
            lv_obj_set_size(row, lv_pct(100), 52);
            lv_obj_set_style_bg_color(row, lv_color_hex(panel_theme::kSurface), 0);
            lv_obj_set_style_bg_opa(row, LV_OPA_COVER, 0);
            lv_obj_set_style_radius(row, panel_theme::kRadiusControl, 0);
            lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
            lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
            lv_obj_set_style_pad_hor(row, 16, 0);
            lv_obj_t *n = lv_label_create(row);
            lv_label_set_text(n, names[i]);
            style_text(n, panel_theme::kInk2, panel_theme_font(panel_theme::TypeRole::Label));
            lv_obj_t *v = lv_label_create(row);
            lv_label_set_text(v, values[i]);
            style_text(v, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Body));
            view->sensor_val[i] = v;
        }
    }
    apply_detail_state(view);
    PANEL_UI_LOGI("detail", "open done depth=%d", panel_ui_context().stack.depth);
}

#endif // PANEL_LVGL_UI
