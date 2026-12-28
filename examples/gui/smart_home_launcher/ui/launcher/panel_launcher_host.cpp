/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel_launcher_host.h"

#include <cstring>

namespace {

void copy_entity_id(char *dst, const char *src)
{
    if (!dst) {
        return;
    }
    dst[0] = '\0';
    if (src) {
        std::strncpy(dst, src, 63);
        dst[63] = '\0';
    }
}

void copy_field(char *dst, std::size_t capacity, const char *src)
{
    if (!dst || capacity == 0) {
        return;
    }
    dst[0] = '\0';
    if (src) {
        std::strncpy(dst, src, capacity - 1);
        dst[capacity - 1] = '\0';
    }
}

/* Repoints a cached/batched state's string fields at the entry's own
 * buffers. Callers may free the strings they posted from (e.g. a JSON
 * buffer); the host must never dereference them after post returns. */
template <typename Entry>
void own_state_strings(Entry &entry)
{
    copy_entity_id(entry.entity_id, entry.state.entity_id);
    entry.state.entity_id = entry.entity_id;
    copy_field(entry.mode, sizeof(entry.mode), entry.state.mode);
    entry.state.mode = entry.mode[0] != '\0' ? entry.mode : nullptr;
    copy_field(entry.unit, sizeof(entry.unit), entry.state.unit);
    entry.state.unit = entry.unit[0] != '\0' ? entry.unit : nullptr;
    copy_field(entry.arm_code, sizeof(entry.arm_code), entry.state.arm_code);
    entry.state.arm_code = entry.arm_code[0] != '\0' ? entry.arm_code : nullptr;
}

} // namespace

bool PanelLauncherHost::init(const panel_host_api *api, void *registry,
                             panel_action_cb_t action_cb, void *user_ctx)
{
    if (!api || !api->find_slot || !api->set_hidden || !api->timer_create ||
            !api->timer_delete || !api->schedule_batch || !api->resolve_card) {
        return false;
    }
    api_storage_ = *api;
    api_ = &api_storage_;
    registry_ = registry;
    action_cb_ = action_cb;
    user_ctx_ = user_ctx;
    active_page_ = 0;
    timer_ = api_->timer_create(kBatchPeriodMs, &PanelLauncherHost::timer_cb, this);
    return timer_ != nullptr;
}

void PanelLauncherHost::bind(const panel_slot_binding_t *bindings, std::size_t count)
{
    if (!api_ || !bindings) {
        return;
    }
    for (std::size_t i = 0; i < count; ++i) {
        if (bindings[i].page_index == active_page_) {
            mount_one(bindings[i]);
        } else if (pending_count_ < kMaxPending) {
            pending_[pending_count_++] = bindings[i];
        }
    }
}

void PanelLauncherHost::mount_one(const panel_slot_binding_t &binding)
{
    if (mounted_count_ >= kMaxMounted) {
        return;
    }
    if (!panel_entity_id_valid(binding.entity_id)) {
        return;
    }
    lv_obj_t *slot = api_->find_slot(registry_, binding.path);
    if (!slot) {
        return;
    }
    const panel_card_ops_t *ops = api_->resolve_card(binding.card_type);
    if (!ops || !ops->create) {
        return;
    }
    void *inst = ops->create(slot, binding.entity_id, nullptr, action_cb_, user_ctx_);
    if (!inst) {
        return;
    }
    const bool visible = binding.page_index == active_page_;
    if (ops->set_visible) {
        ops->set_visible(inst, visible);
    }
    api_->set_hidden(slot, !visible);
    Mounted &mounted = mounted_[mounted_count_++];
    mounted.slot = slot;
    mounted.instance = inst;
    mounted.ops = ops;
    copy_entity_id(mounted.entity_id, binding.entity_id);
    mounted.page_index = binding.page_index;
    mounted.visible = visible;
    for (std::size_t i = 0; i < cache_count_; ++i) {
        if (std::strcmp(cache_[i].entity_id, mounted.entity_id) == 0) {
            if (ops->update) {
                ops->update(inst, &cache_[i].state);
            }
            break;
        }
    }
}

void PanelLauncherHost::mount_next()
{
    if (pending_count_ == 0) {
        return;
    }
    panel_slot_binding_t next = pending_[0];
    for (std::size_t i = 1; i < pending_count_; ++i) {
        pending_[i - 1] = pending_[i];
    }
    --pending_count_;
    mount_one(next);
}

void PanelLauncherHost::switch_page(uint8_t page)
{
    if (!api_ || active_page_ == page) {
        return;
    }
    active_page_ = page;
    for (std::size_t i = 0; i < mounted_count_; ++i) {
        auto &m = mounted_[i];
        const bool should_show = m.page_index == active_page_;
        if (m.visible == should_show) {
            continue;
        }
        m.visible = should_show;
        if (m.ops && m.ops->set_visible) {
            m.ops->set_visible(m.instance, should_show);
        }
        api_->set_hidden(m.slot, !should_show);
    }
}

void PanelLauncherHost::post_entity_state(const panel_entity_state_t &state)
{
    if (!panel_entity_id_valid(state.entity_id)) {
        return;
    }
    char id[64];
    copy_entity_id(id, state.entity_id);
    for (std::size_t i = 0; i < cache_count_; ++i) {
        if (std::strcmp(cache_[i].entity_id, id) == 0) {
            cache_[i].state = state;
            own_state_strings(cache_[i]);
            break;
        }
    }
    bool in_cache = false;
    for (std::size_t i = 0; i < cache_count_; ++i) {
        if (std::strcmp(cache_[i].entity_id, id) == 0) {
            cache_[i].state = state;
            own_state_strings(cache_[i]);
            cache_[i].dirty = true;
            in_cache = true;
            break;
        }
    }
    if (!in_cache && cache_count_ < kMaxMounted) {
        Cached &entry = cache_[cache_count_++];
        entry.state = state;
        own_state_strings(entry);
        entry.dirty = true;
        in_cache = true;
    } else if (!in_cache) {
        bool is_mounted = false;
        for (std::size_t j = 0; j < mounted_count_; ++j) {
            if (std::strcmp(mounted_[j].entity_id, id) == 0) {
                is_mounted = true;
                break;
            }
        }
        if (is_mounted) {
            for (std::size_t i = 0; i < cache_count_; ++i) {
                bool entry_bound = false;
                for (std::size_t j = 0; j < mounted_count_; ++j) {
                    if (std::strcmp(mounted_[j].entity_id, cache_[i].entity_id) == 0) {
                        entry_bound = true;
                        break;
                    }
                }
                if (!entry_bound) {
                    for (std::size_t j = 0; j < pending_count_; ++j) {
                        if (pending_[j].entity_id &&
                                std::strcmp(pending_[j].entity_id, cache_[i].entity_id) == 0) {
                            entry_bound = true;
                            break;
                        }
                    }
                }
                if (!entry_bound) {
                    cache_[i].state = state;
                    own_state_strings(cache_[i]);
                    cache_[i].dirty = true;
                    in_cache = true;
                    break;
                }
            }
        }
    }
    if (!in_cache) {
        bool in_batch = false;
        for (std::size_t i = 0; i < batch_count_; ++i) {
            if (std::strcmp(batch_[i].entity_id, id) == 0) {
                batch_[i].state = state;
                own_state_strings(batch_[i]);
                in_batch = true;
                break;
            }
        }
        if (!in_batch && batch_count_ < kMaxBatch) {
            BatchItem &item = batch_[batch_count_++];
            item.state = state;
            own_state_strings(item);
        }
    }
    if (api_) {
        api_->schedule_batch(&PanelLauncherHost::batch_cb, this);
    }
}

void PanelLauncherHost::flush_batch()
{
    for (std::size_t i = 0; i < cache_count_; ++i) {
        if (!cache_[i].dirty) {
            continue;
        }
        cache_[i].dirty = false;
        const panel_entity_state_t &state = cache_[i].state;
        for (std::size_t j = 0; j < mounted_count_; ++j) {
            auto &m = mounted_[j];
            if (state.entity_id && m.ops && m.ops->update &&
                    std::strcmp(m.entity_id, state.entity_id) == 0) {
                m.ops->update(m.instance, &state);
            }
        }
    }
    for (std::size_t i = 0; i < batch_count_; ++i) {
        const panel_entity_state_t &state = batch_[i].state;
        bool in_cache = false;
        for (std::size_t c = 0; c < cache_count_; ++c) {
            if (state.entity_id && std::strcmp(cache_[c].entity_id, state.entity_id) == 0) {
                in_cache = true;
                break;
            }
        }
        if (in_cache) {
            continue;
        }
        for (std::size_t j = 0; j < mounted_count_; ++j) {
            auto &m = mounted_[j];
            if (state.entity_id && m.ops && m.ops->update &&
                    std::strcmp(m.entity_id, state.entity_id) == 0) {
                m.ops->update(m.instance, &state);
            }
        }
    }
    batch_count_ = 0;
}

bool PanelLauncherHost::rebind(void *instance, const char *new_id)
{
    if (!instance || !panel_entity_id_valid(new_id)) {
        return false;
    }
    for (std::size_t i = 0; i < mounted_count_; ++i) {
        Mounted &mounted = mounted_[i];
        if (mounted.instance != instance) {
            continue;
        }
        copy_entity_id(mounted.entity_id, new_id);
        /* Refresh immediately from cache when the new entity is known, so
         * the card does not sit on its previous entity's state. On a cache
         * miss, push an explicit offline/waiting state for the same reason:
         * the card must not keep showing the previous entity's value. */
        bool refreshed = false;
        for (std::size_t c = 0; c < cache_count_; ++c) {
            if (std::strcmp(cache_[c].entity_id, mounted.entity_id) == 0) {
                if (mounted.ops && mounted.ops->update) {
                    mounted.ops->update(mounted.instance, &cache_[c].state);
                }
                refreshed = true;
                break;
            }
        }
        if (!refreshed && mounted.ops && mounted.ops->update) {
            panel_entity_state_t waiting{};
            waiting.entity_id = mounted.entity_id;
            waiting.online = false;
            mounted.ops->update(mounted.instance, &waiting);
        }
        return true;
    }
    return false;
}

void PanelLauncherHost::tick()
{
    mount_next();
    flush_batch();
}

void PanelLauncherHost::timer_cb(void *ctx)
{
    auto *self = static_cast<PanelLauncherHost *>(ctx);
    if (self) {
        self->tick();
    }
}

void PanelLauncherHost::batch_cb(void *ctx)
{
    auto *self = static_cast<PanelLauncherHost *>(ctx);
    if (self) {
        self->flush_batch();
    }
}

void PanelLauncherHost::deinit()
{
    if (api_ && timer_) {
        api_->timer_delete(timer_);
        timer_ = nullptr;
    }
    for (std::size_t i = 0; i < mounted_count_; ++i) {
        auto &m = mounted_[i];
        if (m.instance && m.ops && m.ops->destroy) {
            m.ops->destroy(m.instance);
        }
    }
    mounted_count_ = 0;
    pending_count_ = 0;
    batch_count_ = 0;
    cache_count_ = 0;
    api_ = nullptr;
    registry_ = nullptr;
    action_cb_ = nullptr;
    user_ctx_ = nullptr;
}
