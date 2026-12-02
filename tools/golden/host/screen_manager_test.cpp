/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for the minimal B2 control plane (ScreenManager).
 */
#include <cstdio>
#include <cstdlib>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;

void check(bool condition, const char *message)
{
    if (!condition) {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    } else {
        std::printf("[PASS] %s\n", message);
    }
}

void ensure_display()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, [](lv_display_t *disp, const lv_area_t *, uint8_t *) {
        lv_display_flush_ready(disp);
    });
    lv_display_set_default(display);
}

lv_obj_t *page_a(lv_obj_t *parent)
{
    return lv_obj_create(parent);
}

lv_obj_t *page_b(lv_obj_t *parent)
{
    return lv_obj_create(parent);
}

lv_obj_t *g_staged_object = nullptr;

void *staged_begin(lv_obj_t *parent, bool hidden)
{
    g_staged_object = lv_obj_create(parent);
    if (hidden && g_staged_object != nullptr) {
        lv_obj_add_flag(g_staged_object, LV_OBJ_FLAG_HIDDEN);
    }
    return reinterpret_cast<void *>(1);
}

bool staged_step(void *, int32_t)
{
    return true;
}

lv_obj_t *staged_finish(void *)
{
    return g_staged_object;
}

} // namespace

int main()
{
    ensure_display();
    using esp_brookesia::jsonui_aot::ScreenDescriptor;
    using esp_brookesia::jsonui_aot::make_json_screen;
    using esp_brookesia::jsonui_aot::screen_manager;

    esp_brookesia::lib_utils::ScreenRegistry platform_registry;
    screen_manager().attach_registry(&platform_registry);

    int shell_shown = 0;
    int shell_hidden = 0;
    esp_brookesia::lib_utils::ScreenDescriptor shell;
    shell.id = "shell";
    shell.path = "/shell";
    shell.source = esp_brookesia::lib_utils::ScreenSource::Json;
    shell.show = [&]() {
        shell_shown++;
    };
    shell.hide = [&]() {
        shell_hidden++;
    };
    platform_registry.register_screen(shell);
    platform_registry.bind_action("shell", "shell");

    lv_obj_t *host = lv_screen_active();

    ScreenDescriptor a;
    a.id = "a";
    a.create = page_a;
    a.prewarm = true;
    screen_manager().register_screen(a);

    ScreenDescriptor b;
    b.id = "b";
    b.create = page_b;
    screen_manager().register_screen(b);

    screen_manager().bind_action("go_a", "a");
    screen_manager().bind_action("go_b", "b");

    check(screen_manager().show("a"), "show(a)");
    check(screen_manager().object("a") != nullptr, "a created");
    check(!lv_obj_has_flag(screen_manager().object("a"), LV_OBJ_FLAG_HIDDEN), "a visible");
    check(screen_manager().visible_count(host) == 1, "one visible page after show(a)");

    check(screen_manager().show("b"), "show(b)");
    check(lv_obj_has_flag(screen_manager().object("a"), LV_OBJ_FLAG_HIDDEN), "a hidden after radio switch");
    check(!lv_obj_has_flag(screen_manager().object("b"), LV_OBJ_FLAG_HIDDEN), "b visible");
    check(screen_manager().visible_count(host) == 1, "one visible page after show(b)");

    check(screen_manager().navigate("go_a"), "navigate(go_a)");
    check(!lv_obj_has_flag(screen_manager().object("a"), LV_OBJ_FLAG_HIDDEN), "navigate shows a");

    check(screen_manager().hide("a"), "hide(a)");
    check(screen_manager().visible_count(host) == 0, "no visible page after hide(a)");

    screen_manager().prewarm_all(host);
    check(screen_manager().object("a") != nullptr, "prewarm created a");
    check(screen_manager().visible_count(host) == 0, "prewarm keeps pages hidden");

    check(screen_manager().destroy("a"), "destroy(a)");
    check(screen_manager().object("a") == nullptr, "a destroyed");

    check(screen_manager().show("shell"), "show(shell)");
    check(shell_shown == 1, "shell A screen shown");
    check(screen_manager().active() == "shell", "shell active");
    check(screen_manager().show("a"), "show(a) after shell");
    check(shell_hidden == 1, "shell A screen hidden by B page");
    check(screen_manager().active() == "a", "a active after shell");
    check(screen_manager().hide("a"), "hide(a) after shell");
    check(screen_manager().destroy("a"), "destroy(a) after shell");

    bool json_shown = false;
    bool json_hidden = false;
    bool json_destroyed = false;
    bool json_prewarmed = false;
    lv_obj_t *json_root = lv_obj_create(host);
    ScreenDescriptor json = make_json_screen(
                                "json",
                                "/json",
    [&]() {
        json_shown = true;
        lv_obj_remove_flag(json_root, LV_OBJ_FLAG_HIDDEN);
    },
    [&]() {
        json_hidden = true;
        lv_obj_add_flag(json_root, LV_OBJ_FLAG_HIDDEN);
    },
    [&]() {
        json_destroyed = true;
        lv_obj_add_flag(json_root, LV_OBJ_FLAG_HIDDEN);
    },
    [&]() {
        json_prewarmed = true;
        lv_obj_add_flag(json_root, LV_OBJ_FLAG_HIDDEN);
    },
    [&]() {
        return json_root;
    }
                            );
    json.prewarm = true;
    screen_manager().register_screen(json);

    check(screen_manager().prewarm("json"), "prewarm(json)");
    check(json_prewarmed, "json prewarm callback");
    check(screen_manager().show("json"), "show(json)");
    check(json_shown, "json show callback");
    check(screen_manager().object("json") == json_root, "json root object");
    check(screen_manager().active() == "json", "json active");
    check(screen_manager().visible_count(host) == 1, "one visible page after json show");
    check(screen_manager().hide("json"), "hide(json)");
    check(json_hidden, "json hide callback");
    check(screen_manager().destroy("json"), "destroy(json)");
    check(json_destroyed, "json destroy callback");
    check(screen_manager().object("json") == nullptr, "json destroyed");

    ScreenDescriptor staged;
    staged.id = "staged";
    staged.path = "/staged";
    staged.staged = true;
    staged.stage_budget_us = 2000;
    staged.stage_interval_ms = 16;
    staged.create_begin = staged_begin;
    staged.create_step = staged_step;
    staged.create_finish = staged_finish;
    screen_manager().register_screen(staged);
    check(screen_manager().prewarm("staged"), "prewarm(staged) schedules");
    check(screen_manager().object("staged") == nullptr, "staged page waits for its timer");
    for (int index = 0; index < 4; ++index) {
        lv_tick_inc(20);
        lv_timer_handler();
    }
    check(screen_manager().object("staged") != nullptr, "staged prewarm completes");
    check(g_staged_object != nullptr && lv_obj_has_flag(g_staged_object, LV_OBJ_FLAG_HIDDEN),
          "staged page starts hidden");
    check(screen_manager().show("staged"), "show(staged)");
    check(g_staged_object != nullptr && !lv_obj_has_flag(g_staged_object, LV_OBJ_FLAG_HIDDEN),
          "staged page shows");
    check(screen_manager().destroy("staged"), "destroy(staged)");
    check(screen_manager().object("staged") == nullptr, "staged page destroyed");

    const int shell_before = shell_shown;
    check(jsonui_screen_navigate("shell"), "navigate(shell) delegates to the shared registry");
    check(shell_shown == shell_before + 1, "shared registry action runs the shell show callback");
    check(screen_manager().navigate("go_a"), "local source-state action still resolves");
    check(screen_manager().active() == "a", "local action stays ahead of the shared registry");

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
