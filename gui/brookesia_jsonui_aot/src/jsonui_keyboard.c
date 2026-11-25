/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/jsonui_aot.h"

#include <stdlib.h>
#include <string.h>

#define JSONUI_KEYBOARD_MAX_KEYS 64

typedef struct jsonui_keyboard_state {
    const jsonui_keyboard_spec_t *spec;
    lv_obj_t *target;
    lv_keyboard_mode_t current_mode;
    lv_area_t key_fill_areas[JSONUI_KEYBOARD_MAX_KEYS];
    bool has_key_fill_area[JSONUI_KEYBOARD_MAX_KEYS];
} jsonui_keyboard_state_t;

static jsonui_keyboard_state_t *keyboard_state(lv_obj_t *obj)
{
    return (jsonui_keyboard_state_t *)lv_obj_get_user_data(obj);
}

static lv_keyboard_mode_t keyboard_mode_from_name(const char *mode)
{
    if (mode == NULL) {
        return LV_KEYBOARD_MODE_TEXT_LOWER;
    }
    if (strcmp(mode, "number") == 0) {
        return LV_KEYBOARD_MODE_NUMBER;
    }
    if (strcmp(mode, "special") == 0) {
        return LV_KEYBOARD_MODE_SPECIAL;
    }
    if (strcmp(mode, "upper") == 0 || strcmp(mode, "textUpper") == 0) {
        return LV_KEYBOARD_MODE_TEXT_UPPER;
    }
    return LV_KEYBOARD_MODE_TEXT_LOWER;
}

static const jsonui_keyboard_mode_map_t *keyboard_find_mode(
    const jsonui_keyboard_spec_t *spec, lv_keyboard_mode_t mode
)
{
    if (spec == NULL) {
        return NULL;
    }
    for (size_t i = 0; i < spec->mode_count; ++i) {
        if ((lv_keyboard_mode_t)spec->modes[i].mode == mode) {
            return &spec->modes[i];
        }
    }
    return NULL;
}

static bool keyboard_mode_allowed(const jsonui_keyboard_spec_t *spec, const char *mode)
{
    if (spec == NULL || spec->allowed_mode_count == 0) {
        return true;
    }
    if (mode == NULL) {
        return false;
    }
    for (size_t i = 0; i < spec->allowed_mode_count; ++i) {
        if (strcmp(spec->allowed_modes[i], mode) == 0) {
            return true;
        }
    }
    return false;
}

static const jsonui_keyboard_style_t *keyboard_find_style(
    const jsonui_keyboard_spec_t *spec, const char *name
)
{
    if (spec == NULL || name == NULL) {
        return NULL;
    }
    for (size_t i = 0; i < spec->style_count; ++i) {
        if (strcmp(spec->styles[i].name, name) == 0) {
            return &spec->styles[i];
        }
    }
    return NULL;
}

static void keyboard_apply_part_style(
    lv_obj_t *obj, const jsonui_keyboard_style_t *style, lv_state_t state
)
{
    if (style == NULL) {
        return;
    }
    const lv_style_selector_t selector =
        (lv_style_selector_t)((uint32_t)LV_PART_ITEMS | (uint32_t)state);
    if (style->has_bg_color) {
        lv_obj_set_style_bg_color(obj, lv_color_hex(style->bg_color), selector);
        lv_obj_set_style_bg_opa(obj, LV_OPA_COVER, selector);
    }
    if (style->has_text_color) {
        lv_obj_set_style_text_color(obj, lv_color_hex(style->text_color), selector);
        lv_obj_set_style_image_recolor(obj, lv_color_hex(style->text_color), selector);
        lv_obj_set_style_image_recolor_opa(obj, LV_OPA_COVER, selector);
    }
    if (style->radius > 0) {
        lv_obj_set_style_radius(obj, style->radius, selector);
    }
}

static void keyboard_apply_default_styles(lv_obj_t *obj, const jsonui_keyboard_spec_t *spec)
{
    const jsonui_keyboard_style_t *default_style = keyboard_find_style(spec, "default");
    if (default_style == NULL) {
        return;
    }
    keyboard_apply_part_style(obj, default_style, LV_STATE_DEFAULT);

    jsonui_keyboard_style_t pressed = *default_style;
    if (pressed.has_pressed_bg_color) {
        pressed.has_bg_color = true;
        pressed.bg_color = pressed.pressed_bg_color;
    }
    if (pressed.has_pressed_text_color) {
        pressed.has_text_color = true;
        pressed.text_color = pressed.pressed_text_color;
    }
    keyboard_apply_part_style(obj, &pressed, LV_STATE_PRESSED);
    keyboard_apply_part_style(obj, keyboard_find_style(spec, "disabled"), LV_STATE_DISABLED);
}

static void keyboard_state_delete(lv_event_t *event)
{
    lv_free(lv_event_get_user_data(event));
}

static const jsonui_keyboard_key_t *keyboard_selected_key(
    lv_obj_t *obj, const jsonui_keyboard_state_t *state
)
{
    const jsonui_keyboard_mode_map_t *map =
        keyboard_find_mode(state->spec, lv_keyboard_get_mode(obj));
    if (map == NULL) {
        return NULL;
    }
    const uint32_t index = lv_keyboard_get_selected_button(obj);
    if (index >= map->key_count) {
        return NULL;
    }
    return &map->keys[index];
}

static void keyboard_set_mode(
    jsonui_keyboard_state_t *state, lv_obj_t *obj, const char *mode
)
{
    const lv_keyboard_mode_t target_mode = keyboard_mode_from_name(mode);
    if (!keyboard_mode_allowed(state->spec, mode) ||
            keyboard_find_mode(state->spec, target_mode) == NULL) {
        lv_keyboard_set_mode(obj, state->current_mode);
        return;
    }
    state->current_mode = target_mode;
    lv_keyboard_set_mode(obj, target_mode);
}

static void keyboard_value_handler(lv_event_t *event)
{
    lv_obj_t *obj = lv_event_get_target(event);
    jsonui_keyboard_state_t *state = keyboard_state(obj);
    if (state == NULL || state->spec == NULL) {
        return;
    }
    state->current_mode = lv_keyboard_get_mode(obj);

    const jsonui_keyboard_key_t *key = keyboard_selected_key(obj, state);
    if (key == NULL) {
        return;
    }

    lv_obj_t *target = state->target;
    if (target != NULL && !lv_obj_is_valid(target)) {
        target = NULL;
        state->target = NULL;
    }

    const char *role = key->role != NULL ? key->role : "";
    if (role[0] == '\0') {
        if (target != NULL && key->text != NULL && key->text[0] != '\0') {
            lv_textarea_add_text(target, key->text);
        }
        return;
    }
    if (strcmp(role, "mode") == 0) {
        keyboard_set_mode(state, obj, key->mode);
        return;
    }
    if (strcmp(role, "ok") == 0) {
        lv_obj_send_event(obj, LV_EVENT_READY, NULL);
        /* The READY handler may delete the target; re-validate before forwarding. */
        if (target != NULL && lv_obj_is_valid(target)) {
            lv_obj_send_event(target, LV_EVENT_READY, NULL);
        }
        return;
    }
    if (strcmp(role, "cancel") == 0) {
        lv_obj_send_event(obj, LV_EVENT_CANCEL, NULL);
        /* The CANCEL handler may delete the target; re-validate before forwarding. */
        if (target != NULL && lv_obj_is_valid(target)) {
            lv_obj_send_event(target, LV_EVENT_CANCEL, NULL);
        }
        return;
    }
    if (target == NULL) {
        return;
    }
    if (strcmp(role, "backspace") == 0) {
        lv_textarea_delete_char(target);
    } else if (strcmp(role, "left") == 0) {
        lv_textarea_cursor_left(target);
    } else if (strcmp(role, "right") == 0) {
        lv_textarea_cursor_right(target);
    } else if (strcmp(role, "space") == 0) {
        lv_textarea_add_text(target, " ");
    }
}

static const char *keyboard_key_style_class(
    const jsonui_keyboard_spec_t *spec, const jsonui_keyboard_key_t *key
)
{
    if (key->style_class != NULL && key->style_class[0] != '\0') {
        return key->style_class;
    }
    const char *role = key->role != NULL ? key->role : "";
    if (strcmp(role, "mode") == 0 && !keyboard_mode_allowed(spec, key->mode)) {
        return "disabled";
    }
    if (strcmp(role, "ok") == 0 || strcmp(role, "cancel") == 0) {
        return "action";
    }
    if (strcmp(role, "mode") == 0) {
        return "mode";
    }
    if (role[0] != '\0') {
        return "special";
    }
    return "default";
}

static void keyboard_draw_handler(lv_event_t *event)
{
    lv_obj_t *obj = lv_event_get_target(event);
    jsonui_keyboard_state_t *state = keyboard_state(obj);
    if (state == NULL || state->spec == NULL) {
        return;
    }
    lv_draw_task_t *task = lv_event_get_draw_task(event);
    if (task == NULL) {
        return;
    }
    lv_draw_dsc_base_t *base = (lv_draw_dsc_base_t *)lv_draw_task_get_draw_dsc(task);
    if (base == NULL || base->part != LV_PART_ITEMS || base->id1 >= JSONUI_KEYBOARD_MAX_KEYS) {
        return;
    }
    const jsonui_keyboard_mode_map_t *map =
        keyboard_find_mode(state->spec, lv_keyboard_get_mode(obj));
    if (map == NULL || base->id1 >= map->key_count) {
        return;
    }
    const jsonui_keyboard_key_t *key = &map->keys[base->id1];
    const jsonui_keyboard_style_t *style =
        keyboard_find_style(state->spec, keyboard_key_style_class(state->spec, key));
    const bool pressed = lv_keyboard_get_selected_button(obj) == base->id1 &&
                         lv_obj_has_state(obj, LV_STATE_PRESSED);

    lv_draw_fill_dsc_t *fill = lv_draw_task_get_fill_dsc(task);
    if (fill != NULL) {
        lv_area_t area;
        lv_draw_task_get_area(task, &area);
        state->key_fill_areas[base->id1] = area;
        state->has_key_fill_area[base->id1] = true;
        if (style != NULL) {
            bool has_color = style->has_bg_color;
            uint32_t rgb = style->bg_color;
            if (pressed && style->has_pressed_bg_color) {
                has_color = true;
                rgb = style->pressed_bg_color;
            }
            if (has_color) {
                fill->color = lv_color_hex(rgb);
                fill->opa = LV_OPA_COVER;
            }
            if (style->radius > 0) {
                fill->radius = style->radius;
            }
        }
    }

    lv_draw_label_dsc_t *label = lv_draw_task_get_label_dsc(task);
    if (label == NULL) {
        return;
    }

    bool has_text_color = false;
    uint32_t text_rgb = 0;
    if (style != NULL) {
        has_text_color = style->has_text_color;
        text_rgb = style->text_color;
        if (pressed && style->has_pressed_text_color) {
            has_text_color = true;
            text_rgb = style->pressed_text_color;
        }
    }

    if (key->image_id != NULL && key->image_id[0] != '\0' &&
            key->image_width > 0 && key->image_height > 0) {
        const lv_image_dsc_t *image = jsonui_image_get(key->image_id);
        if (image != NULL) {
            lv_area_t area;
            if (state->has_key_fill_area[base->id1]) {
                area = state->key_fill_areas[base->id1];
            } else {
                lv_draw_task_get_area(task, &area);
            }
            const int32_t source_size =
                key->image_width > key->image_height ? key->image_width : key->image_height;
            const int32_t target_size =
                state->spec->icon_size > 0 ? state->spec->icon_size : source_size;
            uint32_t scale = LV_SCALE_NONE;
            if (target_size > 0 && source_size > 0) {
                const int64_t scaled =
                    ((int64_t)target_size * LV_SCALE_NONE + source_size / 2) / source_size;
                scale = (uint32_t)(scaled < 1 ? 1 : scaled);
            }
            const int32_t center_x = area.x1 + lv_area_get_width(&area) / 2;
            const int32_t center_y = area.y1 + lv_area_get_height(&area) / 2;
            lv_area_t image_area;
            image_area.x1 = center_x - key->image_width / 2;
            image_area.y1 = center_y - key->image_height / 2;
            image_area.x2 = image_area.x1 + key->image_width - 1;
            image_area.y2 = image_area.y1 + key->image_height - 1;

            lv_draw_image_dsc_t image_dsc;
            lv_draw_image_dsc_init(&image_dsc);
            image_dsc.base.layer = base->layer;
            image_dsc.base.obj = obj;
            image_dsc.src = image;
            image_dsc.scale_x = scale;
            image_dsc.scale_y = scale;
            image_dsc.pivot.x = key->image_width / 2;
            image_dsc.pivot.y = key->image_height / 2;
            image_dsc.opa = LV_OPA_COVER;
            if (has_text_color) {
                image_dsc.recolor = lv_color_hex(text_rgb);
                image_dsc.recolor_opa = LV_OPA_COVER;
            }
            image_dsc.antialias = true;
            lv_draw_image(base->layer, &image_dsc, &image_area);
            label->opa = LV_OPA_TRANSP;
            return;
        }
    }

    if (has_text_color) {
        label->color = lv_color_hex(text_rgb);
        label->opa = LV_OPA_COVER;
    }
}

void jsonui_keyboard_apply(lv_obj_t *obj, const jsonui_keyboard_spec_t *spec)
{
    if (obj == NULL || spec == NULL) {
        return;
    }
    jsonui_keyboard_state_t *state = keyboard_state(obj);
    if (state == NULL) {
        state = (jsonui_keyboard_state_t *)lv_malloc(sizeof(*state));
        if (state == NULL) {
            return;
        }
        memset(state, 0, sizeof(*state));
        state->spec = spec;
        lv_obj_set_user_data(obj, state);
        lv_obj_add_event_cb(obj, keyboard_state_delete, LV_EVENT_DELETE, state);
        lv_obj_add_event_cb(obj, keyboard_value_handler, LV_EVENT_VALUE_CHANGED, NULL);
        lv_obj_add_event_cb(obj, keyboard_draw_handler, LV_EVENT_DRAW_TASK_ADDED, NULL);
        lv_obj_add_flag(obj, LV_OBJ_FLAG_SEND_DRAW_TASK_EVENTS);
    } else {
        state->spec = spec;
    }

    state->current_mode = lv_keyboard_get_mode(obj);
    keyboard_apply_default_styles(obj, spec);
    for (size_t i = 0; i < spec->mode_count; ++i) {
        const jsonui_keyboard_mode_map_t *map = &spec->modes[i];
        lv_keyboard_set_map(obj, (lv_keyboard_mode_t)map->mode, map->map, map->controls);
    }
    lv_keyboard_set_textarea(obj, NULL);
}

void jsonui_keyboard_set_target(lv_obj_t *obj, lv_obj_t *target)
{
    jsonui_keyboard_state_t *state = keyboard_state(obj);
    if (state == NULL) {
        return;
    }
    state->target = target;
    lv_keyboard_set_textarea(obj, NULL);
}
