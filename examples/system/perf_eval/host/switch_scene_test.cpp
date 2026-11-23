/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// The carrier records the request, then the submitting path binds it to the
// target scene. An old-scene flush after the request and before that scene
// is committed does not end the measurement. The first flush of the target
// does, and the elapsed time starts at the request.
#include "perf_frame_latency.hpp"

#include <atomic>
#include <cstdio>
#include <cstdint>
#include <thread>

namespace {

int fail(const char *what)
{
    std::fprintf(stderr, "switch_scene_test: %s\n", what);
    return 1;
}

} // namespace

int main()
{
    using brookesia::perf_eval::frame_latency_carry;
    using brookesia::perf_eval::frame_latency_generation_matches;

    constexpr uint32_t kWant = 7;
    constexpr uint32_t kPublished = 0;
    constexpr int64_t kRequestUs = 1000;
    constexpr int64_t kBindUs = 2500;
    constexpr int64_t kAcceptUs = 4000;
    constexpr uintptr_t kOldScene = 3;
    constexpr uintptr_t kTargetScene = 9;

    const uint32_t before_bind = frame_latency_carry(
                                     false, 0, false, 0, true, kOldScene, kWant, kPublished);
    if (frame_latency_generation_matches(kWant, before_bind)) {
        return fail("old scene closed the measurement before the switch was bound");
    }

    const uint32_t old_after_bind = frame_latency_carry(
                                        true, kTargetScene, false, 0, true, kOldScene, kWant, kPublished);
    if (frame_latency_generation_matches(kWant, old_after_bind)) {
        return fail("old scene closed the measurement after the bind and before the switch");
    }

    const uint32_t unbound = frame_latency_carry(
                                 true, 0, false, 0, false, 0, kWant, kPublished);
    if (frame_latency_generation_matches(kWant, unbound)) {
        return fail("a flush with no committed scene matched target 0");
    }

    const uint32_t target = frame_latency_carry(
                                true, kTargetScene, false, 0, true, kTargetScene, kWant, kPublished);
    if (!frame_latency_generation_matches(kWant, target)) {
        return fail("target scene did not carry the request generation");
    }
    if ((kAcceptUs - kRequestUs) != 3000 || (kAcceptUs - kBindUs) == (kAcceptUs - kRequestUs)) {
        return fail("latency was not measured from the request");
    }

    // Settings keeps one LVGL root. Unmount hides the old page; mount moves
    // the target page to the foreground. The root address is not a page.
    constexpr uintptr_t kRoot = 10;
    constexpr uintptr_t kOldPage = 11;
    constexpr uintptr_t kTargetPage = 12;
    struct PageChild {
        uintptr_t id;
        bool hidden;
    };
    const PageChild before_mount[] = {{kOldPage, false}};
    const PageChild after_mount[] = {{kOldPage, true}, {kTargetPage, false}};
    const uintptr_t source = brookesia::perf_eval::frame_latency_mounted_page(
                                 1,
    [&](int32_t index) {
        return before_mount[index].id;
    },
    [&](int32_t index) {
        return before_mount[index].hidden;
    });
    const uintptr_t drawn = brookesia::perf_eval::frame_latency_mounted_page(
                                2,
    [&](int32_t index) {
        return after_mount[index].id;
    },
    [&](int32_t index) {
        return after_mount[index].hidden;
    });
    if (source != kOldPage || drawn != kTargetPage || drawn == kRoot || source == kRoot) {
        return fail("the mounted page was not the foreground child of the root");
    }
    const uint32_t old_page = frame_latency_carry(
                                  false, 0, true, source, true, source, 4, kPublished);
    if (frame_latency_generation_matches(4, old_page)) {
        return fail("the page captured at submit closed the measurement");
    }
    const uint32_t same_root = frame_latency_carry(
                                   false, 0, true, kRoot, true, kRoot, 4, kPublished);
    if (frame_latency_generation_matches(4, same_root)) {
        return fail("the unchanged root screen closed the measurement");
    }
    const uint32_t target_page = frame_latency_carry(
                                     false, 0, true, source, true, drawn, 4, kPublished);
    if (!frame_latency_generation_matches(4, target_page)) {
        return fail("the page mounted by the flow did not close the measurement");
    }
    if (!frame_latency_generation_matches(0, old_page)) {
        return fail("generation 0 rejected a flush");
    }

    // The old completion passes its owner check, then the next request is
    // published, then the old completion CASes. The next request's slot stays
    // empty until its own first frame.
    using brookesia::perf_eval::FrameLatencyBinding;
    using brookesia::perf_eval::FrameLatencyEndpoint;
    using brookesia::perf_eval::frame_latency_carry_binding;
    using brookesia::perf_eval::kBindNone;
    using brookesia::perf_eval::kBindSource;
    using brookesia::perf_eval::kBindTarget;
    using brookesia::perf_eval::SessionBorrow;
    using brookesia::perf_eval::SessionTicket;

    static FrameLatencyEndpoint *hook_endpoint = nullptr;
    FrameLatencyEndpoint endpoint;
    endpoint.begin_request(1, 1000);
    endpoint.bind(1, kOldScene, kBindTarget);
    FrameLatencyBinding sampled;
    if (!endpoint.load(&sampled)) {
        return fail("the old target binding was not readable");
    }
    const uint32_t old_seen = frame_latency_carry_binding(sampled, true, kOldScene);
    if (old_seen != 1 || sampled.scene != kOldScene) {
        return fail("the old target did not carry its own generation");
    }
    hook_endpoint = &endpoint;
    endpoint.pause_after_owner_check = []() {
        hook_endpoint->begin_request(2, 5000);
    };
    if (!endpoint.commit_first_frame(sampled, old_seen, 4000)) {
        return fail("the old completion lost its own slot");
    }
    endpoint.pause_after_owner_check = nullptr;
    FrameLatencyBinding live;
    if (!endpoint.load(&live) || endpoint.stamp_of(live) != 0 || endpoint.stamp_of(sampled) == 0) {
        return fail("old completion wrote the next request's first frame");
    }
    endpoint.bind(2, kTargetScene, kBindTarget);
    FrameLatencyBinding next_binding;
    if (!endpoint.load(&next_binding)) {
        return fail("the next target binding was not readable");
    }
    const uint32_t target_seen = frame_latency_carry_binding(next_binding, true, kTargetScene);
    const uint32_t still_old = frame_latency_carry_binding(next_binding, true, kOldScene);
    if (!endpoint.commit_first_frame(next_binding, target_seen, 8000) ||
            endpoint.commit_first_frame(next_binding, still_old, 8000) ||
            endpoint.stamp_of(next_binding) == 0 || endpoint.collect_ms() != 3.0) {
        return fail("the next request did not record only its own first frame");
    }

    // Reusing the sampled slot on a later request still cannot keep the old
    // completion's delta.
    FrameLatencyEndpoint reused;
    reused.begin_request(1, 1000);
    reused.bind(1, kOldScene, kBindTarget);
    FrameLatencyBinding retired;
    if (!reused.load(&retired)) {
        return fail("the retired request was not readable");
    }
    hook_endpoint = &reused;
    reused.pause_after_owner_check = []() {
        hook_endpoint->begin_request(2, 5000);
        hook_endpoint->begin_request(3, 9000);
    };
    const uint32_t retired_seen = frame_latency_carry_binding(retired, true, kOldScene);
    static double collected_during_window = -2.0;
    reused.pause_after_cas = []() {
        // The old completion has CASed the stamp but not undone it. The slot
        // owner is already 3, so collect_ms must keep waiting and must not
        // return the stale delta as request 3's first frame.
        collected_during_window = hook_endpoint->collect_ms();
    };
    reused.commit_first_frame(retired, retired_seen, 4000);
    reused.pause_after_owner_check = nullptr;
    reused.pause_after_cas = nullptr;
    if (collected_during_window != -1.0) {
        return fail("collect_ms consumed a stale delta before the undo");
    }
    FrameLatencyBinding newest;
    if (!reused.load(&newest) || newest.request_id == retired.request_id ||
            reused.stamp_of(newest) != 0) {
        return fail("a reused slot kept the old completion");
    }
    reused.bind(3, kTargetScene, kBindTarget);
    if (!reused.load(&newest)) {
        return fail("the reused target was not readable");
    }
    const uint32_t newest_seen = frame_latency_carry_binding(newest, true, kTargetScene);
    if (!reused.commit_first_frame(newest, newest_seen, 12000) || reused.collect_ms() != 3.0) {
        return fail("the reused request did not record its own first frame");
    }

    // esp-gsp 1.4.0 reports the scene that switch_scene stored before
    // draw_bitmap. After the request is bound to the target, a refresh of
    // the old scene keeps waiting. The first accepted frame of the target
    // scene is switch_ms.
    FrameLatencyEndpoint pinned;
    pinned.begin_request(4, 1000);
    pinned.bind(4, kTargetScene, kBindTarget);
    FrameLatencyBinding pinned_binding;
    if (!pinned.load(&pinned_binding)) {
        return fail("the pinned target binding was not readable");
    }
    const uint32_t old_refresh = frame_latency_carry_binding(pinned_binding, true, kOldScene);
    if (pinned.commit_first_frame(pinned_binding, old_refresh, 4000) || pinned.collect_ms() != -1.0) {
        return fail("an old-scene refresh closed switch_ms");
    }
    const uint32_t target_refresh = frame_latency_carry_binding(pinned_binding, true, kTargetScene);
    if (!pinned.commit_first_frame(pinned_binding, target_refresh, 7000) || pinned.collect_ms() != 6.0) {
        return fail("the target scene's first accepted frame did not produce switch_ms");
    }

    // The bench session is borrowed, not owned, by the flush probe. Stopping
    // a different host leaves it in place. Stopping the borrowed host waits
    // for a read already inside the session, then a later flush keeps its
    // frame counter and does not enter the freed object.
    SessionBorrow borrow;
    constexpr uintptr_t kBench = 0x4100;
    constexpr uintptr_t kShell = 0x4200;
    borrow.publish_instance(kBench);
    const SessionTicket bench = borrow.ticket();
    uint32_t bench_noted = 0;
    if (!borrow.note(bench.handle, bench.identity, &bench_noted)) {
        return fail("the bench session was not published");
    }
    const uint32_t bench_epoch = borrow.epoch();
    borrow.retire(kShell);
    uintptr_t shell_scene = 0;
    if (borrow.epoch() != bench_epoch ||
    !borrow.read_scene(bench_epoch, [](uintptr_t) {
    return kTargetScene;
}, &shell_scene) || shell_scene != kTargetScene) {
        return fail("stopping another host dropped the bench session");
    }

    FrameLatencyEndpoint borrowed;
    borrowed.begin_request(5, 1000);
    if (!borrow.note(bench.handle, bench.identity, &bench_noted)) {
        return fail("the live bench ticket was rejected");
    }
    borrowed.bind(5, kTargetScene, kBindTarget, bench_noted);
    FrameLatencyBinding borrowed_binding;
    if (!borrowed.load(&borrowed_binding) || borrowed_binding.session_epoch != borrow.epoch()) {
        return fail("the borrowed target did not record the session epoch");
    }
    uint32_t frame_stats = 0;
    uint32_t scene_reads = 0;
    bool session_dead = false;
    const auto flush = [&](const FrameLatencyBinding & binding, uintptr_t drawn, int64_t done_us) {
        frame_stats += 1u;
        const bool needs_scene = binding.mode == kBindTarget || binding.mode == kBindSource;
        uintptr_t observed = 0;
        bool drawn_valid = false;
        if (needs_scene) {
            drawn_valid = borrow.read_scene(binding.session_epoch, [&](uintptr_t) {
                scene_reads += 1u;
                if (session_dead) {
                    return uintptr_t{1};
                }
                return drawn;
            }, &observed);
        }
        const uint32_t seen = frame_latency_carry_binding(binding, drawn_valid, observed);
        borrowed.commit_first_frame(binding, seen, done_us);
    };
    flush(borrowed_binding, kOldScene, 4000);
    if (scene_reads != 1u || borrowed.collect_ms() != -1.0) {
        return fail("an old scene of the borrowed session closed switch_ms");
    }
    flush(borrowed_binding, kTargetScene, 7000);
    if (scene_reads != 2u || borrowed.collect_ms() != 6.0) {
        return fail("the borrowed target scene did not produce switch_ms");
    }

    static std::atomic<int> phase{0};
    phase.store(0, std::memory_order_release);
    borrow.on_wait = []() {
        phase.store(2, std::memory_order_release);
    };
    std::thread inflight([&]() {
        uintptr_t ignored = 0;
        borrow.read_scene(borrowed_binding.session_epoch, [&](uintptr_t) {
            phase.store(1, std::memory_order_release);
            while (phase.load(std::memory_order_acquire) != 2) {
            }
            return kTargetScene;
        }, &ignored);
        phase.store(3, std::memory_order_release);
    });
    while (phase.load(std::memory_order_acquire) != 1) {
    }
    borrow.retire(kBench);
    inflight.join();
    if (phase.load(std::memory_order_acquire) != 3) {
        return fail("retire returned before the in-flight scene read finished");
    }
    session_dead = true;
    const uint32_t reads_before_desktop = scene_reads;
    flush(borrowed_binding, kTargetScene, 9000);
    FrameLatencyBinding desktop = borrowed_binding;
    desktop.mode = kBindNone;
    flush(desktop, kTargetScene, 9100);
    if (frame_stats < 4u || scene_reads != reads_before_desktop) {
        return fail("a flush after the session ended read the freed session");
    }
    const uint32_t retired_epoch = borrow.epoch();
    if (borrow.note(bench.handle, bench.identity, &bench_noted) || borrow.epoch() != retired_epoch) {
        return fail("a retired session was borrowed again before the next start");
    }

    // A read already inside the old session must finish before that session
    // is freed, even when a newer session has taken the borrow.
    SessionBorrow replaced;
    constexpr uintptr_t kOldHost = 0x4300;
    constexpr uintptr_t kNewHost = 0x4400;
    replaced.publish_instance(kOldHost);
    const SessionTicket old_ticket = replaced.ticket();
    uint32_t replaced_noted = 0;
    if (!replaced.note(old_ticket.handle, old_ticket.identity, &replaced_noted)) {
        return fail("the session being read was not published");
    }
    const uint32_t old_host_epoch = replaced.epoch();
    static std::atomic<int> replace_phase{0};
    replace_phase.store(0, std::memory_order_release);
    replaced.on_wait = []() {
        replace_phase.store(2, std::memory_order_release);
    };
    std::thread replacing([&]() {
        uintptr_t ignored = 0;
        replaced.read_scene(old_host_epoch, [&](uintptr_t session) {
            if (session != kOldHost) {
                replace_phase.store(4, std::memory_order_release);
                return uintptr_t{0};
            }
            replace_phase.store(1, std::memory_order_release);
            while (replace_phase.load(std::memory_order_acquire) != 2) {
            }
            return kOldScene;
        }, &ignored);
        if (replace_phase.load(std::memory_order_acquire) == 1 ||
                replace_phase.load(std::memory_order_acquire) == 2) {
            replace_phase.store(3, std::memory_order_release);
        }
    });
    while (replace_phase.load(std::memory_order_acquire) != 1) {
    }
    replaced.publish_instance(kNewHost);
    const SessionTicket new_ticket = replaced.ticket();
    if (!replaced.note(new_ticket.handle, new_ticket.identity, &replaced_noted)) {
        return fail("the replacement session was not published");
    }
    replaced.retire(kOldHost);
    replacing.join();
    uintptr_t newer_scene = 0;
    if (replace_phase.load(std::memory_order_acquire) != 3 ||
    !replaced.read_scene(replaced.epoch(), [](uintptr_t) {
    return kTargetScene;
}, &newer_scene) || newer_scene != kTargetScene) {
        return fail("replacing the borrow freed the session still being read");
    }

    // The switch task copies the old ticket and pauses. The owner stops that
    // session, starts another, and the switch task resumes. The old ticket
    // must not publish the freed object. The new session still records the
    // first frame of its target scene. The same address with a new identity
    // is a different instance.
    SessionBorrow resumed;
    constexpr uintptr_t kPaused = 0x4500;
    resumed.publish_instance(kPaused);
    const SessionTicket paused = resumed.ticket();
    resumed.retire(kPaused);
    resumed.publish_instance(kPaused);
    const uint32_t epoch_before_stale = resumed.epoch();
    uint32_t resumed_noted = 0;
    if (resumed.note(paused.handle, paused.identity, &resumed_noted) || resumed.epoch() != epoch_before_stale) {
        return fail("a reused address revived the retired identity");
    }
    constexpr uintptr_t kDesktop = 0x4600;
    resumed.retire(kPaused);
    resumed.publish_instance(kDesktop);
    if (resumed.note(paused.handle, paused.identity, &resumed_noted)) {
        return fail("the paused switch task published the stopped session");
    }
    FrameLatencyEndpoint fresh;
    fresh.begin_request(6, 1000);
    const SessionTicket live_ticket = resumed.ticket();
    if (!resumed.note(live_ticket.handle, live_ticket.identity, &resumed_noted)) {
        return fail("the new session was not borrowable");
    }
    uintptr_t noted_session = 0;
    uintptr_t noted_scene = 0;
    if (!resumed.read_scene(resumed_noted, [&](uintptr_t session) {
    noted_session = session;
    return kTargetScene;
}, &noted_scene) || noted_session != kDesktop) {
        return fail("the new session's flush did not read the new instance");
    }
    fresh.bind(6, kTargetScene, kBindTarget, resumed_noted);
    FrameLatencyBinding fresh_binding;
    if (!fresh.load(&fresh_binding) || fresh_binding.mode != kBindTarget) {
        return fail("the new session did not bind its target");
    }
    const uint32_t fresh_old = frame_latency_carry_binding(fresh_binding, true, kOldScene);
    if (fresh.commit_first_frame(fresh_binding, fresh_old, 4000) || fresh.collect_ms() != -1.0) {
        return fail("the new session closed switch_ms on the old scene");
    }
    const uint32_t fresh_target = frame_latency_carry_binding(fresh_binding, true, kTargetScene);
    if (!fresh.commit_first_frame(fresh_binding, fresh_target, 7000) || fresh.collect_ms() != 6.0) {
        return fail("the new session did not record its target first frame");
    }
    FrameLatencyEndpoint paused_request;
    paused_request.begin_request(7, 1000);
    if (resumed.note(paused.handle, paused.identity, &resumed_noted)) {
        paused_request.bind(7, kTargetScene, kBindTarget, resumed_noted);
    }
    FrameLatencyBinding paused_binding;
    if (!paused_request.load(&paused_binding) || paused_binding.mode != kBindNone) {
        return fail("the paused request was bound to the new session");
    }

    // A successful read is one publication. Fields from two publications
    // are not a record the reader can accept.
    FrameLatencyEndpoint shared;
    std::atomic<int> faults{0};
    std::atomic<bool> stop{false};
    std::thread reader([&]() {
        while (!stop.load(std::memory_order_relaxed)) {
            FrameLatencyBinding binding;
            if (!shared.load(&binding)) {
                continue;
            }
            const bool slot = binding.slot == static_cast<uint8_t>(binding.request_id & 1u);
            const bool none = binding.mode == kBindNone && binding.scene == 0 &&
                              binding.published == 0 && binding.session_epoch == 0 &&
                              (binding.request_id == 0 || binding.request_id == binding.generation);
            const bool target_row = binding.mode == kBindTarget && binding.scene == binding.generation &&
                                    binding.request_id == binding.generation && binding.published == 0 &&
                                    binding.session_epoch == 0;
            if (!slot || (!none && !target_row)) {
                faults.fetch_add(1, std::memory_order_relaxed);
            }
        }
    });
    for (uint32_t generation = 1; generation <= 20000; ++generation) {
        shared.begin_request(generation, generation);
        shared.bind(generation, generation, kBindTarget);
    }
    stop.store(true, std::memory_order_relaxed);
    reader.join();
    if (faults.load(std::memory_order_relaxed) != 0) {
        return fail("a flush paired fields from two bindings");
    }
    // The poll has already passed now < window_end. The first frame is then
    // committed after that deadline, and only afterwards does the poll read
    // the probe. The read still has to miss.
    constexpr int64_t kWindowEnd = 1000000;
    const int64_t poll_now = kWindowEnd - 1000;
    if (!(poll_now < kWindowEnd)) {
        return fail("the poll time check did not pass");
    }
    brookesia::perf_eval::FrameLatencyEndpoint late;
    late.begin_request(4, 0);
    brookesia::perf_eval::FrameLatencyBinding late_binding;
    if (!late.load(&late_binding)) {
        return fail("the late request had no binding");
    }
    if (!late.commit_first_frame(late_binding, 4, kWindowEnd + 1)) {
        return fail("the late first frame was not committed");
    }
    if (late.collect_ms_before(kWindowEnd) >= 0.0) {
        return fail("a frame past the deadline was recorded as a success");
    }
    if (late.collect_ms() >= 0.0) {
        return fail("the overdue frame stayed collectable");
    }
    brookesia::perf_eval::FrameLatencyEndpoint held;
    held.begin_request(4, 0);
    brookesia::perf_eval::FrameLatencyBinding held_binding;
    if (!held.load(&held_binding)) {
        return fail("the in-window request had no binding");
    }
    if (!held.commit_first_frame(held_binding, 4, kWindowEnd - 1)) {
        return fail("the in-window first frame was not committed");
    }
    if (held.collect_ms_before(kWindowEnd) < 0.0) {
        return fail("a frame inside the window was recorded as a miss");
    }
    return 0;
}
