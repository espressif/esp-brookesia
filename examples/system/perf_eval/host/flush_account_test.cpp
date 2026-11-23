/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// A successful LCD return that straddles a sample must not be visible as a
// rejection. The reader is started inside the critical section, after
// attempted has moved and before accepted has, and it must not return until
// that section closes. Seeing an odd sequence first is not the case under
// test: the torn snapshot was the one where both sequence loads still showed
// the old even value.
#include "perf_flush_account.hpp"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <thread>

namespace {

using brookesia::perf_eval::PerfFlushAccount;
using brookesia::perf_eval::PerfFlushTotals;

PerfFlushTotals g_during {};
std::atomic<int> g_entered {0};
std::atomic<int> g_done {0};
std::thread g_reader;
bool g_torn = false;
bool g_armed = false;

struct HoldGate {
    static void mid_success()
    {
        if (g_armed) {
            return;
        }
        g_armed = true;
        g_reader = std::thread([] {
            g_entered.store(1, std::memory_order_release);
            g_during = g_account->load();
            g_done.store(1, std::memory_order_release);
        });
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
        while (g_entered.load(std::memory_order_acquire) == 0) {
            if (std::chrono::steady_clock::now() > deadline) {
                g_torn = true;
                return;
            }
            std::this_thread::yield();
        }
        const auto blocked = std::chrono::steady_clock::now() + std::chrono::milliseconds(30);
        while (std::chrono::steady_clock::now() < blocked) {
            if (g_done.load(std::memory_order_acquire) != 0) {
                g_torn = true;
                return;
            }
            std::this_thread::yield();
        }
    }

    static PerfFlushAccount<HoldGate> *g_account;
};

PerfFlushAccount<HoldGate> *HoldGate::g_account = nullptr;

int fail(const char *what)
{
    if (g_reader.joinable()) {
        g_reader.join();
    }
    std::fprintf(stderr, "flush_account_test: %s\n", what);
    return 1;
}

bool balanced(const PerfFlushTotals &sample)
{
    return sample.attempted == sample.accepted + sample.rejected;
}

} // namespace

int main()
{
    PerfFlushAccount<HoldGate> account;
    HoldGate::g_account = &account;
    const PerfFlushTotals before = account.load();
    if (before.attempted != 0 || before.rejected != 0 || !balanced(before)) {
        return fail("account did not start at zero");
    }
    account.complete(true, 128, 10);
    if (g_reader.joinable()) {
        g_reader.join();
    }
    if (g_torn || g_done.load(std::memory_order_acquire) == 0) {
        return fail("the sampler observed the open success or never ran");
    }
    if (!balanced(g_during) || g_during.rejected != 0 || g_during.attempted != 1) {
        return fail("the success that straddled the sample was not one accept");
    }
    if ((g_during.rejected - before.rejected) != 0) {
        return fail("the window that overlapped the success reported a rejection");
    }
    account.complete(true, 64, 5);
    const PerfFlushTotals next = account.load();
    if (!balanced(next) || (next.rejected - g_during.rejected) != 0) {
        return fail("the following window of an all-success capture reported a rejection");
    }
    account.complete(false, 0, 3);
    const PerfFlushTotals rejected = account.load();
    if (!balanced(rejected) || rejected.rejected != next.rejected + 1) {
        return fail("a failed return was not one rejection on that completion");
    }
    return 0;
}
