/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "action_sheet.h"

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

void card_long_pressed(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    if (!inst || panel_ui_context().stack.depth >= kDetailStackMax) {
        return;
    }
    panel_note_long_press();
    lv_obj_t *sheet = lv_obj_create(lv_layer_top());
    if (!detail_push(panel_ui_context().stack, sheet)) {
        lv_obj_delete(sheet);
        return;
    }
    panel_ui_context().sheet = sheet;
    /* Bottom capsule panel: anchored to the lower edge instead of floating
     * in the middle of the screen. */
    lv_obj_set_size(sheet, 560, LV_SIZE_CONTENT);
    lv_obj_align(sheet, LV_ALIGN_BOTTOM_MID, 0, -panel_theme::kSpace4);
    lv_obj_set_style_bg_color(sheet, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_opa(sheet, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(sheet, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_border_width(sheet, 1, 0);
    lv_obj_set_style_border_color(sheet, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_pad_all(sheet, panel_theme::kSpace5, 0);
    lv_obj_set_flex_flow(sheet, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(sheet, panel_theme::kSpace3, 0);
    lv_obj_remove_flag(sheet, LV_OBJ_FLAG_SCROLLABLE);

    char pretty[48];
    pretty_title(inst->entity_id, pretty, sizeof(pretty));
    lv_obj_t *title = lv_label_create(sheet);
    lv_label_set_text(title, pretty);
    style_text(title, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Title));

    lv_obj_t *meta = lv_label_create(sheet);
    char meta_text[128];
    std::snprintf(meta_text, sizeof(meta_text), panel_copy::kMetaFormat, inst->card_type, inst->entity_id);
    lv_label_set_text(meta, meta_text);
    style_text(meta, panel_theme::kInk3, panel_theme_font(panel_theme::TypeRole::Caption));

    lv_obj_t *toggle = detail_button(sheet, panel_copy::kToggle,
                                     panel_theme::accent(panel_theme::domain_for(inst->entity_id)), 520, 44);
    lv_obj_add_event_cb(toggle, detail_toggle, LV_EVENT_CLICKED, inst);
    lv_obj_t *details = detail_button(sheet, panel_copy::kDetails, panel_theme::kSunken, 520, 44);
    lv_obj_add_event_cb(details, [](lv_event_t *ev) {
        auto *target = static_cast<lv_card_inst_t *>(lv_event_get_user_data(ev));
        detail_close(ev);   /* close the menu */
        detail_open(target);
    }, LV_EVENT_CLICKED, inst);
    lv_obj_t *close = detail_button(sheet, panel_copy::kClose, panel_theme::kSunken, 520, 44);
    lv_obj_add_event_cb(close, detail_close, LV_EVENT_CLICKED, nullptr);
}

#endif // PANEL_LVGL_UI
