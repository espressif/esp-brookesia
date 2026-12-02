/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Agent A (MARS-4) degraded-build contract for NativeAppPage.
 *
 * When system_core is built without the jsonui_aot control plane
 * (`BROOKESIA_SYSTEM_CORE_WITH_JSONUI_AOT=0`), NativeAppPage has no ScreenManager
 * to register through. The frozen contract is "report unavailable", not "grow a
 * second ScreenDescriptor registration path": show() returns false, nothing is
 * registered, hide() is a no-op, and destroy() still releases its references.
 *
 * page_helper.cpp is compiled for this test with the AOT define set to 0 (see
 * native_page_no_aot_helper in CMakeLists.txt).
 */
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <memory>
#include <string>

#include "lvgl.h"
#include "brookesia/system_core/app/iapp.hpp"
#include "brookesia/system_core/app/page_helper.hpp"
#include "brookesia/system_core/app/types.hpp"
#include "brookesia/system_core/system/storage.hpp"
#include "brookesia/system_core/system/system.hpp"

#include "host_system_services.hpp"

namespace core = esp_brookesia::system::core;

namespace {

int g_failures = 0;

bool require(bool condition, const std::string &message)
{
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", message.c_str());
        ++g_failures;
    }
    return condition;
}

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

core::AppManifest make_manifest(std::string id)
{
    core::AppManifest manifest;
    manifest.id = std::move(id);
    manifest.name = manifest.id;
    manifest.kind = core::AppKind::Native;
    return manifest;
}

lv_obj_t *fake_create(lv_obj_t *parent)
{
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

} // namespace

int main()
{
    if (!require(app_model_host::init_host_services(), "host ServiceManager + Storage/Device init")) {
        std::fprintf(stderr, "app_model_no_aot_test FAILED: host service setup\n");
        return 1;
    }

    ensure_display();

    const std::filesystem::path root =
        std::filesystem::temp_directory_path() / "app_model_no_aot_test";
    std::error_code ec;
    std::filesystem::create_directories(root, ec);

    core::System system;
    if (!require(system.init(make_test_config(root / "native")).has_value(), "system init")) {
        app_model_host::deinit_host_services();
        return 1;
    }
    auto app = system.install_app(std::make_shared<TestApp>(make_manifest("com.test.noaot")));
    if (!require(app.has_value(), "install native app")) {
        system.stop();
        app_model_host::deinit_host_services();
        return 1;
    }

    const auto &registry = system.get_screen_registry();
    core::AppContext context(system, *app);
    const std::string id = "com.test.noaot:page";

    core::NativeAppPage page(context, id, "com.test.noaot", &fake_create);

    require(!page.show(nullptr), "show() reports unavailable without the AOT control plane");
    require(!registry.contains(id), "degraded show() registers no screen (no second path)");
    require(!registry.is_visible(id), "degraded show() leaves nothing visible");
    page.hide();
    require(!registry.contains(id), "degraded hide() is a no-op");
    page.destroy();
    require(!registry.contains(id), "degraded destroy() leaves no orphan");
    require(!page.show(nullptr), "show() after destroy still returns false");

    system.stop();
    app_model_host::deinit_host_services();

    if (g_failures != 0) {
        std::fprintf(stderr, "app_model_no_aot_test FAILED: %d check(s)\n", g_failures);
        return 1;
    }
    std::printf("app_model_no_aot_test PASSED\n");
    return 0;
}
