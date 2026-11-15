/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0 */
#pragma once

#include <atomic>
#include <expected>
#include <span>
#include <string>
#include <string_view>

#include "brookesia/system_core/app/iapp.hpp"

namespace esp_brookesia {
namespace perf_eval {

// v1.8 section 2.2 App C/D require the binding path to be driven the way a real
// product drives it: through an installed app whose GUI document the System binding
// queue resolves via record.document_id. The carrier's own load_json document has no
// app record, so binding pushes against it are silently dropped by flush. This app
// owns a separate document loaded from the same embedded root.json, mounted on the
// /debug screen, and exposes its running state to the harness once started.
//
// GSP build: the same app presents the perf_eval settings bundle
// (GuiRootKind::GspBundle + gui_runtime_config, the GspSystemShellApp pattern),
// and on_action() timestamps the framework-dispatched GSP events (SCENE_CHANGED
// and CALL) so the GSP drivers can measure scene_ack and input dispatch without
// touching the system-owned session callback. The callback runs on the system's
// app task group and only stamps atomics (no blocking, no session calls).
class PerfEvalApp : public esp_brookesia::system::core::IApp {
public:
    PerfEvalApp() = default;
    ~PerfEvalApp() override = default;

    esp_brookesia::system::core::AppManifest get_manifest() const override;
    esp_brookesia::system::core::AppGuiDescriptor get_gui_descriptor() const override;

    std::expected<void, std::string> on_start(
        esp_brookesia::system::core::AppContext &context) override;
    std::expected<void, std::string> on_stop(
        esp_brookesia::system::core::AppContext &context) override;

#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    std::expected<void, std::string> on_action(
        esp_brookesia::system::core::AppContext &context, std::string_view action) override;
    std::span<const std::byte> gui_bundle() const override;
    const void *gui_runtime_config() const override;

    // GSP event stamps (all relaxed atomics; 0 = nothing seen yet). The GSP
    // drivers read these from the carrier task while the app task writes them.
    struct GspEventProbe {
        std::atomic<int64_t> last_scene_changed_us{0};
        std::atomic<uint32_t> last_scene_id{0};
        std::atomic<uint32_t> scene_changed_count{0};
        std::atomic<int64_t> last_action_us{0};
        std::atomic<uint32_t> last_action_scene{0};
        std::atomic<uint32_t> last_action_id{0};
        std::atomic<uint32_t> action_count{0};
    };

    // Non-const: the GSP drivers clear/stamp the probe fields between
    // measurements while the app task writes the event timestamps.
    GspEventProbe &gsp_probe()
    {
        return probe_;
    }
#endif

    bool is_running() const
    {
        return running_.load(std::memory_order_acquire);
    }

    void set_document(const std::string &root_json, const std::string &resource_dir)
    {
        root_json_ = root_json;
        resource_dir_ = resource_dir;
    }

private:
    std::atomic<bool> running_{false};
    std::string root_json_;
    std::string resource_dir_;
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    GspEventProbe probe_;
#endif
};

} // namespace perf_eval
} // namespace esp_brookesia
