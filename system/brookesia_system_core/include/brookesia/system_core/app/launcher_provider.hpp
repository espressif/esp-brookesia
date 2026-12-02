/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "brookesia/system_core/app/context.hpp"
#include "brookesia/system_core/app/system_api.hpp"
#include "brookesia/system_core/app/types.hpp"

#if __has_include("lvgl/lvgl.h")
#   include "lvgl/lvgl.h"
#elif __has_include("lvgl.h")
#   include "lvgl.h"
#else
// LVGL not on the include path: keep the frozen C ABI type name available.
struct _lv_obj_t;
using lv_obj_t = _lv_obj_t;
#endif

namespace esp_brookesia::system::core {

/**
 * @brief Launcher UI event delivered by a launcher UI adapter.
 *
 * `action` is one of `open_app`, `close_app`, `home`. Unknown actions are
 * ignored with a warning. `open_app`/`close_app` require `app_id`; a missing
 * `app_id` is an error and `SystemApi` is not called.
 */
struct LauncherUiEvent {
    std::string action;       // open_app / close_app / home
    std::optional<AppId> app_id;
};

/**
 * @brief Thin companion UI interface for a launcher.
 *
 * A UI adapter receives LVGL/GSP events, builds a `LauncherUiEvent`, and calls
 * the handler registered with `set_event_handler`, which routes to
 * `LauncherProvider::on_event()`. Lifecycle actions (`open_app`/`close_app`)
 * are forwarded asynchronously onto the system app task by `LauncherProvider`,
 * so adapters may invoke the handler directly from LVGL/GUI event callbacks
 * without blocking the GUI lock. No observer API is added.
 */
class ILauncherUi {
public:
    using EventHandler = std::function<void(const LauncherUiEvent &)>;

    virtual ~ILauncherUi() = default;

    virtual bool create(lv_obj_t *parent) = 0;
    virtual void destroy() = 0;
    virtual void set_apps(const std::vector<AppInfo> &apps) = 0;
    virtual void set_event_handler(EventHandler handler) = 0;
};

/**
 * @brief Thin launcher provider.
 *
 * Only responsibilities: through `AppContext::system_service()` call
 * `list_apps` / `start_app` / `stop_app`; refresh the app list on
 * start/resume/home; register/destroy the launcher page; clear references and
 * action handler on stop. Non-owning references to `AppContext`/`SystemApi`
 * and `ILauncherUi` are kept; no event queuing, no observation window, no
 * double-launcher state, no runtime hot-swap, no 100ms rollback.
 *
 * Threading / synchronization contract:
 * - `register_ui()`, `start()`, `resume()`, `stop()`, and destruction belong
 *   to the App task domain (serialized by the caller/app lifecycle).
 * - The event handler installed via `ILauncherUi::set_event_handler()` captures
 *   an immutable per-start session snapshot and may be invoked directly from
 *   GUI/LVGL callbacks without touching mutable provider members or acquiring
 *   a UI mutex; `open_app`, `close_app`, and `home` are queued onto the system
 *   App task so `list_apps()` and `ILauncherUi::set_apps()` stay serialized
 *   with `start()`, `resume()`, and `stop()`.
 * - `stop()` invalidates the session, clears the adapter event handler, and
 *   synchronizes UI detachment on the App task strand before calling
 *   `ui->destroy()`.
 */
class LauncherProvider {
public:
    LauncherProvider() = default;
    ~LauncherProvider();
    LauncherProvider(const LauncherProvider &) = delete;
    LauncherProvider &operator=(const LauncherProvider &) = delete;

    /** @brief Register a thin UI adapter and wire this provider as its
     * event sink. The reference is non-null by contract; always succeeds. */
    bool register_ui(ILauncherUi &ui);

    /**
     * @brief Start the launcher: remember context, wire the event handler,
     * create the UI on `parent`, and refresh the app list.
     *
     * @return `false` when no UI is registered or the UI's `create()` fails.
     *         On failure the provider releases the adapter (handler cleared,
     *         `destroy()` called) and keeps no reference, so the caller may
     *         destroy the adapter right away.
     */
    bool start(AppContext &context, lv_obj_t *parent);

    /** @brief Refresh `list_apps` and restore the UI. Returns false when no
     *         launcher UI was started (it never re-establishes a stopped provider). */
    bool resume(AppContext &context);

    /** @brief Stop: destroy UI, clear action handler and non-owning refs. */
    void stop(AppContext &context);

    /** @brief Handle a launcher UI event. */
    void on_event(const LauncherUiEvent &event);

private:
    struct Session;

    static void handle_session_event(const std::shared_ptr<Session> &session, const LauncherUiEvent &event);
    static void dispatch_lifecycle_action(const std::shared_ptr<Session> &session, bool open, AppId app_id);
    static void dispatch_home_refresh(const std::shared_ptr<Session> &session);
    static void detach_ui_on_app_task(const std::shared_ptr<Session> &session);
    std::shared_ptr<Session> detach_session();
    void refresh_apps();

    AppContext *context_ = nullptr;   // non-owning, App task domain
    ILauncherUi *ui_ = nullptr;       // non-owning, App task domain
    bool started_ = false;            // App task domain
    mutable std::mutex session_mutex_;
    std::shared_ptr<Session> session_;
};

} // namespace esp_brookesia::system::core
