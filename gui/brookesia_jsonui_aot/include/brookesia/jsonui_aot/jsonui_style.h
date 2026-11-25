/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#if __has_include("lvgl/lvgl.h")
#   include "lvgl/lvgl.h"
#else
#   include "lvgl.h"
#endif

#include "brookesia/jsonui_aot/jsonui_aot.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Enum values mirror the document IR order so generated code can pass them
 * straight through without a lookup table. */
typedef enum jsonui_size_mode {
    JSONUI_SIZE_FIXED = 0,
    JSONUI_SIZE_MATCH = 1,
    JSONUI_SIZE_WRAP = 2,
    JSONUI_SIZE_PERCENT = 3,
} jsonui_size_mode_t;

typedef enum jsonui_placement_mode {
    JSONUI_PLACEMENT_FLOW = 0,
    JSONUI_PLACEMENT_ABSOLUTE = 1,
    JSONUI_PLACEMENT_RELATIVE = 2,
} jsonui_placement_mode_t;

typedef enum jsonui_offset_mode {
    JSONUI_OFFSET_FIXED = 0,
    JSONUI_OFFSET_PERCENT = 1,
} jsonui_offset_mode_t;

typedef enum jsonui_flex_flow {
    JSONUI_FLEX_ROW = 0,
    JSONUI_FLEX_COLUMN = 1,
    JSONUI_FLEX_ROW_WRAP = 2,
    JSONUI_FLEX_COLUMN_WRAP = 3,
} jsonui_flex_flow_t;

typedef enum jsonui_align {
    JSONUI_ALIGN_START = 0,
    JSONUI_ALIGN_CENTER = 1,
    JSONUI_ALIGN_END = 2,
    JSONUI_ALIGN_SPACE_BETWEEN = 3,
    JSONUI_ALIGN_SPACE_AROUND = 4,
    JSONUI_ALIGN_SPACE_EVENLY = 5,
    JSONUI_ALIGN_STRETCH = 6,
} jsonui_align_t;

typedef enum jsonui_placement_align {
    JSONUI_PALIGN_TOP_LEFT = 0,
    JSONUI_PALIGN_TOP_MID,
    JSONUI_PALIGN_TOP_RIGHT,
    JSONUI_PALIGN_BOTTOM_LEFT,
    JSONUI_PALIGN_BOTTOM_MID,
    JSONUI_PALIGN_BOTTOM_RIGHT,
    JSONUI_PALIGN_LEFT_MID,
    JSONUI_PALIGN_RIGHT_MID,
    JSONUI_PALIGN_CENTER,
    JSONUI_PALIGN_OUT_TOP_LEFT,
    JSONUI_PALIGN_OUT_TOP_MID,
    JSONUI_PALIGN_OUT_TOP_RIGHT,
    JSONUI_PALIGN_OUT_BOTTOM_LEFT,
    JSONUI_PALIGN_OUT_BOTTOM_MID,
    JSONUI_PALIGN_OUT_BOTTOM_RIGHT,
    JSONUI_PALIGN_OUT_LEFT_TOP,
    JSONUI_PALIGN_OUT_LEFT_MID,
    JSONUI_PALIGN_OUT_LEFT_BOTTOM,
    JSONUI_PALIGN_OUT_RIGHT_TOP,
    JSONUI_PALIGN_OUT_RIGHT_MID,
    JSONUI_PALIGN_OUT_RIGHT_BOTTOM,
} jsonui_placement_align_t;

typedef enum jsonui_part {
    JSONUI_PART_MAIN = 0,
    JSONUI_PART_INDICATOR = 1,
    JSONUI_PART_KNOB = 2,
} jsonui_part_t;

typedef enum jsonui_state {
    JSONUI_STATE_DEFAULT = 0,
    JSONUI_STATE_PRESSED = 1,
    JSONUI_STATE_CHECKED = 2,
    JSONUI_STATE_FOCUSED = 3,
    JSONUI_STATE_FOCUS_KEY = 4,
    JSONUI_STATE_EDITED = 5,
    JSONUI_STATE_HOVERED = 6,
    JSONUI_STATE_SCROLLED = 7,
    JSONUI_STATE_DISABLED = 8,
    JSONUI_STATE_USER_1 = 9,
    JSONUI_STATE_USER_2 = 10,
    JSONUI_STATE_USER_3 = 11,
    JSONUI_STATE_USER_4 = 12,
} jsonui_state_t;

int32_t jsonui_size(int mode, int32_t value);
int32_t jsonui_grid_track(int mode, int32_t value);
int32_t jsonui_offset_percent(lv_obj_t *parent, bool horizontal, int32_t percent);

void jsonui_apply_position(
    jsonui_view_registry_t *registry, lv_obj_t *obj, int mode, int align,
    int x_mode, int32_t x, int y_mode, int32_t y, const char *relative_path
);
void jsonui_apply_transform(
    lv_obj_t *obj, int32_t angle, int32_t zoom,
    bool pivot_x_percent, int32_t pivot_x, bool pivot_y_percent, int32_t pivot_y
);
void jsonui_textinput_inner_layout(lv_obj_t *obj);
void jsonui_image_sizing(
    lv_obj_t *obj, int32_t src_w, int32_t src_h,
    int width_mode, int32_t width, int height_mode, int32_t height,
    bool has_aspect, float aspect
);
void jsonui_apply_aspect_ratio(
    lv_obj_t *obj, int width_mode, int32_t width, int height_mode, int32_t height, float aspect
);

void jsonui_style_defaults(lv_obj_t *obj);
void jsonui_set_num(lv_obj_t *obj, int32_t prop, int32_t value, uint32_t selector);
void jsonui_set_color(lv_obj_t *obj, int32_t prop, uint32_t rgb, uint32_t selector);
void jsonui_remove_prop(lv_obj_t *obj, int32_t prop, uint32_t selector);
uint32_t jsonui_selector(int part, int state);

lv_flex_flow_t jsonui_flex_flow(int flow);
lv_flex_align_t jsonui_flex_align(int align);
lv_grid_align_t jsonui_grid_align(int align);
lv_align_t jsonui_align(int align);
lv_text_align_t jsonui_text_align(int align);

#ifdef __cplusplus
}
#endif
