/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

/* The Path implementation now lives in brookesia_lib_utils (shared by
 * system_core, service_storage and service_usb); this header kept as a
 * compatibility shim for existing system_core translation units. */
#include "brookesia/lib_utils/path.hpp"

namespace esp_brookesia::system::core {
using Path = esp_brookesia::lib_utils::Path;
} // namespace esp_brookesia::system::core
