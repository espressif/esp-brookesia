/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "detail_stack.h"

#include "panel_ui_context.h"

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#endif

bool detail_push(detail_stack_t &stack, lv_obj_t *page)
{
    if (!page || stack.depth >= kDetailStackMax) {
        return false;
    }
    stack.pages[stack.depth++] = page;
    return true;
}

lv_obj_t *detail_pop(detail_stack_t &stack)
{
    if (stack.depth <= 0) {
        return nullptr;
    }
    lv_obj_t *top = stack.pages[--stack.depth];
    stack.pages[stack.depth] = nullptr;
    return top;
}

bool detail_stack_full(const detail_stack_t &stack)
{
    return stack.depth >= kDetailStackMax;
}

void detail_close(lv_event_t *)
{
    panel_ui_context_t &ctx = panel_ui_context();
    if (lv_obj_t *top = detail_pop(ctx.stack)) {
#ifdef PANEL_LVGL_UI
        /* Callers invoke this from inside the closing page's own CLICKED
         * dispatch (Back/Apply/Close). Deleting the page synchronously would
         * free the dispatching button mid-dispatch; defer to a one-shot
         * timer that fires after the current handler iteration. */
        lv_timer_create(
        [](lv_timer_t *timer) {
            lv_obj_delete(static_cast<lv_obj_t *>(lv_timer_get_user_data(timer)));
            lv_timer_del(timer);
        },
        1, top);
#endif
        if (ctx.sheet == top) {
            ctx.sheet = nullptr;
        }
    }
}
