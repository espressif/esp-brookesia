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
set(BROOKESIA_BUILD_SYSTEM_CORE OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)

add_subdirectory(${BROOKESIA_ROOT} ${CMAKE_BINARY_DIR}/esp-brookesia)

add_executable(jsonui_screen_manager_test screen_manager_test.cpp)
target_link_libraries(jsonui_screen_manager_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_screen_manager_test PRIVATE cxx_std_23)

add_executable(jsonui_screen_registry_test screen_registry_test.cpp)
target_include_directories(jsonui_screen_registry_test PRIVATE
    ${BROOKESIA_ROOT}/system/brookesia_system_core/include
    ${BROOKESIA_ROOT}/utils/brookesia_lib_utils/include)
target_compile_features(jsonui_screen_registry_test PRIVATE cxx_std_23)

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
endif()

add_executable(jsonui_live_preview_test live_preview_test.cpp)
target_link_libraries(jsonui_live_preview_test
    PRIVATE
        brookesia::gui_lvgl
        brookesia::gui_interface
        lvgl
)
target_compile_features(jsonui_live_preview_test PRIVATE cxx_std_23)

add_executable(jsonui_frame_view_test frame_view_test.cpp)
target_link_libraries(jsonui_frame_view_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_frame_view_test PRIVATE cxx_std_23)

add_executable(jsonui_keyboard_image_test keyboard_image_test.cpp)
target_link_libraries(jsonui_keyboard_image_test PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_keyboard_image_test PRIVATE cxx_std_23)

add_executable(jsonui_range_snap_test range_snap_test.cpp)
target_link_libraries(jsonui_range_snap_test PRIVATE
    brookesia::gui_lvgl brookesia::gui_interface brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_range_snap_test PRIVATE cxx_std_23)

add_executable(jsonui_binding_parity_test binding_parity_test.cpp)
target_link_libraries(jsonui_binding_parity_test PRIVATE
    brookesia::gui_lvgl brookesia::gui_interface brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_binding_parity_test PRIVATE cxx_std_23)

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
endif()
