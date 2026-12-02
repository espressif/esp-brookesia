/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <atomic>
#include <cstdint>

#include "private/app_store_unit.hpp"

namespace {

std::atomic<std::uint32_t> manual_refresh_count_value {0};

} // namespace

namespace esp_brookesia::app::app_store {

using namespace detail;

std::uint32_t AppStoreApp::manual_refresh_count()
{
    return manual_refresh_count_value.load(std::memory_order_acquire);
}

static void note_manual_refresh()
{
    manual_refresh_count_value.fetch_add(1, std::memory_order_release);
}

#include "app/lifecycle.ipp"
#include "app/view_mode.ipp"
#include "app/provider.ipp"

} // namespace esp_brookesia::app::app_store
