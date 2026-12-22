/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/app_smart_home/app.hpp"

#include <cstdint>
#include <memory>
#include <string_view>
#include <utility>

#include "brookesia/gui_lvgl.hpp"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/lib_utils/describe_helpers.hpp"
#include "brookesia/service_helper/network/wifi.hpp"
#include "brookesia/service_manager/event/registry.hpp"
#include "brookesia/service_manager/service/manager.hpp"
#include "config.hpp"
#include "panel.hpp"
#include "private/utils.hpp"
#include "widgets/modal.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

constexpr const char *kScreenId = "smart_home_main";
constexpr const char *kOwner = "smart_home";
constexpr const char *kFeedTimer = "smart_home_feed";
constexpr int kFeedIntervalMs = 1500;

std::shared_ptr<Panel> s_panel;

lv_obj_t *create_page(lv_obj_t *parent)
{
    return s_panel ? s_panel->build(parent) : nullptr;
}

using WifiHelper = service::helper::Wifi;

struct LinkStatus {
    bool visible = false;
    bool connected = false;
};

/* Visibility mapping identical to the super launcher status bar: the indicator
 * only shows while the Wi-Fi service runs, and only reads Online when connected. */
LinkStatus link_status_from_state(std::string_view state)
{
    if (state == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralState::Connected)) {
        return {.visible = true, .connected = true};
    }
    if (state == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralState::Started) ||
            state == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralState::Connecting) ||
            state == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralState::Disconnecting)) {
        return {.visible = true, .connected = false};
    }
    return {};
}

LinkStatus link_status_from_event(std::string_view event)
{
    if (event == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralEvent::Connected)) {
        return {.visible = true, .connected = true};
    }
    if (event == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralEvent::Started) ||
            event == BROOKESIA_DESCRIBE_TO_STR(WifiHelper::GeneralEvent::Disconnected)) {
        return {.visible = true, .connected = false};
    }
    return {};
}

/* Tracks the Wi-Fi service for the sidebar link indicator. Binding, subscription
 * and queries run on the system app-task thread; service callbacks only write
 * the panel's atomic link state, which the LVGL-thread header timer applies, so
 * no LVGL object is ever touched off the LVGL thread. */
class WifiLinkWatcher {
public:
    explicit WifiLinkWatcher(std::weak_ptr<Panel> panel)
        : panel_(std::move(panel))
    {
    }

    void refresh()
    {
        if (!ensure_binding()) {
            return;
        }
        const std::weak_ptr<Panel> weak_panel = panel_;
        const bool submitted = WifiHelper::call_function_async(
                                   WifiHelper::FunctionId::GetGeneralState,
        [weak_panel](service::FunctionResult && result) {
            const auto status = !result.success || !result.has_data()
                                ? LinkStatus{.visible = true, .connected = false}
                                : link_status_from_state(result.get_data<std::string>());
            if (auto panel = weak_panel.lock()) {
                panel->set_link_state(status.visible, status.connected);
            }
        }
                               );
        if (!submitted) {
            publish({.visible = true, .connected = false});
        }
    }

    void tick()
    {
        /* Events cover every transition; the periodic query is only a safety net
         * for a service that starts or recovers after the app opened. */
        if (++tick_count_ % 4 == 0) {
            refresh();
        }
    }

    void stop()
    {
        event_connection_.disconnect_without_wait();
        binding_.release();
        publish({});
    }

private:
    void publish(const LinkStatus &status)
    {
        if (auto panel = panel_.lock()) {
            panel->set_link_state(status.visible, status.connected);
        }
    }

    bool ensure_binding()
    {
        if (binding_.is_valid()) {
            if (WifiHelper::is_running()) {
                return true;
            }
            publish({});
            return false;
        }
        if (!WifiHelper::is_available()) {
            publish({});
            return false;
        }
        binding_ = service::ServiceManager::get_instance().bind(WifiHelper::get_name().data());
        if (!binding_.is_valid() || !WifiHelper::is_running()) {
            binding_.release();
            publish({});
            return false;
        }
        if (!event_connection_.connected()) {
            const std::weak_ptr<Panel> weak_panel = panel_;
            event_connection_ = WifiHelper::subscribe_event(
                                    WifiHelper::EventId::GeneralEventHappened,
            [weak_panel](const std::string &, const std::string & event, bool) {
                if (auto panel = weak_panel.lock()) {
                    const auto status = link_status_from_event(event);
                    panel->set_link_state(status.visible, status.connected);
                }
            }
                                );
        }
        return true;
    }

    std::weak_ptr<Panel> panel_;
    service::ServiceBinding binding_;
    service::EventRegistry::SignalConnection event_connection_;
    uint32_t tick_count_ = 0;
};

class SmartHomeApp final : public system::core::IApp {
public:
    system::core::AppManifest get_manifest() const override
    {
        system::core::AppManifest manifest;
        manifest.id = "smart_home";
        manifest.name = "Smart Home";
        manifest.version = "0.8.0";
        manifest.visible = true;
        manifest.icon_id = "launcher_icon";
        manifest.icon_path = "res/images/index.json";
        manifest.resource_dir = "brookesia.json.smart_home";
        return manifest;
    }

    system::core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

    std::expected<void, std::string> on_start(system::core::AppContext &context) override
    {
        auto config = load_layout_config();
        if (!config) {
            return std::unexpected(config.error());
        }
        s_panel = std::make_shared<Panel>(std::move(*config));

        gui::lvgl::lock_thread();
        auto &registry = context.gui().screen_registry();
        jsonui_aot::screen_manager().attach_registry(&registry);
        jsonui_aot::ScreenDescriptor descriptor = jsonui_aot::make_native_screen(
                    kScreenId, kScreenId, create_page);
        /* Set the owner explicitly instead of set_owner(): set_owner transfers
         * every previous-owner screen to the new owner, which would let this
         * child app's stop_app destroy the launcher home. */
        descriptor.owner = kOwner;
        jsonui_aot::screen_manager().register_screen(std::move(descriptor));
        const bool shown = jsonui_aot::screen_manager().show(kScreenId);
        if (!shown) {
            jsonui_aot::screen_manager().destroy(kScreenId);
            jsonui_aot::screen_manager().unregister_screen(kScreenId);
            jsonui_aot::screen_manager().detach_registry();
            if (s_panel) {
                s_panel->teardown();
            }
            s_panel.reset();
            gui::lvgl::unlock_thread();
            return std::unexpected("failed to show Smart Home page");
        }
        gui::lvgl::unlock_thread();
        start_feed(context);
        link_watcher_ = std::make_unique<WifiLinkWatcher>(s_panel);
        link_watcher_->refresh();
        BROOKESIA_LOGI("Smart Home hybrid page shown: %1%", kScreenId);
        return {};
    }

    std::expected<void, std::string> on_pause(system::core::AppContext &context) override
    {
        stop_feed(context);
        gui::lvgl::lock_thread();
        close_active_modal();
        jsonui_aot::screen_manager().hide(kScreenId);
        gui::lvgl::unlock_thread();
        return {};
    }

    std::expected<void, std::string> on_resume(system::core::AppContext &context) override
    {
        gui::lvgl::lock_thread();
        jsonui_aot::screen_manager().attach_registry(&context.gui().screen_registry());
        const bool shown = jsonui_aot::screen_manager().show(kScreenId);
        gui::lvgl::unlock_thread();
        if (!shown) {
            return std::unexpected("failed to resume Smart Home page");
        }
        start_feed(context);
        if (link_watcher_) {
            link_watcher_->refresh();
        }
        return {};
    }

    std::expected<void, std::string> on_stop(system::core::AppContext &context) override
    {
        stop_feed(context);
        if (link_watcher_) {
            link_watcher_->stop();
            link_watcher_.reset();
        }
        gui::lvgl::lock_thread();
        close_active_modal();
        jsonui_aot::screen_manager().destroy(kScreenId);
        jsonui_aot::screen_manager().unregister_screen(kScreenId);
        jsonui_aot::screen_manager().detach_registry();
        if (s_panel) {
            s_panel->teardown();
        }
        gui::lvgl::unlock_thread();
        s_panel.reset();
        return {};
    }

    std::expected<void, std::string> on_timer(
        system::core::AppContext &, system::core::TimerId, std::string_view name
    ) override
    {
        /* Dispatched on the system app-task thread, not the LVGL thread. tick()
         * only writes the thread-safe store and marshals via the AsyncBridge. */
        if (s_panel && name == kFeedTimer) {
            s_panel->tick();
            if (link_watcher_) {
                link_watcher_->tick();
            }
        }
        return {};
    }

    std::expected<void, std::string> on_action(
        system::core::AppContext &, std::string_view action
    ) override
    {
        BROOKESIA_LOGI("Smart Home action: %1%", action);
        return {};
    }

private:
    void start_feed(system::core::AppContext &context)
    {
        auto timer = context.timer().start_periodic(kFeedTimer, kFeedIntervalMs);
        if (timer) {
            timer_id_ = *timer;
            timer_running_ = true;
        } else {
            BROOKESIA_LOGW("Smart Home feed timer start failed: %1%", timer.error());
        }
    }

    void stop_feed(system::core::AppContext &context)
    {
        if (timer_running_) {
            context.timer().stop(timer_id_);
            timer_running_ = false;
        }
    }

    system::core::TimerId timer_id_{};
    bool timer_running_ = false;
    std::unique_ptr<WifiLinkWatcher> link_watcher_;
};

} // namespace

system::core::AppManifest SmartHomeAppProvider::get_manifest() const
{
    return SmartHomeApp{}.get_manifest();
}

std::shared_ptr<system::core::IApp> SmartHomeAppProvider::create_app()
{
    return std::make_shared<SmartHomeApp>();
}

} // namespace esp_brookesia::app::smart_home
