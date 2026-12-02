/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/system_super/macro_configs.h"
#if !BROOKESIA_SYSTEM_SUPER_ENABLE_DEBUG_LOG
#   define BROOKESIA_LOG_DISABLE_DEBUG_TRACE 1
#endif

#include <filesystem>

#include "brookesia/lib_utils/function_guard.hpp"
#include "private/shell_app.hpp"
#include "private/system_constants.hpp"
#include "private/utils.hpp"

namespace esp_brookesia::system::super {
namespace {

std::string make_system_resource_dir(const System &system)
{
    const auto layout = system.get_storage_layout();
    return (std::filesystem::path(layout.internal.root_path) / "system" / "super").lexically_normal().generic_string();
}

core::ScreenLayer to_screen_layer(core::GuiAppLayer layer)
{
    switch (layer) {
    case core::GuiAppLayer::SystemBottom:
        return core::ScreenLayer::SystemBottom;
    case core::GuiAppLayer::AppTop:
    case core::GuiAppLayer::SystemTop:
        return core::ScreenLayer::AppTop;
    case core::GuiAppLayer::AppDefault:
    default:
        return core::ScreenLayer::AppDefault;
    }
}

} // namespace

ShellApp::ShellApp(System &owner)
    : owner_(owner)
{}

core::AppManifest ShellApp::get_manifest() const
{
    return {
        .id = SUPER_SHELL_APP_ID,
        .name = "Shell",
        .localized_names = {
            {"en", "Shell"},
            {"zh_CN", "桌面"},
        },
        .version = "0.1.0",
        .kind = core::AppKind::Native,
        .visible = false,
        .icon_id = "super",
        .supported_systems = {},
        .icon_path = "",
        .runtime_type = runtime::BackendType::Unknown,
        .app_path = "",
        .entry = "",
        .resource_dir = make_system_resource_dir(owner_),
        .arguments = {},
        /* The built-in Shell is the default launcher candidate. Keeping it
         * role=Launcher lets startup selection resolve to the shell id (instead
         * of INVALID) and lets an explicit `launcher_app_id == shell id`
         * restore the shell without adding a second configuration entry. */
        .role = core::AppRole::Launcher,
    };
}

core::AppGuiDescriptor ShellApp::get_gui_descriptor() const
{
    return {
        .root_kind = core::GuiRootKind::File,
        .root = SUPER_SHELL_ROOT_JSON,
        .resources = {},
        .screen_flows = {
            core::GuiScreenFlowEntry{
                .screen_flow = SUPER_BACKGROUND_FLOW_ID,
                .layer = core::GuiAppLayer::SystemBottom,
            },
            core::GuiScreenFlowEntry{
                .screen_flow = SUPER_SHELL_PAGES_FLOW_ID,
                .layer = core::GuiAppLayer::AppDefault,
            },
            core::GuiScreenFlowEntry{
                .screen_flow = SUPER_OVERLAY_FLOW_ID,
                .layer = core::GuiAppLayer::AppTop,
                .mount_mode = gui::MountStackMode::Stack,
                .z_order = BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER + 1,
            },
            core::GuiScreenFlowEntry{
                .screen_flow = SUPER_KEYBOARD_FLOW_ID,
                .layer = core::GuiAppLayer::AppTop,
                .mount_mode = gui::MountStackMode::Stack,
                .z_order = BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER + 2,
            },
            core::GuiScreenFlowEntry{
                .screen_flow = SUPER_MESSAGE_DIALOG_FLOW_ID,
                .layer = core::GuiAppLayer::AppTop,
                .mount_mode = gui::MountStackMode::Stack,
                .z_order = BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER + 3,
            },
        },
    };
}

std::expected<void, std::string> ShellApp::start_shared_modals()
{
    if (context_ != nullptr || shared_modal_document_id_.has_value()) {
        return {};
    }

    auto &gui_access = owner_.system_gui();
    auto doc_result = gui_access.load_file(make_system_resource_dir(owner_), SUPER_SHELL_ROOT_JSON);
    if (!doc_result) {
        return std::unexpected("Failed to load shared modal document: " + doc_result.error());
    }
    const gui::DocumentId doc_id = *doc_result;
    lib_utils::FunctionGuard unload_guard([&gui_access, doc_id]() {
        (void)gui_access.unload(doc_id);
    });

    gui::MountTarget keyboard_target{
        .display_id = {},
        .layer = gui::GuiLayer::Top,
        .mount_mode = gui::MountStackMode::Stack,
        .z_order = BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER + 2,
    };
    auto keyboard_result = gui_access.start_screen_flow(doc_id, SUPER_KEYBOARD_FLOW_ID, keyboard_target);
    if (!keyboard_result) {
        return std::unexpected("Failed to start shared keyboard flow: " + keyboard_result.error());
    }

    gui::MountTarget dialog_target{
        .display_id = {},
        .layer = gui::GuiLayer::Top,
        .mount_mode = gui::MountStackMode::Stack,
        .z_order = BROOKESIA_SYSTEM_CORE_RUNTIME_APP_MAX_Z_ORDER + 3,
    };
    auto dialog_result = gui_access.start_screen_flow(doc_id, SUPER_MESSAGE_DIALOG_FLOW_ID, dialog_target);
    if (!dialog_result) {
        return std::unexpected("Failed to start shared message dialog flow: " + dialog_result.error());
    }

    unload_guard.release();
    stopping_shared_modals_ = false;
    shared_modal_document_id_ = doc_id;
    foreground_is_shell_ = false;
    return {};
}

void ShellApp::stop_shared_modals()
{
    auto teardown = [this]() {
        if (stopping_shared_modals_ || !shared_modal_document_id_.has_value()) {
            return;
        }
        stopping_shared_modals_ = true;
        lib_utils::FunctionGuard restore_stopping([this]() {
            stopping_shared_modals_ = false;
        });
        auto canceled = owner_.cancel_all_modal_requests();
        if (!canceled) {
            BROOKESIA_LOGW("Failed to settle shared modal requests before unload: %1%", canceled.error());
        }
        unmount_keyboard();
        unmount_message_dialog();
        if (shared_modal_document_id_.has_value()) {
            const auto doc_id = *shared_modal_document_id_;
            shared_modal_document_id_.reset();
            (void)owner_.system_gui().unload(doc_id);
        }
        message_dialog_needs_reset_ = false;
    };
    auto synced = owner_.run_system_app_task_sync(std::move(teardown));
    if (!synced) {
        BROOKESIA_LOGW("Failed to synchronize shared modal teardown: %1%", synced.error());
    }
}

bool ShellApp::has_modal_gui() const
{
    return context_ != nullptr || shared_modal_document_id_.has_value();
}

std::expected<void, std::string> ShellApp::modal_trigger_screen_flow(
    std::string_view screen_flow,
    std::string_view action
)
{
    if (context_ != nullptr) {
        return context_->gui().trigger_screen_flow(screen_flow, action);
    }
    if (shared_modal_document_id_.has_value()) {
        return owner_.system_gui().trigger_screen_flow(*shared_modal_document_id_, screen_flow, action);
    }
    return std::unexpected("Shell modal host is not running");
}

std::expected<void, std::string> ShellApp::modal_set_binding_values(
    const std::vector<gui::BindingValueUpdate> &updates
)
{
    if (context_ != nullptr) {
        return context_->gui().set_binding_values(updates);
    }
    if (shared_modal_document_id_.has_value()) {
        return owner_.system_gui().set_binding_values(*shared_modal_document_id_, updates);
    }
    return std::unexpected("Shell modal host is not running");
}

gui::ScopedConnection ShellApp::modal_subscribe_action(
    std::string_view action,
    gui::Runtime::ActionHandler handler
)
{
    if (context_ != nullptr) {
        return context_->gui().subscribe_action(action, std::move(handler));
    }
    if (shared_modal_document_id_.has_value()) {
        return owner_.system_gui().subscribe_action(*shared_modal_document_id_, action, std::move(handler));
    }
    return {};
}

std::optional<gui::ViewFrame> ShellApp::modal_get_view_frame(std::string_view absolute_path) const
{
    if (context_ != nullptr) {
        return context_->gui().get_view_frame(absolute_path);
    }
    if (shared_modal_document_id_.has_value()) {
        return owner_.system_gui().get_view_frame(*shared_modal_document_id_, absolute_path);
    }
    return std::nullopt;
}

std::expected<gui::RuntimeAnimationStartResult, std::string> ShellApp::modal_start_view_animation_with_result(
    std::string_view absolute_path,
    const gui::Animation &animation,
    gui::Runtime::AnimationCompletedHandler completed_handler
)
{
    if (context_ != nullptr) {
        return context_->gui().start_view_animation_with_result(
                   absolute_path, animation, std::move(completed_handler)
               );
    }
    if (shared_modal_document_id_.has_value()) {
        return owner_.system_gui().start_view_animation_with_result(
                   *shared_modal_document_id_, absolute_path, animation, std::move(completed_handler)
               );
    }
    return std::unexpected("Shell modal host is not running");
}

void ShellApp::modal_stop_animation(gui::SubscriptionId subscription_id)
{
    if (subscription_id == 0) {
        return;
    }
    if (context_ != nullptr) {
        context_->gui().stop_animation(subscription_id);
        return;
    }
    if (shared_modal_document_id_.has_value()) {
        (void)owner_.system_gui().stop_animation(subscription_id);
    }
}

std::expected<void, std::string> ShellApp::on_start(core::AppContext &context)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    stop_shared_modals();
    context_ = &context;
    (void)ensure_display_operation();

    auto result = load_fonts(context);
    if (!result) {
        context_ = nullptr;
        return result;
    }

    owner_.begin_shell_gui_preferences_restore();
    {
        lib_utils::FunctionGuard preferences_restore_guard([this]() {
            owner_.mark_shell_gui_preferences_restored();
        });

        result = apply_language_preference(context);
        if (!result) {
            context_ = nullptr;
            return result;
        }

        result = load_themes(context);
        if (!result) {
            context_ = nullptr;
            return result;
        }
    }

    result = mount_overlay(context);
    if (!result) {
        context_ = nullptr;
        return result;
    }

    result = populate_launcher(context);
    if (!result) {
        unmount_overlay();
        context_ = nullptr;
        return result;
    }
    result = set_foreground_app(std::nullopt);
    if (!result) {
        unmount_overlay();
        context_ = nullptr;
        return result;
    }

    auto &screen_registry = context_->gui().screen_registry();
    core::ScreenDescriptor shell_screen;
    shell_screen.id = SUPER_SHELL_PAGES_FLOW_ID;
    shell_screen.path = "/" + std::string(SUPER_SHELL_PAGES_FLOW_ID);
    shell_screen.owner = SUPER_SHELL_APP_ID;
    shell_screen.layer = esp_brookesia::lib_utils::ScreenLayer::AppDefault;
    shell_screen.source = core::ScreenSource::Json;
    shell_screen.show = [this]() {
        if (context_ == nullptr) {
            return;
        }
        if (context_->gui().get_screen_flow_state(SUPER_SHELL_PAGES_FLOW_ID).has_value()) {
            (void)context_->gui().set_screen_flow_visible(SUPER_SHELL_PAGES_FLOW_ID, true);
        } else {
            (void)show_page(ShellPage::Home);
        }
    };
    shell_screen.hide = [this]() {
        if (context_ != nullptr) {
            (void)context_->gui().set_screen_flow_visible(SUPER_SHELL_PAGES_FLOW_ID, false);
        }
    };
    shell_screen.destroy = [this]() {
        if (context_ != nullptr) {
            (void)context_->gui().stop_screen_flow(SUPER_SHELL_PAGES_FLOW_ID);
        }
    };
    shell_screen.prewarm = [this]() {
        if (context_ == nullptr) {
            return;
        }
        (void)show_page(ShellPage::Home);
        (void)context_->gui().set_screen_flow_visible(SUPER_SHELL_PAGES_FLOW_ID, false);
    };
    screen_registry.register_screen(std::move(shell_screen));
    screen_registry.bind_action("shell", SUPER_SHELL_PAGES_FLOW_ID);
    (void)screen_registry.show(SUPER_SHELL_PAGES_FLOW_ID);

    for (const auto &flow_entry : get_gui_descriptor().screen_flows) {
        if (flow_entry.screen_flow == SUPER_SHELL_PAGES_FLOW_ID) {
            continue;
        }
        core::ScreenDescriptor system_screen;
        system_screen.id = std::string(core::SYSTEM_SCREEN_OWNER) + ":" + flow_entry.screen_flow;
        system_screen.path = "/" + flow_entry.screen_flow;
        system_screen.owner = std::string(core::SYSTEM_SCREEN_OWNER);
        system_screen.layer = to_screen_layer(flow_entry.layer);
        system_screen.z_order = flow_entry.z_order;
        system_screen.source = core::ScreenSource::Json;
        const auto flow = flow_entry.screen_flow;
        system_screen.show = [this, flow]() {
            if (context_ != nullptr) {
                (void)context_->gui().set_screen_flow_visible(flow, true);
            }
        };
        system_screen.hide = [this, flow]() {
            if (context_ != nullptr) {
                (void)context_->gui().set_screen_flow_visible(flow, false);
            }
        };
        system_screen.destroy = [this, flow]() {
            if (context_ != nullptr) {
                (void)context_->gui().stop_screen_flow(flow);
            }
        };
        system_screen.prewarm = []() {};
        system_screen.prewarm_on_start = false;
        screen_registry.register_screen(std::move(system_screen));
    }

    start_expansion_notifications();
    return {};
}

std::expected<void, std::string> ShellApp::on_stop(core::AppContext &context)
{
    (void)context;
    if (context_ != nullptr) {
        auto &screen_registry = context_->gui().screen_registry();
        screen_registry.unregister_screen(SUPER_SHELL_PAGES_FLOW_ID);
        for (const auto &flow_entry : get_gui_descriptor().screen_flows) {
            if (flow_entry.screen_flow == SUPER_SHELL_PAGES_FLOW_ID) {
                continue;
            }
            screen_registry.unregister_screen(
                std::string(core::SYSTEM_SCREEN_OWNER) + ":" + flow_entry.screen_flow
            );
        }
    }
    stop_expansion_notifications();
    disconnect_launcher_actions();
    launcher_instance_to_app_.clear();
    launcher_populated_ = false;
    cancel_pending_launch();
    unmount_message_dialog();
    unmount_keyboard();
    unmount_overlay();
    applied_i18n_locale_.clear();
    release_display_operation();
    context_ = nullptr;
    return {};
}

std::expected<void, std::string> ShellApp::on_timer(
    core::AppContext &context,
    core::TimerId timer_id,
    std::string_view name
)
{
    (void)context;
    if (name == SUPER_EXPANSION_NOTIFICATION_TIMER_NAME && timer_id == expansion_notification_timer_id_) {
        process_expansion_notifications();
        return {};
    }
    if (name == SUPER_MESSAGE_DIALOG_TIMEOUT_TIMER_NAME && timer_id == message_dialog_auto_close_timer_id_) {
        message_dialog_auto_close_timer_id_ = core::INVALID_TIMER_ID;
        finish_message_dialog(-1, core::MessageDialogCloseReason::Timeout);
        return {};
    }
    if (name == SUPER_GESTURE_EXIT_HOLD_TIMER_NAME && timer_id == gesture_exit_hold_timer_id_) {
        gesture_exit_hold_timer_id_ = core::INVALID_TIMER_ID;
        trigger_gesture_exit();
        return {};
    }
    if (name == SUPER_STATUS_PEEK_AUTO_HIDE_TIMER_NAME && timer_id == status_peek_auto_hide_timer_id_) {
        status_peek_auto_hide_timer_id_ = core::INVALID_TIMER_ID;
        if (status_peek_visible_) {
            reset_status_peek_session(true, false, "auto hide timer");
        }
        return {};
    }
    if (name == SUPER_STATUS_CLOCK_TIMER_NAME && timer_id == status_clock_timer_id_) {
        status_clock_timer_id_ = core::INVALID_TIMER_ID;
        refresh_status_clock();
        schedule_status_clock_timer();
        return {};
    }
    if (name == SUPER_STATUS_EVENT_TIMER_NAME && timer_id == status_event_timer_id_) {
        process_status_events();
        return {};
    }
    if (name != SUPER_APP_LAUNCH_HOLD_TIMER_NAME || timer_id != launch_hold_timer_id_) {
        return {};
    }

    const auto app_id = pending_launch_app_id_;
    pending_launch_app_id_.reset();
    launch_hold_timer_id_ = core::INVALID_TIMER_ID;
    if (!app_id.has_value()) {
        finish_launch_overlay();
        return {};
    }

    start_app_after_launch(*app_id);
    return {};
}

std::expected<void, std::string> ShellApp::show_page(ShellPage page)
{
    if (context_ == nullptr) {
        return std::unexpected("Shell app is not running");
    }

    auto result = context_->gui().trigger_screen_flow(SUPER_SHELL_PAGES_FLOW_ID, to_screen_flow_action(page));
    if (!result) {
        return result;
    }
    return {};
}

} // namespace esp_brookesia::system::super
