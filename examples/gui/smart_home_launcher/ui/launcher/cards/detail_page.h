/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include <cstdint>

#include "card_registry.h"

typedef struct _lv_event_t lv_event_t;

struct lv_card_inst_t;

void detail_open(lv_card_inst_t *inst);
void detail_refresh_for(const lv_card_inst_t *inst);
lv_obj_t *detail_button(lv_obj_t *parent, const char *text, uint32_t bg, int w, int h);
lv_obj_t *detail_icon_button(lv_obj_t *parent, const char *symbol, uint32_t bg, int w, int h);
lv_obj_t *detail_back_button(lv_obj_t *parent, int w, int h);
void detail_step(lv_event_t *e);
void detail_slider(lv_event_t *e);
void detail_toggle(lv_event_t *e);
