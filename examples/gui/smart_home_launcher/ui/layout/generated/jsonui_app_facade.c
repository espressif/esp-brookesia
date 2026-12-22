/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/* Generated app facade: stable entry points for examples and tests. */
#include "jsonui_app_facade.h"
#include "jsonui_dashboard.h"

void dashboard_app_facade_init(const char *asset_path)
{
    dashboard_init(asset_path);
}
const char *dashboard_app_facade_screen(void)
{
    return "smart_home_dashboard";
}
