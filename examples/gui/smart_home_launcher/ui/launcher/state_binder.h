/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <string>
#include <vector>

#include "card_registry.h"
#include "panel_entity_source.h"

class StateBinder {
public:
    void add(const std::string &entity_id, void *instance, const panel_card_ops_t *ops);
    void update(const panel_entity_state_t &state) const;
    void clear();

private:
    struct Binding {
        std::string entity_id;
        void *instance = nullptr;
        const panel_card_ops_t *ops = nullptr;
    };
    std::vector<Binding> bindings_;
};
