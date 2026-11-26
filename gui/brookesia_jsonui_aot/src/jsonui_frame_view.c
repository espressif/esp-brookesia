/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/jsonui_aot.h"

#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

typedef struct jsonui_frame_view_state {
    lv_obj_t *obj;
    char *output_name;
    bool auto_register;
    jsonui_frame_format_t format;
    bool registered;
    bool size_hook;
    void *subscription;
    uint8_t *shadow;
    size_t shadow_size;
    lv_image_dsc_t descriptor;
    int32_t width;
    int32_t height;
    int32_t stride;
    bool has_frame;
    atomic_int inflight;
    atomic_bool closing;
} jsonui_frame_view_state_t;

static jsonui_frame_sink_t s_sink;
static pthread_mutex_t s_frame_life = PTHREAD_MUTEX_INITIALIZER;
static bool s_has_sink;
static jsonui_frame_gate_fn_t s_gate_lock;
static jsonui_frame_gate_fn_t s_gate_unlock;
static bool s_has_gate;

static void frame_view_size_handler(lv_event_t *event);

static size_t frame_bytes_per_pixel(jsonui_frame_format_t format)
{
    switch (format) {
    case JSONUI_FRAME_RGB565:
        return 2;
    case JSONUI_FRAME_RGB888:
        return 3;
    default:
        return 0;
    }
}

static lv_color_format_t frame_lv_color_format(jsonui_frame_format_t format)
{
    return format == JSONUI_FRAME_RGB888 ? LV_COLOR_FORMAT_RGB888 : LV_COLOR_FORMAT_RGB565;
}

static char *frame_strdup(const char *value)
{
    const size_t size = strlen(value) + 1;
    char *copy = (char *)lv_malloc(size);
    if (copy != NULL) {
        memcpy(copy, value, size);
    }
    return copy;
}

static jsonui_frame_view_state_t *frame_view_state(lv_obj_t *obj)
{
    return (jsonui_frame_view_state_t *)lv_obj_get_user_data(obj);
}

static void frame_view_free(jsonui_frame_view_state_t *state)
{
    if (state->shadow != NULL) {
        lv_free(state->shadow);
    }
    if (state->output_name != NULL) {
        lv_free(state->output_name);
    }
    lv_free(state);
}

/* Returns false when the view is going away. The caller must not touch state. */
static bool frame_view_enter(jsonui_frame_view_state_t *state)
{
    pthread_mutex_lock(&s_frame_life);
    if (atomic_load(&state->closing)) {
        pthread_mutex_unlock(&s_frame_life);
        return false;
    }
    atomic_fetch_add(&state->inflight, 1);
    pthread_mutex_unlock(&s_frame_life);
    return true;
}

static void frame_view_leave(jsonui_frame_view_state_t *state)
{
    pthread_mutex_lock(&s_frame_life);
    const int left = atomic_fetch_sub(&state->inflight, 1) - 1;
    const bool retire = left == 0 && atomic_load(&state->closing);
    if (retire) {
        atomic_store(&state->inflight, -1);
    }
    pthread_mutex_unlock(&s_frame_life);
    if (retire) {
        frame_view_free(state);
    }
}

static void frame_view_update(jsonui_frame_view_state_t *state, const jsonui_frame_buffer_t *frame)
{
    if (state == NULL || frame == NULL || frame->data == NULL || state->obj == NULL) {
        return;
    }
    if (!frame_view_enter(state)) {
        return;
    }
    const size_t bytes_per_pixel = frame_bytes_per_pixel(frame->format);
    if (bytes_per_pixel == 0 || frame->width <= 0 || frame->height <= 0 ||
            frame->stride_bytes < frame->width * (int32_t)bytes_per_pixel) {
        frame_view_leave(state);
        return;
    }

    bool dirty = frame->has_dirty && frame->dirty_width > 0 && frame->dirty_height > 0 &&
                 frame->x >= 0 && frame->y >= 0 &&
                 frame->x + frame->dirty_width <= frame->width &&
                 frame->y + frame->dirty_height <= frame->height;
    const size_t shadow_size = (size_t)frame->stride_bytes * (size_t)frame->height;
    if (shadow_size > UINT32_MAX) {
        frame_view_leave(state);
        return;
    }

    if (s_has_gate) {
        s_gate_lock();
    }
    if (atomic_load(&state->closing) || !lv_obj_is_valid(state->obj)) {
        if (s_has_gate) {
            s_gate_unlock();
        }
        frame_view_leave(state);
        return;
    }

    if (state->shadow_size != shadow_size) {
        uint8_t *shadow = (uint8_t *)lv_realloc(state->shadow, shadow_size);
        if (shadow == NULL) {
            if (s_has_gate) {
                s_gate_unlock();
            }
            frame_view_leave(state);
            return;
        }
        state->shadow = shadow;
        state->shadow_size = shadow_size;
        state->has_frame = false;
    }

    const uint8_t *source = (const uint8_t *)frame->data;
    /* A freshly (re)allocated shadow has no prior content; dirty rects need a full copy first. */
    if (dirty && state->has_frame) {
        const size_t row_bytes = (size_t)frame->dirty_width * bytes_per_pixel;
        const size_t x_offset = (size_t)frame->x * bytes_per_pixel;
        for (int32_t row = 0; row < frame->dirty_height; ++row) {
            const size_t offset = ((size_t)frame->y + (size_t)row) * (size_t)frame->stride_bytes +
                                  x_offset;
            memcpy(state->shadow + offset, source + offset, row_bytes);
        }
    } else {
        memcpy(state->shadow, source, shadow_size);
    }

    const bool descriptor_changed = !state->has_frame ||
                                    state->descriptor.header.w != (uint32_t)frame->width ||
                                    state->descriptor.header.h != (uint32_t)frame->height ||
                                    state->descriptor.header.stride != (uint32_t)frame->stride_bytes ||
                                    state->descriptor.header.cf != frame_lv_color_format(frame->format) ||
                                    state->descriptor.data != state->shadow;
    state->descriptor = (lv_image_dsc_t) {};
    state->descriptor.header.magic = LV_IMAGE_HEADER_MAGIC;
    state->descriptor.header.cf = frame_lv_color_format(frame->format);
    state->descriptor.header.flags = 0;
    state->descriptor.header.w = (uint32_t)frame->width;
    state->descriptor.header.h = (uint32_t)frame->height;
    state->descriptor.header.stride = (uint32_t)frame->stride_bytes;
    state->descriptor.data_size = (uint32_t)shadow_size;
    state->descriptor.data = state->shadow;

    if (descriptor_changed) {
        lv_image_set_src(state->obj, &state->descriptor);
    }
    lv_obj_invalidate(state->obj);
    state->width = frame->width;
    state->height = frame->height;
    state->stride = frame->stride_bytes;
    state->format = frame->format;
    state->has_frame = true;

    if (s_has_gate) {
        s_gate_unlock();
    }
    frame_view_leave(state);
}

static void frame_view_on_frame(void *ctx, const jsonui_frame_buffer_t *frame)
{
    frame_view_update((jsonui_frame_view_state_t *)ctx, frame);
}

static void frame_view_register(jsonui_frame_view_state_t *state)
{
    if (!s_has_sink || state->registered || state->obj == NULL) {
        return;
    }
    const int32_t width = lv_obj_get_width(state->obj);
    const int32_t height = lv_obj_get_height(state->obj);
    if (width <= 0 || height <= 0) {
        if (!state->size_hook) {
            lv_obj_add_event_cb(
                state->obj, frame_view_size_handler, LV_EVENT_SIZE_CHANGED, state
            );
            state->size_hook = true;
        }
        return;
    }

    if (state->auto_register && s_sink.register_output != NULL) {
        if (!s_sink.register_output(s_sink.ctx, state->output_name, width, height, state->format)) {
            return;
        }
    }
    void *handle = NULL;
    if (s_sink.subscribe != NULL) {
        if (!s_sink.subscribe(
                    s_sink.ctx, state->output_name, frame_view_on_frame, state, &handle
                )) {
            if (state->auto_register && s_sink.unregister_output != NULL) {
                s_sink.unregister_output(s_sink.ctx, state->output_name);
            }
            return;
        }
    }
    state->subscription = handle;
    state->registered = true;
    state->width = width;
    state->height = height;
}

static void frame_view_size_handler(lv_event_t *event)
{
    frame_view_register((jsonui_frame_view_state_t *)lv_event_get_user_data(event));
}

static void frame_view_delete(lv_event_t *event)
{
    jsonui_frame_view_state_t *state = (jsonui_frame_view_state_t *)lv_event_get_user_data(event);
    if (state == NULL) {
        return;
    }
    /* Mark the view closed before unsubscribe. A sink must not wait for the
     * in-flight callback while the GUI lock (the frame gate) is held; the
     * callback observes `closing` and releases the state itself. */
    pthread_mutex_lock(&s_frame_life);
    atomic_store(&state->closing, true);
    bool retire = atomic_load(&state->inflight) == 0;
    if (retire) {
        atomic_store(&state->inflight, -1);
    }
    pthread_mutex_unlock(&s_frame_life);
    if (state->registered && s_has_sink) {
        if (s_sink.unsubscribe != NULL) {
            s_sink.unsubscribe(s_sink.ctx, state->subscription);
        }
        if (state->auto_register && s_sink.unregister_output != NULL) {
            s_sink.unregister_output(s_sink.ctx, state->output_name);
        }
    }
    if (!retire) {
        pthread_mutex_lock(&s_frame_life);
        if (atomic_load(&state->inflight) == 0) {
            retire = true;
            atomic_store(&state->inflight, -1);
        }
        pthread_mutex_unlock(&s_frame_life);
    }
    if (retire) {
        frame_view_free(state);
    }
}

void jsonui_frame_view_set_sink(const jsonui_frame_sink_t *sink)
{
    if (sink == NULL) {
        memset(&s_sink, 0, sizeof(s_sink));
        s_has_sink = false;
        return;
    }
    s_sink = *sink;
    s_has_sink = true;
}

void jsonui_frame_view_set_thread_gate(jsonui_frame_gate_fn_t lock, jsonui_frame_gate_fn_t unlock)
{
    s_gate_lock = lock;
    s_gate_unlock = unlock;
    s_has_gate = lock != NULL && unlock != NULL;
}

void jsonui_frame_view_apply(
    lv_obj_t *obj, const char *output_name, bool auto_register, jsonui_frame_format_t format
)
{
    if (obj == NULL || output_name == NULL || frame_bytes_per_pixel(format) == 0) {
        return;
    }
    if (frame_view_state(obj) != NULL) {
        return;
    }
    jsonui_frame_view_state_t *state = (jsonui_frame_view_state_t *)lv_malloc(sizeof(*state));
    if (state == NULL) {
        return;
    }
    memset(state, 0, sizeof(*state));
    atomic_init(&state->inflight, 0);
    atomic_init(&state->closing, false);
    state->obj = obj;
    state->auto_register = auto_register;
    state->format = format;
    state->output_name = frame_strdup(output_name);
    if (state->output_name == NULL) {
        lv_free(state);
        return;
    }
    lv_obj_set_user_data(obj, state);
    lv_obj_add_event_cb(obj, frame_view_delete, LV_EVENT_DELETE, state);
    frame_view_register(state);
}

void jsonui_frame_view_push(lv_obj_t *obj, const jsonui_frame_buffer_t *frame)
{
    jsonui_frame_view_state_t *state = frame_view_state(obj);
    if (state != NULL) {
        frame_view_update(state, frame);
    }
}
