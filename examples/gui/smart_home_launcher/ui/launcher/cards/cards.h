/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "card_registry.h"
#include "panel_entity_source.h"

struct panel_card_detail_t {
    uint8_t rgb[3] = {0, 0, 0};
    int32_t level = 0;
    const char *mode = nullptr;
    int32_t setpoint = 0;
    int32_t fan = 0;
    bool swing = false;
    const char *arm_code = nullptr;
    const char *unit = nullptr;
    int32_t color_temp = 0;
};

const panel_card_ops_t *panel_builtin_ops(const char *type);
void register_generated_builtin_cards(void);
bool card_instance_online(void *instance);
bool panel_lvgl_ui_enabled();
void panel_open_entity_detail(const char *entity_id);
void panel_open_entity_config(const char *entity_id);
panel_card_detail_t panel_build_detail(const panel_entity_state_t *state);
