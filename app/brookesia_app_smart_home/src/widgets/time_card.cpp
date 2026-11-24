/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

#include <cmath>
#include <ctime>

namespace esp_brookesia::app::smart_home {
namespace {

constexpr float kFaceSize = 56.0f;
constexpr float kCenter = kFaceSize / 2.0f;
constexpr float kHourLen = 13.0f;
constexpr float kMinLen = 19.0f;
constexpr float kSecLen = 22.0f;
constexpr float kDegToRad = 3.14159265f / 180.0f;

lv_obj_t *hand(lv_obj_t *face, lv_color_t color, int32_t width)
{
    lv_obj_t *line = lv_line_create(face);
    lv_obj_set_size(line, static_cast<int32_t>(kFaceSize), static_cast<int32_t>(kFaceSize));
    lv_obj_align(line, LV_ALIGN_CENTER, 0, 0);
    lv_obj_remove_flag(line, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(line, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_line_color(line, color, 0);
    lv_obj_set_style_line_width(line, width, 0);
    lv_obj_set_style_line_rounded(line, true, 0);
    return line;
}

lv_obj_t *tick(lv_obj_t *face, int32_t w, int32_t h, lv_align_t align, int32_t dx, int32_t dy,
               lv_color_t color)
{
    lv_obj_t *mark = lv_obj_create(face);
    lv_obj_set_size(mark, w, h);
    lv_obj_align(mark, align, dx, dy);
    lv_obj_remove_flag(mark, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(mark, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(mark, color, 0);
    lv_obj_set_style_bg_opa(mark, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(mark, 0, 0);
    lv_obj_set_style_radius(mark, 1, 0);
    lv_obj_set_style_pad_all(mark, 0, 0);
    return mark;
}

} // namespace

void TimeCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(body, 12, 0);

    face_ = lv_obj_create(body);
    lv_obj_set_size(face_, static_cast<int32_t>(kFaceSize), static_cast<int32_t>(kFaceSize));
    lv_obj_remove_flag(face_, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(face_, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_opa(face_, LV_OPA_TRANSP, 0);
    lv_obj_set_style_radius(face_, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(face_, 2, 0);
    lv_obj_set_style_border_color(face_, theme_.color(theme_.primary_light), 0);
    lv_obj_set_style_pad_all(face_, 0, 0);

    const lv_color_t mark_color = theme_.color(theme_.text_ter);
    tick(face_, 2, 5, LV_ALIGN_TOP_MID, 0, 2, mark_color);
    tick(face_, 2, 5, LV_ALIGN_BOTTOM_MID, 0, -2, mark_color);
    tick(face_, 5, 2, LV_ALIGN_LEFT_MID, 2, 0, mark_color);
    tick(face_, 5, 2, LV_ALIGN_RIGHT_MID, -2, 0, mark_color);

    hour_hand_ = hand(face_, theme_.color(theme_.text), 3);
    min_hand_ = hand(face_, theme_.color(theme_.text_sec), 2);
    sec_hand_ = hand(face_, theme_.color(theme_.primary), 1);

    lv_obj_t *dot = lv_obj_create(face_);
    lv_obj_set_size(dot, 4, 4);
    lv_obj_align(dot, LV_ALIGN_CENTER, 0, 0);
    lv_obj_remove_flag(dot, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(dot, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(dot, theme_.color(theme_.text), 0);
    lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(dot, 0, 0);
    lv_obj_set_style_radius(dot, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_pad_all(dot, 0, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_flex_grow(info, 1);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(info, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(info, 2, 0);

    time_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(time_label_, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_color(time_label_, theme_.color(theme_.text), 0);
    lv_label_set_long_mode(time_label_, LV_LABEL_LONG_CLIP);
    lv_obj_set_width(time_label_, LV_PCT(100));

    date_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(date_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(date_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_long_mode(date_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(date_label_, LV_PCT(100));
}

void TimeCard::on_state(const EntityState &)
{
    /* Same wall-clock source as the super launcher status bar (system time kept
     * in sync by SNTP). The periodic feed drives the refresh, so no per-card
     * timer is needed. */
    const time_t now = time(nullptr);
    struct tm tm_buf;
    localtime_r(&now, &tm_buf);
    char time_text[16];
    char date_text[32];
    strftime(time_text, sizeof(time_text), "%H:%M:%S", &tm_buf);
    strftime(date_text, sizeof(date_text), "%a, %b %d", &tm_buf);
    lv_label_set_text(time_label_, time_text);
    lv_label_set_text(date_label_, date_text);

    const float sec_angle = static_cast<float>(tm_buf.tm_sec) * 6.0f * kDegToRad;
    const float min_angle =
        (static_cast<float>(tm_buf.tm_min) + static_cast<float>(tm_buf.tm_sec) / 60.0f) * 6.0f * kDegToRad;
    const float hour_angle =
        (static_cast<float>(tm_buf.tm_hour % 12) + static_cast<float>(tm_buf.tm_min) / 60.0f) * 30.0f * kDegToRad;

    hour_pts_[0] = {kCenter, kCenter};
    hour_pts_[1] = {kCenter + kHourLen * std::sin(hour_angle), kCenter - kHourLen * std::cos(hour_angle)};
    min_pts_[0] = {kCenter, kCenter};
    min_pts_[1] = {kCenter + kMinLen * std::sin(min_angle), kCenter - kMinLen * std::cos(min_angle)};
    sec_pts_[0] = {kCenter, kCenter};
    sec_pts_[1] = {kCenter + kSecLen * std::sin(sec_angle), kCenter - kSecLen * std::cos(sec_angle)};

    /* lv_line keeps the point-array pointer, so the arrays live as members. */
    lv_line_set_points(hour_hand_, hour_pts_, 2);
    lv_line_set_points(min_hand_, min_pts_, 2);
    lv_line_set_points(sec_hand_, sec_pts_, 2);
}

} // namespace esp_brookesia::app::smart_home
