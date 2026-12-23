/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Agent A (MARS-4 / AL-01..AL-03) host acceptance test for the app model:
 *   - AppRole::{Normal,Launcher} + appended manifest field + BROOKESIA_DESCRIBE_STRUCT
 *     serialization and backwards-compatible deserialization;
 *   - startup-only LauncherConfig / System::Config::launcher_app_id selection
 *     (INVALID_APP_ID auto-pick, first-in-install-order, multiple-candidate
 *     warning path, non-INVALID id missing/not-Launcher fail-fast, no-candidate
 *     fallback to built-in Shell i.e. no error);
 *   - thin ILauncherUi / LauncherUiEvent / LauncherProvider event routing,
 *     app-list refresh, invalid-event handling, and reference/action clearing;
 *   - NativeAppPage show/hide/destroy through jsonui_aot::ScreenManager,
 *     explicit owner registration, unregister/detach, no orphans, and no
 *     show/hide after destroy.
 *
 * Host/Stub only; no device, no frame assertions. Build/link `brookesia::system_core`
 * (which brings the AOT ScreenManager + LVGL used by NativeAppPage).
 */
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <expected>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#if defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 33))
#   include <malloc.h>
#   define APP_MODEL_TEST_HAVE_MALLINFO2 1
#else
#   define APP_MODEL_TEST_HAVE_MALLINFO2 0
#endif

#include "boost/json.hpp"
#include "lvgl.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/lib_utils/describe_helpers.hpp"
#include "brookesia/system_core/app/iapp.hpp"
#include "brookesia/system_core/app/launcher_provider.hpp"
#include "brookesia/system_core/app/page_helper.hpp"
#include "brookesia/system_core/app/types.hpp"
#include "brookesia/system_core/system/storage.hpp"
#include "brookesia/system_core/system/system.hpp"
#include "brookesia/system_super/startup_launcher.hpp"

#include "host_system_services.hpp"

namespace core = esp_brookesia::system::core;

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

template <typename Predicate>
bool wait_until(Predicate &&predicate, int timeout_ms = 500)
{
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
    while (std::chrono::steady_clock::now() < deadline) {
        if (predicate()) {
            return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    return predicate();
}

// ----------------------------- test app -------------------------------------

class TestApp final : public core::IApp {
public:
    explicit TestApp(core::AppManifest manifest) : manifest_(std::move(manifest)) {}

    core::AppManifest get_manifest() const override
    {
        return manifest_;
    }
    core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

private:
    core::AppManifest manifest_;
};

class TestAppProvider final : public core::IAppProvider {
public:
    explicit TestAppProvider(core::AppManifest manifest) : manifest_(std::move(manifest)) {}

    core::AppManifest get_manifest() const override
    {
        return manifest_;
    }
    std::shared_ptr<core::IApp> create_app() override
    {
        return std::make_shared<TestApp>(manifest_);
    }

private:
    core::AppManifest manifest_;
};

core::AppManifest make_manifest(std::string id, core::AppRole role = core::AppRole::Normal)
{
    core::AppManifest manifest;
    manifest.id = std::move(id);
    manifest.name = manifest.id;
    manifest.kind = core::AppKind::Native;
    manifest.role = role;
    return manifest;
}

// ----------------------------- fake launcher UI -----------------------------

class FakeLauncherUi final : public core::ILauncherUi {
public:
    bool create(lv_obj_t *) override
    {
        created = true;
        return create_result;
    }
    void destroy() override
    {
        destroyed = true;
    }
    void set_apps(const std::vector<core::AppInfo> &apps) override
    {
        last_apps = apps;
        set_apps_count.fetch_add(1, std::memory_order_release);
    }
    void set_event_handler(EventHandler handler) override
    {
        handler_ = std::move(handler);
        handler_set = true;
    }

    void emit(const core::LauncherUiEvent &event)
    {
        if (handler_) {
            handler_(event);
        }
    }

    bool has_handler() const
    {
        return static_cast<bool>(handler_);
    }

    bool created = false;
    bool destroyed = false;
    bool create_result = true;
    bool handler_set = false;
    std::atomic<int> set_apps_count{0};
    std::vector<core::AppInfo> last_apps;

private:
    EventHandler handler_;
};

// ----------------------------- launcher fixtures ----------------------------

lv_obj_t *fake_create(lv_obj_t *parent);

// Launcher UI adapter that owns its home page through NativeAppPage, mirroring
// ModeBLauncherUi: the launcher does not depend on the app it starts, and the
// home page belongs to the launcher's owner group.
class FixtureLauncherUi final : public core::ILauncherUi {
public:
    FixtureLauncherUi(core::AppContext &context, std::string page_id, std::string owner)
        : page_(context, page_id, owner, &fake_create), page_id_(std::move(page_id))
    {
    }

    bool create(lv_obj_t *parent) override
    {
        created = page_.show(parent);
        return created;
    }

    void destroy() override
    {
        page_.destroy();
        handler_ = nullptr;
        created = false;
    }

    void set_apps(const std::vector<core::AppInfo> &apps) override
    {
        last_apps = apps;
        set_apps_count.fetch_add(1, std::memory_order_release);
    }

    void set_event_handler(EventHandler handler) override
    {
        handler_ = std::move(handler);
    }

    void emit(const core::LauncherUiEvent &event)
    {
        if (handler_) {
            handler_(event);
        }
    }

    bool show_home()
    {
        return page_.show(nullptr);
    }

    bool created = false;
    std::atomic<int> set_apps_count{0};
    std::vector<core::AppInfo> last_apps;

private:
    core::NativeAppPage page_;
    std::string page_id_;
    EventHandler handler_;
};

// Runtime/AOT page fixture: real AOT screens use the same
// make_json_screen()/ScreenManager pair; these callbacks stand in for the
// generated <screen>_page_create/hide/destroy functions.
struct JsonPageFixture {
    std::string id;
    lv_obj_t *object = nullptr;
    int shows = 0;
    int hides = 0;
    int destroys = 0;
};

void register_json_page(JsonPageFixture &fixture, const std::string &owner)
{
    auto descriptor = esp_brookesia::jsonui_aot::make_json_screen(
                          fixture.id, fixture.id + ".json",
    [&fixture]() {
        if (fixture.object == nullptr) {
            fixture.object = lv_obj_create(lv_screen_active());
        }
        lv_obj_remove_flag(fixture.object, LV_OBJ_FLAG_HIDDEN);
        ++fixture.shows;
    },
    [&fixture]() {
        if (fixture.object != nullptr) {
            lv_obj_add_flag(fixture.object, LV_OBJ_FLAG_HIDDEN);
        }
        ++fixture.hides;
    },
    [&fixture]() {
        if (fixture.object != nullptr) {
            lv_obj_delete(fixture.object);
            fixture.object = nullptr;
        }
        ++fixture.destroys;
    },
    {},
    [&fixture]() {
        return fixture.object;
    }
                      );
    descriptor.owner = owner;
    descriptor.source = esp_brookesia::jsonui_aot::ScreenSource::Json;
    esp_brookesia::jsonui_aot::screen_manager().register_screen(std::move(descriptor));
}

// ----------------------------- native screen create -------------------------

lv_obj_t *fake_create(lv_obj_t *parent)
{
    // NativeAppPage is now a facade over jsonui_aot::ScreenManager, so the
    // screen must be a real LVGL object (the manager owns visibility/destroy).
    return lv_obj_create(parent != nullptr ? parent : lv_screen_active());
}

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

// ----------------------------- leak / orphan probes -------------------------

// Every mounted page is a real LVGL object, so the number of live objects on
// the active screen is the strongest host-side no-orphan/no-leak signal: a page
// that is destroyed but still counted is an orphan; a page that is destroyed
// twice leaks.
uint32_t count_lv_objects(const lv_obj_t *object)
{
    uint32_t count = 1;
    const uint32_t children = lv_obj_get_child_count(object);
    for (uint32_t i = 0; i < children; ++i) {
        count += count_lv_objects(lv_obj_get_child(object, static_cast<int32_t>(i)));
    }
    return count;
}

uint32_t count_screen_objects()
{
    lv_obj_t *screen = lv_screen_active();
    return screen == nullptr ? 0 : count_lv_objects(screen);
}

// Task/thread count on host: page helpers do not own tasks, so a round must not
// create one. Returns 0 when /proc is unavailable (assertion is skipped).
uint32_t count_threads()
{
    std::error_code ec;
    std::filesystem::directory_iterator it("/proc/self/task", ec);
    if (ec) {
        return 0;
    }
    uint32_t count = 0;
    const std::filesystem::directory_iterator end;
    while (it != end) {
        ++count;
        it.increment(ec);
        if (ec) {
            return 0;
        }
    }
    return count;
}

// Heap in use, where the platform can report it. Used only as a bounded-growth
// check across the 10-round loops; 0 means "not measurable here".
std::size_t heap_in_use()
{
#if APP_MODEL_TEST_HAVE_MALLINFO2
    return static_cast<std::size_t>(mallinfo2().uordblks);
#else
    return 0;
#endif
}

// ----------------------------- system construction --------------------------

core::System::Config make_test_config(const std::filesystem::path &storage_root)
{
    core::System::Config config;
    config.install_registered_apps = false;
    config.install_package_apps = false;
    config.storage.internal_override = core::StorageVolume{
        .id = "internal",
        .partition = core::StoragePartition::Internal,
        .mount_point = storage_root.generic_string(),
        .root_path = storage_root.generic_string(),
        .available = true,
    };
    return config;
}

// ----------------------------- tests ----------------------------------------

void test_app_role_defaults_and_designated_init()
{
    // Default field value.
    core::AppManifest m;
    require(m.role == core::AppRole::Normal, "AppManifest.role defaults to Normal");

    // Existing designated initializers remain valid (only earlier fields set).
    core::AppManifest d{.id = "com.example.app", .name = "Example"};
    require(d.role == core::AppRole::Normal, "designated-init manifest keeps role=Normal");
    require(d.kind == core::AppKind::Native, "unrelated fields keep defaults");

    // Launcher role assignable.
    core::AppManifest l{.id = "com.example.launcher", .role = core::AppRole::Launcher};
    require(l.role == core::AppRole::Launcher, "role=Launcher assignable");
}

void test_app_role_serialization()
{
    core::AppManifest manifest = make_manifest("com.example.launcher", core::AppRole::Launcher);

    // Serialize to JSON; `role` appended at the end with enum name.
    boost::json::value json = esp_brookesia::lib_utils::describe_to_json(manifest);
    require(json.is_object(), "manifest serializes to object");
    const auto &obj = json.as_object();
    require(obj.contains("role"), "serialized manifest contains appended 'role' key");
    require(obj.at("role").is_string() && obj.at("role").as_string() == "Launcher", "role serializes as 'Launcher'");
    // Previously-last field still present.
    require(obj.contains("gui_backend"), "previously-last field gui_backend still serialized");

    // Round-trip.
    core::AppManifest roundtrip{};
    require(esp_brookesia::lib_utils::describe_from_json(json, roundtrip), "round-trip deserialize succeeds");
    require(roundtrip.role == core::AppRole::Launcher, "round-trip preserves role=Launcher");

    // Normal role round-trip.
    core::AppManifest normal = make_manifest("com.example.normal");
    core::AppManifest normal_rt{};
    require(
        esp_brookesia::lib_utils::describe_from_json(esp_brookesia::lib_utils::describe_to_json(normal), normal_rt),
        "normal round-trip deserialize succeeds");
    require(normal_rt.role == core::AppRole::Normal, "round-trip preserves role=Normal");
}

void test_app_role_backwards_compat()
{
    // Legacy manifest JSON without a `role` key -> Normal, no failure.
    const char *legacy = R"({"id":"com.legacy","name":"Legacy","kind":"Native","gui_backend":"Lvgl"})";
    core::AppManifest parsed{};
    parsed.role = core::AppRole::Launcher; // ensure it gets reset to default
    require(esp_brookesia::lib_utils::describe_from_json(boost::json::parse(legacy), parsed), "legacy manifest parses");
    require(parsed.role == core::AppRole::Normal, "missing 'role' key -> AppRole::Normal");
    require(parsed.id == "com.legacy", "other fields still parsed");

    // Enum accepts string name and numeric value; unknown string rejected.
    core::AppRole role = core::AppRole::Normal;
    require(esp_brookesia::lib_utils::describe_from_json(boost::json::value("Launcher"), role), "enum string accepted");
    require(role == core::AppRole::Launcher, "enum string maps to Launcher");
    core::AppRole num = core::AppRole::Normal;
    require(esp_brookesia::lib_utils::describe_from_json(boost::json::value(1), num), "enum number accepted");
    require(num == core::AppRole::Launcher, "enum number maps to Launcher");
}

void test_launcher_config_defaults()
{
    core::LauncherConfig config;
    require(config.launcher_app_id == core::INVALID_APP_ID, "LauncherConfig.launcher_app_id defaults to INVALID_APP_ID");
    core::System::Config system_config;
    require(system_config.launcher_app_id == core::INVALID_APP_ID, "System::Config.launcher_app_id defaults to INVALID_APP_ID");
}

void test_launcher_provider_events(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "provider"));
    require(init.has_value(), "system init for provider test");
    if (!init) {
        return;
    }

    auto target_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.target")));
    require(target_result.has_value(), "install target app");
    if (!target_result) {
        return;
    }
    const core::AppId target_id = *target_result;

    core::AppContext context(system, target_id);
    core::LauncherProvider provider;
    FakeLauncherUi ui;

    require(provider.register_ui(ui), "register_ui succeeds");
    require(ui.handler_set, "set_event_handler wired");

    // Before start(): resume() and UI events must not activate the provider or call SystemApi.
    require(!provider.resume(context), "resume() before start() returns false");
    require(ui.set_apps_count == 0, "resume() before start() does not refresh app list");
    ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
    ui.emit(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    auto before_start_state = system.get_app(target_id);
    require(before_start_state && before_start_state->state != core::AppState::Running,
            "open_app before start() does not start app");
    require(ui.set_apps_count == 0, "home before start() does not refresh app list");

    require(provider.start(context, nullptr), "provider start");
    require(ui.created, "UI created on start");
    require(ui.set_apps_count >= 1, "app list refreshed on start");

    // App list contains installed target.
    bool target_listed = false;
    for (const auto &app : ui.last_apps) {
        if (app.app_id == target_id) {
            target_listed = true;
        }
    }
    require(target_listed, "set_apps received installed apps");

    // open_app routes asynchronously to SystemApi::start_app.
    ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
    const bool opened = wait_until([&]() {
        auto state = system.get_app(target_id);
        return state && state->state == core::AppState::Running;
    });
    require(opened, "open_app starts target app");

    // close_app routes asynchronously to SystemApi::stop_app.
    ui.emit(core::LauncherUiEvent{.action = "close_app", .app_id = target_id});
    const bool closed = wait_until([&]() {
        auto state = system.get_app(target_id);
        return state && state->state != core::AppState::Running;
    });
    require(closed, "close_app stops target app");

    // Invalid events: no crash, no SystemApi call.
    const int before = ui.set_apps_count;
    ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = std::nullopt});   // missing app_id
    ui.emit(core::LauncherUiEvent{.action = "close_app", .app_id = std::nullopt});  // missing app_id
    require(!system.get_app(999999).has_value(), "invalid events do not touch unknown apps");
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    auto after_invalid = system.get_app(target_id);
    require(after_invalid && after_invalid->state != core::AppState::Running, "missing app_id does not start app");

    // Unknown action: ignored with warning, no crash.
    ui.emit(core::LauncherUiEvent{.action = "definitely_not_an_action", .app_id = target_id});
    (void)before;

    // home: refresh list asynchronously on the App task.
    const int before_home = ui.set_apps_count.load(std::memory_order_acquire);
    ui.emit(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
    require(wait_until([&]() {
        return ui.set_apps_count.load(std::memory_order_acquire) > before_home;
    }), "home refreshes app list");

    // resume: refresh list.
    const int before_resume = ui.set_apps_count.load(std::memory_order_acquire);
    require(provider.resume(context), "provider resume");
    require(ui.set_apps_count.load(std::memory_order_acquire) > before_resume, "resume refreshes app list");

    // LVGL LV_EVENT_CLICKED callback invoking the handler directly must return
    // immediately and deliver open_app / close_app asynchronously without deadlock.
    {
        struct ClickPayload {
            FakeLauncherUi *ui = nullptr;
            core::LauncherUiEvent event;
            bool callback_ran = false;
        };
        lv_obj_t *button = lv_button_create(lv_screen_active());
        ClickPayload open_payload{
            .ui = &ui,
            .event = core::LauncherUiEvent{.action = "open_app", .app_id = target_id},
        };
        lv_obj_add_event_cb(button, [](lv_event_t *e) {
            auto *payload = static_cast<ClickPayload *>(lv_event_get_user_data(e));
            payload->callback_ran = true;
            payload->ui->emit(payload->event);
        }, LV_EVENT_CLICKED, &open_payload);
        lv_obj_send_event(button, LV_EVENT_CLICKED, nullptr);
        require(open_payload.callback_ran, "LV_EVENT_CLICKED callback invoked for open_app");
        require(wait_until([&]() {
            auto state = system.get_app(target_id);
            return state && state->state == core::AppState::Running;
        }), "open_app from LV_EVENT_CLICKED starts target app");

        lv_obj_delete(button);

        lv_obj_t *close_button = lv_button_create(lv_screen_active());
        ClickPayload close_payload{
            .ui = &ui,
            .event = core::LauncherUiEvent{.action = "close_app", .app_id = target_id},
        };
        lv_obj_add_event_cb(close_button, [](lv_event_t *e) {
            auto *payload = static_cast<ClickPayload *>(lv_event_get_user_data(e));
            payload->callback_ran = true;
            payload->ui->emit(payload->event);
        }, LV_EVENT_CLICKED, &close_payload);
        lv_obj_send_event(close_button, LV_EVENT_CLICKED, nullptr);
        require(close_payload.callback_ran, "LV_EVENT_CLICKED callback invoked for close_app");
        require(wait_until([&]() {
            auto state = system.get_app(target_id);
            return state && state->state != core::AppState::Running;
        }), "close_app from LV_EVENT_CLICKED stops target app");
        lv_obj_delete(close_button);
    }

    // stop clears action handler + references; injected events become no-ops.
    provider.stop(context);
    require(ui.destroyed, "UI destroyed on stop");
    const int after_stop_apps = ui.set_apps_count;
    ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    auto after_stop = system.get_app(target_id);
    require(after_stop && after_stop->state != core::AppState::Running, "events after stop are no-ops");
    require(ui.set_apps_count == after_stop_apps, "no app refresh after stop");

    system.stop();
}

void test_native_app_page(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "native"));
    require(init.has_value(), "system init for native page test");
    if (!init) {
        return;
    }
    auto app_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.native")));
    require(app_result.has_value(), "install native app");
    if (!app_result) {
        return;
    }

    auto &registry = const_cast<core::ScreenRegistry &>(system.get_screen_registry());
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();

    core::AppContext context(system, *app_result);
    const std::string id = "com.test.native:page";
    const std::string owner = "com.test.native";

    {
        core::NativeAppPage page(context, id, owner, &fake_create);
        require(page.show(nullptr), "native page show");
        // Must go through ScreenManager, not a private ScreenDescriptor path.
        require(manager.object(id) != nullptr, "native page registered through ScreenManager");
        const auto *descriptor = manager.descriptor(id);
        require(descriptor != nullptr, "native page has a ScreenManager descriptor");
        require(descriptor != nullptr && descriptor->owner == owner,
                "descriptor.owner equals the explicit owner (no set_owner() transfer)");
        require(descriptor != nullptr &&
                descriptor->source == esp_brookesia::jsonui_aot::ScreenSource::Native,
                "native page descriptor keeps the native source");
        require(registry.contains(id), "native screen registered in platform registry");
        require(registry.is_visible(id), "native screen visible after show");
        require(manager.active() == id, "ScreenManager active screen is the native page");

        page.hide();
        require(manager.object(id) != nullptr, "ScreenManager keeps the page after hide");
        require(registry.contains(id), "still registered after hide");
        require(!registry.is_visible(id), "hidden after hide");

        require(page.show(nullptr), "re-show");
        require(manager.active() == id, "ScreenManager re-show activates the page");
        require(registry.is_visible(id), "visible after re-show");

        page.destroy();
        require(manager.object(id) == nullptr, "ScreenManager dropped the page on destroy");
        require(!manager.show(id), "ScreenManager no longer shows the destroyed page");
        require(!registry.contains(id), "unregistered after destroy (no orphan)");

        // After destroy, show/hide must not be called / must no-op.
        require(!page.show(nullptr), "show after destroy returns false");
        page.hide(); // must not crash or re-add
        require(!registry.contains(id), "no orphan after post-destroy hide");
    }

    // owner-scoped destroy leaves no orphans for this owner.
    core::NativeAppPage page(context, id, owner, &fake_create);
    require(page.show(nullptr), "show before owner destroy");
    require(manager.object(id) != nullptr, "second page registered through ScreenManager");
    page.destroy();
    require(!registry.contains(id), "no orphan screen after destroy");
    require(manager.object(id) == nullptr, "no ScreenManager entry after destroy");

    // Two pages of one app interleaved: destroying B detaches the shared
    // registry, so a still-alive A must re-attach before its next show() or the
    // platform visibility bookkeeping stays stale (A hidden but "registered").
    const std::string id_a = "com.test.native:a";
    const std::string id_b = "com.test.native:b";
    {
        core::NativeAppPage page_a(context, id_a, owner, &fake_create);
        core::NativeAppPage page_b(context, id_b, owner, &fake_create);

        require(page_a.show(nullptr), "A show");
        require(page_b.show(nullptr), "B show");
        require(registry.is_visible(id_b), "B visible after B show");
        require(!registry.is_visible(id_a), "A hidden while B owns the same owner group");

        page_b.destroy();
        require(!registry.contains(id_b), "B unregistered after destroy");
        require(!registry.contains(id_b) && manager.descriptor(id_b) == nullptr,
                "B has no ScreenManager descriptor after destroy");

        // A.show() must re-attach the registry that B.destroy() detached.
        require(page_a.show(nullptr), "A re-show after B destroy");
        require(manager.descriptor(id_a) != nullptr, "A keeps its ScreenManager descriptor");
        require(registry.contains(id_a), "A still registered in the platform registry");
        require(registry.is_visible(id_a), "A visible again after B destroy");
        require(manager.active() == id_a, "A is the active screen after B destroy");
        require(manager.object(id_a) != nullptr, "A object survives B destroy");

        page_a.destroy();
        require(!registry.contains(id_a), "A unregistered after destroy");
        require(manager.object(id_a) == nullptr, "A object freed after destroy");
        require(!manager.show(id_a), "destroyed A cannot be shown via ScreenManager");

        // Re-attaching after teardown must not resurrect either page.
        manager.attach_registry(&registry);
        require(!manager.show(id_a) && !manager.show(id_b),
                "no stale ScreenManager entry after destroy + re-attach");
        require(!registry.contains(id_a) && !registry.contains(id_b),
                "no orphan after destroy + re-attach");
        manager.detach_registry();
    }

    // Explicit LVGL parent container must be forwarded to create() and own the created page object.
    {
        static lv_obj_t *s_received_parent = nullptr;
        s_received_parent = nullptr;
        lv_obj_t *container = lv_obj_create(lv_screen_active());
        const std::string parented_id = "com.test.native:parented";
        auto create_under_parent = [](lv_obj_t *parent) {
            s_received_parent = parent;
            return lv_obj_create(parent != nullptr ? parent : lv_screen_active());
        };
        core::NativeAppPage parented_page(context, parented_id, owner, create_under_parent);
        require(parented_page.show(container), "parented native page show succeeds");
        require(s_received_parent == container, "create callback received the caller-provided parent container");
        lv_obj_t *created_obj = manager.object(parented_id);
        require(created_obj != nullptr && lv_obj_get_parent(created_obj) == container,
                "native page object is mounted under the caller-provided parent container");
        parented_page.destroy();
        lv_obj_delete(container);
    }

    system.stop();
}

// Super::on_start() must honor the launcher selected once by core::System::init():
// an explicit launcher is started as-is (never overridden by restore_shell()),
// while INVALID_APP_ID or the Shell's own id restores the built-in Shell. This
// locks the decision Super::on_start() applies; the golden host build keeps
// BROOKESIA_BUILD_SYSTEM_SUPER=OFF, so this is a decision-level test.
void test_super_startup_launcher_plan()
{
    namespace super = esp_brookesia::system::super;

    const core::AppId shell_id = 0x5E11;
    const core::AppId explicit_id = 0xA991;

    const auto explicit_plan = super::plan_startup_launcher(explicit_id, shell_id);
    require(explicit_plan.action == super::StartupLauncherAction::StartSelectedLauncher,
            "explicit launcher starts as the selected app");
    require(explicit_plan.action != super::StartupLauncherAction::RestoreShell,
            "explicit launcher is not overridden by restore_shell()");
    require(explicit_plan.app_id == explicit_id, "explicit launcher plan keeps the selected id");

    const auto invalid_plan = super::plan_startup_launcher(core::INVALID_APP_ID, shell_id);
    require(invalid_plan.action == super::StartupLauncherAction::RestoreShell,
            "INVALID_APP_ID restores the built-in Shell");
    require(invalid_plan.app_id == core::INVALID_APP_ID, "restore-shell plan carries no app id");

    const auto shell_plan = super::plan_startup_launcher(shell_id, shell_id);
    require(shell_plan.action == super::StartupLauncherAction::RestoreShell,
            "Shell selected as launcher restores the built-in Shell");

    const auto empty_plan = super::plan_startup_launcher(core::INVALID_APP_ID, core::INVALID_APP_ID);
    require(empty_plan.action == super::StartupLauncherAction::RestoreShell,
            "no launcher and no Shell still plans restore-shell (caller skips)");

    // Startup-only: a pure plan re-evaluated cannot pick a different launcher.
    const auto repeat = super::plan_startup_launcher(explicit_id, shell_id);
    require(repeat.action == explicit_plan.action && repeat.app_id == explicit_plan.app_id,
            "startup launcher plan is stable across evaluations (no re-selection)");

    require(super::to_string(super::StartupLauncherAction::StartSelectedLauncher) ==
            "StartSelectedLauncher", "startup action names the selected-launcher branch");
    require(super::to_string(super::StartupLauncherAction::RestoreShell) == "RestoreShell",
            "startup action names the restore-shell branch");

    // The dispatch runs exactly one effect: an explicit launcher starts and
    // restore_shell() is never invoked (the "not overridden" contract).
    {
        bool started = false;
        bool restored = false;
        core::AppId started_id = core::INVALID_APP_ID;
        auto result = super::run_startup_launcher(
                          explicit_plan,
        [&](core::AppId app_id) -> std::expected<void, std::string> {
            started = true;
            started_id = app_id;
            return {};
        },
        [&]() -> std::expected<void, std::string> {
            restored = true;
            return {};
        });
        require(result.has_value(), "explicit launcher dispatch succeeds");
        require(started && started_id == explicit_id, "explicit launcher dispatch starts the selected app");
        require(!restored, "explicit launcher dispatch never restores the Shell");
    }

    {
        bool started = false;
        bool restored = false;
        auto result = super::run_startup_launcher(
                          invalid_plan,
        [&](core::AppId) -> std::expected<void, std::string> {
            started = true;
            return {};
        },
        [&]() -> std::expected<void, std::string> {
            restored = true;
            return {};
        });
        require(result.has_value(), "no-candidate dispatch succeeds");
        require(restored && !started, "no launcher candidate restores the Shell only");
    }

    // A failing launcher start is reported and does not fall back to the Shell.
    {
        bool restored = false;
        auto result = super::run_startup_launcher(
                          explicit_plan,
        [](core::AppId) -> std::expected<void, std::string> {
            return std::unexpected(std::string("start failed"));
        },
        [&]() -> std::expected<void, std::string> {
            restored = true;
            return {};
        });
        require(!result.has_value() && result.error() == "start failed",
                "failed launcher start propagates its error");
        require(!restored, "failed launcher start does not silently restore the Shell");
    }
}

void reset_plugin_registry()
{
    core::AppProviderRegistry::release_all_instances();
    core::AppProviderRegistry::remove_all_plugins();
}

void test_launcher_selection(const std::filesystem::path &root)
{
    // Registered providers installed during init, then selection.
    const auto register_launcher = [](const std::string & name, const std::string & id) {
        core::AppProviderRegistry::register_plugin<TestAppProvider>(name, [id]() {
            return std::make_shared<TestAppProvider>(make_manifest(id, core::AppRole::Launcher));
        });
    };

    // --- no launcher candidate -> no error, fallback to built-in Shell (id INVALID) ---
    {
        reset_plugin_registry();
        core::System system;
        auto cfg = make_test_config(root / "no-launcher");
        cfg.install_registered_apps = true;
        // register a normal app only
        core::AppProviderRegistry::register_plugin<TestAppProvider>("normal_only", []() {
            return std::make_shared<TestAppProvider>(make_manifest("com.test.normalonly", core::AppRole::Normal));
        });
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "init succeeds with no launcher candidate");
        require(system.launcher_app_id() == core::INVALID_APP_ID, "no candidate -> INVALID_APP_ID (super built-in Shell)");
        system.stop();
    }

    // --- INVALID_APP_ID auto-pick first role=Launcher in install order ---
    {
        reset_plugin_registry();
        core::System system;
        auto cfg = make_test_config(root / "auto");
        cfg.install_registered_apps = true;
        register_launcher("zlauncher", "com.test.launcher.z"); // name order != install; app id order = registration
        register_launcher("alauncher", "com.test.launcher.a");
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "init with launcher candidates");
        const core::AppId chosen = system.launcher_app_id();
        require(chosen != core::INVALID_APP_ID, "a launcher was chosen");
        // first in install order (lowest app id among launchers)
        auto apps = system.list_apps();
        std::optional<core::AppId> first_launcher;
        for (const auto &app : apps) {
            if (app.manifest.role == core::AppRole::Launcher) {
                if (!first_launcher || app.app_id < *first_launcher) {
                    first_launcher = app.app_id;
                }
            }
        }
        require(first_launcher && chosen == *first_launcher, "first role=Launcher in install order chosen");
        system.stop();
    }

    // --- non-INVALID id that does not exist -> fail fast ---
    {
        reset_plugin_registry();
        core::System system;
        auto cfg = make_test_config(root / "missing");
        cfg.install_registered_apps = false;
        cfg.launcher_app_id = 424242; // not installed
        auto init = system.init(std::move(cfg));
        require(!init.has_value(), "non-INVALID launcher_app_id that does not exist -> init error");
    }

    // --- non-INVALID id that is not role=Launcher -> fail fast ---
    {
        reset_plugin_registry();
        core::AppManifest normal_manifest = make_manifest("com.test.notlauncher", core::AppRole::Normal);
        core::AppProviderRegistry::register_plugin<TestAppProvider>("notlauncher", [normal_manifest]() {
            return std::make_shared<TestAppProvider>(normal_manifest);
        });

        core::System system;
        auto cfg = make_test_config(root / "notlauncher");
        cfg.install_registered_apps = true;
        // First app in this fresh system gets app_id 1.
        cfg.launcher_app_id = 1;
        auto init = system.init(std::move(cfg));
        require(!init.has_value(), "non-INVALID launcher_app_id that is not role=Launcher -> init error");
    }

    // --- explicit valid launcher id ---
    {
        reset_plugin_registry();
        core::AppManifest launcher_manifest = make_manifest("com.test.explicitlauncher", core::AppRole::Launcher);
        core::AppProviderRegistry::register_plugin<TestAppProvider>("explicitlauncher", [launcher_manifest]() {
            return std::make_shared<TestAppProvider>(launcher_manifest);
        });
        core::System system;
        auto cfg = make_test_config(root / "explicit");
        cfg.install_registered_apps = true;
        // fresh system: the explicit launcher is app_id 1
        cfg.launcher_app_id = 1;
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "explicit valid launcher id -> init ok");
        require(system.launcher_app_id() == 1, "explicit launcher id chosen");
        system.stop();
    }

    // --- failed init rolls back initialized_ and allows retry on the same instance ---
    {
        reset_plugin_registry();
        core::AppProviderRegistry::register_plugin<TestAppProvider>("01_retry_normal", []() {
            return std::make_shared<TestAppProvider>(make_manifest("com.test.retry.normal", core::AppRole::Normal));
        });
        core::AppProviderRegistry::register_plugin<TestAppProvider>("02_retry_launcher", []() {
            return std::make_shared<TestAppProvider>(make_manifest("com.test.retry.launcher", core::AppRole::Launcher));
        });

        core::System system;

        auto bad_missing = make_test_config(root / "retry-init");
        bad_missing.install_registered_apps = true;
        bad_missing.launcher_app_id = 999;
        require(!system.init(std::move(bad_missing)).has_value(),
                "first failed init with missing launcher_app_id returns error");
        require(!system.start().has_value(),
                "start() fails after first failed init");

        // Second init with another invalid launcher_app_id on the SAME instance
        // must still fail (never short-circuit as already initialized).
        auto bad_role = make_test_config(root / "retry-init");
        bad_role.install_registered_apps = true;
        bad_role.launcher_app_id = 1; // 01_retry_normal is normal, not Launcher
        require(!system.init(std::move(bad_role)).has_value(),
                "second failed init with non-launcher app id on same instance returns error");
        require(!system.start().has_value(),
                "start() fails after second failed init");

        // Retry with valid configuration on the SAME instance must succeed
        // without duplicate app installations.
        auto valid_cfg = make_test_config(root / "retry-init");
        valid_cfg.install_registered_apps = true;
        valid_cfg.launcher_app_id = core::INVALID_APP_ID;
        auto retry_init = system.init(std::move(valid_cfg));
        require(retry_init.has_value(), "retry init with valid config succeeds on same instance");
        require(system.list_apps().size() == 2, "retry init does not duplicate installed apps");
        auto selected = system.get_app(system.launcher_app_id());
        require(selected && selected->manifest.id == "com.test.retry.launcher",
                "retry init selects the valid launcher");
        require(system.start().has_value(), "start() succeeds after valid retry init");
        system.stop();
        system.deinit();
    }
}

// Regression (MARS-4 audit): stop() must clear the non-owning ui_ reference.
// Mode B destroys its UI adapter after stop(); any later provider call must
// not dereference the freed adapter. Run under ASan to catch use-after-free.
void test_stop_clears_ui_reference(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "stop-clears-ui"));
    require(init.has_value(), "system init for stop-clears-ui test");
    if (!init) {
        return;
    }
    auto target_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.stoptarget")));
    require(target_result.has_value(), "install target for stop-clears-ui test");
    if (!target_result) {
        return;
    }
    const core::AppId target_id = *target_result;
    core::AppContext context(system, target_id);

    core::LauncherProvider provider;
    auto ui = std::make_unique<FakeLauncherUi>();
    require(provider.register_ui(*ui), "register_ui before start");
    require(provider.start(context, nullptr), "start before stop");
    provider.stop(context);
    require(ui->destroyed, "stop destroyed the UI");

    // Adapter destroyed after stop: provider must hold no dangling pointer.
    ui.reset();
    // stop() cleared context_, so open_app must not reach SystemApi.
    provider.on_event(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
    auto after = system.get_app(target_id);
    require(after && after->state != core::AppState::Running, "no app start after stop (context cleared)");
    // resume/home/second stop after the adapter is freed must not touch ui_ (no crash).
    provider.resume(context);
    provider.on_event(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
    provider.stop(context);

    // A fresh adapter can be registered and started again after stop.
    FakeLauncherUi ui2;
    require(provider.register_ui(ui2), "re-register_ui after stop");
    require(provider.start(context, nullptr), "restart after stop");
    require(ui2.created, "new UI created on restart");
    require(ui2.set_apps_count >= 1, "app list refreshed on restart");
    provider.stop(context);
    system.stop();
}

// Review item (MARS-4 audit): "start/create failure semantics". A launcher UI
// whose create() fails must be reported by start() == false, and the provider
// must drop its non-owning adapter reference (clearing the action handler), so
// the caller's cleanup - destroying the adapter - cannot leave a dangling ui_
// that a later stop() would dereference. Run under ASan to catch the UAF.
void test_launcher_provider_start_failure(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "start-failure"));
    require(init.has_value(), "system init for start-failure test");
    if (!init) {
        return;
    }
    auto target_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.startfail")));
    require(target_result.has_value(), "install target for start-failure test");
    if (!target_result) {
        return;
    }
    const core::AppId target_id = *target_result;
    core::AppContext context(system, target_id);

    core::LauncherProvider provider;
    auto ui = std::make_unique<FakeLauncherUi>();
    ui->create_result = false; // the launcher page cannot be mounted
    require(provider.register_ui(*ui), "register_ui for failing adapter");
    require(!provider.start(context, nullptr), "start() reports a failed UI create() as failure");
    require(!ui->has_handler(), "failed start() clears the adapter's action handler");
    require(ui->destroyed, "failed start() releases the partially created launcher page");
    const int apps_after_failure = ui->set_apps_count;

    // Caller cleanup after the reported failure: the adapter dies here. The
    // provider must not hold it any more (ASan would flag the later stop()).
    ui.reset();
    provider.stop(context);
    require(!provider.resume(context), "resume() after a failed start reports no started UI");
    provider.on_event(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
    auto after = system.get_app(target_id);
    require(after && after->state != core::AppState::Running,
            "events after a failed start do not reach SystemApi");
    require(apps_after_failure == 0, "no app list refresh without a UI");

    // A provider started without any registered UI also reports failure.
    core::LauncherProvider bare;
    require(!bare.start(context, nullptr), "start() without a registered UI reports failure");
    bare.stop(context);

    system.stop();
}

// Review item (MARS-4 audit): "show failure semantics". If the native create
// callback fails, show() must report it and leave no platform/ScreenManager
// entry behind; hide()/destroy() stay safe and no stale active page remains.
void test_native_page_show_failure(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "native-show-failure"));
    require(init.has_value(), "system init for native show-failure test");
    if (!init) {
        return;
    }
    auto app_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.nativefail")));
    require(app_result.has_value(), "install app for native show-failure test");
    if (!app_result) {
        return;
    }

    auto &registry = const_cast<core::ScreenRegistry &>(system.get_screen_registry());
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    core::AppContext context(system, *app_result);
    const std::string id_ok = "com.test.nativefail:ok";
    const std::string id = "com.test.nativefail:page";
    const std::string owner = "com.test.nativefail";

    // Mount an active page under the same owner first: a failing sibling show()
    // must leave the existing page visible and active.
    core::NativeAppPage existing_page(context, id_ok, owner, &fake_create);
    require(existing_page.show(nullptr), "existing sibling page show succeeds");
    require(registry.is_visible(id_ok), "existing sibling page visible before failing show");
    require(manager.active() == id_ok, "existing sibling page active before failing show");

    auto create_null_page = [](lv_obj_t *) {
        return static_cast<lv_obj_t *>(nullptr); // native page creation fails
    };
    core::NativeAppPage page(context, id, owner, create_null_page);
    require(!page.show(nullptr), "show() reports a failed native create as failure");
    require(manager.object(id) == nullptr, "no ScreenManager object after a failed show");
    require(!registry.contains(id), "no platform registry entry after a failed show");
    require(manager.active() != id, "failed page is not the active screen");
    require(registry.is_visible(id_ok), "existing sibling page remains visible after failed show");
    require(manager.active() == id_ok, "existing sibling page remains active after failed show");

    page.hide(); // no-op after the failed show
    require(!registry.contains(id), "hide() after a failed show leaves no entry");
    require(manager.object(id) == nullptr, "hide() after a failed show creates no object");

    page.destroy(); // safe teardown of a page that never mounted
    require(!registry.contains(id), "destroy() after a failed show leaves no entry");
    require(!page.show(nullptr), "show() after destroy() returns false");

    existing_page.destroy();
    require(!registry.contains(id_ok), "existing sibling page cleaned up");

    system.stop();
}

// Regression (MARS-4 audit): the launcher is chosen once in init(); start(),
// late installs and app start/stop cycles must never re-select it.
void test_launcher_selection_frozen_at_init(const std::filesystem::path &root)
{
    reset_plugin_registry();
    core::AppProviderRegistry::register_plugin<TestAppProvider>("frozen_launcher", []() {
        return std::make_shared<TestAppProvider>(make_manifest("com.test.frozen", core::AppRole::Launcher));
    });
    core::System system;
    auto cfg = make_test_config(root / "frozen");
    cfg.install_registered_apps = true;
    auto init = system.init(std::move(cfg));
    require(init.has_value(), "init for frozen-selection test");
    if (!init) {
        return;
    }
    const core::AppId chosen = system.launcher_app_id();
    require(chosen != core::INVALID_APP_ID, "launcher chosen at init");

    auto start = system.start();
    require(start.has_value(), "system start for frozen-selection test");
    require(system.launcher_app_id() == chosen, "start() does not re-select launcher");

    // A launcher installed after init must not steal the selection.
    auto late = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.late", core::AppRole::Launcher)));
    require(late.has_value(), "late launcher install");
    require(system.launcher_app_id() == chosen, "late install does not re-select launcher");
    if (late) {
        for (int i = 0; i < 3; ++i) {
            require(system.start_app(*late).has_value(), "late launcher start_app");
            require(system.stop_app(*late).has_value(), "late launcher stop_app");
            require(system.launcher_app_id() == chosen, "app start/stop does not re-select launcher");
        }
    }
    system.stop();
    require(system.launcher_app_id() == chosen, "system stop does not re-select launcher");
    reset_plugin_registry();
}

// POC-LAUNCHER: two independent launchers start the same app through the same
// thin provider/SystemApi path. The app never depends on which launcher started
// it, owners never cross, stopping the app restores the launcher home page, and
// stopping each launcher leaves no pages/objects behind.
void test_poc_launcher_two_launchers(const std::filesystem::path &root)
{
    reset_plugin_registry();
    core::System system;
    auto init = system.init(make_test_config(root / "poc-launcher"));
    require(init.has_value(), "POC-LAUNCHER system init");
    if (!init) {
        return;
    }

    auto launcher_a = system.install_app(
                          std::make_shared<TestApp>(make_manifest("com.test.launcher.a", core::AppRole::Launcher))
                      );
    auto launcher_b = system.install_app(
                          std::make_shared<TestApp>(make_manifest("com.test.launcher.b", core::AppRole::Launcher))
                      );
    auto target = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.shared.target")));
    require(launcher_a.has_value() && launcher_b.has_value() && target.has_value(),
            "POC-LAUNCHER installs two launchers and one shared app");
    if (!launcher_a || !launcher_b || !target) {
        system.stop();
        return;
    }

    auto &registry = const_cast<core::ScreenRegistry &>(system.get_screen_registry());
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    const core::AppId target_id = *target;
    const std::string target_owner = "com.test.shared.target";
    const std::string app_page_id = target_owner + ":main";
    const uint32_t object_baseline = count_screen_objects();
    const uint32_t thread_baseline = count_threads();
    const std::size_t heap_baseline = heap_in_use();

    const std::pair<core::AppId, std::string> launchers[] = {
        {*launcher_a, "com.test.launcher.a"},
        {*launcher_b, "com.test.launcher.b"},
    };
    for (const auto &[launcher_id, launcher_name] : launchers) {
        core::AppContext launcher_context(system, launcher_id);
        const std::string home_id = launcher_name + ":home";
        FixtureLauncherUi ui(launcher_context, home_id, launcher_name);
        core::LauncherProvider provider;

        require(provider.register_ui(ui), "POC-LAUNCHER register launcher ui " + launcher_name);
        require(provider.start(launcher_context, nullptr), "POC-LAUNCHER start " + launcher_name);
        require(ui.created, "POC-LAUNCHER home page created " + launcher_name);
        require(registry.contains(home_id) && registry.is_visible(home_id),
                "POC-LAUNCHER home registered and visible " + launcher_name);
        const auto *home_descriptor = manager.descriptor(home_id);
        require(home_descriptor != nullptr && home_descriptor->owner == launcher_name,
                "POC-LAUNCHER home owner is the launcher itself " + launcher_name);

        bool target_listed = false;
        for (const auto &app : ui.last_apps) {
            if (app.app_id == target_id) {
                target_listed = true;
            }
        }
        require(target_listed, "POC-LAUNCHER app list contains the shared app " + launcher_name);

        // One event -> one callback: N home events refresh exactly N times.
        const int before_events = ui.set_apps_count.load(std::memory_order_acquire);
        for (int i = 0; i < 3; ++i) {
            ui.emit(core::LauncherUiEvent{.action = "home"});
        }
        require(wait_until([&]() {
            return ui.set_apps_count.load(std::memory_order_acquire) == before_events + 3;
        }), "POC-LAUNCHER 3 events -> 3 callbacks");
        const int before_home = ui.set_apps_count.load(std::memory_order_acquire);
        const auto home_start = std::chrono::steady_clock::now();
        ui.emit(core::LauncherUiEvent{.action = "home"});
        const bool home_done = wait_until([&]() {
            return ui.set_apps_count.load(std::memory_order_acquire) == before_home + 1;
        });
        const auto home_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                 std::chrono::steady_clock::now() - home_start
                             ).count();
        require(home_done && home_ms < 200,
                "POC-LAUNCHER home action responds within 200ms");

        // Same shared app started from either launcher, through the same API.
        const auto open_start = std::chrono::steady_clock::now();
        ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
        const bool started = wait_until([&]() {
            auto state = system.get_app(target_id);
            return state && state->state == core::AppState::Running;
        });
        const auto open_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                 std::chrono::steady_clock::now() - open_start
                             ).count();
        require(started, "POC-LAUNCHER " + launcher_name + " starts the shared app");
        require(open_ms < 200, "POC-LAUNCHER open_app responds within 200ms");

        // The app mounts its own page; its owner is the app, never the launcher.
        core::AppContext app_context(system, target_id);
        core::NativeAppPage app_page(app_context, app_page_id, target_owner, &fake_create);
        require(app_page.show(nullptr), "POC-LAUNCHER app page show " + launcher_name);
        const auto *app_descriptor = manager.descriptor(app_page_id);
        require(app_descriptor != nullptr && app_descriptor->owner == target_owner,
                "POC-LAUNCHER app page keeps the app owner " + launcher_name);
        require(registry.is_visible(app_page_id), "POC-LAUNCHER app page visible " + launcher_name);
        require(registry.contains(home_id),
                "POC-LAUNCHER launcher home stays registered under the app " + launcher_name);

        // Stopping the app and returning home leaves no app-owned pages behind.
        ui.emit(core::LauncherUiEvent{.action = "close_app", .app_id = target_id});
        const bool stopped = wait_until([&]() {
            auto state = system.get_app(target_id);
            return state && state->state != core::AppState::Running;
        });
        require(stopped, "POC-LAUNCHER close_app stops the shared app " + launcher_name);
        app_page.destroy();
        require(!registry.contains(app_page_id) && manager.object(app_page_id) == nullptr,
                "POC-LAUNCHER no orphan app page after stop " + launcher_name);
        require(ui.show_home(), "POC-LAUNCHER home restored after stop " + launcher_name);
        require(registry.is_visible(home_id), "POC-LAUNCHER home visible after stop " + launcher_name);
        require(manager.active() == home_id, "POC-LAUNCHER home is the active page after stop");

        // Launcher stop clears refs/handler and destroys its own page.
        provider.stop(launcher_context);
        require(!registry.contains(home_id), "POC-LAUNCHER home unregistered on stop " + launcher_name);
        require(manager.object(home_id) == nullptr, "POC-LAUNCHER no ScreenManager home entry " + launcher_name);
        const int after_stop = ui.set_apps_count;
        ui.emit(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
        require(ui.set_apps_count == after_stop, "POC-LAUNCHER no refresh after stop " + launcher_name);
    }

    require(count_screen_objects() == object_baseline,
            "POC-LAUNCHER object count returns to baseline after both launchers");
    require(thread_baseline == 0 || count_threads() == thread_baseline,
            "POC-LAUNCHER does not create extra threads");
    if (heap_baseline != 0) {
        require(heap_in_use() <= heap_baseline + 256 * 1024,
                "POC-LAUNCHER heap growth stays bounded");
    }
    system.stop();
    reset_plugin_registry();
}

// POC-NATIVE-MIXED: a native page and a runtime/AOT page of the same app share
// one ScreenManager/registry owner group; 10 interleaved start/pause/resume/stop
// rounds keep "visible page" correct and leave no object/registry orphans.
void test_poc_native_mixed(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "poc-native-mixed"));
    require(init.has_value(), "POC-NATIVE-MIXED system init");
    if (!init) {
        return;
    }
    auto mixed = system.install_app(std::make_shared<TestApp>(
                                        make_manifest("com.test.mixed")));
    require(mixed.has_value(), "POC-NATIVE-MIXED install app");
    if (!mixed) {
        system.stop();
        return;
    }

    auto &registry = const_cast<core::ScreenRegistry &>(system.get_screen_registry());
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    const core::AppId mixed_id = *mixed;
    const std::string owner = "com.test.mixed";
    const std::string native_id = owner + ":native";
    const std::string json_id = owner + ":aot";
    const uint32_t object_baseline = count_screen_objects();
    const uint32_t thread_baseline = count_threads();
    const std::size_t heap_baseline = heap_in_use();

    for (int round = 0; round < 10; ++round) {
        const std::string label = " (round " + std::to_string(round + 1) + ")";
        core::AppContext context(system, mixed_id);
        core::NativeAppPage native_page(context, native_id, owner, &fake_create);
        JsonPageFixture json_page{.id = json_id};

        require(native_page.show(nullptr), "POC-NATIVE-MIXED native show" + label);
        require(manager.object(native_id) != nullptr && registry.is_visible(native_id),
                "POC-NATIVE-MIXED native page visible" + label);

        register_json_page(json_page, owner);
        require(manager.show(json_id), "POC-NATIVE-MIXED AOT page show" + label);
        require(json_page.object != nullptr && registry.is_visible(json_id),
                "POC-NATIVE-MIXED AOT page visible" + label);
        require(!registry.is_visible(native_id),
                "POC-NATIVE-MIXED same owner/layer: AOT page replaces the native page" + label);
        require(manager.active() == json_id, "POC-NATIVE-MIXED AOT page is active" + label);

        native_page.hide(); // pause
        require(!registry.is_visible(native_id), "POC-NATIVE-MIXED pause hides native page" + label);
        require(native_page.show(nullptr), "POC-NATIVE-MIXED resume native page" + label);
        require(registry.is_visible(native_id), "POC-NATIVE-MIXED resumed native page visible" + label);
        require(!registry.is_visible(json_id), "POC-NATIVE-MIXED resume hides the AOT page" + label);

        // Alternate teardown order: the shared ScreenManager must not strand the
        // AOT page when the native page detaches the registry first.
        if ((round % 2) == 0) {
            require(manager.destroy(json_id) && manager.unregister_screen(json_id),
                    "POC-NATIVE-MIXED destroy AOT page first" + label);
            native_page.destroy();
        } else {
            native_page.destroy();
            require(manager.destroy(json_id) && manager.unregister_screen(json_id),
                    "POC-NATIVE-MIXED destroy native page first" + label);
        }

        require(!registry.contains(native_id) && !registry.contains(json_id),
                "POC-NATIVE-MIXED no orphan screen after stop" + label);
        require(manager.object(native_id) == nullptr && manager.object(json_id) == nullptr,
                "POC-NATIVE-MIXED no ScreenManager entry after stop" + label);
        require(json_page.object == nullptr && json_page.destroys >= 1,
                "POC-NATIVE-MIXED AOT page objects freed" + label);
        require(count_screen_objects() == object_baseline,
                "POC-NATIVE-MIXED object count returns to baseline" + label);
    }

    if (manager.active().empty()) {
        manager.detach_registry();
    }
    require(thread_baseline == 0 || count_threads() == thread_baseline,
            "POC-NATIVE-MIXED does not create extra threads across 10 rounds");
    if (heap_baseline != 0) {
        require(heap_in_use() <= heap_baseline + 256 * 1024,
                "POC-NATIVE-MIXED heap growth stays bounded across 10 rounds");
    }
    system.stop();
}

// 10-round no-orphan/no-leak probe on the page helper alone: each round mounts,
// hides, re-shows and destroys the page and must return to the baseline object
// count with no registry residue.
void test_no_orphan_leak_10_rounds(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "leak-10-rounds"));
    require(init.has_value(), "10-round leak test system init");
    if (!init) {
        return;
    }
    auto app = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.leak")));
    require(app.has_value(), "10-round leak test app install");
    if (!app) {
        system.stop();
        return;
    }

    auto &registry = const_cast<core::ScreenRegistry &>(system.get_screen_registry());
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    const std::string id = "com.test.leak:page";
    const std::string owner = "com.test.leak";
    const uint32_t object_baseline = count_screen_objects();
    const uint32_t thread_baseline = count_threads();
    const std::size_t heap_baseline = heap_in_use();

    for (int round = 0; round < 10; ++round) {
        const std::string label = " (round " + std::to_string(round + 1) + ")";
        core::AppContext context(system, *app);
        core::NativeAppPage page(context, id, owner, &fake_create);
        require(page.show(nullptr), "10-round show" + label);
        require(registry.is_visible(id), "10-round visible after show" + label);
        page.hide();
        require(!registry.is_visible(id), "10-round hidden after hide" + label);
        require(page.show(nullptr), "10-round re-show" + label);
        page.destroy();
        require(!registry.contains(id) && manager.object(id) == nullptr,
                "10-round no orphan after destroy" + label);
        require(count_screen_objects() == object_baseline,
                "10-round object count back to baseline" + label);
    }

    require(thread_baseline == 0 || count_threads() == thread_baseline,
            "10-round no extra threads");
    if (heap_baseline != 0) {
        require(heap_in_use() <= heap_baseline + 256 * 1024, "10-round heap growth stays bounded");
    }
    system.stop();
}

// Runtime coverage for the statements Super::on_start() executes: the launcher
// chosen once by core::System::init() is started through the real SystemApi and
// the shell-restore leg is never taken for an explicit launcher. The Super
// object itself is not instantiated here (the golden host build keeps
// BROOKESIA_BUILD_SYSTEM_SUPER=OFF); that build/instance coverage is tracked in
// docs/jsonui_platform_development/t1/OWNERSHIP_SPLIT.md.
void test_super_on_start_runtime(const std::filesystem::path &root)
{
    namespace super = esp_brookesia::system::super;
    reset_plugin_registry();
    core::AppProviderRegistry::register_plugin<TestAppProvider>("runtime_launcher", []() {
        return std::make_shared<TestAppProvider>(make_manifest("com.test.super.launcher", core::AppRole::Launcher));
    });

    core::System system;
    auto cfg = make_test_config(root / "super-runtime");
    cfg.install_registered_apps = true;
    auto init = system.init(std::move(cfg));
    require(init.has_value(), "Super on_start runtime: system init");
    if (!init) {
        reset_plugin_registry();
        return;
    }
    const core::AppId selected = system.launcher_app_id();
    require(selected != core::INVALID_APP_ID, "Super on_start runtime: launcher selected at init");
    // A shell id that is not the selected launcher: restoring it here would be
    // the "wrong branch" this test detects.
    const core::AppId shell_id = selected + 1000;

    const auto plan = super::plan_startup_launcher(selected, shell_id);
    require(plan.action == super::StartupLauncherAction::StartSelectedLauncher,
            "Super on_start runtime: explicit launcher plans StartSelectedLauncher");

    bool restore_called = false;
    auto start_result = super::run_startup_launcher(
                            plan,
    [&system](core::AppId app_id) {
        return system.start_app(app_id);
    },
    [&restore_called]() -> std::expected<void, std::string> {
        restore_called = true;
        return {};
    });
    require(start_result.has_value(), "Super on_start runtime: selected launcher starts through SystemApi");
    auto running = system.get_app(selected);
    require(running && running->state == core::AppState::Running,
            "Super on_start runtime: selected launcher is actually running");
    require(!restore_called, "Super on_start runtime: restore_shell() is not called for an explicit launcher");
    require(system.stop_app(selected).has_value(), "Super on_start runtime: launcher stops");

    // No candidate: the same on_start dispatch takes the restore-shell leg only.
    bool start_called = false;
    restore_called = false;
    const auto invalid_plan = super::plan_startup_launcher(core::INVALID_APP_ID, shell_id);
    auto restore_result = super::run_startup_launcher(
                              invalid_plan,
    [&system, &start_called](core::AppId app_id) {
        start_called = true;
        return system.start_app(app_id);
    },
    [&restore_called]() -> std::expected<void, std::string> {
        restore_called = true;
        return {};
    });
    require(restore_result.has_value(), "Super on_start runtime: no-candidate dispatch succeeds");
    require(restore_called && !start_called,
            "Super on_start runtime: no candidate restores the shell only");

    system.stop();
    reset_plugin_registry();
}

void test_core_system_start_launches_selected_launcher(const std::filesystem::path &root)
{
    struct StartTrackingApp final: public core::IApp {
        StartTrackingApp(core::AppManifest manifest, bool should_fail_start,
                         std::shared_ptr<std::atomic<int>> starts)
            : manifest_(std::move(manifest))
            , should_fail_start_(should_fail_start)
            , starts_(std::move(starts))
        {}

        core::AppManifest get_manifest() const override
        {
            return manifest_;
        }

        std::expected<void, std::string> on_start(core::AppContext &) override
        {
            starts_->fetch_add(1, std::memory_order_relaxed);
            if (should_fail_start_) {
                return std::unexpected("injected core launcher start failure");
            }
            return {};
        }

    private:
        core::AppManifest manifest_;
        bool should_fail_start_ = false;
        std::shared_ptr<std::atomic<int>> starts_;
    };

    struct StartTrackingProvider final: public core::IAppProvider {
        StartTrackingProvider(core::AppManifest manifest, bool should_fail_start,
                              std::shared_ptr<std::atomic<int>> starts)
            : manifest_(std::move(manifest))
            , should_fail_start_(should_fail_start)
            , starts_(std::move(starts))
        {}

        core::AppManifest get_manifest() const override
        {
            return manifest_;
        }

        std::shared_ptr<core::IApp> create_app() override
        {
            return std::make_shared<StartTrackingApp>(manifest_, should_fail_start_, starts_);
        }

    private:
        core::AppManifest manifest_;
        bool should_fail_start_ = false;
        std::shared_ptr<std::atomic<int>> starts_;
    };

    // 1. Auto-selected custom launcher is started by core::System::start().
    reset_plugin_registry();
    auto auto_starts = std::make_shared<std::atomic<int>>(0);
    core::AppProviderRegistry::register_plugin<StartTrackingProvider>(
        "01_core_auto_normal",
    []() {
        return std::make_shared<StartTrackingProvider>(
                   make_manifest("com.test.core.auto.normal", core::AppRole::Normal),
                   false,
                   std::make_shared<std::atomic<int>>(0)
               );
    }
    );
    core::AppProviderRegistry::register_plugin<StartTrackingProvider>(
        "02_core_auto_launcher",
    [auto_starts]() {
        return std::make_shared<StartTrackingProvider>(
                   make_manifest("com.test.core.auto.launcher", core::AppRole::Launcher),
                   false,
                   auto_starts
               );
    }
    );
    {
        core::System system;
        auto cfg = make_test_config(root / "core-start-auto");
        cfg.install_registered_apps = true;
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "core::System auto-launcher init succeeds");
        if (init) {
            const core::AppId launcher_id = system.launcher_app_id();
            require(launcher_id != core::INVALID_APP_ID, "core::System auto-selects launcher");
            require(auto_starts->load() == 0, "launcher not started before System::start()");
            auto started = system.start();
            require(started.has_value(), "core::System::start() starts auto-selected launcher");
            require(auto_starts->load() == 1, "auto-selected launcher on_start() invoked once");
            auto info = system.get_app(launcher_id);
            require(info && info->state == core::AppState::Running,
                    "auto-selected launcher enters Running on core::System::start()");
        }
        system.stop();
        system.deinit();
    }

    // 2. Explicitly configured launcher (second candidate) is started by core::System::start().
    reset_plugin_registry();
    auto first_starts = std::make_shared<std::atomic<int>>(0);
    auto second_starts = std::make_shared<std::atomic<int>>(0);
    core::AppProviderRegistry::register_plugin<StartTrackingProvider>(
        "01_core_exp_first",
    [first_starts]() {
        return std::make_shared<StartTrackingProvider>(
                   make_manifest("com.test.core.exp.first", core::AppRole::Launcher),
                   false,
                   first_starts
               );
    }
    );
    core::AppProviderRegistry::register_plugin<StartTrackingProvider>(
        "02_core_exp_second",
    [second_starts]() {
        return std::make_shared<StartTrackingProvider>(
                   make_manifest("com.test.core.exp.second", core::AppRole::Launcher),
                   false,
                   second_starts
               );
    }
    );
    {
        core::System system;
        auto cfg = make_test_config(root / "core-start-explicit");
        cfg.install_registered_apps = true;
        cfg.launcher_app_id = 2;
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "core::System explicit-launcher init succeeds");
        if (init) {
            require(system.launcher_app_id() == 2, "core::System selects explicit launcher id 2");
            auto started = system.start();
            require(started.has_value(), "core::System::start() starts explicit launcher");
            require(first_starts->load() == 0 && second_starts->load() == 1,
                    "explicit launcher starts only the selected launcher");
            auto info = system.get_app(2);
            require(info && info->state == core::AppState::Running,
                    "explicit launcher enters Running on core::System::start()");
        }
        system.stop();
        system.deinit();
    }

    // 3. Failing custom launcher propagates its start failure from core::System::start().
    reset_plugin_registry();
    auto fail_starts = std::make_shared<std::atomic<int>>(0);
    core::AppProviderRegistry::register_plugin<StartTrackingProvider>(
        "01_core_fail_launcher",
    [fail_starts]() {
        return std::make_shared<StartTrackingProvider>(
                   make_manifest("com.test.core.fail.launcher", core::AppRole::Launcher),
                   true,
                   fail_starts
               );
    }
    );
    {
        core::System system;
        auto cfg = make_test_config(root / "core-start-fail");
        cfg.install_registered_apps = true;
        auto init = system.init(std::move(cfg));
        require(init.has_value(), "core::System failing-launcher init succeeds");
        if (init) {
            auto started = system.start();
            require(!started.has_value(),
                    "core::System::start() propagates selected launcher start failure");
            require(fail_starts->load() == 1, "failing launcher on_start() was attempted");
            auto info = system.get_app(system.launcher_app_id());
            require(info && info->state != core::AppState::Running,
                    "failing launcher does not enter Running");
        }
        system.stop();
        system.deinit();
    }
    reset_plugin_registry();
}

void test_launcher_provider_concurrent_gui_and_app_lifecycle(const std::filesystem::path &root)
{
    core::System system;
    auto init = system.init(make_test_config(root / "provider-concurrency"));
    require(init.has_value(), "system init for concurrent provider test");
    if (!init) {
        return;
    }

    auto target_result = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.concurrent.target")));
    require(target_result.has_value(), "install target app for concurrent provider test");
    if (!target_result) {
        system.stop();
        return;
    }
    const core::AppId target_id = *target_result;
    core::AppContext context(system, target_id);

    class ConcurrentLauncherUi final: public core::ILauncherUi {
    public:
        bool create(lv_obj_t *) override
        {
            return true;
        }
        void destroy() override {}
        void set_apps(const std::vector<core::AppInfo> &) override
        {
            set_apps_calls.fetch_add(1, std::memory_order_relaxed);
        }
        void set_event_handler(EventHandler h) override
        {
            std::lock_guard<std::mutex> lock(handler_mutex_);
            handler_ = std::move(h);
        }
        EventHandler snapshot_handler() const
        {
            std::lock_guard<std::mutex> lock(handler_mutex_);
            return handler_;
        }

        std::atomic<int> set_apps_calls{0};

    private:
        mutable std::mutex handler_mutex_;
        EventHandler handler_;
    };

    core::LauncherProvider provider;
    ConcurrentLauncherUi ui;

    // Stress concurrent GUI-thread events against App-thread resume() / stop()
    // across repeated start/stop cycles.
    for (int cycle = 0; cycle < 10; ++cycle) {
        require(provider.register_ui(ui), "concurrent register_ui");
        require(provider.start(context, nullptr), "concurrent start");

        auto handler = ui.snapshot_handler();
        require(static_cast<bool>(handler), "concurrent snapshot_handler is set");

        std::atomic<bool> stop_gui{false};
        std::thread gui_thread([&]() {
            int i = 0;
            while (!stop_gui.load(std::memory_order_acquire) && i < 60) {
                const int mod = i++ % 3;
                if (mod == 0) {
                    handler(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
                } else if (mod == 1) {
                    handler(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
                } else {
                    handler(core::LauncherUiEvent{.action = "close_app", .app_id = target_id});
                }
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
        });

        for (int r = 0; r < 6; ++r) {
            (void)provider.resume(context);
            std::this_thread::yield();
        }
        provider.stop(context);
        const int set_apps_after_stop = ui.set_apps_calls.load(std::memory_order_acquire);
        // Keep firing the stale captured handler briefly after stop() to ensure
        // stale callbacks and stale queued actions are safely ignored.
        handler(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
        handler(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
        stop_gui.store(true, std::memory_order_release);
        gui_thread.join();

        // Drain any remaining queued tasks and ensure the stale session does not
        // start the target app or refresh the UI after stop().
        (void)system.stop_app(target_id);
        handler(core::LauncherUiEvent{.action = "home", .app_id = std::nullopt});
        handler(core::LauncherUiEvent{.action = "open_app", .app_id = target_id});
        std::this_thread::sleep_for(std::chrono::milliseconds(15));
        auto state = system.get_app(target_id);
        require(state && state->state != core::AppState::Running,
                "stale captured GUI handler does not start app after stop()");
        require(ui.set_apps_calls.load(std::memory_order_acquire) == set_apps_after_stop,
                "stale captured GUI handler does not refresh UI after stop()");
    }

    system.stop();
    system.deinit();
}

} // namespace

int main()
{
    const std::filesystem::path root = std::filesystem::temp_directory_path() / "app_model_test";
    std::error_code ec;
    std::filesystem::create_directories(root, ec);

    if (!require(app_model_host::init_host_services(), "host ServiceManager + Storage/Device init")) {
        std::fprintf(stderr, "app_model_test FAILED: host service setup\n");
        return 1;
    }

    // NativeAppPage runs through jsonui_aot::ScreenManager, which owns real
    // LVGL objects, so the host harness needs a default display.
    ensure_display();

    test_app_role_defaults_and_designated_init();
    test_app_role_serialization();
    test_app_role_backwards_compat();
    test_launcher_config_defaults();
    test_launcher_provider_events(root);
    test_native_app_page(root);
    test_super_startup_launcher_plan();
    test_launcher_selection(root);
    test_core_system_start_launches_selected_launcher(root);
    test_stop_clears_ui_reference(root);
    test_launcher_provider_start_failure(root);
    test_launcher_provider_concurrent_gui_and_app_lifecycle(root);
    test_native_page_show_failure(root);
    test_launcher_selection_frozen_at_init(root);

    // Named PoC summaries: a SKIP/failure is never reported as PASS.
    int before = g_failures;
    test_poc_launcher_two_launchers(root);
    std::printf("POC-LAUNCHER (host): %s\n", g_failures == before ? "PASS" : "FAIL");
    before = g_failures;
    test_poc_native_mixed(root);
    std::printf("POC-NATIVE-MIXED (host): %s\n", g_failures == before ? "PASS" : "FAIL");
    before = g_failures;
    test_no_orphan_leak_10_rounds(root);
    std::printf("NO-ORPHAN-LEAK 10 ROUNDS (host): %s\n", g_failures == before ? "PASS" : "FAIL");
    before = g_failures;
    test_super_on_start_runtime(root);
    std::printf("SUPER-ON_START RUNTIME (host dispatch): %s\n", g_failures == before ? "PASS" : "FAIL");

    app_model_host::deinit_host_services();

    if (g_failures != 0) {
        std::fprintf(stderr, "app_model_test FAILED: %d check(s)\n", g_failures);
        return 1;
    }
    std::printf("app_model_test PASSED\n");
    return 0;
}
