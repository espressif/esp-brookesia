/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/* Generated app facade: stable entry points for examples and tests. */
#pragma once
#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif

void dashboard_app_facade_init(const char *asset_path);
const char *dashboard_app_facade_screen(void);

#ifndef JSONUI_APP_FACADE_NO_ALIAS
#define jsonui_app_facade_init dashboard_app_facade_init
#define jsonui_app_facade_screen dashboard_app_facade_screen
#endif

#ifdef __cplusplus
}
#endif
