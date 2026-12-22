/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

typedef struct _lv_obj_t lv_obj_t;

struct panel_aot_api {
    void *(*begin)(lv_obj_t *parent, bool hidden);
    bool (*step)(void *state, int32_t budget_us);
    lv_obj_t *(*finish)(void *state);
    lv_obj_t *(*find)(void *registry, const char *path);
};

struct panel_aot_root {
    lv_obj_t *root = nullptr;
    void *registry = nullptr;
};

bool panel_aot_create(lv_obj_t *parent, const panel_aot_api *api, panel_aot_root *out);
lv_obj_t *panel_aot_slot(const panel_aot_root *page, const panel_aot_api *api, const char *path);
