/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

typedef struct _lv_obj_t lv_obj_t;

struct panel_entity_state_t;
struct panel_ui_action_t;
using panel_action_cb_t = void (*)(const panel_ui_action_t *, void *);

struct panel_card_ops_t {
    void *(*create)(lv_obj_t *, const char *, const char *, panel_action_cb_t, void *);
    void (*update)(void *, const panel_entity_state_t *);
    void (*set_visible)(void *, bool);
    void (*destroy)(void *);
};

bool panel_register_card_type(const char *type, const panel_card_ops_t *ops);
const panel_card_ops_t *panel_find_card_type(const char *type);
