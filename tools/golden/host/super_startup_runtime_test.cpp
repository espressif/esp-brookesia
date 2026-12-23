/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * MARS-4 runtime coverage for the real `super::System::on_start()`:
 *
 *   - an explicit role=Launcher app is selected once by `core::System::init()`
 *     and actually started by `System::start()`; the built-in Shell is not
 *     started instead of it;
 *   - with no launcher candidate the same start-up restores the built-in Shell.
 *
 * Unlike the decision-level `test_super_startup_launcher_plan` case in
 * app_model_test, this binary links brookesia::system_super, instantiates the
 * Super system and runs its init/start/on_start path. Built only when
 * `-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON`; host/PC only, no device claim.
 */
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include <unistd.h>

#include "lvgl.h"
#include "brookesia/gui_lvgl/backend.hpp"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/system_core/app/iapp.hpp"
#include "brookesia/system_core/app/launcher_provider.hpp"
#include "brookesia/system_core/app/page_helper.hpp"
#include "brookesia/system_core/app/types.hpp"
#include "brookesia/system_core/system/storage.hpp"
#include "brookesia/system_super/system.hpp"

#include "host_system_services.hpp"

namespace core = esp_brookesia::system::core;
namespace super = esp_brookesia::system::super;

namespace {

int g_failures = 0;

bool require(bool condition, const std::string &message)
{
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", message.c_str());
        ++g_failures;
        return false;
    }
    return true;
}

class LauncherApp final: public core::IApp {
public:
    explicit LauncherApp(std::string id): id_(std::move(id)) {}

    core::AppManifest get_manifest() const override
    {
        core::AppManifest manifest;
        manifest.id = id_;
        manifest.name = id_;
        manifest.kind = core::AppKind::Native;
        manifest.role = core::AppRole::Launcher;
        return manifest;
    }

    core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

private:
    std::string id_;
};

class LauncherAppProvider final: public core::IAppProvider {
public:
    explicit LauncherAppProvider(std::string id): id_(std::move(id)) {}

    core::AppManifest get_manifest() const override
    {
        return LauncherApp(id_).get_manifest();
    }

    std::shared_ptr<core::IApp> create_app() override
    {
        return std::make_shared<LauncherApp>(id_);
    }

private:
    std::string id_;
};

constexpr int32_t kDisplayWidth = 320;
constexpr int32_t kDisplayHeight = 480;
lv_color_t g_frame[kDisplayWidth * kDisplayHeight];

void ensure_display()
{
    lv_init();
    lv_display_t *display = lv_display_create(kDisplayWidth, kDisplayHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, [](lv_display_t *disp, const lv_area_t *, uint8_t *) {
        lv_display_flush_ready(disp);
    });
    lv_display_set_default(display);
}

core::System::Config make_config()
{
    core::System::Config config;
    config.install_registered_apps = true;
    config.install_package_apps = false;
    config.start_service_manager = true;
    config.gui_backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();

    // The real Storage service only accepts paths inside the HAL file systems,
    // which on Linux live next to the test executable (<exe>/littlefs). The
    // Super build stages its resource tree under <build>/brookesia/system/super;
    // copy it into the mounted littlefs volume so the shell finds its themes.
    std::array<char, 4096> buffer = {};
    const ssize_t length = ::readlink("/proc/self/exe", buffer.data(), buffer.size() - 1);
    const std::filesystem::path executable_dir =
        length > 0 ? std::filesystem::path(std::string(buffer.data(), static_cast<size_t>(length))).parent_path() :
        std::filesystem::current_path();
    // Default HAL Linux FS root used by brookesia_hal_linux.
    const std::filesystem::path mount = executable_dir / ".brookesia" / "fs" / "littlefs";
    const std::filesystem::path staged = std::filesystem::path(BROOKESIA_SUPER_STAGE_MOUNT_ROOT) / "system" / "super";

    std::error_code ec;
    std::filesystem::create_directories(mount / "system", ec);
    if (std::filesystem::exists(staged, ec)) {
        std::filesystem::copy(
            staged, mount / "system" / "super",
            std::filesystem::copy_options::recursive | std::filesystem::copy_options::overwrite_existing, ec
        );
    }

    config.storage.internal_override = core::StorageVolume{
        .id = "internal",
        .partition = core::StoragePartition::Internal,
        .mount_point = mount.generic_string(),
        .root_path = mount.generic_string(),
        .available = true,
    };
    return config;
}

void reset_plugin_registry()
{
    core::AppProviderRegistry::release_all_instances();
    core::AppProviderRegistry::remove_all_plugins();
}

std::vector<core::AppInfo> running_apps(core::System &system)
{
    std::vector<core::AppInfo> running;
    for (const auto &app : system.list_apps()) {
        if (app.state == core::AppState::Running) {
            running.push_back(app);
        }
    }
    return running;
}

// Scenario 1: an explicit launcher id is selected at init and Super::start() ->
// on_start() must start it instead of restoring the built-in Shell.
void test_explicit_launcher_runs_through_super_on_start()
{
    reset_plugin_registry();
    core::AppProviderRegistry::register_plugin<LauncherAppProvider>("super_runtime_launcher", []() {
        return std::make_shared<LauncherAppProvider>("com.test.super.runtime.launcher");
    });

    auto config = make_config();
    // The built-in Shell app is installed by Super::on_init() and takes app_id
    // 1 before registered apps are installed, so the registered launcher is
    // app_id 2. Assert that assumption below so an ordering change fails loudly
    // instead of silently testing the Shell.
    config.launcher_app_id = 2;

    super::System system;
    auto init = system.init(super::System::Config{.core_config = std::move(config)});
    require(init.has_value(), "Super init with an explicit launcher id");
    if (!init) {
        std::fprintf(stderr, "Super init error: %s\n", init.error().c_str());
        reset_plugin_registry();
        return;
    }

    const core::AppId selected = system.launcher_app_id();
    require(selected == 2, "Super init selects the explicit launcher id");
    const auto explicit_app = system.get_app(2);
    require(explicit_app && explicit_app->manifest.id == "com.test.super.runtime.launcher",
            "app 2 is the registered test launcher");

    auto start = system.start();
    require(start.has_value(), "Super start (runs the real on_start)");
    if (!start) {
        std::fprintf(stderr, "Super start error: %s\n", start.error().c_str());
    } else {
        auto running = running_apps(system);
        require(running.size() == 1, "Super on_start starts exactly one app");
        require(!running.empty() && running.front().app_id == selected,
                "Super on_start starts the selected launcher");
        require(running.empty() || running.front().manifest.id == "com.test.super.runtime.launcher",
                "Super on_start does not restore the Shell instead of the explicit launcher");
        require(system.launcher_app_id() == selected,
                "Super start does not re-select the launcher");
    }

    system.stop();
    system.deinit();
    reset_plugin_registry();
}

// Scenario 2: the built-in Shell is the only launcher. Super::start() ->
// on_start() must restore the built-in Shell.
void test_shell_restored_without_launcher_candidate()
{
    reset_plugin_registry();

    super::System system;
    auto init = system.init(super::System::Config{.core_config = make_config()});
    require(init.has_value(), "Super init without a registered launcher");
    if (!init) {
        std::fprintf(stderr, "Super init error: %s\n", init.error().c_str());
        reset_plugin_registry();
        return;
    }

    const core::AppId shell_id = system.launcher_app_id();
    require(shell_id != core::INVALID_APP_ID, "The built-in Shell is available as the launcher");

    auto start = system.start();
    require(start.has_value(), "Super start with only the built-in Shell");
    if (!start) {
        std::fprintf(stderr, "Super start error: %s\n", start.error().c_str());
    } else {
        auto running = running_apps(system);
        require(running.size() == 1, "Super on_start starts exactly one app");
        require(!running.empty() && running.front().app_id == shell_id,
                "Super on_start restores the built-in Shell");
        require(running.empty() || running.front().manifest.role == core::AppRole::Launcher,
                "restored app is the Shell launcher");
    }

    system.stop();
    system.deinit();
    reset_plugin_registry();
}

template <typename Predicate>
bool wait_until(Predicate &&predicate, int timeout_ms = 1000)
{
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    while (std::chrono::steady_clock::now() < deadline) {
        if (predicate()) {
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return predicate();
}

struct LifecycleTracker {
    std::atomic<int> starts{0};
    std::atomic<int> pauses{0};
    std::atomic<int> resumes{0};
    std::atomic<int> stops{0};
    bool fail_start = false;
    bool mount_native_page = false;
    std::string page_id;
    core::AppContext *last_context = nullptr;
};

lv_obj_t *create_tracked_native_page(lv_obj_t *parent)
{
    return lv_obj_create(parent != nullptr ? parent : lv_screen_active());
}

class TrackedApp final: public core::IApp {
public:
    TrackedApp(std::string id, core::AppRole role, std::shared_ptr<LifecycleTracker> tracker)
        : id_(std::move(id)), role_(role), tracker_(std::move(tracker))
    {}

    core::AppManifest get_manifest() const override
    {
        core::AppManifest manifest;
        manifest.id = id_;
        manifest.name = id_;
        manifest.kind = core::AppKind::Native;
        manifest.role = role_;
        return manifest;
    }

    core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

    std::expected<void, std::string> on_start(core::AppContext &context) override
    {
        if (tracker_) {
            tracker_->starts.fetch_add(1);
            tracker_->last_context = &context;
            if (tracker_->fail_start) {
                return std::unexpected("intentional launcher start failure");
            }
            if (tracker_->mount_native_page) {
                const std::string page_id = tracker_->page_id.empty() ? (id_ + ":home") : tracker_->page_id;
                native_page_ = std::make_unique<core::NativeAppPage>(
                                   context, page_id, id_, &create_tracked_native_page
                               );
                if (!native_page_->show(nullptr)) {
                    native_page_.reset();
                    return std::unexpected("failed to mount native page");
                }
            }
        }
        return {};
    }

    std::expected<void, std::string> on_pause(core::AppContext &context) override
    {
        (void)context;
        if (tracker_) {
            tracker_->pauses.fetch_add(1);
        }
        return {};
    }

    std::expected<void, std::string> on_resume(core::AppContext &context) override
    {
        if (tracker_) {
            tracker_->resumes.fetch_add(1);
            tracker_->last_context = &context;
        }
        return {};
    }

    std::expected<void, std::string> on_stop(core::AppContext &context) override
    {
        (void)context;
        if (native_page_) {
            native_page_->destroy();
            native_page_.reset();
        }
        if (tracker_) {
            tracker_->stops.fetch_add(1);
            tracker_->last_context = nullptr;
        }
        return {};
    }

private:
    std::string id_;
    core::AppRole role_;
    std::shared_ptr<LifecycleTracker> tracker_;
    std::unique_ptr<core::NativeAppPage> native_page_;
};

class TrackedAppProvider final: public core::IAppProvider {
public:
    TrackedAppProvider(std::string id, core::AppRole role, std::shared_ptr<LifecycleTracker> tracker)
        : id_(std::move(id)), role_(role), tracker_(std::move(tracker))
    {}

    core::AppManifest get_manifest() const override
    {
        return TrackedApp(id_, role_, nullptr).get_manifest();
    }

    std::shared_ptr<core::IApp> create_app() override
    {
        return std::make_shared<TrackedApp>(id_, role_, tracker_);
    }

private:
    std::string id_;
    core::AppRole role_;
    std::shared_ptr<LifecycleTracker> tracker_;
};

// Scenario 3 (D4): default config (launcher_app_id == INVALID_APP_ID) with 1
// custom launcher selects and starts the custom launcher instead of Shell.
void test_default_auto_selects_single_custom_launcher()
{
    reset_plugin_registry();
    core::AppProviderRegistry::register_plugin<LauncherAppProvider>("auto_single_launcher", []() {
        return std::make_shared<LauncherAppProvider>("com.test.super.auto.single");
    });

    super::System system;
    auto init = system.init(super::System::Config{.core_config = make_config()});
    require(init.has_value(), "Super default auto-select (1 custom launcher): init");
    if (!init) {
        reset_plugin_registry();
        return;
    }

    const auto selected = system.get_app(system.launcher_app_id());
    require(selected && selected->manifest.id == "com.test.super.auto.single",
            "Super default auto-select picks the single custom launcher instead of Shell");

    auto start = system.start();
    require(start.has_value(), "Super default auto-select (1 custom launcher): start");
    auto running = running_apps(system);
    require(running.size() == 1 && running.front().manifest.id == "com.test.super.auto.single",
            "Super default auto-select runs only the custom launcher");
    auto shell = system.get_app(1);
    require(shell && shell->state != core::AppState::Running,
            "Built-in Shell stays stopped when custom launcher is auto-selected");

    system.stop();
    system.deinit();
    reset_plugin_registry();
}

// Scenario 4 (D4): default config with 2 custom launchers selects the first in
// install order; explicit launcher_app_id = Shell id still restores Shell.
void test_default_auto_selects_first_of_two_and_explicit_shell_compat()
{
    // Part A: 2 custom launchers, default INVALID_APP_ID -> picks first installed.
    reset_plugin_registry();
    core::AppProviderRegistry::register_plugin<LauncherAppProvider>("auto_first_launcher", []() {
        return std::make_shared<LauncherAppProvider>("com.test.super.auto.first");
    });
    core::AppProviderRegistry::register_plugin<LauncherAppProvider>("auto_second_launcher", []() {
        return std::make_shared<LauncherAppProvider>("com.test.super.auto.second");
    });

    {
        super::System system;
        auto init = system.init(super::System::Config{.core_config = make_config()});
        require(init.has_value(), "Super default auto-select (2 custom launchers): init");
        if (init) {
            core::AppId expected_first = core::INVALID_APP_ID;
            for (const auto &app : system.list_apps()) {
                if (app.manifest.id == "com.test.super.auto.first" ||
                        app.manifest.id == "com.test.super.auto.second") {
                    if (expected_first == core::INVALID_APP_ID || app.app_id < expected_first) {
                        expected_first = app.app_id;
                    }
                }
            }
            require(expected_first != core::INVALID_APP_ID && system.launcher_app_id() == expected_first,
                    "Super default auto-select with 2 custom launchers picks the first in install order");
            auto start = system.start();
            require(start.has_value(), "Super default auto-select (2 custom launchers): start");
            auto running = running_apps(system);
            require(running.size() == 1 && running.front().app_id == expected_first,
                    "Super starts only the first custom launcher in install order");
            auto shell = system.get_app(1);
            require(shell && shell->state != core::AppState::Running,
                    "Built-in Shell stays stopped with 2 custom launchers");
        }
        system.stop();
        system.deinit();
    }

    // Part B: explicit launcher_app_id = 1 (Shell) still starts built-in Shell
    // even when custom launchers are registered.
    {
        auto cfg = make_config();
        cfg.launcher_app_id = 1;
        super::System system;
        auto init = system.init(super::System::Config{.core_config = std::move(cfg)});
        require(init.has_value(), "Super explicit Shell id with custom launchers present: init");
        if (init) {
            require(system.launcher_app_id() == 1, "Explicit Shell id is honored");
            auto start = system.start();
            require(start.has_value(), "Explicit Shell id starts built-in Shell");
            auto running = running_apps(system);
            require(running.size() == 1 && running.front().app_id == 1,
                    "Explicit Shell id starts only the built-in Shell");
        }
        system.stop();
        system.deinit();
    }
    reset_plugin_registry();
}

// Scenario 5 (D2 & D3): custom launcher stays foreground when a child app stops,
// child apps can open/close system keyboard and message dialogs while Shell is
// stopped, and a failing custom launcher start propagates error without starting Shell.
void test_custom_launcher_child_return_modals_and_start_failure()
{
    // Part A: child start -> keyboard + message dialog -> child stop -> back to custom launcher.
    reset_plugin_registry();
    auto launcher_tracker = std::make_shared<LifecycleTracker>();
    launcher_tracker->mount_native_page = true;
    launcher_tracker->page_id = "com.test.super.custom.launcher:home";
    auto child_tracker = std::make_shared<LifecycleTracker>();
    child_tracker->mount_native_page = true;
    child_tracker->page_id = "com.test.super.child.settings:main";
    core::AppProviderRegistry::register_plugin<TrackedAppProvider>(
        "custom_launcher_tracked",
    [launcher_tracker]() {
        return std::make_shared<TrackedAppProvider>(
                   "com.test.super.custom.launcher", core::AppRole::Launcher, launcher_tracker
               );
    }
    );
    core::AppProviderRegistry::register_plugin<TrackedAppProvider>(
        "settings_like_child",
    [child_tracker]() {
        return std::make_shared<TrackedAppProvider>(
                   "com.test.super.child.settings", core::AppRole::Normal, child_tracker
               );
    }
    );

    {
        super::System system;
        auto init = system.init(super::System::Config{.core_config = make_config()});
        require(init.has_value(), "D2/D3 Super init with custom launcher + child app");
        if (init) {
            core::AppId launcher_id = core::INVALID_APP_ID;
            core::AppId child_id = core::INVALID_APP_ID;
            for (const auto &app : system.list_apps()) {
                if (app.manifest.id == "com.test.super.custom.launcher") {
                    launcher_id = app.app_id;
                } else if (app.manifest.id == "com.test.super.child.settings") {
                    child_id = app.app_id;
                }
            }
            require(launcher_id != core::INVALID_APP_ID && child_id != core::INVALID_APP_ID,
                    "D2/D3 found custom launcher and child app ids");
            require(system.launcher_app_id() == launcher_id,
                    "D2/D3 selected custom launcher");

            auto start = system.start();
            require(start.has_value(), "D2/D3 Super start with custom launcher");
            auto shell_before = system.get_app(1);
            require(shell_before && shell_before->state != core::AppState::Running,
                    "D2/D3 built-in Shell is not running under custom launcher");
            require(system.get_screen_registry().is_visible(launcher_tracker->page_id),
                    "D2 custom launcher home page is visible after Super start");

            // Launch child app (simulating Settings).
            require(system.start_app(child_id).has_value(), "D2/D3 start child app");
            auto active_child = system.get_active_app();
            require(active_child && active_child->app_id == child_id,
                    "D2/D3 child app is foreground");
            require(!system.get_screen_registry().is_visible(launcher_tracker->page_id),
                    "D2 custom launcher home page hidden while child is foreground");
            require(system.get_screen_registry().is_visible(child_tracker->page_id),
                    "D2 child app page visible while child is foreground");

            // D3: child app requests system keyboard while Shell is NOT running.
            require(child_tracker->last_context != nullptr, "D3 child app has live AppContext");
            if (child_tracker->last_context != nullptr) {
                core::KeyboardRequestOptions kb_opts;
                kb_opts.placeholder = "Wi-Fi password";
                kb_opts.password = true;
                auto kb_req = child_tracker->last_context->system_service().show_keyboard(kb_opts);
                require(kb_req.has_value(),
                        "D3 child app show_keyboard succeeds under custom launcher");
                if (kb_req) {
                    require(child_tracker->last_context->system_service().hide_keyboard(*kb_req).has_value(),
                            "D3 child app hide_keyboard succeeds under custom launcher");
                }

                // D3: child app requests system message dialog with auto-close timer.
                std::atomic<bool> dialog_closed{false};
                std::atomic<bool> dialog_timed_out{false};
                core::MessageDialogOptions dlg_opts;
                dlg_opts.text = "Connecting Wi-Fi";
                dlg_opts.informative_text = "Please wait";
                dlg_opts.buttons = {core::MessageDialogButton{.text = "Cancel"}};
                dlg_opts.auto_close_ms = 60;
                auto dlg_req = child_tracker->last_context->system_service().show_message_dialog(
                                   dlg_opts,
                [&dialog_closed, &dialog_timed_out](const core::MessageDialogResult & res) {
                    dialog_timed_out.store(res.reason == core::MessageDialogCloseReason::Timeout);
                    dialog_closed.store(true);
                }
                               );
                require(dlg_req.has_value(),
                        "D3 child app show_message_dialog succeeds under custom launcher");
                if (dlg_req) {
                    dlg_opts.informative_text = "Still connecting";
                    require(child_tracker->last_context->system_service().update_message_dialog(*dlg_req, dlg_opts).has_value(),
                            "D3 child app update_message_dialog succeeds under custom launcher");
                    require(wait_until([&]() {
                        return dialog_closed.load();
                    }, 1000),
                    "D3 shared modal message dialog auto-close timer fires");
                    require(dialog_timed_out.load(),
                            "D3 shared modal message dialog completes with Timeout reason");
                }
            }

            // D2: stop child app -> foreground returns to custom launcher, NOT Shell.
            require(system.stop_app(child_id).has_value(), "D2 stop child app");
            auto active_after = system.get_active_app();
            require(active_after && active_after->app_id == launcher_id,
                    "D2 foreground returns to custom launcher after child stops");
            require(system.get_screen_registry().is_visible(launcher_tracker->page_id),
                    "D2 custom launcher home page becomes visible again after child stops");
            auto shell_after = system.get_app(1);
            require(shell_after && shell_after->state != core::AppState::Running,
                    "D2 built-in Shell is still not running after child stops");

            // D6 & R1: LauncherProvider invoked directly from an LVGL
            // LV_EVENT_CLICKED callback under real Super + gui::lvgl::Backend
            // must not deadlock (open_app, close_app, or home with set_apps()
            // acquiring the LVGL lock concurrently with resume()).
            if (launcher_tracker->last_context != nullptr) {
                class LvglLockGuard {
                public:
                    LvglLockGuard()
                    {
                        esp_brookesia::gui::lvgl::lock_thread();
                    }
                    ~LvglLockGuard()
                    {
                        esp_brookesia::gui::lvgl::unlock_thread();
                    }
                    LvglLockGuard(const LvglLockGuard &) = delete;
                    LvglLockGuard &operator=(const LvglLockGuard &) = delete;
                };

                class ButtonLauncherUi final: public core::ILauncherUi {
                public:
                    bool create(lv_obj_t *parent) override
                    {
                        LvglLockGuard lock;
                        button = lv_button_create(parent != nullptr ? parent : lv_screen_active());
                        lv_obj_add_event_cb(button, [](lv_event_t *e) {
                            auto *self = static_cast<ButtonLauncherUi *>(lv_event_get_user_data(e));
                            if (self && self->handler) {
                                self->handler(self->next_event);
                            }
                        }, LV_EVENT_CLICKED, this);
                        return button != nullptr;
                    }
                    void destroy() override
                    {
                        LvglLockGuard lock;
                        if (button != nullptr) {
                            lv_obj_delete(button);
                            button = nullptr;
                        }
                    }
                    void set_apps(const std::vector<core::AppInfo> &) override
                    {
                        // Acquire the real LVGL thread lock just like a real LVGL
                        // launcher adapter updating widgets inside set_apps().
                        LvglLockGuard lock;
                        set_apps_count.fetch_add(1, std::memory_order_release);
                    }
                    void set_event_handler(EventHandler h) override
                    {
                        handler = std::move(h);
                    }

                    lv_obj_t *button = nullptr;
                    EventHandler handler;
                    core::LauncherUiEvent next_event;
                    std::atomic<int> set_apps_count{0};
                };

                ButtonLauncherUi btn_ui;
                core::LauncherProvider provider;
                require(provider.register_ui(btn_ui), "D6 register ButtonLauncherUi");
                require(provider.start(*launcher_tracker->last_context, nullptr), "D6 start LauncherProvider");

                // Dispatch LV_EVENT_CLICKED while holding the real LVGL thread
                // lock used by gui::lvgl::Backend, then release the lock before
                // waiting for the asynchronous app transition to finish.
                btn_ui.next_event = core::LauncherUiEvent{.action = "open_app", .app_id = child_id};
                {
                    LvglLockGuard lock;
                    lv_obj_send_event(btn_ui.button, LV_EVENT_CLICKED, nullptr);
                }
                require(wait_until([&]() {
                    auto app = system.get_app(child_id);
                    return app && app->state == core::AppState::Running;
                }, 1000), "D6 LV_EVENT_CLICKED open_app while holding LVGL lock starts child app without deadlock");

                btn_ui.next_event = core::LauncherUiEvent{.action = "close_app", .app_id = child_id};
                {
                    LvglLockGuard lock;
                    lv_obj_send_event(btn_ui.button, LV_EVENT_CLICKED, nullptr);
                }
                require(wait_until([&]() {
                    auto app = system.get_app(child_id);
                    return app && app->state != core::AppState::Running;
                }, 1000), "D6 LV_EVENT_CLICKED close_app while holding LVGL lock stops child app without deadlock");

                // R1: GUI holds LVGL lock and emits `home` while App domain calls
                // `resume()`, with `set_apps()` acquiring LVGL lock. Must return
                // promptly without AB-BA deadlock, and stale `home` after stop()
                // must not invoke `set_apps()`.
                const auto stale_handler = btn_ui.handler;
                const int before_r1 = btn_ui.set_apps_count.load(std::memory_order_acquire);
                std::atomic<bool> r1_stop{false};
                std::thread resume_thread([&]() {
                    for (int i = 0; i < 12; ++i) {
                        provider.resume(*launcher_tracker->last_context);
                        std::this_thread::sleep_for(std::chrono::milliseconds(1));
                    }
                    r1_stop.store(true, std::memory_order_release);
                });
                btn_ui.next_event = core::LauncherUiEvent{.action = "home", .app_id = std::nullopt};
                int home_emits = 0;
                while (!r1_stop.load(std::memory_order_acquire) || home_emits < 6) {
                    {
                        LvglLockGuard lock;
                        lv_obj_send_event(btn_ui.button, LV_EVENT_CLICKED, nullptr);
                    }
                    ++home_emits;
                    std::this_thread::sleep_for(std::chrono::milliseconds(1));
                }
                resume_thread.join();
                require(wait_until([&]() {
                    return btn_ui.set_apps_count.load(std::memory_order_acquire) >= before_r1 + 12 + home_emits;
                }, 1000), "R1 concurrent LVGL-locked home and resume() complete without deadlock");

                provider.stop(*launcher_tracker->last_context);
                const int after_stop = btn_ui.set_apps_count.load(std::memory_order_acquire);
                if (stale_handler) {
                    LvglLockGuard lock;
                    stale_handler(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(30));
                require(btn_ui.set_apps_count.load(std::memory_order_acquire) == after_stop,
                        "R1 stale home event after stop() does not refresh UI");
            }
        }
        system.stop();
        system.deinit();
    }

    // Part B (N2): active keyboard + active/queued message dialogs under custom
    // launcher must be settled before System::stop() unloads shared modals, and
    // fresh keyboard + dialog requests must work after a subsequent System::start().
    {
        super::System system;
        auto init = system.init(super::System::Config{.core_config = make_config()});
        require(init.has_value(), "N2 Super init with custom launcher + child app");
        if (init) {
            core::AppId child_id = core::INVALID_APP_ID;
            for (const auto &app : system.list_apps()) {
                if (app.manifest.id == "com.test.super.child.settings") {
                    child_id = app.app_id;
                }
            }
            require(child_id != core::INVALID_APP_ID, "N2 found child app id");
            require(system.start().has_value(), "N2 Super start succeeds");
            require(system.start_app(child_id).has_value(), "N2 start child app before stop/start modal check");
            if (child_tracker->last_context != nullptr) {
                std::atomic<int> kb_cancel_count{0};
                std::atomic<bool> kb_confirmed{true};
                core::KeyboardRequestOptions kb_opts;
                kb_opts.title = "Wi-Fi Password";
                auto kb_req = child_tracker->last_context->system_service().show_keyboard(
                                  kb_opts,
                [&kb_cancel_count, &kb_confirmed](const core::KeyboardResult & res) {
                    kb_confirmed.store(res.confirmed);
                    kb_cancel_count.fetch_add(1);
                }
                              );
                require(kb_req.has_value(), "N2 open keyboard before System::stop()");

                std::atomic<int> active_dlg_close_count{0};
                std::atomic<bool> active_dlg_closed_reason{false};
                core::MessageDialogOptions active_dlg_opts;
                active_dlg_opts.text = "Active dialog";
                active_dlg_opts.buttons = {core::MessageDialogButton{.text = "OK"}};
                auto active_dlg = child_tracker->last_context->system_service().show_message_dialog(
                                      active_dlg_opts,
                [&active_dlg_close_count, &active_dlg_closed_reason](const core::MessageDialogResult & res) {
                    active_dlg_closed_reason.store(res.reason == core::MessageDialogCloseReason::Closed);
                    active_dlg_close_count.fetch_add(1);
                }
                                  );
                require(active_dlg.has_value(), "N2 open active dialog before System::stop()");

                std::atomic<int> queued_dlg_close_count{0};
                std::atomic<bool> queued_dlg_closed_reason{false};
                core::MessageDialogOptions queued_dlg_opts;
                queued_dlg_opts.text = "Queued dialog";
                queued_dlg_opts.buttons = {core::MessageDialogButton{.text = "OK"}};
                auto queued_dlg = child_tracker->last_context->system_service().show_message_dialog(
                                      queued_dlg_opts,
                [&queued_dlg_close_count, &queued_dlg_closed_reason](const core::MessageDialogResult & res) {
                    queued_dlg_closed_reason.store(res.reason == core::MessageDialogCloseReason::Closed);
                    queued_dlg_close_count.fetch_add(1);
                }
                                  );
                require(queued_dlg.has_value(), "N2 enqueue second dialog before System::stop()");

                system.stop();
                require(kb_cancel_count.load() == 1 && !kb_confirmed.load(),
                        "N2 System::stop() settles active keyboard with one cancel callback");
                require(active_dlg_close_count.load() == 1 && active_dlg_closed_reason.load(),
                        "N2 System::stop() settles active dialog with one close callback");
                require(queued_dlg_close_count.load() == 1 && queued_dlg_closed_reason.load(),
                        "N2 System::stop() settles queued dialog with one close callback");

                // Restart System and verify both fresh keyboard and fresh dialog
                // display and complete normally (not blocked by stale requests).
                require(system.start().has_value(), "N2 System::start() succeeds after stop()");
                require(system.start_app(child_id).has_value(), "N2 bring child app to foreground after restart");
                if (child_tracker->last_context != nullptr) {
                    auto kb_req2 = child_tracker->last_context->system_service().show_keyboard(kb_opts);
                    require(kb_req2.has_value(), "N2 new keyboard opens after System::stop()/start()");
                    if (kb_req2) {
                        require(child_tracker->last_context->system_service().hide_keyboard(*kb_req2).has_value(),
                                "N2 new keyboard hides cleanly after System::stop()/start()");
                    }

                    std::atomic<bool> dlg2_closed{false};
                    std::atomic<bool> dlg2_timed_out{false};
                    core::MessageDialogOptions dlg2_opts;
                    dlg2_opts.text = "Post-restart dialog";
                    dlg2_opts.buttons = {core::MessageDialogButton{.text = "Cancel"}};
                    dlg2_opts.auto_close_ms = 60;
                    auto dlg2_req = child_tracker->last_context->system_service().show_message_dialog(
                                        dlg2_opts,
                    [&dlg2_closed, &dlg2_timed_out](const core::MessageDialogResult & res) {
                        dlg2_timed_out.store(res.reason == core::MessageDialogCloseReason::Timeout);
                        dlg2_closed.store(true);
                    }
                                    );
                    require(dlg2_req.has_value(), "N2 new message dialog opens immediately after System::stop()/start()");
                    if (dlg2_req) {
                        require(wait_until([&]() {
                            return dlg2_closed.load();
                        }, 1000), "N2 post-restart message dialog auto-close timer fires");
                        require(dlg2_timed_out.load(),
                                "N2 post-restart message dialog completes with Timeout");
                    }
                }

                // R2: reentrant System::stop() invoked from a system message
                // dialog close callback must not double-unload shared modals or
                // re-invoke the callback, and a subsequent System::start() must
                // display fresh dialogs normally.
                std::atomic<int> reentrant_close_count{0};
                core::MessageDialogOptions reentrant_opts;
                reentrant_opts.text = "Reentrant stop dialog";
                reentrant_opts.buttons = {core::MessageDialogButton{.text = "OK"}};
                auto reentrant_req = system.show_system_message_dialog(
                                         reentrant_opts,
                [&system, &reentrant_close_count](const core::MessageDialogResult &) {
                    reentrant_close_count.fetch_add(1);
                    system.stop();
                }
                                     );
                require(reentrant_req.has_value(), "R2 open system message dialog before reentrant stop()");
                system.stop();
                require(reentrant_close_count.load() == 1,
                        "R2 reentrant System::stop() invokes close callback once and unloads cleanly");
                require(system.start().has_value(), "R2 System::start() succeeds after reentrant stop()");

                std::atomic<bool> post_reentrant_closed{false};
                core::MessageDialogOptions post_reentrant_opts;
                post_reentrant_opts.text = "Post-reentrant dialog";
                post_reentrant_opts.buttons = {core::MessageDialogButton{.text = "OK"}};
                post_reentrant_opts.auto_close_ms = 60;
                auto post_reentrant_req = system.show_system_message_dialog(
                                              post_reentrant_opts,
                [&post_reentrant_closed](const core::MessageDialogResult &) {
                    post_reentrant_closed.store(true);
                }
                                          );
                require(post_reentrant_req.has_value(),
                        "R2 fresh system message dialog opens after reentrant stop()/start()");
                if (post_reentrant_req) {
                    require(wait_until([&]() {
                        return post_reentrant_closed.load();
                    }, 1000), "R2 fresh system message dialog auto-closes after reentrant stop()/start()");
                }
            }
        }
        system.stop();
        system.deinit();
    }

    // Part C (D2): selected custom launcher fails on_start() -> System::start()
    // returns error and built-in Shell must NOT enter Running.
    reset_plugin_registry();
    auto failing_tracker = std::make_shared<LifecycleTracker>();
    failing_tracker->fail_start = true;
    core::AppProviderRegistry::register_plugin<TrackedAppProvider>(
        "failing_custom_launcher",
    [failing_tracker]() {
        return std::make_shared<TrackedAppProvider>(
                   "com.test.super.failing.launcher", core::AppRole::Launcher, failing_tracker
               );
    }
    );

    {
        super::System system;
        auto init = system.init(super::System::Config{.core_config = make_config()});
        require(init.has_value(), "D2 failing custom launcher: Super init succeeds");
        if (init) {
            auto start = system.start();
            require(!start.has_value(),
                    "D2 failing custom launcher: Super start propagates error");
            auto shell = system.get_app(1);
            require(shell && shell->state != core::AppState::Running,
                    "D2 failing custom launcher: built-in Shell does NOT start");
            auto running = running_apps(system);
            require(running.empty(),
                    "D2 failing custom launcher: no app is left running");
        }
        system.stop();
        system.deinit();
    }
    reset_plugin_registry();
}

} // namespace

int main()
{
    // Bound the whole test process so any LVGL/SystemApp lock deadlock fails
    // deterministically instead of hanging CI.
    alarm(45);

    if (!require(app_model_host::init_host_services(), "host ServiceManager + Storage/Device init")) {
        std::fprintf(stderr, "super_startup_runtime_test FAILED: host service setup\n");
        return 1;
    }
    ensure_display();

    test_explicit_launcher_runs_through_super_on_start();
    test_shell_restored_without_launcher_candidate();
    test_default_auto_selects_single_custom_launcher();
    test_default_auto_selects_first_of_two_and_explicit_shell_compat();
    test_custom_launcher_child_return_modals_and_start_failure();

    app_model_host::deinit_host_services();

    if (g_failures != 0) {
        std::fprintf(stderr, "super_startup_runtime_test FAILED: %d check(s)\n", g_failures);
        return 1;
    }
    std::printf("super_startup_runtime_test PASSED\n");
    return 0;
}
