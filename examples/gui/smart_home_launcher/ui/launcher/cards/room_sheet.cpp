/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "room_sheet.h"

#include <cstdio>

#include "card_base.h"
#include "panel_ui_context.h"

#ifdef PANEL_LVGL_UI
#ifdef ESP_PLATFORM
#include "esp_log.h"
#define ROOM_LOGI ESP_LOGI
#else
#define ROOM_LOGI(...) do {} while (0)
#endif
#include "lvgl.h"
#include "panel_copy.h"
#include "panel_theme.h"
#include "panel_theme_lvgl.h"

using namespace card_ui;

namespace {

/* Static room table: counts must stay in sync with launcher_manifest.json
 * bindings per room page (each entity is bound exactly once). */
struct RoomRow {
    const char *name;
    uint8_t count;
    uint8_t page;
};

const RoomRow kRooms[] = {
    {panel_copy::kCatLights, 2, 0},
    {panel_copy::kCatClimate, 3, 1},
    {panel_copy::kCatSensors, 5, 2},
    {panel_copy::kCatMediaSec, 2, 3},
    {panel_copy::kCatEnergy, 2, 4},
};

void (*g_select_cb)(uint8_t, void *) = nullptr;
void (*g_manage_cb)(void *) = nullptr;
void *g_cb_ctx = nullptr;

/* Close is deferred to a one-shot timer, like detail_close: row/scrim
 * handlers run inside the sheet's own CLICKED dispatch, and deleting the
 * sheet synchronously would free the dispatching button (and its
 * ancestors) mid-dispatch — on a real touch stream LVGL keeps walking
 * that tree after the handler returns. Kind: 1 select, 2 manage, 3 just
 * close (scrim). */
int g_pending_kind = 0;
uint8_t g_pending_page = 0;
lv_timer_t *g_close_timer = nullptr;

void schedule_sheet_close(int kind, uint8_t page)
{
    ROOM_LOGI("room_sheet", "schedule close kind=%d page=%u", kind, static_cast<unsigned>(page));
    if (g_close_timer) {
        return; /* first dispatch wins; sheet is already closing */
    }
    g_pending_kind = kind;
    g_pending_page = page;
    g_close_timer = lv_timer_create(
    [](lv_timer_t *timer) {
        auto *select_cb = g_select_cb;
        auto *manage_cb = g_manage_cb;
        void *ctx = g_cb_ctx;
        const int kind = g_pending_kind;
        const uint8_t page = g_pending_page;
        g_close_timer = nullptr;
        g_pending_kind = 0;
        auto &ui = panel_ui_context();
        const bool still_open = ui.room_sheet != nullptr || ui.room_scrim != nullptr;
        panel_room_sheet_close();
        lv_timer_del(timer);
        if (!still_open) {
            return; /* reset already tore the sheet down */
        }
        ROOM_LOGI("room_sheet", "deferred close fired kind=%d", kind);
        if (kind == 1 && select_cb) {
            select_cb(page, ctx);
        } else if (kind == 2 && manage_cb) {
            manage_cb(ctx);
        }
    },
    1, nullptr);
}

void panel_room_sheet_stop_bubbling(lv_event_t *e)
{
    /* Rows sit inside the scrim: stop the CLICKED from bubbling into the
     * scrim closer after the row handler has scheduled the close. */
    lv_event_stop_bubbling(e);
}

void sheet_row_clicked(lv_event_t *e)
{
    const auto page = static_cast<uint8_t>(reinterpret_cast<intptr_t>(lv_event_get_user_data(e)));
    panel_room_sheet_stop_bubbling(e);
    schedule_sheet_close(1, page);
}

void manage_row_clicked(lv_event_t *e)
{
    panel_room_sheet_stop_bubbling(e);
    schedule_sheet_close(2, 0);
}

void scrim_clicked(lv_event_t *)
{
    schedule_sheet_close(3, 0);
}

lv_obj_t *make_row(lv_obj_t *parent, const char *icon, const char *name, const char *count_text,
                   lv_event_cb_t cb, void *user_data, bool highlighted = false)
{
    lv_obj_t *row = lv_button_create(parent);
    lv_obj_remove_flag(row, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_width(row, lv_pct(100));
    lv_obj_set_height(row, 56);
    lv_obj_set_style_bg_color(row, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
    lv_obj_set_style_shadow_width(row, 0, 0);
    lv_obj_set_style_border_width(row, 0, 0);
    lv_obj_set_style_pad_all(row, 0, 0);
    lv_obj_add_event_cb(row, cb, LV_EVENT_CLICKED, user_data);

    lv_coord_t x = 16;
    if (icon) {
        lv_obj_t *icon_label = lv_label_create(row);
        lv_label_set_text(icon_label, icon);
        style_text(icon_label, panel_theme::kInk2, panel_theme_font(panel_theme::TypeRole::IconSmall));
        lv_obj_align(icon_label, LV_ALIGN_LEFT_MID, x, 0);
        lv_obj_remove_flag(icon_label, LV_OBJ_FLAG_CLICKABLE);
        x += 36;
    }
    lv_obj_t *name_label = lv_label_create(row);
    lv_label_set_text(name_label, name);
    style_text(name_label, highlighted ? 0x007AFF : panel_theme::kInk,
               panel_theme_font(panel_theme::TypeRole::Title));
    lv_obj_align(name_label, LV_ALIGN_LEFT_MID, x, 0);
    lv_obj_remove_flag(name_label, LV_OBJ_FLAG_CLICKABLE);

    if (count_text) {
        lv_obj_t *count_label = lv_label_create(row);
        lv_label_set_text(count_label, count_text);
        style_text(count_label, panel_theme::kInk3, panel_theme_font(panel_theme::TypeRole::Label));
        lv_obj_align(count_label, LV_ALIGN_RIGHT_MID, -16, 0);
        lv_obj_remove_flag(count_label, LV_OBJ_FLAG_CLICKABLE);
    }
    return row;
}

} // namespace

void panel_room_sheet_close()
{
    if (g_close_timer) {
        lv_timer_del(g_close_timer);
        g_close_timer = nullptr;
    }
    g_pending_kind = 0;
    g_select_cb = nullptr;
    g_manage_cb = nullptr;
    g_cb_ctx = nullptr;
    auto &ctx = panel_ui_context();
    if (ctx.room_sheet) {
        lv_obj_delete(ctx.room_sheet);
        ctx.room_sheet = nullptr;
    }
    if (ctx.room_scrim) {
        lv_obj_delete(ctx.room_scrim);
        ctx.room_scrim = nullptr;
    }
}

void panel_room_sheet_open(void (*select_cb)(uint8_t page, void *ctx),
                           void (*manage_cb)(void *ctx), void *ctx, uint8_t current_room)
{
    ROOM_LOGI("room_sheet", "open");
    panel_room_sheet_close();
    g_select_cb = select_cb;
    g_manage_cb = manage_cb;
    g_cb_ctx = ctx;
    auto &ui = panel_ui_context();

    lv_obj_t *scrim = lv_obj_create(lv_layer_top());
    lv_obj_set_size(scrim, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(scrim, lv_color_hex(0x1C1C1E), 0);
    lv_obj_set_style_bg_opa(scrim, 115, 0); /* ~45% dim, as in the phone sheet */
    lv_obj_set_style_border_width(scrim, 0, 0);
    lv_obj_set_style_pad_all(scrim, 0, 0);
    lv_obj_remove_flag(scrim, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(scrim, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(scrim, scrim_clicked, LV_EVENT_CLICKED, nullptr);
    ui.room_scrim = scrim;

    /* Panel is a child of the scrim: the scrim underlays it by construction
     * (and scrim clicks anywhere outside the panel reach the scrim handler). */
    lv_obj_t *sheet = lv_obj_create(scrim);
    /* Fixed height sized to the actual row count (categories + divider +
     * Manage + All Devices): avoids relying on content-size layout with
     * pct-width rows on the device LVGL build. */
    const lv_coord_t row_count =
        static_cast<lv_coord_t>(sizeof(kRooms) / sizeof(kRooms[0])) + 2;
    const lv_coord_t scr_h = lv_display_get_vertical_resolution(nullptr);
    const lv_coord_t top_y = (scr_h <= 500) ? 48 : 80;
    const lv_coord_t max_h = (scr_h > top_y + 16) ? (scr_h - top_y - 16) : 320;
    const lv_coord_t sheet_h = 2 * panel_theme::kSpace3 + row_count * 56 + 1 +
                               row_count * panel_theme::kSpace1;
    const bool needs_scroll = (sheet_h > max_h);
    lv_obj_set_size(sheet, 360, needs_scroll ? max_h : sheet_h);
    lv_obj_align(sheet, LV_ALIGN_TOP_RIGHT, -24, top_y);
    lv_obj_set_style_bg_color(sheet, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_opa(sheet, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(sheet, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_border_width(sheet, 1, 0);
    lv_obj_set_style_border_color(sheet, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_pad_all(sheet, panel_theme::kSpace3, 0);
    lv_obj_set_flex_flow(sheet, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(sheet, panel_theme::kSpace1, 0);
    if (!needs_scroll) {
        lv_obj_remove_flag(sheet, LV_OBJ_FLAG_SCROLLABLE);
    }
    ui.room_sheet = sheet;

    for (const RoomRow &room : kRooms) {
        char count_text[8];
        std::snprintf(count_text, sizeof(count_text), "%u", static_cast<unsigned>(room.count));
        make_row(sheet, nullptr, room.name, count_text, sheet_row_clicked,
                 reinterpret_cast<void *>(static_cast<intptr_t>(room.page)),
                 room.page == current_room);
    }

    lv_obj_t *divider = lv_obj_create(sheet);
    lv_obj_set_size(divider, lv_pct(100), 1);
    lv_obj_set_style_bg_color(divider, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_bg_opa(divider, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(divider, 0, 0);
    lv_obj_set_style_pad_all(divider, 0, 0);
    lv_obj_remove_flag(divider, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(divider, LV_OBJ_FLAG_CLICKABLE);

    make_row(sheet, LV_SYMBOL_SETTINGS, panel_copy::kManageRooms, nullptr, manage_row_clicked, nullptr);
    /* Page 250 = sentinel for "go to Home overview" (see main select cb). */
    make_row(sheet, LV_SYMBOL_LIST, panel_copy::kAllDevices, nullptr, sheet_row_clicked,
             reinterpret_cast<void *>(static_cast<intptr_t>(250)));
}

#else

void panel_room_sheet_close()
{
}

void panel_room_sheet_open(void (*)(uint8_t, void *), void (*)(void *), void *, uint8_t)
{
}

#endif // PANEL_LVGL_UI
