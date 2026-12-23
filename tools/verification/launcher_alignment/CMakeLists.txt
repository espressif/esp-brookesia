# Host evidence build for the native mode-B Launcher (Agent A / T1).
#
# Produces the two T3 external inputs that the C judge consumes:
#   1. `jsonui-native-launcher-alignment/1` layout dumps: the real
#      ModeBLauncherApp home page rendered by LVGL at the three
#      tools/jsonui_codegen/targets geometries;
#   2. `LVGL_PROBE ... monitor=counting` snapshots around a 10-round
#      start/stop life cycle.
#
# Unlike tools/golden/host this build switches LVGL to LV_STDLIB_CUSTOM through
# `lv_conf.h`, which makes brookesia_gui_lvgl publish exact heap counters (see
# gui/brookesia_gui_lvgl/src/memory_probe.cpp). Everything else stays host-only:
# no device, no flashing, no serial access.
cmake_minimum_required(VERSION 3.16)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

project(brookesia_native_launcher_evidence LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

get_filename_component(BROOKESIA_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
set(BROOKESIA_LVGL_DIR "${BROOKESIA_ROOT}/../esp-brookesia-toolkit/simulator/components/lvgl"
    CACHE PATH "LVGL source tree used by the evidence build")
set(BROOKESIA_LV_CONF "${CMAKE_CURRENT_LIST_DIR}/lv_conf.h"
    CACHE FILEPATH "lv_conf.h with LV_USE_STDLIB_MALLOC=LV_STDLIB_CUSTOM")
set(BROOKESIA_HOST_SERVICES_DIR "${BROOKESIA_ROOT}/tools/golden/host"
    CACHE PATH "Host Storage/Device service stubs (host_system_services.hpp)")

if(NOT EXISTS "${BROOKESIA_LVGL_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "BROOKESIA_LVGL_DIR does not contain an LVGL tree: ${BROOKESIA_LVGL_DIR}")
endif()
if(NOT EXISTS "${BROOKESIA_LV_CONF}")
    message(FATAL_ERROR "BROOKESIA_LV_CONF not found: ${BROOKESIA_LV_CONF}")
endif()
if(NOT EXISTS "${BROOKESIA_HOST_SERVICES_DIR}/host_system_services.hpp")
    message(FATAL_ERROR "host_system_services.hpp not found in ${BROOKESIA_HOST_SERVICES_DIR}")
endif()

set(LV_BUILD_CONF_PATH "${BROOKESIA_LV_CONF}" CACHE FILEPATH "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

find_package(SDL2 REQUIRED)
find_package(Freetype REQUIRED)
add_subdirectory(${BROOKESIA_LVGL_DIR} ${CMAKE_BINARY_DIR}/lvgl)
get_filename_component(BROOKESIA_LVGL_PARENT ${BROOKESIA_LVGL_DIR} DIRECTORY)
target_include_directories(lvgl PUBLIC ${BROOKESIA_LVGL_PARENT} ${FREETYPE_INCLUDE_DIRS})
target_link_libraries(lvgl PUBLIC Freetype::Freetype)
if(SDL2_INCLUDE_DIRS)
    target_include_directories(lvgl PUBLIC ${SDL2_INCLUDE_DIRS})
endif()
if(TARGET SDL2::SDL2)
    target_link_libraries(lvgl PUBLIC SDL2::SDL2)
else()
    target_link_libraries(lvgl PUBLIC ${SDL2_LIBRARIES})
endif()

# Same dependency closure app_model_test uses: system_core + the AOT runtime it
# links, plus gui_lvgl for the launcher's lock_thread/timer path.
set(BROOKESIA_BUILD_GUI_INTERFACE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_GUI_LVGL ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_JSONUI_AOT ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_RUNTIME_MANAGER ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_CORE ON CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)

add_subdirectory(${BROOKESIA_ROOT} ${CMAKE_BINARY_DIR}/esp-brookesia)

set(MODE_B_LAUNCHER_DIR "${CMAKE_CURRENT_LIST_DIR}")
set(GUI_LVGL_DIR "${BROOKESIA_ROOT}/gui/brookesia_gui_lvgl")

# The launcher calls gui::lvgl::lock_thread()/unlock_thread(). Link the real SDL
# threading port source instead of brookesia::gui_lvgl: the component's PC
# platform interface force-links the real Storage/Display services (-u ...),
# and this evidence run needs the same host-only service stub app_model_test
# uses (host_system_services.hpp), not an SDL display device.
add_executable(native_launcher_evidence
    launcher_evidence.cpp
    ${MODE_B_LAUNCHER_DIR}/src/app.cpp
    ${GUI_LVGL_DIR}/src/memory_probe.cpp
    ${GUI_LVGL_DIR}/src/port/sdl/threading.cpp
)
target_include_directories(native_launcher_evidence PRIVATE
    ${MODE_B_LAUNCHER_DIR}/include
    ${MODE_B_LAUNCHER_DIR}/src
    ${GUI_LVGL_DIR}/include
    ${GUI_LVGL_DIR}/src
    ${BROOKESIA_HOST_SERVICES_DIR}
)
target_link_libraries(native_launcher_evidence PRIVATE
    brookesia::system_core
    brookesia::lib_utils
    lvgl
)
target_compile_features(native_launcher_evidence PRIVATE cxx_std_23)
