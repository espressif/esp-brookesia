/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "card_types.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <initializer_list>

#include "card_base.h"

#ifdef PANEL_LVGL_UI
#include "lvgl.h"
#include "panel_copy.h"
#include "panel_theme.h"
#include "panel_theme_lvgl.h"

using namespace card_ui;

namespace {

bool slot_is_wide(lv_card_inst_t *inst)
{
    lv_obj_t *slot = inst && inst->root ? lv_obj_get_parent(inst->root) : nullptr;
    return slot && lv_obj_get_style_width(slot, LV_PART_MAIN) >= 400;
}

/* Non-interactive level bar readout for mini tiles (light/fan/cover/toggle).
 * The matching interactive control lives on the detail page. */
void readout_bar_extra(lv_card_inst_t *inst)
{
    if (!inst || !inst->controls) {
        return;
    }
    lv_obj_t *bar = lv_bar_create(inst->controls);
    lv_obj_remove_flag(bar, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(bar, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_remove_flag(bar, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_size(bar, lv_pct(100), 8);
    lv_bar_set_range(bar, 0, 100);
    lv_bar_set_value(bar, clamp_value(inst->value_num, 0, 100), LV_ANIM_OFF);
    lv_obj_set_style_bg_opa(bar, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_bg_color(bar, lv_color_hex(panel_theme::accent(panel_theme::domain_for(inst->entity_id))), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    inst->bar = bar;
}

void light_extra(lv_card_inst_t *inst)
{
    if (!inst->controls) {
        return;
    }
    if (!slot_is_wide(inst)) {
        readout_bar_extra(inst);
        return;
    }
    lv_obj_t *slider = lv_slider_create(inst->controls);
    lv_obj_remove_flag(slider, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_ext_click_area(slider, 8);
    inst->slider = slider;
    lv_slider_set_range(slider, 0, 100);
    lv_obj_set_width(slider, lv_pct(100));
    lv_obj_set_height(slider, 10);
    lv_obj_set_style_bg_color(slider, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
    lv_obj_set_style_bg_color(slider, lv_color_hex(panel_theme::accent(panel_theme::domain_for(inst->entity_id))), LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(slider, lv_color_hex(panel_theme::kInk), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_hor(slider, 7, LV_PART_MAIN);
    lv_obj_set_style_width(slider, 14, LV_PART_KNOB);
    lv_obj_set_style_height(slider, 14, LV_PART_KNOB);
    lv_obj_add_event_cb(slider, slider_changed, LV_EVENT_VALUE_CHANGED, inst);
}

lv_obj_t *make_step_button(lv_obj_t *parent, const char *symbol, int32_t delta,
                           uint32_t bg, lv_card_inst_t *inst)
{
    lv_obj_t *button = lv_button_create(parent);
    lv_obj_remove_flag(button, LV_OBJ_FLAG_GESTURE_BUBBLE);
    lv_obj_set_size(button, 56, 40);
    lv_obj_set_style_radius(button, panel_theme::kRadiusControl, 0);
    lv_obj_set_style_bg_color(button, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(button, LV_OPA_COVER, 0);
    lv_obj_set_style_shadow_width(button, 0, 0);
    lv_obj_t *label = lv_label_create(button);
    lv_label_set_text(label, symbol);
    style_text(label, panel_theme::kInk, panel_theme_font(panel_theme::TypeRole::IconSmall));
    lv_obj_center(label);
    lv_obj_set_user_data(button, reinterpret_cast<void *>(static_cast<intptr_t>(delta)));
    lv_obj_add_event_cb(button, step_clicked, LV_EVENT_CLICKED, inst);
    return button;
}

void climate_extra(lv_card_inst_t *inst)
{
    if (!inst->controls) {
        return;
    }
    lv_obj_t *row = lv_obj_create(inst->controls);
    style_flat(row);
    lv_obj_set_size(row, lv_pct(100), LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(row, kSpace2, 0);
    make_step_button(row, LV_SYMBOL_MINUS, -10, panel_theme::kHairline, inst);
    make_step_button(row, LV_SYMBOL_PLUS, 10, panel_theme::accent(panel_theme::Domain::Climate), inst);
}

/* Wide scene pill: run the scene (action), never open detail. */
void pill_action(lv_event_t *e)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_event_get_user_data(e));
    lv_event_stop_bubbling(e);
    if (inst) {
        emit_action(inst, "toggle", inst->on ? 0 : 1);
    }
}

void scene_extra(lv_card_inst_t *inst)
{
    if (!inst->controls) {
        return;
    }
    lv_obj_t *button = make_pill(inst->controls, panel_copy::kRunScene, panel_theme::accent(panel_theme::Domain::Scene), 160);
    lv_obj_set_width(button, lv_pct(100));
    inst->main_button = button;
    inst->main_label = lv_obj_get_child(button, 0);
    lv_obj_add_event_cb(button, pill_action, LV_EVENT_CLICKED, inst);
}

void sensor_extra(lv_card_inst_t *inst)
{
    if (!inst->controls) {
        return;
    }
    inst->spark = lv_chart_create(inst->controls);
    lv_obj_remove_flag(inst->spark, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(inst->spark, lv_pct(100), slot_is_wide(inst) ? 44 : 28);
    lv_obj_set_style_bg_opa(inst->spark, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(inst->spark, 0, 0);
    lv_obj_set_style_pad_all(inst->spark, 0, 0);
    lv_obj_set_style_line_width(inst->spark, 2, LV_PART_ITEMS);
    lv_obj_set_style_line_color(inst->spark, lv_color_hex(panel_theme::accent(panel_theme::Domain::Sensor)), LV_PART_ITEMS);
    lv_obj_set_style_size(inst->spark, 0, 0, LV_PART_INDICATOR);
    lv_chart_set_type(inst->spark, LV_CHART_TYPE_LINE);
    lv_chart_set_point_count(inst->spark, 10);
    lv_chart_set_range(inst->spark, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
    lv_chart_set_div_line_count(inst->spark, 0, 0);
    inst->spark_series = lv_chart_add_series(inst->spark, lv_color_hex(panel_theme::accent(panel_theme::Domain::Sensor)), LV_CHART_AXIS_PRIMARY_Y);
    for (int32_t v : {
                20, 28, 24, 35, 30, 42, 38, 47, 44, 52
            }) {
        lv_chart_set_next_value(inst->spark, inst->spark_series, v);
    }
}

void fan_extra(lv_card_inst_t *inst)
{
    light_extra(inst);
}

} // namespace

void *lv_card_create_typed(const char *type, lv_obj_t *parent, const char *entity_id,
                           const char *title, panel_action_cb_t cb, void *ctx)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_card_create(parent, entity_id, title, cb, ctx));
    if (!inst) {
        return nullptr;
    }
    inst->card_type = type;
    /* Corner mini switch: light/fan sliders' companion, and the toggle
     * tile's only switch. All other types are display-only on the tile. */
    const bool toggleable = std::strcmp(type, "light") == 0 || std::strcmp(type, "fan") == 0 ||
                            std::strcmp(type, "toggle") == 0;
    if (!toggleable && inst->header_switch) {
        lv_obj_add_flag(inst->header_switch, LV_OBJ_FLAG_HIDDEN);
    }
    const bool wide_card = lv_obj_get_style_width(parent, LV_PART_MAIN) >= 400;
    /* Wide slots get interactive extras (slider/pill/steppers); mini tiles
     * get read-only micro-visualisation (bar/spark/dot) from the same calls. */
    if (std::strcmp(type, "light") == 0) {
        light_extra(inst);
    } else if (wide_card && std::strcmp(type, "climate") == 0) {
        climate_extra(inst);
    } else if (wide_card && std::strcmp(type, "scene") == 0) {
        scene_extra(inst);
    } else if (std::strcmp(type, "sensor") == 0) {
        sensor_extra(inst);
    } else if (std::strcmp(type, "fan") == 0) {
        fan_extra(inst);
    } else if (!wide_card && (std::strcmp(type, "cover") == 0 || std::strcmp(type, "toggle") == 0)) {
        readout_bar_extra(inst);
    }
    return inst;
}

namespace {

struct metric_inst_t {
    lv_obj_t *chart = nullptr;
    lv_chart_series_t *series = nullptr;
    int32_t value = 0;
};

void *metric_create(lv_obj_t *parent, const char *entity_id, const char *title,
                    panel_action_cb_t cb, void *ctx)
{
    lv_card_inst_t *base = static_cast<lv_card_inst_t *>(lv_card_create_typed("metric", parent, entity_id, title, cb, ctx));
    if (!base) {
        return nullptr;
    }
    auto *metric = static_cast<metric_inst_t *>(panel_heap_calloc(1, sizeof(metric_inst_t)));
    if (!metric || !base->controls) {
        panel_heap_free(metric);
        return base;
    }
    metric->chart = lv_chart_create(base->controls);
    lv_obj_remove_flag(metric->chart, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(metric->chart, lv_pct(100),
                    lv_obj_get_style_width(parent, LV_PART_MAIN) >= 400 ? 36 : 26);
    lv_obj_set_style_bg_opa(metric->chart, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(metric->chart, 0, 0);
    lv_obj_set_style_pad_all(metric->chart, 0, 0);
    lv_obj_set_style_line_width(metric->chart, 2, LV_PART_ITEMS);
    lv_obj_set_style_line_color(metric->chart, lv_color_hex(panel_theme::accent(panel_theme::domain_for(entity_id))), LV_PART_ITEMS);
    lv_obj_set_style_size(metric->chart, 0, 0, LV_PART_INDICATOR);
    lv_chart_set_type(metric->chart, LV_CHART_TYPE_LINE);
    lv_chart_set_point_count(metric->chart, 12);
    lv_chart_set_range(metric->chart, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
    lv_chart_set_div_line_count(metric->chart, 0, 0);
    metric->series = lv_chart_add_series(metric->chart, lv_color_hex(panel_theme::accent(panel_theme::domain_for(entity_id))), LV_CHART_AXIS_PRIMARY_Y);
    const int32_t seed[] = {30, 34, 32, 40, 38, 45, 42, 50, 47, 55, 52, 58};
    for (int32_t v : seed) {
        lv_chart_set_next_value(metric->chart, metric->series, v);
    }
    lv_obj_set_user_data(base->root, metric);
    return base;
}

void metric_update(void *instance, const panel_entity_state_t *state)
{
    auto *base = static_cast<lv_card_inst_t *>(instance);
    lv_card_update(instance, state);
    if (!base || !state) {
        return;
    }
    auto *metric = static_cast<metric_inst_t *>(lv_obj_get_user_data(base->root));
    if (metric && metric->chart && metric->series) {
        int32_t chart_value = state->primary_value;
        if (has_prefix(base->entity_id, "sensor.temperature")) {
            chart_value = state->primary_value / 10; /* tenths of a degree */
        } else if (has_prefix(base->entity_id, "sensor.lux")) {
            chart_value = state->primary_value / 10; /* hundreds of lux on a 0..100 axis */
        }
        metric->value = clamp_value(chart_value, 0, 100);
        lv_chart_set_next_value(metric->chart, metric->series, metric->value);
    }
}

void lv_card_destroy_metric(void *instance)
{
    auto *base = static_cast<lv_card_inst_t *>(instance);
    if (base && base->root) {
        panel_heap_free(lv_obj_get_user_data(base->root));
    }
    lv_card_destroy(instance);
}

void *toggle_create(lv_obj_t *parent, const char *entity_id, const char *title,
                    panel_action_cb_t cb, void *ctx)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_card_create_typed("toggle", parent, entity_id, title, cb, ctx));
    if (!inst) {
        return nullptr;
    }
    if (lv_obj_get_style_width(parent, LV_PART_MAIN) >= 400) {
        /* Wide toggle tile: the body switch is the control; hide the corner one. */
        if (inst->header_switch) {
            lv_obj_add_flag(inst->header_switch, LV_OBJ_FLAG_HIDDEN);
        }
        if (inst->controls) {
            lv_obj_t *sw = lv_switch_create(inst->controls);
            lv_obj_remove_flag(sw, LV_OBJ_FLAG_GESTURE_BUBBLE);
            lv_obj_set_ext_click_area(sw, 4);
            inst->switch_ctl = sw;
            lv_obj_set_size(sw, 120, 36);
            lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kHairline), LV_PART_MAIN);
            lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kSwitchOn), LV_PART_INDICATOR);
            lv_obj_set_style_bg_color(sw, lv_color_hex(panel_theme::kSurface), LV_PART_KNOB);
            lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_MAIN);
            lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_INDICATOR);
            lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_KNOB);
            lv_obj_set_style_pad_all(sw, 3, LV_PART_KNOB);
            lv_obj_set_style_width(sw, 26, LV_PART_KNOB);
            lv_obj_set_style_height(sw, 26, LV_PART_KNOB);
            lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_MAIN);
            lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
            lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_KNOB);
            lv_obj_set_style_border_width(sw, 1, LV_PART_KNOB);
            lv_obj_set_style_border_color(sw, lv_color_hex(panel_theme::kHairline), LV_PART_KNOB);
            lv_obj_add_event_cb(sw, toggle_changed, LV_EVENT_VALUE_CHANGED, inst);
        }
    }
    return inst;
}

void toggle_update(void *instance, const panel_entity_state_t *state)
{
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    lv_card_update(instance, state);
    if (inst && inst->switch_ctl && state) {
        if (state->is_on) {
            lv_obj_add_state(inst->switch_ctl, LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(inst->switch_ctl, LV_STATE_CHECKED);
        }
        if (state->online) {
            lv_obj_remove_state(inst->switch_ctl, LV_STATE_DISABLED);
        } else {
            lv_obj_add_state(inst->switch_ctl, LV_STATE_DISABLED);
        }
    }
}


void *bars_create(lv_obj_t *parent, const char *entity_id, const char *title,
                  panel_action_cb_t cb, void *ctx)
{
    lv_card_inst_t *base = static_cast<lv_card_inst_t *>(lv_card_create_typed("bars", parent, entity_id, title, cb, ctx));
    if (!base || !base->controls) {
        return base;
    }
    lv_obj_t *chart = lv_chart_create(base->controls);
    lv_obj_remove_flag(chart, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(chart, lv_pct(100),
                    lv_obj_get_style_width(parent, LV_PART_MAIN) >= 400 ? 44 : 26);
    lv_obj_set_style_bg_opa(chart, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(chart, 0, 0);
    lv_obj_set_style_pad_all(chart, 0, 0);
    lv_obj_set_style_pad_column(chart, 6, LV_PART_ITEMS);
    lv_obj_set_style_bg_color(chart, lv_color_hex(panel_theme::accent(panel_theme::Domain::Energy)), LV_PART_ITEMS);
    lv_obj_set_style_bg_opa(chart, LV_OPA_COVER, LV_PART_ITEMS);
    lv_obj_set_style_radius(chart, 4, LV_PART_ITEMS);
    lv_chart_set_type(chart, LV_CHART_TYPE_BAR);
    lv_chart_set_point_count(chart, 8);
    lv_chart_set_range(chart, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
    lv_chart_set_div_line_count(chart, 0, 0);
    lv_chart_series_t *series = lv_chart_add_series(chart, lv_color_hex(panel_theme::accent(panel_theme::Domain::Energy)), LV_CHART_AXIS_PRIMARY_Y);
    for (int32_t v : {
                22, 40, 18, 55, 30, 68, 44, 36
            }) {
        lv_chart_set_next_value(chart, series, v);
    }
    lv_obj_set_user_data(base->root, chart);
    return base;
}

void bars_update(void *instance, const panel_entity_state_t *state)
{
    auto *base = static_cast<lv_card_inst_t *>(instance);
    lv_card_update(instance, state);
    if (base && base->root && state) {
        lv_obj_t *chart = static_cast<lv_obj_t *>(lv_obj_get_user_data(base->root));
        if (chart) {
            lv_chart_series_t *series = lv_chart_get_series_next(chart, nullptr);
            if (series) {
                lv_chart_set_next_value(chart, series, clamp_value(state->primary_value, 0, 100));
            }
        }
    }
}


void *battery_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_card_create_typed("battery", p, e, t, cb, ctx));
    if (!inst) {
        return nullptr;
    }
    if (!inst->controls) {
        return inst;
    }
    lv_obj_t *bar = lv_bar_create(inst->controls);
    lv_obj_remove_flag(bar, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(bar, lv_pct(100), 8);
    lv_bar_set_range(bar, 0, 100);
    lv_bar_set_value(bar, 66, LV_ANIM_OFF);
    lv_obj_set_style_bg_opa(bar, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_bg_color(bar, lv_color_hex(panel_theme::accent(panel_theme::Domain::Battery)), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_radius(bar, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    lv_obj_set_user_data(inst->root, bar);
    return inst;
}

void battery_update(void *instance, const panel_entity_state_t *state)
{
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    lv_card_update(instance, state);
    if (inst && inst->root && state) {
        lv_obj_t *bar = static_cast<lv_obj_t *>(lv_obj_get_user_data(inst->root));
        if (bar) {
            lv_bar_set_value(bar, clamp_value(state->primary_value, 0, 100), LV_ANIM_OFF);
        }
    }
}


void *person_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    auto *inst = static_cast<lv_card_inst_t *>(lv_card_create_typed("person", p, e, t, cb, ctx));
    /* Presence dot is a mini-tile readout only; wide cards show state text. */
    if (inst && inst->controls && !slot_is_wide(inst)) {
        lv_obj_t *dot = lv_obj_create(inst->controls);
        lv_obj_set_size(dot, 12, 12);
        lv_obj_set_style_radius(dot, LV_RADIUS_CIRCLE, 0);
        lv_obj_set_style_bg_color(dot, lv_color_hex(panel_theme::accent(panel_theme::Domain::Person)), 0);
        lv_obj_remove_flag(dot, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, 0);
        lv_obj_set_style_border_width(dot, 0, 0);
        lv_obj_set_user_data(inst->root, dot);
    }
    return inst;
}


void *light_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("light", p, e, t, cb, ctx);
}
void *climate_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("climate", p, e, t, cb, ctx);
}
void *sensor_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("sensor", p, e, t, cb, ctx);
}
void *scene_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("scene", p, e, t, cb, ctx);
}
void *cover_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("cover", p, e, t, cb, ctx);
}
void *fan_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("fan", p, e, t, cb, ctx);
}
void *media_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("media", p, e, t, cb, ctx);
}
void *security_create(lv_obj_t *p, const char *e, const char *t, panel_action_cb_t cb, void *ctx)
{
    return lv_card_create_typed("security", p, e, t, cb, ctx);
}

} // namespace

const panel_card_ops_t kMetricLvgl = {metric_create, metric_update, lv_card_set_visible, lv_card_destroy_metric};
const panel_card_ops_t kToggleLvgl = {toggle_create, toggle_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kBarsLvgl = {bars_create, bars_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kBatteryLvgl = {battery_create, battery_update, lv_card_set_visible, lv_card_destroy};
void person_update(void *instance, const panel_entity_state_t *state)
{
    lv_card_update(instance, state);
    auto *inst = static_cast<lv_card_inst_t *>(instance);
    if (inst && inst->root && state) {
        lv_obj_t *dot = static_cast<lv_obj_t *>(lv_obj_get_user_data(inst->root));
        if (dot) {
            const uint32_t color = state->online && state->is_on
                                   ? panel_theme::accent(panel_theme::Domain::Person)
                                   : panel_theme::kInk3;
            lv_obj_set_style_bg_color(dot, lv_color_hex(color), 0);
        }
    }
}

const panel_card_ops_t kPersonLvgl = {person_create, person_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kLightLvgl = {light_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kClimateLvgl = {climate_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kSensorLvgl = {sensor_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kSceneLvgl = {scene_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kCoverLvgl = {cover_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kFanLvgl = {fan_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kMediaLvgl = {media_create, lv_card_update, lv_card_set_visible, lv_card_destroy};
const panel_card_ops_t kSecurityLvgl = {security_create, lv_card_update, lv_card_set_visible, lv_card_destroy};

#endif // PANEL_LVGL_UI
