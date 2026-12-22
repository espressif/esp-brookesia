/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * All user-visible copy for the launcher, in one place. Keeping it out of the
 * widget code means a locale pass touches exactly one header. Protocol
 * strings ("toggle", "set_level", ...) and entity-id prefixes ("light", ...)
 * are not copy and stay at their call sites.
 */
#pragma once

namespace panel_copy {

constexpr const char *kBack = "Back";
constexpr const char *kConfigure = "Configure";
constexpr const char *kDisplayName = "Display name";
constexpr const char *kEntityId = "Entity id";
constexpr const char *kIcon = "Icon";
constexpr const char *kChange = "Change";
constexpr const char *kApply = "Apply";
constexpr const char *kToggle = "Toggle";
constexpr const char *kDetails = "Details";
constexpr const char *kClose = "Close";
constexpr const char *kHistory = "History";
constexpr const char *kRunScene = "Run scene";
constexpr const char *kArmDisarm = "Arm / Disarm";

constexpr const char *kCool = "Cool";
constexpr const char *kHeat = "Heat";
constexpr const char *kAuto = "Auto";

constexpr const char *kValue = "Value";
constexpr const char *kSecondary = "Secondary";

constexpr const char *kOn = "On";
constexpr const char *kOff = "Off";
constexpr const char *kOffline = "Offline";
constexpr const char *kActive = "Active";
constexpr const char *kReady = "Ready";
constexpr const char *kPlaying = "Playing";
constexpr const char *kPaused = "Paused";
constexpr const char *kArmed = "Armed";
constexpr const char *kDisarmed = "Disarmed";
constexpr const char *kArm = "Arm";
constexpr const char *kDisarm = "Disarm";

constexpr const char *kCardFallback = "Card";
constexpr const char *kValuePlaceholder = "--";

constexpr const char *kHome = "Home";
constexpr const char *kAway = "Away";

/* State-line formats for the tile anatomy (value carried on line 2). */
constexpr const char *kFmtOnPercent = "On · %ld%%";
constexpr const char *kFmtPercent = "%ld%%";
constexpr const char *kFmtClimateState = "%s · %s";
constexpr const char *kFmtSensorAir = "%ld%% · %s°";
constexpr const char *kFmtTenthsDegree = "%s°";
constexpr const char *kFmtEnergy = "%ld kWh";
constexpr const char *kFmtAirQuality = "PM2.5 %ld";
constexpr const char *kFmtLux = "%ld lx";
constexpr const char *kRoomAll = "All";
constexpr const char *kCatLights = "Lights";
constexpr const char *kCatClimate = "Climate";
constexpr const char *kCatSensors = "Sensors";
constexpr const char *kCatMediaSec = "Media \xc2\xb7 Security";
constexpr const char *kCatEnergy = "Energy";
constexpr const char *kRoomLiving = "Living";
constexpr const char *kRoomBedroom = "Bedroom";
constexpr const char *kRoomUnassigned = "Unassigned";
constexpr const char *kManageRooms = "Manage Rooms";
constexpr const char *kAllDevices = "All Devices";
constexpr const char *kNavTop = "Top";
constexpr const char *kNavDevices = "Devices";
constexpr const char *kNavScene = "Scene";
constexpr const char *kNavSettings = "Settings";
constexpr const char *kNavMe = "Me";
constexpr const char *kFmtPlayingValue = "Playing · %ld";

/* "light · light.living_main" style meta line (config page, action sheet). */
constexpr const char *kMetaFormat = "%s  ·  %s";

} // namespace panel_copy
