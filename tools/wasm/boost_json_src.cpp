/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Single translation unit that materializes Boost.JSON in header-only mode
 * for the WASM build (the host build links the precompiled library instead).
 */
#include <boost/json/src.hpp>
