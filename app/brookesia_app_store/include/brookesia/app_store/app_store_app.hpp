/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "brookesia/lib_utils/signal.hpp"

#include "brookesia/service_helper/network/http.hpp"
#include "brookesia/service_manager/function/definition.hpp"
#include "brookesia/system_core.hpp"

namespace esp_brookesia::app::app_store {

/**
 * @brief Built-in app store application for browsing, downloading, installing, and removing apps.
 */
class AppStoreApp final: public system::core::IApp {
public:
    /**
     * @brief Create an app store application instance.
     */
    AppStoreApp();

    /**
     * @brief Destroy the app store application instance.
     */
    ~AppStoreApp() override;

    /* Counts entries into the manual app_store.refresh handler. Startup
     * network checks do not increment it. */
    static std::uint32_t manual_refresh_count();

    system::core::AppManifest get_manifest() const override;
    system::core::AppGuiDescriptor get_gui_descriptor() const override;
    std::expected<void, std::string> on_start(system::core::AppContext &context) override;
    std::expected<void, std::string> on_stop(system::core::AppContext &context) override;
    std::expected<void, std::string> on_action(
        system::core::AppContext &context,
        std::string_view action
    ) override;
    std::expected<void, std::string> on_timer(
        system::core::AppContext &context,
        system::core::TimerId timer_id,
        std::string_view name
    ) override;

private:
    enum class ViewMode {
        Store,
        Installed,
        Local,
    };

    enum class VisibleItemKind {
        Store,
        Installed,
        Local,
    };

    enum class IndexLoadMode {
        CacheOnly,
        RemoteRefresh,
    };

    enum class NetworkCheckPurpose {
        StartupCache,
        StartupRemoteRefresh,
        ManualRemoteRefresh,
    };

    enum class MessageDialogPurpose {
        None,
        Download,
        Install,
        Uninstall,
        DeleteLocalPackage,
        TimeSyncRetry,
    };

    enum class LocalPackageAction {
        None,
        Install,
        Update,
    };

    enum class PendingRefreshResultType {
        None,
        Completed,
        Failed,
        Canceled,
    };

    enum class PendingHttpEventType {
        Progress,
        Completed,
        Failed,
        Canceled,
        GeneralStateChanged,
    };

    enum class IconUpdatePurpose {
        None,
        LazyVisiblePage,
    };

    enum class StartupLoadPhase {
        None,
        Prepare,
        LoadingCache,
    };

    enum class LocalPackageScanPhase {
        None,
        StatDirectory,
        ParsePackages,
    };

    enum class DeferredOperationType {
        None,
        Refresh,
        InstallLocalPackage,
        InstallPackage,
        UninstallInstalledApp,
        DeleteLocalPackage,
    };

    struct VisibleItemRef {
        VisibleItemKind kind = VisibleItemKind::Store;
        size_t index = 0;
    };

    struct StoreEntry {
        std::string package_name;
        std::string manifest_id;
        std::map<std::string, std::string> app_names;
        std::map<std::string, std::string> descriptions;
        std::string latest_version;
        std::vector<std::string> categories;
        std::string icon_url;
        std::string metadata_url;
        std::string download_url;
        std::string sha256;
        std::string updated_at;
        std::string schema_error;
        std::string item_path;
        std::string icon_resource_id;
        std::string icon_file_path;
        std::string pending_icon_resource_id;
        std::filesystem::path cached_package_path;
        std::filesystem::path download_path;
        std::filesystem::path icon_download_path;
        uintmax_t cached_package_size = 0;
        uint64_t download_request_id = 0;
        uint64_t icon_request_id = 0;
        uint64_t metadata_request_id = 0;
        uint64_t size_metadata_request_id = 0;
        uint64_t download_size = 0;
        uint32_t downloaded = 0;
        uint32_t total = 0;
        std::string installed_version;
        system::core::TimerId metadata_watchdog_timer_id = system::core::INVALID_TIMER_ID;
        system::core::TimerId download_watchdog_timer_id = system::core::INVALID_TIMER_ID;
        bool downloading = false;
        bool metadata_loading = false;
        bool size_metadata_loading = false;
        bool size_metadata_failed = false;
        bool installed = false;
        bool update_available = false;
        bool cached = false;
    };

    struct LocalPackageEntry {
        std::filesystem::path package_path;
        std::string file_name;
        std::string manifest_id;
        std::map<std::string, std::string> app_names;
        std::string version;
        std::string schema_error;
        std::string item_path;
        std::string icon_resource_id;
        uintmax_t file_size = 0;
        bool installed = false;
    };

    struct InstalledAppEntry {
        system::core::AppInfo app;
        std::string item_path;
        std::string icon_resource_id;
        std::string pending_icon_resource_id;
    };

    struct LocalPackageScanCandidate {
        std::filesystem::path package_path;
        uintmax_t file_size = 0;
    };

    struct PendingHttpEvent {
        PendingHttpEventType type = PendingHttpEventType::Completed;
        double request_id = 0;
        boost::json::object response{};
        std::string state{};
        size_t memory_bytes = 0;
    };

    struct DeferredOperation {
        DeferredOperationType type = DeferredOperationType::None;
        uint64_t generation = 0;
        ViewMode view_mode = ViewMode::Store;
        size_t index = 0;
        system::core::AppId app_id = system::core::INVALID_APP_ID;
        uint64_t download_request_id = 0;
        std::filesystem::path package_path;
        std::string app_name;
        std::string manifest_id;
    };

    using HttpRequestSubmitSuccessHandler = std::function<void(uint64_t)>;
    using HttpRequestSubmitFailureHandler = std::function<void(std::string)>;

    std::expected<void, std::string> subscribe_actions(system::core::AppContext &context);
    void schedule_startup_load(system::core::AppContext &context);
    std::expected<void, std::string> process_startup_load(system::core::AppContext &context);
    void stop_startup_load_timer(system::core::AppContext &context);
    void cancel_startup_load(system::core::AppContext &context);
    bool schedule_deferred_operation(system::core::AppContext &context, DeferredOperation operation);
    bool start_deferred_operation_timer(system::core::AppContext &context);
    void cancel_deferred_operation(system::core::AppContext &context);
    std::expected<void, std::string> process_deferred_operation(
        system::core::AppContext &context,
        system::core::TimerId timer_id
    );
    std::expected<void, std::string> execute_deferred_operation(
        system::core::AppContext &context,
        DeferredOperation operation
    );
    std::expected<void, std::string> execute_deferred_refresh(
        system::core::AppContext &context,
        ViewMode requested_view_mode
    );
    bool start_cached_index_load_async(system::core::AppContext &context);
    void submit_next_cached_index_load(uint64_t generation);
    void handle_cached_index_load_result(
        uint64_t generation,
        std::filesystem::path path,
        service::FunctionResult &&result
    );
    void finish_cached_index_load_without_cache(std::string error_message);
    void bind_http_service();
    void release_http_service();
    void bind_device_service();
    void release_device_service();
    void bind_storage_service();
    void release_storage_service();
    void disconnect_http_events();
    void subscribe_http_events();
    std::filesystem::path resolve_resource_dir(system::core::AppContext &context) const;
    std::vector<system::core::AppStorageDirs> app_storage_dirs(system::core::AppContext &context) const;
    std::filesystem::path cache_dir(system::core::AppContext &context) const;
    std::vector<std::filesystem::path> cache_dirs(system::core::AppContext &context) const;
    std::filesystem::path download_dir(system::core::AppContext &context) const;
    std::vector<std::filesystem::path> download_dirs(system::core::AppContext &context) const;
    std::filesystem::path app_cache_relative_dir(std::string_view package_name) const;
    std::filesystem::path app_cache_relative_file(
        std::string_view package_name,
        const std::filesystem::path &file_name
    ) const;
    std::filesystem::path metadata_cache_relative_path(const StoreEntry &entry) const;
    std::filesystem::path icon_cache_relative_path(std::string_view package_name) const;
    std::filesystem::path package_cache_relative_path(const StoreEntry &entry, bool partial) const;
    std::vector<std::filesystem::path> cached_icon_file_candidates(
        system::core::AppContext &context,
        const std::vector<std::string> &keys
    ) const;
    std::vector<std::filesystem::path> cache_file_candidates(
        system::core::AppContext &context,
        const std::filesystem::path &relative_path
    ) const;
    std::optional<std::filesystem::path> writable_cache_file(
        system::core::AppContext &context,
        const std::filesystem::path &relative_path
    ) const;
    bool write_cache_text_file(
        system::core::AppContext &context,
        const std::filesystem::path &relative_path,
        std::string_view text
    ) const;
    void prefer_external_install_storage(system::core::AppContext &context) const;
    void refresh_storage_capacity(system::core::AppContext &context);
    void handle_storage_filesystems_result(uint64_t generation, service::FunctionResult &&result);
    void handle_storage_capacity_result(uint64_t generation, service::FunctionResult &&result);
    void refresh_installed_apps(system::core::AppContext &context);
    void apply_installed_state();
    void start_local_package_scan(system::core::AppContext &context, bool refresh_view);
    void cancel_local_package_scan(system::core::AppContext &context);
    void submit_next_local_package_scan_dir(uint64_t generation);
    void handle_local_package_scan_stat_result(
        uint64_t generation,
        std::filesystem::path packages_dir,
        service::FunctionResult &&result
    );
    void handle_local_package_scan_list_result(
        uint64_t generation,
        std::filesystem::path packages_dir,
        service::FunctionResult &&result
    );
    void schedule_local_package_scan_step(system::core::AppContext &context);
    std::expected<void, std::string> process_local_package_scan_step(system::core::AppContext &context);
    void finish_local_package_scan(system::core::AppContext &context);
    void rebuild_local_package_index();
    void show_pending_delete_local_package_success_dialog(system::core::AppContext &context);
    void show_remote_refresh_pending_dialog(system::core::AppContext &context);
    std::expected<void, std::string> start_remote_refresh(system::core::AppContext &context);
    std::expected<void, std::string> start_remote_refresh_request(system::core::AppContext &context);
    std::expected<void, std::string> parse_index_json(
        system::core::AppContext &context,
        std::string_view json,
        std::string_view index_url,
        IndexLoadMode mode
    );
    std::expected<void, std::string> populate_entries(system::core::AppContext &context);
    void clear_entry_views(system::core::AppContext &context);
    std::string make_title_text(size_t visible_count) const;
    std::expected<void, std::string> refresh_i18n(system::core::AppContext &context);
    std::expected<void, std::string> refresh_ui(system::core::AppContext &context);
    std::expected<void, std::string> scroll_list_to_top(system::core::AppContext &context);
    std::expected<void, std::string> refresh_entry(system::core::AppContext &context, size_t index);
    void start_visible_size_metadata_requests(system::core::AppContext &context);
    void start_visible_icon_update(system::core::AppContext &context);
    void process_size_metadata_step(system::core::AppContext &context);
    void schedule_size_metadata_step(system::core::AppContext &context, int delay_ms);
    void stop_size_metadata_timer(system::core::AppContext &context);
    bool has_size_metadata_request_in_flight() const;
    std::optional<size_t> find_next_visible_size_metadata_index() const;
    bool should_fetch_size_metadata(const StoreEntry &entry) const;
    bool should_fetch_icon(const StoreEntry &entry) const;
    std::vector<VisibleItemRef> build_visible_items() const;
    void clamp_list_page();
    LocalPackageAction get_local_package_action(const LocalPackageEntry &entry) const;
    void handle_primary_action(const gui::Event &event);
    void handle_local_delete_action(const gui::Event &event);
    void request_delete_local_package(system::core::AppContext &context, size_t index);
    void delete_local_package(system::core::AppContext &context);
    void delete_local_package(
        system::core::AppContext &context,
        const std::filesystem::path &package_path,
        std::string package_name
    );
    void start_view_mode_load(system::core::AppContext &context, ViewMode mode);
    std::expected<void, std::string> process_view_mode_load(system::core::AppContext &context);
    void stop_view_mode_load_timer(system::core::AppContext &context);
    void set_view_mode(system::core::AppContext &context, ViewMode mode);
    void start_or_cancel_download(system::core::AppContext &context, size_t index);
    void start_metadata_request(system::core::AppContext &context, size_t index);
    bool start_size_metadata_request(system::core::AppContext &context, size_t index);
    void start_download(system::core::AppContext &context, size_t index);
    std::expected<void, std::string> parse_metadata_json(
        system::core::AppContext &context,
        size_t index,
        std::string_view json
    );
    std::expected<void, std::string> parse_size_metadata_json(
        system::core::AppContext &context,
        size_t index,
        std::string_view json
    );
    std::expected<void, std::string> apply_metadata_json_to_entry(
        StoreEntry &entry,
        std::string_view json,
        bool require_download_url,
        bool require_size,
        bool require_identity
    ) const;
    void apply_cached_metadata(system::core::AppContext &context, StoreEntry &entry);
    void write_metadata_cache(
        system::core::AppContext &context,
        const StoreEntry &entry,
        std::string_view json
    ) const;
    std::expected<void, std::string> install_package(
        system::core::AppContext &context,
        const std::filesystem::path &path,
        std::string_view name
    );
    void install_local_package(system::core::AppContext &context, size_t index);
    void install_store_package(system::core::AppContext &context, size_t index, const std::filesystem::path &path);
    bool schedule_package_install(
        system::core::AppContext &context,
        const std::filesystem::path &path,
        std::string app_name,
        DeferredOperationType type,
        size_t index,
        std::string manifest_id = {},
        uint64_t download_request_id = 0
    );
    void uninstall_installed_app(system::core::AppContext &context, size_t index);
    void uninstall_installed_app(
        system::core::AppContext &context,
        system::core::AppId app_id,
        std::string manifest_id,
        std::string app_name
    );
    void cancel_download(StoreEntry &entry);
    void close_download_dialog_if_current(system::core::AppContext &context, uint64_t request_id);
    void clear_download_dialog_binding_if_current(uint64_t request_id);
    void mark_download_request_terminal(uint64_t request_id);
    bool is_download_request_terminal(uint64_t request_id) const;
    bool is_store_install_pending(size_t index) const;
    bool is_local_install_pending(size_t index) const;
    bool is_uninstall_pending(system::core::AppId app_id) const;
    void start_metadata_watchdog(system::core::AppContext &context, StoreEntry &entry);
    void start_download_watchdog(system::core::AppContext &context, StoreEntry &entry);
    void stop_metadata_watchdog(StoreEntry &entry);
    void stop_download_watchdog(StoreEntry &entry);
    std::expected<void, std::string> process_metadata_watchdog_timeout(
        system::core::AppContext &context,
        system::core::TimerId timer_id
    );
    std::expected<void, std::string> process_download_watchdog_timeout(
        system::core::AppContext &context,
        system::core::TimerId timer_id
    );
    void cancel_size_metadata_request(StoreEntry &entry);
    void cancel_size_metadata_requests();
    void show_download_preparing_dialog(system::core::AppContext &context, const StoreEntry &entry);
    void ensure_download_progress_dialog(system::core::AppContext &context, const StoreEntry &entry);
    void update_download_progress_dialog_if_current(system::core::AppContext &context, const StoreEntry &entry);
    bool transition_download_dialog_to_install_if_current(
        system::core::AppContext &context,
        uint64_t request_id,
        std::string_view app_name,
        const std::filesystem::path &package_path
    );
    void show_download_failed_dialog(
        system::core::AppContext &context,
        const StoreEntry &entry,
        std::string error_message
    );
    void show_insufficient_space_dialog(
        system::core::AppContext &context,
        const StoreEntry &entry,
        uint64_t required_bytes
    );
    std::string make_download_progress_detail(const StoreEntry &entry) const;
    void cancel_remote_refresh();
    void start_refresh_request_watchdog(system::core::AppContext &context, uint32_t timeout_ms, uint32_t retry_count);
    void stop_refresh_request_watchdog(system::core::AppContext &context);
    void process_refresh_request_timeout(system::core::AppContext &context);
    void schedule_refresh_result_processing(
        system::core::AppContext &context,
        PendingRefreshResultType type,
        const boost::json::object &response_json = {}
    );
    void stop_refresh_result_timer(system::core::AppContext &context);
    void process_pending_refresh_result(system::core::AppContext &context);
    void handle_request_progress(double request_id, const boost::json::object &progress_json);
    void stop_http_event_timer(system::core::AppContext &context);
    void process_pending_http_events(system::core::AppContext &context);
    void handle_request_completed(double request_id, const boost::json::object &response_json);
    void handle_request_failed(double request_id, const boost::json::object &response_json);
    void handle_request_canceled(double request_id, const boost::json::object &response_json);
    void handle_http_general_state_changed(std::string_view state_text);
    void handle_metadata_completed(size_t index, const boost::json::object &response_json);
    void handle_metadata_failed(size_t index, const boost::json::object &response_json);
    void handle_metadata_canceled(size_t index);
    void handle_size_metadata_completed(size_t index, const boost::json::object &response_json);
    void handle_size_metadata_failed(size_t index, const boost::json::object &response_json);
    void handle_size_metadata_canceled(size_t index);
    void handle_refresh_progress(const boost::json::object &progress_json);
    void handle_refresh_completed(const boost::json::object &response_json);
    void handle_refresh_failed(const boost::json::object &response_json);
    void handle_refresh_canceled();
    void handle_refresh_icon_progress(const boost::json::object &progress_json);
    void handle_refresh_icon_completed(const boost::json::object &response_json);
    void handle_refresh_icon_failed(const boost::json::object &response_json);
    void handle_refresh_icon_canceled();
    std::optional<size_t> find_entry_by_request(uint64_t request_id) const;
    std::optional<size_t> find_entry_by_metadata_request(uint64_t request_id) const;
    std::optional<size_t> find_entry_by_size_metadata_request(uint64_t request_id) const;
    std::optional<VisibleItemRef> find_visible_item_by_path(std::string_view path) const;
    void restart_visible_icon_update(system::core::AppContext &context);
    void cancel_refresh_icon_update(system::core::AppContext &context);
    void reset_refresh_icon_state();
    void apply_pending_icon_resources(system::core::AppContext &context);
    std::vector<VisibleItemRef> build_visible_icon_indices() const;
    std::optional<VisibleItemRef> current_refresh_icon_ref() const;
    void advance_refresh_icon_step(system::core::AppContext &context);
    void finish_refresh_icon_update(system::core::AppContext &context);
    std::expected<void, std::string> process_refresh_icon_step(system::core::AppContext &context);
    void schedule_refresh_icon_step(system::core::AppContext &context);
    void stop_refresh_icon_timer(system::core::AppContext &context);
    bool submit_http_request_async(
        system::core::AppContext &context,
        service::helper::Http::HttpRequest request,
        HttpRequestSubmitSuccessHandler success_handler,
        HttpRequestSubmitFailureHandler failure_handler
    );
    void handle_http_request_submit_result(
        uint64_t generation,
        HttpRequestSubmitSuccessHandler success_handler,
        HttpRequestSubmitFailureHandler failure_handler,
        service::FunctionResult &&result
    );
    void begin_time_sync_wait(system::core::AppContext &context);
    void stop_time_sync_timers(system::core::AppContext &context);
    void finish_time_sync_wait_success(system::core::AppContext &context);
    void finish_time_sync_wait_timeout(system::core::AppContext &context);
    void process_time_sync_success_close(system::core::AppContext &context);
    bool should_wait_for_http_time_sync() const;
    bool submit_network_check(system::core::AppContext &context, NetworkCheckPurpose purpose);
    void handle_network_check_result(
        uint64_t generation,
        NetworkCheckPurpose purpose,
        service::FunctionResult &&result
    );
    bool parse_network_ready(const boost::json::array &json, std::string &error_message) const;
    void show_network_unavailable_dialog(system::core::AppContext &context);
    system::core::MessageDialogOptions make_message_dialog_options(
        std::string text,
        std::string informative_text,
        system::core::MessageDialogIcon icon,
        int32_t auto_close_ms,
        std::vector<system::core::MessageDialogButton> buttons = {}
    ) const;
    void ensure_message_dialog(
        system::core::AppContext &context,
        std::string text,
        std::string informative_text,
        system::core::MessageDialogIcon icon,
        int32_t auto_close_ms,
        MessageDialogPurpose purpose = MessageDialogPurpose::None,
        std::vector<system::core::MessageDialogButton> buttons = {}
    );
    void update_message_dialog_if_visible(
        system::core::AppContext &context,
        std::string text,
        std::string informative_text,
        system::core::MessageDialogIcon icon,
        int32_t auto_close_ms,
        MessageDialogPurpose purpose = MessageDialogPurpose::None,
        std::vector<system::core::MessageDialogButton> buttons = {}
    );
    void hide_message_dialog_if_visible(system::core::AppContext &context);
    void clear_message_dialog_state();
    bool is_message_dialog_request_not_found(std::string_view error) const;
    void handle_message_dialog_result(const system::core::MessageDialogResult &result);
    void finish_remote_refresh_with_error(system::core::AppContext &context, std::string error_message);
    void finish_remote_refresh_success(system::core::AppContext &context);
    std::expected<void, std::string> register_icon(system::core::AppContext &context, size_t index);
    std::string register_cached_icon(system::core::AppContext &context, const std::vector<std::string> &keys);
    void unregister_icons(system::core::AppContext &context);
    std::optional<uint64_t> store_entry_package_size(const StoreEntry &entry) const;
    std::optional<uint64_t> find_installed_package_size(std::string_view manifest_id) const;
    std::string make_size_detail(uint64_t bytes) const;
    std::string localized(const std::map<std::string, std::string> &values) const;
    std::string tr(std::string_view key) const;
    std::string current_language() const;

    struct Impl;
    std::unique_ptr<Impl> impl_;
};

class AppStoreAppProvider final: public system::core::IAppProvider {
public:
    /**
     * @brief Get the manifest for the built-in app store app.
     *
     * @return App store application manifest.
     */
    system::core::AppManifest get_manifest() const override;

    /**
     * @brief Create an app store application instance.
     *
     * @return Shared application instance.
     */
    std::shared_ptr<system::core::IApp> create_app() override;
};

} // namespace esp_brookesia::app::app_store
