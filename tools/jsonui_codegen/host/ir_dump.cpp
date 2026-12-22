/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "boost/json.hpp"
#include "brookesia/gui_interface/document.hpp"
#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_interface/validator.hpp"
#include "brookesia/lib_utils/describe_helpers.hpp"
#include "trace_backend.hpp"

namespace {

using esp_brookesia::gui::Document;
using esp_brookesia::gui::Environment;
using esp_brookesia::gui::FontAsset;
using esp_brookesia::gui::ImageAsset;
using esp_brookesia::gui::Node;
using esp_brookesia::gui::NodeType;
using esp_brookesia::gui::ResolvedFontSpec;
using esp_brookesia::gui::ResolvedImageSpec;
using esp_brookesia::gui::RuntimeFontResource;
using esp_brookesia::gui::RuntimeImageResource;
using esp_brookesia::gui::ThemeAsset;
using esp_brookesia::lib_utils::describe_to_json;

struct Options {
    std::string doc;
    std::string out;
    std::string env = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default";
    std::string theme;
    std::string font_set;
    std::string image_set;
    std::string read_root;
    std::string source_root;
};

std::string logical_source_path(const std::string &path, const Options &options)
{
    if (options.read_root.empty() || options.source_root.empty() || path.empty()) {
        return path;
    }
    const std::filesystem::path read_root =
        std::filesystem::path(options.read_root).lexically_normal();
    const std::filesystem::path source_root =
        std::filesystem::path(options.source_root).lexically_normal();
    const std::filesystem::path candidate = std::filesystem::path(path).lexically_normal();
    const std::filesystem::path relative = candidate.lexically_relative(read_root);
    if (relative.empty() || relative.begin()->string() == "..") {
        return path;
    }
    return (source_root / relative).lexically_normal().string();
}

Options parse_options(int argc, char **argv)
{
    Options options;
    for (int i = 1; i < argc; ++i) {
        const std::string_view key(argv[i]);
        auto next = [&](std::string & target) {
            if (i + 1 < argc) {
                target = argv[++i];
            }
        };
        if (key == "--doc") {
            next(options.doc);
        } else if (key == "--out") {
            next(options.out);
        } else if (key == "--env") {
            next(options.env);
        } else if (key == "--theme") {
            next(options.theme);
        } else if (key == "--font-set") {
            next(options.font_set);
        } else if (key == "--image-set") {
            next(options.image_set);
        } else if (key == "--read-root") {
            next(options.read_root);
        } else if (key == "--source-root") {
            next(options.source_root);
        } else if (key == "--help" || key == "-h") {
            std::cout
                    << "Usage: jsonui_ir_dump --doc <root.json> --out <ir.json> [options]\n"
                    << "  --env <k=v[,k=v...]>  width,height,density,font_scale,language,theme\n"
                    << "  --theme <theme.json>  runtime theme asset\n"
                    << "  --font-set <fonts.json>\n"
                    << "  --image-set <images.json>\n";
            std::exit(0);
        }
    }
    return options;
}

std::vector<std::string> split(std::string_view text, char separator)
{
    std::vector<std::string> parts;
    size_t start = 0;
    while (start <= text.size()) {
        const auto end = text.find(separator, start);
        const auto length = (end == std::string_view::npos ? text.size() : end) - start;
        parts.emplace_back(text.substr(start, length));
        if (end == std::string_view::npos) {
            break;
        }
        start = end + 1;
    }
    return parts;
}

Environment parse_environment(std::string_view spec)
{
    Environment env;
    for (const auto &entry : split(spec, ',')) {
        const auto eq = entry.find('=');
        if (eq == std::string::npos) {
            continue;
        }
        const auto key = entry.substr(0, eq);
        const auto value = entry.substr(eq + 1);
        if (key == "width" || key == "width_px") {
            env.width_px = std::stoi(value);
        } else if (key == "height" || key == "height_px") {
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
    return env;
}

std::string strip_reference(std::string_view text, std::string_view name_space)
{
    if (text.size() < 4 || text.substr(0, 2) != "${" || text.back() != '}') {
        return std::string(text);
    }
    auto body = text.substr(2, text.size() - 3);
    const auto prefix = std::string(name_space) + ".";
    if (body.rfind(prefix, 0) == 0) {
        return std::string(body.substr(prefix.size()));
    }
    return std::string(text);
}

RuntimeFontResource to_font_resource(const FontAsset &asset)
{
    RuntimeFontResource resource;
    resource.id = asset.id;
    resource.kind = asset.kind;
    resource.primary_src = asset.src;
    resource.languages = asset.languages;
    for (const auto &fallback : asset.fallbacks) {
        resource.fallback_ids.push_back(strip_reference(fallback, "font"));
    }
    resource.image_font_height = asset.height;
    resource.image_font_glyphs = asset.glyphs;
    resource.image_font_sizes = asset.sizes;
    return resource;
}

RuntimeImageResource to_image_resource(const ImageAsset &asset)
{
    RuntimeImageResource resource;
    resource.id = asset.id;
    resource.primary_src = asset.src;
    resource.width = asset.width;
    resource.height = asset.height;
    resource.preload = asset.preload;
    return resource;
}

void merge_object(boost::json::object &target, const boost::json::value &source)
{
    if (!source.is_object()) {
        return;
    }
    for (const auto &entry : source.as_object()) {
        target[entry.key()] = entry.value();
    }
}

boost::json::object typed_props(const Node &node)
{
    boost::json::object props;
    switch (node.type) {
    case NodeType::Label:
        merge_object(props, describe_to_json(node.label_props));
        break;
    case NodeType::Checkbox:
        merge_object(props, describe_to_json(node.label_props));
        merge_object(props, describe_to_json(node.toggle_props));
        break;
    case NodeType::Switch:
        merge_object(props, describe_to_json(node.toggle_props));
        break;
    case NodeType::Image:
        merge_object(props, describe_to_json(node.image_props));
        break;
    case NodeType::FrameView:
        merge_object(props, describe_to_json(node.frame_view_props));
        break;
    case NodeType::TextInput:
        merge_object(props, describe_to_json(node.text_input_props));
        break;
    case NodeType::Slider:
    case NodeType::ProgressBar:
    case NodeType::Arc: {
        auto range_json = describe_to_json(node.range_props);
        if (range_json.is_object()) {
            auto &obj = range_json.as_object();
            if (node.type != NodeType::ProgressBar || !node.range_props.draggable) {
                obj.erase("draggable");
            }
        }
        merge_object(props, range_json);
        break;
    }
    case NodeType::Dropdown:
        merge_object(props, describe_to_json(node.dropdown_props));
        break;
    case NodeType::Table:
        merge_object(props, describe_to_json(node.table_props));
        break;
    case NodeType::Line:
        merge_object(props, describe_to_json(node.line_props));
        break;
    case NodeType::Keyboard:
        merge_object(props, describe_to_json(node.keyboard_props));
        break;
    case NodeType::Canvas:
        merge_object(props, describe_to_json(node.canvas_props));
        break;
    default:
        break;
    }
    return props;
}

boost::json::object font_spec_json(const ResolvedFontSpec &font)
{
    boost::json::object out;
    out["font_id"] = font.font_id;
    out["kind"] = font.kind;
    out["primary_src"] = font.primary_src;
    boost::json::array fallbacks;
    for (const auto &fallback : font.fallback_srcs) {
        fallbacks.push_back(boost::json::value(fallback));
    }
    out["fallback_srcs"] = fallbacks;
    out["native_font_count"] = static_cast<uint64_t>(font.native_fonts.size());
    out["image_font_height"] = font.image_font_height;
    return out;
}

boost::json::object image_spec_json(const ResolvedImageSpec &image)
{
    if (image.image_id.empty() && image.primary_src.empty()) {
        return {};
    }
    boost::json::object out;
    out["image_id"] = image.image_id;
    out["primary_src"] = image.primary_src;
    out["width"] = image.width;
    out["height"] = image.height;
    return out;
}

boost::json::object node_json(const jsonui::codegen::TracedNode &record,
                              const jsonui::codegen::TraceBackend &trace);

void append_child(
    boost::json::array &children,
    uint64_t handle,
    const jsonui::codegen::TraceBackend &trace
)
{
    const auto *child = trace.find(handle);
    if (child == nullptr || child->destroyed) {
        return;
    }
    children.push_back(node_json(*child, trace));
}

boost::json::object node_json(const jsonui::codegen::TracedNode &record,
                              const jsonui::codegen::TraceBackend &trace)
{
    boost::json::object out;
    out["path"] = record.path;
    out["id"] = record.id;
    out["type"] = describe_to_json(record.node.type);
    out["common"] = describe_to_json(record.node.common_props);
    out["props"] = typed_props(record.node);
    out["layout"] = describe_to_json(record.layout);
    out["placement"] = describe_to_json(record.placement);
    out["style"] = describe_to_json(record.style.style);
    out["resolved_font"] = font_spec_json(record.style.resolved_font);
    out["resolved_image"] = image_spec_json(record.node.resolved_image);
    out["state_styles"] = describe_to_json(record.style.state_styles);
    out["part_styles"] = describe_to_json(record.style.part_styles);
    out["bindings"] = describe_to_json(record.node.bindings);

    const auto &animations = record.animations.empty() ? record.node.animations : record.animations;
    const auto &events = record.events.empty() ? record.node.events : record.events;
    out["animations"] = describe_to_json(animations);
    out["events"] = describe_to_json(events);

    boost::json::array children;
    for (const auto handle : record.children) {
        append_child(children, handle, trace);
    }
    out["children"] = children;
    return out;
}

void sanitize_deterministic(boost::json::value &value)
{
    if (value.is_object()) {
        auto &object = value.as_object();
        if (auto *native_src = object.if_contains("native_src")) {
            *native_src = 0;
        }
        if (auto *native_fonts = object.if_contains("native_fonts")) {
            const auto count = native_fonts->is_array() ?
                               static_cast<uint64_t>(native_fonts->as_array().size()) : 0ULL;
            *native_fonts = boost::json::value(count);
            return;
        }
        for (auto &entry : object) {
            sanitize_deterministic(entry.value());
        }
    } else if (value.is_array()) {
        for (auto &entry : value.as_array()) {
            sanitize_deterministic(entry);
        }
    }
}

int fail(const std::string &message, int code)
{
    std::cerr << "jsonui_ir_dump: " << message << '\n';
    return code;
}

} // namespace

int main(int argc, char **argv)
{
    const auto options = parse_options(argc, argv);
    if (options.doc.empty() || options.out.empty()) {
        return fail("--doc and --out are required (use --help)", 1);
    }

    const auto environment = parse_environment(options.env);

    auto parsed = esp_brookesia::gui::parse_document_file_with_metadata(
                      options.doc, environment
                  );
    if (!parsed) {
        return fail("parse failed: " + parsed.error(), 2);
    }

    const auto &document = parsed->document;
    const auto validation = esp_brookesia::gui::validate_document(document);
    for (const auto &warning : validation.warnings) {
        std::cerr << "warning: " << warning << '\n';
    }
    if (!validation.success) {
        for (const auto &error : validation.errors) {
            std::cerr << "error: " << error << '\n';
        }
        return fail("validation failed", 2);
    }

    auto backend = std::make_unique<jsonui::codegen::TraceBackend>();
    auto *trace = backend.get();
    trace->set_display_size(environment.width_px, environment.height_px);

    esp_brookesia::gui::Runtime runtime(std::move(backend));

    if (!options.theme.empty()) {
        auto theme = esp_brookesia::gui::parse_theme_asset_file(options.theme, environment);
        if (!theme) {
            return fail("theme parse failed: " + theme.error(), 2);
        }
        if (auto loaded = runtime.load_theme(*theme); !loaded) {
            return fail("theme load failed: " + loaded.error(), 2);
        }
    }

    if (!options.font_set.empty()) {
        auto fonts = esp_brookesia::gui::parse_font_asset_set_file(options.font_set);
        if (!fonts) {
            return fail("font set parse failed: " + fonts.error(), 2);
        }
        for (const auto &font : *fonts) {
            (void)runtime.register_font(to_font_resource(font));
        }
    }
    for (const auto &font : document.fonts) {
        (void)runtime.register_font(to_font_resource(font));
    }

    if (!options.image_set.empty()) {
        auto images = esp_brookesia::gui::parse_image_asset_set_file(options.image_set);
        if (!images) {
            return fail("image set parse failed: " + images.error(), 2);
        }
        for (const auto &image : *images) {
            (void)runtime.register_image(to_image_resource(image));
        }
    }
    for (const auto &image : document.images) {
        (void)runtime.register_image(to_image_resource(image));
    }

    auto document_id = runtime.load(options.doc, document, environment);
    if (!document_id) {
        return fail("runtime load failed: " + document_id.error(), 2);
    }

    esp_brookesia::gui::MountTarget target;
    target.layer = esp_brookesia::gui::GuiLayer::Default;
    target.mount_mode = esp_brookesia::gui::MountStackMode::Stack;

    for (const auto &screen : document.screens) {
        const auto path = "/" + screen.id;
        auto mounted = runtime.mount_screen(*document_id, path, target);
        if (!mounted) {
            std::cerr << "warning: mount failed for " << path << ": " << mounted.error() << '\n';
        }
    }

    boost::json::object ir;
    ir["schema"] = "jsonui-ir/1";

    boost::json::object source;
    source["doc"] = logical_source_path(options.doc, options);
    source["version"] = document.version;
    source["environment"] = describe_to_json(environment);
    boost::json::array dependencies;
    for (const auto &dependency : parsed->dependency_files) {
        dependencies.push_back(boost::json::value(logical_source_path(dependency, options)));
    }
    source["dependencies"] = dependencies;
    ir["source"] = source;

    /* Document images override an external --image-set with the same id.
     * Both sources have to land in the IR or generated code cannot resolve
     * imageProps.src that only the external set defines. */
    std::map<std::string, ImageAsset> image_by_id;
    if (!options.image_set.empty()) {
        auto external = esp_brookesia::gui::parse_image_asset_set_file(options.image_set);
        if (external) {
            for (const auto &image : *external) {
                image_by_id.insert_or_assign(image.id, image);
            }
        }
    }
    for (const auto &image : document.images) {
        image_by_id.insert_or_assign(image.id, image);
    }
    boost::json::array images;
    for (const auto &entry : image_by_id) {
        images.push_back(describe_to_json(entry.second));
    }
    ir["images"] = images;

    boost::json::array fonts;
    for (const auto &font : trace->fonts()) {
        boost::json::object entry;
        entry["id"] = font.id;
        entry["kind"] = font.kind;
        entry["primary_src"] = font.primary_src;
        entry["languages"] = describe_to_json(font.languages);
        entry["fallback_ids"] = describe_to_json(font.fallback_ids);
        entry["image_font_height"] = font.image_font_height;
        fonts.push_back(entry);
    }
    ir["fonts"] = fonts;

    ir["constants"] = document.constants;
    ir["flows"] = describe_to_json(document.screen_flows);

    boost::json::array screens;
    std::vector<std::string> missing;
    for (const auto &screen : document.screens) {
        boost::json::object entry;
        entry["id"] = screen.id;
        entry["mount_mode"] = describe_to_json(screen.mount_mode);
        const auto *root = trace->find_by_path("/" + screen.id);
        if (root == nullptr || root->destroyed) {
            missing.push_back(screen.id);
            entry["root"] = boost::json::value();
        } else {
            entry["root"] = node_json(*root, *trace);
        }
        screens.push_back(entry);
    }
    ir["screens"] = screens;

    if (!missing.empty()) {
        std::string message = "screens were not traced:";
        for (const auto &id : missing) {
            message += " " + id;
        }
        return fail(message, 3);
    }

    boost::json::value ir_value(ir);
    sanitize_deterministic(ir_value);

    std::ofstream output(options.out, std::ios::binary | std::ios::trunc);
    if (!output) {
        return fail("cannot open output: " + options.out, 1);
    }
    output << boost::json::serialize(ir_value) << '\n';
    output.close();
    if (!output) {
        return fail("failed writing output: " + options.out, 1);
    }
    return 0;
}
