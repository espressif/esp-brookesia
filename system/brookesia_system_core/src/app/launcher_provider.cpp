/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/system_core/app/launcher_provider.hpp"

#include <utility>

#include "brookesia/system_core/system/system.hpp"
#include "private/utils.hpp"

namespace esp_brookesia::system::core {
namespace {

constexpr const char *ACTION_OPEN_APP = "open_app";
constexpr const char *ACTION_CLOSE_APP = "close_app";
constexpr const char *ACTION_HOME = "home";

} // namespace

struct LauncherProvider::Session {
    Session(SystemApi system_api, ILauncherUi *launcher_ui)
        : api(std::move(system_api))
        , ui(launcher_ui)
    {}

    std::atomic<bool> active{false};
    const SystemApi api;
    ILauncherUi *ui = nullptr; // App-task-domain only; cleared before ui->destroy()
};

void LauncherProvider::detach_ui_on_app_task(const std::shared_ptr<Session> &session)
{
    if (!session) {
        return;
    }
    session->active.store(false, std::memory_order_release);
    auto clear_ui = [session]() {
        session->ui = nullptr;
    };
    if (session->api.system_ != nullptr) {
        (void)session->api.system_->run_system_app_task_sync(std::move(clear_ui));
        return;
    }
    clear_ui();
}

std::shared_ptr<LauncherProvider::Session> LauncherProvider::detach_session()
{
    std::shared_ptr<Session> old_session;
    {
        std::lock_guard<std::mutex> lock(session_mutex_);
        old_session = std::move(session_);
    }
    if (old_session) {
        old_session->active.store(false, std::memory_order_release);
    }
    return old_session;
}

LauncherProvider::~LauncherProvider()
{
    auto old_session = detach_session();
    started_ = false;
    if (ui_ != nullptr) {
        ui_->set_event_handler(nullptr);
    }
    detach_ui_on_app_task(old_session);
    ui_ = nullptr;
    context_ = nullptr;
}

bool LauncherProvider::register_ui(ILauncherUi &ui)
{
    auto old_session = detach_session();
    started_ = false;
    context_ = nullptr;
    if (ui_ != nullptr && ui_ != &ui) {
        ui_->set_event_handler(nullptr);
    }
    detach_ui_on_app_task(old_session);
    ui_ = &ui;
    // Before start(), wire a stateless sink that never touches provider members.
    ui_->set_event_handler([](const LauncherUiEvent & event) {
        BROOKESIA_LOGW("Launcher event '%1%' before start; ignored", event.action);
    });
    return true;
}

bool LauncherProvider::start(AppContext &context, lv_obj_t *parent)
{
    auto old_session = detach_session();
    started_ = false;
    detach_ui_on_app_task(old_session);
    context_ = &context;
    if (ui_ == nullptr) {
        BROOKESIA_LOGW("LauncherProvider::start() without a registered UI");
        context_ = nullptr;
        return false;
    }

    // Bind GUI callbacks to an immutable session snapshot so GUI threads never
    // read mutable provider state concurrently with App-task resume()/stop().
    auto session = std::make_shared<Session>(context.system_service(), ui_);
    ui_->set_event_handler([session](const LauncherUiEvent & event) {
        handle_session_event(session, event);
    });
    const bool ui_created = ui_->create(parent);
    if (!ui_created) {
        /* The launcher UI is not up, so the provider must not keep the adapter:
         * the caller owns it and will destroy it after the reported failure.
         * Holding a stale reference here turned a failed start into a
         * use-after-free on the next stop()/on_event(). Release any partially
         * created page and drop every non-owning reference instead. */
        BROOKESIA_LOGW("Launcher UI create() failed; launcher stays stopped");
        ui_->set_event_handler(nullptr);
        detach_ui_on_app_task(session);
        ui_->destroy();
        ui_ = nullptr;
        context_ = nullptr;
        return false;
    }

    session->active.store(true, std::memory_order_release);
    {
        std::lock_guard<std::mutex> lock(session_mutex_);
        session_ = session;
    }
    started_ = true;
    refresh_apps();
    return true;
}

bool LauncherProvider::resume(AppContext &context)
{
    if (!started_ || ui_ == nullptr) {
        /* Nothing to resume: resume() only refreshes the already-created
         * launcher UI, it never re-establishes a provider that has not started,
         * failed to start, or was stopped. */
        BROOKESIA_LOGW("LauncherProvider::resume() without a started UI");
        return false;
    }
    context_ = &context;
    refresh_apps();
    return true;
}

void LauncherProvider::stop(AppContext & /*context*/)
{
    auto old_session = detach_session();
    started_ = false;
    if (ui_ != nullptr) {
        ui_->set_event_handler(nullptr);
    }
    // Synchronize UI detachment on the App task strand so any queued `home`
    // refresh finishes (or observes `active == false`) before `ui_->destroy()`.
    detach_ui_on_app_task(old_session);
    if (ui_ != nullptr) {
        ui_->destroy();
    }
    ui_ = nullptr;
    context_ = nullptr;
}

void LauncherProvider::on_event(const LauncherUiEvent &event)
{
    std::shared_ptr<Session> session;
    {
        std::lock_guard<std::mutex> lock(session_mutex_);
        session = session_;
    }
    handle_session_event(session, event);
}

void LauncherProvider::handle_session_event(
    const std::shared_ptr<Session> &session,
    const LauncherUiEvent &event
)
{
    if (!session || !session->active.load(std::memory_order_acquire)) {
        BROOKESIA_LOGW("Launcher event '%1%' before start; ignored", event.action);
        return;
    }
    if (event.action == ACTION_OPEN_APP) {
        if (!event.app_id.has_value()) {
            // Missing app_id: error, do not call SystemApi.
            BROOKESIA_LOGW("Launcher event '%1%' missing app_id; ignored", event.action);
            return;
        }
        dispatch_lifecycle_action(session, true, *event.app_id);
        return;
    }
    if (event.action == ACTION_CLOSE_APP) {
        if (!event.app_id.has_value()) {
            // Missing app_id: error, do not call SystemApi.
            BROOKESIA_LOGW("Launcher event '%1%' missing app_id; ignored", event.action);
            return;
        }
        dispatch_lifecycle_action(session, false, *event.app_id);
        return;
    }
    if (event.action == ACTION_HOME) {
        dispatch_home_refresh(session);
        return;
    }
    // Unknown action: ignore and record warning.
    BROOKESIA_LOGW("Launcher event unknown action '%1%'; ignored", event.action);
}

void LauncherProvider::dispatch_lifecycle_action(
    const std::shared_ptr<Session> &session,
    bool open,
    AppId app_id
)
{
    auto run_action = [session, open, app_id]() {
        if (!session || !session->active.load(std::memory_order_acquire)) {
            return;
        }
        auto result = open ? session->api.start_app(app_id) : session->api.stop_app(app_id);
        if (!result) {
            // Record/log; do not crash, do not auto-retry.
            BROOKESIA_LOGW(
                "Launcher %1%(%2%) failed: %3%",
                open ? "start_app" : "stop_app", app_id, result.error()
            );
        }
    };
    /* Forward app lifecycle transitions asynchronously onto the system app
     * task so UI adapters can invoke the event handler directly from LVGL
     * callbacks (which hold the LVGL lock) without deadlocking against
     * SystemApp -> SystemGui synchronization. */
    if (session->api.system_ != nullptr) {
        auto posted = session->api.system_->post_system_app_task_queued(std::move(run_action));
        if (!posted) {
            BROOKESIA_LOGW(
                "Launcher failed to queue %1%(%2%): %3%",
                open ? "start_app" : "stop_app", app_id, posted.error()
            );
        }
        return;
    }
    run_action();
}

void LauncherProvider::dispatch_home_refresh(const std::shared_ptr<Session> &session)
{
    auto run_refresh = [session]() {
        if (!session || !session->active.load(std::memory_order_acquire) || session->ui == nullptr) {
            return;
        }
        session->ui->set_apps(session->api.list_apps());
    };
    /* Queue home refreshes onto the system app task so GUI callbacks never call
     * `list_apps()` or `set_apps()` under a provider mutex while holding the
     * LVGL lock, keeping UI refreshes serialized with start/resume/stop. */
    if (session->api.system_ != nullptr) {
        auto posted = session->api.system_->post_system_app_task_queued(std::move(run_refresh));
        if (!posted) {
            BROOKESIA_LOGW("Launcher failed to queue home refresh: %1%", posted.error());
        }
        return;
    }
    run_refresh();
}

void LauncherProvider::refresh_apps()
{
    if (!started_ || ui_ == nullptr || context_ == nullptr) {
        return;
    }
    std::shared_ptr<Session> session;
    {
        std::lock_guard<std::mutex> lock(session_mutex_);
        session = session_;
    }
    if (!session) {
        return;
    }
    auto run_refresh = [session]() {
        if (!session->active.load(std::memory_order_acquire) || session->ui == nullptr) {
            return;
        }
        session->ui->set_apps(session->api.list_apps());
    };
    if (session->api.system_ != nullptr) {
        auto synced = session->api.system_->run_system_app_task_sync(std::move(run_refresh));
        if (!synced) {
            BROOKESIA_LOGW("Launcher failed to refresh apps on app task: %1%", synced.error());
        }
        return;
    }
    run_refresh();
}

} // namespace esp_brookesia::system::core
