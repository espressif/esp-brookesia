/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "../theme.hpp"
#include "lvgl.h"

namespace esp_brookesia::app::smart_home {

/* A centred modal panel over a semi-transparent dark backdrop owned by the
 * Smart Home page root, so hiding or destroying the page takes the dialog with
 * it. The backdrop is FLOATING and aligned to the page origin: it covers the
 * sidebar without joining the page's row flex. Deliberately no gaussian blur
 * (expensive on MCU): a dark LV_OPA_70 scrim gives the same focus cue.
 * Tapping the backdrop or the close button deletes it. */
struct Modal {
    lv_obj_t *backdrop = nullptr;
    lv_obj_t *panel = nullptr;
    lv_obj_t *content = nullptr;
};

/* Mark the page root that should own modal backdrops. */
void mark_modal_page(lv_obj_t *page);

Modal open_modal_dialog(Theme &theme, lv_obj_t *anchor, const char *title, int width, int height);

/* Delete the open modal, if any. Safe to call again after the page is gone. */
void close_active_modal();

} // namespace esp_brookesia::app::smart_home
