"""Export a complete native project from a JSON UI document.

The exporter reuses a vendored device scaffold
(tools/jsonui_codegen/templates/device_idf):
  - generated AOT C next to the app
  - descriptor=None IApp shell
  - Display/board-manager/CMake/littlefs scaffolding
  - a host target for fast compile/smoke checks
"""

from __future__ import annotations

import copy
import filecmp
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath

from .annotations import (
    DEFERRED_SCREEN_ERRORS_FIELD,
    DESIGN_MANIFEST_FILENAME,
    doc_sidecar_applies_as_screen_override,
    extract_doc_sidecar_screens,
    load_deferred_screen_errors,
)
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
    normalized = re.sub(r"\s+", " ", text.strip())
    normalized = re.sub(r"\(\s+", "(", normalized)
    normalized = re.sub(r"\s+\)", ")", normalized)
    normalized = re.sub(r"\s+;", ";", normalized)
    return normalized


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


def _strip_c_comments(line: str, in_block_comment: bool) -> tuple[str, bool]:
    """Return code outside C/C++ comments on *line* and updated block state."""
    out: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        if in_block_comment:
            end = line.find("*/", i)
            if end == -1:
                return "".join(out), True
            in_block_comment = False
            i = end + 2
            continue
        if line.startswith("/*", i):
            in_block_comment = True
            i += 2
            continue
        if line.startswith("//", i):
            break
        out.append(line[i])
        i += 1
    return "".join(out), in_block_comment


def _declaration_lines(region: str) -> list[tuple[str, str]]:
    """Extract complete C/C++ declarations (including multi-line prototypes)."""
    declarations: list[tuple[str, str]] = []
    collected: list[str] = []
    paren_depth = 0
    in_block_comment = False

    for line in region.splitlines(keepends=True):
        code, in_block_comment = _strip_c_comments(line, in_block_comment)
        stripped = code.strip()
        if not collected:
            if not stripped or stripped.startswith("#"):
                continue
        collected.append(line)
        paren_depth += code.count("(") - code.count(")")
        if paren_depth <= 0 and stripped.endswith(";"):
            block = "".join(collected)
            declarations.append((_normalize_signature(block), block))
            collected = []
            paren_depth = 0

    return declarations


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
    if kind == "functions":
        default_parts = _split_hook_region(HOOK_SOURCE)
        same_outer = (
            template_parts[0] == user_parts[0]
            and template_parts[2] == user_parts[2]
        )
        default_outer = (
            default_parts is not None
            and template_parts[0] == default_parts[0]
            and template_parts[2] == default_parts[2]
        )
        if not same_outer and not default_outer:
            return {
                "status": "conflict",
                "text": current,
                "added": [key for key, _ in additions],
                "preserved": [key for key, _ in user_entries],
                "reason": (
                    "template defines file-scope state or helpers outside "
                    "hook markers that are absent from the existing file"
                ),
            }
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


def _write_user_files(user: Path, *, hooks_template: Path | None = None) -> list[dict]:
    """Create or upgrade user-owned files and return a deterministic report.

    ``upgrade-report.json`` records per-file status (added / unchanged /
    upgraded / preserved / merged / extra), the hooks added by an upgrade and
    the hooks preserved from the user's copy. User code is never silently
    discarded; incompatible ``--hooks-template`` upgrades over customized
    ``user/app_hooks.cpp`` fail atomically with ``E205`` before writing any
    user files.
    """
    templates = dict(USER_TEMPLATES)
    if hooks_template is not None:
        if not hooks_template.is_file():
            raise CodegenError("E201", f"hooks template not found: {hooks_template}")
        templates["app_hooks.cpp"] = hooks_template.read_text(encoding="utf-8")
        sibling_header = hooks_template.with_suffix(".h")
        if sibling_header.is_file():
            templates["app_hooks.h"] = sibling_header.read_text(encoding="utf-8")

    cpp_path = user / "app_hooks.cpp"
    replace_unmodified_starter = (
        hooks_template is not None
        and cpp_path.exists()
        and cpp_path.read_text(encoding="utf-8") == HOOK_SOURCE
        and templates["app_hooks.cpp"] != HOOK_SOURCE
    )

    cpp_legacy_preserved = False
    planned: list[tuple[Path, str | None, dict]] = []
    for name, template in sorted(templates.items()):
        path = user / name
        if not path.exists():
            planned.append((path, template, {"file": name, "status": "added"}))
            continue
        current = path.read_text(encoding="utf-8")
        if replace_unmodified_starter and (
            (name == "app_hooks.cpp" and current == HOOK_SOURCE)
            or (name == "app_hooks.h" and current == HOOK_HEADER and template != HOOK_HEADER)
        ):
            planned.append((
                path,
                template,
                {
                    "file": name,
                    "status": "upgraded",
                    "reason": "unmodified default starter replaced with --hooks-template",
                },
            ))
            continue
        outcome = merge_user_hooks(
            template, current,
            kind="declarations" if name.endswith(".h") else "functions",
        )
        if outcome["status"] == "conflict":
            source_desc = (
                f"--hooks-template ({hooks_template})"
                if hooks_template is not None
                else "template"
            )
            rerun_hint = (
                f"--force --hooks-template {hooks_template}"
                if hooks_template is not None
                else "--force"
            )
            raise CodegenError(
                "E205",
                f"cannot automatically merge {source_desc} "
                f"into existing customized user/{name}: {outcome['reason']}. "
                "Existing project files were left untouched and remain buildable. "
                "Manual migration: back up your custom hooks in user/app_hooks.cpp "
                "(and user/app_hooks.h), remove them, re-run export with "
                f"{rerun_hint}, then port your custom logic.",
            )
        if (
            name == "app_hooks.cpp"
            and outcome["status"] == "preserved"
            and outcome["reason"].startswith("legacy layout:")
        ):
            cpp_legacy_preserved = True
        if (
            name == "app_hooks.h"
            and cpp_legacy_preserved
            and outcome["status"] == "merged"
        ):
            outcome = {
                "status": "preserved",
                "text": current,
                "added": [],
                "preserved": outcome["preserved"],
                "reason": "kept unchanged because app_hooks.cpp uses legacy layout",
            }
        write_text = outcome["text"] if outcome["status"] == "merged" else None
        entry: dict = {"file": name, "status": outcome["status"]}
        if outcome["added"]:
            entry["added_hooks"] = outcome["added"]
        if outcome["status"] == "merged":
            entry["preserved_hooks"] = outcome["preserved"]
        if outcome["reason"]:
            entry["reason"] = outcome["reason"]
        planned.append((path, write_text, entry))

    report: list[dict] = []
    for path, write_text, entry in planned:
        if write_text is not None:
            _write(path, write_text)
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
#include "nvs_flash.h"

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
            jsonui_aot::screen_manager().prewarm_all(nullptr);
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

    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        nvs_err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(nvs_err);

    auto &service_manager = service::ServiceManager::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.init(), "Failed to initialize service manager");
    BROOKESIA_CHECK_FALSE_EXIT(service_manager.start(), "Failed to start service manager");

    auto &display = Display::get_instance();
    BROOKESIA_CHECK_FALSE_EXIT(display.start({}), "Failed to start display");

    jsonui_set_action_handler([](const char *action, lv_obj_t *target, void *) {
        if (action != nullptr) {
            BROOKESIA_LOGI("Generated action: %1%", action);
            (void)jsonui_screen_navigate(action);
            jsonui_app_on_action(action, target);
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
#include "nvs_flash.h"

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

    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        nvs_err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(nvs_err);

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
            (void)jsonui_screen_navigate(action);
            jsonui_app_on_action(action, target);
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


DESIGN_MANIFEST_NAME = DESIGN_MANIFEST_FILENAME
DESIGN_REPORT_NAME = "upgrade-report.json"
DESIGN_SKIP = {DESIGN_MANIFEST_NAME, DESIGN_REPORT_NAME}


def _scan_design(design_dir: Path) -> list[str]:
    rels: list[str] = []
    for path in sorted(design_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(design_dir).as_posix()
        if rel in DESIGN_SKIP:
            continue
        if rel.endswith(".conflict"):
            continue
        rels.append(rel)
    return rels


def _has_file_ancestor(root: Path, rel: str) -> bool:
    """Return True if any ancestor directory of ``rel`` under ``root`` is a file."""
    current = root
    for part in PurePosixPath(rel).parts[:-1]:
        current = current / part
        if current.is_file():
            return True
    return False


def _finalize_design(
    prev_design: Path | None, new_design: Path
) -> tuple[list[str], list[dict], dict[str, str]]:
    """Preserve user-added files; emit `.conflict` instead of silent overwrite.

    `user/`-style safety for `design/` source assets under `--force`:
    - previously-exported source assets are updated per the new source;
    - user-added files (not in previous manifest, not overwritten) are kept + `extra`;
    - locally added files that collide with a newly added upstream path with
      different bytes keep the user's file, emit `<path>.conflict`, and record
      an `add-add` conflict;
    - a user-modified previously-exported file that would be overwritten by a
      changed source becomes `<path>.conflict`; the user file is not lost;
    - file-vs-directory path collisions involving user-owned or user-modified
      files abort cleanly with `E204` so neither side is silently lost;
    - unresolved conflicts record the latest upstream SHA-256 separately so a
      subsequent `--force` does not silently overwrite the user's file.
    """
    prev_hashes: dict[str, str] = {}
    prev_extra: set[str] = set()
    prev_conflicts: set[str] = set()
    has_prev_manifest = False
    if prev_design is not None:
        prev_manifest = prev_design / DESIGN_MANIFEST_NAME
        if prev_manifest.is_file():
            try:
                data = json.loads(prev_manifest.read_text(encoding="utf-8"))
                prev_hashes = (data.get("upstream_sha256") or data.get("sha256") or {})
                prev_extra = set(data.get("extra", []) or [])
                prev_conflicts = {
                    c["path"]
                    for c in (data.get("conflicts", []) or [])
                    if isinstance(c, dict) and isinstance(c.get("path"), str)
                }
                has_prev_manifest = True
            except (OSError, json.JSONDecodeError):
                prev_hashes = {}
                prev_extra = set()
                prev_conflicts = set()

    new_rels = _scan_design(new_design)
    new_set = set(new_rels)
    # Snapshot the incoming upstream hashes before any conflict keeps user bytes.
    upstream_hashes: dict[str, str] = {
        rel: _sha256(new_design / rel) for rel in new_rels
    }
    extras: list[str] = []
    conflicts: list[dict] = []
    if prev_design is not None and prev_design.is_dir():
        for prev_file in sorted(prev_design.rglob("*")):
            if not prev_file.is_file():
                continue
            rel = prev_file.relative_to(prev_design).as_posix()
            if rel in DESIGN_SKIP or rel.endswith(".conflict"):
                continue
            prev_hash = prev_hashes.get(rel)
            cur_hash = _sha256(prev_file)
            incoming = new_design / rel
            if rel not in new_set:
                user_owned = prev_hash is None or rel in prev_extra
                if user_owned or cur_hash != prev_hash:
                    # File-vs-directory collision: do not silently drop user
                    # bytes or overwrite an upstream file/directory layout.
                    if incoming.is_dir() or _has_file_ancestor(new_design, rel):
                        raise CodegenError(
                            "E204",
                            f"design path type conflict for {rel!r}: local file collides "
                            "with an incoming directory or file ancestor; resolve manually "
                            "before re-exporting",
                        )
                    # user-added, or user-modified asset removed upstream:
                    # never drop the user's bytes; keep + report.
                    if not incoming.exists():
                        incoming.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(prev_file, incoming)
                    extras.append(rel)
                    if not user_owned:
                        conflicts.append(
                            {"path": rel, "conflict": None, "reason": "removed-upstream"}
                        )
                # unmodified previously-exported source removed upstream -> drop
                continue
            incoming_hash = upstream_hashes.get(rel)
            locally_added = has_prev_manifest and prev_hash is None
            user_modified = (
                locally_added
                or (prev_hash is not None and cur_hash != prev_hash)
                or (rel in prev_conflicts and incoming_hash is not None and cur_hash != incoming_hash)
                or (has_prev_manifest and rel in prev_extra)
            )
            if user_modified and incoming_hash is not None and incoming_hash != cur_hash:
                conflict_path = new_design / (rel + ".conflict")
                conflict_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(incoming, conflict_path)  # incoming source
                shutil.copy2(prev_file, incoming)  # keep user file intact
                entry: dict[str, object] = {"path": rel, "conflict": rel + ".conflict"}
                if locally_added:
                    entry["reason"] = "add-add"
                conflicts.append(entry)
    return sorted(set(extras)), conflicts, upstream_hashes


def _write_asset_manifest(
    design_dir: Path,
    *,
    extras: list[str],
    conflicts: list[dict],
    upstream_hashes: dict[str, str] | None = None,
    deferred_screen_errors: dict[str, str] | None = None,
) -> Path:
    entries = [
        {"path": rel, "sha256": _sha256(design_dir / rel), "size": (design_dir / rel).stat().st_size}
        for rel in _scan_design(design_dir)
    ]
    sha256_map = {e["path"]: e["sha256"] for e in entries}
    upstream_map = dict(upstream_hashes) if upstream_hashes is not None else dict(sha256_map)
    manifest: dict[str, object] = {
        "schema": "asset-manifest/1",
        "assets": entries,
        "sha256": sha256_map,
        "upstream_sha256": upstream_map,
        "asset_count": len(entries),
        "extra": sorted(set(extras)),
        "conflicts": conflicts,
    }
    if deferred_screen_errors:
        manifest[DEFERRED_SCREEN_ERRORS_FIELD] = dict(deferred_screen_errors)
    manifest_path = design_dir / DESIGN_MANIFEST_NAME
    manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    # `.conflict` files are artifacts, not assets
    report = {
        "schema": "design-upgrade-report/1",
        "extra": sorted(set(extras)),
        "conflicts": conflicts,
    }
    (design_dir / DESIGN_REPORT_NAME).write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return manifest_path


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


REQUIRED_LVGL_TEXT_DEFAULTS = (
    "CONFIG_LV_TXT_ENC_UTF8=y",
)

REQUIRED_LVGL_FONT_DEFAULTS = (
    "CONFIG_LV_FONT_MONTSERRAT_10=y",
    "CONFIG_LV_FONT_MONTSERRAT_12=y",
    "CONFIG_LV_FONT_MONTSERRAT_14=y",
    "CONFIG_LV_FONT_MONTSERRAT_16=y",
    "CONFIG_LV_FONT_MONTSERRAT_18=y",
    "CONFIG_LV_FONT_MONTSERRAT_20=y",
    "CONFIG_LV_FONT_MONTSERRAT_22=y",
    "CONFIG_LV_FONT_MONTSERRAT_24=y",
    "CONFIG_LV_FONT_MONTSERRAT_28=y",
    "CONFIG_LV_FONT_MONTSERRAT_32=y",
    "CONFIG_LV_FONT_MONTSERRAT_36=y",
    "CONFIG_LV_FONT_DEFAULT_MONTSERRAT_14=y",
)


def _ensure_lvgl_montserrat_fonts(sdkconfig_defaults_path: Path) -> None:
    """Ensure UTF-8 text encoding and Montserrat 10..36 (default 14) match UI Studio WASM."""
    existing = sdkconfig_defaults_path.read_text(encoding="utf-8") if sdkconfig_defaults_path.is_file() else ""
    existing_lines = {line.strip() for line in existing.splitlines()}
    required = (*REQUIRED_LVGL_TEXT_DEFAULTS, *REQUIRED_LVGL_FONT_DEFAULTS)
    missing = [line for line in required if line not in existing_lines]
    if not missing:
        return
    prefix = existing if (not existing or existing.endswith("\n")) else existing + "\n"
    addition = (
        "\n# Ensure LVGL UTF-8 text encoding and Montserrat fonts match UI Studio WASM "
        "(avoid ASCII/UNSCII_8 tofu boxes)\n"
        + "\n".join(missing)
        + "\n"
    )
    sdkconfig_defaults_path.write_text(prefix + addition, encoding="utf-8")


BOARD_PROFILES = {
    "esp32_p4x_function_ev": {
        "target": "esp32p4",
        "width": 1024,
        "height": 600,
        "sdkconfig": "tools/jsonui_codegen/templates/device_idf/sdkconfig",
        "defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults",
        "target_defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults.esp32p4",
        "experimental": False,
    },
    "esp32_s31_korvo1": {
        "target": "esp32s31",
        "width": 800,
        "height": 480,
        "sdkconfig": None,
        "defaults": "tools/jsonui_codegen/templates/device_idf/sdkconfig.defaults",
        "target_defaults": "examples/system/super/sdkconfig.defaults.esp32s31",
        "experimental": False,
    },
    "esp32_s31_korvo_1": {
        "target": "esp32s31",
        "width": 800,
        "height": 480,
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


def _normalize_parser_key(object_key: str) -> str:
    """Mirror C++ parser_json.cpp key_equals_normalized()."""
    out: list[str] = []
    for ch in object_key:
        if "A" <= ch <= "Z":
            if out:
                out.append("_")
            out.append(ch.lower())
        else:
            out.append(ch)
    return "".join(out)


def _matches_parser_key(object_key: str, query: str) -> bool:
    if object_key == query:
        return True
    if "_" in query:
        parts = query.split("_")
        camel = parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])
        if object_key == camel:
            return True
    return _normalize_parser_key(object_key) == query


def _iter_matching_values(obj: dict, query: str) -> list[object]:
    return [
        val for key, val in obj.items()
        if isinstance(key, str) and _matches_parser_key(key, query)
    ]


def _find_parser_value(obj: dict, query: str, default: object = None) -> object:
    if query in obj:
        return obj[query]
    matches = _iter_matching_values(obj, query)
    return matches[0] if matches else default


def _iter_document_asset_entries(document: object) -> list[object]:
    """Return asset entries declared at root level and inside variants[].assets."""
    if not isinstance(document, dict):
        return []
    entries: list[object] = []
    for root_assets in _iter_matching_values(document, "assets"):
        if isinstance(root_assets, list):
            entries.extend(root_assets)
    for variants in _iter_matching_values(document, "variants"):
        if isinstance(variants, list):
            for variant in variants:
                if not isinstance(variant, dict):
                    continue
                for variant_assets in _iter_matching_values(variant, "assets"):
                    if isinstance(variant_assets, list):
                        entries.extend(variant_assets)
    return entries


def _collect_image_set_assets(
    doc: Path, *, fallback_doc_dir: Path | None = None
) -> list[tuple[Path, dict, Path | None]]:
    """Yield (base_dir, image_set, asset_file) for inline and file-referenced
    imageSets; asset_file is None for inline entries."""
    document = json.loads(doc.read_text(encoding="utf-8"))
    doc_dir = doc.resolve().parent
    found: list[tuple[Path, dict, Path | None]] = []
    for entry in _iter_document_asset_entries(document):
        if isinstance(entry, str):
            rel = entry.replace("\\", "/")
            asset_path = (doc_dir / rel).resolve()
            if not asset_path.is_file() and fallback_doc_dir is not None:
                asset_path = (fallback_doc_dir / rel).resolve()
            if not asset_path.is_file():
                continue
            try:
                loaded = json.loads(asset_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                continue
            if isinstance(loaded, dict) and _find_parser_value(loaded, "type") == "imageSet":
                found.append((asset_path.parent, loaded, asset_path))
        elif isinstance(entry, dict) and _find_parser_value(entry, "type") == "imageSet":
            found.append((doc_dir, entry, None))
    return found


# Recursive source-asset directories preserved into `design/` and `idf/littlefs/`.
ASSET_DIRECTORIES = (
    "constants",
    "styles",
    "templates",
    "screens",
    "flows",
    "images",
    "fonts",
)

# Locked font baselines (02 §3.3). If a resolved font has one of these names,
# its SHA-256 must match, else fail-fast.
LOCKED_FONT_BASELINES = {
    "Telex-Regular.ttf": "4a5868766918974d0c56d53f4c8e70eac271dc47fd47584033d2305469a1635d",
    "NotoSansSC-Regular.subset.ttf": "0f8774d017db6788a6375d8ad08eb639df6e074f330e740f77fc33acbd01992e",
}


def _system_fonts_dir(repo: Path) -> Path:
    return repo / "system" / "brookesia_system_super" / "resource" / "fonts"


def _resolve_font_file(src: str, search_dirs: list[Path], *, font: str) -> Path:
    """Resolve a font `src` to a real file. Fail-fast with path hints.

    `src` must be a relative path without `..`; it is resolved inside the
    ordered search dirs (doc.parent -> system fonts -> explicit user path).
    Symlinks escaping a search dir are rejected (source containment).
    """
    # Reject Windows-style absolute sources before POSIX normalization:
    # PurePosixPath treats "C:/..." as relative and "//server/share" as just
    # one leading slash, so they could otherwise escape the search dirs on a
    # Windows host. Both drive-letter (C:\...) and UNC (\\server\share\...)
    # forms must be rejected explicitly.
    if re.match(r"^[A-Za-z]:", src) or src.startswith(("\\\\", "//")):
        raise CodegenError(
            "E210",
            f"font {font!r} source {src!r} is a Windows absolute path "
            "(drive-letter or UNC); only relative paths inside a font search "
            "directory are accepted",
        )
    posix = src.replace("\\", "/")
    candidate = PurePosixPath(posix)
    if "\x00" in posix or candidate.is_absolute() or ".." in candidate.parts:
        raise CodegenError(
            "E210",
            f"font {font!r} source {src!r} must be a relative path without '..' "
            "inside a font search directory (absolute paths and traversal are rejected)",
        )
    tried: list[str] = []
    for directory in search_dirs:
        resolved_dir = directory.resolve()
        for variant in (posix, candidate.name):
            probe = (directory / variant)
            tried.append(str(probe))
            if not probe.is_file():
                continue
            resolved = probe.resolve()
            try:
                resolved.relative_to(resolved_dir)
            except ValueError:
                raise CodegenError(
                    "E210",
                    f"font {font!r} source {src!r} escapes font search directory "
                    f"{directory} via symlink: {resolved}",
                ) from None
            return resolved
    raise CodegenError(
        "E210",
        f"font {font!r} source {src!r} not found; searched:\n  " + "\n  ".join(tried)
        + "\n(font resolution order: doc.parent -> "
        "system/brookesia_system_super/resource/fonts/ -> explicit user path)",
    )


def _font_set_paths(
    doc_dir: Path, repo: Path, font_set: Path | None
) -> tuple[Path | None, list[Path]]:
    """Locate fontSet.json and build the ordered font search dirs."""
    font_set_path: Path | None = None
    if font_set is not None:
        font_set_path = Path(font_set)
    elif (doc_dir / "fontSet.json").is_file():
        font_set_path = doc_dir / "fontSet.json"
    search_dirs = [doc_dir, repo / "system" / "brookesia_system_super" / "resource" / "fonts"]
    if font_set_path is not None:
        search_dirs.insert(0, font_set_path.parent)
        if font_set_path.parent not in search_dirs:
            search_dirs.append(font_set_path.parent)
    # explicit user path last
    if font_set is not None and Path(font_set).parent not in search_dirs:
        search_dirs.append(Path(font_set).parent)
    return font_set_path, search_dirs


def _validate_and_copy_fonts(
    font_set_path: Path | None, search_dirs: list[Path], design_dir: Path, littlefs_dir: Path | None
) -> list[dict]:
    """Validate kind=file fonts resolve; copy fontSet + TTF into outputs.

    Returns asset entries for `asset-manifest.json`. Fail-fast on missing font.
    """
    copied: list[dict] = []
    if font_set_path is None or not font_set_path.is_file():
        return copied
    try:
        payload = json.loads(font_set_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CodegenError("E210", f"invalid fontSet.json at {font_set_path}: {exc}") from exc
    fonts = payload.get("fonts", []) if isinstance(payload, dict) else []
    # copy fontSet.json itself
    _copy(font_set_path, design_dir / "fontSet.json")
    if littlefs_dir is not None:
        _copy(font_set_path, littlefs_dir / "fontSet.json")
    for font in fonts:
        if not isinstance(font, dict):
            continue
        if font.get("kind", "file") != "file":
            continue  # imageFont etc. handled elsewhere
        src = font.get("src")
        if not isinstance(src, str) or not src:
            raise CodegenError("E210", f"file font {font.get('id')!r} missing 'src'")
        resolved = _resolve_font_file(src, search_dirs, font=str(font.get("id", "?")))
        locked = LOCKED_FONT_BASELINES.get(resolved.name)
        if locked is not None:
            actual = _sha256(resolved)
            if actual != locked:
                raise CodegenError(
                    "E210",
                    f"font {resolved.name!r} hash mismatch; locked baseline {locked}, got {actual} "
                    f"(path {resolved})",
                )
        # copy preserving fontSet-relative name AND flat basename;
        # destination must stay inside the output tree (symlink-safe)
        posix = src.replace("\\", "/")
        for dest_root in (design_dir, littlefs_dir):
            if dest_root is None:
                continue
            resolved_root = dest_root.resolve()
            for dest_name in {posix, resolved.name}:
                dest = dest_root / dest_name
                resolved_dest = dest.resolve()
                try:
                    resolved_dest.relative_to(resolved_root)
                except ValueError:
                    raise CodegenError(
                        "E210",
                        f"font {font.get('id')!r} destination escapes output tree: {dest}",
                    ) from None
                if resolved_dest == resolved.resolve():
                    continue
                _copy(resolved, dest)
        for dest_root in (design_dir, littlefs_dir):
            if dest_root is None:
                continue
            for dest_name in {posix, resolved.name}:
                p = dest_root / dest_name
                if p.is_file():
                    copied.append({
                        "path": p.name,
                        "sha256": _sha256(p),
                        "size": p.stat().st_size,
                        "_dest_root": str(dest_root),
                        "_dest_rel": p.name,
                    })
    return copied


_DESIGN_TOOL_METADATA = {
    "root.json",
    "interactions.json",
    "recording.json",
    "studio.meta.json",
    DESIGN_MANIFEST_NAME,
    DESIGN_REPORT_NAME,
}


def _ensure_within_roots(
    path: Path, roots: list[Path] | None, label: str, *, kind: str = "asset"
) -> None:
    if roots is None:
        return
    resolved = path.resolve()
    if not any(resolved.is_relative_to(root.resolve()) for root in roots):
        raise CodegenError(
            "E304",
            f"{kind} escapes allowed runtime root: {label!r} ({resolved})",
        )


def _design_relpath(
    source: Path,
    doc_dir: Path,
    *,
    confinement_roots: list[Path] | None = None,
    label: str | None = None,
    kind: str = "asset",
) -> Path:
    """Return a deterministic relative path inside ``design/`` for ``source``.

    Files inside ``doc_dir`` keep their relative layout. In direct export mode
    (``confinement_roots is None``), shared files outside ``doc_dir`` are
    mapped deterministically under ``_external/up<N>/...`` so the exported
    ``design/`` tree stays self-contained and re-exportable. In confined mode
    (ZIP import), files outside ``confinement_roots`` fail-fast with ``E304``.
    """
    resolved = source.resolve()
    resolved_doc_dir = doc_dir.resolve()
    _ensure_within_roots(resolved, confinement_roots, label or str(source), kind=kind)
    try:
        return resolved.relative_to(resolved_doc_dir)
    except ValueError:
        pass
    try:
        rel_str = os.path.relpath(resolved, resolved_doc_dir).replace("\\", "/")
    except ValueError:
        digest = hashlib.sha256(str(resolved).encode("utf-8")).hexdigest()[:12]
        return Path("_external") / "abs" / digest / resolved.name
    parts = PurePosixPath(rel_str).parts
    up_count = 0
    while up_count < len(parts) and parts[up_count] == "..":
        up_count += 1
    tail = [part for part in parts[up_count:] if part not in ("", ".")]
    if not tail:
        tail = [resolved.name]
    return Path("_external") / f"up{up_count}" / Path(*tail)


def _is_doc_sidecar_also_screen_sidecar(path: Path, screen_id: str) -> bool:
    """Return True if ``annotations.py`` also applies ``<doc>.aot.json`` to ``screen_id``."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    return doc_sidecar_applies_as_screen_override(data, screen_id)


def _merge_sidecar_dict(target: dict, source: dict) -> None:
    for key, value in source.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            _merge_sidecar_dict(target[key], value)
        else:
            target[key] = copy.deepcopy(value)


def _stage_document_sidecar(
    doc: Path,
    doc_dir: Path,
    design_dir: Path,
) -> dict[str, str]:
    """Stage document-level sidecar into ``design/root.aot.json``.

    When ``<doc>.aot.json`` has logical filename ``root.aot.json`` (e.g.
    ``root.json`` or ``root.screen``), copy it verbatim and return any
    deferred screen diagnostics carried in the source ``asset-manifest.json``
    so ``annotations.py`` preserves its exact classification and single-file
    override rules.

    Otherwise (e.g. ``dashboard.json`` renamed to ``design/root.json``),
    normalize ``<doc>.aot.json`` into document-wrapper form so its flat keys
    never leak onto a screen named ``root`` across environments or local
    ``--force`` edits, and merge any valid sibling ``root.aot.json`` into
    ``screens["root"]`` (respecting ``doc_sidecar_applies_as_screen_override``
    when both filenames link to the same physical file). If an independent
    sibling ``root.aot.json`` is malformed, return a deferred diagnostic map
    to be stored in ``design/asset-manifest.json`` rather than mutating
    ``design/root.aot.json`` or introducing a new reserved asset filename.
    """
    doc_sidecar = doc.with_suffix(".aot.json")
    root_sidecar = doc_dir / "root.aot.json"
    if doc_sidecar.name == "root.aot.json":
        if doc_sidecar.is_file():
            _copy(doc_sidecar, design_dir / "root.aot.json")
        return load_deferred_screen_errors(doc_dir)

    has_doc_sidecar = doc_sidecar.is_file()
    has_root_sidecar = root_sidecar.is_file()
    if not has_doc_sidecar and not has_root_sidecar:
        return {}

    doc_data: dict | None = None
    if has_doc_sidecar:
        try:
            loaded_doc = json.loads(doc_sidecar.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
            raise CodegenError("E102", f"failed to read AOT annotations {doc_sidecar}: {error}") from error
        if not isinstance(loaded_doc, dict):
            raise CodegenError("E102", f"AOT annotations must be an object: {doc_sidecar}")
        doc_data = loaded_doc

    root_override: dict | None = None
    deferred_errors: dict[str, str] = {}
    if has_root_sidecar:
        if doc_data is not None and root_sidecar.resolve() == doc_sidecar.resolve():
            if doc_sidecar_applies_as_screen_override(doc_data, "root"):
                root_override = doc_data
        else:
            try:
                loaded_root = json.loads(root_sidecar.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
                deferred_errors["root"] = f"failed to read AOT annotations {root_sidecar.name}: {error}"
            else:
                if not isinstance(loaded_root, dict):
                    deferred_errors["root"] = f"AOT annotations must be an object: {root_sidecar.name}"
                else:
                    root_override = loaded_root

    if doc_data is None:
        if root_override is not None:
            (design_dir / "root.aot.json").write_text(
                json.dumps({"screens": {"root": root_override}}, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
        return deferred_errors

    is_wrapper, extracted_screens = extract_doc_sidecar_screens(doc_data)
    if is_wrapper and root_override is None:
        _copy(doc_sidecar, design_dir / "root.aot.json")
        return deferred_errors

    merged: dict = {}
    for top_key in ("preload", "i18n", "aot"):
        if top_key in doc_data and isinstance(doc_data[top_key], dict):
            merged[top_key] = copy.deepcopy(doc_data[top_key])
    screens = {
        str(key): copy.deepcopy(value)
        for key, value in extracted_screens.items()
    }
    if root_override is not None:
        root_entry = screens.setdefault("root", {})
        if not isinstance(root_entry, dict):
            root_entry = {}
            screens["root"] = root_entry
        _merge_sidecar_dict(root_entry, root_override)
    merged["screens"] = screens
    (design_dir / "root.aot.json").write_text(
        json.dumps(merged, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return deferred_errors


class _DesignStager:
    """Track source-file identity for staged ``design/`` files to prevent collisions."""

    def __init__(
        self,
        doc_dir: Path,
        design_root: Path,
        *,
        confinement_roots: list[Path] | None = None,
        fallback_doc_dir: Path | None = None,
    ) -> None:
        self.doc_dir = doc_dir.resolve()
        self.fallback_doc_dir = fallback_doc_dir.resolve() if fallback_doc_dir is not None else None
        self.design_root = design_root.resolve()
        self.confinement_roots = confinement_roots
        self.staged_sources: dict[Path, Path] = {}
        self.staged_dirs: dict[Path, tuple[Path, Path]] = {}
        self.source_to_rel: dict[Path, Path] = {}

    def _register_staged(self, relative: Path, resolved: Path) -> None:
        self.staged_sources[relative] = resolved
        self.source_to_rel.setdefault(resolved, relative)
        for anc in relative.parents:
            if anc == Path("."):
                break
            self.staged_dirs.setdefault(anc, (relative, resolved))

    def record_local(self, source: Path, relative: Path) -> None:
        self._register_staged(relative, source.resolve())

    def _bump_external_relpath(self, base_rel: Path, index: int) -> Path:
        parts = list(base_rel.parts)
        if len(parts) >= 2 and parts[0] == "_external":
            parts[1] = f"{parts[1]}__{index}"
            return Path(*parts)
        return Path("_external") / f"alt__{index}" / base_rel

    def _conflicts_with_local(self, relative: Path, resolved_source: Path) -> bool:
        roots = [self.doc_dir]
        if self.fallback_doc_dir is not None and self.fallback_doc_dir != self.doc_dir:
            roots.append(self.fallback_doc_dir)
        ancestors = [anc for anc in reversed(relative.parents) if anc != Path(".")]
        for root in roots:
            for anc in ancestors:
                anc_path = root / anc
                try:
                    if anc_path.exists() and not anc_path.is_dir():
                        return True
                except OSError:
                    return True
            local_candidate = root / relative
            try:
                if local_candidate.is_dir():
                    return True
                if local_candidate.exists() and local_candidate.resolve() != resolved_source:
                    return True
            except OSError:
                return True
        return False

    def _staged_conflict_reason(self, relative: Path, resolved_source: Path) -> str | None:
        existing = self.staged_sources.get(relative)
        if existing is not None:
            if existing != resolved_source:
                return f"{existing} vs {resolved_source}"
            return None

        child_entry = self.staged_dirs.get(relative)
        if child_entry is not None:
            child_rel, child_src = child_entry
            return (
                f"{child_rel.as_posix()!r} ({child_src}) conflicts with "
                f"{relative.as_posix()!r} ({resolved_source})"
            )

        for anc in reversed(relative.parents):
            if anc == Path("."):
                continue
            anc_src = self.staged_sources.get(anc)
            if anc_src is not None:
                return (
                    f"{anc.as_posix()!r} ({anc_src}) conflicts with "
                    f"{relative.as_posix()!r} ({resolved_source})"
                )
            if anc in self.staged_dirs:
                continue
            anc_path = self.design_root / anc
            try:
                if anc_path.exists() and not anc_path.is_dir():
                    return f"ancestor {anc.as_posix()!r} is an existing file"
            except OSError:
                return f"ancestor {anc.as_posix()!r} is inaccessible"

        dest_path = self.design_root / relative
        try:
            if dest_path.is_dir():
                return f"destination {relative.as_posix()!r} is an existing directory"
        except OSError:
            return f"destination {relative.as_posix()!r} is inaccessible"
        return None

    def stage(
        self,
        source: Path,
        base_doc_dir: Path,
        *,
        label: str,
        kind: str = "asset",
        preferred_rel: Path | None = None,
    ) -> tuple[Path, Path, bool]:
        """Stage ``source`` into ``design_root`` without overwriting a distinct file.

        Returns ``(dest_path, relative_path, copied_now)``.
        """
        resolved = source.resolve()
        _ensure_within_roots(resolved, self.confinement_roots, label, kind=kind)
        if preferred_rel is None and resolved in self.source_to_rel:
            rel = self.source_to_rel[resolved]
            return self.design_root / rel, rel, False

        is_local = _path_inside(resolved, base_doc_dir)
        base_rel = (
            preferred_rel
            if preferred_rel is not None
            else _design_relpath(
                resolved,
                base_doc_dir,
                confinement_roots=self.confinement_roots,
                label=label,
                kind=kind,
            )
        )
        rel = base_rel
        if is_local and preferred_rel is None:
            conflict = self._staged_conflict_reason(rel, resolved)
            if conflict is not None:
                raise CodegenError(
                    "E304",
                    f"design asset staging collision at {rel.as_posix()!r}: {conflict}",
                )
        else:
            bump = 1
            while True:
                if (
                    self._staged_conflict_reason(rel, resolved) is None
                    and not self._conflicts_with_local(rel, resolved)
                ):
                    break
                rel = self._bump_external_relpath(base_rel, bump)
                bump += 1

        dest = self.design_root / rel
        if not dest.resolve().is_relative_to(self.design_root):
            raise CodegenError("E304", f"asset destination escapes design directory: {label!r}")
        copied_now = not (dest.is_file() and filecmp.cmp(resolved, dest, shallow=False))
        if copied_now:
            _copy(resolved, dest)
        self._register_staged(rel, resolved)
        self.source_to_rel[resolved] = rel
        return dest, rel, copied_now


def _iter_document_asset_lists(document: object) -> list[list]:
    """Return mutable asset lists from root ``assets`` and ``variants[].assets``."""
    if not isinstance(document, dict):
        return []
    lists: list[list] = []
    for root_assets in _iter_matching_values(document, "assets"):
        if isinstance(root_assets, list):
            lists.append(root_assets)
    for variants in _iter_matching_values(document, "variants"):
        if isinstance(variants, list):
            for variant in variants:
                if not isinstance(variant, dict):
                    continue
                for variant_assets in _iter_matching_values(variant, "assets"):
                    if isinstance(variant_assets, list):
                        lists.append(variant_assets)
    return lists


def _stage_font_set_files(
    payload: dict,
    base_dir: Path,
    doc_dir: Path,
    design_root: Path,
    manifest_dest: Path | None,
    *,
    confinement_roots: list[Path] | None = None,
    stager: _DesignStager | None = None,
) -> bool:
    """Copy external font/glyph files referenced by a fontSet into ``design/``.

    Returns True if any ``src`` entry in ``payload`` was rewritten.
    """
    rewritten = False
    active_stager = stager or _DesignStager(
        doc_dir, design_root, confinement_roots=confinement_roots
    )

    def handle_src(owner: dict, key: str, value: str) -> None:
        nonlocal rewritten
        if not value or value.startswith(("http://", "https://", "$")):
            return
        candidate = (base_dir / value.replace("\\", "/")).resolve()
        _ensure_within_roots(candidate, confinement_roots, value, kind="font asset")
        if not candidate.is_file():
            return
        dest, _, _ = active_stager.stage(
            candidate, doc_dir, label=value, kind="font asset"
        )
        target_parent = manifest_dest.parent if manifest_dest is not None else design_root
        resolved_from_dest = (target_parent / value.replace("\\", "/")).resolve()
        stays_inside = resolved_from_dest.is_relative_to(design_root)
        if Path(value).is_absolute() or not stays_inside or resolved_from_dest != dest.resolve():
            owner[key] = os.path.relpath(dest.resolve(), target_parent.resolve()).replace("\\", "/")
            rewritten = True

    for font_list in _iter_matching_values(payload, "fonts"):
        if not isinstance(font_list, list):
            continue
        for font in font_list:
            if not isinstance(font, dict):
                continue
            for key, value in list(font.items()):
                if isinstance(key, str) and _matches_parser_key(key, "src") and isinstance(value, str):
                    handle_src(font, key, value)
            for glyphs in _iter_matching_values(font, "glyphs"):
                if not isinstance(glyphs, list):
                    continue
                for glyph in glyphs:
                    if not isinstance(glyph, dict):
                        continue
                    for key, value in list(glyph.items()):
                        if (
                            isinstance(key, str)
                            and _matches_parser_key(key, "src")
                            and isinstance(value, str)
                        ):
                            handle_src(glyph, key, value)
    return rewritten


def _populate_design_tree(
    doc: Path,
    design_dir: Path,
    *,
    confinement_roots: list[Path] | None = None,
    fallback_doc_dir: Path | None = None,
    stager: _DesignStager | None = None,
) -> dict[str, str]:
    """Recursively copy source assets next to root.json into `design/`."""
    doc_dir = doc.resolve().parent
    design_root = design_dir.resolve()
    active_stager = stager or _DesignStager(
        doc_dir, design_root, confinement_roots=confinement_roots
    )
    _copy(doc, design_dir / "root.json")
    active_stager.record_local(doc, Path("root.json"))

    # Map document-level sidecar (<doc>.aot.json -> design/root.aot.json) while
    # preserving sibling per-screen <screen_id>.aot.json overrides across all
    # environments, variants, dynamic screen IDs, and --force local edits.
    doc_sidecar = doc.with_suffix(".aot.json")
    doc_sidecar_is_root = doc_sidecar.name == "root.aot.json"
    deferred_screen_errors = _stage_document_sidecar(doc, doc_dir, design_dir)
    staged_root_sidecar = design_dir / "root.aot.json"
    if staged_root_sidecar.is_file():
        active_stager.record_local(
            doc_sidecar if (doc_sidecar_is_root and doc_sidecar.is_file()) else staged_root_sidecar,
            Path("root.aot.json"),
        )

    # theme.json + sibling *.aot.json sidecars
    doc_sidecar_resolved = doc_sidecar.resolve() if doc_sidecar.is_file() else None
    for sibling in sorted(doc_dir.iterdir()):
        if not sibling.is_file():
            continue
        name = sibling.name
        if name in _DESIGN_TOOL_METADATA:
            continue
        if name == "theme.json":
            _copy(sibling, design_dir / name)
            active_stager.record_local(sibling, Path(name))
            continue
        if name.endswith(".aot.json"):
            if not doc_sidecar_is_root and name == "root.aot.json":
                # Handled by _stage_document_sidecar() (merged or deferred error).
                continue
            if name == doc_sidecar.name:
                if not doc_sidecar_is_root and _is_doc_sidecar_also_screen_sidecar(
                    doc_sidecar, doc.stem
                ):
                    _copy(sibling, design_dir / name)
                    active_stager.record_local(sibling, Path(name))
                continue
            if (
                doc_sidecar_resolved is not None
                and sibling.resolve() == doc_sidecar_resolved
                and not _is_doc_sidecar_also_screen_sidecar(
                    doc_sidecar, name[: -len(".aot.json")]
                )
            ):
                continue
            _copy(sibling, design_dir / name)
            active_stager.record_local(sibling, Path(name))

    # recursive asset directories
    for dirname in ASSET_DIRECTORIES:
        source_dir = doc_dir / dirname
        if source_dir.is_dir():
            shutil.copytree(source_dir, design_dir / dirname, dirs_exist_ok=True)
            for local_file in sorted(source_dir.rglob("*")):
                if local_file.is_file():
                    active_stager.record_local(local_file, local_file.relative_to(doc_dir))

    # Copy any additional runtime files referenced by root.json (assets[] or
    # variants[].assets[]), including shared project resources outside doc_dir
    # during direct export (confined mode rejects escapes with E304).
    try:
        document = json.loads(doc.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        document = None
    if not isinstance(document, dict):
        return deferred_screen_errors

    def resolve_source(ref: str) -> tuple[Path, Path]:
        normalized = ref.replace("\\", "/")
        candidate = (doc_dir / normalized).resolve()
        if not candidate.is_file() and fallback_doc_dir is not None:
            fallback = (fallback_doc_dir / normalized).resolve()
            if fallback.is_file():
                return fallback, fallback_doc_dir.resolve()
        return candidate, doc_dir

    def stage_referenced_file(ref: str) -> tuple[Path, Path, Path] | None:
        if not ref or ref.startswith(("http://", "https://", "$")):
            return None
        source, ref_doc_dir = resolve_source(ref)
        _ensure_within_roots(source, confinement_roots, ref)
        if not source.is_file():
            return None
        probe_rel = _design_relpath(
            source, ref_doc_dir, confinement_roots=confinement_roots, label=ref
        )
        if probe_rel.as_posix() in _DESIGN_TOOL_METADATA:
            return None
        dest, relative, _ = active_stager.stage(
            source, ref_doc_dir, label=ref, kind="asset"
        )
        # Preserve sibling *.aot.json sidecar and nested fontSet files for any
        # JSON asset regardless of file extension (matching the C++ parser).
        try:
            nested = json.loads(source.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            nested = None
        if isinstance(nested, dict):
            sidecar = source.with_suffix(".aot.json")
            if sidecar.is_file() and sidecar.parent.resolve() != doc_dir:
                active_stager.stage(
                    sidecar,
                    ref_doc_dir,
                    label=str(sidecar),
                    kind="asset",
                    preferred_rel=relative.with_suffix(".aot.json"),
                )
            if _find_parser_value(nested, "type") == "fontSet":
                if _stage_font_set_files(
                    nested,
                    source.parent,
                    ref_doc_dir,
                    design_root,
                    dest,
                    confinement_roots=confinement_roots,
                    stager=active_stager,
                ):
                    dest.write_text(
                        json.dumps(nested, indent=2, ensure_ascii=False) + "\n",
                        encoding="utf-8",
                    )
        return source, relative, ref_doc_dir

    doc_rewritten = False
    for asset_list in _iter_document_asset_lists(document):
        for index, entry in enumerate(asset_list):
            if isinstance(entry, str):
                staged = stage_referenced_file(entry)
                if staged is None:
                    continue
                source, relative, ref_doc_dir = staged
                if (
                    Path(entry).is_absolute()
                    or not _path_inside(source, ref_doc_dir)
                    or PurePosixPath(entry.replace("\\", "/")) != PurePosixPath(relative.as_posix())
                ):
                    asset_list[index] = relative.as_posix()
                    doc_rewritten = True
            elif isinstance(entry, dict):
                entry_type = _find_parser_value(entry, "type")
                if entry_type == "imageSet":
                    for image_list in _iter_matching_values(entry, "images"):
                        if not isinstance(image_list, list):
                            continue
                        for image in image_list:
                            if not isinstance(image, dict):
                                continue
                            for key, val in list(image.items()):
                                if (
                                    isinstance(key, str)
                                    and _matches_parser_key(key, "src")
                                    and isinstance(val, str)
                                    and val
                                    and not val.startswith(("http://", "https://", "$"))
                                ):
                                    img_src, ref_doc_dir = resolve_source(val)
                                    _ensure_within_roots(
                                        img_src, confinement_roots, val, kind="image asset"
                                    )
                                    if img_src.is_file() and (
                                        Path(val).is_absolute() or not _path_inside(img_src, ref_doc_dir)
                                    ):
                                        _, img_rel, _ = active_stager.stage(
                                            img_src,
                                            ref_doc_dir,
                                            label=val,
                                            kind="image asset",
                                        )
                                        image[key] = img_rel.as_posix()
                                        doc_rewritten = True
                    continue
                if entry_type == "fontSet":
                    if _stage_font_set_files(
                        entry,
                        doc_dir,
                        doc_dir,
                        design_root,
                        None,
                        confinement_roots=confinement_roots,
                        stager=active_stager,
                    ):
                        doc_rewritten = True
                    continue
                for field_name in ("src", "path", "asset"):
                    matched_key = next(
                        (
                            k for k, v in entry.items()
                            if isinstance(k, str)
                            and _matches_parser_key(k, field_name)
                            and isinstance(v, str)
                        ),
                        None,
                    )
                    if matched_key is None:
                        continue
                    staged = stage_referenced_file(entry[matched_key])
                    if staged is not None:
                        source, relative, ref_doc_dir = staged
                        if (
                            Path(entry[matched_key]).is_absolute()
                            or not _path_inside(source, ref_doc_dir)
                            or PurePosixPath(entry[matched_key].replace("\\", "/"))
                            != PurePosixPath(relative.as_posix())
                        ):
                            entry[matched_key] = relative.as_posix()
                            doc_rewritten = True
                    break

    if doc_rewritten:
        (design_dir / "root.json").write_text(
            json.dumps(document, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
    # explicit `theme.json` next to root (covered above); fontSet handled by caller
    return deferred_screen_errors


def _copy_referenced_images(
    doc: Path,
    design_dir: Path,
    *,
    confinement_roots: list[Path] | None = None,
    fallback_doc_dir: Path | None = None,
    stager: _DesignStager | None = None,
) -> list[str]:
    """Copy imageSet asset files and their referenced files next to
    design/root.json so the exported project stays reproducibly re-exportable.
    Returns copied relative paths."""
    copied: list[str] = []
    doc_dir = doc.resolve().parent
    design_root = design_dir.resolve()
    active_stager = stager or _DesignStager(
        doc_dir, design_root, confinement_roots=confinement_roots
    )

    def copy_to_design(source: Path, label: str, base_doc_dir: Path) -> tuple[Path, Path]:
        destination, relative, copied_now = active_stager.stage(
            source, base_doc_dir, label=label, kind="image asset"
        )
        if copied_now:
            copied.append(relative.as_posix())
        return destination, relative

    for base_dir, image_set, asset_file in _collect_image_set_assets(
        doc, fallback_doc_dir=fallback_doc_dir
    ):
        ref_doc_dir = (
            fallback_doc_dir.resolve()
            if fallback_doc_dir is not None
            and asset_file is not None
            and not _path_inside(asset_file, doc_dir)
            else doc_dir
        )
        manifest_dest: Path | None = None
        if asset_file is not None:
            # The imageSet file itself is a string asset of design/root.json;
            # without it a re-export cannot resolve the reference.
            manifest_dest, _ = copy_to_design(asset_file, str(asset_file), ref_doc_dir)
        rewritten_payload = copy.deepcopy(image_set) if manifest_dest is not None else image_set
        manifest_rewritten = False
        for image_list in _iter_matching_values(rewritten_payload, "images"):
            if not isinstance(image_list, list):
                continue
            for image in image_list:
                if not isinstance(image, dict):
                    continue
                for key, source in list(image.items()):
                    if not (
                        isinstance(key, str)
                        and _matches_parser_key(key, "src")
                        and isinstance(source, str)
                        and source
                    ):
                        continue
                    if source.startswith(("http://", "https://", "$")):
                        continue
                    candidate = (base_dir / source.replace("\\", "/")).resolve()
                    img_doc_dir = ref_doc_dir
                    if not candidate.is_file() and asset_file is None and fallback_doc_dir is not None:
                        fallback_candidate = (fallback_doc_dir / source.replace("\\", "/")).resolve()
                        if fallback_candidate.is_file():
                            candidate = fallback_candidate
                            img_doc_dir = fallback_doc_dir.resolve()
                    _ensure_within_roots(
                        candidate, confinement_roots, source, kind="image asset"
                    )
                    if not candidate.is_file():
                        continue
                    dest, _ = copy_to_design(candidate, source, img_doc_dir)
                    if manifest_dest is not None:
                        resolved_from_manifest = (
                            manifest_dest.parent / source.replace("\\", "/")
                        ).resolve()
                        stays_inside = resolved_from_manifest.is_relative_to(design_root)
                        if (
                            Path(source).is_absolute()
                            or not stays_inside
                            or resolved_from_manifest != dest.resolve()
                        ):
                            image[key] = os.path.relpath(
                                dest.resolve(), manifest_dest.parent.resolve()
                            ).replace("\\", "/")
                            manifest_rewritten = True
        if manifest_dest is not None and manifest_rewritten:
            manifest_dest.write_text(
                json.dumps(rewritten_payload, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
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


_PREVIOUS_OUT_DEFAULT = object()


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
    hooks_template: Path | None = None,
    skip_littlefs_json: bool = False,
    _previous_out: Path | None | object = _PREVIOUS_OUT_DEFAULT,
    _confinement_roots: list[Path] | None = None,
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
    previous_root: Path | None = (
        out if _previous_out is _PREVIOUS_OUT_DEFAULT else _previous_out
    )
    if _previous_out is _PREVIOUS_OUT_DEFAULT:
        if out.exists() and not force:
            raise CodegenError("E200", f"output already exists: {out}; pass --force to replace")
    elif previous_root is not None and previous_root.exists() and not force:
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
        if previous_root is not None and (previous_root / "user").is_dir():
            shutil.copytree(previous_root / "user", out / "user", dirs_exist_ok=True)
        (out / "design").mkdir()
        fallback_doc_dir = logical_doc.parent if logical_doc.parent != doc.parent else None
        design_stager = _DesignStager(
            doc.resolve().parent,
            (out / "design").resolve(),
            confinement_roots=_confinement_roots,
            fallback_doc_dir=fallback_doc_dir,
        )
        deferred_screen_errors = _populate_design_tree(
            doc,
            out / "design",
            confinement_roots=_confinement_roots,
            fallback_doc_dir=fallback_doc_dir,
            stager=design_stager,
        )
        _copy_referenced_images(
            doc,
            out / "design",
            confinement_roots=_confinement_roots,
            fallback_doc_dir=fallback_doc_dir,
            stager=design_stager,
        )
        user = out / "user"
        user.mkdir(exist_ok=True)
        user_report = _write_user_files(
            user,
            hooks_template=hooks_template.resolve() if hooks_template else None,
        )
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
        # Font resolution order: doc.parent -> system fonts -> explicit user path.
        orig_doc_dir = logical_doc.parent
        font_set_path, font_search_dirs = _font_set_paths(orig_doc_dir, repo, font_set)
        search_dirs = [doc.parent, orig_doc_dir, _system_fonts_dir(repo)] + font_search_dirs
        # dedupe preserving order
        deduped: list[Path] = []
        for directory in search_dirs:
            if directory not in deduped:
                deduped.append(directory)
        # `--font-set` handed to codegen: explicit, else discovered sibling.
        effective_font_set = font_set_path
        if effective_font_set is None and (doc.parent / "fontSet.json").is_file():
            effective_font_set = doc.parent / "fontSet.json"

        # Validate fonts resolve (fail-fast with path hints) + copy fontSet + TTF
        # into design/ BEFORE design finalization, codegen, and littlefs mirroring.
        _validate_and_copy_fonts(effective_font_set, deduped, out / "design", None)

        effective_env = (
            env or "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        )
        effective_design_font_set = (
            (out / "design" / "fontSet.json")
            if (out / "design" / "fontSet.json").is_file()
            else effective_font_set
        )
        effective_design_theme = (
            Path(theme)
            if theme
            else ((out / "design" / "theme.json") if (out / "design" / "theme.json").is_file() else None)
        )
        effective_design_image_set = Path(image_set) if image_set else None

        # Finalize design/ (--force preservation + conflicts) BEFORE codegen and
        # idf/littlefs mirroring so AOT C, IR, design/, and littlefs all consume
        # the exact same finalized design tree.
        prev_design = (previous_root / "design") if previous_root is not None else None
        extras, conflicts, upstream_hashes = _finalize_design(prev_design, out / "design")
        _write_asset_manifest(
            out / "design",
            extras=extras,
            conflicts=conflicts,
            upstream_hashes=upstream_hashes,
            deferred_screen_errors=deferred_screen_errors,
        )

        finalized_doc = out / "design" / "root.json"
        command = [
            sys.executable, "-m", "jsonui_codegen", "build",
            "--doc", str(finalized_doc),
            "--out", str(generated),
            "--name", app_id,
            "--env", effective_env,
        ]
        if effective_design_font_set is not None:
            command += ["--font-set", str(effective_design_font_set)]
        if effective_design_theme is not None:
            command += ["--theme", str(effective_design_theme)]
        if effective_design_image_set is not None:
            command += ["--image-set", str(effective_design_image_set)]
        # Map staged design/ resource paths (images/fonts) relative to generated/ir.json
        # so emit --ir always consumes the published finalized design/ rather than upstream,
        # while keeping source provenance deterministic and free of temporary directories.
        command += [
            "--resource-read-root", str(out / "design"),
            "--resource-target-root", "../design",
            "--read-root", str(out / "design"),
            "--source-root", str(logical_doc.parent),
        ]
        if scratch is not None:
            command += ["--read-root", str(scratch), "--source-root", str(final_out)]
        if _confinement_roots is not None:
            allowed_roots = [out / "design", *_confinement_roots]
            if image_set is not None:
                allowed_roots.append(Path(image_set).resolve().parent)
            if font_set is not None:
                allowed_roots.append(Path(font_set).resolve().parent)
            for root_dir in allowed_roots:
                command += ["--confinement-root", str(root_dir)]

        environment = os.environ.copy()
        environment["PYTHONPATH"] = str(repo / "tools" / "jsonui_codegen")
        result = subprocess.run(
            command, env=environment, capture_output=True, text=True, check=False
        )
        if result.stdout:
            sys.stdout.write(result.stdout)
        if result.stderr:
            sys.stderr.write(result.stderr)
        if result.returncode != 0:
            for line in (result.stderr or "").splitlines():
                stripped = line.strip()
                if stripped.startswith("error: E102:"):
                    raise CodegenError("E102", stripped.removeprefix("error: E102:").strip())
            raise CodegenError("E201", f"jsonui_codegen failed with exit code {result.returncode}")
        _write(generated / "ui_handlers.c", HANDLER_SOURCE)

        template = repo / "tools" / "jsonui_codegen" / "templates" / "device_idf"
        idf = out / "idf"
        idf.mkdir()
        _copy(template / "idf_ext.py", idf / "idf_ext.py")
        _copy(template / "partitions_16m.csv", idf / "partitions_16m.csv")
        _copy(repo / profile["defaults"], idf / "sdkconfig.defaults")
        _ensure_lvgl_montserrat_fonts(idf / "sdkconfig.defaults")
        _copy(repo / profile["target_defaults"], idf / f"sdkconfig.defaults.{target}")
        if profile["sdkconfig"] and (repo / profile["sdkconfig"]).is_file():
            _copy(repo / profile["sdkconfig"], idf / "sdkconfig")
        board_ci = template / f"sdkconfig.ci.board.{board}"
        if board_ci.is_file():
            _copy(board_ci, idf / f"sdkconfig.ci.board.{board}")
        shutil.copytree(template / "main" / "modules", idf / "main" / "modules")
        shutil.copytree(template / "main" / "private", idf / "main" / "private")
        (idf / "littlefs").mkdir(parents=True, exist_ok=True)
        littlefs = idf / "littlefs"
        # Full recursive asset copy: constants/styles/templates/screens/flows/
        # images/fontSet + referenced TTF + theme + *.aot.json sidecars.
        # Only top-level root.json and design metadata stay out of littlefs;
        # explicitly referenced nested files such as views/root.json are kept.
        design_root = (out / "design").resolve()
        top_level_skip = DESIGN_SKIP | {"root.json"}

        def _littlefs_ignore(directory: str, names: list[str]) -> set[str]:
            ignored = {n for n in names if n.endswith(".conflict")}
            if skip_littlefs_json:
                ignored.update(n for n in names if n.endswith(".json") and n != "root.aot.json")
            if Path(directory).resolve() == design_root:
                ignored.update(n for n in names if n in top_level_skip)
                if skip_littlefs_json:
                    ignored.update(
                        n for n in names if n in {"screens", "templates", "styles", "flows", "constants"}
                    )
            return ignored

        shutil.copytree(
            out / "design", littlefs, dirs_exist_ok=True,
            ignore=_littlefs_ignore,
        )
        # `root.aot.json` IS an asset for AOT runtime; copy it through.
        if (out / "design" / "root.aot.json").is_file():
            _copy(out / "design" / "root.aot.json", littlefs / "root.aot.json")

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
        # design/ was finalized and mirrored into littlefs earlier in this
        # function; only the provenance manifest is written at the end.
        _write_export_manifest(
            out,
            name=display_name,
            app_id=app_id,
            board=board,
            target=target,
            doc=finalized_doc,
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
