/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/jsonui_style.h"

#include <math.h>

#if defined(ESP_PLATFORM)
#   include "esp_timer.h"
#else
#   include <time.h>
#endif

static uint64_t profile_now_us(void)
{
#if defined(ESP_PLATFORM)
    return (uint64_t)esp_timer_get_time();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)ts.tv_nsec / 1000ULL;
#endif
}

static int32_t round_percent(int32_t base, int32_t percent)
{
    return (int32_t)lround((double)base * (double)percent / 100.0);
}

int32_t jsonui_size(int mode, int32_t value)
{
    switch (mode) {
    case JSONUI_SIZE_FIXED:
        return value;
    case JSONUI_SIZE_MATCH:
        return lv_pct(100);
    case JSONUI_SIZE_PERCENT:
        return lv_pct(value);
    case JSONUI_SIZE_WRAP:
    default:
        return LV_SIZE_CONTENT;
    }
}

int32_t jsonui_grid_track(int mode, int32_t value)
{
    switch (mode) {
    case JSONUI_SIZE_FIXED:
        return value;
    case JSONUI_SIZE_MATCH:
        return LV_GRID_FR(1);
    case JSONUI_SIZE_PERCENT:
        return value <= 0 ? 0 : LV_GRID_FR(value);
    case JSONUI_SIZE_WRAP:
    default:
        return LV_GRID_CONTENT;
    }
}

int32_t jsonui_offset_percent(lv_obj_t *parent, bool horizontal, int32_t percent)
{
    if (parent == NULL || !lv_obj_is_valid(parent)) {
        return 0;
    }
    lv_obj_update_layout(parent);
    int32_t base = horizontal ? lv_obj_get_content_width(parent) : lv_obj_get_content_height(parent);
    if (base <= 0) {
        base = horizontal ? lv_obj_get_width(parent) : lv_obj_get_height(parent);
    }
    if (base <= 0) {
        return 0;
    }
    return round_percent(base, percent);
}

uint32_t jsonui_selector(int part, int state)
{
    uint32_t selector = LV_PART_MAIN;
    switch (part) {
    case JSONUI_PART_INDICATOR:
        selector = LV_PART_INDICATOR;
        break;
    case JSONUI_PART_KNOB:
        selector = LV_PART_KNOB;
        break;
    case JSONUI_PART_MAIN:
    default:
        selector = LV_PART_MAIN;
        break;
    }

    switch (state) {
    case JSONUI_STATE_PRESSED:
        selector |= LV_STATE_PRESSED;
        break;
    case JSONUI_STATE_CHECKED:
        selector |= LV_STATE_CHECKED;
        break;
    case JSONUI_STATE_FOCUSED:
        selector |= LV_STATE_FOCUSED;
        break;
    case JSONUI_STATE_FOCUS_KEY:
        selector |= LV_STATE_FOCUS_KEY;
        break;
    case JSONUI_STATE_EDITED:
        selector |= LV_STATE_EDITED;
        break;
    case JSONUI_STATE_HOVERED:
        selector |= LV_STATE_HOVERED;
        break;
    case JSONUI_STATE_SCROLLED:
        selector |= LV_STATE_SCROLLED;
        break;
    case JSONUI_STATE_DISABLED:
        selector |= LV_STATE_DISABLED;
        break;
    case JSONUI_STATE_USER_1:
        selector |= LV_STATE_USER_1;
        break;
    case JSONUI_STATE_USER_2:
        selector |= LV_STATE_USER_2;
        break;
    case JSONUI_STATE_USER_3:
        selector |= LV_STATE_USER_3;
        break;
    case JSONUI_STATE_USER_4:
        selector |= LV_STATE_USER_4;
        break;
    case JSONUI_STATE_DEFAULT:
    default:
        break;
    }
    return selector;
}

lv_flex_flow_t jsonui_flex_flow(int flow)
{
    switch (flow) {
    case JSONUI_FLEX_ROW:
        return LV_FLEX_FLOW_ROW;
    case JSONUI_FLEX_ROW_WRAP:
        return LV_FLEX_FLOW_ROW_WRAP;
    case JSONUI_FLEX_COLUMN_WRAP:
        return LV_FLEX_FLOW_COLUMN_WRAP;
    case JSONUI_FLEX_COLUMN:
    default:
        return LV_FLEX_FLOW_COLUMN;
    }
}

lv_flex_align_t jsonui_flex_align(int align)
{
    switch (align) {
    case JSONUI_ALIGN_CENTER:
        return LV_FLEX_ALIGN_CENTER;
    case JSONUI_ALIGN_END:
        return LV_FLEX_ALIGN_END;
    case JSONUI_ALIGN_SPACE_BETWEEN:
        return LV_FLEX_ALIGN_SPACE_BETWEEN;
    case JSONUI_ALIGN_SPACE_AROUND:
        return LV_FLEX_ALIGN_SPACE_AROUND;
    case JSONUI_ALIGN_SPACE_EVENLY:
        return LV_FLEX_ALIGN_SPACE_EVENLY;
    case JSONUI_ALIGN_START:
    case JSONUI_ALIGN_STRETCH:
    default:
        return LV_FLEX_ALIGN_START;
    }
}

lv_grid_align_t jsonui_grid_align(int align)
{
    switch (align) {
    case JSONUI_ALIGN_CENTER:
        return LV_GRID_ALIGN_CENTER;
    case JSONUI_ALIGN_END:
        return LV_GRID_ALIGN_END;
    case JSONUI_ALIGN_SPACE_BETWEEN:
        return LV_GRID_ALIGN_SPACE_BETWEEN;
    case JSONUI_ALIGN_SPACE_AROUND:
        return LV_GRID_ALIGN_SPACE_AROUND;
    case JSONUI_ALIGN_SPACE_EVENLY:
        return LV_GRID_ALIGN_SPACE_EVENLY;
    case JSONUI_ALIGN_STRETCH:
        return LV_GRID_ALIGN_STRETCH;
    case JSONUI_ALIGN_START:
    default:
        return LV_GRID_ALIGN_START;
    }
}

lv_align_t jsonui_align(int align)
{
    switch (align) {
    case JSONUI_PALIGN_TOP_MID:
        return LV_ALIGN_TOP_MID;
    case JSONUI_PALIGN_TOP_RIGHT:
        return LV_ALIGN_TOP_RIGHT;
    case JSONUI_PALIGN_BOTTOM_LEFT:
        return LV_ALIGN_BOTTOM_LEFT;
    case JSONUI_PALIGN_BOTTOM_MID:
        return LV_ALIGN_BOTTOM_MID;
    case JSONUI_PALIGN_BOTTOM_RIGHT:
        return LV_ALIGN_BOTTOM_RIGHT;
    case JSONUI_PALIGN_LEFT_MID:
        return LV_ALIGN_LEFT_MID;
    case JSONUI_PALIGN_RIGHT_MID:
        return LV_ALIGN_RIGHT_MID;
    case JSONUI_PALIGN_CENTER:
        return LV_ALIGN_CENTER;
    case JSONUI_PALIGN_OUT_TOP_LEFT:
        return LV_ALIGN_OUT_TOP_LEFT;
    case JSONUI_PALIGN_OUT_TOP_MID:
        return LV_ALIGN_OUT_TOP_MID;
    case JSONUI_PALIGN_OUT_TOP_RIGHT:
        return LV_ALIGN_OUT_TOP_RIGHT;
    case JSONUI_PALIGN_OUT_BOTTOM_LEFT:
        return LV_ALIGN_OUT_BOTTOM_LEFT;
    case JSONUI_PALIGN_OUT_BOTTOM_MID:
        return LV_ALIGN_OUT_BOTTOM_MID;
    case JSONUI_PALIGN_OUT_BOTTOM_RIGHT:
        return LV_ALIGN_OUT_BOTTOM_RIGHT;
    case JSONUI_PALIGN_OUT_LEFT_TOP:
        return LV_ALIGN_OUT_LEFT_TOP;
    case JSONUI_PALIGN_OUT_LEFT_MID:
        return LV_ALIGN_OUT_LEFT_MID;
    case JSONUI_PALIGN_OUT_LEFT_BOTTOM:
        return LV_ALIGN_OUT_LEFT_BOTTOM;
    case JSONUI_PALIGN_OUT_RIGHT_TOP:
        return LV_ALIGN_OUT_RIGHT_TOP;
    case JSONUI_PALIGN_OUT_RIGHT_MID:
        return LV_ALIGN_OUT_RIGHT_MID;
    case JSONUI_PALIGN_OUT_RIGHT_BOTTOM:
        return LV_ALIGN_OUT_RIGHT_BOTTOM;
    case JSONUI_PALIGN_TOP_LEFT:
    default:
        return LV_ALIGN_TOP_LEFT;
    }
}

lv_text_align_t jsonui_text_align(int align)
{
    switch (align) {
    case 1:
        return LV_TEXT_ALIGN_LEFT;
    case 2:
        return LV_TEXT_ALIGN_CENTER;
    case 3:
        return LV_TEXT_ALIGN_RIGHT;
    case 0:
    default:
        return LV_TEXT_ALIGN_AUTO;
    }
}

void jsonui_apply_position(
    jsonui_view_registry_t *registry, lv_obj_t *obj, int mode, int align,
    int x_mode, int32_t x, int y_mode, int32_t y, const char *relative_path
)
{
    const uint64_t start = profile_now_us();
    lv_obj_t *parent = lv_obj_get_parent(obj);
    int32_t offset_x = x_mode == JSONUI_OFFSET_PERCENT ? jsonui_offset_percent(parent, true, x) : x;
    int32_t offset_y = y_mode == JSONUI_OFFSET_PERCENT ? jsonui_offset_percent(parent, false, y) : y;

    if (mode == JSONUI_PLACEMENT_ABSOLUTE) {
        lv_obj_set_pos(obj, offset_x, offset_y);
        jsonui_profile_add_placement(profile_now_us() - start);
        return;
    }
    if (mode != JSONUI_PLACEMENT_RELATIVE) {
        jsonui_profile_add_placement(profile_now_us() - start);
        return;
    }

    if (relative_path == NULL || relative_path[0] == '\0') {
        lv_obj_align(obj, jsonui_align(align), offset_x, offset_y);
        jsonui_profile_add_placement(profile_now_us() - start);
        return;
    }

    lv_obj_t *target = jsonui_registry_find(registry, relative_path);
    if (target == NULL || !lv_obj_is_valid(target)) {
        lv_obj_align(obj, jsonui_align(align), offset_x, offset_y);
        jsonui_profile_add_placement(profile_now_us() - start);
        return;
    }
    lv_obj_update_layout(target);
    lv_obj_update_layout(obj);
    lv_obj_align_to(obj, target, jsonui_align(align), offset_x, offset_y);
    jsonui_profile_add_placement(profile_now_us() - start);
}

void jsonui_apply_transform(
    lv_obj_t *obj, int32_t angle, int32_t zoom,
    bool pivot_x_percent, int32_t pivot_x, bool pivot_y_percent, int32_t pivot_y
)
{
    if (angle == 0 && zoom == 256 && !pivot_x_percent && !pivot_y_percent &&
            pivot_x == 0 && pivot_y == 0) {
        return;
    }
    const uint64_t start = profile_now_us();
    lv_obj_update_layout(obj);
    const int32_t width = lv_obj_get_width(obj);
    const int32_t height = lv_obj_get_height(obj);
    const int32_t resolved_pivot_x = pivot_x_percent ? round_percent(width, pivot_x) : pivot_x;
    const int32_t resolved_pivot_y = pivot_y_percent ? round_percent(height, pivot_y) : pivot_y;

    lv_obj_set_style_transform_pivot_x(obj, resolved_pivot_x, LV_PART_MAIN);
    lv_obj_set_style_transform_pivot_y(obj, resolved_pivot_y, LV_PART_MAIN);
    lv_obj_set_style_transform_scale(obj, zoom < 1 ? 1 : zoom, LV_PART_MAIN);
    lv_obj_set_style_transform_rotation(obj, angle * 10, LV_PART_MAIN);
    jsonui_profile_add_placement(profile_now_us() - start);
}

void jsonui_textinput_inner_layout(lv_obj_t *obj)
{
    if (obj == NULL || !lv_obj_is_valid(obj) || !lv_obj_check_type(obj, &lv_textarea_class)) {
        return;
    }
    if (!lv_textarea_get_one_line(obj)) {
        return;
    }

    lv_obj_t *label = lv_textarea_get_label(obj);
    if (label == NULL || !lv_obj_is_valid(label)) {
        return;
    }

    lv_obj_update_layout(obj);
    lv_obj_update_layout(label);
    lv_obj_set_style_align(label, LV_ALIGN_LEFT_MID, LV_PART_MAIN);
    lv_obj_set_style_pad_top(label, 0, LV_PART_TEXTAREA_PLACEHOLDER);
    lv_obj_set_style_pad_bottom(label, 0, LV_PART_TEXTAREA_PLACEHOLDER);
    lv_obj_set_style_bg_color(obj, lv_obj_get_style_text_color(obj, LV_PART_MAIN), LV_PART_CURSOR);
    lv_obj_set_style_bg_opa(obj, LV_OPA_TRANSP, LV_PART_CURSOR);
    lv_obj_set_style_border_color(obj, lv_obj_get_style_text_color(obj, LV_PART_MAIN), LV_PART_CURSOR);
    lv_obj_set_style_border_opa(obj, LV_OPA_COVER, LV_PART_CURSOR);
    lv_obj_set_style_border_width(obj, 1, LV_PART_CURSOR);
    lv_obj_set_style_border_side(obj, LV_BORDER_SIDE_LEFT, LV_PART_CURSOR);
    lv_obj_set_style_anim_duration(obj, 450, LV_PART_CURSOR);
    lv_obj_set_style_pad_left(obj, -1, LV_PART_CURSOR);
    lv_obj_set_style_pad_right(obj, 0, LV_PART_CURSOR);
    lv_obj_set_style_pad_top(obj, 0, LV_PART_CURSOR);
    lv_obj_set_style_pad_bottom(obj, 0, LV_PART_CURSOR);
    lv_textarea_set_cursor_pos(obj, lv_textarea_get_cursor_pos(obj));
    lv_obj_send_event(obj, LV_EVENT_FOCUSED, NULL);
    lv_obj_invalidate(obj);
}

static uint32_t scale_for(int32_t target, int32_t source)
{
    if (source <= 0 || target <= 0) {
        return LV_SCALE_NONE;
    }
    return (uint32_t)(((int64_t)target * LV_SCALE_NONE + source / 2) / source);
}

static int32_t apply_scale(int32_t value, uint32_t scale)
{
    return (int32_t)(((int64_t)value * scale + LV_SCALE_NONE / 2) / LV_SCALE_NONE);
}

static bool resolve_parent_dimension(
    int mode, int32_t value, lv_obj_t *parent, bool horizontal, int32_t *out
)
{
    if (mode == JSONUI_SIZE_FIXED) {
        *out = value > 0 ? value : 0;
        return true;
    }
    if (mode == JSONUI_SIZE_WRAP) {
        return false;
    }
    if (parent == NULL || !lv_obj_is_valid(parent)) {
        return false;
    }
    lv_obj_update_layout(parent);
    int32_t base = horizontal ? lv_obj_get_content_width(parent) : lv_obj_get_content_height(parent);
    if (base <= 0) {
        base = horizontal ? lv_obj_get_width(parent) : lv_obj_get_height(parent);
    }
    if (base <= 0) {
        return false;
    }
    const int32_t percent = mode == JSONUI_SIZE_MATCH ? 100 : value;
    *out = round_percent(base, percent);
    return true;
}

void jsonui_image_sizing(
    lv_obj_t *obj, int32_t src_w, int32_t src_h,
    int width_mode, int32_t width, int height_mode, int32_t height,
    bool has_aspect, float aspect
)
{
    (void)aspect;
    if (obj == NULL || src_w <= 0 || src_h <= 0) {
        return;
    }

    const bool fixed_width = width_mode == JSONUI_SIZE_FIXED && width > 0;
    const bool fixed_height = height_mode == JSONUI_SIZE_FIXED && height > 0;
    const bool explicit_width = width_mode != JSONUI_SIZE_WRAP;
    const bool explicit_height = height_mode != JSONUI_SIZE_WRAP;
    lv_image_set_antialias(obj, true);

    if (explicit_width && explicit_height) {
        if (has_aspect) {
            return;
        }
        if (!fixed_width || !fixed_height) {
            return;
        }
        lv_obj_set_size(obj, width, height);
    } else if (fixed_width && !explicit_height) {
        lv_obj_set_size(obj, width, apply_scale(src_h, scale_for(width, src_w)));
    } else if (fixed_height && !explicit_width) {
        lv_obj_set_size(obj, apply_scale(src_w, scale_for(height, src_h)), height);
    } else if (!explicit_width && !explicit_height) {
        lv_obj_set_size(obj, src_w, src_h);
        lv_image_set_scale(obj, LV_SCALE_NONE);
    }
}

void jsonui_apply_aspect_ratio(
    lv_obj_t *obj, int width_mode, int32_t width, int height_mode, int32_t height, float aspect
)
{
    if (aspect <= 0.0f) {
        return;
    }
    lv_obj_t *parent = lv_obj_get_parent(obj);
    int32_t resolved_width = 0;
    int32_t resolved_height = 0;
    if (!resolve_parent_dimension(width_mode, width, parent, true, &resolved_width) ||
            !resolve_parent_dimension(height_mode, height, parent, false, &resolved_height) ||
            resolved_width <= 0 || resolved_height <= 0) {
        return;
    }

    const int32_t height_from_width = (int32_t)lround((double)resolved_width / (double)aspect);
    const int32_t width_from_height = (int32_t)lround((double)resolved_height * (double)aspect);
    if (height_from_width <= resolved_height) {
        lv_obj_set_size(obj, resolved_width, height_from_width < 1 ? 1 : height_from_width);
    } else {
        lv_obj_set_size(obj, width_from_height < 1 ? 1 : width_from_height, resolved_height);
    }
}

void jsonui_set_num(lv_obj_t *obj, int32_t prop, int32_t value, uint32_t selector)
{
    lv_style_value_t style_value;
    style_value.num = value;
    lv_obj_set_local_style_prop(obj, (lv_style_prop_t)prop, style_value, selector);
}

void jsonui_set_color(lv_obj_t *obj, int32_t prop, uint32_t rgb, uint32_t selector)
{
    lv_style_value_t style_value;
    style_value.color = lv_color_hex(rgb);
    lv_obj_set_local_style_prop(obj, (lv_style_prop_t)prop, style_value, selector);
}

void jsonui_remove_prop(lv_obj_t *obj, int32_t prop, uint32_t selector)
{
    lv_obj_remove_local_style_prop(obj, (lv_style_prop_t)prop, selector);
}

static lv_style_t s_defaults_style;
static lv_display_t *s_defaults_style_disp = NULL;
static bool s_defaults_style_inited = false;

void jsonui_style_defaults(lv_obj_t *obj)
{
    const uint64_t start = profile_now_us();
    lv_display_t *disp = lv_display_get_default();
    if (s_defaults_style_disp != disp || s_defaults_style_disp == NULL) {
        if (s_defaults_style_inited) {
            lv_style_reset(&s_defaults_style);
        }
        lv_style_init(&s_defaults_style);
        s_defaults_style_inited = true;
        lv_style_set_bg_opa(&s_defaults_style, LV_OPA_TRANSP);
        lv_style_set_border_width(&s_defaults_style, 0);
        lv_style_set_radius(&s_defaults_style, 0);
        lv_style_set_pad_left(&s_defaults_style, 0);
        lv_style_set_pad_right(&s_defaults_style, 0);
        lv_style_set_pad_top(&s_defaults_style, 0);
        lv_style_set_pad_bottom(&s_defaults_style, 0);
        lv_style_set_margin_left(&s_defaults_style, 0);
        lv_style_set_margin_right(&s_defaults_style, 0);
        lv_style_set_margin_top(&s_defaults_style, 0);
        lv_style_set_margin_bottom(&s_defaults_style, 0);
        lv_style_set_shadow_width(&s_defaults_style, 0);
        lv_style_set_shadow_offset_x(&s_defaults_style, 0);
        lv_style_set_shadow_offset_y(&s_defaults_style, 0);
        lv_style_set_opa(&s_defaults_style, LV_OPA_COVER);
        lv_style_set_line_width(&s_defaults_style, 0);
        lv_style_set_image_opa(&s_defaults_style, LV_OPA_COVER);
        lv_style_set_clip_corner(&s_defaults_style, false);
        s_defaults_style_disp = disp;
    }
    lv_obj_add_style(obj, &s_defaults_style, LV_PART_MAIN);
    jsonui_profile_add_style(profile_now_us() - start);
}
