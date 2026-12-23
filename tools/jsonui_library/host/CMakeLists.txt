# Host lifecycle harness for the MARS-7 / T4 `control_center` template.
#
# Builds the generated AOT page against the same headless LVGL/JSONUI setup as
# the golden harness and runs 10 create/destroy rounds. This project lives under
# tools/jsonui_library so the T4 owner does not edit tools/golden/host.
cmake_minimum_required(VERSION 3.16)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

project(brookesia_jsonui_library_lifecycle LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

set(BROOKESIA_LIFECYCLE_LVGL_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../esp-brookesia-toolkit/simulator/components/lvgl"
    CACHE PATH "LVGL source tree used by the lifecycle harness")
set(BROOKESIA_LIFECYCLE_LV_CONF "${CMAKE_CURRENT_LIST_DIR}/../../golden/host/lv_conf.h"
    CACHE FILEPATH "lv_conf.h used by the lifecycle harness")
set(BROOKESIA_LIFECYCLE_GENERATED_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../build/generated/control_center"
    CACHE PATH "Directory containing the generated control_center sources")
set(BROOKESIA_DISPATCH_GENERATED_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../build/generated/component_subset"
    CACHE PATH "Directory containing the generated component_subset sources")

get_filename_component(BROOKESIA_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)

if(NOT EXISTS "${BROOKESIA_LIFECYCLE_LVGL_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "BROOKESIA_LIFECYCLE_LVGL_DIR does not contain an LVGL tree: ${BROOKESIA_LIFECYCLE_LVGL_DIR}")
endif()
if(NOT EXISTS "${BROOKESIA_LIFECYCLE_LV_CONF}")
    message(FATAL_ERROR "BROOKESIA_LIFECYCLE_LV_CONF not found: ${BROOKESIA_LIFECYCLE_LV_CONF}")
endif()
if(NOT EXISTS "${BROOKESIA_LIFECYCLE_GENERATED_DIR}/file_list_gen.cmake")
    message(FATAL_ERROR "Generated control_center sources missing: ${BROOKESIA_LIFECYCLE_GENERATED_DIR}")
endif()

set(LV_BUILD_CONF_PATH "${BROOKESIA_LIFECYCLE_LV_CONF}" CACHE FILEPATH "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

find_package(SDL2 REQUIRED)
find_package(Freetype REQUIRED)
add_subdirectory(${BROOKESIA_LIFECYCLE_LVGL_DIR} ${CMAKE_BINARY_DIR}/lvgl)
get_filename_component(brookesia_lifecycle_lvgl_parent ${BROOKESIA_LIFECYCLE_LVGL_DIR} DIRECTORY)
target_include_directories(lvgl PUBLIC ${brookesia_lifecycle_lvgl_parent} ${FREETYPE_INCLUDE_DIRS})
target_link_libraries(lvgl PUBLIC Freetype::Freetype)
if(SDL2_INCLUDE_DIRS)
    target_include_directories(lvgl PUBLIC ${SDL2_INCLUDE_DIRS})
endif()
if(TARGET SDL2::SDL2)
    target_link_libraries(lvgl PUBLIC SDL2::SDL2)
else()
    target_link_libraries(lvgl PUBLIC ${SDL2_LIBRARIES})
endif()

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

include(${BROOKESIA_LIFECYCLE_GENERATED_DIR}/file_list_gen.cmake)
set(BROOKESIA_LIFECYCLE_SOURCES ${JSONUI_GENERATED_SOURCES})

add_executable(jsonui_control_center_lifecycle
    lifecycle_test.cpp
    ${BROOKESIA_LIFECYCLE_SOURCES}
)
target_include_directories(jsonui_control_center_lifecycle PRIVATE ${BROOKESIA_LIFECYCLE_GENERATED_DIR})
target_link_libraries(jsonui_control_center_lifecycle PRIVATE brookesia::jsonui_aot lvgl)
target_compile_features(jsonui_control_center_lifecycle PRIVATE cxx_std_23)

# Runtime event-dispatch harness for the 3-components x 2-instances subset.
# Only configured when the subset page has been generated; the lifecycle target
# above keeps working without it.
if(EXISTS "${BROOKESIA_DISPATCH_GENERATED_DIR}/file_list_gen.cmake")
    include(${BROOKESIA_DISPATCH_GENERATED_DIR}/file_list_gen.cmake)
    set(BROOKESIA_DISPATCH_SOURCES ${JSONUI_GENERATED_SOURCES})

    add_executable(jsonui_component_subset_dispatch
        dispatch_test.cpp
        ${BROOKESIA_DISPATCH_SOURCES}
    )
    target_include_directories(jsonui_component_subset_dispatch PRIVATE ${BROOKESIA_DISPATCH_GENERATED_DIR})
    target_link_libraries(jsonui_component_subset_dispatch PRIVATE brookesia::jsonui_aot lvgl)
    target_link_options(jsonui_component_subset_dispatch PRIVATE
        -Wl,--wrap=lv_subject_add_observer_with_target
        -Wl,--wrap=lv_array_push_back
        -Wl,--wrap=lv_malloc_core
        -Wl,--wrap=lv_free_core
    )
    target_compile_features(jsonui_component_subset_dispatch PRIVATE cxx_std_23)
endif()
