/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/* Generated app facade: stable entry points for examples and tests. */
#include "jsonui_app_facade.h"
#include "jsonui_smart_home_launcher.h"

bool smart_home_launcher_app_facade_init(const char *asset_path)
{
    return smart_home_launcher_init(asset_path);
}
const char *smart_home_launcher_app_facade_screen(void)
{
    return "smart_home_dashboard";
}
