/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include <cstdint>

/* Phone-style room dropdown (demo5): a right-anchored sheet listing every
 * room page with its device count, plus Manage Rooms / All Devices rows.
 * select_cb fires with the chosen page index (All Devices = page 0);
 * manage_cb fires for the Manage Rooms row. The sheet closes itself
 * before either callback runs. */
void panel_room_sheet_open(void (*select_cb)(uint8_t page, void *ctx),
                           void (*manage_cb)(void *ctx), void *ctx, uint8_t current_room);
void panel_room_sheet_close();
