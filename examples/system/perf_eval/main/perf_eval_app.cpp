/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0 */
#include "perf_eval_app.hpp"

#include <cstdlib>

#include "esp_log.h"
#include "esp_timer.h"

#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
#include "perf_eval_settings_gsp.h"
#endif

using esp_brookesia::system::core::AppManifest;
using esp_brookesia::system::core::AppGuiDescriptor;
using esp_brookesia::system::core::AppContext;
using esp_brookesia::system::core::AppKind;
using esp_brookesia::system::core::GuiRootKind;
using esp_brookesia::system::core::GuiAppLayer;

namespace esp_brookesia {
namespace perf_eval {

static const char *APP_TAG = "perf_eval_app";

AppManifest PerfEvalApp::get_manifest() const
{
    AppManifest manifest;
    manifest.id = "perf_eval_bench";
    manifest.name = "Perf Eval Bench";
    manifest.version = "0.1.0";
    manifest.kind = AppKind::Native;
    manifest.visible = false;
    // Absolute path so resolve_app_resource_dir() passes it through untouched; the
    // littlefs corpus is materialised by the harness, not installed under the
    // framework's app storage root.
    manifest.resource_dir = resource_dir_;
    return manifest;
}

AppGuiDescriptor PerfEvalApp::get_gui_descriptor() const
{
    AppGuiDescriptor descriptor;
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    // The GSP carrier presents the compiled settings bundle; an empty root and
    // no JSON screen flows (the bundle's scenes replace them).
    descriptor.root_kind = GuiRootKind::GspBundle;
    descriptor.root = {};
    descriptor.screen_flows = {};
#else
    descriptor.root_kind = GuiRootKind::JsonString;
    descriptor.root = root_json_;
    descriptor.screen_flows.push_back({
        .screen_flow = "settings_content",
        .layer = GuiAppLayer::AppDefault,
        .mount_mode = esp_brookesia::gui::MountStackMode::Replace,
        .z_order = 0,
    });
#endif
    return descriptor;
}

std::expected<void, std::string> PerfEvalApp::on_start(AppContext &)
{
    // start_screen_flow already mounted the flow's initial screen (settings_home)
    // before on_start runs. The harness moves this document to /debug through
    // System::gui_trigger_screen_flow with the wildcard settings.open.debug action;
    // the flow JSON only declares that transition with from: [], so no document id
    // is needed here and none is exposed to apps either.
    running_.store(true, std::memory_order_release);
    ESP_LOGI(APP_TAG, "started; settings_content flow live on app document");
    return {};
}

std::expected<void, std::string> PerfEvalApp::on_stop(AppContext &)
{
    running_.store(false, std::memory_order_release);
    return {};
}

#if CONFIG_BROOKESIA_GUI_BACKEND_GSP

std::expected<void, std::string> PerfEvalApp::on_action(AppContext &, std::string_view action)
{
    // Framework-dispatched GSP events, parsed the same way gui.cpp formats
    // them: SCENE_CHANGED arrives as "scene:<id>" and CALL as
    // "<scene>:<action>:<arg>". Timestamps only — the drivers own the clocks.
    const int64_t now = esp_timer_get_time();
    if (action.rfind("scene:", 0) == 0) {
        probe_.last_scene_id.store(
            static_cast<uint32_t>(std::strtoul(action.substr(6).data(), nullptr, 10)),
            std::memory_order_relaxed);
        probe_.last_scene_changed_us.store(now, std::memory_order_relaxed);
        probe_.scene_changed_count.fetch_add(1, std::memory_order_relaxed);
        return {};
    }
    const size_t first = action.find(':');
    const size_t second = (first == std::string_view::npos) ? first : action.find(':', first + 1);
    if (first != std::string_view::npos && second != std::string_view::npos) {
        probe_.last_action_scene.store(
            static_cast<uint32_t>(std::strtoul(action.substr(0, first).data(), nullptr, 10)),
            std::memory_order_relaxed);
        probe_.last_action_id.store(
            static_cast<uint32_t>(std::strtoul(action.substr(first + 1, second - first - 1).data(),
                                               nullptr, 10)),
            std::memory_order_relaxed);
        probe_.last_action_us.store(now, std::memory_order_relaxed);
        probe_.action_count.fetch_add(1, std::memory_order_relaxed);
    }
    return {};
}

std::span<const std::byte> PerfEvalApp::gui_bundle() const
{
    const auto config = *static_cast<const esp_gsp_config_t *>(gui_runtime_config());
    return {reinterpret_cast<const std::byte *>(config.bundle), config.bundle_size};
}

const void *PerfEvalApp::gui_runtime_config() const
{
    static const auto config = gsp_perf_eval_settings_config();
    return &config;
}

#endif // CONFIG_BROOKESIA_GUI_BACKEND_GSP

} // namespace perf_eval
} // namespace esp_brookesia
