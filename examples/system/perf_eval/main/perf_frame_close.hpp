/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// One accepted frame records the time it completed. A sampler that wakes
// after the window deadline still counts only completions inside that
// window; a later completion stays in the following window. The ring holds
// one sample second at the declared refresh period, plus the frames that
// can land while the sampler is late.
//
// The completion time is inserted in the same critical section that reads
// the clock. Closing a window never waits: if the writer still holds the
// lock, or the ring no longer holds every completion from the window start,
// the window is unconfirmed and the caller drops the FPS sample. The next
// window's pushes are not held behind that decision.
#pragma once

#include <cstdint>
#include <mutex>

namespace brookesia::perf_eval {

class FrameClose {
public:
    static constexpr uint32_t kCap = 128;

    struct Window {
        bool confirmed;
        uint64_t frames;
    };

    // The clock and the ring insert are one critical section. The clock must
    // not call back into this object. Work that takes another lock happens
    // after this returns, so a closer cannot block on it.
    template <typename Clock>
    int64_t begin(Clock clock)
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (pending_) {
            write_locked(pending_done_);
            pending_ = false;
        }
        const int64_t done = clock();
        write_locked(done);
        return done;
    }

    // Test seam: the stamp is known but not yet in the ring. publish()
    // inserts it. confirm() does not wait for that insert.
    void claim(int64_t done_us)
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (pending_) {
            write_locked(pending_done_);
        }
        pending_done_ = done_us;
        pending_ = true;
    }

    void publish()
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (!pending_) {
            return;
        }
        write_locked(pending_done_);
        pending_ = false;
    }

    // No in-flight gap. Used by callers that publish the stamp immediately.
    void note(int64_t done_us)
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (pending_) {
            write_locked(pending_done_);
            pending_ = false;
        }
        write_locked(done_us);
    }

    // Completions in [start_us, end_us). Never waits. confirmed is false when
    // the writer holds the lock, a completion inside the window is claimed
    // but not inserted, or the ring has overwritten part of the window.
    // frames is then unused.
    Window confirm(int64_t start_us, int64_t end_us) const
    {
        std::unique_lock<std::mutex> lock(mu_, std::try_to_lock);
        if (!lock.owns_lock()) {
            return Window {false, 0};
        }
        if (pending_ && pending_done_ >= start_us && pending_done_ < end_us) {
            return Window {false, 0};
        }
        // The newest overwritten stamp is the latest completion the ring has
        // lost. Equal to the window start still belongs to this window, so a
        // comparison against the oldest retained stamp would under-count.
        if (have_dropped_ && dropped_us_ >= start_us) {
            return Window {false, 0};
        }
        return Window {true, count_locked(start_us, end_us)};
    }

private:
    void write_locked(int64_t done_us)
    {
        if (seq_ >= kCap) {
            dropped_us_ = done_[seq_ % kCap];
            have_dropped_ = true;
        }
        done_[seq_ % kCap] = done_us;
        ++seq_;
    }

    uint64_t count_locked(int64_t start_us, int64_t end_us) const
    {
        const uint32_t n = seq_ < kCap ? seq_ : kCap;
        const uint32_t begin = seq_ < kCap ? 0 : seq_ - kCap;
        uint64_t closed = 0;
        for (uint32_t i = 0; i < n; ++i) {
            const int64_t done = done_[(begin + i) % kCap];
            if (done >= start_us && done < end_us) {
                ++closed;
            }
        }
        return closed;
    }

    mutable std::mutex mu_;
    int64_t done_[kCap] {};
    int64_t pending_done_ = 0;
    int64_t dropped_us_ = 0;
    uint32_t seq_ = 0;
    bool pending_ = false;
    bool have_dropped_ = false;
};

} // namespace brookesia::perf_eval
