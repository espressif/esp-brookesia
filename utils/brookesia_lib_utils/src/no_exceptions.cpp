/*
 * SPDX-FileCopyrightText: 2025-2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

/* boost::throw_exception() user-defined fallback for -fno-exceptions TUs.
 *
 * Boost headers instantiated in translation units compiled without
 * exceptions (e.g. brookesia_gui_interface / brookesia_gui_lvgl on ESP-IDF,
 * see their cmake/esp_platform.cmake) call this user-defined overload
 * instead of a real throw. Boost requires the application to provide it;
 * aborting is the documented fallback semantics. Translation units built
 * with exceptions inline a real throw and do not reference this symbol.
 * The definitions are weak so an exception-enabled build that provides a
 * strong definition (e.g. Boost.Exception) takes precedence. */

#if !defined(__EMSCRIPTEN__) && (defined(__GNUC__) || defined(__clang__))

#include <cstdlib>
#include <exception>

#include "boost/throw_exception.hpp"

namespace boost {

[[gnu::weak]] BOOST_NORETURN void throw_exception(std::exception const &)
{
    std::abort();
}

[[gnu::weak]] BOOST_NORETURN void throw_exception(std::exception const &, boost::source_location const &)
{
    std::abort();
}

} // namespace boost

#endif // !defined(__EMSCRIPTEN__) && (defined(__GNUC__) || defined(__clang__))
