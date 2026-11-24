/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "card_factory.hpp"

#include "private/utils.hpp"
#include "widgets.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

template <typename T>
std::unique_ptr<BaseCard> make_card(const CardConfig &cfg, Theme &theme, CardRegistry &registry,
                                    EntityStateStore &store)
{
    return std::make_unique<T>(cfg, theme, registry, store);
}

} // namespace

void CardFactory::register_type(std::string_view type, Creator creator)
{
    creators_[std::string(type)] = creator;
}

void CardFactory::register_builtin_cards()
{
    register_type("light", &make_card<LightCard>);
    register_type("climate", &make_card<ClimateCard>);
    register_type("media", &make_card<MediaCard>);
    register_type("sensor", &make_card<SensorCard>);
    register_type("curtain", &make_card<CurtainCard>);
    register_type("weather", &make_card<WeatherCard>);
    register_type("scene", &make_card<SceneCard>);
    register_type("socket", &make_card<SocketCard>);
    register_type("energy", &make_card<EnergyCard>);
    register_type("universal", &make_card<UniversalCard>);
    register_type("motion", &make_card<MotionCard>);
    register_type("illuminance", &make_card<IlluminanceCard>);
    register_type("server", &make_card<ServerCard>);
    register_type("nas", &make_card<NasCard>);
    register_type("mini_player", &make_card<MiniPlayerCard>);
    register_type("electricity", &make_card<ElectricityCard>);
    register_type("router", &make_card<RouterCard>);
    register_type("water_purifier", &make_card<WaterPurifierCard>);
    register_type("daily_quote", &make_card<DailyQuoteCard>);
    register_type("max_player", &make_card<MaxPlayerCard>);
    register_type("script_panel", &make_card<ScriptPanelCard>);
    register_type("light_overview", &make_card<LightOverviewCard>);
    register_type("pve", &make_card<PveCard>);
    register_type("family", &make_card<FamilyCard>);
    register_type("time", &make_card<TimeCard>);
}

std::unique_ptr<BaseCard> CardFactory::create(const CardConfig &cfg, Theme &theme,
                                              CardRegistry &registry, EntityStateStore &store) const
{
    const auto it = creators_.find(cfg.type);
    if (it == creators_.end()) {
        BROOKESIA_LOGW("Unknown card type '%1%' for entity '%2%'", cfg.type, cfg.entity_id);
        return nullptr;
    }
    return it->second(cfg, theme, registry, store);
}

} // namespace esp_brookesia::app::smart_home
