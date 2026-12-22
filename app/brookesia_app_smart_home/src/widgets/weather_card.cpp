/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

#include <cctype>
#include <cmath>
#include <string>

namespace esp_brookesia::app::smart_home {
namespace {

constexpr float kDegToRad = 3.14159265f / 180.0f;
constexpr int kIconSize = 40;

/* Map a free-form condition string to an icon variant:
 * 0 sun, 1 cloud, 2 rain, 3 snow, 4 fog. Unknown conditions fall back to cloud. */
int classify_condition(const std::string &condition)
{
    std::string s = condition;
    for (char &c : s) {
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    }
    if (s.find("sun") != std::string::npos || s.find("clear") != std::string::npos) {
        return 0;
    }
    if (s.find("rain") != std::string::npos || s.find("drizzle") != std::string::npos ||
            s.find("shower") != std::string::npos || s.find("storm") != std::string::npos ||
            s.find("thunder") != std::string::npos) {
        return 2;
    }
    if (s.find("snow") != std::string::npos || s.find("sleet") != std::string::npos ||
            s.find("blizzard") != std::string::npos) {
        return 3;
    }
    if (s.find("fog") != std::string::npos || s.find("mist") != std::string::npos ||
            s.find("haze") != std::string::npos || s.find("smoke") != std::string::npos) {
        return 4;
    }
    return 1;
}

lv_obj_t *icon_blob(lv_obj_t *box, int x, int y, int w, int h, int radius, lv_color_t color)
{
    lv_obj_t *o = lv_obj_create(box);
    lv_obj_set_size(o, w, h);
    lv_obj_set_pos(o, x, y);
    lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(o, color, 0);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(o, 0, 0);
    lv_obj_set_style_pad_all(o, 0, 0);
    lv_obj_set_style_radius(o, radius, 0);
    return o;
}

lv_obj_t *icon_line(lv_obj_t *box, lv_color_t color, int width)
{
    lv_obj_t *line = lv_line_create(box);
    lv_obj_set_size(line, kIconSize, kIconSize);
    lv_obj_set_pos(line, 0, 0);
    lv_obj_remove_flag(line, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(line, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_line_color(line, color, 0);
    lv_obj_set_style_line_width(line, width, 0);
    lv_obj_set_style_line_rounded(line, true, 0);
    lv_obj_set_style_pad_all(line, 0, 0);
    return line;
}

/* A cloud blob built from overlapping circles plus a rounded base, shifted
 * vertically by dy so precipitation variants can sit it higher in the box. */
void draw_cloud(lv_obj_t *box, lv_color_t color, int dy)
{
    icon_blob(box, 4, 16 + dy, 14, 14, LV_RADIUS_CIRCLE, color);
    icon_blob(box, 11, 9 + dy, 18, 18, LV_RADIUS_CIRCLE, color);
    icon_blob(box, 22, 15 + dy, 14, 14, LV_RADIUS_CIRCLE, color);
    icon_blob(box, 5, 22 + dy, 30, 10, 5, color);
}

const char *aqi_category(int aqi)
{
    if (aqi <= 50) {
        return "Good";
    }
    if (aqi <= 100) {
        return "Moderate";
    }
    if (aqi <= 150) {
        return "Poor";
    }
    if (aqi <= 200) {
        return "Unhealthy";
    }
    if (aqi <= 300) {
        return "Very Poor";
    }
    return "Hazardous";
}

const char *wind_direction(int bearing)
{
    const int b = ((bearing % 360) + 360) % 360;
    if (b < 23 || b >= 338) {
        return "N";
    }
    if (b < 68) {
        return "NE";
    }
    if (b < 113) {
        return "E";
    }
    if (b < 158) {
        return "SE";
    }
    if (b < 203) {
        return "S";
    }
    if (b < 248) {
        return "SW";
    }
    if (b < 293) {
        return "W";
    }
    return "NW";
}

} // namespace

void WeatherCard::build_body(lv_obj_t *body)
{
    /* Left group: condition icon + temperature / condition column. */
    lv_obj_t *left = flat_container(body);
    lv_obj_set_size(left, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(left, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(left, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(left, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(left, 8, 0);

    icon_box_ = flat_container(left);
    lv_obj_set_size(icon_box_, kIconSize, kIconSize);

    lv_obj_t *info = flat_container(left);
    lv_obj_set_size(info, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 2, 0);

    temp_label_ = lv_label_create(info);
    lv_obj_add_style(temp_label_, &theme_.style_value, 0);

    cond_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(cond_label_, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(cond_label_, theme_.color(theme_.text_sec), 0);

    /* Compact right-hand metric column: humidity / AQI / wind. */
    lv_obj_t *metrics = flat_container(body);
    lv_obj_set_size(metrics, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(metrics, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(metrics, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(metrics, 3, 0);

    hum_label_ = lv_label_create(metrics);
    lv_obj_set_style_text_font(hum_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(hum_label_, theme_.color(theme_.text_ter), 0);
    lv_obj_set_style_text_align(hum_label_, LV_TEXT_ALIGN_RIGHT, 0);

    aqi_label_ = lv_label_create(metrics);
    lv_obj_set_style_text_font(aqi_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_align(aqi_label_, LV_TEXT_ALIGN_RIGHT, 0);

    wind_label_ = lv_label_create(metrics);
    lv_obj_set_style_text_font(wind_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(wind_label_, theme_.color(theme_.text_ter), 0);
    lv_obj_set_style_text_align(wind_label_, LV_TEXT_ALIGN_RIGHT, 0);
}

void WeatherCard::render_icon(const std::string &condition)
{
    /* Weather state is static (no periodic feed), so this normally runs once at
     * build; the guard keeps a future live feed from rebuilding needlessly. */
    if (condition == last_condition_) {
        return;
    }
    last_condition_ = condition;
    lv_obj_clean(icon_box_);

    const lv_color_t sun_core = theme_.color(theme_.primary_light);
    const lv_color_t sun_ray = theme_.color(theme_.primary);
    const lv_color_t cloud = theme_.color(theme_.text_sec);
    const lv_color_t cloud_dim = theme_.color(theme_.text_ter);
    const lv_color_t water = theme_.color(theme_.off);
    const lv_color_t snow = theme_.color(theme_.text);

    switch (classify_condition(condition)) {
    case 0: {
        icon_blob(icon_box_, 11, 11, 18, 18, LV_RADIUS_CIRCLE, sun_core);
        for (int k = 0; k < 8; ++k) {
            const float a = static_cast<float>(k) * 45.0f * kDegToRad;
            const float sx = std::sin(a);
            const float cy = std::cos(a);
            sun_rays_[k][0] = {20.0f + 13.0f * sx, 20.0f - 13.0f * cy};
            sun_rays_[k][1] = {20.0f + 18.0f * sx, 20.0f - 18.0f * cy};
            lv_obj_t *ray = icon_line(icon_box_, sun_ray, 2);
            lv_line_set_points(ray, sun_rays_[k], 2);
        }
        break;
    }
    case 2: {
        draw_cloud(icon_box_, cloud_dim, -3);
        const int xs[3] = {12, 20, 28};
        for (int k = 0; k < 3; ++k) {
            rain_drops_[k][0] = {static_cast<float>(xs[k]), 30.0f};
            rain_drops_[k][1] = {static_cast<float>(xs[k]) - 3.0f, 37.0f};
            lv_obj_t *drop = icon_line(icon_box_, water, 2);
            lv_line_set_points(drop, rain_drops_[k], 2);
        }
        break;
    }
    case 3: {
        draw_cloud(icon_box_, cloud_dim, -3);
        icon_blob(icon_box_, 10, 32, 4, 4, LV_RADIUS_CIRCLE, snow);
        icon_blob(icon_box_, 19, 34, 4, 4, LV_RADIUS_CIRCLE, snow);
        icon_blob(icon_box_, 28, 32, 4, 4, LV_RADIUS_CIRCLE, snow);
        break;
    }
    case 4: {
        draw_cloud(icon_box_, cloud_dim, -4);
        icon_blob(icon_box_, 8, 30, 24, 2, 1, cloud_dim);
        icon_blob(icon_box_, 10, 34, 20, 2, 1, cloud_dim);
        icon_blob(icon_box_, 8, 38, 24, 2, 1, cloud_dim);
        break;
    }
    default: {
        draw_cloud(icon_box_, cloud, 0);
        break;
    }
    }
}

void WeatherCard::on_state(const EntityState &state)
{
    render_icon(state.condition);
    lv_label_set_text_fmt(temp_label_, "%d°C", state.temp);
    lv_label_set_text(cond_label_, state.condition.c_str());
    lv_label_set_text_fmt(hum_label_, "Humidity %d%%", state.humidity);

    if (state.aqi > 0) {
        lv_label_set_text_fmt(aqi_label_, "AQI %d • %s", state.aqi, aqi_category(state.aqi));
        uint32_t color = theme_.text_sec;
        if (state.aqi <= 50) {
            color = theme_.success;
        } else if (state.aqi <= 100) {
            color = theme_.primary_light;
        } else if (state.aqi <= 150) {
            color = theme_.primary;
        }
        lv_obj_set_style_text_color(aqi_label_, theme_.color(color), 0);
    } else {
        lv_label_set_text(aqi_label_, "AQI -");
        lv_obj_set_style_text_color(aqi_label_, theme_.color(theme_.text_ter), 0);
    }

    lv_label_set_text_fmt(wind_label_, "Wind %s • %.0f km/h",
                          wind_direction(state.wind_bearing), state.wind_speed);
}

} // namespace esp_brookesia::app::smart_home
