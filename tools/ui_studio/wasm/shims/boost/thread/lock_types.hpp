/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Emscripten single-thread shim for boost/thread/lock_types.hpp
 */
#pragma once

#include <mutex>
#include <shared_mutex>

namespace boost {

using std::adopt_lock;
using std::adopt_lock_t;
using std::defer_lock;
using std::defer_lock_t;
using std::lock_guard;
using std::shared_lock;
using std::try_to_lock;
using std::try_to_lock_t;
using std::unique_lock;

} // namespace boost
