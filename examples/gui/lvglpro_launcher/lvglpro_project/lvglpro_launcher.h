/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file lvglpro_launcher.h
 */

#ifndef LVGLPRO_LAUNCHER_H
#define LVGLPRO_LAUNCHER_H

#ifdef __cplusplus
extern "C" {
#endif

#include "lvglpro_launcher_gen.h"

void lvglpro_launcher_init(const char *asset_path);

/* Event callbacks implemented in lvglpro_launcher.c (user code area). */
void go_analytics_cb(lv_event_t *e);
void go_home_cb(lv_event_t *e);
void scene_party_cb(lv_event_t *e);
void scene_movie_cb(lv_event_t *e);
void scene_focus_cb(lv_event_t *e);
void scene_sleep_cb(lv_event_t *e);

#ifdef __cplusplus
}
#endif

#endif /* LVGLPRO_LAUNCHER_H */
