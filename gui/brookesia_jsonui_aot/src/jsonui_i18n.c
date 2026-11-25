/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/jsonui_aot/jsonui_aot.h"

#include <stdlib.h>
#include <string.h>

typedef struct jsonui_i18n_entry {
    lv_obj_t *obj;
    jsonui_i18n_target_t target;
    char *id;
    struct jsonui_i18n_entry *next;
} jsonui_i18n_entry_t;

static jsonui_i18n_resolver_t s_resolver;
static jsonui_i18n_entry_t *s_entries;

static char *i18n_strdup(const char *value)
{
    const size_t size = strlen(value) + 1;
    char *copy = (char *)lv_malloc(size);
    if (copy != NULL) {
        memcpy(copy, value, size);
    }
    return copy;
}

static void i18n_apply(lv_obj_t *obj, jsonui_i18n_target_t target, const char *text)
{
    if (obj == NULL || text == NULL || !lv_obj_is_valid(obj)) {
        return;
    }
    switch (target) {
    case JSONUI_I18N_LABEL:
        lv_label_set_text(obj, text);
        break;
    case JSONUI_I18N_CHECKBOX:
        lv_checkbox_set_text(obj, text);
        break;
    case JSONUI_I18N_TEXTAREA:
        lv_textarea_set_text(obj, text);
        break;
    case JSONUI_I18N_PLACEHOLDER:
        lv_textarea_set_placeholder_text(obj, text);
        break;
    default:
        break;
    }
}

static void i18n_entry_delete(lv_event_t *event)
{
    jsonui_i18n_entry_t *entry = (jsonui_i18n_entry_t *)lv_event_get_user_data(event);
    if (entry == NULL) {
        return;
    }
    for (jsonui_i18n_entry_t **cursor = &s_entries; *cursor != NULL; cursor = &(*cursor)->next) {
        if (*cursor == entry) {
            *cursor = entry->next;
            break;
        }
    }
    if (entry->id != NULL) {
        lv_free(entry->id);
    }
    lv_free(entry);
}

void jsonui_i18n_set_resolver(jsonui_i18n_resolver_t resolver)
{
    s_resolver = resolver;
}

void jsonui_i18n_bind(lv_obj_t *obj, jsonui_i18n_target_t target, const char *id)
{
    if (obj == NULL || id == NULL || s_resolver == NULL) {
        return;
    }
    i18n_apply(obj, target, s_resolver(id));

    jsonui_i18n_entry_t *entry = (jsonui_i18n_entry_t *)lv_malloc(sizeof(*entry));
    if (entry == NULL) {
        return;
    }
    entry->obj = obj;
    entry->target = target;
    entry->id = i18n_strdup(id);
    if (entry->id == NULL) {
        lv_free(entry);
        return;
    }
    entry->next = s_entries;
    s_entries = entry;
    lv_obj_add_event_cb(obj, i18n_entry_delete, LV_EVENT_DELETE, entry);
}

void jsonui_i18n_refresh(void)
{
    if (s_resolver == NULL) {
        return;
    }
    for (jsonui_i18n_entry_t *entry = s_entries; entry != NULL; entry = entry->next) {
        i18n_apply(entry->obj, entry->target, s_resolver(entry->id));
    }
}
