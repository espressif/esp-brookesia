/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <expected>
#include <string>
#include <string_view>
#include <utility>

#include "brookesia/system_core/app/types.hpp"

namespace esp_brookesia::system::super {

/**
 * @brief What `System::on_start()` does with the launcher selected at init.
 */
enum class StartupLauncherAction {
    /** Start the launcher chosen by `core::System::init()` (never restore the Shell). */
    StartSelectedLauncher,
    /** Restore the built-in Shell: no launcher candidate, or the Shell is the launcher. */
    RestoreShell,
};

/**
 * @brief Startup decision for the built-in Shell and the configured launcher.
 */
struct StartupLauncherPlan {
    StartupLauncherAction action = StartupLauncherAction::RestoreShell;
    /** Only meaningful for `StartSelectedLauncher`. */
    core::AppId app_id = core::INVALID_APP_ID;
};

/**
 * @brief Decide what `System::on_start()` starts.
 *
 * The launcher is selected exactly once, in `core::System::init()`, from the
 * single `core::System::Config::launcher_app_id` entry. Start-up must not
 * re-select or "repair" that choice:
 *
 * - an explicit launcher (valid id, not the Shell's id) is started as-is, so the
 *   built-in Shell never overrides it;
 * - `INVALID_APP_ID` (no candidate) restores the built-in Shell;
 * - the Shell being the selected launcher also restores the built-in Shell.
 *
 * An explicit but unknown or non-Launcher id is rejected earlier, by
 * `core::System::init()` fail-fast; it never reaches this decision.
 *
 * Pure function: no state, no app start, no registry access.
 */
inline StartupLauncherPlan plan_startup_launcher(core::AppId selected_launcher, core::AppId shell_app_id)
{
    if (selected_launcher != core::INVALID_APP_ID && selected_launcher != shell_app_id) {
        return StartupLauncherPlan{StartupLauncherAction::StartSelectedLauncher, selected_launcher};
    }
    return StartupLauncherPlan{};
}

/** @brief Stable name for logs and test failure messages. */
inline std::string_view to_string(StartupLauncherAction action)
{
    switch (action) {
    case StartupLauncherAction::StartSelectedLauncher:
        return "StartSelectedLauncher";
    case StartupLauncherAction::RestoreShell:
        return "RestoreShell";
    }
    return "Unknown";
}

/**
 * @brief Apply a startup plan to exactly one effect.
 *
 * Exactly one of the callbacks runs: the selected launcher is started, or the
 * built-in Shell is restored. An explicit launcher therefore cannot also be
 * followed by `restore_shell()`. The selected-launcher result is propagated
 * unchanged, and a failed start does not fall back to the Shell.
 */
template <typename StartSelected, typename RestoreShell>
std::expected<void, std::string> run_startup_launcher(
    const StartupLauncherPlan &plan,
    StartSelected &&start_selected,
    RestoreShell &&restore_shell
)
{
    if (plan.action == StartupLauncherAction::StartSelectedLauncher) {
        return std::forward<StartSelected>(start_selected)(plan.app_id);
    }
    return std::forward<RestoreShell>(restore_shell)();
}

} // namespace esp_brookesia::system::super
