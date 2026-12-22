/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/* Generated JSON UI AOT initialization. */
#include <stdio.h>
#include <string.h>
#include "jsonui_dashboard.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"

static const char *s_dashboard_asset_path;

bool dashboard_resource_load(const char *id)
{
    if (id == NULL) {
        return false;
    }
    return false;
}

void dashboard_init(const char *asset_path)
{
    s_dashboard_asset_path = asset_path;
    /* Screen descriptors */
    static const jsonui_screen_desc_t screens[] = {
        {"smart_home_dashboard", "/smart_home_dashboard", smart_home_dashboard_page_create, false, false, false, 2000, 16, smart_home_dashboard_page_create_begin, smart_home_dashboard_page_create_step, smart_home_dashboard_page_create_finish},
    };
    jsonui_screens_register(screens, sizeof(screens) / sizeof(screens[0]));
}
