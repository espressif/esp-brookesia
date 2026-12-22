/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file analytics_gen.c
 * @brief Analytics & settings screen (LVGL Pro generated-code conventions).
 */

#include "analytics_gen.h"
#ifdef LV_LVGL_H_INCLUDE_SIMPLE
#include "lvgl.h"
#else
#include "lvgl/lvgl.h"
#endif
#include "../../lvglpro_launcher.h"

#define COLOR_BG         0x0B1220
#define COLOR_BG_GRAD    0x111827
#define COLOR_CARD       0x141C2F
#define COLOR_CARD_ALT   0x18233A
#define COLOR_BORDER     0x263450
#define COLOR_TEXT       0xF8FAFC
#define COLOR_MUTED      0x94A3B8
#define COLOR_CYAN       0x22D3EE
#define COLOR_VIOLET     0x8B5CF6
#define COLOR_ORANGE     0xF59E0B
#define COLOR_GREEN      0x22C55E

static lv_obj_t *make_card(lv_obj_t *parent, const char *name, int32_t pad)
{
    lv_obj_t *card = lv_obj_create(parent);
    lv_obj_set_name(card, name);
    lv_obj_remove_flag(card, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(card, lv_color_hex(COLOR_CARD), 0);
    lv_obj_set_style_bg_opa(card, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(card, 14, 0);
    lv_obj_set_style_border_width(card, 1, 0);
    lv_obj_set_style_border_color(card, lv_color_hex(COLOR_BORDER), 0);
    lv_obj_set_style_shadow_width(card, 12, 0);
    lv_obj_set_style_shadow_opa(card, 45, 0);
    lv_obj_set_style_shadow_color(card, lv_color_hex(0x000000), 0);
    lv_obj_set_style_pad_all(card, pad, 0);
    lv_obj_set_style_pad_row(card, 6, 0);
    lv_obj_set_style_pad_column(card, 8, 0);
    return card;
}

static lv_obj_t *make_label(lv_obj_t *parent, const char *name, const char *text,
                            const lv_font_t *font, uint32_t color)
{
    lv_obj_t *label = lv_label_create(parent);
    if (name) {
        lv_obj_set_name(label, name);
    }
    lv_label_set_text(label, text);
    lv_obj_set_style_text_font(label, font, 0);
    lv_obj_set_style_text_color(label, lv_color_hex(color), 0);
    return label;
}

static lv_obj_t *make_row(lv_obj_t *parent, int32_t height)
{
    lv_obj_t *row = lv_obj_create(parent);
    lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(row, lv_pct(100));
    lv_obj_set_height(row, height);
    lv_obj_set_style_bg_opa(row, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(row, 0, 0);
    lv_obj_set_style_pad_all(row, 0, 0);
    lv_obj_set_style_pad_column(row, 8, 0);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    return row;
}

static void make_switch_row(lv_obj_t *parent, const char *name,
                            const char *switch_name, const char *text,
                            lv_subject_t *subject, uint32_t accent)
{
    lv_obj_t *row = lv_obj_create(parent);
    lv_obj_set_name(row, name);
    lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(row, lv_pct(100));
    lv_obj_set_height(row, 32);
    lv_obj_set_style_bg_color(row, lv_color_hex(COLOR_CARD_ALT), 0);
    lv_obj_set_style_bg_opa(row, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(row, 10, 0);
    lv_obj_set_style_border_width(row, 1, 0);
    lv_obj_set_style_border_color(row, lv_color_hex(0x2D3D5C), 0);
    lv_obj_set_style_pad_left(row, 10, 0);
    lv_obj_set_style_pad_right(row, 8, 0);
    lv_obj_set_style_pad_top(row, 0, 0);
    lv_obj_set_style_pad_bottom(row, 0, 0);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_label(row, NULL, text, &lv_font_montserrat_14, COLOR_TEXT);

    lv_obj_t *sw = lv_switch_create(row);
    lv_obj_set_name(sw, switch_name);
    lv_obj_set_width(sw, 44);
    lv_obj_set_height(sw, 24);
    lv_obj_set_style_pad_all(sw, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw, lv_color_hex(0x2A3654), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_border_width(sw, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw, lv_color_hex(accent), LV_PART_INDICATOR | LV_STATE_CHECKED);
    lv_obj_set_style_bg_opa(sw, LV_OPA_TRANSP, LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_INDICATOR | LV_STATE_CHECKED);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(sw, lv_color_hex(COLOR_TEXT), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(sw, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_all(sw, -4, LV_PART_KNOB);
    lv_obj_set_style_shadow_width(sw, 4, LV_PART_KNOB);
    lv_obj_set_style_shadow_opa(sw, 60, LV_PART_KNOB);
    lv_obj_set_style_shadow_color(sw, lv_color_hex(0x000000), LV_PART_KNOB);
    lv_obj_bind_checked(sw, subject);
}

lv_obj_t *analytics_create(void)
{
    LV_TRACE_OBJ_CREATE("begin");

    lv_obj_t *screen = lv_obj_create(NULL);
    lv_obj_set_name_static(screen, "analytics_#");
    lv_obj_set_name(screen, "analytics");
    lv_obj_remove_flag(screen, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(screen, lv_color_hex(COLOR_BG), 0);
    lv_obj_set_style_bg_grad_color(screen, lv_color_hex(COLOR_BG_GRAD), 0);
    lv_obj_set_style_bg_grad_dir(screen, LV_GRAD_DIR_VER, 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    lv_obj_set_style_pad_all(screen, 16, 0);
    lv_obj_set_style_pad_row(screen, 12, 0);
    lv_obj_set_flex_flow(screen, LV_FLEX_FLOW_COLUMN);

    /* ---------------- Header ---------------- */
    lv_obj_t *header = lv_obj_create(screen);
    lv_obj_set_name(header, "header");
    lv_obj_remove_flag(header, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(header, lv_pct(100));
    lv_obj_set_height(header, 50);
    lv_obj_set_style_bg_opa(header, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(header, 0, 0);
    lv_obj_set_style_pad_all(header, 0, 0);
    lv_obj_set_flex_flow(header, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t *header_left = lv_obj_create(header);
    lv_obj_remove_flag(header_left, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(header_left, LV_SIZE_CONTENT);
    lv_obj_set_height(header_left, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(header_left, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(header_left, 0, 0);
    lv_obj_set_style_pad_all(header_left, 0, 0);
    lv_obj_set_style_pad_column(header_left, 12, 0);
    lv_obj_set_flex_flow(header_left, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header_left, LV_FLEX_ALIGN_START,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t *back = lv_button_create(header_left);
    lv_obj_set_name(back, "btn_back");
    lv_obj_remove_flag(back, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(back, 42);
    lv_obj_set_height(back, 42);
    lv_obj_set_style_bg_color(back, lv_color_hex(0x16243C), 0);
    lv_obj_set_style_bg_opa(back, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(back, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(back, 1, 0);
    lv_obj_set_style_border_color(back, lv_color_hex(0x334155), 0);
    lv_obj_set_style_shadow_width(back, 8, 0);
    lv_obj_set_style_shadow_offset_y(back, 2, 0);
    lv_obj_set_style_shadow_opa(back, 70, 0);
    lv_obj_set_style_shadow_color(back, lv_color_hex(0x000000), 0);
    lv_obj_set_style_bg_color(back, lv_color_hex(0x0E7490),
                              LV_PART_MAIN | LV_STATE_PRESSED);
    lv_obj_set_style_border_color(back, lv_color_hex(COLOR_CYAN),
                                  LV_PART_MAIN | LV_STATE_PRESSED);
    lv_obj_set_style_pad_all(back, 0, 0);
    lv_obj_set_flex_flow(back, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(back, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);
    make_label(back, "back_icon", LV_SYMBOL_LEFT,
               &lv_font_montserrat_20, COLOR_CYAN);
    lv_obj_add_event_cb(back, go_home_cb, LV_EVENT_CLICKED, NULL);

    lv_obj_t *title_col = lv_obj_create(header_left);
    lv_obj_remove_flag(title_col, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(title_col, LV_SIZE_CONTENT);
    lv_obj_set_height(title_col, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(title_col, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(title_col, 0, 0);
    lv_obj_set_style_pad_all(title_col, 0, 0);
    lv_obj_set_style_pad_row(title_col, 0, 0);
    lv_obj_set_flex_flow(title_col, LV_FLEX_FLOW_COLUMN);
    make_label(title_col, "title", "Analytics", &lv_font_montserrat_24, COLOR_TEXT);
    make_label(title_col, "subtitle", "Climate & energy monitor",
               &lv_font_montserrat_14, COLOR_MUTED);

    lv_obj_t *live = lv_obj_create(header);
    lv_obj_remove_flag(live, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(live, LV_SIZE_CONTENT);
    lv_obj_set_height(live, 32);
    lv_obj_set_style_bg_color(live, lv_color_hex(0x0F2E2A), 0);
    lv_obj_set_style_bg_opa(live, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(live, 1, 0);
    lv_obj_set_style_border_color(live, lv_color_hex(0x1F5C4D), 0);
    lv_obj_set_style_radius(live, 16, 0);
    lv_obj_set_style_pad_left(live, 10, 0);
    lv_obj_set_style_pad_right(live, 12, 0);
    lv_obj_set_style_pad_top(live, 0, 0);
    lv_obj_set_style_pad_bottom(live, 0, 0);
    lv_obj_set_style_pad_column(live, 7, 0);
    lv_obj_set_flex_flow(live, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(live, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);
    lv_obj_t *live_dot = lv_obj_create(live);
    lv_obj_remove_flag(live_dot, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(live_dot, 8);
    lv_obj_set_height(live_dot, 8);
    lv_obj_set_style_radius(live_dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_color(live_dot, lv_color_hex(COLOR_GREEN), 0);
    lv_obj_set_style_bg_opa(live_dot, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(live_dot, 0, 0);
    make_label(live, "live_text", "Live telemetry",
               &lv_font_montserrat_14, 0x86EFAC);

    /* ---------------- Chart card ---------------- */
    lv_obj_t *chart_card = make_card(screen, "chart_card", 14);
    lv_obj_set_width(chart_card, lv_pct(100));
    lv_obj_set_height(chart_card, 0);
    lv_obj_set_flex_grow(chart_card, 1);
    lv_obj_set_flex_flow(chart_card, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *chart_head = make_row(chart_card, LV_SIZE_CONTENT);
    make_label(chart_head, "chart_title", "ENERGY & CLIMATE",
               &lv_font_montserrat_14, COLOR_CYAN);
    lv_obj_t *legend = lv_obj_create(chart_head);
    lv_obj_remove_flag(legend, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(legend, LV_SIZE_CONTENT);
    lv_obj_set_height(legend, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(legend, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(legend, 0, 0);
    lv_obj_set_style_pad_all(legend, 0, 0);
    lv_obj_set_style_pad_column(legend, 12, 0);
    lv_obj_set_flex_flow(legend, LV_FLEX_FLOW_ROW);
    make_label(legend, "legend_hum", "Humidity", &lv_font_montserrat_14, COLOR_CYAN);
    make_label(legend, "legend_air", "Air quality", &lv_font_montserrat_14, COLOR_VIOLET);

    lv_obj_t *chart = lv_chart_create(chart_card);
    lv_obj_set_name(chart, "climate_chart");
    lv_obj_set_width(chart, lv_pct(100));
    lv_obj_set_height(chart, 0);
    lv_obj_set_flex_grow(chart, 1);
    lv_chart_set_type(chart, LV_CHART_TYPE_LINE);
    lv_chart_set_point_count(chart, 12);
    lv_chart_set_axis_range(chart, LV_CHART_AXIS_PRIMARY_Y, 0, 100);
    lv_chart_set_div_line_count(chart, 4, 6);
    lv_obj_set_style_bg_opa(chart, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(chart, 0, 0);
    lv_obj_set_style_pad_all(chart, 0, 0);
    lv_obj_set_style_line_width(chart, 2, LV_PART_ITEMS);
    lv_obj_set_style_line_color(chart, lv_color_hex(0x1E2B45), LV_PART_MAIN);
    lv_obj_set_style_line_width(chart, 1, LV_PART_MAIN);
    lv_obj_set_style_line_color(chart, lv_color_hex(COLOR_CYAN), LV_PART_ITEMS);
    lv_chart_series_t *hum_series = lv_chart_add_series(
                                        chart, lv_color_hex(COLOR_CYAN), LV_CHART_AXIS_PRIMARY_Y);
    lv_chart_series_t *air_series = lv_chart_add_series(
                                        chart, lv_color_hex(COLOR_VIOLET), LV_CHART_AXIS_PRIMARY_Y);
    static const int32_t hum_vals[] = {58, 60, 62, 61, 59, 57, 56, 58, 60, 63, 62, 61};
    static const int32_t air_vals[] = {42, 45, 48, 44, 41, 39, 43, 47, 49, 46, 44, 42};
    lv_chart_set_series_values(chart, hum_series, hum_vals, 12);
    lv_chart_set_series_values(chart, air_series, air_vals, 12);

    lv_obj_t *chart_foot = make_row(chart_card, LV_SIZE_CONTENT);
    make_label(chart_foot, "chart_window", "Last 12 hours",
               &lv_font_montserrat_14, COLOR_MUTED);
    make_label(chart_foot, "chart_peak", "Peak 63% / 49",
               &lv_font_montserrat_14, COLOR_ORANGE);

    /* ---------------- Bottom row ---------------- */
    lv_obj_t *bottom = lv_obj_create(screen);
    lv_obj_set_name(bottom, "bottom_row");
    lv_obj_remove_flag(bottom, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(bottom, lv_pct(100));
    lv_obj_set_height(bottom, 170);
    lv_obj_set_style_bg_opa(bottom, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(bottom, 0, 0);
    lv_obj_set_style_pad_all(bottom, 0, 0);
    lv_obj_set_style_pad_column(bottom, 12, 0);
    lv_obj_set_flex_flow(bottom, LV_FLEX_FLOW_ROW);

    lv_obj_t *card_targets = make_card(bottom, "card_targets", 12);
    lv_obj_set_width(card_targets, lv_pct(46));
    lv_obj_set_height(card_targets, lv_pct(100));
    lv_obj_set_flex_flow(card_targets, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(card_targets, 4, 0);
    make_label(card_targets, "targets_title", "COMFORT TARGETS",
               &lv_font_montserrat_14, COLOR_CYAN);

    lv_obj_t *temp_group = lv_obj_create(card_targets);
    lv_obj_set_name(temp_group, "temp_group");
    lv_obj_remove_flag(temp_group, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(temp_group, lv_pct(100));
    lv_obj_set_height(temp_group, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(temp_group, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(temp_group, 0, 0);
    lv_obj_set_style_pad_all(temp_group, 0, 0);
    lv_obj_set_style_pad_row(temp_group, 4, 0);
    lv_obj_set_flex_flow(temp_group, LV_FLEX_FLOW_COLUMN);
    lv_obj_t *temp_head = make_row(temp_group, LV_SIZE_CONTENT);
    make_label(temp_head, NULL, "Temp setpoint", &lv_font_montserrat_14, COLOR_TEXT);
    lv_obj_t *temp_val = make_label(temp_head, "temp_setpoint_value", "",
                                    &lv_font_montserrat_14, COLOR_ORANGE);
    lv_label_bind_text(temp_val, &subject_temp, "%d C");
    lv_obj_t *temp_slider = lv_slider_create(temp_group);
    lv_obj_set_name(temp_slider, "temp_slider");
    lv_obj_set_width(temp_slider, lv_pct(100));
    lv_obj_set_height(temp_slider, 8);
    lv_slider_set_range(temp_slider, 16, 32);
    lv_obj_set_style_bg_color(temp_slider, lv_color_hex(0x24324D), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(temp_slider, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(temp_slider, 4, LV_PART_MAIN);
    lv_obj_set_style_bg_color(temp_slider, lv_color_hex(COLOR_ORANGE), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(temp_slider, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(temp_slider, 4, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(temp_slider, lv_color_hex(COLOR_TEXT), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(temp_slider, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(temp_slider, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_all(temp_slider, 3, LV_PART_KNOB);
    lv_slider_bind_value(temp_slider, &subject_temp);

    make_switch_row(card_targets, "fan_boost_row", "fan_boost_switch",
                    "Fan boost", &subject_boost, COLOR_CYAN);
    make_switch_row(card_targets, "eco_row", "eco_switch",
                    "Eco mode", &subject_eco, COLOR_GREEN);
    make_label(card_targets, "targets_hint", "Changes apply live to dashboard",
               &lv_font_montserrat_14, COLOR_MUTED);

    lv_obj_t *card_device = make_card(bottom, "card_device", 12);
    lv_obj_set_flex_grow(card_device, 1);
    lv_obj_set_height(card_device, lv_pct(100));
    lv_obj_set_flex_flow(card_device, LV_FLEX_FLOW_COLUMN);
    make_label(card_device, "device_title", "DEVICE SNAPSHOT",
               &lv_font_montserrat_14, COLOR_CYAN);

    lv_obj_t *table = lv_table_create(card_device);
    lv_obj_set_name(table, "device_table");
    lv_obj_set_width(table, lv_pct(100));
    lv_obj_set_height(table, 0);
    lv_obj_set_flex_grow(table, 1);
    lv_obj_set_style_bg_opa(table, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(table, 0, 0);
    lv_obj_set_style_pad_all(table, 0, 0);
    lv_obj_set_style_bg_opa(table, LV_OPA_TRANSP, LV_PART_ITEMS);
    lv_obj_set_style_border_width(table, 0, LV_PART_ITEMS);
    lv_obj_set_style_pad_all(table, 3, LV_PART_ITEMS);
    lv_obj_set_style_text_font(table, &lv_font_montserrat_14, LV_PART_ITEMS);
    lv_obj_set_style_text_color(table, lv_color_hex(0xE2E8F0), LV_PART_ITEMS);
    lv_table_set_column_count(table, 2);
    lv_table_set_row_count(table, 4);
    lv_table_set_column_width(table, 0, 126);
    lv_table_set_column_width(table, 1, 236);
    lv_table_set_cell_value(table, 0, 0, "Framework");
    lv_table_set_cell_value(table, 0, 1, "esp-brookesia");
    lv_table_set_cell_value(table, 1, 0, "LVGL runtime");
    lv_table_set_cell_value(table, 1, 1, "9.5.0 / RGB565");
    lv_table_set_cell_value(table, 2, 0, "UI project");
    lv_table_set_cell_value(table, 2, 1, "LVGL Pro 9.5 export");
    lv_table_set_cell_value(table, 3, 0, "Screens");
    lv_table_set_cell_value(table, 3, 1, "home + analytics");

    LV_TRACE_OBJ_CREATE("finished");
    return screen;
}
