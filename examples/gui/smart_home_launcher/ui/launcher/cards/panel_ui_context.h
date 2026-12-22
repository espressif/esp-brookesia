/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include "card_registry.h"
#include "detail_stack.h"

struct lv_card_inst_t;

struct config_ctx_t {
    lv_card_inst_t *inst = nullptr;
    lv_obj_t *title_area = nullptr;
    lv_obj_t *entity_area = nullptr;
    lv_obj_t *icon_preview = nullptr;
    int icon_index = 0;
};

/* All mutable UI-layer state in one place. The original monolith kept the
 * detail stack, the config editor and the action sheet in unrelated globals;
 * centralising them lets a host render reset everything deterministically. */
struct panel_ui_context_t {
    detail_stack_t stack;
    config_ctx_t config;
    lv_obj_t *sheet = nullptr;
    lv_obj_t *room_sheet = nullptr;
    lv_obj_t *room_scrim = nullptr;
};

panel_ui_context_t &panel_ui_context();

/* Deletes every stacked page and clears the config/sheet pointers. */
void panel_ui_reset();
