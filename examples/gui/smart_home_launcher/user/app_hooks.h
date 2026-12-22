/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <stdint.h>
#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif

/* User-owned hooks. Re-export preserves this region and merges new hooks. */
/* jsonui:user-hooks-begin */
void smart_home_register_backend(
    void (*cb)(const char *entity_id, const char *attr, int32_t value, void *user_ctx),
    void *user_ctx);
uint8_t app_hooks_wired_screen_mask(void);
void app_hooks_init(void);
void app_hooks_started(void);
void app_hooks_action(const char *action, lv_obj_t *target);
void app_hooks_stop(void);
/* jsonui:user-hooks-end */

#ifdef __cplusplus
}
#endif
