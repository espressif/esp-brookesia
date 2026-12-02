/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "trace_backend.hpp"

#include <algorithm>
#include <utility>

namespace jsonui::codegen {
namespace {

using esp_brookesia::gui::BackendAnimationStartResult;
using esp_brookesia::gui::BackendHandle;
using esp_brookesia::gui::EventBinding;
using esp_brookesia::gui::GuiDisplayInfo;
using esp_brookesia::gui::GuiLayer;
using esp_brookesia::gui::Layout;
using esp_brookesia::gui::LayoutApplyMask;
using esp_brookesia::gui::MountTarget;
using esp_brookesia::gui::Node;
using esp_brookesia::gui::Placement;
using esp_brookesia::gui::PlacementApplyMask;
using esp_brookesia::gui::PropsApplyMask;
using esp_brookesia::gui::ResolvedStyle;
using esp_brookesia::gui::RuntimeFontResource;
using esp_brookesia::gui::RuntimeImageResource;
using esp_brookesia::gui::StyleApplyMask;
using esp_brookesia::gui::ViewFrame;
using esp_brookesia::gui::has_mask;

constexpr PropsApplyMask kTransformBits = PropsApplyMask::CommonTransform;
constexpr PropsApplyMask kImageBits =
    PropsApplyMask::ImageSource | PropsApplyMask::ImageInnerAlign |
    PropsApplyMask::ImageAngle | PropsApplyMask::ImageOffsetX |
    PropsApplyMask::ImageOffsetY | PropsApplyMask::ImageZoom |
    PropsApplyMask::ImagePivot | PropsApplyMask::ImageRecolor;
constexpr PropsApplyMask kTextInputBits =
    PropsApplyMask::TextInputText | PropsApplyMask::TextInputPlaceholder |
    PropsApplyMask::TextInputPassword | PropsApplyMask::TextInputMultiline |
    PropsApplyMask::TextInputMaxLength;
constexpr PropsApplyMask kRangeBits =
    PropsApplyMask::RangeValue | PropsApplyMask::RangeRange;
constexpr PropsApplyMask kDropdownBits =
    PropsApplyMask::DropdownOptions | PropsApplyMask::DropdownSelectedIndex;
constexpr PropsApplyMask kTableBits =
    PropsApplyMask::TableRows | PropsApplyMask::TableColumns | PropsApplyMask::TableCells;
constexpr PropsApplyMask kKeyboardBits =
    PropsApplyMask::KeyboardMode | PropsApplyMask::KeyboardPopovers |
    PropsApplyMask::KeyboardConfig;

template <typename T>
void copy_if_present(T &dst, const T &src)
{
    if (src.has_value()) {
        dst = src;
    }
}

} // namespace

TracedNode *TraceBackend::mutable_find(uint64_t handle)
{
    auto it = nodes_.find(handle);
    return it == nodes_.end() ? nullptr : &it->second;
}

const TracedNode *TraceBackend::find(uint64_t handle) const
{
    auto it = nodes_.find(handle);
    return it == nodes_.end() ? nullptr : &it->second;
}

const TracedNode *TraceBackend::find_by_path(std::string_view path) const
{
    auto it = path_to_handle_.find(std::string(path));
    return it == path_to_handle_.end() ? nullptr : find(it->second);
}

BackendHandle TraceBackend::create_node(
    const Node &node,
    BackendHandle parent,
    std::string_view parent_path,
    std::string_view scope_root_absolute_path
)
{
    (void)scope_root_absolute_path;

    std::string path;
    if (parent.is_valid()) {
        auto *parent_record = mutable_find(parent.value());
        path = parent_record != nullptr ? parent_record->path : std::string(parent_path);
        if (!path.empty() && path.back() != '/') {
            path += '/';
        }
        path += node.id;
    } else {
        path = "/" + node.id;
    }

    uint64_t handle = 0;
    auto existing = path_to_handle_.find(path);
    if (existing != path_to_handle_.end()) {
        handle = existing->second;
    } else {
        handle = next_handle_++;
        path_to_handle_.emplace(path, handle);
    }

    TracedNode record;
    record.handle = handle;
    record.parent = parent.value();
    record.path = path;
    record.id = node.id;
    record.node = node;
    record.node.children.clear();
    record.top_level_screen = !parent.is_valid() && node.type == esp_brookesia::gui::NodeType::Screen;
    record.destroyed = false;
    record.children.clear();
    record.has_style = false;

    nodes_[handle] = std::move(record);

    if (parent.is_valid()) {
        if (auto *parent_record = mutable_find(parent.value())) {
            std::erase(parent_record->children, handle);
            parent_record->children.push_back(handle);
        }
    }

    return BackendHandle(handle);
}

void TraceBackend::destroy_node(BackendHandle handle)
{
    auto *record = mutable_find(handle.value());
    if (record == nullptr) {
        return;
    }
    record->destroyed = true;
    if (record->parent != 0) {
        if (auto *parent_record = mutable_find(record->parent)) {
            std::erase(parent_record->children, record->handle);
        }
    }
}

void TraceBackend::apply_props(BackendHandle handle, const Node &node, PropsApplyMask mask)
{
    auto *record = mutable_find(handle.value());
    if (record == nullptr) {
        return;
    }

    auto &dst = record->node;

    if (has_mask(mask, PropsApplyMask::CommonHidden)) {
        dst.common_props.hidden = node.common_props.hidden;
    }
    if (has_mask(mask, PropsApplyMask::CommonDisabled)) {
        dst.common_props.disabled = node.common_props.disabled;
    }
    if (has_mask(mask, PropsApplyMask::CommonClickable)) {
        dst.common_props.clickable = node.common_props.clickable;
    }
    if (has_mask(mask, PropsApplyMask::CommonScrollable)) {
        dst.common_props.scrollable = node.common_props.scrollable;
    }
    if (has_mask(mask, PropsApplyMask::CommonPressLock)) {
        dst.common_props.press_lock = node.common_props.press_lock;
    }
    if (has_mask(mask, kTransformBits)) {
        dst.common_props.angle = node.common_props.angle;
        dst.common_props.zoom = node.common_props.zoom;
        dst.common_props.pivot_x = node.common_props.pivot_x;
        dst.common_props.pivot_y = node.common_props.pivot_y;
    }
    if (has_mask(mask, PropsApplyMask::LabelText)) {
        dst.label_props = node.label_props;
    }
    if (has_mask(mask, kImageBits)) {
        dst.image_props = node.image_props;
        dst.resolved_image = node.resolved_image;
    }
    if (has_mask(mask, PropsApplyMask::FrameViewConfig)) {
        dst.frame_view_props = node.frame_view_props;
    }
    if (has_mask(mask, kTextInputBits)) {
        dst.text_input_props = node.text_input_props;
    }
    if (has_mask(mask, kRangeBits)) {
        dst.range_props = node.range_props;
    }
    if (has_mask(mask, PropsApplyMask::ToggleChecked)) {
        dst.toggle_props = node.toggle_props;
    }
    if (has_mask(mask, kDropdownBits)) {
        dst.dropdown_props = node.dropdown_props;
    }
    if (has_mask(mask, kTableBits)) {
        dst.table_props = node.table_props;
    }
    if (has_mask(mask, PropsApplyMask::LinePoints)) {
        dst.line_props = node.line_props;
    }
    if (has_mask(mask, kKeyboardBits)) {
        dst.keyboard_props = node.keyboard_props;
    }
    if (has_mask(mask, PropsApplyMask::CanvasCommands)) {
        dst.canvas_props = node.canvas_props;
    }
}

void TraceBackend::apply_layout(BackendHandle handle, const Layout &layout, LayoutApplyMask mask)
{
    auto *record = mutable_find(handle.value());
    if (record == nullptr) {
        return;
    }

    auto &dst = record->layout;
    if (has_mask(mask, LayoutApplyMask::Type)) {
        dst.type = layout.type;
    }
    if (has_mask(mask, LayoutApplyMask::FlexFlow)) {
        dst.flex_flow = layout.flex_flow;
    }
    if (has_mask(mask, LayoutApplyMask::Align)) {
        dst.main_align = layout.main_align;
        dst.cross_align = layout.cross_align;
    }
    if (has_mask(mask, LayoutApplyMask::Gap)) {
        dst.gap = layout.gap;
    }
    if (has_mask(mask, LayoutApplyMask::GridTracks)) {
        dst.grid_template_columns = layout.grid_template_columns;
        dst.grid_template_rows = layout.grid_template_rows;
    }
}

void TraceBackend::apply_placement(
    BackendHandle handle,
    const Placement &placement,
    PlacementApplyMask mask
)
{
    auto *record = mutable_find(handle.value());
    if (record == nullptr) {
        return;
    }

    auto &dst = record->placement;
    if (has_mask(mask, PlacementApplyMask::Mode)) {
        dst.mode = placement.mode;
    }
    if (has_mask(mask, PlacementApplyMask::Size)) {
        dst.width = placement.width;
        dst.height = placement.height;
        dst.aspect_ratio = placement.aspect_ratio;
    }
    if (has_mask(mask, PlacementApplyMask::Position)) {
        dst.x = placement.x;
        dst.y = placement.y;
    }
    if (has_mask(mask, PlacementApplyMask::Align)) {
        dst.align = placement.align;
    }
    if (has_mask(mask, PlacementApplyMask::RelativeTo)) {
        dst.relative_to = placement.relative_to;
    }
    if (has_mask(mask, PlacementApplyMask::GridCell)) {
        dst.grid_column = placement.grid_column;
        dst.grid_row = placement.grid_row;
        dst.grid_column_span = placement.grid_column_span;
        dst.grid_row_span = placement.grid_row_span;
    }
    if (has_mask(mask, PlacementApplyMask::AlignSelf)) {
        dst.align_self = placement.align_self;
    }
    if (has_mask(mask, PlacementApplyMask::FlexGrow)) {
        dst.flex_grow = placement.flex_grow;
    }
}

void TraceBackend::apply_style(BackendHandle handle, const ResolvedStyle &style, StyleApplyMask mask)
{
    auto *record = mutable_find(handle.value());
    if (record == nullptr) {
        return;
    }

    if (mask == StyleApplyMask::All || !record->has_style) {
        record->style = style;
        record->has_style = true;
        return;
    }

    // Partial style updates only merge explicitly present optional values so the
    // full snapshot captured during creation is never clobbered by defaults.
    auto &dst = record->style;
    const auto &src = style;

    if (has_mask(mask, StyleApplyMask::Color)) {
        copy_if_present(dst.style.bg_color, src.style.bg_color);
        copy_if_present(dst.style.bg_gradient_color, src.style.bg_gradient_color);
        copy_if_present(dst.style.bg_gradient_direction, src.style.bg_gradient_direction);
        copy_if_present(dst.style.text_color, src.style.text_color);
        copy_if_present(dst.style.border_color, src.style.border_color);
        copy_if_present(dst.style.line_color, src.style.line_color);
        copy_if_present(dst.style.arc_color, src.style.arc_color);
        copy_if_present(dst.style.arc_gradient_color, src.style.arc_gradient_color);
        copy_if_present(dst.style.shadow_color, src.style.shadow_color);
        copy_if_present(dst.style.bg_main_stop, src.style.bg_main_stop);
        copy_if_present(dst.style.bg_gradient_stop, src.style.bg_gradient_stop);
        copy_if_present(dst.style.bg_gradient_opacity, src.style.bg_gradient_opacity);
    }
    if (has_mask(mask, StyleApplyMask::Font)) {
        copy_if_present(dst.style.font, src.style.font);
        copy_if_present(dst.style.font_size, src.style.font_size);
        copy_if_present(dst.style.image_font_size, src.style.image_font_size);
        copy_if_present(dst.style.text_align, src.style.text_align);
        dst.resolved_font = src.resolved_font;
    }
    if (has_mask(mask, StyleApplyMask::Border)) {
        copy_if_present(dst.style.border_width, src.style.border_width);
    }
    if (has_mask(mask, StyleApplyMask::Radius)) {
        copy_if_present(dst.style.radius, src.style.radius);
        copy_if_present(dst.style.clip_corner, src.style.clip_corner);
    }
    if (has_mask(mask, StyleApplyMask::Padding)) {
        copy_if_present(dst.style.padding, src.style.padding);
        copy_if_present(dst.style.padding_left, src.style.padding_left);
        copy_if_present(dst.style.padding_right, src.style.padding_right);
        copy_if_present(dst.style.padding_top, src.style.padding_top);
        copy_if_present(dst.style.padding_bottom, src.style.padding_bottom);
    }
    if (has_mask(mask, StyleApplyMask::Margin)) {
        copy_if_present(dst.style.margin, src.style.margin);
        copy_if_present(dst.style.margin_left, src.style.margin_left);
        copy_if_present(dst.style.margin_right, src.style.margin_right);
        copy_if_present(dst.style.margin_top, src.style.margin_top);
        copy_if_present(dst.style.margin_bottom, src.style.margin_bottom);
    }
    if (has_mask(mask, StyleApplyMask::Shadow)) {
        copy_if_present(dst.style.shadow_width, src.style.shadow_width);
        copy_if_present(dst.style.shadow_offset_x, src.style.shadow_offset_x);
        copy_if_present(dst.style.shadow_offset_y, src.style.shadow_offset_y);
    }
    if (has_mask(mask, StyleApplyMask::Opacity)) {
        copy_if_present(dst.style.opacity, src.style.opacity);
    }
    if (has_mask(mask, StyleApplyMask::Line)) {
        copy_if_present(dst.style.line_width, src.style.line_width);
        copy_if_present(dst.style.arc_width, src.style.arc_width);
        copy_if_present(dst.style.arc_opacity, src.style.arc_opacity);
        copy_if_present(dst.style.arc_gradient_segments, src.style.arc_gradient_segments);
        copy_if_present(dst.style.arc_rounded, src.style.arc_rounded);
    }
    if (has_mask(mask, StyleApplyMask::ImageOpacity)) {
        copy_if_present(dst.style.image_opacity, src.style.image_opacity);
    }
    if (has_mask(mask, StyleApplyMask::ImageRecolor)) {
        copy_if_present(dst.style.image_recolor, src.style.image_recolor);
        copy_if_present(dst.style.image_recolor_opacity, src.style.image_recolor_opacity);
    }
}

void TraceBackend::apply_debug_visual(BackendHandle handle, bool enabled)
{
    (void)handle;
    (void)enabled;
}

void TraceBackend::apply_animations(
    BackendHandle handle,
    const std::vector<esp_brookesia::gui::Animation> &animations
)
{
    if (auto *record = mutable_find(handle.value())) {
        record->animations = animations;
    }
}

std::optional<BackendAnimationStartResult> TraceBackend::start_animation(
    BackendHandle handle,
    const esp_brookesia::gui::Animation &animation,
    std::function<void()> completed_handler
)
{
    (void)handle;
    (void)animation;
    (void)completed_handler;
    return std::nullopt;
}

void TraceBackend::bind_events(BackendHandle handle, const std::vector<EventBinding> &events)
{
    if (auto *record = mutable_find(handle.value())) {
        record->events = events;
    }
}

std::vector<GuiDisplayInfo> TraceBackend::list_displays() const
{
    return {
        GuiDisplayInfo{
            .id = "Default",
            .width_px = width_,
            .height_px = height_,
            .is_default = true,
        },
    };
}

std::vector<GuiLayer> TraceBackend::list_layers() const
{
    return {GuiLayer::Default, GuiLayer::Top, GuiLayer::System, GuiLayer::Bottom};
}

bool TraceBackend::mount_screen(BackendHandle handle, const MountTarget &target)
{
    (void)handle;
    (void)target;
    return true;
}

bool TraceBackend::unmount_screen(BackendHandle handle)
{
    (void)handle;
    return true;
}

bool TraceBackend::register_font_resource(const RuntimeFontResource &resource)
{
    for (auto &font : fonts_) {
        if (font.id == resource.id) {
            font = resource;
            return true;
        }
    }
    fonts_.push_back(resource);
    return true;
}

std::vector<RuntimeFontResource> TraceBackend::list_font_resources() const
{
    return fonts_;
}

std::expected<RuntimeImageResource, std::string> TraceBackend::resolve_image_resource(
    RuntimeImageResource resource
) const
{
    return resource;
}

bool TraceBackend::requires_preloaded_image_resource(const RuntimeImageResource &resource) const
{
    (void)resource;
    return false;
}

std::expected<void, std::string> TraceBackend::preload_image_resource(
    const RuntimeImageResource &resource
)
{
    (void)resource;
    return {};
}

void TraceBackend::release_image_resource(const RuntimeImageResource &resource)
{
    (void)resource;
}

void TraceBackend::process_timers() {}

std::optional<ViewFrame> TraceBackend::get_node_frame(BackendHandle handle) const
{
    (void)handle;
    return std::nullopt;
}

bool TraceBackend::scroll_node_to(BackendHandle handle, int32_t x, int32_t y, bool animated)
{
    (void)handle;
    (void)x;
    (void)y;
    (void)animated;
    return false;
}

bool TraceBackend::scroll_node_to_visible(BackendHandle handle, bool animated)
{
    (void)handle;
    (void)animated;
    return false;
}

} // namespace jsonui::codegen
