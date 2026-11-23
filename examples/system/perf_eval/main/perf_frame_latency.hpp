/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>

// Shared latency endpoint for the bake-off's common suite (values fixed by the bake-off scenario contract
// note A): every latency metric on both backends measures from the request to
// the first pixel-bearing flush that completes afterwards. On the LVGL build
// the endpoint is the FrameProbe's FLUSH_FINISH handler in
// perf_frame_probe.cpp; on the GSP build it is the --wrap
// esp_lcd_panel_draw_bitmap shim in perf_frame_wrap_gsp.cpp. Exactly one of
// the two translation units is linked per build, so both provide this API.
//
// Instrumentation rule (v1.8 section 3.1): the callers run on the carrier
// task, the endpoints run on the backend's render path. No locks and no
// allocation. The binding is one record: a reader copies it or skips the
// sample, and it does not spin.
namespace brookesia::perf_eval {

// Records the request timestamp and clears the pending endpoint.
// Generation 0 accepts any later px>0 flush. Callers other than mixed_load
// use this form.
void frame_latency_arm();

// Records the request time and publishes one binding that carries the new
// generation and no target. mixed_load calls this on the carrier when it
// issues the request, so the latency includes the wait for the switch task.
// Generation 0 is reserved for frame_latency_arm().
void frame_latency_begin_request(uint32_t generation);

// Called on the task that submits the scene switch, immediately before that
// submit. `scene` is the target scene. A flush carries `generation` only
// when the scene it is drawing is this target. Ignored when `generation` is
// no longer the armed request.
void frame_latency_bind_target(uint32_t generation, uintptr_t scene);

// LVGL form of the same bind. Settings pages are children of one root
// screen, so the root address does not change. The submitting task captures
// the mounted page (the foreground child that is not hidden) immediately
// before the flow. A later flush carries `generation` only when the mounted
// page is a different object. Ignored when `generation` is no longer the
// armed request.
void frame_latency_bind_source(uint32_t generation, uintptr_t scene);

// Publishes `generation` for every later flush. Synchronous callers that do
// not name a scene use this. mixed_load does not.
void frame_latency_arm_generation(uint32_t generation);

// True when a flush that sampled `seen` at submission belongs to `want`.
// Generation 0 is the unscoped arm and matches any sampled value.
inline bool frame_latency_generation_matches(uint32_t want, uint32_t seen)
{
    return want == 0 || seen == want;
}

// The page a flush is drawing. LVGL's mount path hides the old page and
// moves the target page to the foreground of the same root, so the last
// child that is not hidden is the page on screen. The root itself is not a
// page and must not be passed here.
template <typename ChildAt, typename IsHidden>
inline uintptr_t frame_latency_mounted_page(int32_t count, ChildAt child_at, IsHidden is_hidden)
{
    uintptr_t mounted = 0;
    for (int32_t index = 0; index < count; ++index) {
        if (!is_hidden(index)) {
            mounted = static_cast<uintptr_t>(child_at(index));
        }
    }
    return mounted;
}

// Generation carried into the LCD accept callback by a flush that started
// while drawing `drawn_scene`. The target bind matches that scene. The
// source bind matches the first different mounted page. Anything else keeps
// the previously published generation, so an old page flushed after the
// request but before the switch does not end the measurement. The scene and
// the generation arguments must come from one binding record.
inline uint32_t frame_latency_carry(bool target_bound, uintptr_t target_scene,
                                    bool source_bound, uintptr_t source_scene,
                                    bool drawn_valid, uintptr_t drawn_scene,
                                    uint32_t want, uint32_t published)
{
    if (target_bound && drawn_valid && drawn_scene == target_scene) {
        return want;
    }
    if (!target_bound && source_bound && drawn_valid && drawn_scene != 0 &&
            drawn_scene != source_scene) {
        return want;
    }
    return published;
}

// One published binding. mode is kBindNone, kBindTarget, or kBindSource.
// A flush copies the whole record, including the request slot. It cannot
// keep the previous target and pair it with the next request.
constexpr uint8_t kBindNone = 0;
constexpr uint8_t kBindTarget = 1;
constexpr uint8_t kBindSource = 2;

struct FrameLatencyBinding {
    uint32_t generation = 0;
    uint32_t published = 0;
    uintptr_t scene = 0;
    uint8_t mode = kBindNone;
    uint32_t request_id = 0;
    uint8_t slot = 0;
    // Epoch of the bench session this request may attribute. A flush copies
    // it with the rest of the record. After that session is retired the live
    // epoch no longer matches, so the flush does not read the old object.
    uint32_t session_epoch = 0;
};

inline uint32_t frame_latency_carry_binding(const FrameLatencyBinding &binding,
        bool drawn_valid, uintptr_t drawn)
{
    return frame_latency_carry(binding.mode == kBindTarget, binding.scene,
                               binding.mode == kBindSource, binding.scene,
                               drawn_valid, drawn,
                               binding.generation, binding.published);
}

// One request owns one slot. The completion CASes that slot's delta from
// empty to the measured value. The next request publishes a different slot
// and does not clear the slot an in-flight completion already sampled, so
// the old completion cannot occupy the new first-frame result.
//
// The binding fields are seq_cst. A relaxed payload can become visible
// before the release that marks a publication open, and a relaxed load can
// sink below the acquire that checks the publication is still closed.
// seq_cst keeps the sequence counter and the fields in one total order, so
// a copy that sees the same even sequence on both sides is one publication.
class FrameLatencyEndpoint {
public:
    // Test seam. The firmware leaves this null. A host test sets it to
    // publish the next request after the owner check and before the CAS.
    void (*pause_after_owner_check)() = nullptr;
    // Test seam. The firmware leaves this null. A host test sets it to call
    // collect_ms() after the stamp CAS and before the undo, while the slot
    // briefly holds a stale delta under a different owner.
    void (*pause_after_cas)() = nullptr;

    void begin_request(uint32_t generation, int64_t request_us)
    {
        FrameLatencyBinding current = writer_load();
        uint32_t id = next_request_id_ + 1u;
        if (id == 0u || id == kBusy) {
            id = 1u;
        }
        next_request_id_ = id;
        Slot &slot = slots_[id & 1u];
        // Retire the slot before publishing it. An older completion that
        // still holds this index fails its owner check, and its stale result
        // is not consumable: writer_id is cleared with the stamp.
        slot.owner.store(kBusy, std::memory_order_seq_cst);
        slot.stamp.store(0, std::memory_order_seq_cst);
        slot.writer_id.store(0, std::memory_order_seq_cst);
        slot.writer_seq.store(slot.writer_seq.load(std::memory_order_seq_cst) + 2u,
                              std::memory_order_seq_cst);
        slot.request_lo.store(static_cast<uint32_t>(request_us), std::memory_order_seq_cst);
        slot.request_hi.store(static_cast<uint32_t>(static_cast<uint64_t>(request_us) >> 32),
                              std::memory_order_seq_cst);
        slot.owner.store(id, std::memory_order_seq_cst);
        FrameLatencyBinding next = current;
        next.generation = generation;
        next.published = current.published;
        next.mode = kBindNone;
        next.scene = 0;
        next.request_id = id;
        next.slot = static_cast<uint8_t>(id & 1u);
        publish(next);
        armed_.store(true, std::memory_order_seq_cst);
    }

    void bind(uint32_t generation, uintptr_t scene, uint8_t mode, uint32_t session_epoch = 0)
    {
        FrameLatencyBinding next = writer_load();
        if (next.generation != generation || next.request_id == 0u) {
            return;
        }
        next.scene = scene;
        next.mode = mode;
        next.session_epoch = session_epoch;
        publish(next);
    }

    void arm_generation(uint32_t generation, int64_t request_us)
    {
        begin_request(generation, request_us);
        FrameLatencyBinding next = writer_load();
        next.published = generation;
        next.mode = kBindNone;
        next.scene = 0;
        publish(next);
    }

    bool load(FrameLatencyBinding *out) const
    {
        for (int attempt = 0; attempt < 2; ++attempt) {
            const uint32_t start = seq_.load(std::memory_order_seq_cst);
            if ((start & 1u) != 0u) {
                continue;
            }
            FrameLatencyBinding binding;
            binding.generation = generation_.load(std::memory_order_seq_cst);
            binding.published = published_.load(std::memory_order_seq_cst);
            binding.scene = scene_.load(std::memory_order_seq_cst);
            binding.mode = mode_.load(std::memory_order_seq_cst);
            binding.request_id = request_id_.load(std::memory_order_seq_cst);
            binding.slot = slot_.load(std::memory_order_seq_cst);
            binding.session_epoch = session_epoch_.load(std::memory_order_seq_cst);
            const uint32_t end = seq_.load(std::memory_order_seq_cst);
            if (start == end) {
                *out = binding;
                return true;
            }
        }
        return false;
    }

    // Writes the first-frame delta into the slot this flush copied. The
    // stamp is published under a per-slot seqlock that also names the
    // request that wrote it. A later request that reuses this slot cannot
    // collect a stale delta: its collect_ms only accepts a stamp whose
    // writer is itself.
    bool commit_first_frame(const FrameLatencyBinding &sampled, uint32_t seen, int64_t done_us)
    {
        if (!armed_.load(std::memory_order_seq_cst)) {
            return false;
        }
        if (!frame_latency_generation_matches(sampled.generation, seen) || sampled.request_id == 0u) {
            return false;
        }
        Slot &slot = slots_[sampled.slot & 1u];
        if (slot.owner.load(std::memory_order_seq_cst) != sampled.request_id) {
            return false;
        }
        const uint32_t lo = slot.request_lo.load(std::memory_order_seq_cst);
        const uint32_t hi = slot.request_hi.load(std::memory_order_seq_cst);
        const int64_t request_us = (static_cast<int64_t>(hi) << 32) | lo;
        if (pause_after_owner_check != nullptr) {
            pause_after_owner_check();
        }
        if (done_us < request_us) {
            return false;
        }
        const int64_t delta = done_us - request_us;
        if (delta >= static_cast<int64_t>(UINT32_MAX)) {
            return false;
        }
        const uint32_t packed = static_cast<uint32_t>(delta) + 1u;
        uint32_t expected = 0;
        if (!slot.stamp.compare_exchange_strong(
                    expected, packed, std::memory_order_seq_cst)) {
            return false;
        }
        // Tag the stamp with the request that wrote it. A reused slot whose
        // owner changed between the CAS and this store is undone below.
        const uint32_t seq0 = slot.writer_seq.load(std::memory_order_seq_cst);
        slot.writer_seq.store(seq0 + 1u, std::memory_order_seq_cst);
        slot.writer_id.store(sampled.request_id, std::memory_order_seq_cst);
        slot.writer_seq.store(seq0 + 2u, std::memory_order_seq_cst);
        if (pause_after_cas != nullptr) {
            pause_after_cas();
        }
        if (slot.owner.load(std::memory_order_seq_cst) != sampled.request_id) {
            undo_stamp(slot, packed);
            return false;
        }
        return true;
    }

    uint32_t stamp_of(const FrameLatencyBinding &binding) const
    {
        const Slot &slot = slots_[binding.slot & 1u];
        const uint32_t seq1 = slot.writer_seq.load(std::memory_order_seq_cst);
        if ((seq1 & 1u) != 0u) {
            return 0u;
        }
        const uint32_t writer = slot.writer_id.load(std::memory_order_seq_cst);
        const uint32_t stamp = slot.stamp.load(std::memory_order_seq_cst);
        const uint32_t seq2 = slot.writer_seq.load(std::memory_order_seq_cst);
        if (seq1 != seq2 || writer != binding.request_id) {
            return 0u;
        }
        return stamp;
    }

    double collect_ms()
    {
        uint32_t packed = 0;
        int64_t request_us = 0;
        if (!read_first_frame(&packed, &request_us)) {
            return -1.0;
        }
        armed_.store(false, std::memory_order_seq_cst);
        return static_cast<double>(packed - 1u) / 1000.0;
    }

    // The probe's completion time is request_us plus the stamped delta.
    // A completion at or after deadline_us is a miss for that window: the
    // stamp is consumed so a later sample cannot record it as a success.
    double collect_ms_before(int64_t deadline_us)
    {
        uint32_t packed = 0;
        int64_t request_us = 0;
        if (!read_first_frame(&packed, &request_us)) {
            return -1.0;
        }
        const int64_t done_us = request_us + static_cast<int64_t>(packed - 1u);
        armed_.store(false, std::memory_order_seq_cst);
        if (done_us >= deadline_us) {
            return -1.0;
        }
        return static_cast<double>(packed - 1u) / 1000.0;
    }

    void cancel()
    {
        armed_.store(false, std::memory_order_seq_cst);
    }

private:
    static constexpr uint32_t kBusy = 0xffffffffu;

    struct Slot {
        std::atomic<uint32_t> owner{0};
        std::atomic<uint32_t> stamp{0};
        std::atomic<uint32_t> writer_id{0};
        std::atomic<uint32_t> writer_seq{0};
        std::atomic<uint32_t> request_lo{0};
        std::atomic<uint32_t> request_hi{0};
    };

    // Only a stamp this request wrote is this request's first frame. A
    // stale delta left by an older completion that reused this slot has
    // a different writer and is ignored, so the measurement keeps
    // waiting for the real first frame. Does not disarm.
    bool read_first_frame(uint32_t *packed_out, int64_t *request_us_out) const
    {
        if (!armed_.load(std::memory_order_seq_cst)) {
            return false;
        }
        FrameLatencyBinding live;
        if (!load(&live) || live.request_id == 0u) {
            return false;
        }
        const Slot &slot = slots_[live.slot & 1u];
        if (slot.owner.load(std::memory_order_seq_cst) != live.request_id) {
            return false;
        }
        const uint32_t seq1 = slot.writer_seq.load(std::memory_order_seq_cst);
        if ((seq1 & 1u) != 0u) {
            return false;
        }
        const uint32_t writer = slot.writer_id.load(std::memory_order_seq_cst);
        const uint32_t packed = slot.stamp.load(std::memory_order_seq_cst);
        const uint32_t lo = slot.request_lo.load(std::memory_order_seq_cst);
        const uint32_t hi = slot.request_hi.load(std::memory_order_seq_cst);
        const uint32_t seq2 = slot.writer_seq.load(std::memory_order_seq_cst);
        if (seq1 != seq2 || writer != live.request_id || packed == 0u ||
                slot.owner.load(std::memory_order_seq_cst) != live.request_id) {
            return false;
        }
        *packed_out = packed;
        *request_us_out = (static_cast<int64_t>(hi) << 32) | static_cast<int64_t>(lo);
        return true;
    }

    void undo_stamp(Slot &slot, uint32_t packed)
    {
        const uint32_t seq0 = slot.writer_seq.load(std::memory_order_seq_cst);
        slot.writer_seq.store(seq0 + 1u, std::memory_order_seq_cst);
        slot.writer_id.store(0u, std::memory_order_seq_cst);
        uint32_t mine = packed;
        slot.stamp.compare_exchange_strong(mine, 0u, std::memory_order_seq_cst);
        slot.writer_seq.store(seq0 + 2u, std::memory_order_seq_cst);
    }

    FrameLatencyBinding writer_load() const
    {
        FrameLatencyBinding binding;
        binding.generation = generation_.load(std::memory_order_seq_cst);
        binding.published = published_.load(std::memory_order_seq_cst);
        binding.scene = scene_.load(std::memory_order_seq_cst);
        binding.mode = mode_.load(std::memory_order_seq_cst);
        binding.request_id = request_id_.load(std::memory_order_seq_cst);
        binding.slot = slot_.load(std::memory_order_seq_cst);
        binding.session_epoch = session_epoch_.load(std::memory_order_seq_cst);
        return binding;
    }

    void publish(const FrameLatencyBinding &next)
    {
        const uint32_t start = seq_.load(std::memory_order_seq_cst);
        const uint32_t odd = start | 1u;
        seq_.store(odd, std::memory_order_seq_cst);
        generation_.store(next.generation, std::memory_order_seq_cst);
        published_.store(next.published, std::memory_order_seq_cst);
        scene_.store(next.scene, std::memory_order_seq_cst);
        mode_.store(next.mode, std::memory_order_seq_cst);
        request_id_.store(next.request_id, std::memory_order_seq_cst);
        slot_.store(next.slot, std::memory_order_seq_cst);
        session_epoch_.store(next.session_epoch, std::memory_order_seq_cst);
        seq_.store(odd + 1u, std::memory_order_seq_cst);
    }

    Slot slots_[2];
    std::atomic<uint32_t> generation_{0};
    std::atomic<uint32_t> published_{0};
    std::atomic<uintptr_t> scene_{0};
    std::atomic<uint8_t> mode_{kBindNone};
    std::atomic<uint32_t> request_id_{0};
    std::atomic<uint8_t> slot_{0};
    std::atomic<uint32_t> session_epoch_{0};
    std::atomic<uint32_t> seq_{0};
    std::atomic<bool> armed_{false};
    uint32_t next_request_id_ = 0;
};

// Identity of one live session. Zero is never a live instance. The owner
// publishes a new identity when the session starts and clears it before the
// session is freed. A later session, even at the same address, gets a new
// identity, so a handle captured earlier no longer matches.
struct SessionTicket {
    uintptr_t handle = 0;
    uint64_t identity = 0;
};

// Borrow of one bench session for the GSP flush probe. The owner publishes
// and revokes the instance. note() runs on the carrier and publishes the
// pointer only when that same instance is still current. A flush that needs
// scene attribution calls read_scene(); every other flush leaves the session
// untouched. retire() revokes the instance, drops the pointer when it is
// still the published one, and waits until a callback that already sampled
// it has returned. The owner then frees the object.
class SessionBorrow {
public:
    void (*on_wait)() = nullptr;

    // Called by the owner after the session exists and before any carrier
    // observes it. Replaces the previous identity; it does not revive one.
    void publish_instance(uintptr_t session)
    {
        if (session == 0) {
            return;
        }
        const std::lock_guard<std::mutex> lock(gate_);
        uint64_t identity = next_identity_++;
        if (identity == 0u) {
            identity = next_identity_++;
        }
        ticket_handle_ = session;
        ticket_identity_ = identity;
    }

    SessionTicket ticket() const
    {
        const std::lock_guard<std::mutex> lock(gate_);
        return SessionTicket{ticket_handle_, ticket_identity_};
    }

    // Publishes the pointer for LCD scene reads. A ticket copied before
    // retire() or before a newer instance was published is rejected, and the
    // previously published pointer is left unchanged. On success, epoch_out
    // receives the borrow epoch of this instance, copied before the lock is
    // released, so the caller cannot bind a newer instance's epoch.
    bool note(uintptr_t session, uint64_t identity, uint32_t *epoch_out)
    {
        if (session == 0 || identity == 0u || epoch_out == nullptr) {
            return false;
        }
        const std::lock_guard<std::mutex> lock(gate_);
        if (ticket_handle_ != session || ticket_identity_ != identity) {
            return false;
        }
        if ((epoch_.load(std::memory_order_seq_cst) & 1u) != 0u ||
                session_.load(std::memory_order_seq_cst) != session) {
            publish(session);
        }
        *epoch_out = epoch_.load(std::memory_order_seq_cst);
        return true;
    }

    uint32_t epoch() const
    {
        return epoch_.load(std::memory_order_seq_cst);
    }

    // Ends this session's borrow. A different live session is left in place.
    // Returns after every read that observed this session has released it.
    void retire(uintptr_t session)
    {
        if (session == 0) {
            return;
        }
        {
            const std::lock_guard<std::mutex> lock(gate_);
            if (ticket_handle_ == session) {
                ticket_handle_ = 0;
                ticket_identity_ = 0;
            }
            if (session_.load(std::memory_order_seq_cst) == session) {
                publish(0);
            }
        }
        // A newer note may already have replaced this pointer. The callback
        // that sampled it still has to finish before the owner frees it.
        // A flush of the replacement does not keep this wait running.
        while (reading_.load(std::memory_order_seq_cst) == session) {
            if (on_wait != nullptr) {
                on_wait();
            }
        }
    }

    // Reads the scene only when request_epoch is still the live borrow.
    // The callback runs before the matching retire() returns.
    template <typename Read>
    bool read_scene(uint32_t request_epoch, Read read, uintptr_t *scene)
    {
        const uint32_t e1 = epoch_.load(std::memory_order_seq_cst);
        const uintptr_t session = session_.load(std::memory_order_seq_cst);
        const uint32_t e2 = epoch_.load(std::memory_order_seq_cst);
        if (e1 != request_epoch || e1 != e2 || (e1 & 1u) != 0u || session == 0) {
            return false;
        }
        // One render task reads at a time. The pointer is published before
        // the callback so retire() can see it, and cleared before return.
        reading_.store(session, std::memory_order_seq_cst);
        if (epoch_.load(std::memory_order_seq_cst) != e1) {
            reading_.store(0, std::memory_order_seq_cst);
            return false;
        }
        *scene = read(session);
        reading_.store(0, std::memory_order_seq_cst);
        return true;
    }

private:
    void publish(uintptr_t session)
    {
        const uint32_t odd = epoch_.load(std::memory_order_seq_cst) | 1u;
        epoch_.store(odd, std::memory_order_seq_cst);
        session_.store(session, std::memory_order_seq_cst);
        epoch_.store(odd + 1u, std::memory_order_seq_cst);
    }

    mutable std::mutex gate_;
    uintptr_t ticket_handle_ = 0;
    uint64_t ticket_identity_ = 0;
    uint64_t next_identity_ = 1;
    std::atomic<uint32_t> epoch_{0};
    std::atomic<uintptr_t> session_{0};
    std::atomic<uintptr_t> reading_{0};
};

// Returns the elapsed milliseconds from the arm to the first px>0 flush that
// completed after it, or -1.0 while that flush has not happened yet. A
// successful collect disarms; a -1 return keeps the arm live so a polling
// driver can call again until its own timeout.
double frame_latency_collect_ms();

// Like collect_ms, but a completion at or after deadline_us is a miss and
// is not left armed for a later window.
double frame_latency_collect_ms_before(int64_t deadline_us);

// Drops a pending measurement without consuming it.
void frame_latency_cancel();

} // namespace brookesia::perf_eval
