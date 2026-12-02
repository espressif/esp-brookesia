/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "brookesia/system_core/macro_configs.h"
#if !BROOKESIA_SYSTEM_CORE_SYSTEM_ENABLE_DEBUG_LOG
#   define BROOKESIA_LOG_DISABLE_DEBUG_TRACE 1
#endif
#include "brookesia/lib_utils/function_guard.hpp"
#include "brookesia/system_core/app/package.hpp"
#include "private/app/service_requirement.hpp"
#include "private/filesystem.hpp"
#include "private/utils.hpp"
#include "private/heap_trace.hpp"
#include "private/runtime/call_context.hpp"
#include "private/system/impl.hpp"
#include "brookesia/service_manager/dataflow/registry.hpp"
#include "brookesia/service_manager/service/manager.hpp"

#if BROOKESIA_SYSTEM_CORE_ENABLE_PROFILE_LOG
#   define SYSTEM_CORE_PROFILE_LOGI(...) BROOKESIA_LOGI(__VA_ARGS__)
#else
#   define SYSTEM_CORE_PROFILE_LOGI(...) do { if (false) { BROOKESIA_LOGI(__VA_ARGS__); } } while (0)
#endif

namespace esp_brookesia::system::core {

namespace {

using SteadyClock = std::chrono::steady_clock;
using SteadyTimePoint = SteadyClock::time_point;

template<typename RuntimeAppId>
void release_runtime_dataflow_operations(const std::optional<RuntimeAppId> &runtime_app_id)
{
    if (!runtime_app_id.has_value()) {
        return;
    }

    auto &service_manager = service::ServiceManager::get_instance();
    if (!service_manager.is_initialized()) {
        return;
    }
    service_manager.get_dataflow_registry().release_operations_for_owner(std::to_string(*runtime_app_id));
}

int64_t elapsed_ms_since(SteadyTimePoint started_at, SteadyTimePoint ended_at = SteadyClock::now())
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(ended_at - started_at).count();
}

} // namespace


namespace {

std::filesystem::path normalize_filesystem_path(const std::filesystem::path &path)
{
    return path.lexically_normal();
}

esp_brookesia::lib_utils::ScreenLayer to_screen_layer(GuiAppLayer layer)
{
    switch (layer) {
    case GuiAppLayer::SystemBottom:
        return esp_brookesia::lib_utils::ScreenLayer::SystemBottom;
    case GuiAppLayer::AppTop:
    case GuiAppLayer::SystemTop:
        return esp_brookesia::lib_utils::ScreenLayer::AppTop;
    case GuiAppLayer::AppDefault:
    default:
        return esp_brookesia::lib_utils::ScreenLayer::AppDefault;
    }
}

std::expected<gui::MountTarget, std::string> map_manifest_target(AppKind kind, const GuiScreenFlowEntry &entry)
{
    if (kind == AppKind::Runtime &&
            (entry.layer == GuiAppLayer::SystemBottom || entry.layer == GuiAppLayer::SystemTop)) {
        return std::unexpected("Runtime app screen flows can only use AppDefault or AppTop layers");
    }
    if (kind == AppKind::Runtime && entry.mount_mode != gui::MountStackMode::Replace) {
        return std::unexpected("Runtime app screen flows can only use Replace mount mode");
    }
    if (kind == AppKind::Runtime &&
            (entry.z_order < 0 || entry.z_order > BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER)) {
        return std::unexpected(
                   "Runtime app screen flow z_order must be in range 0.." +
                   std::to_string(BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER)
               );
    }

    gui::GuiLayer layer = gui::GuiLayer::Default;
    switch (entry.layer) {
    case GuiAppLayer::SystemBottom:
        layer = gui::GuiLayer::Bottom;
        break;
    case GuiAppLayer::AppDefault:
        layer = gui::GuiLayer::Default;
        break;
    case GuiAppLayer::AppTop:
        layer = gui::GuiLayer::Top;
        break;
    case GuiAppLayer::SystemTop:
        layer = gui::GuiLayer::System;
        break;
    default:
        return std::unexpected("Unsupported app GUI layer");
    }

    return gui::MountTarget{
        .display_id = {},
        .layer = layer,
        .mount_mode = entry.mount_mode,
        .z_order = entry.z_order,
    };
}

std::expected<void, std::string> validate_gui_descriptor(AppKind kind, const AppGuiDescriptor &descriptor)
{
    if (descriptor.root_kind == GuiRootKind::GspBundle) {
        if (!descriptor.screen_flows.empty()) {
            return std::unexpected("GSP bundle GUI does not use JSON screen flows");
        }
        if (kind == AppKind::Native) {
            if (!descriptor.root.empty()) {
                return std::unexpected("Native GSP bundle GUI does not use a package bundle path");
            }
            return {};
        }
        if (descriptor.root.empty()) {
            return std::unexpected("Runtime GSP bundle GUI requires a bundle path");
        }
        return {};
    }
    if ((descriptor.root_kind == GuiRootKind::None) && !descriptor.screen_flows.empty()) {
        return std::unexpected("App GUI descriptor without a root cannot declare screen flows");
    }
    if ((descriptor.root_kind != GuiRootKind::None) && descriptor.screen_flows.empty()) {
        return std::unexpected("App GUI descriptor with a root must declare at least one screen flow");
    }
    for (const auto &entry : descriptor.screen_flows) {
        auto target = map_manifest_target(kind, entry);
        if (!target) {
            return std::unexpected(target.error());
        }
    }
    return {};
}

void normalize_app_manifest(AppManifest &manifest)
{
    if (manifest.name.empty()) {
        manifest.name = resolve_app_display_name(manifest, "en");
    }
}

std::string get_lifecycle_app_name(const AppInfo &info)
{
    auto name = resolve_app_display_name(info.manifest, "en");
    if (!name.empty()) {
        return name;
    }
    if (!info.manifest.id.empty()) {
        return info.manifest.id;
    }
    return "App";
}

void show_lifecycle_error_dialog(
    System &system,
    const AppInfo &info,
    std::string_view action,
    std::string_view lifecycle,
    std::string_view error
)
{
    MessageDialogOptions options{
        .text = "Failed to " + std::string(action) + " " + get_lifecycle_app_name(info),
        .informative_text = std::string(lifecycle) + ": " + std::string(error),
        .icon = MessageDialogIcon::Warning,
        .buttons = {
            MessageDialogButton{
                .text = "Close",
                .role = MessageDialogButtonRole::Accept,
            },
        },
        .auto_close_ms = 3000,
    };
    auto dialog_result = system.show_system_message_dialog(std::move(options));
    if (!dialog_result) {
        BROOKESIA_LOGW(
            "Failed to show lifecycle error dialog: app_id(%1%), lifecycle(%2%), error(%3%)",
            info.app_id,
            lifecycle,
            dialog_result.error()
        );
    }
}

void show_service_requirement_error_dialog(System &system, const AppInfo &info, std::string_view error)
{
    MessageDialogOptions options{
        .text = "Unable to start " + get_lifecycle_app_name(info),
        .informative_text = std::string(error),
        .icon = MessageDialogIcon::Warning,
        .buttons = {
            MessageDialogButton{
                .text = "Close",
                .role = MessageDialogButtonRole::Accept,
            },
        },
        .auto_close_ms = 0,
    };
    auto dialog_result = system.show_system_message_dialog(std::move(options));
    if (!dialog_result) {
        BROOKESIA_LOGW(
            "Failed to show service requirement dialog: app_id(%1%), error(%2%)",
            info.app_id,
            dialog_result.error()
        );
    }
}

} // namespace

std::expected<std::shared_ptr<System::Impl::AppRecord>, std::string> System::Impl::get_record(AppId app_id)
{
    std::lock_guard lock(app_records_mutex_);
    auto it = apps_.find(app_id);
    if (it == apps_.end()) {
        return std::unexpected("App not found");
    }
    return it->second;
}


std::expected<std::shared_ptr<const System::Impl::AppRecord>, std::string> System::Impl::get_record(AppId app_id) const
{
    std::lock_guard lock(app_records_mutex_);
    auto it = apps_.find(app_id);
    if (it == apps_.end()) {
        return std::unexpected("App not found");
    }
    return std::shared_ptr<const AppRecord>(it->second);
}

std::vector<std::shared_ptr<System::Impl::AppRecord>> System::Impl::snapshot_app_records() const
{
    std::lock_guard lock(app_records_mutex_);
    std::vector<std::shared_ptr<AppRecord>> records;
    records.reserve(apps_.size());
    for (const auto &[_, record] : apps_) {
        records.push_back(record);
    }
    return records;
}

bool System::Impl::has_manifest(std::string_view manifest_id) const
{
    std::lock_guard lock(app_records_mutex_);
    return manifest_id_to_app_.contains(std::string(manifest_id));
}

std::optional<AppId> System::Impl::runtime_owner(runtime::AppId runtime_app_id) const
{
    std::lock_guard lock(app_records_mutex_);
    auto it = runtime_to_app_.find(runtime_app_id);
    return it == runtime_to_app_.end() ? std::nullopt : std::optional<AppId>(it->second);
}

void System::Impl::cleanup_app_transient_resources(AppRecord &record)
{
    const auto app_id = record.info.app_id;
    owner_.on_hide_app_loading(app_id);

    std::vector<KeyboardRequestId> keyboard_request_ids;
    for (const auto &[request_id, keyboard] : keyboard_requests_) {
        if (keyboard.app_id == app_id) {
            keyboard_request_ids.push_back(request_id);
        }
    }
    for (const auto request_id : keyboard_request_ids) {
        auto result = owner_.hide_app_keyboard(app_id, request_id);
        if (!result) {
            BROOKESIA_LOGW(
                "Failed to close app keyboard during cleanup: app_id(%1%), request_id(%2%), error(%3%)",
                app_id,
                request_id,
                result.error()
            );
        }
    }

    owner_.close_message_dialogs_for_app(app_id);
    cancel_app_timers(record);
}


std::expected<void, std::string> System::Impl::dispatch_action(
    AppId app_id,
    std::string action,
    std::string path,
    std::string payload_json
)
{
    auto record_result = get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (record.info.manifest.kind == AppKind::Native) {
        if (!record.native_app || !record.context) {
            return std::unexpected("Native app is not available");
        }
        return record.native_app->on_action(*record.context, action);
    }

    return call_runtime_lifecycle(
               record,
               LIFECYCLE_ON_ACTION,
    {std::move(action), std::move(path), std::move(payload_json)}
           );
}


std::expected<void, std::string> System::Impl::dispatch_event(
    AppId app_id,
    std::string service_name,
    std::string event_name,
    std::string items_json
)
{
    auto record_result = get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (record.info.manifest.kind == AppKind::Native) {
        return {};
    }
    return call_runtime_lifecycle(
               record,
               LIFECYCLE_ON_EVENT,
    {std::move(service_name), std::move(event_name), std::move(items_json)}
           );
}


std::expected<AppId, std::string> System::install_app(std::shared_ptr<IApp> app)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<AppId, std::string>>(
        SYSTEM_APP_TASK_GROUP, [this, app = std::move(app)]() mutable {
            return install_app(std::move(app));
        }, std::unexpected("Failed to post app install task"));
    }
    if (!app) {
        return std::unexpected("App is null");
    }
    auto manifest = app->get_manifest();
    manifest.kind = AppKind::Native;
    normalize_app_manifest(manifest);
    if (manifest.id.empty()) {
        return std::unexpected("App manifest id is empty");
    }
    if (impl_->has_manifest(manifest.id)) {
        return std::unexpected("App manifest id already installed");
    }
    auto gui_descriptor = app->get_gui_descriptor();
    auto descriptor_result = validate_gui_descriptor(AppKind::Native, gui_descriptor);
    if (!descriptor_result) {
        return std::unexpected(descriptor_result.error());
    }
    auto storage_result = impl_->ensure_app_storage_paths(manifest.id);
    if (!storage_result) {
        return std::unexpected(storage_result.error());
    }

    const AppId app_id = impl_->next_app_id_++;
    Impl::AppRecord record;
    record.info = AppInfo{
        .app_id = app_id,
        .manifest = std::move(manifest),
        .state = AppState::Installed,
        .last_error = "",
    };
    record.gui_descriptor = std::move(gui_descriptor);
    record.native_app = std::move(app);
    record.context = std::make_unique<AppContext>(*this, app_id);
    record.preload_dom = record.info.manifest.preload_dom;
    auto install_result = record.native_app->on_install(*record.context);
    if (!install_result) {
        return std::unexpected(install_result.error());
    }
    auto installed_record = std::make_shared<Impl::AppRecord>(std::move(record));
    {
        std::lock_guard lock(impl_->app_records_mutex_);
        impl_->manifest_id_to_app_.emplace(installed_record->info.manifest.id, app_id);
        impl_->apps_.emplace(app_id, installed_record);
    }
    auto gui_prepare_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                  SYSTEM_GUI_TASK_GROUP,
    [this, installed_record]() -> std::expected<void, std::string> {
        return impl_->prepare_installed_app_gui(*installed_record);
    },
    std::unexpected("Failed to post app GUI install preparation task")
                              );
    if (!gui_prepare_result) {
        auto rollback_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                   SYSTEM_GUI_TASK_GROUP,
        [this, installed_record]() -> std::expected<void, std::string> {
            return impl_->rollback_installed_app_gui(*installed_record);
        },
        std::unexpected("Failed to post app GUI install rollback task")
                               );
        if (!rollback_result) {
            BROOKESIA_LOGW("Failed to rollback app GUI resources: %1%", rollback_result.error());
        }
        if (!impl_->discard_app_record(app_id)) {
            return std::unexpected(
                       gui_prepare_result.error() +
                       "; app record kept because the GSP session is still running"
                   );
        }
        return std::unexpected(gui_prepare_result.error());
    }
    auto hook_result = on_app_installed(installed_record->info);
    if (!hook_result) {
        auto rollback_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                   SYSTEM_GUI_TASK_GROUP,
        [this, installed_record]() -> std::expected<void, std::string> {
            return impl_->rollback_installed_app_gui(*installed_record);
        },
        std::unexpected("Failed to post app GUI install rollback task")
                               );
        if (!rollback_result) {
            BROOKESIA_LOGW("Failed to rollback app GUI resources: %1%", rollback_result.error());
        }
        if (!impl_->discard_app_record(app_id)) {
            return std::unexpected(
                       hook_result.error() + "; app record kept because the GSP session is still running"
                   );
        }
        return std::unexpected(hook_result.error());
    }
    BROOKESIA_LOGI("Native app installed: id(%1%), manifest(%2%)", app_id, installed_record->info.manifest.id);
    return app_id;
}

std::expected<AppId, std::string> System::install_runtime_app(const AppManifest &manifest)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<AppId, std::string>>(
        SYSTEM_APP_TASK_GROUP, [this, manifest]() {
            return install_runtime_app(manifest);
        }, std::unexpected("Failed to post runtime app install task"));
    }
    if (manifest.id.empty()) {
        return std::unexpected("Runtime app manifest id is empty");
    }
    if (impl_->has_manifest(manifest.id)) {
        return std::unexpected("App manifest id already installed");
    }
    auto heap_before_descriptor = heap_trace::capture();
    heap_trace::log("system.install_runtime", "before descriptor read", manifest.id, heap_before_descriptor);
    auto resource_descriptor = read_runtime_app_resource_descriptor(manifest);
    heap_trace::log(
        "system.install_runtime",
        "after descriptor read",
        manifest.id,
        heap_trace::capture(),
        &heap_before_descriptor
    );
    if (!resource_descriptor) {
        return std::unexpected(resource_descriptor.error());
    }
    auto descriptor_result = validate_gui_descriptor(AppKind::Runtime, resource_descriptor->gui);
    if (!descriptor_result) {
        return std::unexpected(descriptor_result.error());
    }
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    const GuiBackend host_gui_backend = GuiBackend::Gsp;
#else
    const GuiBackend host_gui_backend = GuiBackend::Lvgl;
#endif
    auto backend_result = check_runtime_package_gui_backend(
                              manifest.gui_backend, resource_descriptor->gui, host_gui_backend
                          );
    if (!backend_result) {
        return std::unexpected(backend_result.error());
    }
    auto storage_result = impl_->ensure_app_storage_paths(manifest.id);
    if (!storage_result) {
        return std::unexpected(storage_result.error());
    }

    const AppId app_id = impl_->next_app_id_++;
    Impl::AppRecord record;
    auto normalized_manifest = manifest;
    normalized_manifest.icon_id = std::move(resource_descriptor->icon_id);
    normalized_manifest.preload_dom = resource_descriptor->preload_dom;
    normalize_app_manifest(normalized_manifest);
    record.info = AppInfo{
        .app_id = app_id,
        .manifest = std::move(normalized_manifest),
        .state = AppState::Installed,
        .last_error = "",
    };
    record.gui_descriptor = std::move(resource_descriptor->gui);
    record.info.manifest.kind = AppKind::Runtime;
    record.context = std::make_unique<AppContext>(*this, app_id);
    record.preload_dom = record.info.manifest.preload_dom;
    auto installed_record = std::make_shared<Impl::AppRecord>(std::move(record));
    {
        std::lock_guard lock(impl_->app_records_mutex_);
        impl_->manifest_id_to_app_.emplace(installed_record->info.manifest.id, app_id);
        impl_->apps_.emplace(app_id, installed_record);
    }
    auto gui_prepare_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                  SYSTEM_GUI_TASK_GROUP,
    [this, installed_record]() -> std::expected<void, std::string> {
        return impl_->prepare_installed_app_gui(*installed_record);
    },
    std::unexpected("Failed to post app GUI install preparation task")
                              );
    if (!gui_prepare_result) {
        auto rollback_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                   SYSTEM_GUI_TASK_GROUP,
        [this, installed_record]() -> std::expected<void, std::string> {
            return impl_->rollback_installed_app_gui(*installed_record);
        },
        std::unexpected("Failed to post app GUI install rollback task")
                               );
        if (!rollback_result) {
            BROOKESIA_LOGW("Failed to rollback app GUI resources: %1%", rollback_result.error());
        }
        if (!impl_->discard_app_record(app_id)) {
            return std::unexpected(
                       gui_prepare_result.error() +
                       "; app record kept because the GSP session is still running"
                   );
        }
        return std::unexpected(gui_prepare_result.error());
    }
    auto hook_result = on_app_installed(installed_record->info);
    if (!hook_result) {
        auto rollback_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                   SYSTEM_GUI_TASK_GROUP,
        [this, installed_record]() -> std::expected<void, std::string> {
            return impl_->rollback_installed_app_gui(*installed_record);
        },
        std::unexpected("Failed to post app GUI install rollback task")
                               );
        if (!rollback_result) {
            BROOKESIA_LOGW("Failed to rollback app GUI resources: %1%", rollback_result.error());
        }
        if (!impl_->discard_app_record(app_id)) {
            return std::unexpected(
                       hook_result.error() + "; app record kept because the GSP session is still running"
                   );
        }
        return std::unexpected(hook_result.error());
    }
    BROOKESIA_LOGI(
        "Runtime app installed: id(%1%), manifest(%2%), execution_backend(%3%), gui_backend(%4%)",
        app_id,
        manifest.id,
        BROOKESIA_DESCRIBE_TO_STR(manifest.runtime_type),
        BROOKESIA_DESCRIBE_TO_STR(manifest.gui_backend)
    );
    return app_id;
}

std::expected<void, std::string> System::install_registered_apps()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    auto providers = AppProviderRegistry::get_all_instances();
    for (auto &[name, provider] : providers) {
        if (!provider) {
            BROOKESIA_LOGW("App provider is null: name(%1%)", name);
            continue;
        }
        auto app = provider->create_app();
        std::expected<AppId, std::string> result = std::unexpected("No app installed");
        if (app) {
            result = install_app(std::move(app));
        } else {
            result = install_runtime_app(provider->get_manifest());
        }
        if (!result) {
            BROOKESIA_LOGW("Registered app install failed: provider(%1%), error(%2%)", name, result.error());
            return std::unexpected(result.error());
        }
    }
    return {};
}

std::expected<void, std::string> System::uninstall_app(AppId app_id)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id]() {
            return uninstall_app(app_id);
        },
        std::unexpected("Failed to post app uninstall task")
               );
    }
    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    if (app_id == impl_->gsp_shell_app_id_) {
        return std::unexpected("The system shell cannot be uninstalled");
    }
#endif
    std::filesystem::path runtime_app_path;
    if (record.info.manifest.kind == AppKind::Runtime) {
        if (record.info.manifest.app_path.empty()) {
            return std::unexpected("Runtime app manifest app_path is empty");
        }
        runtime_app_path = normalize_filesystem_path(std::filesystem::path(record.info.manifest.app_path));
        if (!impl_->is_managed_app_directory(runtime_app_path)) {
            return std::unexpected(
                       "Refuse to remove runtime app directory outside managed app roots: " +
                       runtime_app_path.generic_string()
                   );
        }
    }
    if (record.info.state == AppState::Running || record.info.state == AppState::Paused) {
        auto stop_result = stop_app(app_id);
        if (!stop_result) {
            return stop_result;
        }
    }
    auto gsp_stopped = impl_->run_task_sync<std::expected<void, std::string>>(
                           SYSTEM_GUI_TASK_GROUP,
    [this, &record]() {
        return impl_->stop_gsp_session(record);
    },
    std::unexpected("Failed to post GSP stop task")
                       );
    if (!gsp_stopped || impl_->gsp_session_running(record)) {
        return gsp_stopped ? std::unexpected("GSP session is still running") : gsp_stopped;
    }
    const auto uninstalled_app = record.info;
    release_runtime_dataflow_operations(record.runtime_app_id);
    if (record.native_app && record.context) {
        record.native_app->on_uninstall(*record.context);
    } else if (record.info.manifest.kind == AppKind::Runtime) {
        auto lifecycle_result = impl_->call_runtime_lifecycle(record, LIFECYCLE_ON_UNINSTALL);
        if (!lifecycle_result) {
            BROOKESIA_LOGW("Runtime app uninstall hook failed: %1%", lifecycle_result.error());
        }
    }
    impl_->cleanup_app_transient_resources(record);
    impl_->unload_runtime(record);
    auto cleanup_result = impl_->run_task_sync<std::expected<void, std::string>>(
                              SYSTEM_GUI_TASK_GROUP,
    [this, &record]() -> std::expected<void, std::string> {
        impl_->clear_pending_gui_bindings(record.info.app_id);
        auto rolled_back = impl_->rollback_installed_app_gui(record);
        if (!rolled_back)
        {
            return rolled_back;
        }
        return {};
    },
    std::unexpected("Failed to post GUI cleanup task")
                          );
    if (!cleanup_result || impl_->gsp_session_running(record)) {
        if (!cleanup_result) {
            BROOKESIA_LOGW("Failed to cleanup app GUI while uninstalling app: %1%", cleanup_result.error());
        }
        if (impl_->gsp_session_running(record)) {
            return cleanup_result ? std::unexpected("GSP session is still running") : cleanup_result;
        }
    }
    if (record.info.manifest.kind == AppKind::Runtime) {
        auto remove_result = remove_path_tree(runtime_app_path, "runtime app directory");
        if (!remove_result) {
            return std::unexpected(remove_result.error());
        }
        std::lock_guard lock(impl_->mutex_);
        impl_->app_storage_paths_cache_.erase(record.info.manifest.id);
    }
    if (!impl_->discard_app_record(app_id)) {
        return std::unexpected("GSP session is still running");
    }
    if (impl_->active_app_id_ == app_id) {
        impl_->active_app_id_ = INVALID_APP_ID;
    }
    auto hook_result = on_app_uninstalled(uninstalled_app);
    if (!hook_result) {
        BROOKESIA_LOGW("App uninstall hook failed: id(%1%), error(%2%)", app_id, hook_result.error());
    }
    BROOKESIA_LOGI("App uninstalled: id(%1%)", app_id);
    return {};
}

std::optional<std::string> System::app_support_error(AppId app_id) const
{
    auto record = impl_->get_record(app_id);
    if (!record) {
        return record.error();
    }
    if (impl_->config_.app_support_check) {
        return impl_->config_.app_support_check((*record)->info.manifest);
    }
    return std::nullopt;
}

std::expected<void, std::string> System::start_app(AppId app_id)
{
    return start_app(app_id, AppStartOptions{});
}

std::expected<void, std::string> System::start_app(AppId app_id, const AppStartOptions &options)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, options]() {
            return start_app(app_id, options);
        },
        std::unexpected("Failed to post app start task")
               );
    }
    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (auto error = app_support_error(app_id); error) {
        record.info.last_error = *error;
        on_app_start_failed(record.info, *error);
        show_service_requirement_error_dialog(*this, record.info, *error);
        return std::unexpected(*error);
    }
    if (record.info.state == AppState::Running) {
        return {};
    }

    if (record.info.manifest.kind == AppKind::Runtime) {
        const auto service_failures = detail::evaluate_service_requirements(
                                          record.info.manifest,
                                          service::ServiceManager::get_instance()
                                      );
        if (!service_failures.empty()) {
            const auto error = detail::format_service_requirement_failures(service_failures);
            record.info.last_error = error;
            for (const auto &failure : service_failures) {
                const auto local_version = failure.registered ? failure.local_version : "<none>";
                BROOKESIA_LOGW(
                    "App service requirement failed: phase(start), app_id(%1%), manifest(%2%), rpc(%3%), "
                    "required_version(%4%), local_version(%5%), reason(%6%)",
                    app_id,
                    record.info.manifest.id,
                    failure.requirement.name,
                    failure.requirement.version,
                    local_version,
                    failure.reason
                );
            }
            on_app_start_failed(record.info, error);
            show_service_requirement_error_dialog(*this, record.info, error);
            return std::unexpected(error);
        }
    }

    const auto start_profile_started_at = SteadyClock::now();
    auto log_start_profile = [&](const char *stage, SteadyTimePoint stage_started_at) {
        const auto now = SteadyClock::now();
        SYSTEM_CORE_PROFILE_LOGI(
            "App start profile: id(%1%), manifest(%2%), stage(%3%), elapsed_ms(%4%), total_ms(%5%)",
            app_id,
            record.info.manifest.id,
            stage,
            elapsed_ms_since(stage_started_at, now),
            elapsed_ms_since(start_profile_started_at, now)
        );
    };
    auto prepare_start_result = on_prepare_app_start(app_id);
    if (!prepare_start_result) {
        record.info.state = AppState::Error;
        record.info.last_error = prepare_start_result.error();
        on_app_start_failed(record.info, prepare_start_result.error());
        show_lifecycle_error_dialog(*this, record.info, "start", LIFECYCLE_ON_START, prepare_start_result.error());
        return prepare_start_result;
    }
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    record.gsp_current_scene = 0;
    record.gsp_scene_known = false;
    record.gsp_suspended = false;
    record.gsp_suspended_contract.reset();
    record.gsp_scene_updates.clear();
#endif
    auto heap_before_start = heap_trace::capture();
    heap_trace::log("system.start", "before start", record.info.manifest.id, heap_before_start);
    record.info.state = AppState::Starting;
    record.info.last_error.clear();

    std::optional<Impl::TransientOverlayRecord> launch_transition;
    const auto launch_transition_started_at = SteadyClock::now();
    auto transition_result = impl_->show_app_launch_transition(record, options);
    if (transition_result) {
        launch_transition = *transition_result;
    } else {
        BROOKESIA_LOGW(
            "Failed to show app launch transition: app_id(%1%), error(%2%)",
            app_id,
            transition_result.error()
        );
    }
    log_start_profile("launch_transition", launch_transition_started_at);
    heap_trace::log(
        "system.start",
        "after launch transition",
        record.info.manifest.id,
        heap_trace::capture(),
        &heap_before_start
    );
    lib_utils::FunctionGuard transition_cleanup([this, &launch_transition]() {
        impl_->hide_transient_overlay(launch_transition);
    });

    const auto gui_prepare_started_at = SteadyClock::now();
    auto gui_prepare_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                  SYSTEM_GUI_TASK_GROUP,
    [this, &record]() -> std::expected<void, std::string> {
        const auto gui_profile_started_at = SteadyClock::now();
        auto log_gui_profile = [&](const char *stage, SteadyTimePoint stage_started_at)
        {
            const auto now = SteadyClock::now();
            SYSTEM_CORE_PROFILE_LOGI(
                "App GUI prepare profile: manifest(%1%), stage(%2%), elapsed_ms(%3%), total_ms(%4%)",
                record.info.manifest.id,
                stage,
                elapsed_ms_since(stage_started_at, now),
                elapsed_ms_since(gui_profile_started_at, now)
            );
        };
        auto heap_before_gui = heap_trace::capture();
        heap_trace::log("system.gui", "before prepare", record.info.manifest.id, heap_before_gui);
        const auto resource_started_at = SteadyClock::now();
        auto resource_result = impl_->register_app_gui_resources(record);
        if (!resource_result)
        {
            log_gui_profile("resource_registration_failed", resource_started_at);
            return resource_result;
        }
        log_gui_profile("resource_registration", resource_started_at);
        heap_trace::log(
            "system.gui",
            "after resource registration",
            record.info.manifest.id,
            heap_trace::capture(),
            &heap_before_gui
        );
        const auto root_started_at = SteadyClock::now();
        /* Do not start a background idle warm while the app is starting:
         * the warm task shares the GUI task group and delays both the first
         * frame and a subsequent stop. Non-entry screens stay lazy and are
         * built when the app actually navigates to them. */
        auto gui_result = impl_->ensure_gui_loaded(record, false);
        if (!gui_result)
        {
            log_gui_profile("root_load_failed", root_started_at);
            auto unloaded = impl_->unload_gui(record);
            if (!unloaded) {
                return std::unexpected(gui_result.error() + "; cleanup failed: " + unloaded.error());
            }
            impl_->unregister_app_gui_resources(record);
            return gui_result;
        }
        log_gui_profile("root_load", root_started_at);
        heap_trace::log(
            "system.gui",
            "after root load",
            record.info.manifest.id,
            heap_trace::capture(),
            &heap_before_gui
        );
        if (record.document_id.has_value())
        {
            const auto screen_flow_started_at = SteadyClock::now();
            for (const auto &flow_entry : record.gui_descriptor.screen_flows) {
                auto target = map_manifest_target(record.info.manifest.kind, flow_entry);
                if (!target) {
                    log_gui_profile("screen_flow_mount_failed", screen_flow_started_at);
                    auto unloaded = impl_->unload_gui(record);
                    if (!unloaded) {
                        return unloaded;
                    }
                    impl_->unregister_app_gui_resources(record);
                    return std::unexpected(target.error());
                }
                if (!impl_->gui_runtime_->has_screen_flow(*record.document_id, flow_entry.screen_flow)) {
                    log_gui_profile("screen_flow_mount_failed", screen_flow_started_at);
                    auto unloaded = impl_->unload_gui(record);
                    if (!unloaded) {
                        return unloaded;
                    }
                    impl_->unregister_app_gui_resources(record);
                    return std::unexpected("App GUI screen flow is not found: " + flow_entry.screen_flow);
                }
                auto flow_result = impl_->gui_runtime_->start_screen_flow(
                                       *record.document_id,
                                       flow_entry.screen_flow,
                                       *target
                                   );
                if (!flow_result) {
                    log_gui_profile("screen_flow_mount_failed", screen_flow_started_at);
                    auto unloaded = impl_->unload_gui(record);
                    if (!unloaded) {
                        return unloaded;
                    }
                    impl_->unregister_app_gui_resources(record);
                    return flow_result;
                }
                if (record.info.manifest.visible) {
                    ScreenDescriptor screen;
                    screen.id = record.info.manifest.id + ":" + flow_entry.screen_flow;
                    screen.path = "/" + flow_entry.screen_flow;
                    screen.owner = record.info.manifest.id;
                    screen.layer = to_screen_layer(flow_entry.layer);
                    screen.z_order = flow_entry.z_order;
                    screen.source = ScreenSource::Json;
                    const auto document_id = *record.document_id;
                    const auto flow_id = flow_entry.screen_flow;
                    screen.show = [this, document_id, flow_id]() {
                        if (!impl_->gui_runtime_) {
                            return;
                        }
                        auto shown = impl_->gui_runtime_->set_screen_flow_visible(document_id, flow_id, true);
                        if (!shown) {
                            BROOKESIA_LOGW(
                                "Failed to restore screen flow %1%: %2%", flow_id, shown.error()
                            );
                        }
                    };
                    screen.hide = [this, document_id, flow_id]() {
                        if (impl_->gui_runtime_) {
                            (void)impl_->gui_runtime_->set_screen_flow_visible(document_id, flow_id, false);
                        }
                    };
                    screen.destroy = [this, document_id, flow_id]() {
                        if (impl_->gui_runtime_) {
                            (void)impl_->gui_runtime_->stop_screen_flow(document_id, flow_id);
                        }
                    };
                    screen.prewarm = []() {};
                    screen.prewarm_on_start = false;
                    screen_registry().register_screen(std::move(screen));
                }
                heap_trace::log(
                    "system.gui",
                    "after screen flow mount",
                    record.info.manifest.id,
                    heap_trace::capture(),
                    &heap_before_gui
                );
            }
            log_gui_profile("screen_flow_mount", screen_flow_started_at);
        }
        log_gui_profile("total", gui_profile_started_at);
        return {};
    },
    std::unexpected("Failed to post app GUI prepare task")
                              );
    log_start_profile("gui_prepare", gui_prepare_started_at);
    if (!gui_prepare_result) {
        record.info.state = AppState::Error;
        record.info.last_error = gui_prepare_result.error();
        on_app_start_failed(record.info, gui_prepare_result.error());
        show_lifecycle_error_dialog(*this, record.info, "start", LIFECYCLE_ON_START, gui_prepare_result.error());
        return gui_prepare_result;
    }

    std::expected<void, std::string> start_result = {};
    if (record.info.manifest.kind == AppKind::Native) {
        if (!record.native_app || !record.context) {
            start_result = std::unexpected("Native app is not available");
        } else {
            const auto native_start_started_at = SteadyClock::now();
            start_result = record.native_app->on_start(*record.context);
            log_start_profile("native_on_start", native_start_started_at);
        }
    } else {
        auto heap_before_runtime = heap_trace::capture();
        heap_trace::log("system.runtime", "before runtime load", record.info.manifest.id, heap_before_runtime);
        const auto runtime_load_started_at = SteadyClock::now();
        start_result = impl_->ensure_runtime_loaded(record);
        log_start_profile("runtime_load", runtime_load_started_at);
        heap_trace::log(
            "system.runtime",
            "after runtime load",
            record.info.manifest.id,
            heap_trace::capture(),
            &heap_before_runtime
        );
        if (start_result) {
            if (!record.runtime_started) {
                auto heap_before_runtime_start = heap_trace::capture();
                heap_trace::log(
                    "system.runtime",
                    "before runtime start_app",
                    record.info.manifest.id,
                    heap_before_runtime_start
                );
                const auto runtime_start_started_at = SteadyClock::now();
                start_result = impl_->runtime_->start_app(*record.runtime_app_id);
                record.runtime_started = start_result.has_value();
                log_start_profile("runtime_start_app", runtime_start_started_at);
                heap_trace::log(
                    "system.runtime",
                    "after runtime start_app",
                    record.info.manifest.id,
                    heap_trace::capture(),
                    &heap_before_runtime_start
                );
            }
            if (start_result) {
                auto heap_before_lifecycle = heap_trace::capture();
                heap_trace::log(
                    "system.runtime",
                    "before lifecycle on_start",
                    record.info.manifest.id,
                    heap_before_lifecycle
                );
                const auto runtime_lifecycle_started_at = SteadyClock::now();
                start_result = impl_->call_runtime_lifecycle(record, LIFECYCLE_ON_START);
                log_start_profile("runtime_lifecycle_on_start", runtime_lifecycle_started_at);
                heap_trace::log(
                    "system.runtime",
                    "after lifecycle on_start",
                    record.info.manifest.id,
                    heap_trace::capture(),
                    &heap_before_lifecycle
                );
            }
        }
    }

    if (!start_result) {
        impl_->cleanup_app_transient_resources(record);
        release_runtime_dataflow_operations(record.runtime_app_id);
        if (record.info.manifest.kind == AppKind::Runtime) {
            impl_->unload_runtime(record);
        }

        auto rollback_result = impl_->run_task_sync<std::expected<void, std::string>>(
                                   SYSTEM_GUI_TASK_GROUP,
        [this, &record]() -> std::expected<void, std::string> {
            impl_->clear_pending_gui_bindings(record.info.app_id);
            auto unloaded = impl_->unload_gui(record);
            if (!unloaded)
            {
                return unloaded;
            }
            impl_->unregister_app_gui_resources(record);
            return {};
        },
        std::unexpected("Failed to post app GUI rollback task")
                               );
        if (!rollback_result) {
            BROOKESIA_LOGW("Failed to rollback app GUI after start failure: %1%", rollback_result.error());
        }
        record.info.state = AppState::Error;
        record.info.last_error = start_result.error();
        on_app_start_failed(record.info, start_result.error());
        show_lifecycle_error_dialog(*this, record.info, "start", LIFECYCLE_ON_START, start_result.error());
        return start_result;
    }
    (void)impl_->run_task_sync<bool>(
        SYSTEM_GUI_TASK_GROUP,
    [this, &record]() {
        screen_registry().prewarm_group(record.info.manifest.id);
        screen_registry().show_group(record.info.manifest.id);
        return true;
    },
    false
    );
    if (impl_->active_app_id_ != app_id) {
        auto &stack = impl_->foreground_stack_;
        stack.erase(std::remove(stack.begin(), stack.end(), app_id), stack.end());
        if (impl_->active_app_id_ != INVALID_APP_ID) {
            stack.push_back(impl_->active_app_id_);
        }
        impl_->active_app_id_ = app_id;
    }
    record.info.state = AppState::Running;
    const auto started_hook_started_at = SteadyClock::now();
    auto hook_result = on_app_started(record.info);
    log_start_profile("on_app_started_hook", started_hook_started_at);
    if (!hook_result) {
        BROOKESIA_LOGW("App started hook failed, stopping app: id(%1%), error(%2%)", app_id, hook_result.error());
        auto rollback_stop_result = stop_app(app_id);
        if (!rollback_stop_result) {
            BROOKESIA_LOGW(
                "Failed to stop app after on_app_started hook failure: id(%1%), error(%2%)",
                app_id,
                rollback_stop_result.error()
            );
            record.info.state = AppState::Error;
            record.info.last_error = hook_result.error();
            if (impl_->active_app_id_ == app_id) {
                impl_->active_app_id_ = INVALID_APP_ID;
            }
            on_app_start_failed(record.info, hook_result.error());
        }
        show_lifecycle_error_dialog(*this, record.info, "start", LIFECYCLE_ON_START, hook_result.error());
        return hook_result;
    }
    impl_->hide_transient_overlay(launch_transition);
    transition_cleanup.release();
    heap_trace::log(
        "system.start",
        "after app started",
        record.info.manifest.id,
        heap_trace::capture(),
        &heap_before_start
    );
    if constexpr (heap_trace::enabled) {
        const auto manifest_id = record.info.manifest.id;
        const auto baseline = heap_before_start;
        const auto post_result = impl_->task_scheduler_->post_delayed(
        [manifest_id, baseline]() {
            heap_trace::log(
                "system.start",
                "after app started delayed 500ms",
                manifest_id,
                heap_trace::capture(),
                &baseline
            );
        },
        500,
        nullptr,
        SYSTEM_APP_TASK_GROUP
                                 );
        if (!post_result) {
            BROOKESIA_LOGW("Failed to post delayed app heap snapshot: manifest(%1%)", manifest_id);
        }
    }
    BROOKESIA_LOGI(
        "App started: id(%1%), manifest(%2%), total_ms(%3%)",
        app_id,
        record.info.manifest.id,
        elapsed_ms_since(start_profile_started_at)
    );
    return {};
}

std::expected<void, std::string> System::stop_app(AppId app_id)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    // A native view callback runs on the GUI task group while the outer action owns the app callback
    // mutex and is blocked waiting for that GUI task. Scheduling stop_app back onto an app group
    // here would wait for the same mutex and deadlock, so fail fast instead. Callers must defer the
    // close request until after the callback returns.
    if (in_native_view_callback) {
        return std::unexpected("cannot stop app from within a native view callback");
    }
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id]() {
            return stop_app(app_id);
        },
        std::unexpected("Failed to post app stop task")
               );
    }
    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (record.info.state == AppState::Stopped || record.info.state == AppState::Installed) {
        impl_->cleanup_app_transient_resources(record);
        return {};
    }
    const auto stop_started_at = SteadyClock::now();
    auto heap_before_stop = heap_trace::capture();
    heap_trace::log("system.stop", "before stop", record.info.manifest.id, heap_before_stop);
    record.info.state = AppState::Stopping;
    (void)impl_->run_task_sync<bool>(
        SYSTEM_GUI_TASK_GROUP,
    [this, &record]() {
        screen_registry().destroy_group(record.info.manifest.id);
        return true;
    },
    false
    );
    impl_->cleanup_app_transient_resources(record);
    release_runtime_dataflow_operations(record.runtime_app_id);
    std::expected<void, std::string> stop_result = {};
    if (record.info.manifest.kind == AppKind::Native) {
        if (record.native_app && record.context) {
            stop_result = record.native_app->on_stop(*record.context);
        }
    } else {
        auto heap_before_lifecycle = heap_trace::capture();
        heap_trace::log(
            "system.runtime",
            "before lifecycle on_stop",
            record.info.manifest.id,
            heap_before_lifecycle
        );
        stop_result = impl_->call_runtime_lifecycle(record, LIFECYCLE_ON_STOP);
        heap_trace::log(
            "system.runtime",
            "after lifecycle on_stop",
            record.info.manifest.id,
            heap_trace::capture(),
            &heap_before_lifecycle
        );
        if (stop_result && impl_->runtime_ && record.runtime_app_id.has_value()) {
            auto heap_before_runtime_stop = heap_trace::capture();
            heap_trace::log(
                "system.runtime",
                "before runtime stop_app",
                record.info.manifest.id,
                heap_before_runtime_stop
            );
            stop_result = impl_->runtime_->stop_app(*record.runtime_app_id);
            heap_trace::log(
                "system.runtime",
                "after runtime stop_app",
                record.info.manifest.id,
                heap_trace::capture(),
                &heap_before_runtime_stop
            );
        }
        record.runtime_started = false;
    }
    auto cleanup_result = impl_->run_task_sync<std::expected<void, std::string>>(
                              SYSTEM_GUI_TASK_GROUP,
    [this, &record]() -> std::expected<void, std::string> {
        auto heap_before_gui_cleanup = heap_trace::capture();
        heap_trace::log("system.gui", "before cleanup", record.info.manifest.id, heap_before_gui_cleanup);
        auto gsp_stop = impl_->stop_gsp_session(record);
        if (!gsp_stop)
        {
            return gsp_stop;
        }
        impl_->cleanup_stopped_app_gui(record);
        heap_trace::log(
            "system.gui",
            "after cleanup",
            record.info.manifest.id,
            heap_trace::capture(),
            &heap_before_gui_cleanup
        );
        return {};
    },
    std::unexpected("Failed to post app GUI cleanup task")
                          );
    if (!cleanup_result) {
        record.info.state = AppState::Error;
        record.info.last_error = cleanup_result.error();
        BROOKESIA_LOGE("App GUI cleanup failed; GSP resources stay owned: %1%", cleanup_result.error());
        return cleanup_result;
    }
    if (!stop_result) {
        record.info.state = AppState::Error;
        record.info.last_error = stop_result.error();
        if (impl_->active_app_id_ == app_id) {
            impl_->active_app_id_ = INVALID_APP_ID;
        }
        on_app_stop_failed(record.info, stop_result.error());
        show_lifecycle_error_dialog(*this, record.info, "stop", LIFECYCLE_ON_STOP, stop_result.error());
        return stop_result;
    }
    record.info.state = AppState::Stopped;
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    record.gsp_current_scene = 0;
    record.gsp_scene_known = false;
    record.gsp_suspended = false;
    record.gsp_suspended_contract.reset();
    record.gsp_scene_updates.clear();
#endif
    AppId next_app_id = INVALID_APP_ID;
    if (impl_->active_app_id_ == app_id) {
        while (!impl_->foreground_stack_.empty()) {
            const auto candidate = impl_->foreground_stack_.back();
            impl_->foreground_stack_.pop_back();
            if (candidate != app_id) {
                next_app_id = candidate;
                break;
            }
        }
        impl_->active_app_id_ = next_app_id;
    } else {
        auto it = std::find(impl_->foreground_stack_.begin(), impl_->foreground_stack_.end(), app_id);
        if (it != impl_->foreground_stack_.end()) {
            impl_->foreground_stack_.erase(it);
        }
    }
    BROOKESIA_LOGI(
        "App stopped: id(%1%), manifest(%2%), elapsed_ms(%3%)",
        app_id,
        record.info.manifest.id,
        elapsed_ms_since(stop_started_at)
    );
    on_app_stopped(record.info);
    if (next_app_id != INVALID_APP_ID && impl_->active_app_id_ == next_app_id) {
        auto next_record = impl_->get_record(next_app_id);
        if (next_record && next_record.value()->info.state == AppState::Paused) {
            auto resume_result = resume_app(next_app_id);
            if (!resume_result) {
                BROOKESIA_LOGW(
                    "Failed to resume previous app after stop: id(%1%), error(%2%)",
                    next_app_id,
                    resume_result.error()
                );
            }
        } else if (next_record && next_record.value()->info.state != AppState::Stopped &&
                   next_record.value()->info.state != AppState::Error) {
            (void)impl_->run_task_sync<bool>(
                SYSTEM_GUI_TASK_GROUP,
            [this, next_app_id]() {
                auto next = impl_->get_record(next_app_id);
                if (next) {
                    screen_registry().show_group(next.value()->info.manifest.id);
                }
                return true;
            },
            false
            );
        }
    }
    heap_trace::log(
        "system.stop",
        "after stopped",
        record.info.manifest.id,
        heap_trace::capture(),
        &heap_before_stop
    );
    return {};
}

std::expected<void, std::string> System::pause_app(AppId app_id)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id]() {
            return pause_app(app_id);
        },
        std::unexpected("Failed to post app pause task")
               );
    }
    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (record.info.manifest.kind == AppKind::Native && record.native_app && record.context) {
        (void)impl_->run_task_sync<bool>(
            SYSTEM_GUI_TASK_GROUP,
        [this, &record]() {
            screen_registry().hide_group(record.info.manifest.id);
            return true;
        },
        false
        );
        auto result = record.native_app->on_pause(*record.context);
        if (!result) {
            show_lifecycle_error_dialog(*this, record.info, "pause", LIFECYCLE_ON_PAUSE, result.error());
            return result;
        }
    } else if (record.info.manifest.kind == AppKind::Runtime) {
        (void)impl_->run_task_sync<bool>(
            SYSTEM_GUI_TASK_GROUP,
        [this, &record]() {
            screen_registry().hide_group(record.info.manifest.id);
            return true;
        },
        false
        );
        auto result = impl_->call_runtime_lifecycle(record, LIFECYCLE_ON_PAUSE);
        if (!result) {
            show_lifecycle_error_dialog(*this, record.info, "pause", LIFECYCLE_ON_PAUSE, result.error());
            return result;
        }
    }
    record.info.state = AppState::Paused;
    return {};
}

std::expected<void, std::string> System::resume_app(AppId app_id)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id]() {
            return resume_app(app_id);
        },
        std::unexpected("Failed to post app resume task")
               );
    }
    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }
    auto &record = *record_result.value();
    if (record.info.manifest.kind == AppKind::Native && record.native_app && record.context) {
        auto result = record.native_app->on_resume(*record.context);
        if (!result) {
            show_lifecycle_error_dialog(*this, record.info, "resume", LIFECYCLE_ON_RESUME, result.error());
            return result;
        }
    } else if (record.info.manifest.kind == AppKind::Runtime) {
        auto result = impl_->call_runtime_lifecycle(record, LIFECYCLE_ON_RESUME);
        if (!result) {
            show_lifecycle_error_dialog(*this, record.info, "resume", LIFECYCLE_ON_RESUME, result.error());
            return result;
        }
    }
    (void)impl_->run_task_sync<bool>(
        SYSTEM_GUI_TASK_GROUP,
    [this, &record]() {
        screen_registry().show_group(record.info.manifest.id);
        return true;
    },
    false
    );
    if (impl_->active_app_id_ != app_id) {
        auto &stack = impl_->foreground_stack_;
        stack.erase(std::remove(stack.begin(), stack.end(), app_id), stack.end());
        if (impl_->active_app_id_ != INVALID_APP_ID) {
            stack.push_back(impl_->active_app_id_);
        }
        impl_->active_app_id_ = app_id;
    }
    record.info.state = AppState::Running;
    return {};
}

std::expected<void, std::string> System::request_close_app(AppId app_id)
{
    return stop_app(app_id);
}

std::expected<void, std::string> System::show_app_loading(AppId app_id)
{
    auto app = get_app(app_id);
    if (!app) {
        return std::unexpected("App not found");
    }
    return on_show_app_loading(app_id);
}

std::expected<void, std::string> System::hide_app_loading(AppId app_id)
{
    auto app = get_app(app_id);
    if (!app) {
        return std::unexpected("App not found");
    }
    on_hide_app_loading(app_id);
    return {};
}

std::expected<KeyboardRequestId, std::string> System::show_app_keyboard(
    AppId app_id,
    KeyboardRequestOptions options,
    KeyboardResultHandler handler
)
{
    // Runtime sync service calls run on the service-call strand while the SystemApp
    // task that initiated the call is blocked waiting. Re-posting would deadlock.
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<KeyboardRequestId, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, options = std::move(options), handler = std::move(handler)]() mutable {
            return show_app_keyboard(app_id, std::move(options), std::move(handler));
        },
        std::unexpected("Failed to post app keyboard request task")
               );
    }

    auto record_result = impl_->get_record(app_id);
    if (!record_result) {
        return std::unexpected(record_result.error());
    }

    KeyboardRequestId request_id = impl_->next_keyboard_request_id_++;
    if (request_id == INVALID_KEYBOARD_REQUEST_ID) {
        request_id = impl_->next_keyboard_request_id_++;
    }
    Impl::KeyboardRequestRecord keyboard_record{
        .request_id = request_id,
        .app_id = app_id,
        .handler = std::move(handler),
    };
    impl_->keyboard_requests_.emplace(request_id, std::move(keyboard_record));

    // A blocking JS service call holds the SystemApp callback gate. Accept the request before
    // switching desktop renderers, then display it on that same task after JavaScript receives its ID.
    if (impl_->config_.gsp_desktop_display && is_blocking_runtime_service_call_context()) {
        auto show_deferred = [this, app_id, request_id, options = std::move(options)]() {
            const auto pending = impl_->keyboard_requests_.find(request_id);
            if (pending == impl_->keyboard_requests_.end() || pending->second.app_id != app_id) {
                return;
            }
            auto owner = impl_->get_record(app_id);
            if (!owner || (*owner)->info.state != AppState::Running) {
                (void)hide_app_keyboard(app_id, request_id);
                return;
            }
            auto shown = on_show_app_keyboard(app_id, request_id, options);
            if (!shown) {
                (*owner)->info.last_error = shown.error();
                BROOKESIA_LOGE("Deferred keyboard display failed: app_id(%1%), request_id(%2%), error(%3%)",
                               app_id, request_id, shown.error());
                // Close the accepted request through its normal owner callback and KeyboardClosed event.
                auto closed = hide_app_keyboard(app_id, request_id);
                if (!closed) {
                    BROOKESIA_LOGW("Failed to close deferred keyboard request: %1%", closed.error());
                }
            }
        };
        // post_task may execute inline on SystemApp; this acceptance path must always enqueue.
        if (!impl_->task_scheduler_ || !impl_->task_scheduler_->is_running() ||
                !impl_->task_scheduler_->post(std::move(show_deferred), nullptr, SYSTEM_APP_TASK_GROUP)) {
            impl_->keyboard_requests_.erase(request_id);
            return std::unexpected("Failed to queue desktop keyboard display");
        }
        return request_id;
    }

    auto show_result = on_show_app_keyboard(app_id, request_id, options);
    if (!show_result) {
        impl_->keyboard_requests_.erase(request_id);
        if (!impl_->active_message_dialog_request_id_ && impl_->queued_message_dialog_requests_.empty()) {
            System::on_message_dialog_idle();
        }
        return std::unexpected(show_result.error());
    }
    return request_id;
}

std::expected<void, std::string> System::hide_app_keyboard(AppId app_id, KeyboardRequestId request_id)
{
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, request_id]() {
            return hide_app_keyboard(app_id, request_id);
        },
        std::unexpected("Failed to post app keyboard hide task")
               );
    }

    auto it = impl_->keyboard_requests_.find(request_id);
    if (it == impl_->keyboard_requests_.end()) {
        return std::unexpected("Keyboard request not found");
    }
    if (it->second.app_id != app_id) {
        return std::unexpected("Keyboard request does not belong to app");
    }

    on_hide_app_keyboard(app_id, request_id);
    auto record = std::move(it->second);
    impl_->keyboard_requests_.erase(it);
    KeyboardResult result{
        .request_id = record.request_id,
        .app_id = record.app_id,
        .confirmed = false,
        .text = {},
    };
    {
        ++impl_->modal_result_notification_depth_;
        lib_utils::FunctionGuard finish_notification([this]() {
            --impl_->modal_result_notification_depth_;
        });
        if (record.handler) {
            record.handler(result);
        }
        if (impl_->system_service_) {
            impl_->system_service_->publish_keyboard_closed(result);
        }
    }
    if (!impl_->active_message_dialog_request_id_ && impl_->queued_message_dialog_requests_.empty()) {
        System::on_message_dialog_idle();
    }
    return {};
}

std::expected<void, std::string> System::complete_app_keyboard(
    AppId app_id,
    KeyboardRequestId request_id,
    bool confirmed,
    std::string text
)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, request_id, confirmed, text = std::move(text)]() mutable {
            return complete_app_keyboard(app_id, request_id, confirmed, std::move(text));
        },
        std::unexpected("Failed to post app keyboard completion task")
               );
    }

    auto it = impl_->keyboard_requests_.find(request_id);
    if (it == impl_->keyboard_requests_.end()) {
        return std::unexpected("Keyboard request not found");
    }
    if (it->second.app_id != app_id) {
        return std::unexpected("Keyboard request does not belong to app");
    }

    auto record = std::move(it->second);
    impl_->keyboard_requests_.erase(it);
    KeyboardResult result{
        .request_id = record.request_id,
        .app_id = record.app_id,
        .confirmed = confirmed,
        .text = std::move(text),
    };
    {
        ++impl_->modal_result_notification_depth_;
        lib_utils::FunctionGuard finish_notification([this]() {
            --impl_->modal_result_notification_depth_;
        });
        if (record.handler) {
            record.handler(result);
        }
        if (impl_->system_service_) {
            impl_->system_service_->publish_keyboard_closed(result);
        }
    }
    return {};
}

std::expected<MessageDialogRequestId, std::string> System::show_app_message_dialog(
    AppId app_id,
    MessageDialogOptions options,
    MessageDialogResultHandler handler
)
{
    // Runtime sync service calls run on the service-call strand while the SystemApp
    // task that initiated the call is blocked waiting. Re-posting would deadlock.
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<MessageDialogRequestId, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, options = std::move(options), handler = std::move(handler)]() mutable {
            return show_app_message_dialog(app_id, std::move(options), std::move(handler));
        },
        std::unexpected("Failed to post app message dialog request task")
               );
    }

    return enqueue_message_dialog(app_id, true, std::move(options), std::move(handler));
}

std::expected<void, std::string> System::hide_app_message_dialog(AppId app_id, MessageDialogRequestId request_id)
{
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, request_id]() {
            return hide_app_message_dialog(app_id, request_id);
        },
        std::unexpected("Failed to post app message dialog hide task")
               );
    }

    return close_message_dialog(app_id, request_id, -1, MessageDialogCloseReason::Closed, true, true);
}

std::expected<void, std::string> System::update_app_message_dialog(
    AppId app_id,
    MessageDialogRequestId request_id,
    MessageDialogOptions options
)
{
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, request_id, options = std::move(options)]() mutable {
            return update_app_message_dialog(app_id, request_id, std::move(options));
        },
        std::unexpected("Failed to post app message dialog update task")
               );
    }

    return update_message_dialog(app_id, request_id, std::move(options), true);
}

std::expected<void, std::string> System::complete_app_message_dialog(
    AppId app_id,
    MessageDialogRequestId request_id,
    int32_t button_index,
    MessageDialogCloseReason reason
)
{
    if (impl_->should_schedule_app_task() && !is_blocking_runtime_service_call_context()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, app_id, request_id, button_index, reason]() {
            return complete_app_message_dialog(app_id, request_id, button_index, reason);
        },
        std::unexpected("Failed to post app message dialog completion task")
               );
    }

    return close_message_dialog(app_id, request_id, button_index, reason, true, false);
}

std::expected<MessageDialogRequestId, std::string> System::show_system_message_dialog(
    MessageDialogOptions options,
    MessageDialogResultHandler handler
)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<MessageDialogRequestId, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, options = std::move(options), handler = std::move(handler)]() mutable {
            return show_system_message_dialog(std::move(options), std::move(handler));
        },
        std::unexpected("Failed to post system message dialog request task")
               );
    }

    return enqueue_message_dialog(INVALID_APP_ID, false, std::move(options), std::move(handler));
}

std::expected<void, std::string> System::hide_system_message_dialog(MessageDialogRequestId request_id)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, request_id]() {
            return hide_system_message_dialog(request_id);
        },
        std::unexpected("Failed to post system message dialog hide task")
               );
    }

    return close_message_dialog(INVALID_APP_ID, request_id, -1, MessageDialogCloseReason::Closed, true, true);
}

std::expected<void, std::string> System::update_system_message_dialog(
    MessageDialogRequestId request_id,
    MessageDialogOptions options
)
{
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this, request_id, options = std::move(options)]() mutable {
            return update_system_message_dialog(request_id, std::move(options));
        },
        std::unexpected("Failed to post system message dialog update task")
               );
    }

    return update_message_dialog(INVALID_APP_ID, request_id, std::move(options), true);
}

std::expected<MessageDialogRequestId, std::string> System::enqueue_message_dialog(
    AppId app_id,
    bool require_app,
    MessageDialogOptions options,
    MessageDialogResultHandler handler
)
{
    if (options.buttons.size() > 3) {
        return std::unexpected("Message dialog supports at most 3 buttons");
    }
    if (require_app) {
        auto record_result = impl_->get_record(app_id);
        if (!record_result) {
            return std::unexpected(record_result.error());
        }
    }

    MessageDialogRequestId request_id = impl_->next_message_dialog_request_id_++;
    if (request_id == INVALID_MESSAGE_DIALOG_REQUEST_ID) {
        request_id = impl_->next_message_dialog_request_id_++;
    }
    Impl::MessageDialogRequestRecord request{
        .request_id = request_id,
        .app_id = app_id,
        .options = std::move(options),
        .handler = std::move(handler),
    };
    impl_->message_dialog_requests_.emplace(request_id, std::move(request));

    if (impl_->active_message_dialog_request_id_.has_value() ||
            !impl_->queued_message_dialog_requests_.empty()) {
        impl_->queued_message_dialog_requests_.push_back(request_id);
        return request_id;
    }

    // Return the accepted ID before a desktop renderer switch can exceed the JS call deadline.
    // Keep pending requests in the same FIFO so cancellation and native requests cannot bypass them.
    if (impl_->config_.gsp_desktop_display && is_blocking_runtime_service_call_context()) {
        impl_->queued_message_dialog_requests_.push_back(request_id);
        auto show_deferred = [this]() {
            auto shown = show_next_message_dialog();
            if (!shown) {
                BROOKESIA_LOGW("Failed to show deferred message dialog: %1%", shown.error());
            }
        };
        // Unlike post_task, post must not execute inline on the current SystemApp task.
        if (!impl_->task_scheduler_ || !impl_->task_scheduler_->is_running() ||
                !impl_->task_scheduler_->post(std::move(show_deferred), nullptr, SYSTEM_APP_TASK_GROUP)) {
            remove_queued_message_dialog(request_id);
            impl_->message_dialog_requests_.erase(request_id);
            return std::unexpected("Failed to queue desktop message dialog display");
        }
        return request_id;
    }

    auto it = impl_->message_dialog_requests_.find(request_id);
    impl_->active_message_dialog_request_id_ = request_id;
    auto show_result = on_show_message_dialog(app_id, request_id, it->second.options);
    if (!show_result) {
        impl_->active_message_dialog_request_id_.reset();
        impl_->message_dialog_requests_.erase(request_id);
        if (impl_->queued_message_dialog_requests_.empty()) {
            System::on_message_dialog_idle();
        }
        return std::unexpected(show_result.error());
    }

    return request_id;
}

std::expected<void, std::string> System::show_next_message_dialog()
{
    if (impl_->active_message_dialog_request_id_.has_value()) {
        return {};
    }

    while (!impl_->queued_message_dialog_requests_.empty()) {
        const auto request_id = impl_->queued_message_dialog_requests_.front();
        impl_->queued_message_dialog_requests_.erase(impl_->queued_message_dialog_requests_.begin());
        auto it = impl_->message_dialog_requests_.find(request_id);
        if (it == impl_->message_dialog_requests_.end()) {
            continue;
        }

        impl_->active_message_dialog_request_id_ = request_id;
        auto owner = impl_->get_record(it->second.app_id);
        const bool stopped_desktop_owner = impl_->config_.gsp_desktop_display &&
                                           it->second.app_id != INVALID_APP_ID &&
                                           (!owner || (*owner)->info.state != AppState::Running);
        auto show_result = stopped_desktop_owner ?
                           std::expected<void, std::string>(std::unexpected("Message dialog owner is not running")) :
                           on_show_message_dialog(it->second.app_id, request_id, it->second.options);
        if (show_result) {
            return {};
        }

        if (owner) {
            (*owner)->info.last_error = show_result.error();
        }
        BROOKESIA_LOGW("Failed to show queued message dialog: %1%", show_result.error());
        auto record = std::move(it->second);
        impl_->message_dialog_requests_.erase(it);
        impl_->active_message_dialog_request_id_.reset();
        publish_message_dialog_closed(
        MessageDialogResult{
            .request_id = record.request_id,
            .app_id = record.app_id,
            .button_index = -1,
            .button_role = MessageDialogButtonRole::Invalid,
            .reason = MessageDialogCloseReason::Closed,
        },
        std::move(record.handler)
        );
    }

    on_message_dialog_idle();
    return {};
}

void System::remove_queued_message_dialog(MessageDialogRequestId request_id)
{
    auto &queue = impl_->queued_message_dialog_requests_;
    queue.erase(std::remove(queue.begin(), queue.end(), request_id), queue.end());
}

void System::publish_message_dialog_closed(MessageDialogResult result, MessageDialogResultHandler handler)
{
    ++impl_->modal_result_notification_depth_;
    lib_utils::FunctionGuard finish_notification([this]() {
        --impl_->modal_result_notification_depth_;
    });
    if (handler) {
        handler(result);
    }
    if (impl_->system_service_) {
        impl_->system_service_->publish_message_dialog_closed(result);
    }
}

std::expected<void, std::string> System::close_message_dialog(
    AppId app_id,
    MessageDialogRequestId request_id,
    int32_t button_index,
    MessageDialogCloseReason reason,
    bool validate_owner,
    bool notify_shell
)
{
    auto it = impl_->message_dialog_requests_.find(request_id);
    if (it == impl_->message_dialog_requests_.end()) {
        return std::unexpected("Message dialog request not found");
    }
    if (validate_owner && it->second.app_id != app_id) {
        return std::unexpected("Message dialog request does not belong to caller");
    }
    MessageDialogButtonRole button_role = MessageDialogButtonRole::Invalid;
    if (reason == MessageDialogCloseReason::Button) {
        if (button_index < 0 || static_cast<size_t>(button_index) >= it->second.options.buttons.size()) {
            return std::unexpected("Message dialog button_index does not reference an active button");
        }
        button_role = it->second.options.buttons[button_index].role;
    }
    if (reason != MessageDialogCloseReason::Button) {
        button_index = -1;
    }

    const bool was_active = impl_->active_message_dialog_request_id_.has_value() &&
                            *impl_->active_message_dialog_request_id_ == request_id;
    if (was_active) {
        impl_->active_message_dialog_request_id_.reset();
        if (notify_shell) {
            const auto owner_app_id = it->second.app_id;
            if (impl_->should_defer_gui_task(SYSTEM_GUI_INPUT_TASK_GROUP)) {
                auto post_result = impl_->post_gui_input_task([this, owner_app_id, request_id]() {
                    on_hide_message_dialog(owner_app_id, request_id);
                    if (!impl_->active_message_dialog_request_id_ && impl_->queued_message_dialog_requests_.empty()) {
                        System::on_message_dialog_idle();
                    }
                });
                if (!post_result) {
                    BROOKESIA_LOGW(
                        "Failed to defer message dialog hide: request_id(%1%), error(%2%)",
                        request_id, post_result.error()
                    );
                }
            } else {
                on_hide_message_dialog(owner_app_id, request_id);
            }
        }
    } else {
        remove_queued_message_dialog(request_id);
    }

    auto record = std::move(it->second);
    impl_->message_dialog_requests_.erase(it);
    publish_message_dialog_closed(
    MessageDialogResult{
        .request_id = record.request_id,
        .app_id = record.app_id,
        .button_index = button_index,
        .button_role = button_role,
        .reason = reason,
    },
    std::move(record.handler)
    );

    if (was_active) {
        return show_next_message_dialog();
    }
    return {};
}

std::expected<void, std::string> System::update_message_dialog(
    AppId app_id,
    MessageDialogRequestId request_id,
    MessageDialogOptions options,
    bool validate_owner
)
{
    if (options.buttons.size() > 3) {
        return std::unexpected("Message dialog supports at most 3 buttons");
    }
    auto it = impl_->message_dialog_requests_.find(request_id);
    if (it == impl_->message_dialog_requests_.end()) {
        return std::unexpected("Message dialog request not found");
    }
    if (validate_owner && it->second.app_id != app_id) {
        return std::unexpected("Message dialog request does not belong to caller");
    }

    it->second.options = std::move(options);
    const bool is_active = impl_->active_message_dialog_request_id_.has_value() &&
                           *impl_->active_message_dialog_request_id_ == request_id;
    if (!is_active) {
        return {};
    }

    if (impl_->should_defer_gui_task(SYSTEM_GUI_INPUT_TASK_GROUP)) {
        const auto owner_app_id = it->second.app_id;
        const auto options_copy = it->second.options;
        auto post_result = impl_->post_gui_input_task([this, owner_app_id, request_id, options_copy]() {
            auto result = on_update_message_dialog(owner_app_id, request_id, options_copy);
            if (!result) {
                BROOKESIA_LOGW(
                    "Deferred message dialog update failed: request_id(%1%), error(%2%)",
                    request_id, result.error()
                );
            }
        });
        if (!post_result) {
            return std::unexpected(post_result.error());
        }
        return {};
    }

    return on_update_message_dialog(it->second.app_id, request_id, it->second.options);
}

void System::close_message_dialogs_for_app(AppId app_id)
{
    std::vector<MessageDialogRequestId> request_ids;
    for (const auto &[request_id, request] : impl_->message_dialog_requests_) {
        if (request.app_id == app_id) {
            request_ids.push_back(request_id);
        }
    }

    bool closed_active = false;
    for (const auto request_id : request_ids) {
        auto it = impl_->message_dialog_requests_.find(request_id);
        if (it == impl_->message_dialog_requests_.end()) {
            continue;
        }

        const bool was_active = impl_->active_message_dialog_request_id_.has_value() &&
                                *impl_->active_message_dialog_request_id_ == request_id;
        if (was_active) {
            impl_->active_message_dialog_request_id_.reset();
            on_hide_message_dialog(it->second.app_id, request_id);
            closed_active = true;
        } else {
            remove_queued_message_dialog(request_id);
        }

        auto record = std::move(it->second);
        impl_->message_dialog_requests_.erase(it);
        publish_message_dialog_closed(
        MessageDialogResult{
            .request_id = record.request_id,
            .app_id = record.app_id,
            .button_index = -1,
            .button_role = MessageDialogButtonRole::Invalid,
            .reason = MessageDialogCloseReason::Closed,
        },
        std::move(record.handler)
        );
    }

    if (closed_active) {
        auto show_result = show_next_message_dialog();
        if (!show_result) {
            BROOKESIA_LOGW("Failed to show next message dialog after app cleanup: %1%", show_result.error());
        }
    }
}

std::expected<void, std::string> System::cancel_all_modal_requests()
{
    if (!impl_) {
        return {};
    }
    if (impl_->should_schedule_app_task()) {
        return impl_->run_task_sync<std::expected<void, std::string>>(
                   SYSTEM_APP_TASK_GROUP,
        [this]() {
            return cancel_all_modal_requests();
        },
        std::unexpected("Failed to post modal cancellation task")
               );
    }

    // Cancel queued message dialogs before the active one so closing the active
    // request cannot mount queued dialogs during modal host teardown.
    auto queued_ids = impl_->queued_message_dialog_requests_;
    for (const auto request_id : queued_ids) {
        auto closed = close_message_dialog(
                          INVALID_APP_ID, request_id, -1, MessageDialogCloseReason::Closed, false, false
                      );
        if (!closed) {
            BROOKESIA_LOGW(
                "Failed to cancel queued message dialog: request_id(%1%), error(%2%)",
                request_id, closed.error()
            );
        }
    }
    if (impl_->active_message_dialog_request_id_.has_value()) {
        const auto active_id = *impl_->active_message_dialog_request_id_;
        auto closed = close_message_dialog(
                          INVALID_APP_ID, active_id, -1, MessageDialogCloseReason::Closed, false, true
                      );
        if (!closed) {
            BROOKESIA_LOGW(
                "Failed to cancel active message dialog: request_id(%1%), error(%2%)",
                active_id, closed.error()
            );
        }
    }

    std::vector<std::pair<AppId, KeyboardRequestId>> keyboard_requests;
    keyboard_requests.reserve(impl_->keyboard_requests_.size());
    for (const auto &[request_id, keyboard] : impl_->keyboard_requests_) {
        keyboard_requests.emplace_back(keyboard.app_id, request_id);
    }
    for (const auto &[app_id, request_id] : keyboard_requests) {
        auto closed = hide_app_keyboard(app_id, request_id);
        if (!closed) {
            BROOKESIA_LOGW(
                "Failed to cancel active keyboard request: app_id(%1%), request_id(%2%), error(%3%)",
                app_id, request_id, closed.error()
            );
        }
    }
    return {};
}

std::vector<AppInfo> System::list_apps() const
{
    std::vector<AppInfo> apps;
    const auto records = impl_->snapshot_app_records();
    apps.reserve(records.size());
    for (const auto &record : records) {
        apps.push_back(record->info);
    }
    return apps;
}

AppId System::launcher_app_id() const
{
    return impl_->launcher_app_id_;
}

std::optional<AppInfo> System::get_app(AppId app_id) const
{
    auto result = impl_->get_record(app_id);
    if (!result) {
        return std::nullopt;
    }
    return result.value()->info;
}

std::optional<AppInfo> System::get_active_app() const
{
    if (impl_->active_app_id_ == INVALID_APP_ID) {
        return std::nullopt;
    }
    return get_app(impl_->active_app_id_);
}

void System::set_system_type(std::string type)
{
    impl_->system_type_ = type.empty() ? BROOKESIA_SYSTEM_CORE_DEFAULT_SYSTEM_TYPE : std::move(type);
}

std::string System::get_system_type() const
{
    return impl_->system_type_;
}

SystemInfo System::get_system_info() const
{
    return on_get_system_info();
}

gui::Environment System::get_environment() const
{
    return impl_->environment_;
}

boost::json::object System::get_environment_json() const
{
    boost::json::object environment;
    environment["width_px"] = impl_->environment_.width_px;
    environment["height_px"] = impl_->environment_.height_px;
    environment["density"] = impl_->environment_.density;
    environment["font_scale"] = impl_->environment_.font_scale;
    environment["language"] = impl_->environment_.language;
    environment["theme_id"] = impl_->environment_.theme_id;
    return environment;
}

} // namespace esp_brookesia::system::core
