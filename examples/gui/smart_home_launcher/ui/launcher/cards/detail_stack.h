/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include "card_registry.h"

typedef struct _lv_event_t lv_event_t;

/* Detail pages form an explicit stack (fixed capacity, no STL). */
constexpr int kDetailStackMax = 4;

struct detail_stack_t {
    lv_obj_t *pages[kDetailStackMax] = {};
    int depth = 0;
};

bool detail_push(detail_stack_t &stack, lv_obj_t *page);
lv_obj_t *detail_pop(detail_stack_t &stack);
bool detail_stack_full(const detail_stack_t &stack);

/* LV_EVENT_CLICKED handler: pops and deletes the top page. */
void detail_close(lv_event_t *e);
