/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "brookesia/gui_interface/backend.hpp"

namespace jsonui::codegen {

/**
 * One node captured from the upstream Runtime/IBackend call stream.
 *
 * The runtime resolves style refs, themes, fonts and images before pushing a node
 * into the backend, so this record is the authoritative semantic snapshot for AOT.
 */
struct TracedNode {
    uint64_t handle = 0;
    uint64_t parent = 0;
    std::string path;                       // absolute path, e.g. "/main/card/title"
    std::string id;                         // node id
    esp_brookesia::gui::Node node;          // latest props snapshot (children cleared)
    esp_brookesia::gui::Layout layout;
    esp_brookesia::gui::Placement placement;
    esp_brookesia::gui::ResolvedStyle style;
    bool has_style = false;
    std::vector<esp_brookesia::gui::Animation> animations;
    std::vector<esp_brookesia::gui::EventBinding> events;
    std::vector<uint64_t> children;
    bool top_level_screen = false;
    bool destroyed = false;
};

/**
 * IBackend implementation that records the exact call stream emitted by gui::Runtime.
 *
 * It performs no rendering and is safe to run on the host. `mount_screen` always
 * succeeds so dynamic screens are materialized and traced as well.
 */
class TraceBackend : public esp_brookesia::gui::IBackend {
public:
    TraceBackend() = default;
    ~TraceBackend() override = default;

    void set_display_size(int32_t width, int32_t height)
    {
        width_ = width;
        height_ = height;
    }

    void set_event_sink(EventSink sink) override
    {
        sink_ = std::move(sink);
    }

    esp_brookesia::gui::BackendHandle create_node(
        const esp_brookesia::gui::Node &node,
        esp_brookesia::gui::BackendHandle parent,
        std::string_view parent_path,
        std::string_view scope_root_absolute_path
    ) override;
    void destroy_node(esp_brookesia::gui::BackendHandle handle) override;
    void apply_props(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::Node &node,
        esp_brookesia::gui::PropsApplyMask mask
    ) override;
    void apply_layout(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::Layout &layout,
        esp_brookesia::gui::LayoutApplyMask mask
    ) override;
    void apply_placement(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::Placement &placement,
        esp_brookesia::gui::PlacementApplyMask mask
    ) override;
    void apply_style(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::ResolvedStyle &style,
        esp_brookesia::gui::StyleApplyMask mask
    ) override;
    void apply_debug_visual(esp_brookesia::gui::BackendHandle handle, bool enabled) override;
    void apply_animations(
        esp_brookesia::gui::BackendHandle handle,
        const std::vector<esp_brookesia::gui::Animation> &animations
    ) override;
    std::optional<esp_brookesia::gui::BackendAnimationStartResult> start_animation(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::Animation &animation,
        std::function<void()> completed_handler = {}
    ) override;
    void bind_events(
        esp_brookesia::gui::BackendHandle handle,
        const std::vector<esp_brookesia::gui::EventBinding> &events
    ) override;
    std::vector<esp_brookesia::gui::GuiDisplayInfo> list_displays() const override;
    std::vector<esp_brookesia::gui::GuiLayer> list_layers() const override;
    bool mount_screen(
        esp_brookesia::gui::BackendHandle handle,
        const esp_brookesia::gui::MountTarget &target
    ) override;
    bool unmount_screen(esp_brookesia::gui::BackendHandle handle) override;
    bool register_font_resource(const esp_brookesia::gui::RuntimeFontResource &resource) override;
    std::vector<esp_brookesia::gui::RuntimeFontResource> list_font_resources() const override;
    std::expected<esp_brookesia::gui::RuntimeImageResource, std::string> resolve_image_resource(
        esp_brookesia::gui::RuntimeImageResource resource
    ) const override;
    bool requires_preloaded_image_resource(
        const esp_brookesia::gui::RuntimeImageResource &resource
    ) const override;
    std::expected<void, std::string> preload_image_resource(
        const esp_brookesia::gui::RuntimeImageResource &resource
    ) override;
    void release_image_resource(const esp_brookesia::gui::RuntimeImageResource &resource) override;
    void process_timers() override;
    std::optional<esp_brookesia::gui::ViewFrame> get_node_frame(
        esp_brookesia::gui::BackendHandle handle
    ) const override;
    bool scroll_node_to(
        esp_brookesia::gui::BackendHandle handle,
        int32_t x,
        int32_t y,
        bool animated
    ) override;
    bool scroll_node_to_visible(esp_brookesia::gui::BackendHandle handle, bool animated) override;

    const std::map<uint64_t, TracedNode> &nodes() const
    {
        return nodes_;
    }
    const TracedNode *find(uint64_t handle) const;
    const TracedNode *find_by_path(std::string_view path) const;
    const std::vector<esp_brookesia::gui::RuntimeFontResource> &fonts() const
    {
        return fonts_;
    }

private:
    TracedNode *mutable_find(uint64_t handle);

    uint64_t next_handle_ = 1;
    int32_t width_ = 320;
    int32_t height_ = 480;
    std::map<uint64_t, TracedNode> nodes_;
    std::map<std::string, uint64_t> path_to_handle_;
    std::vector<esp_brookesia::gui::RuntimeFontResource> fonts_;
    EventSink sink_;
};

} // namespace jsonui::codegen
