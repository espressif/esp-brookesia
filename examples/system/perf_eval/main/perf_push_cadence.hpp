/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// mixed_load's push clock. The sample window is one fixed second of
// esp_timer time. A tap or a screen switch that blocks the carrier task
// keeps issuing pushes on the 20 ms cadence, so the gesture and the pushes
// share that second and the window does not grow by the gesture's duration.
#pragma once

#include <cstdint>
#include <cstdio>

#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

namespace brookesia::perf_eval {

struct PushCadence {
    int64_t window_end_us;
    int64_t next_push_us;
    int64_t period_us;
    int64_t press_us;
    int64_t first_frame_us;
    static constexpr uint32_t kStampCap = 16;
    int64_t stamp_us[kStampCap];
    uint32_t stamp_n;
    uint32_t gesture_pushes;
};

inline void cadence_open(PushCadence &cadence, int64_t window_start_us,
                         int64_t window_end_us, int64_t period_us)
{
    cadence.window_end_us = window_end_us;
    cadence.next_push_us = window_start_us;
    cadence.period_us = period_us;
    cadence.press_us = 0;
    cadence.first_frame_us = 0;
    cadence.stamp_n = 0;
    cadence.gesture_pushes = 0;
}

// Sleep until deadline_us, issuing one push each time the cadence comes due.
// Stops at the sample window's end even when deadline_us is later, so a
// latency timeout cannot stretch the second. A push that lands after the
// press and before the first frame is stamped for the action log.
template <typename PushOnce>
void cadence_wait_until(PushCadence &cadence, int64_t deadline_us, PushOnce &&push_once)
{
    if (cadence.period_us <= 0) {
        return;
    }
    while (true) {
        const int64_t now = esp_timer_get_time();
        const int64_t limit = cadence.window_end_us < deadline_us
                              ? cadence.window_end_us : deadline_us;
        if (now >= limit) {
            return;
        }
        if (cadence.next_push_us < cadence.window_end_us && now >= cadence.next_push_us) {
            const int64_t issued = now;
            push_once();
            if (cadence.press_us != 0 && cadence.first_frame_us == 0) {
                if (cadence.stamp_n < PushCadence::kStampCap) {
                    cadence.stamp_us[cadence.stamp_n++] = issued;
                }
                ++cadence.gesture_pushes;
            }
            cadence.next_push_us += cadence.period_us;
            // A late tick resumes from now instead of bursting the missed
            // slots back to back. The cadence is 20 ms, not a catch-up storm.
            const int64_t after = esp_timer_get_time();
            if (cadence.next_push_us < after) {
                cadence.next_push_us = after + cadence.period_us;
            }
            continue;
        }
        const int64_t wake = cadence.next_push_us < limit ? cadence.next_push_us : limit;
        const int64_t sleep_us = wake - esp_timer_get_time();
        if (sleep_us >= 1000) {
            vTaskDelay(pdMS_TO_TICKS(static_cast<TickType_t>(sleep_us / 1000)));
        } else if (sleep_us > 0) {
            vTaskDelay(1);
        }
    }
}

// One line a host can grep: the window's wall time (about 1000000 us), how
// many pushes landed between the press and the first frame, and those
// pushes' offsets from the press. Offsets past kStampCap are counted in
// gesture_pushes and omitted from the list.
inline void log_mixed_action(uint32_t second, int64_t window_us, const PushCadence &cadence)
{
    const int64_t press_to_frame =
        (cadence.press_us != 0 && cadence.first_frame_us > cadence.press_us)
        ? cadence.first_frame_us - cadence.press_us : -1;
    printf("PerfEval: mixed_load action s=%u window_us=%lld gesture_pushes=%u "
           "press_to_frame_us=%lld stamps=",
           static_cast<unsigned>(second), static_cast<long long>(window_us),
           static_cast<unsigned>(cadence.gesture_pushes),
           static_cast<long long>(press_to_frame));
    for (uint32_t i = 0; i < cadence.stamp_n; ++i) {
        const int64_t offset = cadence.press_us != 0
                               ? cadence.stamp_us[i] - cadence.press_us : cadence.stamp_us[i];
        printf("%s%lld", i == 0 ? "" : ",", static_cast<long long>(offset));
    }
    if (cadence.gesture_pushes > cadence.stamp_n) {
        printf(" (+%u more)", static_cast<unsigned>(cadence.gesture_pushes - cadence.stamp_n));
    }
    printf("\n");
    fflush(stdout);
}

} // namespace brookesia::perf_eval
