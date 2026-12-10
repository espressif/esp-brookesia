/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <exception>
#include <expected>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "brookesia/system_core/macro_configs.h"

#if __has_include("sdkconfig.h")
#   include "sdkconfig.h"
#endif
#ifndef CONFIG_BROOKESIA_GUI_BACKEND_GSP
#   define CONFIG_BROOKESIA_GUI_BACKEND_GSP 0
#endif
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
#   include "brookesia/gui_gsp/app_host.hpp"
#endif
#include "boost/json.hpp"
#if defined(__EMSCRIPTEN__)
#include "brookesia/gui_interface/wasm/gui_task_queue.hpp"
#endif
#include "brookesia/service_manager/service/manager.hpp"
#include "brookesia/system_core/service/gui.hpp"
#include "brookesia/system_core/service/system.hpp"
#include "brookesia/system_core/service/timer.hpp"
#include "brookesia/system_core/system/system.hpp"
#include "private/path.hpp"
#include "private/runtime/host_bridge.hpp"
#if !BROOKESIA_SYSTEM_CORE_USE_JSON_GUI
#   include "private/system/json_gui_unavailable.hpp"
#endif

namespace esp_brookesia::system::core {

inline constexpr const char *APP_MODULE_NAME = "brookesia_app";
inline constexpr const char *LIFECYCLE_ON_INSTALL = "on_install";
inline constexpr const char *LIFECYCLE_ON_UNINSTALL = "on_uninstall";
inline constexpr const char *LIFECYCLE_ON_START = "on_start";
inline constexpr const char *LIFECYCLE_ON_PAUSE = "on_pause";
inline constexpr const char *LIFECYCLE_ON_RESUME = "on_resume";
inline constexpr const char *LIFECYCLE_ON_STOP = "on_stop";
inline constexpr const char *LIFECYCLE_ON_ACTION = "on_action";
inline constexpr const char *LIFECYCLE_ON_EVENT = "on_event";
inline constexpr const char *LIFECYCLE_ON_TIMER = "on_timer";
inline constexpr const char *APP_MANIFEST_FILE = "manifest.json";
inline constexpr const char *SYSTEM_GUI_TASK_GROUP = "SystemGui";
inline constexpr const char *SYSTEM_GUI_INPUT_TASK_GROUP = "SystemGuiInput";
inline constexpr const char *SYSTEM_APP_TASK_GROUP = "SystemApp";
inline constexpr const char *SYSTEM_APP_INPUT_TASK_GROUP = "SystemAppInput";
inline constexpr const char *SYSTEM_TIMER_TASK_GROUP = "SystemTimer";

extern thread_local const void *current_system_task_owner;
extern thread_local lib_utils::TaskSchedulerGroup current_system_task_group;
// See task.cpp for the rationale. True only while a native view callback runs on the GUI task
// group; stop_app/request_close_app consult it to fail fast instead of deadlocking.
extern thread_local bool in_native_view_callback;

namespace detail {

template <typename Result, typename Fn>
Result run_scheduler_task_sync(
    lib_utils::TaskScheduler &scheduler,
    const lib_utils::TaskSchedulerGroup &group,
    Fn &&fn,
    Result post_error_result
)
{
    struct SyncState {
        std::mutex mutex;
        std::condition_variable cv;
        bool started = false;
        bool finished = false;
        bool abandoned = false;
        std::optional<Result> result;
#if defined(__cpp_exceptions) && __cpp_exceptions
        std::exception_ptr exception;
#endif
    };

    auto state = std::make_shared<SyncState>();
    /* Wait through TaskScheduler::wait() so TaskScheduler::stop() and task
     * cancellation wake the waiter before join_all() rather than blocking
     * indefinitely on an uninterruptible std::future::get(). When built with
     * -fno-exceptions (opt-in on ESP-IDF via
     * BROOKESIA_SYSTEM_CORE_NO_EXCEPTIONS), the try/catch is compiled out and
     * exceptions escaping fn() terminate; builds with exceptions rethrow them
     * on the calling thread as before. */
    auto task = [state, fn = std::forward<Fn>(fn)]() mutable {
        {
            std::lock_guard<std::mutex> lock(state->mutex);
            if (state->abandoned)
            {
                return;
            }
            state->started = true;
        }
#if defined(__cpp_exceptions) && __cpp_exceptions
        try
        {
            auto value = fn();
            std::lock_guard<std::mutex> lock(state->mutex);
            state->result.emplace(std::move(value));
            state->finished = true;
        } catch (...)
        {
            std::lock_guard<std::mutex> lock(state->mutex);
            state->exception = std::current_exception();
            state->finished = true;
        }
#else
        auto value = fn();
        {
            std::lock_guard<std::mutex> lock(state->mutex);
            state->result.emplace(std::move(value));
            state->finished = true;
        }
#endif
        state->cv.notify_one();
    };
    lib_utils::TaskScheduler::TaskId task_id = 0;
    if (!scheduler.post(std::move(task), &task_id, group)) {
        return std::move(post_error_result);
    }
    (void)scheduler.wait(task_id, -1);

    std::unique_lock<std::mutex> lock(state->mutex);
    if (!state->finished) {
        if (!state->started) {
            state->abandoned = true;
            return std::move(post_error_result);
        }
        // Task is already executing on another worker; wait until fn()
        // finishes so any stack references captured by fn stay valid.
        state->cv.wait(lock, [&state]() {
            return state->finished;
        });
    }
#if defined(__cpp_exceptions) && __cpp_exceptions
    if (state->exception) {
        std::rethrow_exception(state->exception);
    }
#endif
    if (state->result.has_value()) {
        return std::move(*state->result);
    }
    return std::move(post_error_result);
}

} // namespace detail

class System::Impl {
public:
    struct AppRecord {
        AppInfo info;
        AppGuiDescriptor gui_descriptor;
        std::shared_ptr<IApp> native_app;
        std::unique_ptr<AppContext> context;
        std::optional<gui::DocumentId> document_id;
        std::optional<runtime::AppId> runtime_app_id;
        std::vector<gui::ScopedConnection> action_connections;
        std::set<std::string> action_connection_keys;
        std::vector<std::string> registered_image_resource_ids;
        std::vector<std::string> registered_font_resource_ids;
        std::string registered_icon_resource_id;
        struct TimerRecord {
            std::string name;
            bool periodic = false;
        };
        std::map<TimerId, TimerRecord> timers;
        bool runtime_loaded = false;
        bool runtime_started = false;
        bool preload_dom = false;
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
        struct GspCallbackGate {
            std::mutex mutex;
            Impl *impl = nullptr;
        };
        struct GspEventTarget {
            std::shared_ptr<GspCallbackGate> gate;
            AppId app_id = INVALID_APP_ID;
            std::shared_ptr<std::atomic<uint64_t>> epoch;
        };
        std::unique_ptr<gui::gsp::AppHost> gsp_host;
        std::shared_ptr<const gui::gsp::BundleContract> gsp_suspended_contract;
        std::shared_ptr<std::atomic<uint64_t>> gsp_epoch;
        std::shared_ptr<GspEventTarget> gsp_event_target;
        uint16_t gsp_current_scene = 0;
        bool gsp_scene_known = false;
        bool gsp_suspended = false;
        std::vector<SystemHostBridge::GspUpdate> gsp_scene_updates;
#endif
    };

    struct PendingTimer {
        AppId app_id = INVALID_APP_ID;
        TimerId timer_id = INVALID_TIMER_ID;
        std::string name;
    };

    struct PendingBindingBuffer {
        std::vector<gui::BindingValueUpdate> updates;
        std::map<std::string, std::size_t> indexes;
        bool flush_posted = false;
    };

    struct TransientOverlayRecord {
        gui::DocumentId document_id;
        gui::TransientMountId mount_id;
        std::chrono::steady_clock::time_point shown_at;
    };

    struct KeyboardRequestRecord {
        KeyboardRequestId request_id = INVALID_KEYBOARD_REQUEST_ID;
        AppId app_id = INVALID_APP_ID;
        KeyboardResultHandler handler;
    };

    struct MessageDialogRequestRecord {
        MessageDialogRequestId request_id = INVALID_MESSAGE_DIALOG_REQUEST_ID;
        AppId app_id = INVALID_APP_ID;
        MessageDialogOptions options;
        MessageDialogResultHandler handler;
    };

    explicit Impl(System &owner);

    bool is_current_task_group(std::string_view group) const;
    bool is_current_task_domain(std::string_view group) const;
    lib_utils::TaskSchedulerGroupConfig make_task_group_config(
        const lib_utils::TaskSchedulerGroup &group,
        bool use_gui_thread_guard = false,
        bool use_gui_runtime_gate = false,
        bool use_app_callback_gate = false
    );
    bool configure_task_groups();
    bool should_schedule_app_task() const;
    bool should_defer_gui_task(std::string_view group) const;
    void execute_task_with_group_context(
        const lib_utils::TaskSchedulerGroup &group,
        lib_utils::TaskScheduler::OnceTask task
    );
    std::expected<void, std::string> post_task(
        const lib_utils::TaskSchedulerGroup &group,
        lib_utils::TaskScheduler::OnceTask task,
        bool allow_inline_execution = true
    );
    std::expected<GuiBatchResult, std::string> execute_gui_batch_now(
        AppId app_id,
        const std::vector<GuiBatchCommand> &commands
    );
    template <typename Result, typename Fn>
    Result run_task_sync(
        const lib_utils::TaskSchedulerGroup &group,
        Fn &&fn,
        Result post_error_result
    )
    {
        if (is_current_task_domain(group) || !task_scheduler_ || !task_scheduler_->is_running()) {
            return fn();
        }

#if defined(__EMSCRIPTEN__)
        if (esp_brookesia::gui::wasm::is_gui_task_blocked()) {
            return std::move(post_error_result);
        }
        std::optional<Result> direct_result;
        execute_task_with_group_context(
            group,
        [&direct_result, fn = std::forward<Fn>(fn)]() mutable {
            direct_result.emplace(fn());
        }
        );
        if (direct_result.has_value()) {
            return std::move(*direct_result);
        }
        return std::move(post_error_result);
#endif

        return detail::run_scheduler_task_sync<Result>(
                   *task_scheduler_, group, std::forward<Fn>(fn), std::move(post_error_result)
               );
    }

    std::expected<void, std::string> post_gui_task(
        lib_utils::TaskScheduler::OnceTask task,
        bool allow_inline_execution = true
    );
    std::expected<void, std::string> post_gui_input_task(lib_utils::TaskScheduler::OnceTask task);

    std::expected<void, std::string> enqueue_gui_binding_update(
        AppId app_id,
        std::string_view absolute_path,
        std::string_view key,
        std::string value
    );
    std::expected<void, std::string> enqueue_gui_binding_updates(
        AppId app_id,
        std::vector<gui::BindingValueUpdate> updates
    );
    void flush_pending_gui_bindings(AppId app_id);
    void clear_pending_gui_bindings(AppId app_id);
    gui::Runtime::ActionHandler make_app_action_forwarder(AppId app_id);
    std::expected<void, std::string> subscribe_gui_action_now(AppId app_id, std::string action);
    std::expected<void, std::string> subscribe_gui_actions_now(AppId app_id, const std::vector<std::string> &actions);

    std::expected<std::shared_ptr<AppRecord>, std::string> get_record(AppId app_id);
    std::expected<std::shared_ptr<const AppRecord>, std::string> get_record(AppId app_id) const;
    std::vector<std::shared_ptr<AppRecord>> snapshot_app_records() const;
    bool has_manifest(std::string_view manifest_id) const;
    std::optional<AppId> runtime_owner(runtime::AppId runtime_app_id) const;
    void cleanup_app_transient_resources(AppRecord &record);

    std::expected<void, std::string> ensure_runtime_initialized();
    std::expected<void, std::string> ensure_gui_loaded(AppRecord &record, bool enable_idle_warm = true);
    std::expected<void, std::string> ensure_gsp_loaded(AppRecord &record);
    std::expected<void, std::string> stop_gsp_session(AppRecord &record);
    std::expected<void, std::string> apply_runtime_gsp_update(
        runtime::AppId runtime_app_id, const SystemHostBridge::GspUpdate &update
    );
    bool gsp_session_running(const AppRecord &record) const;
    bool any_gsp_session_running() const;
    bool gsp_shell_session_running() const;
    std::expected<void, std::string> stop_gsp_shell_session();
    void detach_gsp_shell_callbacks();
    std::expected<void, std::string> hold_gsp_display_devices();
    void release_gsp_display_devices();
    void detach_gsp_callbacks();
    void abandon_system_references();
    bool discard_app_record(AppId app_id);
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    void dispatch_gsp_event(AppId app_id, const esp_gsp_event_t *event, uint64_t epoch);
    static void forward_gsp_event(esp_gsp_handle_t gsp, const esp_gsp_event_t *event, void *user_ctx);
#endif
    std::expected<void, std::string> prepare_installed_app_gui(AppRecord &record);
    void release_app_gui_presentation(AppRecord &record);
    void cleanup_stopped_app_gui(AppRecord &record);
    std::expected<void, std::string> rollback_installed_app_gui(AppRecord &record);
    std::expected<void, std::string> unload_gui(AppRecord &record);
    std::expected<void, std::string> enable_live_preview_for_document(
        gui::DocumentId document_id,
        const gui::LivePreviewOptions &options
    );
    bool disable_live_preview_for_document(gui::DocumentId document_id);
    void remove_live_preview_document(gui::DocumentId document_id);
    void poll_live_preview_documents();
    void stop_live_preview_poll();
    void stop_live_preview_poll_if_idle();
    bool ensure_live_preview_poll_started();
    void unregister_app_gui_resources(AppRecord &record);
    std::expected<void, std::string> register_app_gui_resources(AppRecord &record);
    void unregister_app_icon_resource(AppRecord &record);
    std::expected<void, std::string> register_app_icon_resource(AppRecord &record);
    std::string resolve_app_resource_dir(const AppManifest &manifest) const;
    std::string resolve_app_resource_path(const AppManifest &manifest, std::string_view path) const;
    void cancel_app_timers(AppRecord &record);
    std::expected<void, std::string> call_runtime_lifecycle(
        AppRecord &record,
        std::string_view function_name,
        const runtime::NativeArgs &args = {}
    );
    std::expected<void, std::string> ensure_runtime_loaded(AppRecord &record);
    void unload_runtime(AppRecord &record);
    std::expected<void, std::string> dispatch_action(
        AppId app_id,
        std::string action,
        std::string path = {},
        std::string payload_json = {}
    );
    std::expected<void, std::string> dispatch_event(
        AppId app_id,
        std::string service_name,
        std::string event_name,
        std::string items_json
    );
    std::expected<void, std::string> dispatch_timer(AppId app_id, TimerId timer_id, std::string name);
    std::expected<void, std::string> install_unpacked_apps();
    std::expected<void, std::string> initialize_storage_layout();
    void load_gui_preferences();
    void persist_gui_theme_preference(std::string_view theme_id);
    void persist_gui_language_preference(std::string_view language);
    std::expected<void, std::string> save_gui_theme_preference(std::string_view theme_id);
    std::expected<void, std::string> save_gui_language_preference(std::string_view language);
    GuiThemeLanguage get_gui_theme_language_snapshot() const;
    void set_gui_theme_snapshot(std::string_view theme_id);
    void set_gui_language_snapshot(std::string_view language);
    std::expected<void, std::string> ensure_standard_storage_dirs();
    std::expected<AppStoragePaths, std::string> ensure_app_storage_paths(std::string_view manifest_id);
    std::expected<Path, std::string> get_default_install_apps_root() const;
    std::vector<Path> get_app_scan_roots() const;
    bool is_managed_app_directory(const Path &path) const;
    std::string get_system_storage_dir() const;
    std::expected<Path, std::string> resolve_storage_location_path(
        AppId app_id,
        const StorageFileLocation &location,
        bool ensure_base
    );
    std::expected<std::string, std::string> resolve_storage_file_path(
        AppId app_id,
        const StorageFileLocation &location
    );
    std::expected<void, std::string> show_startup_overlay();
    void hide_startup_overlay();
    std::expected<std::optional<TransientOverlayRecord>, std::string> show_app_launch_transition(
        const AppRecord &record,
        const System::AppStartOptions &options
    );
    void hide_transient_overlay(std::optional<TransientOverlayRecord> &record);

    System &owner_;
    mutable std::mutex mutex_;
    mutable std::mutex timer_mutex_;
    // Serializes all access to AppRecord::timers. Held across the timer
    // registration + map insertion so a delayed/periodic timer that fires
    // immediately (on the timer/app task) cannot observe the map before the
    // entry is inserted, and to prevent concurrent map mutation from HTTP/
    // worker threads and the app task.
    mutable std::recursive_mutex timer_map_mutex_;
    mutable std::mutex gui_binding_mutex_;
    mutable std::mutex app_records_mutex_;
    mutable std::recursive_mutex app_callback_mutex_;
    mutable std::recursive_mutex gui_runtime_mutex_;
    Config config_;
    std::string system_type_ = BROOKESIA_SYSTEM_CORE_DEFAULT_SYSTEM_TYPE;
    gui::Environment environment_;
#if BROOKESIA_SYSTEM_CORE_USE_JSON_GUI
    std::unique_ptr<gui::Runtime> gui_runtime_;
#else
    std::unique_ptr<JsonGuiUnavailable> gui_runtime_;
#endif
    ScreenRegistry screen_registry_;
    void *gsp_panel_ = nullptr;
    void *gsp_touch_ = nullptr;
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    std::shared_ptr<hal::InterfaceHandle<hal::display::PanelIface>> gsp_panel_owner_;
    std::shared_ptr<hal::InterfaceHandle<hal::display::TouchIface>> gsp_touch_owner_;
    std::shared_ptr<IApp> gsp_shell_app_;
    AppId gsp_shell_app_id_ = INVALID_APP_ID;
    service::ServiceBinding gsp_sntp_binding_;
    bool gsp_stopping_ = false;
    bool gsp_launching_app_ = false;

    AppId gsp_home_app_id() const
    {
        return launcher_app_id_ != INVALID_APP_ID ? launcher_app_id_ : gsp_shell_app_id_;
    }
#endif
    std::optional<gui::IBackend::ThreadGuard> gui_thread_guard_;
    std::shared_ptr<SystemHostBridge> host_bridge_;
    std::shared_ptr<runtime::RuntimeFunctionBridge> runtime_function_bridge_;
    std::unique_ptr<runtime::Runtime> runtime_;
    std::shared_ptr<lib_utils::TaskScheduler> task_scheduler_;
    std::shared_ptr<SystemService> system_service_;
    std::shared_ptr<GuiService> gui_service_;
    std::shared_ptr<TimerService> timer_service_;
    service::ServiceBinding system_service_binding_;
    service::ServiceBinding gui_service_binding_;
    service::ServiceBinding timer_service_binding_;
#if defined(ESP_PLATFORM) && CONFIG_BROOKESIA_SYSTEM_CORE_ENABLE_USB_BRIDGE
    // Keep the USB service bound for the lifetime of system core. Registering
    // the bridge only makes the callbacks available; ServiceManager starts a
    // service only while it has an active binding to it.
    service::ServiceBinding usb_service_binding_;
#endif
    std::map<AppId, std::shared_ptr<AppRecord>> apps_;
    std::map<std::string, AppId> manifest_id_to_app_;
    std::map<KeyboardRequestId, KeyboardRequestRecord> keyboard_requests_;
    std::map<MessageDialogRequestId, MessageDialogRequestRecord> message_dialog_requests_;
    size_t modal_result_notification_depth_ = 0;
    std::vector<MessageDialogRequestId> queued_message_dialog_requests_;
    std::optional<MessageDialogRequestId> active_message_dialog_request_id_;
    std::map<std::string, AppId> image_resource_owners_;
    std::map<std::string, AppId> font_resource_owners_;
    std::map<runtime::AppId, AppId> runtime_to_app_;
    std::map<AppId, PendingBindingBuffer> pending_gui_bindings_;
    // v1.8 section 3.1 flush-apply probe. Written on the SystemGui worker inside
    // flush_pending_gui_bindings(), read by the perf harness between phases, so
    // atomics rather than the binding mutex: the counter must stay readable from a
    // task that never touches the GUI path.
#if BROOKESIA_SYSTEM_CORE_GUI_BINDING_PROBE
    std::atomic<uint64_t> gui_binding_flush_count_ {0};
    std::atomic<uint64_t> gui_binding_apply_us_{0};
    std::atomic<uint64_t> gui_binding_applied_updates_{0};
#endif
    std::set<gui::DocumentId::Value> live_preview_document_ids_;
    std::optional<lib_utils::TaskSchedulerTaskId> live_preview_poll_task_id_;
    StorageLayout storage_layout_;
    std::map<std::string, AppStoragePaths> app_storage_paths_cache_;
    GuiThemeLanguage gui_theme_language_snapshot_ {
        .theme_id = "default",
        .language = "en",
    };
    std::optional<std::string> stored_theme_id_;
    std::optional<std::string> stored_language_;
    AppId next_app_id_ = 1;
    KeyboardRequestId next_keyboard_request_id_ = 1;
    MessageDialogRequestId next_message_dialog_request_id_ = 1;
    AppId active_app_id_ = INVALID_APP_ID;
    AppId launcher_app_id_ = INVALID_APP_ID;
    std::vector<AppId> foreground_stack_;
    std::vector<PendingTimer> pending_timers_;
    std::optional<TransientOverlayRecord> startup_overlay_;
    bool initialized_ = false;
    bool started_ = false;
    bool runtime_initialized_ = false;
    bool gui_preferences_restoring_ = false;
    bool gui_preferences_restored_ = false;

};

} // namespace esp_brookesia::system::core
