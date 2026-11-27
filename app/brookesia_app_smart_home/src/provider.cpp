/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/app_smart_home/app.hpp"

using esp_brookesia::app::smart_home::SmartHomeAppProvider;

BROOKESIA_SYSTEM_CORE_APP_PROVIDER_REGISTER_WITH_SYMBOL(
    SmartHomeAppProvider,
    "smart_home",
    smart_home_provider_symbol
);
