# ESP-IDF project for the JSON AOT app on ESP32-P4X-Function-EV.
if("${CMAKE_GENERATOR}" MATCHES "Ninja")
    set(CMAKE_NINJA_FORCE_RESPONSE_FILE 1 CACHE INTERNAL "")
endif()

cmake_minimum_required(VERSION 3.16)

option(CCACHE_ENABLE "Use ccache to accelerate repeat ESP-IDF builds" ON)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

project(example_json_aot_app)

idf_build_set_property(COMPILE_OPTIONS -Wno-error=stringop-truncation APPEND)
