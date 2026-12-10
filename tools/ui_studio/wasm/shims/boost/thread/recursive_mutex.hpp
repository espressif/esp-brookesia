/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Emscripten single-thread shim for boost/thread/recursive_mutex.hpp
 */
#pragma once

#include <mutex>

namespace boost {

using std::recursive_mutex;
using std::recursive_timed_mutex;

} // namespace boost
