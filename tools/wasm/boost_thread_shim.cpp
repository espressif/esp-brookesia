/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Single-threaded WASM shims for the Boost.Thread pieces that normally live
 * in the precompiled library. The wasm runtime only needs the error category
 * for boost::future; everything else is covered by header-only macros.
 * Values follow boost::future_errc (broken_promise=1 ... no_state=4).
 */
#include <string>
#include <system_error>

#include "boost/thread/futures/future_error_code.hpp"

namespace boost {

namespace {

class wasm_future_category_impl : public system::error_category
{
public:
    const char *name() const noexcept override
    {
        return "future";
    }

    std::string message(int value) const override
    {
        switch (value) {
        case 1:
            return "broken promise";
        case 2:
            return "future already retrieved";
        case 3:
            return "promise already satisfied";
        case 4:
            return "no state";
        default:
            return "unknown future error";
        }
    }
};

} // namespace

const system::error_category &future_category() BOOST_NOEXCEPT
{
    static const wasm_future_category_impl instance;
    return instance;
}

} // namespace boost
