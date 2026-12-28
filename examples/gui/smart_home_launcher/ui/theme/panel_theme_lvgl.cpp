/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel_theme_lvgl.h"

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "fonts/panel_fonts.h"

const lv_font_t *panel_theme_font(panel_theme::TypeRole role)
{
    switch (role) {
    case panel_theme::TypeRole::Display:
        return &panel_font_display;
    case panel_theme::TypeRole::Title:
        return &panel_font_title;
    case panel_theme::TypeRole::Body:
        return &panel_font_body;
    case panel_theme::TypeRole::Label:
        return &panel_font_label;
    case panel_theme::TypeRole::Caption:
        return &panel_font_caption;
    case panel_theme::TypeRole::IconSmall:
        return &panel_font_icon20;
    case panel_theme::TypeRole::IconLarge:
        return &panel_font_icon28;
    }
    return &panel_font_body;
}

namespace {

/* AOT layout text carries a size but no font id: map the size onto the type
 * scale instead of the built-in Montserrat ladder. */
const lv_font_t *resolve_size(int32_t size)
{
    return panel_theme_font(panel_theme::role_for_size(size));
}

} // namespace

void panel_theme_register_fonts()
{
    const panel_theme::TypeRole roles[] = {
        panel_theme::TypeRole::Display,   panel_theme::TypeRole::Title,
        panel_theme::TypeRole::Body,      panel_theme::TypeRole::Label,
        panel_theme::TypeRole::Caption,   panel_theme::TypeRole::IconSmall,
        panel_theme::TypeRole::IconLarge,
    };
    for (panel_theme::TypeRole role : roles) {
        jsonui_font_register(panel_theme::font_id(role), panel_theme_font(role));
    }
    jsonui_font_set_default_resolver(resolve_size);
}
