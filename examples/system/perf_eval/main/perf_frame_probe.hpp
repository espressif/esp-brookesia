/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>

#include "lvgl.h"
#include "perf_bench.hpp"

// v1.8 section 3.2 frame-level probe. The probe state (FrameSlot, FrameProbe,
// g_frames, the latency-arming fields) is TU-internal to perf_frame_probe.cpp,
// exactly as the monolith kept it; the functions below are the only access.
void frame_probe_install(lv_display_t *disp);
void frame_probe_reset_window();
bool frame_probe_add_window_metrics(brookesia::perf_eval::bench::MetricSet &metrics);

// Window counters for the common suite (bake-off): fps diffs frame_count and
// flush_rate diffs flush_count over the driver's sampling window. flush_count
// counts FLUSH_FINISH events; frame_count is the px>0 refresh-cycle counter.
uint64_t frame_probe_frame_count();
uint64_t frame_probe_flush_count();
// Frames whose completion time falls in [start_us, end_us). A late sampler
// does not pull in frames that completed after end_us. False means a completion
// inside the window was still unpublished when the confirm budget ran out;
// *frames is left unchanged and the caller omits the FPS sample.
bool frame_probe_frames_between(int64_t start_us, int64_t end_us, uint64_t *frames);

// The LvglDisplaySource frame/flush/dropped counters keep their existing
// passthrough: flows read them via LvglDisplaySource directly, so no
// frame_probe_frame_count()/flush_count()/dropped_count() wrappers exist here
// (controller decision, Task 4).

// Presented tier: the display service's frame-presented signal, counted and
// timestamped by frame_probe_note_presented().
uint64_t frame_probe_presented_count();
int64_t frame_probe_last_presented_us();

// Touch-feedback tap state (v1.8 section 3.1 feedback_delay). The arming
// fields ride inside the TU-static FrameProbe; every accessor below performs
// the exact operation (value and memory order) the monolith performed inline
// on that field, so the synthetic indev read callback and the arming loop in
// the LVGL flow keep their original semantics across the TU boundary.
int32_t frame_probe_fb_point_x();
int32_t frame_probe_fb_point_y();
void frame_probe_fb_set_point(int32_t x, int32_t y);
bool frame_probe_fb_armed();
bool frame_probe_fb_reported();
bool frame_probe_fb_release_req();
bool frame_probe_fb_released();
int64_t frame_probe_feedback_submitted_us();
int64_t frame_probe_fb_event_cb_us();
int64_t frame_probe_feedback_press_us();
uint64_t frame_probe_fb_presented_at_press();
void frame_probe_fb_stamp_press();
void frame_probe_fb_mark_released();
void frame_probe_fb_stamp_event_cb();
void frame_probe_fb_arm_tap();
void frame_probe_fb_release_tap();
void frame_probe_note_presented();

// Foreground page under the active root. Settings flows keep that root and
// swap the page child (hide the old one, move the target to the front).
uintptr_t frame_probe_mounted_page(lv_obj_t *root);
