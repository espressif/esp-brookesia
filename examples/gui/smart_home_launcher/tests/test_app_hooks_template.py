# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Self-contained verification for user/app_hooks.cpp (--hooks-template)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

EXAMPLE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = EXAMPLE_DIR.parent.parent.parent
HOOKS_SRC = EXAMPLE_DIR / "user" / "app_hooks.cpp"
HOOKS_HDR = EXAMPLE_DIR / "user" / "app_hooks.h"
DESIGN_7SCREEN_ROOT = EXAMPLE_DIR / "ui" / "layout" / "smart_home_7screen" / "root.json"
CODEGEN_ROOT = REPO_ROOT / "tools" / "jsonui_codegen"


_STUB_HEADERS: dict[str, str] = {
    "lvgl.h": r"""
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct _lv_obj_t lv_obj_t;
typedef struct _lv_event_t { lv_obj_t *target; void *user_data; } lv_event_t;
typedef struct _lv_event_dsc_t { void *user_data; } lv_event_dsc_t;
typedef struct _lv_timer_t { int dummy; } lv_timer_t;
typedef struct { int32_t x, y; } lv_point_t;
typedef struct { int32_t x1, y1, x2, y2; } lv_area_t;
typedef struct { lv_point_t pt; } lv_indev_t;
typedef struct { int dummy; } lv_obj_class_t;
typedef struct { uint32_t hex; } lv_color_t;
typedef struct { int dummy; } lv_font_t;
typedef uint32_t lv_event_code_t;
typedef uint32_t lv_state_t;
typedef uint32_t lv_part_t;
typedef uint32_t lv_style_selector_t;
typedef uint8_t lv_opa_t;
typedef int lv_anim_enable_t;
typedef int lv_flex_flow_t;
typedef int lv_flex_align_t;
typedef int lv_obj_flag_t;
typedef int lv_text_align_t;
typedef void (*lv_event_cb_t)(lv_event_t *);
typedef void (*lv_timer_cb_t)(lv_timer_t *);
typedef struct {
    lv_event_cb_t cb;
    lv_event_code_t code;
    void *user_data;
} stub_event_entry_t;
struct _lv_obj_t {
    int dummy;
    uint32_t state;
    int32_t val;
    void *ud;
    char text[64];
    const lv_obj_class_t *cls;
    uint32_t flags;
    int32_t min_val;
    int32_t max_val;
    int32_t ext_click_area;
    lv_area_t coords;
    lv_obj_t *children[8];
    uint32_t child_count;
    stub_event_entry_t events[16];
    uint32_t event_count;
};
extern const lv_obj_class_t lv_bar_class;
extern const lv_obj_class_t lv_button_class;
extern lv_indev_t *g_stub_indev;
#define LV_EVENT_CLICKED 1
#define LV_EVENT_VALUE_CHANGED 2
#define LV_EVENT_PRESSED 3
#define LV_EVENT_PRESSING 9
#define LV_EVENT_FOCUSED 4
#define LV_EVENT_DEFOCUSED 5
#define LV_EVENT_READY 6
#define LV_EVENT_CANCEL 7
#define LV_EVENT_DELETE 8
#define LV_STATE_CHECKED 1
#define LV_STATE_DISABLED 2
#define LV_STATE_PRESSED 4
#define LV_STATE_FOCUSED 8
#define LV_PART_MAIN 0
#define LV_PART_INDICATOR 1
#define LV_PART_KNOB 2
#define LV_PART_ITEMS 4
#define LV_PART_CURSOR 8
#define LV_OPA_COVER 255
#define LV_OPA_80 204
#define LV_OPA_70 178
#define LV_OPA_TRANSP 0
#define LV_ANIM_OFF 0
#define LV_FLEX_FLOW_ROW 0
#define LV_FLEX_FLOW_COLUMN 1
#define LV_FLEX_ALIGN_START 0
#define LV_FLEX_ALIGN_CENTER 1
#define LV_FLEX_ALIGN_END 3
#define LV_FLEX_ALIGN_SPACE_BETWEEN 2
#define LV_BORDER_SIDE_LEFT 1
#define LV_OBJ_FLAG_CLICKABLE 1
#define LV_OBJ_FLAG_SCROLLABLE 2
#define LV_OBJ_FLAG_HIDDEN 4
#define LV_OBJ_FLAG_EVENT_BUBBLE 8
#define LV_OBJ_FLAG_GESTURE_BUBBLE 16
#define LV_SIZE_CONTENT (-1)
#define LV_RADIUS_CIRCLE 0x7FFF
#define LV_ALIGN_CENTER 0
#define LV_ALIGN_BOTTOM_MID 1
#define LV_ALIGN_TOP_MID 2
#define LV_TEXT_ALIGN_CENTER 1
#define LV_SYMBOL_WIFI "W"
#define LV_SYMBOL_OK "O"
#define LV_SYMBOL_CLOSE "X"
#define LV_SYMBOL_REFRESH "R"
#define LV_SYMBOL_EYE_OPEN "E"
#define LV_SYMBOL_EYE_CLOSE "C"
extern lv_font_t lv_font_montserrat_14;
static inline int32_t lv_pct(int32_t v) { return v; }
static inline lv_color_t lv_color_hex(uint32_t c) { lv_color_t col; col.hex = c; return col; }
extern uint32_t g_stub_tick;
static inline uint32_t lv_tick_get(void) { return g_stub_tick; }
static inline uint32_t lv_tick_elaps(uint32_t prev) { return g_stub_tick - prev; }
static inline bool lv_obj_is_valid(lv_obj_t *o) { return o != NULL; }
static inline bool lv_obj_check_type(lv_obj_t *o, const lv_obj_class_t *cls) { return o && o->cls == cls; }
static inline uint32_t lv_obj_get_child_count(lv_obj_t *o) { return o ? o->child_count : 0; }
static inline lv_obj_t *lv_obj_get_child(lv_obj_t *o, int32_t idx) {
    return (o && idx >= 0 && (uint32_t)idx < o->child_count) ? o->children[idx] : NULL;
}
static inline lv_indev_t *lv_indev_active(void) { return g_stub_indev; }
static inline void lv_indev_get_point(lv_indev_t *d, lv_point_t *p) {
    if (p) { if (d) *p = d->pt; else { p->x = 0; p->y = 0; } }
}
static inline void lv_obj_get_coords(lv_obj_t *o, lv_area_t *a) {
    if (a) {
        if (o && (o->coords.x2 > o->coords.x1 || o->coords.y2 > o->coords.y1)) {
            *a = o->coords;
        } else {
            a->x1 = 0; a->y1 = 0; a->x2 = 100; a->y2 = 20;
        }
    }
}
static inline int32_t lv_area_get_width(const lv_area_t *a) {
    return a ? (a->x2 - a->x1 + 1) : 0;
}
static inline void lv_obj_send_event(lv_obj_t *o, lv_event_code_t code, void *param) {
    (void)param;
    if (!o) return;
    for (uint32_t i = 0; i < o->event_count; ++i) {
        if (o->events[i].cb && o->events[i].code == code) {
            lv_event_t ev;
            ev.target = o;
            ev.user_data = o->events[i].user_data;
            o->events[i].cb(&ev);
        }
    }
}
static inline int32_t lv_obj_get_style_shadow_width(lv_obj_t *o, uint32_t p) { (void)o; (void)p; return 0; }
static inline void lv_obj_set_style_opa(lv_obj_t *o, lv_opa_t opa, uint32_t s) { (void)o; (void)opa; (void)s; }
static inline void lv_obj_set_style_border_side(lv_obj_t *o, int b, uint32_t s) { (void)o; (void)b; (void)s; }
static inline void lv_obj_move_foreground(lv_obj_t *o) { (void)o; }
static inline const char *lv_label_get_text(lv_obj_t *o) { return o ? o->text : ""; }
static inline int32_t lv_bar_get_min_value(lv_obj_t *o) { return o ? o->min_val : 0; }
static inline int32_t lv_bar_get_max_value(lv_obj_t *o) { return (o && o->max_val > o->min_val) ? o->max_val : 100; }
static inline void lv_textarea_set_cursor_click_pos(lv_obj_t *o, bool v) { (void)o; (void)v; }
static inline lv_obj_t *lv_obj_create(lv_obj_t *p) { (void)p; return NULL; }
static inline lv_obj_t *lv_label_create(lv_obj_t *p) { (void)p; return NULL; }
static inline lv_obj_t *lv_button_create(lv_obj_t *p) { (void)p; return NULL; }
static inline lv_obj_t *lv_switch_create(lv_obj_t *p) { (void)p; return NULL; }
static inline uint32_t lv_obj_get_event_count(lv_obj_t *o) { return o ? 1 : 0; }
static inline lv_event_dsc_t *lv_obj_get_event_dsc(lv_obj_t *o, uint32_t idx) {
    static lv_event_dsc_t d;
    (void)idx;
    d.user_data = o ? o->ud : NULL;
    return o ? &d : NULL;
}
static inline void *lv_event_dsc_get_user_data(lv_event_dsc_t *d) { return d ? d->user_data : NULL; }
static inline lv_obj_t *lv_textarea_create(lv_obj_t *p) { (void)p; return NULL; }
static inline lv_obj_t *lv_keyboard_create(lv_obj_t *p) { (void)p; return NULL; }
static inline lv_obj_t *lv_screen_active(void) { return NULL; }
static inline lv_obj_t *lv_layer_top(void) { return NULL; }
static inline lv_obj_t *lv_display_get_default(void) { return NULL; }
static inline int32_t lv_display_get_horizontal_resolution(lv_obj_t *d) { (void)d; return 1024; }
static inline int32_t lv_display_get_vertical_resolution(lv_obj_t *d) { (void)d; return 600; }
static inline void lv_obj_delete(lv_obj_t *o) { (void)o; }
static inline void lv_obj_delete_async(lv_obj_t *o) { (void)o; }
static inline void lv_obj_clean(lv_obj_t *o) { (void)o; }
static inline void lv_obj_set_size(lv_obj_t *o, int32_t w, int32_t h) { (void)o; (void)w; (void)h; }
static inline void lv_obj_set_width(lv_obj_t *o, int32_t w) { (void)o; (void)w; }
static inline void lv_obj_set_height(lv_obj_t *o, int32_t h) { (void)o; (void)h; }
static inline void lv_obj_set_pos(lv_obj_t *o, int32_t x, int32_t y) { (void)o; (void)x; (void)y; }
static inline void lv_obj_align(lv_obj_t *o, int a, int32_t x, int32_t y) { (void)o; (void)a; (void)x; (void)y; }
static inline void lv_obj_center(lv_obj_t *o) { (void)o; }
static inline void lv_obj_set_flex_flow(lv_obj_t *o, int f) { (void)o; (void)f; }
static inline void lv_obj_set_flex_align(lv_obj_t *o, int a, int b, int c) { (void)o; (void)a; (void)b; (void)c; }
static inline void lv_obj_set_flex_grow(lv_obj_t *o, uint8_t g) { (void)o; (void)g; }
static inline void lv_obj_add_flag(lv_obj_t *o, int f) { if (o) o->flags |= (uint32_t)f; }
static inline void lv_obj_remove_flag(lv_obj_t *o, int f) { if (o) o->flags &= ~(uint32_t)f; }
static inline bool lv_obj_has_flag(lv_obj_t *o, int f) { return o && ((o->flags & (uint32_t)f) != 0); }
static inline void lv_obj_add_state(lv_obj_t *o, uint32_t s) { if (o) o->state |= s; }
static inline void lv_obj_remove_state(lv_obj_t *o, uint32_t s) { if (o) o->state &= ~s; }
static inline bool lv_obj_has_state(lv_obj_t *o, uint32_t s) { return o && (o->state & s); }
static inline void lv_obj_set_ext_click_area(lv_obj_t *o, int32_t v) { if (o) o->ext_click_area = v; }
static inline void lv_obj_set_style_bg_color(lv_obj_t *o, lv_color_t c, uint32_t s) { (void)o; (void)c; (void)s; }
static inline void lv_obj_set_style_bg_opa(lv_obj_t *o, lv_opa_t opa, uint32_t s) { (void)o; (void)opa; (void)s; }
static inline void lv_obj_set_style_text_color(lv_obj_t *o, lv_color_t c, uint32_t s) { (void)o; (void)c; (void)s; }
static inline void lv_obj_set_style_text_font(lv_obj_t *o, const lv_font_t *f, uint32_t s) { (void)o; (void)f; (void)s; }
static inline void lv_obj_set_style_text_align(lv_obj_t *o, int a, uint32_t s) { (void)o; (void)a; (void)s; }
static inline void lv_obj_set_style_border_width(lv_obj_t *o, int32_t w, uint32_t s) { (void)o; (void)w; (void)s; }
static inline void lv_obj_set_style_border_color(lv_obj_t *o, lv_color_t c, uint32_t s) { (void)o; (void)c; (void)s; }
static inline void lv_obj_set_style_radius(lv_obj_t *o, int32_t r, uint32_t s) { (void)o; (void)r; (void)s; }
static inline void lv_obj_set_style_pad_all(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_hor(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_ver(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_row(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_column(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_top(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_pad_bottom(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_shadow_width(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_max_height(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_style_min_height(lv_obj_t *o, int32_t v, uint32_t s) { (void)o; (void)v; (void)s; }
static inline void lv_obj_set_user_data(lv_obj_t *o, void *u) { if (o) o->ud = u; }
static inline void *lv_obj_get_user_data(lv_obj_t *o) { return o ? o->ud : NULL; }
static inline void lv_obj_add_event_cb(lv_obj_t *o, lv_event_cb_t cb, lv_event_code_t code, void *ud) {
    if (o && o->event_count < 16) {
        o->events[o->event_count].cb = cb;
        o->events[o->event_count].code = code;
        o->events[o->event_count].user_data = ud;
        o->event_count++;
    }
}
static inline lv_obj_t *lv_event_get_target(lv_event_t *e) { return e ? e->target : NULL; }
static inline lv_obj_t *lv_event_get_target_obj(lv_event_t *e) { return e ? e->target : NULL; }
static inline void *lv_event_get_user_data(lv_event_t *e) { return e ? e->user_data : NULL; }
static inline void lv_label_set_text(lv_obj_t *o, const char *t) {
    if (o && t) { snprintf(o->text, sizeof(o->text), "%s", t); }
}
static inline void lv_label_set_text_fmt(lv_obj_t *o, const char *fmt, ...) { (void)o; (void)fmt; }
static inline void lv_slider_set_value(lv_obj_t *o, int32_t v, int a) { (void)a; if (o) o->val = v; }
static inline int32_t lv_slider_get_value(lv_obj_t *o) { return o ? o->val : 0; }
static inline void lv_bar_set_value(lv_obj_t *o, int32_t v, int a) { (void)a; if (o) o->val = v; }
static inline int32_t lv_bar_get_value(lv_obj_t *o) { return o ? o->val : 0; }
static inline void lv_textarea_set_text(lv_obj_t *o, const char *t) { (void)o; (void)t; }
static inline const char *lv_textarea_get_text(lv_obj_t *o) { (void)o; return ""; }
static inline void lv_textarea_set_placeholder_text(lv_obj_t *o, const char *t) { (void)o; (void)t; }
static inline void lv_textarea_set_one_line(lv_obj_t *o, bool v) { (void)o; (void)v; }
static inline void lv_textarea_set_password_mode(lv_obj_t *o, bool v) { (void)o; (void)v; }
static inline bool lv_textarea_get_password_mode(lv_obj_t *o) { (void)o; return false; }
static inline void lv_textarea_set_max_length(lv_obj_t *o, uint32_t n) { (void)o; (void)n; }
static inline void lv_keyboard_set_textarea(lv_obj_t *k, lv_obj_t *t) { (void)k; (void)t; }
extern lv_timer_cb_t g_last_timer_cb;
extern lv_timer_t g_stub_timer;
static inline lv_timer_t *lv_timer_create(lv_timer_cb_t cb, uint32_t p, void *ud) {
    (void)p; (void)ud;
    g_last_timer_cb = cb;
    return &g_stub_timer;
}
static inline void lv_timer_delete(lv_timer_t *t) { (void)t; }
""",
    "brookesia/jsonui_aot/jsonui_style.h": "#pragma once\n",
    "brookesia/jsonui_aot/jsonui_aot.h": r"""
#pragma once
#include "lvgl.h"
typedef struct {
    int dummy;
} jsonui_perf_t;
typedef struct {
    const char *paths[8];
    lv_obj_t *objs[8];
    int count;
} jsonui_view_registry_t;
static inline void jsonui_registry_destroy(jsonui_view_registry_t *reg) { (void)reg; }
static inline lv_obj_t *jsonui_registry_find(const jsonui_view_registry_t *reg, const char *path) {
    if (!reg || !path) return NULL;
    for (int i = 0; i < reg->count; ++i) {
        if (reg->paths[i] && strcmp(reg->paths[i], path) == 0) {
            return reg->objs[i];
        }
    }
    return NULL;
}
""",
    "brookesia/jsonui_aot/screen_manager.hpp": r"""
#pragma once
#include "brookesia/jsonui_aot/jsonui_aot.h"
namespace esp_brookesia::jsonui_aot {
class ScreenManager {
public:
    static ScreenManager &getInstance() { static ScreenManager inst; return inst; }
    void stub_set_screen(const char *screen_id, lv_obj_t *root) {
        for (int i = 0; i < count_; ++i) {
            if (std::strcmp(ids_[i], screen_id) == 0) {
                roots_[i] = root;
                return;
            }
        }
        if (count_ < 8) {
            ids_[count_] = screen_id;
            roots_[count_] = root;
            ++count_;
        }
    }
    const jsonui_view_registry_t *getScreenRegistry(const char *) const { return nullptr; }
    lv_obj_t *object(const char *screen_id) const {
        if (!screen_id) return nullptr;
        for (int i = 0; i < count_; ++i) {
            if (std::strcmp(ids_[i], screen_id) == 0) {
                return roots_[i];
            }
        }
        return nullptr;
    }
    bool showScreen(const char *) { return true; }
private:
    const char *ids_[8] = {};
    lv_obj_t *roots_[8] = {};
    int count_ = 0;
};
static inline ScreenManager &screen_manager() { return ScreenManager::getInstance(); }
}
""",
    "brookesia/service_display/service_display.hpp": r"""
#pragma once
namespace esp_brookesia::service::helper {
struct Timeout { explicit Timeout(int) {} };
struct Display {
    enum class FunctionId { SetBacklightBrightness };
    static bool is_running() { return false; }
    template <typename... Args>
    static int call_function_sync(Args&&...) { return 0; }
};
}
""",
    "freertos/FreeRTOS.h": r"""
#pragma once
#include <cstdint>
typedef uint32_t TickType_t;
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define taskENTER_CRITICAL(m) ((void)(m))
#define taskEXIT_CRITICAL(m) ((void)(m))
#define pdMS_TO_TICKS(x) (x)
""",
    "freertos/task.h": "#pragma once\nstatic inline void vTaskDelay(uint32_t) {}\n",
    "esp_err.h": "#pragma once\ntypedef int esp_err_t;\n#define ESP_OK 0\n#define ESP_FAIL (-1)\n#define ESP_ERR_NVS_NOT_FOUND 0x1102\n#define ESP_ERR_NVS_NO_FREE_PAGES 0x110D\n#define ESP_ERR_NVS_NEW_VERSION_FOUND 0x1110\n#define ESP_ERR_INVALID_STATE 0x103\nstatic inline const char *esp_err_to_name(esp_err_t) { return \"ESP_ERR\"; }\n",
    "esp_log.h": "#pragma once\n#define ESP_LOGI(tag, fmt, ...) ((void)0)\n#define ESP_LOGW(tag, fmt, ...) ((void)0)\n#define ESP_LOGE(tag, fmt, ...) ((void)0)\n",
    "esp_event.h": r"""
#pragma once
#include "esp_err.h"
typedef const char *esp_event_base_t;
typedef void *esp_event_handler_instance_t;
typedef void (*esp_event_handler_t)(void *, esp_event_base_t, int32_t, void *);
#define ESP_EVENT_ANY_ID (-1)
static inline esp_err_t esp_event_loop_create_default(void) { return ESP_OK; }
static inline esp_err_t esp_event_handler_register(esp_event_base_t, int32_t, esp_event_handler_t, void *) { return ESP_OK; }
static inline esp_err_t esp_event_handler_instance_register(esp_event_base_t, int32_t, esp_event_handler_t, void *, esp_event_handler_instance_t *) { return ESP_OK; }
static inline esp_err_t esp_event_handler_instance_unregister(esp_event_base_t, int32_t, esp_event_handler_instance_t) { return ESP_OK; }
""",
    "esp_netif.h": r"""
#pragma once
#include <cstdint>
#include "esp_err.h"
#include "esp_event.h"
#define IP_EVENT ((esp_event_base_t)"IP")
#define IP_EVENT_STA_GOT_IP 1
typedef struct { uint32_t addr; } esp_ip4_addr_t;
typedef struct { esp_ip4_addr_t ip; } esp_netif_ip_info_t;
typedef struct { esp_netif_ip_info_t ip_info; } ip_event_got_ip_t;
#define IPSTR "%u.%u.%u.%u"
#define IP2STR(ip) 127, 0, 0, 1
static inline esp_err_t esp_netif_init(void) { return ESP_OK; }
static inline void *esp_netif_create_default_wifi_sta(void) { return nullptr; }
""",
    "esp_netif_sntp.h": r"""
#pragma once
#include "esp_err.h"
typedef struct { const char *servers[1]; } esp_sntp_config_t;
#define ESP_NETIF_SNTP_DEFAULT_CONFIG(s) esp_sntp_config_t{{s}}
static inline esp_err_t esp_netif_sntp_init(const esp_sntp_config_t *) { return ESP_OK; }
static inline void esp_netif_sntp_deinit(void) {}
""",
    "esp_wifi.h": r"""
#pragma once
#include <cstdint>
#include "esp_err.h"
#include "esp_event.h"
#define WIFI_EVENT ((esp_event_base_t)"WIFI")
#define WIFI_EVENT_STA_START 1
#define WIFI_EVENT_STA_DISCONNECTED 2
#define WIFI_EVENT_SCAN_DONE 3
#define WIFI_MODE_STA 1
#define WIFI_IF_STA 0
#define WIFI_AUTH_OPEN 0
#define WIFI_AUTH_WPA2_PSK 3
#define WIFI_REASON_AUTH_FAIL 202
#define WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT 15
#define WIFI_REASON_HANDSHAKE_TIMEOUT 204
#define WIFI_REASON_MIC_FAILURE 14
#define WIFI_REASON_NO_AP_FOUND 201
#define WIFI_REASON_ASSOC_LEAVE 8
typedef struct { int dummy; } wifi_init_config_t;
#define WIFI_INIT_CONFIG_DEFAULT() wifi_init_config_t{0}
typedef struct { int authmode; } wifi_scan_threshold_t;
typedef struct { uint8_t ssid[32]; uint8_t password[64]; wifi_scan_threshold_t threshold; } wifi_sta_config_t;
typedef struct { wifi_sta_config_t sta; } wifi_config_t;
typedef struct { bool show_hidden; } wifi_scan_config_t;
typedef struct { uint8_t ssid[33]; int8_t rssi; int authmode; } wifi_ap_record_t;
typedef struct { uint8_t reason; } wifi_event_sta_disconnected_t;
static inline esp_err_t esp_wifi_init(const wifi_init_config_t *) { return ESP_OK; }
static inline esp_err_t esp_wifi_set_mode(int) { return ESP_OK; }
static inline esp_err_t esp_wifi_set_config(int, wifi_config_t *) { return ESP_OK; }
static inline esp_err_t esp_wifi_start(void) { return ESP_OK; }
static inline esp_err_t esp_wifi_connect(void) { return ESP_OK; }
static inline esp_err_t esp_wifi_disconnect(void) { return ESP_OK; }
static inline esp_err_t esp_wifi_scan_start(const wifi_scan_config_t *, bool) { return ESP_OK; }
static inline esp_err_t esp_wifi_scan_get_ap_num(uint16_t *n) { if (n) *n = 0; return ESP_OK; }
static inline esp_err_t esp_wifi_scan_get_ap_records(uint16_t *n, wifi_ap_record_t *) { if (n) *n = 0; return ESP_OK; }
static inline esp_err_t esp_wifi_sta_get_ap_info(wifi_ap_record_t *) { return ESP_FAIL; }
""",
    "nvs.h": r"""
#pragma once
#include <cstddef>
#include <cstdint>
#include "esp_err.h"
typedef uint32_t nvs_handle_t;
typedef enum { NVS_READONLY = 0, NVS_READWRITE = 1 } nvs_open_mode_t;
esp_err_t nvs_open(const char *ns, nvs_open_mode_t mode, nvs_handle_t *out);
esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *out, size_t *len);
esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *val, size_t len);
esp_err_t nvs_get_str(nvs_handle_t h, const char *key, char *out, size_t *len);
esp_err_t nvs_set_str(nvs_handle_t h, const char *key, const char *val);
esp_err_t nvs_commit(nvs_handle_t h);
void nvs_close(nvs_handle_t h);
""",
    "nvs_flash.h": r"""
#pragma once
#include "esp_err.h"
esp_err_t nvs_flash_init(void);
esp_err_t nvs_flash_erase(void);
""",
}

_DRIVER_CPP = r"""
#include <cassert>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include "app_hooks.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "nvs.h"
#include "nvs_flash.h"

uint32_t g_stub_tick = 1000;
lv_font_t lv_font_montserrat_14 = {0};
const lv_obj_class_t lv_bar_class = {0};
const lv_obj_class_t lv_button_class = {0};
lv_indev_t *g_stub_indev = nullptr;
lv_timer_cb_t g_last_timer_cb = nullptr;
lv_timer_t g_stub_timer = {0};

extern "C" void jsonui_smart_home_launcher_bar_drag_event_cb(lv_event_t *e);

static std::map<std::string, std::vector<uint8_t>> g_nvs_blobs;
static std::map<std::string, std::string> g_nvs_strs;
static int g_commit_count = 0;
static bool g_nvs_initialized = false;
static bool g_nvs_fail_first_with_no_free_pages = true;
static int g_nvs_init_calls = 0;
static int g_nvs_erase_calls = 0;

esp_err_t nvs_flash_init(void) {
    ++g_nvs_init_calls;
    if (g_nvs_fail_first_with_no_free_pages) {
        g_nvs_fail_first_with_no_free_pages = false;
        return ESP_ERR_NVS_NO_FREE_PAGES;
    }
    g_nvs_initialized = true;
    return ESP_OK;
}
esp_err_t nvs_flash_erase(void) {
    ++g_nvs_erase_calls;
    return ESP_OK;
}

esp_err_t nvs_open(const char *, nvs_open_mode_t, nvs_handle_t *out) {
    if (!g_nvs_initialized) return ESP_FAIL;
    *out = 1;
    return ESP_OK;
}
esp_err_t nvs_get_blob(nvs_handle_t, const char *key, void *out, size_t *len) {
    auto it = g_nvs_blobs.find(key);
    if (it == g_nvs_blobs.end()) return ESP_ERR_NVS_NOT_FOUND;
    if (*len < it->second.size()) return ESP_FAIL;
    std::memcpy(out, it->second.data(), it->second.size());
    *len = it->second.size();
    return ESP_OK;
}
esp_err_t nvs_set_blob(nvs_handle_t, const char *key, const void *val, size_t len) {
    const auto *p = static_cast<const uint8_t *>(val);
    g_nvs_blobs[key] = std::vector<uint8_t>(p, p + len);
    return ESP_OK;
}
esp_err_t nvs_get_str(nvs_handle_t, const char *key, char *out, size_t *len) {
    auto it = g_nvs_strs.find(key);
    if (it == g_nvs_strs.end()) return ESP_ERR_NVS_NOT_FOUND;
    std::snprintf(out, *len, "%s", it->second.c_str());
    return ESP_OK;
}
esp_err_t nvs_set_str(nvs_handle_t, const char *key, const char *val) {
    g_nvs_strs[key] = val ? val : "";
    return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t) { ++g_commit_count; return ESP_OK; }
void nvs_close(nvs_handle_t) {}

struct V1Blob {
    uint32_t magic = 0x53484C31;
    uint8_t light_on = 0;
    uint8_t light_pct = 88;
    uint8_t ac_on = 1;
    uint8_t ac_mode = 2;
    int16_t ac_temp_x10 = 255;
    uint8_t blind_pct = 30;
    uint8_t fan_on = 0;
    uint8_t fan_pct = 15;
    int16_t thermo_x10 = 215;
    uint8_t thermo_mode = 3;
    uint8_t pur_mode = 2;
    uint8_t door_locked = 0;
    uint8_t alarm_mode = 2;
    uint8_t active_scene = 0;
};

static int g_cb_calls = 0;
static std::string g_last_entity;
static std::string g_last_attr;

static void test_backend_cb(const char *entity_id, const char *attr, int32_t, void *) {
    ++g_cb_calls;
    g_last_entity = entity_id ? entity_id : "";
    g_last_attr = attr ? attr : "";
}

int main() {
    auto &sm = esp_brookesia::jsonui_aot::screen_manager();

    // Scenario A: simulate unprewarmed/staged startup (only home exists initially)
    // to verify late-binding & state projection; Scenario B (step 6) verifies full 7-screen prewarm (0x7F).
    jsonui_view_registry_t home_reg{};
    lv_obj_t home_root{0, 0, 0, &home_reg, ""};
    sm.stub_set_screen("smart_home_dashboard", &home_root);

    // 1. Pre-populate legacy state_v1 blob with non-default values and verify migration to state_v4 on init
    V1Blob v1{};
    const auto *p = reinterpret_cast<const uint8_t *>(&v1);
    g_nvs_blobs["state_v1"] = std::vector<uint8_t>(p, p + sizeof(v1));

    smart_home_register_backend(test_backend_cb, nullptr);
    app_hooks_init();
    assert(g_nvs_initialized);
    assert(g_nvs_erase_calls == 1);
    assert(g_nvs_init_calls == 2);
    assert(g_nvs_blobs.count("state_v4") == 1);
    assert(g_nvs_blobs["state_v4"].size() > sizeof(V1Blob));

    // 2. Startup projection must not trigger backend callbacks (s_restoring_ui == true)
    int commits_before = g_commit_count;
    app_hooks_started();
    assert(app_hooks_wired_screen_mask() == 0x01U);
    assert(g_cb_calls == 0);
    assert(g_last_timer_cb != nullptr);

    // 3. Late-binding path A: first navigation creates unprewarmed climate_air_hub,
    //    then app_hooks_action() wires it and projects non-default NVS state without calling backend cb
    lv_obj_t thermo_temp_lbl{0, 0, 0, nullptr, ""};
    lv_obj_t thermo_mode_lbl{0, 0, 0, nullptr, ""};
    jsonui_view_registry_t clim_reg{};
    clim_reg.paths[0] = "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/dial_row/target_col/target_temp";
    clim_reg.objs[0] = &thermo_temp_lbl;
    clim_reg.paths[1] = "/climate_air_hub/clim_content/clim_row_top/clim_thermostat_card/header_row/state_pill/state_lbl";
    clim_reg.objs[1] = &thermo_mode_lbl;
    clim_reg.count = 2;
    lv_obj_t clim_root{0, 0, 0, &clim_reg, ""};
    sm.stub_set_screen("climate_air_hub", &clim_root);

    app_hooks_action("", nullptr);
    assert(std::string(thermo_temp_lbl.text) == "21.5\xC2\xB0""C");
    assert(std::string(thermo_mode_lbl.text) == "Auto");
    assert(g_cb_calls == 0);

    // 4. Late-binding path B: staged security_doorbell screen appears asynchronously,
    //    clock_timer_cb() wires it and projects non-default door_locked=0 without calling backend cb
    lv_obj_t lock_state_lbl{0, 0, 0, nullptr, ""};
    jsonui_view_registry_t sec_reg{};
    sec_reg.paths[0] = "/security_doorbell/sec_content/sec_row_top/sec_lock_card/header_row/state_pill/state_lbl";
    sec_reg.objs[0] = &lock_state_lbl;
    sec_reg.count = 1;
    lv_obj_t sec_root{0, 0, 0, &sec_reg, ""};
    sm.stub_set_screen("security_doorbell", &sec_root);

    g_last_timer_cb(&g_stub_timer);
    assert(std::string(lock_state_lbl.text) == "Unlocked");
    assert(g_cb_calls == 0);

    // 5. Verify explicit action reporting + stop() forces NVS flush
    app_hooks_action("custom_evt", nullptr);
    assert(g_cb_calls == 1);
    assert(g_last_entity == "launcher");
    assert(g_last_attr == "custom_evt");
    assert(g_commit_count == commits_before); // debounced, not written immediately
    app_hooks_stop();
    assert(g_commit_count == commits_before + 1); // flushed on stop
    assert(app_hooks_wired_screen_mask() == 0x00U);

    // 6. Verify all 7 screens bind cleanly (wired_mask == 0x7F) when prewarmed,
    //    and verify Battery progressBar drag fires VALUE_CHANGED once per real value
    //    change with no duplicate callback oscillation from app_hooks.
    jsonui_view_registry_t rooms_reg{}, dev_reg{}, cards_reg{}, set_reg{};
    lv_obj_t rooms_root{};
    rooms_root.ud = &rooms_reg;
    lv_obj_t dev_root{};
    dev_root.ud = &dev_reg;
    lv_obj_t bat_bar{};
    bat_bar.cls = &lv_bar_class;
    bat_bar.flags = LV_OBJ_FLAG_CLICKABLE;
    bat_bar.min_val = 0;
    bat_bar.max_val = 100;
    bat_bar.val = 80;
    bat_bar.coords = {0, 0, 299, 13};  // width = 300px
    lv_obj_add_event_cb(&bat_bar, jsonui_smart_home_launcher_bar_drag_event_cb, LV_EVENT_PRESSING, nullptr);
    lv_obj_add_event_cb(&bat_bar, jsonui_smart_home_launcher_bar_drag_event_cb, LV_EVENT_CLICKED, nullptr);
    lv_obj_t readonly_bar{};
    readonly_bar.cls = &lv_bar_class;
    readonly_bar.flags = 0;  // non-draggable display bar must stay non-clickable
    lv_obj_t bat_txt{};
    lv_obj_t bat_pill{};
    cards_reg.paths[0] = "/minimalist_cards/cards_content/battery_row/gallery_bat_ok/level_bar";
    cards_reg.objs[0] = &bat_bar;
    cards_reg.paths[1] = "/minimalist_cards/cards_content/battery_row/gallery_bat_ok/value_row/level_text";
    cards_reg.objs[1] = &bat_txt;
    cards_reg.paths[2] = "/minimalist_cards/cards_content/battery_row/gallery_bat_ok/header_row/state_pill/state_pill_label";
    cards_reg.objs[2] = &bat_pill;
    cards_reg.count = 3;
    lv_obj_t cards_root{};
    cards_root.ud = &cards_reg;
    cards_root.children[0] = &bat_bar;
    cards_root.children[1] = &readonly_bar;
    cards_root.child_count = 2;
    lv_obj_t set_root{};
    set_root.ud = &set_reg;
    sm.stub_set_screen("rooms_hub", &rooms_root);
    sm.stub_set_screen("appliances_media", &dev_root);
    sm.stub_set_screen("minimalist_cards", &cards_root);
    sm.stub_set_screen("system_settings", &set_root);
    app_hooks_started();
    assert(app_hooks_wired_screen_mask() == 0x7FU);

    // Ensure optimize_tree_recursive expanded touch area for clickable bar without adding duplicate drag callbacks
    assert(bat_bar.ext_click_area == 10);
    assert(!lv_obj_has_flag(&readonly_bar, LV_OBJ_FLAG_CLICKABLE));
    assert(readonly_bar.event_count == 0);
    int pressing_cbs = 0;
    int clicked_cbs = 0;
    for (uint32_t i = 0; i < bat_bar.event_count; ++i) {
        if (bat_bar.events[i].code == LV_EVENT_PRESSING) ++pressing_cbs;
        if (bat_bar.events[i].code == LV_EVENT_CLICKED) ++clicked_cbs;
    }
    assert(pressing_cbs == 1);
    assert(clicked_cbs == 1);

    // Record every VALUE_CHANGED on Battery level_bar across press, stationary hold, drag, and endpoints
    std::vector<int32_t> recorded_vals;
    lv_obj_add_event_cb(&bat_bar, [](lv_event_t *e) {
        auto *vec = static_cast<std::vector<int32_t> *>(lv_event_get_user_data(e));
        vec->push_back(lv_bar_get_value(lv_event_get_target(e)));
    }, LV_EVENT_VALUE_CHANGED, &recorded_vals);

    lv_indev_t indev{};
    g_stub_indev = &indev;

    // 2px from left edge on 300px wide 0-100 bar: must emit exactly one VALUE_CHANGED (=1), never oscillate 1 -> 0
    indev.pt = {2, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 1 && recorded_vals.back() == 1);
    assert(std::string(bat_txt.text) == "1%");
    assert(std::string(bat_pill.text) == "Critical");

    // Stationary hold at the same coordinate must emit zero additional VALUE_CHANGED events
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    lv_obj_send_event(&bat_bar, LV_EVENT_CLICKED, nullptr);
    assert(recorded_vals.size() == 1);

    // Drag to midpoint (50%) -> exactly 1 notification
    indev.pt = {150, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 2 && recorded_vals.back() == 50);
    assert(std::string(bat_txt.text) == "50%");
    assert(std::string(bat_pill.text) == "Healthy");
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 2);

    // Left endpoint & out-of-bounds left -> exactly 1 notification (=0), then 0
    indev.pt = {0, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 3 && recorded_vals.back() == 0);
    assert(std::string(bat_txt.text) == "0%");
    indev.pt = {-8, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 3);

    // Right endpoint & out-of-bounds right -> exactly 1 notification (=100), then 0
    indev.pt = {299, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 4 && recorded_vals.back() == 100);
    assert(std::string(bat_txt.text) == "100%");
    assert(std::string(bat_pill.text) == "Healthy");
    indev.pt = {308, 6};
    lv_obj_send_event(&bat_bar, LV_EVENT_PRESSING, nullptr);
    assert(recorded_vals.size() == 4);

    // Release BatCtx allocated by bind_bat
    lv_obj_send_event(&bat_bar, LV_EVENT_DELETE, nullptr);
    g_stub_indev = nullptr;
    app_hooks_stop();
    return 0;
}
"""


class AppHooksTemplateTests(unittest.TestCase):
    def test_binding_and_refresh_paths_consistent(self) -> None:
        src = HOOKS_SRC.read_text(encoding="utf-8")
        # Light presets: unified on preset_a / preset_b / preset_c
        for pid in ("preset_a", "preset_b", "preset_c"):
            self.assertIn(f'"{pid}"', src)
            self.assertIn(f"preset_row/{pid}", src)
        for old_pid in ("preset_dim", "preset_cozy", "preset_bright"):
            self.assertNotIn(old_pid, src)

        # Scene cards: unified on scenes_strip/<scene>/trigger_btn + trigger_btn_lbl
        for sid in ("scene_morning", "scene_movie", "scene_away"):
            self.assertIn(f"scenes_strip/{sid}/trigger_btn", src)
        self.assertIn("scenes_strip/%s/trigger_btn", src)
        self.assertIn("%s/trigger_btn_lbl", src)
        self.assertNotIn("action_pill", src)

    def test_7screen_design_source_covers_all_app_hooks_paths(self) -> None:
        self.assertTrue(DESIGN_7SCREEN_ROOT.is_file(), "7-screen design root.json must exist in repo")
        design_dir = DESIGN_7SCREEN_ROOT.parent
        root_doc = json.loads(DESIGN_7SCREEN_ROOT.read_text(encoding="utf-8"))
        templates: dict[str, dict] = {}
        screen_docs: dict[str, dict] = {}
        for rel in root_doc.get("assets", []):
            asset_path = design_dir / rel
            self.assertTrue(asset_path.is_file(), f"missing design asset: {rel}")
            data = json.loads(asset_path.read_text(encoding="utf-8"))
            if data.get("type") == "viewTemplate":
                templates[data["id"]] = data["node"]
            elif data.get("type") == "viewScreen":
                screen_docs[data["id"]] = data

        expected_screens = {
            "smart_home_dashboard",
            "rooms_hub",
            "climate_air_hub",
            "security_doorbell",
            "appliances_media",
            "minimalist_cards",
            "system_settings",
        }
        self.assertEqual(set(screen_docs.keys()), expected_screens)

        def collect_paths(node: dict, prefix: str, out: set[str]) -> None:
            nid = node.get("id")
            cur = f"{prefix}/{nid}" if nid else prefix
            if cur:
                out.add(cur)
            if node.get("type") == "templateRef":
                tpl = templates[node["templateId"]]
                for ch in tpl.get("children", []):
                    collect_paths(ch, cur, out)
            for ch in node.get("children", []):
                collect_paths(ch, cur, out)

        screen_paths: dict[str, set[str]] = {}
        for sid, sdoc in screen_docs.items():
            paths: set[str] = set()
            collect_paths(sdoc, "", paths)
            screen_paths[sid] = paths

        src = HOOKS_SRC.read_text(encoding="utf-8")
        literal_refs = re.findall(r'(?:find_node|set_label|bind_click)\(\s*"([^"]+)"\s*,\s*"(/[^"]+)"', src)
        self.assertGreaterEqual(len(literal_refs), 100)
        missing = [(sid, path) for sid, path in literal_refs if path not in screen_paths.get(sid, set())]
        self.assertEqual(missing, [], f"missing node paths in 7-screen design: {missing}")

        # Verify dynamically formatted paths (light presets & scene cards)
        for pid in ("preset_a", "preset_b", "preset_c"):
            p = f"/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/{pid}"
            self.assertIn(p, screen_paths["smart_home_dashboard"])
        for scene_id in ("scene_morning", "scene_movie", "scene_away"):
            p_btn = f"/minimalist_cards/cards_content/scenes_strip/{scene_id}/trigger_btn"
            p_lbl = f"{p_btn}/trigger_btn_lbl"
            self.assertIn(p_btn, screen_paths["minimalist_cards"])
            self.assertIn(p_lbl, screen_paths["minimalist_cards"])

        # Ensure all progressBar draggable flags live inside rangeProps (never top-level)
        top_level_draggable = 0
        range_props_draggable = 0

        def check_draggable(obj) -> None:
            nonlocal top_level_draggable, range_props_draggable
            if isinstance(obj, dict):
                if "draggable" in obj:
                    top_level_draggable += 1
                rp = obj.get("rangeProps")
                if isinstance(rp, dict) and rp.get("draggable") is True:
                    range_props_draggable += 1
                for k, v in obj.items():
                    if k != "rangeProps":
                        check_draggable(v)
            elif isinstance(obj, list):
                for item in obj:
                    check_draggable(item)

        for rel in root_doc.get("assets", []):
            check_draggable(json.loads((design_dir / rel).read_text(encoding="utf-8")))
        self.assertEqual(top_level_draggable, 0, "draggable must be inside rangeProps, not node top-level")
        self.assertEqual(range_props_draggable, 7, "all 7 progressBars must set rangeProps.draggable=true")

    def test_example_build_wires_app_hooks(self) -> None:
        self.assertTrue(HOOKS_HDR.is_file(), "user/app_hooks.h must exist")
        hdr = HOOKS_HDR.read_text(encoding="utf-8")
        for sym in (
            "smart_home_register_backend",
            "app_hooks_wired_screen_mask",
            "app_hooks_init",
            "app_hooks_started",
            "app_hooks_action",
            "app_hooks_stop",
        ):
            self.assertIn(sym, hdr)

        kconfig = (EXAMPLE_DIR / "main" / "Kconfig.projbuild").read_text(encoding="utf-8")
        self.assertIn("config SMART_HOME_LAUNCHER_7SCREEN_AOT", kconfig)
        self.assertIn("default y", kconfig)

        cmake = (EXAMPLE_DIR / "main" / "CMakeLists.txt").read_text(encoding="utf-8")
        self.assertIn("if(CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT)", cmake)
        self.assertIn("../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_smart_home_dashboard.c", cmake)
        self.assertIn("../ui/layout/generated_7screen/jsonui_smart_home_launcher_init.c", cmake)
        self.assertIn("../user/app_hooks.cpp", cmake)
        self.assertIn("../user", cmake)
        self.assertIn("esp_wifi", cmake)
        self.assertIn("nvs_flash", cmake)
        legacy_cmake = cmake.split("else()", 1)[1].split("endif()", 1)[0]
        self.assertNotIn("app_hooks.cpp", legacy_cmake)

        main_cpp = (EXAMPLE_DIR / "main" / "main.cpp").read_text(encoding="utf-8")
        self.assertIn("#if CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT", main_cpp)
        self.assertIn("jsonui_app_facade_init", main_cpp)
        self.assertIn("screen_manager()", main_cpp)
        self.assertIn("prewarm_all", main_cpp)
        self.assertIn("app_hooks_init()", main_cpp)
        self.assertIn("app_hooks_started()", main_cpp)
        self.assertIn("app_hooks_wired_screen_mask()", main_cpp)

        gen7 = EXAMPLE_DIR / "ui" / "layout" / "generated_7screen"
        handlers = (gen7 / "ui_handlers.c").read_text(encoding="utf-8")
        self.assertIn("app_hooks_action(action, target)", handlers)

        init_c = (gen7 / "jsonui_smart_home_launcher_init.c").read_text(encoding="utf-8")
        expected_screens = (
            "smart_home_dashboard",
            "rooms_hub",
            "climate_air_hub",
            "security_doorbell",
            "appliances_media",
            "minimalist_cards",
            "system_settings",
        )
        root_aot = DESIGN_7SCREEN_ROOT.with_suffix(".aot.json")
        self.assertTrue(root_aot.is_file(), "7-screen design must provide root.aot.json prewarm sidecar")
        aot_screens = json.loads(root_aot.read_text(encoding="utf-8")).get("screens", {})
        for sid in expected_screens:
            self.assertTrue(
                isinstance(aot_screens.get(sid), dict) and aot_screens[sid].get("prewarm") is True,
                f"root.aot.json missing prewarm=true for {sid}",
            )
            desc_re = re.compile(
                rf'\{{\s*"{sid}"\s*,\s*"/{sid}"\s*,\s*{sid}_page_create\s*,\s*false\s*,\s*true\s*,'
            )
            self.assertRegex(
                init_c, desc_re,
                f"generated_7screen init.c must mark static screen {sid} with prewarm=true",
            )
            self.assertIn(
                f"../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_{sid}.c",
                cmake,
            )
            self.assertTrue((gen7 / f"jsonui_smart_home_launcher_page_{sid}.c").is_file())
        self.assertIn("../ui/layout/generated_7screen/jsonui_smart_home_launcher_pages_common.c", cmake)
        self.assertTrue((gen7 / "jsonui_smart_home_launcher_pages_common.c").is_file())

        pages_c = "\n".join(
            p.read_text(encoding="utf-8")
            for p in sorted(gen7.glob("jsonui_smart_home_launcher_page*.c"))
        )
        self.assertIn("jsonui_smart_home_launcher_bar_drag_event_cb", pages_c)
        registered_paths = set(re.findall(r'jsonui_registry_add\([^,]+,\s*"(/[^"]+)"', pages_c))
        self.assertGreater(len(registered_paths), 1000)

        # Ensure sdkconfig.defaults enables every Montserrat size required by export_project
        # and every standard LVGL size actually referenced by the generated 7-screen pages.
        sdkcfg_lines = {
            line.strip()
            for line in (EXAMPLE_DIR / "sdkconfig.defaults").read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.strip().startswith("#")
        }
        sys.path.insert(0, str(CODEGEN_ROOT))
        try:
            from jsonui_codegen.export_project import REQUIRED_LVGL_FONT_DEFAULTS
        finally:
            if sys.path and sys.path[0] == str(CODEGEN_ROOT):
                sys.path.pop(0)
        for req_font in REQUIRED_LVGL_FONT_DEFAULTS:
            self.assertIn(req_font, sdkcfg_lines, f"sdkconfig.defaults missing {req_font}")
        supported_montserrat = {10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 44, 48}
        used_font_sizes = {int(s) for s in re.findall(r'jsonui_font_get\([^,]+,\s*(\d+)\)', pages_c)}
        for sz in sorted(used_font_sizes & supported_montserrat):
            self.assertIn(
                f"CONFIG_LV_FONT_MONTSERRAT_{sz}=y",
                sdkcfg_lines,
                f"sdkconfig.defaults missing Montserrat {sz} used by generated_7screen",
            )

        # Guard against board-default regressions on esp32_p4x_function_ev / Windows builds:
        # 1) Disable unused filesystem storage (no littlefs_data in partitions.csv) while keeping KV;
        # 2) Use libc heap for LVGL instead of the default 64KB internal pool;
        # 3) Disable unused audio/video HAL devices and avoid brookesia_system_super bloat;
        # 4) Set FreeRTOS tick rate to 1000 Hz for ESP-Hosted.
        for req_cfg in (
            "CONFIG_FREERTOS_HZ=1000",
            "CONFIG_LV_USE_CLIB_MALLOC=y",
            "CONFIG_LV_USE_CLIB_STRING=y",
            "CONFIG_LV_USE_CLIB_SPRINTF=y",
            "CONFIG_LV_TXT_ENC_UTF8=y",
            "CONFIG_BROOKESIA_HAL_ADAPTOR_ENABLE_STORAGE_DEVICE=y",
            "CONFIG_BROOKESIA_HAL_ADAPTOR_STORAGE_ENABLE_KEY_VALUE_IMPL=y",
            "CONFIG_BROOKESIA_HAL_ADAPTOR_STORAGE_ENABLE_FILE_SYSTEM_IMPL=n",
            "CONFIG_BROOKESIA_HAL_ADAPTOR_ENABLE_AUDIO_DEVICE=n",
            "CONFIG_BROOKESIA_HAL_ADAPTOR_ENABLE_VIDEO_DEVICE=n",
        ):
            self.assertIn(req_cfg, sdkcfg_lines, f"sdkconfig.defaults missing {req_cfg}")

        top_cmake = (EXAMPLE_DIR / "CMakeLists.txt").read_text(encoding="utf-8")
        self.assertIn("CMAKE_NINJA_FORCE_RESPONSE_FILE", top_cmake)
        self.assertNotIn("brookesia_system_super", top_cmake)
        self.assertNotIn("brookesia_system_core", top_cmake)
        self.assertNotIn("brookesia_system_core", cmake)

        hooks_src = HOOKS_SRC.read_text(encoding="utf-8")
        literal_refs = re.findall(
            r'(?:find_node|set_label|bind_click)\(\s*"([^"]+)"\s*,\s*"(/[^"]+)"',
            hooks_src,
        )
        self.assertGreaterEqual(len(literal_refs), 100)
        missing_in_example_c = [
            f"{sid}:{p}" for sid, p in literal_refs if p not in registered_paths
        ]
        self.assertEqual(
            missing_in_example_c, [],
            f"app_hooks.cpp references paths absent from example's compiled generated_7screen C: {missing_in_example_c}",
        )
        for pid in ("preset_a", "preset_b", "preset_c"):
            self.assertIn(f"/smart_home_dashboard/main_content/row_primary_cards/slot_light_living/preset_row/{pid}", registered_paths)
        for sid in ("scene_morning", "scene_movie", "scene_away"):
            p_btn = f"/minimalist_cards/cards_content/scenes_strip/{sid}/trigger_btn"
            self.assertIn(p_btn, registered_paths)
            self.assertIn(f"{p_btn}/trigger_btn_lbl", registered_paths)

    def test_host_preview_branch_compiles_cleanly(self) -> None:
        gxx = shutil.which("g++")
        if not gxx:
            self.skipTest("g++ not available")
        with tempfile.TemporaryDirectory() as tmp:
            inc = Path(tmp) / "inc"
            inc.mkdir()
            for rel, content in _STUB_HEADERS.items():
                p = inc / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding="utf-8")
            obj = Path(tmp) / "app_hooks_host.o"
            cmd = [
                gxx, "-std=c++17", "-Wall", "-Wextra", "-Werror",
                "-I", str(HOOKS_HDR.parent), "-I", str(inc), "-c", str(HOOKS_SRC), "-o", str(obj),
            ]
            res = subprocess.run(cmd, capture_output=True, text=True, check=False)
            self.assertEqual(res.returncode, 0, msg=res.stderr)

    def test_esp_platform_branch_compiles_and_nvs_migration(self) -> None:
        gxx = shutil.which("g++")
        gcc = shutil.which("gcc") or shutil.which("cc")
        if not gxx or not gcc:
            self.skipTest("g++/gcc not available")
        with tempfile.TemporaryDirectory() as tmp:
            inc = Path(tmp) / "inc"
            inc.mkdir()
            for rel, content in _STUB_HEADERS.items():
                p = inc / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding="utf-8")
            gen7_dir = EXAMPLE_DIR / "ui" / "layout" / "generated_7screen"
            common_c = gen7_dir / "jsonui_smart_home_launcher_pages_common.c"
            common_o = Path(tmp) / "pages_common.o"
            c_res = subprocess.run(
                [gcc, "-std=c11", "-I", str(gen7_dir), "-I", str(inc), "-c", str(common_c), "-o", str(common_o)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(c_res.returncode, 0, msg=c_res.stderr)
            driver = Path(tmp) / "driver.cpp"
            driver.write_text(_DRIVER_CPP, encoding="utf-8")
            exe = Path(tmp) / "test_app_hooks_esp"
            cmd = [
                gxx, "-std=c++17", "-DESP_PLATFORM=1",
                "-I", str(HOOKS_HDR.parent), "-I", str(inc),
                str(HOOKS_SRC), str(driver), str(common_o), "-o", str(exe),
            ]
            res = subprocess.run(cmd, capture_output=True, text=True, check=False)
            self.assertEqual(res.returncode, 0, msg=res.stderr)
            run_res = subprocess.run([str(exe)], capture_output=True, text=True, check=False)
            self.assertEqual(run_res.returncode, 0, msg=run_res.stderr)

    def test_codegen_export_with_hooks_template(self) -> None:
        if not (CODEGEN_ROOT / "jsonui_codegen").is_dir():
            self.skipTest("tools/jsonui_codegen not present")
        ir_dump_env = os.environ.get("JSONUI_IR_DUMP", "")
        ir_dump = Path(ir_dump_env) if ir_dump_env else (REPO_ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump")
        if not ir_dump.is_file():
            self.skipTest("jsonui_ir_dump host binary not built")
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "exported"
            env = dict(os.environ, PYTHONPATH=str(CODEGEN_ROOT), JSONUI_IR_DUMP=str(ir_dump))
            cmd = [
                sys.executable, "-m", "jsonui_codegen", "export",
                "--doc", str(DESIGN_7SCREEN_ROOT),
                "--out", str(out_dir),
                "--name", "smart_home_launcher",
                "--board", "esp32_p4x_function_ev",
                "--hooks-template", str(HOOKS_SRC),
                "--skip-littlefs-json", "--force",
            ]
            res = subprocess.run(cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res.returncode, 0, msg=res.stderr + "\n" + res.stdout)
            exported_hooks = list(out_dir.rglob("app_hooks.cpp"))
            self.assertTrue(exported_hooks, "exported project must contain app_hooks.cpp")
            self.assertIn("smart_home_register_backend", exported_hooks[0].read_text(encoding="utf-8"))
            exported_headers = list(out_dir.rglob("app_hooks.h"))
            self.assertTrue(exported_headers, "exported project must contain app_hooks.h")
            self.assertIn("smart_home_register_backend", exported_headers[0].read_text(encoding="utf-8"))
            exported_pages = list(out_dir.rglob("jsonui_*_pages.c"))
            self.assertTrue(exported_pages, "exported project must contain generated pages C source")
            pages_src = exported_pages[0].read_text(encoding="utf-8")
            self.assertIn("jsonui_bar_drag_event_cb", pages_src)
            self.assertIn("LV_EVENT_VALUE_CHANGED", pages_src)
            exported_main = out_dir / "idf" / "main" / "main.cpp"
            self.assertTrue(exported_main.is_file(), "exported project must contain idf/main/main.cpp")
            main_src = exported_main.read_text(encoding="utf-8")
            self.assertIn("nvs_flash_init()", main_src)
            self.assertIn("nvs_flash_erase()", main_src)
            exported_aot = out_dir / "design" / "root.aot.json"
            self.assertTrue(exported_aot.is_file(), "exported project must preserve design/root.aot.json")
            exported_inits = list(out_dir.rglob("jsonui_smart_home_launcher_init.c"))
            self.assertTrue(exported_inits, "exported project must contain generated init C source")
            exported_init_src = exported_inits[0].read_text(encoding="utf-8")
            for sid in (
                "smart_home_dashboard",
                "rooms_hub",
                "climate_air_hub",
                "security_doorbell",
                "appliances_media",
                "minimalist_cards",
                "system_settings",
            ):
                self.assertRegex(
                    exported_init_src,
                    rf'\{{\s*"{sid}"\s*,\s*"/{sid}"\s*,\s*{sid}_page_create\s*,\s*false\s*,\s*true\s*,',
                    f"exported init.c missing prewarm=true for {sid}",
                )

            legacy_hdr = (
                '#pragma once\n#include "lvgl.h"\n#ifdef __cplusplus\nextern "C" {\n#endif\n'
                '/* jsonui:user-hooks-begin */\n'
                'void app_hooks_init(void);\n'
                'void app_hooks_started(void);\n'
                'void app_hooks_action(const char *action, lv_obj_t *target);\n'
                'void app_hooks_stop(void);\n'
                '/* jsonui:user-hooks-end */\n'
                '#ifdef __cplusplus\n}\n#endif\n'
            )
            exported_headers[0].write_text(legacy_hdr, encoding="utf-8")
            res2 = subprocess.run(cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res2.returncode, 0, msg=res2.stderr + "\n" + res2.stdout)
            upgraded_hdr = exported_headers[0].read_text(encoding="utf-8")
            self.assertIn("void smart_home_register_backend(", upgraded_hdr)
            self.assertIn("void (*cb)(const char *entity_id", upgraded_hdr)
            self.assertIn("app_hooks_wired_screen_mask", upgraded_hdr)

            # Re-export workflow A: plain export (unmodified starter) -> --force --hooks-template
            # must upgrade to the complete template unit and compile cleanly in both Host and ESP modes.
            plain_dir = Path(tmp) / "plain_then_template"
            plain_cmd = [
                sys.executable, "-m", "jsonui_codegen", "export",
                "--doc", str(DESIGN_7SCREEN_ROOT),
                "--out", str(plain_dir),
                "--name", "smart_home_launcher",
                "--board", "esp32_p4x_function_ev",
                "--skip-littlefs-json", "--force",
            ]
            r_plain = subprocess.run(plain_cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False)
            self.assertEqual(r_plain.returncode, 0, msg=r_plain.stderr + "\n" + r_plain.stdout)

            upgrade_cmd = plain_cmd + ["--hooks-template", str(HOOKS_SRC)]
            r_upgrade = subprocess.run(upgrade_cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False)
            self.assertEqual(r_upgrade.returncode, 0, msg=r_upgrade.stderr + "\n" + r_upgrade.stdout)
            upgraded_cpp = plain_dir / "user" / "app_hooks.cpp"
            upgraded_h = plain_dir / "user" / "app_hooks.h"
            self.assertIn("current_wired_screen_mask", upgraded_cpp.read_text(encoding="utf-8"))
            self.assertIn("smart_home_register_backend", upgraded_h.read_text(encoding="utf-8"))

            gxx = shutil.which("g++")
            if gxx:
                inc = Path(tmp) / "stub_inc"
                inc.mkdir()
                for rel, content in _STUB_HEADERS.items():
                    p = inc / rel
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_text(content, encoding="utf-8")
                for extra_flags in ([], ["-DESP_PLATFORM=1"]):
                    compile_res = subprocess.run(
                        [
                            gxx, "-std=c++17", "-fsyntax-only", *extra_flags,
                            "-I", str(plain_dir / "user"), "-I", str(inc), str(upgraded_cpp),
                        ],
                        capture_output=True, text=True, check=False,
                    )
                    self.assertEqual(
                        compile_res.returncode, 0,
                        msg=f"re-exported app_hooks.cpp failed with {extra_flags}:\n{compile_res.stderr}",
                    )

            # Re-export workflow B: plain export + user customization -> --force --hooks-template
            # must reject incompatible merge with E205, keep custom hooks untouched, and stay buildable.
            custom_dir = Path(tmp) / "plain_custom_then_template"
            custom_plain_cmd = [
                sys.executable, "-m", "jsonui_codegen", "export",
                "--doc", str(DESIGN_7SCREEN_ROOT),
                "--out", str(custom_dir),
                "--name", "smart_home_launcher",
                "--board", "esp32_p4x_function_ev",
                "--skip-littlefs-json", "--force",
            ]
            r_cplain = subprocess.run(custom_plain_cmd, cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False)
            self.assertEqual(r_cplain.returncode, 0, msg=r_cplain.stderr + "\n" + r_cplain.stdout)

            custom_cpp_path = custom_dir / "user" / "app_hooks.cpp"
            custom_h_path = custom_dir / "user" / "app_hooks.h"
            orig_h = custom_h_path.read_text(encoding="utf-8")
            customized_cpp = custom_cpp_path.read_text(encoding="utf-8").replace(
                "void app_hooks_init(void)\n{\n}",
                "void app_hooks_init(void)\n{\n    /* user_custom_hook_marker */\n}",
            )
            custom_cpp_path.write_text(customized_cpp, encoding="utf-8")

            r_conflict = subprocess.run(
                custom_plain_cmd + ["--hooks-template", str(HOOKS_SRC)],
                cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, check=False,
            )
            self.assertNotEqual(r_conflict.returncode, 0, "customized starter + stateful --hooks-template must not silently merge")
            diag = r_conflict.stderr + "\n" + r_conflict.stdout
            self.assertIn("E205", diag)
            self.assertIn("user/app_hooks.cpp", diag)
            self.assertEqual(custom_cpp_path.read_text(encoding="utf-8"), customized_cpp)
            self.assertEqual(custom_h_path.read_text(encoding="utf-8"), orig_h)
            if gxx:
                compile_orig = subprocess.run(
                    [
                        gxx, "-std=c++17", "-fsyntax-only",
                        "-I", str(custom_dir / "user"), "-I", str(Path(tmp) / "stub_inc"), str(custom_cpp_path),
                    ],
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(compile_orig.returncode, 0, msg=f"original project broken after E205:\n{compile_orig.stderr}")


if __name__ == "__main__":
    unittest.main()
