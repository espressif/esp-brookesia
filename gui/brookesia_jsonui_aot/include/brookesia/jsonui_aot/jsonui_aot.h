/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if __has_include("lvgl/lvgl.h")
#   include "lvgl/lvgl.h"
#else
#   include "lvgl.h"
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------------- */
/* Font and image registries                                                  */
/* ------------------------------------------------------------------------- */

void jsonui_font_register(const char *id, const lv_font_t *font);
bool jsonui_font_register_file(const char *id, const char *path, int32_t size);
const lv_font_t *jsonui_font_get(const char *id, int32_t size);
void jsonui_font_reset(void);

void jsonui_image_register(const char *id, const lv_image_dsc_t *image);
const lv_image_dsc_t *jsonui_image_get(const char *id);
void jsonui_image_reset(void);

typedef bool (*jsonui_font_lazy_loader_t)(const char *id, int32_t size);
typedef bool (*jsonui_image_lazy_loader_t)(const char *id);

void jsonui_font_set_lazy_loader(jsonui_font_lazy_loader_t loader);
void jsonui_image_set_lazy_loader(jsonui_image_lazy_loader_t loader);

/* Optional size -> font resolver for layout text that carries no font id.
 * When installed, jsonui_font_get() asks it before falling back to the
 * built-in Montserrat ladder; returning NULL keeps the built-in behaviour. */
typedef const lv_font_t *(*jsonui_font_resolver_t)(int32_t size);
void jsonui_font_set_default_resolver(jsonui_font_resolver_t resolver);

typedef enum jsonui_i18n_target {
    JSONUI_I18N_LABEL = 0,
    JSONUI_I18N_CHECKBOX = 1,
    JSONUI_I18N_TEXTAREA = 2,
    JSONUI_I18N_PLACEHOLDER = 3,
} jsonui_i18n_target_t;

typedef const char *(*jsonui_i18n_resolver_t)(const char *id);

void jsonui_i18n_set_resolver(jsonui_i18n_resolver_t resolver);
void jsonui_i18n_bind(lv_obj_t *obj, jsonui_i18n_target_t target, const char *id);
void jsonui_i18n_refresh(void);

/* ------------------------------------------------------------------------- */
/* Data subjects                                                              */
/* ------------------------------------------------------------------------- */

bool jsonui_subject_register_int(const char *key, int32_t initial);
bool jsonui_subject_register_string(const char *key, const char *initial);
bool jsonui_subject_set_int(const char *key, int32_t value);
bool jsonui_subject_set_string(const char *key, const char *value);
int32_t jsonui_subject_get_int(const char *key);
const char *jsonui_subject_get_string(const char *key);
bool jsonui_subject_has(const char *key);
void jsonui_subject_reset(void);

bool jsonui_bind_label_text(lv_obj_t *obj, const char *key);
bool jsonui_bind_text_input(lv_obj_t *obj, const char *key);
bool jsonui_bind_placeholder(lv_obj_t *obj, const char *key);
bool jsonui_bind_value(lv_obj_t *obj, const char *key);
bool jsonui_bind_checked(lv_obj_t *obj, const char *key);
bool jsonui_bind_selected(lv_obj_t *obj, const char *key);
bool jsonui_bind_hidden(lv_obj_t *obj, const char *key);
bool jsonui_bind_disabled(lv_obj_t *obj, const char *key);
bool jsonui_bind_click_area(lv_obj_t *obj, const char *key);
bool jsonui_bind_step(lv_obj_t *obj, const char *key);

/* ------------------------------------------------------------------------- */
/* Range stepping: LVGL 9.5 widgets have no native step. The AOT side emits   */
/* a snap-on-value-changed callback for slider/progressBar/arc when the       */
/* document sets rangeProps.step != 1, mirroring the runtime backend.         */
/* ------------------------------------------------------------------------- */

void jsonui_range_snap_register(lv_obj_t *obj, int32_t min, int32_t max, int32_t step);

/* ------------------------------------------------------------------------- */
/* Page-local view registry: absolute path -> lv_obj_t *                      */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_view_registry jsonui_view_registry_t;

jsonui_view_registry_t *jsonui_registry_create(void);
void jsonui_registry_destroy(jsonui_view_registry_t *registry);
void jsonui_registry_add(jsonui_view_registry_t *registry, const char *path, lv_obj_t *obj);
void jsonui_registry_add_alloc(jsonui_view_registry_t *registry, void *ptr);
lv_obj_t *jsonui_registry_find(jsonui_view_registry_t *registry, const char *path);
size_t jsonui_registry_size(jsonui_view_registry_t *registry);
void jsonui_registry_clear(jsonui_view_registry_t *registry);

/* ------------------------------------------------------------------------- */
/* Actions                                                                    */
/* ------------------------------------------------------------------------- */

typedef void (*jsonui_action_handler_t)(const char *action, lv_obj_t *target, void *user_data);

void jsonui_set_action_handler(jsonui_action_handler_t handler, void *user_data);
void jsonui_dispatch_action(const char *action, lv_obj_t *target);

/* Implemented by the application (or the generated handlers file). A weak
 * default is provided so generated code always links. */
void jsonui_app_on_action(const char *action, lv_obj_t *target);

/* ------------------------------------------------------------------------- */
/* Property updates / event effects                                           */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_property_update {
    const char *target;
    const char *field;
    const char *value;
} jsonui_property_update_t;

typedef enum jsonui_anim_property {
    JSONUI_ANIM_OPACITY = 0,
    JSONUI_ANIM_X,
    JSONUI_ANIM_Y,
    JSONUI_ANIM_WIDTH,
    JSONUI_ANIM_HEIGHT,
    JSONUI_ANIM_SCALE,
    JSONUI_ANIM_ANGLE,
    JSONUI_ANIM_OFFSET_X,
    JSONUI_ANIM_OFFSET_Y,
} jsonui_anim_property_t;

typedef enum jsonui_anim_easing {
    JSONUI_EASE_LINEAR = 0,
    JSONUI_EASE_IN,
    JSONUI_EASE_OUT,
    JSONUI_EASE_IN_OUT,
    JSONUI_EASE_OVERSHOOT,
    JSONUI_EASE_BOUNCE,
    JSONUI_EASE_STEP,
} jsonui_anim_easing_t;

typedef struct jsonui_anim_spec {
    jsonui_anim_property_t property;
    int32_t from_mode;   /* 0 = absolute, 1 = current */
    int32_t from;
    int32_t to_mode;     /* 0 = absolute, 1 = relative */
    int32_t to;
    int32_t duration;
    int32_t delay;
    jsonui_anim_easing_t easing;
    int32_t repeat;
    bool playback;
} jsonui_anim_spec_t;

void jsonui_anim_start(lv_obj_t *obj, const jsonui_anim_spec_t *spec);
void jsonui_anim_stop(lv_obj_t *obj, jsonui_anim_property_t property);

/* Two-color segmented arc gradient (main part = 0, indicator = 1). */
void jsonui_arc_gradient_add(
    lv_obj_t *arc, jsonui_view_registry_t *registry, int32_t part,
    uint32_t start_rgb, uint32_t end_rgb, int32_t segments
);

/* ------------------------------------------------------------------------- */
/* Custom keyboard layouts                                                    */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_keyboard_key {
    const char *text;
    const char *role;
    const char *mode;
    const char *style_class;
    const char *image_id;
    int32_t image_width;
    int32_t image_height;
} jsonui_keyboard_key_t;

typedef struct jsonui_keyboard_mode_map {
    int32_t mode; /* lv_keyboard_mode_t */
    const char *const *map;
    const lv_buttonmatrix_ctrl_t *controls;
    const jsonui_keyboard_key_t *keys;
    size_t key_count;
} jsonui_keyboard_mode_map_t;

typedef struct jsonui_keyboard_style {
    const char *name;
    bool has_bg_color;
    uint32_t bg_color;
    bool has_text_color;
    uint32_t text_color;
    bool has_pressed_bg_color;
    uint32_t pressed_bg_color;
    bool has_pressed_text_color;
    uint32_t pressed_text_color;
    int32_t radius;
} jsonui_keyboard_style_t;

typedef struct jsonui_keyboard_spec {
    int32_t icon_size;
    bool popovers;
    const char *const *allowed_modes;
    size_t allowed_mode_count;
    const jsonui_keyboard_mode_map_t *modes;
    size_t mode_count;
    const jsonui_keyboard_style_t *styles;
    size_t style_count;
} jsonui_keyboard_spec_t;

void jsonui_keyboard_apply(lv_obj_t *obj, const jsonui_keyboard_spec_t *spec);
void jsonui_keyboard_set_target(lv_obj_t *obj, lv_obj_t *target);

/* ------------------------------------------------------------------------- */
/* FrameView frame sources                                                    */
/* ------------------------------------------------------------------------- */

typedef enum jsonui_frame_format {
    JSONUI_FRAME_RGB565 = 0,
    JSONUI_FRAME_RGB888 = 1,
} jsonui_frame_format_t;

typedef struct jsonui_frame_buffer {
    const void *data;
    int32_t width;
    int32_t height;
    int32_t stride_bytes;
    jsonui_frame_format_t format;
    bool has_dirty;
    int32_t x;
    int32_t y;
    int32_t dirty_width;
    int32_t dirty_height;
} jsonui_frame_buffer_t;

typedef void (*jsonui_frame_push_cb_t)(void *ctx, const jsonui_frame_buffer_t *frame);

typedef struct jsonui_frame_sink {
    void *ctx;
    bool (*register_output)(
        void *ctx, const char *name, int32_t width, int32_t height, jsonui_frame_format_t format
    );
    void (*unregister_output)(void *ctx, const char *name);
    bool (*subscribe)(
        void *ctx, const char *name, jsonui_frame_push_cb_t callback, void *callback_ctx,
        void **handle
    );
    void (*unsubscribe)(void *ctx, void *handle);
} jsonui_frame_sink_t;

void jsonui_frame_view_set_sink(const jsonui_frame_sink_t *sink);
void jsonui_frame_view_apply(
    lv_obj_t *obj, const char *output_name, bool auto_register, jsonui_frame_format_t format
);
void jsonui_frame_view_push(lv_obj_t *obj, const jsonui_frame_buffer_t *frame);

/* Optional thread gate around frame updates. When frames are pushed from a
 * non-GUI thread, install a gate that takes and releases the LVGL lock
 * (recursive locks such as the ESP adapter lock are safe to re-enter from the
 * GUI thread). By default updates run unlocked (single-threaded hosts). */
typedef void (*jsonui_frame_gate_fn_t)(void);
void jsonui_frame_view_set_thread_gate(jsonui_frame_gate_fn_t lock, jsonui_frame_gate_fn_t unlock);

typedef enum jsonui_effect_type {
    JSONUI_EFFECT_EMIT_ACTION = 0,
    JSONUI_EFFECT_SET_PROPERTIES = 1,
    JSONUI_EFFECT_START_ANIMATION = 2,
    JSONUI_EFFECT_STOP_ANIMATION = 3,
} jsonui_effect_type_t;

typedef struct jsonui_effect {
    int32_t type;
    const char *target;
    const char *action;
    const char *animation_id;
    const jsonui_anim_spec_t *animation;
    jsonui_anim_property_t stop_property;
    const jsonui_property_update_t *updates;
    size_t update_count;
    bool require_valid_press;
} jsonui_effect_t;

typedef struct jsonui_event_binding {
    int32_t event_code;          /* lv_event_code_t */
    const char *action;          /* optional direct action */
    const jsonui_effect_t *effects;
    size_t effect_count;
} jsonui_event_binding_t;

void jsonui_bind_event(lv_obj_t *obj, jsonui_view_registry_t *registry, const jsonui_event_binding_t *binding);
void jsonui_apply_property(
    jsonui_view_registry_t *registry, lv_obj_t *self, const char *target, const char *field,
    const char *value
);

/* ------------------------------------------------------------------------- */
/* Screen descriptors and navigation (B2 minimal control plane)               */
/* ------------------------------------------------------------------------- */

typedef lv_obj_t *(*jsonui_screen_create_t)(lv_obj_t *parent);
typedef void *(*jsonui_screen_create_begin_t)(lv_obj_t *parent, bool hidden);
typedef bool (*jsonui_screen_create_step_t)(void *state, int32_t budget_us);
typedef lv_obj_t *(*jsonui_screen_create_finish_t)(void *state);

typedef struct jsonui_screen_desc {
    const char *id;
    const char *path;
    jsonui_screen_create_t create;
    bool dynamic;
    bool prewarm;
    bool staged;
    int32_t stage_budget_us;
    int32_t stage_interval_ms;
    jsonui_screen_create_begin_t create_begin;
    jsonui_screen_create_step_t create_step;
    jsonui_screen_create_finish_t create_finish;
} jsonui_screen_desc_t;

void jsonui_screens_register(const jsonui_screen_desc_t *descriptors, size_t count);
void jsonui_screen_bind_action(const char *action, const char *screen_id);
void jsonui_screen_bind_transition(const char *from, const char *action, const char *screen_id);
bool jsonui_screen_navigate(const char *action);
bool jsonui_screen_show(const char *screen_id);
bool jsonui_screen_hide(const char *screen_id);
bool jsonui_screen_destroy(const char *screen_id);
void jsonui_screens_prewarm(lv_obj_t *parent);
bool jsonui_screen_prewarm(const char *screen_id);
int32_t jsonui_screen_visible_count(lv_obj_t *container);
const char *jsonui_screen_active(void);

/* ------------------------------------------------------------------------- */
/* Performance marks                                                          */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_perf {
    uint32_t create_cost_ms;
    uint32_t show_cost_ms;
    uint32_t hide_cost_ms;
    uint32_t flow_cost_ms;
} jsonui_perf_t;

typedef struct jsonui_profile {
    uint64_t style_us;
    uint64_t placement_us;
    uint64_t registry_us;
    uint64_t font_us;
    uint64_t event_us;
    uint64_t layout_us;
    uint64_t object_us;
} jsonui_profile_t;

void jsonui_perf_begin(uint32_t *start_ms);
void jsonui_perf_end(uint32_t *start_ms, uint32_t *cost_ms);
const jsonui_perf_t *jsonui_screen_perf(void);

void jsonui_profile_reset(void);
const jsonui_profile_t *jsonui_profile_get(void);
void jsonui_profile_add_style(uint64_t us);
void jsonui_profile_add_placement(uint64_t us);
void jsonui_profile_add_registry(uint64_t us);
void jsonui_profile_add_font(uint64_t us);
void jsonui_profile_add_event(uint64_t us);
void jsonui_profile_add_layout(uint64_t us);
void jsonui_profile_begin_style(uint64_t *start_us);
void jsonui_profile_end_style(uint64_t *start_us);
void jsonui_profile_begin_object(uint64_t *start_us);
void jsonui_profile_end_object(uint64_t *start_us);
void jsonui_profile_begin_layout(uint64_t *start_us);
void jsonui_profile_end_layout(uint64_t *start_us);

#ifdef __cplusplus
}
#endif
