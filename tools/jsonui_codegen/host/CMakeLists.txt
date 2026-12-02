# Host-only build for the JSON UI authoritative IR dumper.
#
# This project reuses the upstream parser/validator/runtime from the esp-brookesia
# tree and does not link LVGL. It produces the `jsonui_ir_dump` executable consumed
# by the Python emitter.
cmake_minimum_required(VERSION 3.16)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

project(jsonui_codegen_host LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

get_filename_component(BROOKESIA_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)

set(BROOKESIA_BUILD_GUI_INTERFACE ON CACHE BOOL "Build brookesia_gui_interface" FORCE)
set(BROOKESIA_BUILD_GUI_LVGL OFF CACHE BOOL "Build brookesia_gui_lvgl" FORCE)
set(BROOKESIA_BUILD_SYSTEM_CORE OFF CACHE BOOL "Build brookesia_system_core" FORCE)
set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "Build brookesia_system_super" FORCE)
set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "Build all app components" FORCE)

add_subdirectory(${BROOKESIA_ROOT} ${CMAKE_BINARY_DIR}/esp-brookesia)

add_executable(jsonui_ir_dump
    ir_dump.cpp
    trace_backend.cpp
)
target_compile_features(jsonui_ir_dump PRIVATE cxx_std_23)
target_link_libraries(jsonui_ir_dump PRIVATE brookesia::gui_interface)
set_target_properties(jsonui_ir_dump PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}
)
