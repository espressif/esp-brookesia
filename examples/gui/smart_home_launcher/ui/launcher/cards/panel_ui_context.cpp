/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "panel_ui_context.h"

#include "detail_stack.h"

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#endif

namespace {

panel_ui_context_t g_context;

} // namespace

panel_ui_context_t &panel_ui_context()
{
    return g_context;
}

void panel_ui_reset()
{
    panel_ui_context_t &ctx = g_context;
    while (lv_obj_t *page = detail_pop(ctx.stack)) {
#ifdef PANEL_LVGL_UI
        lv_obj_delete(page);
#endif
        (void)page;
    }
    ctx.config = config_ctx_t{};
    ctx.sheet = nullptr;
#ifdef PANEL_LVGL_UI
    if (ctx.room_sheet) {
        lv_obj_delete(ctx.room_sheet);
        ctx.room_sheet = nullptr;
    }
    if (ctx.room_scrim) {
        lv_obj_delete(ctx.room_scrim);
        ctx.room_scrim = nullptr;
    }
#endif
}
