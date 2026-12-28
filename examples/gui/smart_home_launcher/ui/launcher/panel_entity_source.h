/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

struct panel_entity_state_t {
    const char *entity_id = nullptr;
    bool online = true;
    bool is_on = false;
    int32_t primary_value = 0;
    int32_t secondary_value = 0;
    const char *mode = nullptr;
    uint8_t rgb[3] = {0, 0, 0};
    bool swing = false;
    int32_t color_temp = 0;
    const char *unit = nullptr;
    const char *arm_code = nullptr;
};

struct panel_ui_action_t {
    const char *entity_id = nullptr;
    const char *action = nullptr;
    int32_t value = 0;
    int32_t extra_value = 0;
    const char *mode = nullptr;
    uint8_t rgb[3] = {0, 0, 0};
    /* Only used by the "rebind" action: the card instance to remap. */
    void *instance = nullptr;
};

/* Entity ids land in fixed 64-byte buffers (cards, host cache) and are used
 * as map keys, so reject anything that would truncate or never match:
 * empty, longer than 63 chars, or containing whitespace/control bytes. */
inline bool panel_entity_id_valid(const char *value)
{
    if (!value) {
        return false;
    }
    const std::size_t length = std::strlen(value);
    if (length == 0 || length > 63) {
        return false;
    }
    for (std::size_t i = 0; i < length; ++i) {
        const unsigned char ch = static_cast<unsigned char>(value[i]);
        if (ch < 0x21 || ch > 0x7E) {
            return false;
        }
    }
    return true;
}

using panel_entity_callback_t = void (*)(const panel_entity_state_t &, void *);

/* Deterministic simulated state for an entity at a pump tick. Shared by the
 * device seed/pump and the host preview so both render the same world.
 * Unknown ids get a benign online/on default. */
panel_entity_state_t panel_sim_seed_state(const char *entity_id, uint32_t tick);

class panel_entity_source {
public:
    virtual ~panel_entity_source() = default;
    virtual bool subscribe(panel_entity_callback_t cb, void *ctx) = 0;
    virtual void publish_action(const panel_ui_action_t *action) = 0;
    virtual void deinit() = 0;
};

class panel_entity_source_sim final : public panel_entity_source {
public:
    bool subscribe(panel_entity_callback_t cb, void *ctx) override;
    void publish_action(const panel_ui_action_t *action) override;
    void deinit() override;

    std::size_t entity_count() const;
    const char *entity_id(std::size_t index) const;

private:
    panel_entity_callback_t cb_ = nullptr;
    void *ctx_ = nullptr;
};
