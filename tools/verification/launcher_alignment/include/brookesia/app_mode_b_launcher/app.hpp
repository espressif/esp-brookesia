/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <memory>

#include "brookesia/system_core.hpp"

namespace esp_brookesia::app::mode_b_launcher {

/**
 * Mode B independent launcher reference (MARS-4 / AL-04, migrated from
 * editor-toolchain 30577d38 and adapted to the frozen T1 interfaces).
 *
 * A hand-written native LVGL IApp with `role = AppRole::Launcher`. It mounts its
 * own home page through the thin `NativeAppPage` helper (descriptor=None +
 * explicit owner + ScreenRegistry) and routes tile clicks through a thin
 * `ILauncherUi` adapter + `LauncherProvider` to `SystemApi::start_app`. It does
 * not depend on the mode-A runtime shell, and adds no hot-swap / rollback /
 * double-launcher state.
 */
class ModeBLauncherAppProvider final : public system::core::IAppProvider {
public:
    system::core::AppManifest get_manifest() const override;
    std::shared_ptr<system::core::IApp> create_app() override;
};

} // namespace esp_brookesia::app::mode_b_launcher
