/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "entity_store.hpp"

#include "brookesia/gui_lvgl.hpp"
#include "card.hpp"
#include "lvgl.h"

namespace esp_brookesia::app::smart_home {

void EntityStateStore::seed(const std::string &entity_id, const EntityState &state)
{
    std::lock_guard<std::mutex> lock(mutex_);
    map_[entity_id] = state;
}

void EntityStateStore::set(const std::string &entity_id, const EntityState &state)
{
    std::lock_guard<std::mutex> lock(mutex_);
    map_[entity_id] = state;
}

EntityState EntityStateStore::get(const std::string &entity_id) const
{
    std::lock_guard<std::mutex> lock(mutex_);
    auto it = map_.find(entity_id);
    return it == map_.end() ? EntityState{} : it->second;
}

std::vector<std::string> EntityStateStore::ids() const
{
    std::lock_guard<std::mutex> lock(mutex_);
    std::vector<std::string> result;
    result.reserve(map_.size());
    for (const auto &entry : map_) {
        result.push_back(entry.first);
    }
    return result;
}

void AsyncBridge::post_state(const std::string &entity_id, const EntityState &state)
{
    store_.set(entity_id, state);
    auto *payload = new Payload{registry_, entity_id, state};
    gui::lvgl::lock_thread();
    const lv_result_t result = lv_async_call(&AsyncBridge::apply_cb, payload);
    gui::lvgl::unlock_thread();
    if (result != LV_RESULT_OK) {
        delete payload;
    }
}

void AsyncBridge::apply_cb(void *user_data)
{
    auto *payload = static_cast<Payload *>(user_data);
    auto registry = payload->registry.lock();
    if (registry && registry->active.load()) {
        for (BaseCard *card : registry->find(payload->entity_id)) {
            card->apply_state(payload->state);
        }
    }
    delete payload;
}

} // namespace esp_brookesia::app::smart_home
