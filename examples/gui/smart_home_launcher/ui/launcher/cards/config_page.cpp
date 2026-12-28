/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "config_page.h"

#include <cstdio>
#include <cstring>

#include "card_base.h"
#include "detail_page.h"
#include "detail_stack.h"
#include "panel_ui_context.h"

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#include "panel_copy.h"
#include "panel_theme.h"
#include "panel_theme_lvgl.h"

using namespace card_ui;


const char *const kIconChoices[] = {
    LV_SYMBOL_POWER, LV_SYMBOL_SETTINGS, LV_SYMBOL_WIFI,
    LV_SYMBOL_PLAY, LV_SYMBOL_HOME, LV_SYMBOL_AUDIO,
};
constexpr int kIconChoiceCount = sizeof(kIconChoices) / sizeof(kIconChoices[0]);

void config_icon_cycle(lv_event_t *)
{
    auto &ctx = panel_ui_context().config;
    ctx.icon_index = (ctx.icon_index + 1) % kIconChoiceCount;
    if (ctx.icon_preview) {
        lv_label_set_text(ctx.icon_preview, kIconChoices[ctx.icon_index]);
    }
}

void config_apply(lv_event_t *)
{
    auto &ctx = panel_ui_context().config;
    lv_card_inst_t *inst = ctx.inst;
    if (!inst) {
        detail_close(nullptr);
        return;
    }
    const char *next_entity = ctx.entity_area ? lv_textarea_get_text(ctx.entity_area) : nullptr;
    const bool entity_changed = next_entity && std::strcmp(next_entity, inst->entity_id) != 0;
    /* Atomic: an invalid entity id rejects the whole edit and keeps the
     * page open, instead of applying title/icon but not the entity. */
    if (entity_changed && !panel_entity_id_valid(next_entity)) {
        return;
    }
    if (inst->title && ctx.title_area) {
        lv_label_set_text(inst->title, lv_textarea_get_text(ctx.title_area));
    }
    if (inst->badge_icon) {
        lv_label_set_text(inst->badge_icon, kIconChoices[ctx.icon_index]);
        inst->icon_symbol = kIconChoices[ctx.icon_index];
    }
    if (entity_changed) {
        std::snprintf(inst->entity_id, sizeof(inst->entity_id), "%s", next_entity);
        panel_ui_action_t act{};
        act.action = "rebind";
        act.entity_id = inst->entity_id;
        act.instance = inst;
        if (inst->cb) {
            inst->cb(&act, inst->ctx);
        }
    }
    detail_close(nullptr);
}

void config_focus(lv_event_t *e)
{
    auto *keyboard = static_cast<lv_obj_t *>(lv_event_get_user_data(e));
    auto *area = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (keyboard && area) {
        lv_keyboard_set_textarea(keyboard, area);
    }
}

void panel_open_entity_config(const char *entity_id)
{
    lv_card_inst_t *inst = panel_find_card_instance(entity_id);
    if (!inst) {
        return;
    }
    detail_open(inst);
    config_open(inst);
}

void config_open(lv_card_inst_t *inst)
{
    if (!inst || panel_ui_context().stack.depth >= kDetailStackMax) {
        return;
    }
    lv_obj_t *page = lv_obj_create(lv_layer_top());
    if (!detail_push(panel_ui_context().stack, page)) {
        lv_obj_delete(page);
        return;
    }
    lv_obj_set_size(page, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(page, lv_color_hex(panel_theme::kCanvas), 0);
    lv_obj_set_style_bg_opa(page, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(page, 0, 0);
    lv_obj_set_style_radius(page, 0, 0);
    lv_obj_set_style_pad_all(page, panel_theme::kSpace5, 0);
    lv_obj_set_flex_flow(page, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(page, panel_theme::kSpace3, 0);

    /* White content panel above the keyboard: one surface frame. */
    lv_obj_t *panel = lv_obj_create(page);
    style_flat(panel);
    lv_obj_set_style_bg_color(panel, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_opa(panel, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(panel, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_border_width(panel, 0, 0);
    lv_obj_set_style_pad_all(panel, panel_theme::kSpace6, 0);
    lv_obj_set_flex_flow(panel, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(panel, panel_theme::kSpace3, 0);
    lv_obj_set_width(panel, lv_pct(100));
    lv_obj_set_flex_grow(panel, 1);

    lv_obj_t *head = lv_obj_create(panel);
    style_flat(head);
    lv_obj_set_size(head, lv_pct(100), 44);
    lv_obj_set_flex_flow(head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(head, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *title = lv_label_create(head);
    lv_label_set_text(title, panel_copy::kConfigure);
    style_text(title, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Title));
    lv_obj_t *back = detail_back_button(head, 110, 40);
    lv_obj_add_event_cb(back, detail_close, LV_EVENT_CLICKED, nullptr);

    lv_obj_add_flag(panel, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(panel, LV_DIR_VER);

    lv_obj_t *meta = lv_label_create(panel);
    char meta_text[128];
    std::snprintf(meta_text, sizeof(meta_text), panel_copy::kMetaFormat, inst->card_type, inst->entity_id);
    lv_label_set_text(meta, meta_text);
    style_text(meta, panel_theme::kInk3, panel_theme_font(panel_theme::TypeRole::Caption));

    lv_obj_t *title_label = lv_label_create(panel);
    lv_label_set_text(title_label, panel_copy::kDisplayName);
    style_text(title_label, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Label));
    lv_obj_t *title_area = lv_textarea_create(panel);
    lv_textarea_set_one_line(title_area, true);
    lv_textarea_set_text(title_area, inst->title ? lv_label_get_text(inst->title) : "");
    lv_obj_set_size(title_area, lv_pct(100), 48);
    lv_obj_set_style_text_font(title_area, panel_theme_font(panel_theme::TypeRole::Body), 0);
    lv_obj_set_style_text_color(title_area, lv_color_hex(panel_theme::kInk), 0);
    lv_obj_set_style_bg_color(title_area, lv_color_hex(panel_theme::kSunken), 0);
    lv_obj_set_style_bg_opa(title_area, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(title_area, 0, 0);
    lv_obj_set_style_border_color(title_area, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_radius(title_area, panel_theme::kRadiusControl, 0);
    lv_obj_set_style_pad_hor(title_area, 12, 0);
    panel_ui_context().config.title_area = title_area;

    lv_obj_t *entity_label = lv_label_create(panel);
    lv_label_set_text(entity_label, panel_copy::kEntityId);
    style_text(entity_label, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Label));
    lv_obj_t *entity_area = lv_textarea_create(panel);
    lv_textarea_set_one_line(entity_area, true);
    lv_textarea_set_text(entity_area, inst->entity_id);
    lv_obj_set_size(entity_area, lv_pct(100), 48);
    lv_obj_set_style_text_font(entity_area, panel_theme_font(panel_theme::TypeRole::Body), 0);
    lv_obj_set_style_text_color(entity_area, lv_color_hex(panel_theme::kInk), 0);
    lv_obj_set_style_bg_color(entity_area, lv_color_hex(panel_theme::kSunken), 0);
    lv_obj_set_style_bg_opa(entity_area, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(entity_area, 0, 0);
    lv_obj_set_style_border_color(entity_area, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_radius(entity_area, panel_theme::kRadiusControl, 0);
    lv_obj_set_style_pad_hor(entity_area, 12, 0);
    panel_ui_context().config.entity_area = entity_area;

    lv_obj_t *icon_row = lv_obj_create(panel);
    style_flat(icon_row);
    lv_obj_set_size(icon_row, lv_pct(100), 48);
    lv_obj_set_flex_flow(icon_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(icon_row, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(icon_row, 12, 0);
    lv_obj_t *icon_label = lv_label_create(icon_row);
    lv_label_set_text(icon_label, panel_copy::kIcon);
    style_text(icon_label, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Label));
    lv_obj_t *icon_preview = lv_label_create(icon_row);
    int icon_index = 0;
    for (int i = 0; i < kIconChoiceCount; ++i) {
        if (inst->icon_symbol && std::strcmp(kIconChoices[i], inst->icon_symbol) == 0) {
            icon_index = i;
            break;
        }
    }
    lv_label_set_text(icon_preview, kIconChoices[icon_index]);
    style_text(icon_preview, panel_theme::accent(panel_theme::domain_for(inst->entity_id)),
               panel_theme_font(panel_theme::TypeRole::IconLarge));
    panel_ui_context().config.icon_preview = icon_preview;
    panel_ui_context().config.icon_index = icon_index;
    lv_obj_t *icon_button = detail_button(icon_row, panel_copy::kChange, panel_theme::kSurface, 100, 36);
    lv_obj_add_event_cb(icon_button, config_icon_cycle, LV_EVENT_CLICKED, nullptr);

    lv_obj_t *keyboard = lv_keyboard_create(page);
    lv_obj_remove_flag(keyboard, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_style_bg_color(keyboard, lv_color_hex(panel_theme::kSunken), 0);
    lv_obj_set_style_bg_opa(keyboard, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(keyboard, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_bg_color(keyboard, lv_color_hex(panel_theme::kSurface), LV_PART_ITEMS);
    lv_obj_set_style_bg_opa(keyboard, LV_OPA_COVER, LV_PART_ITEMS);
    lv_obj_set_style_radius(keyboard, panel_theme::kRadiusControl, LV_PART_ITEMS);
    const lv_coord_t scr_h = lv_display_get_vertical_resolution(nullptr);
    const lv_coord_t kb_h = (scr_h <= 500) ? 148 : 190;
    lv_obj_set_size(keyboard, lv_pct(100), kb_h);
    lv_keyboard_set_textarea(keyboard, title_area);
    lv_obj_add_event_cb(title_area, config_focus, LV_EVENT_FOCUSED, keyboard);
    lv_obj_add_event_cb(entity_area, config_focus, LV_EVENT_FOCUSED, keyboard);

    lv_obj_t *apply = detail_button(page, panel_copy::kApply, panel_theme::accent(panel_theme::Domain::Climate), 160, 44);
    lv_obj_add_event_cb(apply, config_apply, LV_EVENT_CLICKED, nullptr);

    panel_ui_context().config.inst = inst;
}

#endif // PANEL_LVGL_UI
