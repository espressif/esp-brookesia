/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel_theme.h"

#include <cmath>
#include <cstddef>
#include <cstring>

namespace panel_theme {

namespace {

struct AccentEntry {
    Domain domain;
    uint32_t value;
};

/* Apple system colors (iOS light mode) per domain. */
constexpr AccentEntry kAccents[] = {
    {Domain::Light, 0xFF9F0A},    {Domain::Climate, 0x007AFF}, {Domain::Sensor, 0x32ADE6},
    {Domain::Cover, 0x5E5CE6},    {Domain::Fan, 0x0FB5A8},     {Domain::Media, 0xFF375F},
    {Domain::Security, 0xFF3B30}, {Domain::Scene, 0xAF52DE},   {Domain::Energy, 0x34C759},
    {Domain::Toggle, 0x8E8E93},   {Domain::Battery, 0x30D158}, {Domain::Person, 0x5E5CE6},
    {Domain::Neutral, 0x8E8E93},
};

struct DomainPrefix {
    const char *prefix;
    Domain domain;
};

constexpr DomainPrefix kDomainPrefixes[] = {
    {"light", Domain::Light},      {"climate", Domain::Climate}, {"sensor", Domain::Sensor},
    {"cover", Domain::Cover},      {"fan", Domain::Fan},         {"media", Domain::Media},
    {"alarm", Domain::Security},   {"security", Domain::Security}, {"scene", Domain::Scene},
    {"energy", Domain::Energy},    {"battery", Domain::Battery}, {"person", Domain::Person},
    {"toggle", Domain::Toggle}, {"switch", Domain::Toggle},
};

struct TypeEntry {
    TypeRole role;
    int size;
    const char *id;
};

constexpr TypeEntry kTypes[] = {
    {TypeRole::Display, 48, "panel.display"},   {TypeRole::Title, 20, "panel.title"},
    {TypeRole::Body, 17, "panel.body"},         {TypeRole::Label, 14, "panel.label"},
    {TypeRole::Caption, 12, "panel.caption"},   {TypeRole::IconSmall, 20, "panel.icon20"},
    {TypeRole::IconLarge, 28, "panel.icon28"},
};

constexpr int kTintPercent = 12;

uint8_t mix_channel(uint8_t accent_channel, uint8_t surface_channel)
{
    return static_cast<uint8_t>((accent_channel * kTintPercent + surface_channel * (100 - kTintPercent)) / 100);
}

double linearize(uint8_t channel)
{
    const double value = static_cast<double>(channel) / 255.0;
    return value <= 0.04045 ? value / 12.92 : std::pow((value + 0.055) / 1.055, 2.4);
}

double luminance(uint32_t rgb)
{
    const double r = linearize(static_cast<uint8_t>((rgb >> 16) & 0xFF));
    const double g = linearize(static_cast<uint8_t>((rgb >> 8) & 0xFF));
    const double b = linearize(static_cast<uint8_t>(rgb & 0xFF));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

} // namespace

uint32_t accent(Domain domain)
{
    for (const AccentEntry &entry : kAccents) {
        if (entry.domain == domain) {
            return entry.value;
        }
    }
    return kInk2;
}

uint32_t tint(Domain domain, bool on)
{
    if (!on) {
        return kSurface;
    }
    const uint32_t value = accent(domain);
    const uint32_t r = mix_channel(static_cast<uint8_t>((value >> 16) & 0xFF), 0xFF);
    const uint32_t g = mix_channel(static_cast<uint8_t>((value >> 8) & 0xFF), 0xFF);
    const uint32_t b = mix_channel(static_cast<uint8_t>(value & 0xFF), 0xFF);
    return (r << 16) | (g << 8) | b;
}

Domain domain_for(const char *entity_id)
{
    if (entity_id == nullptr) {
        return Domain::Neutral;
    }
    const char *dot = std::strchr(entity_id, '.');
    const std::size_t length = dot != nullptr ? static_cast<std::size_t>(dot - entity_id)
                               : std::strlen(entity_id);
    if (length == 0) {
        return Domain::Neutral;
    }
    for (const DomainPrefix &entry : kDomainPrefixes) {
        if (std::strlen(entry.prefix) == length && std::strncmp(entity_id, entry.prefix, length) == 0) {
            return entry.domain;
        }
    }
    return Domain::Neutral;
}

double contrast_ratio(uint32_t a, uint32_t b)
{
    const double la = luminance(a);
    const double lb = luminance(b);
    const double lighter = la > lb ? la : lb;
    const double darker = la > lb ? lb : la;
    return (lighter + 0.05) / (darker + 0.05);
}

int type_size(TypeRole role)
{
    for (const TypeEntry &entry : kTypes) {
        if (entry.role == role) {
            return entry.size;
        }
    }
    return 16;
}

TypeRole role_for_size(int32_t px)
{
    if (px >= 40) {
        return TypeRole::Display;
    }
    if (px >= 20) {
        return TypeRole::Title;
    }
    if (px >= 15) {
        return TypeRole::Body;
    }
    if (px >= 13) {
        return TypeRole::Label;
    }
    return TypeRole::Caption;
}

const char *font_id(TypeRole role)
{
    for (const TypeEntry &entry : kTypes) {
        if (entry.role == role) {
            return entry.id;
        }
    }
    return "panel.body";
}

} // namespace panel_theme
