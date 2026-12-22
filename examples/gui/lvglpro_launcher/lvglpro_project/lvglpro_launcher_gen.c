/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file lvglpro_launcher_gen.c
 */

#include "lvglpro_launcher_gen.h"

static uint32_t lvglpro_launcher_target = LVGLPRO_LAUNCHER_COMPILE_TARGET;

lv_subject_t subject_temp;
lv_subject_t subject_humidity;
lv_subject_t subject_brightness;
lv_subject_t subject_volume;
lv_subject_t subject_lights;
lv_subject_t subject_fan;
lv_subject_t subject_air;
lv_subject_t subject_eco;
lv_subject_t subject_boost;
lv_subject_t subject_scene;
static char subject_scene_buf[32];
static char subject_scene_prev_buf[32];

const void *img_logo = NULL;

void lvglpro_launcher_init_gen(const char *asset_path)
{
    (void)asset_path;

    lv_subject_init_int(&subject_temp, 24);
    lv_subject_set_min_value_int(&subject_temp, 16);
    lv_subject_set_max_value_int(&subject_temp, 32);

    lv_subject_init_int(&subject_humidity, 58);
    lv_subject_set_min_value_int(&subject_humidity, 30);
    lv_subject_set_max_value_int(&subject_humidity, 80);

    lv_subject_init_int(&subject_brightness, 70);
    lv_subject_set_min_value_int(&subject_brightness, 10);
    lv_subject_set_max_value_int(&subject_brightness, 100);

    lv_subject_init_int(&subject_volume, 35);
    lv_subject_set_min_value_int(&subject_volume, 0);
    lv_subject_set_max_value_int(&subject_volume, 100);

    lv_subject_init_int(&subject_lights, 1);
    lv_subject_set_min_value_int(&subject_lights, 0);
    lv_subject_set_max_value_int(&subject_lights, 1);

    lv_subject_init_int(&subject_fan, 45);
    lv_subject_set_min_value_int(&subject_fan, 0);
    lv_subject_set_max_value_int(&subject_fan, 100);

    lv_subject_init_int(&subject_air, 42);
    lv_subject_set_min_value_int(&subject_air, 0);
    lv_subject_set_max_value_int(&subject_air, 100);

    lv_subject_init_int(&subject_eco, 1);
    lv_subject_set_min_value_int(&subject_eco, 0);
    lv_subject_set_max_value_int(&subject_eco, 1);

    lv_subject_init_int(&subject_boost, 0);
    lv_subject_set_min_value_int(&subject_boost, 0);
    lv_subject_set_max_value_int(&subject_boost, 1);

    lv_subject_init_string(&subject_scene, subject_scene_buf,
                           subject_scene_prev_buf, sizeof(subject_scene_buf),
                           "Ambient");

    img_logo = &img_logo_data;
}

void lvglpro_launcher_set_target(uint32_t target)
{
    lvglpro_launcher_target = target;
}

uint32_t lvglpro_launcher_get_target(void)
{
    return lvglpro_launcher_target;
}

bool lvglpro_launcher_check_target(uint32_t target)
{
    return (lvglpro_launcher_target & target) ? true : false;
}
