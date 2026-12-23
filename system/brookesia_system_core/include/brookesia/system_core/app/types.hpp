/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "boost/json.hpp"
#include "brookesia/gui_interface.hpp"
#include "brookesia/lib_utils/describe_helpers.hpp"
#include "brookesia/runtime_manager/types.hpp"
#include "brookesia/system_core/macro_configs.h"

namespace esp_brookesia::system::core {

using AppId = uint32_t;
inline constexpr AppId INVALID_APP_ID = 0;
using TimerId = uint64_t;
inline constexpr TimerId INVALID_TIMER_ID = 0;
using KeyboardRequestId = uint64_t;
inline constexpr KeyboardRequestId INVALID_KEYBOARD_REQUEST_ID = 0;
using MessageDialogRequestId = uint64_t;
inline constexpr MessageDialogRequestId INVALID_MESSAGE_DIALOG_REQUEST_ID = 0;

struct KeyboardRequestOptions {
    std::string title;
    std::string placeholder;
    std::string initial_text;
    int32_t max_length = 0;
    bool password = false;
    std::string mode = "text";
    std::vector<std::string> allowed_modes;
};
BROOKESIA_DESCRIBE_STRUCT(
    KeyboardRequestOptions,
    (),
    (title, placeholder, initial_text, max_length, password, mode, allowed_modes)
)

struct KeyboardResult {
    KeyboardRequestId request_id = INVALID_KEYBOARD_REQUEST_ID;
    AppId app_id = INVALID_APP_ID;
    bool confirmed = false;
    std::string text;
};
BROOKESIA_DESCRIBE_STRUCT(KeyboardResult, (), (request_id, app_id, confirmed, text))

using KeyboardResultHandler = std::function<void(const KeyboardResult &)>;

struct SystemInfo {
    std::string name;
    std::string version;
};
BROOKESIA_DESCRIBE_STRUCT(SystemInfo, (), (name, version))

enum class MessageDialogCloseReason {
    Button,
    Timeout,
    Closed,
};
BROOKESIA_DESCRIBE_ENUM(MessageDialogCloseReason, Button, Timeout, Closed)

enum class MessageDialogIcon {
    None,
    Information,
    Question,
    Warning,
    Critical,
};
BROOKESIA_DESCRIBE_ENUM(MessageDialogIcon, None, Information, Question, Warning, Critical)

enum class MessageDialogButtonRole {
    Invalid,
    Accept,
    Reject,
    Destructive,
    Action,
    Help,
    Yes,
    No,
};
BROOKESIA_DESCRIBE_ENUM(
    MessageDialogButtonRole,
    Invalid,
    Accept,
    Reject,
    Destructive,
    Action,
    Help,
    Yes,
    No
)

struct MessageDialogButton {
    std::string text;
    MessageDialogButtonRole role = MessageDialogButtonRole::Action;
};
BROOKESIA_DESCRIBE_STRUCT(MessageDialogButton, (), (text, role))

struct MessageDialogOptions {
    std::string text;
    std::string informative_text;
    MessageDialogIcon icon = MessageDialogIcon::None;
    std::vector<MessageDialogButton> buttons;
    int32_t auto_close_ms = 0;
};
BROOKESIA_DESCRIBE_STRUCT(MessageDialogOptions, (), (text, informative_text, icon, buttons, auto_close_ms))

struct MessageDialogResult {
    MessageDialogRequestId request_id = INVALID_MESSAGE_DIALOG_REQUEST_ID;
    AppId app_id = INVALID_APP_ID;
    int32_t button_index = -1;
    MessageDialogButtonRole button_role = MessageDialogButtonRole::Invalid;
    MessageDialogCloseReason reason = MessageDialogCloseReason::Closed;
};
BROOKESIA_DESCRIBE_STRUCT(MessageDialogResult, (), (request_id, app_id, button_index, button_role, reason))

using MessageDialogResultHandler = std::function<void(const MessageDialogResult &)>;

enum class AppKind {
    Native,
    Runtime,
};
BROOKESIA_DESCRIBE_ENUM(AppKind, Native, Runtime)

enum class AppState {
    Installed,
    Starting,
    Running,
    Paused,
    Stopping,
    Stopped,
    Error,
};
BROOKESIA_DESCRIBE_ENUM(AppState, Installed, Starting, Running, Paused, Stopping, Stopped, Error)

enum class GuiRootKind {
    None,
    File,
    JsonString,
    GspBundle,
};
BROOKESIA_DESCRIBE_ENUM(GuiRootKind, None, File, JsonString, GspBundle)

/**
 * @brief GUI implementation selected by an app package.
 *
 * This is independent from runtime::BackendType, which selects the application
 * execution backend such as JavaScript.
 */
enum class GuiBackend {
    Lvgl,
    Gsp,
};
BROOKESIA_DESCRIBE_ENUM(GuiBackend, Lvgl, Gsp)

enum class GuiAppLayer {
    AppDefault,
    AppTop,
    SystemBottom,
    SystemTop,
};
BROOKESIA_DESCRIBE_ENUM(GuiAppLayer, AppDefault, AppTop, SystemBottom, SystemTop)

struct GuiScreenFlowEntry {
    std::string screen_flow;
    GuiAppLayer layer = GuiAppLayer::AppDefault;
    gui::MountStackMode mount_mode = gui::MountStackMode::Replace;
    int32_t z_order = 0;
};
BROOKESIA_DESCRIBE_STRUCT(GuiScreenFlowEntry, (), (screen_flow, layer, mount_mode, z_order))

struct AppGuiResources {
    std::vector<gui::RuntimeImageResource> images;
    std::vector<gui::RuntimeFontResource> fonts;
};
BROOKESIA_DESCRIBE_STRUCT(AppGuiResources, (), (images, fonts))

struct AppGuiDescriptor {
    GuiRootKind root_kind = GuiRootKind::None;
    std::string root;
    AppGuiResources resources;
    std::vector<GuiScreenFlowEntry> screen_flows;
    /// GSP bundle only: the scene to show first for each system theme id. A theme that is not listed starts on scene 0.
    std::map<std::string, uint16_t> start_scenes{};
};
BROOKESIA_DESCRIBE_STRUCT(AppGuiDescriptor, (), (root_kind, root, resources, screen_flows))

struct RuntimeAppResourceDescriptor {
    std::string icon_id;
    /**
     * @brief Preload and retain this runtime app's GUI DOM when it is installed.
     *
     * This only loads the GUI document; it does not start lifecycle callbacks or screen flows.
     * Enable it for apps whose launch latency is worth the extra resident PSRAM.
     */
    bool preload_dom = false;
    AppGuiDescriptor gui;
};
BROOKESIA_DESCRIBE_STRUCT(RuntimeAppResourceDescriptor, (), (icon_id, preload_dom, gui))

struct AppManifestService {
    std::string name;
    std::string version;
};
BROOKESIA_DESCRIBE_STRUCT(AppManifestService, (), (name, version))

/**
 * @brief Role of an application in the system.
 *
 * `Normal` apps are ordinary child apps. `Launcher` apps are home/launcher
 * candidates selected once at startup (see `LauncherConfig`). Defaults to
 * `Normal`; appending this field keeps existing designated initializers and
 * legacy manifests (which omit `role`) valid.
 */
enum class AppRole {
    Normal,
    Launcher,
};
BROOKESIA_DESCRIBE_ENUM(AppRole, Normal, Launcher)

struct AppManifest {
    std::string id;
    std::string name;
    std::map<std::string, std::string> localized_names;
    std::string version = "0.1.0";
    AppKind kind = AppKind::Native;
    bool visible = true;
    /**
     * @brief Preload and retain this app's GUI DOM when it is installed.
     *
     * This does not start the app or mount its screen flows. It moves JSON UI parse/load
     * cost out of the user-visible launch path at the cost of resident GUI memory.
     */
    bool preload_dom = false;
    std::string icon_id;
    std::vector<std::string> supported_systems;
    std::string icon_path;
    runtime::BackendType runtime_type = runtime::BackendType::Unknown;
    std::string app_path;
    std::string entry;
    std::string resource_dir;
    std::vector<std::string> arguments;
    std::vector<AppManifestService> services = {};
    /**
     * @brief GUI backend declared by the package.
     *
     * Omitted manifest.gui.backend means Lvgl, which keeps existing JSON UI packages valid.
     * GSP packages must set this explicitly and point profile.json at a deployable bundle.
     */
    GuiBackend gui_backend = GuiBackend::Lvgl;
    /**
     * @brief Application role. Defaults to `AppRole::Normal`.
     *
     * Appended at the end to keep existing designated initializers and
     * serialized manifests without a `role` key valid; no other ordering or
     * field is changed.
     */
    AppRole role = AppRole::Normal;
};
BROOKESIA_DESCRIBE_STRUCT(
    AppManifest,
    (),
    (
        id,
        name,
        localized_names,
        version,
        kind,
        visible,
        preload_dom,
        icon_id,
        supported_systems,
        icon_path,
        runtime_type,
        app_path,
        entry,
        resource_dir,
        arguments,
        services,
        gui_backend,
        role
    )
)

inline std::string resolve_app_display_name(const AppManifest &manifest, std::string_view language = {})
{
    auto find_localized_name = [&manifest](std::string_view key) {
        auto it = manifest.localized_names.find(std::string(key));
        return it != manifest.localized_names.end() ? it->second : std::string();
    };

    if (!language.empty()) {
        auto name = find_localized_name(language);
        if (!name.empty()) {
            return name;
        }
    }
    auto english_name = find_localized_name("en");
    if (!english_name.empty()) {
        return english_name;
    }
    for (const auto &[_, name] : manifest.localized_names) {
        if (!name.empty()) {
            return name;
        }
    }
    if (!manifest.name.empty()) {
        return manifest.name;
    }
    return manifest.id;
}

inline bool has_app_icon_image(const AppManifest &manifest)
{
    return !manifest.icon_id.empty() && !manifest.icon_path.empty();
}

inline const std::string &resolve_app_icon_resource_id(const AppManifest &manifest)
{
    // Global GUI image ids are scoped to manifest.id so apps can reuse local
    // icon image ids such as "launcher_icon" inside their package index.json.
    return manifest.id;
}

struct AppInfo {
    AppId app_id = INVALID_APP_ID;
    AppManifest manifest;
    AppState state = AppState::Installed;
    std::string last_error;
};
BROOKESIA_DESCRIBE_STRUCT(AppInfo, (), (app_id, manifest, state, last_error))

struct GuiThemeLanguage {
    std::string theme_id;
    std::string language;
};
BROOKESIA_DESCRIBE_STRUCT(GuiThemeLanguage, (), (theme_id, language))

} // namespace esp_brookesia::system::core
