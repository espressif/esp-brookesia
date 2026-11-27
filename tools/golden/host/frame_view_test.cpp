/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for the FrameView frame sink: register, subscribe, push full and
 * dirty frames, and unregister on delete.
 */
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <pthread.h>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;

char g_output_name[64];
int32_t g_width = 0;
int32_t g_height = 0;
jsonui_frame_format_t g_format = JSONUI_FRAME_RGB565;
bool g_registered = false;
std::atomic<bool> g_unregistered {false};
bool g_subscribed = false;
std::atomic<bool> g_unsubscribed {false};
jsonui_frame_push_cb_t g_push = nullptr;
void *g_push_ctx = nullptr;

int gate_locks = 0;
int gate_unlocks = 0;
int gate_depth_at_push = -1;
int gate_depth = 0;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    }
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

void ensure_display()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);
}

bool fake_register(
    void *, const char *name, int32_t width, int32_t height, jsonui_frame_format_t format
)
{
    std::snprintf(g_output_name, sizeof(g_output_name), "%s", name);
    g_width = width;
    g_height = height;
    g_format = format;
    g_registered = true;
    return true;
}

void fake_unregister(void *, const char *)
{
    g_unregistered.store(true, std::memory_order_release);
}

bool fake_subscribe(
    void *, const char *, jsonui_frame_push_cb_t push, void *ctx, void **handle
)
{
    g_push = push;
    g_push_ctx = ctx;
    g_subscribed = true;
    *handle = reinterpret_cast<void *>(1);
    return true;
}

void fake_unsubscribe(void *, void *)
{
    g_unsubscribed.store(true, std::memory_order_release);
}

pthread_mutex_t g_gate_mutex = PTHREAD_MUTEX_INITIALIZER;
pthread_mutex_t g_push_mutex = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t g_push_cond = PTHREAD_COND_INITIALIZER;
bool g_push_entered = false;
bool g_push_finished = false;
bool g_unsubscribe_waits = false;

void test_gate_lock()
{
    pthread_mutex_lock(&g_push_mutex);
    g_push_entered = true;
    pthread_cond_broadcast(&g_push_cond);
    pthread_mutex_unlock(&g_push_mutex);
    pthread_mutex_lock(&g_gate_mutex);
}

void test_gate_unlock()
{
    pthread_mutex_unlock(&g_gate_mutex);
}

void waiting_unsubscribe(void *, void *)
{
    if (g_unsubscribe_waits) {
        pthread_mutex_lock(&g_push_mutex);
        timespec deadline {};
        clock_gettime(CLOCK_REALTIME, &deadline);
        deadline.tv_sec += 3;
        while (!g_push_finished) {
            if (pthread_cond_timedwait(&g_push_cond, &g_push_mutex, &deadline) == ETIMEDOUT) {
                break;
            }
        }
        pthread_mutex_unlock(&g_push_mutex);
    }
    g_unsubscribed.store(true, std::memory_order_release);
}

struct PushArgs {
    jsonui_frame_buffer_t frame;
};

struct EarlyArgs {
    jsonui_frame_buffer_t *frame;
    std::atomic<bool> *waiting;
};

void *early_adapter(void *arg)
{
    auto *args = static_cast<EarlyArgs *>(arg);
    args->waiting->store(true, std::memory_order_release);
    pthread_mutex_lock(&g_gate_mutex);
    g_push(g_push_ctx, args->frame);
    pthread_mutex_lock(&g_push_mutex);
    g_push_finished = true;
    pthread_cond_broadcast(&g_push_cond);
    pthread_mutex_unlock(&g_push_mutex);
    pthread_mutex_unlock(&g_gate_mutex);
    return nullptr;
}

void *push_worker(void *arg)
{
    auto *args = static_cast<PushArgs *>(arg);
    g_push(g_push_ctx, &args->frame);
    pthread_mutex_lock(&g_push_mutex);
    g_push_finished = true;
    pthread_cond_broadcast(&g_push_cond);
    pthread_mutex_unlock(&g_push_mutex);
    return nullptr;
}

std::atomic<int> g_name_holders {0};
std::atomic<int> g_subscribe_count {0};
std::atomic<bool> g_block_unregister {false};
std::atomic<bool> g_unregister_entered {false};
std::atomic<bool> g_release_before_defer {false};
std::atomic<bool> g_pause_after_defer {false};
std::atomic<bool> g_fail_off_gui {false};
std::atomic<bool> g_delete_after_requeue {false};
std::atomic<bool> g_resize_after_claim {false};
std::atomic<bool> g_insert_live_holder {false};
std::atomic<bool> g_wait_third_layout {false};
pthread_t g_gui_thread {};
pthread_mutex_t g_unreg_mutex = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t g_unreg_cond = PTHREAD_COND_INITIALIZER;
pthread_mutex_t g_reap_mutex = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t g_reap_cond = PTHREAD_COND_INITIALIZER;
pthread_mutex_t g_step_mutex = PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t g_step_cond = PTHREAD_COND_INITIALIZER;
bool g_unreg_release = false;
bool g_reap_scanned = false;
bool g_reaper_register_entered = false;
bool g_c_deleted = false;
bool g_requeued = false;
bool g_b_deleted = false;
bool g_claimed = false;
bool g_resized = false;
bool g_holder_ready = false;
bool g_bind_idle = false;
bool g_third_layout_done = false;

extern "C" bool jsonui_frame_view_test_has_waiter(void);

bool wait_step(bool *flag)
{
    timespec deadline {};
    clock_gettime(CLOCK_REALTIME, &deadline);
    deadline.tv_sec += 2;
    while (!*flag) {
        if (pthread_cond_timedwait(&g_step_cond, &g_step_mutex, &deadline) == ETIMEDOUT) {
            return false;
        }
    }
    return true;
}

extern "C" void jsonui_frame_view_test_reap_hook(void)
{
    if (g_resize_after_claim.exchange(false, std::memory_order_acq_rel)) {
        /* The waiter is already claimed. Let the GUI publish another size
         * before this reaper enters the bind. */
        pthread_mutex_lock(&g_step_mutex);
        g_claimed = true;
        pthread_cond_broadcast(&g_step_cond);
        wait_step(&g_resized);
        pthread_mutex_unlock(&g_step_mutex);
    }
    if (g_insert_live_holder.exchange(false, std::memory_order_acq_rel)) {
        /* Claimed, but register has not run. Let the GUI take the name. */
        pthread_mutex_lock(&g_step_mutex);
        g_claimed = true;
        pthread_cond_broadcast(&g_step_cond);
        wait_step(&g_holder_ready);
        pthread_mutex_unlock(&g_step_mutex);
    }
    pthread_mutex_lock(&g_reap_mutex);
    g_reap_scanned = true;
    pthread_cond_broadcast(&g_reap_cond);
    pthread_mutex_unlock(&g_reap_mutex);
}

extern "C" void jsonui_frame_view_test_deferred_hook(bool queued)
{
    if (!queued) {
        return;
    }
    if (g_pause_after_defer.exchange(false, std::memory_order_acq_rel)) {
        pthread_mutex_lock(&g_unreg_mutex);
        g_unreg_release = true;
        pthread_cond_broadcast(&g_unreg_cond);
        pthread_mutex_unlock(&g_unreg_mutex);
        pthread_mutex_lock(&g_reap_mutex);
        timespec deadline {};
        clock_gettime(CLOCK_REALTIME, &deadline);
        deadline.tv_sec += 2;
        while (!g_reap_scanned) {
            if (pthread_cond_timedwait(&g_reap_cond, &g_reap_mutex, &deadline) == ETIMEDOUT) {
                break;
            }
        }
        pthread_mutex_unlock(&g_reap_mutex);
        return;
    }
    if (!g_delete_after_requeue.exchange(false, std::memory_order_acq_rel)) {
        return;
    }
    pthread_mutex_lock(&g_step_mutex);
    g_requeued = true;
    pthread_cond_broadcast(&g_step_cond);
    wait_step(&g_b_deleted);
    pthread_mutex_unlock(&g_step_mutex);
}

extern "C" void jsonui_frame_view_test_bind_idle_hook(void)
{
    if (!g_wait_third_layout.exchange(false, std::memory_order_acq_rel)) {
        return;
    }
    pthread_mutex_lock(&g_step_mutex);
    g_bind_idle = true;
    pthread_cond_broadcast(&g_step_cond);
    wait_step(&g_third_layout_done);
    pthread_mutex_unlock(&g_step_mutex);
}

bool holding_register(
    void *, const char *name, int32_t width, int32_t height, jsonui_frame_format_t format
)
{
    if (g_fail_off_gui.load(std::memory_order_acquire) &&
            !pthread_equal(pthread_self(), g_gui_thread)) {
        pthread_mutex_lock(&g_step_mutex);
        g_reaper_register_entered = true;
        pthread_cond_broadcast(&g_step_cond);
        wait_step(&g_c_deleted);
        pthread_mutex_unlock(&g_step_mutex);
        return false;
    }
    if (g_name_holders.load(std::memory_order_acquire) > 0) {
        if (g_release_before_defer.exchange(false, std::memory_order_acq_rel)) {
            /* Finish the old unregister and wait until its release scan has
             * run, before this rejection returns to the busy check. */
            pthread_mutex_lock(&g_unreg_mutex);
            g_unreg_release = true;
            pthread_cond_broadcast(&g_unreg_cond);
            pthread_mutex_unlock(&g_unreg_mutex);
            pthread_mutex_lock(&g_reap_mutex);
            timespec deadline {};
            clock_gettime(CLOCK_REALTIME, &deadline);
            deadline.tv_sec += 2;
            while (!g_reap_scanned) {
                if (pthread_cond_timedwait(&g_reap_cond, &g_reap_mutex, &deadline) == ETIMEDOUT) {
                    break;
                }
            }
            pthread_mutex_unlock(&g_reap_mutex);
        }
        return false;
    }
    g_name_holders.fetch_add(1, std::memory_order_acq_rel);
    std::snprintf(g_output_name, sizeof(g_output_name), "%s", name);
    g_width = width;
    g_height = height;
    g_format = format;
    g_registered = true;
    return true;
}

void blocking_unregister(void *, const char *)
{
    g_unregister_entered.store(true, std::memory_order_release);
    if (g_block_unregister.load(std::memory_order_acquire)) {
        pthread_mutex_lock(&g_unreg_mutex);
        while (!g_unreg_release) {
            pthread_cond_wait(&g_unreg_cond, &g_unreg_mutex);
        }
        pthread_mutex_unlock(&g_unreg_mutex);
    }
    g_name_holders.fetch_sub(1, std::memory_order_acq_rel);
    g_unregistered.store(true, std::memory_order_release);
}

bool counting_subscribe(
    void *, const char *, jsonui_frame_push_cb_t push, void *ctx, void **handle
)
{
    g_push = push;
    g_push_ctx = ctx;
    g_subscribe_count.fetch_add(1, std::memory_order_acq_rel);
    g_subscribed = true;
    *handle = reinterpret_cast<void *>(1);
    return true;
}

void counting_unsubscribe(void *, void *)
{
    g_unsubscribed.store(true, std::memory_order_release);
}

bool wait_for_reap()
{
    for (int attempt = 0; attempt < 50; ++attempt) {
        if (g_unsubscribed.load(std::memory_order_acquire) &&
                g_unregistered.load(std::memory_order_acquire)) {
            return true;
        }
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    return g_unsubscribed.load(std::memory_order_acquire) &&
           g_unregistered.load(std::memory_order_acquire);
}

void push_full(std::uint16_t *pixels, jsonui_frame_buffer_t &frame)
{
    frame = {
        .data = pixels,
        .width = 8,
        .height = 4,
        .stride_bytes = 8 * 2,
        .format = JSONUI_FRAME_RGB565,
        .has_dirty = false,
    };
    g_push(g_push_ctx, &frame);
}

} // namespace

int main()
{
    ensure_display();
    lv_obj_t *view = lv_image_create(lv_screen_active());
    lv_obj_set_size(view, 8, 4);
    lv_obj_update_layout(view);

    const jsonui_frame_sink_t sink = {
        .ctx = nullptr,
        .register_output = fake_register,
        .unregister_output = fake_unregister,
        .subscribe = fake_subscribe,
        .unsubscribe = fake_unsubscribe,
    };
    jsonui_frame_view_set_sink(&sink);
    jsonui_frame_view_apply(view, "/test/frame", true, JSONUI_FRAME_RGB565);
    check(g_registered, "frame sink registers the output");
    check(std::strcmp(g_output_name, "/test/frame") == 0, "output name is the node path");
    check(g_width == 8 && g_height == 4, "output size follows the object");
    check(g_format == JSONUI_FRAME_RGB565, "output format follows the spec");
    check(g_subscribed && g_push != nullptr, "frame sink subscribes");

    std::uint16_t pixels[8 * 4];
    for (auto &pixel : pixels) {
        pixel = 0x1234;
    }
    jsonui_frame_buffer_t frame {};
    push_full(pixels, frame);
    const auto *descriptor = static_cast<const lv_image_dsc_t *>(lv_image_get_src(view));
    check(descriptor != nullptr, "frame updates the image source");
    if (descriptor != nullptr) {
        check(descriptor->header.w == 8 && descriptor->header.h == 4, "descriptor dimensions");
        check(descriptor->header.cf == LV_COLOR_FORMAT_RGB565, "descriptor color format");
        const auto *shadow = reinterpret_cast<const std::uint16_t *>(descriptor->data);
        check(shadow[0] == 0x1234 && shadow[31] == 0x1234, "full frame copied");
    }

    pixels[1 * 8 + 2] = 0x5678;
    pixels[1 * 8 + 3] = 0x5678;
    pixels[2 * 8 + 2] = 0x5678;
    pixels[2 * 8 + 3] = 0x5678;
    frame.has_dirty = true;
    frame.x = 2;
    frame.y = 1;
    frame.dirty_width = 2;
    frame.dirty_height = 2;
    g_push(g_push_ctx, &frame);
    descriptor = static_cast<const lv_image_dsc_t *>(lv_image_get_src(view));
    check(descriptor != nullptr, "dirty frame keeps the image source");
    if (descriptor != nullptr) {
        const auto *shadow = reinterpret_cast<const std::uint16_t *>(descriptor->data);
        check(shadow[1 * 8 + 2] == 0x5678 && shadow[1 * 8 + 1] == 0x1234,
              "dirty rect updates only the requested region");
    }

    lv_obj_del(view);
    check(wait_for_reap(), "frame sink unsubscribes on delete");
    jsonui_frame_view_set_sink(nullptr);

    /* Thread gate: pushes from a foreign thread take the lock before touching
     * LVGL and release it afterwards, in order. */
    gate_locks = 0;
    gate_unlocks = 0;
    gate_depth_at_push = -1;
    gate_depth = 0;
    jsonui_frame_view_set_thread_gate(
    [] {
        ++gate_locks;
        ++gate_depth;
        gate_depth_at_push = gate_depth;
    },
    [] {
        ++gate_unlocks;
        --gate_depth;
    });

    lv_obj_t *gated = lv_image_create(lv_screen_active());
    lv_obj_set_size(gated, 8, 4);
    lv_obj_update_layout(gated);
    jsonui_frame_view_set_sink(&sink);
    jsonui_frame_view_apply(gated, "/test/gated", true, JSONUI_FRAME_RGB565);
    check(g_push != nullptr, "gated frame sink subscribes");
    push_full(pixels, frame);
    check(gate_locks == 1 && gate_unlocks == 1 && gate_depth == 0,
          "thread gate locks and unlocks around each push");
    check(gate_depth_at_push == 1, "lock is held while the frame is applied");

    lv_obj_del(gated);
    jsonui_frame_view_set_sink(nullptr);

    /* Clearing the gate disables locking on subsequent pushes. */
    jsonui_frame_view_set_thread_gate(nullptr, nullptr);
    lv_obj_t *ungated = lv_image_create(lv_screen_active());
    lv_obj_set_size(ungated, 8, 4);
    lv_obj_update_layout(ungated);
    jsonui_frame_view_set_sink(&sink);
    jsonui_frame_view_apply(ungated, "/test/ungated", true, JSONUI_FRAME_RGB565);
    push_full(pixels, frame);
    check(gate_locks == 1 && gate_unlocks == 1, "clearing the gate disables locking");
    lv_obj_del(ungated);
    jsonui_frame_view_set_sink(nullptr);

    /* A callback blocked on the GUI gate must not deadlock a sink that waits
     * for that callback inside unsubscribe. Delete has to return, drop the
     * gate, and only then let unsubscribe finish. */
    g_registered = false;
    g_unregistered.store(false, std::memory_order_relaxed);
    g_subscribed = false;
    g_unsubscribed.store(false, std::memory_order_relaxed);
    g_push_entered = false;
    g_push_finished = false;
    g_unsubscribe_waits = true;
    pthread_mutex_lock(&g_gate_mutex);
    jsonui_frame_view_set_thread_gate(test_gate_lock, test_gate_unlock);
    const jsonui_frame_sink_t blocking_sink = {
        .ctx = nullptr,
        .register_output = fake_register,
        .unregister_output = fake_unregister,
        .subscribe = fake_subscribe,
        .unsubscribe = waiting_unsubscribe,
    };
    lv_obj_t *blocked = lv_image_create(lv_screen_active());
    lv_obj_set_size(blocked, 8, 4);
    lv_obj_update_layout(blocked);
    jsonui_frame_view_set_sink(&blocking_sink);
    jsonui_frame_view_apply(blocked, "/test/blocked", true, JSONUI_FRAME_RGB565);
    PushArgs blocked_args {};
    blocked_args.frame = {
        .data = pixels,
        .width = 8,
        .height = 4,
        .stride_bytes = 8 * 2,
        .format = JSONUI_FRAME_RGB565,
        .has_dirty = false,
    };
    pthread_t worker;
    pthread_create(&worker, nullptr, push_worker, &blocked_args);
    pthread_mutex_lock(&g_push_mutex);
    timespec entered_deadline {};
    clock_gettime(CLOCK_REALTIME, &entered_deadline);
    entered_deadline.tv_sec += 2;
    while (!g_push_entered) {
        if (pthread_cond_timedwait(&g_push_cond, &g_push_mutex, &entered_deadline) == ETIMEDOUT) {
            break;
        }
    }
    const bool push_entered = g_push_entered;
    pthread_mutex_unlock(&g_push_mutex);
    check(push_entered, "in-flight frame reaches the GUI gate");
    const auto delete_started = std::chrono::steady_clock::now();
    lv_obj_delete(blocked);
    const auto delete_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                               std::chrono::steady_clock::now() - delete_started
                           ).count();
    check(delete_ms < 1000, "delete returns while unsubscribe waits for the frame callback");
    pthread_mutex_unlock(&g_gate_mutex);
    pthread_join(worker, nullptr);
    for (int attempt = 0; attempt < 50 &&
            !(g_unsubscribed.load(std::memory_order_acquire) &&
              g_unregistered.load(std::memory_order_acquire)); ++attempt) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(wait_for_reap(), "blocking sink unsubscribes after the gate is released");
    check(g_push_finished, "in-flight callback finishes after delete");
    jsonui_frame_view_set_sink(nullptr);
    jsonui_frame_view_set_thread_gate(nullptr, nullptr);

    /* The adapter may already be waiting for the GUI gate before it enters
     * the AOT callback, so inflight is still 0. Delete must return while this
     * thread still holds that gate. */
    g_registered = false;
    g_unregistered.store(false, std::memory_order_relaxed);
    g_subscribed = false;
    g_unsubscribed.store(false, std::memory_order_relaxed);
    g_push_finished = false;
    g_unsubscribe_waits = true;
    std::atomic<bool> adapter_waiting {false};
    jsonui_frame_view_set_thread_gate(nullptr, nullptr);
    jsonui_frame_view_set_sink(&blocking_sink);
    lv_obj_t *early = lv_image_create(lv_screen_active());
    lv_obj_set_size(early, 8, 4);
    lv_obj_update_layout(early);
    jsonui_frame_view_apply(early, "/test/early", true, JSONUI_FRAME_RGB565);
    jsonui_frame_buffer_t early_frame = {
        .data = pixels,
        .width = 8,
        .height = 4,
        .stride_bytes = 8 * 2,
        .format = JSONUI_FRAME_RGB565,
        .has_dirty = false,
    };
    EarlyArgs early_args {&early_frame, &adapter_waiting};
    pthread_mutex_lock(&g_gate_mutex);
    pthread_t adapter;
    pthread_create(&adapter, nullptr, early_adapter, &early_args);
    const auto early_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!adapter_waiting.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < early_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(adapter_waiting.load(std::memory_order_acquire),
          "adapter waits for the GUI gate before the callback");
    const auto early_delete_started = std::chrono::steady_clock::now();
    lv_obj_delete(early);
    const auto early_delete_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                     std::chrono::steady_clock::now() - early_delete_started
                                 ).count();
    check(early_delete_ms < 1000, "delete returns before the pre-callback dispatch enters");
    pthread_mutex_unlock(&g_gate_mutex);
    pthread_join(adapter, nullptr);
    check(wait_for_reap(), "pre-callback dispatch unsubscribes after the gate is released");
    check(g_push_finished, "pre-callback dispatch finishes after delete");
    jsonui_frame_view_set_sink(nullptr);

    /* Delete and recreate the same output while the old unregister is still
     * blocked. register_output rejects the duplicate; the new view must
     * subscribe after that unregister finishes. */
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    g_registered = false;
    jsonui_frame_view_set_thread_gate(nullptr, nullptr);
    const jsonui_frame_sink_t holding_sink = {
        .ctx = nullptr,
        .register_output = holding_register,
        .unregister_output = blocking_unregister,
        .subscribe = counting_subscribe,
        .unsubscribe = counting_unsubscribe,
    };
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *first = lv_image_create(lv_screen_active());
    lv_obj_set_size(first, 8, 4);
    lv_obj_update_layout(first);
    jsonui_frame_view_apply(first, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "first view subscribes");
    lv_obj_delete(first);
    const auto reap_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < reap_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "old unregister is blocked");
    lv_obj_t *second = lv_image_create(lv_screen_active());
    lv_obj_set_size(second, 8, 4);
    lv_obj_update_layout(second);
    jsonui_frame_view_apply(second, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1,
          "replacement does not subscribe while the name is held");
    check(g_name_holders.load(std::memory_order_acquire) == 1, "duplicate register is rejected");
    pthread_mutex_lock(&g_unreg_mutex);
    g_unreg_release = true;
    pthread_cond_broadcast(&g_unreg_cond);
    pthread_mutex_unlock(&g_unreg_mutex);
    const auto retry_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_subscribe_count.load(std::memory_order_acquire) < 2 &&
            std::chrono::steady_clock::now() < retry_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_subscribe_count.load(std::memory_order_acquire) == 2,
          "replacement subscribes after the old name is released");
    check(g_name_holders.load(std::memory_order_acquire) == 1, "replacement owns the output name");
    check(std::strcmp(g_output_name, "/test/same") == 0, "replacement registers the same output");
    g_block_unregister.store(false, std::memory_order_release);
    lv_obj_delete(second);
    const auto release_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < release_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_name_holders.load(std::memory_order_acquire) == 0, "replacement unregisters on delete");
    jsonui_frame_view_set_sink(nullptr);

    /* Release the old name inside the rejected register_output, and do not
     * return until the reaper has already scanned the waiter list. */
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_release_before_defer.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    pthread_mutex_lock(&g_reap_mutex);
    g_reap_scanned = false;
    pthread_mutex_unlock(&g_reap_mutex);
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *held = lv_image_create(lv_screen_active());
    lv_obj_set_size(held, 8, 4);
    lv_obj_update_layout(held);
    jsonui_frame_view_apply(held, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "held view subscribes");
    lv_obj_delete(held);
    const auto held_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < held_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "held unregister is blocked");
    pthread_mutex_lock(&g_reap_mutex);
    g_reap_scanned = false;
    pthread_mutex_unlock(&g_reap_mutex);
    g_release_before_defer.store(true, std::memory_order_release);
    lv_obj_t *racy = lv_image_create(lv_screen_active());
    lv_obj_set_size(racy, 8, 4);
    lv_obj_update_layout(racy);
    jsonui_frame_view_apply(racy, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 2,
          "replacement subscribes when the name is released before defer");
    check(g_name_holders.load(std::memory_order_acquire) == 1,
          "replacement owns the name after the interleaved release");
    g_block_unregister.store(false, std::memory_order_release);
    lv_obj_delete(racy);
    const auto racy_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < racy_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_name_holders.load(std::memory_order_acquire) == 0, "interleaved replacement unregisters");
    jsonui_frame_view_set_sink(nullptr);

    /* Queue the replacement, then let the reaper finish the old release
     * before this bind exits. The reaper must not consume that waiter. */
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_release_before_defer.store(false, std::memory_order_relaxed);
    g_pause_after_defer.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    pthread_mutex_lock(&g_reap_mutex);
    g_reap_scanned = false;
    pthread_mutex_unlock(&g_reap_mutex);
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *queued = lv_image_create(lv_screen_active());
    lv_obj_set_size(queued, 8, 4);
    lv_obj_update_layout(queued);
    jsonui_frame_view_apply(queued, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "queued predecessor subscribes");
    lv_obj_delete(queued);
    const auto queued_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < queued_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "queued unregister is blocked");
    pthread_mutex_lock(&g_reap_mutex);
    g_reap_scanned = false;
    pthread_mutex_unlock(&g_reap_mutex);
    g_pause_after_defer.store(true, std::memory_order_release);
    lv_obj_t *handed = lv_image_create(lv_screen_active());
    lv_obj_set_size(handed, 8, 4);
    lv_obj_update_layout(handed);
    jsonui_frame_view_apply(handed, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 2,
          "replacement subscribes once from the bind that queued it");
    check(g_name_holders.load(std::memory_order_acquire) == 1,
          "handoff owns the output name");
    const auto settle_deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(200);
    while (std::chrono::steady_clock::now() < settle_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_subscribe_count.load(std::memory_order_acquire) == 2,
          "reaper does not subscribe the handed-off view again");
    g_block_unregister.store(false, std::memory_order_release);
    lv_obj_delete(handed);
    const auto handed_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < handed_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_name_holders.load(std::memory_order_acquire) == 0, "handed-off view unregisters");
    jsonui_frame_view_set_sink(nullptr);

    /* Reaper requeues B because C still owns the name, then the GUI deletes B
     * before the reaper decides whether to subscribe. */
    g_gui_thread = pthread_self();
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_release_before_defer.store(false, std::memory_order_relaxed);
    g_pause_after_defer.store(false, std::memory_order_relaxed);
    g_fail_off_gui.store(false, std::memory_order_relaxed);
    g_delete_after_requeue.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    g_reaper_register_entered = false;
    g_c_deleted = false;
    g_requeued = false;
    g_b_deleted = false;
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *view_a = lv_image_create(lv_screen_active());
    lv_obj_set_size(view_a, 8, 4);
    lv_obj_update_layout(view_a);
    jsonui_frame_view_apply(view_a, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "view A subscribes");
    lv_obj_delete(view_a);
    const auto view_a_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < view_a_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "view A unregister is blocked");
    lv_obj_t *view_b = lv_image_create(lv_screen_active());
    lv_obj_set_size(view_b, 8, 4);
    lv_obj_update_layout(view_b);
    jsonui_frame_view_apply(view_b, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "view B waits while A holds the name");
    g_fail_off_gui.store(true, std::memory_order_release);
    g_delete_after_requeue.store(true, std::memory_order_release);
    pthread_mutex_lock(&g_unreg_mutex);
    g_unreg_release = true;
    pthread_cond_broadcast(&g_unreg_cond);
    pthread_mutex_unlock(&g_unreg_mutex);
    pthread_mutex_lock(&g_step_mutex);
    const bool reaper_entered = wait_step(&g_reaper_register_entered);
    pthread_mutex_unlock(&g_step_mutex);
    check(reaper_entered, "reaper starts binding view B");
    lv_obj_t *view_c = lv_image_create(lv_screen_active());
    lv_obj_set_size(view_c, 8, 4);
    lv_obj_update_layout(view_c);
    jsonui_frame_view_apply(view_c, "/test/same", true, JSONUI_FRAME_RGB565);
    lv_obj_delete(view_c);
    pthread_mutex_lock(&g_step_mutex);
    g_c_deleted = true;
    pthread_cond_broadcast(&g_step_cond);
    const bool requeued = wait_step(&g_requeued);
    pthread_mutex_unlock(&g_step_mutex);
    check(requeued, "view B is queued again while C still owns the name");
    const int subscribed = g_subscribe_count.load(std::memory_order_acquire);
    lv_obj_delete(view_b);
    pthread_mutex_lock(&g_step_mutex);
    g_b_deleted = true;
    pthread_cond_broadcast(&g_step_cond);
    pthread_mutex_unlock(&g_step_mutex);
    g_fail_off_gui.store(false, std::memory_order_release);
    g_block_unregister.store(false, std::memory_order_release);
    const auto cancel_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < cancel_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_subscribe_count.load(std::memory_order_acquire) == subscribed,
          "deleted view B does not subscribe");
    check(!jsonui_frame_view_test_has_waiter(), "delete leaves no queued waiter");
    check(g_name_holders.load(std::memory_order_acquire) == 0, "view C unregisters after B is cancelled");
    jsonui_frame_view_set_sink(nullptr);

    /* A zero-size replacement queues on its first real layout. After the reaper
     * claims that waiter, and before it binds, a second layout must not start
     * another bind or tear the size pair. */
    g_gui_thread = pthread_self();
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_width = 0;
    g_height = 0;
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_release_before_defer.store(false, std::memory_order_relaxed);
    g_pause_after_defer.store(false, std::memory_order_relaxed);
    g_fail_off_gui.store(false, std::memory_order_relaxed);
    g_delete_after_requeue.store(false, std::memory_order_relaxed);
    g_resize_after_claim.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    g_claimed = false;
    g_resized = false;
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *sized_a = lv_image_create(lv_screen_active());
    lv_obj_set_size(sized_a, 8, 4);
    lv_obj_update_layout(sized_a);
    jsonui_frame_view_apply(sized_a, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "sized predecessor subscribes");
    lv_obj_delete(sized_a);
    const auto sized_a_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < sized_a_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "sized unregister is blocked");
    lv_obj_t *sized_b = lv_image_create(lv_screen_active());
    lv_obj_set_size(sized_b, 0, 0);
    lv_obj_update_layout(sized_b);
    jsonui_frame_view_apply(sized_b, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "zero-size replacement does not subscribe");
    lv_obj_set_size(sized_b, 10, 6);
    lv_obj_update_layout(sized_b);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "first layout waits while the name is held");
    check(jsonui_frame_view_test_has_waiter(), "first layout queues the replacement");
    g_resize_after_claim.store(true, std::memory_order_release);
    pthread_mutex_lock(&g_unreg_mutex);
    g_unreg_release = true;
    pthread_cond_broadcast(&g_unreg_cond);
    pthread_mutex_unlock(&g_unreg_mutex);
    pthread_mutex_lock(&g_step_mutex);
    const bool claimed = wait_step(&g_claimed);
    pthread_mutex_unlock(&g_step_mutex);
    check(claimed, "reaper claimed the queued replacement");
    lv_obj_set_size(sized_b, 22, 14);
    lv_obj_update_layout(sized_b);
    pthread_mutex_lock(&g_step_mutex);
    g_resized = true;
    pthread_cond_broadcast(&g_step_cond);
    pthread_mutex_unlock(&g_step_mutex);
    const auto sized_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_subscribe_count.load(std::memory_order_acquire) < 2 &&
            std::chrono::steady_clock::now() < sized_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_subscribe_count.load(std::memory_order_acquire) == 2,
          "claimed replacement subscribes once");
    check(g_width == 10 && g_height == 6, "sink size comes from the claimed layout");
    check(g_name_holders.load(std::memory_order_acquire) == 1, "one bind owns the output name");
    g_block_unregister.store(false, std::memory_order_release);
    lv_obj_delete(sized_b);
    const auto sized_b_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < sized_b_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_name_holders.load(std::memory_order_acquire) == 0, "claimed replacement unregisters");
    jsonui_frame_view_set_sink(nullptr);

    /* Claim 10x6, lose the name to a live view C, and remember 22x14 without
     * queueing. After that bind is dropped, C starts unregistering and B queues
     * at 30x16. The sink must see that latest layout once. */
    g_gui_thread = pthread_self();
    g_name_holders.store(0, std::memory_order_relaxed);
    g_subscribe_count.store(0, std::memory_order_relaxed);
    g_width = 0;
    g_height = 0;
    g_block_unregister.store(true, std::memory_order_release);
    g_unregister_entered.store(false, std::memory_order_relaxed);
    g_release_before_defer.store(false, std::memory_order_relaxed);
    g_pause_after_defer.store(false, std::memory_order_relaxed);
    g_fail_off_gui.store(false, std::memory_order_relaxed);
    g_delete_after_requeue.store(false, std::memory_order_relaxed);
    g_resize_after_claim.store(false, std::memory_order_relaxed);
    g_insert_live_holder.store(false, std::memory_order_relaxed);
    g_wait_third_layout.store(false, std::memory_order_relaxed);
    g_unreg_release = false;
    g_claimed = false;
    g_holder_ready = false;
    g_bind_idle = false;
    g_third_layout_done = false;
    jsonui_frame_view_set_sink(&holding_sink);
    lv_obj_t *version_a = lv_image_create(lv_screen_active());
    lv_obj_set_size(version_a, 8, 4);
    lv_obj_update_layout(version_a);
    jsonui_frame_view_apply(version_a, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "version predecessor subscribes");
    lv_obj_delete(version_a);
    const auto version_a_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (!g_unregister_entered.load(std::memory_order_acquire) &&
            std::chrono::steady_clock::now() < version_a_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_unregister_entered.load(std::memory_order_acquire), "version unregister is blocked");
    lv_obj_t *version_b = lv_image_create(lv_screen_active());
    lv_obj_set_size(version_b, 0, 0);
    lv_obj_update_layout(version_b);
    jsonui_frame_view_apply(version_b, "/test/same", true, JSONUI_FRAME_RGB565);
    lv_obj_set_size(version_b, 10, 6);
    lv_obj_update_layout(version_b);
    check(g_subscribe_count.load(std::memory_order_acquire) == 1, "versioned 10x6 waits for the name");
    check(jsonui_frame_view_test_has_waiter(), "versioned 10x6 is queued");
    g_insert_live_holder.store(true, std::memory_order_release);
    g_wait_third_layout.store(true, std::memory_order_release);
    pthread_mutex_lock(&g_unreg_mutex);
    g_unreg_release = true;
    pthread_cond_broadcast(&g_unreg_cond);
    pthread_mutex_unlock(&g_unreg_mutex);
    pthread_mutex_lock(&g_step_mutex);
    const bool version_claimed = wait_step(&g_claimed);
    pthread_mutex_unlock(&g_step_mutex);
    check(version_claimed, "reaper claimed the 10x6 layout");
    lv_obj_t *version_c = lv_image_create(lv_screen_active());
    lv_obj_set_size(version_c, 8, 4);
    lv_obj_update_layout(version_c);
    jsonui_frame_view_apply(version_c, "/test/same", true, JSONUI_FRAME_RGB565);
    check(g_subscribe_count.load(std::memory_order_acquire) == 2, "live view C takes the name");
    lv_obj_set_size(version_b, 22, 14);
    lv_obj_update_layout(version_b);
    pthread_mutex_lock(&g_step_mutex);
    g_holder_ready = true;
    pthread_cond_broadcast(&g_step_cond);
    const bool version_idle = wait_step(&g_bind_idle);
    pthread_mutex_unlock(&g_step_mutex);
    check(version_idle, "failed claim drops the bind");
    check(g_subscribe_count.load(std::memory_order_acquire) == 2, "22x14 does not subscribe");
    check(!jsonui_frame_view_test_has_waiter(), "live holder does not queue the failed claim");
    g_unreg_release = false;
    lv_obj_delete(version_c);
    lv_obj_set_size(version_b, 30, 16);
    lv_obj_update_layout(version_b);
    check(jsonui_frame_view_test_has_waiter(), "30x16 queues while C unregisters");
    check(g_subscribe_count.load(std::memory_order_acquire) == 2, "30x16 waits for C to release the name");
    pthread_mutex_lock(&g_step_mutex);
    g_third_layout_done = true;
    pthread_cond_broadcast(&g_step_cond);
    pthread_mutex_unlock(&g_step_mutex);
    pthread_mutex_lock(&g_unreg_mutex);
    g_unreg_release = true;
    pthread_cond_broadcast(&g_unreg_cond);
    pthread_mutex_unlock(&g_unreg_mutex);
    const auto version_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_subscribe_count.load(std::memory_order_acquire) < 3 &&
            std::chrono::steady_clock::now() < version_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_subscribe_count.load(std::memory_order_acquire) == 3, "latest layout subscribes once");
    check(g_width == 30 && g_height == 16, "sink size is the layout queued after C");
    check(g_name_holders.load(std::memory_order_acquire) == 1, "latest layout owns the output name");
    g_block_unregister.store(false, std::memory_order_release);
    lv_obj_delete(version_b);
    const auto version_b_deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (g_name_holders.load(std::memory_order_acquire) != 0 &&
            std::chrono::steady_clock::now() < version_b_deadline) {
        timespec pause {.tv_sec = 0, .tv_nsec = 20 * 1000 * 1000};
        nanosleep(&pause, nullptr);
    }
    check(g_name_holders.load(std::memory_order_acquire) == 0, "latest layout unregisters");
    jsonui_frame_view_set_sink(nullptr);

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
