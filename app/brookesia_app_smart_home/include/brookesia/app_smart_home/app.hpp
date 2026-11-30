/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <memory>

#include "brookesia/system_core.hpp"

namespace esp_brookesia::app::smart_home {

/* LVGL user_data tags so a board test can tell the header title and the card
 * grid apart from sidebar and category controls that reuse the same strings. */
inline constexpr uintptr_t kSmartHomeGridTag = 0x53484731u;
inline constexpr uintptr_t kSmartHomeTitleTag = 0x53485431u;

/**
 * Hybrid LVGL smart-home dashboard app. A JSON layout (parsed once at
 * start) drives the macro page frame and device list,
 * while native C++ cards (CardFactory + BaseCard) drive high-frequency refresh
 * and interactive modals through an EntityStateStore / AsyncBridge layer.
 * Installed through the same system_core app provider registry as other apps.
 */
class SmartHomeAppProvider final : public system::core::IAppProvider {
public:
    system::core::AppManifest get_manifest() const override;
    std::shared_ptr<system::core::IApp> create_app() override;
};

} // namespace esp_brookesia::app::smart_home
