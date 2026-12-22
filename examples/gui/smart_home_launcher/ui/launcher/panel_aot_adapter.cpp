/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "panel_aot_adapter.h"

#ifdef ESP_PLATFORM
#include "esp_log.h"
#define PANEL_LOG(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#include <cstdio>
#define PANEL_LOG(tag, fmt, ...) std::printf(fmt "\n", ##__VA_ARGS__)
#endif

namespace {
constexpr const char *kTag = "panel_aot";
constexpr int32_t kStepBudgetUs = 2000;
constexpr int kMaxSteps = 256;
} // namespace

bool panel_aot_create(lv_obj_t *parent, const panel_aot_api *api, panel_aot_root *out)
{
    if (!parent || !api || !out || !api->begin || !api->step || !api->finish || !api->find) {
        return false;
    }
    void *state = api->begin(parent, false);
    PANEL_LOG(kTag, "begin=%p", state);
    if (!state) {
        return false;
    }
    // Generated staged-create state keeps jsonui_view_registry_t* as its first
    // field. Guarded by a host test (Task 2) and a build-time path check.
    void *registry = *reinterpret_cast<void **>(state);
    PANEL_LOG(kTag, "reg=%p", registry);
    if (!registry) {
        return false;
    }
    for (int i = 0; i < kMaxSteps; ++i) {
        if (api->step(state, kStepBudgetUs)) {
            break;
        }
    }
    lv_obj_t *root = api->finish(state);
    PANEL_LOG(kTag, "finish root=%p", root);
    if (!root) {
        return false;
    }
    out->root = root;
    out->registry = registry;
    return true;
}

lv_obj_t *panel_aot_slot(const panel_aot_root *page, const panel_aot_api *api, const char *path)
{
    if (!page || !api || !api->find || !path) {
        return nullptr;
    }
    return api->find(page->registry, path);
}
