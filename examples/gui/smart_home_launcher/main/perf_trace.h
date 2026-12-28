/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Optional device-side perf sampling. Off by default: enable with
 * -DPANEL_PERF_TRACE=ON at configure time. When enabled, every 5 s one
 * forced full refresh is timed and a PERF line is logged with frame cost
 * and heap headroom.
 */
#pragma once

#ifndef PANEL_PERF_TRACE
#define PANEL_PERF_TRACE 0
#endif

#if PANEL_PERF_TRACE
/* Must be called from LVGL context (it creates an lv_timer). */
void perf_trace_start();
#else
inline void perf_trace_start() {}
#endif
