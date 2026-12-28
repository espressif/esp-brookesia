/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "card_base.h"

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#endif

#include "panel_copy.h"
#include "panel_theme.h"

#ifdef PANEL_LVGL_UI
#include "panel_theme_lvgl.h"
#endif

#include "action_sheet.h"
#include "panel_ui_context.h"
#include "detail_page.h"

using namespace card_ui;

namespace {

void *card_create(lv_obj_t *, const char *entity_id, const char *, panel_action_cb_t, void *)
{
    auto *inst = static_cast<card_instance_t *>(std::calloc(1, sizeof(card_instance_t)));
    if (!inst) {
        return nullptr;
    }
    if (entity_id) {
        std::strncpy(inst->entity_id, entity_id, sizeof(inst->entity_id) - 1);
    }
    return inst;
}

void card_update(void *instance, const panel_entity_state_t *state)
{
    auto *inst = static_cast<card_instance_t *>(instance);
    if (!inst || !state) {
        return;
    }
    inst->value = state->primary_value;
    inst->online = state->online;
}

void card_set_visible(void *instance, bool visible)
{
    auto *inst = static_cast<card_instance_t *>(instance);
    if (inst) {
        inst->visible = visible;
    }
}

void card_destroy(void *instance)
{
    std::free(instance);
}

} // namespace

const panel_card_ops_t kStub = {card_create, card_update, card_set_visible, card_destroy};

namespace card_ui {

bool has_prefix(const char *value, const char *prefix)
{
    return value != nullptr && std::strncmp(value, prefix, std::strlen(prefix)) == 0;
}

/* "light.living_main" -> "Living Main" */
void pretty_title(const char *entity_id, char *out, std::size_t size)
{
    out[0] = '\0';
    if (!entity_id) {
        return;
    }
    const char *dot = std::strchr(entity_id, '.');
    const char *src = dot ? dot + 1 : entity_id;
    std::size_t n = 0;
    bool upper = true;
    for (; *src && n + 1 < size; ++src) {
        const char ch = *src;
        if (ch == '_') {
            out[n++] = ' ';
            upper = true;
            continue;
        }
        out[n++] = upper ? static_cast<char>(toupper(static_cast<unsigned char>(ch))) : ch;
        upper = false;
    }
    out[n] = '\0';
}

} // namespace card_ui

#ifdef PANEL_LVGL_UI

namespace card_ui {

uint32_t accent_for(const char *entity_id, bool on)
{
    const panel_theme::Domain domain = panel_theme::domain_for(entity_id);
    if (domain == panel_theme::Domain::Light && !on) {
        return panel_theme::kHairline;
    }
    return panel_theme::accent(domain);
}

const char *icon_for(const char *entity_id)
{
    /* Per-entity glyphs first (sensors must not all look alike), then the
     * per-domain fallbacks. */
    if (entity_id) {
        if (std::strcmp(entity_id, "sensor.temperature") == 0) {
            return PANEL_FA_THERMOMETER_HALF;
        }
        if (std::strcmp(entity_id, "sensor.humidity") == 0) {
            return PANEL_FA_DROPLET;
        }
        if (std::strcmp(entity_id, "sensor.living_air") == 0) {
            return PANEL_FA_CLOUD;
        }
        if (std::strcmp(entity_id, "sensor.air_quality") == 0) {
            return PANEL_FA_SMOG;
        }
        if (std::strcmp(entity_id, "sensor.lux") == 0) {
            return PANEL_FA_SUN;
        }
        if (std::strcmp(entity_id, "sensor.energy_today") == 0) {
            return LV_SYMBOL_CHARGE;
        }
        if (std::strncmp(entity_id, "climate", 7) == 0) {
            return PANEL_FA_SNOWFLAKE;
        }
        if (std::strncmp(entity_id, "switch", 6) == 0) {
            return PANEL_FA_LIGHTBULB;
        }
        if (std::strncmp(entity_id, "person", 6) == 0) {
            return PANEL_FA_USER;
        }
    }
    switch (panel_theme::domain_for(entity_id)) {
    case panel_theme::Domain::Light:
        return LV_SYMBOL_POWER;
    case panel_theme::Domain::Climate:
        return LV_SYMBOL_SETTINGS;
    case panel_theme::Domain::Sensor:
        return LV_SYMBOL_WIFI;
    case panel_theme::Domain::Cover:
        return LV_SYMBOL_UP;
    case panel_theme::Domain::Fan:
        return LV_SYMBOL_REFRESH;
    case panel_theme::Domain::Media:
        return LV_SYMBOL_AUDIO;
    case panel_theme::Domain::Security:
        return LV_SYMBOL_WARNING;
    case panel_theme::Domain::Battery:
        return LV_SYMBOL_BATTERY_FULL;
    case panel_theme::Domain::Toggle:
        return LV_SYMBOL_POWER;
    case panel_theme::Domain::Person:
        return LV_SYMBOL_HOME;
    default:
        return LV_SYMBOL_PLAY;
    }
}

void style_text(lv_obj_t *label, uint32_t color, const lv_font_t *font)
{
    lv_obj_set_style_text_color(label, lv_color_hex(color), 0);
    lv_obj_set_style_text_font(label, font, 0);
}

void style_flat(lv_obj_t *obj)
{
    lv_obj_set_style_bg_opa(obj, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(obj, 0, 0);
    lv_obj_set_style_pad_all(obj, 0, 0);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
}

lv_obj_t *make_panel(lv_obj_t *parent)
{
    lv_obj_t *obj = lv_obj_create(parent);
    style_flat(obj);
    lv_obj_set_flex_flow(obj, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(obj, kSpace2, 0);
    return obj;
}

void emit_action(lv_card_inst_t *inst, const char *action, int32_t value)
{
    if (!inst || !inst->cb || !action) {
        return;
    }
    panel_ui_action_t act{};
    act.entity_id = inst->entity_id;
    act.action = action;
    act.value = value;
    inst->cb(&act, inst->ctx);
}

void slider_changed(lv_event_t *e)
{
    lv_event_stop_bubbling(e);
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *slider = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (inst && slider) {
        emit_action(inst, "set_level", lv_slider_get_value(slider));
    }
}

void step_clicked(lv_event_t *e)
{
    lv_event_stop_bubbling(e);
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *button = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (!inst || !button) {
        return;
    }
    const int32_t delta = static_cast<int32_t>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(button)));
    inst->value_num += delta;
    emit_action(inst, "set_value", inst->value_num);
}

void toggle_changed(lv_event_t *e)
{
    lv_event_stop_bubbling(e);
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    auto *sw = static_cast<lv_obj_t *>(lv_event_get_target(e));
    if (inst && sw) {
        const bool on = lv_obj_has_state(sw, LV_STATE_CHECKED);
        emit_action(inst, "toggle", on ? 1 : 0);
    }
}

void set_controls_enabled(lv_obj_t *obj, bool enabled)
{
    if (!obj) {
        return;
    }
    if (enabled) {
        lv_obj_remove_state(obj, LV_STATE_DISABLED);
    } else {
        lv_obj_add_state(obj, LV_STATE_DISABLED);
    }
    for (uint32_t i = 0; i < lv_obj_get_child_count(obj); ++i) {
        set_controls_enabled(lv_obj_get_child(obj, i), enabled);
    }
}

lv_obj_t *make_pill(lv_obj_t *parent, const char *text, uint32_t bg, int width)
{
    lv_obj_t *button = lv_button_create(parent);
    lv_obj_remove_flag(button, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_size(button, width, 32);
    lv_obj_set_style_radius(button, 999, 0);
    lv_obj_set_style_bg_color(button, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(button, LV_OPA_COVER, 0);
    lv_obj_set_style_shadow_width(button, 0, 0);
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, text);
    style_text(label, panel_theme::kSurface, panel_theme_font(panel_theme::TypeRole::Label));
    lv_obj_center(label);
    return button;
}

} // namespace card_ui

namespace {

uint32_t g_last_longpress_tick = 0;

} // namespace

void panel_note_long_press(void)
{
    g_last_longpress_tick = lv_tick_get();
    if (lv_indev_t *indev = lv_indev_active()) {
        lv_indev_wait_release(indev);
    }
}

void card_clicked(lv_event_t *e)
{
    {
        auto *probe = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
        PANEL_UI_LOGI("card", "clicked %s", probe ? probe->entity_id : "?");
    }
    /* A long-press just fired on this card: the release CLICKED that LVGL
     * sends after LONG_PRESSED must not stack detail over the sheet. */
    if (lv_tick_get() - g_last_longpress_tick < 800) {
        return;
    }
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    if (inst) {
        detail_open(inst);
    }
}

namespace {

lv_card_inst_t *g_card_instances[48] = {};
int g_card_instance_count = 0;

void panel_register_card_instance(lv_card_inst_t *inst)
{
    if (inst && g_card_instance_count < 48) {
        g_card_instances[g_card_instance_count++] = inst;
    }
}

void panel_unregister_card_instance(lv_card_inst_t *inst)
{
    for (int i = 0; i < g_card_instance_count; ++i) {
        if (g_card_instances[i] == inst) {
            g_card_instances[i] = g_card_instances[--g_card_instance_count];
            return;
        }
    }
}

} // namespace

lv_card_inst_t *panel_find_card_instance(const char *entity_id)
{
    if (!entity_id) {
        return nullptr;
    }
    for (int i = 0; i < g_card_instance_count; ++i) {
        if (std::strcmp(g_card_instances[i]->entity_id, entity_id) == 0) {
            return g_card_instances[i];
        }
    }
    return nullptr;
}

void panel_open_entity_detail(const char *entity_id)
{
    if (lv_card_inst_t *inst = panel_find_card_instance(entity_id)) {
        detail_open(inst);
    }
}

void *lv_card_create(lv_obj_t *parent, const char *entity_id, const char *title,
                     panel_action_cb_t cb, void *ctx)
{
    auto *inst = static_cast<lv_card_inst_t *>(panel_heap_calloc(1, sizeof(lv_card_inst_t)));
    if (!inst || !parent) {
        panel_heap_free(inst);
        return nullptr;
    }
    inst->cb = cb;
    inst->ctx = ctx;
    panel_register_card_instance(inst);
    if (entity_id) {
        std::strncpy(inst->entity_id, entity_id, sizeof(inst->entity_id) - 1);
    }

    const panel_theme::Domain domain = panel_theme::domain_for(inst->entity_id);

    /* Wide anatomy (480dp heroes + 976dp strips): horizontal header with
     * chip+texts left and the corner switch right; controls at the bottom.
     * Detected by slot style width, readable at creation time. */
    if (lv_obj_get_style_width(parent, LV_PART_MAIN) >= 400) {
        inst->root = lv_obj_create(parent);
        lv_obj_set_size(inst->root, lv_pct(100), lv_pct(100));
        lv_obj_set_style_bg_color(inst->root, lv_color_hex(panel_theme::kSurface), 0);
        lv_obj_set_style_bg_color(inst->root, lv_color_hex(panel_theme::kSunken), LV_STATE_PRESSED);
        lv_obj_set_style_bg_opa(inst->root, LV_OPA_COVER, LV_STATE_PRESSED);
        lv_obj_set_style_bg_opa(inst->root, LV_OPA_COVER, 0);
        lv_obj_set_style_border_width(inst->root, 0, 0);
        lv_obj_set_style_border_color(inst->root, lv_color_hex(panel_theme::kHairline), 0);
        lv_obj_set_style_radius(inst->root, panel_theme::kRadiusCard, 0);
        lv_obj_set_style_clip_corner(inst->root, true, 0);
        /* No shadow: shadow extents expand flush areas into the DMA2D ISR
         * race window on this panel (crash on screen switches). */
        lv_obj_set_style_shadow_width(inst->root, 0, 0);
        lv_obj_set_style_pad_all(inst->root, panel_theme::kSpace4, 0);
        lv_obj_set_flex_flow(inst->root, LV_FLEX_FLOW_COLUMN);
        lv_obj_set_flex_align(inst->root, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
        lv_obj_set_style_pad_row(inst->root, panel_theme::kSpace2, 0);
        lv_obj_remove_flag(inst->root, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_add_event_cb(inst->root, card_clicked, LV_EVENT_CLICKED, inst);
        lv_obj_add_event_cb(inst->root, card_long_pressed, LV_EVENT_LONG_PRESSED, inst);

        lv_obj_t *top_row = lv_obj_create(inst->root);
        style_flat(top_row);
        lv_obj_remove_flag(top_row, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_size(top_row, lv_pct(100), 44);
        lv_obj_set_flex_flow(top_row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(top_row, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

        lv_obj_t *left_row = lv_obj_create(top_row);
        style_flat(left_row);
        lv_obj_remove_flag(left_row, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_size(left_row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
        lv_obj_set_flex_flow(left_row, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(left_row, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(left_row, panel_theme::kSpace3, 0);

        inst->badge = lv_obj_create(left_row);
        lv_obj_set_size(inst->badge, 48, 48);
        lv_obj_set_style_radius(inst->badge, LV_RADIUS_CIRCLE, 0);
        lv_obj_set_style_bg_color(inst->badge, lv_color_hex(panel_theme::kSunken), 0);
        lv_obj_set_style_bg_opa(inst->badge, LV_OPA_COVER, 0);
        lv_obj_set_style_border_width(inst->badge, 0, 0);
        inst->badge_icon = lv_label_create(inst->badge);
        lv_label_set_text(inst->badge_icon, icon_for(entity_id));
        style_text(inst->badge_icon, panel_theme::kInk2, panel_theme_font(panel_theme::TypeRole::IconSmall));
        lv_obj_center(inst->badge_icon);
        lv_obj_remove_flag(inst->badge, LV_OBJ_FLAG_CLICKABLE);

        lv_obj_t *texts = lv_obj_create(left_row);
        style_flat(texts);
        lv_obj_remove_flag(texts, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_size(texts, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
        lv_obj_set_flex_flow(texts, LV_FLEX_FLOW_COLUMN);
        lv_obj_set_flex_align(texts, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
        lv_obj_set_style_pad_row(texts, 1, 0);

        inst->title = lv_label_create(texts);
        char pretty[48];
        pretty_title(entity_id, pretty, sizeof(pretty));
        lv_label_set_text(inst->title, title ? title : (pretty[0] ? pretty : panel_copy::kCardFallback));
        style_text(inst->title, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Title));
        lv_label_set_long_mode(inst->title, LV_LABEL_LONG_MODE_DOTS);
        lv_obj_set_style_max_width(inst->title, 320, 0);

        inst->state = lv_label_create(texts);
        lv_label_set_text(inst->state, panel_copy::kOffline);
        style_text(inst->state, panel_theme::kInk3, panel_theme_font(panel_theme::TypeRole::Label));
        lv_label_set_long_mode(inst->state, LV_LABEL_LONG_MODE_DOTS);
        lv_obj_set_style_max_width(inst->state, 320, 0);

        inst->header_switch = lv_switch_create(top_row);
        lv_obj_set_size(inst->header_switch, 52, 28);
        lv_obj_set_style_bg_color(inst->header_switch, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
        lv_obj_set_style_bg_color(inst->header_switch, lv_color_hex(panel_theme::kSwitchOn), LV_PART_INDICATOR);
        lv_obj_set_style_bg_color(inst->header_switch, lv_color_hex(panel_theme::kSurface), LV_PART_KNOB);
        lv_obj_set_style_bg_opa(inst->header_switch, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_bg_opa(inst->header_switch, LV_OPA_COVER, LV_PART_INDICATOR);
        lv_obj_set_style_bg_opa(inst->header_switch, LV_OPA_COVER, LV_PART_KNOB);
        lv_obj_set_style_pad_all(inst->header_switch, 3, LV_PART_KNOB);
        lv_obj_set_style_width(inst->header_switch, 22, LV_PART_KNOB);
        lv_obj_set_style_height(inst->header_switch, 22, LV_PART_KNOB);
        lv_obj_set_style_radius(inst->header_switch, LV_RADIUS_CIRCLE, LV_PART_MAIN);
        lv_obj_set_style_radius(inst->header_switch, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
        lv_obj_set_style_radius(inst->header_switch, LV_RADIUS_CIRCLE, LV_PART_KNOB);
        lv_obj_set_style_border_width(inst->header_switch, 1, LV_PART_KNOB);
        lv_obj_set_style_border_color(inst->header_switch, lv_color_hex(panel_theme::kHairline), LV_PART_KNOB);
        lv_obj_add_event_cb(inst->header_switch, toggle_changed, LV_EVENT_VALUE_CHANGED, inst);
        lv_obj_remove_flag(inst->header_switch, LV_OBJ_FLAG_GESTURE_BUBBLE);
        lv_obj_set_ext_click_area(inst->header_switch, 4);
        lv_obj_add_state(inst->header_switch, LV_STATE_DISABLED);

        if (domain == panel_theme::Domain::Climate) {
            inst->value = lv_label_create(inst->root);
            lv_label_set_text(inst->value, panel_copy::kValuePlaceholder);
            style_text(inst->value, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Display));
            lv_obj_align_to(inst->value, top_row, LV_ALIGN_OUT_BOTTOM_LEFT, 0, 16);
        }

        inst->controls = make_panel(inst->root);
        lv_obj_remove_flag(inst->controls, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_width(inst->controls, lv_pct(100));
        lv_obj_set_height(inst->controls, LV_SIZE_CONTENT);
        lv_obj_set_flex_grow(inst->controls, 1);
        lv_obj_set_flex_align(inst->controls, LV_FLEX_ALIGN_END, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
        return inst;
    }
    /* Mini branch: only slots narrower than 400dp reach here (wide slots
     * returned above), so the tall-tile offsets are unconditional. */

    /* Phone tile: absolute layout inside a fixed 232x176 slot — badge
     * top-left, chevron top-right, name + state bottom-left. Pure info
     * card: no controls on the face (detail page owns them). */
    inst->root = lv_obj_create(parent);
    lv_obj_set_size(inst->root, lv_pct(100), lv_pct(100));
    lv_obj_set_style_bg_color(inst->root, lv_color_hex(panel_theme::kSurface), 0);
    lv_obj_set_style_bg_color(inst->root, lv_color_hex(panel_theme::kSunken), LV_STATE_PRESSED);
    lv_obj_set_style_bg_opa(inst->root, LV_OPA_COVER, LV_STATE_PRESSED);
    lv_obj_set_style_bg_opa(inst->root, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(inst->root, 0, 0);
    lv_obj_set_style_border_color(inst->root, lv_color_hex(panel_theme::kHairline), 0);
    lv_obj_set_style_radius(inst->root, panel_theme::kRadiusCard, 0);
    lv_obj_set_style_clip_corner(inst->root, true, 0);
    lv_obj_set_style_shadow_width(inst->root, 0, 0);
    lv_obj_set_style_pad_all(inst->root, 0, 0);
    lv_obj_remove_flag(inst->root, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_event_cb(inst->root, card_clicked, LV_EVENT_CLICKED, inst);
    lv_obj_add_event_cb(inst->root, card_long_pressed, LV_EVENT_LONG_PRESSED, inst);

    inst->badge = lv_obj_create(inst->root);
    lv_obj_set_size(inst->badge, 56, 56);
    lv_obj_set_style_radius(inst->badge, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(inst->badge, lv_color_hex(panel_theme::kSunken), 0);
    lv_obj_set_style_bg_opa(inst->badge, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(inst->badge, 0, 0);
    inst->badge_icon = lv_label_create(inst->badge);
    lv_label_set_text(inst->badge_icon, icon_for(entity_id));
    style_text(inst->badge_icon, panel_theme::kInk2, panel_theme_font(panel_theme::TypeRole::IconLarge));
    lv_obj_center(inst->badge_icon);
    lv_obj_align(inst->badge, LV_ALIGN_TOP_LEFT, 16, 16);

    /* Badge and chevron are decorative: taps fall through to the card root. */
    lv_obj_remove_flag(inst->badge, LV_OBJ_FLAG_CLICKABLE);

    inst->chevron = lv_label_create(inst->root);
    lv_label_set_text(inst->chevron, ">");
    style_text(inst->chevron, panel_theme::kInk2, panel_theme_font(panel_theme::TypeRole::Title));
    lv_obj_align(inst->chevron, LV_ALIGN_TOP_RIGHT, -16, 20);
    lv_obj_remove_flag(inst->chevron, LV_OBJ_FLAG_CLICKABLE);

    /* Phone tile texts: name + state pinned bottom-left. No face controls:
     * sliders/switches/charts live on the detail page only. inst->controls
     * and inst->header_switch stay nullptr on this branch, which card_types
     * extras use as their gate. */
    /* Readout row (non-interactive micro-visualisation per type: sparkline,
     * bars, level bar, presence dot). Interactive controls stay in detail.
     * Created first so the name/state stack can pin above it: the bottom
     * block (name, state, readout) stays anchored at any tile height. */
    inst->controls = make_panel(inst->root);
    lv_obj_remove_flag(inst->controls, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_width(inst->controls, lv_pct(88));
    /* Fixed height: readout extras (<=28dp) center inside; the name/state
     * align chain above stays stable regardless of readout type. */
    lv_obj_set_height(inst->controls, 36);
    lv_obj_set_flex_align(inst->controls, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_align(inst->controls, LV_ALIGN_BOTTOM_MID, 0, -12);

    inst->title = lv_label_create(inst->root);
    char pretty[48];
    pretty_title(entity_id, pretty, sizeof(pretty));
    lv_label_set_text(inst->title, title ? title : (pretty[0] ? pretty : panel_copy::kCardFallback));
    style_text(inst->title, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::Title));
    lv_label_set_long_mode(inst->title, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_align(inst->title, LV_TEXT_ALIGN_LEFT, 0);
    lv_obj_set_width(inst->title, 200);

    inst->state = lv_label_create(inst->root);
    lv_label_set_text(inst->state, panel_copy::kOffline);
    style_text(inst->state, panel_theme::kInk3, panel_theme_font(panel_theme::TypeRole::Label));
    lv_label_set_long_mode(inst->state, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_align(inst->state, LV_TEXT_ALIGN_LEFT, 0);
    lv_obj_set_width(inst->state, 200);
    lv_obj_align_to(inst->state, inst->controls, LV_ALIGN_OUT_TOP_LEFT, 2, -8);
    lv_obj_align_to(inst->title, inst->state, LV_ALIGN_OUT_TOP_LEFT, 0, -2);

    return inst;
}

void lv_card_update(void *instance, const panel_entity_state_t *state)
{
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    if (!inst || !state) {
        return;
    }
    inst->last = *state;
    std::snprintf(inst->last_entity_id, sizeof(inst->last_entity_id), "%s", state->entity_id ? state->entity_id : "");
    std::snprintf(inst->last_mode, sizeof(inst->last_mode), "%s", state->mode ? state->mode : "");
    std::snprintf(inst->last_unit, sizeof(inst->last_unit), "%s", state->unit ? state->unit : "");
    std::snprintf(inst->last_arm_code, sizeof(inst->last_arm_code), "%s", state->arm_code ? state->arm_code : "");
    inst->last.entity_id = inst->last_entity_id;
    inst->last.mode = inst->last_mode;
    inst->last.unit = inst->last_unit;
    inst->last.arm_code = inst->last_arm_code;
    inst->online = state->online;
    inst->on = state->is_on;
    inst->value_num = state->primary_value;

    const panel_theme::Domain domain = panel_theme::domain_for(inst->entity_id);
    /* sensor.energy_today lives on the Energy page: badge in Energy green
     * to match its bars readout (domain stays Sensor for classification). */
    const uint32_t accent = std::strcmp(inst->entity_id, "sensor.energy_today") == 0
                            ? panel_theme::accent(panel_theme::Domain::Energy)
                            : panel_theme::accent(domain);
    const bool by_on = domain == panel_theme::Domain::Light || domain == panel_theme::Domain::Fan ||
                       domain == panel_theme::Domain::Scene || domain == panel_theme::Domain::Media ||
                       domain == panel_theme::Domain::Security || domain == panel_theme::Domain::Toggle;
    const bool chip_on = state->online && (by_on ? state->is_on : true);

    if (inst->badge) {
        /* Saturated semantic badge when active (ULM-style domain color),
         * sunken when off. */
        lv_obj_set_style_bg_color(
            inst->badge, lv_color_hex(chip_on ? accent : panel_theme::kSunken), 0);
    }
    if (inst->badge_icon) {
        lv_obj_set_style_text_color(
            inst->badge_icon,
            lv_color_hex(!state->online ? panel_theme::kInk3
                         : (chip_on ? panel_theme::kSurface : panel_theme::kInk2)),
            0);
    }
    if (inst->root) {
        /* iOS theme: card surface is always white; the on-state is carried
         * by the filled icon chip + domain accent readouts, not a wash. */
        lv_obj_set_style_bg_color(inst->root, lv_color_hex(panel_theme::kSurface), 0);
    }
    if (inst->badge_icon && domain == panel_theme::Domain::Battery && state->online) {
        const char *glyph = state->primary_value >= 75 ? LV_SYMBOL_BATTERY_FULL
                            : state->primary_value >= 40 ? PANEL_FA_BATTERY_HALF
                            : state->primary_value >= 15 ? PANEL_FA_BATTERY_QUARTER
                            : PANEL_FA_BATTERY_EMPTY;
        if (std::strcmp(lv_label_get_text(inst->badge_icon), glyph) != 0) {
            lv_label_set_text(inst->badge_icon, glyph);
        }
    }
    if (inst->title) {
        lv_obj_set_style_text_color(inst->title,
                                    lv_color_hex(state->online ? panel_theme::kInk : panel_theme::kInk3), 0);
    }

    /* State line: state word plus the glanceable value for numeric types. */
    if (inst->state) {
        char line[96];
        auto put_tenths = [](char *out, std::size_t cap, int32_t raw) {
            const int64_t value = raw;
            const uint64_t magnitude = value < 0 ? static_cast<uint64_t>(-value) : static_cast<uint64_t>(value);
            std::snprintf(out, cap, "%s%llu.%llu", value < 0 ? "-" : "",
                          static_cast<unsigned long long>(magnitude / 10),
                          static_cast<unsigned long long>(magnitude % 10));
        };
        if (!state->online) {
            std::snprintf(line, sizeof(line), "%s", panel_copy::kOffline);
        } else if (has_prefix(inst->entity_id, "climate")) {
            char number[24];
            put_tenths(number, sizeof(number), state->primary_value);
            char mode_buf[24];
            std::snprintf(mode_buf, sizeof(mode_buf), "%s", state->mode ? state->mode : "-");
            if (mode_buf[0] >= 'a' && mode_buf[0] <= 'z') {
                mode_buf[0] = static_cast<char>(mode_buf[0] - 'a' + 'A');
            }
            if (inst->value) {
                char big[32];
                std::snprintf(big, sizeof(big), "%s°", number);
                lv_label_set_text(inst->value, big);
                lv_obj_set_style_text_color(
                    inst->value, lv_color_hex(state->online ? panel_theme::kInk : panel_theme::kInk3), 0);
                std::snprintf(line, sizeof(line), "%s", mode_buf);
            } else {
                std::snprintf(line, sizeof(line), panel_copy::kFmtClimateState, number, mode_buf);
            }
        } else if (std::strcmp(inst->entity_id, "sensor.living_air") == 0) {
            char number[24];
            put_tenths(number, sizeof(number), state->secondary_value);
            std::snprintf(line, sizeof(line), panel_copy::kFmtSensorAir, (long)state->primary_value, number);
        } else if (std::strcmp(inst->entity_id, "sensor.temperature") == 0) {
            char number[24];
            put_tenths(number, sizeof(number), state->primary_value);
            std::snprintf(line, sizeof(line), panel_copy::kFmtTenthsDegree, number);
        } else if (std::strcmp(inst->entity_id, "sensor.air_quality") == 0) {
            std::snprintf(line, sizeof(line), panel_copy::kFmtAirQuality, (long)state->primary_value);
        } else if (std::strcmp(inst->entity_id, "sensor.lux") == 0) {
            std::snprintf(line, sizeof(line), panel_copy::kFmtLux, (long)state->primary_value);
        } else if (std::strcmp(inst->entity_id, "sensor.energy_today") == 0) {
            std::snprintf(line, sizeof(line), panel_copy::kFmtEnergy, (long)state->primary_value);
        } else if (has_prefix(inst->entity_id, "light") || has_prefix(inst->entity_id, "fan")) {
            if (state->is_on) {
                std::snprintf(line, sizeof(line), panel_copy::kFmtOnPercent, (long)state->primary_value);
            } else {
                std::snprintf(line, sizeof(line), "%s", panel_copy::kOff);
            }
        } else if (has_prefix(inst->entity_id, "cover")) {
            std::snprintf(line, sizeof(line), panel_copy::kFmtPercent, (long)state->primary_value);
        } else if (has_prefix(inst->entity_id, "media")) {
            if (state->is_on) {
                std::snprintf(line, sizeof(line), panel_copy::kFmtPlayingValue, (long)state->primary_value);
            } else {
                std::snprintf(line, sizeof(line), "%s", panel_copy::kPaused);
            }
        } else if (has_prefix(inst->entity_id, "alarm") || has_prefix(inst->entity_id, "security")) {
            std::snprintf(line, sizeof(line), "%s", state->is_on ? panel_copy::kArmed : panel_copy::kDisarmed);
        } else if (has_prefix(inst->entity_id, "scene")) {
            std::snprintf(line, sizeof(line), "%s", state->is_on ? panel_copy::kActive : panel_copy::kReady);
        } else if (has_prefix(inst->entity_id, "person")) {
            std::snprintf(line, sizeof(line), "%s", state->is_on ? panel_copy::kHome : panel_copy::kAway);
        } else if (has_prefix(inst->entity_id, "battery") || has_prefix(inst->entity_id, "sensor")) {
            std::snprintf(line, sizeof(line), panel_copy::kFmtPercent, (long)state->primary_value);
        } else {
            std::snprintf(line, sizeof(line), "%s", state->is_on ? panel_copy::kOn : panel_copy::kOff);
        }
        if (std::strcmp(lv_label_get_text(inst->state), line) != 0) {
            lv_label_set_text(inst->state, line);
        }
        const uint32_t state_color = !state->online ? panel_theme::kInk3
                                     : (by_on && state->is_on ? accent : panel_theme::kInk2);
        lv_obj_set_style_text_color(inst->state, lv_color_hex(state_color), 0);
    }
    if (inst->slider) {
        const int32_t level = clamp_value(state->primary_value, 0, 100);
        if (lv_slider_get_value(inst->slider) != level) {
            lv_slider_set_value(inst->slider, level, LV_ANIM_OFF);
        }
    }
    if (inst->spark && inst->spark_series) {
        int32_t spark_value = state->primary_value;
        if (std::strcmp(inst->entity_id, "sensor.air_quality") == 0) {
            spark_value = state->primary_value * 4; /* PM2.5 on a 0..100 spark axis */
        }
        lv_chart_set_next_value(inst->spark, inst->spark_series, clamp_value(spark_value, 0, 100));
    }
    if (inst->bar) {
        const int32_t level = domain == panel_theme::Domain::Toggle
                              ? (state->is_on ? 100 : 0)
                              : state->primary_value;
        lv_bar_set_value(inst->bar, clamp_value(level, 0, 100), LV_ANIM_OFF);
    }
    if (inst->header_switch) {
        if (state->is_on) {
            lv_obj_add_state(inst->header_switch, LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(inst->header_switch, LV_STATE_CHECKED);
        }
        if (state->online) {
            lv_obj_remove_state(inst->header_switch, LV_STATE_DISABLED);
        } else {
            lv_obj_add_state(inst->header_switch, LV_STATE_DISABLED);
        }
    }
    set_controls_enabled(inst->controls, state->online);
    detail_refresh_for(inst);
}

void lv_card_set_visible(void *instance, bool visible)
{
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    if (!inst || !inst->root) {
        return;
    }
    if (visible) {
        lv_obj_remove_flag(inst->root, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(inst->root, LV_OBJ_FLAG_HIDDEN);
    }
}

void lv_card_destroy(void *instance)
{
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    if (!inst) {
        return;
    }
    /* Any open detail/config/sheet may hold this instance in callbacks;
     * close the overlay layer before freeing it. */
    panel_ui_reset();
    panel_unregister_card_instance(inst);
    if (inst->root) {
        lv_obj_delete(inst->root);
    }
    panel_heap_free(inst);
}

#endif // PANEL_LVGL_UI
