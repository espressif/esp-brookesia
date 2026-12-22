/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <expected>
#include <string>
#include <vector>

#include "entity_store.hpp"
#include "theme.hpp"

namespace esp_brookesia::app::smart_home {

/* One fire-and-forget script trigger rendered by ScriptPanelCard. */
struct ScriptItem {
    std::string entity_id;
    std::string name;
};

/* One entity referenced by a multi-entity card. name is the display label; the
 * card subscribes to entity_id and reads its live state from the store. An
 * optional inline initial state lets an aggregation card seed members that are
 * not themselves cards (e.g. PVE virtual machines, family persons); when absent
 * the member is expected to be seeded by its own card. */
struct EntityRef {
    std::string entity_id;
    std::string name;
    EntityState initial;
    bool has_initial = false;
};

/* A named group of entities rendered by the UniversalCard grouping form. */
struct EntityGroup {
    std::string name;
    std::vector<EntityRef> entities;
};

struct CardConfig {
    std::string type;
    int span = 1;
    std::string title;
    std::string entity_id;
    std::string icon;
    EntityState initial;
    std::vector<ScriptItem> scripts;
    /* Extra entities this card subscribes to (multi-entity aggregation). The
     * grouping form below also flattens its entities into this list so the base
     * card registers every member for refresh. */
    std::vector<EntityRef> members;
    std::vector<EntityGroup> groups;
};

struct RoomConfig {
    std::string id;
    std::string name;
    std::vector<CardConfig> cards;
};

struct GridConfig {
    int padding = 16;
    int gap = 12;
    int base_width = 303;
    int base_height = 120;
};

struct LayoutConfig {
    std::string app_name = "SMART HOME";
    std::string subtitle = "Smart Home";
    int sidebar_width = 150;
    int header_height = 48;
    Theme theme;
    GridConfig grid;
    std::vector<RoomConfig> rooms;
};

/* Parse the dashboard layout once. A user override staged on LittleFS takes
 * precedence; otherwise the firmware-embedded default (generated from
 * package/res/layout.json) is used. Parsing happens a single time at app start,
 * never on the render path. */
std::expected<LayoutConfig, std::string> load_layout_config();

} // namespace esp_brookesia::app::smart_home
