/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// mixed_load's push clock. The sample window is one fixed second of
// esp_timer time. Pushes stay on the 20 ms cadence while a tap or a
// screen-switch request is outstanding. The request runs on its own task;
// this task only waits, and the wait stops issuing pushes at the window end.
#pragma once

#include <cstdint>
#include <cstdio>

#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "perf_cadence_clock.hpp"

namespace brookesia::perf_eval {

inline void cadence_sleep_us(int64_t sleep_us)
{
    if (sleep_us >= 1000) {
        vTaskDelay(pdMS_TO_TICKS(static_cast<TickType_t>(sleep_us / 1000)));
    } else if (sleep_us > 0) {
        vTaskDelay(1);
    }
}

template <typename PushOnce>
void cadence_wait_until(PushCadence &cadence, int64_t deadline_us, PushOnce &&push_once)
{
    cadence_wait_until_at(cadence, deadline_us, push_once,
                          [] { return esp_timer_get_time(); },
    [](int64_t delay) {
        cadence_sleep_us(delay);
    });
}

template <typename Done, typename PushOnce>
void cadence_overlap_request(PushCadence &cadence, Done &&done, PushOnce &&push_once)
{
    cadence_overlap_request_at(cadence, done, push_once,
                               [] { return esp_timer_get_time(); },
    [](int64_t delay) {
        cadence_sleep_us(delay);
    });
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
    const int64_t origin = cadence.press_us != 0 ? cadence.press_us : cadence.window_start_us;
    const auto offset_of = [origin](int64_t stamp) -> long long {
        return stamp != 0 ? static_cast<long long>(stamp - origin) : -1;
    };
    printf("PerfEval: mixed_load action s=%u window_us=%lld gesture_pushes=%u "
           "press_to_frame_us=%lld switch_off=%lld,%lld wake_late_max_us=%lld "
           "enqueue_max_us=%lld stamps=",
           static_cast<unsigned>(second), static_cast<long long>(window_us),
           static_cast<unsigned>(cadence.gesture_pushes),
           static_cast<long long>(press_to_frame),
           offset_of(cadence.switch_begin_us), offset_of(cadence.switch_end_us),
           static_cast<long long>(cadence.wake_late_max_us),
           static_cast<long long>(cadence.enqueue_max_us));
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
