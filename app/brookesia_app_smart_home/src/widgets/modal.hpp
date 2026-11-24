/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "../theme.hpp"
#include "lvgl.h"

namespace esp_brookesia::app::smart_home {

/* A centred modal panel over a semi-transparent dark backdrop on lv_layer_top.
 * Deliberately no gaussian blur (expensive on MCU): a dark LV_OPA_70 scrim gives
 * the same focus cue. Tapping the backdrop or the close button deletes it. */
struct Modal {
    lv_obj_t *backdrop = nullptr;
    lv_obj_t *panel = nullptr;
    lv_obj_t *content = nullptr;
};

Modal open_modal_dialog(Theme &theme, const char *title, int width, int height);

} // namespace esp_brookesia::app::smart_home
