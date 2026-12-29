/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file home_gen.c
 * @brief Home dashboard screen (LVGL Pro generated-code conventions).
 */

#include "home_gen.h"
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
#define COLOR_RED        0xEF4444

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

static lv_obj_t *make_button(lv_obj_t *parent, const char *name, const char *text,
                             uint32_t bg, uint32_t fg, lv_event_cb_t cb)
{
    lv_obj_t *btn = lv_button_create(parent);
    lv_obj_set_name(btn, name);
    lv_obj_remove_flag(btn, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(btn, lv_color_hex(bg), 0);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(btn, 9, 0);
    lv_obj_set_style_border_width(btn, 1, 0);
    lv_obj_set_style_border_color(btn, lv_color_hex(COLOR_BORDER), 0);
    lv_obj_set_style_shadow_width(btn, 0, 0);
    lv_obj_set_style_bg_color(btn, lv_color_hex(0x22314D),
                              LV_PART_MAIN | LV_STATE_PRESSED);
    lv_obj_set_style_pad_all(btn, 0, 0);
    lv_obj_set_flex_flow(btn, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(btn, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);
    lv_obj_t *label = make_label(btn, NULL, text, &lv_font_montserrat_14, fg);
    char label_name[64];
    lv_snprintf(label_name, sizeof(label_name), "%s_label", name);
    lv_obj_set_name(label, label_name);
    if (cb) {
        lv_obj_add_event_cb(btn, cb, LV_EVENT_CLICKED, NULL);
    }
    return btn;
}

static lv_obj_t *make_slider_card_row(lv_obj_t *parent, const char *name,
                                      const char *title, lv_subject_t *subject,
                                      int32_t min, int32_t max, uint32_t accent)
{
    lv_obj_t *group = lv_obj_create(parent);
    lv_obj_set_name(group, name);
    lv_obj_remove_flag(group, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(group, lv_pct(100));
    lv_obj_set_height(group, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(group, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(group, 0, 0);
    lv_obj_set_style_pad_all(group, 0, 0);
    lv_obj_set_style_pad_row(group, 4, 0);
    lv_obj_set_flex_flow(group, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *head = lv_obj_create(group);
    lv_obj_remove_flag(head, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(head, lv_pct(100));
    lv_obj_set_height(head, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(head, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(head, 0, 0);
    lv_obj_set_style_pad_all(head, 0, 0);
    lv_obj_set_flex_flow(head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(head, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    make_label(head, NULL, title, &lv_font_montserrat_14, COLOR_TEXT);
    lv_obj_t *value = make_label(head, "value", "", &lv_font_montserrat_14, accent);
    lv_label_bind_text(value, subject, "%d%%");

    lv_obj_t *slider = lv_slider_create(group);
    lv_obj_set_name(slider, "slider");
    lv_obj_set_width(slider, lv_pct(100));
    lv_obj_set_height(slider, 8);
    lv_slider_set_range(slider, min, max);
    lv_obj_set_style_bg_color(slider, lv_color_hex(0x24324D), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(slider, 4, LV_PART_MAIN);
    lv_obj_set_style_bg_color(slider, lv_color_hex(accent), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(slider, 4, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(slider, lv_color_hex(COLOR_TEXT), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(slider, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(slider, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_all(slider, 3, LV_PART_KNOB);
    lv_slider_bind_value(slider, subject);
    return slider;
}

lv_obj_t *home_create(void)
{
    LV_TRACE_OBJ_CREATE("begin");

    lv_obj_t *screen = lv_obj_create(NULL);
    lv_obj_set_name_static(screen, "home_#");
    lv_obj_set_name(screen, "home");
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

    lv_obj_t *brand = lv_obj_create(header);
    lv_obj_remove_flag(brand, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(brand, LV_SIZE_CONTENT);
    lv_obj_set_height(brand, 50);
    lv_obj_set_style_bg_opa(brand, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(brand, 0, 0);
    lv_obj_set_style_pad_all(brand, 0, 0);
    lv_obj_set_style_pad_column(brand, 12, 0);
    lv_obj_set_flex_flow(brand, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(brand, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);

    lv_obj_t *logo = lv_image_create(brand);
    lv_obj_set_name(logo, "logo");
    lv_image_set_src(logo, img_logo);
    lv_obj_set_width(logo, 46);
    lv_obj_set_height(logo, 46);

    lv_obj_t *brand_text = lv_obj_create(brand);
    lv_obj_remove_flag(brand_text, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(brand_text, LV_SIZE_CONTENT);
    lv_obj_set_height(brand_text, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(brand_text, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(brand_text, 0, 0);
    lv_obj_set_style_pad_all(brand_text, 0, 0);
    lv_obj_set_style_pad_row(brand_text, 0, 0);
    lv_obj_set_flex_flow(brand_text, LV_FLEX_FLOW_COLUMN);
    make_label(brand_text, "title", "AURORA HOME", &lv_font_montserrat_24, COLOR_TEXT);
    make_label(brand_text, "subtitle", "Smart Environment Dashboard",
               &lv_font_montserrat_14, COLOR_MUTED);

    lv_obj_t *online = lv_obj_create(header);
    lv_obj_set_name(online, "online_badge");
    lv_obj_remove_flag(online, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(online, LV_SIZE_CONTENT);
    lv_obj_set_height(online, 34);
    lv_obj_set_style_bg_color(online, lv_color_hex(0x0F2E2A), 0);
    lv_obj_set_style_bg_opa(online, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(online, 1, 0);
    lv_obj_set_style_border_color(online, lv_color_hex(0x1F5C4D), 0);
    lv_obj_set_style_radius(online, 17, 0);
    lv_obj_set_style_pad_all(online, 8, 0);
    lv_obj_set_style_pad_column(online, 8, 0);
    lv_obj_set_flex_flow(online, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(online, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);
    lv_obj_t *dot = lv_obj_create(online);
    lv_obj_remove_flag(dot, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(dot, 8);
    lv_obj_set_height(dot, 8);
    lv_obj_set_style_radius(dot, 4, 0);
    lv_obj_set_style_bg_color(dot, lv_color_hex(COLOR_GREEN), 0);
    lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(dot, 0, 0);
    make_label(online, "online_text", "All systems online",
               &lv_font_montserrat_14, 0x86EFAC);

    /* ---------------- Hero cards ---------------- */
    lv_obj_t *hero = lv_obj_create(screen);
    lv_obj_set_name(hero, "hero_cards");
    lv_obj_remove_flag(hero, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(hero, lv_pct(100));
    lv_obj_set_height(hero, 146);
    lv_obj_set_style_bg_opa(hero, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(hero, 0, 0);
    lv_obj_set_style_pad_all(hero, 0, 0);
    lv_obj_set_style_pad_column(hero, 12, 0);
    lv_obj_set_flex_flow(hero, LV_FLEX_FLOW_ROW);

    lv_obj_t *card_climate = make_card(hero, "card_climate", 12);
    lv_obj_set_width(card_climate, lv_pct(34));
    lv_obj_set_height(card_climate, lv_pct(100));
    lv_obj_set_style_pad_column(card_climate, 12, 0);
    lv_obj_set_flex_flow(card_climate, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(card_climate, LV_FLEX_ALIGN_START,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);

    lv_obj_t *temp_arc = lv_arc_create(card_climate);
    lv_obj_set_name(temp_arc, "temp_arc");
    lv_obj_set_width(temp_arc, 96);
    lv_obj_set_height(temp_arc, 96);
    lv_arc_set_bg_angles(temp_arc, 135, 45);
    lv_arc_set_range(temp_arc, 16, 32);
    lv_obj_set_style_arc_width(temp_arc, 9, LV_PART_MAIN);
    lv_obj_set_style_arc_color(temp_arc, lv_color_hex(0x243350), LV_PART_MAIN);
    lv_obj_set_style_arc_width(temp_arc, 9, LV_PART_INDICATOR);
    lv_obj_set_style_arc_color(temp_arc, lv_color_hex(COLOR_ORANGE), LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(temp_arc, lv_color_hex(COLOR_ORANGE), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(temp_arc, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_radius(temp_arc, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_set_style_pad_all(temp_arc, 1, LV_PART_KNOB);
    lv_arc_bind_value(temp_arc, &subject_temp);
    lv_obj_t *temp_value = make_label(temp_arc, "temp_value", "",
                                      &lv_font_montserrat_20, COLOR_TEXT);
    lv_obj_center(temp_value);
    lv_label_bind_text(temp_value, &subject_temp, "%d C");

    lv_obj_t *climate_info = lv_obj_create(card_climate);
    lv_obj_remove_flag(climate_info, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_flex_grow(climate_info, 1);
    lv_obj_set_height(climate_info, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(climate_info, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(climate_info, 0, 0);
    lv_obj_set_style_pad_all(climate_info, 0, 0);
    lv_obj_set_style_pad_row(climate_info, 2, 0);
    lv_obj_set_flex_flow(climate_info, LV_FLEX_FLOW_COLUMN);
    make_label(climate_info, "climate_kicker", "CLIMATE",
               &lv_font_montserrat_14, COLOR_ORANGE);
    make_label(climate_info, "climate_title", "Living Room",
               &lv_font_montserrat_16, COLOR_TEXT);
    make_label(climate_info, "climate_humidity", "",
               &lv_font_montserrat_14, COLOR_MUTED);
    lv_obj_t *hum_label = lv_obj_get_child(climate_info,
                                           lv_obj_get_child_count(climate_info) - 1);
    lv_label_bind_text(hum_label, &subject_humidity, "Humidity %d%%");

    lv_obj_t *card_air = make_card(hero, "card_air", 12);
    lv_obj_set_flex_grow(card_air, 1);
    lv_obj_set_height(card_air, lv_pct(100));
    lv_obj_set_flex_flow(card_air, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(card_air, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    make_label(card_air, "air_kicker", "AIR QUALITY",
               &lv_font_montserrat_14, COLOR_CYAN);
    lv_obj_t *aqi_value = make_label(card_air, "aqi_value", "",
                                     &lv_font_montserrat_24, COLOR_TEXT);
    lv_label_bind_text(aqi_value, &subject_air, "AQI %d");
    make_label(card_air, "air_hint", "PM2.5 12 ug/m3 - Good",
               &lv_font_montserrat_14, COLOR_MUTED);
    lv_obj_t *air_bar = lv_bar_create(card_air);
    lv_obj_set_name(air_bar, "air_bar");
    lv_obj_set_width(air_bar, lv_pct(100));
    lv_obj_set_height(air_bar, 9);
    lv_bar_set_range(air_bar, 0, 100);
    lv_obj_set_style_bg_color(air_bar, lv_color_hex(0x24324D), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(air_bar, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(air_bar, 5, LV_PART_MAIN);
    lv_obj_set_style_bg_color(air_bar, lv_color_hex(COLOR_GREEN), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(air_bar, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(air_bar, 5, LV_PART_INDICATOR);
    lv_bar_bind_value(air_bar, &subject_air);

    lv_obj_t *card_energy = make_card(hero, "card_energy", 12);
    lv_obj_set_flex_grow(card_energy, 1);
    lv_obj_set_height(card_energy, lv_pct(100));
    lv_obj_set_flex_flow(card_energy, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(card_energy, 2, 0);
    make_label(card_energy, "energy_kicker", "ENERGY TODAY",
               &lv_font_montserrat_14, COLOR_VIOLET);
    make_label(card_energy, "energy_value", "1.8 kW",
               &lv_font_montserrat_20, COLOR_TEXT);
    lv_obj_t *energy_chart = lv_chart_create(card_energy);
    lv_obj_set_name(energy_chart, "energy_chart");
    lv_obj_set_width(energy_chart, lv_pct(100));
    lv_obj_set_height(energy_chart, 46);
    lv_chart_set_type(energy_chart, LV_CHART_TYPE_LINE);
    lv_chart_set_point_count(energy_chart, 8);
    lv_chart_set_axis_range(energy_chart, LV_CHART_AXIS_PRIMARY_Y, 0, 40);
    lv_chart_series_t *energy_series = lv_chart_add_series(
                                           energy_chart, lv_color_hex(COLOR_CYAN), LV_CHART_AXIS_PRIMARY_Y);
    static const int32_t energy_vals[] = {12, 16, 14, 22, 19, 28, 24, 31};
    lv_chart_set_series_values(energy_chart, energy_series, energy_vals, 8);
    lv_obj_set_style_bg_opa(energy_chart, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(energy_chart, 0, 0);
    lv_obj_set_style_pad_all(energy_chart, 0, 0);
    lv_obj_set_style_line_width(energy_chart, 2, LV_PART_ITEMS);
    lv_chart_set_div_line_count(energy_chart, 0, 0);
    make_label(card_energy, "energy_hint", "12.4 kWh total",
               &lv_font_montserrat_14, COLOR_MUTED);

    /* ---------------- Lower row ---------------- */
    lv_obj_t *lower = lv_obj_create(screen);
    lv_obj_set_name(lower, "lower_row");
    lv_obj_remove_flag(lower, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(lower, lv_pct(100));
    lv_obj_set_height(lower, 0);
    lv_obj_set_flex_grow(lower, 1);
    lv_obj_set_style_bg_opa(lower, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(lower, 0, 0);
    lv_obj_set_style_pad_all(lower, 0, 0);
    lv_obj_set_style_pad_column(lower, 12, 0);
    lv_obj_set_flex_flow(lower, LV_FLEX_FLOW_ROW);

    lv_obj_t *card_controls = make_card(lower, "card_controls", 12);
    lv_obj_set_width(card_controls, lv_pct(48));
    lv_obj_set_height(card_controls, lv_pct(100));
    lv_obj_set_style_pad_row(card_controls, 6, 0);
    lv_obj_set_flex_flow(card_controls, LV_FLEX_FLOW_COLUMN);
    make_label(card_controls, "controls_kicker", "QUICK CONTROLS",
               &lv_font_montserrat_14, COLOR_CYAN);
    lv_obj_t *brightness_slider = make_slider_card_row(
                                      card_controls, "brightness_group", "Brightness",
                                      &subject_brightness, 10, 100, COLOR_CYAN);
    lv_obj_set_name(brightness_slider, "brightness_slider");
    lv_obj_t *volume_slider = make_slider_card_row(
                                  card_controls, "volume_group", "Volume",
                                  &subject_volume, 0, 100, COLOR_VIOLET);
    lv_obj_set_name(volume_slider, "volume_slider");

    lv_obj_t *toggle_row = lv_obj_create(card_controls);
    lv_obj_remove_flag(toggle_row, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(toggle_row, lv_pct(100));
    lv_obj_set_height(toggle_row, 34);
    lv_obj_set_style_bg_opa(toggle_row, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(toggle_row, 0, 0);
    lv_obj_set_style_pad_all(toggle_row, 0, 0);
    lv_obj_set_style_pad_column(toggle_row, 8, 0);
    lv_obj_set_flex_flow(toggle_row, LV_FLEX_FLOW_ROW);
    lv_obj_t *btn_lights = make_button(toggle_row, "btn_lights", "Lights",
                                       COLOR_CARD_ALT, COLOR_MUTED, NULL);
    lv_obj_set_flex_grow(btn_lights, 1);
    lv_obj_set_height(btn_lights, lv_pct(100));
    lv_obj_add_flag(btn_lights, LV_OBJ_FLAG_CHECKABLE);
    lv_obj_set_style_bg_color(btn_lights, lv_color_hex(COLOR_CYAN),
                              LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_set_style_border_color(btn_lights, lv_color_hex(COLOR_CYAN),
                                  LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_set_style_text_color(btn_lights, lv_color_hex(COLOR_BG),
                                LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_t *lights_label = lv_obj_get_child(btn_lights, 0);
    if (lights_label) {
        lv_obj_set_style_text_color(lights_label, lv_color_hex(COLOR_BG),
                                    LV_PART_MAIN | LV_STATE_CHECKED);
    }
    lv_obj_bind_checked(btn_lights, &subject_lights);
    if (lights_label) {
        lv_obj_bind_checked(lights_label, &subject_lights);
    }
    lv_obj_t *btn_eco = make_button(toggle_row, "btn_eco", "Eco Mode",
                                    COLOR_CARD_ALT, COLOR_MUTED, NULL);
    lv_obj_set_flex_grow(btn_eco, 1);
    lv_obj_set_height(btn_eco, lv_pct(100));
    lv_obj_add_flag(btn_eco, LV_OBJ_FLAG_CHECKABLE);
    lv_obj_set_style_bg_color(btn_eco, lv_color_hex(COLOR_GREEN),
                              LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_set_style_border_color(btn_eco, lv_color_hex(COLOR_GREEN),
                                  LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_set_style_text_color(btn_eco, lv_color_hex(COLOR_BG),
                                LV_PART_MAIN | LV_STATE_CHECKED);
    lv_obj_t *eco_label = lv_obj_get_child(btn_eco, 0);
    if (eco_label) {
        lv_obj_set_style_text_color(eco_label, lv_color_hex(COLOR_BG),
                                    LV_PART_MAIN | LV_STATE_CHECKED);
    }
    lv_obj_bind_checked(btn_eco, &subject_eco);
    if (eco_label) {
        lv_obj_bind_checked(eco_label, &subject_eco);
    }

    lv_obj_t *card_scenes = make_card(lower, "card_scenes", 12);
    lv_obj_set_flex_grow(card_scenes, 1);
    lv_obj_set_height(card_scenes, lv_pct(100));
    lv_obj_set_style_pad_row(card_scenes, 6, 0);
    lv_obj_set_flex_flow(card_scenes, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *scenes_head = lv_obj_create(card_scenes);
    lv_obj_remove_flag(scenes_head, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(scenes_head, lv_pct(100));
    lv_obj_set_height(scenes_head, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(scenes_head, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(scenes_head, 0, 0);
    lv_obj_set_style_pad_all(scenes_head, 0, 0);
    lv_obj_set_flex_flow(scenes_head, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(scenes_head, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_label(scenes_head, "scenes_kicker", "SCENES",
               &lv_font_montserrat_14, COLOR_CYAN);
    lv_obj_t *scene_status = make_label(scenes_head, "scene_status", "Ambient",
                                        &lv_font_montserrat_14, COLOR_ORANGE);
    lv_label_bind_text(scene_status, &subject_scene, NULL);

    lv_obj_t *scene_row1 = lv_obj_create(card_scenes);
    lv_obj_remove_flag(scene_row1, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(scene_row1, lv_pct(100));
    lv_obj_set_flex_grow(scene_row1, 1);
    lv_obj_set_style_bg_opa(scene_row1, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(scene_row1, 0, 0);
    lv_obj_set_style_pad_all(scene_row1, 0, 0);
    lv_obj_set_style_pad_column(scene_row1, 8, 0);
    lv_obj_set_flex_flow(scene_row1, LV_FLEX_FLOW_ROW);
    lv_obj_t *btn_party = make_button(scene_row1, "btn_party", "Party",
                                      0x3A1D4A, 0xF0ABFC, scene_party_cb);
    lv_obj_set_flex_grow(btn_party, 1);
    lv_obj_set_height(btn_party, lv_pct(100));
    lv_obj_set_style_border_color(btn_party, lv_color_hex(COLOR_VIOLET), 0);
    lv_obj_t *btn_movie = make_button(scene_row1, "btn_movie", "Movie",
                                      0x1E293B, 0x93C5FD, scene_movie_cb);
    lv_obj_set_flex_grow(btn_movie, 1);
    lv_obj_set_height(btn_movie, lv_pct(100));
    lv_obj_set_style_border_color(btn_movie, lv_color_hex(0x3B82F6), 0);

    lv_obj_t *scene_row2 = lv_obj_create(card_scenes);
    lv_obj_remove_flag(scene_row2, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(scene_row2, lv_pct(100));
    lv_obj_set_flex_grow(scene_row2, 1);
    lv_obj_set_style_bg_opa(scene_row2, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(scene_row2, 0, 0);
    lv_obj_set_style_pad_all(scene_row2, 0, 0);
    lv_obj_set_style_pad_column(scene_row2, 8, 0);
    lv_obj_set_flex_flow(scene_row2, LV_FLEX_FLOW_ROW);
    lv_obj_t *btn_focus = make_button(scene_row2, "btn_focus", "Focus",
                                      0x164E63, 0xA5F3FC, scene_focus_cb);
    lv_obj_set_flex_grow(btn_focus, 1);
    lv_obj_set_height(btn_focus, lv_pct(100));
    lv_obj_set_style_border_color(btn_focus, lv_color_hex(COLOR_CYAN), 0);
    lv_obj_t *btn_sleep = make_button(scene_row2, "btn_sleep", "Sleep",
                                      0x1F2937, 0xCBD5E1, scene_sleep_cb);
    lv_obj_set_flex_grow(btn_sleep, 1);
    lv_obj_set_height(btn_sleep, lv_pct(100));
    lv_obj_set_style_border_color(btn_sleep, lv_color_hex(0x64748B), 0);

    make_label(card_scenes, "scenes_hint",
               "Presets update lights, volume & brightness",
               &lv_font_montserrat_14, COLOR_MUTED);

    /* ---------------- Footer ---------------- */
    lv_obj_t *footer = lv_obj_create(screen);
    lv_obj_set_name(footer, "footer");
    lv_obj_remove_flag(footer, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_width(footer, lv_pct(100));
    lv_obj_set_height(footer, 34);
    lv_obj_set_style_bg_opa(footer, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(footer, 0, 0);
    lv_obj_set_style_pad_all(footer, 0, 0);
    lv_obj_set_flex_flow(footer, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(footer, LV_FLEX_ALIGN_SPACE_BETWEEN,
                          LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    make_label(footer, "footer_hint", "LVGL Pro 9.5 export  |  esp-brookesia",
               &lv_font_montserrat_14, COLOR_MUTED);
    lv_obj_t *btn_analytics = make_button(footer, "btn_analytics", "Open Analytics",
                                          0x0E7490, COLOR_TEXT, go_analytics_cb);
    lv_obj_set_width(btn_analytics, 156);
    lv_obj_set_height(btn_analytics, 32);
    lv_obj_set_style_border_color(btn_analytics, lv_color_hex(COLOR_CYAN), 0);

    LV_TRACE_OBJ_CREATE("finished");
    return screen;
}
