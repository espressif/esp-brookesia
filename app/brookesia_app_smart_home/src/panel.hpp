/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "card_factory.hpp"
#include "config.hpp"
#include "entity_store.hpp"
#include "lvgl.h"
#include "theme.hpp"

namespace esp_brookesia::app::smart_home {

/* Owns the dashboard page: a JSON-driven macro layout (sidebar rooms + header +
 * flex-wrap grid) populated by native cards from the CardFactory. The page is
 * built once on the LVGL thread; room switches rebuild only the grid. tick()
 * runs on the system app-task thread and feeds the EntityStateStore through the
 * AsyncBridge, never touching LVGL directly. */
class Panel {
public:
    explicit Panel(LayoutConfig config);

    lv_obj_t *build(lv_obj_t *parent);
    void tick();
    /* Stop timers and drop card subscriptions. Safe to call from the page
     * delete callback and again from on_stop. */
    void deactivate();
    void teardown();

    /* Wi-Fi link indicator input, safe to call from the service thread: only an
     * atomic is written; the header timer applies it on the LVGL thread. */
    void set_link_state(bool visible, bool connected);

private:
    static void nav_cb(lv_event_t *e);
    static void tab_cb(lv_event_t *e);
    static void clock_timer_cb(lv_timer_t *timer);
    static void page_delete_cb(lv_event_t *e);
    void rebuild_tabs();
    void rebuild_grid();
    void style_nav(lv_obj_t *btn, bool active);
    void style_tab(lv_obj_t *btn, bool active);
    void update_clock();
    void update_link();

    LayoutConfig config_;
    Theme theme_;
    EntityStateStore store_;
    std::shared_ptr<CardRegistry> registry_;
    AsyncBridge bridge_;
    CardFactory factory_;
    std::vector<std::unique_ptr<BaseCard>> cards_;
    std::atomic<int> active_room_{0};
    uint32_t tick_count_ = 0;

    lv_obj_t *root_ = nullptr;
    lv_obj_t *grid_ = nullptr;
    lv_obj_t *title_ = nullptr;
    lv_obj_t *clock_ = nullptr;
    lv_obj_t *online_ = nullptr;
    lv_timer_t *clock_timer_ = nullptr;
    /* 0 hidden, 1 visible-but-disconnected, 2 connected; link_applied_ is the
     * last value rendered, touched only on the LVGL thread. */
    std::atomic<uint8_t> link_state_{0};
    uint8_t link_applied_ = 0xFF;
    std::vector<lv_obj_t *> nav_;
    lv_obj_t *tabbar_ = nullptr;
    std::vector<lv_obj_t *> tabs_;
    std::vector<std::string> tab_types_;
    int active_tab_ = 0;
};

} // namespace esp_brookesia::app::smart_home
