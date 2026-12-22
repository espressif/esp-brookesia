/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel_entity_source.h"

#include <cstdio>
#include <cstring>

namespace {

constexpr const char *kEntities[] = {
    "light.living_main",
    "climate.living_ac",
    "sensor.living_air",
    "scene.welcome_home",
    "cover.living_blind",
    "fan.bedroom",
    "media.speaker",
    "alarm.home",
    "sensor.temperature",
    "sensor.humidity",
    "sensor.energy_today",
    "switch.all_lights",
    "battery.panel",
    "person.thomas",
    "sensor.air_quality",
    "sensor.lux",
};

bool has_prefix(const char *value, const char *prefix)
{
    return value != nullptr && std::strncmp(value, prefix, std::strlen(prefix)) == 0;
}

} // namespace

panel_entity_state_t panel_sim_seed_state(const char *entity_id, uint32_t tick)
{
    panel_entity_state_t state{};
    state.entity_id = entity_id;
    state.online = true;
    if (!entity_id) {
        return state;
    }
    if (std::strcmp(entity_id, "light.living_main") == 0) {
        state.is_on = true;
        state.primary_value = 60 + static_cast<int32_t>(tick % 40);
    } else if (std::strcmp(entity_id, "climate.living_ac") == 0) {
        state.is_on = true;
        state.mode = "cool";
        state.primary_value = 230 + static_cast<int32_t>(tick % 20);
        state.secondary_value = 2;
    } else if (std::strcmp(entity_id, "sensor.temperature") == 0) {
        state.primary_value = 230 + static_cast<int32_t>(tick % 20);
        state.unit = "°";
    } else if (std::strcmp(entity_id, "sensor.humidity") == 0) {
        state.primary_value = 52;
        state.unit = "%";
    } else if (std::strcmp(entity_id, "sensor.energy_today") == 0) {
        state.primary_value = 60 + static_cast<int32_t>(tick % 20);
        state.unit = "kWh";
    } else if (std::strcmp(entity_id, "sensor.living_air") == 0) {
        state.primary_value = 52;
        state.secondary_value = 235;
        state.unit = "%";
    } else if (std::strcmp(entity_id, "sensor.air_quality") == 0) {
        state.primary_value = 12 + static_cast<int32_t>(tick % 5);
        state.secondary_value = 640;
    } else if (std::strcmp(entity_id, "sensor.lux") == 0) {
        state.primary_value = 540 + static_cast<int32_t>(tick % 30);
        state.unit = "lx";
    } else if (std::strcmp(entity_id, "switch.all_lights") == 0) {
        /* Alternate per pump visit: the pump steps tick by the roster size
         * (14), so parity of tick alone would lock this entity forever. */
        state.is_on = (tick / 14) % 2 == 0;
        state.primary_value = state.is_on ? 100 : 0;
    } else if (std::strcmp(entity_id, "battery.panel") == 0) {
        state.primary_value = 66;
    } else if (std::strcmp(entity_id, "person.thomas") == 0) {
        state.is_on = tick % 3 != 0;
    } else if (std::strcmp(entity_id, "cover.living_blind") == 0) {
        state.primary_value = 65;
    } else if (std::strcmp(entity_id, "fan.bedroom") == 0) {
        state.is_on = true;
        state.primary_value = 40;
    } else if (std::strcmp(entity_id, "media.speaker") == 0) {
        state.is_on = true;
        state.primary_value = 30;
    } else if (has_prefix(entity_id, "light")) {
        state.is_on = true;
        state.primary_value = 60;
    } else if (has_prefix(entity_id, "sensor")) {
        state.primary_value = 50;
        state.unit = "%";
    } else {
        state.is_on = true;
    }
    return state;
}

bool panel_entity_source_sim::subscribe(panel_entity_callback_t cb, void *ctx)
{
    if (!cb) {
        return false;
    }
    cb_ = cb;
    ctx_ = ctx;
    return true;
}

void panel_entity_source_sim::publish_action(const panel_ui_action_t *action)
{
    if (!cb_ || !action || !action->entity_id) {
        return;
    }
    const char *verb = action->action ? action->action : "";
    constexpr std::size_t kEntityCount = sizeof(kEntities) / sizeof(kEntities[0]);
    static panel_entity_state_t current[kEntityCount];
    std::size_t index = 0;
    for (; index < entity_count(); ++index) {
        if (std::strcmp(kEntities[index], action->entity_id) == 0) {
            break;
        }
    }
    if (index < entity_count() && current[index].entity_id == nullptr) {
        current[index] = panel_sim_seed_state(kEntities[index], 4);
    }
    panel_entity_state_t state = index < entity_count() ? current[index] : panel_entity_state_t{};
    state.entity_id = action->entity_id;
    state.online = true;
    if (std::strcmp(verb, "toggle") == 0) {
        /* Value-authoritative: callers send the widget's new checked state,
         * so the sim must mirror it instead of flipping its own copy. */
        state.is_on = action->value != 0;
    } else if (std::strcmp(verb, "set_level") == 0 || std::strcmp(verb, "set_value") == 0 ||
               std::strcmp(verb, "set_mode") == 0) {
        state.primary_value = action->value;
    }
    static char owned_modes[sizeof(kEntities) / sizeof(kEntities[0])][32] = {};
    if (index < entity_count()) {
        state.entity_id = kEntities[index];
        if (action->mode) {
            std::snprintf(owned_modes[index], sizeof(owned_modes[index]), "%s", action->mode);
            state.mode = owned_modes[index];
        }
        current[index] = state;
    } else if (action->mode) {
        state.mode = action->mode;
    }
    cb_(state, ctx_);
}

void panel_entity_source_sim::deinit()
{
    cb_ = nullptr;
    ctx_ = nullptr;
}

std::size_t panel_entity_source_sim::entity_count() const
{
    return sizeof(kEntities) / sizeof(kEntities[0]);
}

const char *panel_entity_source_sim::entity_id(std::size_t index) const
{
    return index < entity_count() ? kEntities[index] : nullptr;
}
