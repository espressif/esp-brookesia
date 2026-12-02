/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host acceptance for the dev live preview: load a file-backed document,
 * enable live preview, edit the source JSON and poll; the mounted screen must
 * pick up the new label text.
 */
#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <thread>

#include "lvgl.h"

#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_lvgl.hpp"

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

bool find_label(lv_obj_t *obj, const char *text)
{
    if (obj == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        if (current != nullptr && std::strcmp(current, text) == 0) {
            return true;
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (find_label(lv_obj_get_child(obj, index), text)) {
            return true;
        }
    }
    return false;
}

void pump(esp_brookesia::gui::Runtime &runtime, int rounds = 8)
{
    for (int index = 0; index < rounds; ++index) {
        runtime.process_backend();
        lv_timer_handler();
    }
}

} // namespace

int main()
{
    namespace fs = std::filesystem;
    const fs::path sample = "tools/jsonui_codegen/samples/hello/root.json";
    if (!fs::is_regular_file(sample)) {
        std::printf("[FAIL] sample not found: %s\n", sample.c_str());
        return 1;
    }
    const fs::path document_path = fs::temp_directory_path() / "jsonui_live_preview_hello.json";

    std::ifstream input(sample);
    std::string source((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
    fs::copy_file(sample, document_path, fs::copy_options::overwrite_existing);

    ensure_display();
    const esp_brookesia::gui::Environment environment{
        .width_px = kWidth,
        .height_px = kHeight,
        .density = 1.0F,
        .font_scale = 1.0F,
        .language = "en",
        .theme_id = "default",
        .colors = {},
    };

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    esp_brookesia::gui::Runtime runtime(std::move(backend));
    auto document = runtime.load_file(document_path.string(), environment);
    check(document.has_value(), "file-backed document loads");
    if (!document.has_value()) {
        return 1;
    }
    auto enabled = runtime.enable_live_preview(
                       *document, esp_brookesia::gui::LivePreviewOptions{.poll_interval_ms = 0, .log_reload = true}
                   );
    check(enabled.has_value(), "enable_live_preview succeeds");

    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = runtime.mount_screen(*document, "/hello", target);
    check(mounted.has_value(), "hello screen mounts");
    if (!mounted.has_value()) {
        return 1;
    }
    pump(runtime);
    check(find_label(lv_display_get_screen_active(lv_display_get_default()), "Hello S31!"),
          "initial label rendered");

    std::string updated = source;
    const std::string from = "Hello S31!";
    const std::string to = "Hello Live";
    const auto position = updated.find(from);
    check(position != std::string::npos, "sample carries the live-preview label");
    if (position == std::string::npos) {
        return 1;
    }
    updated.replace(position, from.size(), to);
    {
        std::ofstream output(document_path, std::ios::trunc);
        output << updated;
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));

    runtime.poll_live_preview();
    pump(runtime);
    check(find_label(lv_display_get_screen_active(lv_display_get_default()), "Hello Live"),
          "live preview reloads the edited label");

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    std::error_code remove_error;
    fs::remove(document_path, remove_error);
    return g_failures == 0 ? 0 : 1;
}
