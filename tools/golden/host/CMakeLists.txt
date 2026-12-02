# Host golden harness: renders the same screen through the upstream JSON runtime
# and through the AOT-generated C, then compares object trees and framebuffers.
cmake_minimum_required(VERSION 3.16)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

project(brookesia_jsonui_golden LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

set(BROOKESIA_GOLDEN_LVGL_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../esp-brookesia-toolkit/simulator/components/lvgl"
    CACHE PATH "LVGL source tree used by the golden harness")
set(BROOKESIA_GOLDEN_LV_CONF "${CMAKE_CURRENT_LIST_DIR}/lv_conf.h"
    CACHE FILEPATH "lv_conf.h used by the golden harness")
set(BROOKESIA_GOLDEN_GENERATED_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../build/generated"
    CACHE PATH "Directory containing generated/<sample> outputs")
set(BROOKESIA_GOLDEN_SAMPLES "hello;free_layout;form;list;widgets;image;mixed;font;keyboard_layout;component_gallery" CACHE STRING "Generated samples to build")

get_filename_component(BROOKESIA_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)

if(NOT EXISTS "${BROOKESIA_GOLDEN_LVGL_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "BROOKESIA_GOLDEN_LVGL_DIR does not contain an LVGL tree: ${BROOKESIA_GOLDEN_LVGL_DIR}")
endif()
if(NOT EXISTS "${BROOKESIA_GOLDEN_LV_CONF}")
    message(FATAL_ERROR "BROOKESIA_GOLDEN_LV_CONF not found: ${BROOKESIA_GOLDEN_LV_CONF}")
endif()

set(LV_BUILD_CONF_PATH "${BROOKESIA_GOLDEN_LV_CONF}" CACHE FILEPATH "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

# The Host gate judges resource no-growth from real allocator numbers, so this
# build (and only this build) selects LV_STDLIB_CUSTOM in lv_conf.h. The switch
# must be visible to the lvgl target and to every consumer compiled here, so it
# is set before the first add_subdirectory().
add_compile_definitions(BROOKESIA_GOLDEN_LVGL_COUNTING_ALLOCATOR=1)

find_package(SDL2 REQUIRED)
find_package(Freetype REQUIRED)
add_subdirectory(${BROOKESIA_GOLDEN_LVGL_DIR} ${CMAKE_BINARY_DIR}/lvgl)
get_filename_component(brookesia_golden_lvgl_parent ${BROOKESIA_GOLDEN_LVGL_DIR} DIRECTORY)
target_include_directories(lvgl PUBLIC ${brookesia_golden_lvgl_parent} ${FREETYPE_INCLUDE_DIRS})
target_link_libraries(lvgl PUBLIC Freetype::Freetype)
if(SDL2_INCLUDE_DIRS)
    target_include_directories(lvgl PUBLIC ${SDL2_INCLUDE_DIRS})
endif()
if(TARGET SDL2::SDL2)
    target_link_libraries(lvgl PUBLIC SDL2::SDL2)
else()
    target_link_libraries(lvgl PUBLIC ${SDL2_LIBRARIES})
endif()

# LV_STDLIB_CUSTOM has no allocator inside lvgl: the core symbols come from
# brookesia_gui_lvgl/src/memory_probe.cpp (byte-accurate counting allocator).
# Targets that link brookesia::gui_lvgl inherit them; the object library below
# covers targets that link lvgl directly, so the link never fails with
# undefined lv_mem_init/lv_malloc_core.
add_library(brookesia_golden_lvgl_allocator OBJECT
    ${BROOKESIA_ROOT}/gui/brookesia_gui_lvgl/src/memory_probe.cpp)
target_include_directories(brookesia_golden_lvgl_allocator PRIVATE
    ${BROOKESIA_ROOT}/gui/brookesia_gui_lvgl/include)
target_link_libraries(brookesia_golden_lvgl_allocator PRIVATE lvgl)
target_compile_features(brookesia_golden_lvgl_allocator PRIVATE cxx_std_23)

function(brookesia_golden_link_counting_allocator target)
    target_sources(${target} PRIVATE
        $<TARGET_OBJECTS:brookesia_golden_lvgl_allocator>)
endfunction()

# Deterministic, headless display: stub every Linux HAL backend that would
# otherwise open an SDL window or touch a device.
set(BROOKESIA_HAL_LINUX_MEDIA_BACKEND stub CACHE STRING "" FORCE)
set(BROOKESIA_HAL_LINUX_VIDEO_BACKEND stub CACHE STRING "" FORCE)
set(BROOKESIA_HAL_LINUX_WIFI_BACKEND stub CACHE STRING "" FORCE)
set(BROOKESIA_HAL_LINUX_BLE_BACKEND stub CACHE STRING "" FORCE)
set(BROOKESIA_HAL_LINUX_DISPLAY_BACKEND stub CACHE STRING "" FORCE)

set(BROOKESIA_BUILD_GUI_INTERFACE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_GUI_LVGL ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_JSONUI_AOT ON CACHE BOOL "" FORCE)
# app_model_test links brookesia::system_core on host.
set(BROOKESIA_BUILD_RUNTIME_MANAGER ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_CORE ON CACHE BOOL "" FORCE)
# Off by default so the normal host gate stays lean. When enabled, also build
# the real Super startup runtime test (Super::init()/start() -> on_start()).
option(BROOKESIA_GOLDEN_SYSTEM_SUPER "Build brookesia_system_super + its runtime test" OFF)
if(BROOKESIA_GOLDEN_SYSTEM_SUPER)
    set(BROOKESIA_BUILD_SYSTEM_SUPER ON CACHE BOOL "" FORCE)
    # The staged resource tree provides themes; font copying needs the full
    # font corpus and is irrelevant to the startup-launcher runtime test.
    set(BROOKESIA_SYSTEM_SUPER_PC_CONFIG_ENABLE_RESOURCE_FONT_COPY OFF CACHE BOOL "" FORCE)
else()
    set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
endif()
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)

add_subdirectory(${BROOKESIA_ROOT} ${CMAKE_BINARY_DIR}/esp-brookesia)

add_executable(jsonui_screen_manager_test screen_manager_test.cpp)
target_link_libraries(jsonui_screen_manager_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_screen_manager_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_screen_manager_test)

add_executable(jsonui_screen_registry_test screen_registry_test.cpp)
target_include_directories(jsonui_screen_registry_test PRIVATE
    ${BROOKESIA_ROOT}/system/brookesia_system_core/include
    ${BROOKESIA_ROOT}/utils/brookesia_lib_utils/include)
target_compile_features(jsonui_screen_registry_test PRIVATE cxx_std_23)

# App-model acceptance: AppRole/manifest compat, startup launcher selection,
# LauncherProvider events, NativeAppPage owner lifecycle, and the
# Super::on_start() startup-launcher decision.
add_executable(app_model_test app_model_test.cpp)
target_include_directories(app_model_test PRIVATE
    ${BROOKESIA_ROOT}/system/brookesia_system_super/include)
target_link_libraries(app_model_test PRIVATE brookesia::system_core)
target_compile_features(app_model_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(app_model_test)

# NativeAppPage degraded-build contract: system_core built without the AOT
# runtime must report the helper unavailable instead of growing a second
# ScreenDescriptor registration path. page_helper.cpp is compiled here with
# BROOKESIA_SYSTEM_CORE_WITH_JSONUI_AOT=0 (a separate object library, so the
# PUBLIC =1 define of brookesia::system_core is not inherited).
add_library(native_page_no_aot_helper OBJECT
    ${BROOKESIA_ROOT}/system/brookesia_system_core/src/app/page_helper.cpp)
find_package(Boost REQUIRED COMPONENTS json)
target_include_directories(native_page_no_aot_helper PRIVATE
    ${BROOKESIA_ROOT}/system/brookesia_system_core/include
    ${BROOKESIA_ROOT}/system/brookesia_system_core/src
    ${BROOKESIA_ROOT}/utils/brookesia_lib_utils/include
    ${Boost_INCLUDE_DIRS})
target_compile_definitions(native_page_no_aot_helper PRIVATE
    BROOKESIA_SYSTEM_CORE_WITH_JSONUI_AOT=0)
target_link_libraries(native_page_no_aot_helper PRIVATE
    brookesia::lib_utils
    brookesia::service_manager
    brookesia::service_helper
    brookesia::runtime_manager
    brookesia::gui_interface)
target_compile_features(native_page_no_aot_helper PRIVATE cxx_std_23)

add_executable(app_model_no_aot_test native_page_no_aot_test.cpp)
target_link_libraries(app_model_no_aot_test PRIVATE
    $<TARGET_OBJECTS:native_page_no_aot_helper>
    brookesia::system_core)
target_compile_features(app_model_no_aot_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(app_model_no_aot_test)

# Real Super startup runtime test: builds brookesia_system_super, initializes
# the Super system and runs its actual on_start() (not just the pure decision).
# Guarded so the default gate does not pay for the shell build.
if(TARGET brookesia::system_super)
    add_executable(super_startup_runtime_test super_startup_runtime_test.cpp)
    target_include_directories(super_startup_runtime_test PRIVATE
        ${CMAKE_CURRENT_LIST_DIR}
        ${BROOKESIA_ROOT}/system/brookesia_system_super/include)
    target_compile_definitions(super_startup_runtime_test PRIVATE
        BROOKESIA_SUPER_STAGE_MOUNT_ROOT="${CMAKE_BINARY_DIR}/brookesia")
    target_link_libraries(super_startup_runtime_test PRIVATE
        brookesia::system_super
        brookesia::gui_lvgl
        lvgl)
    target_compile_features(super_startup_runtime_test PRIVATE cxx_std_23)
    brookesia_golden_link_counting_allocator(super_startup_runtime_test)
endif()

set(jsonui_form_dir "${BROOKESIA_GOLDEN_GENERATED_ROOT}/form")
set(jsonui_list_dir "${BROOKESIA_GOLDEN_GENERATED_ROOT}/list")
if(EXISTS "${jsonui_form_dir}/jsonui_form_pages.c" AND EXISTS "${jsonui_list_dir}/jsonui_list_pages.c")
    add_executable(jsonui_interaction_test
        interaction_test.cpp
        ${jsonui_form_dir}/jsonui_form_pages.c
        ${jsonui_form_dir}/jsonui_form_init.c
        ${jsonui_list_dir}/jsonui_list_pages.c
        ${jsonui_list_dir}/jsonui_list_init.c
        ${jsonui_list_dir}/jsonui_list_flows.c
    )
    target_include_directories(jsonui_interaction_test PRIVATE
        ${jsonui_form_dir}
        ${jsonui_list_dir}
    )
    target_link_libraries(jsonui_interaction_test PRIVATE brookesia::jsonui_aot lvgl)
    target_compile_features(jsonui_interaction_test PRIVATE cxx_std_23)
    brookesia_golden_link_counting_allocator(jsonui_interaction_test)
endif()

add_executable(jsonui_live_preview_test live_preview_test.cpp)
target_link_libraries(jsonui_live_preview_test
    PRIVATE
        brookesia::gui_lvgl
        brookesia::gui_interface
        lvgl
)
target_compile_features(jsonui_live_preview_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_live_preview_test)

add_executable(jsonui_frame_view_test frame_view_test.cpp)
target_link_libraries(jsonui_frame_view_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_frame_view_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_frame_view_test)

add_executable(jsonui_keyboard_image_test keyboard_image_test.cpp)
target_link_libraries(jsonui_keyboard_image_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_keyboard_image_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_keyboard_image_test)

add_executable(jsonui_range_snap_test range_snap_test.cpp)
target_link_libraries(jsonui_range_snap_test PRIVATE
    brookesia::gui_lvgl brookesia::gui_interface brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_range_snap_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_range_snap_test)

add_executable(jsonui_binding_parity_test binding_parity_test.cpp)
target_link_libraries(jsonui_binding_parity_test PRIVATE
    brookesia::gui_lvgl brookesia::gui_interface brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_binding_parity_test PRIVATE cxx_std_23)
brookesia_golden_link_counting_allocator(jsonui_binding_parity_test)

foreach(sample IN LISTS BROOKESIA_GOLDEN_SAMPLES)
    set(generated_dir "${BROOKESIA_GOLDEN_GENERATED_ROOT}/${sample}")
    if(NOT EXISTS "${generated_dir}/file_list_gen.cmake")
        message(FATAL_ERROR "Generated sources missing for ${sample}: ${generated_dir}")
    endif()
    include(${generated_dir}/file_list_gen.cmake)

    set(jsonui_sample_extra "")

    add_executable(jsonui_golden_${sample}
        golden_runner.cpp
        ${generated_dir}/jsonui_${sample}_test_adapter.c
        ${jsonui_sample_extra}
        ${JSONUI_GENERATED_SOURCES}
    )
    target_include_directories(jsonui_golden_${sample} PRIVATE ${generated_dir})
    target_link_libraries(jsonui_golden_${sample}
        PRIVATE
            brookesia::gui_lvgl
            brookesia::gui_interface
            brookesia::jsonui_aot
            lvgl
    )
    target_compile_features(jsonui_golden_${sample} PRIVATE cxx_std_23)
    brookesia_golden_link_counting_allocator(jsonui_golden_${sample})

    # Observational performance bench (built on demand by the perf layer/CI).
    add_executable(jsonui_bench_${sample} EXCLUDE_FROM_ALL
        bench_runner.cpp
        ${generated_dir}/jsonui_${sample}_test_adapter.c
        ${jsonui_sample_extra}
        ${JSONUI_GENERATED_SOURCES}
    )
    target_include_directories(jsonui_bench_${sample} PRIVATE ${generated_dir})
    target_link_libraries(jsonui_bench_${sample}
        PRIVATE
            brookesia::gui_lvgl
            brookesia::gui_interface
            brookesia::jsonui_aot
            lvgl
    )
    target_compile_features(jsonui_bench_${sample} PRIVATE cxx_std_23)
    brookesia_golden_link_counting_allocator(jsonui_bench_${sample})

    # AOT-only archive used by the symbol assertion (no gui_interface/runtime).
    add_library(jsonui_aot_only_${sample} STATIC EXCLUDE_FROM_ALL
        ${generated_dir}/jsonui_${sample}_test_adapter.c
        ${jsonui_sample_extra}
        ${JSONUI_GENERATED_SOURCES}
    )
    target_include_directories(jsonui_aot_only_${sample} PRIVATE ${generated_dir})
    target_link_libraries(jsonui_aot_only_${sample} PRIVATE brookesia::jsonui_aot)
    target_compile_features(jsonui_aot_only_${sample} PRIVATE cxx_std_23)
    set_target_properties(jsonui_aot_only_${sample} PROPERTIES
        ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/aot_only"
    )
endforeach()

# Multi-instance line/canvas test: create the widgets page twice on one display.
set(JSONUI_MULTIPLE_GENERATED "${BROOKESIA_GOLDEN_GENERATED_ROOT}/widgets")
if(EXISTS "${JSONUI_MULTIPLE_GENERATED}/file_list_gen.cmake")
    include(${JSONUI_MULTIPLE_GENERATED}/file_list_gen.cmake)
    add_executable(jsonui_multiple_test
        multiple_instance_test.cpp
        ${JSONUI_GENERATED_SOURCES}
    )
    target_include_directories(jsonui_multiple_test PRIVATE ${JSONUI_MULTIPLE_GENERATED})
    target_link_libraries(jsonui_multiple_test PRIVATE brookesia::jsonui_aot lvgl)
    target_compile_features(jsonui_multiple_test PRIVATE cxx_std_23)
    brookesia_golden_link_counting_allocator(jsonui_multiple_test)
endif()

# Resource-lifecycle host test (resource_test.cpp) on the AOT-only image sample.
if(TARGET jsonui_aot_only_image)
    add_executable(jsonui_resource_test resource_test.cpp)
    target_compile_features(jsonui_resource_test PRIVATE cxx_std_23)
    target_include_directories(jsonui_resource_test PRIVATE ${CMAKE_CURRENT_LIST_DIR})
    # LV_STDLIB_CUSTOM has no allocator inside lvgl: compile the counting core in.
    brookesia_golden_link_counting_allocator(jsonui_resource_test)
    target_link_libraries(jsonui_resource_test PRIVATE jsonui_aot_only_image brookesia::jsonui_aot lvgl)
    add_dependencies(jsonui_resource_test jsonui_aot_only_image)
endif()

# The resource-lifecycle judgement itself (tools/golden/host/heap_metric_criteria.hpp)
# must be exercised by the gate, not only by a manual g++ invocation:
# a broken criterion would otherwise silently turn NO_DATA into PASS.
add_executable(heap_metric_criteria_test heap_metric_criteria_test.cpp)
target_compile_features(heap_metric_criteria_test PRIVATE cxx_std_23)
