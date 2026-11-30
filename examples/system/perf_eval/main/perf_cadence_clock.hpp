/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// Push cadence with the clock and the sleep injected. The firmware wrapper
// supplies esp_timer and vTaskDelay; the host test supplies a virtual clock
// so a screen-switch request that stays outstanding for several periods can
// be checked without FreeRTOS.
#pragma once

#include <cstdint>

namespace brookesia::perf_eval {

struct PushCadence {
    int64_t window_start_us;
    int64_t window_end_us;
    int64_t next_push_us;
    int64_t period_us;
    int64_t press_us;
    int64_t first_frame_us;
    // Absolute times. 0 means that edge was not observed this window.
    int64_t switch_begin_us;
    int64_t switch_end_us;
    // Worst beat in this window: how late the task woke past the scheduled
    // push, and how long that push's enqueue then ran.
    int64_t wake_late_max_us;
    int64_t enqueue_max_us;
    static constexpr uint32_t kStampCap = 16;
    int64_t stamp_us[kStampCap];
    uint32_t stamp_n;
    uint32_t gesture_pushes;
};

inline void cadence_open(PushCadence &cadence, int64_t window_start_us,
                         int64_t window_end_us, int64_t period_us)
{
    cadence.window_start_us = window_start_us;
    cadence.window_end_us = window_end_us;
    cadence.next_push_us = window_start_us;
    cadence.period_us = period_us;
    cadence.press_us = 0;
    cadence.first_frame_us = 0;
    cadence.switch_begin_us = 0;
    cadence.switch_end_us = 0;
    cadence.wake_late_max_us = 0;
    cadence.enqueue_max_us = 0;
    cadence.stamp_n = 0;
    cadence.gesture_pushes = 0;
}

// Sleep until deadline_us, issuing one push each time the cadence comes due.
// Stops at the sample window's end even when deadline_us is later, so a
// latency timeout cannot stretch the second. A push that lands after the
// press and before the first frame is stamped for the action log.
template <typename PushOnce, typename Now, typename SleepUs>
void cadence_wait_until_at(PushCadence &cadence, int64_t deadline_us, PushOnce &&push_once,
                           Now &&now_us, SleepUs &&sleep_us)
{
    if (cadence.period_us <= 0) {
        return;
    }
    while (true) {
        const int64_t now = now_us();
        const int64_t limit = cadence.window_end_us < deadline_us
                              ? cadence.window_end_us : deadline_us;
        if (now >= limit) {
            return;
        }
        if (cadence.next_push_us < cadence.window_end_us && now >= cadence.next_push_us) {
            const int64_t issued = now;
            if (issued > cadence.next_push_us) {
                const int64_t late = issued - cadence.next_push_us;
                if (late > cadence.wake_late_max_us) {
                    cadence.wake_late_max_us = late;
                }
            }
            push_once();
            const int64_t enqueued = now_us() - issued;
            if (enqueued > cadence.enqueue_max_us) {
                cadence.enqueue_max_us = enqueued;
            }
            if (cadence.press_us != 0 && cadence.first_frame_us == 0) {
                if (cadence.stamp_n < PushCadence::kStampCap) {
                    cadence.stamp_us[cadence.stamp_n++] = issued;
                }
                ++cadence.gesture_pushes;
            }
            cadence.next_push_us += cadence.period_us;
            // A late tick resumes from now instead of bursting the missed
            // slots back to back. The cadence is 20 ms, not a catch-up storm.
            const int64_t after = now_us();
            if (cadence.next_push_us < after) {
                cadence.next_push_us = after + cadence.period_us;
            }
            continue;
        }
        const int64_t wake = cadence.next_push_us < limit ? cadence.next_push_us : limit;
        const int64_t delay = wake - now_us();
        if (delay > 0) {
            sleep_us(delay);
        }
    }
}

// A finished switch (worker state 2) can be harvested before the frame
// snapshot. State 1 is still the original request: reaping it waits past the
// deadline, so the end frame count would include later frames and the next
// window would open late. The worker keeps that request; the sample loop
// reaps the task only after the scenario's windows.
inline bool take_finished_request(uint32_t state)
{
    return state == 2;
}

// Pump pushes until the screen-switch request completes or the sample window
// ends. The request itself runs elsewhere: this wait must stay on the carrier
// so a multi-period request cannot skip the 20 ms beat. After window_end_us
// no further push is issued, even if the request is still outstanding.
template <typename Done, typename PushOnce, typename Now, typename SleepUs>
void cadence_overlap_request_at(PushCadence &cadence, Done &&done, PushOnce &&push_once,
                                Now &&now_us, SleepUs &&sleep_us)
{
    while (!done()) {
        const int64_t now = now_us();
        if (now >= cadence.window_end_us) {
            return;
        }
        int64_t slice = now + 2000;
        if (slice > cadence.window_end_us) {
            slice = cadence.window_end_us;
        }
        cadence_wait_until_at(cadence, slice, push_once, now_us, sleep_us);
    }
}

} // namespace brookesia::perf_eval
