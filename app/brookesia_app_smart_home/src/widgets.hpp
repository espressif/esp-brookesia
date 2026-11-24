/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "card.hpp"

namespace esp_brookesia::app::smart_home {

/* Short press toggles; long press opens a brightness / colour-temperature modal. */
class LightCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_POWER;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    void open_modal();
    static void card_click_cb(lv_event_t *e);
    static void long_press_cb(lv_event_t *e);
    static void brightness_cb(lv_event_t *e);
    static void color_temp_cb(lv_event_t *e);
    lv_obj_t *state_label_ = nullptr;
    lv_obj_t *brightness_label_ = nullptr;
    lv_obj_t *brightness_slider_ = nullptr;
};

/* Inline +/- quick adjust; long press opens an lv_arc (16..30) + mode modal. */
class ClimateCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_LOOP;
    }

private:
    void open_modal();
    static void adjust_cb(lv_event_t *e);
    static void long_press_cb(lv_event_t *e);
    static void arc_cb(lv_event_t *e);
    static void mode_cb(lv_event_t *e);
    lv_obj_t *temp_label_ = nullptr;
    lv_obj_t *mode_label_ = nullptr;
    lv_obj_t *minus_ = nullptr;
};

/* Span-2 wide card: track / artist, progress bar and play-pause / next controls. */
class MediaCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_PLAY;
    }

private:
    static void play_cb(lv_event_t *e);
    static void prev_cb(lv_event_t *e);
    static void next_cb(lv_event_t *e);
    lv_obj_t *track_label_ = nullptr;
    lv_obj_t *artist_label_ = nullptr;
    lv_obj_t *progress_ = nullptr;
    lv_obj_t *play_glyph_ = nullptr;
    lv_obj_t *play_text_ = nullptr;
};

/* Big reading plus an lv_chart trend fed by the periodic entity feed. */
class SensorCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override;
    uint32_t accent() const override
    {
        return theme_.success;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *chart_ = nullptr;
    lv_chart_series_t *series_ = nullptr;
};

/* Cover position slider 0..100. */
class CurtainCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_UP;
    }

private:
    static void slider_cb(lv_event_t *e);
    lv_obj_t *pct_label_ = nullptr;
    lv_obj_t *slider_ = nullptr;
};

/* Self-drawn condition icon (sun / cloud / rain / snow / fog) beside a
 * temperature / humidity / AQI / wind summary. The icon is clean-room LVGL
 * vector art switched by the condition string, so no image asset is needed. */
class WeatherCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_IMAGE;
    }

private:
    void render_icon(const std::string &condition);
    lv_obj_t *icon_box_ = nullptr;
    lv_obj_t *temp_label_ = nullptr;
    lv_obj_t *cond_label_ = nullptr;
    lv_obj_t *hum_label_ = nullptr;
    lv_obj_t *aqi_label_ = nullptr;
    lv_obj_t *wind_label_ = nullptr;
    std::string last_condition_;
    /* lv_line keeps the point-array pointer, so the ray / drop coordinates live
     * as members rather than locals. */
    lv_point_precise_t sun_rays_[8][2] = {};
    lv_point_precise_t rain_drops_[3][2] = {};
};

/* One-tap scene activation. */
class SceneCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_OK;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    static void activate_cb(lv_event_t *e);
    lv_obj_t *status_label_ = nullptr;
};

/* Smart plug: whole-card tap toggles; live power readout plus a thin load bar. */
class SocketCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_CHARGE;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    static void card_click_cb(lv_event_t *e);
    lv_obj_t *state_label_ = nullptr;
    lv_obj_t *power_label_ = nullptr;
    lv_obj_t *power_bar_ = nullptr;
};

/* Span-2 energy summary: big total reading plus an hourly consumption bar chart. */
class EnergyCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_CHARGE;
    }
    uint32_t accent() const override
    {
        return theme_.success;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *chart_ = nullptr;
    lv_chart_series_t *series_ = nullptr;
};

/* Generic JSON-driven card: a configurable icon plus a value/unit reading and an
 * optional on/off tap. Renders any entity without writing new C++ — the
 * secondary-development showcase. */
/* Dual-form universal card. With no groups[] it renders a single subscribed
 * entity (large value + ON/OFF, whole-card toggle). With groups[] it renders the
 * grouping form: named groups of entity items, each pulling live state
 * from the store; switch/light items toggle on tap, sensors are read-only. This
 * is the multi-entity aggregation form (one card subscribing to many entities). */
class UniversalCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override;
    uint32_t accent() const override
    {
        if (!cfg_.groups.empty()) {
            return theme_.primary;
        }
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    static void card_click_cb(lv_event_t *e);
    static void item_click_cb(lv_event_t *e);
    void build_groups(lv_obj_t *body);
    void render_groups();
    struct GroupItem {
        std::string entity_id;
        bool toggleable = false;
        lv_obj_t *icon = nullptr;
        lv_obj_t *value = nullptr;
    };
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *status_label_ = nullptr;
    std::vector<GroupItem> group_items_;
};

/* Span-2 light overview: a compact list of room lights aggregated from members[],
 * each row tap-toggles via the multi-subscriber registry. The list form needs no
 * floor-plan asset; the faithful positioned floor-plan form is deferred. */
class LightOverviewCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_HOME;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    static void row_click_cb(lv_event_t *e);
    void render_rows();
    struct LightRow {
        std::string entity_id;
        lv_obj_t *icon = nullptr;
        lv_obj_t *value = nullptr;
    };
    std::vector<LightRow> rows_;
};

/* Read-only binary presence: a large Detected/Clear word over a caption. */
class MotionCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_BELL;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    lv_obj_t *status_label_ = nullptr;
};

/* Lux reading plus a read-only 270-degree arc gauge (0..1000 lx). */
class IlluminanceCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_EYE_OPEN;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *arc_ = nullptr;
};

/* Read-only server health: Online/Offline + CPU readout over a load bar. */
class ServerCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_DRIVE;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.success : theme_.off;
    }

private:
    lv_obj_t *status_label_ = nullptr;
    lv_obj_t *cpu_label_ = nullptr;
    lv_obj_t *cpu_bar_ = nullptr;
};

/* Read-only NAS storage: used-percent headline + capacity caption over a bar. */
class NasCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_SD_CARD;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *caption_label_ = nullptr;
    lv_obj_t *used_bar_ = nullptr;
};

/* Compact span-1 media player: track / artist / progress + one play-pause button. */
class MiniPlayerCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_AUDIO;
    }
    uint32_t accent() const override
    {
        return state_.playing ? theme_.primary : theme_.off;
    }

private:
    static void play_cb(lv_event_t *e);
    lv_obj_t *track_label_ = nullptr;
    lv_obj_t *artist_label_ = nullptr;
    lv_obj_t *progress_ = nullptr;
    lv_obj_t *play_glyph_ = nullptr;
};

/* Read-only electricity monitor: power headline + voltage/current row + load bar. */
class ElectricityCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_CHARGE;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *va_label_ = nullptr;
    lv_obj_t *power_bar_ = nullptr;
};

/* Read-only router health: Online/Offline + uptime readout over a load bar. */
class RouterCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_WIFI;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.success : theme_.off;
    }

private:
    lv_obj_t *status_label_ = nullptr;
    lv_obj_t *uptime_label_ = nullptr;
    lv_obj_t *load_bar_ = nullptr;
};

/* Read-only water purifier: TDS headline + filter-life caption over a filter bar. */
class WaterPurifierCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_TINT;
    }
    uint32_t accent() const override
    {
        return state_.on ? theme_.primary : theme_.off;
    }

private:
    lv_obj_t *value_label_ = nullptr;
    lv_obj_t *filter_label_ = nullptr;
    lv_obj_t *filter_bar_ = nullptr;
};

/* Span-2 daily quote: wrapped quote text over an author caption. Reuses the
 * track / artist fields as quote content / author. */
class DailyQuoteCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_EDIT;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    lv_obj_t *quote_label_ = nullptr;
    lv_obj_t *author_label_ = nullptr;
};

/* Span-2 premium player: cover-art placeholder + track / artist + prev / play /
 * next transport and an inline volume slider. */
class MaxPlayerCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_PLAY;
    }
    uint32_t accent() const override
    {
        return state_.playing ? theme_.primary : theme_.off;
    }

private:
    static void play_cb(lv_event_t *e);
    static void prev_cb(lv_event_t *e);
    static void next_cb(lv_event_t *e);
    static void volume_cb(lv_event_t *e);
    lv_obj_t *track_label_ = nullptr;
    lv_obj_t *artist_label_ = nullptr;
    lv_obj_t *play_glyph_ = nullptr;
    lv_obj_t *volume_slider_ = nullptr;
};

/* Span-2 script trigger panel: a row of fire-and-forget buttons built from the
 * config scripts[] array. Tapping a button highlights it and reports the last
 * run script; scripts are momentary triggers, so no per-entity subscription or
 * timer is needed. */
class ScriptPanelCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_LIST;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    static void script_click_cb(lv_event_t *e);
    lv_obj_t *buttons_row_ = nullptr;
    lv_obj_t *status_label_ = nullptr;
};

/* Span-2 PVE virtual-machine monitor: a read-only list of VMs aggregated from
 * members[], each row showing running state and CPU load. Members carry inline
 * initial state so they need not be separate cards (start/stop actions need a
 * real backend and are deferred). */
class PveCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_DRIVE;
    }

private:
    void render_rows();
    struct VmRow {
        std::string entity_id;
        lv_obj_t *icon = nullptr;
        lv_obj_t *cpu = nullptr;
        lv_obj_t *status = nullptr;
    };
    std::vector<VmRow> rows_;
};

/* Span-2 family presence: a read-only list of persons aggregated from members[],
 * each row showing Home/Away. Members carry inline initial state (avatars need
 * image assets, deferred). */
class FamilyCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_HOME;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    void render_rows();
    struct PersonRow {
        std::string entity_id;
        lv_obj_t *icon = nullptr;
        lv_obj_t *status = nullptr;
    };
    std::vector<PersonRow> rows_;
};

/* Software-clock demo: a self-drawn analog face (ring, cardinal ticks, three
 * lv_line hands) beside a running HH:MM:SS headline and weekday / date caption.
 * The demo build has no RTC or NTP, so the time is a seeded base epoch (layout
 * "value") advanced by monotonic boot time and refreshed on the periodic feed
 * tick — no per-card timer. A lunar-calendar form needs a backend algorithm and
 * is deferred. lv_line keeps the point-array pointer, so the hand
 * coordinate arrays are stored as members. */
class TimeCard final : public BaseCard {
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;
    const char *symbol() const override
    {
        return LV_SYMBOL_LOOP;
    }
    uint32_t accent() const override
    {
        return theme_.primary_light;
    }

private:
    lv_obj_t *face_ = nullptr;
    lv_obj_t *hour_hand_ = nullptr;
    lv_obj_t *min_hand_ = nullptr;
    lv_obj_t *sec_hand_ = nullptr;
    lv_obj_t *time_label_ = nullptr;
    lv_obj_t *date_label_ = nullptr;
    lv_point_precise_t hour_pts_[2] = {};
    lv_point_precise_t min_pts_[2] = {};
    lv_point_precise_t sec_pts_[2] = {};
};

} // namespace esp_brookesia::app::smart_home
