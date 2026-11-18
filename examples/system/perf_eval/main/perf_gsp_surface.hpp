/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <expected>
#include <string>

#include "esp_gsp.h"

namespace brookesia::perf_eval {

// Own-session surface for the GSP carrier (the bake-off carrier design): the drivers
// drive the bench app's GSP session through AppHost::current()->handle(), the
// GspSettingsSurface precedent. Every call is a thin esp_gsp wrapper that
// resolves the handle on demand and returns the call's error as a string, so
// the drivers keep their failure logging in one place.
class PerfEvalGspSurface {
public:
    // AppHost::current()->handle(), or an error when the bench app's session
    // is not running.
    std::expected<void, std::string> require_handle();

    // esp_gsp_goto_scene with ESP_GSP_NO_TRANSITION (the exam forbids
    // animations on both backends).
    std::expected<void, std::string> show_scene(uint16_t scene);

    // Key is the generated *_OBJ_KEY_* component key (gsp_component_key_t).
    std::expected<void, std::string> set_text(gsp_component_key_t key, const char *text);
    std::expected<void, std::string> set_value(gsp_component_key_t key, int32_t value);

    // Exam-contract fixture: swipe is disabled once per session so scene
    // navigation only happens through the drivers.
    void disable_swipe();
};

} // namespace brookesia::perf_eval
