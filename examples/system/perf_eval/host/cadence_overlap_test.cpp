/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// A screen-switch request that stays outstanding for three push periods still
// gets a push timestamp on each period, and a window that ends first stops
// the pushes while the request is outstanding.
#include "perf_cadence_clock.hpp"
#include "perf_frame_close.hpp"

#include <atomic>
#include <cstdio>
#include <thread>
#include <vector>

namespace {

int fail(const char *what)
{
    std::fprintf(stderr, "cadence_overlap_test: %s\n", what);
    return 1;
}

} // namespace

int main()
{
    using brookesia::perf_eval::PushCadence;
    using brookesia::perf_eval::cadence_open;
    using brookesia::perf_eval::cadence_overlap_request_at;
    constexpr int64_t kPeriod = 20000;
    struct Clock {
        int64_t now = 0;
        int64_t operator()() const
        {
            return now;
        }
    };
    Clock clock;
    auto sleep_us = [&](int64_t delay) {
        if (delay > 0) {
            clock.now += delay;
        }
    };
    PushCadence cadence {};
    cadence_open(cadence, 0, 50000, kPeriod);
    std::vector<int64_t> pushes;
    auto push_once = [&] { pushes.push_back(clock.now); };
    auto request_done = [&] { return clock.now >= 80000; };
    cadence_overlap_request_at(cadence, request_done, push_once, clock, sleep_us);
    if (pushes.size() < 3) {
        return fail("fewer than three pushes during a three-period request");
    }
    if (pushes[0] != 0 || pushes[1] != kPeriod || pushes[2] != 2 * kPeriod) {
        return fail("push timestamps are not on the 20 ms cadence");
    }
    for (int64_t stamp : pushes) {
        if (stamp >= 50000) {
            return fail("a push was issued at or after the window end");
        }
    }
    if (clock.now < 50000) {
        return fail("the wait returned before the window end while the request was still open");
    }
    if (request_done()) {
        return fail("the request was treated as finished inside the short window");
    }
    const std::size_t stopped = pushes.size();
    cadence_overlap_request_at(cadence, request_done, push_once, clock, sleep_us);
    if (pushes.size() != stopped) {
        return fail("pushes resumed after the window end");
    }
    // A switch that is still running three beats after the deadline must not
    // contribute those beats' frames to the window that already closed, and
    // the next window's pushes stay on that window's own clock.
    constexpr int64_t kWindow = 1000000;
    constexpr int64_t kLate = kWindow + 3 * kPeriod;
    clock.now = 0;
    cadence_open(cadence, 0, kWindow, kPeriod);
    pushes.clear();
    auto request_crosses = [&] { return clock.now >= kLate; };
    cadence_overlap_request_at(cadence, request_crosses, push_once, clock, sleep_us);
    if (clock.now != kWindow) {
        return fail("the crossing request did not stop on the window deadline");
    }
    constexpr uint32_t kRunning = 1;
    if (brookesia::perf_eval::take_finished_request(kRunning)) {
        return fail("a request that is still running was reaped at the deadline");
    }
    const int64_t frame_at[] = {980000, 1000020};
    brookesia::perf_eval::FrameClose closed;
    closed.note(frame_at[0]);
    closed.note(frame_at[1]);
    // The sampler wakes after the deadline. The live total is both frames.
    // Settlement uses completion time, so the closed window keeps one.
    constexpr int64_t kWoke = 1001000;
    uint64_t live = 0;
    for (int64_t stamp : frame_at) {
        if (stamp < kWoke) {
            ++live;
        }
    }
    const auto first = closed.confirm(0, kWindow);
    const auto second = closed.confirm(kWindow, kWindow + kWindow);
    if (!first.confirmed || !second.confirmed) {
        return fail("a fully published window was left unconfirmed");
    }
    if (live != 2 || first.frames == live) {
        return fail("FPS settlement followed the live counter instead of completion time");
    }
    if (first.frames != 1) {
        return fail("FPS settlement counted a frame completed after the deadline");
    }
    if (second.frames != 1) {
        return fail("the late frame was dropped instead of moving to the next window");
    }
    if (!brookesia::perf_eval::take_finished_request(2)) {
        return fail("a finished request was left unreapable after its window");
    }
    cadence_open(cadence, kWindow, kWindow + kWindow, kPeriod);
    std::vector<int64_t> next_window;
    auto push_next = [&] { next_window.push_back(clock.now); };
    while (clock.now < kLate) {
        cadence_wait_until_at(cadence, kLate, push_next, clock, sleep_us);
    }
    if (next_window.size() < 3 || next_window[0] != kWindow ||
            next_window[1] != kWindow + kPeriod || next_window[2] != kWindow + 2 * kPeriod) {
        return fail("the next window did not push on its own clock");
    }
    for (int64_t stamp : next_window) {
        if (stamp >= kLate) {
            return fail("the next window waited out the previous request before pushing");
        }
    }
    // The switch worker was not created. The sample task must not block in
    // the switch: this window's pushes stay on the 20 ms grid, a frame just
    // past the deadline stays out, and the next window opens on its clock.
    clock.now = 0;
    cadence_open(cadence, 0, kWindow, kPeriod);
    std::vector<int64_t> skipped;
    auto push_skipped = [&] { skipped.push_back(clock.now); };
    cadence_wait_until_at(cadence, kWindow, push_skipped, clock, sleep_us);
    if (clock.now != kWindow) {
        return fail("a missing switch worker held the window open");
    }
    if (skipped.size() < 3 || skipped[0] != 0 || skipped[1] != kPeriod || skipped[2] != 2 * kPeriod) {
        return fail("a missing switch worker left the 20 ms grid");
    }
    for (int64_t stamp : skipped) {
        if (stamp >= kWindow) {
            return fail("a missing switch worker pushed at or after the deadline");
        }
    }
    const int64_t boundary_frames[] = {kWindow - 1, kWindow + 1};
    int counted = 0;
    for (int64_t stamp : boundary_frames) {
        if (stamp < kWindow) {
            ++counted;
        }
    }
    if (counted != 1) {
        return fail("a frame just past the deadline entered the window with no worker");
    }
    cadence_open(cadence, kWindow, kWindow + kWindow, kPeriod);
    std::vector<int64_t> skipped_next;
    auto push_skipped_next = [&] { skipped_next.push_back(clock.now); };
    cadence_wait_until_at(cadence, kWindow + 3 * kPeriod, push_skipped_next, clock, sleep_us);
    if (skipped_next.size() < 3 || skipped_next[0] != kWindow ||
            skipped_next[1] != kWindow + kPeriod || skipped_next[2] != kWindow + 2 * kPeriod) {
        return fail("the window after a missing worker did not push on its own clock");
    }
    // A frame claimed before the deadline stays unpublished across one push
    // period. Closing the window does not wait, so the next window still
    // pushes on its own clock. The previous window is unconfirmed. The late
    // stamp is not counted in the next window.
    clock.now = kWindow;
    brookesia::perf_eval::FrameClose gap;
    gap.claim(kWindow - 1);
    const auto held = gap.confirm(0, kWindow);
    if (held.confirmed) {
        return fail("a claimed frame was settled while it was still unpublished");
    }
    if (clock.now != kWindow) {
        return fail("FPS confirmation advanced the push clock");
    }
    cadence_open(cadence, kWindow, kWindow + kWindow, kPeriod);
    std::vector<int64_t> held_pushes;
    auto push_held = [&] { held_pushes.push_back(clock.now); };
    cadence_wait_until_at(cadence, kWindow + kPeriod, push_held, clock, sleep_us);
    if (held_pushes.size() != 1 || held_pushes[0] != kWindow || clock.now != kWindow + kPeriod) {
        return fail("the next window did not push at the deadline while a frame was still claimed");
    }
    gap.publish();
    cadence_wait_until_at(cadence, kWindow + 3 * kPeriod, push_held, clock, sleep_us);
    if (held_pushes.size() < 3 || held_pushes[1] != kWindow + kPeriod ||
            held_pushes[2] != kWindow + 2 * kPeriod) {
        return fail("a late frame publish skipped a later push beat");
    }
    const auto later = gap.confirm(kWindow, kWindow + kWindow);
    if (!later.confirmed || later.frames != 0) {
        return fail("a frame claimed in the previous window was counted in the next one");
    }
    // 60 Hz for one second still fits in the ring. Three seconds do not: the
    // first second's early frames are overwritten, and that window is missing
    // rather than a short count. A later second that is still fully retained
    // keeps its count.
    auto stamp_at = [](int index) {
        return static_cast<int64_t>(index) * 1000000 / 60;
    };
    brookesia::perf_eval::FrameClose full_second;
    for (int i = 0; i < 60; ++i) {
        const int64_t stamp = stamp_at(i);
        full_second.begin([&] { return stamp; });
    }
    const auto one_second = full_second.confirm(0, 1000000);
    if (!one_second.confirmed || one_second.frames != 60) {
        return fail("a 60 Hz second that still fits in the ring was not counted");
    }
    brookesia::perf_eval::FrameClose overrun;
    for (int i = 0; i < 180; ++i) {
        const int64_t stamp = stamp_at(i);
        overrun.begin([&] { return stamp; });
    }
    const auto truncated = overrun.confirm(0, 1000000);
    if (truncated.confirmed) {
        return fail("an overwritten first second was reported as a complete FPS");
    }
    brookesia::perf_eval::FrameClose retained;
    for (int i = 0; i < 150; ++i) {
        const int64_t stamp = stamp_at(i);
        retained.begin([&] { return stamp; });
    }
    const auto still_there = retained.confirm(1000000, 2000000);
    if (!still_there.confirmed || still_there.frames != 60) {
        return fail("a wrapped ring dropped a second that was still fully retained");
    }
    // Two completions share the window start, then 127 later stamps overwrite
    // the first. The oldest stamp still in the ring equals the start, but one
    // frame at that time is gone, so the window is missing.
    {
        brookesia::perf_eval::FrameClose tied;
        constexpr int64_t kStart = 1000000;
        tied.begin([] { return kStart; });
        tied.begin([] { return kStart; });
        for (int i = 0; i < 127; ++i) {
            const int64_t stamp = kStart + 1 + i;
            tied.begin([&] { return stamp; });
        }
        const auto same = tied.confirm(kStart, kStart + 1000000);
        if (same.confirmed) {
            return fail("equal timestamps across the overwrite boundary were counted short");
        }
    }
    // The overwritten stamp is before the window. The first retained frame is
    // just after the start, and the window stays complete.
    {
        brookesia::perf_eval::FrameClose earlier;
        earlier.begin([] { return static_cast<int64_t>(999999); });
        for (int i = 0; i < 128; ++i) {
            const int64_t stamp = 1000001 + i;
            earlier.begin([&] { return stamp; });
        }
        const auto kept = earlier.confirm(1000000, 2000000);
        if (!kept.confirmed || kept.frames != 128) {
            return fail("a window whose overwritten stamp is before the start was dropped");
        }
    }
    // begin() holds the lock inside its clock read. confirm() must return
    // missing at once, and the next window must push on its own clock before
    // that critical section ends.
    clock.now = kWindow;
    brookesia::perf_eval::FrameClose busy;
    std::atomic<int> stage {0};
    std::thread writer([&] {
        busy.begin([&] {
            stage.store(1);
            while (stage.load() != 2)
            {
                std::this_thread::yield();
            }
            return kWindow - 1;
        });
        stage.store(3);
    });
    while (stage.load() != 1) {
        std::this_thread::yield();
    }
    const auto blocked = busy.confirm(0, kWindow);
    if (blocked.confirmed || clock.now != kWindow) {
        stage.store(2);
        writer.join();
        return fail("confirm waited on begin or moved the push clock");
    }
    cadence_open(cadence, kWindow, kWindow + kWindow, kPeriod);
    std::vector<int64_t> busy_pushes;
    auto push_busy = [&] { busy_pushes.push_back(clock.now); };
    cadence_wait_until_at(cadence, kWindow + 3 * kPeriod, push_busy, clock, sleep_us);
    if (stage.load() != 1 || busy_pushes.size() < 3 || busy_pushes[0] != kWindow ||
            busy_pushes[1] != kWindow + kPeriod || busy_pushes[2] != kWindow + 2 * kPeriod) {
        stage.store(2);
        writer.join();
        return fail("the next window did not push on time while begin held the lock");
    }
    stage.store(2);
    while (stage.load() != 3) {
        std::this_thread::yield();
    }
    writer.join();
    const auto after_busy = busy.confirm(kWindow, kWindow + kWindow);
    if (!after_busy.confirmed || after_busy.frames != 0) {
        return fail("a frame completed inside begin was counted in the next window");
    }
    // A 180 ms stall is the task not being scheduled. It is wake lateness,
    // the enqueue itself stays short, and the next push is one period after
    // the task runs rather than a burst of the missed beats.
    {
        Clock stalled;
        bool jumped = false;
        auto stall_sleep = [&](int64_t delay) {
            if (delay > 0) {
                stalled.now += delay;
            }
            if (!jumped && stalled.now >= kPeriod) {
                stalled.now += 180000;
                jumped = true;
            }
        };
        PushCadence late {};
        cadence_open(late, 0, kWindow, kPeriod);
        std::vector<int64_t> stalled_pushes;
        auto push_stalled = [&] {
            stalled_pushes.push_back(stalled.now);
            stalled.now += 40;
        };
        brookesia::perf_eval::cadence_wait_until_at(
            late, 400000, push_stalled, stalled, stall_sleep);
        if (late.wake_late_max_us < 180000 || late.enqueue_max_us != 40) {
            return fail("a scheduling stall was recorded as enqueue time");
        }
        bool saw_stall = false;
        for (std::size_t i = 1; i < stalled_pushes.size(); ++i) {
            const int64_t gap = stalled_pushes[i] - stalled_pushes[i - 1];
            if (gap > kPeriod + 180000 + 40) {
                return fail("a stalled wake also skipped the following period");
            }
            if (gap >= 180000) {
                saw_stall = true;
            }
        }
        if (!saw_stall) {
            return fail("the stalled wake did not appear between pushes");
        }
    }
    return 0;
}
