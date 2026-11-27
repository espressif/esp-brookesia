"""Export a complete native project from a JSON UI document.

The exporter reuses a vendored device scaffold
(tools/jsonui_codegen/templates/device_idf):
  - generated AOT C next to the app
  - descriptor=None IApp shell
  - Display/board-manager/CMake/littlefs scaffolding
  - a host target for fast compile/smoke checks
"""

from __future__ import annotations

import filecmp
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from .errors import CodegenError

APP_MANIFEST = """\
## IDF Component Manager Manifest File
dependencies:
{dependencies}
"""

IDF_MAIN_CMAKE = """\
set(JSONUI_GEN_DIR "${CMAKE_CURRENT_LIST_DIR}/../../generated")
set(USER_DIR "${CMAKE_CURRENT_LIST_DIR}/../../user")
include("${JSONUI_GEN_DIR}/file_list_gen.cmake")

file(GLOB_RECURSE SRCS "${CMAKE_CURRENT_LIST_DIR}/*.cpp" "${CMAKE_CURRENT_LIST_DIR}/*.c")
file(GLOB_RECURSE USER_SRCS "${USER_DIR}/*.cpp" "${USER_DIR}/*.c")

set(JSONUI_INTERACTION_TEST OFF CACHE BOOL "Build the device interaction test firmware")
set(JSONUI_INTERACTION_VIRTUAL OFF CACHE BOOL "Run the interaction test on a virtual golden-size display")
set(JSONUI_VIRTUAL_WIDTH 320 CACHE STRING "Virtual display width for the interaction dump")
set(JSONUI_VIRTUAL_HEIGHT 480 CACHE STRING "Virtual display height for the interaction dump")
set(JSONUI_PERF_PROBE OFF CACHE BOOL "Run the §8.2 split-phase P5 bench instead of interaction steps")
if(JSONUI_INTERACTION_TEST)
    list(FILTER SRCS EXCLUDE REGEX "/main\\\\.cpp$")
    list(FILTER USER_SRCS EXCLUDE REGEX "/app_hooks\\\\.cpp$")
else()
    list(FILTER SRCS EXCLUDE REGEX "/interaction_test\\\\.cpp$")
endif()

idf_component_register(
    SRCS ${SRCS} ${USER_SRCS} ${JSONUI_GENERATED_SOURCES}
    INCLUDE_DIRS "." "private" "${JSONUI_GEN_DIR}" "${USER_DIR}"
)

if(JSONUI_INTERACTION_VIRTUAL)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE
        JSONUI_VIRTUAL=1
        JSONUI_VIRTUAL_WIDTH=${JSONUI_VIRTUAL_WIDTH}
        JSONUI_VIRTUAL_HEIGHT=${JSONUI_VIRTUAL_HEIGHT}
    )
endif()

if(JSONUI_PERF_PROBE)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE JSONUI_PERF_PROBE=1)
endif()

if(TARGET gen_bmgr_codes)
    add_dependencies(${COMPONENT_LIB} gen_bmgr_codes)
endif()

if(COMMAND littlefs_create_partition_image)
    littlefs_create_partition_image(littlefs_data ../littlefs FLASH_IN_PROJECT)
else()
    message(WARNING "littlefs_create_partition_image is not available")
endif()
"""

USER_HOOKS_BEGIN = "/* jsonui:user-hooks-begin */"
USER_HOOKS_END = "/* jsonui:user-hooks-end */"

HOOK_HEADER = """\
#pragma once

#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif

/* User-owned hooks. Re-export preserves this region and merges new hooks. */
/* jsonui:user-hooks-begin */
void app_hooks_init(void);
void app_hooks_started(void);
void app_hooks_action(const char *action, lv_obj_t *target);
void app_hooks_stop(void);
/* jsonui:user-hooks-end */

#ifdef __cplusplus
}
#endif
"""

HOOK_SOURCE = """\
#include "app_hooks.h"

extern "C" {
/* jsonui:user-hooks-begin */

void app_hooks_init(void)
{
}

void app_hooks_started(void)
{
}

void app_hooks_action(const char *action, lv_obj_t *target)
{
    (void)action;
    (void)target;
}

void app_hooks_stop(void)
{
}
/* jsonui:user-hooks-end */

} // extern "C"
"""

USER_TEMPLATES = {
    "app_hooks.h": HOOK_HEADER,
    "app_hooks.cpp": HOOK_SOURCE,
}


def _normalize_signature(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip())


def _split_hook_region(text: str) -> tuple[str, str, str] | None:
    """Split a user template into (prefix, hook region, suffix)."""
    if USER_HOOKS_BEGIN not in text or USER_HOOKS_END not in text:
        return None
    before, rest = text.split(USER_HOOKS_BEGIN, 1)
    region, after = rest.split(USER_HOOKS_END, 1)
    return before, region, after


def _function_blocks(region: str) -> list[tuple[str, str]]:
    """Extract brace-balanced C/C++ function definitions keyed by signature."""
    lines = region.splitlines(keepends=True)
    blocks: list[tuple[str, str]] = []
    index = 0
    while index < len(lines):
        stripped = lines[index].strip()
        if ("(" not in stripped or stripped.startswith(("/*", "//", "#", "*"))
                or stripped.endswith(";")):
            index += 1
            continue
        collected: list[str] = []
        depth = 0
        started = False
        while index < len(lines):
            current = lines[index]
            collected.append(current)
            depth += current.count("{") - current.count("}")
            if "{" in current:
                started = True
            index += 1
            if started and depth <= 0:
                break
        block = "".join(collected)
        blocks.append((_normalize_signature(block.split("{", 1)[0]), block))
    return blocks


def _declaration_lines(region: str) -> list[tuple[str, str]]:
    return [
        (_normalize_signature(line), line)
        for line in region.splitlines(keepends=True)
        if line.strip().endswith(";")
        and not line.strip().startswith(("/*", "//", "#"))
    ]


def merge_user_hooks(template: str, current: str, *, kind: str) -> dict:
    """Upgrade a user-owned hook file without losing user code.

    The bounded merge happens at hook granularity: user implementations are
    kept byte-for-byte, and only signatures that the *new* template introduces
    are appended. Files without the region markers (older exports) are left
    untouched and reported as ``preserved``. No C++ parsing/AST is involved.
    """
    if current == template:
        return {"status": "unchanged", "text": current, "added": [],
                "preserved": [], "reason": ""}
    template_parts = _split_hook_region(template)
    user_parts = _split_hook_region(current)
    if not template_parts or not user_parts:
        return {"status": "preserved", "text": current, "added": [],
                "preserved": [], "reason": "legacy layout: hook markers missing, file kept unchanged"}
    extract = _declaration_lines if kind == "declarations" else _function_blocks
    user_entries = extract(user_parts[1])
    user_keys = {key for key, _ in user_entries}
    additions = [
        (key, block)
        for key, block in extract(template_parts[1])
        if key not in user_keys
    ]
    if not additions:
        return {"status": "preserved", "text": current, "added": [],
                "preserved": [key for key, _ in user_entries],
                "reason": "custom content kept; template adds no new hooks"}
    region = user_parts[1]
    if region and not region.endswith("\n"):
        region += "\n"
    for _, block in additions:
        region += "\n" + block
        if not block.endswith("\n"):
            region += "\n"
    merged = (
        user_parts[0] + USER_HOOKS_BEGIN + region + USER_HOOKS_END + user_parts[2]
    )
    return {"status": "merged", "text": merged,
            "added": [key for key, _ in additions],
            "preserved": [key for key, _ in user_entries], "reason": ""}


def _write_user_files(user: Path) -> list[dict]:
    """Create or upgrade user-owned files and return a deterministic report.

    ``upgrade-report.json`` records per-file status (added / unchanged /
    preserved / merged / extra), the hooks added by an upgrade and the hooks
    preserved from the user's copy. User code is never silently discarded.
    """
    report: list[dict] = []
    for name, template in sorted(USER_TEMPLATES.items()):
        path = user / name
        if not path.exists():
            _write(path, template)
            report.append({"file": name, "status": "added"})
            continue
        current = path.read_text(encoding="utf-8")
        outcome = merge_user_hooks(
            template, current,
            kind="declarations" if name.endswith(".h") else "functions",
        )
        if outcome["status"] == "merged":
            _write(path, outcome["text"])
        entry: dict = {"file": name, "status": outcome["status"]}
        if outcome["added"]:
            entry["added_hooks"] = outcome["added"]
        if outcome["status"] == "merged":
            entry["preserved_hooks"] = outcome["preserved"]
        if outcome["reason"]:
            entry["reason"] = outcome["reason"]
        report.append(entry)

    for path in sorted(user.iterdir()):
        if path.is_file() and path.name not in USER_TEMPLATES:
            report.append({"file": path.name, "status": "extra"})
    return report


HANDLER_SOURCE = """\
/* Generated by jsonui_codegen export. User code belongs in user/app_hooks.cpp. */
#include "ui_handlers.h"
#include "app_hooks.h"

void jsonui_app_on_action(const char *action, lv_obj_t *target)
{
    app_hooks_action(action, target);
}
"""

IDF_MAIN_CPP = """\
/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Generated native IApp shell. The page is compiled from JSON; this file owns
 * the application lifecycle and mounts the generated screen through the shared
 * ScreenManager (descriptor=None path).
 */
#include <memory>
#include <string>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "private/utils.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/service_display/service_display.hpp"
#include "brookesia/system_core.hpp"
#include "jsonui_app_facade.h"
#include "ui_handlers.h"
#include "app_hooks.h"
#include "modules/display.hpp"

namespace {

using namespace esp_brookesia;

class GeneratedApp final : public system::core::IApp {
public:
    system::core::AppManifest get_manifest() const override
    {
        system::core::AppManifest manifest;
        manifest.id = "{app_id}";
        manifest.name = {display_name};
        manifest.version = "1.0.0";
        manifest.visible = true;
        return manifest;
    }

    system::core::AppGuiDescriptor get_gui_descriptor() const override
    {
        return {};
    }

    std::expected<void, std::string> on_start(system::core::AppContext &) override
    {
        gui::lvgl::lock_thread();
        app_hooks_init();
        jsonui_aot::screen_manager().set_owner("{app_id}");
        jsonui_app_facade_init("/littlefs");
        const char *screen = jsonui_app_facade_screen();
        resumed_screen_ = screen;
        const bool shown = jsonui_aot::screen_manager().show(screen);
        lv_obj_t *page = jsonui_aot::screen_manager().object(screen);
        if (shown) {
            app_hooks_started();
        }
        gui::lvgl::unlock_thread();
        if (!shown) {
            return std::unexpected("failed to show generated page");
        }
        BROOKESIA_LOGI(
            "Generated IApp page: screen=%1%, page=%2%, size=%3%x%4%",
            screen, static_cast<void *>(page),
            page != nullptr ? lv_obj_get_width(page) : 0,
            page != nullptr ? lv_obj_get_height(page) : 0
        );
        return {};
    }

    std::expected<void, std::string> on_pause(system::core::AppContext &) override
    {
        gui::lvgl::lock_thread();
        const std::string active(jsonui_aot::screen_manager().active());
        if (!active.empty()) {
            resumed_screen_ = active;
        }
        if (!resumed_screen_.empty()) {
            jsonui_aot::screen_manager().hide(resumed_screen_);
        }
        gui::lvgl::unlock_thread();
        return {};
    }

    std::expected<void, std::string> on_resume(system::core::AppContext &) override
    {
        gui::lvgl::lock_thread();
        const std::string screen = resumed_screen_.empty()
                                    ? std::string(jsonui_app_facade_screen())
                                    : resumed_screen_;
        const bool shown = jsonui_aot::screen_manager().show(screen);
        gui::lvgl::unlock_thread();
        return shown ? std::expected<void, std::string>{} :
               std::unexpected("failed to resume generated page");
    }

    std::expected<void, std::string> on_stop(system::core::AppContext &) override
    {
        gui::lvgl::lock_thread();
        app_hooks_stop();
        jsonui_aot::screen_manager().destroy_owner("{app_id}");
        resumed_screen_.clear();
        gui::lvgl::unlock_thread();
        return {};
    }

    std::expected<void, std::string> on_action(
        system::core::AppContext &, std::string_view action
    ) override
    {
        BROOKESIA_LOGI("Generated IApp action: %1%", action);
        return {};
    }

    std::string resumed_screen_;
};

} // namespace

extern "C" void app_main(void)
{
    BROOKESIA_LOGI("=== Generated JSON UI IApp ===");

    auto &service_manager = service::ServiceManager::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.init(), "Failed to initialize service manager");
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.start(), "Failed to start service manager");

    auto &display = Display::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(display.start({}), "Failed to start display");

    jsonui_set_action_handler([](const char *action, lv_obj_t *target, void *) {
        if (action != nullptr) {
            jsonui_app_on_action(action, target);
            BROOKESIA_LOGI("Generated action: %1%", action);
            (void)jsonui_screen_navigate(action);
        }
    }, nullptr);

    static std::unique_ptr<system::core::System> system;
    system = std::make_unique<system::core::System>();

    system::core::System::Config config;
    config.gui_backend = std::make_unique<gui::lvgl::Backend>();
    config.environment = {
        .width_px = static_cast<int32_t>(display.width()),
        .height_px = static_cast<int32_t>(display.height()),
        .density = 1.0F,
        .font_scale = 1.0F,
    };
    config.start_service_manager = false;
    config.install_registered_apps = false;
    config.install_package_apps = false;

    auto init_result = system->init(std::move(config));
    BROOKESIA_CHECK_FALSE_EXIT(init_result, "System init failed: %1%", init_result.error());

    auto app_id = system->install_app(std::make_shared<GeneratedApp>());
    BROOKESIA_CHECK_FALSE_EXIT(app_id, "Install app failed: %1%", app_id.error());

    auto start_result = system->start();
    BROOKESIA_CHECK_FALSE_EXIT(start_result, "System start failed: %1%", start_result.error());
    auto start_app_result = system->start_app(*app_id);
    BROOKESIA_CHECK_FALSE_EXIT(
        start_app_result, "Start app failed: %1%", start_app_result.error()
    );
}
"""

HOST_MAIN_CPP = """\
/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host smoke target for the exported AOT page. It uses the same generated
 * ScreenManager path as the device IApp.
 */
#include <cstdio>

#include "lvgl.h"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "jsonui_app_facade.h"

namespace {
constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;
lv_color_t g_frame[kWidth * kHeight];

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}
}

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    jsonui_app_facade_init("");
    const char *screen = jsonui_app_facade_screen();
    auto &manager = esp_brookesia::jsonui_aot::screen_manager();
    if (!manager.show(screen)) {
        std::printf("failed to show generated screen: %s\\n", screen);
        return 1;
    }
    lv_obj_update_layout(lv_screen_active());
    lv_refr_now(display);
    lv_obj_t *page = manager.object(screen);
    std::printf("exported app: screen=%s page=%p children=%u\\n",
                screen, static_cast<void *>(page),
                page != nullptr ? lv_obj_get_child_count(page) : 0U);
    return page != nullptr ? 0 : 1;
}
"""

HOST_CMAKE = """\
cmake_minimum_required(VERSION 3.16)
project({project_name}_host LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(BROOKESIA_ROOT "{repo_root}" CACHE PATH "ESP-Brookesia root")
set(BROOKESIA_GOLDEN_LVGL_DIR "{lvgl_dir}" CACHE PATH "LVGL source tree")
set(BROOKESIA_GOLDEN_LV_CONF "{lv_conf}" CACHE FILEPATH "lv_conf.h")

set(LV_BUILD_CONF_PATH "${{BROOKESIA_GOLDEN_LV_CONF}}" CACHE FILEPATH "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
find_package(SDL2 REQUIRED)
find_package(Freetype REQUIRED)
add_subdirectory(${{BROOKESIA_GOLDEN_LVGL_DIR}} ${{CMAKE_BINARY_DIR}}/lvgl)
get_filename_component(lvgl_parent ${{BROOKESIA_GOLDEN_LVGL_DIR}} DIRECTORY)
target_include_directories(lvgl PUBLIC ${{lvgl_parent}} ${{FREETYPE_INCLUDE_DIRS}})
target_link_libraries(lvgl PUBLIC Freetype::Freetype)
if(SDL2_INCLUDE_DIRS)
    target_include_directories(lvgl PUBLIC ${{SDL2_INCLUDE_DIRS}})
endif()
if(TARGET SDL2::SDL2)
    target_link_libraries(lvgl PUBLIC SDL2::SDL2)
else()
    target_link_libraries(lvgl PUBLIC ${{SDL2_LIBRARIES}})
endif()

set(BROOKESIA_BUILD_GUI_INTERFACE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_GUI_LVGL OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_JSONUI_AOT ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_CORE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)
add_subdirectory(${{BROOKESIA_ROOT}} ${{CMAKE_BINARY_DIR}}/esp-brookesia)

set(JSONUI_GEN_DIR "${{CMAKE_CURRENT_LIST_DIR}}/../generated")
set(USER_DIR "${{CMAKE_CURRENT_LIST_DIR}}/../user")
include("${{JSONUI_GEN_DIR}}/file_list_gen.cmake")
file(GLOB USER_SRCS "${{USER_DIR}}/*.cpp" "${{USER_DIR}}/*.c")
add_executable({project_name}_host main.cpp ${{USER_SRCS}} ${{JSONUI_GENERATED_SOURCES}})
target_include_directories({project_name}_host PRIVATE ${{JSONUI_GEN_DIR}} ${{USER_DIR}})
target_link_libraries({project_name}_host PRIVATE brookesia::jsonui_aot lvgl)

if(EXISTS "${{CMAKE_CURRENT_LIST_DIR}}/interaction_test.cpp")
    add_executable({project_name}_interaction
        interaction_test.cpp
        ${{JSONUI_GENERATED_SOURCES}}
    )
    target_include_directories({project_name}_interaction PRIVATE
        ${{JSONUI_GEN_DIR}}
        ${{USER_DIR}}
    )
    target_link_libraries({project_name}_interaction PRIVATE brookesia::jsonui_aot lvgl)
endif()
"""

IDF_INTERACTION_MAIN_CPP = """\
/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Device-side scripted interaction test. The firmware reuses the same
 * generated page and hook path as the production IApp, then executes the
 * scenario compiled from interactions.json.
 */
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"

#include "lvgl.h"
#include "lvgl_private.h"
#include "src/core/lv_refr.h"
#include "private/utils.hpp"
#include "brookesia/gui_lvgl.hpp"
#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "brookesia/jsonui_aot/screen_manager.hpp"
#include "brookesia/service_display/service_display.hpp"
#include "jsonui_app_facade.h"
#include "ui_handlers.h"
#include "app_hooks.h"
#include "modules/display.hpp"
#include "interaction_scenarios.h"

namespace {

using namespace esp_brookesia;

int g_failures = 0;
std::vector<std::string> g_actions;

#if JSONUI_VIRTUAL
/*
 * Virtual-display mode renders on an offscreen golden-size canvas instead of
 * the real panel, so the dumped tree can be compared against the host golden
 * environment byte for byte.
 */
#ifndef JSONUI_VIRTUAL_WIDTH
#define JSONUI_VIRTUAL_WIDTH 320
#endif
#ifndef JSONUI_VIRTUAL_HEIGHT
#define JSONUI_VIRTUAL_HEIGHT 480
#endif

/* Kept so the interaction test can stream the exact RGB565 canvas used by the
 * host golden runner; the device's real panel may use a different size/format. */
uint8_t *g_virtual_buffer = nullptr;
constexpr int32_t kGoldenWidth = JSONUI_VIRTUAL_WIDTH;
constexpr int32_t kGoldenHeight = JSONUI_VIRTUAL_HEIGHT;

void virtual_flush_cb(lv_display_t *display, const lv_area_t *area, uint8_t *px_map)
{
    (void)area;
    (void)px_map;
    lv_display_flush_ready(display);
}

bool start_virtual_display()
{
    if (lv_is_initialized()) {
        return true;
    }
    lv_init();
    constexpr int32_t width = JSONUI_VIRTUAL_WIDTH;
    constexpr int32_t height = JSONUI_VIRTUAL_HEIGHT;
    const size_t size = static_cast<size_t>(width) * static_cast<size_t>(height) * 2U;
    auto *buffer = static_cast<uint8_t *>(heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (buffer == nullptr) {
        buffer = static_cast<uint8_t *>(malloc(size));
    }
    if (buffer == nullptr) {
        return false;
    }
    std::memset(buffer, 0, size);
    g_virtual_buffer = buffer;
    lv_display_t *display = lv_display_create(width, height);
    lv_display_set_flush_cb(display, virtual_flush_cb);
    lv_display_set_buffers(display, buffer, nullptr, static_cast<uint32_t>(size), LV_DISPLAY_RENDER_MODE_FULL);
    return display != nullptr;
}
#else
bool start_virtual_display()
{
    return true;
}
#endif

void check(bool condition, const char *message)
{
    if (condition) {
        BROOKESIA_LOGI("[PASS] %1%", message);
    } else {
        BROOKESIA_LOGE("[FAIL] %1%", message);
        ++g_failures;
    }
}

bool has_action(const char *action)
{
    return action != nullptr && std::any_of(
        g_actions.begin(), g_actions.end(),
        [action](const std::string &item) { return item == action; }
    );
}

bool same_text(const char *left, const char *right)
{
    return left != nullptr && right != nullptr && std::strcmp(left, right) == 0;
}

bool find_label(lv_obj_t *obj, const char *text, lv_obj_t **out)
{
    if (obj == nullptr || text == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        if (current != nullptr && std::strcmp(current, text) == 0) {
            if (out != nullptr) {
                *out = obj;
            }
            return true;
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (find_label(lv_obj_get_child(obj, index), text, out)) {
            return true;
        }
    }
    return false;
}

bool find_button_with_label(lv_obj_t *obj, const char *text, lv_obj_t **out)
{
    if (obj == nullptr || text == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        if (find_label(obj, text, nullptr)) {
            if (out != nullptr) {
                *out = obj;
            }
            return true;
        }
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (find_button_with_label(lv_obj_get_child(obj, index), text, out)) {
            return true;
        }
    }
    return false;
}

bool click_button_with_label(lv_obj_t *root, const char *text)
{
    lv_obj_t *button = nullptr;
    if (!find_button_with_label(root, text, &button)) {
        return false;
    }
    lv_obj_send_event(button, LV_EVENT_CLICKED, nullptr);
    return true;
}

lv_obj_t *object_for_screen(
    jsonui_aot::ScreenManager &manager, const char *screen
)
{
    const char *selected = screen != nullptr ? screen : jsonui_screen_active();
    return selected != nullptr ? manager.object(selected) : nullptr;
}

/* Mirrors tools/golden/host/golden_runner.cpp class_name. */
const char *dump_class_name(const lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_label_class)) {
        return "label";
    }
    if (lv_obj_check_type(obj, &lv_textarea_class)) {
        return "textarea";
    }
    if (lv_obj_check_type(obj, &lv_button_class)) {
        return "button";
    }
    if (lv_obj_check_type(obj, &lv_image_class)) {
        return "image";
    }
    if (lv_obj_check_type(obj, &lv_slider_class)) {
        return "slider";
    }
    if (lv_obj_check_type(obj, &lv_switch_class)) {
        return "switch";
    }
    if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        return "checkbox";
    }
    if (lv_obj_check_type(obj, &lv_dropdown_class)) {
        return "dropdown";
    }
    if (lv_obj_check_type(obj, &lv_bar_class)) {
        return "bar";
    }
    if (lv_obj_check_type(obj, &lv_arc_class)) {
        return "arc";
    }
    if (lv_obj_check_type(obj, &lv_table_class)) {
        return "table";
    }
    if (lv_obj_check_type(obj, &lv_canvas_class)) {
        return "canvas";
    }
    if (lv_obj_check_type(obj, &lv_spinner_class)) {
        return "spinner";
    }
    if (lv_obj_check_type(obj, &lv_keyboard_class)) {
        return "keyboard";
    }
    return "obj";
}

void dump_json_string(std::string &out, const char *text)
{
    out += '"';
    for (const char *cursor = text != nullptr ? text : ""; *cursor != '\\0'; ++cursor) {
        const unsigned char value = static_cast<unsigned char>(*cursor);
        if (value == '"' || value == '\\\\') {
            out += '\\\\';
            out += static_cast<char>(value);
        } else if (value < 0x20) {
            char escape[8];
            std::snprintf(escape, sizeof(escape), "\\\\u%04x", value);
            out += escape;
        } else {
            out += static_cast<char>(value);
        }
    }
    out += '"';
}

void dump_object_text(std::string &out, lv_obj_t *obj)
{
    if (lv_obj_check_type(obj, &lv_label_class)) {
        dump_json_string(out, lv_label_get_text(obj));
        return;
    }
    if (lv_obj_check_type(obj, &lv_textarea_class)) {
        dump_json_string(out, lv_textarea_get_text(obj));
        return;
    }
    if (lv_obj_check_type(obj, &lv_dropdown_class)) {
        dump_json_string(out, lv_dropdown_get_text(const_cast<lv_obj_t *>(obj)));
        return;
    }
    out += '"';
    out += '"';
}

/*
 * Serializes the LVGL tree into the golden dump schema
 * (tools/golden/host/golden_runner.cpp dump_object) so the device tree can be
 * compared against host and wasm trees via check_three_way.py --device-dump.
 */
void dump_tree_json(std::string &out, lv_obj_t *obj)
{
    char fields[192];
    out += "{\\"type\\":";
    dump_json_string(out, dump_class_name(obj));
    std::snprintf(
        fields, sizeof(fields), ",\\"x\\":%d,\\"y\\":%d,\\"w\\":%d,\\"h\\":%d,\\"text\\":",
        static_cast<int>(lv_obj_get_x(obj)), static_cast<int>(lv_obj_get_y(obj)),
        static_cast<int>(lv_obj_get_width(obj)), static_cast<int>(lv_obj_get_height(obj))
    );
    out += fields;
    dump_object_text(out, obj);
    std::snprintf(
        fields, sizeof(fields),
        ",\\"bg_color\\":%lu,\\"bg_opa\\":%d,\\"radius\\":%d,\\"border_width\\":%d,"
        "\\"text_color\\":%lu,\\"opa\\":%d,\\"pad_left\\":%d,\\"hidden\\":%s,\\"ext_click_pad\\":%d,"
        "\\"children\\":[",
        static_cast<unsigned long>(
            lv_color_to_u32(lv_obj_get_style_bg_color(obj, LV_PART_MAIN)) & 0xFFFFFFUL
        ),
        static_cast<int>(lv_obj_get_style_bg_opa(obj, LV_PART_MAIN)),
        static_cast<int>(lv_obj_get_style_radius(obj, LV_PART_MAIN)),
        static_cast<int>(lv_obj_get_style_border_width(obj, LV_PART_MAIN)),
        static_cast<unsigned long>(
            lv_color_to_u32(lv_obj_get_style_text_color(obj, LV_PART_MAIN)) & 0xFFFFFFUL
        ),
        static_cast<int>(lv_obj_get_style_opa(obj, LV_PART_MAIN)),
        static_cast<int>(lv_obj_get_style_pad_left(obj, LV_PART_MAIN)),
        lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN) ? "true" : "false",
        obj->spec_attr != nullptr ? static_cast<int>(obj->spec_attr->ext_click_pad) : 0
    );
    out += fields;
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (index > 0) {
            out += ',';
        }
        dump_tree_json(out, lv_obj_get_child(obj, index));
    }
    out += "]}";
}

/* Stream the golden-size RGB565 canvas as base64 so the host/PC side can run
 * a real device pixel comparison (see tools/verification/device_dump.py).
 * Real-panel builds report UNAVAILABLE instead of pretending to have a frame. */
void print_frame_dump()
{
#if JSONUI_VIRTUAL
    if (g_virtual_buffer == nullptr) {
        std::printf("INTERACTION_FRAME_UNAVAILABLE reason=no-virtual-buffer\\n");
        return;
    }
    lv_display_t *display = lv_display_get_default();
    if (display != nullptr) {
        lv_refr_now(display);
    }
    const size_t size = static_cast<size_t>(kGoldenWidth) * kGoldenHeight * 2U;
    std::printf("INTERACTION_FRAME_BEGIN width=%d height=%d format=rgb565 bytes=%u\\n",
                static_cast<int>(kGoldenWidth), static_cast<int>(kGoldenHeight),
                static_cast<unsigned>(size));
    static const char alphabet[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    /* Every line carries a FRAME: prefix. Streaming 400 KB keeps the main task
     * busy long enough for the task watchdog (or other logs) to print into the
     * same UART stream; the collector keeps only prefixed lines. Yielding
     * periodically also lets the idle task feed the watchdog. */
    char line[481];
    size_t column = 0;
    size_t emitted = 0;
    for (size_t offset = 0; offset < size; offset += 3) {
        const size_t remaining = size - offset;
        uint32_t value = static_cast<uint32_t>(g_virtual_buffer[offset]) << 16;
        if (remaining > 1) {
            value |= static_cast<uint32_t>(g_virtual_buffer[offset + 1]) << 8;
        }
        if (remaining > 2) {
            value |= static_cast<uint32_t>(g_virtual_buffer[offset + 2]);
        }
        const char encoded[4] = {
            alphabet[(value >> 18) & 0x3FU],
            alphabet[(value >> 12) & 0x3FU],
            remaining > 1 ? alphabet[(value >> 6) & 0x3FU] : '=',
            remaining > 2 ? alphabet[value & 0x3FU] : '=',
        };
        for (char character : encoded) {
            line[column++] = character;
            if (column == 480) {
                line[column] = '\\0';
                std::printf("FRAME:%s\\n", line);
                column = 0;
                if (++emitted % 20 == 0) {
                    vTaskDelay(pdMS_TO_TICKS(1));
                }
            }
        }
    }
    if (column != 0) {
        line[column] = '\\0';
        std::printf("FRAME:%s\\n", line);
    }
    std::printf("INTERACTION_FRAME_END\\n");
    std::fflush(stdout);
#else
    std::printf("INTERACTION_FRAME_UNAVAILABLE reason=real-panel\\n");
#endif
}

void print_tree_dump(lv_obj_t *page)
{
    std::string payload = page != nullptr ? "" : "null";
    if (page != nullptr) {
        dump_tree_json(payload, page);
    }
    std::printf("INTERACTION_DUMP_BEGIN\\n");
    constexpr std::size_t kChunk = 480;
    for (std::size_t offset = 0; offset < payload.size(); offset += kChunk) {
        const std::size_t length = std::min(kChunk, payload.size() - offset);
        std::printf("%.*s\\n", static_cast<int>(length), payload.data() + offset);
    }
    std::printf("INTERACTION_DUMP_END\\n");
    std::fflush(stdout);
}

#if JSONUI_PERF_PROBE
/* ---- §8.2 split-phase P5 bench (B AOT path on the golden virtual display)
 * Enabled with JSONUI_PERF_PROBE=1 + JSONUI_INTERACTION_VIRTUAL=1. It measures
 * the P5 bench counters: create/show/hide/e2e
 * plus the render split sched / lay / draw / fl / fw. Output is consumed by
 * tools/verification/collect_p5_log.py and check_perf_acceptance.py. */
struct PerfPhase {
    int64_t request_us = 0;
    int64_t refr_start_us = 0;
    int64_t render_start_us = 0;
    int64_t flush_start_us = 0;
    int64_t wait_start_us = 0;
    int64_t sched_us = 0;
    int64_t lay_us = 0;
    int64_t draw_us = 0;
    int64_t fl_us = 0;
    int64_t fw_us = 0;
};

PerfPhase g_perf_phase;
lv_display_t *g_perf_display = nullptr;

int64_t perf_now_us()
{
    return static_cast<int64_t>(esp_timer_get_time());
}

void perf_event_cb(lv_event_t *event)
{
    const int64_t stamp = perf_now_us();
    switch (lv_event_get_code(event)) {
    case LV_EVENT_REFR_REQUEST:
        if (g_perf_phase.request_us == 0) {
            g_perf_phase.request_us = stamp;
        }
        break;
    case LV_EVENT_REFR_START:
        g_perf_phase.refr_start_us = stamp;
        if (g_perf_phase.request_us != 0) {
            g_perf_phase.sched_us = stamp - g_perf_phase.request_us;
        }
        break;
    case LV_EVENT_UPDATE_LAYOUT_COMPLETED:
        if (g_perf_phase.refr_start_us != 0) {
            g_perf_phase.lay_us += stamp - g_perf_phase.refr_start_us;
        }
        break;
    case LV_EVENT_RENDER_START:
        g_perf_phase.render_start_us = stamp;
        break;
    case LV_EVENT_RENDER_READY:
        if (g_perf_phase.render_start_us != 0) {
            g_perf_phase.draw_us += stamp - g_perf_phase.render_start_us;
            g_perf_phase.render_start_us = 0;
        }
        break;
    case LV_EVENT_FLUSH_START:
        g_perf_phase.flush_start_us = stamp;
        break;
    case LV_EVENT_FLUSH_FINISH:
        if (g_perf_phase.flush_start_us != 0) {
            g_perf_phase.fl_us += stamp - g_perf_phase.flush_start_us;
            g_perf_phase.flush_start_us = 0;
        }
        break;
    case LV_EVENT_FLUSH_WAIT_START:
        g_perf_phase.wait_start_us = stamp;
        break;
    case LV_EVENT_FLUSH_WAIT_FINISH:
        if (g_perf_phase.wait_start_us != 0) {
            g_perf_phase.fw_us += stamp - g_perf_phase.wait_start_us;
            g_perf_phase.wait_start_us = 0;
        }
        break;
    default:
        break;
    }
}

void perf_log(const char *field, std::vector<int32_t> samples)
{
    std::sort(samples.begin(), samples.end());
    const int32_t p50 = samples[samples.size() / 2];
    const int32_t p90 = samples[(samples.size() * 9) / 10];
    const int32_t maximum = samples.back();
    std::printf("P5 B(aot) %s: p50=%ldms p90=%ldms max=%ldms\\n",
                field, static_cast<long>(p50), static_cast<long>(p90),
                static_cast<long>(maximum));
}

void run_perf_probe()
{
    g_perf_display = lv_display_get_default();
    if (g_perf_display == nullptr) {
        std::printf("P5 BENCH_ERROR no display\\n");
        return;
    }
    const lv_event_code_t codes[] = {
        LV_EVENT_REFR_REQUEST, LV_EVENT_REFR_START, LV_EVENT_UPDATE_LAYOUT_COMPLETED,
        LV_EVENT_RENDER_START, LV_EVENT_RENDER_READY,
        LV_EVENT_FLUSH_START, LV_EVENT_FLUSH_FINISH,
        LV_EVENT_FLUSH_WAIT_START, LV_EVENT_FLUSH_WAIT_FINISH,
    };
    for (const lv_event_code_t code : codes) {
        lv_display_add_event_cb(g_perf_display, perf_event_cb, code, nullptr);
    }

    auto &manager = jsonui_aot::screen_manager();
    const char *screen = jsonui_app_facade_screen();
    std::vector<int32_t> create, show, hide, e2e, sched, lay, draw, fl, fw;
    constexpr int kRuns = 10;
    gui::lvgl::lock_thread();
    for (int run = 0; run < kRuns; ++run) {
        const int64_t run_start = perf_now_us();
        int64_t t0 = perf_now_us();
        manager.prewarm(screen);
        int64_t t1 = perf_now_us();
        create.push_back(static_cast<int32_t>((t1 - t0) / 1000));

        t0 = perf_now_us();
        manager.show(screen);
        t1 = perf_now_us();
        show.push_back(static_cast<int32_t>((t1 - t0) / 1000));

        lv_obj_t *page = manager.object(screen);
        t0 = perf_now_us();
        if (page != nullptr) {
            lv_obj_update_layout(page);
        }
        t1 = perf_now_us();
        lay.push_back(static_cast<int32_t>((t1 - t0) / 1000));

        g_perf_phase = PerfPhase{};
        if (page != nullptr) {
            lv_obj_invalidate(page);
        }
        lv_refr_now(g_perf_display);
        sched.push_back(static_cast<int32_t>(g_perf_phase.sched_us / 1000));
        draw.push_back(static_cast<int32_t>(g_perf_phase.draw_us / 1000));
        fl.push_back(static_cast<int32_t>(g_perf_phase.fl_us / 1000));
        fw.push_back(static_cast<int32_t>(g_perf_phase.fw_us / 1000));
        e2e.push_back(static_cast<int32_t>((perf_now_us() - run_start) / 1000));

        t0 = perf_now_us();
        manager.hide(screen);
        t1 = perf_now_us();
        hide.push_back(static_cast<int32_t>((t1 - t0) / 1000));
        manager.destroy(screen);
    }
    gui::lvgl::unlock_thread();

    perf_log("create", create);
    perf_log("show", show);
    perf_log("hide", hide);
    perf_log("e2e", e2e);
    perf_log("sched", sched);
    perf_log("lay_phase", lay);
    perf_log("draw_phase", draw);
    perf_log("fl", fl);
    perf_log("fw", fw);
    std::printf("P5 BENCH_DONE samples=%d board=virtual-golden\\n", kRuns);
    std::fflush(stdout);
}
#endif

[[maybe_unused]] void run_interactions()
{
    auto &manager = jsonui_aot::screen_manager();
    gui::lvgl::lock_thread();

    bool has_dump_step = false;
    for (std::size_t index = 0; index < jsonui_interaction::kStepCount; ++index) {
        if (jsonui_interaction::kSteps[index].type == jsonui_interaction::StepType::DumpTree) {
            has_dump_step = true;
        }
    }
#if JSONUI_VIRTUAL
    /* A scenario with an explicit dumpTree step dumps at that point. All other
     * scenarios emit the pristine pre-interaction tree/frame, which is the
     * state the host golden baseline captures: clicking a button changes label
     * text and would otherwise look like a false tree/pixel divergence. */
    if (!has_dump_step) {
        lv_obj_t *page = object_for_screen(manager, nullptr);
        print_tree_dump(page);
        print_frame_dump();
    }
#endif

    for (std::size_t index = 0; index < jsonui_interaction::kStepCount; ++index) {
        const auto &step = jsonui_interaction::kSteps[index];
        switch (step.type) {
        case jsonui_interaction::StepType::Click: {
            lv_obj_t *page = object_for_screen(manager, step.screen);
            check(click_button_with_label(page, step.label), step.message);
            break;
        }
        case jsonui_interaction::StepType::ExpectScreen:
            check(same_text(jsonui_screen_active(), step.screen), step.message);
            break;
        case jsonui_interaction::StepType::ExpectLabel: {
            lv_obj_t *page = object_for_screen(manager, step.screen);
            lv_obj_t *label = nullptr;
            check(find_label(page, step.text, &label), step.message);
            break;
        }
        case jsonui_interaction::StepType::ExpectAction:
            check(has_action(step.action), step.message);
            break;
        case jsonui_interaction::StepType::Screenshot:
            check(true, step.message);
            break;
        case jsonui_interaction::StepType::DumpTree: {
            lv_obj_t *page = object_for_screen(manager, step.screen);
            print_tree_dump(page);
            print_frame_dump();
            check(page != nullptr, step.message);
            break;
        }
        case jsonui_interaction::StepType::Wait:
            vTaskDelay(pdMS_TO_TICKS(step.text ? atoi(step.text) : 100));
            check(true, step.message);
            break;
        }
    }

    gui::lvgl::unlock_thread();
}

void interaction_task(void *)
{
    vTaskDelay(pdMS_TO_TICKS(500));
#if JSONUI_PERF_PROBE
    run_perf_probe();
#else
    run_interactions();
#endif
    if (g_failures == 0) {
        BROOKESIA_LOGI("INTERACTION_PASS sample=%1%", jsonui_interaction::kSample);
    } else {
        BROOKESIA_LOGE(
            "INTERACTION_FAIL sample=%1%, failures=%2%",
            jsonui_interaction::kSample, g_failures
        );
    }
    vTaskDelete(nullptr);
}

} // namespace

/* The generated ui_handlers.c forwards actions here. */
extern "C" void app_hooks_init(void)
{
}

extern "C" void app_hooks_started(void)
{
}

extern "C" void app_hooks_action(const char *action, lv_obj_t *target)
{
    if (action != nullptr) {
        g_actions.emplace_back(action);
    }
    (void)target;
}

extern "C" void app_hooks_stop(void)
{
}

extern "C" void app_main(void)
{
    BROOKESIA_LOGI(
        "=== JSON UI interaction test: %1% ===", jsonui_interaction::kSample
    );

    auto &service_manager = service::ServiceManager::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.init(), "Failed to initialize service manager");
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.start(), "Failed to start service manager");

#if JSONUI_VIRTUAL
    BROOKESIA_CHECK_FALSE_EXIT(start_virtual_display(), "Failed to start virtual display");
#else
    auto &display = Display::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(display.start({}), "Failed to start display");
#endif

    jsonui_set_action_handler([](const char *action, lv_obj_t *target, void *) {
        if (action != nullptr) {
            jsonui_app_on_action(action, target);
            (void)jsonui_screen_navigate(action);
        }
    }, nullptr);

    auto &manager = jsonui_aot::screen_manager();
    gui::lvgl::lock_thread();
    app_hooks_init();
    jsonui_app_facade_init("/littlefs");
    const char *screen = jsonui_app_facade_screen();
    const bool shown = screen != nullptr && manager.show(screen);
    if (shown) {
        app_hooks_started();
    }
    gui::lvgl::unlock_thread();

    if (!shown) {
        BROOKESIA_LOGE("INTERACTION_FAIL reason=show screen=%1%", screen);
        return;
    }

    if (xTaskCreate(
            interaction_task, "jsonui_itest", 8192, nullptr, 5, nullptr
        ) != pdPASS) {
        BROOKESIA_LOGE("INTERACTION_FAIL reason=task");
    }
}
"""

BUILD_SCRIPT = """\
#!/usr/bin/env bash
set -euo pipefail
: "${IDF_PATH:?source ESP-IDF export.sh first}"
export IDF_TARGET="${IDF_TARGET:-%s}"
BOARD="${BOARD:-%s}"
cd "$(dirname "$0")/idf"
if [ ! -f components/gen_bmgr_codes/CMakeLists.txt ]; then
    idf.py gen-bmgr-config -b "$BOARD"
fi
idf.py build
"""

FLASH_SCRIPT = """\
#!/usr/bin/env bash
set -euo pipefail
: "${IDF_PATH:?source ESP-IDF export.sh first}"
cd "$(dirname "$0")/idf"
if [ -n "${PORT:-}" ]; then
    idf.py -p "$PORT" flash
else
    idf.py flash
fi
"""

# Aligns the interaction firmware's LVGL default font with the host golden
# lv_conf (montserrat 14) so device tree dumps compare byte for byte; without
# it LVGL falls back to the tiny UNSCII_8 default and text geometry differs.
INTERACTION_SDKCONFIG_DEFAULTS = """\
CONFIG_LV_FONT_MONTSERRAT_14=y
CONFIG_LV_FONT_DEFAULT_MONTSERRAT_14=y
"""

BUILD_INTERACTION_SCRIPT = """\
#!/usr/bin/env bash
set -euo pipefail
: "${IDF_PATH:?source ESP-IDF export.sh first}"
export IDF_TARGET="${IDF_TARGET:-%s}"
BOARD="${BOARD:-%s}"
cd "$(dirname "$0")/idf"
if [ ! -f components/gen_bmgr_codes/CMakeLists.txt ]; then
    idf.py gen-bmgr-config -b "$BOARD"
fi
# The board-manager global callback does not inject defaults when a root
# sdkconfig already exists, so pass them explicitly to a dedicated sdkconfig.
# sdkconfig.interaction.defaults aligns the interaction firmware's LVGL default
# font with the host golden lv_conf so tree dumps compare byte for byte.
export SDKCONFIG_DEFAULTS="${PWD}/components/gen_bmgr_codes/board_manager.defaults;${PWD}/sdkconfig.defaults;${PWD}/sdkconfig.interaction.defaults"
VIRTUAL_FLAGS=()
if [ "${JSONUI_INTERACTION_VIRTUAL:-0}" = "1" ]; then
    VIRTUAL_FLAGS=(-DJSONUI_INTERACTION_VIRTUAL=ON)
fi
PERF_FLAGS=()
if [ "${JSONUI_PERF_PROBE:-0}" = "1" ]; then
    PERF_FLAGS=(-DJSONUI_PERF_PROBE=ON)
fi
idf.py -B build-interaction -DSDKCONFIG=sdkconfig.interaction -DJSONUI_INTERACTION_TEST=ON "${VIRTUAL_FLAGS[@]}" "${PERF_FLAGS[@]}" build
"""

FLASH_INTERACTION_SCRIPT = """\
#!/usr/bin/env bash
set -euo pipefail
: "${IDF_PATH:?source ESP-IDF export.sh first}"
cd "$(dirname "$0")/idf"
if [ -n "${PORT:-}" ]; then
    idf.py -B build-interaction -DSDKCONFIG=sdkconfig.interaction -DJSONUI_INTERACTION_TEST=ON -p "$PORT" flash
else
    idf.py -B build-interaction -DSDKCONFIG=sdkconfig.interaction -DJSONUI_INTERACTION_TEST=ON flash
fi
"""

MONITOR_INTERACTION_SCRIPT = """\
#!/usr/bin/env bash
set -euo pipefail
: "${IDF_PATH:?source ESP-IDF export.sh first}"
cd "$(dirname "$0")/idf"
if [ -n "${PORT:-}" ]; then
    idf.py -B build-interaction -DSDKCONFIG=sdkconfig.interaction -DJSONUI_INTERACTION_TEST=ON -p "$PORT" monitor
else
    idf.py -B build-interaction -DSDKCONFIG=sdkconfig.interaction -DJSONUI_INTERACTION_TEST=ON monitor
fi
"""

README = """\
# {display_name} — exported ESP-Brookesia JSON UI project

Generated by `jsonui_codegen export` from `{doc}`.

## Device build (ESP-IDF)

```bash
source <esp-idf>/export.sh          # ESP-IDF 6.x
./build.sh                           # default board: {board}, target: {target}
# or explicitly:
BOARD={board} IDF_TARGET={target} ./build.sh
```

The app uses the generated AOT C page through the descriptor=None IApp path.
Project dependencies use `override_path` to the platform checkout at
`{repo_root}`.

## User hooks

Put application code in `user/app_hooks.cpp`. The generated shell calls:

- `app_hooks_init()` before the page is created
- `app_hooks_started()` after the page is shown
- `app_hooks_action(action, target)` for every generated UI action
- `app_hooks_stop()` on app stop

Re-running `jsonui_codegen export --force` replaces `generated/`, `idf/`,
`host/`, and the scripts, but **preserves `user/`**.

## Flash

```bash
PORT=/dev/ttyACM0 ./flash.sh
```

## Device interaction test

If the source document has `interactions.json`, the export also creates a
separate device test firmware:

```bash
./build-interaction.sh
PORT=/dev/ttyUSB0 ./flash-interaction.sh
PORT=/dev/ttyUSB0 ./monitor-interaction.sh
```

The monitor prints `INTERACTION_PASS` after all scenario steps pass.

## Host smoke build

```bash
cmake -S host -B host/build -DCMAKE_BUILD_TYPE=Release
cmake --build host/build -j
./host/build/{project_name}_host
```

For samples with `interactions.json`, a scripted interaction target is also
generated:

```bash
cmake --build host/build --target {project_name}_interaction -j
./host/build/{project_name}_interaction {project_name}
```

## Layout

- `generated/` — codegen C pages, styles, resources, IR, `file_list_gen.cmake`
- `design/` — source `root.json` kept for reproducible re-export
- `user/` — user-owned hooks preserved across re-exports
- `idf/` — ESP-IDF project, IApp shell, board/partition/littlefs scaffolding
- `host/` — host smoke target and interaction runner for the generated page
- `build.sh` / `flash.sh` — board-manager + IDF build / device flash
- `build-interaction.sh` / `flash-interaction.sh` / `monitor-interaction.sh` —
  device interaction test firmware
"""


def _sha256(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_export_manifest(
    out: Path,
    *,
    name: str,
    app_id: str,
    board: str,
    target: str,
    doc: Path,
    env: str,
    has_scenario: bool,
    experimental: bool,
) -> Path:
    """Deterministic build-provenance manifest for the exported project.

    Two exports of the same inputs must produce identical manifests, which the
    gate uses as the repeatability check."""
    files: dict[str, str] = {}
    for path in sorted(out.rglob("*")):
        if not path.is_file() or path.name == "export-manifest.json":
            continue
        relative = path.relative_to(out).as_posix()
        files[relative] = _sha256(path)

    manifest = {
        "schema": "export-manifest/1",
        "name": name,
        "app_id": app_id,
        "board": board,
        "target": target,
        "experimental": experimental,
        "document": doc.name,
        "document_sha256": _sha256(doc),
        "environment": env,
        "interaction_scenario": has_scenario,
        "files": files,
    }
    manifest_path = out / "export-manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return manifest_path


def _sanitize(name: str) -> str:
    value = re.sub(r"[^A-Za-z0-9_]", "_", name)
    if not value or value[0].isdigit():
        value = f"app_{value}"
    return value


BOARD_PROFILES = {
    "esp32_p4x_function_ev": {
        "target": "esp32p4",
        "sdkconfig": "tools/jsonui_codegen/templates/device_idf/sdkconfig",
        "defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults",
        "target_defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults.esp32p4",
        "experimental": False,
    },
    "esp32_s31_korvo1": {
        "target": "esp32s31",
        "sdkconfig": None,
        "defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults",
        "target_defaults": "examples/system/super/sdkconfig.defaults.esp32s31",
        "experimental": False,
    },
    "esp32s3": {
        "target": "esp32s3",
        "sdkconfig": None,
        "defaults": "examples/system/super/sdkconfig.defaults",
        "target_defaults": "examples/system/super/sdkconfig.defaults.esp32s3",
        "experimental": True,
    },
    "esp32_s3_korvo2_v3": {
        "target": "esp32s3",
        "sdkconfig": None,
        "defaults": "examples/system/super/sdkconfig.defaults",
        "target_defaults": "examples/system/super/sdkconfig.defaults.esp32s3",
        "experimental": True,
    },
    "esp32_s3_lcd_ev_board": {
        "target": "esp32s3",
        "sdkconfig": None,
        "defaults": "examples/system/super/sdkconfig.defaults",
        "target_defaults": "examples/system/super/sdkconfig.defaults.esp32s3",
        "experimental": True,
    },
}


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _copy(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)


def _collect_image_set_assets(doc: Path) -> list[tuple[Path, dict, Path | None]]:
    """Yield (base_dir, image_set, asset_file) for inline and file-referenced
    imageSets; asset_file is None for inline entries."""
    document = json.loads(doc.read_text(encoding="utf-8"))
    doc_dir = doc.resolve().parent
    found: list[tuple[Path, dict, Path | None]] = []
    assets = document.get("assets")
    if not isinstance(assets, list):
        return found
    for entry in assets:
        if isinstance(entry, str):
            asset_path = (doc_dir / entry).resolve()
            if not asset_path.is_file():
                continue
            try:
                loaded = json.loads(asset_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(loaded, dict) and loaded.get("type") == "imageSet":
                found.append((asset_path.parent, loaded, asset_path))
        elif isinstance(entry, dict) and entry.get("type") == "imageSet":
            found.append((doc_dir, entry, None))
    return found


def _copy_referenced_images(doc: Path, design_dir: Path) -> list[str]:
    """Copy imageSet asset files and their referenced files next to
    design/root.json so the exported project stays reproducibly re-exportable.
    Returns copied relative paths."""
    copied: list[str] = []
    doc_dir = doc.resolve().parent
    design_root = design_dir.resolve()

    def copy_relative(source: Path) -> None:
        try:
            relative = source.resolve().relative_to(doc_dir)
        except ValueError:
            # Sources outside the document directory cannot keep their
            # relative shape under design/; flatten to the file name.
            relative = Path(source.name)
        destination = design_root / relative
        if destination.is_file() and filecmp.cmp(source, destination, shallow=False):
            return
        _copy(source, destination)
        copied.append(relative.as_posix())

    for base_dir, image_set, asset_file in _collect_image_set_assets(doc):
        if asset_file is not None:
            # The imageSet file itself is a string asset of design/root.json;
            # without it a re-export cannot resolve the reference.
            copy_relative(asset_file)
        for image in image_set.get("images") or []:
            if not isinstance(image, dict):
                continue
            source = image.get("src")
            if not isinstance(source, str) or not source:
                continue
            if source.startswith(("http://", "https://")):
                continue
            candidate = (base_dir / source).resolve()
            if candidate.is_file():
                copy_relative(candidate)
    return copied


def _cpp_string(value: str) -> str:
    escaped = (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


INTERACTION_STEP_TYPES = {
    "click": "Click",
    "expectScreen": "ExpectScreen",
    "expectLabel": "ExpectLabel",
    "expectAction": "ExpectAction",
    "screenshot": "Screenshot",
    "wait": "Wait",
    "dumpTree": "DumpTree",
}

INTERACTION_ALLOWED_FIELDS = {
    "click": {"type", "screen", "label", "message"},
    "expectScreen": {"type", "screen", "message"},
    "expectLabel": {"type", "screen", "text", "message"},
    "expectAction": {"type", "action", "message"},
    "screenshot": {"type", "name", "message"},
    "wait": {"type", "ms", "message"},
    "dumpTree": {"type", "screen", "message"},
}


def _interaction_step(step: dict, index: int, sample: str) -> str:
    step_type = step.get("type")
    if step_type not in INTERACTION_STEP_TYPES:
        raise CodegenError(
            "E210",
            f"interaction step {index} has unsupported type {step_type!r}",
        )
    unknown = set(step) - INTERACTION_ALLOWED_FIELDS[step_type]
    if unknown:
        raise CodegenError(
            "E210",
            f"interaction step {index} has unsupported field(s): {', '.join(sorted(unknown))}",
        )

    screen = step.get("screen")
    label = step.get("label")
    text = step.get("text")
    action = step.get("action")
    message = step.get("message") or f"{sample}: {step_type}"

    if step_type == "click" and not isinstance(label, str):
        raise CodegenError("E210", f"interaction step {index} requires label")
    if step_type == "expectScreen" and not isinstance(screen, str):
        raise CodegenError("E210", f"interaction step {index} requires screen")
    if step_type == "expectLabel" and not isinstance(text, str):
        raise CodegenError("E210", f"interaction step {index} requires text")
    if step_type == "expectAction" and not isinstance(action, str):
        raise CodegenError("E210", f"interaction step {index} requires action")

    text_value = text if isinstance(text, str) else step.get("name")
    fields = [
        f"StepType::{INTERACTION_STEP_TYPES[step_type]}",
        _cpp_string(screen) if isinstance(screen, str) else "nullptr",
        _cpp_string(label) if isinstance(label, str) else "nullptr",
        _cpp_string(text_value) if isinstance(text_value, str) else "nullptr",
        _cpp_string(action) if isinstance(action, str) else "nullptr",
        _cpp_string(message),
    ]
    return "    {" + ", ".join(fields) + "},"


def _render_interaction_header(scenario: dict) -> str:
    sample = scenario.get("sample")
    if not isinstance(sample, str) or not sample:
        raise CodegenError("E210", "interaction scenario requires sample")
    steps = scenario.get("steps")
    if not isinstance(steps, list) or not steps:
        raise CodegenError("E210", "interaction scenario requires steps")

    body = "\n".join(
        _interaction_step(step, index, sample) for index, step in enumerate(steps)
    )
    return f"""\
#pragma once

#include <cstddef>

namespace jsonui_interaction {{

enum class StepType {{
    Click,
    ExpectScreen,
    ExpectLabel,
    ExpectAction,
    Screenshot,
    Wait,
    DumpTree,
}};

struct Step {{
    StepType type;
    const char *screen;
    const char *label;
    const char *text;
    const char *action;
    const char *message;
}};

inline constexpr const char *kSample = {_cpp_string(sample)};
inline constexpr Step kSteps[] = {{
{body}
}};
inline constexpr std::size_t kStepCount = sizeof(kSteps) / sizeof(kSteps[0]);

}} // namespace jsonui_interaction
"""


def _load_interaction_scenario(path: Path) -> dict:
    scenario = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(scenario, dict):
        raise CodegenError("E210", f"interaction scenario is not an object: {path}")
    return scenario


def _dependencies(main_dir: Path, repo: Path) -> str:
    entries = [
        ("espressif/brookesia_hal_adaptor", "hal/brookesia_hal_adaptor"),
        ("espressif/brookesia_hal_boards", "hal/brookesia_hal_boards"),
        ("espressif/brookesia_service_display", "service/media/brookesia_service_display"),
        ("espressif/brookesia_gui_lvgl", "gui/brookesia_gui_lvgl"),
        ("espressif/brookesia_jsonui_aot", "gui/brookesia_jsonui_aot"),
        ("espressif/brookesia_system_core", "system/brookesia_system_core"),
        ("espressif/brookesia_service_device", "service/system/brookesia_service_device"),
    ]
    lines: list[str] = []
    for key, relative in entries:
        path = os.path.relpath(repo / relative, main_dir).replace(os.sep, "/")
        lines.append(f"  {key}:")
        lines.append('    version: "0.8.*"')
        lines.append(f'    override_path: "{path}"')
    return "\n".join(lines)


def _path_inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _image_set_resource_files(image_set: Path) -> list[Path]:
    """Relative PNG (and other) files named by an image-set manifest."""
    try:
        payload = json.loads(image_set.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    images = payload.get("images") if isinstance(payload, dict) else payload
    if not isinstance(images, list):
        return []
    files: list[Path] = []
    base = image_set.parent
    for image in images:
        if not isinstance(image, dict):
            continue
        src = image.get("src")
        if not isinstance(src, str) or not src or src.startswith(("/", "$")):
            continue
        resource = (base / src).resolve()
        if resource.is_file():
            files.append(resource)
    return files


def _stage_image_set(
    image_set: Path,
    out: Path,
    stage,
    preserved: list[tuple[Path, Path]],
) -> Path:
    """Hand codegen a manifest whose sources survive replacement of ``out``.

    Entries inside ``out`` are copied and remembered so a successful export can
    put them back where the original manifest looks. Entries outside ``out``
    stay at their original absolute path. The caller's manifest file is not
    rewritten.
    """
    payload = json.loads(image_set.read_text(encoding="utf-8"))
    images = payload.get("images") if isinstance(payload, dict) else None
    if not isinstance(images, list):
        if _path_inside(image_set, out):
            return _preserve_original_manifest(image_set, out, stage, preserved)
        return image_set

    staged_resources: dict[int, tuple[Path, Path]] = {}
    outside: dict[int, Path] = {}
    base = image_set.parent
    for index, image in enumerate(images):
        if not isinstance(image, dict):
            continue
        src = image.get("src")
        if not isinstance(src, str) or not src or src.startswith("$"):
            continue
        resource = (base / src).resolve()
        if not resource.is_file() or resource == image_set.resolve():
            continue
        if _path_inside(resource, out):
            relative = resource.relative_to(out.resolve())
            staged = stage(resource)
            staged_resources[index] = (staged, relative)
            preserved.append((relative, staged))
        else:
            outside[index] = resource

    manifest_inside = _path_inside(image_set, out)
    # An in-tree manifest whose sources live outside out still has to be
    # rewritten. After it moves into the scratch directory, a relative path
    # such as ../../badge.png no longer points at the caller's file.
    if not staged_resources and not (manifest_inside and outside):
        if manifest_inside:
            return _preserve_original_manifest(image_set, out, stage, preserved)
        return image_set

    staged_manifest = (
        _preserve_original_manifest(image_set, out, stage, preserved)
        if manifest_inside else None
    )
    if staged_manifest is None:
        sample, relative = next(iter(staged_resources.values()))
        scratch = sample.parents[len(relative.parts) - 1]
        staged_manifest = scratch / image_set.name
        staged_manifest.write_text(image_set.read_text(encoding="utf-8"), encoding="utf-8")

    rewritten = json.loads(staged_manifest.read_text(encoding="utf-8"))
    rewritten_images = rewritten.get("images") if isinstance(rewritten, dict) else None
    if isinstance(rewritten_images, list):
        for index, (staged_resource, _relative) in staged_resources.items():
            if index >= len(rewritten_images) or not isinstance(rewritten_images[index], dict):
                continue
            rewritten_images[index]["src"] = os.path.relpath(
                staged_resource, staged_manifest.parent
            )
        for index, resource in outside.items():
            if index >= len(rewritten_images) or not isinstance(rewritten_images[index], dict):
                continue
            rewritten_images[index]["src"] = str(resource)
        staged_manifest.write_text(
            json.dumps(rewritten, indent=2) + "\n", encoding="utf-8"
        )
    return staged_manifest


def _stage_export_inputs(
    doc: Path,
    out: Path,
    font_set: Path | None,
    theme: Path | None,
    image_set: Path | None,
) -> tuple[Path, Path | None, Path | None, Path | None, Path | None, list[tuple[Path, Path]]]:
    """Copy inputs that live inside ``out`` before that tree is replaced.

    The scratch directory is owned by the caller. ``preserved`` lists files
    that must be copied into the published tree before it replaces ``out``.
    """
    scratch: Path | None = None
    preserved: list[tuple[Path, Path]] = []

    def stage(path: Path) -> Path:
        nonlocal scratch
        if scratch is None:
            scratch = Path(tempfile.mkdtemp(prefix="jsonui-export-input-"))
        relative = path.resolve().relative_to(out.resolve())
        dest = scratch / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        if path.is_dir():
            shutil.copytree(path, dest, dirs_exist_ok=True)
        else:
            shutil.copy2(path, dest)
        return dest

    try:
        if _path_inside(doc, out):
            staged_dir = stage(doc.parent)
            doc = staged_dir / doc.name
        if font_set is not None and _path_inside(font_set, out):
            font_set = stage(font_set)
        if theme is not None and _path_inside(theme, out):
            theme = stage(theme)
        if image_set is not None:
            image_set = _stage_image_set(image_set, out, stage, preserved)
    except Exception:
        if scratch is not None:
            shutil.rmtree(scratch, ignore_errors=True)
        raise
    return doc, font_set, theme, image_set, scratch, preserved


def _preserve_original_manifest(image_set: Path, out: Path, stage, preserved: list[tuple[Path, Path]]) -> Path:
    """Stage ``image_set`` and remember its original bytes.

    Codegen rewrites sources inside the staged copy. The preserved file is a
    second copy taken before that rewrite, so publish puts the caller's
    manifest back, not the rewritten one.
    """
    relative = image_set.resolve().relative_to(out.resolve())
    staged = stage(image_set)
    pristine = staged.parent / (staged.name + ".original")
    shutil.copy2(staged, pristine)
    preserved.append((relative, pristine))
    return staged


def _place_preserved(tree: Path, preserved: list[tuple[Path, Path]]) -> None:
    for relative, source in preserved:
        if not source.is_file():
            continue
        dest = tree / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)


def _commit_export(
    final_out: Path,
    published: Path,
    preserved: list[tuple[Path, Path]],
) -> None:
    """Replace ``final_out`` only after the published tree is complete.

    Preserved inputs are copied into ``published`` first. That complete tree
    is then copied beside ``final_out`` and swapped with ``os.rename``, so a
    cross-device copy cannot leave a partial directory where the previous
    tree was. The backup is removed only after the new tree is in place, or
    after the previous tree is confirmed back at ``final_out``.
    """
    _place_preserved(published, preserved)
    parent = final_out.parent
    parent.mkdir(parents=True, exist_ok=True)
    incoming = Path(tempfile.mkdtemp(prefix=f".{final_out.name}.jsonui-new-", dir=parent))
    # A fresh directory, not ".{name}.jsonui-backup". A sibling with that
    # name may already belong to the caller and must not be adopted or deleted.
    backup_dir = Path(tempfile.mkdtemp(prefix=f".{final_out.name}.jsonui-backup-", dir=parent))
    backup = backup_dir / "previous"
    moved_away = False
    try:
        for child in list(published.iterdir()):
            dest = incoming / child.name
            if child.is_dir():
                shutil.copytree(child, dest)
            else:
                shutil.copy2(child, dest)
        if final_out.exists():
            os.rename(final_out, backup)
            moved_away = True
        os.rename(incoming, final_out)
    except Exception:
        restored = not moved_away
        if moved_away and not final_out.exists() and backup.exists():
            try:
                os.rename(backup, final_out)
                restored = final_out.exists()
            except OSError:
                restored = False
        if incoming.exists() and (restored or not moved_away):
            shutil.rmtree(incoming, ignore_errors=True)
        if restored or not moved_away:
            shutil.rmtree(backup_dir, ignore_errors=True)
        raise
    else:
        shutil.rmtree(backup_dir, ignore_errors=True)


def export_project(
    doc: Path,
    out: Path,
    *,
    name: str | None = None,
    board: str = "esp32_p4x_function_ev",
    repo: Path | None = None,
    env: str | None = None,
    force: bool = False,
    font_set: Path | None = None,
    theme: Path | None = None,
    image_set: Path | None = None,
) -> Path:
    repo = (repo or Path(__file__).resolve().parents[3]).resolve()
    doc = doc.resolve()
    display_name = name or doc.parent.name
    app_id = _sanitize(display_name)
    project_name = _sanitize(display_name).lower()
    out = out.resolve()
    profile = BOARD_PROFILES.get(board)
    if profile is None:
        raise CodegenError(
            "E202",
            f"unsupported board {board!r}; supported: {', '.join(sorted(BOARD_PROFILES))}",
        )
    target = profile["target"]
    logical_doc = doc
    if out.exists() and not force:
        raise CodegenError("E200", f"output already exists: {out}; pass --force to replace")
    doc, font_set, theme, image_set, scratch, preserved = _stage_export_inputs(
        doc, out, font_set, theme, image_set
    )
    final_out = out
    published = Path(tempfile.mkdtemp(prefix="jsonui-export-out-"))
    out = published
    try:
        if out.exists():
            for child in out.iterdir():
                if child.name == "user":
                    continue
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
        out.mkdir(parents=True, exist_ok=True)
        if (final_out / "user").is_dir():
            shutil.copytree(final_out / "user", out / "user", dirs_exist_ok=True)
        (out / "design").mkdir()
        _copy(doc, out / "design" / "root.json")
        _copy_referenced_images(doc, out / "design")
        user = out / "user"
        user.mkdir(exist_ok=True)
        user_report = _write_user_files(user)
        _write(
            user / "upgrade-report.json",
            json.dumps(
                {
                    "schema": "user-upgrade-report/1",
                    "board": board,
                    "target": target,
                    "files": user_report,
                },
                indent=2,
                sort_keys=True,
            )
            + "\n",
        )

        generated = out / "generated"
        scenario_path = doc.parent / "interactions.json"
        if not scenario_path.is_file():
            scenario_path = doc.parent / "recording.json"
        scenario = _load_interaction_scenario(scenario_path) if scenario_path.is_file() else None
        command = [
            sys.executable, "-m", "jsonui_codegen", "build",
            "--doc", str(doc),
            "--out", str(generated),
            "--name", app_id,
            "--env", env or "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
        ]
        if font_set:
            command += ["--font-set", str(font_set)]
        elif (doc.parent / "fontSet.json").is_file():
            command += ["--font-set", str(doc.parent / "fontSet.json")]
        if theme:
            command += ["--theme", str(theme)]
        elif (doc.parent / "theme.json").is_file():
            command += ["--theme", str(doc.parent / "theme.json")]
        if image_set:
            command += ["--image-set", str(image_set)]
        if scratch is not None:
            command += ["--read-root", str(scratch), "--source-root", str(final_out)]

        environment = os.environ.copy()
        environment["PYTHONPATH"] = str(repo / "tools" / "jsonui_codegen")
        result = subprocess.run(command, env=environment, check=False)
        if result.returncode != 0:
            raise CodegenError("E201", f"jsonui_codegen failed with exit code {result.returncode}")
        _write(generated / "ui_handlers.c", HANDLER_SOURCE)

        template = repo / "tools" / "jsonui_codegen" / "templates" / "device_idf"
        idf = out / "idf"
        idf.mkdir()
        _copy(template / "idf_ext.py", idf / "idf_ext.py")
        _copy(template / "partitions_16m.csv", idf / "partitions_16m.csv")
        _copy(repo / profile["defaults"], idf / "sdkconfig.defaults")
        _copy(repo / profile["target_defaults"], idf / f"sdkconfig.defaults.{target}")
        if profile["sdkconfig"] and (repo / profile["sdkconfig"]).is_file():
            _copy(repo / profile["sdkconfig"], idf / "sdkconfig")
        board_ci = template / f"sdkconfig.ci.board.{board}"
        if board_ci.is_file():
            _copy(board_ci, idf / f"sdkconfig.ci.board.{board}")
        shutil.copytree(template / "main" / "modules", idf / "main" / "modules")
        shutil.copytree(template / "main" / "private", idf / "main" / "private")
        (idf / "littlefs").mkdir(parents=True, exist_ok=True)
        for asset in doc.parent.iterdir():
            if asset.is_file() and asset.name not in {
                "root.json", "root.aot.json", "interactions.json"
            }:
                _copy(asset, idf / "littlefs" / asset.name)

        idf_cmake = (template / "CMakeLists.txt").read_text(encoding="utf-8")
        idf_cmake = idf_cmake.replace("example_json_aot_app", project_name)
        _write(idf / "CMakeLists.txt", idf_cmake)
        _write(idf / "main" / "CMakeLists.txt", IDF_MAIN_CMAKE)
        _write(
            idf / "main" / "idf_component.yml",
            # Paths are resolved from the tree the caller keeps, not the
            # temporary directory this file is written into.
            APP_MANIFEST.format(
                dependencies=_dependencies(final_out / "idf" / "main", repo)
            ),
        )
        _write(
            idf / "main" / "main.cpp",
            IDF_MAIN_CPP.replace("{app_id}", app_id).replace(
                "{display_name}", _cpp_string(display_name)
            ),
        )
        if scenario is not None:
            _write(
                idf / "main" / "interaction_scenarios.h",
                _render_interaction_header(scenario),
            )
            _write(
                idf / "main" / "interaction_test.cpp",
                IDF_INTERACTION_MAIN_CPP,
            )
            _write(idf / "sdkconfig.interaction.defaults", INTERACTION_SDKCONFIG_DEFAULTS)
            _write(
                out / "build-interaction.sh",
                BUILD_INTERACTION_SCRIPT.replace("%s", target, 1).replace("%s", board, 1),
            )
            _write(out / "flash-interaction.sh", FLASH_INTERACTION_SCRIPT)
            _write(out / "monitor-interaction.sh", MONITOR_INTERACTION_SCRIPT)
            os.chmod(out / "build-interaction.sh", 0o755)
            os.chmod(out / "flash-interaction.sh", 0o755)
            os.chmod(out / "monitor-interaction.sh", 0o755)

        host = out / "host"
        host.mkdir()
        lvgl_dir = repo.parent / "esp-brookesia-toolkit" / "simulator" / "components" / "lvgl"
        lv_conf = repo / "tools" / "golden" / "host" / "lv_conf.h"
        _write(host / "main.cpp", HOST_MAIN_CPP)
        if scenario is not None:
            _copy(scenario_path, host / "interaction.json")
            _write(host / "interaction_scenarios.h", _render_interaction_header(scenario))
            interaction_source = repo / "tools" / "golden" / "host" / "export_interaction_test.cpp"
            if interaction_source.is_file():
                _copy(interaction_source, host / "interaction_test.cpp")
        _write(
            host / "CMakeLists.txt",
            HOST_CMAKE.format(
                project_name=project_name,
                repo_root=repo,
                lvgl_dir=lvgl_dir,
                lv_conf=lv_conf,
            ),
        )

        _write(
            out / "README.md",
            README.format(
                display_name=display_name,
                doc=logical_doc,
                board=board,
                target=target,
                repo_root=repo,
                project_name=project_name,
            ),
        )
        _write(
            out / "build.sh",
            BUILD_SCRIPT.replace("%s", target, 1).replace("%s", board, 1),
        )
        _write(out / "flash.sh", FLASH_SCRIPT)
        os.chmod(out / "build.sh", 0o755)
        os.chmod(out / "flash.sh", 0o755)
        _write_export_manifest(
            out,
            name=display_name,
            app_id=app_id,
            board=board,
            target=target,
            doc=doc,
            env=env or "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
            has_scenario=scenario is not None,
            experimental=profile["experimental"],
        )
        _commit_export(final_out, published, preserved)
        return final_out

    finally:
        if published.exists():
            shutil.rmtree(published, ignore_errors=True)
        if scratch is not None:
            shutil.rmtree(scratch, ignore_errors=True)
