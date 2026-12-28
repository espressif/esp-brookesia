/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "sdkconfig.h"

#if CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT

#include "brookesia/hal_adaptor/board_manager.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_lv_adapter.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lvgl.h"
#include "lvgl/display.hpp"
#include "lvgl/general_services.hpp"
#include "nvs_flash.h"
#include "app_hooks.h"
#include "jsonui_app_facade.h"
#include "perf_trace.h"
#include "ui_handlers.h"

using namespace esp_brookesia;

namespace {
constexpr const char *kTag = "smart_panel";

void setup_7screen_in_lvgl_context(lv_timer_t *timer)
{
    lv_timer_del(timer);

    app_hooks_init();
    auto &manager = jsonui_aot::screen_manager();
    manager.set_owner("smart_home_launcher");
    if (!jsonui_app_facade_init("")) {
        ESP_LOGE(kTag, "jsonui_app_facade_init failed");
        return;
    }

    const char *initial_screen = jsonui_app_facade_screen();
    if (!initial_screen || !manager.show(initial_screen)) {
        ESP_LOGE(kTag, "failed to show initial screen: %s", initial_screen ? initial_screen : "(null)");
        return;
    }

    manager.prewarm_all(nullptr);
    app_hooks_started();

    const uint8_t wired_mask = app_hooks_wired_screen_mask();
    if (wired_mask != 0x7FU) {
        ESP_LOGE(kTag, "7-screen hook binding incomplete: wired_mask=0x%02x (expected 0x7f)",
                 static_cast<unsigned>(wired_mask));
    } else {
        ESP_LOGI(kTag, "7-screen launcher ready: wired_mask=0x%02x (all 7 screens bound)",
                 static_cast<unsigned>(wired_mask));
    }

    perf_trace_start();
    ESP_LOGI(kTag, "heap at ready: internal=%u psram=%u largest_internal=%u",
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)),
             static_cast<unsigned>(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL)));
}

void launcher_7screen_task(void *)
{
    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        nvs_err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(nvs_err);

    ESP_ERROR_CHECK(brookesia_hal_board_manager_init());
    if (!GeneralServices::get_instance().init() || !Display::get_instance().start({})) {
        ESP_LOGE(kTag, "display stack start failed");
        vTaskDelete(nullptr);
        return;
    }

    jsonui_set_action_handler([](const char *action, lv_obj_t *target, void *) {
        if (action != nullptr) {
            (void)jsonui_screen_navigate(action);
            jsonui_app_on_action(action, target);
        }
    }, nullptr);

    if (esp_lv_adapter_lock(1000) != ESP_OK) {
        ESP_LOGE(kTag, "lvgl lock failed");
        vTaskDelete(nullptr);
        return;
    }
    lv_timer_create(setup_7screen_in_lvgl_context, 100, nullptr);
    esp_lv_adapter_unlock();
    vTaskDelete(nullptr);
}

} // namespace

extern "C" void app_main(void)
{
    xTaskCreate(launcher_7screen_task, "launcher", 32768, nullptr, 5, nullptr);
}

#else /* !CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT (legacy single-screen PanelLauncherHost) */

#include "brookesia/hal_adaptor/board_manager.h"
#include "esp_lv_adapter.h"
#include "esp_heap_caps.h"
#include "esp_system.h"
#include "esp_timer.h"
#include <ctime>
#include <cstdio>
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "cards.h"
#include "panel_copy.h"
#include "lvgl.h"
#include "lvgl/display.hpp"
#include "lvgl/general_services.hpp"
#include "panel_aot_adapter.h"
#include "panel_bindings_generated.h"
#include "panel_launcher_host.h"
#include "panel_entity_source.h"
#include "panel_theme_lvgl.h"
#include "room_sheet.h"
#include "perf_trace.h"
#include "nvs_flash.h"

#include <cstring>

void register_launcher_storage_kv_hal();

extern "C" {
    void *smart_home_dashboard_page_create_begin(lv_obj_t *parent, bool hidden);
    bool smart_home_dashboard_page_create_step(void *state, int32_t budget_us);
    lv_obj_t *smart_home_dashboard_page_create_finish(void *state);
}

using namespace esp_brookesia;

namespace {
constexpr const char *kTag = "smart_panel";

lv_obj_t *find_slot(void *registry, const char *path)
{
    return jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
}

void set_hidden(lv_obj_t *obj, bool hidden)
{
    if (!obj) {
        return;
    }
    if (hidden) {
        lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
    }
}

struct timer_dispatch_t {
    void (*cb)(void *);
    void *ctx;
};

void lv_timer_dispatch(lv_timer_t *timer)
{
    auto *dispatch = static_cast<timer_dispatch_t *>(lv_timer_get_user_data(timer));
    if (dispatch && dispatch->cb) {
        dispatch->cb(dispatch->ctx);
    }
}

void *timer_create(uint32_t period_ms, void (*cb)(void *), void *ctx)
{
    auto *dispatch = new timer_dispatch_t{cb, ctx};
    lv_timer_t *t = lv_timer_create(lv_timer_dispatch, period_ms, dispatch);
    if (!t) {
        delete dispatch;
        return nullptr;
    }
    return t;
}

void timer_delete(void *timer)
{
    if (!timer) {
        return;
    }
    auto *t = static_cast<lv_timer_t *>(timer);
    auto *dispatch = static_cast<timer_dispatch_t *>(lv_timer_get_user_data(t));
    lv_timer_del(t);
    delete dispatch;
}

void schedule_batch(void (*cb)(void *), void *ctx)
{
    /* Called from LVGL context (card events / LVGL timers). Creating an
     * lv_async_call timer here would mutate LVGL's timer list while
     * lv_timer_handler iterates it. The host's 16 ms tick flushes the batch. */
    (void)cb;
    (void)ctx;
}

const panel_card_ops_t *resolve_card(const char *type)
{
    return panel_builtin_ops(type);
}

PanelLauncherHost g_host;
panel_entity_source_sim g_source;
uint8_t g_sim_index = 0;

void on_action(const panel_ui_action_t *action, void *)
{
    if (action && action->action && std::strcmp(action->action, "rebind") == 0) {
        if (!g_host.rebind(action->instance, action->entity_id)) {
            ESP_LOGW(kTag, "rebind failed for %s", action->entity_id ? action->entity_id : "-");
        }
        return;
    }
    g_source.publish_action(action);
}

/* Room-card aggregation refs (Home screen): temperature labels + sub-icon
 * labels per room, refreshed from every posted entity state. */
lv_obj_t *g_room_temp[5] = {};
lv_obj_t *g_devices_title = nullptr;
lv_obj_t *g_alerts_chip = nullptr;
lv_obj_t *g_settings_batt_sub = nullptr;
lv_obj_t *g_weather_temp_label = nullptr;
lv_obj_t *g_weather_sub_label = nullptr;
lv_obj_t *g_level_bars[3] = {};
lv_obj_t *g_gauge_arc = nullptr;
lv_obj_t *g_gauge_label = nullptr;
lv_obj_t *g_graph_chart = nullptr;
lv_chart_series_t *g_graph_series = nullptr;
lv_obj_t *g_light_strip_bar = nullptr;
lv_obj_t *g_light_strip_pct = nullptr;
lv_obj_t *g_ms_speaker = nullptr;
lv_obj_t *g_ms_alarm = nullptr;
lv_obj_t *g_es_kwh = nullptr;
lv_obj_t *g_es_batt_bar = nullptr;
lv_obj_t *g_es_batt_pct = nullptr;
lv_obj_t *g_env_temp = nullptr;
lv_obj_t *g_env_hum = nullptr;
lv_obj_t *g_env_air = nullptr;
struct CatEntry {
    const char *entity;
    int room;
    int screen;
};
const CatEntry kCatEntries[6] = {
    {nullptr, 0, 1},
    {nullptr, 1, 1},
    {nullptr, 3, 1},
    {nullptr, 3, 1},
    {nullptr, 4, 1},
    {nullptr, -1, 2},
};
lv_obj_t *g_scene_subs[4] = {};
const char *g_scene_sub_modes[4] = {"home", "away", "movie", "sleep"};
lv_obj_t *g_room_subs[5][5] = {};
const int kRoomSubCounts[5] = {2, 3, 5, 2, 2};

void update_room_cards(const panel_entity_state_t &state)
{
    auto set_sub = [&](int room, int idx, bool active, uint32_t color) {
        if (idx < kRoomSubCounts[room] && g_room_subs[room][idx]) {
            lv_obj_set_style_text_color(g_room_subs[room][idx],
                                        lv_color_hex(state.online && active ? color : 0x1C1C1E), 0);
        }
    };
    const char *id = state.entity_id;
    static int32_t s_temp_tenths = 235;
    static int32_t s_hum = 52;
    static int32_t s_air = 12;
    auto refresh_weather = [&]() {
        if (g_weather_temp_label) {
            const int64_t raw = s_temp_tenths;
            const uint64_t mag = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            char text[16];
            std::snprintf(text, sizeof(text), "%s%llu.%llu\xc2\xb0", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(mag / 10),
                          static_cast<unsigned long long>(mag % 10));
            lv_label_set_text(g_weather_temp_label, text);
        }
        if (g_weather_sub_label) {
            char text[48];
            std::snprintf(text, sizeof(text), "Humidity %ld%% \xc2\xb7 PM2.5 %ld",
                          (long)s_hum, (long)s_air);
            lv_label_set_text(g_weather_sub_label, text);
        }
    };
    auto set_big = [&](int room, const char *text) {
        if (g_room_temp[room]) {
            lv_label_set_text(g_room_temp[room], text);
        }
    };
    auto set_temp_big = [&](int room, int32_t tenths) {
        const int64_t raw = tenths;
        const uint64_t mag = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
        char text[16];
        std::snprintf(text, sizeof(text), "%s%llu.%llu\xc2\xb0", raw < 0 ? "-" : "",
                      static_cast<unsigned long long>(mag / 10),
                      static_cast<unsigned long long>(mag % 10));
        set_big(room, text);
    };
    /* Home category cards aggregate their own domain: Lights(0), Climate(1),
     * Sensors(2), Media/Security(3), Energy(4). Big number per category:
     * light level, temperature, humidity, alarm state, energy today. */
    if (std::strcmp(id, "light.living_main") == 0) {
        set_sub(0, 0, state.is_on, 0xFF9F0A);
        if (g_level_bars[0]) {
            lv_bar_set_value(g_level_bars[0], state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value), LV_ANIM_OFF);
        }
        char text[16];
        std::snprintf(text, sizeof(text), "%ld%%", (long)(state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value)));
        set_big(0, text);
        if (g_light_strip_bar) {
            lv_bar_set_value(g_light_strip_bar, state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value), LV_ANIM_OFF);
        }
        if (g_light_strip_pct) {
            lv_label_set_text(g_light_strip_pct, text);
        }
    } else if (std::strcmp(id, "switch.all_lights") == 0) {
        set_sub(0, 1, state.is_on, 0xFF9F0A);
    } else if (std::strcmp(id, "climate.living_ac") == 0) {
        set_sub(1, 0, state.is_on, 0x007AFF);
        set_temp_big(1, state.primary_value);
    } else if (std::strcmp(id, "fan.bedroom") == 0) {
        set_sub(1, 1, state.is_on, 0x0FB5A8);
        if (g_level_bars[1]) {
            lv_bar_set_value(g_level_bars[1], state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value), LV_ANIM_OFF);
        }
    } else if (std::strcmp(id, "cover.living_blind") == 0) {
        set_sub(1, 2, state.primary_value > 0, 0x5E5CE6);
        if (g_level_bars[2]) {
            lv_bar_set_value(g_level_bars[2], state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value), LV_ANIM_OFF);
        }
    } else if (std::strcmp(id, "sensor.temperature") == 0) {
        set_sub(2, 0, true, 0x32ADE6);
        s_temp_tenths = state.primary_value;
        refresh_weather();
        set_temp_big(1, state.primary_value);
        if (g_env_temp) {
            const int64_t raw = state.primary_value;
            const uint64_t mag = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
            char text[16];
            std::snprintf(text, sizeof(text), "%s%llu.%llu\xc2\xb0", raw < 0 ? "-" : "",
                          static_cast<unsigned long long>(mag / 10),
                          static_cast<unsigned long long>(mag % 10));
            lv_label_set_text(g_env_temp, text);
        }
        if (g_graph_chart && g_graph_series) {
            int32_t v = state.primary_value / 10;
            if (v < 0) {
                v = 0;
            }
            if (v > 100) {
                v = 100;
            }
            lv_chart_set_next_value(g_graph_chart, g_graph_series, v);
        }
    } else if (std::strcmp(id, "sensor.humidity") == 0) {
        set_sub(2, 1, true, 0x32ADE6);
        s_hum = state.primary_value;
        refresh_weather();
        char text[16];
        std::snprintf(text, sizeof(text), "%ld%%", (long)state.primary_value);
        set_big(2, text);
        if (g_env_hum) {
            lv_label_set_text(g_env_hum, text);
        }
    } else if (std::strcmp(id, "sensor.living_air") == 0) {
        set_sub(2, 2, true, 0x32ADE6);
    } else if (std::strcmp(id, "sensor.air_quality") == 0) {
        set_sub(2, 3, true, 0x32ADE6);
        s_air = state.primary_value;
        refresh_weather();
        if (g_env_air) {
            char text[16];
            std::snprintf(text, sizeof(text), "%ld", (long)state.primary_value);
            lv_label_set_text(g_env_air, text);
        }
    } else if (std::strcmp(id, "sensor.lux") == 0) {
        set_sub(2, 4, state.primary_value > 0, 0xFF9F0A);
        if (g_gauge_arc) {
            int32_t v = state.primary_value / 10;
            if (v < 0) {
                v = 0;
            }
            if (v > 100) {
                v = 100;
            }
            lv_arc_set_value(g_gauge_arc, v);
        }
        if (g_gauge_label) {
            char text[16];
            std::snprintf(text, sizeof(text), "%ld lx", (long)state.primary_value);
            lv_label_set_text(g_gauge_label, text);
        }
    } else if (std::strcmp(id, "media.speaker") == 0) {
        set_sub(3, 0, state.is_on, 0xFF375F);
        if (g_ms_speaker) {
            char text[32];
            if (state.is_on) {
                std::snprintf(text, sizeof(text), "Playing \xc2\xb7 %ld", (long)state.primary_value);
            } else {
                std::snprintf(text, sizeof(text), "Paused");
            }
            lv_label_set_text(g_ms_speaker, text);
        }
    } else if (std::strcmp(id, "alarm.home") == 0) {
        set_sub(3, 1, state.is_on, 0xFF3B30);
        set_big(3, state.is_on ? "Armed" : "Disarmed");
        if (g_ms_alarm) {
            lv_label_set_text(g_ms_alarm, state.is_on ? "Armed" : "Disarmed");
        }
        if (g_alerts_chip) {
            lv_label_set_text(g_alerts_chip, state.is_on ? "Armed" : "Disarmed");
        }
    } else if (std::strcmp(id, "sensor.energy_today") == 0) {
        set_sub(4, 0, true, 0x34C759);
        char text[24];
        std::snprintf(text, sizeof(text), "%ld kWh", (long)state.primary_value);
        set_big(4, text);
        if (g_es_kwh) {
            lv_label_set_text(g_es_kwh, text);
        }
    } else if (std::strcmp(id, "battery.panel") == 0) {
        set_sub(4, 1, true, 0x30D158);
        if (g_es_batt_bar) {
            lv_bar_set_value(g_es_batt_bar, state.primary_value < 0 ? 0 : (state.primary_value > 100 ? 100 : state.primary_value), LV_ANIM_OFF);
        }
        if (g_es_batt_pct) {
            char text[16];
            std::snprintf(text, sizeof(text), "%ld%%", (long)state.primary_value);
            lv_label_set_text(g_es_batt_pct, text);
        }
        if (g_settings_batt_sub) {
            char text[16];
            std::snprintf(text, sizeof(text), "%ld%%", (long)state.primary_value);
            lv_label_set_text(g_settings_batt_sub, text);
        }
    }
}

void on_entity_state(const panel_entity_state_t &state, void *)
{
    update_room_cards(state);
    g_host.post_entity_state(state);
}

void *g_registry = nullptr;
constexpr int kPageCount = 5; /* categories: Lights, Climate, Sensors, MediaSec, Energy */
constexpr int kScreenCount = 5;
lv_obj_t *g_pages[kPageCount] = {};
lv_obj_t *g_screens[kScreenCount] = {};
lv_obj_t *g_nav_labels[kScreenCount] = {};
lv_obj_t *g_nav_icons[kScreenCount] = {};
lv_obj_t *g_nav_bg[kScreenCount] = {};
uint8_t g_active_page = 0;   /* active room inside the Devices screen */
uint8_t g_active_screen = 1; /* 0 home, 1 devices, 2 scenes, 3 settings, 4 me */
lv_obj_t *g_time_label = nullptr;
lv_obj_t *g_weather_chip = nullptr;
lv_obj_t *g_energy_chip = nullptr;

void highlight_nav(uint8_t screen);

/* Screen/room switches invalidate most of the panel; rapid repeats burst
 * flushes into the known DMA2D panel ISR race (coredump-verified). Coalesce
 * switches arriving within 250ms of the previous one. */
uint32_t g_last_switch_tick = 0;
bool try_begin_switch()
{
    const uint32_t now = lv_tick_get();
    if (g_last_switch_tick != 0 && now - g_last_switch_tick < 250) {
        return false;
    }
    g_last_switch_tick = now;
    return true;
}

void show_devices_room(uint8_t room)
{
    if (!try_begin_switch()) {
        ESP_LOGI(kTag, "switch coalesced (room %u)", static_cast<unsigned>(room));
        return;
    }
    /* Single-switch room change: screen containers, room visibility and the
     * host page all move in one pass (no double invalidate storm). */
    ESP_LOGI(kTag, "show_room %u", static_cast<unsigned>(room));
    const bool changed = room != g_active_page;
    g_active_page = room;
    if (g_devices_title) {
        const char *room_names[kPageCount] = {panel_copy::kCatLights, panel_copy::kCatClimate,
                                              panel_copy::kCatSensors, panel_copy::kCatMediaSec,
                                              panel_copy::kCatEnergy
                                             };
        lv_label_set_text(g_devices_title, room_names[room]);
    }
    g_active_screen = 1;
    for (int i = 0; i < kScreenCount; ++i) {
        if (g_screens[i]) {
            if (i == 1) {
                lv_obj_remove_flag(g_screens[i], LV_OBJ_FLAG_HIDDEN);
            } else {
                lv_obj_add_flag(g_screens[i], LV_OBJ_FLAG_HIDDEN);
            }
        }
    }
    highlight_nav(1);
    for (int i = 0; i < kPageCount; ++i) {
        if (!g_pages[i]) {
            continue;
        }
        if (i == room) {
            lv_obj_remove_flag(g_pages[i], LV_OBJ_FLAG_HIDDEN);
            if (changed) {
                lv_obj_scroll_to_y(g_pages[i], 0, LV_ANIM_OFF);
            }
        } else {
            lv_obj_add_flag(g_pages[i], LV_OBJ_FLAG_HIDDEN);
        }
    }
    g_host.switch_page(room);
}

void show_screen(uint8_t screen)
{
    if (!try_begin_switch()) {
        ESP_LOGI(kTag, "switch coalesced (screen %u)", static_cast<unsigned>(screen));
        return;
    }
    ESP_LOGI(kTag, "show_screen %u", static_cast<unsigned>(screen));
    g_active_screen = screen;
    for (int i = 0; i < kScreenCount; ++i) {
        if (!g_screens[i]) {
            continue;
        }
        if (i == screen) {
            lv_obj_remove_flag(g_screens[i], LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(g_screens[i], LV_OBJ_FLAG_HIDDEN);
        }
    }
    highlight_nav(screen);
    if (screen == 0 && g_screens[0]) {
        lv_obj_scroll_to_y(g_screens[0], 0, LV_ANIM_OFF);
    }
    if (screen == 1) {
        /* Roompage visibility persists while the screen was hidden; only the
         * host slot visibility needs restoring to the active room. */
        g_host.switch_page(g_active_page);
        return;
    }
    /* Host page codes: categories 0-4, scenes 5, settings 6, me 7,
     * overview 8 (no bindings; hides every slot). */
    const uint8_t host_page = screen == 0 ? 8 : (screen == 2 ? 5 : (screen == 3 ? 6 : 7));
    g_host.switch_page(host_page);
}

void screen_gesture(lv_event_t *e)
{
    const lv_dir_t dir = lv_indev_get_gesture_dir(lv_indev_active());
    /* Consume the rest of this press: without this, the release after a
     * swipe can still deliver CLICKED to the card/control under the finger
     * (on the previous page). */
    lv_indev_wait_release(lv_indev_active());
    if (g_active_screen != 1) {
        return; /* room swipe cycling exists only on the Devices screen */
    }
    int next = static_cast<int>(g_active_page);
    if (dir == LV_DIR_LEFT) {
        next = (next + 1) % kPageCount;
    } else if (dir == LV_DIR_RIGHT) {
        next = (next + kPageCount - 1) % kPageCount;
    } else {
        return;
    }
    show_devices_room(static_cast<uint8_t>(next));
}

void highlight_nav(uint8_t screen)
{
    for (int i = 0; i < kScreenCount; ++i) {
        const bool selected = i == screen;
        if (g_nav_labels[i]) {
            lv_obj_set_style_text_color(g_nav_labels[i],
                                        lv_color_hex(selected ? 0x007AFF : 0x8E8E93), 0);
        }
        if (g_nav_icons[i]) {
            lv_obj_set_style_text_color(g_nav_icons[i],
                                        lv_color_hex(selected ? 0xFFFFFF : 0x8E8E93), 0);
        }
        if (g_nav_bg[i]) {
            lv_obj_set_style_bg_color(g_nav_bg[i],
                                      lv_color_hex(selected ? 0x007AFF : 0xF2F2F7), 0);
        }
    }
}

void room_sheet_select(uint8_t page, void *)
{
    ESP_LOGI(kTag, "room_sheet_select %u", static_cast<unsigned>(page));
    if (page == 250) {
        show_screen(0); /* All Devices row -> Home overview */
        return;
    }
    show_devices_room(page);
}

void room_sheet_manage(void *)
{
    ESP_LOGI(kTag, "room_sheet_manage");
    panel_open_entity_config("battery.panel");
}

void menu_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "menu_clicked");
    panel_room_sheet_open(room_sheet_select, room_sheet_manage, nullptr, g_active_page);
    ESP_LOGI(kTag, "room sheet opened");
}

void nav_home_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "nav_home");
    show_screen(0);
}

void nav_devices_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "nav_devices");
    show_devices_room(0);
}

void nav_scene_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "nav_scene");
    show_screen(2);
}

void nav_settings_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "nav_settings");
    show_screen(3);
}

void nav_me_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "nav_me");
    show_screen(4);
}

void settings_battery_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "settings_battery");
    panel_open_entity_config("battery.panel");
}

void settings_lights_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "settings_lights");
    panel_open_entity_config("switch.all_lights");
}

void settings_climate_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "settings_climate");
    panel_open_entity_config("climate.living_ac");
}

void settings_person_clicked(lv_event_t *)
{
    ESP_LOGI(kTag, "settings_person");
    panel_open_entity_config("person.thomas");
}

void scene_clicked(lv_event_t *e)
{
    auto *mode = static_cast<const char *>(lv_event_get_user_data(e));
    panel_ui_action_t action{};
    action.entity_id = "scene.welcome_home";
    action.action = "trigger_scene";
    action.mode = mode;
    g_source.publish_action(&action);
    for (int i = 0; i < 4; ++i) {
        if (g_scene_subs[i]) {
            lv_label_set_text(g_scene_subs[i],
                              (mode && std::strcmp(mode, g_scene_sub_modes[i]) == 0) ? "Active" : "Ready");
        }
    }
}

void bind_scene_button(void *registry, const char *path, const char *mode)
{
    lv_obj_t *obj = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (obj) {
        lv_obj_add_event_cb(obj, scene_clicked, LV_EVENT_CLICKED, const_cast<char *>(mode));
    }
}

void set_icon_label(void *registry, const char *path, const char *symbol, uint32_t color, bool center = false,
                    bool large_font = false)
{
    lv_obj_t *label = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (label) {
        lv_label_set_text(label, symbol);
        lv_obj_set_style_text_font(label,
                                   panel_theme_font(large_font ? panel_theme::TypeRole::IconLarge
                                           : panel_theme::TypeRole::IconSmall),
                                   0);
        lv_obj_set_style_text_color(label, lv_color_hex(color), 0);
        if (center) {
            lv_obj_center(label);
        }
    }
}

void room_card_clicked(lv_event_t *e)
{
    const int room = static_cast<int>(reinterpret_cast<intptr_t>(lv_event_get_user_data(e)));
    ESP_LOGI(kTag, "room_card %d", room);
    show_devices_room(static_cast<uint8_t>(room));
}

void bind_room_card(void *registry, const char *path, int room)
{
    lv_obj_t *obj = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (obj) {
        lv_obj_add_event_cb(obj, room_card_clicked, LV_EVENT_CLICKED,
                            reinterpret_cast<void *>(static_cast<intptr_t>(room)));
    }
}

void scene_card_clicked(lv_event_t *e)
{
    (void)e;
    ESP_LOGI(kTag, "scene_card -> scenes screen");
    show_screen(2);
}

void bind_scene_card(void *registry, const char *path)
{
    lv_obj_t *obj = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (obj) {
        lv_obj_add_event_cb(obj, scene_card_clicked, LV_EVENT_CLICKED, nullptr);
    }
}

void cat_clicked(lv_event_t *e)
{
    const auto *entry = static_cast<const CatEntry *>(lv_event_get_user_data(e));
    if (!entry) {
        return;
    }
    if (entry->entity) {
        ESP_LOGI(kTag, "cat_jump %s", entry->entity);
        show_devices_room(static_cast<uint8_t>(entry->room));
        panel_open_entity_detail(entry->entity);
    } else if (entry->room >= 0) {
        ESP_LOGI(kTag, "cat_jump page %d", entry->room);
        show_devices_room(static_cast<uint8_t>(entry->room));
    } else {
        ESP_LOGI(kTag, "cat_jump screen %d", entry->screen);
        show_screen(static_cast<uint8_t>(entry->screen));
    }
}

void bind_cat(void *registry, const char *path, const CatEntry *entry)
{
    lv_obj_t *obj = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (obj) {
        lv_obj_add_event_cb(obj, cat_clicked, LV_EVENT_CLICKED, const_cast<CatEntry *>(entry));
    }
}

void bind_nav(void *registry, const char *path, lv_event_cb_t cb)
{
    lv_obj_t *obj = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (obj) {
        lv_obj_add_event_cb(obj, cb, LV_EVENT_CLICKED, nullptr);
    }
}

void set_nav_icon(void *registry, const char *path, const char *symbol)
{
    lv_obj_t *label = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(registry), path);
    if (label) {
        lv_label_set_text(label, symbol);
        lv_obj_set_style_text_font(label, panel_theme_font(panel_theme::TypeRole::IconSmall), 0);
        lv_obj_center(label);
    }
}

void pump_simulated_state(lv_timer_t *timer)
{
    (void)timer;
    if (g_time_label) {
        std::time_t now = std::time(nullptr);
        std::tm local{};
        localtime_r(&now, &local);
        char clock[8];
        std::snprintf(clock, sizeof(clock), "%02d:%02d", local.tm_hour, local.tm_min);
        if (std::strcmp(lv_label_get_text(g_time_label), clock) != 0) {
            lv_label_set_text(g_time_label, clock);
        }
    }
    const char *id = g_source.entity_id(g_sim_index % g_source.entity_count());
    panel_entity_state_t state = panel_sim_seed_state(id, g_sim_index);
    ++g_sim_index;
    /* Live stat chips on the overview screen mirror environment/energy. */
    static int32_t last_temp_tenths = 235;
    static int32_t last_humidity = 52;
    if (std::strcmp(id, "sensor.temperature") == 0) {
        last_temp_tenths = state.primary_value;
    } else if (std::strcmp(id, "sensor.humidity") == 0) {
        last_humidity = state.primary_value;
    }
    if ((std::strcmp(id, "sensor.temperature") == 0 || std::strcmp(id, "sensor.humidity") == 0) && g_weather_chip) {
        char text[32];
        const int64_t raw = last_temp_tenths;
        const uint64_t magnitude = raw < 0 ? static_cast<uint64_t>(-raw) : static_cast<uint64_t>(raw);
        std::snprintf(text, sizeof(text), "%s%llu.%llu° / %ld%%", raw < 0 ? "-" : "",
                      static_cast<unsigned long long>(magnitude / 10),
                      static_cast<unsigned long long>(magnitude % 10), (long)last_humidity);
        lv_label_set_text(g_weather_chip, text);
    }
    if (std::strcmp(id, "sensor.energy_today") == 0 && g_energy_chip) {
        char text[24];
        std::snprintf(text, sizeof(text), "%ld kWh", (long)state.primary_value);
        lv_label_set_text(g_energy_chip, text);
    }
    on_entity_state(state, nullptr);
}

} // namespace

namespace {

void disable_scrolling(lv_obj_t *obj)
{
    if (!obj) {
        return;
    }
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scrollbar_mode(obj, LV_SCROLLBAR_MODE_OFF);
    /* Styles come from the AOT JSON intentionally (badges, pills, tiles):
     * never wipe bg/border/radius here — doing so made every AOT circle
     * and pill transparent on device (white glyphs on white). */
    for (uint32_t i = 0; i < lv_obj_get_child_count(obj); ++i) {
        disable_scrolling(lv_obj_get_child(obj, i));
    }
}

#if defined(PANEL_SNAPSHOT_DUMP) && LV_USE_SNAPSHOT
void dump_snapshot()
{
    lv_display_t *disp = lv_display_get_default();
    if (!disp) {
        ESP_LOGE(kTag, "no display");
        return;
    }
    const uint32_t w = lv_display_get_horizontal_resolution(disp);
    const uint32_t h = lv_display_get_vertical_resolution(disp);
    const uint32_t buf_size = w * h * 2;
    void *psram = heap_caps_malloc(buf_size, MALLOC_CAP_SPIRAM);
    if (!psram) {
        ESP_LOGE(kTag, "snapshot buffer alloc failed");
        return;
    }
    lv_image_dsc_t dsc{};
    dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
    dsc.header.cf = LV_COLOR_FORMAT_RGB565;
    dsc.header.w = w;
    dsc.header.h = h;
    dsc.header.stride = w * 2;
    dsc.data = static_cast<const uint8_t *>(psram);
    dsc.data_size = buf_size;
    if (lv_snapshot_take_to_buf(lv_scr_act(), LV_COLOR_FORMAT_RGB565, &dsc, psram, buf_size) != LV_RESULT_OK) {
        ESP_LOGE(kTag, "snapshot failed");
        heap_caps_free(psram);
        return;
    }
    struct SnapView {
        const uint8_t *data;
        uint32_t stride;
        uint32_t w;
        uint32_t h;
    } snap{static_cast<const uint8_t *>(dsc.data), dsc.header.stride, w, h};
    const int bpp = 2;
    ESP_LOGI(kTag, "snapshot %ux%u", (unsigned)w, (unsigned)h);
    static const char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const int out_w = 512;
    const int out_h = 300;
    char chunk[97];
    int chunk_len = 0;
    auto emit3 = [&](uint8_t a, uint8_t b, uint8_t c) {
        chunk[chunk_len++] = kTable[a >> 2];
        chunk[chunk_len++] = kTable[((a & 0x3) << 4) | (b >> 4)];
        chunk[chunk_len++] = kTable[((b & 0xF) << 2) | (c >> 6)];
        chunk[chunk_len++] = kTable[c & 0x3F];
        if (chunk_len >= 96) {
            chunk[chunk_len] = 0;
            std::printf("%s\n", chunk);
            chunk_len = 0;
        }
    };
    std::printf("SNAP_BEGIN %d %d RGB565\n", out_w, out_h);
    const uint8_t *data = snap.data;
    const uint32_t stride = snap.stride;
    const uint32_t sw = snap.w;
    const uint32_t sh = snap.h;
    for (int y = 0; y < out_h; ++y) {
        const uint32_t sy = (uint32_t)y * sh / out_h;
        for (int x = 0; x < out_w; ++x) {
            const uint32_t sx = (uint32_t)x * sw / out_w;
            const uint8_t *px = data + sy * stride + sx * bpp;
            emit3(px[0], px[1], bpp == 3 ? px[2] : 0);
        }
    }
    if (chunk_len) {
        chunk[chunk_len] = 0;
        std::printf("%s\n", chunk);
    }
    std::printf("SNAP_END\n");
    heap_caps_free(psram);
}
#endif

void setup_in_lvgl_context(lv_timer_t *timer)
{
    lv_timer_del(timer);
    lv_obj_t *screen = lv_scr_act();
    lv_obj_set_style_bg_color(screen, lv_color_hex(panel_theme::kCanvas), 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    lv_obj_remove_flag(screen, LV_OBJ_FLAG_SCROLLABLE);
    g_source.subscribe(&on_entity_state, nullptr);

    panel_aot_api aot_api{
        smart_home_dashboard_page_create_begin,
        smart_home_dashboard_page_create_step,
        smart_home_dashboard_page_create_finish,
        find_slot,
    };
    panel_aot_root aot_root{};
    panel_host_api host_api{find_slot, set_hidden, timer_create, timer_delete, schedule_batch, resolve_card};

    panel_theme_register_fonts();
    if (!panel_aot_create(lv_scr_act(), &aot_api, &aot_root)) {
        ESP_LOGE(kTag, "panel_aot_create failed");
        return;
    }
    if (!g_host.init(&host_api, aot_root.registry, &on_action, nullptr)) {
        ESP_LOGE(kTag, "host init failed");
        return;
    }
    /* Dummy-draw flush waits signal through an ISR-notify path with a known
     * race (coredumps: signal_dummy_draw_event store fault on screen
     * switches). Force the synchronous present path for this launcher. */
    if (lv_display_t *disp = lv_display_get_default()) {
        const esp_err_t dummy_ret = esp_lv_adapter_set_dummy_draw(disp, false);
        ESP_LOGI(kTag, "dummy draw off: %s", esp_err_to_name(dummy_ret));
    }
    disable_scrolling(aot_root.root);
    g_host.bind(panel_bindings(), panel_binding_count());
    g_registry = aot_root.registry;
    g_pages[0] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices/page_lights");
    g_pages[1] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices/page_climate");
    g_pages[2] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices/page_sensors");
    g_pages[3] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices/page_mediasec");
    g_pages[4] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices/page_energy");
    g_screens[0] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_overview");
    g_screens[1] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_devices");
    g_screens[2] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_scenes");
    g_screens[3] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_settings");
    g_screens[4] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), "/smart_home_dashboard/screen_me");
    /* Room pages + long screens scroll; everything else stays non-scrollable
     * so touch gestures reach cards/controls instead of hijacking scroll. */
    for (int i = 0; i < kPageCount; ++i) {
        if (g_pages[i]) {
            lv_obj_add_flag(g_pages[i], LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_set_scrollbar_mode(g_pages[i], LV_SCROLLBAR_MODE_OFF);
        }
    }
    for (int i : {
                0, 2
            }) {
        if (g_screens[i]) {
            lv_obj_add_flag(g_screens[i], LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_set_scrollbar_mode(g_screens[i], LV_SCROLLBAR_MODE_OFF);
        }
    }
    if (lv_obj_t *menu = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                         "/smart_home_dashboard/screen_devices/devices_header/tab_menu")) {
        lv_obj_add_event_cb(menu, menu_clicked, LV_EVENT_CLICKED, nullptr);
        lv_obj_t *icon = lv_label_create(menu);
        lv_label_set_text(icon, LV_SYMBOL_LIST);
        lv_obj_set_style_text_font(icon, panel_theme_font(panel_theme::TypeRole::IconSmall), 0);
        lv_obj_set_style_text_color(icon, lv_color_hex(0x1C1C1E), 0);
        lv_obj_center(icon);
    }
    bind_nav(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_home", nav_home_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_devices", nav_devices_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_scene", nav_scene_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_settings", nav_settings_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_me", nav_me_clicked);
    set_nav_icon(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_home/nav_home_iconwrap/nav_home_icon", LV_SYMBOL_HOME);
    set_nav_icon(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_devices/nav_devices_iconwrap/nav_devices_icon", LV_SYMBOL_LIST);
    set_nav_icon(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_scene/nav_scene_iconwrap/nav_scene_icon", LV_SYMBOL_PLAY);
    set_nav_icon(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_settings/nav_settings_iconwrap/nav_settings_icon", LV_SYMBOL_SETTINGS);
    /* No user symbol in this LVGL build; HOME stands in for the person card. */
    set_nav_icon(aot_root.registry, "/smart_home_dashboard/bottom_nav/nav_me/nav_me_iconwrap/nav_me_icon", PANEL_FA_USER);
    {
        const char *nav_labels[kScreenCount] = {
            "/smart_home_dashboard/bottom_nav/nav_home/nav_home_label",
            "/smart_home_dashboard/bottom_nav/nav_devices/nav_devices_label",
            "/smart_home_dashboard/bottom_nav/nav_scene/nav_scene_label",
            "/smart_home_dashboard/bottom_nav/nav_settings/nav_settings_label",
            "/smart_home_dashboard/bottom_nav/nav_me/nav_me_label",
        };
        const char *nav_icons[kScreenCount] = {
            "/smart_home_dashboard/bottom_nav/nav_home/nav_home_iconwrap/nav_home_icon",
            "/smart_home_dashboard/bottom_nav/nav_devices/nav_devices_iconwrap/nav_devices_icon",
            "/smart_home_dashboard/bottom_nav/nav_scene/nav_scene_iconwrap/nav_scene_icon",
            "/smart_home_dashboard/bottom_nav/nav_settings/nav_settings_iconwrap/nav_settings_icon",
            "/smart_home_dashboard/bottom_nav/nav_me/nav_me_iconwrap/nav_me_icon",
        };
        const char *nav_wraps[kScreenCount] = {
            "/smart_home_dashboard/bottom_nav/nav_home/nav_home_iconwrap",
            "/smart_home_dashboard/bottom_nav/nav_devices/nav_devices_iconwrap",
            "/smart_home_dashboard/bottom_nav/nav_scene/nav_scene_iconwrap",
            "/smart_home_dashboard/bottom_nav/nav_settings/nav_settings_iconwrap",
            "/smart_home_dashboard/bottom_nav/nav_me/nav_me_iconwrap",
        };
        for (int i = 0; i < kScreenCount; ++i) {
            g_nav_labels[i] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), nav_labels[i]);
            g_nav_icons[i] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), nav_icons[i]);
            g_nav_bg[i] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), nav_wraps[i]);
            if (g_nav_bg[i]) {
                lv_obj_remove_flag(g_nav_bg[i], LV_OBJ_FLAG_CLICKABLE);
            }
        }
    }
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/chips_row/chip_weather/chip_weather_icon", PANEL_FA_THERMOMETER_HALF, 0x32ADE6);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/chips_row/chip_energy/chip_energy_icon", LV_SYMBOL_CHARGE, 0x34C759);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/chips_row/chip_alerts/chip_alerts_icon", LV_SYMBOL_WARNING, 0xFF3B30);
    /* Overview live chips + clock. */
    g_time_label = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                        "/smart_home_dashboard/screen_overview/chips_row/lbl_time");
    g_weather_chip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                          "/smart_home_dashboard/screen_overview/chips_row/chip_weather/chip_weather_label");
    g_energy_chip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                         "/smart_home_dashboard/screen_overview/chips_row/chip_energy/chip_energy_label");
    /* Scene tiles (overview strip + Scenes screen): trigger welcome scene by mode. */
    bind_scene_button(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_home", "home");
    bind_scene_button(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_away", "away");
    bind_scene_button(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_movie", "movie");
    bind_scene_button(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_sleep", "sleep");
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_home/scene_tile_home_icon", LV_SYMBOL_HOME, 0x007AFF, false, true);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_away/scene_tile_away_icon", PANEL_FA_LOCK, 0xFF9F0A, false, true);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_movie/scene_tile_movie_icon", LV_SYMBOL_PLAY, 0xAF52DE, false, true);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_sleep/scene_tile_sleep_icon", PANEL_FA_MOON, 0x8E8E93, false, true);
    /* Settings entry rows. */
    bind_nav(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_battery", settings_battery_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_lights", settings_lights_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_climate", settings_climate_clicked);
    bind_nav(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_person", settings_person_clicked);
    bind_room_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_a/room_card_lights", 0);
    bind_room_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate", 1);
    bind_room_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors", 2);
    bind_room_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_b/room_card_mediasec", 3);
    bind_room_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_energy", 4);
    bind_scene_card(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_scenes");
    {
        /* Category-card refs + glyph injection (mirrors the preview chrome pass). */
        g_room_temp[0] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                              "/smart_home_dashboard/screen_overview/sum_row_a/room_card_lights/room_card_lights_temp");
        g_room_temp[1] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                              "/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate/room_card_climate_temp");
        g_room_temp[2] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                              "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_temp");
        g_room_temp[3] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                              "/smart_home_dashboard/screen_overview/sum_row_b/room_card_mediasec/room_card_mediasec_temp");
        g_room_temp[4] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                              "/smart_home_dashboard/screen_overview/sum_row_c/room_card_energy/room_card_energy_temp");
        const char *sub_paths[5][5] = {
            {"/smart_home_dashboard/screen_overview/sum_row_a/room_card_lights/room_card_lights_sub_light_icon", "/smart_home_dashboard/screen_overview/sum_row_a/room_card_lights/room_card_lights_sub_lights_icon", nullptr, nullptr, nullptr},
            {"/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate/room_card_climate_sub_climate_icon", "/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate/room_card_climate_sub_fan_icon", "/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate/room_card_climate_sub_cover_icon", nullptr, nullptr},
            {"/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_sub_temp_icon", "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_sub_hum_icon", "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_sub_living_air_icon", "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_sub_air_icon", "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_sub_lux_icon"},
            {"/smart_home_dashboard/screen_overview/sum_row_b/room_card_mediasec/room_card_mediasec_sub_media_icon", "/smart_home_dashboard/screen_overview/sum_row_b/room_card_mediasec/room_card_mediasec_sub_alarm_icon", nullptr, nullptr, nullptr},
            {"/smart_home_dashboard/screen_overview/sum_row_c/room_card_energy/room_card_energy_sub_energy_icon", "/smart_home_dashboard/screen_overview/sum_row_c/room_card_energy/room_card_energy_sub_battery_icon", nullptr, nullptr, nullptr},
        };
        const char *sub_glyphs[5][5] = {
            {LV_SYMBOL_POWER, PANEL_FA_LIGHTBULB, nullptr, nullptr, nullptr},
            {PANEL_FA_SNOWFLAKE, LV_SYMBOL_REFRESH, LV_SYMBOL_UP, nullptr, nullptr},
            {PANEL_FA_THERMOMETER_HALF, PANEL_FA_DROPLET, LV_SYMBOL_REFRESH, PANEL_FA_SMOG, PANEL_FA_SUN},
            {LV_SYMBOL_AUDIO, LV_SYMBOL_WARNING, nullptr, nullptr, nullptr},
            {LV_SYMBOL_CHARGE, PANEL_FA_BATTERY_HALF, nullptr, nullptr, nullptr},
        };
        for (int r = 0; r < 5; ++r) {
            for (int i = 0; i < kRoomSubCounts[r]; ++i) {
                g_room_subs[r][i] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), sub_paths[r][i]);
                if (g_room_subs[r][i]) {
                    lv_label_set_text(g_room_subs[r][i], sub_glyphs[r][i]);
                    lv_obj_set_style_text_font(g_room_subs[r][i], panel_theme_font(panel_theme::TypeRole::IconLarge), 0);
                    lv_obj_set_style_text_color(g_room_subs[r][i], lv_color_hex(0x1C1C1E), 0);
                }
            }
        }
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_a/room_card_lights/room_card_lights_badge/room_card_lights_icon", PANEL_FA_LIGHTBULB, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_a/room_card_climate/room_card_climate_badge/room_card_climate_icon", PANEL_FA_SNOWFLAKE, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_b/room_card_sensors/room_card_sensors_badge/room_card_sensors_icon", PANEL_FA_THERMOMETER_HALF, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_b/room_card_mediasec/room_card_mediasec_badge/room_card_mediasec_icon", LV_SYMBOL_AUDIO, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_energy/room_card_energy_badge/room_card_energy_icon", LV_SYMBOL_CHARGE, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_scenes/room_card_scenes_badge/room_card_scenes_icon", LV_SYMBOL_PLAY, 0xFFFFFF, true, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_scenes/room_card_scenes_sub_play_icon", LV_SYMBOL_PLAY, 0xAF52DE, false, true);
        set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/sum_row_c/room_card_scenes/room_card_scenes_sub_moon_icon", PANEL_FA_MOON, 0x8E8E93, false, true);
    }
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_battery/settings_battery/settings_battery_icon", LV_SYMBOL_BATTERY_FULL, 0x30D158);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_lights/settings_lights/settings_lights_icon", PANEL_FA_LIGHTBULB, 0xFF9F0A);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_climate/settings_climate/settings_climate_icon", PANEL_FA_SNOWFLAKE, 0x007AFF);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_settings/settings_person/settings_person/settings_person_icon", PANEL_FA_USER, 0x5E5CE6);
    g_settings_batt_sub = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_settings/settings_battery/settings_battery_sub");
    g_devices_title = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                           "/smart_home_dashboard/screen_devices/devices_header/lbl_devices_title");
    g_alerts_chip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                                         "/smart_home_dashboard/screen_overview/chips_row/chip_alerts/chip_alerts_label");
    {
        const char *scene_subs[4] = {
            "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_home/scene_tile_home_sub",
            "/smart_home_dashboard/screen_scenes/row_sc_a/scene_tile_away/scene_tile_away_sub",
            "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_movie/scene_tile_movie_sub",
            "/smart_home_dashboard/screen_scenes/row_sc_b/scene_tile_sleep/scene_tile_sleep_sub",
        };
        for (int i = 0; i < 4; ++i) {
            g_scene_subs[i] = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry), scene_subs[i]);
        }
    }
    /* Home weather summary refs + sun icon. */
    g_weather_temp_label = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                           "/smart_home_dashboard/screen_overview/home_bento_row/home_weather_card/home_weather_texts/home_weather_temp");
    g_weather_sub_label = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_overview/home_bento_row/home_weather_card/home_weather_texts/home_weather_sub");
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/home_bento_row/home_weather_card/home_weather_badge/home_weather_icon",
                   PANEL_FA_SUN, 0xFF9F0A, true);
    /* Levels card rows (light/fan/cover bars) built into the AOT box. */
    if (lv_obj_t *levels_box = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                               "/smart_home_dashboard/screen_overview/home_bento_row/home_levels_box")) {
        struct LevelRow {
            const char *name;
            uint32_t color;
            int32_t seed;
        };
        const LevelRow rows[3] = {{"Lights", 0xFF9F0A, 64}, {"Fan", 0x0FB5A8, 40}, {"Cover", 0x5E5CE6, 65}};
        for (int i = 0; i < 3; ++i) {
            lv_obj_t *row = lv_obj_create(levels_box);
            lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
            lv_obj_set_style_border_width(row, 0, 0);
            lv_obj_set_style_pad_all(row, 0, 0);
            lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_set_width(row, lv_pct(100));
            lv_obj_set_height(row, 32);
            lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
            lv_obj_set_flex_align(row, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
            lv_obj_set_style_pad_column(row, 12, 0);
            lv_obj_t *name = lv_label_create(row);
            lv_label_set_text(name, rows[i].name);
            lv_obj_set_style_text_font(name, panel_theme_font(panel_theme::TypeRole::Body), 0);
            lv_obj_set_style_text_color(name, lv_color_hex(panel_theme::kInk), 0);
            lv_obj_t *bar = lv_bar_create(row);
            lv_obj_remove_flag(bar, LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_remove_flag(bar, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_remove_flag(bar, LV_OBJ_FLAG_GESTURE_BUBBLE);
            lv_obj_set_flex_grow(bar, 1);
            lv_obj_set_height(bar, 10);
            lv_bar_set_range(bar, 0, 100);
            lv_bar_set_value(bar, rows[i].seed, LV_ANIM_OFF);
            lv_obj_set_style_bg_opa(bar, LV_OPA_TRANSP, LV_PART_MAIN);
            lv_obj_set_style_bg_color(bar, lv_color_hex(rows[i].color), LV_PART_INDICATOR);
            lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_INDICATOR);
            lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_MAIN);
            lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
            g_level_bars[i] = bar;
        }
    }
    /* Me light gauge (lux arc + center label). */
    if (lv_obj_t *gauge_box = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                              "/smart_home_dashboard/screen_me/me_gauge_box")) {
        lv_obj_set_flex_align(gauge_box, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        g_gauge_arc = lv_arc_create(gauge_box);
        lv_obj_remove_flag(g_gauge_arc, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_size(g_gauge_arc, 150, 150);
        lv_arc_set_rotation(g_gauge_arc, 180);
        lv_arc_set_bg_angles(g_gauge_arc, 0, 180);
        lv_arc_set_range(g_gauge_arc, 0, 100);
        lv_arc_set_value(g_gauge_arc, 54);
        lv_obj_remove_style(g_gauge_arc, nullptr, LV_PART_KNOB);
        lv_obj_set_style_arc_width(g_gauge_arc, 14, LV_PART_INDICATOR);
        lv_obj_set_style_arc_width(g_gauge_arc, 14, LV_PART_MAIN);
        lv_obj_set_style_arc_color(g_gauge_arc, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
        lv_obj_set_style_arc_color(g_gauge_arc, lv_color_hex(0xFF9F0A), LV_PART_INDICATOR);
        g_gauge_label = lv_label_create(g_gauge_arc);
        lv_label_set_text(g_gauge_label, "544 lx");
        lv_obj_set_style_text_font(g_gauge_label, panel_theme_font(panel_theme::TypeRole::Body), 0);
        lv_obj_set_style_text_color(g_gauge_label, lv_color_hex(panel_theme::kInk), 0);
        lv_obj_center(g_gauge_label);
    }
    /* Climate temperature history chart. */
    if (lv_obj_t *graph_box = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                              "/smart_home_dashboard/screen_devices/page_climate/graph_box")) {
        g_graph_chart = lv_chart_create(graph_box);
        lv_obj_remove_flag(g_graph_chart, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_remove_flag(g_graph_chart, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_size(g_graph_chart, lv_pct(100), 132);
        lv_obj_set_style_bg_opa(g_graph_chart, LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(g_graph_chart, 0, 0);
        lv_obj_set_style_pad_all(g_graph_chart, 0, 0);
        lv_obj_set_style_line_width(g_graph_chart, 2, LV_PART_ITEMS);
        lv_obj_set_style_line_color(g_graph_chart, lv_color_hex(0x32ADE6), LV_PART_ITEMS);
        lv_obj_set_style_size(g_graph_chart, 0, 0, LV_PART_INDICATOR);
        lv_chart_set_type(g_graph_chart, LV_CHART_TYPE_LINE);
        lv_chart_set_point_count(g_graph_chart, 12);
        lv_chart_set_range(g_graph_chart, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
        lv_chart_set_div_line_count(g_graph_chart, 0, 0);
        g_graph_series = lv_chart_add_series(g_graph_chart, lv_color_hex(0x32ADE6), LV_CHART_AXIS_PRIMARY_Y);
        for (int32_t v : {
                    30, 34, 32, 40, 38, 45, 42, 50, 47, 55, 52, 58
                }) {
            lv_chart_set_next_value(g_graph_chart, g_graph_series, v);
        }
    }

    /* Per-category aggregate strips (second row filling each Devices page):
     * Lights brightness, Media/Security status, Energy today + battery,
     * Sensors environment trio. Values refresh in update_room_cards. */
    auto make_spacer = [](lv_obj_t *parent) {
        lv_obj_t *spacer = lv_obj_create(parent);
        lv_obj_set_style_bg_opa(spacer, LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(spacer, 0, 0);
        lv_obj_set_style_pad_all(spacer, 0, 0);
        lv_obj_remove_flag(spacer, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_remove_flag(spacer, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_width(spacer, lv_pct(100));
        lv_obj_set_flex_grow(spacer, 1);
        return spacer;
    };
    auto make_strip_bar = [](lv_obj_t *parent, uint32_t color, int32_t seed) {
        lv_obj_t *bar = lv_bar_create(parent);
        lv_obj_remove_flag(bar, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_remove_flag(bar, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_remove_flag(bar, LV_OBJ_FLAG_GESTURE_BUBBLE);
        lv_obj_set_width(bar, lv_pct(100));
        lv_obj_set_height(bar, 18);
        lv_bar_set_range(bar, 0, 100);
        lv_bar_set_value(bar, seed, LV_ANIM_OFF);
        lv_obj_set_style_bg_color(bar, lv_color_hex(panel_theme::kSunken), LV_PART_MAIN);
        lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_bg_color(bar, lv_color_hex(color), LV_PART_INDICATOR);
        lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_INDICATOR);
        lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_MAIN);
        lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
        return bar;
    };
    if (lv_obj_t *strip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_devices/page_lights/lights_strip")) {
        make_spacer(strip);
        g_light_strip_pct = lv_label_create(strip);
        lv_label_set_text(g_light_strip_pct, "64%");
        lv_obj_set_style_text_font(g_light_strip_pct, panel_theme_font(panel_theme::TypeRole::Display), 0);
        lv_obj_set_style_text_color(g_light_strip_pct, lv_color_hex(panel_theme::kInk), 0);
        g_light_strip_bar = make_strip_bar(strip, 0xFF9F0A, 64);
    }
    if (lv_obj_t *strip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_devices/page_mediasec/mediasec_strip")) {
        make_spacer(strip);
        struct MsDef {
            const char *caption;
            lv_obj_t **value;
            const char *seed;
        };
        const MsDef defs[2] = {{"Speaker", &g_ms_speaker, "Playing"}, {"Alarm", &g_ms_alarm, "Armed"}};
        for (const auto &def : defs) {
            lv_obj_t *row = lv_obj_create(strip);
            lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
            lv_obj_set_style_border_width(row, 0, 0);
            lv_obj_set_style_pad_all(row, 0, 0);
            lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_set_width(row, lv_pct(100));
            lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
            lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
            lv_obj_t *caption = lv_label_create(row);
            lv_label_set_text(caption, def.caption);
            lv_obj_set_style_text_font(caption, panel_theme_font(panel_theme::TypeRole::Label), 0);
            lv_obj_set_style_text_color(caption, lv_color_hex(panel_theme::kInk3), 0);
            *def.value = lv_label_create(row);
            lv_label_set_text(*def.value, def.seed);
            lv_obj_set_style_text_font(*def.value, panel_theme_font(panel_theme::TypeRole::Title), 0);
            lv_obj_set_style_text_color(*def.value, lv_color_hex(panel_theme::kInk), 0);
        }
    }
    if (lv_obj_t *strip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_devices/page_energy/energy_strip")) {
        make_spacer(strip);
        g_es_kwh = lv_label_create(strip);
        lv_label_set_text(g_es_kwh, "64 kWh");
        lv_obj_set_style_text_font(g_es_kwh, panel_theme_font(panel_theme::TypeRole::Display), 0);
        lv_obj_set_style_text_color(g_es_kwh, lv_color_hex(panel_theme::kInk), 0);
        lv_obj_t *row = lv_obj_create(strip);
        lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(row, 0, 0);
        lv_obj_set_style_pad_all(row, 0, 0);
        lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_width(row, lv_pct(100));
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_t *caption = lv_label_create(row);
        lv_label_set_text(caption, "Battery");
        lv_obj_set_style_text_font(caption, panel_theme_font(panel_theme::TypeRole::Label), 0);
        lv_obj_set_style_text_color(caption, lv_color_hex(panel_theme::kInk3), 0);
        g_es_batt_pct = lv_label_create(row);
        lv_label_set_text(g_es_batt_pct, "66%");
        lv_obj_set_style_text_font(g_es_batt_pct, panel_theme_font(panel_theme::TypeRole::Title), 0);
        lv_obj_set_style_text_color(g_es_batt_pct, lv_color_hex(panel_theme::kInk), 0);
        g_es_batt_bar = make_strip_bar(strip, 0x30D158, 66);
    }
    if (lv_obj_t *strip = jsonui_registry_find(static_cast<jsonui_view_registry_t *>(aot_root.registry),
                          "/smart_home_dashboard/screen_devices/page_sensors/row_b/env_strip")) {
        make_spacer(strip);
        lv_obj_t *row = lv_obj_create(strip);
        lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
        lv_obj_set_style_border_width(row, 0, 0);
        lv_obj_set_style_pad_all(row, 0, 0);
        lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_width(row, lv_pct(100));
        lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
        struct EnvDef {
            const char *caption;
            lv_obj_t **value;
            const char *seed;
        };
        const EnvDef defs[3] = {{"Temperature", &g_env_temp, "23.4\xc2\xb0"},
            {"Humidity", &g_env_hum, "52%"}, {"PM2.5", &g_env_air, "16"}
        };
        for (const auto &def : defs) {
            lv_obj_t *col = lv_obj_create(row);
            lv_obj_set_style_bg_opa(col, LV_OPA_TRANSP, 0);
            lv_obj_set_style_border_width(col, 0, 0);
            lv_obj_set_style_pad_all(col, 0, 0);
            lv_obj_remove_flag(col, LV_OBJ_FLAG_SCROLLABLE);
            lv_obj_remove_flag(col, LV_OBJ_FLAG_CLICKABLE);
            lv_obj_set_flex_flow(col, LV_FLEX_FLOW_COLUMN);
            lv_obj_set_style_pad_row(col, 6, 0);
            lv_obj_set_flex_grow(col, 1);
            lv_obj_t *caption = lv_label_create(col);
            lv_label_set_text(caption, def.caption);
            lv_obj_set_style_text_font(caption, panel_theme_font(panel_theme::TypeRole::Label), 0);
            lv_obj_set_style_text_color(caption, lv_color_hex(panel_theme::kInk3), 0);
            *def.value = lv_label_create(col);
            lv_label_set_text(*def.value, def.seed);
            lv_obj_set_style_text_font(*def.value, panel_theme_font(panel_theme::TypeRole::Title), 0);
            lv_obj_set_style_text_color(*def.value, lv_color_hex(panel_theme::kInk), 0);
        }
    }
    /* Category pills on Home: jump to the owning functional category page. */
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_lights", &kCatEntries[0]);
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_climate", &kCatEntries[1]);
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_media", &kCatEntries[2]);
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_security", &kCatEntries[3]);
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_energy", &kCatEntries[4]);
    bind_cat(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_scenes", &kCatEntries[5]);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_lights/cat_lights_icon", LV_SYMBOL_POWER, 0xFF9F0A);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_climate/cat_climate_icon", PANEL_FA_SNOWFLAKE, 0x007AFF);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_media/cat_media_icon", LV_SYMBOL_AUDIO, 0xFF375F);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_security/cat_security_icon", LV_SYMBOL_WARNING, 0xFF3B30);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_energy/cat_energy_icon", LV_SYMBOL_CHARGE, 0x34C759);
    set_icon_label(aot_root.registry, "/smart_home_dashboard/screen_overview/catnav_row/cat_scenes/cat_scenes_icon", LV_SYMBOL_PLAY, 0xAF52DE);
    lv_obj_add_event_cb(lv_scr_act(), screen_gesture, LV_EVENT_GESTURE, nullptr);
    show_screen(1);

    /* Seed every card with a sensible initial state so the first frame is not
     * a wall of zeros; the 10 s pump then updates one entity per tick. */
    for (std::size_t i = 0; i < g_source.entity_count(); ++i) {
        on_entity_state(panel_sim_seed_state(g_source.entity_id(i), 4), nullptr);
        g_host.flush_batch(); /* batch holds 8 distinct entities; flush per seed */
    }
    perf_trace_start();
    ESP_LOGI(kTag, "heap at ready: internal=%u psram=%u largest_internal=%u",
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_SPIRAM)),
             static_cast<unsigned>(heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL)));
    ESP_LOGI(kTag, "launcher ready: mounted=%u lvgl_ui=%d", g_host.mounted_count(),
             (int)panel_lvgl_ui_enabled());
}

} // namespace

static void launcher_task(void *)
{
    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        nvs_err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(nvs_err);

    register_launcher_storage_kv_hal();
    ESP_ERROR_CHECK(brookesia_hal_board_manager_init());
    if (!GeneralServices::get_instance().init() || !Display::get_instance().start({})) {
        ESP_LOGE(kTag, "display stack start failed");
        vTaskDelete(nullptr);
        return;
    }

    register_generated_builtin_cards();

    // All LVGL object creation runs inside the LVGL task context: a one-shot
    // timer is created under a short lock, then does the setup itself.
    if (esp_lv_adapter_lock(1000) != ESP_OK) {
        ESP_LOGE(kTag, "lvgl lock failed");
        vTaskDelete(nullptr);
        return;
    }
    lv_timer_create(setup_in_lvgl_context, 100, nullptr);
#ifdef PANEL_SNAPSHOT_DUMP
    /* Diagnostic only: dump_snapshot blocks the LVGL task for ~30 s while it
     * base64-streams the framebuffer over UART, starving touch input. Never
     * enable in production builds. */
    lv_timer_create([](lv_timer_t *t) {
        lv_timer_del(t);
        dump_snapshot();
    }, 8000, nullptr);
#endif
    lv_timer_create(pump_simulated_state, 10000, nullptr);
    esp_lv_adapter_unlock();
    vTaskDelete(nullptr);
}

extern "C" void app_main(void)
{
    xTaskCreate(launcher_task, "launcher", 32768, nullptr, 5, nullptr);
}
#endif /* CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT */
