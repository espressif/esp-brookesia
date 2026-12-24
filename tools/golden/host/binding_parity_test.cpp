/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host parity test for dynamic property bindings that the runtime backend
 * (gui_lvgl, shared with wasm) and the AOT path (jsonui_aot) must apply
 * identically:
 *
 *   - commonProps.clickArea -> lv_obj_set_ext_click_area
 *
 * Each property is exercised two ways:
 *   1. AOT:     direct jsonui_bind_* calls + jsonui_subject_set_int
 *   2. runtime: mount a document with the binding and drive it through
 *               Runtime::set_binding_value
 *
 * The observable effect (here the widget click area reported by
 * lv_obj_get_click_area) must match on both sides.
 */
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <type_traits>

#include "lvgl.h"

#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/jsonui_aot/jsonui_aot.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    }
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

void ensure_display()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);
}

/* Expansion of the click area beyond the widget coords on one side. */
int32_t click_pad(lv_obj_t *obj)
{
    lv_obj_update_layout(obj);
    lv_area_t coords;
    lv_area_t click;
    lv_obj_get_coords(obj, &coords);
    lv_obj_get_click_area(obj, &click);
    return coords.x1 - click.x1;
}

void pump(esp_brookesia::gui::Runtime &runtime, int rounds = 6)
{
    for (int index = 0; index < rounds; ++index) {
        runtime.process_backend();
        lv_timer_handler();
    }
}

/* Mirror LVGL's pointer path: set the value, then emit VALUE_CHANGED. */
void simulate_drag(lv_obj_t *slider, int32_t value)
{
    lv_slider_set_value(slider, value, LV_ANIM_OFF);
    lv_obj_send_event(slider, LV_EVENT_VALUE_CHANGED, nullptr);
}

lv_obj_t *find_button(lv_obj_t *obj)
{
    if (obj == nullptr) {
        return nullptr;
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        return obj;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        lv_obj_t *found = find_button(lv_obj_get_child(obj, index));
        if (found != nullptr) {
            return found;
        }
    }
    return nullptr;
}

void aot_click_area()
{
    lv_obj_t *screen = lv_display_get_screen_active(lv_display_get_default());
    lv_obj_t *button = lv_button_create(screen);
    lv_obj_set_pos(button, 60, 60);
    lv_obj_set_size(button, 100, 50);
    lv_obj_update_layout(button);

    jsonui_bind_click_area(button, "aot_pad");
    check(click_pad(button) == 0, "AOT clickArea: seeded subject leaves the click pad at 0");

    jsonui_subject_set_int("aot_pad", 20);
    check(click_pad(button) == 20, "AOT clickArea: subject 20 expands the click pad to 20");

    jsonui_subject_set_int("aot_pad", 35);
    check(click_pad(button) == 35, "AOT clickArea: subject 35 expands the click pad to 35");

    jsonui_subject_set_int("aot_pad", -5);
    check(click_pad(button) == 35, "AOT clickArea: negative value is ignored (pad stays 35)");

    jsonui_subject_set_int("aot_pad", 0);
    check(click_pad(button) == 0, "AOT clickArea: explicit 0 clears the pad");

    lv_obj_delete(button);

    lv_obj_t *preset = lv_button_create(screen);
    lv_obj_set_pos(preset, 60, 160);
    lv_obj_set_size(preset, 100, 50);
    lv_obj_set_ext_click_area(preset, 18);
    jsonui_bind_click_area(preset, "aot_pad_unset");
    check(click_pad(preset) == 18, "AOT clickArea: unwritten subject keeps the existing pad");
    jsonui_subject_set_int("aot_pad_unset", 0);
    check(click_pad(preset) == 0, "AOT clickArea: later explicit 0 still clears the pad");
    lv_obj_delete(preset);
    jsonui_subject_reset();
}

const char *kClickAreaDocument = R"JSON({
  "version": "0.1.1",
  "assets": [
    {
      "type": "viewScreen",
      "id": "click",
      "style": { "bgColor": "#0f172a" },
      "children": [
        {
          "type": "button",
          "id": "pad",
          "bindings": { "commonProps.clickArea": "pad_area" },
          "placement": { "mode": "relative", "align": "center", "width": "100dp", "height": "50dp" }
        }
      ]
    }
  ]
})JSON";

void runtime_click_area()
{
    const std::filesystem::path document_path =
        std::filesystem::temp_directory_path() / "jsonui_binding_parity_click.json";
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << kClickAreaDocument;
    }

    esp_brookesia::gui::Environment environment{};
    environment.width_px = kWidth;
    environment.height_px = kHeight;
    environment.density = 1.0F;
    environment.font_scale = 1.0F;
    environment.language = "en";
    environment.theme_id = "default";

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    esp_brookesia::gui::Runtime runtime(std::move(backend));
    auto document = runtime.load_file(document_path.string(), environment);
    check(document.has_value(), "runtime clickArea document loads");
    if (!document.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = runtime.mount_screen(*document, "/click", target);
    check(mounted.has_value(), "runtime clickArea screen mounts");
    if (!mounted.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    pump(runtime);

    lv_obj_t *button = find_button(lv_display_get_screen_active(lv_display_get_default()));
    check(button != nullptr, "runtime button is created");
    if (button != nullptr) {
        check(click_pad(button) == 0, "runtime clickArea: initial click pad is 0");
        runtime.set_binding_value(*document, "/click/pad", "pad_area", "20");
        pump(runtime);
        check(click_pad(button) == 20, "runtime clickArea: binding 20 expands the click pad to 20");
        runtime.set_binding_value(*document, "/click/pad", "pad_area", "35");
        pump(runtime);
        check(click_pad(button) == 35, "runtime clickArea: binding 35 expands the click pad to 35");
    }
    std::filesystem::remove(document_path);
}

void aot_step()
{
    lv_obj_t *screen = lv_display_get_screen_active(lv_display_get_default());
    lv_obj_t *slider = lv_slider_create(screen);
    lv_slider_set_range(slider, 0, 100);
    lv_slider_set_value(slider, 20, LV_ANIM_OFF);

    jsonui_bind_step(slider, "aot_step");
    simulate_drag(slider, 37);
    check(lv_slider_get_value(slider) == 37, "AOT step: seeded step=1 keeps the raw value");

    jsonui_subject_set_int("aot_step", 10);
    simulate_drag(slider, 37);
    check(lv_slider_get_value(slider) == 40, "AOT step: subject 10 snaps 37 to 40");

    jsonui_subject_set_int("aot_step", 25);
    simulate_drag(slider, 60);
    check(lv_slider_get_value(slider) == 50, "AOT step: subject 25 snaps 60 to 50");

    jsonui_subject_set_int("aot_step", 1);
    simulate_drag(slider, 37);
    check(lv_slider_get_value(slider) == 37, "AOT step: subject 1 disables snapping again");

    lv_obj_delete(slider);

    lv_obj_t *preset = lv_slider_create(screen);
    lv_slider_set_range(preset, 0, 100);
    jsonui_range_snap_register(preset, 0, 100, 10);
    jsonui_bind_step(preset, "aot_step_static");
    simulate_drag(preset, 37);
    check(lv_slider_get_value(preset) == 40, "AOT step: unwritten subject keeps static step 10");
    jsonui_subject_set_int("aot_step_static", 1);
    simulate_drag(preset, 37);
    check(lv_slider_get_value(preset) == 37, "AOT step: a later write of 1 disables snapping");
    lv_obj_delete(preset);

    lv_obj_t *asymmetric = lv_slider_create(screen);
    lv_slider_set_range(asymmetric, 5, 95);
    jsonui_bind_step(asymmetric, "aot_step_asym");
    jsonui_subject_set_int("aot_step_asym", 10);
    simulate_drag(asymmetric, 42);
    check(lv_slider_get_value(asymmetric) == 45, "AOT step: min=5 step=10 snaps 42 to 45");
    lv_obj_delete(asymmetric);
    jsonui_subject_reset();
}

const char *kStepDocument = R"JSON({
  "version": "0.1.1",
  "assets": [
    {
      "type": "viewScreen",
      "id": "step",
      "style": { "bgColor": "#0f172a" },
      "children": [
        {
          "type": "slider",
          "id": "volume",
          "rangeProps": { "value": 30, "min": 0, "max": 100 },
          "bindings": { "rangeProps.step": "step_key" },
          "placement": { "mode": "relative", "align": "center", "width": "240dp", "height": "48dp" }
        }
      ]
    }
  ]
})JSON";

lv_obj_t *find_slider(lv_obj_t *obj)
{
    if (obj == nullptr) {
        return nullptr;
    }
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        return obj;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        lv_obj_t *found = find_slider(lv_obj_get_child(obj, index));
        if (found != nullptr) {
            return found;
        }
    }
    return nullptr;
}

void runtime_step()
{
    const std::filesystem::path document_path =
        std::filesystem::temp_directory_path() / "jsonui_binding_parity_step.json";
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << kStepDocument;
    }

    esp_brookesia::gui::Environment environment{};
    environment.width_px = kWidth;
    environment.height_px = kHeight;
    environment.density = 1.0F;
    environment.font_scale = 1.0F;
    environment.language = "en";
    environment.theme_id = "default";

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    esp_brookesia::gui::Runtime runtime(std::move(backend));
    auto document = runtime.load_file(document_path.string(), environment);
    check(document.has_value(), "runtime step document loads");
    if (!document.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = runtime.mount_screen(*document, "/step", target);
    check(mounted.has_value(), "runtime step screen mounts");
    if (!mounted.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    pump(runtime);

    lv_obj_t *slider = find_slider(lv_display_get_screen_active(lv_display_get_default()));
    check(slider != nullptr, "runtime slider is created");
    if (slider != nullptr) {
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 37, "runtime step: initial step=1 keeps the raw value");
        runtime.set_binding_value(*document, "/step/volume", "step_key", "10");
        pump(runtime);
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 40, "runtime step: binding 10 snaps 37 to 40");
        runtime.set_binding_value(*document, "/step/volume", "step_key", "25");
        pump(runtime);
        simulate_drag(slider, 60);
        check(lv_slider_get_value(slider) == 50, "runtime step: binding 25 snaps 60 to 50");
        runtime.set_binding_value(*document, "/step/volume", "step_key", "1");
        pump(runtime);
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 37, "runtime step: binding 1 disables snapping again");
    }
    std::filesystem::remove(document_path);
}

const char *kStaticStepDocument = R"JSON({
  "version": "0.1.1",
  "assets": [
    {
      "type": "viewScreen",
      "id": "step",
      "style": { "bgColor": "#0f172a" },
      "children": [
        {
          "type": "slider",
          "id": "volume",
          "rangeProps": { "value": 30, "min": 0, "max": 100, "step": 10 },
          "bindings": { "rangeProps.step": "step_static" },
          "placement": { "mode": "relative", "align": "center", "width": "240dp", "height": "48dp" }
        }
      ]
    }
  ]
})JSON";

void runtime_static_step()
{
    const std::filesystem::path document_path =
        std::filesystem::temp_directory_path() / "jsonui_binding_parity_step_static.json";
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << kStaticStepDocument;
    }

    esp_brookesia::gui::Environment environment{};
    environment.width_px = kWidth;
    environment.height_px = kHeight;
    environment.density = 1.0F;
    environment.font_scale = 1.0F;
    environment.language = "en";
    environment.theme_id = "default";

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    esp_brookesia::gui::Runtime runtime(std::move(backend));
    auto document = runtime.load_file(document_path.string(), environment);
    check(document.has_value(), "runtime static step document loads");
    if (!document.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = runtime.mount_screen(*document, "/step", target);
    check(mounted.has_value(), "runtime static step screen mounts");
    if (!mounted.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    pump(runtime);
    lv_obj_t *slider = find_slider(lv_display_get_screen_active(lv_display_get_default()));
    check(slider != nullptr, "runtime static step slider is created");
    if (slider != nullptr) {
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 40, "runtime step: unwritten binding keeps static step 10");
        runtime.set_binding_value(*document, "/step/volume", "step_static", "1");
        pump(runtime);
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 37, "runtime step: writing 1 disables the static snap");
    }
    std::filesystem::remove(document_path);
}

const char *kImageReferenceDocument = R"JSON({
  "version": "0.1.1",
  "assets": [
    {
      "type": "imageSet",
      "images": [{ "id": "shot", "src": "shot.png", "width": 1, "height": 1 }]
    },
    {
      "type": "viewScreen",
      "id": "gallery",
      "children": [
        {
          "type": "image",
          "id": "thumb",
          "imageProps": { "src": "${image.shot}" },
          "placement": { "mode": "relative", "align": "center", "width": "32dp", "height": "32dp" }
        }
      ]
    }
  ]
})JSON";

void runtime_image_reference()
{
    const std::filesystem::path directory =
        std::filesystem::temp_directory_path() / "jsonui_binding_parity_image_ref";
    std::filesystem::create_directories(directory);
    const std::filesystem::path document_path = directory / "root.json";
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << kImageReferenceDocument;
    }
    {
        std::ofstream image(directory / "shot.png", std::ios::binary | std::ios::trunc);
        static const unsigned char png[] = {
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
            0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
            0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
            0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
        };
        image.write(reinterpret_cast<const char *>(png), sizeof(png));
    }

    esp_brookesia::gui::Environment environment{};
    environment.width_px = kWidth;
    environment.height_px = kHeight;
    environment.density = 1.0F;
    environment.font_scale = 1.0F;
    environment.language = "en";
    environment.theme_id = "default";

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    esp_brookesia::gui::Runtime runtime(std::move(backend));
    auto document = runtime.load_file(document_path.string(), environment);
    check(document.has_value(), "imageProps.src ${image.id} parses");
    std::filesystem::remove_all(directory);
}


/* DR-01: existing subject set/get value + type consistency parity (AOT).
 * Reuses jsonui_subject_*; no new unified interface.  A mismatched set/register
 * must be observably rejected and must preserve the original key type/value.
 * The helper accepts the current void API only to report the Must as FAIL;
 * when the owner changes these calls to return bool, false is the required
 * rejection result and this same test becomes the acceptance check. */
template <typename Callable>
bool reports_rejection(Callable &&call)
{
    using Result = std::invoke_result_t<Callable>;
    if constexpr (std::is_void_v<Result>) {
        call();
        return false;
    } else {
        return call() == false;
    }
}

template <typename Callable>
bool reports_success(Callable &&call)
{
    using Result = std::invoke_result_t<Callable>;
    if constexpr (std::is_void_v<Result>) {
        call();
        return false;
    } else {
        return call() == true;
    }
}

void aot_subject_value_type_parity()
{
    jsonui_subject_reset();

    /* int subject */
    check(reports_success([&]() -> bool { return jsonui_subject_register_int("parity_int", 0); }), "int register returns success");
    check(reports_success([&]() -> bool { return jsonui_subject_set_int("parity_int", 42); }), "int set returns success");
    check(jsonui_subject_get_int("parity_int") == 42, "int set/get value consistent");
    check(jsonui_subject_get_string("parity_int")[0] == '\0', "int key read as string yields empty (type isolated)");
    check(jsonui_subject_has("parity_int"), "int key present");

    /* string subject */
    check(reports_success([&]() -> bool { return jsonui_subject_register_string("parity_str", ""); }), "string register returns success");
    check(reports_success([&]() -> bool { return jsonui_subject_set_string("parity_str", "hello"); }), "string set returns success");
    check(std::string(jsonui_subject_get_string("parity_str")) == "hello", "string set/get value consistent");
    check(jsonui_subject_get_int("parity_str") == 0, "string key read as int yields 0 (type isolated)");

    /* Type-conflicting set: observable rejection + original type/value intact. */
    jsonui_subject_register_int("conflict_set_int", 42);
    const bool set_int_rejected = reports_rejection([&]() -> bool {
        return jsonui_subject_set_string("conflict_set_int", "not-an-int");
    });
    check(set_int_rejected, "Must fail-fast: string set on int key is observably rejected");
    check(jsonui_subject_get_int("conflict_set_int") == 42, "type-conflict set on int key leaves int value intact");
    check(jsonui_subject_get_string("conflict_set_int")[0] == '\0', "type-conflict set on int key does not become string");

    jsonui_subject_register_string("conflict_set_str", "hello");
    const bool set_str_rejected = reports_rejection([&]() -> bool {
        return jsonui_subject_set_int("conflict_set_str", 999);
    });
    check(set_str_rejected, "Must fail-fast: int set on string key is observably rejected");
    check(std::string(jsonui_subject_get_string("conflict_set_str")) == "hello", "type-conflict set on string key leaves string value intact");
    check(jsonui_subject_get_int("conflict_set_str") == 0, "type-conflict set on string key does not become int");

    /* Type-conflicting register must also reject rather than reinitialize. */
    jsonui_subject_register_int("conflict_reg_int", 42);
    const bool register_int_rejected = reports_rejection([&]() -> bool {
        return jsonui_subject_register_string("conflict_reg_int", "not-an-int");
    });
    check(register_int_rejected, "Must fail-fast: string register on int key is observably rejected");
    check(jsonui_subject_get_int("conflict_reg_int") == 42, "type-conflict register on int key leaves int value intact");
    check(jsonui_subject_get_string("conflict_reg_int")[0] == '\0', "type-conflict register on int key does not become string");

    jsonui_subject_register_string("conflict_reg_str", "hello");
    const bool register_str_rejected = reports_rejection([&]() -> bool {
        return jsonui_subject_register_int("conflict_reg_str", 999);
    });
    check(register_str_rejected, "Must fail-fast: int register on string key is observably rejected");
    check(std::string(jsonui_subject_get_string("conflict_reg_str")) == "hello", "type-conflict register on string key leaves string value intact");
    check(jsonui_subject_get_int("conflict_reg_str") == 0, "type-conflict register on string key does not become int");

    /* Invalid keys are rejected without creating a subject. */
    check(reports_rejection([&]() -> bool { return jsonui_subject_set_int(nullptr, 1); }), "NULL int set is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_set_int("", 1); }), "empty int set is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_set_string(nullptr, "x"); }), "NULL string set is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_set_string("", "x"); }), "empty string set is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_register_int(nullptr, 1); }), "NULL int register is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_register_int("", 1); }), "empty int register is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_register_string(nullptr, "x"); }), "NULL string register is rejected");
    check(reports_rejection([&]() -> bool { return jsonui_subject_register_string("", "x"); }), "empty string register is rejected");

    /* set on a valid unknown key keeps the existing auto-create semantics. */
    check(reports_success([&]() -> bool { return jsonui_subject_set_int("auto_int", 7); }), "int set auto-creates unknown key");
    check(jsonui_subject_get_int("auto_int") == 7, "auto-created int key stores value");
    check(reports_success([&]() -> bool { return jsonui_subject_set_string("auto_str", "ok"); }), "string set auto-creates unknown key");
    check(std::string(jsonui_subject_get_string("auto_str")) == "ok", "auto-created string key stores value");

    /* unknown key */
    check(jsonui_subject_get_int("nope") == 0, "unknown int key reads 0");
    check(jsonui_subject_get_string("nope")[0] == '\0', "unknown string key reads empty");
    check(!jsonui_subject_has("nope"), "unknown key not present");

    jsonui_subject_reset();
    check(!jsonui_subject_has("parity_int") && !jsonui_subject_has("parity_str"), "reset clears subjects");
}

void aot_subject_rejection_preserves_write_state()
{
    jsonui_subject_reset();
    lv_obj_t *screen = lv_display_get_screen_active(lv_display_get_default());

    /* A rejected mismatch on an unwritten key must not mark it written. */
    lv_obj_t *unwritten = lv_button_create(screen);
    jsonui_subject_register_int("write_state_unwritten", 0);
    jsonui_bind_click_area(unwritten, "write_state_unwritten");
    lv_obj_set_ext_click_area(unwritten, 18);
    (void)jsonui_subject_set_string("write_state_unwritten", "wrong");
    (void)jsonui_subject_set_int("write_state_unwritten", 0);
    check(click_pad(unwritten) == 0, "rejected set preserves unwritten state (explicit zero still notifies)");
    lv_obj_delete(unwritten);

    /* A rejected register on a written key must not mark it unwritten. */
    lv_obj_t *written = lv_button_create(screen);
    jsonui_subject_register_int("write_state_written", 0);
    jsonui_bind_click_area(written, "write_state_written");
    (void)jsonui_subject_set_int("write_state_written", 20);
    check(click_pad(written) == 20, "written subject notifies binding");
    lv_obj_set_ext_click_area(written, 18);
    (void)jsonui_subject_register_string("write_state_written", "wrong");
    (void)jsonui_subject_set_int("write_state_written", 20);
    check(click_pad(written) == 18, "rejected register preserves written state (same value does not renotify)");
    lv_obj_delete(written);

    jsonui_subject_reset();
}

} // namespace

int main()
{
    ensure_display();
    aot_click_area();
    runtime_click_area();
    aot_step();
    runtime_step();
    runtime_static_step();
    runtime_image_reference();
    aot_subject_value_type_parity();
    aot_subject_rejection_preserves_write_state();

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
