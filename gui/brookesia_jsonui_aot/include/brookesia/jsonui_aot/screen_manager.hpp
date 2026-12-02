/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstddef>
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#if __has_include("lvgl/lvgl.h")
#   include "lvgl/lvgl.h"
#else
#   include "lvgl.h"
#endif

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/lib_utils/screen_registry.hpp"

namespace esp_brookesia::jsonui_aot {

enum class ScreenSource {
    Json,
    Native,
};

struct ScreenDescriptor {
    std::string id;
    std::string path;
    std::string owner;
    esp_brookesia::lib_utils::ScreenLayer layer = esp_brookesia::lib_utils::ScreenLayer::AppDefault;
    int32_t z_order = 0;
    ScreenSource source = ScreenSource::Native;
    lv_obj_t *(*create)(lv_obj_t *parent) = nullptr;
    std::function<lv_obj_t *()> root;
    std::function<void()> show;
    std::function<void()> hide;
    std::function<void()> destroy;
    std::function<void()> prewarm_hook;
    bool dynamic = false;
    bool prewarm = false;
    bool staged = false;
    int32_t stage_budget_us = 2000;
    int32_t stage_interval_ms = 16;
    jsonui_screen_create_begin_t create_begin = nullptr;
    jsonui_screen_create_step_t create_step = nullptr;
    jsonui_screen_create_finish_t create_finish = nullptr;
};

ScreenDescriptor make_json_screen(
    std::string id,
    std::string path,
    std::function<void()> show,
    std::function<void()> hide,
    std::function<void()> destroy,
    std::function<void()> prewarm_hook = {},
    std::function<lv_obj_t *()> root = {}
);

ScreenDescriptor make_native_screen(
    std::string id,
    std::string path,
    lv_obj_t *(*create)(lv_obj_t *parent),
    bool prewarm = false
);

class ScreenManager {
public:
    void attach_registry(esp_brookesia::lib_utils::ScreenRegistry *registry);
    void detach_registry();

    void register_screen(ScreenDescriptor descriptor);
    bool unregister_screen(std::string_view id);
    void set_owner(std::string owner);
    void bind_action(std::string action, std::string screen_id);
    void bind_transition(std::string from, std::string action, std::string screen_id);
    bool navigate(std::string_view action);
    void destroy_owner(std::string_view owner);

    lv_obj_t *ensure_created(std::string_view id, lv_obj_t *parent);
    bool show(std::string_view id)
    {
        return platform_registry_ ? platform_registry_->show(id) : show_local(id);
    }
    bool hide(std::string_view id)
    {
        return platform_registry_ ? platform_registry_->hide(id) : hide_local(id);
    }
    bool destroy(std::string_view id)
    {
        return platform_registry_ ? platform_registry_->destroy(id) : destroy_local(id);
    }
    void prewarm_all(lv_obj_t *parent)
    {
        if (platform_registry_) {
            platform_registry_->prewarm_all();
        } else {
            prewarm_all_local(parent);
        }
    }
    bool prewarm(std::string_view id, lv_obj_t *parent = nullptr)
    {
        return platform_registry_ ? platform_registry_->prewarm(id) : prewarm_local(id, parent);
    }
    void set_prewarm(std::string_view id, bool prewarm);
    int32_t visible_count(lv_obj_t *container) const;
    lv_obj_t *object(std::string_view id);
    /** @brief Read-only view of a registered descriptor, or nullptr when absent. */
    const ScreenDescriptor *descriptor(std::string_view id) const;
    /** @brief Number of screens currently registered with this manager. */
    std::size_t size() const
    {
        return entries_.size();
    }
    const jsonui_perf_t &perf() const
    {
        return perf_;
    }
    std::string_view active() const
    {
        return platform_registry_ ? platform_registry_->active() : active_id_;
    }

private:
    struct Entry {
        ScreenDescriptor descriptor;
        lv_obj_t *object = nullptr;
        bool created = false;
        void *staged_state = nullptr;
        lv_timer_t *stage_timer = nullptr;
    };

    std::string resolve_action(std::string_view action) const;
    bool show_local(std::string_view id);
    bool hide_local(std::string_view id);
    bool destroy_local(std::string_view id);
    bool prewarm_local(std::string_view id, lv_obj_t *parent);
    void prewarm_all_local(lv_obj_t *parent);
    void register_platform_screen(const ScreenDescriptor &descriptor);
    void stop_stage_timer(Entry &entry);
    void stage_tick(lv_timer_t *timer);
    Entry *find(std::string_view id);
    void hide_entry(Entry &entry);

    struct FlowTransition {
        std::string from;
        std::string action;
        std::string to;
    };

    std::map<std::string, Entry> entries_;
    std::map<std::string, std::string> actions_;
    std::vector<FlowTransition> transitions_;
    std::string active_id_;
    std::string default_owner_;
    lv_obj_t *default_parent_ = nullptr;
    jsonui_perf_t perf_ {};
    esp_brookesia::lib_utils::ScreenRegistry *platform_registry_ = nullptr;
};

ScreenManager &screen_manager();

} // namespace esp_brookesia::jsonui_aot
