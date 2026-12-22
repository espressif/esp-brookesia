/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace esp_brookesia::app::smart_home {

class BaseCard;

/* Thread-safe mirror of a Smart Home entity state. Every card reads the
 * fields it needs; the network/feed side writes whole states. The struct is a
 * plain value so it can be copied across threads into an lv_async_call payload. */
struct EntityState {
    bool on = false;
    int brightness = 0;   /* 0..100 */
    int color_temp = 0;   /* 0..100 (warm..cool) */
    int setpoint = 22;    /* climate target, 16..30 */
    std::string mode;     /* heat / cool / auto / off */
    int percent = 0;      /* cover position 0..100 */
    std::string track;
    std::string artist;
    bool playing = false;
    int progress = 0;     /* media position 0..100 */
    int volume = 0;       /* media volume 0..100 */
    double value = 0;     /* sensor reading */
    std::string unit;
    double voltage = 0;   /* electricity mains voltage, V */
    double current = 0;   /* electricity load current, A */
    std::vector<double> history;
    int temp = 0;         /* weather temperature */
    std::string condition;
    int humidity = 0;
    int aqi = 0;          /* weather air-quality index */
    int wind_bearing = 0; /* weather wind direction, 0..360 deg */
    double wind_speed = 0;/* weather wind speed, km/h */
    bool online = true;

    /* Member-wise value equality lets the feed skip posting unchanged states. */
    bool operator==(const EntityState &) const = default;
};

/* entity_id -> subscribing cards, used by the LVGL-thread refresh path. A card
 * may subscribe to several entities (multi-entity aggregation cards such as the
 * Universal grouping form), and one entity may feed several cards, so each id
 * maps to a list. Single-entity cards still resolve to a one-element list. Only
 * touched from the LVGL thread (build / room switch / async apply). */
class CardRegistry {
public:
    void add(const std::string &entity_id, BaseCard *card)
    {
        map_[entity_id].push_back(card);
    }
    void clear()
    {
        map_.clear();
    }
    const std::vector<BaseCard *> &find(const std::string &entity_id) const
    {
        static const std::vector<BaseCard *> empty;
        auto it = map_.find(entity_id);
        return it == map_.end() ? empty : it->second;
    }
    std::atomic<bool> active{true};

private:
    std::unordered_map<std::string, std::vector<BaseCard *>> map_;
};

/* Mutex-guarded state mirror. The feed/network task writes here; the LVGL thread
 * reads seeded values. No LVGL object is ever touched under this lock. */
class EntityStateStore {
public:
    void seed(const std::string &entity_id, const EntityState &state);
    void set(const std::string &entity_id, const EntityState &state);
    /* Apply mutator under the store lock and return the merged snapshot.
     * Empty when the id was never seeded. Callers change only the fields they
     * own so a stale card cache cannot write an older progress back. */
    std::optional<EntityState> update(
        const std::string &entity_id, const std::function<void(EntityState &)> &mutator
    );
    EntityState get(const std::string &entity_id) const;
    std::optional<EntityState> find(const std::string &entity_id) const;
    std::vector<std::string> ids() const;

private:
    mutable std::mutex mutex_;
    std::unordered_map<std::string, EntityState> map_;
};

/* Marshals state updates from any thread onto the LVGL thread via lv_async_call.
 * lv_async_call manipulates the LVGL timer list, so it is invoked under the GUI
 * lock; the callback itself runs later in lv_timer_handler (LVGL thread). */
class AsyncBridge {
public:
    AsyncBridge(EntityStateStore &store, std::weak_ptr<CardRegistry> registry)
        : store_(store), registry_(std::move(registry))
    {
    }
    /* Queue a GUI refresh that reads the latest store snapshot for entity_id. */
    void post_refresh(const std::string &entity_id);

private:
    struct Payload {
        std::weak_ptr<CardRegistry> registry;
        EntityStateStore *store;
        std::string entity_id;
    };
    static void apply_cb(void *user_data);

    EntityStateStore &store_;
    std::weak_ptr<CardRegistry> registry_;
};

} // namespace esp_brookesia::app::smart_home
