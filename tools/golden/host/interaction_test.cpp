/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host interaction test: event effects (setProperties) and screen flows on
 * AOT-generated pages.
 */
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "jsonui_form.h"
#include "jsonui_list.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;
int g_guarded_actions = 0;
int g_keyboard_ready = 0;

std::uint8_t g_lazy_pixel[2] = {0, 0};
lv_image_dsc_t g_lazy_image = {
    .header = {
        .magic = LV_IMAGE_HEADER_MAGIC,
        .cf = LV_COLOR_FORMAT_RGB565,
        .flags = 0,
        .w = 1,
        .h = 1,
        .stride = 2,
    },
    .data_size = 2,
    .data = g_lazy_pixel,
};

bool lazy_image_loader(const char *id)
{
    if (id != nullptr && std::strcmp(id, "lazy_image") == 0) {
        jsonui_image_register(id, &g_lazy_image);
        return true;
    }
    return false;
}

bool lazy_font_loader(const char *id, int32_t size)
{
    if (id != nullptr && std::strcmp(id, "lazy_font") == 0 && size == 14) {
        jsonui_font_register(id, &lv_font_montserrat_14);
        return true;
    }
    return false;
}

const char *g_i18n_text = "hello";

const char *lazy_i18n_resolver(const char *id)
{
    if (id != nullptr && std::strcmp(id, "greeting") == 0) {
        return g_i18n_text;
    }
    return id;
}

void count_guarded_action(const char *action, lv_obj_t *, void *)
{
    if (action != nullptr && std::strcmp(action, "guarded") == 0) {
        g_guarded_actions++;
    }
}

void count_keyboard_ready(lv_event_t *)
{
    g_keyboard_ready++;
}

void check(bool condition, const char *message)
{
    if (!condition) {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    } else {
        std::printf("[PASS] %s\n", message);
    }
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

bool find_label(lv_obj_t *obj, const char *text, lv_obj_t **out)
{
    if (obj == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        if (current != nullptr && std::strcmp(current, text) == 0) {
            *out = obj;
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
    if (obj == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        lv_obj_t *label = nullptr;
        if (find_label(obj, text, &label)) {
            *out = obj;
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

} // namespace

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    /* Event effects: click Submit and expect the status label to change. */
    form_init("");
    check(esp_brookesia::jsonui_aot::screen_manager().show("form"), "show(form)");
    lv_obj_t *form_page = esp_brookesia::jsonui_aot::screen_manager().object("form");
    lv_obj_t *submit = nullptr;
    check(find_button_with_label(form_page, "Submit", &submit), "find Submit button");
    if (submit != nullptr) {
        lv_obj_send_event(submit, LV_EVENT_CLICKED, nullptr);
    }
    lv_obj_t *status = nullptr;
    check(find_label(form_page, "Submitted", &status), "setProperties updated status label");

    /* Screen flow: list.nav transitions between list_home and list_detail. */
    list_init("");
    check(esp_brookesia::jsonui_aot::screen_manager().show("list_home"), "show(list_home)");
    check(std::strcmp(jsonui_screen_active(), "list_home") == 0, "active is list_home");
    check(list_flow_list_nav_open_detail(), "open_detail flow action");
    check(std::strcmp(jsonui_screen_active(), "list_detail") == 0, "active is list_detail");
    check(list_flow_list_nav_go_back(), "go_back flow action");
    check(std::strcmp(jsonui_screen_active(), "list_home") == 0, "active is list_home again");

    /* require_valid_press: a click after press-lost must not emit the action. */
    jsonui_set_action_handler(count_guarded_action, nullptr);
    jsonui_view_registry_t *guard_registry = jsonui_registry_create();
    lv_obj_t *guard_button = lv_button_create(lv_screen_active());
    jsonui_registry_add(guard_registry, "/guard/button", guard_button);
    static const jsonui_effect_t guard_effects[] = {
        {
            .type = JSONUI_EFFECT_EMIT_ACTION,
            .target = "self",
            .action = "guarded",
            .require_valid_press = true,
        },
    };
    static const jsonui_event_binding_t guard_binding = {
        .event_code = LV_EVENT_CLICKED,
        .action = nullptr,
        .effects = guard_effects,
        .effect_count = 1,
    };
    jsonui_bind_event(guard_button, guard_registry, &guard_binding);
    g_guarded_actions = 0;
    lv_obj_send_event(guard_button, LV_EVENT_PRESSED, nullptr);
    lv_obj_send_event(guard_button, LV_EVENT_PRESS_LOST, nullptr);
    lv_obj_send_event(guard_button, LV_EVENT_CLICKED, nullptr);
    check(g_guarded_actions == 0, "require_valid_press blocks press-lost click");
    lv_obj_send_event(guard_button, LV_EVENT_PRESSED, nullptr);
    lv_obj_send_event(guard_button, LV_EVENT_CLICKED, nullptr);
    check(g_guarded_actions == 1, "require_valid_press allows valid click");
    lv_obj_del(guard_button);
    jsonui_registry_destroy(guard_registry);
    jsonui_set_action_handler(nullptr, nullptr);

    /* Custom keyboard layout: text, mode switch, allowed modes and OK. */
    static const char *const kb_text_map[] = {"a", "b", "123", LV_SYMBOL_OK, "sym", ""};
    static const lv_buttonmatrix_ctrl_t kb_text_ctrl[] = {
        (lv_buttonmatrix_ctrl_t)(1),
        (lv_buttonmatrix_ctrl_t)(1),
        (lv_buttonmatrix_ctrl_t)(2 | LV_BUTTONMATRIX_CTRL_CHECKED),
        (lv_buttonmatrix_ctrl_t)(2 | LV_BUTTONMATRIX_CTRL_CHECKED),
        (lv_buttonmatrix_ctrl_t)(2 | LV_BUTTONMATRIX_CTRL_CHECKED),
    };
    static const jsonui_keyboard_key_t kb_text_keys[] = {
        {"a", "", "", "", "", 0, 0},
        {"b", "", "", "", "", 0, 0},
        {"123", "mode", "number", "", "", 0, 0},
        {"OK", "ok", "", "", "", 0, 0},
        {"sym", "mode", "special", "", "", 0, 0},
    };
    static const char *const kb_number_map[] = {"1", "abc", ""};
    static const lv_buttonmatrix_ctrl_t kb_number_ctrl[] = {
        (lv_buttonmatrix_ctrl_t)(1),
        (lv_buttonmatrix_ctrl_t)(2 | LV_BUTTONMATRIX_CTRL_CHECKED),
    };
    static const jsonui_keyboard_key_t kb_number_keys[] = {
        {"1", "", "", "", "", 0, 0},
        {"abc", "mode", "text", "", "", 0, 0},
    };
    static const char *const kb_allowed[] = {"text", "number"};
    static const jsonui_keyboard_mode_map_t kb_modes[] = {
        {LV_KEYBOARD_MODE_TEXT_LOWER, kb_text_map, kb_text_ctrl, kb_text_keys, 5},
        {LV_KEYBOARD_MODE_NUMBER, kb_number_map, kb_number_ctrl, kb_number_keys, 2},
    };
    static const jsonui_keyboard_spec_t kb_spec = {
        .icon_size = 0,
        .popovers = false,
        .allowed_modes = kb_allowed,
        .allowed_mode_count = 2,
        .modes = kb_modes,
        .mode_count = 2,
        .styles = nullptr,
        .style_count = 0,
    };
    lv_obj_t *keyboard = lv_keyboard_create(lv_screen_active());
    lv_obj_t *keyboard_input = lv_textarea_create(lv_screen_active());
    jsonui_keyboard_apply(keyboard, &kb_spec);
    jsonui_keyboard_set_target(keyboard, keyboard_input);
    lv_obj_add_event_cb(keyboard_input, count_keyboard_ready, LV_EVENT_READY, nullptr);
    auto press_key = [keyboard](uint32_t index) {
        lv_buttonmatrix_set_selected_button(keyboard, index);
        lv_obj_send_event(keyboard, LV_EVENT_VALUE_CHANGED, nullptr);
    };
    press_key(0);
    check(std::strcmp(lv_textarea_get_text(keyboard_input), "a") == 0, "keyboard text key");
    press_key(1);
    check(std::strcmp(lv_textarea_get_text(keyboard_input), "ab") == 0, "keyboard appends");
    press_key(2);
    check(lv_keyboard_get_mode(keyboard) == LV_KEYBOARD_MODE_NUMBER, "keyboard mode switch");
    press_key(0);
    check(std::strcmp(lv_textarea_get_text(keyboard_input), "ab1") == 0, "keyboard number key");
    press_key(1);
    check(lv_keyboard_get_mode(keyboard) == LV_KEYBOARD_MODE_TEXT_LOWER, "keyboard mode back");
    press_key(4);
    check(lv_keyboard_get_mode(keyboard) == LV_KEYBOARD_MODE_TEXT_LOWER, "keyboard allowedModes");
    g_keyboard_ready = 0;
    press_key(3);
    check(g_keyboard_ready == 1, "keyboard OK reaches target");
    lv_obj_del(keyboard);
    lv_obj_del(keyboard_input);

    jsonui_image_set_lazy_loader(lazy_image_loader);
    check(jsonui_image_get("lazy_image") == &g_lazy_image, "image lazy loader");
    jsonui_font_set_lazy_loader(lazy_font_loader);
    check(jsonui_font_get("lazy_font", 14) == &lv_font_montserrat_14, "font lazy loader");
    jsonui_image_set_lazy_loader(nullptr);
    jsonui_font_set_lazy_loader(nullptr);

    jsonui_i18n_set_resolver(lazy_i18n_resolver);
    lv_obj_t *i18n_label = lv_label_create(lv_screen_active());
    jsonui_i18n_bind(i18n_label, JSONUI_I18N_LABEL, "greeting");
    check(std::strcmp(lv_label_get_text(i18n_label), "hello") == 0, "i18n initial text");
    g_i18n_text = "bonjour";
    jsonui_i18n_refresh();
    check(std::strcmp(lv_label_get_text(i18n_label), "bonjour") == 0, "i18n refresh");
    lv_obj_del(i18n_label);
    jsonui_i18n_set_resolver(nullptr);

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
