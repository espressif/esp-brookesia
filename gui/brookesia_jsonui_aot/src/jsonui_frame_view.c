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

struct jsonui_frame_view_state;

typedef struct frame_reap_job {
    struct frame_reap_job *next;
    struct jsonui_frame_view_state *state;
    void *subscription;
    bool registered;
    bool auto_register;
    bool has_sink;
    jsonui_frame_sink_t sink;
} frame_reap_job_t;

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
    /* Delete holds this until unsubscribe finishes, so a callback cannot free
     * the state while the delete path still refers to it. */
    atomic_int owners;
    /* Allocated with the state so delete never depends on a later malloc. */
    frame_reap_job_t reap;
    /* Latest layout and the queued task that should use it. Both advance under
     * s_frame_life. A later layout replaces the pending pair only when its
     * version is newer. */
    uint32_t layout_version;
    int32_t pending_width;
    int32_t pending_height;
    uint32_t pending_version;
    /* Copied under the claim lock for the reaper that owns this bind.
     * Only that reaper reads them, and only as locals for the bind call. */
    int32_t claimed_width;
    int32_t claimed_height;
    uint32_t claimed_version;
    struct jsonui_frame_view_state *retry_next;
    bool retry_queued;
    /* Set while this state is inside frame_view_bind, including the sink calls. */
    bool binding;
} jsonui_frame_view_state_t;

static jsonui_frame_sink_t s_sink;
static pthread_mutex_t s_frame_life = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t s_reaper_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t s_reaper_cond = PTHREAD_COND_INITIALIZER;
static frame_reap_job_t *s_reaper_head;
static const char *s_reaping_name;
static pthread_t s_reaper;
static bool s_reaper_started;
static jsonui_frame_view_state_t *s_retry_head;

/* Host tests override this to observe that a release has already collected
 * waiters. The empty definition keeps firmware free of that hook. */
void jsonui_frame_view_test_reap_hook(void);
__attribute__((weak)) void jsonui_frame_view_test_reap_hook(void)
{
}

/* Host tests pause here after a waiter is queued and before this bind exits.
 * `queued` is the local result of this attempt, not a reread of shared state. */
void jsonui_frame_view_test_deferred_hook(bool queued);
__attribute__((weak)) void jsonui_frame_view_test_deferred_hook(bool queued)
{
    (void)queued;
}

/* Host tests pause here after a bind has dropped its claim without subscribing. */
void jsonui_frame_view_test_bind_idle_hook(void);
__attribute__((weak)) void jsonui_frame_view_test_bind_idle_hook(void)
{
}

bool jsonui_frame_view_test_has_waiter(void);

bool jsonui_frame_view_test_has_waiter(void)
{
    bool pending = false;

    pthread_mutex_lock(&s_frame_life);
    pthread_mutex_lock(&s_reaper_lock);
    pending = s_retry_head != NULL;
    pthread_mutex_unlock(&s_reaper_lock);
    pthread_mutex_unlock(&s_frame_life);
    return pending;
}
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

/* Caller holds s_frame_life. inflight == -1 is the tombstone. */
static bool frame_view_claim_free(jsonui_frame_view_state_t *state)
{
    if (atomic_load(&state->inflight) != 0 || !atomic_load(&state->closing) ||
            atomic_load(&state->owners) != 0) {
        return false;
    }
    atomic_store(&state->inflight, -1);
    return true;
}

static void frame_view_leave(jsonui_frame_view_state_t *state)
{
    pthread_mutex_lock(&s_frame_life);
    if (atomic_load(&state->inflight) > 0) {
        atomic_fetch_sub(&state->inflight, 1);
    }
    const bool retire = frame_view_claim_free(state);
    pthread_mutex_unlock(&s_frame_life);
    if (retire) {
        frame_view_free(state);
    }
}

static void frame_view_drop_owner(jsonui_frame_view_state_t *state)
{
    pthread_mutex_lock(&s_frame_life);
    if (atomic_load(&state->owners) > 0) {
        atomic_fetch_sub(&state->owners, 1);
    }
    const bool retire = frame_view_claim_free(state);
    pthread_mutex_unlock(&s_frame_life);
    if (retire) {
        frame_view_free(state);
    }
}

static void frame_view_bind(
    jsonui_frame_view_state_t *state, int32_t width, int32_t height, bool claimed,
    uint32_t claimed_version
);
static jsonui_frame_view_state_t *frame_view_take_retry(const char *name);

static void frame_view_unsubscribe(frame_reap_job_t *job)
{
    if (!job->registered || !job->has_sink) {
        return;
    }
    if (job->sink.unsubscribe != NULL) {
        job->sink.unsubscribe(job->sink.ctx, job->subscription);
    }
    if (job->auto_register && job->sink.unregister_output != NULL) {
        job->sink.unregister_output(job->sink.ctx, job->state->output_name);
    }
}

static void *frame_view_reaper(void *arg)
{
    (void)arg;
    for (;;) {
        pthread_mutex_lock(&s_reaper_lock);
        while (s_reaper_head == NULL) {
            pthread_cond_wait(&s_reaper_cond, &s_reaper_lock);
        }
        frame_reap_job_t *job = s_reaper_head;
        s_reaper_head = job->next;
        job->next = NULL;
        s_reaping_name = job->state->output_name;
        pthread_mutex_unlock(&s_reaper_lock);
        /* Unsubscribe outside the GUI gate. A sink that waits for the in-flight
         * callback can run here while delete returns and drops the lock the
         * callback needs. The job lives inside the state, which stays allocated
         * until the owner is dropped. */
        frame_view_unsubscribe(job);
        /* Collect waiters under the same lock that publishes the busy name.
         * A view that observes the name as busy is already on the list. */
        jsonui_frame_view_state_t *waiting = frame_view_take_retry(job->state->output_name);
        while (waiting != NULL) {
            jsonui_frame_view_state_t *next = waiting->retry_next;
            /* Locals from the claim. A size callback may update pending_* for
             * the next task, but it cannot change this attempt. */
            const int32_t width = waiting->claimed_width;
            const int32_t height = waiting->claimed_height;
            const uint32_t version = waiting->claimed_version;
            waiting->retry_next = NULL;
            frame_view_bind(waiting, width, height, true, version);
            frame_view_drop_owner(waiting);
            waiting = next;
        }
        frame_view_drop_owner(job->state);
    }
    return NULL;
}

/* The reaper is started before subscribe, so delete never has to create a
 * thread or allocate a job while a callback may already be waiting on the gate. */
static bool frame_view_ensure_reaper(void)
{
    bool ready = true;
    pthread_mutex_lock(&s_reaper_lock);
    if (!s_reaper_started) {
        if (pthread_create(&s_reaper, NULL, frame_view_reaper, NULL) != 0) {
            ready = false;
        } else {
            pthread_detach(s_reaper);
            s_reaper_started = true;
        }
    }
    pthread_mutex_unlock(&s_reaper_lock);
    return ready;
}

static void frame_view_enqueue(frame_reap_job_t *job)
{
    pthread_mutex_lock(&s_reaper_lock);
    job->next = s_reaper_head;
    s_reaper_head = job;
    pthread_cond_signal(&s_reaper_cond);
    pthread_mutex_unlock(&s_reaper_lock);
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

/* Caller holds s_reaper_lock. */
static bool frame_view_name_busy_locked(const char *name)
{
    if (name == NULL) {
        return false;
    }
    if (s_reaping_name != NULL && strcmp(s_reaping_name, name) == 0) {
        return true;
    }
    for (frame_reap_job_t *job = s_reaper_head; job != NULL; job = job->next) {
        if (job->state->output_name != NULL && strcmp(job->state->output_name, name) == 0) {
            return true;
        }
    }
    return false;
}

/* Caller holds s_frame_life. */
static void frame_view_publish_layout_locked(
    jsonui_frame_view_state_t *state, int32_t width, int32_t height
)
{
    state->layout_version++;
    state->pending_width = width;
    state->pending_height = height;
    state->pending_version = state->layout_version;
}

/* Queue under the same locks that clear the busy name and collect waiters.
 * Returns true when this view will be bound by the reaper. A pending layout
 * is replaced only when this attempt's version is the newest one. */
static bool frame_view_defer_if_busy(
    jsonui_frame_view_state_t *state, int32_t width, int32_t height,
    uint32_t task_version
)
{
    bool queued = false;

    pthread_mutex_lock(&s_frame_life);
    pthread_mutex_lock(&s_reaper_lock);
    if (!atomic_load(&state->closing) &&
            frame_view_name_busy_locked(state->output_name)) {
        if (!state->retry_queued) {
            state->retry_next = s_retry_head;
            s_retry_head = state;
            state->retry_queued = true;
        }
        if (task_version >= state->pending_version) {
            state->pending_width = width;
            state->pending_height = height;
            state->pending_version = task_version;
        }
        queued = true;
    }
    pthread_mutex_unlock(&s_reaper_lock);
    pthread_mutex_unlock(&s_frame_life);
    return queued;
}

static void frame_view_rollback_output(jsonui_frame_view_state_t *state, void *handle)
{
    if (handle != NULL && s_sink.unsubscribe != NULL) {
        s_sink.unsubscribe(s_sink.ctx, handle);
    }
    if (state->auto_register && s_sink.unregister_output != NULL) {
        s_sink.unregister_output(s_sink.ctx, state->output_name);
    }
}

/* Caller holds s_reaper_lock. */
static void frame_view_unlink_retry_locked(jsonui_frame_view_state_t *state)
{
    jsonui_frame_view_state_t **link = &s_retry_head;

    while (*link != NULL) {
        if (*link == state) {
            *link = state->retry_next;
            break;
        }
        link = &(*link)->retry_next;
    }
    state->retry_next = NULL;
    state->retry_queued = false;
}

/* Bind without reading the LVGL object. The reaper calls this after a
 * same-name owner finishes unsubscribe, when that widget is already gone. */
static void frame_view_finish_bind(jsonui_frame_view_state_t *state)
{
    pthread_mutex_lock(&s_frame_life);
    pthread_mutex_lock(&s_reaper_lock);
    if (state->retry_queued) {
        frame_view_unlink_retry_locked(state);
    }
    state->binding = false;
    pthread_mutex_unlock(&s_reaper_lock);
    pthread_mutex_unlock(&s_frame_life);
    frame_view_drop_owner(state);
}

/* The reaper skips a waiter whose bind is still inside the sink calls.
 * If that release has already scanned, this bind keeps ownership and tries
 * once more. Otherwise the waiter stays queued and the reaper binds it. */
static bool frame_view_take_handoff(jsonui_frame_view_state_t *state)
{
    bool again = false;

    pthread_mutex_lock(&s_frame_life);
    pthread_mutex_lock(&s_reaper_lock);
    if (state->retry_queued && !state->registered &&
            !atomic_load(&state->closing) &&
            !frame_view_name_busy_locked(state->output_name)) {
        frame_view_unlink_retry_locked(state);
        again = true;
    } else {
        if (state->retry_queued &&
                (state->registered || atomic_load(&state->closing))) {
            frame_view_unlink_retry_locked(state);
        }
        state->binding = false;
    }
    pthread_mutex_unlock(&s_reaper_lock);
    pthread_mutex_unlock(&s_frame_life);
    if (!again) {
        frame_view_drop_owner(state);
    }
    return again;
}

static void frame_view_bind(
    jsonui_frame_view_state_t *state, int32_t width, int32_t height, bool claimed,
    uint32_t claimed_version
)
{
    uint32_t task_version = claimed_version;

    pthread_mutex_lock(&s_frame_life);
    if (atomic_load(&state->closing) || atomic_load(&state->inflight) < 0 ||
            state->registered) {
        if (claimed) {
            state->binding = false;
        }
        pthread_mutex_unlock(&s_frame_life);
        return;
    }
    if (state->binding && !claimed) {
        /* This attempt is already owned. Publish this layout for a later claim
         * without changing the size that owner already copied. */
        frame_view_publish_layout_locked(state, width, height);
        pthread_mutex_unlock(&s_frame_life);
        return;
    }
    if (!claimed) {
        frame_view_publish_layout_locked(state, width, height);
        task_version = state->layout_version;
    }
    state->binding = true;
    atomic_fetch_add(&state->owners, 1);
    pthread_mutex_unlock(&s_frame_life);

    if (!s_has_sink || width <= 0 || height <= 0) {
        frame_view_finish_bind(state);
        return;
    }

    bool owns_bind = true;
    for (int pass = 0; pass < 2 && owns_bind; pass++) {
        bool accepted = true;
        bool queued = false;
        if (state->auto_register && s_sink.register_output != NULL) {
            accepted = s_sink.register_output(
                           s_sink.ctx, state->output_name, width, height, state->format
                       );
            if (!accepted) {
                queued = frame_view_defer_if_busy(state, width, height, task_version);
            }
            if (!accepted && !queued) {
                /* Released before the waiter could be queued. One more attempt.
                 * If that also loses to a busy name, queue under the same lock. */
                accepted = s_sink.register_output(
                               s_sink.ctx, state->output_name, width, height, state->format
                           );
                if (!accepted) {
                    queued = frame_view_defer_if_busy(state, width, height, task_version);
                }
            }
            if (!accepted) {
                if (pass == 0) {
                    jsonui_frame_view_test_deferred_hook(queued);
                }
                owns_bind = frame_view_take_handoff(state);
                if (!owns_bind) {
                    jsonui_frame_view_test_bind_idle_hook();
                    return;
                }
                continue;
            }
        }

        if (atomic_load(&state->closing)) {
            frame_view_rollback_output(state, NULL);
            frame_view_finish_bind(state);
            return;
        }

        void *handle = NULL;
        if (s_sink.subscribe != NULL) {
            if (!frame_view_ensure_reaper()) {
                frame_view_rollback_output(state, NULL);
                frame_view_finish_bind(state);
                return;
            }
            if (!s_sink.subscribe(
                        s_sink.ctx, state->output_name, frame_view_on_frame, state, &handle
                    )) {
                frame_view_rollback_output(state, NULL);
                frame_view_finish_bind(state);
                return;
            }
        }
        bool committed = false;
        pthread_mutex_lock(&s_frame_life);
        if (!atomic_load(&state->closing) && atomic_load(&state->inflight) >= 0) {
            state->subscription = handle;
            state->registered = true;
            state->width = width;
            state->height = height;
            committed = true;
        }
        pthread_mutex_unlock(&s_frame_life);
        if (!committed) {
            frame_view_rollback_output(state, handle);
        }
        frame_view_finish_bind(state);
        return;
    }
    if (owns_bind) {
        frame_view_finish_bind(state);
    }
}

static void frame_view_register(jsonui_frame_view_state_t *state)
{
    bool busy = false;

    if (!s_has_sink || state->obj == NULL) {
        return;
    }
    pthread_mutex_lock(&s_frame_life);
    busy = state->registered;
    pthread_mutex_unlock(&s_frame_life);
    if (busy) {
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
    frame_view_bind(state, width, height, false, 0);
}

static jsonui_frame_view_state_t *frame_view_take_retry(const char *name)
{
    jsonui_frame_view_state_t *matched = NULL;

    pthread_mutex_lock(&s_frame_life);
    pthread_mutex_lock(&s_reaper_lock);
    s_reaping_name = NULL;
    if (name != NULL) {
        jsonui_frame_view_state_t **link = &s_retry_head;
        while (*link != NULL) {
            jsonui_frame_view_state_t *state = *link;
            /* A bind still inside its sink calls owns this waiter. Leave it
             * queued so that bind can register after the scan. */
            if (state->output_name != NULL && strcmp(state->output_name, name) == 0 &&
                    !state->binding && !atomic_load(&state->closing) &&
                    atomic_load(&state->inflight) >= 0) {
                *link = state->retry_next;
                state->retry_next = matched;
                state->retry_queued = false;
                state->claimed_width = state->pending_width;
                state->claimed_height = state->pending_height;
                state->claimed_version = state->pending_version;
                state->binding = true;
                atomic_fetch_add(&state->owners, 1);
                matched = state;
            } else {
                link = &state->retry_next;
            }
        }
    }
    pthread_mutex_unlock(&s_reaper_lock);
    pthread_mutex_unlock(&s_frame_life);
    jsonui_frame_view_test_reap_hook();
    return matched;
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
    /* Own the state before unsubscribe. The in-flight callback observes
     * `closing` once it can take the GUI gate, and must not free the state
     * until this owner is dropped. */
    pthread_mutex_lock(&s_frame_life);
    atomic_store(&state->closing, true);
    atomic_fetch_add(&state->owners, 1);
    pthread_mutex_lock(&s_reaper_lock);
    jsonui_frame_view_state_t **link = &s_retry_head;
    while (*link != NULL) {
        if (*link == state) {
            *link = state->retry_next;
            state->retry_next = NULL;
            state->retry_queued = false;
            break;
        }
        link = &(*link)->retry_next;
    }
    pthread_mutex_unlock(&s_reaper_lock);
    /* Read under the same lock that publishes a successful bind, so delete
     * cannot miss a subscription that landed after `closing` was set. */
    const bool registered = state->registered;
    void *subscription = state->subscription;
    pthread_mutex_unlock(&s_frame_life);

    frame_reap_job_t *job = &state->reap;
    job->next = NULL;
    job->state = state;
    job->subscription = subscription;
    job->registered = registered;
    job->auto_register = state->auto_register;
    job->has_sink = s_has_sink;
    job->sink = s_sink;

    /* A sink may already be waiting for the GUI gate before it enters
     * frame_view_enter(), so inflight can still be 0. Unsubscribe always runs
     * off this thread: doing it here would wait for that dispatch while this
     * thread still holds the gate. */
    if (!job->registered || !job->has_sink) {
        frame_view_drop_owner(state);
        return;
    }
    if (!frame_view_ensure_reaper()) {
        /* Keep the owner and the subscription. Unsubscribing here can deadlock
         * with a dispatch that has not entered the callback yet. */
        return;
    }
    frame_view_enqueue(job);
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
    atomic_init(&state->owners, 0);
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
