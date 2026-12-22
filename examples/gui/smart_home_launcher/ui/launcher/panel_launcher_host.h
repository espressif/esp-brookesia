/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstddef>
#include <cstdint>

#include "card_registry.h"
#include "panel_bindings_generated.h"
#include "panel_entity_source.h"

typedef struct _lv_obj_t lv_obj_t;

struct panel_host_api {
    lv_obj_t *(*find_slot)(void *registry, const char *path);
    void (*set_hidden)(lv_obj_t *obj, bool hidden);
    void *(*timer_create)(uint32_t period_ms, void (*cb)(void *), void *ctx);
    void (*timer_delete)(void *timer);
    void (*schedule_batch)(void (*cb)(void *), void *ctx);
    const panel_card_ops_t *(*resolve_card)(const char *card_type);
};

class PanelLauncherHost {
public:
    bool init(const panel_host_api *api, void *registry, panel_action_cb_t action_cb, void *user_ctx);
    void deinit();
    void bind(const panel_slot_binding_t *bindings, std::size_t count);
    void mount_next();
    void switch_page(uint8_t page);
    void post_entity_state(const panel_entity_state_t &state);
    void flush_batch();
    void tick();
    /* Remaps one mounted card instance to a new entity id. The host copies
     * the id into its own buffer; a cached state for the new id is pushed to
     * the card immediately. Returns false for unknown instances and invalid
     * ids (see panel_entity_id_valid). */
    bool rebind(void *instance, const char *new_id);
    std::size_t mounted_count() const
    {
        return mounted_count_;
    }

private:
    struct Mounted {
        lv_obj_t *slot = nullptr;
        void *instance = nullptr;
        const panel_card_ops_t *ops = nullptr;
        /* Self-owned: never point into a card's or caller's buffer, which
         * may outlive neither. */
        char entity_id[64] = {};
        uint8_t page_index = 0;
        bool visible = false;
    };
    struct BatchItem {
        char entity_id[64] = {};
        char mode[32] = {};
        char unit[16] = {};
        char arm_code[32] = {};
        panel_entity_state_t state{};
    };

    /* Capacity covers the current 43 slot bindings (and the 16-entity sim
     * cache) with headroom for secondary-development cards. */
    static constexpr std::size_t kMaxMounted = 48;
    static constexpr std::size_t kMaxPending = 48;
    static constexpr std::size_t kMaxBatch = 8;
    static constexpr uint32_t kBatchPeriodMs = 16;

    static void timer_cb(void *ctx);
    static void batch_cb(void *ctx);
    void mount_one(const panel_slot_binding_t &binding);

    panel_host_api api_storage_{};
    const panel_host_api *api_ = nullptr;
    void *registry_ = nullptr;
    panel_action_cb_t action_cb_ = nullptr;
    void *user_ctx_ = nullptr;
    void *timer_ = nullptr;
    uint8_t active_page_ = 0;
    std::size_t mounted_count_ = 0;
    std::size_t pending_count_ = 0;
    std::size_t batch_count_ = 0;
    Mounted mounted_[kMaxMounted] {};
    panel_slot_binding_t pending_[kMaxPending] {};
    BatchItem batch_[kMaxBatch] {};
    struct Cached {
        char entity_id[64] = {};
        char mode[32] = {};
        char unit[16] = {};
        char arm_code[32] = {};
        panel_entity_state_t state{};
        bool dirty = false;
    };
    Cached cache_[kMaxMounted];
    std::size_t cache_count_ = 0;
};
