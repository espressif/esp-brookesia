# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

cmake_minimum_required(VERSION 3.20)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

if(POLICY CMP0079)
    cmake_policy(SET CMP0079 NEW)
endif()

project(brookesia_gui_wasm C CXX)

if(NOT EMSCRIPTEN)
    message(FATAL_ERROR "brookesia_gui_wasm must be configured with emcmake / Emscripten")
endif()

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

add_compile_options(-O2)
add_link_options(-O2)

include_directories(BEFORE "${PROJECT_SOURCE_DIR}/shims")

get_filename_component(BROOKESIA_REPO_ROOT "${PROJECT_SOURCE_DIR}/../../.." ABSOLUTE)
set(LVGL_DIR "" CACHE PATH "Path to LVGL v9.5.0 source tree")
if(NOT LVGL_DIR OR NOT EXISTS "${LVGL_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "LVGL source tree not found at '${LVGL_DIR}'. Run 'pnpm run build:wasm' (clones to ~/.cache/brookesia-ui-studio/lvgl) or pass -DLVGL_DIR=/path/to/lvgl.")
endif()
get_filename_component(LVGL_PARENT_DIR "${LVGL_DIR}/.." ABSOLUTE)

if(NOT EXISTS "${BROOKESIA_REPO_ROOT}/CMakeLists.txt")
    message(FATAL_ERROR "esp-brookesia SDK not found at ${BROOKESIA_REPO_ROOT}")
endif()

# Minimal component set: ONLY GUI Interface + LVGL Backend + Display/Storage Services + WASM HAL
set(BROOKESIA_BUILD_LIB_UTILS ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_HAL_INTERFACE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_HAL_WASM ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_MANAGER ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_HELPER ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_STORAGE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_DISPLAY ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_GUI_INTERFACE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_GUI_LVGL ON CACHE BOOL "" FORCE)

# Explicitly disable Super Shell, QuickJS, Apps, Audio, Network, Emulation
set(BROOKESIA_BUILD_SERVICE_SNTP OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_HTTP OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_BLE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_BT OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_BT_SPEAKER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_OTA OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_DEVICE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_AUDIO OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_WIFI OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_PICODET OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SERVICE_VIDEO OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_EMULATION_NES OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_MANAGER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_LUA OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_JS OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_WASM OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_ELF OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_CORE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_INTERFACE_PC_ENABLE_EXAMPLES OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)

set(BROOKESIA_LIB_UTILS_WASM_SINGLE_THREAD_SCHEDULER ON CACHE BOOL "" FORCE)
set(BROOKESIA_SERVICE_MANAGER_WASM_ENABLE_RPC OFF CACHE BOOL "" FORCE)

# Quiet verbose trace logs in interactive canvas kernel
set(BROOKESIA_GUI_INTERFACE_PC_CONFIG_DATA_STORE_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_INTERFACE_PC_CONFIG_PARSER_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_INTERFACE_PC_CONFIG_RUNTIME_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_INTERFACE_PC_CONFIG_VALIDATOR_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_INTERFACE_PC_CONFIG_WIDGET_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_BACKEND_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_EVENT_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_FACTORY_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_LAYOUT_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_PROPS_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)
set(BROOKESIA_GUI_LVGL_PC_CONFIG_STYLE_ENABLE_DEBUG_LOG OFF CACHE BOOL "" FORCE)

if(NOT TARGET PNG::PNG)
    add_library(PNG::PNG INTERFACE IMPORTED)
endif()

if(NOT TARGET Freetype::Freetype)
    add_library(Freetype::Freetype INTERFACE IMPORTED)
    set_property(TARGET Freetype::Freetype PROPERTY INTERFACE_COMPILE_OPTIONS "-sUSE_FREETYPE=1")
    set_property(TARGET Freetype::Freetype PROPERTY INTERFACE_LINK_OPTIONS "-sUSE_FREETYPE=1")
endif()

set(LV_BUILD_CONF_DIR "${PROJECT_SOURCE_DIR}" CACHE PATH "Directory containing lv_conf.h" FORCE)

add_subdirectory(${LVGL_DIR} ${CMAKE_BINARY_DIR}/lvgl)

# Remove FreeRTOS OSAL from LVGL on Emscripten
get_target_property(lvgl_sources lvgl SOURCES)
get_filename_component(
    lvgl_freertos_source
    ${LVGL_DIR}/src/osal/lv_freertos.c
    ABSOLUTE
)
if(lvgl_sources AND lvgl_freertos_source IN_LIST lvgl_sources)
    list(REMOVE_ITEM lvgl_sources ${lvgl_freertos_source})
    set_target_properties(lvgl PROPERTIES SOURCES "${lvgl_sources}")
endif()

target_include_directories(lvgl
    PUBLIC
        ${PROJECT_SOURCE_DIR}
        ${LVGL_PARENT_DIR}
)
target_compile_definitions(lvgl
    PUBLIC
        LV_CONF_INCLUDE_SIMPLE
        BROOKESIA_SIMULATOR_USE_FREETYPE=1
        CONFIG_LV_FONT_MONTSERRAT_10=1
        CONFIG_LV_FONT_MONTSERRAT_12=1
        CONFIG_LV_FONT_MONTSERRAT_14=1
        CONFIG_LV_FONT_MONTSERRAT_16=1
        CONFIG_LV_FONT_MONTSERRAT_18=1
        CONFIG_LV_FONT_MONTSERRAT_20=1
        CONFIG_LV_FONT_MONTSERRAT_22=1
        CONFIG_LV_FONT_MONTSERRAT_24=1
        CONFIG_LV_FONT_MONTSERRAT_28=1
        CONFIG_LV_FONT_MONTSERRAT_32=1
        CONFIG_LV_FONT_MONTSERRAT_36=1
)
target_link_libraries(lvgl PUBLIC Freetype::Freetype)

add_subdirectory(${BROOKESIA_REPO_ROOT}/utils/brookesia_lib_utils ${CMAKE_BINARY_DIR}/esp-brookesia/utils/brookesia_lib_utils)

# Override brookesia_parse_component_version after brookesia_lib_utils loads component_version.cmake
# so Windows CRLF idf_component.yml files and nested dependency version lines parse cleanly.
function(brookesia_parse_component_version component_dir output_prefix)
    set(component_version_file "${component_dir}/idf_component.yml")
    if(NOT EXISTS "${component_version_file}")
        message(FATAL_ERROR "Component version file does not exist: ${component_version_file}")
    endif()
    file(STRINGS "${component_version_file}" top_version_lines REGEX "^version:[ \t]*\"?[0-9]+\\.[0-9]+\\.[0-9]+\"?[ \t\r]*$")
    list(LENGTH top_version_lines top_version_count)
    if(NOT top_version_count EQUAL 1)
        message(FATAL_ERROR "Failed to parse top-level component version from ${component_version_file}")
    endif()
    list(GET top_version_lines 0 top_version_line)
    string(REGEX REPLACE "^version:[ \t]*\"?([0-9]+)\\.([0-9]+)\\.([0-9]+)\"?[ \t\r]*$" "\\1;\\2;\\3" version_parts "${top_version_line}")
    list(GET version_parts 0 ver_major)
    list(GET version_parts 1 ver_minor)
    list(GET version_parts 2 ver_patch)
    set(${output_prefix} "${ver_major}.${ver_minor}.${ver_patch}" PARENT_SCOPE)
    set(${output_prefix}_MAJOR "${ver_major}" PARENT_SCOPE)
    set(${output_prefix}_MINOR "${ver_minor}" PARENT_SCOPE)
    set(${output_prefix}_PATCH "${ver_patch}" PARENT_SCOPE)
endfunction()

add_subdirectory(${BROOKESIA_REPO_ROOT}/hal/brookesia_hal_interface ${CMAKE_BINARY_DIR}/esp-brookesia/hal/brookesia_hal_interface)
add_subdirectory(${BROOKESIA_REPO_ROOT}/hal/brookesia_hal_wasm ${CMAKE_BINARY_DIR}/esp-brookesia/hal/brookesia_hal_wasm)
add_subdirectory(${BROOKESIA_REPO_ROOT}/service/framework/brookesia_service_manager ${CMAKE_BINARY_DIR}/esp-brookesia/service/framework/brookesia_service_manager)
add_subdirectory(${BROOKESIA_REPO_ROOT}/service/framework/brookesia_service_helper ${CMAKE_BINARY_DIR}/esp-brookesia/service/framework/brookesia_service_helper)
add_subdirectory(${BROOKESIA_REPO_ROOT}/service/system/brookesia_service_storage ${CMAKE_BINARY_DIR}/esp-brookesia/service/system/brookesia_service_storage)
# Keep UI Studio framebuffer at 100% true LVGL RGB565 colors (no 90% backlight dimming)
# so rendered pixels match real-device Native C AOT LVGL output.
add_compile_definitions(BROOKESIA_SERVICE_DISPLAY_BACKLIGHT_BRIGHTNESS_DEFAULT=100)
add_subdirectory(${BROOKESIA_REPO_ROOT}/service/media/brookesia_service_display ${CMAKE_BINARY_DIR}/esp-brookesia/service/media/brookesia_service_display)
add_subdirectory(${BROOKESIA_REPO_ROOT}/gui/brookesia_gui_interface ${CMAKE_BINARY_DIR}/esp-brookesia/gui/brookesia_gui_interface)
add_subdirectory(${BROOKESIA_REPO_ROOT}/gui/brookesia_gui_lvgl ${CMAKE_BINARY_DIR}/esp-brookesia/gui/brookesia_gui_lvgl)

set_property(SOURCE "${BROOKESIA_REPO_ROOT}/gui/brookesia_gui_interface/src/runtime_binding.cpp"
    TARGET_DIRECTORY brookesia_gui_interface_impl APPEND PROPERTY COMPILE_OPTIONS
    -include "${PROJECT_SOURCE_DIR}/shims/studio_binding_diagnostics.hpp"
)

brookesia_compile_tuning_apply_current_project(
    DIRECTORY "${CMAKE_SOURCE_DIR}"
    SOURCE_ROOTS "${BROOKESIA_REPO_ROOT}"
)

add_executable(brookesia_gui_wasm
    studio_kernel.cpp
)

target_compile_definitions(brookesia_gui_wasm
    PRIVATE
        LV_CONF_INCLUDE_SIMPLE
        BROOKESIA_SIMULATOR_USE_FREETYPE=1
)

target_link_libraries(brookesia_gui_wasm
    PRIVATE
        lvgl
        brookesia::gui_lvgl
        brookesia::gui_interface
        brookesia::service_display
        brookesia::service_storage
        brookesia::service_manager
        brookesia::service_helper
        brookesia::hal_wasm
        brookesia::lib_utils
        m
)

set(STUDIO_FONTS_SRC_DIR "${BROOKESIA_REPO_ROOT}/system/brookesia_system_super/resource/fonts")
if(NOT EXISTS "${STUDIO_FONTS_SRC_DIR}/index.json")
    message(FATAL_ERROR "Tracked system fonts not found at ${STUDIO_FONTS_SRC_DIR}")
endif()
set(STUDIO_OUTPUT_DIR "${PROJECT_SOURCE_DIR}/../public/wasm")
file(MAKE_DIRECTORY "${STUDIO_OUTPUT_DIR}")

set_target_properties(brookesia_gui_wasm PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${STUDIO_OUTPUT_DIR}"
    OUTPUT_NAME "brookesia_gui_wasm"
    SUFFIX ".mjs"
)

target_link_options(brookesia_gui_wasm
    PRIVATE
        -sMODULARIZE=1
        -sEXPORT_ES6=1
        -sEXPORT_NAME=createBrookesiaGuiWasm
        -sENVIRONMENT=web,worker,node
        -sUSE_SDL=2
        -sUSE_LIBPNG=1
        -sUSE_ZLIB=1
        -sUSE_FREETYPE=1
        -sUSE_BOOST_HEADERS=1
        -sFETCH=1
        -sASYNCIFY=1
        -sFORCE_FILESYSTEM=1
        -sALLOW_MEMORY_GROWTH=1
        -sSTACK_SIZE=8388608
        -sEXIT_RUNTIME=0
        "SHELL:-sEXPORTED_RUNTIME_METHODS=['FS','UTF8ToString','stringToUTF8','lengthBytesUTF8','HEAPU8','ccall','cwrap']"
        "SHELL:-sEXPORTED_FUNCTIONS=['_malloc','_free','_studio_wasm_init','_studio_wasm_shutdown','_studio_wasm_load_package_file','_studio_wasm_mount_screen','_studio_wasm_update_package','_studio_wasm_set_binding','_studio_wasm_set_theme','_studio_wasm_set_debug_outlines','_studio_wasm_pump','_studio_wasm_capture_rgba','_studio_wasm_query_frames_json','_studio_wasm_visual_document_json','_studio_wasm_start_screen_flow','_studio_wasm_trigger_screen_flow','_studio_wasm_stop_screen_flow','_studio_wasm_play_animation','_studio_wasm_poll_runtime_events_json','_studio_wasm_last_error','_brookesia_wasm_display_snapshot_width','_brookesia_wasm_display_snapshot_height','_brookesia_wasm_display_snapshot_copy_rgba']"
        --preload-file
        "${STUDIO_FONTS_SRC_DIR}@/brookesia/fs/littlefs/system/fonts"
)
