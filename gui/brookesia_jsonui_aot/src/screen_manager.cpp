/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/jsonui_aot/jsonui_aot.h"

#include <algorithm>
#include <string>
#include <utility>

namespace esp_brookesia::jsonui_aot {

namespace {
struct StageCtx {
    ScreenManager *manager;
    std::string id;
};
} // namespace

ScreenManager &screen_manager()
{
    static ScreenManager instance;
    return instance;
}

ScreenDescriptor make_json_screen(
    std::string id,
    std::string path,
    std::function<void()> show,
    std::function<void()> hide,
    std::function<void()> destroy,
    std::function<void()> prewarm_hook,
    std::function<lv_obj_t *()> root
)
{
    ScreenDescriptor descriptor;
    descriptor.id = std::move(id);
    descriptor.path = std::move(path);
    descriptor.source = ScreenSource::Json;
    descriptor.show = std::move(show);
    descriptor.hide = std::move(hide);
    descriptor.destroy = std::move(destroy);
    descriptor.prewarm_hook = std::move(prewarm_hook);
    descriptor.root = std::move(root);
    return descriptor;
}

ScreenDescriptor make_native_screen(
    std::string id,
    std::string path,
    lv_obj_t *(*create)(lv_obj_t *parent),
    bool prewarm
)
{
    ScreenDescriptor descriptor;
    descriptor.id = std::move(id);
    descriptor.path = std::move(path);
    descriptor.source = ScreenSource::Native;
    descriptor.create = create;
    descriptor.prewarm = prewarm;
    return descriptor;
}

void ScreenManager::attach_registry(esp_brookesia::lib_utils::ScreenRegistry *registry)
{
    if (platform_registry_ == registry) {
        return;
    }
    if (platform_registry_ != nullptr) {
        detach_registry();
    }
    platform_registry_ = registry;
    if (platform_registry_ == nullptr) {
        return;
    }
    for (auto &pair : entries_) {
        register_platform_screen(pair.second.descriptor);
    }
    for (auto &pair : actions_) {
        platform_registry_->bind_action(pair.first, pair.second);
    }
}

void ScreenManager::detach_registry()
{
    if (platform_registry_ == nullptr) {
        return;
    }
    /* Only release this owner's pages; unregistering every owner's screens
     * stranded other apps' pages outside the registry, so their destroy_group
     * could no longer free them. Hide first so nothing stray stays visible. */
    for (auto &pair : entries_) {
        if (pair.second.descriptor.owner != default_owner_) {
            continue;
        }
        hide_entry(pair.second);
        platform_registry_->unregister_screen(pair.first);
    }
    platform_registry_ = nullptr;
}

void ScreenManager::register_platform_screen(const ScreenDescriptor &descriptor)
{
    if (platform_registry_ == nullptr) {
        return;
    }
    esp_brookesia::lib_utils::ScreenDescriptor platform;
    platform.id = descriptor.id;
    platform.path = descriptor.path;
    platform.source = descriptor.source == ScreenSource::Json
                      ? esp_brookesia::lib_utils::ScreenSource::Json
                      : esp_brookesia::lib_utils::ScreenSource::Native;
    platform.owner = descriptor.owner;
    platform.layer = descriptor.layer;
    platform.z_order = descriptor.z_order;
    platform.prewarm_on_start = descriptor.prewarm;
    const std::string id = descriptor.id;
    platform.show = [this, id]() {
        show_local(id);
    };
    platform.hide = [this, id]() {
        hide_local(id);
    };
    platform.destroy = [this, id]() {
        destroy_local(id);
    };
    platform.prewarm = [this, id]() {
        prewarm_local(id, nullptr);
    };
    platform_registry_->register_screen(std::move(platform));
}

void ScreenManager::register_screen(ScreenDescriptor descriptor)
{
    if (descriptor.id.empty()) {
        return;
    }
    if (descriptor.owner.empty()) {
        descriptor.owner = default_owner_;
    }
    const std::string id = descriptor.id;
    auto existing = entries_.find(id);
    if (existing != entries_.end() &&
            (existing->second.created || existing->second.object != nullptr ||
             existing->second.staged_state != nullptr || existing->second.stage_timer != nullptr)) {
        destroy_local(id);
    }
    Entry entry;
    entry.descriptor = std::move(descriptor);
    entries_[id] = std::move(entry);
    register_platform_screen(entries_[id].descriptor);
}

void ScreenManager::set_owner(std::string owner)
{
    /* facade_init re-registers every generated screen with whatever owner was
     * last set, so a screen can carry the previous app's owner. Transfer those
     * (and unowned) screens to the new owner, otherwise stop_app's
     * destroy_group(new owner) misses them and they leak onto the shared screen. */
    const std::string previous_owner = default_owner_;
    default_owner_ = std::move(owner);
    for (auto &pair : entries_) {
        const std::string &current_owner = pair.second.descriptor.owner;
        if (!current_owner.empty() && current_owner != previous_owner) {
            continue;
        }
        pair.second.descriptor.owner = default_owner_;
        if (platform_registry_ != nullptr) {
            platform_registry_->unregister_screen(pair.first);
            register_platform_screen(pair.second.descriptor);
        }
    }
}

bool ScreenManager::unregister_screen(std::string_view id)
{
    auto it = entries_.find(std::string(id));
    if (it == entries_.end()) {
        return false;
    }
    if (it->second.staged_state != nullptr || it->second.stage_timer != nullptr) {
        destroy_local(id);
    }
    entries_.erase(it);
    for (auto action = actions_.begin(); action != actions_.end();) {
        if (action->second == id) {
            action = actions_.erase(action);
        } else {
            ++action;
        }
    }
    transitions_.erase(
    std::remove_if(transitions_.begin(), transitions_.end(), [&](const FlowTransition & transition) {
        return transition.to == id;
    }),
    transitions_.end()
    );
    if (active_id_ == id) {
        active_id_.clear();
    }
    if (platform_registry_ != nullptr) {
        platform_registry_->unregister_screen(id);
    }
    return true;
}

void ScreenManager::bind_transition(std::string from, std::string action, std::string screen_id)
{
    if (action.empty() || screen_id.empty()) {
        return;
    }
    for (auto &transition : transitions_) {
        if (transition.from == from && transition.action == action) {
            transition.to = std::move(screen_id);
            return;
        }
    }
    transitions_.push_back(FlowTransition{std::move(from), std::move(action), std::move(screen_id)});
}

void ScreenManager::bind_action(std::string action, std::string screen_id)
{
    if (action.empty() || screen_id.empty()) {
        return;
    }
    actions_[action] = screen_id;
    bind_transition("", action, screen_id);
    if (platform_registry_ != nullptr) {
        platform_registry_->bind_action(std::move(action), std::move(screen_id));
    }
}

std::string ScreenManager::resolve_action(std::string_view action) const
{
    const std::string current(active());
    const FlowTransition *wildcard = nullptr;
    for (const auto &transition : transitions_) {
        if (transition.action != action) {
            continue;
        }
        if (!transition.from.empty() && transition.from == current) {
            return transition.to;
        }
        if (transition.from.empty()) {
            wildcard = &transition;
        }
    }
    if (wildcard != nullptr) {
        return wildcard->to;
    }
    auto it = actions_.find(std::string(action));
    return it == actions_.end() ? std::string() : it->second;
}

bool ScreenManager::navigate(std::string_view action)
{
    uint32_t start = 0;
    jsonui_perf_begin(&start);
    const std::string target = resolve_action(action);
    bool result = false;
    if (!target.empty()) {
        result = show(target);
    } else if (platform_registry_ != nullptr) {
        /* Actions bound on the shared registry (for example shell) are not
         * copied into the local transition table. */
        result = platform_registry_->navigate(action);
    }
    jsonui_perf_end(&start, &perf_.flow_cost_ms);
    return result;
}

void ScreenManager::destroy_owner(std::string_view owner)
{
    std::vector<std::string> ids;
    for (const auto &pair : entries_) {
        if (pair.second.descriptor.owner == owner) {
            ids.push_back(pair.first);
        }
    }
    for (const auto &id : ids) {
        (void)destroy(id);
    }
}

ScreenManager::Entry *ScreenManager::find(std::string_view id)
{
    auto it = entries_.find(std::string(id));
    return it == entries_.end() ? nullptr : &it->second;
}

lv_obj_t *ScreenManager::ensure_created(std::string_view id, lv_obj_t *parent)
{
    Entry *entry = find(id);
    if (entry == nullptr) {
        return nullptr;
    }
    if (entry->created) {
        return entry->object;
    }
    uint32_t start = 0;
    jsonui_perf_begin(&start);

    lv_obj_t *target_parent = parent != nullptr ? parent : default_parent_;
    if (target_parent == nullptr) {
        target_parent = lv_screen_active();
    }

    bool staged_done = false;
    if (entry->descriptor.staged && entry->descriptor.create_begin != nullptr &&
            entry->descriptor.create_step != nullptr && entry->descriptor.create_finish != nullptr) {
        stop_stage_timer(*entry);
        if (entry->staged_state == nullptr) {
            entry->staged_state = entry->descriptor.create_begin(target_parent, false);
        }
        if (entry->staged_state != nullptr) {
            while (!entry->descriptor.create_step(
                        entry->staged_state, entry->descriptor.stage_budget_us
                    )) {
            }
            entry->object = entry->descriptor.create_finish(entry->staged_state);
            entry->staged_state = nullptr;
            entry->created = true;
            staged_done = true;
        }
    }
    if (!staged_done) {
        if (entry->descriptor.create != nullptr) {
            entry->object = entry->descriptor.create(target_parent);
        } else if (entry->descriptor.source == ScreenSource::Json && entry->descriptor.root) {
            entry->object = entry->descriptor.root();
        }
        entry->created = true;
    }
    if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
        uint64_t layout_start = 0;
        jsonui_profile_begin_layout(&layout_start);
        lv_obj_update_layout(entry->object);
        jsonui_profile_end_layout(&layout_start);
    }
    jsonui_perf_end(&start, &perf_.create_cost_ms);
    return entry->object;
}

void ScreenManager::hide_entry(Entry &entry)
{
    if (!entry.created) {
        return;
    }
    if (entry.descriptor.hide) {
        entry.descriptor.hide();
        return;
    }
    if (entry.object != nullptr && lv_obj_is_valid(entry.object)) {
        if (!lv_obj_has_flag(entry.object, LV_OBJ_FLAG_HIDDEN)) {
            lv_obj_add_flag(entry.object, LV_OBJ_FLAG_HIDDEN);
        }
    }
}

bool ScreenManager::show_local(std::string_view id)
{
    Entry *entry = find(id);
    if (entry == nullptr) {
        return false;
    }

    if (active_id_ == id && entry->created && entry->object != nullptr &&
            lv_obj_is_valid(entry->object) && !lv_obj_has_flag(entry->object, LV_OBJ_FLAG_HIDDEN)) {
        return true;
    }

    uint32_t start = 0;
    jsonui_perf_begin(&start);

    /* Radio semantics: at most one page stays visible. */
    for (auto &pair : entries_) {
        if (pair.first != id) {
            hide_entry(pair.second);
        }
    }

    if (!entry->created) {
        ensure_created(id, default_parent_);
    }

    if (entry->descriptor.show) {
        entry->descriptor.show();
    } else if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
        lv_obj_remove_flag(entry->object, LV_OBJ_FLAG_HIDDEN);
    }

    active_id_ = std::string(id);
    jsonui_perf_end(&start, &perf_.show_cost_ms);
    return true;
}

bool ScreenManager::hide_local(std::string_view id)
{
    Entry *entry = find(id);
    if (entry == nullptr) {
        return false;
    }
    uint32_t start = 0;
    jsonui_perf_begin(&start);
    hide_entry(*entry);
    jsonui_perf_end(&start, &perf_.hide_cost_ms);
    if (active_id_ == id) {
        active_id_.clear();
    }
    return true;
}

bool ScreenManager::destroy_local(std::string_view id)
{
    Entry *entry = find(id);
    if (entry == nullptr) {
        return false;
    }
    stop_stage_timer(*entry);
    if (entry->staged_state != nullptr && entry->descriptor.create_step != nullptr &&
            entry->descriptor.create_finish != nullptr) {
        while (!entry->descriptor.create_step(
                    entry->staged_state, entry->descriptor.stage_budget_us
                )) {
        }
        entry->object = entry->descriptor.create_finish(entry->staged_state);
        entry->staged_state = nullptr;
        entry->created = true;
    }
    if (entry->descriptor.destroy) {
        entry->descriptor.destroy();
    } else if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
        lv_obj_delete(entry->object);
    }
    entry->object = nullptr;
    entry->created = false;
    if (active_id_ == id) {
        active_id_.clear();
    }
    return true;
}

void ScreenManager::prewarm_all_local(lv_obj_t *parent)
{
    if (parent == nullptr) {
        parent = default_parent_;
    }
    if (parent == nullptr) {
        parent = lv_screen_active();
    }

    for (auto &pair : entries_) {
        Entry &entry = pair.second;
        if (!entry.descriptor.prewarm || entry.created) {
            continue;
        }
        prewarm_local(pair.first, parent);
    }
    if (parent != nullptr && lv_obj_is_valid(parent)) {
        lv_obj_update_layout(parent);
    }
}

bool ScreenManager::prewarm_local(std::string_view id, lv_obj_t *parent)
{
    Entry *entry = find(id);
    if (entry == nullptr) {
        return false;
    }
    if (entry->created) {
        return true;
    }
    if (entry->descriptor.source == ScreenSource::Json && entry->descriptor.prewarm_hook) {
        entry->descriptor.prewarm_hook();
        entry->created = true;
        entry->object = entry->descriptor.root ? entry->descriptor.root() : nullptr;
        hide_entry(*entry);
        if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
            lv_obj_update_layout(entry->object);
        }
        return true;
    }
    if (entry->descriptor.staged && entry->descriptor.create_begin != nullptr &&
            entry->descriptor.create_step != nullptr && entry->descriptor.create_finish != nullptr &&
            entry->stage_timer == nullptr) {
        lv_obj_t *target_parent = parent != nullptr ? parent : default_parent_;
        if (target_parent == nullptr) {
            target_parent = lv_screen_active();
        }
        if (entry->staged_state == nullptr) {
            entry->staged_state = entry->descriptor.create_begin(target_parent, true);
        }
        if (entry->staged_state != nullptr) {
            auto *ctx = new StageCtx{this, std::string(id)};
            entry->stage_timer = lv_timer_create(
            [](lv_timer_t *timer) {
                auto *context = static_cast<StageCtx *>(lv_timer_get_user_data(timer));
                if (context != nullptr) {
                    context->manager->stage_tick(timer);
                }
            },
            std::max<int32_t>(16, entry->descriptor.stage_interval_ms),
            ctx
                                 );
            if (entry->stage_timer != nullptr) {
                return true;
            }
            delete ctx;
        }
    }
    ensure_created(id, parent);
    if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
        lv_obj_update_layout(entry->object);
    }
    hide_entry(*entry);
    return entry->object != nullptr || entry->created;
}

void ScreenManager::stop_stage_timer(Entry &entry)
{
    if (entry.stage_timer == nullptr) {
        return;
    }
    auto *ctx = static_cast<StageCtx *>(lv_timer_get_user_data(entry.stage_timer));
    lv_timer_del(entry.stage_timer);
    entry.stage_timer = nullptr;
    delete ctx;
}

void ScreenManager::stage_tick(lv_timer_t *timer)
{
    auto *ctx = static_cast<StageCtx *>(lv_timer_get_user_data(timer));
    if (ctx == nullptr) {
        return;
    }
    Entry *entry = find(ctx->id);
    if (entry == nullptr || entry->created || entry->staged_state == nullptr ||
            entry->descriptor.create_step == nullptr || entry->descriptor.create_finish == nullptr) {
        lv_timer_del(timer);
        if (entry != nullptr) {
            entry->stage_timer = nullptr;
        }
        delete ctx;
        return;
    }
    const bool done = entry->descriptor.create_step(
                          entry->staged_state, entry->descriptor.stage_budget_us
                      );
    if (!done) {
        return;
    }
    entry->object = entry->descriptor.create_finish(entry->staged_state);
    entry->staged_state = nullptr;
    entry->created = true;
    entry->stage_timer = nullptr;
    lv_timer_del(timer);
    delete ctx;
    if (entry->object != nullptr && lv_obj_is_valid(entry->object)) {
        uint64_t layout_start = 0;
        jsonui_profile_begin_layout(&layout_start);
        lv_obj_update_layout(entry->object);
        jsonui_profile_end_layout(&layout_start);
    }
    hide_entry(*entry);
}

void ScreenManager::set_prewarm(std::string_view id, bool prewarm)
{
    Entry *entry = find(id);
    if (entry != nullptr) {
        entry->descriptor.prewarm = prewarm;
    }
}

int32_t ScreenManager::visible_count(lv_obj_t *container) const
{
    if (container == nullptr || !lv_obj_is_valid(container)) {
        return 0;
    }
    int32_t count = 0;
    const uint32_t child_count = lv_obj_get_child_count(container);
    for (uint32_t index = 0; index < child_count; ++index) {
        lv_obj_t *child = lv_obj_get_child(container, index);
        if (child != nullptr && !lv_obj_has_flag(child, LV_OBJ_FLAG_HIDDEN)) {
            count++;
        }
    }
    return count;
}

lv_obj_t *ScreenManager::object(std::string_view id)
{
    Entry *entry = find(id);
    if (entry == nullptr || !entry->created) {
        return nullptr;
    }
    if (entry->object == nullptr && entry->descriptor.root) {
        entry->object = entry->descriptor.root();
    }
    return entry->object;
}

const ScreenDescriptor *ScreenManager::descriptor(std::string_view id) const
{
    auto it = entries_.find(std::string(id));
    return it == entries_.end() ? nullptr : &it->second.descriptor;
}

} // namespace esp_brookesia::jsonui_aot

extern "C" {

    void jsonui_screens_register(const jsonui_screen_desc_t *descriptors, size_t count)
    {
        if (descriptors == nullptr) {
            return;
        }
        for (size_t i = 0; i < count; ++i) {
            const jsonui_screen_desc_t &source = descriptors[i];
            esp_brookesia::jsonui_aot::ScreenDescriptor descriptor;
            if (source.id != nullptr) {
                descriptor.id = source.id;
            }
            if (source.path != nullptr) {
                descriptor.path = source.path;
            }
            descriptor.create = source.create;
            descriptor.dynamic = source.dynamic;
            descriptor.prewarm = source.prewarm;
            descriptor.staged = source.staged;
            descriptor.stage_budget_us = source.stage_budget_us;
            descriptor.stage_interval_ms = source.stage_interval_ms;
            descriptor.create_begin = source.create_begin;
            descriptor.create_step = source.create_step;
            descriptor.create_finish = source.create_finish;
            esp_brookesia::jsonui_aot::screen_manager().register_screen(std::move(descriptor));
        }
    }

    void jsonui_screen_bind_action(const char *action, const char *screen_id)
    {
        if (action == nullptr || screen_id == nullptr) {
            return;
        }
        esp_brookesia::jsonui_aot::screen_manager().bind_action(action, screen_id);
    }

    void jsonui_screen_bind_transition(const char *from, const char *action, const char *screen_id)
    {
        if (action == nullptr || screen_id == nullptr) {
            return;
        }
        esp_brookesia::jsonui_aot::screen_manager().bind_transition(
            from != nullptr ? from : "", action, screen_id
        );
    }

    bool jsonui_screen_navigate(const char *action)
    {
        if (action == nullptr) {
            return false;
        }
        return esp_brookesia::jsonui_aot::screen_manager().navigate(action);
    }

    bool jsonui_screen_show(const char *screen_id)
    {
        return screen_id != nullptr && esp_brookesia::jsonui_aot::screen_manager().show(screen_id);
    }

    bool jsonui_screen_hide(const char *screen_id)
    {
        return screen_id != nullptr && esp_brookesia::jsonui_aot::screen_manager().hide(screen_id);
    }

    bool jsonui_screen_destroy(const char *screen_id)
    {
        return screen_id != nullptr && esp_brookesia::jsonui_aot::screen_manager().destroy(screen_id);
    }

    void jsonui_screens_prewarm(lv_obj_t *parent)
    {
        esp_brookesia::jsonui_aot::screen_manager().prewarm_all(parent);
    }

    bool jsonui_screen_prewarm(const char *screen_id)
    {
        return screen_id != nullptr && esp_brookesia::jsonui_aot::screen_manager().prewarm(screen_id);
    }

    int32_t jsonui_screen_visible_count(lv_obj_t *container)
    {
        return esp_brookesia::jsonui_aot::screen_manager().visible_count(container);
    }

    const char *jsonui_screen_active(void)
    {
        static std::string active;
        active = std::string(esp_brookesia::jsonui_aot::screen_manager().active());
        return active.c_str();
    }

    const jsonui_perf_t *jsonui_screen_perf(void)
    {
        return &esp_brookesia::jsonui_aot::screen_manager().perf();
    }

} // extern "C"
