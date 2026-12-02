/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <string>

#include "brookesia/system_core/app/context.hpp"
#include "brookesia/system_core/system/screen_registry.hpp"

#if __has_include("lvgl/lvgl.h")
#   include "lvgl/lvgl.h"
#elif __has_include("lvgl.h")
#   include "lvgl.h"
#else
// LVGL not on the include path: keep the frozen C ABI type name available.
struct _lv_obj_t;
using lv_obj_t = _lv_obj_t;
#endif

namespace esp_brookesia::system::core {

/**
 * @brief Unique native-app page helper.
 *
 * Thin facade over the shared AOT control plane (INTERFACE_FREEZE.md §5):
 * `attach_registry() + make_native_screen() + explicit owner + ScreenManager`.
 * The native screen is created with `create`, registered under `owner`, and
 * supports show / hide / destroy / unregister / detach. AOT apps keep using
 * `<screen>_page_create + ScreenManager`; mixed apps compose through the same
 * manager. No `AotAppPage` / `HybridAppPage`, no `ScreenManager::set_owner()`.
 *
 * Only a non-owning `AppContext*` is kept; `AppContext` lifetime is managed by
 * `System`. After `destroy()`, `show()` / `hide()` must not be called.
 */
class NativeAppPage {
public:
    using CreateFn = lv_obj_t *(*)(lv_obj_t *parent);

    NativeAppPage(AppContext &context, std::string id, std::string owner, CreateFn create);
    NativeAppPage(const NativeAppPage &) = delete;
    NativeAppPage &operator=(const NativeAppPage &) = delete;

    /** @brief Create (once) and show the native screen. */
    bool show(lv_obj_t *parent);

    /** @brief Hide the native screen. No-op after destroy. */
    void hide();

    /** @brief Destroy + unregister the native screen; clear references. */
    void destroy();

private:
    AppContext *context_ = nullptr;   // non-owning
    std::string id_;
    std::string owner_;
    CreateFn create_ = nullptr;
    bool registered_ = false;
    bool destroyed_ = false;
};

} // namespace esp_brookesia::system::core
