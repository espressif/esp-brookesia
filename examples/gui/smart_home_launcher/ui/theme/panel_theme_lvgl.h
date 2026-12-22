/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * LVGL-facing half of the theme: resolves a type role to a compiled font and
 * publishes the fonts to the AOT font registry so the generated layout can
 * reference them by id (`style.font`).
 */
#pragma once

#include "lvgl.h"

#include "panel_theme.h"

const lv_font_t *panel_theme_font(panel_theme::TypeRole role);

/* Registers every role under panel_theme::font_id(role). Call once, before
 * the AOT page is created. */
void panel_theme_register_fonts();
