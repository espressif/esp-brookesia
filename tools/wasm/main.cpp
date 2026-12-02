/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Minimal WASM preview kernel (P3 M5-1): LVGL renders into an in-memory
 * RGB565 buffer; JavaScript reads the exported buffer each frame and paints
 * a canvas. With BROOKESIA_WASM_RUNTIME the native gui_interface pipeline
 * (parse → Document → IBackend → LVGL) is compiled in, so the browser preview
 * runs the platform runtime; documents are file-backed through the Emscripten
 * MEMFS so image/font assets resolve the same way as the desktop runtime.
 * The display follows the environment passed to jsonui_wasm_runtime_load so
 * wasm dumps can be compared against the desktop golden baselines verbatim.
 */
#include <algorithm>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "jsonui_wasm_api.h"
#include "lvgl.h"
#include "lvgl_private.h"

#if BROOKESIA_WASM_RUNTIME
#include <chrono>

#include "boost/json.hpp"
#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_lvgl.hpp"
#endif

extern "C" {

static uint16_t *s_frame = nullptr;
static lv_color_t *s_lvgl_buffer = nullptr;
static uint32_t s_width = BROOKESIA_WASM_WIDTH;
static uint32_t s_height = BROOKESIA_WASM_HEIGHT;
static lv_display_t *s_display = nullptr;

static void wasm_input_ensure(void);

namespace {

constexpr size_t INPUT_QUEUE_SIZE = 256;

struct PointerEvent {
    int32_t x;
    int32_t y;
    bool pressed;
};

struct KeyEvent {
    uint32_t key;
    bool pressed;
};

PointerEvent s_pointer_events[INPUT_QUEUE_SIZE];
size_t s_pointer_head = 0;
size_t s_pointer_tail = 0;
int32_t s_pointer_x = 0;
int32_t s_pointer_y = 0;
bool s_pointer_down = false;

KeyEvent s_key_events[INPUT_QUEUE_SIZE];
size_t s_key_head = 0;
size_t s_key_tail = 0;

lv_group_t *s_group = nullptr;
lv_indev_t *s_pointer = nullptr;
lv_indev_t *s_keypad = nullptr;

bool pointer_queue_empty()
{
    return s_pointer_head == s_pointer_tail;
}

bool key_queue_empty()
{
    return s_key_head == s_key_tail;
}

void focus_at(int32_t x, int32_t y)
{
    if (s_display == nullptr || s_group == nullptr) {
        return;
    }
    lv_point_t point = {x, y};
    lv_obj_t *hit = lv_indev_search_obj(lv_display_get_screen_active(s_display), &point);
    while (hit != nullptr && lv_obj_get_group(hit) == nullptr) {
        hit = lv_obj_get_parent(hit);
    }
    if (hit != nullptr) {
        lv_group_focus_obj(hit);
    }
}

void pointer_read_cb(lv_indev_t *, lv_indev_data_t *data)
{
    if (!pointer_queue_empty()) {
        const PointerEvent &event = s_pointer_events[s_pointer_head];
        s_pointer_head = (s_pointer_head + 1) % INPUT_QUEUE_SIZE;
        s_pointer_x = event.x;
        s_pointer_y = event.y;
        if (event.pressed && !s_pointer_down) {
            focus_at(event.x, event.y);
        }
        s_pointer_down = event.pressed;
        data->point.x = event.x;
        data->point.y = event.y;
        data->state = event.pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
        data->continue_reading = !pointer_queue_empty();
        return;
    }
    data->point.x = s_pointer_x;
    data->point.y = s_pointer_y;
    data->state = s_pointer_down ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

void key_read_cb(lv_indev_t *, lv_indev_data_t *data)
{
    if (!key_queue_empty()) {
        const KeyEvent &event = s_key_events[s_key_head];
        s_key_head = (s_key_head + 1) % INPUT_QUEUE_SIZE;
        data->key = event.key;
        data->state = event.pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
        data->continue_reading = !key_queue_empty();
        return;
    }
    data->key = 0;
    data->state = LV_INDEV_STATE_RELEASED;
}

void input_reset()
{
    s_pointer_head = s_pointer_tail;
    s_key_head = s_key_tail;
    s_pointer_down = false;
    s_pointer_x = 0;
    s_pointer_y = 0;
}

} // namespace

static void wasm_input_ensure(void)
{
    if (s_display == nullptr) {
        return;
    }
    if (s_group == nullptr) {
        s_group = lv_group_create();
        if (s_group != nullptr) {
            lv_group_set_default(s_group);
        }
    }
    if (s_group == nullptr) {
        return;
    }
    if (s_pointer == nullptr) {
        s_pointer = lv_indev_create();
        if (s_pointer != nullptr) {
            lv_indev_set_type(s_pointer, LV_INDEV_TYPE_POINTER);
            lv_indev_set_read_cb(s_pointer, pointer_read_cb);
        }
    }
    if (s_keypad == nullptr) {
        s_keypad = lv_indev_create();
        if (s_keypad != nullptr) {
            lv_indev_set_type(s_keypad, LV_INDEV_TYPE_KEYPAD);
            lv_indev_set_read_cb(s_keypad, key_read_cb);
        }
    }
    if (s_pointer != nullptr) {
        lv_indev_set_display(s_pointer, s_display);
        lv_indev_set_group(s_pointer, s_group);
    }
    if (s_keypad != nullptr) {
        lv_indev_set_display(s_keypad, s_display);
        lv_indev_set_group(s_keypad, s_group);
    }
}

#if BROOKESIA_WASM_RUNTIME
static uint32_t tick_ms()
{
    static const auto start = std::chrono::steady_clock::now();
    return static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - start
        ).count()
    );
}
#endif

static void wasm_flush_cb(lv_display_t *display, const lv_area_t *area, uint8_t *px_map)
{
    if (s_frame == nullptr) {
        lv_display_flush_ready(display);
        return;
    }
    /* LV_COLOR_DEPTH=16: px_map is already RGB565, one row of `area` at a
     * time with stride = width of the dirty area (FULL render mode keeps it
     * equal to the full frame). */
    const int32_t width = area->x2 - area->x1 + 1;
    const int32_t height = area->y2 - area->y1 + 1;
    for (int32_t y = 0; y < height; ++y) {
        const uint8_t *src = px_map + y * width * 2;
        uint8_t *dst = (uint8_t *)(s_frame + (area->y1 + y) * s_width) + area->x1 * 2;
        std::memcpy(dst, src, (size_t)width * 2);
    }
    lv_display_flush_ready(display);
}

static constexpr uint32_t kWasmMaxDimension = 4096;
static constexpr uint64_t kWasmMaxPixels = 4096ULL * 2160ULL;

static bool wasm_validate_display_size(
    uint32_t width, uint32_t height, size_t &frame_bytes, size_t &lvgl_bytes
)
{
    if (width == 0 || height == 0 || width > kWasmMaxDimension || height > kWasmMaxDimension) {
        return false;
    }
    const uint64_t pixels = static_cast<uint64_t>(width) * static_cast<uint64_t>(height);
    if (pixels == 0 || pixels > kWasmMaxPixels) {
        return false;
    }
    const uint64_t fbytes = pixels * sizeof(uint16_t);
    const uint64_t lbytes = pixels * sizeof(lv_color_t);
    if (fbytes > std::numeric_limits<size_t>::max() ||
            lbytes > std::numeric_limits<size_t>::max() ||
            lbytes > std::numeric_limits<uint32_t>::max()) {
        return false;
    }
    frame_bytes = static_cast<size_t>(fbytes);
    lvgl_bytes = static_cast<size_t>(lbytes);
    return true;
}

static bool wasm_display_ensure(uint32_t width, uint32_t height)
{
    static bool lvgl_ready = false;
    size_t frame_bytes = 0;
    size_t lvgl_bytes = 0;
    if (!wasm_validate_display_size(width, height, frame_bytes, lvgl_bytes)) {
        return false;
    }
    if (s_display != nullptr && s_width == width && s_height == height) {
        wasm_input_ensure();
        return true;
    }
    if (!lvgl_ready) {
        lv_init();
#if BROOKESIA_WASM_RUNTIME
        lv_tick_set_cb(tick_ms);
#endif
        lvgl_ready = true;
    }
    uint16_t *new_frame = static_cast<uint16_t *>(std::malloc(frame_bytes));
    lv_color_t *new_lvgl_buffer = static_cast<lv_color_t *>(std::malloc(lvgl_bytes));
    if (new_frame == nullptr || new_lvgl_buffer == nullptr) {
        std::free(new_frame);
        std::free(new_lvgl_buffer);
        return false;
    }
    std::memset(new_frame, 0, frame_bytes);

    lv_display_t *new_display = lv_display_create((int32_t)width, (int32_t)height);
    if (new_display == nullptr) {
        std::free(new_frame);
        std::free(new_lvgl_buffer);
        return false;
    }
    lv_display_set_color_format(new_display, LV_COLOR_FORMAT_RGB565);
    lv_display_set_buffers(
        new_display, new_lvgl_buffer, nullptr, static_cast<uint32_t>(lvgl_bytes),
        LV_DISPLAY_RENDER_MODE_FULL
    );
    lv_display_set_flush_cb(new_display, wasm_flush_cb);
    lv_display_set_default(new_display);

    lv_display_t *old_display = s_display;
    uint16_t *old_frame = s_frame;
    lv_color_t *old_lvgl_buffer = s_lvgl_buffer;

    s_display = new_display;
    s_frame = new_frame;
    s_lvgl_buffer = new_lvgl_buffer;
    s_width = width;
    s_height = height;
    /* Re-attach input devices to new_display before deleting old_display so
     * LVGL does not destroy s_pointer/s_keypad along with old_display. */
    wasm_input_ensure();

    if (old_display != nullptr) {
        lv_display_delete(old_display);
    }
    std::free(old_frame);
    std::free(old_lvgl_buffer);
    return true;
}

uint32_t jsonui_wasm_abi_version(void)
{
    return JSONUI_WASM_ABI_VERSION;
}

uint32_t jsonui_wasm_init(void)
{
    return wasm_display_ensure(BROOKESIA_WASM_WIDTH, BROOKESIA_WASM_HEIGHT) ? 1u : 0u;
}

#if BROOKESIA_WASM_RUNTIME
static bool wasm_i18n_sync_on_frame(void);
#endif

/* Render one refresh cycle and return 1 when the framebuffer changed. */
uint32_t jsonui_wasm_frame(void)
{
    static uint32_t last_crc = 0;
    if (s_display == nullptr || s_frame == nullptr) {
        return 0u;
    }
    lv_timer_handler();
#if BROOKESIA_WASM_RUNTIME
    if (wasm_i18n_sync_on_frame()) {
        lv_refr_now(s_display);
    }
#endif
    uint32_t crc = 0;
    const uint16_t *pixels = s_frame;
    const size_t count = (size_t)s_width * s_height;
    for (size_t i = 0; i < count; i += 97) {
        crc = crc * 31 + pixels[i];
    }
    const uint32_t changed = crc != last_crc ? 1u : 0u;
    last_crc = crc;
    return changed;
}

const uint8_t *jsonui_wasm_buffer(void)
{
    return (const uint8_t *)s_frame;
}

uint32_t jsonui_wasm_width(void)
{
    return s_width;
}

uint32_t jsonui_wasm_height(void)
{
    return s_height;
}

/* Pointer/touch event. `pressed` is 1 while the primary button/finger is
 * down and 0 on release/move without a button. Coordinates are in runtime
 * pixels; the JS shell maps CSS pixels to this space. */
void jsonui_wasm_input_pointer(uint32_t x, uint32_t y, uint32_t pressed)
{
    if (s_display == nullptr) {
        return;
    }
    int32_t px = static_cast<int32_t>(x);
    int32_t py = static_cast<int32_t>(y);
    if (px < 0) {
        px = 0;
    } else if (static_cast<uint32_t>(px) >= s_width) {
        px = static_cast<int32_t>(s_width) - 1;
    }
    if (py < 0) {
        py = 0;
    } else if (static_cast<uint32_t>(py) >= s_height) {
        py = static_cast<int32_t>(s_height) - 1;
    }

    const size_t next = (s_pointer_tail + 1) % INPUT_QUEUE_SIZE;
    if (next == s_pointer_head) {
        s_pointer_head = (s_pointer_head + 1) % INPUT_QUEUE_SIZE;
    }
    s_pointer_events[s_pointer_tail] = {px, py, pressed != 0};
    s_pointer_tail = next;
}

/* Key event for the keypad indev. Printable keys use their Unicode code
 * point; navigation/control keys use LV_KEY_* values. */
void jsonui_wasm_input_key(uint32_t key, uint32_t pressed)
{
    if (s_display == nullptr) {
        return;
    }
    const size_t next = (s_key_tail + 1) % INPUT_QUEUE_SIZE;
    if (next == s_key_head) {
        s_key_head = (s_key_head + 1) % INPUT_QUEUE_SIZE;
    }
    s_key_events[s_key_tail] = {key, pressed != 0};
    s_key_tail = next;
}

/* Wheel/trackpad scroll. The target is the nearest scrollable ancestor of
 * the widget under the last pointer position. */
void jsonui_wasm_input_scroll(int32_t dx, int32_t dy)
{
    if (s_display == nullptr || (dx == 0 && dy == 0)) {
        return;
    }
    lv_point_t point = {s_pointer_x, s_pointer_y};
    lv_obj_t *target = lv_indev_search_obj(lv_display_get_screen_active(s_display), &point);
    while (target != nullptr && !lv_obj_has_flag(target, LV_OBJ_FLAG_SCROLLABLE)) {
        target = lv_obj_get_parent(target);
    }
    if (target != nullptr) {
        lv_obj_scroll_by(target, dx, dy, LV_ANIM_OFF);
    }
}

/* Drop queued events and release the pointer. Called before replacing the
 * runtime document so a pressed state cannot leak across a reload. */
void jsonui_wasm_input_reset(void)
{
    input_reset();
}

#if BROOKESIA_WASM_RUNTIME

/* ------------------------------------------------------------------ */
/* Native runtime pipeline (mode A semantics behind the wasm bridge)   */
/* ------------------------------------------------------------------ */

namespace {

std::unique_ptr<esp_brookesia::gui::Runtime> g_runtime;
esp_brookesia::gui::Environment g_env;
std::vector<std::string> g_font_sets;
std::vector<std::pair<std::string, std::string>> g_themes;
std::string g_last_error;

/* Live binding preview state. The document text is kept so subject keys can be
 * resolved to their absolute view paths without exposing the parser's internal
 * tree. Reset on every load (successful or not). */
std::string g_screen_id;
esp_brookesia::gui::DocumentId g_document_id;
/* Screen flow ids declared by the mounted document, in document order. Used to
 * start the flows on load (the device app manager does the same) and to report
 * the active flow screen through the ABI. */
std::vector<std::string> g_flow_ids;

/* Start every flow the document declares, exactly as the device app manager
 * does at prepare time. A flow mounts its initial screen with the same Replace
 * target as the explicit mount below, mirroring the AOT facade behaviour. A
 * flow that fails to start surfaces through g_last_error; the document itself
 * still loads so the editor can show the error instead of a blank screen. */
void start_declared_flows(esp_brookesia::gui::Runtime &runtime, esp_brookesia::gui::DocumentId document_id,
                          esp_brookesia::gui::MountTarget target)
{
    for (const auto &flow_id : g_flow_ids) {
        auto result = runtime.start_screen_flow(document_id, flow_id, target);
        if (!result) {
            g_last_error = "screen flow '" + flow_id + "' failed to start: " + result.error();
        }
    }
}

/* Shared load/start/mount pipeline for both file-backed and in-memory loads so
 * split-file screenFlow assets (e.g. "flows/main.json") are started identically
 * from the parsed document's resolved flow list. */
uint32_t mount_parsed_document(
    const std::string &root_path,
    const esp_brookesia::gui::Document &parsed,
    const char *screen_id)
{
    auto document_id = g_runtime->load(root_path, parsed, g_env);
    if (!document_id) {
        g_last_error = document_id.error();
        g_runtime.reset();
        return 0;
    }

    g_flow_ids.clear();
    for (const auto &flow : parsed.screen_flows) {
        g_flow_ids.push_back(flow.id);
    }
    esp_brookesia::gui::MountTarget flow_target;
    flow_target.layer = esp_brookesia::gui::GuiLayer::Default;
    flow_target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    start_declared_flows(*g_runtime, *document_id, flow_target);

    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
    auto mounted = g_runtime->mount_screen(*document_id, std::string("/") + screen_id, target);
    if (!mounted) {
        g_last_error = mounted.error();
        g_flow_ids.clear();
        g_runtime.reset();
        return 0;
    }

    g_screen_id = screen_id;
    g_document_id = *document_id;
    for (int i = 0; i < 8; ++i) {
        g_runtime->process_backend();
        lv_timer_handler();
    }
    return 1;
}

/* Runtime i18n state. The original document strings are the keys, exactly as
 * the generated AOT table's ids are; a document reload resets both the table
 * and the view bindings (the old LVGL objects are destroyed with the mount). */
enum class I18nTarget { Label, Checkbox, Textarea, Placeholder };

struct I18nBinding {
    lv_obj_t *obj = nullptr;
    I18nTarget target = I18nTarget::Label;
    std::string key;
};

struct I18nObjectBindings {
    uint8_t target_mask = 0;
    std::vector<I18nBinding> entries;
};

struct I18nTable {
    bool active = false;
    std::string default_language;
    std::string current_language;
    std::vector<std::string> languages;
    std::unordered_map<std::string, std::map<std::string, std::string>> texts;
};

I18nTable g_i18n;
std::unordered_map<lv_obj_t *, I18nObjectBindings> g_i18n_bindings;
size_t g_i18n_binding_count = 0;
std::unordered_set<lv_obj_t *> g_i18n_pending_roots;
bool g_i18n_dirty_all = false;
bool g_i18n_frame_needs_refr = false;
bool g_i18n_syncing = false;

bool register_pending_fonts()
{
    for (const auto &font_set : g_font_sets) {
        auto result = g_runtime->register_font_file(font_set);
        if (!result) {
            g_last_error = "font set '" + font_set + "': " + result.error();
            return false;
        }
    }
    return true;
}

bool register_pending_themes()
{
    for (const auto &[path, id] : g_themes) {
        auto loaded = g_runtime->load_theme_file(path);
        if (!loaded) {
            g_last_error = "theme '" + path + "': " + loaded.error();
            return false;
        }
        auto activated = g_runtime->set_theme(id, false);
        if (!activated) {
            g_last_error = "theme '" + id + "': " + activated.error();
            return false;
        }
        g_env.theme_id = id;
    }
    return true;
}

bool parse_strict_int(const std::string &text, int &out)
{
    if (text.empty() || std::isspace(static_cast<unsigned char>(text.front()))) {
        return false;
    }
    char *end = nullptr;
    errno = 0;
    const long parsed = std::strtol(text.c_str(), &end, 10);
    if (errno == ERANGE || end != text.c_str() + text.size()) {
        return false;
    }
    if (parsed < INT_MIN || parsed > INT_MAX) {
        return false;
    }
    out = static_cast<int>(parsed);
    return true;
}

bool parse_strict_float(const std::string &text, float &out)
{
    if (text.empty() || std::isspace(static_cast<unsigned char>(text.front()))) {
        return false;
    }
    char *end = nullptr;
    errno = 0;
    const float parsed = std::strtof(text.c_str(), &end);
    if (errno == ERANGE || end != text.c_str() + text.size() || !std::isfinite(parsed)) {
        return false;
    }
    out = parsed;
    return true;
}

esp_brookesia::gui::Environment parse_environment(const std::string &spec)
{
    esp_brookesia::gui::Environment env;
    size_t start = 0;
    while (start <= spec.size()) {
        const auto end = spec.find(',', start);
        const std::string entry =
            spec.substr(start, end == std::string::npos ? std::string::npos : end - start);
        const auto eq = entry.find('=');
        if (eq != std::string::npos) {
            const std::string key = entry.substr(0, eq);
            const std::string value = entry.substr(eq + 1);
            int parsed_int = 0;
            float parsed_float = 0.0F;
            if (key == "width") {
                if (parse_strict_int(value, parsed_int) && parsed_int > 0) {
                    env.width_px = parsed_int;
                }
            } else if (key == "height") {
                if (parse_strict_int(value, parsed_int) && parsed_int > 0) {
                    env.height_px = parsed_int;
                }
            } else if (key == "density") {
                if (parse_strict_float(value, parsed_float) && parsed_float > 0.0F) {
                    env.density = parsed_float;
                }
            } else if (key == "font_scale") {
                if (parse_strict_float(value, parsed_float) && parsed_float > 0.0F) {
                    env.font_scale = parsed_float;
                }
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
    const char *name = lv_obj_get_name(obj);
    result["id"] = name != nullptr ? name : "";
    result["type"] = class_name(obj);
    result["x"] = lv_obj_get_x(obj);
    result["y"] = lv_obj_get_y(obj);
    result["w"] = lv_obj_get_width(obj);
    result["h"] = lv_obj_get_height(obj);
    result["text"] = object_text(obj);
    result["bg_color"] = static_cast<uint64_t>(
        lv_color_to_u32(lv_obj_get_style_bg_color(obj, LV_PART_MAIN)) & 0xFFFFFFU);
    result["bg_opa"] = static_cast<int>(lv_obj_get_style_bg_opa(obj, LV_PART_MAIN));
    result["radius"] = lv_obj_get_style_radius(obj, LV_PART_MAIN);
    result["border_width"] = lv_obj_get_style_border_width(obj, LV_PART_MAIN);
    result["text_color"] = static_cast<uint64_t>(
        lv_color_to_u32(lv_obj_get_style_text_color(obj, LV_PART_MAIN)) & 0xFFFFFFU);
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

/* Live binding subjects. The kernel forwards the bindings the upstream C++
 * runtime reports for the expanded view tree (template refs already expanded by
 * the parser) instead of re-parsing the document itself, so subject paths can
 * address templateRef instance nodes directly. */
struct BindingSubject {
    std::string key;
    std::vector<std::string> paths;
    std::vector<std::string> fields;
};

std::vector<BindingSubject> collect_binding_subjects()
{
    std::vector<BindingSubject> subjects;
    if (!g_runtime || !g_document_id.is_valid()) {
        return subjects;
    }
    const auto declarations = g_runtime->list_bindings(g_document_id);
    for (const auto &declaration : declarations) {
        auto it = std::find_if(subjects.begin(), subjects.end(),
            [&declaration](const BindingSubject &item) { return item.key == declaration.key; });
        if (it == subjects.end()) {
            subjects.push_back(BindingSubject{declaration.key, {}, {}});
            it = std::prev(subjects.end());
        }
        if (std::find(it->paths.begin(), it->paths.end(), declaration.absolute_path) == it->paths.end()) {
            it->paths.push_back(declaration.absolute_path);
        }
        if (std::find(it->fields.begin(), it->fields.end(), declaration.field) == it->fields.end()) {
            it->fields.push_back(declaration.field);
        }
    }
    std::sort(subjects.begin(), subjects.end(),
        [](const BindingSubject &left, const BindingSubject &right) {
            return left.key < right.key;
        });
    return subjects;
}

/* Runtime i18n, matching the generated AOT pair jsonui_i18n_bind/refresh:
 * resolve() maps the original text to the active language (falling back to the
 * table default and finally to the key itself), while refresh() re-applies the
 * resolved value to every bound LVGL view without touching the document. */
std::string i18n_resolve(const std::string &key)
{
    const auto entry = g_i18n.texts.find(key);
    if (entry == g_i18n.texts.end()) {
        return key;
    }
    for (const std::string *language : {&g_i18n.current_language, &g_i18n.default_language}) {
        if (language->empty()) {
            continue;
        }
        const auto translated = entry->second.find(*language);
        if (translated != entry->second.end()) {
            return translated->second;
        }
    }
    return key;
}

void i18n_apply(const I18nBinding &binding)
{
    lv_obj_t *obj = binding.obj;
    if (obj == nullptr) {
        return;
    }
    const std::string text = i18n_resolve(binding.key);
    switch (binding.target) {
    case I18nTarget::Label:
        if (lv_obj_check_type(obj, &lv_label_class)) {
            lv_label_set_text(obj, text.c_str());
        }
        break;
    case I18nTarget::Checkbox:
        if (lv_obj_check_type(obj, &lv_checkbox_class)) {
            lv_checkbox_set_text(obj, text.c_str());
        }
        break;
    case I18nTarget::Textarea:
        if (lv_obj_check_type(obj, &lv_textarea_class)) {
            lv_textarea_set_text(obj, text.c_str());
        }
        break;
    case I18nTarget::Placeholder:
        if (lv_obj_check_type(obj, &lv_textarea_class)) {
            lv_textarea_set_placeholder_text(obj, text.c_str());
        }
        break;
    }
}

uint8_t i18n_target_bit(I18nTarget target)
{
    return static_cast<uint8_t>(1u << static_cast<uint8_t>(target));
}

void i18n_obj_delete_cb(lv_event_t *event)
{
    lv_obj_t *target = lv_event_get_target_obj(event);
    if (target == nullptr) {
        return;
    }
    g_i18n_pending_roots.erase(target);
    auto it = g_i18n_bindings.find(target);
    if (it != g_i18n_bindings.end()) {
        g_i18n_binding_count -= it->second.entries.size();
        g_i18n_bindings.erase(it);
    }
}

size_t i18n_bind_views(lv_obj_t *obj, bool apply_new)
{
    if (obj == nullptr) {
        return 0;
    }
    size_t bound = 0;
    auto it = g_i18n_bindings.find(obj);
    uint8_t mask = it != g_i18n_bindings.end() ? it->second.target_mask : 0u;
    auto bind = [obj, apply_new, &bound, &it, &mask](I18nTarget target, const char *raw) {
        const uint8_t bit = i18n_target_bit(target);
        if ((mask & bit) != 0u) {
            return;
        }
        if (raw == nullptr || raw[0] == '\0') {
            return;
        }
        const std::string key(raw);
        if (g_i18n.texts.find(key) == g_i18n.texts.end()) {
            return;
        }
        if (it == g_i18n_bindings.end()) {
            if (g_i18n_pending_roots.find(obj) == g_i18n_pending_roots.end()) {
                lv_obj_add_event_cb(obj, i18n_obj_delete_cb, LV_EVENT_DELETE, nullptr);
            }
            it = g_i18n_bindings.emplace(obj, I18nObjectBindings{}).first;
        }
        const I18nBinding binding{obj, target, key};
        it->second.target_mask |= bit;
        mask = it->second.target_mask;
        it->second.entries.push_back(binding);
        ++g_i18n_binding_count;
        if (apply_new) {
            i18n_apply(binding);
        }
        ++bound;
    };
    if (lv_obj_check_type(obj, &lv_label_class)) {
        bind(I18nTarget::Label, lv_label_get_text(obj));
    } else if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        bind(I18nTarget::Checkbox, lv_checkbox_get_text(obj));
    } else if (lv_obj_check_type(obj, &lv_textarea_class)) {
        bind(I18nTarget::Textarea, lv_textarea_get_text(obj));
        bind(I18nTarget::Placeholder, lv_textarea_get_placeholder_text(obj));
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        bound += i18n_bind_views(lv_obj_get_child(obj, index), apply_new);
    }
    return bound;
}

size_t i18n_flush_pending(bool apply_new)
{
    if (!g_i18n.active || g_i18n_syncing) {
        return 0;
    }
    if (!g_i18n_dirty_all && g_i18n_pending_roots.empty()) {
        return 0;
    }
    lv_display_t *display = s_display != nullptr ? s_display : lv_display_get_default();
    if (display == nullptr) {
        return 0;
    }
    g_i18n_syncing = true;
    size_t bound = 0;
    std::vector<lv_obj_t *> pending(g_i18n_pending_roots.begin(), g_i18n_pending_roots.end());
    g_i18n_pending_roots.clear();
    for (lv_obj_t *root : pending) {
        if (root != nullptr && g_i18n_bindings.find(root) == g_i18n_bindings.end()) {
            lv_obj_remove_event_cb(root, i18n_obj_delete_cb);
        }
    }
    if (g_i18n_dirty_all) {
        g_i18n_dirty_all = false;
        lv_obj_t *const layers[3] = {
            lv_display_get_screen_active(display),
            lv_display_get_layer_top(display),
            lv_display_get_layer_sys(display),
        };
        for (lv_obj_t *layer : layers) {
            if (layer != nullptr) {
                bound += i18n_bind_views(layer, apply_new);
            }
        }
    } else {
        for (lv_obj_t *root : pending) {
            bound += i18n_bind_views(root, apply_new);
        }
    }
    g_i18n_syncing = false;
    return bound;
}

void i18n_layer_child_created_cb(lv_event_t *event)
{
    if (!g_i18n.active || g_i18n_syncing) {
        return;
    }
    lv_obj_t *child = static_cast<lv_obj_t *>(lv_event_get_param(event));
    if (child != nullptr) {
        if (g_i18n_pending_roots.find(child) == g_i18n_pending_roots.end()) {
            if (g_i18n_bindings.find(child) == g_i18n_bindings.end()) {
                lv_obj_add_event_cb(child, i18n_obj_delete_cb, LV_EVENT_DELETE, nullptr);
            }
            g_i18n_pending_roots.insert(child);
        }
        return;
    }
    /* lv_obj_set_parent(screen, layer) fires LV_EVENT_CHILD_CREATED with NULL
     * param after appending the mounted screen as the layer's newest child. */
    lv_obj_t *layer = lv_event_get_target_obj(event);
    if (layer != nullptr && lv_obj_get_child_count(layer) > 0) {
        lv_obj_t *mounted = lv_obj_get_child(layer, lv_obj_get_child_count(layer) - 1);
        g_i18n_syncing = true;
        const size_t bound = i18n_bind_views(mounted, true);
        g_i18n_syncing = false;
        if (bound > 0) {
            g_i18n_frame_needs_refr = true;
        }
    } else {
        g_i18n_dirty_all = true;
    }
}

void i18n_detach_layer_hooks()
{
    lv_display_t *display = s_display != nullptr ? s_display : lv_display_get_default();
    if (display == nullptr) {
        return;
    }
    lv_obj_t *const layers[3] = {
        lv_display_get_screen_active(display),
        lv_display_get_layer_top(display),
        lv_display_get_layer_sys(display),
    };
    for (lv_obj_t *layer : layers) {
        if (layer != nullptr) {
            lv_obj_remove_event_cb(layer, i18n_layer_child_created_cb);
        }
    }
}

void i18n_attach_layer_hooks()
{
    lv_display_t *display = s_display != nullptr ? s_display : lv_display_get_default();
    if (display == nullptr) {
        return;
    }
    lv_obj_t *const layers[3] = {
        lv_display_get_screen_active(display),
        lv_display_get_layer_top(display),
        lv_display_get_layer_sys(display),
    };
    for (lv_obj_t *layer : layers) {
        if (layer != nullptr) {
            lv_obj_remove_event_cb(layer, i18n_layer_child_created_cb);
            lv_obj_add_event_cb(layer, i18n_layer_child_created_cb, LV_EVENT_CHILD_CREATED, nullptr);
        }
    }
}

void i18n_reset()
{
    i18n_detach_layer_hooks();
    for (const auto &[obj, _] : g_i18n_bindings) {
        if (obj != nullptr) {
            lv_obj_remove_event_cb(obj, i18n_obj_delete_cb);
        }
    }
    for (lv_obj_t *obj : g_i18n_pending_roots) {
        if (obj != nullptr && g_i18n_bindings.find(obj) == g_i18n_bindings.end()) {
            lv_obj_remove_event_cb(obj, i18n_obj_delete_cb);
        }
    }
    g_i18n_bindings.clear();
    g_i18n_binding_count = 0;
    g_i18n_pending_roots.clear();
    g_i18n_dirty_all = false;
    g_i18n_frame_needs_refr = false;
    g_i18n = {};
    g_i18n_syncing = false;
}

uint32_t i18n_refresh()
{
    if (!g_i18n.active || !g_runtime) {
        return 0;
    }
    i18n_flush_pending(false);
    for (const auto &[obj, bucket] : g_i18n_bindings) {
        (void)obj;
        for (const auto &binding : bucket.entries) {
            i18n_apply(binding);
        }
    }
    for (int i = 0; i < 8; ++i) {
        g_runtime->process_backend();
        lv_timer_handler();
    }
    if (i18n_flush_pending(true) > 0) {
        lv_timer_handler();
    }
    g_i18n_frame_needs_refr = false;
    return static_cast<uint32_t>(g_i18n_binding_count);
}

} // namespace

static bool wasm_i18n_sync_on_frame(void)
{
    if (!g_i18n.active) {
        return false;
    }
    bool needs_refr = g_i18n_frame_needs_refr;
    g_i18n_frame_needs_refr = false;
    if (g_i18n_dirty_all || !g_i18n_pending_roots.empty()) {
        if (i18n_flush_pending(true) > 0) {
            needs_refr = true;
        }
    }
    return needs_refr;
}

/* Queue a fontSet path (JSON listing file fonts) for registration before the
 * next document load. The path must already exist in MEMFS. */
uint32_t jsonui_wasm_runtime_register_font(const char *font_set_path)
{
    if (font_set_path == nullptr || font_set_path[0] == '\0') {
        g_last_error = "font set path is empty";
        return 0;
    }
    for (const auto &existing : g_font_sets) {
        if (existing == font_set_path) {
            return 1;
        }
    }
    g_font_sets.emplace_back(font_set_path);
    return 1;
}

uint32_t jsonui_wasm_runtime_register_theme(const char *theme_path, const char *theme_id)
{
    if (theme_path == nullptr || theme_path[0] == '\0' ||
            theme_id == nullptr || theme_id[0] == '\0') {
        g_last_error = "theme path/id is empty";
        return 0;
    }
    for (const auto &existing : g_themes) {
        if (existing.first == theme_path && existing.second == theme_id) {
            return 1;
        }
    }
    g_themes.emplace_back(theme_path, theme_id);
    return 1;
}

/* Last runtime/parse/font error, or NULL when the last load succeeded. */
const char *jsonui_wasm_last_error(void)
{
    return g_last_error.empty() ? nullptr : g_last_error.c_str();
}

/* Load a file-backed document from MEMFS and mount one screen. The display
 * is re-created to follow the environment resolution so dumps match the
 * desktop golden baselines. Returns 1 on success. */
uint32_t jsonui_wasm_runtime_load(const char *doc_path, const char *screen_id, const char *env_spec)
{
    g_last_error.clear();
    g_screen_id.clear();
    g_document_id = {};
    g_flow_ids.clear();
    i18n_reset();
    if (doc_path == nullptr || screen_id == nullptr) {
        g_last_error = "document path or screen id is null";
        return 0;
    }
    /* Tear the previous runtime down first so its screens leave the display
     * and the new mount replaces cleanly (hot-reload path). */
    input_reset();
    g_runtime.reset();
    const auto next_env = parse_environment(env_spec != nullptr ? env_spec : "");
    const uint32_t target_w =
        next_env.width_px > 0 ? static_cast<uint32_t>(next_env.width_px) : BROOKESIA_WASM_WIDTH;
    const uint32_t target_h =
        next_env.height_px > 0 ? static_cast<uint32_t>(next_env.height_px) : BROOKESIA_WASM_HEIGHT;
    if (!wasm_display_ensure(target_w, target_h)) {
        g_last_error = "unsupported display dimensions " + std::to_string(target_w) + "x" +
                       std::to_string(target_h) + " (framebuffer limit exceeded or allocation failed)";
        return 0;
    }
    g_env = next_env;

    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    g_runtime = std::make_unique<esp_brookesia::gui::Runtime>(std::move(backend));
    if (!register_pending_fonts() || !register_pending_themes()) {
        g_runtime.reset();
        return 0;
    }

    auto parsed = esp_brookesia::gui::parse_document_file(doc_path, g_env);
    if (!parsed) {
        g_last_error = parsed.error();
        g_runtime.reset();
        return 0;
    }

    return mount_parsed_document(doc_path, *parsed, screen_id);
}

/* Load a document from an in-memory JSON string (hot-reload path; avoids the
 * MEMFS write-back latency under pthread builds). `base_dir` is used for
 * relative asset resolution. Returns 1 on success. */
uint32_t jsonui_wasm_runtime_load_json(
    const char *json_text, const char *screen_id, const char *base_dir, const char *env_spec
)
{
    g_last_error.clear();
    g_screen_id.clear();
    g_document_id = {};
    g_flow_ids.clear();
    i18n_reset();
    if (json_text == nullptr || screen_id == nullptr) {
        g_last_error = "document JSON or screen id is null";
        return 0;
    }
    /* Tear the previous runtime down first so its screens leave the display
     * and the new mount replaces cleanly (hot-reload path). */
    input_reset();
    g_runtime.reset();
    const auto next_env = parse_environment(env_spec != nullptr ? env_spec : "");
    const uint32_t target_w =
        next_env.width_px > 0 ? static_cast<uint32_t>(next_env.width_px) : BROOKESIA_WASM_WIDTH;
    const uint32_t target_h =
        next_env.height_px > 0 ? static_cast<uint32_t>(next_env.height_px) : BROOKESIA_WASM_HEIGHT;
    if (!wasm_display_ensure(target_w, target_h)) {
        g_last_error = "unsupported display dimensions " + std::to_string(target_w) + "x" +
                       std::to_string(target_h) + " (framebuffer limit exceeded or allocation failed)";
        return 0;
    }
    g_env = next_env;

    const std::string base = base_dir != nullptr && base_dir[0] != '\0' ? base_dir : "/virtual";
    auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
    g_runtime = std::make_unique<esp_brookesia::gui::Runtime>(std::move(backend));
    if (!register_pending_fonts() || !register_pending_themes()) {
        g_runtime.reset();
        return 0;
    }

    auto parsed = esp_brookesia::gui::parse_document(std::string_view(json_text), base, g_env);
    if (!parsed) {
        g_last_error = parsed.error();
        g_runtime.reset();
        return 0;
    }

    return mount_parsed_document(base + "/root.json", *parsed, screen_id);
}

/* Serialize the mounted screen's object tree (golden dump format). Returns a
 * malloc'd JSON string the caller must free(), or NULL. */
char *jsonui_wasm_runtime_dump(void)
{
    if (!g_runtime) {
        return nullptr;
    }
    if (g_i18n.active && i18n_flush_pending(true) > 0) {
        for (int i = 0; i < 4; ++i) {
            g_runtime->process_backend();
            lv_timer_handler();
        }
    }
    lv_obj_t *active = lv_display_get_screen_active(nullptr);
    if (active == nullptr || lv_obj_get_child_count(active) == 0) {
        return nullptr;
    }
    const boost::json::object tree =
        dump_object(lv_obj_get_child(active, lv_obj_get_child_count(active) - 1));
    const std::string text = boost::json::serialize(tree);
    char *out = static_cast<char *>(std::malloc(text.size() + 1));
    if (out != nullptr) {
        std::memcpy(out, text.c_str(), text.size() + 1);
    }
    return out;
}

/* Currently active screen of the first running screen flow declared by the
 * document, e.g. "list_detail"; "" when the document declares no flow (or it
 * has not been started), NULL when nothing is mounted. Read-only view of the
 * kernel's flow state, used by the replay gate instead of any client-side
 * screen switching. */
char *jsonui_wasm_runtime_active_screen(void)
{
    g_last_error.clear();
    if (!g_runtime || !g_document_id.is_valid()) {
        g_last_error = "no document mounted";
        return nullptr;
    }
    std::string screen;
    for (const auto &flow_id : g_flow_ids) {
        auto state = g_runtime->get_screen_flow_state(g_document_id, flow_id);
        if (state && !state->empty()) {
            screen = *state;
            break;
        }
    }
    char *out = static_cast<char *>(std::malloc(screen.size() + 1));
    if (out != nullptr) {
        std::memcpy(out, screen.c_str(), screen.size() + 1);
    }
    return out;
}

/* Live data-binding preview: report the subject keys declared by the mounted
 * document, then let the editor push new values through the runtime's own
 * binding store (the same path AOT subjects use). */
char *jsonui_wasm_runtime_binding_subjects(void)
{
    g_last_error.clear();
    if (!g_runtime || !g_document_id.is_valid()) {
        return nullptr;
    }
    const auto subjects = collect_binding_subjects();
    boost::json::array list;
    for (const auto &subject : subjects) {
        boost::json::object entry;
        entry["key"] = subject.key.c_str();
        boost::json::array paths;
        for (const auto &path : subject.paths) {
            paths.push_back(boost::json::value(path.c_str()));
        }
        boost::json::array fields;
        for (const auto &field : subject.fields) {
            fields.push_back(boost::json::value(field.c_str()));
        }
        entry["paths"] = std::move(paths);
        entry["fields"] = std::move(fields);
        list.push_back(std::move(entry));
    }
    boost::json::object root;
    root["schema"] = "jsonui-binding-subjects/1";
    root["screen"] = g_screen_id.c_str();
    root["subjects"] = std::move(list);
    const std::string text = boost::json::serialize(root);
    char *out = static_cast<char *>(std::malloc(text.size() + 1));
    if (out != nullptr) {
        std::memcpy(out, text.c_str(), text.size() + 1);
    }
    return out;
}

uint32_t jsonui_wasm_runtime_set_binding(const char *key, const char *value)
{
    g_last_error.clear();
    if (!g_runtime || !g_document_id.is_valid() || key == nullptr || value == nullptr) {
        return 0;
    }
    const std::string subject(key);
    const auto subjects = collect_binding_subjects();
    const auto found = std::find_if(subjects.begin(), subjects.end(),
        [&subject](const BindingSubject &item) { return item.key == subject; });
    if (found == subjects.end()) {
        return 0;
    }
    std::vector<esp_brookesia::gui::BindingValueUpdate> updates;
    updates.reserve(found->paths.size());
    for (const auto &path : found->paths) {
        updates.push_back({path, subject, std::string(value)});
    }
    g_runtime->set_binding_values(g_document_id, updates);
    for (int i = 0; i < 8; ++i) {
        g_runtime->process_backend();
        lv_timer_handler();
    }
    if (g_i18n.active) {
        g_i18n_dirty_all = true;
        if (i18n_flush_pending(true) > 0) {
            lv_timer_handler();
        }
    }
    return static_cast<uint32_t>(updates.size());
}

/* Register the document's i18n sidecar and bind the currently mounted views.
 * Call after a successful load: the load resets the table and the bindings. */
uint32_t jsonui_wasm_runtime_register_i18n(const char *i18n_json)
{
    g_last_error.clear();
    i18n_reset();
    if (!g_runtime || i18n_json == nullptr) {
        return 0;
    }
    boost::system::error_code error;
    const auto sidecar = boost::json::parse(i18n_json, error);
    if (error || !sidecar.is_object()) {
        g_last_error = "invalid i18n sidecar JSON";
        return 0;
    }
    const auto *root = sidecar.as_object().if_contains("i18n");
    if (root == nullptr || !root->is_object()) {
        g_last_error = "i18n table missing";
        return 0;
    }
    const auto &table = root->as_object();
    const auto *texts = table.if_contains("texts");
    if (texts == nullptr || !texts->is_object()) {
        g_last_error = "i18n.texts must be an object";
        return 0;
    }
    for (const auto &entry : texts->as_object()) {
        if (!entry.value().is_object()) {
            continue;
        }
        std::map<std::string, std::string> translations;
        for (const auto &translation : entry.value().as_object()) {
            if (translation.value().is_string()) {
                translations[std::string(translation.key().data(), translation.key().size())] =
                    std::string(translation.value().as_string().c_str());
            }
        }
        g_i18n.texts[std::string(entry.key().data(), entry.key().size())] =
            std::move(translations);
    }
    if (const auto *declared = table.if_contains("languages");
            declared != nullptr && declared->is_array()) {
        for (const auto &language : declared->as_array()) {
            if (language.is_string()) {
                g_i18n.languages.emplace_back(language.as_string().c_str());
            }
        }
    }
    if (g_i18n.languages.empty()) {
        for (const auto &[key, translations] : g_i18n.texts) {
            for (const auto &[language, value] : translations) {
                if (std::find(g_i18n.languages.begin(), g_i18n.languages.end(), language) ==
                        g_i18n.languages.end()) {
                    g_i18n.languages.push_back(language);
                }
            }
        }
        std::sort(g_i18n.languages.begin(), g_i18n.languages.end());
    }
    if (const auto *fallback = table.if_contains("default");
            fallback != nullptr && fallback->is_string()) {
        g_i18n.default_language = fallback->as_string().c_str();
    }
    if (g_i18n.default_language.empty() && !g_i18n.languages.empty()) {
        g_i18n.default_language = g_i18n.languages.front();
    }
    g_i18n.current_language = g_i18n.default_language;
    g_i18n.active = true;
    g_i18n_dirty_all = true;
    i18n_attach_layer_hooks();
    i18n_refresh();
    return 1;
}

uint32_t jsonui_wasm_runtime_set_language(const char *language)
{
    g_last_error.clear();
    if (!g_runtime || !g_i18n.active || language == nullptr) {
        return 0;
    }
    const std::string next(language);
    if (std::find(g_i18n.languages.begin(), g_i18n.languages.end(), next) ==
            g_i18n.languages.end()) {
        return 0;
    }
    g_i18n.current_language = next;
    return i18n_refresh();
}

char *jsonui_wasm_runtime_i18n_state(void)
{
    if (g_i18n.active) {
        i18n_flush_pending(true);
    }
    boost::json::object root;
    root["schema"] = "jsonui-i18n-state/1";
    root["active"] = g_i18n.active;
    root["default"] = g_i18n.default_language.c_str();
    root["current"] = g_i18n.current_language.c_str();
    boost::json::array languages;
    for (const auto &language : g_i18n.languages) {
        languages.push_back(boost::json::value(language.c_str()));
    }
    root["languages"] = std::move(languages);
    root["keys"] = static_cast<int64_t>(g_i18n.texts.size());
    root["bindings"] = static_cast<int64_t>(g_i18n_binding_count);
    const std::string text = boost::json::serialize(root);
    char *out = static_cast<char *>(std::malloc(text.size() + 1));
    if (out != nullptr) {
        std::memcpy(out, text.c_str(), text.size() + 1);
    }
    return out;
}

/* Run the runtime-caliber bench (load + mount + pump per iteration, matching
 * tools/golden/host/bench_runner.cpp runtime mode) on the given document text.
 * Returns a malloc'd jsonui-bench/1 report the caller must free(), or NULL.
 * The last iteration stays mounted so runtimeDump() keeps working. */
char *jsonui_wasm_bench(
    const char *base_dir, const char *json_text, const char *screen_id, int32_t iterations
)
{
    g_last_error.clear();
    if (base_dir == nullptr || json_text == nullptr || screen_id == nullptr || iterations <= 0) {
        g_last_error = "bench: invalid arguments";
        return nullptr;
    }
    const std::string base = base_dir[0] != '\0' ? base_dir : "/virtual";
    std::vector<double> samples_us;
    for (int32_t index = 0; index < iterations; ++index) {
        input_reset();
        i18n_reset();
        g_runtime.reset();
        g_document_id = {};
        g_screen_id.clear();
        g_flow_ids.clear();
        if (!wasm_display_ensure(
                g_env.width_px > 0 ? static_cast<uint32_t>(g_env.width_px) : BROOKESIA_WASM_WIDTH,
                g_env.height_px > 0 ? static_cast<uint32_t>(g_env.height_px) : BROOKESIA_WASM_HEIGHT
            )) {
            g_last_error = "bench: unsupported display dimensions or allocation failed";
            return nullptr;
        }
        auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
        g_runtime = std::make_unique<esp_brookesia::gui::Runtime>(std::move(backend));
        if (!register_pending_fonts() || !register_pending_themes()) {
            g_runtime.reset();
            g_last_error = "bench: resource registration failed";
            return nullptr;
        }

        const auto start = std::chrono::steady_clock::now();
        auto document_id = g_runtime->load_json(
            base + "/root.json", std::string_view(json_text), base, g_env
        );
        if (!document_id) {
            g_runtime.reset();
            g_last_error = document_id.error();
            return nullptr;
        }
        esp_brookesia::gui::MountTarget target;
        target.layer = esp_brookesia::gui::GuiLayer::Default;
        target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
        auto mounted = g_runtime->mount_screen(*document_id, std::string("/") + screen_id, target);
        if (!mounted) {
            g_runtime.reset();
            g_last_error = mounted.error();
            return nullptr;
        }
        for (int pump = 0; pump < 8; ++pump) {
            g_runtime->process_backend();
            lv_timer_handler();
        }
        const auto end = std::chrono::steady_clock::now();
        g_document_id = *document_id;
        g_screen_id = screen_id;
        samples_us.push_back(std::chrono::duration<double, std::micro>(end - start).count());
    }

    std::sort(samples_us.begin(), samples_us.end());
    double total = 0.0;
    for (const double sample : samples_us) {
        total += sample;
    }
    const auto pick = [&](double fraction) {
        const auto position = static_cast<size_t>(
            std::min<double>(samples_us.size() - 1, fraction * (samples_us.size() - 1) + 0.5)
        );
        return samples_us[position];
    };

    boost::json::object report;
    report["schema"] = "jsonui-bench/1";
    report["sample"] = std::string(screen_id);
    report["mode"] = "runtime";
    report["iterations"] = static_cast<int64_t>(samples_us.size());
    report["unit"] = "us";
    report["p50"] = pick(0.50);
    report["p90"] = pick(0.90);
    report["min"] = samples_us.front();
    report["max"] = samples_us.back();
    report["mean"] = total / static_cast<double>(samples_us.size());

    const std::string text = boost::json::serialize(report);
    char *out = static_cast<char *>(std::malloc(text.size() + 1));
    if (out != nullptr) {
        std::memcpy(out, text.c_str(), text.size() + 1);
    }
    return out;
}

#endif // BROOKESIA_WASM_RUNTIME

} // extern "C"
