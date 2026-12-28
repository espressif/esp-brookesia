/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#include "cards.h"

#include <cstring>

#include "card_base.h"
#include "card_types.h"

bool panel_lvgl_ui_enabled()
{
#ifdef PANEL_LVGL_UI
    return true;
#else
    return false;
#endif
}

bool card_instance_online(void *instance)
{
#ifdef PANEL_LVGL_UI
    auto *lv_inst = static_cast<lv_card_inst_t *>(instance);
    if (lv_inst) {
        return lv_inst->online;
    }
#endif
    auto *inst = static_cast<card_instance_t *>(instance);
    return inst ? inst->online : false;
}

const panel_card_ops_t *panel_builtin_ops(const char *type)
{
    if (!type) {
        return nullptr;
    }
#ifdef PANEL_LVGL_UI
    if (std::strcmp(type, "light") == 0) {
        return &kLightLvgl;
    }
    if (std::strcmp(type, "climate") == 0) {
        return &kClimateLvgl;
    }
    if (std::strcmp(type, "sensor") == 0) {
        return &kSensorLvgl;
    }
    if (std::strcmp(type, "scene") == 0) {
        return &kSceneLvgl;
    }
    if (std::strcmp(type, "cover") == 0) {
        return &kCoverLvgl;
    }
    if (std::strcmp(type, "fan") == 0) {
        return &kFanLvgl;
    }
    if (std::strcmp(type, "media") == 0) {
        return &kMediaLvgl;
    }
    if (std::strcmp(type, "security") == 0) {
        return &kSecurityLvgl;
    }
    if (std::strcmp(type, "metric") == 0) {
        return &kMetricLvgl;
    }
    if (std::strcmp(type, "toggle") == 0) {
        return &kToggleLvgl;
    }
    if (std::strcmp(type, "bars") == 0) {
        return &kBarsLvgl;
    }
    if (std::strcmp(type, "battery") == 0) {
        return &kBatteryLvgl;
    }
    if (std::strcmp(type, "person") == 0) {
        return &kPersonLvgl;
    }
#else
    (void)kStub;
#endif
    return &kStub;
}

panel_card_detail_t panel_build_detail(const panel_entity_state_t *state)
{
    panel_card_detail_t detail;
    if (!state) {
        return detail;
    }
    detail.rgb[0] = state->rgb[0];
    detail.rgb[1] = state->rgb[1];
    detail.rgb[2] = state->rgb[2];
    detail.level = state->primary_value;
    detail.mode = state->mode ? state->mode : "off";
    detail.setpoint = state->primary_value;
    detail.fan = state->secondary_value > 0 ? state->secondary_value : 1;
    detail.swing = state->swing;
    detail.arm_code = state->arm_code ? state->arm_code : "";
    detail.unit = state->unit ? state->unit : "";
    detail.color_temp = state->color_temp;
    return detail;
}
