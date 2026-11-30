/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// One LCD completion is one critical section. attempted, accepted and
// rejected move together, and a sampler copies that same tuple under the
// same mutex. Separate atomics do not provide this: on a weak memory model
// a reader can load the same old even sequence twice while a relaxed load
// in between already observes the new attempted and the previous accepted.
// The section is a handful of integer updates after the panel call has
// returned, so it does not sit inside the timed span.
#pragma once

#include <cstdint>
#include <mutex>

namespace brookesia::perf_eval {

struct NopFlushGate {
    static void mid_success() {}
};

struct PerfFlushTotals {
    uint64_t attempted;
    uint64_t accepted;
    uint64_t rejected;
    uint64_t frames;
    uint64_t px;
    uint32_t us;
};

// Gate::mid_success runs after attempted has moved and before accepted does,
// still inside the critical section. The host test starts a sampler there;
// the firmware gate is empty. A sampler blocked on this mutex cannot publish
// the gap.
template <typename Gate = NopFlushGate>
class PerfFlushAccount {
public:
    void complete(bool accepted_draw, uint32_t px, uint32_t span_us)
    {
        std::lock_guard<std::mutex> lock(mu_);
        ++attempted_;
        if (accepted_draw) {
            Gate::mid_success();
            ++accepted_;
            ++frames_;
            px_ += px;
            us_ += span_us;
        } else {
            ++rejected_;
            us_ += span_us;
        }
    }

    void reset_frames()
    {
        std::lock_guard<std::mutex> lock(mu_);
        frames_ = 0;
    }

    PerfFlushTotals load() const
    {
        std::lock_guard<std::mutex> lock(mu_);
        return PerfFlushTotals{attempted_, accepted_, rejected_, frames_, px_, us_};
    }

private:
    mutable std::mutex mu_;
    uint64_t attempted_ = 0;
    uint64_t accepted_ = 0;
    uint64_t rejected_ = 0;
    uint64_t frames_ = 0;
    uint64_t px_ = 0;
    uint32_t us_ = 0;
};

} // namespace brookesia::perf_eval
