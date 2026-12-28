/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
/*
 * Official --hooks-template for UI Studio 7-screen 17-card Smart Home Launcher
 * projects exported via `jsonui_codegen export --hooks-template ...`.
 * Compiles for both ESP-IDF targets (ESP_PLATFORM) and Host preview targets.
 */
#include "app_hooks.h"

#ifndef ESP_PLATFORM
#include <cstdio>

extern "C" {
    void smart_home_register_backend(
        void (*cb)(const char *entity_id, const char *attr, int32_t value, void *user_ctx),
        void *user_ctx)
    {
        (void)cb;
        (void)user_ctx;
    }

    uint8_t app_hooks_wired_screen_mask(void)
    {
        return 0U;
    }

    void app_hooks_init(void) {}
    void app_hooks_started(void) {}
    void app_hooks_action(const char *action, lv_obj_t *target)
    {
        (void)action;
        (void)target;
    }
    void app_hooks_stop(void) {}
}
#else
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>
#include <sys/time.h>

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/service_display/service_display.hpp"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_sntp.h"
#include "esp_wifi.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "LauncherHooks";

namespace {

static portMUX_TYPE s_wifi_mux = portMUX_INITIALIZER_UNLOCKED;

static jsonui_view_registry_t *get_screen_registry(const char *screen_id)
{
    lv_obj_t *root = esp_brookesia::jsonui_aot::screen_manager().object(screen_id);
    if (!root || !lv_obj_is_valid(root)) {
        return nullptr;
    }
    uint32_t cnt = lv_obj_get_event_count(root);
    for (uint32_t i = 0; i < cnt; ++i) {
        lv_event_dsc_t *dsc = lv_obj_get_event_dsc(root, i);
        if (dsc && lv_event_dsc_get_user_data(dsc)) {
            return static_cast<jsonui_view_registry_t *>(lv_event_dsc_get_user_data(dsc));
        }
    }
    return nullptr;
}

static lv_obj_t *find_node(const char *screen_id, const char *path)
{
    jsonui_view_registry_t *reg = get_screen_registry(screen_id);
    return reg ? jsonui_registry_find(reg, path) : nullptr;
}

static void set_label(const char *screen_id, const char *path, const char *text)
{
    if (!text) {
        return;
    }
    lv_obj_t *obj = find_node(screen_id, path);
    if (obj) {
        const char *cur = lv_label_get_text(obj);
        if (cur && std::strcmp(cur, text) == 0) {
            return;
        }
        lv_label_set_text(obj, text);
    }
}

static void clear_clickable_recursive(lv_obj_t *obj)
{
    if (!obj || !lv_obj_is_valid(obj)) {
        return;
    }
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    uint32_t cnt = lv_obj_get_child_count(obj);
    for (uint32_t i = 0; i < cnt; ++i) {
        clear_clickable_recursive(lv_obj_get_child(obj, i));
    }
}

static void optimize_tree_recursive(lv_obj_t *obj)
{
    if (!obj || !lv_obj_is_valid(obj)) {
        return;
    }
    if (lv_obj_get_style_shadow_width(obj, LV_PART_MAIN) > 0) {
        lv_obj_set_style_shadow_width(obj, 0, LV_PART_MAIN);
    }
    if (lv_obj_check_type(obj, &lv_bar_class)) {
        // Drag-to-value for rangeProps.draggable bars is driven by the generated
        // AOT bar drag callback; hooks only expand the touch area and listen to VALUE_CHANGED.
        if (lv_obj_has_flag(obj, LV_OBJ_FLAG_CLICKABLE)) {
            lv_obj_set_ext_click_area(obj, 10);
        }
        return;
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        lv_obj_set_ext_click_area(obj, 8);
        const lv_style_selector_t sel_pr = static_cast<lv_style_selector_t>(LV_PART_MAIN) | static_cast<lv_style_selector_t>(LV_STATE_PRESSED);
        lv_obj_set_style_opa(obj, LV_OPA_70, sel_pr);
        uint32_t cnt = lv_obj_get_child_count(obj);
        for (uint32_t i = 0; i < cnt; ++i) {
            clear_clickable_recursive(lv_obj_get_child(obj, i));
        }
        return;
    }
    uint32_t cnt = lv_obj_get_child_count(obj);
    for (uint32_t i = 0; i < cnt; ++i) {
        optimize_tree_recursive(lv_obj_get_child(obj, i));
    }
}

static void enhance_nav_responsiveness(const char *screen_id)
{
    lv_obj_t *root = esp_brookesia::jsonui_aot::screen_manager().object(screen_id);
    if (!root || !lv_obj_is_valid(root)) {
        return;
    }
    optimize_tree_recursive(root);
}

static void style_switch_clear(lv_obj_t *sw, uint32_t on_hex = 0x2563EB)
{
    if (!sw) {
        return;
    }
    const lv_style_selector_t sel_on = static_cast<lv_style_selector_t>(LV_PART_INDICATOR) | static_cast<lv_style_selector_t>(LV_STATE_CHECKED);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw, lv_color_hex(0xCBD5E1), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(sw, lv_color_hex(0xCBD5E1), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(sw, LV_OPA_TRANSP, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(sw, lv_color_hex(on_hex), sel_on);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, sel_on);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_bg_color(sw, lv_color_hex(0xFFFFFF), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_pad_all(sw, -3, LV_PART_KNOB);
}

static void set_pill_active(lv_obj_t *btn, lv_obj_t *lbl, bool active, uint32_t active_hex)
{
    if (!btn) {
        return;
    }
    lv_obj_set_style_bg_color(btn, lv_color_hex(active ? active_hex : 0xE2E8F0), LV_PART_MAIN);
    if (lbl) {
        lv_obj_set_style_text_color(lbl, lv_color_hex(active ? 0xFFFFFF : 0x475569), LV_PART_MAIN);
    }
}

// ============================================================================
// Demo Interactive State
// ============================================================================
struct LauncherState {
    bool light_on = true;
    int light_pct = 64;

    bool ac_on = true;
    int ac_temp_x10 = 234; // 23.4 C
    int ac_mode = 0;       // 0=Cool, 1=Heat, 2=Auto

    int blind_pct = 65;

    bool fan_on = true;
    int fan_pct = 40;

    bool media_playing = true;
    int track_idx = 0;

    int thermo_x10 = 230;  // 23.0 C
    int thermo_mode = 0;   // 0=Cool, 1=Heat, 2=Eco, 3=Auto
    int pur_mode = 1;      // 0=Sleep, 1=Auto, 2=Turbo

    bool door_locked = true;
    bool doorbell_talking = false;
    bool doorbell_muted = false;
    int alarm_mode = 1;    // 0=Disarm, 1=Home, 2=Away, 3=Night

    int vac_state = 0;     // 0=Ready, 1=Cleaning, 2=Paused, 3=Docking
    bool wash_paused = false;
    bool wash_dry = false;
    uint8_t room_quick_mask = 0;

    int active_scene = 1;  // 0=Morning, 1=Movie, 2=Away

    bool wifi_inited = false;
    bool wifi_connected = false;
    bool sntp_synced = false;
    volatile bool scan_done = false;
    bool scanning = false;
    char wifi_ssid[33] = {0};
    char wifi_pass[65] = {0};
    char wifi_ip[24] = {0};
    char wifi_err[48] = {0};

    bool wired_home = false;
    bool wired_rooms = false;
    bool wired_climate = false;
    bool wired_security = false;
    bool wired_devices = false;
    bool wired_cards = false;
    bool wired_settings = false;
};

static LauncherState s_st;
static lv_timer_t *s_clock_timer = nullptr;
static lv_obj_t *s_wifi_modal = nullptr;
static lv_obj_t *s_wifi_list = nullptr;
static lv_obj_t *s_wifi_modal_status = nullptr;
static lv_obj_t *s_pwd_sheet = nullptr;
static lv_obj_t *s_pwd_ta = nullptr;
static char s_pwd_ssid[33] = {0};
static char s_scanned_ssids[10][33] = {{0}};
static bool s_scanned_open[10] = {false};

// ============================================================================
// UI Refresh Helpers
// ============================================================================
static bool s_restoring_ui = false;
static void notify_state_change(const char *entity_id, const char *attr, int32_t value);

static void refresh_light_ui()
{
    if (!s_restoring_ui) {
        notify_state_change("light.living_room", "brightness", s_st.light_on ? s_st.light_pct : 0);
    }
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%d%%", s_st.light_on ? s_st.light_pct : 0);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/slider_block/value_row/brightness_value", buf);
    std::snprintf(buf, sizeof(buf), "%s \xE2\x80\xA2 %d%%", s_st.light_on ? "On" : "Off", s_st.light_on ? s_st.light_pct : 0);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/header_row/title_col/subtitle", buf);

    lv_obj_t *sl = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/slider_block/brightness_slider");
    if (sl) {
        lv_slider_set_value(sl, s_st.light_on ? s_st.light_pct : 0, LV_ANIM_OFF);
    }

    int preset = (s_st.light_pct <= 35) ? 0 : (s_st.light_pct <= 80 ? 1 : 2);
    const char *ids[3] = { "preset_a", "preset_b", "preset_c" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("smart_home_dashboard", p_btn), find_node("smart_home_dashboard", p_lbl), s_st.light_on && preset == i, 0xD97706);
    }
}

static void refresh_ac_ui(const char *changed_attr = "temperature_x10")
{
    if (!s_restoring_ui) {
        int32_t val = s_st.ac_temp_x10;
        if (std::strcmp(changed_attr, "mode") == 0) {
            val = s_st.ac_mode;
        } else if (std::strcmp(changed_attr, "power") == 0) {
            val = s_st.ac_on ? 1 : 0;
        }
        notify_state_change("climate.living_ac", changed_attr, val);
    }
    static const char *kModes[3] = { "Cool", "Heat", "Auto" };
    char buf[48];
    std::snprintf(buf, sizeof(buf), "%d.%d\xC2\xB0""C", s_st.ac_temp_x10 / 10, s_st.ac_temp_x10 % 10);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/stepper_row/temp_value", buf);
    std::snprintf(buf, sizeof(buf), "%s \xE2\x80\xA2 %d.%d\xC2\xB0", s_st.ac_on ? kModes[s_st.ac_mode] : "Off", s_st.ac_temp_x10 / 10, s_st.ac_temp_x10 % 10);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/header_row/title_col/mode_text", buf);

    const char *ids[3] = { "mode_cool", "mode_heat", "mode_auto" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/mode_row/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("smart_home_dashboard", p_btn), find_node("smart_home_dashboard", p_lbl), s_st.ac_on && s_st.ac_mode == i, 0x0284C7);
    }
}

static void refresh_blind_ui()
{
    if (!s_restoring_ui) {
        notify_state_change("cover.living_blind", "position", s_st.blind_pct);
    }
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%d%%", s_st.blind_pct);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_hdr/blind_pct_pill/blind_pct_lbl", buf);
    std::snprintf(buf, sizeof(buf), "%s \xE2\x80\xA2 %d%%", s_st.blind_pct > 0 ? "Open" : "Closed", s_st.blind_pct);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_hdr/blind_title_col/blind_sub", buf);
    lv_obj_t *bar = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_bar");
    if (bar) {
        lv_bar_set_value(bar, s_st.blind_pct, LV_ANIM_OFF);
    }
}

static void refresh_fan_ui()
{
    if (!s_restoring_ui) {
        notify_state_change("fan.bedroom", "speed", s_st.fan_on ? s_st.fan_pct : 0);
    }
    char buf[32];
    int v = s_st.fan_on ? s_st.fan_pct : 0;
    std::snprintf(buf, sizeof(buf), "%d%%", v);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_slider_block/fan_val_row/fan_val", buf);
    std::snprintf(buf, sizeof(buf), "%s \xE2\x80\xA2 %d%%", s_st.fan_on ? "On" : "Off", v);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_hdr/fan_title_col/fan_sub", buf);
    lv_obj_t *sl = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_slider_block/fan_slider");
    if (sl) {
        lv_slider_set_value(sl, v, LV_ANIM_OFF);
    }
    int preset = (v <= 45) ? 0 : (v <= 75 ? 1 : 2);
    const char *ids[3] = { "fan_low", "fan_mid", "fan_high" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_presets/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("smart_home_dashboard", p_btn), find_node("smart_home_dashboard", p_lbl), s_st.fan_on && preset == i, 0x0D9488);
    }
}

static void refresh_media_ui(const char *changed_attr = "playing")
{
    if (!s_restoring_ui) {
        int32_t val = (std::strcmp(changed_attr, "track_idx") == 0)
                      ? s_st.track_idx
                      : (s_st.media_playing ? 1 : 0);
        notify_state_change("media_player.living", changed_attr, val);
    }
    static const char *kTracks[3] = { "Ambient Lounge", "Midnight Jazz", "Morning Piano" };
    static const char *kArtists[3] = { "Chill Beats \xE2\x80\xA2 Living Audio", "Blue Note \xE2\x80\xA2 Living Audio", "Acoustic \xE2\x80\xA2 Living Audio" };
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/track_box/track_name", kTracks[s_st.track_idx]);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/track_box/track_artist", kArtists[s_st.track_idx]);
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/media_hdr/media_title_col/media_sub",
              s_st.media_playing ? "Playing \xE2\x80\xA2 Vol 30%" : "Paused \xE2\x80\xA2 Vol 30%");
}

static void refresh_thermo_ui(const char *changed_attr = "temperature_x10")
{
    if (!s_restoring_ui) {
        int32_t val = (std::strcmp(changed_attr, "mode") == 0) ? s_st.thermo_mode : s_st.thermo_x10;
        notify_state_change("climate.thermostat", changed_attr, val);
    }
    static const char *kModes[4] = { "Cooling", "Heating", "Eco Mode", "Auto" };
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%d.%d\xC2\xB0""C", s_st.thermo_x10 / 10, s_st.thermo_x10 % 10);
    set_label("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/dial_row/target_col/target_temp", buf);
    set_label("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/header_row/state_pill/state_lbl", kModes[s_st.thermo_mode]);
    const char *ids[4] = { "tp_cool", "tp_heat", "tp_eco", "tp_auto" };
    const uint32_t cols[4] = { 0x0284C7, 0xD97706, 0x10B981, 0x4F46E5 };
    for (int i = 0; i < 4; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/mode_row/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("climate_air_hub", p_btn), find_node("climate_air_hub", p_lbl), s_st.thermo_mode == i, cols[i]);
    }
}

static void refresh_purifier_ui()
{
    if (!s_restoring_ui) {
        notify_state_change("fan.air_purifier", "mode", s_st.pur_mode);
    }
    static const char *kSub[3] = { "PM2.5 16 ug \xE2\x80\xA2 Sleep \xE2\x80\xA2 20 dB", "PM2.5 16 ug \xE2\x80\xA2 Auto \xE2\x80\xA2 26 dB", "PM2.5 16 ug \xE2\x80\xA2 Turbo \xE2\x80\xA2 42 dB" };
    set_label("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_purifier_card/header_row/title_col/subtitle", kSub[s_st.pur_mode]);
    const char *ids[3] = { "pur_sleep", "pur_auto", "pur_turbo" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/climate_air_hub/clim_content/clim_row_top/clim_purifier_card/mode_row/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("climate_air_hub", p_btn), find_node("climate_air_hub", p_lbl), s_st.pur_mode == i, 0x10B981);
    }
}

static void refresh_security_ui(const char *changed_entity = "alarm_control_panel.home")
{
    if (!s_restoring_ui) {
        if (std::strcmp(changed_entity, "lock.front_door") == 0) {
            notify_state_change("lock.front_door", "locked", s_st.door_locked ? 1 : 0);
        } else if (std::strcmp(changed_entity, "doorbell.front.talking") == 0) {
            notify_state_change("doorbell.front", "talking", s_st.doorbell_talking ? 1 : 0);
        } else if (std::strcmp(changed_entity, "doorbell.front.muted") == 0) {
            notify_state_change("doorbell.front", "muted", s_st.doorbell_muted ? 1 : 0);
        } else {
            notify_state_change("alarm_control_panel.home", "alarm_mode", s_st.alarm_mode);
        }
    }
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_lock_card/header_row/state_pill/state_lbl", s_st.door_locked ? "Locked" : "Unlocked");
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_lock_card/toggle_lock_btn/toggle_lock_lbl", s_st.door_locked ? "Tap to Unlock" : "Tap to Lock");
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_lock_card/sensor_strip/door_val", s_st.door_locked ? "Closed \xE2\x80\xA2 Sealed" : "Unlocked \xE2\x80\xA2 Ready");

    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/header_row/status_pill/status_lbl",
              s_st.doorbell_talking ? "Talking" : (s_st.doorbell_muted ? "Muted" : "Live Feed"));
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/action_row/btn_talk/btn_talk_lbl",
              s_st.doorbell_talking ? "End Talk" : "Talk");
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/action_row/btn_mute/btn_mute_lbl",
              s_st.doorbell_muted ? "Unmute" : "Mute");

    static const char *kArm[4] = { "Disarmed", "Armed Home", "Armed Away", "Armed Night" };
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/header_row/arm_pill/arm_lbl", kArm[s_st.alarm_mode]);
    char hdr[48];
    std::snprintf(hdr, sizeof(hdr), "%s \xE2\x80\xA2 4 Zones OK", kArm[s_st.alarm_mode]);
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_header/sec_pill/sec_pill_lbl", hdr);
    const char *ids[4] = { "arm_disarm", "arm_home", "arm_away", "arm_night" };
    for (int i = 0; i < 4; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/alarm_modes/%s", ids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, ids[i]);
        set_pill_active(find_node("security_doorbell", p_btn), find_node("security_doorbell", p_lbl), s_st.alarm_mode == i, 0x4F46E5);
    }
}

static void refresh_devices_ui(const char *changed_attr = "vacuum.state")
{
    if (!s_restoring_ui) {
        if (std::strcmp(changed_attr, "washer.paused") == 0) {
            notify_state_change("washer.laundry", "paused", s_st.wash_paused ? 1 : 0);
        } else if (std::strcmp(changed_attr, "washer.dry_mode") == 0) {
            notify_state_change("washer.laundry", "dry_mode", s_st.wash_dry ? 1 : 0);
        } else {
            notify_state_change("vacuum.home", "state", s_st.vac_state);
        }
    }
    static const char *kVac[4] = { "Ready", "Cleaning", "Paused", "Docking" };
    set_label("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_vacuum_card/header_row/state_pill/state_lbl", kVac[s_st.vac_state]);
    const char *vids[3] = { "vac_clean", "vac_pause", "vac_dock" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/appliances_media/dev_content/dev_row_top/dev_vacuum_card/vac_actions/%s", vids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/%s_lbl", p_btn, vids[i]);
        set_pill_active(find_node("appliances_media", p_btn), find_node("appliances_media", p_lbl), (s_st.vac_state == i + 1) || (s_st.vac_state == 0 && i == 0), 0x0D9488);
    }

    set_label("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/header_row/eta_pill/eta_lbl",
              s_st.wash_paused ? "Paused" : (s_st.wash_dry ? "54 min left" : "24 min left"));
    set_label("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/wash_actions/wash_pause/wash_pause_lbl",
              s_st.wash_paused ? "Resume" : "Pause");
    set_pill_active(find_node("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/wash_actions/wash_dry"),
                    find_node("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/wash_actions/wash_dry/wash_dry_lbl"),
                    s_st.wash_dry, 0x4F46E5);
}

static void refresh_scenes_ui()
{
    if (!s_restoring_ui) {
        notify_state_change("scene.active", "index", s_st.active_scene);
    }
    const char *sids[3] = { "scene_morning", "scene_movie", "scene_away" };
    for (int i = 0; i < 3; ++i) {
        char p_btn[160], p_lbl[180];
        std::snprintf(p_btn, sizeof(p_btn), "/minimalist_cards/cards_content/scenes_strip/%s/trigger_btn", sids[i]);
        std::snprintf(p_lbl, sizeof(p_lbl), "%s/trigger_btn_lbl", p_btn);
        lv_obj_t *lbl = find_node("minimalist_cards", p_lbl);
        if (lbl) {
            lv_label_set_text(lbl, s_st.active_scene == i ? "Active" : "Activate");
        }
        set_pill_active(find_node("minimalist_cards", p_btn), lbl, s_st.active_scene == i, 0x4F46E5);
    }
}

// ============================================================================
// Wi-Fi + SNTP + Live Clock Refresh
// ============================================================================
static void update_all_clocks(const char *hhmm)
{
    set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/top_status_bar/home_clock_pill/home_clock_lbl", hhmm);
    set_label("rooms_hub", "/rooms_hub/rooms_content/rooms_header/rooms_clock_pill/rooms_clock_lbl", hhmm);
    set_label("climate_air_hub", "/climate_air_hub/clim_content/clim_header/clim_clock_pill/clim_clock_lbl", hhmm);
    set_label("security_doorbell", "/security_doorbell/sec_content/sec_header/sec_clock_pill/sec_clock_lbl", hhmm);
    set_label("appliances_media", "/appliances_media/dev_content/dev_header/dev_clock_pill/dev_clock_lbl", hhmm);
    set_label("system_settings", "/system_settings/set_content/set_header/set_clock_pill/set_clock_lbl", hhmm);
}

static void refresh_wifi_status_ui()
{
    bool wifi_connected = false;
    char wifi_ip_copy[sizeof(s_st.wifi_ip)] = {0};
    char wifi_err_copy[sizeof(s_st.wifi_err)] = {0};
    taskENTER_CRITICAL(&s_wifi_mux);
    wifi_connected = s_st.wifi_connected;
    std::memcpy(wifi_ip_copy, s_st.wifi_ip, sizeof(wifi_ip_copy));
    std::memcpy(wifi_err_copy, s_st.wifi_err, sizeof(wifi_err_copy));
    taskEXIT_CRITICAL(&s_wifi_mux);

    char sub[128];
    if (wifi_connected) {
        wifi_ap_record_t ap{};
        int rssi = -46;
        if (esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
            rssi = ap.rssi;
        }
        std::snprintf(sub, sizeof(sub), "Wi-Fi: %s \xE2\x80\xA2 %s", s_st.wifi_ssid[0] ? s_st.wifi_ssid : "Connected", s_st.sntp_synced ? "SNTP Synced" : "Syncing Time...");
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_tcol/net_sub", sub);
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_pill/net_pill_lbl", "Wi-Fi OK");
        char sig[32];
        std::snprintf(sig, sizeof(sig), "Signal \xE2\x80\xA2 %d dBm", rssi);
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_info_row/net_rssi_box/net_rssi_lbl", sig);
    } else if (s_st.wifi_ssid[0]) {
        if (wifi_err_copy[0]) {
            std::snprintf(sub, sizeof(sub), "%s \xE2\x80\xA2 %s (Tap to Edit)", s_st.wifi_ssid, wifi_err_copy);
            set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_pill/net_pill_lbl", "Retry Wi-Fi");
        } else {
            std::snprintf(sub, sizeof(sub), "Connecting to %s... (Tap to Edit)", s_st.wifi_ssid);
            set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_pill/net_pill_lbl", "Config Wi-Fi");
        }
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_tcol/net_sub", sub);
    } else {
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_tcol/net_sub", "Tap to scan Wi-Fi networks");
        set_label("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_pill/net_pill_lbl", "Wi-Fi");
    }
    if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
        if (wifi_connected) {
            char st_buf[64];
            if (wifi_ip_copy[0]) {
                std::snprintf(st_buf, sizeof(st_buf), "Connected \xE2\x80\xA2 %s", wifi_ip_copy);
            } else {
                std::snprintf(st_buf, sizeof(st_buf), "Connected");
            }
            lv_label_set_text(s_wifi_modal_status, st_buf);
        } else if (wifi_err_copy[0]) {
            lv_label_set_text(s_wifi_modal_status, wifi_err_copy);
        } else {
            lv_label_set_text(s_wifi_modal_status, s_st.wifi_ssid[0] ? "Connecting..." : "Select a network or tap Scan");
        }
    }
}

static void start_sntp_sync()
{
    setenv("TZ", "CST-8", 1);
    tzset();
    esp_sntp_config_t cfg = ESP_NETIF_SNTP_DEFAULT_CONFIG("pool.ntp.org");
    esp_netif_sntp_deinit();
    if (esp_netif_sntp_init(&cfg) == ESP_OK) {
        ESP_LOGI(TAG, "SNTP started (pool.ntp.org, TZ=CST-8)");
    }
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)data;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        bool has_ssid = false;
        taskENTER_CRITICAL(&s_wifi_mux);
        has_ssid = (s_st.wifi_ssid[0] != '\0');
        taskEXIT_CRITICAL(&s_wifi_mux);
        if (has_ssid) {
            esp_wifi_connect();
        }
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_SCAN_DONE) {
        taskENTER_CRITICAL(&s_wifi_mux);
        s_st.scan_done = true;
        taskEXIT_CRITICAL(&s_wifi_mux);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        uint8_t reason = 0;
        if (data) {
            reason = static_cast<const wifi_event_sta_disconnected_t *>(data)->reason;
        }
        char err_buf[sizeof(s_st.wifi_err)] = {0};
        if (reason == WIFI_REASON_AUTH_FAIL || reason == WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT ||
                reason == WIFI_REASON_HANDSHAKE_TIMEOUT || reason == WIFI_REASON_MIC_FAILURE) {
            std::snprintf(err_buf, sizeof(err_buf), "Wrong password");
        } else if (reason == WIFI_REASON_NO_AP_FOUND) {
            std::snprintf(err_buf, sizeof(err_buf), "Network not found");
        } else if (reason != 0 && reason != WIFI_REASON_ASSOC_LEAVE) {
            std::snprintf(err_buf, sizeof(err_buf), "Disconnected (%u)", static_cast<unsigned>(reason));
        }
        taskENTER_CRITICAL(&s_wifi_mux);
        s_st.wifi_connected = false;
        s_st.wifi_ip[0] = '\0';
        std::memcpy(s_st.wifi_err, err_buf, sizeof(s_st.wifi_err));
        taskEXIT_CRITICAL(&s_wifi_mux);
        ESP_LOGW(TAG, "Wi-Fi disconnected (reason=%u)", static_cast<unsigned>(reason));
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        char ip_buf[sizeof(s_st.wifi_ip)] = {0};
        if (data) {
            const auto *ev = static_cast<const ip_event_got_ip_t *>(data);
            std::snprintf(ip_buf, sizeof(ip_buf), IPSTR, IP2STR(&ev->ip_info.ip));
        }
        taskENTER_CRITICAL(&s_wifi_mux);
        s_st.wifi_connected = true;
        s_st.wifi_err[0] = '\0';
        std::memcpy(s_st.wifi_ip, ip_buf, sizeof(s_st.wifi_ip));
        taskEXIT_CRITICAL(&s_wifi_mux);
        ESP_LOGI(TAG, "Wi-Fi got IP %s, starting SNTP sync", ip_buf);
        start_sntp_sync();
    }
}

static void save_wifi_nvs(const char *ssid, const char *pass)
{
    nvs_handle_t h;
    if (nvs_open("wifi_cfg", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "ssid", ssid);
        nvs_set_str(h, "pass", pass);
        nvs_commit(h);
        nvs_close(h);
    }
}

static void load_wifi_nvs()
{
    nvs_handle_t h;
    if (nvs_open("wifi_cfg", NVS_READONLY, &h) == ESP_OK) {
        size_t len = sizeof(s_st.wifi_ssid);
        nvs_get_str(h, "ssid", s_st.wifi_ssid, &len);
        len = sizeof(s_st.wifi_pass);
        nvs_get_str(h, "pass", s_st.wifi_pass, &len);
        nvs_close(h);
    }
}

struct PersistedLauncherStateV1 {
    uint32_t magic = 0x53484C31; // "SHL1"
    uint8_t light_on = 1;
    uint8_t light_pct = 64;
    uint8_t ac_on = 1;
    uint8_t ac_mode = 0;
    int16_t ac_temp_x10 = 234;
    uint8_t blind_pct = 65;
    uint8_t fan_on = 1;
    uint8_t fan_pct = 40;
    int16_t thermo_x10 = 230;
    uint8_t thermo_mode = 0;
    uint8_t pur_mode = 1;
    uint8_t door_locked = 1;
    uint8_t alarm_mode = 1;
    uint8_t active_scene = 1;
};

struct PersistedLauncherStateV2 {
    uint32_t magic = 0x53484C31; // "SHL1"
    uint8_t light_on = 1;
    uint8_t light_pct = 64;
    uint8_t ac_on = 1;
    uint8_t ac_mode = 0;
    int16_t ac_temp_x10 = 234;
    uint8_t blind_pct = 65;
    uint8_t fan_on = 1;
    uint8_t fan_pct = 40;
    int16_t thermo_x10 = 230;
    uint8_t thermo_mode = 0;
    uint8_t pur_mode = 1;
    uint8_t door_locked = 1;
    uint8_t alarm_mode = 1;
    uint8_t active_scene = 1;
    uint8_t media_playing = 1;
    uint8_t track_idx = 0;
    uint8_t vac_state = 1;
};

struct PersistedLauncherStateV3 {
    uint32_t magic = 0x53484C31; // "SHL1"
    uint8_t light_on = 1;
    uint8_t light_pct = 64;
    uint8_t ac_on = 1;
    uint8_t ac_mode = 0;
    int16_t ac_temp_x10 = 234;
    uint8_t blind_pct = 65;
    uint8_t fan_on = 1;
    uint8_t fan_pct = 40;
    int16_t thermo_x10 = 230;
    uint8_t thermo_mode = 0;
    uint8_t pur_mode = 1;
    uint8_t door_locked = 1;
    uint8_t alarm_mode = 1;
    uint8_t active_scene = 1;
    uint8_t media_playing = 1;
    uint8_t track_idx = 0;
    uint8_t vac_state = 1;
    uint8_t doorbell_muted = 0;
    uint8_t wash_paused = 0;
    uint8_t wash_dry = 0;
    uint8_t room_quick_mask = 0;
};

struct PersistedLauncherState {
    uint32_t magic = 0x53484C31; // "SHL1"
    uint8_t light_on = 1;
    uint8_t light_pct = 64;
    uint8_t ac_on = 1;
    uint8_t ac_mode = 0;
    int16_t ac_temp_x10 = 234;
    uint8_t blind_pct = 65;
    uint8_t fan_on = 1;
    uint8_t fan_pct = 40;
    int16_t thermo_x10 = 230;
    uint8_t thermo_mode = 0;
    uint8_t pur_mode = 1;
    uint8_t door_locked = 1;
    uint8_t alarm_mode = 1;
    uint8_t active_scene = 1;
    uint8_t media_playing = 1;
    uint8_t track_idx = 0;
    uint8_t vac_state = 1;
    uint8_t doorbell_talking = 0;
    uint8_t doorbell_muted = 0;
    uint8_t wash_paused = 0;
    uint8_t wash_dry = 0;
    uint8_t room_quick_mask = 0;
};

using SmartHomeBackendCb = void (*)(const char *entity_id, const char *attr, int32_t value, void *user_ctx);
static SmartHomeBackendCb s_backend_cb = nullptr;
static void *s_backend_ctx = nullptr;

static void save_launcher_state_nvs()
{
    PersistedLauncherState ps{};
    ps.light_on = s_st.light_on ? 1 : 0;
    ps.light_pct = static_cast<uint8_t>(s_st.light_pct);
    ps.ac_on = s_st.ac_on ? 1 : 0;
    ps.ac_mode = static_cast<uint8_t>(s_st.ac_mode);
    ps.ac_temp_x10 = static_cast<int16_t>(s_st.ac_temp_x10);
    ps.blind_pct = static_cast<uint8_t>(s_st.blind_pct);
    ps.fan_on = s_st.fan_on ? 1 : 0;
    ps.fan_pct = static_cast<uint8_t>(s_st.fan_pct);
    ps.thermo_x10 = static_cast<int16_t>(s_st.thermo_x10);
    ps.thermo_mode = static_cast<uint8_t>(s_st.thermo_mode);
    ps.pur_mode = static_cast<uint8_t>(s_st.pur_mode);
    ps.door_locked = s_st.door_locked ? 1 : 0;
    ps.alarm_mode = static_cast<uint8_t>(s_st.alarm_mode);
    ps.active_scene = static_cast<uint8_t>(s_st.active_scene);
    ps.media_playing = s_st.media_playing ? 1 : 0;
    ps.track_idx = static_cast<uint8_t>(s_st.track_idx);
    ps.vac_state = static_cast<uint8_t>(s_st.vac_state);
    ps.doorbell_talking = s_st.doorbell_talking ? 1 : 0;
    ps.doorbell_muted = s_st.doorbell_muted ? 1 : 0;
    ps.wash_paused = s_st.wash_paused ? 1 : 0;
    ps.wash_dry = s_st.wash_dry ? 1 : 0;
    ps.room_quick_mask = s_st.room_quick_mask;

    nvs_handle_t h;
    if (nvs_open("shl_state", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, "state_v4", &ps, sizeof(ps));
        nvs_commit(h);
        nvs_close(h);
    }
}

static void load_launcher_state_nvs()
{
    PersistedLauncherState ps{};
    size_t len = sizeof(ps);
    nvs_handle_t h;
    bool migrated = false;
    if (nvs_open("shl_state", NVS_READONLY, &h) == ESP_OK) {
        if (nvs_get_blob(h, "state_v4", &ps, &len) == ESP_OK && len == sizeof(ps) && ps.magic == 0x53484C31) {
            s_st.light_on = ps.light_on != 0;
            s_st.light_pct = ps.light_pct;
            s_st.ac_on = ps.ac_on != 0;
            s_st.ac_mode = ps.ac_mode;
            s_st.ac_temp_x10 = ps.ac_temp_x10;
            s_st.blind_pct = ps.blind_pct;
            s_st.fan_on = ps.fan_on != 0;
            s_st.fan_pct = ps.fan_pct;
            s_st.thermo_x10 = ps.thermo_x10;
            s_st.thermo_mode = ps.thermo_mode;
            s_st.pur_mode = ps.pur_mode;
            s_st.door_locked = ps.door_locked != 0;
            s_st.alarm_mode = ps.alarm_mode;
            s_st.active_scene = ps.active_scene;
            s_st.media_playing = ps.media_playing != 0;
            s_st.track_idx = ps.track_idx % 3;
            s_st.vac_state = ps.vac_state;
            s_st.doorbell_talking = ps.doorbell_talking != 0;
            s_st.doorbell_muted = ps.doorbell_muted != 0;
            s_st.wash_paused = ps.wash_paused != 0;
            s_st.wash_dry = ps.wash_dry != 0;
            s_st.room_quick_mask = ps.room_quick_mask;
        } else {
            PersistedLauncherStateV3 ps3{};
            size_t len3 = sizeof(ps3);
            if (nvs_get_blob(h, "state_v3", &ps3, &len3) == ESP_OK && len3 == sizeof(ps3) && ps3.magic == 0x53484C31) {
                s_st.light_on = ps3.light_on != 0;
                s_st.light_pct = ps3.light_pct;
                s_st.ac_on = ps3.ac_on != 0;
                s_st.ac_mode = ps3.ac_mode;
                s_st.ac_temp_x10 = ps3.ac_temp_x10;
                s_st.blind_pct = ps3.blind_pct;
                s_st.fan_on = ps3.fan_on != 0;
                s_st.fan_pct = ps3.fan_pct;
                s_st.thermo_x10 = ps3.thermo_x10;
                s_st.thermo_mode = ps3.thermo_mode;
                s_st.pur_mode = ps3.pur_mode;
                s_st.door_locked = ps3.door_locked != 0;
                s_st.alarm_mode = ps3.alarm_mode;
                s_st.active_scene = ps3.active_scene;
                s_st.media_playing = ps3.media_playing != 0;
                s_st.track_idx = ps3.track_idx % 3;
                s_st.vac_state = ps3.vac_state;
                s_st.doorbell_muted = ps3.doorbell_muted != 0;
                s_st.wash_paused = ps3.wash_paused != 0;
                s_st.wash_dry = ps3.wash_dry != 0;
                s_st.room_quick_mask = ps3.room_quick_mask;
                migrated = true;
            } else {
                PersistedLauncherStateV2 ps2{};
                size_t len2 = sizeof(ps2);
                if (nvs_get_blob(h, "state_v2", &ps2, &len2) == ESP_OK && len2 == sizeof(ps2) && ps2.magic == 0x53484C31) {
                    s_st.light_on = ps2.light_on != 0;
                    s_st.light_pct = ps2.light_pct;
                    s_st.ac_on = ps2.ac_on != 0;
                    s_st.ac_mode = ps2.ac_mode;
                    s_st.ac_temp_x10 = ps2.ac_temp_x10;
                    s_st.blind_pct = ps2.blind_pct;
                    s_st.fan_on = ps2.fan_on != 0;
                    s_st.fan_pct = ps2.fan_pct;
                    s_st.thermo_x10 = ps2.thermo_x10;
                    s_st.thermo_mode = ps2.thermo_mode;
                    s_st.pur_mode = ps2.pur_mode;
                    s_st.door_locked = ps2.door_locked != 0;
                    s_st.alarm_mode = ps2.alarm_mode;
                    s_st.active_scene = ps2.active_scene;
                    s_st.media_playing = ps2.media_playing != 0;
                    s_st.track_idx = ps2.track_idx % 3;
                    s_st.vac_state = ps2.vac_state;
                    migrated = true;
                } else {
                    PersistedLauncherStateV1 ps1{};
                    size_t len1 = sizeof(ps1);
                    if (nvs_get_blob(h, "state_v1", &ps1, &len1) == ESP_OK && len1 == sizeof(ps1) && ps1.magic == 0x53484C31) {
                        s_st.light_on = ps1.light_on != 0;
                        s_st.light_pct = ps1.light_pct;
                        s_st.ac_on = ps1.ac_on != 0;
                        s_st.ac_mode = ps1.ac_mode;
                        s_st.ac_temp_x10 = ps1.ac_temp_x10;
                        s_st.blind_pct = ps1.blind_pct;
                        s_st.fan_on = ps1.fan_on != 0;
                        s_st.fan_pct = ps1.fan_pct;
                        s_st.thermo_x10 = ps1.thermo_x10;
                        s_st.thermo_mode = ps1.thermo_mode;
                        s_st.pur_mode = ps1.pur_mode;
                        s_st.door_locked = ps1.door_locked != 0;
                        s_st.alarm_mode = ps1.alarm_mode;
                        s_st.active_scene = ps1.active_scene;
                        migrated = true;
                    }
                }
            }
        }
        nvs_close(h);
    }
    if (migrated) {
        save_launcher_state_nvs();
    }
}

static bool s_nvs_dirty = false;
static uint32_t s_nvs_dirty_tick = 0;

static void flush_nvs_if_dirty(bool force)
{
    if (!s_nvs_dirty) {
        return;
    }
    if (force || (lv_tick_get() - s_nvs_dirty_tick >= 800)) {
        s_nvs_dirty = false;
        save_launcher_state_nvs();
    }
}

static void notify_state_change(const char *entity_id, const char *attr, int32_t value)
{
    if (!s_st.wired_home) {
        return;
    }
    s_nvs_dirty = true;
    s_nvs_dirty_tick = lv_tick_get();
    if (s_backend_cb) {
        s_backend_cb(entity_id, attr, value, s_backend_ctx);
    }
}

static void ensure_wifi_started()
{
    if (s_st.wifi_inited) {
        return;
    }
    (void)esp_netif_init();
    (void)esp_event_loop_create_default();
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    if (esp_wifi_init(&cfg) == ESP_OK) {
        esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &wifi_event_handler, nullptr);
        esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &wifi_event_handler, nullptr);
        esp_wifi_set_mode(WIFI_MODE_STA);
        esp_wifi_start();
        s_st.wifi_inited = true;
    }
}

static void connect_wifi(const char *ssid, const char *pass)
{
    if (!ssid || !ssid[0]) {
        return;
    }
    char ssid_buf[sizeof(s_st.wifi_ssid)] = {0};
    char pass_buf[sizeof(s_st.wifi_pass)] = {0};
    std::snprintf(ssid_buf, sizeof(ssid_buf), "%s", ssid);
    std::snprintf(pass_buf, sizeof(pass_buf), "%s", pass ? pass : "");

    taskENTER_CRITICAL(&s_wifi_mux);
    std::memcpy(s_st.wifi_ssid, ssid_buf, sizeof(s_st.wifi_ssid));
    std::memcpy(s_st.wifi_pass, pass_buf, sizeof(s_st.wifi_pass));
    s_st.wifi_connected = false;
    s_st.wifi_ip[0] = '\0';
    s_st.wifi_err[0] = '\0';
    taskEXIT_CRITICAL(&s_wifi_mux);

    save_wifi_nvs(ssid_buf, pass_buf);

    ensure_wifi_started();
    if (!s_st.wifi_inited) {
        refresh_wifi_status_ui();
        return;
    }

    wifi_config_t wcfg{};
    const size_t ssid_len = std::strlen(ssid_buf);
    std::memcpy(wcfg.sta.ssid, ssid_buf, ssid_len < sizeof(wcfg.sta.ssid) ? ssid_len : sizeof(wcfg.sta.ssid));
    const size_t pass_len = std::strlen(pass_buf);
    std::memcpy(wcfg.sta.password, pass_buf, pass_len < sizeof(wcfg.sta.password) ? pass_len : sizeof(wcfg.sta.password));
    wcfg.sta.threshold.authmode = pass_buf[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;

    esp_wifi_disconnect();
    esp_wifi_set_config(WIFI_IF_STA, &wcfg);
    esp_wifi_connect();
    refresh_wifi_status_ui();
}

static void close_password_sheet()
{
    if (s_pwd_sheet && lv_obj_is_valid(s_pwd_sheet)) {
        lv_obj_delete_async(s_pwd_sheet);
    }
    s_pwd_sheet = nullptr;
    s_pwd_ta = nullptr;
}

static void submit_password_sheet()
{
    if (!s_pwd_ta || !lv_obj_is_valid(s_pwd_ta) || !s_pwd_ssid[0]) {
        close_password_sheet();
        return;
    }
    const char *pass = lv_textarea_get_text(s_pwd_ta);
    connect_wifi(s_pwd_ssid, pass ? pass : "");
    if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
        char msg[64];
        std::snprintf(msg, sizeof(msg), "Connecting to %s...", s_pwd_ssid);
        lv_label_set_text(s_wifi_modal_status, msg);
    }
    close_password_sheet();
}

static void open_password_sheet(const char *ssid)
{
    if (!ssid || !ssid[0]) {
        return;
    }
    close_password_sheet();
    std::snprintf(s_pwd_ssid, sizeof(s_pwd_ssid), "%s", ssid);

    const int32_t scr_w = lv_display_get_horizontal_resolution(nullptr);
    const int32_t scr_h = lv_display_get_vertical_resolution(nullptr);
    const bool compact = (scr_h <= 500 || scr_w <= 820);
    const int32_t card_w = scr_w - (compact ? 36 : 64);

    lv_obj_t *top = lv_layer_top();
    s_pwd_sheet = lv_obj_create(top);
    lv_obj_set_size(s_pwd_sheet, scr_w, scr_h);
    lv_obj_set_pos(s_pwd_sheet, 0, 0);
    lv_obj_remove_flag(s_pwd_sheet, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(s_pwd_sheet, lv_color_hex(0xE8EEF6), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_pwd_sheet, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_pwd_sheet, 0, LV_PART_MAIN);
    lv_obj_set_style_radius(s_pwd_sheet, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_pwd_sheet, 0, LV_PART_MAIN);

    // Top bar (matching brookesia_app_settings wifi_connect)
    lv_obj_t *hdr = lv_obj_create(s_pwd_sheet);
    lv_obj_set_size(hdr, card_w, compact ? 40 : 44);
    lv_obj_align(hdr, LV_ALIGN_TOP_MID, 0, compact ? 10 : 14);
    lv_obj_set_style_bg_opa(hdr, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(hdr, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(hdr, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(hdr, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(hdr, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t *btn_cancel = lv_button_create(hdr);
    lv_obj_set_size(btn_cancel, compact ? 96 : 108, compact ? 34 : 38);
    lv_obj_set_style_radius(btn_cancel, compact ? 17 : 19, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn_cancel, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn_cancel, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(btn_cancel, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(btn_cancel, lv_color_hex(0xCBD5E1), LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn_cancel, 0, LV_PART_MAIN);
    lv_obj_t *l_cancel = lv_label_create(btn_cancel);
    lv_label_set_text(l_cancel, "<  Wi-Fi");
    lv_obj_set_style_text_color(l_cancel, lv_color_hex(0x0F172A), LV_PART_MAIN);
    lv_obj_center(l_cancel);
    lv_obj_add_event_cb(btn_cancel, [](lv_event_t *) {
        close_password_sheet();
    }, LV_EVENT_CLICKED, nullptr);

    lv_obj_t *title = lv_label_create(hdr);
    lv_label_set_text(title, "Join Network");
    lv_obj_set_style_text_color(title, lv_color_hex(0x0F172A), LV_PART_MAIN);

    lv_obj_t *btn_join = lv_button_create(hdr);
    lv_obj_set_size(btn_join, compact ? 102 : 114, compact ? 34 : 38);
    lv_obj_set_style_radius(btn_join, compact ? 17 : 19, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn_join, lv_color_hex(0x2563EB), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn_join, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn_join, 0, LV_PART_MAIN);
    lv_obj_t *l_join = lv_label_create(btn_join);
    lv_label_set_text(l_join, "Connect");
    lv_obj_set_style_text_color(l_join, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_center(l_join);
    lv_obj_add_event_cb(btn_join, [](lv_event_t *) {
        submit_password_sheet();
    }, LV_EVENT_CLICKED, nullptr);

    // Card 1: Selected network (matching wifi_connect.json network_card)
    lv_obj_t *net_card = lv_obj_create(s_pwd_sheet);
    lv_obj_set_size(net_card, card_w, compact ? 62 : 82);
    lv_obj_align(net_card, LV_ALIGN_TOP_MID, 0, compact ? 56 : 70);
    lv_obj_set_style_bg_color(net_card, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(net_card, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(net_card, compact ? 14 : 16, LV_PART_MAIN);
    lv_obj_set_style_border_width(net_card, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(net_card, lv_color_hex(0xCBD5E1), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(net_card, compact ? 16 : 20, LV_PART_MAIN);
    lv_obj_set_style_pad_ver(net_card, compact ? 8 : 12, LV_PART_MAIN);
    lv_obj_set_flex_flow(net_card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(net_card, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(net_card, compact ? 2 : 4, LV_PART_MAIN);

    lv_obj_t *cap = lv_label_create(net_card);
    lv_label_set_text(cap, "SELECTED NETWORK");
    lv_obj_set_style_text_color(cap, lv_color_hex(0x64748B), LV_PART_MAIN);

    char net_line[80];
    std::snprintf(net_line, sizeof(net_line), "%s   \xE2\x80\xA2   WPA / WPA2 Secured", s_pwd_ssid);
    lv_obj_t *ssid_lbl = lv_label_create(net_card);
    lv_label_set_text(ssid_lbl, net_line);
    lv_obj_set_style_text_color(ssid_lbl, lv_color_hex(0x0F172A), LV_PART_MAIN);

    // Card 2: Password row (matching wifi_connect.json password_card)
    lv_obj_t *pwd_card = lv_obj_create(s_pwd_sheet);
    lv_obj_set_size(pwd_card, card_w, compact ? 54 : 64);
    lv_obj_align(pwd_card, LV_ALIGN_TOP_MID, 0, compact ? 126 : 166);
    lv_obj_remove_flag(pwd_card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(pwd_card, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(pwd_card, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(pwd_card, compact ? 14 : 16, LV_PART_MAIN);
    lv_obj_set_style_border_width(pwd_card, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(pwd_card, lv_color_hex(0xCBD5E1), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(pwd_card, compact ? 16 : 20, LV_PART_MAIN);
    lv_obj_set_flex_flow(pwd_card, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(pwd_card, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(pwd_card, compact ? 12 : 16, LV_PART_MAIN);

    lv_obj_t *lbl = lv_label_create(pwd_card);
    lv_label_set_text(lbl, "Password");
    lv_obj_set_width(lbl, compact ? 90 : 110);
    lv_obj_set_style_text_color(lbl, lv_color_hex(0x0F172A), LV_PART_MAIN);

    s_pwd_ta = lv_textarea_create(pwd_card);
    lv_obj_set_height(s_pwd_ta, compact ? 38 : 44);
    lv_obj_set_flex_grow(s_pwd_ta, 1);
    lv_textarea_set_one_line(s_pwd_ta, true);
    lv_textarea_set_cursor_click_pos(s_pwd_ta, true);
    lv_textarea_set_placeholder_text(s_pwd_ta, "Enter Wi-Fi password");
    lv_obj_set_style_bg_color(s_pwd_ta, lv_color_hex(0xF8FAFC), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_pwd_ta, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(s_pwd_ta, 10, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_pwd_ta, 2, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_pwd_ta, lv_color_hex(0x2563EB), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_pwd_ta, 12, LV_PART_MAIN);
    lv_obj_set_style_pad_ver(s_pwd_ta, compact ? 6 : 8, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_pwd_ta, lv_color_hex(0x0F172A), LV_PART_MAIN);
    const lv_style_selector_t sel_cur = static_cast<lv_style_selector_t>(LV_PART_CURSOR) | static_cast<lv_style_selector_t>(LV_STATE_FOCUSED);
    lv_obj_set_style_border_width(s_pwd_ta, 2, sel_cur);
    lv_obj_set_style_border_color(s_pwd_ta, lv_color_hex(0x2563EB), sel_cur);
    lv_obj_set_style_border_side(s_pwd_ta, LV_BORDER_SIDE_LEFT, sel_cur);
    lv_obj_add_state(s_pwd_ta, LV_STATE_FOCUSED);
    if (std::strcmp(s_pwd_ssid, s_st.wifi_ssid) == 0 && s_st.wifi_pass[0]) {
        lv_textarea_set_text(s_pwd_ta, s_st.wifi_pass);
    }

    // Polished iOS-style rounded keycap keyboard docked at bottom
    lv_obj_t *kb = lv_keyboard_create(s_pwd_sheet);
    lv_obj_set_size(kb, scr_w, compact ? 276 : 340);
    lv_obj_align(kb, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_obj_remove_flag(kb, LV_OBJ_FLAG_HIDDEN);
    lv_obj_move_foreground(kb);
    lv_obj_set_style_bg_color(kb, lv_color_hex(0xD1D5DB), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(kb, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(kb, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(kb, 10, LV_PART_MAIN);
    lv_obj_set_style_pad_row(kb, 8, LV_PART_MAIN);
    lv_obj_set_style_pad_column(kb, 6, LV_PART_MAIN);

    lv_obj_set_style_bg_color(kb, lv_color_hex(0xFFFFFF), LV_PART_ITEMS);
    lv_obj_set_style_bg_opa(kb, LV_OPA_COVER, LV_PART_ITEMS);
    lv_obj_set_style_radius(kb, 8, LV_PART_ITEMS);
    lv_obj_set_style_border_width(kb, 1, LV_PART_ITEMS);
    lv_obj_set_style_border_color(kb, lv_color_hex(0xCBD5E1), LV_PART_ITEMS);
    lv_obj_set_style_shadow_width(kb, 0, LV_PART_ITEMS);
    lv_obj_set_style_text_color(kb, lv_color_hex(0x0F172A), LV_PART_ITEMS);

    const lv_style_selector_t sel_key_pr = static_cast<lv_style_selector_t>(LV_PART_ITEMS) | static_cast<lv_style_selector_t>(LV_STATE_PRESSED);
    lv_obj_set_style_bg_color(kb, lv_color_hex(0x2563EB), sel_key_pr);
    lv_obj_set_style_text_color(kb, lv_color_hex(0xFFFFFF), sel_key_pr);

    lv_keyboard_set_textarea(kb, s_pwd_ta);
    lv_obj_add_event_cb(s_pwd_ta, [](lv_event_t *e) {
        lv_obj_t *k = static_cast<lv_obj_t *>(lv_event_get_user_data(e));
        if (k && lv_obj_is_valid(k) && s_pwd_ta && lv_obj_is_valid(s_pwd_ta)) {
            lv_obj_add_state(s_pwd_ta, LV_STATE_FOCUSED);
            lv_keyboard_set_textarea(k, s_pwd_ta);
            lv_obj_remove_flag(k, LV_OBJ_FLAG_HIDDEN);
            lv_obj_move_foreground(k);
        }
    }, LV_EVENT_CLICKED, kb);
    lv_obj_add_event_cb(kb, [](lv_event_t *) {
        if (s_pwd_ta && lv_obj_is_valid(s_pwd_ta)) {
            ESP_LOGI(TAG, "Password input len=%u", static_cast<unsigned>(std::strlen(lv_textarea_get_text(s_pwd_ta))));
        }
    }, LV_EVENT_VALUE_CHANGED, nullptr);
    lv_obj_add_event_cb(kb, [](lv_event_t *) {
        submit_password_sheet();
    }, LV_EVENT_READY, nullptr);
    lv_obj_add_event_cb(kb, [](lv_event_t *) {
        close_password_sheet();
    }, LV_EVENT_CANCEL, nullptr);
}

static void render_wifi_scan_results()
{
    if (!s_wifi_list || !lv_obj_is_valid(s_wifi_list)) {
        return;
    }
    s_st.scanning = false;
    lv_obj_clean(s_wifi_list);

    uint16_t ap_num = 10;
    wifi_ap_record_t aps[10] {};
    esp_wifi_scan_get_ap_records(&ap_num, aps);
    if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
        if (s_st.wifi_connected) {
            char msg[80];
            std::snprintf(msg, sizeof(msg), "Connected to %s", s_st.wifi_ssid);
            lv_label_set_text(s_wifi_modal_status, msg);
        } else {
            char msg[64];
            std::snprintf(msg, sizeof(msg), "Found %u networks  \xE2\x80\xA2  Tap to connect", static_cast<unsigned>(ap_num));
            lv_label_set_text(s_wifi_modal_status, msg);
        }
    }
    if (ap_num == 0) {
        lv_obj_t *lbl = lv_label_create(s_wifi_list);
        lv_label_set_text(lbl, "No Wi-Fi networks found. Tap Scan to retry.");
        lv_obj_set_style_text_color(lbl, lv_color_hex(0x64748B), LV_PART_MAIN);
        return;
    }

    for (uint16_t i = 0; i < ap_num; ++i) {
        std::snprintf(s_scanned_ssids[i], sizeof(s_scanned_ssids[i]), "%s", reinterpret_cast<const char *>(aps[i].ssid));
        if (!s_scanned_ssids[i][0]) {
            continue;
        }
        const bool is_connected = s_st.wifi_connected && std::strcmp(s_scanned_ssids[i], s_st.wifi_ssid) == 0;
        const bool is_open = (aps[i].authmode == WIFI_AUTH_OPEN);
        s_scanned_open[i] = is_open;

        lv_obj_t *row = lv_button_create(s_wifi_list);
        lv_obj_set_size(row, lv_pct(100), 56);
        lv_obj_set_style_radius(row, 14, LV_PART_MAIN);
        lv_obj_set_style_bg_color(row, lv_color_hex(is_connected ? 0xEFF6FF : 0xF8FAFC), LV_PART_MAIN);
        lv_obj_set_style_bg_opa(row, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_border_width(row, 1, LV_PART_MAIN);
        lv_obj_set_style_border_color(row, lv_color_hex(is_connected ? 0x2563EB : 0xE2E8F0), LV_PART_MAIN);
        lv_obj_set_style_pad_hor(row, 18, LV_PART_MAIN);
        lv_obj_set_style_shadow_width(row, 0, LV_PART_MAIN);
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

        lv_obj_t *l_ssid = lv_label_create(row);
        lv_label_set_text(l_ssid, s_scanned_ssids[i]);
        lv_obj_set_style_text_color(l_ssid, lv_color_hex(is_connected ? 0x1D4ED8 : 0x0F172A), LV_PART_MAIN);

        lv_obj_t *right_grp = lv_obj_create(row);
        lv_obj_set_size(right_grp, LV_SIZE_CONTENT, 30);
        lv_obj_set_style_bg_opa(right_grp, LV_OPA_TRANSP, LV_PART_MAIN);
        lv_obj_set_style_border_width(right_grp, 0, LV_PART_MAIN);
        lv_obj_set_style_pad_all(right_grp, 0, LV_PART_MAIN);
        lv_obj_remove_flag(right_grp, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_flex_flow(right_grp, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(right_grp, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(right_grp, 10, LV_PART_MAIN);

        lv_obj_t *badge = lv_obj_create(right_grp);
        lv_obj_set_size(badge, LV_SIZE_CONTENT, 24);
        lv_obj_set_style_radius(badge, 12, LV_PART_MAIN);
        lv_obj_set_style_bg_color(badge, lv_color_hex(is_connected ? 0xDBEAFE : (is_open ? 0xDCFCE7 : 0xE2E8F0)), LV_PART_MAIN);
        lv_obj_set_style_bg_opa(badge, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_border_width(badge, 0, LV_PART_MAIN);
        lv_obj_set_style_pad_hor(badge, 10, LV_PART_MAIN);
        lv_obj_set_style_pad_ver(badge, 2, LV_PART_MAIN);
        lv_obj_remove_flag(badge, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_t *l_badge = lv_label_create(badge);
        lv_label_set_text(l_badge, is_connected ? "Connected" : (is_open ? "Open" : "WPA"));
        lv_obj_set_style_text_color(l_badge, lv_color_hex(is_connected ? 0x1D4ED8 : (is_open ? 0x15803D : 0x475569)), LV_PART_MAIN);

        char sig[24];
        std::snprintf(sig, sizeof(sig), "%d dBm", aps[i].rssi);
        lv_obj_t *l_sig = lv_label_create(right_grp);
        lv_label_set_text(l_sig, sig);
        lv_obj_set_style_text_color(l_sig, lv_color_hex(0x64748B), LV_PART_MAIN);

        lv_obj_add_event_cb(row, [](lv_event_t *e) {
            const int idx = static_cast<int>(reinterpret_cast<intptr_t>(lv_event_get_user_data(e)));
            if (idx >= 0 && idx < 10 && s_scanned_ssids[idx][0]) {
                if (s_scanned_open[idx]) {
                    connect_wifi(s_scanned_ssids[idx], "");
                    if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
                        char msg[64];
                        std::snprintf(msg, sizeof(msg), "Connecting to %s...", s_scanned_ssids[idx]);
                        lv_label_set_text(s_wifi_modal_status, msg);
                    }
                } else {
                    open_password_sheet(s_scanned_ssids[idx]);
                }
            }
        }, LV_EVENT_CLICKED, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
    }
}

static void start_wifi_scan_async()
{
    if (!s_wifi_list || !lv_obj_is_valid(s_wifi_list)) {
        return;
    }
    ensure_wifi_started();
    if (!s_st.wifi_inited) {
        if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
            lv_label_set_text(s_wifi_modal_status, "Wi-Fi hardware not available");
        }
        return;
    }
    s_st.scan_done = false;
    s_st.scanning = true;
    if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
        lv_label_set_text(s_wifi_modal_status, "Scanning nearby Wi-Fi networks...");
    }
    lv_obj_clean(s_wifi_list);
    lv_obj_t *lbl = lv_label_create(s_wifi_list);
    lv_label_set_text(lbl, "Scanning...");
    lv_obj_set_style_text_color(lbl, lv_color_hex(0x64748B), LV_PART_MAIN);

    wifi_scan_config_t scan_cfg{};
    scan_cfg.show_hidden = false;
    esp_err_t err = esp_wifi_scan_start(&scan_cfg, false);
    if (err != ESP_OK) {
        s_st.scanning = false;
        lv_label_set_text(lbl, "Scan busy, tap Scan to retry");
    }
}

static void close_wifi_modal()
{
    close_password_sheet();
    if (s_wifi_modal && lv_obj_is_valid(s_wifi_modal)) {
        lv_obj_delete_async(s_wifi_modal);
    }
    s_wifi_modal = nullptr;
    s_wifi_list = nullptr;
    s_wifi_modal_status = nullptr;
}

static void open_wifi_modal()
{
    if (s_wifi_modal && lv_obj_is_valid(s_wifi_modal)) {
        return;
    }
    const int32_t scr_w = lv_display_get_horizontal_resolution(nullptr);
    const int32_t scr_h = lv_display_get_vertical_resolution(nullptr);
    const bool compact = (scr_h <= 500 || scr_w <= 820);

    lv_obj_t *top = lv_layer_top();
    s_wifi_modal = lv_obj_create(top);
    lv_obj_set_size(s_wifi_modal, scr_w, scr_h);
    lv_obj_set_pos(s_wifi_modal, 0, 0);
    lv_obj_remove_flag(s_wifi_modal, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(s_wifi_modal, lv_color_hex(0xE2E8F0), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_wifi_modal, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_wifi_modal, 0, LV_PART_MAIN);
    lv_obj_set_style_radius(s_wifi_modal, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_wifi_modal, compact ? 18 : 28, LV_PART_MAIN);
    lv_obj_set_style_pad_ver(s_wifi_modal, compact ? 14 : 20, LV_PART_MAIN);
    lv_obj_set_flex_flow(s_wifi_modal, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(s_wifi_modal, compact ? 10 : 16, LV_PART_MAIN);

    // Clean flat Lumina top bar (no heavy outer box)
    lv_obj_t *hdr = lv_obj_create(s_wifi_modal);
    lv_obj_set_size(hdr, lv_pct(100), 48);
    lv_obj_set_style_bg_opa(hdr, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(hdr, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(hdr, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(hdr, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(hdr, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t *hdr_left = lv_obj_create(hdr);
    lv_obj_set_size(hdr_left, LV_SIZE_CONTENT, 44);
    lv_obj_set_style_bg_opa(hdr_left, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(hdr_left, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(hdr_left, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(hdr_left, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(hdr_left, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(hdr_left, 16, LV_PART_MAIN);

    lv_obj_t *btn_back = lv_button_create(hdr_left);
    lv_obj_set_size(btn_back, 114, 40);
    lv_obj_set_style_radius(btn_back, 20, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn_back, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn_back, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(btn_back, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(btn_back, lv_color_hex(0xE2E8F0), LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn_back, 0, LV_PART_MAIN);
    lv_obj_t *l_back = lv_label_create(btn_back);
    lv_label_set_text(l_back, "<  Settings");
    lv_obj_set_style_text_color(l_back, lv_color_hex(0x0F172A), LV_PART_MAIN);
    lv_obj_center(l_back);
    lv_obj_add_event_cb(btn_back, [](lv_event_t *) {
        close_wifi_modal();
    }, LV_EVENT_CLICKED, nullptr);

    lv_obj_t *title = lv_label_create(hdr_left);
    lv_label_set_text(title, "Wi-Fi");
    lv_obj_set_style_text_color(title, lv_color_hex(0x0F172A), LV_PART_MAIN);

    lv_obj_t *hdr_right = lv_obj_create(hdr);
    lv_obj_set_size(hdr_right, LV_SIZE_CONTENT, 44);
    lv_obj_set_style_bg_opa(hdr_right, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(hdr_right, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(hdr_right, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(hdr_right, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(hdr_right, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(hdr_right, 12, LV_PART_MAIN);

    lv_obj_t *sw_pill = lv_obj_create(hdr_right);
    lv_obj_set_size(sw_pill, LV_SIZE_CONTENT, 40);
    lv_obj_set_style_radius(sw_pill, 20, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw_pill, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(sw_pill, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(sw_pill, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(sw_pill, lv_color_hex(0xE2E8F0), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(sw_pill, 14, LV_PART_MAIN);
    lv_obj_set_flex_flow(sw_pill, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(sw_pill, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(sw_pill, 10, LV_PART_MAIN);

    lv_obj_t *l_sw = lv_label_create(sw_pill);
    lv_label_set_text(l_sw, "WLAN");
    lv_obj_set_style_text_color(l_sw, lv_color_hex(0x334155), LV_PART_MAIN);

    lv_obj_t *wifi_sw = lv_switch_create(sw_pill);
    lv_obj_set_size(wifi_sw, 48, 26);
    style_switch_clear(wifi_sw, 0x2563EB);
    lv_obj_add_state(wifi_sw, LV_STATE_CHECKED);
    lv_obj_add_event_cb(wifi_sw, [](lv_event_t *e) {
        bool on = lv_obj_has_state(static_cast<lv_obj_t *>(lv_event_get_target(e)), LV_STATE_CHECKED);
        if (on) {
            start_wifi_scan_async();
            refresh_wifi_status_ui();
        } else {
            if (s_st.wifi_inited) {
                esp_wifi_disconnect();
            }
            taskENTER_CRITICAL(&s_wifi_mux);
            s_st.wifi_connected = false;
            s_st.wifi_ip[0] = '\0';
            s_st.wifi_err[0] = '\0';
            taskEXIT_CRITICAL(&s_wifi_mux);
            if (s_wifi_list && lv_obj_is_valid(s_wifi_list)) {
                lv_obj_clean(s_wifi_list);
            }
            refresh_wifi_status_ui();
            if (s_wifi_modal_status && lv_obj_is_valid(s_wifi_modal_status)) {
                lv_label_set_text(s_wifi_modal_status, "Wi-Fi is turned off");
            }
        }
    }, LV_EVENT_VALUE_CHANGED, nullptr);

    lv_obj_t *btn_scan = lv_button_create(hdr_right);
    lv_obj_set_size(btn_scan, 96, 40);
    lv_obj_set_style_radius(btn_scan, 20, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn_scan, lv_color_hex(0x2563EB), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn_scan, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn_scan, 0, LV_PART_MAIN);
    lv_obj_t *l_scan = lv_label_create(btn_scan);
    lv_label_set_text(l_scan, "Scan");
    lv_obj_set_style_text_color(l_scan, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_center(l_scan);
    lv_obj_add_event_cb(btn_scan, [](lv_event_t *) {
        start_wifi_scan_async();
    }, LV_EVENT_CLICKED, nullptr);

    // Status banner card
    lv_obj_t *status_card = lv_obj_create(s_wifi_modal);
    lv_obj_set_size(status_card, lv_pct(100), 54);
    lv_obj_set_style_bg_color(status_card, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(status_card, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(status_card, 16, LV_PART_MAIN);
    lv_obj_set_style_border_width(status_card, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(status_card, lv_color_hex(0xE2E8F0), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(status_card, 18, LV_PART_MAIN);
    lv_obj_set_flex_flow(status_card, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(status_card, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(status_card, 12, LV_PART_MAIN);

    lv_obj_t *dot = lv_obj_create(status_card);
    lv_obj_set_size(dot, 10, 10);
    lv_obj_set_style_radius(dot, 5, LV_PART_MAIN);
    lv_obj_set_style_bg_color(dot, lv_color_hex(s_st.wifi_connected ? 0x10B981 : 0x2563EB), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(dot, 0, LV_PART_MAIN);

    s_wifi_modal_status = lv_label_create(status_card);
    lv_label_set_text(s_wifi_modal_status, s_st.wifi_connected ? "Connected" : "Scanning nearby Wi-Fi networks...");
    lv_obj_set_style_text_color(s_wifi_modal_status, lv_color_hex(0x1E293B), LV_PART_MAIN);

    // Available networks card
    lv_obj_t *list_card = lv_obj_create(s_wifi_modal);
    lv_obj_set_width(list_card, lv_pct(100));
    lv_obj_set_flex_grow(list_card, 1);
    lv_obj_remove_flag(list_card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(list_card, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(list_card, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(list_card, 18, LV_PART_MAIN);
    lv_obj_set_style_border_width(list_card, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(list_card, lv_color_hex(0xE2E8F0), LV_PART_MAIN);
    lv_obj_set_style_pad_all(list_card, compact ? 12 : 16, LV_PART_MAIN);
    lv_obj_set_flex_flow(list_card, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(list_card, compact ? 8 : 10, LV_PART_MAIN);

    lv_obj_t *sec_lbl = lv_label_create(list_card);
    lv_label_set_text(sec_lbl, "AVAILABLE NETWORKS");
    lv_obj_set_style_text_color(sec_lbl, lv_color_hex(0x64748B), LV_PART_MAIN);

    s_wifi_list = lv_obj_create(list_card);
    lv_obj_set_width(s_wifi_list, lv_pct(100));
    lv_obj_set_flex_grow(s_wifi_list, 1);
    lv_obj_set_style_bg_opa(s_wifi_list, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_wifi_list, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_wifi_list, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(s_wifi_list, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(s_wifi_list, 8, LV_PART_MAIN);

    start_wifi_scan_async();
}

static void wire_all_interactive_cards();

static void wire_and_project_new_screens();

static void clock_timer_cb(lv_timer_t *)
{
    flush_nvs_if_dirty(false);
    static uint32_t tick = 0;
    if (s_pwd_sheet && lv_obj_is_valid(s_pwd_sheet)) {
        return;
    }
    wire_and_project_new_screens();
    bool scan_ready = false;
    taskENTER_CRITICAL(&s_wifi_mux);
    if (s_st.scan_done) {
        s_st.scan_done = false;
        scan_ready = true;
    }
    taskEXIT_CRITICAL(&s_wifi_mux);
    if (scan_ready) {
        render_wifi_scan_results();
    }
    if ((++tick % 4) != 0) {
        return;
    }
    time_t now = 0;
    time(&now);
    struct tm ti {};
    localtime_r(&now, &ti);
    if (ti.tm_year + 1900 >= 2024) {
        s_st.sntp_synced = true;
        char buf[16];
        std::snprintf(buf, sizeof(buf), "%02d:%02d", ti.tm_hour, ti.tm_min);
        update_all_clocks(buf);
    }
    refresh_wifi_status_ui();
}

static void bind_click(const char *scr, const char *path, lv_event_cb_t cb, void *ud = nullptr)
{
    lv_obj_t *obj = find_node(scr, path);
    if (obj) {
        lv_obj_add_flag(obj, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_ext_click_area(obj, 10);
        const lv_style_selector_t sel_pr = static_cast<lv_style_selector_t>(LV_PART_MAIN) | static_cast<lv_style_selector_t>(LV_STATE_PRESSED);
        lv_obj_set_style_opa(obj, LV_OPA_80, sel_pr);
        lv_obj_add_event_cb(obj, cb, LV_EVENT_CLICKED, ud);
    }
}

static void bind_value(const char *scr, const char *path, lv_event_cb_t cb, void *ud = nullptr)
{
    lv_obj_t *obj = find_node(scr, path);
    if (obj) {
        lv_obj_add_event_cb(obj, cb, LV_EVENT_VALUE_CHANGED, ud);
    }
}

static void wire_all_interactive_cards()
{
    if (!s_st.wired_home && get_screen_registry("smart_home_dashboard")) {
        s_st.wired_home = true;
        enhance_nav_responsiveness("smart_home_dashboard");
        // 1. Home: Living Main Light
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/header_row/power_ring",
        [](lv_event_t *) {
            s_st.light_on = !s_st.light_on;
            refresh_light_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/preset_a",
        [](lv_event_t *) {
            s_st.light_on = true;
            s_st.light_pct = 25;
            refresh_light_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/preset_b",
        [](lv_event_t *) {
            s_st.light_on = true;
            s_st.light_pct = 64;
            refresh_light_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/preset_c",
        [](lv_event_t *) {
            s_st.light_on = true;
            s_st.light_pct = 100;
            refresh_light_ui();
        });
        bind_value("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/slider_block/brightness_slider",
        [](lv_event_t *e) {
            int v = lv_slider_get_value(static_cast<lv_obj_t *>(lv_event_get_target(e)));
            s_st.light_pct = v;
            s_st.light_on = (v > 0);
            refresh_light_ui();
        });

        // 2. Home: Living AC
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/header_row/ac_power_ring",
        [](lv_event_t *) {
            s_st.ac_on = !s_st.ac_on;
            refresh_ac_ui("power");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/stepper_row/btn_temp_down",
        [](lv_event_t *) {
            const bool was_on = s_st.ac_on;
            if (s_st.ac_temp_x10 > 160) {
                s_st.ac_temp_x10 -= 5;
            }
            s_st.ac_on = true;
            if (!was_on) {
                notify_state_change("climate.living_ac", "power", 1);
            }
            refresh_ac_ui("temperature_x10");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/stepper_row/btn_temp_up",
        [](lv_event_t *) {
            const bool was_on = s_st.ac_on;
            if (s_st.ac_temp_x10 < 300) {
                s_st.ac_temp_x10 += 5;
            }
            s_st.ac_on = true;
            if (!was_on) {
                notify_state_change("climate.living_ac", "power", 1);
            }
            refresh_ac_ui("temperature_x10");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/mode_row/mode_cool",
        [](lv_event_t *) {
            const bool was_on = s_st.ac_on;
            s_st.ac_on = true;
            s_st.ac_mode = 0;
            if (!was_on) {
                notify_state_change("climate.living_ac", "power", 1);
            }
            refresh_ac_ui("mode");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/mode_row/mode_heat",
        [](lv_event_t *) {
            const bool was_on = s_st.ac_on;
            s_st.ac_on = true;
            s_st.ac_mode = 1;
            if (!was_on) {
                notify_state_change("climate.living_ac", "power", 1);
            }
            refresh_ac_ui("mode");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_climate_main/mode_row/mode_auto",
        [](lv_event_t *) {
            const bool was_on = s_st.ac_on;
            s_st.ac_on = true;
            s_st.ac_mode = 2;
            if (!was_on) {
                notify_state_change("climate.living_ac", "power", 1);
            }
            refresh_ac_ui("mode");
        });

        // 3. Home: Living Blind
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_presets/blind_p25",
        [](lv_event_t *) {
            s_st.blind_pct = 25;
            refresh_blind_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_presets/blind_p50",
        [](lv_event_t *) {
            s_st.blind_pct = 50;
            refresh_blind_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_presets/blind_p100",
        [](lv_event_t *) {
            s_st.blind_pct = 100;
            refresh_blind_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_actions/blind_down",
        [](lv_event_t *) {
            s_st.blind_pct = (s_st.blind_pct >= 15) ? s_st.blind_pct - 15 : 0;
            refresh_blind_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_actions/blind_stop",
        [](lv_event_t *) {
            char buf[32];
            std::snprintf(buf, sizeof(buf), "Paused \xE2\x80\xA2 %d%%", s_st.blind_pct);
            set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_hdr/blind_title_col/blind_sub", buf);
        });
        bind_value("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_bar",
        [](lv_event_t *e) {
            s_st.blind_pct = lv_bar_get_value(static_cast<lv_obj_t *>(lv_event_get_target(e)));
            refresh_blind_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_primary_cards/slot_blind_living/blind_actions/blind_up",
        [](lv_event_t *) {
            s_st.blind_pct = (s_st.blind_pct <= 85) ? s_st.blind_pct + 15 : 100;
            refresh_blind_ui();
        });

        // 4. Home: All Lights Master Switch
        style_switch_clear(find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/master_switch_bar/master_power_sw"), 0x2563EB);
        bind_value("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/master_switch_bar/master_power_sw",
        [](lv_event_t *e) {
            bool on = lv_obj_has_state(static_cast<lv_obj_t *>(lv_event_get_target(e)), LV_STATE_CHECKED);
            set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/all_hdr/all_cnt_pill/all_cnt_lbl", on ? "3 / 3" : "0 / 3");
            set_label("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/all_hdr/all_title_col/all_sub", on ? "All Circuits On" : "All Circuits Off");
            const uint32_t dot_hex = on ? 0x10B981 : 0x94A3B8;
            if (lv_obj_t *d = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/rooms_pill_row/room_chip_living/room_dot_living")) {
                lv_obj_set_style_bg_color(d, lv_color_hex(dot_hex), LV_PART_MAIN);
            }
            if (lv_obj_t *d = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/rooms_pill_row/room_chip_bed/room_dot_bed")) {
                lv_obj_set_style_bg_color(d, lv_color_hex(dot_hex), LV_PART_MAIN);
            }
            if (lv_obj_t *d = find_node("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_all_lights/rooms_pill_row/room_chip_hall/room_dot_hall")) {
                lv_obj_set_style_bg_color(d, lv_color_hex(dot_hex), LV_PART_MAIN);
            }
        });

        // 5. Home: Bedroom Fan
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_hdr/fan_power_ring",
        [](lv_event_t *) {
            s_st.fan_on = !s_st.fan_on;
            refresh_fan_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_presets/fan_low",
        [](lv_event_t *) {
            s_st.fan_on = true;
            s_st.fan_pct = 40;
            refresh_fan_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_presets/fan_mid",
        [](lv_event_t *) {
            s_st.fan_on = true;
            s_st.fan_pct = 70;
            refresh_fan_ui();
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_presets/fan_high",
        [](lv_event_t *) {
            s_st.fan_on = true;
            s_st.fan_pct = 100;
            refresh_fan_ui();
        });
        bind_value("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_fan_bedroom/fan_slider_block/fan_slider",
        [](lv_event_t *e) {
            int v = lv_slider_get_value(static_cast<lv_obj_t *>(lv_event_get_target(e)));
            s_st.fan_pct = v;
            s_st.fan_on = (v > 0);
            refresh_fan_ui();
        });

        // 6. Home: Living Speaker
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/media_controls/media_prev",
        [](lv_event_t *) {
            s_st.track_idx = (s_st.track_idx + 2) % 3;
            refresh_media_ui("track_idx");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/media_controls/media_pause",
        [](lv_event_t *) {
            s_st.media_playing = !s_st.media_playing;
            refresh_media_ui("playing");
        });
        bind_click("smart_home_dashboard", "/smart_home_dashboard/main_content/row_secondary_cards/slot_media_speaker/media_controls/media_next",
        [](lv_event_t *) {
            s_st.track_idx = (s_st.track_idx + 1) % 3;
            refresh_media_ui("track_idx");
        });
    }

    // 6.5 Rooms: 8 Room Quick-Toggle Buttons
    if (!s_st.wired_rooms && get_screen_registry("rooms_hub")) {
        s_st.wired_rooms = true;
        enhance_nav_responsiveness("rooms_hub");
        static const char *const kRoomBtns[8] = {
            "/rooms_hub/rooms_content/rooms_row_top/room_living_card/quick_row/sub_light",
            "/rooms_hub/rooms_content/rooms_row_top/room_living_card/quick_row/sub_ac",
            "/rooms_hub/rooms_content/rooms_row_top/room_living_card/quick_row/sub_blind",
            "/rooms_hub/rooms_content/rooms_row_top/room_living_card/quick_row/sub_fan",
            "/rooms_hub/rooms_content/rooms_row_top/room_bedroom_card/quick_row/sub_light",
            "/rooms_hub/rooms_content/rooms_row_top/room_bedroom_card/quick_row/sub_ac",
            "/rooms_hub/rooms_content/rooms_row_top/room_bedroom_card/quick_row/sub_blind",
            "/rooms_hub/rooms_content/rooms_row_top/room_bedroom_card/quick_row/sub_fan",
        };
        static const char *const kRoomEntities[8] = {
            "room.living_light", "room.living_ac", "room.living_blind", "room.living_fan",
            "room.bedroom_light", "room.bedroom_ac", "room.bedroom_blind", "room.bedroom_fan",
        };
        for (int i = 0; i < 8; ++i) {
            lv_obj_t *btn = find_node("rooms_hub", kRoomBtns[i]);
            if (btn) {
                const bool checked = ((s_st.room_quick_mask >> i) & 1U) != 0;
                if (checked) {
                    lv_obj_add_state(btn, LV_STATE_CHECKED);
                    lv_obj_set_style_bg_color(btn, lv_color_hex(0xDBEAFE), LV_PART_MAIN);
                } else {
                    lv_obj_remove_state(btn, LV_STATE_CHECKED);
                    lv_obj_set_style_bg_color(btn, lv_color_hex(0xF1F5F9), LV_PART_MAIN);
                }
                lv_obj_add_event_cb(btn, [](lv_event_t *e) {
                    lv_obj_t *b = static_cast<lv_obj_t *>(lv_event_get_target(e));
                    const int idx = static_cast<int>(reinterpret_cast<intptr_t>(lv_event_get_user_data(e)));
                    if (!b || idx < 0 || idx >= 8) {
                        return;
                    }
                    const bool was_checked = lv_obj_has_state(b, LV_STATE_CHECKED);
                    if (was_checked) {
                        lv_obj_remove_state(b, LV_STATE_CHECKED);
                        lv_obj_set_style_bg_color(b, lv_color_hex(0xF1F5F9), LV_PART_MAIN);
                        s_st.room_quick_mask &= static_cast<uint8_t>(~(1U << idx));
                    } else {
                        lv_obj_add_state(b, LV_STATE_CHECKED);
                        lv_obj_set_style_bg_color(b, lv_color_hex(0xDBEAFE), LV_PART_MAIN);
                        s_st.room_quick_mask |= static_cast<uint8_t>(1U << idx);
                    }
                    notify_state_change(kRoomEntities[idx], "power", was_checked ? 0 : 1);
                }, LV_EVENT_CLICKED, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
            }
        }
    }

    // 7. Climate: Central Thermostat & Air Purifier
    if (!s_st.wired_climate && get_screen_registry("climate_air_hub")) {
        s_st.wired_climate = true;
        enhance_nav_responsiveness("climate_air_hub");
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/dial_row/btn_minus",
        [](lv_event_t *) {
            if (s_st.thermo_x10 > 160) {
                s_st.thermo_x10 -= 5;
            } refresh_thermo_ui();
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/dial_row/btn_plus",
        [](lv_event_t *) {
            if (s_st.thermo_x10 < 300) {
                s_st.thermo_x10 += 5;
            } refresh_thermo_ui();
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/mode_row/tp_cool", [](lv_event_t *) {
            s_st.thermo_mode = 0;
            refresh_thermo_ui("mode");
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/mode_row/tp_heat", [](lv_event_t *) {
            s_st.thermo_mode = 1;
            refresh_thermo_ui("mode");
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/mode_row/tp_eco", [](lv_event_t *) {
            s_st.thermo_mode = 2;
            refresh_thermo_ui("mode");
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/mode_row/tp_auto", [](lv_event_t *) {
            s_st.thermo_mode = 3;
            refresh_thermo_ui("mode");
        });

        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_purifier_card/mode_row/pur_sleep", [](lv_event_t *) {
            s_st.pur_mode = 0;
            refresh_purifier_ui();
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_purifier_card/mode_row/pur_auto", [](lv_event_t *) {
            s_st.pur_mode = 1;
            refresh_purifier_ui();
        });
        bind_click("climate_air_hub", "/climate_air_hub/clim_content/clim_row_top/clim_purifier_card/mode_row/pur_turbo", [](lv_event_t *) {
            s_st.pur_mode = 2;
            refresh_purifier_ui();
        });
    }

    // 8. Security: Doorbell, Lock, Alarm
    if (!s_st.wired_security && get_screen_registry("security_doorbell")) {
        s_st.wired_security = true;
        enhance_nav_responsiveness("security_doorbell");
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/action_row/btn_talk",
        [](lv_event_t *) {
            s_st.doorbell_talking = !s_st.doorbell_talking;
            refresh_security_ui("doorbell.front.talking");
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/action_row/btn_unlock",
        [](lv_event_t *) {
            s_st.door_locked = false;
            refresh_security_ui("lock.front_door");
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_doorbell_card/action_row/btn_mute",
        [](lv_event_t *) {
            s_st.doorbell_muted = !s_st.doorbell_muted;
            refresh_security_ui("doorbell.front.muted");
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_top/sec_lock_card/toggle_lock_btn",
        [](lv_event_t *) {
            s_st.door_locked = !s_st.door_locked;
            refresh_security_ui("lock.front_door");
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/alarm_modes/arm_disarm", [](lv_event_t *) {
            s_st.alarm_mode = 0;
            refresh_security_ui();
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/alarm_modes/arm_home", [](lv_event_t *) {
            s_st.alarm_mode = 1;
            refresh_security_ui();
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/alarm_modes/arm_away", [](lv_event_t *) {
            s_st.alarm_mode = 2;
            refresh_security_ui();
        });
        bind_click("security_doorbell", "/security_doorbell/sec_content/sec_row_bottom/sec_alarm_card/alarm_modes/arm_night", [](lv_event_t *) {
            s_st.alarm_mode = 3;
            refresh_security_ui();
        });
    }

    // 9. Devices: Vacuum & Washer
    if (!s_st.wired_devices && get_screen_registry("appliances_media")) {
        s_st.wired_devices = true;
        enhance_nav_responsiveness("appliances_media");
        bind_click("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_vacuum_card/vac_actions/vac_clean", [](lv_event_t *) {
            s_st.vac_state = 1;
            refresh_devices_ui();
        });
        bind_click("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_vacuum_card/vac_actions/vac_pause", [](lv_event_t *) {
            s_st.vac_state = 2;
            refresh_devices_ui();
        });
        bind_click("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_vacuum_card/vac_actions/vac_dock", [](lv_event_t *) {
            s_st.vac_state = 3;
            refresh_devices_ui();
        });
        bind_click("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/wash_actions/wash_pause", [](lv_event_t *) {
            s_st.wash_paused = !s_st.wash_paused;
            refresh_devices_ui("washer.paused");
        });
        bind_click("appliances_media", "/appliances_media/dev_content/dev_row_top/dev_washer_card/wash_actions/wash_dry", [](lv_event_t *) {
            s_st.wash_dry = !s_st.wash_dry;
            refresh_devices_ui("washer.dry_mode");
        });
    }

    // 10. Cards: Scenes + Draggable Battery Progress Bars
    if (!s_st.wired_cards && get_screen_registry("minimalist_cards")) {
        s_st.wired_cards = true;
        enhance_nav_responsiveness("minimalist_cards");
        bind_click("minimalist_cards", "/minimalist_cards/cards_content/scenes_strip/scene_morning/trigger_btn", [](lv_event_t *) {
            s_st.active_scene = 0;
            refresh_scenes_ui();
        });
        bind_click("minimalist_cards", "/minimalist_cards/cards_content/scenes_strip/scene_movie/trigger_btn", [](lv_event_t *) {
            s_st.active_scene = 1;
            refresh_scenes_ui();
        });
        bind_click("minimalist_cards", "/minimalist_cards/cards_content/scenes_strip/scene_away/trigger_btn", [](lv_event_t *) {
            s_st.active_scene = 2;
            refresh_scenes_ui();
        });
        auto bind_bat = [](const char *card_prefix) {
            std::string bar_path = std::string(card_prefix) + "/level_bar";
            std::string txt_path = std::string(card_prefix) + "/value_row/level_text";
            std::string pill_path = std::string(card_prefix) + "/header_row/state_pill/state_pill_label";
            lv_obj_t *bar = find_node("minimalist_cards", bar_path.c_str());
            lv_obj_t *txt = find_node("minimalist_cards", txt_path.c_str());
            lv_obj_t *pill = find_node("minimalist_cards", pill_path.c_str());
            if (!bar) {
                return;
            }
            struct BatCtx {
                lv_obj_t *txt;
                lv_obj_t *pill;
            };
            auto *ctx = new BatCtx{txt, pill};
            lv_obj_add_event_cb(bar, [](lv_event_t *e) {
                auto *b = static_cast<lv_obj_t *>(lv_event_get_target(e));
                auto *c = static_cast<BatCtx *>(lv_event_get_user_data(e));
                int v = lv_bar_get_value(b);
                char buf[16];
                std::snprintf(buf, sizeof(buf), "%d%%", v);
                if (c->txt && lv_obj_is_valid(c->txt)) {
                    lv_label_set_text(c->txt, buf);
                }
                if (c->pill && lv_obj_is_valid(c->pill)) {
                    lv_label_set_text(c->pill, v >= 50 ? "Healthy" : (v >= 20 ? "Low" : "Critical"));
                }
            }, LV_EVENT_VALUE_CHANGED, ctx);
            lv_obj_add_event_cb(bar, [](lv_event_t *e) {
                delete static_cast<BatCtx *>(lv_event_get_user_data(e));
            }, LV_EVENT_DELETE, ctx);
        };
        bind_bat("/minimalist_cards/cards_content/battery_row/gallery_bat_ok");
        bind_bat("/minimalist_cards/cards_content/battery_row/gallery_bat_warn");
        bind_bat("/minimalist_cards/cards_content/battery_row/gallery_bat_low");
    }

    // 11. Settings: Sliders + Wi-Fi Config Modal
    if (!s_st.wired_settings && get_screen_registry("system_settings")) {
        s_st.wired_settings = true;
        enhance_nav_responsiveness("system_settings");
        bind_value("system_settings", "/system_settings/set_content/set_row_1/set_display_card/disp_bl_row/disp_bl_slider",
        [](lv_event_t *e) {
            int v = lv_slider_get_value(static_cast<lv_obj_t *>(lv_event_get_target(e)));
            char buf[16];
            std::snprintf(buf, sizeof(buf), "%d%%", v);
            set_label("system_settings", "/system_settings/set_content/set_row_1/set_display_card/disp_bl_row/disp_bl_hdr/disp_bl_val", buf);
            using DisplayHelper = esp_brookesia::service::helper::Display;
            if (DisplayHelper::is_running()) {
                const int clamped = (v < 5) ? 5 : (v > 100 ? 100 : v);
                (void)DisplayHelper::call_function_sync(
                    DisplayHelper::FunctionId::SetBacklightBrightness,
                    1.0,
                    static_cast<double>(clamped),
                    esp_brookesia::service::helper::Timeout(100)
                );
            }
        });
        bind_value("system_settings", "/system_settings/set_content/set_row_2/set_audio_card/aud_vol_block/aud_vol_slider",
        [](lv_event_t *e) {
            int v = lv_slider_get_value(static_cast<lv_obj_t *>(lv_event_get_target(e)));
            char buf[16];
            std::snprintf(buf, sizeof(buf), "%d%%", v);
            set_label("system_settings", "/system_settings/set_content/set_row_2/set_audio_card/aud_vol_block/aud_vol_hdr/aud_vol_val", buf);
        });
        style_switch_clear(find_node("system_settings", "/system_settings/set_content/set_row_1/set_display_card/disp_autodim_row/disp_autodim_sw"), 0x2563EB);
        style_switch_clear(find_node("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_local_row/net_local_sw"), 0x10B981);
        style_switch_clear(find_node("system_settings", "/system_settings/set_content/set_row_2/set_audio_card/aud_click_row/aud_click_sw"), 0x2563EB);
        bind_click("system_settings", "/system_settings/set_content/set_row_1/set_net_card", [](lv_event_t *) {
            open_wifi_modal();
        });
        bind_click("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr", [](lv_event_t *) {
            open_wifi_modal();
        });
        bind_click("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_tcol", [](lv_event_t *) {
            open_wifi_modal();
        });
        bind_click("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_hdr/net_pill", [](lv_event_t *) {
            open_wifi_modal();
        });
        bind_click("system_settings", "/system_settings/set_content/set_row_1/set_net_card/net_info_row", [](lv_event_t *) {
            open_wifi_modal();
        });
        if (lv_obj_t *net_card = find_node("system_settings", "/system_settings/set_content/set_row_1/set_net_card")) {
            lv_obj_t *btn_wifi = lv_button_create(net_card);
            lv_obj_set_size(btn_wifi, lv_pct(100), 40);
            lv_obj_set_style_radius(btn_wifi, 12, LV_PART_MAIN);
            lv_obj_set_style_bg_color(btn_wifi, lv_color_hex(0x2563EB), LV_PART_MAIN);
            lv_obj_set_style_bg_opa(btn_wifi, LV_OPA_COVER, LV_PART_MAIN);
            lv_obj_set_style_shadow_width(btn_wifi, 0, LV_PART_MAIN);
            lv_obj_t *l_wifi = lv_label_create(btn_wifi);
            lv_label_set_text(l_wifi, "Configure Wi-Fi  >");
            lv_obj_set_style_text_color(l_wifi, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
            lv_obj_center(l_wifi);
            lv_obj_add_event_cb(btn_wifi, [](lv_event_t *) {
                open_wifi_modal();
            }, LV_EVENT_CLICKED, nullptr);
        }
        refresh_wifi_status_ui();
    }
}

static void project_persisted_state_to_ui()
{
    s_restoring_ui = true;
    refresh_light_ui();
    refresh_ac_ui();
    refresh_blind_ui();
    refresh_fan_ui();
    refresh_media_ui();
    refresh_thermo_ui();
    refresh_purifier_ui();
    refresh_security_ui();
    refresh_devices_ui();
    refresh_scenes_ui();
    s_restoring_ui = false;
    refresh_wifi_status_ui();
}

static uint8_t current_wired_screen_mask()
{
    return (s_st.wired_home ? 1U : 0U) | (s_st.wired_rooms ? 2U : 0U) |
           (s_st.wired_climate ? 4U : 0U) | (s_st.wired_security ? 8U : 0U) |
           (s_st.wired_devices ? 16U : 0U) | (s_st.wired_cards ? 32U : 0U) |
           (s_st.wired_settings ? 64U : 0U);
}

static bool ensure_nvs_initialized()
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "NVS partition issue (%s), erasing and re-initializing", esp_err_to_name(err));
        if (nvs_flash_erase() == ESP_OK) {
            err = nvs_flash_init();
        }
    }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "nvs_flash_init failed: %s", esp_err_to_name(err));
        return false;
    }
    return true;
}

static void wire_and_project_new_screens()
{
    const uint8_t prev_mask = current_wired_screen_mask();
    wire_all_interactive_cards();
    const uint8_t curr_mask = current_wired_screen_mask();
    if (curr_mask != prev_mask) {
        project_persisted_state_to_ui();
    }
}

} // namespace

extern "C" {
    /* jsonui:user-hooks-begin */

    void smart_home_register_backend(
        void (*cb)(const char *entity_id, const char *attr, int32_t value, void *user_ctx),
        void *user_ctx)
    {
        s_backend_cb = cb;
        s_backend_ctx = user_ctx;
    }

    uint8_t app_hooks_wired_screen_mask(void)
    {
        return current_wired_screen_mask();
    }

    void app_hooks_init(void)
    {
        (void)ensure_nvs_initialized();
        load_wifi_nvs();
        load_launcher_state_nvs();
    }

    void app_hooks_started(void)
    {
        wire_all_interactive_cards();
        project_persisted_state_to_ui();
        if (s_st.wifi_ssid[0]) {
            connect_wifi(s_st.wifi_ssid, s_st.wifi_pass);
        }
        if (!s_clock_timer) {
            s_clock_timer = lv_timer_create(clock_timer_cb, 250, nullptr);
        }
        ESP_LOGI(TAG, "Interactive card hooks & Wi-Fi/SNTP ready (wired_mask=0x%02x)",
                 static_cast<unsigned>(current_wired_screen_mask()));
    }

    void app_hooks_action(const char *action, lv_obj_t *target)
    {
        (void)target;
        wire_and_project_new_screens();
        if (action && action[0]) {
            notify_state_change("launcher", action, 1);
        }
        ESP_LOGI(TAG, "Action: %s", action ? action : "(null)");
    }

    void app_hooks_stop(void)
    {
        if (s_clock_timer) {
            lv_timer_delete(s_clock_timer);
            s_clock_timer = nullptr;
        }
        flush_nvs_if_dirty(true);
        close_wifi_modal();
        s_st.wired_home = false;
        s_st.wired_rooms = false;
        s_st.wired_climate = false;
        s_st.wired_security = false;
        s_st.wired_devices = false;
        s_st.wired_cards = false;
        s_st.wired_settings = false;
    }
    /* jsonui:user-hooks-end */

} // extern "C"
#endif /* ESP_PLATFORM */
