/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "state_binder.h"

void StateBinder::add(const std::string &entity_id, void *instance, const panel_card_ops_t *ops)
{
    bindings_.push_back(Binding{entity_id, instance, ops});
}

void StateBinder::update(const panel_entity_state_t &state) const
{
    if (!state.entity_id) {
        return;
    }
    for (const auto &b : bindings_) {
        if (b.entity_id == state.entity_id && b.ops && b.ops->update && b.instance) {
            b.ops->update(b.instance, &state);
        }
    }
}

void StateBinder::clear()
{
    bindings_.clear();
}
