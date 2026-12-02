/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <chrono>
#include <cstdint>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

#include "brookesia/app_smart_home/app.hpp"

#include "sdkconfig.h"
#include "lvgl/log.hpp"
#include "boost/chrono.hpp"
#include "boost/thread.hpp"
#include "lvgl.h"
#include "brookesia/lib_utils/thread_config.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/service_display/service_display.hpp"
#include "brookesia/app_store/app_store_app.hpp"
#include "brookesia/system_super.hpp"
#include "lvgl/general_services.hpp"
#include "lvgl/display.hpp"

using namespace esp_brookesia;

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_P4_TEST
namespace {

void log_p4_check(const char *name, bool value)
{
    BROOKESIA_LOGI("P4 C2 device test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

void run_p4_lifecycle_test(system::super::System &system)
{
    using system::core::MessageDialogButton;
    using system::core::MessageDialogButtonRole;
    using system::core::MessageDialogOptions;

    auto shell = system.get_active_app();
    if (!shell) {
        BROOKESIA_LOGW("P4 C2 device test: no active shell app");
        return;
    }
    const auto shell_id = shell->app_id;
    const auto shell_screen = std::string(system.get_screen_registry().active(shell->manifest.id));
    if (shell_screen.empty()) {
        BROOKESIA_LOGW("P4 C2 device test: shell screen is not registered");
        return;
    }
    BROOKESIA_LOGI("P4 C2 device test: shell id(%1%), screen(%2%)", shell_id, shell_screen);

    std::optional<system::core::AppInfo> target_app;
    for (const auto &app : system.list_apps()) {
        if (app.manifest.id == "brookesia.general.settings") {
            target_app = app;
            break;
        }
    }
    if (!target_app) {
        BROOKESIA_LOGW("P4 C2 device test: settings app is not installed");
        return;
    }

    MessageDialogOptions dialog_options;
    dialog_options.text = "P4 C2 test";
    dialog_options.informative_text = "system overlay ownership";
    dialog_options.buttons.push_back(MessageDialogButton{
        .text = "OK",
        .role = MessageDialogButtonRole::Accept,
    });
    auto dialog = system.show_system_message_dialog(dialog_options, {});
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const bool dialog_before = dialog.has_value() &&
                               system.gui_get_screen_flow_state(shell_id, "message_dialog").has_value();
    log_p4_check("dialog_before", dialog_before);

    auto start = system.start_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const auto app_screen = std::string(system.get_screen_registry().active(target_app->manifest.id));
    const bool shell_hidden = !system.get_screen_registry().is_visible(shell_screen);
    const bool app_visible = !app_screen.empty() && system.get_screen_registry().is_visible(app_screen);
    const bool dialog_after = system.gui_get_screen_flow_state(shell_id, "message_dialog").has_value();
    log_p4_check("start", start.has_value());
    log_p4_check("shell_hidden", shell_hidden);
    log_p4_check("app_visible", app_visible);
    log_p4_check("dialog_after_start", dialog_after);

    auto pause = system.pause_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(300));
    const bool app_hidden_paused = !app_screen.empty() && !system.get_screen_registry().is_visible(app_screen);
    log_p4_check("pause", pause.has_value());
    log_p4_check("app_hidden_paused", app_hidden_paused);

    auto resume = system.resume_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(300));
    const bool app_visible_resumed = !app_screen.empty() && system.get_screen_registry().is_visible(app_screen);
    log_p4_check("resume", resume.has_value());
    log_p4_check("app_visible_resumed", app_visible_resumed);

    auto stop = system.stop_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const bool shell_visible = system.get_screen_registry().is_visible(shell_screen);
    log_p4_check("stop", stop.has_value());
    log_p4_check("shell_visible", shell_visible);

    if (dialog) {
        (void)system.hide_system_message_dialog(*dialog);
    }

    const bool pass = dialog_before && start.has_value() && shell_hidden && app_visible &&
                      dialog_after && pause.has_value() && app_hidden_paused &&
                      resume.has_value() && app_visible_resumed && stop.has_value() && shell_visible;
    BROOKESIA_LOGI("P4 C2 device test: RESULT=%1%", pass ? "PASS" : "FAIL");
}

void log_keyboard_check(const char *name, bool value)
{
    BROOKESIA_LOGI("keyboard overlay device test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

/* P4 C2 keyboard overlay: the keyboard is a system-owned screen, so it must
 * survive app start/stop (show_group skips SYSTEM_SCREEN_OWNER) and transition
 * keyboard_input -> keyboard_hidden on hide. Assert on the flow state string,
 * not has_value(), because the flow keeps running after hide. */
void run_keyboard_overlay_test(system::super::System &system)
{
    using system::core::KeyboardRequestOptions;

    auto shell = system.get_active_app();
    if (!shell) {
        BROOKESIA_LOGW("keyboard overlay device test: no active shell app");
        return;
    }
    const auto shell_id = shell->app_id;

    std::optional<system::core::AppInfo> target_app;
    for (const auto &app : system.list_apps()) {
        if (app.manifest.id == "brookesia.general.settings") {
            target_app = app;
            break;
        }
    }
    if (!target_app) {
        BROOKESIA_LOGW("keyboard overlay device test: settings app is not installed");
        return;
    }

    const auto keyboard_state = [&]() {
        return system.gui_get_screen_flow_state(shell_id, "keyboard");
    };

    const auto before_state = keyboard_state();
    BROOKESIA_LOGI("keyboard overlay device test: before_state=%1%",
                   before_state ? before_state->c_str() : "(none)");
    const bool keyboard_before = !before_state.has_value() || *before_state == "keyboard_hidden";
    log_keyboard_check("keyboard_before", keyboard_before);

    KeyboardRequestOptions options;
    options.title = "P4 C2 keyboard";
    options.placeholder = "type here";
    options.mode = "text";
    auto request = system.show_app_keyboard(shell_id, options);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const bool keyboard_shown = request.has_value();
    const auto shown_state = keyboard_state();
    const bool keyboard_visible = shown_state.has_value() && *shown_state == "keyboard_input";
    log_keyboard_check("keyboard_shown", keyboard_shown);
    log_keyboard_check("keyboard_visible", keyboard_visible);

    auto start = system.start_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const auto start_state = keyboard_state();
    const bool keyboard_persists_start = start_state.has_value() && *start_state == "keyboard_input";
    log_keyboard_check("keyboard_start", start.has_value());
    log_keyboard_check("keyboard_persists_start", keyboard_persists_start);

    auto stop = system.stop_app(target_app->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const auto stop_state = keyboard_state();
    const bool keyboard_persists_stop = stop_state.has_value() && *stop_state == "keyboard_input";
    log_keyboard_check("keyboard_stop", stop.has_value());
    log_keyboard_check("keyboard_persists_stop", keyboard_persists_stop);

    if (request.has_value()) {
        (void)system.hide_app_keyboard(shell_id, *request);
    }
    boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    const auto hidden_state = keyboard_state();
    const bool keyboard_hidden = hidden_state.has_value() && *hidden_state == "keyboard_hidden";
    log_keyboard_check("keyboard_hidden", keyboard_hidden);

    const bool pass = keyboard_before && keyboard_shown && keyboard_visible &&
                      start.has_value() && keyboard_persists_start &&
                      stop.has_value() && keyboard_persists_stop && keyboard_hidden;
    BROOKESIA_LOGI("keyboard overlay device test: RESULT=%1%", pass ? "PASS" : "FAIL");
}

} // namespace
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_LAUNCH_TEST || \
    CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_TOUCH_TAP_TEST || \
    CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_STORE_FREEZE_TEST || \
    CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST
namespace {

bool object_has_label(lv_obj_t *obj, const char *text)
{
    if (obj == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *label = lv_label_get_text(obj);
        return label != nullptr && std::strcmp(label, text) == 0;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (object_has_label(lv_obj_get_child(obj, index), text)) {
            return true;
        }
    }
    return false;
}

lv_obj_t *find_visible_button_with_label(lv_obj_t *obj, const char *text)
{
    if (obj == nullptr || !lv_obj_is_visible(obj)) {
        return nullptr;
    }
    if (lv_obj_check_type(obj, &lv_button_class) && object_has_label(obj, text)) {
        return obj;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (lv_obj_t *found = find_visible_button_with_label(lv_obj_get_child(obj, index), text)) {
            return found;
        }
    }
    return nullptr;
}

bool click_button_with_label(lv_obj_t *root, const char *text)
{
    lv_obj_t *button = find_visible_button_with_label(root, text);
    if (button == nullptr) {
        return false;
    }
    lv_obj_send_event(button, LV_EVENT_CLICKED, nullptr);
    return true;
}

void inject_tap(service::Display &display_service, const std::string &output_name, int32_t x, int32_t y)
{
    (void)display_service.inject_touch(output_name, x, y);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(120));
    (void)display_service.inject_touch(output_name, std::vector<service::Display::TouchPoint> {});
    boost::this_thread::sleep_for(boost::chrono::milliseconds(120));
    (void)display_service.clear_injected_touch(output_name);
}

bool button_center(const char *label, int32_t &x, int32_t &y)
{
    bool found = false;
    gui::lvgl::lock_thread();
    if (lv_obj_t *button = find_visible_button_with_label(lv_screen_active(), label)) {
        lv_area_t area {};
        lv_obj_get_coords(button, &area);
        x = (area.x1 + area.x2) / 2;
        y = (area.y1 + area.y2) / 2;
        found = true;
    }
    gui::lvgl::unlock_thread();
    return found;
}

/* Drive the bottom upward exit gesture through the probe-injected touch
 * pipeline (probe-injected synthetic touch, not a real finger) so the shell runs its
 * animated gesture-exit transition (not a bare stop_app). */
void swipe_up_exit(service::Display &display_service, const std::string &output_name,
                   int32_t width, int32_t height)
{
    const int32_t x = width / 2;
    const int32_t start_y = height - 10;
    const int32_t end_y = start_y - 220;
    (void)display_service.inject_touch(output_name, x, start_y);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(60));
    for (int32_t y = start_y - 30; y >= end_y; y -= 30) {
        (void)display_service.inject_touch(output_name, x, y);
        boost::this_thread::sleep_for(boost::chrono::milliseconds(30));
    }
    (void)display_service.inject_touch(output_name, x, end_y);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(80));
    (void)display_service.inject_touch(output_name, std::vector<service::Display::TouchPoint> {});
    boost::this_thread::sleep_for(boost::chrono::milliseconds(120));
    (void)display_service.clear_injected_touch(output_name);
}

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_LAUNCH_TEST
void log_launch_check(const char *name, bool value)
{
    BROOKESIA_LOGI("launcher app test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

void run_app_launch_test(system::super::System &system)
{
    const char *app_ids[] = {
        "brookesia.general.app_store",
        "brookesia.general.files",
        "brookesia.general.settings",
    };
    int passed = 0;
    int total = 0;

    for (const char *id : app_ids) {
        std::optional<system::core::AppInfo> app;
        for (const auto &candidate : system.list_apps()) {
            if (candidate.manifest.id == id) {
                app = candidate;
                break;
            }
        }
        if (!app) {
            BROOKESIA_LOGW("launcher app test: app is not installed: %1%", id);
            continue;
        }
        ++total;

        bool clicked = false;
        gui::lvgl::lock_thread();
        clicked = click_button_with_label(lv_screen_active(), app->manifest.name.c_str());
        gui::lvgl::unlock_thread();
        BROOKESIA_LOGI("launcher app test: click app=%1% label=%2% clicked=%3%",
                       app->manifest.id, app->manifest.name, clicked);
        if (!clicked) {
            log_launch_check(app->manifest.id.c_str(), false);
            continue;
        }

        /* A mode-A app builds its JSON document here. Poll up to 12s so a
         * slow start is distinguished from a real failure. */
        bool opened = false;
        std::optional<system::core::AppInfo> active;
        for (int attempt = 0; attempt < 16; ++attempt) {
            boost::this_thread::sleep_for(boost::chrono::milliseconds(1000));
            active = system.get_active_app();
            if (active.has_value() && active->app_id == app->app_id) {
                opened = true;
                break;
            }
        }
        log_launch_check(app->manifest.id.c_str(), opened);
        if (opened) {
            ++passed;
            (void)system.stop_app(app->app_id);
            boost::this_thread::sleep_for(boost::chrono::milliseconds(1000));
        } else if (active.has_value() &&
                   active->manifest.id.rfind("brookesia.system.super.", 0) != 0) {
            BROOKESIA_LOGW("launcher app test: unexpected foreground app: %1%", active->manifest.id);
            (void)system.stop_app(active->app_id);
            boost::this_thread::sleep_for(boost::chrono::milliseconds(1000));
        }
    }

    BROOKESIA_LOGI("launcher app test: RESULT=%1% (%2%/%3%)",
                   passed == total ? "PASS" : "FAIL", passed, total);
}
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_TOUCH_TAP_TEST
void log_tap_check(const char *name, bool value)
{
    BROOKESIA_LOGI("launcher touch tap test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

/* Tap a launcher icon through the probe-injected touch input pipeline
 * and measure the tap-to-foreground latency. This is synthetic injection, NOT a
 * real finger tap. Unlike APP_LAUNCH_TEST this does not call lv_obj_send_event:
 * inject_touch drives the same indev path as a finger, so it reproduces
 * touch-path scheduling latency that the event shortcut hides. */
bool tap_launcher_icon(system::super::System &system, const system::core::AppInfo &app,
                       int64_t &latency_ms)
{
    latency_ms = -1;

    auto &display_service = service::Display::get_instance();
    const auto &output_name = Display::get_instance().output_name();

    /* An injected press/release can be starved while the GUI strand is
     * head-of-line blocked by binding flushes, so a single tap intermittently
     * misses even though the launcher itself is responsive. Retry a few times,
     * re-reading the icon coords each attempt, and report the latency of the
     * attempt that actually opens the app (same methodology as the mode-B
     * launcher test). The firmware tap path is unchanged. */
    constexpr int kMaxAttempts = 3;
    const int attempt_timeout_ms = CONFIG_BROOKESIA_EXAMPLE_SUPER_TOUCH_TAP_TIMEOUT_MS;
    const auto start_ts = std::chrono::steady_clock::now();
    for (int attempt = 0; attempt < kMaxAttempts; ++attempt) {
        int32_t tap_x = 0;
        int32_t tap_y = 0;
        bool found = false;
        gui::lvgl::lock_thread();
        if (lv_obj_t *button = find_visible_button_with_label(lv_screen_active(), app.manifest.name.c_str())) {
            lv_area_t area {};
            lv_obj_get_coords(button, &area);
            tap_x = (area.x1 + area.x2) / 2;
            tap_y = (area.y1 + area.y2) / 2;
            found = true;
        }
        gui::lvgl::unlock_thread();
        if (!found) {
            BROOKESIA_LOGW("launcher touch tap test: icon not found: %1%", app.manifest.name);
            return false;
        }

        const auto inject_ts = std::chrono::steady_clock::now();
        auto pressed = display_service.inject_touch(output_name, tap_x, tap_y);
        if (!pressed.has_value()) {
            BROOKESIA_LOGW("launcher touch tap test: inject press failed: %1%", pressed.error());
            return false;
        }
        boost::this_thread::sleep_for(boost::chrono::milliseconds(120));
        (void)display_service.inject_touch(output_name, std::vector<service::Display::TouchPoint> {});
        boost::this_thread::sleep_for(boost::chrono::milliseconds(120));
        (void)display_service.clear_injected_touch(output_name);
        BROOKESIA_LOGI("launcher touch tap test: tapped app=%1% at(%2%,%3%) attempt=%4%",
                       app.manifest.id, tap_x, tap_y, attempt + 1);

        const auto deadline = inject_ts + std::chrono::milliseconds(attempt_timeout_ms);
        while (std::chrono::steady_clock::now() < deadline) {
            boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
            auto active = system.get_active_app();
            if (active.has_value() && active->app_id == app.app_id) {
                latency_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                 std::chrono::steady_clock::now() - inject_ts
                             ).count();
                return true;
            }
        }
        /* Starved attempt: let the GUI strand drain before retrying. */
        boost::this_thread::sleep_for(boost::chrono::milliseconds(500));
    }
    latency_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                     std::chrono::steady_clock::now() - start_ts
                 ).count();
    return false;
}

void run_touch_tap_test(system::super::System &system)
{
    const char *app_ids[] = {
        "brookesia.general.app_store",
        "brookesia.general.files",
        "brookesia.general.settings",
    };
    int passed = 0;
    int total = 0;

    for (const char *id : app_ids) {
        std::optional<system::core::AppInfo> app;
        for (const auto &candidate : system.list_apps()) {
            if (candidate.manifest.id == id) {
                app = candidate;
                break;
            }
        }
        if (!app) {
            BROOKESIA_LOGW("launcher touch tap test: app is not installed: %1%", id);
            continue;
        }
        ++total;

        int64_t latency_ms = -1;
        const bool opened = tap_launcher_icon(system, *app, latency_ms);
        BROOKESIA_LOGI("launcher touch tap test: app=%1% opened=%2% latency_ms=%3%",
                       app->manifest.id, opened, latency_ms);
        log_tap_check(app->manifest.id.c_str(), opened);
        if (opened) {
            ++passed;
            (void)system.stop_app(app->app_id);
            boost::this_thread::sleep_for(boost::chrono::milliseconds(1500));
        } else {
            auto active = system.get_active_app();
            if (active.has_value() &&
                    active->manifest.id.rfind("brookesia.system.super.", 0) != 0) {
                BROOKESIA_LOGW("launcher touch tap test: unexpected foreground app: %1%", active->manifest.id);
                (void)system.stop_app(active->app_id);
                boost::this_thread::sleep_for(boost::chrono::milliseconds(1500));
            }
        }
    }

    BROOKESIA_LOGI("launcher touch tap test: RESULT=%1% (%2%/%3%)",
                   passed == total ? "PASS" : "FAIL", passed, total);
}
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_STORE_FREEZE_TEST
void log_freeze_check(const char *name, bool value)
{
    BROOKESIA_LOGI("app_store freeze test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

void run_app_store_freeze_test(system::super::System &system)
{
    std::optional<system::core::AppInfo> app;
    for (const auto &candidate : system.list_apps()) {
        if (candidate.manifest.id == "brookesia.general.app_store") {
            app = candidate;
            break;
        }
    }
    if (!app) {
        BROOKESIA_LOGW("app_store freeze test: app_store not installed");
        BROOKESIA_LOGI("app_store freeze test: RESULT=FAIL");
        return;
    }

    auto &display_service = service::Display::get_instance();
    const auto output_name = std::string(Display::get_instance().output_name());
    const int32_t width = static_cast<int32_t>(Display::get_instance().width());
    const int32_t height = static_cast<int32_t>(Display::get_instance().height());

    int32_t icon_x = 0;
    int32_t icon_y = 0;
    bool icon_found = false;
    const auto icon_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    while (std::chrono::steady_clock::now() < icon_deadline) {
        if (button_center(app->manifest.name.c_str(), icon_x, icon_y)) {
            icon_found = true;
            break;
        }
        boost::this_thread::sleep_for(boost::chrono::milliseconds(300));
    }
    if (!icon_found) {
        BROOKESIA_LOGW("app_store freeze test: launcher icon not found: %1%", app->manifest.name);
        BROOKESIA_LOGI("app_store freeze test: RESULT=FAIL");
        return;
    }
    const auto open_ts = std::chrono::steady_clock::now();
    inject_tap(display_service, output_name, icon_x, icon_y);
    bool opened = false;
    const auto open_deadline = open_ts + std::chrono::milliseconds(20000);
    while (std::chrono::steady_clock::now() < open_deadline) {
        boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
        auto active = system.get_active_app();
        if (active.has_value() && active->app_id == app->app_id) {
            opened = true;
            break;
        }
    }
    const auto open_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                             std::chrono::steady_clock::now() - open_ts).count();
    BROOKESIA_LOGI("app_store freeze test: open=%1% latency_ms=%2%", opened, open_ms);
    log_freeze_check("open", opened);
    if (!opened) {
        BROOKESIA_LOGI("app_store freeze test: RESULT=FAIL");
        return;
    }

    /* Steady state: let the startup load and the offline network dialog settle.
     * This is the window where the user reports the UI freezes after entry. */
    boost::this_thread::sleep_for(boost::chrono::seconds(6));
    BROOKESIA_LOGI("app_store freeze test: steady state reached");

    int32_t refresh_x = 0;
    int32_t refresh_y = 0;
    bool refresh_found = button_center("Refresh", refresh_x, refresh_y);
    if (!refresh_found) {
        refresh_found = button_center("刷新", refresh_x, refresh_y);
    }
    log_freeze_check("refresh_button_found", refresh_found);
    if (!refresh_found) {
        BROOKESIA_LOGI("app_store freeze test: RESULT=FAIL");
        return;
    }
    /* Startup already shows "Checking network" and can later switch to
     * "Requesting app list..." without a click. Only the manual
     * app_store.refresh handler counts. */
    const auto refresh_before = app::app_store::AppStoreApp::manual_refresh_count();
    inject_tap(display_service, output_name, refresh_x, refresh_y);
    BROOKESIA_LOGI("app_store freeze test: tapped Refresh at(%1%,%2%)", refresh_x, refresh_y);
    bool refresh_started = false;
    /* The handler can run late, after the startup dialog releases the click.
     * Swiping in that same moment hits the refresh dialog while it is being
     * created. Wait four seconds after the counter moves, and give up if the
     * manual handler never runs. */
    auto refresh_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(4);
    while (std::chrono::steady_clock::now() < refresh_deadline) {
        if (!refresh_started &&
                app::app_store::AppStoreApp::manual_refresh_count() > refresh_before) {
            refresh_started = true;
            refresh_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(4);
        }
        boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
    }
    BROOKESIA_LOGI(
        "app_store freeze test: manual_refresh %1% -> %2%",
        refresh_before, app::app_store::AppStoreApp::manual_refresh_count()
    );
    log_freeze_check("refresh_started", refresh_started);
    if (!refresh_started) {
        BROOKESIA_LOGI("app_store freeze test: RESULT=FAIL");
        return;
    }

    const auto exit_ts = std::chrono::steady_clock::now();
    swipe_up_exit(display_service, output_name, width, height);
    bool exited = false;
    const auto exit_deadline = exit_ts + std::chrono::seconds(8);
    while (std::chrono::steady_clock::now() < exit_deadline) {
        boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
        auto active = system.get_active_app();
        if (!active.has_value() || active->app_id != app->app_id) {
            exited = true;
            break;
        }
    }
    const auto exit_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                             std::chrono::steady_clock::now() - exit_ts).count();
    BROOKESIA_LOGI("app_store freeze test: gesture_exit=%1% latency_ms=%2%", exited, exit_ms);
    log_freeze_check("gesture_exit", exited);

    if (!exited) {
        BROOKESIA_LOGW("app_store freeze test: gesture exit failed; forcing stop_app");
        (void)system.stop_app(app->app_id);
        boost::this_thread::sleep_for(boost::chrono::milliseconds(1500));
    }

    BROOKESIA_LOGI(
        "app_store freeze test: RESULT=%1%", (refresh_started && exited) ? "PASS" : "FAIL"
    );
}
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST
void log_home_check(const char *name, bool value)
{
    BROOKESIA_LOGI("smart home test: %1%=%2%", name, value ? "PASS" : "FAIL");
}

bool home_screen_has_label(const char *text)
{
    gui::lvgl::lock_thread();
    const bool found = object_has_label(lv_screen_active(), text);
    gui::lvgl::unlock_thread();
    return found;
}

lv_obj_t *find_tagged(lv_obj_t *obj, uintptr_t tag)
{
    if (obj == nullptr) {
        return nullptr;
    }
    if (reinterpret_cast<uintptr_t>(lv_obj_get_user_data(obj)) == tag) {
        return obj;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (lv_obj_t *found = find_tagged(lv_obj_get_child(obj, index), tag)) {
            return found;
        }
    }
    return nullptr;
}

/* Card titles live in the grid. Category tabs and the sidebar reuse the same
 * strings on buttons, so those controls must not satisfy a card assertion. */
bool home_grid_has_label(const char *text)
{
    gui::lvgl::lock_thread();
    lv_obj_t *grid = find_tagged(lv_screen_active(), app::smart_home::kSmartHomeGridTag);
    const bool found = grid != nullptr && object_has_label(grid, text);
    gui::lvgl::unlock_thread();
    return found;
}

bool home_header_title_is(const char *text)
{
    gui::lvgl::lock_thread();
    lv_obj_t *title = find_tagged(lv_screen_active(), app::smart_home::kSmartHomeTitleTag);
    const char *label = title != nullptr && lv_obj_check_type(title, &lv_label_class)
                        ? lv_label_get_text(title) : nullptr;
    const bool found = label != nullptr && std::strcmp(label, text) == 0;
    gui::lvgl::unlock_thread();
    return found;
}

/* Poll for a label until it appears or the deadline expires. The first grid
 * build can settle a little later on a larger panel, so a single fixed-delay
 * snapshot is not a reliable render check. */
bool home_wait_for_label(const char *text, int timeout_ms)
{
    const auto deadline = std::chrono::steady_clock::now() +
                          std::chrono::milliseconds(timeout_ms);
    while (std::chrono::steady_clock::now() < deadline) {
        if (home_screen_has_label(text)) {
            return true;
        }
        boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
    }
    return home_screen_has_label(text);
}

/* Open the Smart Home native dashboard through start_app, verify the dashboard
 * chrome and a room-specific card render, drive a room switch through the
 * probe-injected touch pipeline (tap the Bedroom nav button), confirm the grid
 * rebuilds for the new room, then stop the app and verify the launcher home is
 * restored. */
void run_smart_home_test(system::super::System &system)
{
    std::optional<system::core::AppInfo> panel;
    for (const auto &app : system.list_apps()) {
        if (app.manifest.id == "smart_home") {
            panel = app;
            break;
        }
    }
    if (!panel) {
        BROOKESIA_LOGW("smart home test: app is not installed");
        BROOKESIA_LOGI("smart home test: RESULT=FAIL");
        return;
    }

    auto start = system.start_app(panel->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(1500));
    auto active = system.get_active_app();
    const bool foreground = active.has_value() && active->app_id == panel->app_id;

    const bool brand_label = home_screen_has_label("SMART HOME");
    const bool room_title = home_header_title_is("Living Room");
    const bool living_card = home_wait_for_label("Living Room Light", 4000);
    bool climate_card = false;
    {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(4000);
        while (std::chrono::steady_clock::now() < deadline) {
            if (home_grid_has_label("Climate")) {
                climate_card = true;
                break;
            }
            boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
        }
        if (!climate_card) {
            climate_card = home_grid_has_label("Climate");
        }
    }

    /* Switch rooms through the probe-injected touch pipeline (synthetic
     * — not a real finger). The Bedroom nav button is a
     * lv_button labelled "Bedroom"; after the tap the grid rebuilds with the
     * Bedroom cards ("Bedroom Light") and the Living Room cards disappear. Retry
     * a few times so a GUI-strand-starved press does not fail the check. */
    bool bedroom_switched = false;
    int32_t tap_x = 0;
    int32_t tap_y = 0;
    const bool nav_found = button_center("Bedroom", tap_x, tap_y);
    if (nav_found) {
        auto &display_service = service::Display::get_instance();
        const auto &output_name = Display::get_instance().output_name();
        boost::this_thread::sleep_for(boost::chrono::milliseconds(1000));
        for (int attempt = 0; attempt < 3 && !bedroom_switched; ++attempt) {
            if (attempt > 0) {
                button_center("Bedroom", tap_x, tap_y);
            }
            inject_tap(display_service, output_name, tap_x, tap_y);
            const auto deadline = std::chrono::steady_clock::now() +
                                  std::chrono::milliseconds(3000);
            while (std::chrono::steady_clock::now() < deadline) {
                boost::this_thread::sleep_for(boost::chrono::milliseconds(200));
                if (home_screen_has_label("Bedroom Light")) {
                    bedroom_switched = true;
                    break;
                }
            }
        }
    }
    const bool bedroom_title = home_header_title_is("Bedroom");
    const bool living_gone = !home_screen_has_label("Living Room Light");

    auto stop = system.stop_app(panel->app_id);
    boost::this_thread::sleep_for(boost::chrono::milliseconds(1500));
    auto restored = system.get_active_app();
    const bool home_restored = restored.has_value() &&
                               restored->manifest.id.rfind("brookesia.system.super.", 0) == 0;

    log_home_check("start", start.has_value());
    log_home_check("foreground", foreground);
    log_home_check("brand_label", brand_label);
    log_home_check("room_title", room_title);
    log_home_check("living_card", living_card);
    log_home_check("climate_card", climate_card);
    log_home_check("nav_found", nav_found);
    log_home_check("bedroom_switched", bedroom_switched);
    log_home_check("bedroom_title", bedroom_title);
    log_home_check("living_gone", living_gone);
    log_home_check("stop", stop.has_value());
    log_home_check("home_restored", home_restored);

    const bool pass = start.has_value() && foreground && brand_label && room_title &&
                      living_card && climate_card && nav_found && bedroom_switched &&
                      bedroom_title && living_gone && stop.has_value() && home_restored;
    BROOKESIA_LOGI("smart home test: RESULT=%1%", pass ? "PASS" : "FAIL");
}
#endif

} // namespace
#endif

extern "C" void app_main(void)
{
    BROOKESIA_LOGI("\n\n=== System Example ===\n");

    auto setup_task = []() {
        /* Initialize general services */
        BROOKESIA_CHECK_FALSE_EXIT(
            GeneralServices::get_instance().init(), "Failed to initialize general services"
        );

        /* Start display UI */
        auto &display = Display::get_instance();
        auto display_start_ret = display.start({});
        BROOKESIA_CHECK_FALSE_EXIT(display_start_ret, "Failed to start display");
        /* Start audio services */
        BROOKESIA_CHECK_FALSE_EXIT(
            GeneralServices::get_instance().start_audio_services(), "Failed to start audio services"
        );

        /* Create system instance */
        static std::unique_ptr<system::super::System> system_instance;
        system_instance = std::make_unique<system::super::System>();

        /* This example always starts the LVGL desktop. */
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
        BROOKESIA_LOGE(
            "This example only supports the LVGL GUI backend. Select LVGL under "
            "ESP-Brookesia: System Core Configurations -> GUI backend"
        );
        return;
#endif
        system::super::System::Config config;
        config.core_config.gui_backend = std::make_unique<gui::lvgl::Backend>();
        config.core_config.environment = {
            .width_px = static_cast<int32_t>(display.width()),
            .height_px = static_cast<int32_t>(display.height()),
            .density = 1.0F,
            .font_scale = 1.0F,
            // .language = "zh_CN",
            // .theme_id = "dark",
        };
        // config.core_config.enable_gui_view_debug = true;
#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_LIVE_PREVIEW
        config.core_config.enable_gui_live_preview = true;
        config.core_config.gui_live_preview_options.poll_interval_ms =
            CONFIG_BROOKESIA_EXAMPLE_SUPER_LIVE_PREVIEW_POLL_MS;
        config.core_config.gui_live_preview_poll_interval_ms =
            CONFIG_BROOKESIA_EXAMPLE_SUPER_LIVE_PREVIEW_SYSTEM_POLL_MS;
#endif

        /* Initialize and start system */
        auto init_result = system_instance->init(std::move(config));
        BROOKESIA_CHECK_FALSE_EXIT(init_result, "System init failed: %1%", init_result.error());
        auto start_result = system_instance->start();
        BROOKESIA_CHECK_FALSE_EXIT(start_result, "System start failed: %1%", start_result.error());

        boost::this_thread::sleep_for(boost::chrono::seconds(10));

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_P4_TEST
        run_p4_lifecycle_test(*system_instance);
        run_keyboard_overlay_test(*system_instance);
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_LAUNCH_TEST
        run_app_launch_test(*system_instance);
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_APP_STORE_FREEZE_TEST
        run_app_store_freeze_test(*system_instance);
#elif CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_TOUCH_TAP_TEST
        run_touch_tap_test(*system_instance);
#endif

#if CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST
        run_smart_home_test(*system_instance);
#endif

        BROOKESIA_LOGI("=== System Example Completed ===");
    };
    {
        /* Setup task in a high stack size thread to avoid stack overflow */
        BROOKESIA_THREAD_CONFIG_GUARD({
            .stack_size = 40 * 1024,
        });
        boost::thread(setup_task).detach();
    }
}
