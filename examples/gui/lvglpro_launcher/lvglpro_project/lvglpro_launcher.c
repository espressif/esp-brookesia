/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file lvglpro_launcher.c
 *
 * User code area preserved across LVGL Pro code exports.
 * Demonstrates live subject updates, scene presets and screen navigation on
 * top of the generated UI (home + analytics screens).
 */

#include "lvglpro_launcher.h"

static void env_timer_cb(lv_timer_t *timer)
{
    (void)timer;
    static const int32_t temp_cycle[] = {24, 25, 26, 25, 23, 22, 23, 24};
    static const int32_t hum_cycle[] = {58, 60, 59, 57, 56, 58, 61, 59};
    static uint32_t idx = 0;

    idx = (idx + 1) % (sizeof(temp_cycle) / sizeof(temp_cycle[0]));
    lv_subject_set_int(&subject_temp, temp_cycle[idx]);
    lv_subject_set_int(&subject_humidity, hum_cycle[idx]);
}

static void show_scene_status(const char *text)
{
    lv_subject_copy_string(&subject_scene, text);
}

void scene_party_cb(lv_event_t *e)
{
    (void)e;
    lv_subject_set_int(&subject_brightness, 90);
    lv_subject_set_int(&subject_volume, 75);
    lv_subject_set_int(&subject_lights, 1);
    show_scene_status("Party");
}

void scene_movie_cb(lv_event_t *e)
{
    (void)e;
    lv_subject_set_int(&subject_brightness, 30);
    lv_subject_set_int(&subject_volume, 55);
    lv_subject_set_int(&subject_lights, 1);
    show_scene_status("Movie");
}

void scene_focus_cb(lv_event_t *e)
{
    (void)e;
    lv_subject_set_int(&subject_brightness, 85);
    lv_subject_set_int(&subject_volume, 15);
    lv_subject_set_int(&subject_lights, 1);
    show_scene_status("Focus");
}

void scene_sleep_cb(lv_event_t *e)
{
    (void)e;
    lv_subject_set_int(&subject_brightness, 15);
    lv_subject_set_int(&subject_volume, 5);
    lv_subject_set_int(&subject_lights, 0);
    show_scene_status("Sleep");
}

void go_analytics_cb(lv_event_t *e)
{
    (void)e;
    lv_obj_t *screen = analytics_create();
    lv_screen_load_anim(screen, LV_SCREEN_LOAD_ANIM_MOVE_LEFT, 250, 0, true);
}

void go_home_cb(lv_event_t *e)
{
    (void)e;
    lv_obj_t *screen = home_create();
    lv_screen_load_anim(screen, LV_SCREEN_LOAD_ANIM_MOVE_RIGHT, 250, 0, true);
}

void lvglpro_launcher_init(const char *asset_path)
{
    lvglpro_launcher_init_gen(asset_path);

    lv_timer_create(env_timer_cb, 2500, NULL);
}
