/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Headless / Canvas-bound GUI Kernel for Brookesia UI Studio.
 * Exposes pure JSON UI IR parsing, validation, LVGL layout/rendering,
 * incremental binding updates, and exact ViewFrame bounding-box queries
 * without system_super shell or QuickJS runtime overhead.
 */

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <memory>
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#include <emscripten/emscripten.h>
#include "SDL2/SDL_hints.h"
#include "lvgl.h"

#include "boost/json.hpp"
#include "brookesia/gui_interface.hpp"
#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/validator.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/gui_lvgl/backend.hpp"
#include "brookesia/gui_lvgl/display_source.hpp"
#include "brookesia/hal_wasm.hpp"
#include "brookesia/hal_wasm/display/device.hpp"
#include "brookesia/lib_utils.hpp"
#include "brookesia/service_helper.hpp"
#include "brookesia/service_manager.hpp"

// SDL2 uses "#canvas" for its video and input target. Resolve it inside each WASM module.
EM_JS_DEPS(studio_canvas_deps, "$specialHTMLTargets");
EM_JS(void, bind_studio_canvas, (), {
    specialHTMLTargets["#canvas"] = Module["canvas"];
});

using namespace esp_brookesia;
using DisplayHelper = service::helper::Display;

extern "C" int brookesia_wasm_display_snapshot_copy_rgba(uint8_t *destination, int destination_size);

namespace esp_brookesia::gui::lvgl {
// The LVGL backend's color parser is internal to the linked SDK.
std::optional<uint32_t> parse_color(std::string_view color);
}

namespace {

constexpr uint32_t DISPLAY_SERVICE_TIMEOUT_MS = 1000;
constexpr uint32_t DEFAULT_TICK_MS = 5;

struct CollectedNodeMeta {
    std::string absolute_path;
    std::string parent_path;
    std::string id;
    std::string type;
};

struct TriggeredEventRecord {
    std::string action;
    std::string path;
    std::string node_id;
    std::string flow_to;
    boost::json::object payload;
};

struct KernelState {
    bool initialized = false;
    int32_t width_px = 480;
    int32_t height_px = 480;
    float density = 1.0F;
    float font_scale = 1.0F;
    std::string language = "zh_CN";
    std::string theme_id = "default";

    service::ServiceBinding display_binding;
    std::unique_ptr<gui::Runtime> runtime;
    std::optional<gui::DocumentId> active_doc_id;
    std::string active_root_path;
    std::string active_screen_path;
    std::vector<std::string> registered_package_font_ids;
    std::string active_font_set_signature;
    std::string active_flow_id;
    uint64_t completed_display_frames = 0;
    std::vector<CollectedNodeMeta> screen_nodes;
    std::vector<gui::ScopedConnection> event_connections;
    std::vector<TriggeredEventRecord> triggered_events;

    std::string last_error;
    std::string last_frames_json = "[]";
    std::string last_runtime_events_json = "{}";
    std::string last_visual_document_json;
};

KernelState &state()
{
    static KernelState instance;
    return instance;
}

// The ASYNCIFY bridge serializes calls, and the SDK applies a binding synchronously.
std::string *binding_update_error = nullptr;

void set_error(std::string message)
{
    state().last_error = std::move(message);
    BROOKESIA_LOGE("[studio_wasm] %1%", state().last_error);
}

void clear_error()
{
    state().last_error.clear();
}

gui::Environment current_environment()
{
    const auto &s = state();
    return gui::Environment{
        .width_px = s.width_px,
        .height_px = s.height_px,
        .density = s.density,
        .font_scale = s.font_scale,
        .language = s.language,
        .theme_id = s.theme_id,
    };
}

std::string node_type_to_string(gui::NodeType type)
{
    switch (type) {
    case gui::NodeType::Screen:
        return "viewScreen";
    case gui::NodeType::Container:
        return "container";
    case gui::NodeType::Label:
        return "label";
    case gui::NodeType::Button:
        return "button";
    case gui::NodeType::Image:
        return "image";
    case gui::NodeType::FrameView:
        return "frameView";
    case gui::NodeType::TextInput:
        return "textInput";
    case gui::NodeType::Slider:
        return "slider";
    case gui::NodeType::Switch:
        return "switch";
    case gui::NodeType::Checkbox:
        return "checkbox";
    case gui::NodeType::Dropdown:
        return "dropdown";
    case gui::NodeType::ProgressBar:
        return "progressBar";
    case gui::NodeType::Spinner:
        return "spinner";
    case gui::NodeType::Arc:
        return "arc";
    case gui::NodeType::Line:
        return "line";
    case gui::NodeType::Table:
        return "table";
    case gui::NodeType::Keyboard:
        return "keyboard";
    case gui::NodeType::Canvas:
        return "canvas";
    case gui::NodeType::Max:
        break;
    }
    return "unknown";
}

void collect_node_paths(
    const gui::Node &node,
    const std::string &parent_path,
    std::vector<CollectedNodeMeta> &out)
{
    const std::string current_path = parent_path.empty() ? ("/" + node.id) : (parent_path + "/" + node.id);
    out.push_back(CollectedNodeMeta{
        .absolute_path = current_path,
        .parent_path = parent_path,
        .id = node.id,
        .type = node_type_to_string(node.type),
    });
    for (const auto &child : node.children) {
        collect_node_paths(child, current_path, out);
    }
}

void rebuild_screen_node_index(const gui::Document &doc, std::string_view screen_path)
{
    auto &s = state();
    s.screen_nodes.clear();
    std::string target_id(screen_path);
    if (!target_id.empty() && target_id.front() == '/') {
        target_id.erase(0, 1);
    }
    for (const auto &screen : doc.screens) {
        if (screen.id == target_id) {
            collect_node_paths(screen, "", s.screen_nodes);
            return;
        }
    }
}

// LVGL dropdowns default to LV_SYMBOL_DOWN (FontAwesome PUA U+F078, UTF-8 0xEF 0x81 0xB8),
// which is absent from NotoSansSC / Telex FreeType TTF fonts and renders as a tofu box.
// In the WASM Studio preview, bind LV_FONT_DEFAULT (built-in Montserrat with FontAwesome glyphs)
// onto LV_PART_INDICATOR only when the dropdown uses a FontAwesome PUA symbol and has no explicit
// local indicator font override, keeping the main text in its configured CJK/Latin FreeType font.
void fix_dropdown_indicator_symbols(lv_obj_t *obj)
{
    if (obj == nullptr) {
        return;
    }
    if (lv_obj_check_type(obj, &lv_dropdown_class)) {
        const char *sym = lv_dropdown_get_symbol(obj);
        const bool is_pua_symbol =
            sym != nullptr &&
            static_cast<unsigned char>(sym[0]) == 0xEF &&
            static_cast<unsigned char>(sym[1]) >= 0x80 &&
            static_cast<unsigned char>(sym[1]) <= 0xBF;
        lv_style_value_t local_font{};
        const bool has_local_ind_font =
            lv_obj_get_local_style_prop(obj, LV_STYLE_TEXT_FONT, &local_font, LV_PART_INDICATOR) ==
            LV_STYLE_RES_FOUND;
        if (is_pua_symbol && !has_local_ind_font) {
            lv_obj_set_style_text_font(obj, LV_FONT_DEFAULT, LV_PART_INDICATOR);
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t i = 0; i < count; ++i) {
        fix_dropdown_indicator_symbols(lv_obj_get_child(obj, static_cast<int32_t>(i)));
    }
}

void patch_active_screen_dropdown_indicators()
{
    gui::lvgl::lock_thread();
    fix_dropdown_indicator_symbols(lv_screen_active());
    gui::lvgl::unlock_thread();
}

void record_completed_display_frame(lv_event_t *event)
{
    auto *display = static_cast<lv_display_t *>(lv_event_get_current_target(event));
    if (lv_display_flush_is_last(display)) {
        ++state().completed_display_frames;
    }
}

void pump_lvgl_frames(int iterations)
{
    auto &s = state();
    if (!s.runtime) {
        return;
    }
    for (int i = 0; i < iterations; ++i) {
        gui::lvgl::lock_thread();
        s.runtime->process_backend();
        gui::lvgl::unlock_thread();
        hal::DisplayWasmDevice::get_instance().poll_events();
    }
    if (auto *display = gui::lvgl::DisplaySource::get_instance().display()) {
        gui::lvgl::lock_thread();
        lv_refr_now(display);
        gui::lvgl::unlock_thread();
    }
}

void collect_document_actions(
    const gui::Node &node,
    std::vector<std::string> &out)
{
    for (const auto &ev : node.events) {
        if (!ev.action.empty()) {
            out.push_back(ev.action);
        }
        for (const auto &eff : ev.effects) {
            if (eff.type == gui::EventEffectType::EmitAction && !eff.action.empty()) {
                out.push_back(eff.action);
            }
        }
    }
    for (const auto &child : node.children) {
        collect_document_actions(child, out);
    }
}

// Re-subscribes all document action strings after load_file() or update() because
// Runtime::update() rebuilds the view tree and invalidates prior event handles.
void register_action_subscriptions(const gui::Document &doc)
{
    auto &s = state();
    s.event_connections.clear();
    if (!s.runtime || !s.active_doc_id.has_value()) {
        return;
    }

    std::vector<std::string> actions;
    for (const auto &screen : doc.screens) {
        collect_document_actions(screen, actions);
    }
    for (const auto &flow : doc.screen_flows) {
        for (const auto &tr : flow.transitions) {
            if (!tr.action.empty()) {
                actions.push_back(tr.action);
            }
        }
    }
    std::sort(actions.begin(), actions.end());
    actions.erase(std::unique(actions.begin(), actions.end()), actions.end());

    const auto doc_id = *s.active_doc_id;
    for (const auto &act : actions) {
        s.event_connections.push_back(
            s.runtime->subscribe_event_action(doc_id, act, [doc_id](const gui::Event &ev) {
                auto &st = state();
                std::string flow_to;
                if (!st.active_flow_id.empty() && st.runtime) {
                    auto next_state = st.runtime->get_screen_flow_state(doc_id, st.active_flow_id);
                    if (next_state.has_value() && !next_state->empty()) {
                        const std::string next_screen_path = "/" + *next_state;
                        if (next_screen_path != st.active_screen_path) {
                            flow_to = *next_state;
                            st.active_screen_path = next_screen_path;
                            fix_dropdown_indicator_symbols(lv_screen_active());
                            auto parsed = gui::parse_document_file(
                                st.active_root_path, current_environment()
                            );
                            if (parsed) {
                                rebuild_screen_node_index(*parsed, next_screen_path);
                            }
                        }
                    }
                }
                if (st.triggered_events.size() >= 64) {
                    st.triggered_events.erase(st.triggered_events.begin());
                }
                st.triggered_events.push_back(TriggeredEventRecord{
                    .action = ev.action,
                    .path = ev.path,
                    .node_id = ev.node_id,
                    .flow_to = std::move(flow_to),
                    .payload = ev.payload,
                });
            })
        );
    }
}

gui::AnimationProperty parse_anim_property(std::string_view prop)
{
    if (prop == "x") return gui::AnimationProperty::X;
    if (prop == "y") return gui::AnimationProperty::Y;
    if (prop == "width") return gui::AnimationProperty::Width;
    if (prop == "height") return gui::AnimationProperty::Height;
    if (prop == "scale") return gui::AnimationProperty::Scale;
    if (prop == "angle") return gui::AnimationProperty::Angle;
    if (prop == "offsetX") return gui::AnimationProperty::OffsetX;
    if (prop == "offsetY") return gui::AnimationProperty::OffsetY;
    return gui::AnimationProperty::Opacity;
}

gui::AnimationEasing parse_anim_easing(std::string_view easing)
{
    if (easing == "easeIn") return gui::AnimationEasing::EaseIn;
    if (easing == "easeOut") return gui::AnimationEasing::EaseOut;
    if (easing == "easeInOut") return gui::AnimationEasing::EaseInOut;
    if (easing == "overshoot") return gui::AnimationEasing::Overshoot;
    if (easing == "bounce") return gui::AnimationEasing::Bounce;
    if (easing == "step") return gui::AnimationEasing::Step;
    return gui::AnimationEasing::Linear;
}

boost::json::object visual_style_properties(const gui::Style &style)
{
    boost::json::object properties;
    if (style.bg_color) {
        properties["bgColor"] = *style.bg_color;
        properties["bgOpa"] = gui::lvgl::parse_color(*style.bg_color) ? LV_OPA_COVER : LV_OPA_TRANSP;
    }
    if (style.bg_gradient_color) {
        properties["bgGradientColor"] = *style.bg_gradient_color;
    }
    if (style.border_width) {
        properties["borderWidth"] = *style.border_width;
        properties["borderOpa"] = *style.border_width > 0 ? LV_OPA_COVER : LV_OPA_TRANSP;
    }
    if (style.opacity) {
        properties["opacity"] = *style.opacity;
    }
    if (style.bg_gradient_opacity) {
        properties["bgGradientOpacity"] = *style.bg_gradient_opacity;
    }
    return properties;
}

boost::json::object initial_visual_style(const gui::Node &node, const gui::Document &document)
{
    std::vector<const gui::StyleSet *> refs;
    for (const auto &name : node.style_refs) {
        if (auto ref = document.styles.find(name); ref != document.styles.end()) {
            refs.push_back(&ref->second);
        }
    }

    const auto overlay = [](boost::json::object &target, const boost::json::object &layer) {
        for (const auto &property : layer) {
            target.insert_or_assign(property.key(), property.value());
        }
    };
    boost::json::object properties;
    for (const auto *ref : refs) {
        overlay(properties, visual_style_properties(ref->style));
    }
    overlay(properties, visual_style_properties(node.style));

    const auto apply_state = [&](const char *name) {
        boost::json::object state_properties;
        const auto overlay_state = [&](const gui::StateStyleMap &states) {
            if (auto state = states.find(name); state != states.end()) {
                overlay(state_properties, visual_style_properties(state->second));
            }
        };
        for (const auto *ref : refs) {
            overlay_state(ref->state_styles);
        }
        overlay_state(node.state_styles);
        // LVGL's state layer overrides background opacity only when it sets a valid color.
        if (const auto *opacity = state_properties.if_contains("bgOpa");
                opacity != nullptr && opacity->as_int64() == LV_OPA_TRANSP) {
            state_properties.erase("bgColor");
            state_properties.erase("bgOpa");
        }
        overlay(properties, state_properties);
    };
    // LVGL resolves each property using the highest applicable selector. DISABLED outranks CHECKED.
    if (node.toggle_props.checked) {
        apply_state("checked");
    }
    if (node.common_props.disabled) {
        apply_state("disabled");
    }
    return properties;
}

void collect_visual_nodes(
    boost::json::array &nodes,
    const gui::Document &document,
    const gui::Node &node,
    const std::string &screen_id,
    const std::string &path)
{
    if (node.type == gui::NodeType::Button || !node.style_refs.empty() || !node.bindings.empty()) {
        boost::json::array refs;
        for (const auto &name : node.style_refs) {
            refs.emplace_back(name);
        }
        boost::json::object bindings;
        for (const auto &[field, key] : node.bindings) {
            bindings[field] = key;
        }
        nodes.emplace_back(boost::json::object{
            {"screenId", screen_id},
            {"path", path},
            {"id", node.id},
            {"type", BROOKESIA_DESCRIBE_ENUM_TO_STR(node.type)},
            {"styleRefs", std::move(refs)},
            {"style", initial_visual_style(node, document)},
            {"bindings", std::move(bindings)},
        });
    }
    for (const auto &child : node.children) {
        collect_visual_nodes(nodes, document, child, screen_id, path + "/" + child.id);
    }
}

constexpr const char *kStudioSystemFontsDir = "/brookesia/fs/littlefs/system/fonts";
constexpr const char *kStudioFallbackZhFontSet = R"json({
    "type": "fontSet",
    "fonts": [
        {
            "id": "zh_CN",
            "kind": "file",
            "src": "NotoSansSC-Regular.subset.ttf",
            "languages": ["en", "zh_CN"]
        }
    ]
})json";

// Synchronize package sibling `fontSet.json` with the runtime font registry so
// WASM preview follows the exact same font contract as `jsonui_codegen` AOT:
//   - Packages referencing `${font.default}` receive a sibling `fontSet.json`
//     binding `"default" -> Telex-Regular.ttf` (FreeType).
//   - Packages without `"default"` keep `"default"` unregistered and use
//     built-in LVGL Montserrat (10..36) matching AOT firmware `sdkconfig`.
//   - User-supplied sibling fonts resolve against the package directory first,
//     falling back to `/brookesia/fs/littlefs/system/fonts`.
// Caller must hold `gui::lvgl::lock_thread()`.
bool sync_package_font_set_locked(KernelState &s, const std::string &root_json_path)
{
    if (!s.runtime) {
        return false;
    }

    for (const auto &id : s.registered_package_font_ids) {
        (void)s.runtime->unregister_font(id);
    }
    s.registered_package_font_ids.clear();
    (void)s.runtime->unregister_font("default");

    bool registered_zh = false;
    std::string next_signature;

    std::error_code ec;
    const std::filesystem::path doc_dir = std::filesystem::path(root_json_path).parent_path();
    const std::filesystem::path fontset_path = doc_dir / "fontSet.json";
    if (std::filesystem::is_regular_file(fontset_path, ec)) {
        std::ifstream ifs(fontset_path);
        if (ifs.is_open()) {
            std::ostringstream oss;
            oss << ifs.rdbuf();
            boost::system::error_code parse_ec;
            const auto parsed = boost::json::parse(oss.str(), parse_ec);
            if (!parse_ec && parsed.is_object()) {
                const auto &obj = parsed.as_object();
                const auto *type_val = obj.if_contains("type");
                const auto *fonts_val = obj.if_contains("fonts");
                if (type_val && type_val->is_string() && type_val->as_string() == "fontSet" &&
                        fonts_val && fonts_val->is_array()) {
                    for (const auto &item : fonts_val->as_array()) {
                        if (!item.is_object()) {
                            continue;
                        }
                        const auto &entry = item.as_object();
                        const auto *id_val = entry.if_contains("id");
                        if (!id_val || !id_val->is_string()) {
                            continue;
                        }
                        const std::string id(id_val->as_string().c_str(), id_val->as_string().size());
                        if (id.empty()) {
                            continue;
                        }
                        std::string kind = "file";
                        if (const auto *kind_val = entry.if_contains("kind")) {
                            if (!kind_val->is_string()) {
                                continue;
                            }
                            kind.assign(kind_val->as_string().c_str(), kind_val->as_string().size());
                            if (kind != "file" && kind != "imageFont") {
                                continue;
                            }
                        }
                        boost::json::object single_set;
                        single_set["type"] = "fontSet";
                        single_set["fonts"] = boost::json::array{entry};
                        if (kind == "imageFont") {
                            // Bitmap font glyph paths are resolved against the project directory.
                            auto res = s.runtime->register_font_json(
                                boost::json::serialize(single_set), doc_dir.string());
                            if (res) {
                                s.registered_package_font_ids.push_back(id);
                                next_signature += id + "=imageFont:" + boost::json::serialize(entry) + ";";
                                if (id == "zh_CN") {
                                    registered_zh = true;
                                }
                            }
                            continue;
                        }
                        const auto *src_val = entry.if_contains("src");
                        if (!src_val || !src_val->is_string()) {
                            continue;
                        }
                        const std::string src(src_val->as_string().c_str(), src_val->as_string().size());
                        if (src.empty()) {
                            continue;
                        }
                        const std::filesystem::path src_path(src);
                        const bool safe_relative = !src_path.is_absolute() && src.find("..") == std::string::npos;
                        std::error_code file_ec;
                        const bool in_doc_dir =
                            safe_relative && std::filesystem::is_regular_file(doc_dir / src_path, file_ec);
                        const std::string base_dir = in_doc_dir ? doc_dir.string() : std::string(kStudioSystemFontsDir);
                        auto res = s.runtime->register_font_json(boost::json::serialize(single_set), base_dir);
                        if (res) {
                            s.registered_package_font_ids.push_back(id);
                            next_signature += id + "=" + base_dir + "/" + src + ";";
                            if (id == "zh_CN") {
                                registered_zh = true;
                            }
                        }
                    }
                }
            }
        }
    }

    if (!registered_zh) {
        (void)s.runtime->register_font_json(kStudioFallbackZhFontSet, kStudioSystemFontsDir);
    }

    const bool changed = next_signature != s.active_font_set_signature;
    s.active_font_set_signature = std::move(next_signature);
    return changed;
}

} // namespace

namespace studio {

void capture_binding_warning(const char *format, std::initializer_list<lib_utils::FormatArg> args)
{
    if (binding_update_error == nullptr || !binding_update_error->empty()) {
        return;
    }
    const std::string_view message = format;
    if (message.starts_with("Failed to apply batched binding update:") ||
            message.starts_with("Skipping invalid batched binding path ") ||
            message.starts_with("Binding update target not found and no matching binding declaration exists:") ||
            message.starts_with("Binding update path exists but no binding declaration matched key:")) {
        *binding_update_error = lib_utils::Log::format_message(format, args);
    }
}

} // namespace studio

extern "C" {

EMSCRIPTEN_KEEPALIVE
int studio_wasm_init(int width_px, int height_px, float density)
{
    auto &s = state();
    clear_error();

    if (s.initialized) {
        return 1;
    }

    if (width_px < 120 || width_px > 2048 || height_px < 120 || height_px > 2048 ||
            !(density > 0.0F && density <= 8.0F)) {
        set_error("Invalid canvas resolution: width and height must be within 120..2048 px and density within (0, 8]");
        return 0;
    }

    s.width_px = width_px;
    s.height_px = height_px;
    s.density = density > 0.0F ? density : 1.0F;
    bind_studio_canvas();

    std::error_code ec;
    std::filesystem::create_directories("/brookesia/fs/littlefs/studio/project", ec);

    // Prevent Emscripten SDL2 from calling emscripten_sleep(0) inside SDL_RenderPresent()
    // while LVGL is mid-refresh (disp->rendering_in_progress == true); otherwise JS ccalls
    // can re-enter LVGL during a yield gap and trigger lv_inv_area assert at lv_refr.c:286.
    SDL_SetHint(SDL_HINT_EMSCRIPTEN_ASYNCIFY, "0");
    // Scope SDL2 keyboard capture strictly to #canvas so Backspace, Arrows, Ctrl+A, and ASCII
    // keypresses inside React <input>/<textarea> controls are never preventDefault()'d by SDL2.
    SDL_SetHint(SDL_HINT_EMSCRIPTEN_KEYBOARD_ELEMENT, "#canvas");

    auto &display_device = hal::DisplayWasmDevice::get_instance();
    if (!display_device.configure(hal::DisplayWasmDevice::Config{
            .width_px = static_cast<uint16_t>(width_px),
            .height_px = static_cast<uint16_t>(height_px),
            .window_title = "Brookesia UI Studio Canvas",
        })) {
        set_error("Failed to configure DisplayWasmDevice");
        return 0;
    }

    if (!service::ServiceManager::get_instance().start()) {
        set_error("Failed to start ServiceManager");
        return 0;
    }

    s.display_binding = service::ServiceManager::get_instance().bind(DisplayHelper::get_name().data());
    if (!s.display_binding.is_valid()) {
        set_error("Failed to bind Display service");
        return 0;
    }

    auto outputs_result = DisplayHelper::call_function_sync<boost::json::array>(
        DisplayHelper::FunctionId::GetOutputs,
        service::helper::Timeout(DISPLAY_SERVICE_TIMEOUT_MS)
    );
    if (outputs_result) {
        std::vector<DisplayHelper::OutputInfo> outputs;
        if (BROOKESIA_DESCRIBE_FROM_JSON(outputs_result.value(), outputs)) {
            for (const auto &out : outputs) {
                if (out.backlight.has_value()) {
                    (void)DisplayHelper::call_function_sync(
                        DisplayHelper::FunctionId::SetBacklightOnOff,
                        static_cast<double>(out.id),
                        true,
                        service::helper::Timeout(DISPLAY_SERVICE_TIMEOUT_MS)
                    );
                }
            }
        }
    }

    auto &display_source = gui::lvgl::DisplaySource::get_instance();
    gui::lvgl::DisplaySourceConfig source_cfg;
    source_cfg.tick_period_ms = DEFAULT_TICK_MS;
    if (!display_source.start(source_cfg)) {
        set_error("Failed to start LVGL DisplaySource");
        return 0;
    }

    auto active_res = DisplayHelper::call_function_sync(
        DisplayHelper::FunctionId::SetActiveSource,
        display_source.output_name(),
        source_cfg.source_name,
        service::helper::Timeout(DISPLAY_SERVICE_TIMEOUT_MS)
    );
    if (!active_res) {
        set_error("Failed to activate LVGL DisplaySource: " + active_res.error());
        return 0;
    }
    s.completed_display_frames = 0;
    gui::lvgl::lock_thread();
    lv_display_add_event_cb(display_source.display(), record_completed_display_frame, LV_EVENT_FLUSH_FINISH, nullptr);
    gui::lvgl::unlock_thread();

    (void)DisplayHelper::call_function_sync(
        DisplayHelper::FunctionId::SetBacklightBrightness,
        0.0,
        100.0,
        service::helper::Timeout(DISPLAY_SERVICE_TIMEOUT_MS)
    );

    s.runtime = std::make_unique<gui::Runtime>(std::make_unique<gui::lvgl::Backend>());

    // Register only the preloaded CJK system font (${font.zh_CN}) so nodes that
    // explicitly reference ${font.zh_CN} render Chinese via FreeType, while unstyled
    // nodes (no style.font) fall back to LVGL's built-in Montserrat bitmap fonts —
    // matching Native C AOT jsonui_font_get("", size) on real ESP32 devices.
    // (Do NOT register "default" -> Telex-Regular.ttf globally, or runtime_style.cpp
    // will hijack every unstyled node away from LVGL built-in Montserrat.)
    if (std::filesystem::exists("/brookesia/fs/littlefs/system/fonts/NotoSansSC-Regular.subset.ttf")) {
        gui::lvgl::lock_thread();
        s.registered_package_font_ids.clear();
        s.active_font_set_signature.clear();
        (void)s.runtime->register_font_json(kStudioFallbackZhFontSet, kStudioSystemFontsDir);
        gui::lvgl::unlock_thread();
    }

    s.initialized = true;
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_load_package_file(const char *root_json_path)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime) {
        set_error("Studio WASM kernel is not initialized");
        return 0;
    }
    if (root_json_path == nullptr || root_json_path[0] == '\0') {
        set_error("root_json_path is empty");
        return 0;
    }

    const auto env = current_environment();
    auto parsed = gui::parse_document_file(root_json_path, env);
    if (!parsed) {
        set_error("Parse error: " + parsed.error());
        return 0;
    }
    auto validation = gui::validate_document(*parsed);
    if (!validation.success) {
        std::ostringstream oss;
        oss << "Validation failed:";
        for (const auto &err : validation.errors) {
            oss << " " << err << ";";
        }
        set_error(oss.str());
        return 0;
    }

    gui::lvgl::lock_thread();
    s.event_connections.clear();
    s.triggered_events.clear();
    s.active_flow_id.clear();
    if (s.active_doc_id.has_value()) {
        (void)s.runtime->unload(*s.active_doc_id);
        s.active_doc_id.reset();
    }

    (void)sync_package_font_set_locked(s, root_json_path);
    auto loaded = s.runtime->load_file(root_json_path, env);
    gui::lvgl::unlock_thread();

    if (!loaded) {
        set_error("Runtime load failed: " + loaded.error());
        return 0;
    }

    s.active_doc_id = *loaded;
    s.active_root_path = root_json_path;
    register_action_subscriptions(*parsed);

    // Auto-mount first screen if available
    if (!parsed->screens.empty()) {
        const std::string first_screen = "/" + parsed->screens.front().id;
        rebuild_screen_node_index(*parsed, first_screen);
        gui::lvgl::lock_thread();
        auto mounted = s.runtime->mount_screen(*s.active_doc_id, first_screen);
        gui::lvgl::unlock_thread();
        if (!mounted) {
            set_error("Screen mount failed: " + mounted.error());
            return 0;
        }
        s.active_screen_path = first_screen;
        patch_active_screen_dropdown_indicators();
    }

    pump_lvgl_frames(3);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_mount_screen(const char *screen_path)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }
    if (screen_path == nullptr || screen_path[0] == '\0') {
        set_error("screen_path is empty");
        return 0;
    }

    std::string normalized(screen_path);
    if (normalized.front() != '/') {
        normalized.insert(normalized.begin(), '/');
    }

    auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
    if (parsed) {
        rebuild_screen_node_index(*parsed, normalized);
    }

    // Work around runtime_screen.cpp dangling screen_root_it when re-mounting an
    // already-mounted Dynamic screen on a Replace layer: unmount it first so
    // remove_replace_screen_on_layer() does not destroy the subtree mid-mount.
    gui::lvgl::lock_thread();
    (void)s.runtime->unmount_screen(*s.active_doc_id, normalized);
    auto mounted = s.runtime->mount_screen(*s.active_doc_id, normalized);
    gui::lvgl::unlock_thread();
    if (!mounted) {
        set_error("mount_screen failed: " + mounted.error());
        return 0;
    }
    s.active_screen_path = normalized;
    patch_active_screen_dropdown_indicators();
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_update_package()
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }

    const auto env = current_environment();
    auto parsed = gui::parse_document_file(s.active_root_path, env);
    if (!parsed) {
        set_error("Parse error: " + parsed.error());
        return 0;
    }
    auto validation = gui::validate_document(*parsed);
    if (!validation.success) {
        std::ostringstream oss;
        oss << "Validation failed:";
        for (const auto &err : validation.errors) {
            oss << " " << err << ";";
        }
        set_error(oss.str());
        return 0;
    }

    gui::lvgl::lock_thread();
    s.event_connections.clear();
    const bool default_font_changed = sync_package_font_set_locked(s, s.active_root_path);
    std::expected<void, std::string> updated{};
    if (default_font_changed) {
        (void)s.runtime->unload(*s.active_doc_id);
        s.active_doc_id.reset();
        auto reloaded = s.runtime->load_file(s.active_root_path, env);
        if (!reloaded) {
            updated = std::unexpected(reloaded.error());
        } else {
            s.active_doc_id = *reloaded;
            if (!s.active_screen_path.empty()) {
                auto mounted = s.runtime->mount_screen(*s.active_doc_id, s.active_screen_path);
                if (!mounted) {
                    updated = std::unexpected(mounted.error());
                }
            }
        }
    } else {
        updated = s.runtime->update(*s.active_doc_id, s.active_root_path, env);
    }
    gui::lvgl::unlock_thread();
    if (!updated) {
        set_error("Runtime update failed: " + updated.error());
        return 0;
    }

    register_action_subscriptions(*parsed);
    if (!s.active_screen_path.empty()) {
        rebuild_screen_node_index(*parsed, s.active_screen_path);
    }
    patch_active_screen_dropdown_indicators();
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_set_binding(const char *absolute_path, const char *key, const char *value, const char *field_path)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }
    if (absolute_path == nullptr || key == nullptr || value == nullptr) {
        set_error("Null binding parameter");
        return 0;
    }

    const std::string_view field = field_path == nullptr ? "" : field_path;
    const bool is_hidden = field == "commonProps.hidden";
    const bool is_disabled = field == "commonProps.disabled";
    const bool is_toggle = field == "toggleProps.checked";
    const std::string_view binding_value = value;
    if ((is_hidden || is_disabled || is_toggle) && binding_value != "true" && binding_value != "false") {
        set_error("Expected 'true' or 'false' for boolean binding " + std::string(field));
        return 0;
    }

    gui::lvgl::lock_thread();
    const auto view = s.runtime->find_view(*s.active_doc_id, absolute_path);
    const bool mounted = view.valid();
    std::string update_error;
    binding_update_error = &update_error;
    s.runtime->set_binding_value(*s.active_doc_id, absolute_path, key, std::string(value));
    binding_update_error = nullptr;
    bool applied = true;
    if (mounted && (is_hidden || is_disabled)) {
        const auto common_state = view.state(gui::ViewStateKind::CommonProps);
        const auto *props = common_state ? std::get_if<gui::CommonProps>(&*common_state) : nullptr;
        applied = props != nullptr && (is_hidden ? props->hidden : props->disabled) == (binding_value == "true");
    }
    gui::lvgl::unlock_thread();
    if (!update_error.empty()) {
        s.last_error = std::move(update_error);
        return 0;
    }
    if (!applied) {
        set_error("Widget did not apply boolean binding " + std::string(field));
        return 0;
    }
    pump_lvgl_frames(2);
    // The runtime stores values for unmounted dynamic screens and applies them on mount.
    return mounted ? 1 : 2;
}

EMSCRIPTEN_KEEPALIVE
const char *studio_wasm_visual_document_json()
{
    auto &s = state();
    clear_error();
    if (!s.active_doc_id || s.active_root_path.empty()) {
        set_error("No active document loaded");
        return nullptr;
    }
    const auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
    if (!parsed) {
        set_error("Visual preflight parse failed: " + parsed.error());
        return nullptr;
    }
    boost::json::object styles;
    for (const auto &[name, style_set] : parsed->styles) {
        auto properties = visual_style_properties(style_set.style);
        properties["hasProperties"] =
            style_set.style != gui::Style{} || !style_set.state_styles.empty() || !style_set.part_styles.empty();
        styles[name] = std::move(properties);
    }
    boost::json::array nodes;
    boost::json::array screen_ids;
    for (const auto &screen : parsed->screens) {
        screen_ids.emplace_back(screen.id);
        collect_visual_nodes(nodes, *parsed, screen, screen.id, "/" + screen.id);
    }
    boost::json::array font_ids;
    for (const auto &id : s.runtime->list_supported_fonts()) {
        font_ids.emplace_back(id);
    }
    const auto root_dir = std::filesystem::path(s.active_root_path).parent_path().generic_string() + "/";
    boost::json::array images;
    for (const auto &image : parsed->images) {
        const auto src = image.src.starts_with(root_dir) ? image.src.substr(root_dir.size()) : image.src;
        images.emplace_back(boost::json::object{
            {"id", image.id},
            {"src", src},
            {"width", image.width},
            {"height", image.height},
        });
    }
    s.last_visual_document_json = boost::json::serialize(boost::json::object{
        {"screenIds", std::move(screen_ids)},
        {"fontIds", std::move(font_ids)},
        {"styles", std::move(styles)},
        {"constants", parsed->constants},
        {"images", std::move(images)},
        {"nodes", std::move(nodes)},
    });
    return s.last_visual_document_json.c_str();
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_set_theme(const char *theme_json_path, const char *theme_id)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime) {
        set_error("Kernel not initialized");
        return 0;
    }

    gui::lvgl::lock_thread();
    if (theme_json_path != nullptr && theme_json_path[0] != '\0') {
        auto load_res = s.runtime->load_theme_file(theme_json_path);
        if (!load_res) {
            gui::lvgl::unlock_thread();
            set_error("load_theme_file failed: " + load_res.error());
            return 0;
        }
    }
    if (theme_id != nullptr && theme_id[0] != '\0') {
        auto set_res = s.runtime->set_theme(theme_id);
        if (!set_res) {
            gui::lvgl::unlock_thread();
            set_error("set_theme failed: " + set_res.error());
            return 0;
        }
        s.theme_id = theme_id;
    }
    if (s.active_doc_id.has_value()) {
        (void)s.runtime->reapply_styles(*s.active_doc_id);
    }
    gui::lvgl::unlock_thread();
    patch_active_screen_dropdown_indicators();
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
void studio_wasm_set_debug_outlines(int enabled)
{
    auto &s = state();
    if (!s.initialized || !s.runtime) {
        return;
    }
    gui::lvgl::lock_thread();
    s.runtime->set_view_debug_enabled(enabled != 0);
    gui::lvgl::unlock_thread();
    pump_lvgl_frames(2);
}

EMSCRIPTEN_KEEPALIVE
void studio_wasm_pump(int frames)
{
    pump_lvgl_frames(frames > 0 ? frames : 1);
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_capture_rgba(uint8_t *destination, int destination_size)
{
    auto &s = state();
    clear_error();
    auto *display = gui::lvgl::DisplaySource::get_instance().display();
    if (!s.active_doc_id || s.active_screen_path.empty() || display == nullptr) {
        set_error("No mounted LVGL screen to capture");
        return 0;
    }

    gui::lvgl::lock_thread();
    lib_utils::FunctionGuard unlock_guard(gui::lvgl::unlock_thread);
    const auto previous_frame = s.completed_display_frames;
    // DisplaySource presents each flush synchronously to the HAL framebuffer.
    lv_obj_invalidate(lv_display_get_screen_active(display));
    lv_refr_now(display);
    if (s.completed_display_frames == previous_frame) {
        set_error("LVGL did not flush the requested screenshot frame");
        return 0;
    }

    const auto copied = brookesia_wasm_display_snapshot_copy_rgba(destination, destination_size);
    if (copied == 0) {
        set_error("Failed to copy the refreshed LVGL framebuffer");
    }
    return copied;
}

EMSCRIPTEN_KEEPALIVE
const char *studio_wasm_query_frames_json()
{
    auto &s = state();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        s.last_frames_json = "[]";
        return s.last_frames_json.c_str();
    }

    struct ContentBox {
        int32_t content_x = 0;
        int32_t content_y = 0;
        int32_t content_w = 0;
        int32_t content_h = 0;
    };

    auto layout_type_str = [](gui::LayoutType t) -> const char * {
        switch (t) {
        case gui::LayoutType::Flex:
            return "flex";
        case gui::LayoutType::Grid:
            return "grid";
        case gui::LayoutType::None:
        case gui::LayoutType::Max:
        default:
            return "none";
        }
    };

    auto flex_flow_str = [](gui::FlexFlow f) -> const char * {
        switch (f) {
        case gui::FlexFlow::Row:
            return "row";
        case gui::FlexFlow::RowWrap:
            return "rowWrap";
        case gui::FlexFlow::ColumnWrap:
            return "columnWrap";
        case gui::FlexFlow::Column:
        case gui::FlexFlow::Max:
        default:
            return "column";
        }
    };

    auto placement_mode_str = [](gui::PlacementMode m) -> const char * {
        switch (m) {
        case gui::PlacementMode::Flow:
            return "flow";
        case gui::PlacementMode::Relative:
            return "relative";
        case gui::PlacementMode::Absolute:
        case gui::PlacementMode::Max:
        default:
            return "absolute";
        }
    };

    std::unordered_map<std::string, ContentBox> resolved_content_boxes;
    boost::json::array arr;
    arr.reserve(s.screen_nodes.size());

    gui::lvgl::lock_thread();
    s.runtime->process_backend();

    for (const auto &meta : s.screen_nodes) {
        auto state_val = s.runtime->get_view_state(
            *s.active_doc_id, meta.absolute_path, gui::ViewStateKind::Frame
        );
        if (!state_val.has_value() || !std::holds_alternative<gui::ViewFrame>(*state_val)) {
            continue;
        }
        const auto frame = std::get<gui::ViewFrame>(*state_val);

        int32_t origin_x = 0;
        int32_t origin_y = 0;
        if (!meta.parent_path.empty()) {
            auto it = resolved_content_boxes.find(meta.parent_path);
            if (it != resolved_content_boxes.end()) {
                origin_x = it->second.content_x;
                origin_y = it->second.content_y;
            }
        }

        const int32_t canvas_x = meta.parent_path.empty() ? frame.x : (origin_x + frame.x);
        const int32_t canvas_y = meta.parent_path.empty() ? frame.y : (origin_y + frame.y);

        int32_t pad_left = 0;
        int32_t pad_right = 0;
        int32_t pad_top = 0;
        int32_t pad_bottom = 0;
        int32_t border_w = 0;
        auto self_style_val = s.runtime->get_view_state(
            *s.active_doc_id, meta.absolute_path, gui::ViewStateKind::Style
        );
        if (self_style_val.has_value() && std::holds_alternative<gui::Style>(*self_style_val)) {
            const auto &st = std::get<gui::Style>(*self_style_val);
            const int32_t base_pad = st.padding.value_or(0);
            pad_left = st.padding_left.value_or(base_pad);
            pad_right = st.padding_right.value_or(base_pad);
            pad_top = st.padding_top.value_or(base_pad);
            pad_bottom = st.padding_bottom.value_or(base_pad);
            border_w = st.border_width.value_or(0);
        }

        const int32_t content_x = canvas_x + border_w + pad_left;
        const int32_t content_y = canvas_y + border_w + pad_top;
        const int32_t content_w = std::max<int32_t>(0, frame.width - border_w * 2 - pad_left - pad_right);
        const int32_t content_h = std::max<int32_t>(0, frame.height - border_w * 2 - pad_top - pad_bottom);

        resolved_content_boxes.emplace(meta.absolute_path, ContentBox{
            .content_x = content_x,
            .content_y = content_y,
            .content_w = content_w,
            .content_h = content_h,
        });

        const char *l_type = "none";
        const char *f_flow = "column";
        auto self_layout_val = s.runtime->get_view_state(
            *s.active_doc_id, meta.absolute_path, gui::ViewStateKind::Layout
        );
        if (self_layout_val.has_value() && std::holds_alternative<gui::Layout>(*self_layout_val)) {
            const auto &ly = std::get<gui::Layout>(*self_layout_val);
            l_type = layout_type_str(ly.type);
            f_flow = flex_flow_str(ly.flex_flow);
        }

        const char *p_mode = "absolute";
        auto self_pl_val = s.runtime->get_view_state(
            *s.active_doc_id, meta.absolute_path, gui::ViewStateKind::Placement
        );
        if (self_pl_val.has_value() && std::holds_alternative<gui::Placement>(*self_pl_val)) {
            const auto &pl = std::get<gui::Placement>(*self_pl_val);
            p_mode = placement_mode_str(pl.mode);
        }

        boost::json::object item;
        item["path"] = meta.absolute_path;
        item["parentPath"] = meta.parent_path;
        item["id"] = meta.id;
        item["type"] = meta.type;
        item["localX"] = frame.x;
        item["localY"] = frame.y;
        item["x"] = canvas_x;
        item["y"] = canvas_y;
        item["width"] = frame.width;
        item["height"] = frame.height;
        item["contentX"] = content_x;
        item["contentY"] = content_y;
        item["contentWidth"] = content_w;
        item["contentHeight"] = content_h;
        item["layoutType"] = l_type;
        item["flexFlow"] = f_flow;
        item["placementMode"] = p_mode;
        const auto common_state = s.runtime->get_view_state(
            *s.active_doc_id, meta.absolute_path, gui::ViewStateKind::CommonProps
        );
        if (const auto *props = common_state ? std::get_if<gui::CommonProps>(&*common_state) : nullptr) {
            item["hidden"] = props->hidden;
            item["scrollable"] = props->scrollable;
        }
        arr.push_back(std::move(item));
    }
    gui::lvgl::unlock_thread();

    s.last_frames_json = boost::json::serialize(arr);
    return s.last_frames_json.c_str();
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_start_screen_flow(const char *flow_id)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }
    if (flow_id == nullptr || flow_id[0] == '\0') {
        set_error("flow_id is empty");
        return 0;
    }

    auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
    gui::lvgl::lock_thread();
    if (!s.active_flow_id.empty()) {
        (void)s.runtime->stop_screen_flow(*s.active_doc_id, s.active_flow_id);
        s.active_flow_id.clear();
    }
    bool unmounted_initial_screen = false;
    if (parsed) {
        for (const auto &flow : parsed->screen_flows) {
            if (flow.id == flow_id && s.active_screen_path == "/" + flow.initial) {
                // Replace-layer mounting can destroy the existing dynamic screen's subtree.
                unmounted_initial_screen = s.runtime->unmount_screen(*s.active_doc_id, s.active_screen_path);
                break;
            }
        }
    }
    auto res = s.runtime->start_screen_flow(*s.active_doc_id, flow_id);
    if (!res) {
        if (unmounted_initial_screen) {
            (void)s.runtime->mount_screen(*s.active_doc_id, s.active_screen_path);
        }
        gui::lvgl::unlock_thread();
        set_error("start_screen_flow failed: " + res.error());
        return 0;
    }
    s.active_flow_id = flow_id;
    auto flow_state = s.runtime->get_screen_flow_state(*s.active_doc_id, flow_id);
    gui::lvgl::unlock_thread();

    if (parsed) {
        register_action_subscriptions(*parsed);
    }
    if (flow_state.has_value() && !flow_state->empty()) {
        s.active_screen_path = "/" + *flow_state;
        if (parsed) {
            rebuild_screen_node_index(*parsed, s.active_screen_path);
        }
    }
    patch_active_screen_dropdown_indicators();
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_trigger_screen_flow(const char *flow_id, const char *action)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }
    if (flow_id == nullptr || action == nullptr) {
        set_error("Null screenFlow parameter");
        return 0;
    }

    gui::lvgl::lock_thread();
    auto res = s.runtime->trigger_screen_flow(*s.active_doc_id, flow_id, action);
    if (!res) {
        gui::lvgl::unlock_thread();
        set_error("trigger_screen_flow failed: " + res.error());
        return 0;
    }
    auto flow_state = s.runtime->get_screen_flow_state(*s.active_doc_id, flow_id);
    gui::lvgl::unlock_thread();

    if (flow_state.has_value() && !flow_state->empty()) {
        s.active_screen_path = "/" + *flow_state;
        auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
        if (parsed) {
            rebuild_screen_node_index(*parsed, s.active_screen_path);
        }
    }
    patch_active_screen_dropdown_indicators();
    pump_lvgl_frames(2);
    return 1;
}

// Runtime::stop_screen_flow() unmounts the flow-managed active screen, so we
// immediately re-mount the active screen to keep LVGL rendering in Design mode.
EMSCRIPTEN_KEEPALIVE
void studio_wasm_stop_screen_flow()
{
    auto &s = state();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        return;
    }
    if (!s.active_flow_id.empty()) {
        gui::lvgl::lock_thread();
        (void)s.runtime->stop_screen_flow(*s.active_doc_id, s.active_flow_id);
        gui::lvgl::unlock_thread();
        s.active_flow_id.clear();
    }

    std::string restore_screen = s.active_screen_path;
    auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
    if (restore_screen.empty() && parsed && !parsed->screens.empty()) {
        restore_screen = "/" + parsed->screens.front().id;
    }
    if (!restore_screen.empty()) {
        if (parsed) {
            rebuild_screen_node_index(*parsed, restore_screen);
        }
        gui::lvgl::lock_thread();
        auto mounted = s.runtime->mount_screen(*s.active_doc_id, restore_screen);
        gui::lvgl::unlock_thread();
        if (mounted) {
            s.active_screen_path = restore_screen;
        }
        patch_active_screen_dropdown_indicators();
        pump_lvgl_frames(3);
    }
}

EMSCRIPTEN_KEEPALIVE
int studio_wasm_play_animation(
    const char *absolute_path,
    const char *property,
    const char *from_mode,
    int from_val,
    const char *to_mode,
    int to_val,
    int duration_ms,
    int delay_ms,
    const char *easing,
    int repeat,
    int playback)
{
    auto &s = state();
    clear_error();
    if (!s.initialized || !s.runtime || !s.active_doc_id.has_value()) {
        set_error("No active document loaded");
        return 0;
    }
    if (absolute_path == nullptr || property == nullptr) {
        set_error("Animation target path is null");
        return 0;
    }

    gui::Animation anim;
    anim.id = "studio_preview";
    anim.trigger = gui::AnimationTrigger::Manual;
    anim.property = parse_anim_property(property);
    anim.from_mode = (from_mode != nullptr && std::string_view(from_mode) == "current")
                         ? gui::AnimationValueMode::Current
                         : gui::AnimationValueMode::Absolute;
    anim.from = from_val;
    anim.to_mode = (to_mode != nullptr && std::string_view(to_mode) == "relative")
                       ? gui::AnimationValueMode::Relative
                       : gui::AnimationValueMode::Absolute;
    anim.to = to_val;
    anim.duration = std::max(0, duration_ms);
    anim.delay = std::max(0, delay_ms);
    anim.easing = easing != nullptr ? parse_anim_easing(easing) : gui::AnimationEasing::Linear;
    anim.repeat = std::max(0, repeat);
    anim.playback = playback != 0;

    gui::lvgl::lock_thread();
    auto res = s.runtime->start_view_animation_with_result(*s.active_doc_id, absolute_path, anim);
    gui::lvgl::unlock_thread();

    if (res.subscription_id == 0) {
        set_error(std::string("Failed to start preview animation on ") + absolute_path);
        return 0;
    }
    pump_lvgl_frames(2);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
const char *studio_wasm_poll_runtime_events_json()
{
    auto &s = state();
    if (s.initialized && s.runtime && s.active_doc_id.has_value() && !s.active_flow_id.empty()) {
        auto flow_state = s.runtime->get_screen_flow_state(*s.active_doc_id, s.active_flow_id);
        if (flow_state.has_value() && !flow_state->empty()) {
            const std::string next_screen_path = "/" + *flow_state;
            if (next_screen_path != s.active_screen_path) {
                s.active_screen_path = next_screen_path;
                auto parsed = gui::parse_document_file(s.active_root_path, current_environment());
                if (parsed) {
                    rebuild_screen_node_index(*parsed, next_screen_path);
                }
                patch_active_screen_dropdown_indicators();
            }
        }
    }
    boost::json::object obj;
    obj["activeScreen"] = s.active_screen_path;
    obj["activeFlowId"] = s.active_flow_id;

    boost::json::array evs;
    evs.reserve(s.triggered_events.size());
    for (const auto &rec : s.triggered_events) {
        boost::json::object item;
        item["action"] = rec.action;
        item["path"] = rec.path;
        item["nodeId"] = rec.node_id;
        item["flowTo"] = rec.flow_to;
        if (!rec.payload.empty()) {
            item["payload"] = rec.payload;
        }
        evs.push_back(std::move(item));
    }
    s.triggered_events.clear();
    obj["events"] = std::move(evs);

    s.last_runtime_events_json = boost::json::serialize(obj);
    return s.last_runtime_events_json.c_str();
}

EMSCRIPTEN_KEEPALIVE
void studio_wasm_shutdown()
{
    auto &s = state();
    if (!s.initialized) {
        return;
    }
    s.event_connections.clear();
    s.triggered_events.clear();
    s.active_flow_id.clear();
    if (s.runtime) {
        gui::lvgl::lock_thread();
        if (s.active_doc_id.has_value()) {
            (void)s.runtime->unload(*s.active_doc_id);
            s.active_doc_id.reset();
        }
        s.runtime.reset();
        gui::lvgl::unlock_thread();
    }
    auto &display_source = gui::lvgl::DisplaySource::get_instance();
    display_source.stop_timers();
    display_source.release_display_service();
    display_source.stop();
    s.display_binding.release();
    service::ServiceManager::get_instance().deinit();
    s.screen_nodes.clear();
    s.initialized = false;
}

EMSCRIPTEN_KEEPALIVE
const char *studio_wasm_last_error()
{
    return state().last_error.c_str();
}

} // extern "C"

int main()
{
    return 0;
}
