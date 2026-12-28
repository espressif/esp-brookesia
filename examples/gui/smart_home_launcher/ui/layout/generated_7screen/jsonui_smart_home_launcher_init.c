/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/* Generated JSON UI AOT initialization. */
#include <stdio.h>
#include <string.h>
#include "jsonui_smart_home_launcher.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"

static const char *s_smart_home_launcher_asset_path;

bool smart_home_launcher_resource_load(const char *id)
{
    if (id == NULL) {
        return false;
    }
    return false;
}

bool smart_home_launcher_init(const char *asset_path)
{
    s_smart_home_launcher_asset_path = asset_path;
    /* Screen descriptors */
    static const jsonui_screen_desc_t screens[] = {
        {"smart_home_dashboard", "/smart_home_dashboard", smart_home_dashboard_page_create, false, true, false, 2000, 16, smart_home_dashboard_page_create_begin, smart_home_dashboard_page_create_step, smart_home_dashboard_page_create_finish},
        {"rooms_hub", "/rooms_hub", rooms_hub_page_create, false, true, false, 2000, 16, rooms_hub_page_create_begin, rooms_hub_page_create_step, rooms_hub_page_create_finish},
        {"climate_air_hub", "/climate_air_hub", climate_air_hub_page_create, false, true, false, 2000, 16, climate_air_hub_page_create_begin, climate_air_hub_page_create_step, climate_air_hub_page_create_finish},
        {"security_doorbell", "/security_doorbell", security_doorbell_page_create, false, true, false, 2000, 16, security_doorbell_page_create_begin, security_doorbell_page_create_step, security_doorbell_page_create_finish},
        {"appliances_media", "/appliances_media", appliances_media_page_create, false, true, false, 2000, 16, appliances_media_page_create_begin, appliances_media_page_create_step, appliances_media_page_create_finish},
        {"minimalist_cards", "/minimalist_cards", minimalist_cards_page_create, false, true, false, 2000, 16, minimalist_cards_page_create_begin, minimalist_cards_page_create_step, minimalist_cards_page_create_finish},
        {"system_settings", "/system_settings", system_settings_page_create, false, true, false, 2000, 16, system_settings_page_create_begin, system_settings_page_create_step, system_settings_page_create_finish},
    };
    jsonui_screens_register(screens, sizeof(screens) / sizeof(screens[0]));
    /* Screen flow actions */
    jsonui_screen_bind_transition("smart_home_dashboard", "open_cards_gallery_btn", "minimalist_cards");
    jsonui_screen_bind_transition("minimalist_cards", "back_home_btn", "smart_home_dashboard");
    jsonui_screen_bind_transition("smart_home_dashboard", "home_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("smart_home_dashboard", "home_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("smart_home_dashboard", "home_to_security", "security_doorbell");
    jsonui_screen_bind_transition("smart_home_dashboard", "home_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("smart_home_dashboard", "open_cards_gallery_nav", "minimalist_cards");
    jsonui_screen_bind_transition("smart_home_dashboard", "home_to_settings", "system_settings");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_home", "smart_home_dashboard");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_security", "security_doorbell");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_cards", "minimalist_cards");
    jsonui_screen_bind_transition("rooms_hub", "rooms_to_settings", "system_settings");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_home", "smart_home_dashboard");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_security", "security_doorbell");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_cards", "minimalist_cards");
    jsonui_screen_bind_transition("climate_air_hub", "clim_to_settings", "system_settings");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_home", "smart_home_dashboard");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_cards", "minimalist_cards");
    jsonui_screen_bind_transition("security_doorbell", "sec_to_settings", "system_settings");
    jsonui_screen_bind_transition("appliances_media", "dev_to_home", "smart_home_dashboard");
    jsonui_screen_bind_transition("appliances_media", "dev_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("appliances_media", "dev_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("appliances_media", "dev_to_security", "security_doorbell");
    jsonui_screen_bind_transition("appliances_media", "dev_to_cards", "minimalist_cards");
    jsonui_screen_bind_transition("appliances_media", "dev_to_settings", "system_settings");
    jsonui_screen_bind_transition("minimalist_cards", "back_home_nav", "smart_home_dashboard");
    jsonui_screen_bind_transition("minimalist_cards", "cards_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("minimalist_cards", "cards_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("minimalist_cards", "cards_to_security", "security_doorbell");
    jsonui_screen_bind_transition("minimalist_cards", "cards_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("minimalist_cards", "cards_to_settings", "system_settings");
    jsonui_screen_bind_transition("system_settings", "set_to_home", "smart_home_dashboard");
    jsonui_screen_bind_transition("system_settings", "set_to_rooms", "rooms_hub");
    jsonui_screen_bind_transition("system_settings", "set_to_climate", "climate_air_hub");
    jsonui_screen_bind_transition("system_settings", "set_to_security", "security_doorbell");
    jsonui_screen_bind_transition("system_settings", "set_to_appliances", "appliances_media");
    jsonui_screen_bind_transition("system_settings", "set_to_cards", "minimalist_cards");
    return true;
}
