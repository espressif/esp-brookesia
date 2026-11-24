/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>

#include "card.hpp"
#include "config.hpp"

namespace esp_brookesia::app::smart_home {

/* Maps a layout.json card "type" to a native BaseCard subclass. Adding a new
 * card type is a BaseCard subclass plus one register_type() call. */
class CardFactory {
public:
    using Creator = std::unique_ptr<BaseCard> (*)(const CardConfig &, Theme &, CardRegistry &,
                                                 EntityStateStore &);

    void register_type(std::string_view type, Creator creator);
    std::unique_ptr<BaseCard> create(const CardConfig &cfg, Theme &theme, CardRegistry &registry,
                                     EntityStateStore &store) const;
    void register_builtin_cards();

private:
    std::unordered_map<std::string, Creator> creators_;
};

} // namespace esp_brookesia::app::smart_home
