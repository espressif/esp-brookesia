/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "modal.hpp"

#include <cstdint>

namespace esp_brookesia::app::smart_home {
namespace {

/* Only one modal is open at a time (the backdrop blocks input to the cards
 * beneath). Track it so the app lifecycle can close it on pause/stop. */
constexpr uintptr_t kModalPageTag = 0x53485031u;
lv_obj_t *s_active_backdrop = nullptr;

lv_obj_t *modal_page(lv_obj_t *anchor)
{
    for (lv_obj_t *obj = anchor; obj != nullptr; obj = lv_obj_get_parent(obj)) {
        if (reinterpret_cast<uintptr_t>(lv_obj_get_user_data(obj)) == kModalPageTag) {
            return obj;
        }
    }
    return nullptr;
}

void backdrop_delete_cb(lv_event_t *e)
{
    if (lv_event_get_target_obj(e) == s_active_backdrop) {
        s_active_backdrop = nullptr;
    }
}

void backdrop_cb(lv_event_t *e)
{
    lv_obj_t *backdrop = static_cast<lv_obj_t *>(lv_event_get_user_data(e));
    if (lv_event_get_target_obj(e) == backdrop) {
        lv_obj_delete(backdrop);
    }
}

void close_cb(lv_event_t *e)
{
    lv_obj_t *backdrop = static_cast<lv_obj_t *>(lv_event_get_user_data(e));
    lv_obj_delete(backdrop);
}

} // namespace

void mark_modal_page(lv_obj_t *page)
{
    if (page != nullptr) {
        lv_obj_set_user_data(page, reinterpret_cast<void *>(kModalPageTag));
    }
}

void close_active_modal()
{
    if (s_active_backdrop != nullptr && lv_obj_is_valid(s_active_backdrop)) {
        lv_obj_delete(s_active_backdrop);
    }
    s_active_backdrop = nullptr;
}

Modal open_modal_dialog(Theme &theme, lv_obj_t *anchor, const char *title, int width, int height)
{
    close_active_modal();
    Modal modal;
    lv_obj_t *page = modal_page(anchor);
    if (page == nullptr) {
        page = lv_layer_top();
    }
    modal.backdrop = lv_obj_create(page);
    /* The page root is a row flex. A normal child would be laid out after the
     * sidebar and shrink the content. FLOATING keeps the page geometry and
     * covers the sidebar, so the first tap on a room only dismisses the modal. */
    lv_obj_add_flag(modal.backdrop, LV_OBJ_FLAG_FLOATING);
    lv_obj_set_size(modal.backdrop, LV_PCT(100), LV_PCT(100));
    lv_obj_align(modal.backdrop, LV_ALIGN_TOP_LEFT, 0, 0);
    lv_obj_move_foreground(modal.backdrop);
    s_active_backdrop = modal.backdrop;
    lv_obj_add_event_cb(modal.backdrop, backdrop_delete_cb, LV_EVENT_DELETE, nullptr);
    lv_obj_set_style_bg_color(modal.backdrop, theme.color(theme.bg), 0);
    lv_obj_set_style_bg_opa(modal.backdrop, LV_OPA_70, 0);
    lv_obj_set_style_border_width(modal.backdrop, 0, 0);
    lv_obj_set_style_radius(modal.backdrop, 0, 0);
    lv_obj_set_style_pad_all(modal.backdrop, 0, 0);
    lv_obj_remove_flag(modal.backdrop, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_event_cb(modal.backdrop, backdrop_cb, LV_EVENT_CLICKED, modal.backdrop);

    modal.panel = lv_obj_create(modal.backdrop);
    lv_obj_set_size(modal.panel, width, height);
    lv_obj_center(modal.panel);
    lv_obj_set_style_bg_color(modal.panel, theme.color(theme.card), 0);
    lv_obj_set_style_bg_opa(modal.panel, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(modal.panel, theme.card_radius, 0);
    lv_obj_set_style_border_width(modal.panel, 1, 0);
    lv_obj_set_style_border_color(modal.panel, theme.color(theme.border), 0);
    lv_obj_set_style_pad_all(modal.panel, 16, 0);
    lv_obj_set_style_pad_row(modal.panel, 12, 0);
    lv_obj_remove_flag(modal.panel, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_layout(modal.panel, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(modal.panel, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *header = lv_obj_create(modal.panel);
    lv_obj_add_style(header, &theme.style_flat, 0);
    lv_obj_remove_flag(header, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(header, LV_PCT(100), 32);
    lv_obj_set_layout(header, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(header, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);

    lv_obj_t *label = lv_label_create(header);
    lv_label_set_text(label, title);
    lv_obj_set_style_text_font(label, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_color(label, theme.color(theme.primary), 0);
    /* Ellipsize long card titles so they never overlap the close button. */
    lv_obj_set_flex_grow(label, 1);
    lv_obj_set_style_min_width(label, 0, 0);
    lv_label_set_long_mode(label, LV_LABEL_LONG_DOT);

    lv_obj_t *close = lv_button_create(header);
    lv_obj_set_size(close, 32, 32);
    lv_obj_set_style_radius(close, 16, 0);
    lv_obj_set_style_bg_color(close, theme.color(theme.border), 0);
    lv_obj_set_style_bg_opa(close, LV_OPA_COVER, 0);
    lv_obj_set_style_shadow_width(close, 0, 0);
    lv_obj_t *glyph = lv_label_create(close);
    lv_label_set_text(glyph, LV_SYMBOL_CLOSE);
    lv_obj_set_style_text_color(glyph, theme.color(theme.text), 0);
    lv_obj_center(glyph);
    lv_obj_add_event_cb(close, close_cb, LV_EVENT_CLICKED, modal.backdrop);

    modal.content = lv_obj_create(modal.panel);
    lv_obj_add_style(modal.content, &theme.style_flat, 0);
    lv_obj_remove_flag(modal.content, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(modal.content, LV_PCT(100), 0);
    lv_obj_set_flex_grow(modal.content, 1);
    lv_obj_set_layout(modal.content, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(modal.content, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(modal.content, 12, 0);

    return modal;
}

} // namespace esp_brookesia::app::smart_home
