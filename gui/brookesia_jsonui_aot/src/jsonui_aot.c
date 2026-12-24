/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/jsonui_style.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(ESP_PLATFORM)
#   include "esp_timer.h"
#else
#   include <time.h>
#endif

#define JSONUI_STRING_SUBJECT_SIZE 128

/* ------------------------------------------------------------------------- */
/* Profile counters                                                           */
/* ------------------------------------------------------------------------- */

static jsonui_profile_t s_profile;

static uint64_t profile_now_us(void)
{
#if defined(ESP_PLATFORM)
    return (uint64_t)esp_timer_get_time();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)ts.tv_nsec / 1000ULL;
#endif
}

void jsonui_profile_reset(void)
{
    memset(&s_profile, 0, sizeof(s_profile));
}

const jsonui_profile_t *jsonui_profile_get(void)
{
    return &s_profile;
}

void jsonui_profile_add_style(uint64_t us)
{
    s_profile.style_us += us;
}

void jsonui_profile_add_placement(uint64_t us)
{
    s_profile.placement_us += us;
}

void jsonui_profile_add_registry(uint64_t us)
{
    s_profile.registry_us += us;
}

void jsonui_profile_add_font(uint64_t us)
{
    s_profile.font_us += us;
}

void jsonui_profile_add_event(uint64_t us)
{
    s_profile.event_us += us;
}

void jsonui_profile_add_layout(uint64_t us)
{
    s_profile.layout_us += us;
}

void jsonui_profile_begin_style(uint64_t *start_us)
{
    if (start_us != NULL) {
        *start_us = profile_now_us();
    }
}

void jsonui_profile_end_style(uint64_t *start_us)
{
    if (start_us != NULL) {
        s_profile.style_us += profile_now_us() - *start_us;
    }
}

void jsonui_profile_begin_object(uint64_t *start_us)
{
    if (start_us != NULL) {
        *start_us = profile_now_us();
    }
}

void jsonui_profile_end_object(uint64_t *start_us)
{
    if (start_us != NULL) {
        s_profile.object_us += profile_now_us() - *start_us;
    }
}

void jsonui_profile_begin_layout(uint64_t *start_us)
{
    if (start_us != NULL) {
        *start_us = profile_now_us();
    }
}

void jsonui_profile_end_layout(uint64_t *start_us)
{
    if (start_us != NULL) {
        s_profile.layout_us += profile_now_us() - *start_us;
    }
}

#if LV_USE_TINY_TTF
#   include "lvgl/src/libs/tiny_ttf/lv_tiny_ttf.h"
#endif

#if LV_USE_FREETYPE
#   if __has_include("lvgl/font/lv_freetype.h")
#       include "lvgl/font/lv_freetype.h"
#   elif __has_include("src/libs/freetype/lv_freetype.h")
#       include "src/libs/freetype/lv_freetype.h"
#   elif __has_include("lvgl/src/libs/freetype/lv_freetype.h")
#       include "lvgl/src/libs/freetype/lv_freetype.h"
#   endif
#endif

/* ------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* ------------------------------------------------------------------------- */

static char *dup_string(const char *text)
{
    if (text == NULL) {
        text = "";
    }
    const size_t length = strlen(text);
    char *copy = (char *)lv_malloc(length + 1);
    if (copy != NULL) {
        memcpy(copy, text, length + 1);
    }
    return copy;
}

static uint32_t parse_color(const char *text, bool *ok)
{
    if (ok != NULL) {
        *ok = false;
    }
    if (text == NULL || strlen(text) != 7 || text[0] != '#') {
        return 0;
    }
    char *end = NULL;
    const unsigned long value = strtoul(text + 1, &end, 16);
    if (end == NULL || *end != '\0') {
        return 0;
    }
    if (ok != NULL) {
        *ok = true;
    }
    return (uint32_t)value;
}

/* ------------------------------------------------------------------------- */
/* Font registry                                                              */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_font_entry {
    char *id;
    const lv_font_t *font;
    int kind; /* 0 external, 1 tiny_ttf, 2 freetype */
    int32_t size; /* 0 = size-independent (precompiled); >0 for file fonts */
    struct jsonui_font_entry *next;
} jsonui_font_entry_t;

static jsonui_font_entry_t *s_fonts;
static jsonui_font_lazy_loader_t s_font_lazy_loader;
static jsonui_font_resolver_t s_font_resolver;

void jsonui_font_set_lazy_loader(jsonui_font_lazy_loader_t loader)
{
    s_font_lazy_loader = loader;
}

void jsonui_font_set_default_resolver(jsonui_font_resolver_t resolver)
{
    s_font_resolver = resolver;
}

static const lv_font_t *default_font_for_size(int32_t size)
{
#if LV_FONT_MONTSERRAT_48
    if (size >= 48) {
        return &lv_font_montserrat_48;
    }
#endif
#if LV_FONT_MONTSERRAT_44
    if (size >= 44) {
        return &lv_font_montserrat_44;
    }
#endif
#if LV_FONT_MONTSERRAT_40
    if (size >= 40) {
        return &lv_font_montserrat_40;
    }
#endif
#if LV_FONT_MONTSERRAT_36
    if (size >= 36) {
        return &lv_font_montserrat_36;
    }
#endif
#if LV_FONT_MONTSERRAT_32
    if (size >= 32) {
        return &lv_font_montserrat_32;
    }
#endif
#if LV_FONT_MONTSERRAT_28
    if (size >= 28) {
        return &lv_font_montserrat_28;
    }
#endif
#if LV_FONT_MONTSERRAT_24
    if (size >= 24) {
        return &lv_font_montserrat_24;
    }
#endif
#if LV_FONT_MONTSERRAT_22
    if (size >= 22) {
        return &lv_font_montserrat_22;
    }
#endif
#if LV_FONT_MONTSERRAT_20
    if (size >= 20) {
        return &lv_font_montserrat_20;
    }
#endif
#if LV_FONT_MONTSERRAT_18
    if (size >= 18) {
        return &lv_font_montserrat_18;
    }
#endif
#if LV_FONT_MONTSERRAT_16
    if (size >= 16) {
        return &lv_font_montserrat_16;
    }
#endif
#if LV_FONT_MONTSERRAT_14
    if (size >= 14) {
        return &lv_font_montserrat_14;
    }
#endif
#if LV_FONT_MONTSERRAT_12
    if (size >= 12) {
        return &lv_font_montserrat_12;
    }
#endif
#if LV_FONT_MONTSERRAT_10
    if (size >= 10) {
        return &lv_font_montserrat_10;
    }
#endif
#if LV_FONT_MONTSERRAT_8
    (void)size;
    return &lv_font_montserrat_8;
#else
    (void)size;
    return LV_FONT_DEFAULT;
#endif
}

static jsonui_font_entry_t *font_find_exact(const char *id, int32_t size)
{
    for (jsonui_font_entry_t *entry = s_fonts; entry != NULL; entry = entry->next) {
        if (strcmp(entry->id, id) == 0 && entry->size == size) {
            return entry;
        }
    }
    return NULL;
}

static jsonui_font_entry_t *font_find(const char *id, int32_t size)
{
    jsonui_font_entry_t *entry = font_find_exact(id, size);
    if (entry != NULL) {
        return entry;
    }
    return font_find_exact(id, 0);
}

void jsonui_font_register(const char *id, const lv_font_t *font)
{
    if (id == NULL || *id == '\0' || font == NULL) {
        return;
    }
    jsonui_font_entry_t *entry = font_find_exact(id, 0);
    if (entry == NULL) {
        entry = (jsonui_font_entry_t *)lv_malloc(sizeof(*entry));
        if (entry == NULL) {
            return;
        }
        entry->id = dup_string(id);
        entry->size = 0;
        entry->next = s_fonts;
        s_fonts = entry;
    } else if (entry->kind != 0) {
        /* Replace an owned font: release the previous one below. */
        if (entry->kind == 1) {
#if LV_USE_TINY_TTF
            lv_tiny_ttf_destroy((lv_font_t *)entry->font);
#endif
        } else if (entry->kind == 2) {
#if LV_USE_FREETYPE
            lv_freetype_font_delete((lv_font_t *)entry->font);
#endif
        }
    }
    entry->font = font;
    entry->kind = 0;
}

bool jsonui_font_register_file(const char *id, const char *path, int32_t size)
{
    if (id == NULL || *id == '\0' || path == NULL || *path == '\0') {
        return false;
    }
    lv_font_t *font = NULL;
    int kind = 0;
#if LV_USE_TINY_TTF
    font = lv_tiny_ttf_create_file(path, size);
    kind = 1;
#elif LV_USE_FREETYPE
    font = lv_freetype_font_create(path, LV_FREETYPE_FONT_RENDER_MODE_BITMAP, (uint32_t)size,
                                   LV_FREETYPE_FONT_STYLE_NORMAL);
    kind = 2;
#else
    (void)size;
#endif
    if (font == NULL) {
        return false;
    }

    jsonui_font_entry_t *entry = font_find_exact(id, size);
    if (entry == NULL) {
        entry = (jsonui_font_entry_t *)lv_malloc(sizeof(*entry));
        if (entry == NULL) {
            return false;
        }
        entry->id = dup_string(id);
        entry->size = size;
        entry->next = s_fonts;
        s_fonts = entry;
    } else if (entry->kind == 1) {
#if LV_USE_TINY_TTF
        lv_tiny_ttf_destroy((lv_font_t *)entry->font);
#endif
    } else if (entry->kind == 2) {
#if LV_USE_FREETYPE
        lv_freetype_font_delete((lv_font_t *)entry->font);
#endif
    }
    entry->font = font;
    entry->kind = kind;
    return true;
}

const lv_font_t *jsonui_font_get(const char *id, int32_t size)
{
    const uint64_t start = profile_now_us();
    if (id != NULL && *id != '\0') {
        jsonui_font_entry_t *entry = font_find(id, size);
        if (entry != NULL && entry->font != NULL) {
            jsonui_profile_add_font(profile_now_us() - start);
            return entry->font;
        }
        if (s_font_lazy_loader != NULL && s_font_lazy_loader(id, size)) {
            entry = font_find(id, size);
            if (entry != NULL && entry->font != NULL) {
                jsonui_profile_add_font(profile_now_us() - start);
                return entry->font;
            }
        }
    }
    jsonui_profile_add_font(profile_now_us() - start);
    if (s_font_resolver != NULL) {
        const lv_font_t *resolved = s_font_resolver(size);
        if (resolved != NULL) {
            return resolved;
        }
    }
    return default_font_for_size(size);
}

void jsonui_font_reset(void)
{
    s_font_lazy_loader = NULL;
    s_font_resolver = NULL;
    jsonui_font_entry_t *entry = s_fonts;
    while (entry != NULL) {
        jsonui_font_entry_t *next = entry->next;
        if (entry->kind == 1) {
#if LV_USE_TINY_TTF
            lv_tiny_ttf_destroy((lv_font_t *)entry->font);
#endif
        } else if (entry->kind == 2) {
#if LV_USE_FREETYPE
            lv_freetype_font_delete((lv_font_t *)entry->font);
#endif
        }
        lv_free(entry->id);
        lv_free(entry);
        entry = next;
    }
    s_fonts = NULL;
}

/* ------------------------------------------------------------------------- */
/* Image registry                                                             */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_image_entry {
    char *id;
    const lv_image_dsc_t *image;
    struct jsonui_image_entry *next;
} jsonui_image_entry_t;

static jsonui_image_entry_t *s_images;
static jsonui_image_lazy_loader_t s_image_lazy_loader;

void jsonui_image_set_lazy_loader(jsonui_image_lazy_loader_t loader)
{
    s_image_lazy_loader = loader;
}

void jsonui_image_register(const char *id, const lv_image_dsc_t *image)
{
    if (id == NULL || *id == '\0' || image == NULL) {
        return;
    }
    jsonui_image_entry_t *entry = s_images;
    while (entry != NULL) {
        if (strcmp(entry->id, id) == 0) {
            entry->image = image;
            return;
        }
        entry = entry->next;
    }
    entry = (jsonui_image_entry_t *)lv_malloc(sizeof(*entry));
    if (entry == NULL) {
        return;
    }
    entry->id = dup_string(id);
    entry->image = image;
    entry->next = s_images;
    s_images = entry;
}

const lv_image_dsc_t *jsonui_image_get(const char *id)
{
    if (id == NULL) {
        return NULL;
    }
    for (jsonui_image_entry_t *entry = s_images; entry != NULL; entry = entry->next) {
        if (strcmp(entry->id, id) == 0) {
            return entry->image;
        }
    }
    if (s_image_lazy_loader != NULL && s_image_lazy_loader(id)) {
        for (jsonui_image_entry_t *entry = s_images; entry != NULL; entry = entry->next) {
            if (strcmp(entry->id, id) == 0) {
                return entry->image;
            }
        }
    }
    return NULL;
}

void jsonui_image_reset(void)
{
    s_image_lazy_loader = NULL;
    jsonui_image_entry_t *entry = s_images;
    while (entry != NULL) {
        jsonui_image_entry_t *next = entry->next;
        lv_free(entry->id);
        lv_free(entry);
        entry = next;
    }
    s_images = NULL;
}

/* ------------------------------------------------------------------------- */
/* Data subjects                                                              */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_subject_entry {
    char *key;
    int type; /* 0 int, 1 string */
    bool has_value;
    lv_subject_t subject;
    char buffer[JSONUI_STRING_SUBJECT_SIZE];
    struct jsonui_subject_entry *next;
} jsonui_subject_entry_t;

static jsonui_subject_entry_t *s_subjects;

static jsonui_subject_entry_t *subject_find(const char *key)
{
    if (key == NULL) {
        return NULL;
    }
    for (jsonui_subject_entry_t *entry = s_subjects; entry != NULL; entry = entry->next) {
        if (strcmp(entry->key, key) == 0) {
            return entry;
        }
    }
    return NULL;
}

static jsonui_subject_entry_t *subject_create(const char *key, int type)
{
    jsonui_subject_entry_t *entry = (jsonui_subject_entry_t *)lv_malloc(sizeof(*entry));
    if (entry == NULL) {
        return NULL;
    }
    memset(entry, 0, sizeof(*entry));
    entry->key = dup_string(key);
    if (entry->key == NULL) {
        lv_free(entry);
        return NULL;
    }
    entry->type = type;
    if (type == 0) {
        lv_subject_init_int(&entry->subject, 0);
    } else {
        entry->buffer[0] = '\0';
        lv_subject_init_string(&entry->subject, entry->buffer, NULL, sizeof(entry->buffer), "");
    }
    entry->next = s_subjects;
    s_subjects = entry;
    return entry;
}

static jsonui_subject_entry_t *subject_get_or_create(const char *key, int type)
{
    if (key == NULL || *key == '\0') {
        return NULL;
    }
    jsonui_subject_entry_t *entry = subject_find(key);
    if (entry != NULL) {
        if (entry->type != type) {
            return NULL;
        }
        return entry;
    }
    return subject_create(key, type);
}

bool jsonui_subject_register_int(const char *key, int32_t initial)
{
    if (key == NULL || *key == '\0') {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_find(key);
    if (entry != NULL) {
        if (entry->type != 0) {
            return false;
        }
        lv_subject_set_int(&entry->subject, initial);
        entry->has_value = false;
        return true;
    }
    entry = subject_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    lv_subject_set_int(&entry->subject, initial);
    entry->has_value = false;
    return true;
}

bool jsonui_subject_register_string(const char *key, const char *initial)
{
    if (key == NULL || *key == '\0') {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_find(key);
    if (entry != NULL) {
        if (entry->type != 1) {
            return false;
        }
        lv_subject_copy_string(&entry->subject, initial != NULL ? initial : "");
        entry->has_value = false;
        return true;
    }
    entry = subject_create(key, 1);
    if (entry == NULL) {
        return false;
    }
    lv_subject_copy_string(&entry->subject, initial != NULL ? initial : "");
    entry->has_value = false;
    return true;
}

bool jsonui_subject_set_int(const char *key, int32_t value)
{
    if (key == NULL || *key == '\0') {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_find(key);
    if (entry == NULL) {
        entry = subject_create(key, 0);
        if (entry == NULL) {
            return false;
        }
    } else if (entry->type != 0) {
        return false;
    }
    /* An unwritten int subject is already 0. LVGL skips the observer when the
     * stored value does not change, so an explicit write of 0 has to notify
     * anyway. That is what clears a click area or replaces a static step. */
    const bool first_write = !entry->has_value;
    entry->has_value = true;
    if (first_write && lv_subject_get_int(&entry->subject) == value) {
        lv_subject_notify(&entry->subject);
        return true;
    }
    lv_subject_set_int(&entry->subject, value);
    return true;
}

bool jsonui_subject_set_string(const char *key, const char *value)
{
    if (key == NULL || *key == '\0') {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_find(key);
    if (entry == NULL) {
        entry = subject_create(key, 1);
        if (entry == NULL) {
            return false;
        }
    } else if (entry->type != 1) {
        return false;
    }
    entry->has_value = true;
    lv_subject_copy_string(&entry->subject, value != NULL ? value : "");
    return true;
}

int32_t jsonui_subject_get_int(const char *key)
{
    jsonui_subject_entry_t *entry = subject_find(key);
    return entry != NULL && entry->type == 0 ? lv_subject_get_int(&entry->subject) : 0;
}

const char *jsonui_subject_get_string(const char *key)
{
    jsonui_subject_entry_t *entry = subject_find(key);
    return entry != NULL && entry->type == 1 ? lv_subject_get_string(&entry->subject) : "";
}

bool jsonui_subject_has(const char *key)
{
    return subject_find(key) != NULL;
}

static void observer_nodes_clear_all(void);

void jsonui_subject_reset(void)
{
    observer_nodes_clear_all();
    jsonui_subject_entry_t *entry = s_subjects;
    while (entry != NULL) {
        jsonui_subject_entry_t *next = entry->next;
        lv_subject_deinit(&entry->subject);
        lv_free(entry->key);
        lv_free(entry);
        entry = next;
    }
    s_subjects = NULL;
}

static void label_text_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj != NULL && lv_obj_is_valid(obj)) {
        lv_label_set_text(obj, lv_subject_get_string(subject));
    }
}

static void text_input_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj != NULL && lv_obj_is_valid(obj)) {
        lv_textarea_set_text(obj, lv_subject_get_string(subject));
    }
}

static void placeholder_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj != NULL && lv_obj_is_valid(obj)) {
        lv_textarea_set_placeholder_text(obj, lv_subject_get_string(subject));
    }
}

/* ------------------------------------------------------------------------- */
/* Range stepping (rangeProps.step): LVGL 9.5 has no native step, so snapping */
/* happens here on LV_EVENT_VALUE_CHANGED. The runtime backend applies the    */
/* same formula; keep the two implementations identical (golden/wasm parity).  */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_range_snap_ctx {
    int32_t min;
    int32_t max;
    int32_t step;
} jsonui_range_snap_ctx_t;

static int32_t range_snap_value(int32_t value, const jsonui_range_snap_ctx_t *ctx)
{
    if (ctx == NULL || ctx->step <= 1) {
        return value;
    }
    const int32_t relative = value - ctx->min + ctx->step / 2;
    int32_t snapped = ctx->min + (relative / ctx->step) * ctx->step;
    if (snapped < ctx->min) {
        snapped = ctx->min;
    }
    if (snapped > ctx->max) {
        snapped = ctx->max;
    }
    return snapped;
}

static void range_snap_handler(lv_event_t *event)
{
    const jsonui_range_snap_ctx_t *ctx = (const jsonui_range_snap_ctx_t *)lv_event_get_user_data(event);
    if (ctx == NULL) {
        return;
    }
    lv_obj_t *obj = lv_event_get_current_target(event);
    if (obj == NULL) {
        return;
    }
    int32_t current = 0;
    const bool is_slider = lv_obj_check_type(obj, &lv_slider_class);
    const bool is_bar = !is_slider && lv_obj_check_type(obj, &lv_bar_class);
    const bool is_arc = !is_slider && !is_bar && lv_obj_check_type(obj, &lv_arc_class);
    if (is_slider) {
        current = lv_slider_get_value(obj);
    } else if (is_bar) {
        current = lv_bar_get_value(obj);
    } else if (is_arc) {
        current = lv_arc_get_value(obj);
    } else {
        return;
    }
    const int32_t snapped = range_snap_value(current, ctx);
    if (snapped == current) {
        return;
    }
    /* lv_slider_set_value/lv_bar_set_value/lv_arc_set_value do not re-emit
     * LV_EVENT_VALUE_CHANGED, so this does not re-enter. */
    if (is_slider) {
        lv_slider_set_value(obj, snapped, LV_ANIM_OFF);
    } else if (is_bar) {
        lv_bar_set_value(obj, snapped, LV_ANIM_OFF);
    } else {
        lv_arc_set_value(obj, snapped);
    }
}

static void range_snap_delete_handler(lv_event_t *event);

typedef struct jsonui_range_snap_node {
    lv_obj_t *obj;
    jsonui_range_snap_ctx_t *ctx;
    struct jsonui_range_snap_node *next;
} jsonui_range_snap_node_t;

static jsonui_range_snap_node_t *s_range_snaps;

static jsonui_range_snap_ctx_t *range_snap_find(lv_obj_t *obj)
{
    for (jsonui_range_snap_node_t *node = s_range_snaps; node != NULL; node = node->next) {
        if (node->obj == obj) {
            return node->ctx;
        }
    }
    return NULL;
}

static void range_snap_unlink_and_free(lv_obj_t *obj, jsonui_range_snap_ctx_t *ctx)
{
    jsonui_range_snap_node_t **link = &s_range_snaps;
    while (*link != NULL) {
        if ((*link)->ctx == ctx || (obj != NULL && (*link)->obj == obj)) {
            jsonui_range_snap_node_t *doomed = *link;
            *link = doomed->next;
            lv_free(doomed);
            break;
        }
        link = &(*link)->next;
    }
    lv_free(ctx);
}

/* LVGL 9.5 lv_event_add() ignores lv_array_push_back() failure and still
 * returns the allocated descriptor. Verify the event list actually grew and
 * release any orphaned descriptor when insertion failed. */
static bool obj_add_event_cb_checked(lv_obj_t *obj, lv_event_cb_t cb,
                                     lv_event_code_t filter, void *user_data)
{
    const uint32_t events_before = lv_obj_get_event_count(obj);
    lv_event_dsc_t *dsc = lv_obj_add_event_cb(obj, cb, filter, user_data);
    const uint32_t events_after = lv_obj_get_event_count(obj);
    if (dsc != NULL && events_after > events_before) {
        return true;
    }
    if (dsc != NULL && events_after == events_before) {
        lv_free(dsc);
    }
    return false;
}

typedef struct jsonui_observer_node {
    lv_obj_t *obj;
    lv_observer_t *observer;
    struct jsonui_observer_node *next;
} jsonui_observer_node_t;

static jsonui_observer_node_t *s_observer_nodes;

static void observer_delete_handler(lv_event_t *event)
{
    jsonui_observer_node_t *node = (jsonui_observer_node_t *)lv_event_get_user_data(event);
    if (node == NULL) {
        return;
    }
    jsonui_observer_node_t **link = &s_observer_nodes;
    while (*link != NULL) {
        if (*link == node) {
            *link = node->next;
            break;
        }
        link = &(*link)->next;
    }
    if (node->observer != NULL) {
        lv_observer_remove(node->observer);
    }
    lv_free(node);
}

static void observer_nodes_clear_all(void)
{
    jsonui_observer_node_t *node = s_observer_nodes;
    s_observer_nodes = NULL;
    while (node != NULL) {
        jsonui_observer_node_t *next = node->next;
        if (node->obj != NULL && lv_obj_is_valid(node->obj)) {
            lv_obj_remove_event_cb_with_user_data(node->obj, observer_delete_handler, node);
        }
        if (node->observer != NULL) {
            lv_observer_remove(node->observer);
        }
        lv_free(node);
        node = next;
    }
}

/* Own the LV_EVENT_DELETE unsubscribe hook directly instead of relying on
 * lv_subject_add_observer_obj(), which discards the lv_event_dsc_t* returned
 * by lv_event_add() and leaks it when lv_array_push_back() fails in LVGL 9.5. */
static bool subject_add_observer_obj_checked(lv_subject_t *subject, lv_observer_cb_t cb,
        lv_obj_t *obj, void *user_data)
{
    jsonui_observer_node_t *node = (jsonui_observer_node_t *)lv_malloc(sizeof(*node));
    if (node == NULL) {
        return false;
    }
    lv_observer_t *observer = lv_subject_add_observer_with_target(subject, cb, obj, user_data);
    if (observer == NULL) {
        lv_free(node);
        return false;
    }
    node->obj = obj;
    node->observer = observer;
    if (!obj_add_event_cb_checked(obj, observer_delete_handler, LV_EVENT_DELETE, node)) {
        lv_observer_remove(observer);
        lv_free(node);
        return false;
    }
    node->next = s_observer_nodes;
    s_observer_nodes = node;
    return true;
}

static jsonui_range_snap_ctx_t *range_snap_attach(lv_obj_t *obj, int32_t min, int32_t max, int32_t step)
{
    jsonui_range_snap_ctx_t *existing = range_snap_find(obj);
    if (existing != NULL) {
        existing->min = min;
        existing->max = max;
        if (step > 1) {
            existing->step = step;
        }
        return existing;
    }
    jsonui_range_snap_ctx_t *ctx = (jsonui_range_snap_ctx_t *)lv_malloc(sizeof(*ctx));
    jsonui_range_snap_node_t *node = (jsonui_range_snap_node_t *)lv_malloc(sizeof(*node));
    if (ctx == NULL || node == NULL) {
        lv_free(ctx);
        lv_free(node);
        return NULL;
    }
    ctx->min = min;
    ctx->max = max;
    ctx->step = step < 1 ? 1 : step;
    node->obj = obj;
    node->ctx = ctx;
    node->next = s_range_snaps;
    s_range_snaps = node;
    if (!obj_add_event_cb_checked(obj, range_snap_handler, LV_EVENT_VALUE_CHANGED, ctx) ||
            !obj_add_event_cb_checked(obj, range_snap_delete_handler, LV_EVENT_DELETE, ctx)) {
        lv_obj_remove_event_cb_with_user_data(obj, range_snap_handler, ctx);
        lv_obj_remove_event_cb_with_user_data(obj, range_snap_delete_handler, ctx);
        range_snap_unlink_and_free(obj, ctx);
        return NULL;
    }
    return ctx;
}

static void range_snap_delete_handler(lv_event_t *event)
{
    jsonui_range_snap_ctx_t *ctx = (jsonui_range_snap_ctx_t *)lv_event_get_user_data(event);
    lv_obj_t *obj = lv_event_get_target(event);
    range_snap_unlink_and_free(obj, ctx);
}

void jsonui_range_snap_register(lv_obj_t *obj, int32_t min, int32_t max, int32_t step)
{
    if (obj == NULL || step <= 1) {
        return;
    }
    (void)range_snap_attach(obj, min, max, step);
}

static jsonui_subject_entry_t *subject_from_lv(const lv_subject_t *subject)
{
    if (subject == NULL) {
        return NULL;
    }
    for (jsonui_subject_entry_t *entry = s_subjects; entry != NULL; entry = entry->next) {
        if (&entry->subject == subject) {
            return entry;
        }
    }
    return NULL;
}

static bool subject_was_written(const lv_subject_t *subject)
{
    const jsonui_subject_entry_t *entry = subject_from_lv(subject);
    return entry != NULL && entry->has_value;
}

static void step_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    jsonui_range_snap_ctx_t *ctx = (jsonui_range_snap_ctx_t *)lv_observer_get_user_data(observer);
    if (ctx == NULL || !subject_was_written(subject)) {
        /* LVGL notifies a new observer immediately. An unwritten int subject
         * is 0, and treating that as a write would replace a static step. */
        return;
    }
    const int32_t step = lv_subject_get_int(subject);
    /* step <= 1 disables snapping (range_snap_value is a no-op), matching the
     * runtime backend's sync_range_snap. The context stays registered so the
     * step can grow again later without re-attaching event callbacks. */
    ctx->step = step < 1 ? 1 : step;
}

static void value_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj == NULL || !lv_obj_is_valid(obj)) {
        return;
    }
    const int32_t value = lv_subject_get_int(subject);
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        lv_slider_set_value(obj, value, LV_ANIM_OFF);
    } else if (lv_obj_check_type(obj, &lv_bar_class)) {
        lv_bar_set_value(obj, value, LV_ANIM_OFF);
    } else if (lv_obj_check_type(obj, &lv_arc_class)) {
        lv_arc_set_value(obj, value);
    }
}

static void checked_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj == NULL || !lv_obj_is_valid(obj)) {
        return;
    }
    if (lv_subject_get_int(subject) != 0) {
        lv_obj_add_state(obj, LV_STATE_CHECKED);
    } else {
        lv_obj_remove_state(obj, LV_STATE_CHECKED);
    }
}

static void selected_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj != NULL && lv_obj_is_valid(obj)) {
        lv_dropdown_set_selected(obj, (uint32_t)lv_subject_get_int(subject));
    }
}

static void hidden_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj == NULL || !lv_obj_is_valid(obj)) {
        return;
    }
    if (lv_subject_get_int(subject) != 0) {
        lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
    }
}

static void disabled_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj == NULL || !lv_obj_is_valid(obj)) {
        return;
    }
    if (lv_subject_get_int(subject) != 0) {
        lv_obj_add_state(obj, LV_STATE_DISABLED);
    } else {
        lv_obj_remove_state(obj, LV_STATE_DISABLED);
    }
}

static void click_area_observer(lv_observer_t *observer, lv_subject_t *subject)
{
    lv_obj_t *obj = lv_observer_get_target_obj(observer);
    if (obj == NULL || !lv_obj_is_valid(obj) || !subject_was_written(subject)) {
        return;
    }
    const int32_t area = lv_subject_get_int(subject);
    /* Negative values are rejected, matching the FULL binding. An explicit 0
     * clears an extension. The initial observer notification of an unwritten
     * subject must not wipe a click area the widget already has. */
    if (area < 0) {
        return;
    }
    lv_obj_set_ext_click_area(obj, area);
}

static int32_t current_range_value(lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        return lv_slider_get_value(obj);
    }
    if (lv_obj_check_type(obj, &lv_bar_class)) {
        return lv_bar_get_value(obj);
    }
    if (lv_obj_check_type(obj, &lv_arc_class)) {
        return lv_arc_get_value(obj);
    }
    return 0;
}

bool jsonui_bind_label_text(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 1);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        lv_label_set_text(obj, lv_subject_get_string(&entry->subject));
    } else {
        const char *current = lv_label_get_text(obj);
        lv_subject_copy_string(&entry->subject, current != NULL ? current : "");
    }
    return subject_add_observer_obj_checked(&entry->subject, label_text_observer, obj, NULL);
}

bool jsonui_bind_text_input(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 1);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        lv_textarea_set_text(obj, lv_subject_get_string(&entry->subject));
    } else {
        const char *current = lv_textarea_get_text(obj);
        lv_subject_copy_string(&entry->subject, current != NULL ? current : "");
    }
    return subject_add_observer_obj_checked(&entry->subject, text_input_observer, obj, NULL);
}

bool jsonui_bind_placeholder(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 1);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        lv_textarea_set_placeholder_text(obj, lv_subject_get_string(&entry->subject));
    } else {
        const char *current = lv_textarea_get_placeholder_text(obj);
        lv_subject_copy_string(&entry->subject, current != NULL ? current : "");
    }
    return subject_add_observer_obj_checked(&entry->subject, placeholder_observer, obj, NULL);
}

bool jsonui_bind_value(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        const int32_t value = lv_subject_get_int(&entry->subject);
        if (lv_obj_check_type(obj, &lv_slider_class)) {
            lv_slider_set_value(obj, value, LV_ANIM_OFF);
        } else if (lv_obj_check_type(obj, &lv_bar_class)) {
            lv_bar_set_value(obj, value, LV_ANIM_OFF);
        } else if (lv_obj_check_type(obj, &lv_arc_class)) {
            lv_arc_set_value(obj, value);
        }
    } else {
        lv_subject_set_int(&entry->subject, current_range_value(obj));
    }
    return subject_add_observer_obj_checked(&entry->subject, value_observer, obj, NULL);
}

bool jsonui_bind_checked(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        if (lv_subject_get_int(&entry->subject) != 0) {
            lv_obj_add_state(obj, LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(obj, LV_STATE_CHECKED);
        }
    } else {
        lv_subject_set_int(&entry->subject, lv_obj_has_state(obj, LV_STATE_CHECKED) ? 1 : 0);
    }
    return subject_add_observer_obj_checked(&entry->subject, checked_observer, obj, NULL);
}

bool jsonui_bind_selected(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        lv_dropdown_set_selected(obj, (uint32_t)lv_subject_get_int(&entry->subject));
    } else {
        lv_subject_set_int(&entry->subject, (int32_t)lv_dropdown_get_selected(obj));
    }
    return subject_add_observer_obj_checked(&entry->subject, selected_observer, obj, NULL);
}

bool jsonui_bind_hidden(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        if (lv_subject_get_int(&entry->subject) != 0) {
            lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
        }
    } else {
        lv_subject_set_int(&entry->subject, lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN) ? 1 : 0);
    }
    return subject_add_observer_obj_checked(&entry->subject, hidden_observer, obj, NULL);
}

bool jsonui_bind_disabled(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        if (lv_subject_get_int(&entry->subject) != 0) {
            lv_obj_add_state(obj, LV_STATE_DISABLED);
        } else {
            lv_obj_remove_state(obj, LV_STATE_DISABLED);
        }
    } else {
        lv_subject_set_int(&entry->subject, lv_obj_has_state(obj, LV_STATE_DISABLED) ? 1 : 0);
    }
    return subject_add_observer_obj_checked(&entry->subject, disabled_observer, obj, NULL);
}

bool jsonui_bind_click_area(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    if (entry->has_value) {
        const int32_t area = lv_subject_get_int(&entry->subject);
        if (area >= 0) {
            lv_obj_set_ext_click_area(obj, area);
        }
    }
    return subject_add_observer_obj_checked(&entry->subject, click_area_observer, obj, NULL);
}

bool jsonui_bind_step(lv_obj_t *obj, const char *key)
{
    if (obj == NULL) {
        return false;
    }
    int32_t min = 0;
    int32_t max = 100;
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        min = lv_slider_get_min_value(obj);
        max = lv_slider_get_max_value(obj);
    } else if (lv_obj_check_type(obj, &lv_bar_class)) {
        min = lv_bar_get_min_value(obj);
        max = lv_bar_get_max_value(obj);
    } else if (lv_obj_check_type(obj, &lv_arc_class)) {
        min = lv_arc_get_min_value(obj);
        max = lv_arc_get_max_value(obj);
    } else {
        return false;
    }
    jsonui_subject_entry_t *entry = subject_get_or_create(key, 0);
    if (entry == NULL) {
        return false;
    }
    /* Reuse the static snap context so one VALUE_CHANGED callback remains.
     * A subject that has not been written keeps that static step. */
    jsonui_range_snap_ctx_t *ctx = range_snap_find(obj);
    bool created_ctx = false;
    int32_t prev_step = 1;
    if (ctx == NULL) {
        int32_t step = 1;
        if (entry->has_value) {
            step = lv_subject_get_int(&entry->subject);
        }
        ctx = range_snap_attach(obj, min, max, step < 1 ? 1 : step);
        if (ctx == NULL) {
            return false;
        }
        created_ctx = true;
    } else {
        prev_step = ctx->step;
        if (entry->has_value) {
            const int32_t step = lv_subject_get_int(&entry->subject);
            ctx->step = step < 1 ? 1 : step;
        }
    }
    if (!subject_add_observer_obj_checked(&entry->subject, step_observer, obj, ctx)) {
        if (created_ctx) {
            lv_obj_remove_event_cb_with_user_data(obj, range_snap_handler, ctx);
            lv_obj_remove_event_cb_with_user_data(obj, range_snap_delete_handler, ctx);
            range_snap_unlink_and_free(obj, ctx);
        } else {
            ctx->step = prev_step;
        }
        return false;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* View registry                                                              */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_view_item {
    char *path;
    lv_obj_t *obj;
    bool press_lost_since_pressed;
    bool press_tracking;
} jsonui_view_item_t;

struct jsonui_view_registry {
    jsonui_view_item_t *items;
    size_t count;
    size_t capacity;
    void **allocs;
    size_t alloc_count;
    size_t alloc_capacity;
};

/* Live-registry tracking: event handlers may destroy the page they run on,
 * which frees the view registry mid-dispatch. Handlers copy their context to
 * the stack, then re-validate the registry against this list. */
static jsonui_view_registry_t **s_live_registries;
static size_t s_live_registry_count;
static size_t s_live_registry_capacity;

static bool registry_track_live(jsonui_view_registry_t *registry)
{
    if (registry == NULL) {
        return false;
    }
    if (s_live_registry_count == s_live_registry_capacity) {
        const size_t capacity = s_live_registry_capacity == 0 ? 4 : s_live_registry_capacity * 2;
        jsonui_view_registry_t **slots =
            (jsonui_view_registry_t **)lv_realloc(s_live_registries, capacity * sizeof(*slots));
        if (slots == NULL) {
            return false;
        }
        s_live_registries = slots;
        s_live_registry_capacity = capacity;
    }
    s_live_registries[s_live_registry_count++] = registry;
    return true;
}

static void registry_untrack_live(jsonui_view_registry_t *registry)
{
    for (size_t i = 0; i < s_live_registry_count; ++i) {
        if (s_live_registries[i] == registry) {
            s_live_registries[i] = s_live_registries[--s_live_registry_count];
            return;
        }
    }
}

static bool registry_is_live(const jsonui_view_registry_t *registry)
{
    for (size_t i = 0; i < s_live_registry_count; ++i) {
        if (s_live_registries[i] == registry) {
            return true;
        }
    }
    return false;
}

jsonui_view_registry_t *jsonui_registry_create(void)
{
    const uint64_t start = profile_now_us();
    jsonui_view_registry_t *registry = (jsonui_view_registry_t *)lv_malloc(sizeof(jsonui_view_registry_t));
    if (registry != NULL) {
        memset(registry, 0, sizeof(*registry));
        if (!registry_track_live(registry)) {
            lv_free(registry);
            registry = NULL;
        }
    }
    jsonui_profile_add_registry(profile_now_us() - start);
    return registry;
}

void jsonui_registry_destroy(jsonui_view_registry_t *registry)
{
    if (registry == NULL) {
        return;
    }
    registry_untrack_live(registry);
    for (size_t i = 0; i < registry->count; ++i) {
        lv_free(registry->items[i].path);
    }
    for (size_t i = 0; i < registry->alloc_count; ++i) {
        lv_free(registry->allocs[i]);
    }
    lv_free(registry->allocs);
    lv_free(registry->items);
    lv_free(registry);
}

void jsonui_registry_add_alloc(jsonui_view_registry_t *registry, void *ptr)
{
    const uint64_t start = profile_now_us();
    if (registry == NULL || ptr == NULL) {
        return;
    }
    if (registry->alloc_count == registry->alloc_capacity) {
        size_t capacity = registry->alloc_capacity == 0 ? 4 : registry->alloc_capacity * 2;
        void **allocs = (void **)lv_realloc(registry->allocs, capacity * sizeof(*allocs));
        if (allocs == NULL) {
            /* Keep ptr caller-owned: the caller still uses it after this call returns. */
            return;
        }
        registry->allocs = allocs;
        registry->alloc_capacity = capacity;
    }
    registry->allocs[registry->alloc_count++] = ptr;
    jsonui_profile_add_registry(profile_now_us() - start);
}

void jsonui_registry_add(jsonui_view_registry_t *registry, const char *path, lv_obj_t *obj)
{
    const uint64_t start = profile_now_us();
    if (registry == NULL || path == NULL || obj == NULL) {
        return;
    }
    if (registry->count == registry->capacity) {
        size_t capacity = registry->capacity == 0 ? 16 : registry->capacity * 2;
        jsonui_view_item_t *items =
            (jsonui_view_item_t *)lv_realloc(registry->items, capacity * sizeof(*items));
        if (items == NULL) {
            return;
        }
        registry->items = items;
        registry->capacity = capacity;
    }
    registry->items[registry->count].path = dup_string(path);
    registry->items[registry->count].obj = obj;
    registry->items[registry->count].press_lost_since_pressed = false;
    registry->items[registry->count].press_tracking = false;
    registry->count++;
    jsonui_profile_add_registry(profile_now_us() - start);
}

lv_obj_t *jsonui_registry_find(jsonui_view_registry_t *registry, const char *path)
{
    const uint64_t start = profile_now_us();
    if (registry == NULL || path == NULL) {
        return NULL;
    }
    for (size_t i = 0; i < registry->count; ++i) {
        if (strcmp(registry->items[i].path, path) == 0) {
            jsonui_profile_add_registry(profile_now_us() - start);
            return registry->items[i].obj;
        }
    }
    jsonui_profile_add_registry(profile_now_us() - start);
    return NULL;
}

size_t jsonui_registry_size(jsonui_view_registry_t *registry)
{
    return registry == NULL ? 0 : registry->count;
}

static jsonui_view_item_t *registry_find_obj(jsonui_view_registry_t *registry, lv_obj_t *obj)
{
    if (registry == NULL || obj == NULL) {
        return NULL;
    }
    for (size_t i = 0; i < registry->count; ++i) {
        if (registry->items[i].obj == obj) {
            return &registry->items[i];
        }
    }
    return NULL;
}

void jsonui_registry_clear(jsonui_view_registry_t *registry)
{
    if (registry == NULL) {
        return;
    }
    for (size_t i = 0; i < registry->count; ++i) {
        lv_free(registry->items[i].path);
    }
    for (size_t i = 0; i < registry->alloc_count; ++i) {
        lv_free(registry->allocs[i]);
    }
    registry->count = 0;
    registry->alloc_count = 0;
}

/* ------------------------------------------------------------------------- */
/* Actions                                                                    */
/* ------------------------------------------------------------------------- */

static jsonui_action_handler_t s_action_handler;
static void *s_action_user_data;

__attribute__((weak)) void jsonui_app_on_action(const char *action, lv_obj_t *target)
{
    (void)action;
    (void)target;
}

void jsonui_set_action_handler(jsonui_action_handler_t handler, void *user_data)
{
    s_action_handler = handler;
    s_action_user_data = user_data;
}

void jsonui_dispatch_action(const char *action, lv_obj_t *target)
{
    if (action == NULL || *action == '\0') {
        return;
    }
    if (s_action_handler != NULL) {
        s_action_handler(action, target, s_action_user_data);
        return;
    }
    jsonui_app_on_action(action, target);
}

/* ------------------------------------------------------------------------- */
/* Animations                                                                 */
/* ------------------------------------------------------------------------- */

static void anim_exec(void *var, int32_t value, jsonui_anim_property_t property)
{
    lv_obj_t *obj = (lv_obj_t *)var;
    switch (property) {
    case JSONUI_ANIM_OPACITY:
        lv_obj_set_style_opa(obj, (lv_opa_t)value, LV_PART_MAIN);
        break;
    case JSONUI_ANIM_X:
        lv_obj_set_x(obj, value);
        break;
    case JSONUI_ANIM_Y:
        lv_obj_set_y(obj, value);
        break;
    case JSONUI_ANIM_WIDTH:
        lv_obj_set_width(obj, value);
        break;
    case JSONUI_ANIM_HEIGHT:
        lv_obj_set_height(obj, value);
        break;
    case JSONUI_ANIM_SCALE:
        lv_obj_set_style_transform_scale(obj, value, LV_PART_MAIN);
        break;
    case JSONUI_ANIM_ANGLE:
        lv_obj_set_style_transform_rotation(obj, value * 10, LV_PART_MAIN);
        break;
    case JSONUI_ANIM_OFFSET_X:
        lv_image_set_offset_x(obj, value);
        break;
    case JSONUI_ANIM_OFFSET_Y:
        lv_image_set_offset_y(obj, value);
        break;
    default:
        break;
    }
}

static void anim_exec_opacity(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_OPACITY);
}
static void anim_exec_x(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_X);
}
static void anim_exec_y(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_Y);
}
static void anim_exec_width(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_WIDTH);
}
static void anim_exec_height(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_HEIGHT);
}
static void anim_exec_scale(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_SCALE);
}
static void anim_exec_angle(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_ANGLE);
}
static void anim_exec_offset_x(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_OFFSET_X);
}
static void anim_exec_offset_y(void *var, int32_t value)
{
    anim_exec(var, value, JSONUI_ANIM_OFFSET_Y);
}

static lv_anim_exec_xcb_t exec_for(jsonui_anim_property_t property)
{
    switch (property) {
    case JSONUI_ANIM_OPACITY:
        return anim_exec_opacity;
    case JSONUI_ANIM_X:
        return anim_exec_x;
    case JSONUI_ANIM_Y:
        return anim_exec_y;
    case JSONUI_ANIM_WIDTH:
        return anim_exec_width;
    case JSONUI_ANIM_HEIGHT:
        return anim_exec_height;
    case JSONUI_ANIM_SCALE:
        return anim_exec_scale;
    case JSONUI_ANIM_ANGLE:
        return anim_exec_angle;
    case JSONUI_ANIM_OFFSET_X:
        return anim_exec_offset_x;
    case JSONUI_ANIM_OFFSET_Y:
        return anim_exec_offset_y;
    default:
        return anim_exec_opacity;
    }
}

static int32_t current_value(lv_obj_t *obj, jsonui_anim_property_t property)
{
    switch (property) {
    case JSONUI_ANIM_OPACITY:
        return lv_obj_get_style_opa(obj, LV_PART_MAIN);
    case JSONUI_ANIM_X:
        return lv_obj_get_x(obj);
    case JSONUI_ANIM_Y:
        return lv_obj_get_y(obj);
    case JSONUI_ANIM_WIDTH:
        return lv_obj_get_width(obj);
    case JSONUI_ANIM_HEIGHT:
        return lv_obj_get_height(obj);
    case JSONUI_ANIM_SCALE:
        return lv_obj_get_style_transform_scale_x(obj, LV_PART_MAIN);
    case JSONUI_ANIM_ANGLE:
        return lv_obj_get_style_transform_rotation(obj, LV_PART_MAIN) / 10;
    case JSONUI_ANIM_OFFSET_X:
        return lv_image_get_offset_x(obj);
    case JSONUI_ANIM_OFFSET_Y:
        return lv_image_get_offset_y(obj);
    default:
        return 0;
    }
}

static lv_anim_path_cb_t path_for(jsonui_anim_easing_t easing)
{
    switch (easing) {
    case JSONUI_EASE_IN:
        return lv_anim_path_ease_in;
    case JSONUI_EASE_OUT:
        return lv_anim_path_ease_out;
    case JSONUI_EASE_IN_OUT:
        return lv_anim_path_ease_in_out;
    case JSONUI_EASE_OVERSHOOT:
        return lv_anim_path_overshoot;
    case JSONUI_EASE_BOUNCE:
        return lv_anim_path_bounce;
    case JSONUI_EASE_STEP:
        return lv_anim_path_step;
    case JSONUI_EASE_LINEAR:
    default:
        return lv_anim_path_linear;
    }
}

void jsonui_anim_start(lv_obj_t *obj, const jsonui_anim_spec_t *spec)
{
    if (obj == NULL || spec == NULL) {
        return;
    }
    lv_anim_t animation;
    lv_anim_init(&animation);
    lv_anim_set_var(&animation, obj);
    lv_anim_set_exec_cb(&animation, exec_for(spec->property));

    int32_t from = spec->from_mode != 0 ? current_value(obj, spec->property) : spec->from;
    const int32_t to = spec->to_mode != 0 ? from + spec->to : spec->to;

    exec_for(spec->property)(obj, from);
    lv_anim_set_values(&animation, from, to);
    lv_anim_set_duration(&animation, spec->duration < 0 ? 0 : (uint32_t)spec->duration);
    lv_anim_set_delay(&animation, spec->delay < 0 ? 0 : (uint32_t)spec->delay);
    lv_anim_set_path_cb(&animation, path_for(spec->easing));
    lv_anim_set_repeat_count(&animation, spec->repeat);
    if (spec->playback) {
        lv_anim_set_reverse_duration(&animation, spec->duration < 0 ? 0 : (uint32_t)spec->duration);
    }
    lv_anim_start(&animation);
}

void jsonui_anim_stop(lv_obj_t *obj, jsonui_anim_property_t property)
{
    if (obj != NULL) {
        lv_anim_delete(obj, exec_for(property));
    }
}

/* ------------------------------------------------------------------------- */
/* Arc gradient                                                               */
/* ------------------------------------------------------------------------- */

typedef struct {
    lv_obj_t *arc;
    uint32_t start_rgb;
    uint32_t end_rgb;
    int32_t segments;
    lv_part_t part;
} jsonui_arc_gradient_t;

static lv_color_t jsonui_mix_color(uint32_t start_rgb, uint32_t end_rgb, int32_t position, int32_t max_position)
{
    if (max_position <= 0) {
        return lv_color_hex(start_rgb);
    }
    const uint32_t inv = (uint32_t)(max_position - position);
    const uint32_t pos = (uint32_t)position;
    const uint32_t den = (uint32_t)max_position;
    const uint32_t r = (((start_rgb >> 16) & 0xFFu) * inv + ((end_rgb >> 16) & 0xFFu) * pos) / den;
    const uint32_t g = (((start_rgb >> 8) & 0xFFu) * inv + ((end_rgb >> 8) & 0xFFu) * pos) / den;
    const uint32_t b = ((start_rgb & 0xFFu) * inv + (end_rgb & 0xFFu) * pos) / den;
    return lv_color_hex((r << 16) | (g << 8) | b);
}

static void jsonui_arc_gradient_draw(lv_event_t *event)
{
    jsonui_arc_gradient_t *gradient = (jsonui_arc_gradient_t *)lv_event_get_user_data(event);
    if (gradient == NULL) {
        return;
    }
    lv_draw_task_t *task = lv_event_get_draw_task(event);
    if (task == NULL || lv_draw_task_get_type(task) != LV_DRAW_TASK_TYPE_ARC) {
        return;
    }
    lv_draw_arc_dsc_t *arc = lv_draw_task_get_arc_dsc(task);
    if (arc == NULL || arc->base.obj != gradient->arc || arc->base.part != gradient->part) {
        return;
    }
    int32_t span = (int32_t)arc->end_angle - (int32_t)arc->start_angle;
    if (span < 0) {
        span += 360;
    }
    if (span <= 0) {
        return;
    }
    int32_t segments = gradient->segments;
    if (segments < 2) {
        segments = 2;
    } else if (segments > 128) {
        segments = 128;
    }
    const lv_draw_arc_dsc_t source = *arc;
    arc->opa = LV_OPA_TRANSP;
    for (int32_t index = 0; index < segments; ++index) {
        lv_draw_arc_dsc_t segment = source;
        segment.start_angle = source.start_angle + (span * index) / segments;
        segment.end_angle = source.start_angle + (span * (index + 1)) / segments;
        segment.color = jsonui_mix_color(gradient->start_rgb, gradient->end_rgb, index, segments - 1);
        lv_draw_arc(source.base.layer, &segment);
    }
}

void jsonui_arc_gradient_add(
    lv_obj_t *arc, jsonui_view_registry_t *registry, int32_t part,
    uint32_t start_rgb, uint32_t end_rgb, int32_t segments
)
{
    if (arc == NULL) {
        return;
    }
    jsonui_arc_gradient_t *gradient = (jsonui_arc_gradient_t *)lv_malloc(sizeof(*gradient));
    if (gradient == NULL) {
        return;
    }
    gradient->arc = arc;
    gradient->start_rgb = start_rgb;
    gradient->end_rgb = end_rgb;
    gradient->segments = segments;
    gradient->part = (lv_part_t)jsonui_selector(part, 0);
    if (registry != NULL) {
        jsonui_registry_add_alloc(registry, gradient);
    }
    lv_obj_add_flag(arc, LV_OBJ_FLAG_SEND_DRAW_TASK_EVENTS);
    lv_obj_add_event_cb(arc, jsonui_arc_gradient_draw, LV_EVENT_DRAW_TASK_ADDED, gradient);
}

/* ------------------------------------------------------------------------- */
/* Property updates                                                           */
/* ------------------------------------------------------------------------- */

static lv_obj_t *resolve_target(jsonui_view_registry_t *registry, lv_obj_t *self, const char *target)
{
    if (target == NULL || *target == '\0' || strcmp(target, "self") == 0) {
        return self;
    }
    if (target[0] == '/') {
        return jsonui_registry_find(registry, target);
    }
    /* Relative child paths are resolved by the emitter where possible. */
    return NULL;
}

void jsonui_apply_property(
    jsonui_view_registry_t *registry, lv_obj_t *self, const char *target, const char *field,
    const char *value
)
{
    lv_obj_t *obj = resolve_target(registry, self, target);
    if (obj == NULL || field == NULL || value == NULL) {
        return;
    }

    if (strcmp(field, "labelProps.text") == 0) {
        lv_label_set_text(obj, value);
    } else if (strcmp(field, "textInputProps.text") == 0) {
        lv_textarea_set_text(obj, value);
    } else if (strcmp(field, "textInputProps.placeholder") == 0) {
        lv_textarea_set_placeholder_text(obj, value);
    } else if (strcmp(field, "commonProps.hidden") == 0) {
        if (atoi(value) != 0) {
            lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_remove_flag(obj, LV_OBJ_FLAG_HIDDEN);
        }
    } else if (strcmp(field, "commonProps.disabled") == 0) {
        if (atoi(value) != 0) {
            lv_obj_add_state(obj, LV_STATE_DISABLED);
        } else {
            lv_obj_remove_state(obj, LV_STATE_DISABLED);
        }
    } else if (strcmp(field, "commonProps.clickable") == 0) {
        if (atoi(value) != 0) {
            lv_obj_add_flag(obj, LV_OBJ_FLAG_CLICKABLE);
        } else {
            lv_obj_remove_flag(obj, LV_OBJ_FLAG_CLICKABLE);
        }
    } else if (strcmp(field, "rangeProps.value") == 0) {
        const int32_t numeric = atoi(value);
        if (lv_obj_check_type(obj, &lv_slider_class)) {
            lv_slider_set_value(obj, numeric, LV_ANIM_OFF);
        } else if (lv_obj_check_type(obj, &lv_bar_class)) {
            lv_bar_set_value(obj, numeric, LV_ANIM_OFF);
        } else if (lv_obj_check_type(obj, &lv_arc_class)) {
            lv_arc_set_value(obj, numeric);
        }
    } else if (strcmp(field, "toggleProps.checked") == 0) {
        if (atoi(value) != 0) {
            lv_obj_add_state(obj, LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(obj, LV_STATE_CHECKED);
        }
    } else if (strcmp(field, "dropdownProps.selectedIndex") == 0) {
        lv_dropdown_set_selected(obj, (uint32_t)atoi(value));
    } else if (strncmp(field, "style.", 6) == 0) {
        bool ok = false;
        const uint32_t rgb = parse_color(value, &ok);
        if (!ok) {
            return;
        }
        if (strcmp(field, "style.textColor") == 0) {
            jsonui_set_color(obj, LV_STYLE_TEXT_COLOR, rgb, LV_PART_MAIN);
        } else if (strcmp(field, "style.bgColor") == 0) {
            jsonui_set_color(obj, LV_STYLE_BG_COLOR, rgb, LV_PART_MAIN);
            jsonui_set_num(obj, LV_STYLE_BG_OPA, LV_OPA_COVER, LV_PART_MAIN);
        } else if (strcmp(field, "style.borderColor") == 0) {
            jsonui_set_color(obj, LV_STYLE_BORDER_COLOR, rgb, LV_PART_MAIN);
        } else if (strcmp(field, "style.lineColor") == 0) {
            jsonui_set_color(obj, LV_STYLE_LINE_COLOR, rgb, LV_PART_MAIN);
        } else if (strcmp(field, "style.arcColor") == 0) {
            jsonui_set_color(obj, LV_STYLE_ARC_COLOR, rgb, LV_PART_MAIN);
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Events                                                                     */
/* ------------------------------------------------------------------------- */

typedef struct jsonui_event_ctx {
    jsonui_view_registry_t *registry;
    lv_obj_t *self;
    const jsonui_event_binding_t *binding;
} jsonui_event_ctx_t;

typedef struct jsonui_press_ctx {
    jsonui_view_registry_t *registry;
    lv_obj_t *self;
} jsonui_press_ctx_t;

static void press_state_handler(lv_event_t *event)
{
    jsonui_press_ctx_t *ctx = (jsonui_press_ctx_t *)lv_event_get_user_data(event);
    if (ctx == NULL) {
        return;
    }
    jsonui_view_item_t *item = registry_find_obj(ctx->registry, ctx->self);
    if (item == NULL) {
        return;
    }
    const lv_event_code_t code = lv_event_get_code(event);
    if (code == LV_EVENT_PRESSED) {
        item->press_lost_since_pressed = false;
    } else if (code == LV_EVENT_PRESS_LOST) {
        item->press_lost_since_pressed = true;
    }
}

static void press_ctx_delete(lv_event_t *event)
{
    lv_free(lv_event_get_user_data(event));
}

static void execute_effect(
    jsonui_view_registry_t *registry, lv_obj_t *self, const jsonui_effect_t *effect, bool press_lost
)
{
    switch ((jsonui_effect_type_t)effect->type) {
    case JSONUI_EFFECT_EMIT_ACTION:
        if (effect->require_valid_press && press_lost) {
            break;
        }
        jsonui_dispatch_action(effect->action, self);
        break;
    case JSONUI_EFFECT_SET_PROPERTIES:
        for (size_t i = 0; i < effect->update_count; ++i) {
            const jsonui_property_update_t *update = &effect->updates[i];
            jsonui_apply_property(registry, self, update->target, update->field, update->value);
        }
        break;
    case JSONUI_EFFECT_START_ANIMATION: {
        lv_obj_t *target = resolve_target(registry, self, effect->target);
        if (target != NULL) {
            jsonui_anim_start(target, effect->animation);
        }
        break;
    }
    case JSONUI_EFFECT_STOP_ANIMATION: {
        lv_obj_t *target = resolve_target(registry, self, effect->target);
        if (target != NULL) {
            jsonui_anim_stop(target, effect->stop_property);
        }
        break;
    }
    default:
        break;
    }
}

static void event_handler(lv_event_t *event)
{
    jsonui_event_ctx_t *ctx = (jsonui_event_ctx_t *)lv_event_get_user_data(event);
    if (ctx == NULL || ctx->binding == NULL) {
        return;
    }
    /* An action may destroy the page this event lives on, which frees ctx and
     * the view registry. Copy everything needed to the stack before
     * dispatching, then re-validate; the binding and its effects are static
     * generated data and stay valid. */
    jsonui_view_registry_t *registry = ctx->registry;
    lv_obj_t *self = ctx->self;
    const jsonui_event_binding_t *binding = ctx->binding;
    if (binding->action != NULL && binding->action[0] != '\0') {
        jsonui_dispatch_action(binding->action, self);
    }
    if (!registry_is_live(registry) || !lv_obj_is_valid(self)) {
        return;
    }
    const jsonui_view_item_t *item = registry_find_obj(registry, self);
    const bool press_lost = item != NULL && item->press_lost_since_pressed;
    for (size_t i = 0; i < binding->effect_count; ++i) {
        if (!registry_is_live(registry) || !lv_obj_is_valid(self)) {
            break;
        }
        execute_effect(registry, self, &binding->effects[i], press_lost);
    }
}

static void event_ctx_delete(lv_event_t *event)
{
    lv_free(lv_event_get_user_data(event));
}

void jsonui_bind_event(lv_obj_t *obj, jsonui_view_registry_t *registry, const jsonui_event_binding_t *binding)
{
    const uint64_t start = profile_now_us();
    if (obj == NULL || binding == NULL) {
        return;
    }
    jsonui_event_ctx_t *ctx = (jsonui_event_ctx_t *)lv_malloc(sizeof(*ctx));
    if (ctx == NULL) {
        return;
    }
    ctx->registry = registry;
    ctx->self = obj;
    ctx->binding = binding;
    jsonui_view_item_t *item = registry_find_obj(registry, obj);
    if (item != NULL && !item->press_tracking) {
        jsonui_press_ctx_t *press_ctx = (jsonui_press_ctx_t *)lv_malloc(sizeof(*press_ctx));
        if (press_ctx != NULL) {
            press_ctx->registry = registry;
            press_ctx->self = obj;
            if (obj_add_event_cb_checked(obj, press_state_handler, LV_EVENT_PRESSED, press_ctx) &&
                    obj_add_event_cb_checked(obj, press_state_handler, LV_EVENT_PRESS_LOST, press_ctx) &&
                    obj_add_event_cb_checked(obj, press_ctx_delete, LV_EVENT_DELETE, press_ctx)) {
                item->press_tracking = true;
            } else {
                lv_obj_remove_event_cb_with_user_data(obj, press_state_handler, press_ctx);
                lv_obj_remove_event_cb_with_user_data(obj, press_ctx_delete, press_ctx);
                lv_free(press_ctx);
            }
        }
    }
    if (!obj_add_event_cb_checked(obj, event_handler, (lv_event_code_t)binding->event_code, ctx) ||
            !obj_add_event_cb_checked(obj, event_ctx_delete, LV_EVENT_DELETE, ctx)) {
        lv_obj_remove_event_cb_with_user_data(obj, event_handler, ctx);
        lv_obj_remove_event_cb_with_user_data(obj, event_ctx_delete, ctx);
        lv_free(ctx);
    }
    jsonui_profile_add_event(profile_now_us() - start);
}

/* ------------------------------------------------------------------------- */
/* Performance marks                                                          */
/* ------------------------------------------------------------------------- */

void jsonui_perf_begin(uint32_t *start_ms)
{
    if (start_ms != NULL) {
        *start_ms = lv_tick_get();
    }
}

void jsonui_perf_end(uint32_t *start_ms, uint32_t *cost_ms)
{
    if (start_ms != NULL && cost_ms != NULL) {
        *cost_ms = lv_tick_elaps(*start_ms);
    }
}
