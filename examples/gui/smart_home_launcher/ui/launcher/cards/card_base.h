/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include <cstddef>
#include <cstdlib>
#include <cstdint>

#include "card_registry.h"
#include "cards.h"
#include "panel_entity_source.h"
#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
#include "esp_log.h"
#define PANEL_UI_LOGI ESP_LOGI
#else
#define PANEL_UI_LOGI(...) do {} while (0)
#endif

typedef struct _lv_chart_series_t lv_chart_series_t;
typedef struct _lv_event_t lv_event_t;
typedef struct _lv_font_t lv_font_t;

/* Instance used when LVGL is not compiled in (host unit tests). */
struct card_instance_t {
    char entity_id[64];
    const char *card_type = "card";
    const char *icon_symbol = nullptr;
    int32_t value = 0;
    bool visible = true;
    bool online = true;
};

extern const panel_card_ops_t kStub;

struct lv_card_inst_t {
    lv_obj_t *root = nullptr;
    lv_obj_t *badge = nullptr;
    lv_obj_t *badge_icon = nullptr;
    lv_obj_t *chevron = nullptr; /* phone tile: tap-to-detail affordance */
    lv_obj_t *title = nullptr;
    lv_obj_t *state = nullptr;
    lv_obj_t *value = nullptr; /* wide climate hero big reading */
    lv_obj_t *controls = nullptr;
    lv_obj_t *slider = nullptr;
    lv_obj_t *bar = nullptr; /* mini readout level bar */
    lv_obj_t *main_button = nullptr;
    lv_obj_t *main_label = nullptr;
    lv_obj_t *switch_ctl = nullptr;
    lv_obj_t *header_switch = nullptr;
    lv_obj_t *spark = nullptr;
    lv_chart_series_t *spark_series = nullptr;
    panel_action_cb_t cb = nullptr;
    void *ctx = nullptr;
    char entity_id[64];
    char last_entity_id[64] = {};
    char last_mode[32] = {};
    char last_unit[16] = {};
    char last_arm_code[32] = {};
    const char *card_type = "card";
    const char *icon_symbol = nullptr;
    bool on = false;
    int32_t value_num = 0;
    bool online = true;
    panel_entity_state_t last{};
};

namespace card_ui {

/* ---------------------------------------------------------------------------
 * Design tokens. The visual language follows mainstream smart-home cards
 * (lovelace-mushroom / Home Assistant frontend): light rounded surfaces, one
 * accent color per domain, a clear type scale and a single primary control.
 * ------------------------------------------------------------------------- */
constexpr uint32_t kBg = 0xF2F2F7;
constexpr uint32_t kSurface = 0xFFFFFF;
constexpr uint32_t kSurfacePressed = 0xE5E5EA;
constexpr uint32_t kBorder = 0xD1D1D6;
constexpr uint32_t kTextPrimary = 0x000000;
constexpr uint32_t kTextSecondary = 0x636366;
constexpr uint32_t kTrack = 0xD1D1D6;
constexpr uint32_t kAccentAmber = 0xFF9F0A;
constexpr uint32_t kAccentBlue = 0x007AFF;
constexpr uint32_t kAccentGreen = 0x30D158;
constexpr uint32_t kAccentPurple = 0xAF52DE;
constexpr uint32_t kAccentPink = 0xFF375F;
constexpr uint32_t kAccentLime = 0x34C759;
constexpr uint32_t kAccentRed = 0xFF3B30;

/* spacing scale */
constexpr int kSpace1 = 4;
constexpr int kSpace2 = 8;
constexpr int kSpace3 = 12;
constexpr int kSpace4 = 16;
constexpr int kSpace5 = 20;
constexpr int kRadiusCard = 28;
constexpr int kRadiusControl = 14;

bool has_prefix(const char *value, const char *prefix);
void pretty_title(const char *entity_id, char *out, std::size_t size);
uint32_t accent_for(const char *entity_id, bool on);
const char *icon_for(const char *entity_id);
void style_text(lv_obj_t *label, uint32_t color, const lv_font_t *font);
void style_flat(lv_obj_t *obj);
lv_obj_t *make_panel(lv_obj_t *parent);
void emit_action(lv_card_inst_t *inst, const char *action, int32_t value);
lv_obj_t *make_pill(lv_obj_t *parent, const char *text, uint32_t bg, int width);
void slider_changed(lv_event_t *e);
void step_clicked(lv_event_t *e);
void toggle_changed(lv_event_t *e);
void set_controls_enabled(lv_obj_t *obj, bool enabled);

/* Inclusive clamp for chart/arc/slider inputs: state values arriving from a
 * source may exceed the widget range, and LVGL does not forgive that. */
inline int32_t clamp_value(int32_t value, int32_t lo, int32_t hi)
{
    return value < lo ? lo : (value > hi ? hi : value);
}

} // namespace card_ui

void card_clicked(lv_event_t *e);
/* Records a card long-press so the release CLICKED that follows it (LVGL
 * sends CLICKED unconditionally after LONG_PRESSED) does not also open
 * detail on top of the action sheet. */
void panel_note_long_press(void);
void *lv_card_create(lv_obj_t *parent, const char *entity_id, const char *title,
                     panel_action_cb_t cb, void *ctx);
void lv_card_update(void *instance, const panel_entity_state_t *state);
void lv_card_set_visible(void *instance, bool visible);
void lv_card_destroy(void *instance);
lv_card_inst_t *panel_find_card_instance(const char *entity_id);
/* Card instances live in PSRAM on device: the internal heap only had ~12KB
 * free at boot once 43 bindings were mounted, and FreeRTOS queues (which
 * back boost condition variables in the service scheduler) allocate from
 * internal RAM only — exhaustion there aborts the scheduler thread. */
inline void *panel_heap_calloc(std::size_t count, std::size_t size)
{
#ifdef ESP_PLATFORM
    return heap_caps_calloc(count, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#else
    return std::calloc(count, size);
#endif
}
inline void panel_heap_free(void *ptr)
{
    std::free(ptr);
}
void *lv_card_create_typed(const char *type, lv_obj_t *parent, const char *entity_id,
                           const char *title, panel_action_cb_t cb, void *ctx);
