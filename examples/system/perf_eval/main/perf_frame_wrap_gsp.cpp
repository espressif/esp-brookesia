/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// GSP-side flush-layer frame source (the bake-off frame-source design): the link wraps
// esp_lcd_panel_draw_bitmap, so every pixel write the GSP render path submits
// passes through here. The latency CAS stays lock-free on the render task.
// The completion counters are a separate short mutex, taken only after the
// panel call and the timed span have finished. The sampler copies that same
// tuple and does not call back into the render path while holding it.
//
// Area convention: esp_lcd_panel_draw_bitmap takes HALF-OPEN coordinates
// (x_end/y_end are exclusive — esp_lcd_panel_ops.h: "x_end is not
// included"), so the committed area is (x_end-x_start)*(y_end-y_start) and a
// full 800x480 frame is exactly 384000 px; a region with x_end<=x_start or
// y_end<=y_start is empty and commits 0 px (the same clamp covers the old
// degenerate-region underflow case: an empty span can no longer underflow
// into a phantom ~2^32-wide area).
//
// Accounting rule: flush_count/px_total/frame_count and the shared latency
// endpoint count a draw only AFTER the panel call returns ESP_OK — a frame
// is a draw the panel actually accepted, so a failed LCD call commits no
// pixels, counts no frame and never closes a first-frame latency window
// (the armed window stays open for the next accepted frame). One return
// publishes attempted, accepted and rejected under one mutex, and the
// sampler copies them under that same mutex. A snapshot cannot land between
// the attempt and the result of the same call, so a successful return is
// zero rejections in every window that observes it. A call that
// starts in one sample window and returns in the next belongs entirely to
// the completion window. us_total is part of that same publication.
//
// Frame rule: on this pipeline every accepted draw_bitmap write commits a
// full frame buffer (the smoke captures showed one full-screen flush per
// repaint), so a px>0 accepted flush IS a completed frame and fps
// derivations are plain window deltas of frame_count — the same flush-layer
// footing as the LVGL FrameProbe's px>0 REFR_READY cycles.
#include "perf_frame_wrap_gsp.hpp"

#include <atomic>
#include <cstdint>

#include "brookesia/gui_gsp/app_host.hpp"

#include "esp_timer.h"
#include "esp_lcd_panel_ops.h"
#include "esp_gsp_debug.h"
// 1.4.0 commits the scene in gsp_ui_core_switch_scene before the render step
// calls draw_bitmap, and gsp_app_current_scene reads that field. The same
// prebuilt's gsp_app_handle is the identity, so the session handle is the
// app pointer. esp-gsp 1.4.0 does not define esp_gsp_hook_scene_changed.
#include "gsp/gsp_app.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "perf_flush_account.hpp"
#include "perf_frame_close.hpp"
#include "perf_frame_latency.hpp"

namespace {

struct GspWrapProbe {
    // Completion counters. One critical section per LCD return; see the file header.
    brookesia::perf_eval::PerfFlushAccount<> account;
    // Completion times for mixed_load's FPS window. The account's frame
    // total is the live count; this log answers the window by time.
    brookesia::perf_eval::FrameClose closed;
    // Shared latency endpoint (perf_frame_latency.hpp): armed by the carrier
    // task, closed by the first px>0 write that completes after the arm.
    // One record per request: the copied binding names the slot the completion
    // may CAS. The next request owns a different slot.
    brookesia::perf_eval::FrameLatencyEndpoint latency;
    // Bench session borrowed for scene attribution. The LCD path reads it
    // only while a request is bound to a scene, and only while this borrow
    // is still the one that request recorded.
    brookesia::perf_eval::SessionBorrow borrow;
};

GspWrapProbe g_wrap;

struct ArmSessionWait {
    ArmSessionWait()
    {
        g_wrap.borrow.on_wait = []() {
            vTaskDelay(1);
        };
        esp_brookesia::gui::gsp::set_session_probe(
        [](void *handle) {
            g_wrap.borrow.publish_instance(reinterpret_cast<uintptr_t>(handle));
        },
        [](void *handle) {
            g_wrap.borrow.retire(reinterpret_cast<uintptr_t>(handle));
        },
        [](void **handle, uint64_t *identity) {
            const brookesia::perf_eval::SessionTicket ticket = g_wrap.borrow.ticket();
            *handle = reinterpret_cast<void *>(ticket.handle);
            *identity = ticket.identity;
        });
    }
};

ArmSessionWait g_arm_session_wait;

struct WrapFlushSample {
    brookesia::perf_eval::FrameLatencyBinding binding;
    uint32_t seen;
    bool ok;
};

WrapFlushSample wrap_sample_binding()
{
    WrapFlushSample sample;
    sample.seen = 0;
    sample.ok = false;
    if (!g_wrap.latency.load(&sample.binding)) {
        return sample;
    }
    sample.ok = true;
    // Scene identity is only needed while this request is bound to a scene.
    // A desktop flush after the bench session is retired does not enter
    // gsp_app_current_scene, and its frame counters still update below.
    bool drawn_valid = false;
    uintptr_t drawn = 0;
    const bool needs_scene = sample.binding.mode == brookesia::perf_eval::kBindTarget ||
                             sample.binding.mode == brookesia::perf_eval::kBindSource;
    if (needs_scene) {
        drawn_valid = g_wrap.borrow.read_scene(
                          sample.binding.session_epoch,
        [](uintptr_t session) -> uintptr_t {
            return gsp_app_current_scene(reinterpret_cast<const gsp_app_t *>(session));
        },
        &drawn);
    }
    sample.seen = brookesia::perf_eval::frame_latency_carry_binding(
                      sample.binding, drawn_valid, drawn);
    return sample;
}

// Per-tap window anchor (GspTapWindow in the header). Written and read only
// by the carrier task — the drivers open and close on their own task, one
// open per close — so plain members are enough; no locks, no allocation.
struct GspTapAnchor {
    uint64_t flush;
    uint64_t px;
    uint64_t us;
    int64_t busy_us;
    bool busy_valid;
};

GspTapAnchor g_tap_anchor {};

uint64_t wrap_delta(uint64_t current, uint64_t anchor)
{
    // Unsigned wrap-safety: the 64-bit counters only wrap after centuries at
    // the observed rates, but a counter that restarted (fresh session) must
    // not surface as a ~2^64 delta.
    return current >= anchor ? current - anchor : 0;
}

} // namespace

bool brookesia::perf_eval::perf_gsp_note_session(esp_gsp_handle_t handle, uint64_t identity, uint32_t *epoch)
{
    if (handle == nullptr || identity == 0u) {
        return false;
    }
    return g_wrap.borrow.note(reinterpret_cast<uintptr_t>(handle), identity, epoch);
}

namespace {

// Copies the owner's ticket, then asks the probe to publish it. The probe
// accepts the copy only while that instance is still the live one, so a
// task that paused between the two calls cannot revive a session the owner
// has already replaced.
bool note_current_session(uint32_t *epoch)
{
    const esp_brookesia::gui::gsp::SessionBorrowTicket ticket =
        esp_brookesia::gui::gsp::session_borrow_ticket();
    return brookesia::perf_eval::perf_gsp_note_session(
               static_cast<esp_gsp_handle_t>(ticket.handle), ticket.identity, epoch);
}

} // namespace

extern "C" esp_err_t __real_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
);

extern "C" esp_err_t __wrap_esp_lcd_panel_draw_bitmap(
    esp_lcd_panel_handle_t panel, int x_start, int y_start, int x_end, int y_end, const void *color_data
)
{
    const int64_t now = esp_timer_get_time();
    // Copy one binding before the LCD call. A flush already inside this
    // function keeps that record, including its generation.
    const WrapFlushSample sample = wrap_sample_binding();
    // Half-open area (see the file header): the committed rectangle is
    // (x_end-x_start) x (y_end-y_start) — end-exclusive, so the degenerate
    // and exactly-boundary regions (x_end<=x_start or y_end<=y_start) are the
    // same expression and clamp to 0 px before the multiply.
    const uint32_t px =
        (x_end > x_start && y_end > y_start)
        ? static_cast<uint32_t>(x_end - x_start) *
        static_cast<uint32_t>(y_end - y_start)
        : 0;

    const esp_err_t ret =
        __real_esp_lcd_panel_draw_bitmap(panel, x_start, y_start, x_end, y_end, color_data);
    // The latency endpoint stamps the COMPLETION time, so a failed LCD call
    // never closes a first-frame window and the armed window stays open for
    // the next accepted frame. The CAS writes the slot this entry copied.
    const bool accepted = (ret == ESP_OK && px > 0);
    // Completion time and the ring insert are one critical section, before
    // the latency CAS and the flush-account lock. Closing a window takes
    // only the close lock and does not wait for those.
    // A rejected draw records nothing, so a closer does not see it.
    int64_t done = 0;
    if (accepted) {
        done = g_wrap.closed.begin([] { return esp_timer_get_time(); });
        if (sample.ok) {
            // The CAS names the slot copied at entry. Publishing the next
            // request, even after this completion has passed its owner check,
            // does not hand that completion the new slot. The close mutex is
            // not held across this CAS.
            g_wrap.latency.commit_first_frame(sample.binding, sample.seen, done);
        }
    }
    // One publication for this return: the attempt and its accept-or-reject
    // result become visible together. A snapshot taken while this update is
    // in progress retries instead of reporting a false rejection.
    int64_t span = esp_timer_get_time() - now;
    if (span < 0) {
        span = 0;
    } else if (span > (1 << 30)) {
        span = (1 << 30);
    }
    g_wrap.account.complete(accepted, px, static_cast<uint32_t>(span));
    return ret;
}

void perf_gsp_wrap_reset_window()
{
    g_wrap.account.reset_frames();
}

brookesia::perf_eval::PerfFlushTotals perf_gsp_flush_sample()
{
    return g_wrap.account.load();
}

uint64_t perf_gsp_flush_count()
{
    return perf_gsp_flush_sample().accepted;
}

uint64_t perf_gsp_flushes_attempted()
{
    return perf_gsp_flush_sample().attempted;
}

uint64_t perf_gsp_frame_count()
{
    return perf_gsp_flush_sample().frames;
}

bool perf_gsp_frames_between(int64_t start_us, int64_t end_us, uint64_t *frames)
{
    const auto window = g_wrap.closed.confirm(start_us, end_us);
    if (!window.confirmed || frames == nullptr) {
        return window.confirmed;
    }
    *frames = window.frames;
    return true;
}

uint64_t perf_gsp_px_total()
{
    return perf_gsp_flush_sample().px;
}

uint64_t perf_gsp_us_total()
{
    return perf_gsp_flush_sample().us;
}

void brookesia::perf_eval::frame_latency_arm()
{
    frame_latency_arm_generation(0);
}

void brookesia::perf_eval::frame_latency_begin_request(uint32_t generation)
{
    g_wrap.latency.begin_request(generation, esp_timer_get_time());
}

void brookesia::perf_eval::frame_latency_bind_target(uint32_t generation, uintptr_t scene)
{
    uint32_t epoch = 0;
    if (!note_current_session(&epoch)) {
        return;
    }
    g_wrap.latency.bind(generation, scene, kBindTarget, epoch);
}

void brookesia::perf_eval::frame_latency_bind_source(uint32_t generation, uintptr_t scene)
{
    uint32_t epoch = 0;
    if (!note_current_session(&epoch)) {
        return;
    }
    g_wrap.latency.bind(generation, scene, kBindSource, epoch);
}

void brookesia::perf_eval::frame_latency_arm_generation(uint32_t generation)
{
    g_wrap.latency.arm_generation(generation, esp_timer_get_time());
}

double brookesia::perf_eval::frame_latency_collect_ms()
{
    return g_wrap.latency.collect_ms();
}

double brookesia::perf_eval::frame_latency_collect_ms_before(int64_t deadline_us)
{
    return g_wrap.latency.collect_ms_before(deadline_us);
}

void brookesia::perf_eval::frame_latency_cancel()
{
    g_wrap.latency.cancel();
}

void brookesia::perf_eval::perf_gsp_tap_window_open(esp_gsp_handle_t handle)
{
    g_tap_anchor.flush = perf_gsp_flush_count();
    g_tap_anchor.px = perf_gsp_px_total();
    g_tap_anchor.us = perf_gsp_us_total();
    if (handle != nullptr) {
        uint32_t frames = 0;
        uint64_t busy_us = 0;
        esp_gsp_render_stats(handle, &frames, &busy_us);
        g_tap_anchor.busy_us = static_cast<int64_t>(busy_us);
        g_tap_anchor.busy_valid = true;
    } else {
        g_tap_anchor.busy_us = -1;
        g_tap_anchor.busy_valid = false;
    }
}

brookesia::perf_eval::GspTapWindow brookesia::perf_eval::perf_gsp_tap_window_close(
    esp_gsp_handle_t handle)
{
    GspTapWindow window {};
    window.flush_delta = wrap_delta(perf_gsp_flush_count(), g_tap_anchor.flush);
    window.px_delta = wrap_delta(perf_gsp_px_total(), g_tap_anchor.px);
    window.us_total_delta = wrap_delta(perf_gsp_us_total(), g_tap_anchor.us);
    window.render_busy_delta_us = -1;
    if (g_tap_anchor.busy_valid && handle != nullptr) {
        uint32_t frames = 0;
        uint64_t busy_us = 0;
        esp_gsp_render_stats(handle, &frames, &busy_us);
        const int64_t busy = static_cast<int64_t>(busy_us);
        // Same guard as the wrap counters: a session restart between open and
        // close resets the cumulative counter and must read as unavailable.
        window.render_busy_delta_us = busy >= g_tap_anchor.busy_us
                                      ? busy - g_tap_anchor.busy_us : -1;
    }
    return window;
}
