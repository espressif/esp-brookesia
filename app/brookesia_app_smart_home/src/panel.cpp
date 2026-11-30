/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel.hpp"

#include <cmath>
#include <ctime>

#include "brookesia/app_smart_home/app.hpp"
#include "private/utils.hpp"
#include "widgets/modal.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

void flat(lv_obj_t *obj)
{
    lv_obj_set_style_bg_opa(obj, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(obj, 0, 0);
    lv_obj_set_style_pad_all(obj, 0, 0);
    lv_obj_set_style_radius(obj, 0, 0);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
}

const char *category_label(const std::string &type)
{
    if (type == "light") {
        return "Lights";
    }
    if (type == "climate") {
        return "Climate";
    }
    if (type == "curtain") {
        return "Covers";
    }
    if (type == "media") {
        return "Media";
    }
    if (type == "sensor") {
        return "Sensors";
    }
    if (type == "weather") {
        return "Weather";
    }
    if (type == "scene") {
        return "Scenes";
    }
    if (type == "socket") {
        return "Sockets";
    }
    if (type == "energy") {
        return "Energy";
    }
    if (type == "universal") {
        return "Entities";
    }
    if (type == "motion") {
        return "Motion";
    }
    if (type == "illuminance") {
        return "Illuminance";
    }
    if (type == "server") {
        return "Servers";
    }
    if (type == "nas") {
        return "Storage";
    }
    if (type == "mini_player") {
        return "Players";
    }
    if (type == "electricity") {
        return "Power";
    }
    if (type == "router") {
        return "Network";
    }
    if (type == "water_purifier") {
        return "Water";
    }
    if (type == "daily_quote") {
        return "Quotes";
    }
    if (type == "max_player") {
        return "Players";
    }
    if (type == "script_panel") {
        return "Scripts";
    }
    if (type == "light_overview") {
        return "Lights";
    }
    if (type == "pve") {
        return "VMs";
    }
    if (type == "family") {
        return "Family";
    }
    if (type == "time") {
        return "Clock";
    }
    return type.c_str();
}

/* The bundled layout is authored for an 800x480 panel. Scale its fixed pixel
 * geometry to the active display so the same layout fills larger panels such
 * as the 1024x600 ESP32-P4 function EV board. At 800x480 the factor is 1 and
 * the geometry is left unchanged. */
void scale_to_display(LayoutConfig &cfg)
{
    const int32_t hor = lv_display_get_horizontal_resolution(lv_display_get_default());
    const int32_t ver = lv_display_get_vertical_resolution(lv_display_get_default());
    if (hor <= 0 || ver <= 0) {
        return;
    }
    const double sx = static_cast<double>(hor) / 800.0;
    const double sy = static_cast<double>(ver) / 480.0;
    const auto scale = [](int value, double factor) {
        return static_cast<int>(std::lround(value * factor));
    };
    cfg.sidebar_width = scale(cfg.sidebar_width, sx);
    cfg.header_height = scale(cfg.header_height, sy);
    cfg.grid.base_width = scale(cfg.grid.base_width, sx);
    cfg.grid.base_height = scale(cfg.grid.base_height, sy);
    cfg.grid.padding = scale(cfg.grid.padding, sx);
    cfg.grid.gap = scale(cfg.grid.gap, sx);
}

} // namespace

Panel::Panel(LayoutConfig config)
    : config_(std::move(config)), theme_(config_.theme), store_(),
      registry_(std::make_shared<CardRegistry>()), bridge_(store_, registry_), factory_()
{
    scale_to_display(config_);
    factory_.register_builtin_cards();
    for (const auto &room : config_.rooms) {
        for (const auto &card : room.cards) {
            store_.seed(card.entity_id, card.initial);
            for (const auto &member : card.members) {
                if (member.has_initial) {
                    store_.seed(member.entity_id, member.initial);
                }
            }
        }
    }
}

void Panel::style_nav(lv_obj_t *btn, bool active)
{
    lv_obj_set_style_bg_color(btn, theme_.color(active ? theme_.primary : theme_.card), 0);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, 0);
    lv_obj_t *label = lv_obj_get_child(btn, 0);
    lv_obj_set_style_text_color(label, theme_.color(active ? theme_.bg : theme_.text_sec), 0);
}

void Panel::nav_cb(lv_event_t *e)
{
    auto *self = static_cast<Panel *>(lv_event_get_user_data(e));
    lv_obj_t *btn = lv_event_get_target_obj(e);
    const int room = static_cast<int>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(btn)));
    if (room == self->active_room_.load() || room >= static_cast<int>(self->config_.rooms.size())) {
        return;
    }
    self->active_room_.store(room);
    lv_label_set_text(self->title_, self->config_.rooms[room].name.c_str());
    for (int i = 0; i < static_cast<int>(self->nav_.size()); ++i) {
        self->style_nav(self->nav_[i], i == room);
    }
    self->rebuild_tabs();
}

void Panel::style_tab(lv_obj_t *btn, bool active)
{
    lv_obj_set_style_bg_color(btn, theme_.color(active ? theme_.primary : theme_.card), 0);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, 0);
    lv_obj_t *label = lv_obj_get_child(btn, 0);
    lv_obj_set_style_text_color(label, theme_.color(active ? theme_.bg : theme_.text_sec), 0);
}

void Panel::tab_cb(lv_event_t *e)
{
    auto *self = static_cast<Panel *>(lv_event_get_user_data(e));
    lv_obj_t *btn = lv_event_get_target_obj(e);
    const int index = static_cast<int>(reinterpret_cast<intptr_t>(lv_obj_get_user_data(btn)));
    if (index == self->active_tab_ || index >= static_cast<int>(self->tabs_.size())) {
        return;
    }
    self->active_tab_ = index;
    for (int i = 0; i < static_cast<int>(self->tabs_.size()); ++i) {
        self->style_tab(self->tabs_[i], i == index);
    }
    self->rebuild_grid();
}

void Panel::update_clock()
{
    if (!clock_) {
        return;
    }
    /* Same wall-clock source as the super launcher status bar (system time kept
     * in sync by SNTP), so both clocks always agree. */
    const time_t now = time(nullptr);
    struct tm tm_buf;
    localtime_r(&now, &tm_buf);
    char text[8];
    strftime(text, sizeof(text), "%H:%M", &tm_buf);
    lv_label_set_text(clock_, text);
}

void Panel::set_link_state(bool visible, bool connected)
{
    link_state_.store(visible ? (connected ? 2 : 1) : 0, std::memory_order_relaxed);
}

void Panel::update_link()
{
    const uint8_t state = link_state_.load(std::memory_order_relaxed);
    if (!online_ || state == link_applied_) {
        return;
    }
    link_applied_ = state;
    if (state == 0) {
        lv_obj_add_flag(online_, LV_OBJ_FLAG_HIDDEN);
        return;
    }
    lv_obj_remove_flag(online_, LV_OBJ_FLAG_HIDDEN);
    const bool connected = state == 2;
    lv_label_set_text(online_, connected ? LV_SYMBOL_WIFI "  Online" : LV_SYMBOL_WIFI "  Offline");
    lv_obj_set_style_text_color(online_, theme_.color(connected ? theme_.success : theme_.text_ter), 0);
}

void Panel::clock_timer_cb(lv_timer_t *timer)
{
    auto *self = static_cast<Panel *>(lv_timer_get_user_data(timer));
    self->update_clock();
    self->update_link();
}

void Panel::rebuild_tabs()
{
    /* Second-level menu: "All" plus one tab per card category present in the
     * active room, derived from the JSON so no extra schema is required. */
    active_tab_ = 0;
    tabs_.clear();
    tab_types_.clear();
    lv_obj_clean(tabbar_);

    tab_types_.push_back("");
    const auto &room = config_.rooms[active_room_.load()];
    for (const auto &card : room.cards) {
        bool present = false;
        for (size_t i = 1; i < tab_types_.size(); ++i) {
            if (tab_types_[i] == card.type) {
                present = true;
                break;
            }
        }
        if (!present) {
            tab_types_.push_back(card.type);
        }
    }

    for (int i = 0; i < static_cast<int>(tab_types_.size()); ++i) {
        lv_obj_t *btn = lv_button_create(tabbar_);
        lv_obj_set_size(btn, LV_SIZE_CONTENT, 28);
        lv_obj_set_style_radius(btn, 14, 0);
        lv_obj_set_style_border_width(btn, 0, 0);
        lv_obj_set_style_pad_hor(btn, 12, 0);
        lv_obj_set_style_shadow_width(btn, 0, 0);
        lv_obj_t *label = lv_label_create(btn);
        lv_label_set_text(label, i == 0 ? "All" : category_label(tab_types_[i]));
        lv_obj_set_style_text_font(label, &lv_font_montserrat_12, 0);
        lv_obj_center(label);
        lv_obj_set_user_data(btn, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
        style_tab(btn, i == 0);
        lv_obj_add_event_cb(btn, &Panel::tab_cb, LV_EVENT_CLICKED, this);
        tabs_.push_back(btn);
    }
    rebuild_grid();
}

void Panel::rebuild_grid()
{
    /* All on the LVGL thread. Close the page modal before the cards it captured
     * are destroyed, then drop the registry so no in-flight async apply can
     * reach a card we are about to destroy. The grid is rebuilt filtered by
     * the active second-level tab. */
    close_active_modal();
    registry_->clear();
    cards_.clear();
    lv_obj_clean(grid_);

    std::string filter;
    if (active_tab_ > 0 && active_tab_ < static_cast<int>(tab_types_.size())) {
        filter = tab_types_[active_tab_];
    }
    const auto &cfg = config_.rooms[active_room_.load()];
    for (const auto &card_cfg : cfg.cards) {
        if (!filter.empty() && card_cfg.type != filter) {
            continue;
        }
        auto card = factory_.create(card_cfg, theme_, *registry_, store_);
        if (!card) {
            continue;
        }
        card->create(grid_, config_.grid);
        cards_.push_back(std::move(card));
    }
}

lv_obj_t *Panel::build(lv_obj_t *parent)
{
    theme_.build_styles();

    root_ = lv_obj_create(parent);
    mark_modal_page(root_);
    lv_obj_add_event_cb(root_, &Panel::page_delete_cb, LV_EVENT_DELETE, this);
    lv_obj_set_size(root_, LV_PCT(100), LV_PCT(100));
    lv_obj_set_style_bg_color(root_, theme_.color(theme_.bg), 0);
    lv_obj_set_style_bg_opa(root_, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(root_, 0, 0);
    lv_obj_set_style_pad_all(root_, 0, 0);
    lv_obj_set_style_radius(root_, 0, 0);
    lv_obj_remove_flag(root_, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(root_, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_layout(root_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(root_, LV_FLEX_FLOW_ROW);

    /* Sidebar */
    lv_obj_t *side = lv_obj_create(root_);
    lv_obj_set_size(side, config_.sidebar_width, LV_PCT(100));
    lv_obj_remove_flag(side, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_bg_color(side, theme_.color(theme_.card), 0);
    lv_obj_set_style_bg_opa(side, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(side, 1, 0);
    lv_obj_set_style_border_side(side, LV_BORDER_SIDE_RIGHT, 0);
    lv_obj_set_style_border_color(side, theme_.color(theme_.border), 0);
    lv_obj_set_style_radius(side, 0, 0);
    lv_obj_set_style_pad_all(side, 12, 0);
    lv_obj_set_style_pad_row(side, 6, 0);
    lv_obj_remove_flag(side, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_layout(side, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(side, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *brand = lv_label_create(side);
    lv_label_set_text(brand, config_.app_name.c_str());
    lv_obj_set_width(brand, LV_PCT(100));
    lv_label_set_long_mode(brand, LV_LABEL_LONG_WRAP);
    lv_obj_set_style_text_font(brand, &lv_font_montserrat_16, 0);
    lv_obj_set_style_text_color(brand, theme_.color(theme_.primary), 0);

    lv_obj_t *sub = lv_label_create(side);
    lv_label_set_text(sub, config_.subtitle.c_str());
    lv_obj_set_style_text_font(sub, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(sub, theme_.color(theme_.text_ter), 0);

    lv_obj_t *spacer = lv_obj_create(side);
    flat(spacer);
    lv_obj_set_size(spacer, LV_PCT(100), 8);

    for (int i = 0; i < static_cast<int>(config_.rooms.size()); ++i) {
        lv_obj_t *btn = lv_button_create(side);
        lv_obj_set_size(btn, LV_PCT(100), 44);
        lv_obj_set_style_radius(btn, 8, 0);
        lv_obj_set_style_border_width(btn, 0, 0);
        lv_obj_set_style_pad_left(btn, 12, 0);
        lv_obj_set_style_shadow_width(btn, 0, 0);
        lv_obj_t *label = lv_label_create(btn);
        lv_label_set_text(label, config_.rooms[i].name.c_str());
        lv_obj_set_style_text_font(label, &lv_font_montserrat_14, 0);
        lv_obj_set_width(label, LV_PCT(100));
        lv_label_set_long_mode(label, LV_LABEL_LONG_DOT);
        lv_obj_align(label, LV_ALIGN_LEFT_MID, 0, 0);
        lv_obj_set_user_data(btn, reinterpret_cast<void *>(static_cast<intptr_t>(i)));
        style_nav(btn, i == 0);
        lv_obj_add_event_cb(btn, &Panel::nav_cb, LV_EVENT_CLICKED, this);
        nav_.push_back(btn);
    }

    lv_obj_t *grow = lv_obj_create(side);
    flat(grow);
    lv_obj_set_size(grow, LV_PCT(100), 0);
    lv_obj_set_flex_grow(grow, 1);

    /* Wi-Fi link indicator: hidden until the watcher reports the service state,
     * then mirrors the super launcher (Online when connected, Offline when the
     * service runs without a connection, hidden otherwise). */
    online_ = lv_label_create(side);
    lv_obj_set_style_text_font(online_, &lv_font_montserrat_12, 0);
    lv_obj_add_flag(online_, LV_OBJ_FLAG_HIDDEN);
    link_applied_ = 0xFF;
    update_link();

    /* Content */
    lv_obj_t *content = lv_obj_create(root_);
    lv_obj_set_size(content, 0, LV_PCT(100));
    lv_obj_set_flex_grow(content, 1);
    lv_obj_set_style_bg_opa(content, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(content, 0, 0);
    lv_obj_set_style_pad_all(content, 0, 0);
    lv_obj_set_style_radius(content, 0, 0);
    lv_obj_remove_flag(content, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(content, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_layout(content, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(content, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *header = lv_obj_create(content);
    flat(header);
    lv_obj_set_size(header, LV_PCT(100), config_.header_height);
    lv_obj_set_style_pad_left(header, 20, 0);
    lv_obj_set_style_pad_right(header, 20, 0);
    lv_obj_set_layout(header, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(header, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);

    title_ = lv_label_create(header);
    lv_obj_set_user_data(title_, reinterpret_cast<void *>(kSmartHomeTitleTag));
    lv_label_set_text(title_, config_.rooms[0].name.c_str());
    lv_obj_set_style_text_font(title_, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_color(title_, theme_.color(theme_.text), 0);
    /* Ellipsize long room names instead of letting them run into the clock. */
    lv_obj_set_flex_grow(title_, 1);
    lv_obj_set_style_min_width(title_, 0, 0);
    lv_label_set_long_mode(title_, LV_LABEL_LONG_DOT);

    clock_ = lv_label_create(header);
    lv_obj_set_style_text_font(clock_, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_color(clock_, theme_.color(theme_.text_sec), 0);
    update_clock();
    /* One panel-lifetime timer (not per-card) drives the header clock on the LVGL
     * thread; teardown deletes it before the page objects are destroyed. */
    clock_timer_ = lv_timer_create(&Panel::clock_timer_cb, 1000, this);

    /* Second-level category tab bar (horizontal, scrolls when a room has many
     * categories). Sits between the header and the card grid. */
    tabbar_ = lv_obj_create(content);
    flat(tabbar_);
    lv_obj_set_size(tabbar_, LV_PCT(100), 36);
    lv_obj_set_style_pad_left(tabbar_, config_.grid.padding, 0);
    lv_obj_set_style_pad_right(tabbar_, config_.grid.padding, 0);
    lv_obj_set_style_pad_column(tabbar_, 8, 0);
    lv_obj_set_layout(tabbar_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(tabbar_, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(tabbar_, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_add_flag(tabbar_, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(tabbar_, LV_DIR_HOR);
    lv_obj_set_scrollbar_mode(tabbar_, LV_SCROLLBAR_MODE_OFF);
    lv_obj_remove_flag(tabbar_, LV_OBJ_FLAG_CLICKABLE);

    grid_ = lv_obj_create(content);
    lv_obj_set_user_data(grid_, reinterpret_cast<void *>(kSmartHomeGridTag));
    lv_obj_set_size(grid_, LV_PCT(100), 0);
    lv_obj_set_flex_grow(grid_, 1);
    lv_obj_set_style_bg_opa(grid_, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(grid_, 0, 0);
    lv_obj_set_style_radius(grid_, 0, 0);
    lv_obj_set_style_pad_all(grid_, config_.grid.padding, 0);
    lv_obj_set_style_pad_row(grid_, config_.grid.gap, 0);
    lv_obj_set_style_pad_column(grid_, config_.grid.gap, 0);
    lv_obj_set_scrollbar_mode(grid_, LV_SCROLLBAR_MODE_AUTO);
    lv_obj_set_layout(grid_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(grid_, LV_FLEX_FLOW_ROW_WRAP);
    /* Left-align every row: filtered second-level views often hold a single
     * card, which must sit at the left edge rather than float mid-panel. */
    lv_obj_set_flex_align(grid_, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);

    rebuild_tabs();
    return root_;
}

void Panel::tick()
{
    /* System app-task thread: only the thread-safe store and the AsyncBridge are
     * touched here. post_refresh takes the GUI lock only to queue lv_async_call. */
    const int room = active_room_.load();
    if (room < 0 || room >= static_cast<int>(config_.rooms.size())) {
        return;
    }
    ++tick_count_;
    for (const auto &card_cfg : config_.rooms[room].cards) {
        bool post = false;
        store_.update(card_cfg.entity_id, [&](EntityState & state) {
            const EntityState prev = state;
            if (card_cfg.type == "sensor") {
                state.value += (static_cast<int>(tick_count_ % 5) - 2) * 0.1;
                if (state.value < 0) {
                    state.value = 0;
                }
                state.history.push_back(state.value);
                if (state.history.size() > 8) {
                    state.history.erase(state.history.begin());
                }
            } else if (card_cfg.type == "media" && state.playing) {
                state.progress = (state.progress + 2) % 100;
            } else if (card_cfg.type == "socket") {
                if (state.on) {
                    state.value += (static_cast<int>(tick_count_ % 5) - 2) * 3.0;
                    if (state.value < 0) {
                        state.value = 0;
                    }
                } else {
                    state.value = 0;
                }
            } else if (card_cfg.type == "energy") {
                state.value += 0.1;
                state.history.push_back(state.value);
                if (state.history.size() > 8) {
                    state.history.erase(state.history.begin());
                }
            } else if (card_cfg.type == "motion") {
                state.on = (tick_count_ % 6) < 2;
            } else if (card_cfg.type == "illuminance") {
                state.value += (static_cast<int>(tick_count_ % 5) - 2) * 15.0;
                if (state.value < 0) {
                    state.value = 0;
                } else if (state.value > 1000) {
                    state.value = 1000;
                }
            } else if (card_cfg.type == "server") {
                if (state.on) {
                    state.value += (static_cast<int>(tick_count_ % 5) - 2) * 4.0;
                    if (state.value < 0) {
                        state.value = 0;
                    } else if (state.value > 100) {
                        state.value = 100;
                    }
                } else {
                    state.value = 0;
                }
            } else if (card_cfg.type == "nas") {
                state.percent += (static_cast<int>(tick_count_ % 7) - 3);
                if (state.percent < 0) {
                    state.percent = 0;
                } else if (state.percent > 100) {
                    state.percent = 100;
                }
                state.value = state.percent * 0.08;
            } else if (card_cfg.type == "mini_player" && state.playing) {
                state.progress = (state.progress + 3) % 100;
            } else if (card_cfg.type == "max_player" && state.playing) {
                state.progress = (state.progress + 2) % 100;
            } else if (card_cfg.type == "electricity") {
                state.value += (static_cast<int>(tick_count_ % 5) - 2) * 25.0;
                if (state.value < 0) {
                    state.value = 0;
                } else if (state.value > 3000) {
                    state.value = 3000;
                }
                state.voltage = 220.0 + (static_cast<int>(tick_count_ % 3) - 1) * 2.0;
                state.current = state.voltage > 0 ? state.value / state.voltage : 0.0;
            } else if (card_cfg.type == "router") {
                if (state.on) {
                    state.value += 0.1;
                    state.percent += (static_cast<int>(tick_count_ % 5) - 2) * 3;
                    if (state.percent < 0) {
                        state.percent = 0;
                    } else if (state.percent > 100) {
                        state.percent = 100;
                    }
                }
            } else if (card_cfg.type == "water_purifier") {
                state.value += (static_cast<int>(tick_count_ % 5) - 2) * 2.0;
                if (state.value < 0) {
                    state.value = 0;
                }
                if (tick_count_ % 10 == 0 && state.percent > 0) {
                    --state.percent;
                }
            }
            /* Change-driven refresh: only marshal a redraw when the simulated state
             * actually changed, avoiding a redundant store write + lv_async_call +
             * LVGL repaint per idle card every tick. The clock is exempt because it
             * recomputes from the system wall clock in on_state and needs the
             * periodic kick even though its seeded state never changes. */
            post = card_cfg.type == "time" || state != prev;
        });
        if (post) {
            bridge_.post_refresh(card_cfg.entity_id);
        }
    }
}

void Panel::page_delete_cb(lv_event_t *e)
{
    auto *self = static_cast<Panel *>(lv_event_get_user_data(e));
    /* LV_EVENT_DELETE runs before children are freed. Stop the clock and drop
     * subscriptions here so a queued timer or feed callback cannot touch them.
     * Styles stay alive until teardown(), after the object tree is gone. */
    close_active_modal();
    self->deactivate();
}

void Panel::deactivate()
{
    if (clock_timer_ != nullptr) {
        lv_timer_delete(clock_timer_);
        clock_timer_ = nullptr;
    }
    clock_ = nullptr;
    if (registry_) {
        registry_->active.store(false);
        registry_->clear();
    }
}

void Panel::teardown()
{
    deactivate();
    online_ = nullptr;
    cards_.clear();
    theme_.reset_styles();
    root_ = nullptr;
    grid_ = nullptr;
    title_ = nullptr;
    nav_.clear();
    tabbar_ = nullptr;
    tabs_.clear();
    tab_types_.clear();
    active_tab_ = 0;
}

} // namespace esp_brookesia::app::smart_home
