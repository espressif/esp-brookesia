/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/system_core/app/page_helper.hpp"

#include <utility>

#include "private/utils.hpp"

/* The frozen NativeAppPage contract is a facade over jsonui_aot::ScreenManager.
 * On ESP-IDF the component dependency is declared in idf_component.yml; on PC
 * system_core links brookesia::jsonui_aot when the AOT runtime is part of the
 * build. Minimal PC builds without jsonui_aot deliberately report the helper as
 * unavailable rather than growing a second ScreenDescriptor registration path. */
#if defined(BROOKESIA_SYSTEM_CORE_WITH_JSONUI_AOT)
#   if BROOKESIA_SYSTEM_CORE_WITH_JSONUI_AOT
#       define BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER 1
#   else
#       define BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER 0
#   endif
#elif __has_include("brookesia/jsonui_aot/screen_manager.hpp")
#   define BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER 1
#else
#   define BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER 0
#endif

#if BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER
#   include "brookesia/jsonui_aot/screen_manager.hpp"
#endif

namespace esp_brookesia::system::core {

NativeAppPage::NativeAppPage(AppContext &context, std::string id, std::string owner, CreateFn create)
    : context_(&context), id_(std::move(id)), owner_(std::move(owner)), create_(create)
{
}

bool NativeAppPage::show(lv_obj_t *parent)
{
    if (context_ == nullptr || destroyed_) {
        return false;
    }
#if BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER
    auto &manager = jsonui_aot::screen_manager();
    /* Re-attach on every show(): the ScreenManager registry attachment is
     * process-wide, so another page's destroy() may have detached it while this
     * page stayed registered. Showing while detached only updates the manager's
     * local state and leaves the platform visibility bookkeeping stale.
     * attach_registry() is a no-op when the same registry is already attached. */
    manager.attach_registry(&context_->gui().screen_registry());
    if (!registered_) {
        /* Register through the shared control plane, with the owner set
         * explicitly. set_owner() is intentionally not used: it transfers the
         * previous owner's screens, which would let a child app destroy the
         * launcher home. */
        auto descriptor = jsonui_aot::make_native_screen(id_, id_, create_);
        descriptor.owner = owner_;
        manager.register_screen(std::move(descriptor));
        registered_ = true;
    }
    /* Create the native screen on the caller-provided parent BEFORE calling
     * manager.show(): show() hides the currently active screen first, so if
     * creation fails we must abort before touching the previous active page. */
    if (manager.ensure_created(id_, parent) == nullptr) {
        BROOKESIA_LOGW("NativeAppPage '%1%' failed to create its native screen", id_);
        (void)manager.unregister_screen(id_);
        registered_ = false;
        if (manager.size() == 0) {
            manager.detach_registry();
        }
        return false;
    }
    if (!manager.show(id_) || manager.object(id_) == nullptr) {
        BROOKESIA_LOGW("NativeAppPage '%1%' failed to show its native screen", id_);
        (void)manager.unregister_screen(id_);
        registered_ = false;
        if (manager.size() == 0) {
            manager.detach_registry();
        }
        return false;
    }
    return true;
#else
    (void)parent;
    BROOKESIA_LOGE(
        "NativeAppPage '%1%' requires brookesia_jsonui_aot/ScreenManager in this build", id_
    );
    return false;
#endif
}

void NativeAppPage::hide()
{
    if (!registered_ || destroyed_ || context_ == nullptr) {
        return;
    }
#if BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER
    auto &manager = jsonui_aot::screen_manager();
    /* Another page's destroy() may have detached the shared registry; re-attach
     * so the registry's visibility bookkeeping stays authoritative. */
    manager.attach_registry(&context_->gui().screen_registry());
    (void)manager.hide(id_);
#endif
}

void NativeAppPage::destroy()
{
    if (destroyed_) {
        return;
    }
    destroyed_ = true;
#if BROOKESIA_NATIVE_APP_PAGE_HAVE_SCREEN_MANAGER
    if (context_ != nullptr && registered_) {
        auto &manager = jsonui_aot::screen_manager();
        manager.attach_registry(&context_->gui().screen_registry());
        (void)manager.destroy(id_);
        (void)manager.unregister_screen(id_);
        /* The ScreenManager is process-wide: another app may still own screens
         * registered through it. Detaching here would silently cut those pages
         * off from the platform registry, so their destroy() could no longer
         * unregister them and they would be stranded as orphans. Only detach
         * when this page was the last one. */
        if (manager.size() == 0) {
            manager.detach_registry();
        }
    }
#endif
    registered_ = false;
    context_ = nullptr;
    create_ = nullptr;
}

} // namespace esp_brookesia::system::core
