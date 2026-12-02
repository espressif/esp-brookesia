/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Exported-project interaction smoke test. It links the generated C and the
 * export-only ui_handlers.c, while providing its own app hooks so the action
 * path `generated UI -> jsonui_app_on_action -> app_hooks_action` is observed.
 *
 * The steps come from the generated interaction_scenarios.h header.
 */
#include <algorithm>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "jsonui_app_facade.h"
#include "app_hooks.h"
#include "interaction_scenarios.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];

int g_failures = 0;
std::vector<std::string> g_actions;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        ++g_failures;
    }
}

bool has_action(const char *action)
{
    return action != nullptr && std::any_of(
               g_actions.begin(), g_actions.end(),
    [action](const std::string & item) {
        return item == action;
    }
           );
}

bool same_text(const char *left, const char *right)
{
    return left != nullptr && right != nullptr && std::strcmp(left, right) == 0;
}

bool find_label(lv_obj_t *obj, const char *text, lv_obj_t **out)
{
    if (obj == nullptr || text == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        if (current != nullptr && std::strcmp(current, text) == 0) {
            if (out != nullptr) {
                *out = obj;
            }
            return true;
        }
    }
    /* Checkboxes keep their caption as internal text, not a child label. */
    if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        const char *current = lv_checkbox_get_text(obj);
        if (current != nullptr && std::strcmp(current, text) == 0) {
            if (out != nullptr) {
                *out = obj;
            }
            return true;
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (find_label(lv_obj_get_child(obj, index), text, out)) {
            return true;
        }
    }
    return false;
}

bool find_button_with_label(lv_obj_t *obj, const char *text, lv_obj_t **out)
{
    if (obj == nullptr || text == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        if (find_label(obj, text, nullptr)) {
            if (out != nullptr) {
                *out = obj;
            }
            return true;
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (find_button_with_label(lv_obj_get_child(obj, index), text, out)) {
            return true;
        }
    }
    return false;
}

bool click_button_with_label(lv_obj_t *root, const char *text)
{
    lv_obj_t *button = nullptr;
    if (!find_button_with_label(root, text, &button)) {
        return false;
    }
    lv_obj_send_event(button, LV_EVENT_CLICKED, nullptr);
    return true;
}

lv_obj_t *object_for_screen(
    esp_brookesia::jsonui_aot::ScreenManager &manager, const char *screen
)
{
    const char *selected = screen != nullptr ? screen : jsonui_screen_active();
    return selected != nullptr ? manager.object(selected) : nullptr;
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

} // namespace

/* The generated ui_handlers.c forwards actions here. */
extern "C" void app_hooks_init(void)
{
}

extern "C" void app_hooks_started(void)
{
}

extern "C" void app_hooks_action(const char *action, lv_obj_t *target)
{
    if (action != nullptr) {
        g_actions.emplace_back(action);
    }
    (void)target;
}

extern "C" void app_hooks_stop(void)
{
}

int main(int argc, char **argv)
{
    if (argc != 2 || !same_text(argv[1], jsonui_interaction::kSample)) {
        std::printf(
            "usage: %s %s\n",
            argv[0] != nullptr ? argv[0] : "interaction",
            jsonui_interaction::kSample
        );
        return 2;
    }

    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(
        display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL
    );
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    /* Mirror the generated IApp: deliver the action to the app hook first, then
     * run the screen-flow navigation. */
    jsonui_set_action_handler([](const char *action, lv_obj_t *target, void *) {
        if (action != nullptr) {
            jsonui_app_on_action(action, target);
            (void)jsonui_screen_navigate(action);
        }
    }, nullptr);

    jsonui_app_facade_init("");
    const char *screen = jsonui_app_facade_screen();
    check(screen != nullptr, "facade exposes initial screen");
    if (screen == nullptr) {
        return 1;
    }
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    check(manager.show(screen), "show initial screen");
    lv_obj_t *page = manager.object(screen);
    check(page != nullptr, "initial page exists");
    if (page == nullptr) {
        return 1;
    }

    for (std::size_t index = 0; index < jsonui_interaction::kStepCount; ++index) {
        const auto &step = jsonui_interaction::kSteps[index];
        switch (step.type) {
        case jsonui_interaction::StepType::Click: {
            lv_obj_t *target_page = object_for_screen(manager, step.screen);
            check(
                click_button_with_label(target_page, step.label),
                step.message
            );
            break;
        }
        case jsonui_interaction::StepType::ExpectScreen:
            check(same_text(jsonui_screen_active(), step.screen), step.message);
            break;
        case jsonui_interaction::StepType::ExpectLabel: {
            lv_obj_t *target_page = object_for_screen(manager, step.screen);
            lv_obj_t *label = nullptr;
            check(find_label(target_page, step.text, &label), step.message);
            break;
        }
        case jsonui_interaction::StepType::ExpectAction:
            check(has_action(step.action), step.message);
            break;
        case jsonui_interaction::StepType::Screenshot:
            check(true, step.message);
            break;
        case jsonui_interaction::StepType::DumpTree:
            /* Tree dumps are a device-leg signal; the host runner treats the
             * step as a no-op and keeps the scenario shared. */
            check(true, step.message);
            break;
        case jsonui_interaction::StepType::Wait:
            check(true, step.message);
            break;
        }
    }

    if (g_failures != 0) {
        std::printf(
            "interaction failed: %s (%d failure(s))\n",
            jsonui_interaction::kSample, g_failures
        );
        return 1;
    }
    std::printf("interaction passed: %s\n", jsonui_interaction::kSample);
    return 0;
}
