/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "private/runtime_impl.hpp"

namespace studio {
void capture_binding_warning(const char *format, std::initializer_list<esp_brookesia::lib_utils::FormatArg> args);
}

// The SDK's synchronous binding setter reports failures through these warnings.
// This header is included only when building its binding implementation for Studio.
#undef BROOKESIA_LOGW
#if BROOKESIA_UTILS_LOG_LEVEL <= BROOKESIA_UTILS_LOG_LEVEL_WARNING
#define STUDIO_LOG_BINDING_WARNING(format, ...) \
    BROOKESIA_LOGW_IMPL(esp_brookesia::lib_utils::TAG, format __VA_OPT__(,) __VA_ARGS__)
#else
#define STUDIO_LOG_BINDING_WARNING(format, ...) ((void)0)
#endif

namespace studio {
template <typename... Args>
void record_binding_warning(const char *format, const Args &... args)
{
    capture_binding_warning(format, {esp_brookesia::lib_utils::make_format_arg(args)...});
}
}

#define BROOKESIA_LOGW(format, ...) do { \
    studio::record_binding_warning(format __VA_OPT__(,) __VA_ARGS__); \
    STUDIO_LOG_BINDING_WARNING(format __VA_OPT__(,) __VA_ARGS__); \
} while (false)
