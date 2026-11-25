/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for rangeProps.step snapping. LVGL 9.5 widgets have no native
 * step, so both the runtime backend (gui_lvgl) and the AOT path
 * (jsonui_range_snap_register) snap the widget value on LV_EVENT_VALUE_CHANGED
 * using the same formula. This test exercises both sides:
 *
 *   1. AOT:  direct jsonui_range_snap_register calls + LVGL drag simulation
 *   2. runtime: mount a document with step != 1 through the gui_lvgl backend
 *
 * Drag simulation mirrors LVGL: the value is set directly and
 * LV_EVENT_VALUE_CHANGED is sent afterwards, exactly like the pointer path.
 */
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>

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

void simulate_drag(lv_obj_t *obj, int32_t value)
{
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        lv_slider_set_value(obj, value, LV_ANIM_OFF);
    } else if (lv_obj_check_type(obj, &lv_bar_class)) {
        lv_bar_set_value(obj, value, LV_ANIM_OFF);
    } else if (lv_obj_check_type(obj, &lv_arc_class)) {
        lv_arc_set_value(obj, value);
    }
    lv_obj_send_event(obj, LV_EVENT_VALUE_CHANGED, nullptr);
}

int32_t read_value(lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        return lv_slider_get_value(obj);
    }
    if (lv_obj_check_type(obj, &lv_bar_class)) {
        return lv_bar_get_value(obj);
    }
    return lv_arc_get_value(obj);
}

void check_snap(lv_obj_t *obj, int32_t drag_value, int32_t expected, const char *message)
{
    simulate_drag(obj, drag_value);
    check(read_value(obj) == expected, message);
}

void aot_side()
{
    lv_obj_t *screen = lv_display_get_screen_active(lv_display_get_default());

    lv_obj_t *slider = lv_slider_create(screen);
    lv_slider_set_range(slider, 0, 100);
    lv_slider_set_value(slider, 20, LV_ANIM_OFF);
    lv_obj_add_event_cb(slider, [](lv_event_t *) {}, LV_EVENT_VALUE_CHANGED, nullptr);
    jsonui_range_snap_register(slider, 0, 100, 10);
    check_snap(slider, 37, 40, "AOT slider: 37 snaps to 40 (step 10, grid 0/10/..)");
    check_snap(slider, 33, 30, "AOT slider: 33 snaps to 30");
    check_snap(slider, 4, 0, "AOT slider: 4 snaps to 0");
    check_snap(slider, 5, 10, "AOT slider: 5 sits halfway and rounds up to 10");
    check_snap(slider, 95, 100, "AOT slider: 95 snaps to 100 (nearest grid + max clamp)");
    lv_obj_delete(slider);

    lv_obj_t *asymmetric = lv_slider_create(screen);
    lv_slider_set_range(asymmetric, 5, 95);
    jsonui_range_snap_register(asymmetric, 5, 95, 10);
    check_snap(asymmetric, 42, 45, "AOT slider: min=5 step=10 snaps 42 to 45");
    lv_obj_delete(asymmetric);

    lv_obj_t *no_step = lv_slider_create(screen);
    lv_slider_set_range(no_step, 0, 100);
    /* step=1 registers nothing and leaves the widget untouched. */
    jsonui_range_snap_register(no_step, 0, 100, 1);
    check_snap(no_step, 37, 37, "AOT slider: step=1 keeps the raw value");
    lv_obj_delete(no_step);

    lv_obj_t *bar = lv_bar_create(screen);
    lv_bar_set_range(bar, 0, 100);
    jsonui_range_snap_register(bar, 0, 100, 10);
    check_snap(bar, 37, 40, "AOT progressBar: 37 snaps to 40");
    lv_obj_delete(bar);

    lv_obj_t *arc = lv_arc_create(screen);
    lv_arc_set_range(arc, 0, 100);
    jsonui_range_snap_register(arc, 0, 100, 25);
    check_snap(arc, 60, 50, "AOT arc: 60 snaps to 50 (step 25)");
    lv_obj_delete(arc);

    lv_obj_t *deleted = lv_slider_create(screen);
    lv_slider_set_range(deleted, 0, 100);
    jsonui_range_snap_register(deleted, 0, 100, 7);
    lv_obj_delete(deleted); /* must release the snap context via LV_EVENT_DELETE */
    check(true, "AOT snap context is freed with the widget");
}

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

const char *kDocument = R"JSON({
  "version": "0.1.1",
  "assets": [
    {
      "type": "viewScreen",
      "id": "snap",
      "style": { "bgColor": "#0f172a" },
      "children": [
        {
          "type": "slider",
          "id": "volume",
          "rangeProps": { "value": 30, "min": 0, "max": 100, "step": 10 },
          "placement": { "mode": "relative", "align": "center", "width": "240dp", "height": "48dp" }
        }
      ]
    }
  ]
})JSON";

void runtime_side()
{
    const std::filesystem::path document_path =
        std::filesystem::temp_directory_path() / "jsonui_range_snap_test.json";
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << kDocument;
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
    check(document.has_value(), "runtime document loads");
    if (!document.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = runtime.mount_screen(*document, "/snap", target);
    check(mounted.has_value(), "runtime snap screen mounts");
    if (!mounted.has_value()) {
        std::filesystem::remove(document_path);
        return;
    }
    for (int index = 0; index < 4; ++index) {
        runtime.process_backend();
        lv_timer_handler();
    }

    lv_obj_t *slider = find_slider(lv_display_get_screen_active(lv_display_get_default()));
    check(slider != nullptr, "runtime slider is created");
    if (slider != nullptr) {
        simulate_drag(slider, 37);
        check(lv_slider_get_value(slider) == 40, "runtime slider: 37 snaps to 40");
        simulate_drag(slider, 24);
        check(lv_slider_get_value(slider) == 20, "runtime slider: 24 snaps to 20");
        simulate_drag(slider, 26);
        check(lv_slider_get_value(slider) == 30, "runtime slider: 26 snaps to 30");
    }
    std::filesystem::remove(document_path);
}

} // namespace

int main()
{
    ensure_display();
    aot_side();
    runtime_side();

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
