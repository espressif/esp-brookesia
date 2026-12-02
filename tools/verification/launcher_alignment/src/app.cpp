/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Migrated from editor-toolchain 30577d38 and adapted to the frozen T1
 * interfaces (INTERFACE_FREEZE.md): role=Launcher, thin ILauncherUi adapter +
 * LauncherProvider for event routing, NativeAppPage for the native home page.
 * No runtime hot-swap / 100ms rollback / double-launcher state is added.
 */
#include "brookesia/app_mode_b_launcher/app.hpp"

#include <memory>
#include <optional>
#include <utility>

#include "brookesia/gui_lvgl.hpp"
#include "brookesia/system_core/app/launcher_provider.hpp"
#include "brookesia/system_core/app/page_helper.hpp"
#include "private/utils.hpp"

namespace esp_brookesia::app::mode_b_launcher {
namespace {

constexpr const char *kScreenId = "mode_b_launcher:home";
constexpr const char *kOwner = "mode_b_launcher";
constexpr const char *kDispatchTimer = "mode_b_dispatch";
constexpr const char *kTargetApp = "brookesia.general.settings";

class ModeBLauncherUi;

/* The NativeAppPage create callback is a plain function pointer (it cannot
 * capture), so the tile click reaches the live adapter through this pointer.
 * It is set before the page is shown and cleared on destroy, so it is only ever
 * read while the page is visible. There is a single launcher instance. */
ModeBLauncherUi *g_active_ui = nullptr;

lv_obj_t *mode_b_launcher_create(lv_obj_t *parent);

void launch_tile_clicked(lv_event_t *);

/* Thin ILauncherUi adapter: owns the native home page (NativeAppPage) and turns
 * LVGL tile clicks into LauncherUiEvents delivered to the LauncherProvider's
 * registered handler. The handler is invoked off the LVGL thread (see on_click /
 * dispatch_pending) so SystemApi::start_app does not block the SystemGui strand. */
class ModeBLauncherUi final : public system::core::ILauncherUi {
public:
    explicit ModeBLauncherUi(system::core::AppContext &context)
        : context_(&context),
          page_(context, kScreenId, kOwner, mode_b_launcher_create)
    {}

    bool create(lv_obj_t *parent) override
    {
        g_active_ui = this;
        created_ = page_.show(parent);
        if (!created_) {
            BROOKESIA_LOGW("Mode B launcher home page create failed");
        }
        return created_;
    }

    void destroy() override
    {
        page_.destroy();
        handler_ = nullptr;
        pending_.reset();
        target_id_.reset();
        count_label_ = nullptr;
        context_ = nullptr;
        created_ = false;
        if (g_active_ui == this) {
            g_active_ui = nullptr;
        }
    }

    void set_apps(const std::vector<system::core::AppInfo> &apps) override
    {
        target_id_.reset();
        for (const auto &app : apps) {
            if (app.manifest.id == kTargetApp) {
                target_id_ = app.app_id;
                break;
            }
        }
        if (count_label_ != nullptr) {
            lv_label_set_text_fmt(count_label_, "%u apps installed",
                                  static_cast<unsigned>(apps.size()));
        }
    }

    void set_event_handler(EventHandler handler) override
    {
        handler_ = std::move(handler);
    }

    /* LVGL-thread click: record the event and defer dispatch through a minimal
     * app-task timer. The delay must be positive (the timer runtime rejects 0),
     * so use 1ms rather than a true zero-delay timer. */
    void on_click()
    {
        if (context_ == nullptr) {
            return;
        }
        if (!target_id_.has_value()) {
            BROOKESIA_LOGW("Mode B launcher target app not installed: %1%", kTargetApp);
            return;
        }
        pending_ = system::core::LauncherUiEvent{
            .action = "open_app",
            .app_id = target_id_,
        };
        auto result = context_->timer().start_delayed(kDispatchTimer, 1);
        if (!result) {
            BROOKESIA_LOGW("Mode B launcher start_delayed failed: %1%", result.error());
            pending_.reset();
        }
    }

    /* Runs on the app task group (on_timer), where start_app is safe. */
    void dispatch_pending()
    {
        if (handler_ && pending_.has_value()) {
            handler_(*pending_);
        }
        pending_.reset();
    }

    void show_page()
    {
        gui::lvgl::lock_thread();
        (void)page_.show(lv_scr_act());
        gui::lvgl::unlock_thread();
    }

    void hide_page()
    {
        gui::lvgl::lock_thread();
        page_.hide();
        gui::lvgl::unlock_thread();
    }

    bool created() const
    {
        return created_;
    }

private:
    friend lv_obj_t *mode_b_launcher_create(lv_obj_t *);

    system::core::AppContext *context_ = nullptr;   // non-owning
    system::core::NativeAppPage page_;
    EventHandler handler_;
    std::optional<system::core::LauncherUiEvent> pending_;
    std::optional<system::core::AppId> target_id_;
    lv_obj_t *count_label_ = nullptr;
    bool created_ = false;
};

void launch_tile_clicked(lv_event_t *)
{
    if (g_active_ui != nullptr) {
        g_active_ui->on_click();
    }
}

lv_obj_t *mode_b_launcher_create(lv_obj_t *parent)
{
    lv_obj_t *page = lv_obj_create(parent);
    lv_obj_set_size(page, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(page, lv_color_hex(0x0F172A), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(page, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(page, 0, LV_PART_MAIN);
    lv_obj_set_style_radius(page, 0, LV_PART_MAIN);
    lv_obj_set_flex_flow(page, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(page, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_gap(page, 18, LV_PART_MAIN);

    lv_obj_t *title = lv_label_create(page);
    lv_label_set_text(title, "Mode B Launcher");
    lv_obj_set_style_text_color(title, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_text_font(title, lv_font_get_default(), LV_PART_MAIN);

    lv_obj_t *subtitle = lv_label_create(page);
    lv_label_set_text(subtitle, "Native IApp / launch a child app");
    lv_obj_set_style_text_color(subtitle, lv_color_hex(0x94A3B8), LV_PART_MAIN);
    lv_obj_set_style_text_font(subtitle, lv_font_get_default(), LV_PART_MAIN);

    lv_obj_t *button = lv_button_create(page);
    lv_obj_set_size(button, 360, 88);
    lv_obj_set_style_bg_color(button, lv_color_hex(0x2563EB), LV_PART_MAIN);
    lv_obj_set_style_radius(button, 20, LV_PART_MAIN);
    lv_obj_add_event_cb(button, launch_tile_clicked, LV_EVENT_CLICKED, nullptr);

    lv_obj_t *button_label = lv_label_create(button);
    lv_label_set_text(button_label, "Open Settings");
    lv_obj_set_style_text_font(button_label, lv_font_get_default(), LV_PART_MAIN);
    lv_obj_center(button_label);

    lv_obj_t *count = lv_label_create(page);
    lv_label_set_text(count, "0 apps installed");
    lv_obj_set_style_text_color(count, lv_color_hex(0x64748B), LV_PART_MAIN);
    lv_obj_set_style_text_font(count, lv_font_get_default(), LV_PART_MAIN);
    if (g_active_ui != nullptr) {
        g_active_ui->count_label_ = count;
    }

    return page;
}

class ModeBLauncherApp final : public system::core::IApp {
public:
    system::core::AppManifest get_manifest() const override
    {
        system::core::AppManifest manifest;
        manifest.id = kOwner;
        manifest.name = "Mode B Launcher";
        manifest.version = "1.0.0";
        /* Reference launcher: not a tile in the mode-A shell, started by id. */
        manifest.visible = false;
        manifest.role = system::core::AppRole::Launcher;
        return manifest;
    }

    /* Descriptor None: the native home page is mounted through NativeAppPage
     * (explicit owner + ScreenRegistry), not a JSON runtime root. */
    system::core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

    std::expected<void, std::string> on_start(system::core::AppContext &context) override
    {
        gui::lvgl::lock_thread();
        ui_ = std::make_unique<ModeBLauncherUi>(context);
        provider_.register_ui(*ui_);
        const bool started = provider_.start(context, lv_scr_act());
        const bool created = ui_->created();
        gui::lvgl::unlock_thread();
        if (!started || !created) {
            ui_.reset();
            return std::unexpected("failed to show launcher home");
        }
        BROOKESIA_LOGI("Mode B launcher home shown");
        return {};
    }

    std::expected<void, std::string> on_pause(system::core::AppContext &) override
    {
        if (ui_) {
            ui_->hide_page();
        }
        return {};
    }

    std::expected<void, std::string> on_resume(system::core::AppContext &context) override
    {
        if (ui_) {
            ui_->show_page();
        }
        provider_.resume(context);   // refresh list_apps
        return {};
    }

    std::expected<void, std::string> on_stop(system::core::AppContext &context) override
    {
        gui::lvgl::lock_thread();
        provider_.stop(context);     // destroys UI, clears handler + refs
        gui::lvgl::unlock_thread();
        ui_.reset();
        return {};
    }

    std::expected<void, std::string> on_timer(
        system::core::AppContext &,
        system::core::TimerId,
        std::string_view name
    ) override
    {
        if (name == kDispatchTimer && ui_) {
            ui_->dispatch_pending();   // -> LauncherProvider::on_event -> start_app
        }
        return {};
    }

private:
    system::core::LauncherProvider provider_;
    std::unique_ptr<ModeBLauncherUi> ui_;
};

} // namespace

system::core::AppManifest ModeBLauncherAppProvider::get_manifest() const
{
    return ModeBLauncherApp{}.get_manifest();
}

std::shared_ptr<system::core::IApp> ModeBLauncherAppProvider::create_app()
{
    return std::make_shared<ModeBLauncherApp>();
}

} // namespace esp_brookesia::app::mode_b_launcher
