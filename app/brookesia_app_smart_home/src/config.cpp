/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "config.hpp"

#include <cstdlib>
#include <fstream>
#include <sstream>

#include "cJSON.h"
#include "private/utils.hpp"

/* Generated at build time from package/res/layout.json (single source of truth
 * for the firmware-embedded default). */
extern const char smart_home_default_layout_json[];

namespace esp_brookesia::app::smart_home {
namespace {

constexpr const char *kOverridePath =
    "/littlefs/apps/brookesia.json.smart_home/res/layout.json";

std::string read_file(const char *path)
{
    std::ifstream stream(path, std::ios::binary);
    if (!stream) {
        return {};
    }
    std::ostringstream buffer;
    buffer << stream.rdbuf();
    return buffer.str();
}

const cJSON *item(const cJSON *obj, const char *key)
{
    return cJSON_GetObjectItemCaseSensitive(obj, key);
}

std::string get_str(const cJSON *obj, const char *key, const std::string &fallback)
{
    const cJSON *node = item(obj, key);
    if (cJSON_IsString(node) && node->valuestring) {
        return node->valuestring;
    }
    return fallback;
}

int get_int(const cJSON *obj, const char *key, int fallback)
{
    const cJSON *node = item(obj, key);
    return cJSON_IsNumber(node) ? static_cast<int>(node->valuedouble) : fallback;
}

double get_double(const cJSON *obj, const char *key, double fallback)
{
    const cJSON *node = item(obj, key);
    return cJSON_IsNumber(node) ? node->valuedouble : fallback;
}

bool get_bool(const cJSON *obj, const char *key, bool fallback)
{
    const cJSON *node = item(obj, key);
    if (cJSON_IsBool(node)) {
        return cJSON_IsTrue(node);
    }
    return fallback;
}

uint32_t get_color(const cJSON *obj, const char *key, uint32_t fallback)
{
    const cJSON *node = item(obj, key);
    if (!cJSON_IsString(node) || !node->valuestring) {
        return fallback;
    }
    const char *text = node->valuestring;
    if (*text == '#') {
        ++text;
    }
    char *end = nullptr;
    const unsigned long value = std::strtoul(text, &end, 16);
    if (end == text) {
        return fallback;
    }
    return static_cast<uint32_t>(value);
}

EntityState parse_state(const cJSON *card)
{
    EntityState state;
    state.on = get_bool(card, "on", false);
    state.brightness = get_int(card, "brightness", 0);
    state.color_temp = get_int(card, "color_temp", 0);
    state.setpoint = get_int(card, "setpoint", 22);
    state.mode = get_str(card, "mode", "auto");
    state.percent = get_int(card, "percent", 0);
    state.track = get_str(card, "track", "");
    state.artist = get_str(card, "artist", "");
    state.playing = get_bool(card, "playing", false);
    state.progress = get_int(card, "progress", 0);
    state.volume = get_int(card, "volume", 0);
    state.value = get_double(card, "value", 0);
    state.unit = get_str(card, "unit", "");
    state.voltage = get_double(card, "voltage", 0);
    state.current = get_double(card, "current", 0);
    state.temp = get_int(card, "temp", 0);
    state.condition = get_str(card, "condition", "");
    state.humidity = get_int(card, "humidity", 0);
    state.aqi = get_int(card, "aqi", 0);
    state.wind_bearing = get_int(card, "wind_bearing", 0);
    state.wind_speed = get_double(card, "wind_speed", 0);
    state.online = get_bool(card, "online", true);
    const cJSON *history = item(card, "history");
    if (cJSON_IsArray(history)) {
        const cJSON *point = nullptr;
        cJSON_ArrayForEach(point, history) {
            if (cJSON_IsNumber(point)) {
                state.history.push_back(point->valuedouble);
            }
        }
    }
    return state;
}

EntityRef parse_ref(const cJSON *node)
{
    EntityRef ref;
    ref.entity_id = get_str(node, "entity_id", "");
    ref.name = get_str(node, "name", ref.entity_id);
    const cJSON *initial = item(node, "initial");
    if (cJSON_IsObject(initial)) {
        ref.initial = parse_state(initial);
        ref.has_initial = true;
    }
    return ref;
}

CardConfig parse_card(const cJSON *card)
{
    CardConfig config;
    config.type = get_str(card, "type", "sensor");
    config.span = get_int(card, "span", 1);
    if (config.span < 1) {
        config.span = 1;
    }
    config.title = get_str(card, "title", config.type);
    config.entity_id = get_str(card, "entity_id", "");
    config.icon = get_str(card, "icon", "");
    config.initial = parse_state(card);
    const cJSON *scripts = item(card, "scripts");
    if (cJSON_IsArray(scripts)) {
        const cJSON *script = nullptr;
        cJSON_ArrayForEach(script, scripts) {
            ScriptItem entry;
            entry.entity_id = get_str(script, "entity_id", "");
            entry.name = get_str(script, "name", entry.entity_id);
            config.scripts.push_back(std::move(entry));
        }
    }
    const cJSON *members = item(card, "members");
    if (cJSON_IsArray(members)) {
        const cJSON *member = nullptr;
        cJSON_ArrayForEach(member, members) {
            EntityRef ref = parse_ref(member);
            if (!ref.entity_id.empty()) {
                config.members.push_back(std::move(ref));
            }
        }
    }
    const cJSON *groups = item(card, "groups");
    if (cJSON_IsArray(groups)) {
        const cJSON *group = nullptr;
        cJSON_ArrayForEach(group, groups) {
            EntityGroup grp;
            grp.name = get_str(group, "name", "");
            const cJSON *entities = item(group, "entities");
            if (cJSON_IsArray(entities)) {
                const cJSON *entity = nullptr;
                cJSON_ArrayForEach(entity, entities) {
                    EntityRef ref = parse_ref(entity);
                    if (!ref.entity_id.empty()) {
                        grp.entities.push_back(ref);
                        config.members.push_back(std::move(ref));
                    }
                }
            }
            config.groups.push_back(std::move(grp));
        }
    }
    return config;
}

RoomConfig parse_room(const cJSON *room)
{
    RoomConfig config;
    config.id = get_str(room, "id", "");
    config.name = get_str(room, "name", config.id);
    const cJSON *cards = item(room, "cards");
    if (cJSON_IsArray(cards)) {
        const cJSON *card = nullptr;
        cJSON_ArrayForEach(card, cards) {
            config.cards.push_back(parse_card(card));
        }
    }
    return config;
}

void parse_theme(const cJSON *root, Theme &theme)
{
    const cJSON *node = item(root, "theme");
    if (!cJSON_IsObject(node)) {
        return;
    }
    theme.bg = get_color(node, "bg_color", theme.bg);
    theme.card = get_color(node, "card_bg", theme.card);
    theme.border = get_color(node, "border", theme.border);
    theme.primary = get_color(node, "primary", theme.primary);
    theme.primary_light = get_color(node, "primary_light", theme.primary_light);
    theme.text = get_color(node, "text", theme.text);
    theme.text_sec = get_color(node, "text_sec", theme.text_sec);
    theme.text_ter = get_color(node, "text_ter", theme.text_ter);
    theme.success = get_color(node, "success", theme.success);
    theme.off = get_color(node, "off", theme.off);
    theme.card_radius = get_int(node, "card_radius", theme.card_radius);
    theme.card_opa = static_cast<lv_opa_t>(get_int(node, "card_opa", LV_OPA_COVER));
}

void parse_grid(const cJSON *root, GridConfig &grid)
{
    const cJSON *node = item(root, "grid");
    if (!cJSON_IsObject(node)) {
        return;
    }
    grid.padding = get_int(node, "padding", grid.padding);
    grid.gap = get_int(node, "gap", grid.gap);
    grid.base_width = get_int(node, "base_width", grid.base_width);
    grid.base_height = get_int(node, "base_height", grid.base_height);
}

/* Dev-facing sanity checks run once at parse time, never on the render path.
 * They warn rather than reject so one bad entry never blanks the dashboard; the
 * CardFactory still skips unknown card types at create time. */
void validate_layout(const LayoutConfig &config)
{
    const GridConfig &grid = config.grid;
    if (grid.base_width <= 0 || grid.base_height <= 0 || grid.gap < 0 || grid.padding < 0) {
        BROOKESIA_LOGW(
            "layout grid geometry invalid: base_width=%1% base_height=%2% gap=%3% padding=%4%",
            grid.base_width, grid.base_height, grid.gap, grid.padding
        );
    }
    if (config.sidebar_width <= 0) {
        BROOKESIA_LOGW("layout sidebar_width must be positive (got %1%)", config.sidebar_width);
    }
    if (config.header_height <= 0) {
        BROOKESIA_LOGW("layout header_height must be positive (got %1%)", config.header_height);
    }
    for (const auto &room : config.rooms) {
        if (room.cards.empty()) {
            BROOKESIA_LOGW("layout room '%1%' has no cards", room.name);
        }
        for (const auto &card : room.cards) {
            if (card.span > 2) {
                BROOKESIA_LOGW(
                    "card '%1%' span %2% exceeds the default 2-column grid and may overflow",
                    card.title, card.span
                );
            }
        }
    }
}

std::expected<LayoutConfig, std::string> parse_layout(const std::string &json)
{
    cJSON *root = cJSON_Parse(json.c_str());
    if (!root) {
        return std::unexpected("layout.json parse error");
    }
    LayoutConfig config;
    config.app_name = get_str(root, "app_name", config.app_name);
    config.subtitle = get_str(root, "subtitle", config.subtitle);
    config.sidebar_width = get_int(root, "sidebar_width", config.sidebar_width);
    config.header_height = get_int(root, "header_height", config.header_height);
    parse_theme(root, config.theme);
    parse_grid(root, config.grid);
    const cJSON *rooms = item(root, "rooms");
    if (cJSON_IsArray(rooms)) {
        const cJSON *room = nullptr;
        cJSON_ArrayForEach(room, rooms) {
            config.rooms.push_back(parse_room(room));
        }
    }
    cJSON_Delete(root);
    if (config.rooms.empty()) {
        return std::unexpected("layout.json has no rooms");
    }
    validate_layout(config);
    return config;
}

} // namespace

std::expected<LayoutConfig, std::string> load_layout_config()
{
    std::string json = read_file(kOverridePath);
    if (!json.empty()) {
        auto config = parse_layout(json);
        if (config) {
            BROOKESIA_LOGI("Smart Home layout loaded from LittleFS override");
            return config;
        }
        BROOKESIA_LOGW("LittleFS layout override invalid, using embedded default");
    }
    return parse_layout(smart_home_default_layout_json);
}

} // namespace esp_brookesia::app::smart_home
