/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "card_registry.h"
#include "panel_entity_source.h"

#include <string>
#include <unordered_map>

namespace {
std::unordered_map<std::string, panel_card_ops_t> &registry()
{
    static std::unordered_map<std::string, panel_card_ops_t> r;
    return r;
}
} // namespace

bool panel_register_card_type(const char *type, const panel_card_ops_t *ops)
{
    if (!type || !ops || !ops->create || !ops->destroy) {
        return false;
    }
    registry()[type] = *ops;
    return true;
}

const panel_card_ops_t *panel_find_card_type(const char *type)
{
    if (!type) {
        return nullptr;
    }
    auto &r = registry();
    auto it = r.find(type);
    return it != r.end() ? &it->second : nullptr;
}
