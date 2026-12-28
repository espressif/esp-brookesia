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

bool smart_home_launcher_app_facade_init(const char *asset_path);
const char *smart_home_launcher_app_facade_screen(void);

#ifndef JSONUI_APP_FACADE_NO_ALIAS
#define jsonui_app_facade_init smart_home_launcher_app_facade_init
#define jsonui_app_facade_screen smart_home_launcher_app_facade_screen
#endif

#ifdef __cplusplus
}
#endif
