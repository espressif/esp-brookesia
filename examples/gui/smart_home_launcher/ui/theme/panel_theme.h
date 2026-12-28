/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Design tokens for the Smart Home Launcher ("instrument wall").
 *
 * Pure C++17: no LVGL, no device headers, so the token table can be unit
 * tested on the host. LVGL-facing accessors (font handles) live in
 * panel_theme_lvgl.h.
 */
#pragma once

#include <cstdint>

/* FontAwesome free-solid glyphs beyond LVGL's LV_SYMBOL_* set, collected by
 * tools/gen_panel_fonts.py (PANEL_FA_* table there must stay in sync). */
#define PANEL_FA_THERMOMETER_HALF "\xEF\x8B\x8B" /* U+F2CB */
#define PANEL_FA_SNOWFLAKE "\xEF\x8B\x9C"        /* U+F2DC */
#define PANEL_FA_DROPLET "\xEF\x81\x83"          /* U+F043 */
#define PANEL_FA_SUN "\xEF\x86\x85"              /* U+F185 */
#define PANEL_FA_SMOG "\xEF\x9D\x9F"             /* U+F75F */
#define PANEL_FA_CLOUD "\xEF\x83\x82"            /* U+F0C2 */
#define PANEL_FA_LIGHTBULB "\xEF\x83\xAB"        /* U+F0EB */
#define PANEL_FA_USER "\xEF\x80\x87"             /* U+F007 */
#define PANEL_FA_BED "\xEF\x88\xB6"              /* U+F236 */
#define PANEL_FA_CUBE "\xEF\x86\xB2"            /* U+F1B2 */
#define PANEL_FA_BATTERY_HALF "\xEF\x89\x82"     /* U+F242 */
#define PANEL_FA_BATTERY_QUARTER "\xEF\x89\x83"  /* U+F243 */
#define PANEL_FA_BATTERY_EMPTY "\xEF\x89\x81"    /* U+F241 */
#define PANEL_FA_LOCK "\xEF\x80\xA3"            /* U+F023 */
#define PANEL_FA_MOON "\xEF\x86\x86"            /* U+F186 */

namespace panel_theme {

/* Entity domain: drives the accent colour and the "state field" tint. */
enum class Domain : uint8_t {
    Light,
    Climate,
    Sensor,
    Cover,
    Fan,
    Media,
    Security,
    Scene,
    Energy,
    Toggle,
    Battery,
    Person,
    Neutral,
};

/* Type scale roles. Sizes are in px at 1024x600. */
enum class TypeRole : uint8_t {
    Display,
    Title,
    Body,
    Label,
    Caption,
    IconSmall,
    IconLarge,
};

/* ---------------------------------------------------------------- colour -- */

/* iOS light-mode theme tokens (lovelace-ios-themes): systemGray5 canvas,
 * white cards, Apple system accents, monochrome ink hierarchy. */
constexpr uint32_t kCanvas = 0xE5E5EA;  /* page background (systemGray5) */
constexpr uint32_t kSurface = 0xFFFFFF; /* card surface */
constexpr uint32_t kSunken = 0xE5E5EA;  /* inset areas: chart beds, chip-off */
constexpr uint32_t kHairline = 0xD1D1D6; /* separators / switch tracks */
constexpr uint32_t kInk = 0x1C1C1E;     /* primary label */
constexpr uint32_t kInk2 = 0x636366;    /* secondary label */
constexpr uint32_t kInk3 = 0x8E8E93;    /* tertiary label (systemGray) */
constexpr uint32_t kSwitchOn = 0x34C759; /* iOS systemGreen switch track */

/* ---------------------------------------------------------------- layout -- */

constexpr int kSpace1 = 4;
constexpr int kSpace2 = 8;
constexpr int kSpace3 = 12;
constexpr int kSpace4 = 16;
constexpr int kSpace5 = 20;
constexpr int kSpace6 = 24;
constexpr int kSpace7 = 32;

constexpr int kRadiusCard = 20;
constexpr int kRadiusControl = 12;
constexpr int kRadiusChip = 12;
constexpr int kRadiusPill = 999;

/* ------------------------------------------------------------------ api --- */

/* Deep accent for icons, rails and indicators. Text never uses it. */
uint32_t accent(Domain domain);

/* State field: 12% accent over white when on, plain surface when off. */
uint32_t tint(Domain domain, bool on);

/* Maps an entity id ("light.living_main") to its domain. */
Domain domain_for(const char *entity_id);

/* WCAG 2.x relative-luminance contrast ratio between two 0xRRGGBB colours. */
double contrast_ratio(uint32_t a, uint32_t b);

int type_size(TypeRole role);

/* Maps a layout font size (px) onto the closest text role. Never returns an
 * icon role: the icon faces carry no Latin glyphs. */
TypeRole role_for_size(int32_t px);

/* Font id used by the AOT layout (`style.font`) and jsonui_font_register. */
const char *font_id(TypeRole role);

} // namespace panel_theme
