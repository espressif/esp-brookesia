/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <string>

#include "config.hpp"
#include "entity_store.hpp"
#include "lvgl.h"
#include "theme.hpp"

namespace esp_brookesia::app::smart_home {

/* Base class for every native card. It owns the shared card shell (icon + title
 * header and a flex body) and the entity_id -> view refresh contract. Concrete
 * widgets implement build_body() once and on_state() for O(1) updates driven by
 * the EntityStateStore / AsyncBridge. Adding a new card type means subclassing
 * BaseCard and registering a creator in the CardFactory — no layout code change. */
class BaseCard {
public:
    BaseCard(CardConfig config, Theme &theme, CardRegistry &registry, EntityStateStore &store)
        : cfg_(std::move(config)), theme_(theme), registry_(registry), store_(store)
    {
        /* JSON initial values only seed a missing entity. Rebuilds read the store
         * so a later room or category switch keeps the value the user just set. */
        if (const auto existing = store_.find(cfg_.entity_id)) {
            state_ = *existing;
        } else {
            state_ = cfg_.initial;
            store_.seed(cfg_.entity_id, state_);
        }
    }
    virtual ~BaseCard() = default;

    BaseCard(const BaseCard &) = delete;
    BaseCard &operator=(const BaseCard &) = delete;

    lv_obj_t *create(lv_obj_t *grid, const GridConfig &grid_cfg);
    void apply_state(const EntityState &state);

    const std::string &entity_id() const
    {
        return cfg_.entity_id;
    }
    lv_obj_t *root() const
    {
        return root_;
    }

protected:
    virtual void build_body(lv_obj_t *body) = 0;
    virtual void on_state(const EntityState &state) = 0;
    virtual const char *symbol() const
    {
        return LV_SYMBOL_POWER;
    }
    virtual uint32_t accent() const
    {
        return theme_.primary;
    }

    lv_obj_t *flat_container(lv_obj_t *parent);
    /* Merge one GUI action into the store under its lock, then keep this card's
     * cache and the other subscribers on that merged snapshot. LVGL callbacks
     * only. A full overwrite would put a tick's newer progress back to the
     * value this card cached before the click. */
    void commit_state(const std::function<void(EntityState &)> &mutator)
    {
        if (const auto merged = store_.update(cfg_.entity_id, mutator)) {
            state_ = *merged;
        } else {
            mutator(state_);
            store_.seed(cfg_.entity_id, state_);
        }
        if (!registry_.active.load()) {
            return;
        }
        for (BaseCard *card : registry_.find(cfg_.entity_id)) {
            if (card != this) {
                card->apply_state(state_);
            }
        }
    }

    CardConfig cfg_;
    Theme &theme_;
    CardRegistry &registry_;
    EntityStateStore &store_;
    EntityState state_;
    lv_obj_t *root_ = nullptr;
    lv_obj_t *icon_ = nullptr;
    lv_obj_t *body_ = nullptr;
    lv_obj_t *offline_ = nullptr;
    bool suppress_ = false;
};

} // namespace esp_brookesia::app::smart_home
