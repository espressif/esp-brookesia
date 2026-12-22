/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
/**
 * @file lvglpro_launcher_gen.h
 *
 * Generated-code contract for the LVGL Pro demo UI.
 */

#ifndef LVGLPRO_LAUNCHER_GEN_H
#define LVGLPRO_LAUNCHER_GEN_H

#ifdef __cplusplus
extern "C" {
#endif

#ifdef LV_LVGL_H_INCLUDE_SIMPLE
#include "lvgl.h"
#else
#include "lvgl/lvgl.h"
#endif

void lvglpro_launcher_init_gen(const char *asset_path);
void lvglpro_launcher_set_target(uint32_t target);
uint32_t lvglpro_launcher_get_target(void);
bool lvglpro_launcher_check_target(uint32_t target);

#define LVGLPRO_LAUNCHER_TARGET_UNDEFINED (0 << 1)
#define LVGLPRO_LAUNCHER_TARGET_P4        (1 << 1)
#define LVGLPRO_LAUNCHER_TARGET_S31       (1 << 2)
#define LVGLPRO_LAUNCHER_TARGET_ALL       0x0FFFFFFF

#ifndef LVGLPRO_LAUNCHER_COMPILE_TARGET
#define LVGLPRO_LAUNCHER_COMPILE_TARGET LVGLPRO_LAUNCHER_TARGET_ALL
#endif

#define LVGLPRO_LAUNCHER_CHECK_COMPILE_TARGET(target) (LVGLPRO_LAUNCHER_COMPILE_TARGET & (target) ? 1 : 0)

/* Global subjects (LVGL 9.5 observer API). */
extern lv_subject_t subject_temp;
extern lv_subject_t subject_humidity;
extern lv_subject_t subject_brightness;
extern lv_subject_t subject_volume;
extern lv_subject_t subject_lights;
extern lv_subject_t subject_fan;
extern lv_subject_t subject_air;
extern lv_subject_t subject_eco;
extern lv_subject_t subject_boost;
extern lv_subject_t subject_scene;

/* Global image asset set by lvglpro_launcher_init_gen(). */
extern const lv_image_dsc_t img_logo_data;
extern const void *img_logo;

#include "screens/home/home_gen.h"
#include "screens/analytics/analytics_gen.h"

#ifdef __cplusplus
}
#endif

#endif /* LVGLPRO_LAUNCHER_GEN_H */
