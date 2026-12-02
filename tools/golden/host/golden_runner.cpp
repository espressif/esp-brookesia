/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Golden harness: render one screen through the upstream JSON runtime or through
 * the AOT-generated C, then dump the object tree and the framebuffer.
 */
#include <array>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "boost/json.hpp"
#include "lvgl.h"
#include "lvgl_private.h"

#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/service_manager.hpp"

extern "C" void jsonui_golden_test_init(const char *asset_path);
extern "C" lv_obj_t *jsonui_golden_test_create(const char *screen, lv_obj_t *parent);

/* Compiled-in sample images: registering them natively keeps the runtime
 * golden render symmetric with the AOT page create path. */
extern "C" const lv_image_dsc_t jsonui_image_logo __attribute__((weak));
extern "C" const lv_image_dsc_t jsonui_image_icon_backspace __attribute__((weak));
extern "C" const lv_image_dsc_t jsonui_image_icon_space __attribute__((weak));
extern "C" const lv_image_dsc_t jsonui_image_icon_ok __attribute__((weak));

namespace {

constexpr int32_t kDefaultWidth = 320;
constexpr int32_t kDefaultHeight = 480;

int32_t g_width = kDefaultWidth;
int32_t g_height = kDefaultHeight;
std::vector<uint16_t> g_frame;
lv_display_t *g_display = nullptr;

void ensure_storage_service()
{
    /* The gui depends on the POSIX-backed Storage service (service_display
     * auto-registers it on PC builds) to decode file-backed resources. PNG/font
     * reads only work for paths inside its mounted file system, so the caller
     * must stage assets under build/golden/host2/.brookesia/littlefs/ and pass
     * those paths (see tools/golden/run_golden.py). The singleton lives for
     * the whole single-shot process. */
    static bool ready = []() {
        auto &manager = esp_brookesia::service::ServiceManager::get_instance();
        if (!manager.is_initialized() && !manager.init()) {
            return false;
        }
        return manager.start();
    }();
    if (!ready) {
        std::cerr << "storage service start failed\n";
        std::exit(1);
    }
}

struct NativeImage {
    const lv_image_dsc_t *symbol;
    const char *id;
    int32_t width;
    int32_t height;
};

constexpr std::array<NativeImage, 4> kNativeImages{{
        {&jsonui_image_logo, "logo", 32, 32},
        {&jsonui_image_icon_backspace, "icon_backspace", 24, 24},
        {&jsonui_image_icon_space, "icon_space", 24, 24},
        {&jsonui_image_icon_ok, "icon_ok", 24, 24},
    }};

void register_native_images(esp_brookesia::gui::Runtime &runtime)
{
    /* Register the compiled-in images so the runtime side renders the exact
     * same pixels the AOT page create path registers in its init(). */
    for (const auto &entry : kNativeImages) {
        if (entry.symbol == nullptr) {
            continue;
        }
        esp_brookesia::gui::RuntimeImageResource image;
        image.id = entry.id;
        image.primary_src = entry.id;
        image.native_src = reinterpret_cast<uintptr_t>(entry.symbol);
        image.width = entry.width;
        image.height = entry.height;
        image.preload = false;
        (void)runtime.register_image(image);
    }
}

struct Options {
    std::string mode = "runtime";
    std::string doc;
    std::string screen;
    std::string out;
    std::string env = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default";
    std::string asset_path;
    int32_t width = 0;
    int32_t height = 0;
};

uint32_t tick_ms()
{
    static const auto start = std::chrono::steady_clock::now();
    return static_cast<uint32_t>(
               std::chrono::duration_cast<std::chrono::milliseconds>(
                   std::chrono::steady_clock::now() - start
               ).count()
           );
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

void ensure_display(int32_t width, int32_t height)
{
    if (g_display != nullptr) {
        return;
    }
    g_width = width > 0 ? width : kDefaultWidth;
    g_height = height > 0 ? height : kDefaultHeight;
    g_frame.assign(static_cast<size_t>(g_width) * static_cast<size_t>(g_height), 0);
    lv_init();
    lv_tick_set_cb(tick_ms);
    g_display = lv_display_create(g_width, g_height);
    lv_display_set_color_format(g_display, LV_COLOR_FORMAT_RGB565);
    lv_display_set_buffers(
        g_display, g_frame.data(), nullptr,
        g_frame.size() * sizeof(uint16_t), LV_DISPLAY_RENDER_MODE_FULL
    );
    lv_display_set_flush_cb(g_display, flush_cb);
    lv_display_set_default(g_display);
}

esp_brookesia::gui::Environment parse_environment(const std::string &spec)
{
    esp_brookesia::gui::Environment env;
    size_t start = 0;
    while (start <= spec.size()) {
        const auto end = spec.find(',', start);
        const std::string entry = spec.substr(start, end == std::string::npos ? std::string::npos : end - start);
        const auto eq = entry.find('=');
        if (eq != std::string::npos) {
            const std::string key = entry.substr(0, eq);
            const std::string value = entry.substr(eq + 1);
            if (key == "width") {
                env.width_px = std::stoi(value);
            } else if (key == "height") {
                env.height_px = std::stoi(value);
            } else if (key == "density") {
                env.density = std::stof(value);
            } else if (key == "font_scale") {
                env.font_scale = std::stof(value);
            } else if (key == "language") {
                env.language = value;
            } else if (key == "theme") {
                env.theme_id = value;
            }
        }
        if (end == std::string::npos) {
            break;
        }
        start = end + 1;
    }
    return env;
}

Options parse_options(int argc, char **argv)
{
    Options options;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        auto next = [&](std::string & target) {
            if (i + 1 < argc) {
                target = argv[++i];
            }
        };
        if (key == "--mode") {
            next(options.mode);
        } else if (key == "--doc") {
            next(options.doc);
        } else if (key == "--screen") {
            next(options.screen);
        } else if (key == "--out") {
            next(options.out);
        } else if (key == "--env") {
            next(options.env);
        } else if (key == "--width") {
            std::string raw;
            next(raw);
            if (!raw.empty()) {
                options.width = std::stoi(raw);
            }
        } else if (key == "--height") {
            std::string raw;
            next(raw);
            if (!raw.empty()) {
                options.height = std::stoi(raw);
            }
        } else if (key == "--asset-path") {
            next(options.asset_path);
        } else if (key == "--help" || key == "-h") {
            std::cout
                    << "Usage: golden_runner --mode runtime|aot --screen <id> --out <prefix>\n"
                    << "  runtime: --doc <root.json> [--asset-path <dir>]\n"
                    << "  aot: uses the linked generated adapter [--asset-path <dir>]\n";
            std::exit(0);
        }
    }
    return options;
}

const char *class_name(const lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_label_class)) {
        return "label";
    }
    if (lv_obj_check_type(obj, &lv_textarea_class)) {
        return "textarea";
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        return "button";
    }
    if (lv_obj_check_type(obj, &lv_image_class)) {
        return "image";
    }
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        return "slider";
    }
    if (lv_obj_check_type(obj, &lv_switch_class)) {
        return "switch";
    }
    if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        return "checkbox";
    }
    if (lv_obj_check_type(obj, &lv_dropdown_class)) {
        return "dropdown";
    }
    if (lv_obj_check_type(obj, &lv_bar_class)) {
        return "bar";
    }
    if (lv_obj_check_type(obj, &lv_arc_class)) {
        return "arc";
    }
    if (lv_obj_check_type(obj, &lv_line_class)) {
        return "line";
    }
    if (lv_obj_check_type(obj, &lv_table_class)) {
        return "table";
    }
    if (lv_obj_check_type(obj, &lv_canvas_class)) {
        return "canvas";
    }
    if (lv_obj_check_type(obj, &lv_spinner_class)) {
        return "spinner";
    }
    if (lv_obj_check_type(obj, &lv_keyboard_class)) {
        return "keyboard";
    }
    return "obj";
}

std::string object_text(const lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *text = lv_label_get_text(obj);
        return text != nullptr ? text : "";
    }
    if (lv_obj_check_type(obj, &lv_textarea_class)) {
        const char *text = lv_textarea_get_text(obj);
        return text != nullptr ? text : "";
    }
    if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        const char *text = lv_checkbox_get_text(obj);
        return text != nullptr ? text : "";
    }
    if (lv_obj_check_type(obj, &lv_dropdown_class)) {
        const char *text = lv_dropdown_get_text(const_cast<lv_obj_t *>(obj));
        return text != nullptr ? text : "";
    }
    return "";
}

boost::json::object dump_object(lv_obj_t *obj)
{
    boost::json::object result;
    result["type"] = class_name(obj);
    result["x"] = lv_obj_get_x(obj);
    result["y"] = lv_obj_get_y(obj);
    result["w"] = lv_obj_get_width(obj);
    result["h"] = lv_obj_get_height(obj);
    result["text"] = object_text(obj);
    result["bg_color"] = static_cast<uint64_t>(
                             lv_color_to_u32(lv_obj_get_style_bg_color(obj, LV_PART_MAIN)) & 0xFFFFFFU
                         );
    result["bg_opa"] = static_cast<int>(lv_obj_get_style_bg_opa(obj, LV_PART_MAIN));
    result["radius"] = lv_obj_get_style_radius(obj, LV_PART_MAIN);
    result["border_width"] = lv_obj_get_style_border_width(obj, LV_PART_MAIN);
    result["text_color"] = static_cast<uint64_t>(
                               lv_color_to_u32(lv_obj_get_style_text_color(obj, LV_PART_MAIN)) & 0xFFFFFFU
                           );
    result["opa"] = static_cast<int>(lv_obj_get_style_opa(obj, LV_PART_MAIN));
    result["pad_left"] = lv_obj_get_style_pad_left(obj, LV_PART_MAIN);
    result["hidden"] = lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN);
    result["ext_click_pad"] = obj->spec_attr ? obj->spec_attr->ext_click_pad : 0;

    boost::json::array children;
    const uint32_t child_count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < child_count; ++index) {
        children.push_back(dump_object(lv_obj_get_child(obj, index)));
    }
    result["children"] = children;
    return result;
}

bool write_outputs(const std::string &prefix, lv_obj_t *root)
{
    const size_t expected_pixels = static_cast<size_t>(g_width) * static_cast<size_t>(g_height);
    if (g_width <= 0 || g_height <= 0 || g_frame.size() != expected_pixels) {
        std::cerr << "invalid framebuffer size: got " << g_frame.size()
                  << " pixels, expected " << expected_pixels << '\n';
        return false;
    }

    std::ofstream json(prefix + ".json", std::ios::binary | std::ios::trunc);
    if (!json) {
        std::cerr << "cannot open " << prefix << ".json\n";
        return false;
    }
    json << boost::json::serialize(dump_object(root)) << '\n';
    json.flush();
    if (!json.good()) {
        std::cerr << "write failed for " << prefix << ".json\n";
        return false;
    }

    std::ofstream meta(prefix + ".meta", std::ios::binary | std::ios::trunc);
    if (!meta) {
        std::cerr << "cannot open " << prefix << ".meta\n";
        return false;
    }
    meta << "width=" << g_width << "\nheight=" << g_height << "\nformat=rgb565\n";
    meta.flush();
    if (!meta.good()) {
        std::cerr << "write failed for " << prefix << ".meta\n";
        return false;
    }

    std::ofstream raw(prefix + ".raw", std::ios::binary | std::ios::trunc);
    if (!raw) {
        std::cerr << "cannot open " << prefix << ".raw\n";
        return false;
    }
    raw.write(
        reinterpret_cast<const char *>(g_frame.data()),
        static_cast<std::streamsize>(g_frame.size() * sizeof(uint16_t))
    );
    raw.flush();
    if (!raw.good()) {
        std::cerr << "write failed for " << prefix << ".raw\n";
        return false;
    }
    return true;
}

} // namespace

int main(int argc, char **argv)
{
    const Options options = parse_options(argc, argv);
    if (options.screen.empty() || options.out.empty()) {
        std::cerr << "--screen and --out are required\n";
        return 1;
    }

    auto environment = parse_environment(options.env);
    if (options.width > 0) {
        environment.width_px = options.width;
    }
    if (options.height > 0) {
        environment.height_px = options.height;
    }
    if (environment.width_px <= 0 || environment.height_px <= 0) {
        std::cerr << "invalid display dimensions: "
                  << environment.width_px << "x" << environment.height_px << '\n';
        return 1;
    }
    ensure_storage_service();
    ensure_display(environment.width_px, environment.height_px);

    lv_obj_t *root = nullptr;
    std::unique_ptr<esp_brookesia::gui::Runtime> runtime_holder;
    if (options.mode == "aot") {
        jsonui_golden_test_init(options.asset_path.c_str());
        lv_obj_t *parent = lv_display_get_screen_active(g_display);
        root = jsonui_golden_test_create(options.screen.c_str(), parent);
        if (root == nullptr) {
            std::cerr << "generated adapter returned null for screen " << options.screen << '\n';
            return 2;
        }
        lv_obj_update_layout(parent);
        for (int i = 0; i < 4; ++i) {
            lv_timer_handler();
        }
    } else if (options.mode == "runtime") {
        if (options.doc.empty()) {
            std::cerr << "--doc is required in runtime mode\n";
            return 1;
        }
        auto parsed = esp_brookesia::gui::parse_document_file(options.doc, environment);
        if (!parsed) {
            std::cerr << "parse failed: " << parsed.error() << '\n';
            return 2;
        }
        auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
        runtime_holder = std::make_unique<esp_brookesia::gui::Runtime>(std::move(backend));
        auto &runtime = *runtime_holder;

        /* fontSet.json next to the document it describes is registered here so
         * the document can reference fonts by id at load time. */
        {
            const std::string doc_dir = std::filesystem::path(options.doc).parent_path().string();
            const std::string font_set = doc_dir.empty() ? "fontSet.json" : doc_dir + "/fontSet.json";
            std::ifstream probe(font_set);
            if (probe.good()) {
                probe.close();
                auto registered = runtime.register_font_file(font_set);
                if (!registered) {
                    std::cerr << "runtime fontSet register failed: " << font_set << '\n';
                    return 2;
                }
            }
        }
        register_native_images(runtime);

        auto document_id = runtime.load(options.doc, *parsed, environment);
        if (!document_id) {
            std::cerr << "runtime load failed: " << document_id.error() << '\n';
            return 2;
        }
        esp_brookesia::gui::MountTarget target;
        target.layer = esp_brookesia::gui::GuiLayer::Default;
        target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
        /* Mirror the device app manager: start the declared screen flows after load
         * so action-triggered transitions work exactly as they do on target. The
         * explicit mount below then pins the requested screen as the visible one. */
        for (const auto &flow : parsed->screen_flows) {
            (void)runtime.start_screen_flow(*document_id, flow.id, target);
        }
        auto mounted = runtime.mount_screen(*document_id, "/" + options.screen, target);
        if (!mounted) {
            std::cerr << "mount failed: " << mounted.error() << '\n';
            return 2;
        }
        for (int i = 0; i < 8; ++i) {
            runtime.process_backend();
            lv_timer_handler();
        }
        lv_obj_t *active = lv_display_get_screen_active(g_display);
        const uint32_t child_count = lv_obj_get_child_count(active);
        root = nullptr;
#if LV_USE_OBJ_NAME
        const std::string slash_name = "/" + options.screen;
        for (uint32_t index = 0; index < child_count; ++index) {
            lv_obj_t *child = lv_obj_get_child(active, index);
            const char *name = lv_obj_get_name(child);
            if (name != nullptr &&
                    (std::strcmp(name, options.screen.c_str()) == 0 ||
                     std::strcmp(name, slash_name.c_str()) == 0)) {
                root = child;
                break;
            }
        }
#endif
        if (root == nullptr && child_count > 0) {
            root = lv_obj_get_child(active, child_count - 1);
        }
        if (root == nullptr) {
            std::cerr << "runtime did not mount a screen object (children=" << child_count << ")\n";
            return 2;
        }
    } else {
        std::cerr << "unknown mode: " << options.mode << '\n';
        return 1;
    }

    lv_obj_update_layout(root);
    lv_refr_now(g_display);
    if (!write_outputs(options.out, root)) {
        return 3;
    }
    return 0;
}
