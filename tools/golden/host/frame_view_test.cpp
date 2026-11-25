/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for the FrameView frame sink: register, subscribe, push full and
 * dirty frames, and unregister on delete.
 */
#include <cstdint>
#include <cstdio>
#include <cstring>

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
bool g_unregistered = false;
bool g_subscribed = false;
bool g_unsubscribed = false;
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
    g_unregistered = true;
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
    g_unsubscribed = true;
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
    check(g_unsubscribed, "frame sink unsubscribes on delete");
    check(g_unregistered, "frame sink unregisters on delete");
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

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
