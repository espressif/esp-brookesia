# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0

# Force Ninja to use response files to avoid the 32KB Windows command line length limit
if("${CMAKE_GENERATOR}" MATCHES "Ninja")
    set(CMAKE_NINJA_FORCE_RESPONSE_FILE 1 CACHE INTERNAL "")
endif()

cmake_minimum_required(VERSION 3.16)
set(EXTRA_COMPONENT_DIRS
    "${CMAKE_CURRENT_LIST_DIR}/../../../gui/brookesia_jsonui_aot"
    "${CMAKE_CURRENT_LIST_DIR}/../../../gui/brookesia_gui_interface"
    "${CMAKE_CURRENT_LIST_DIR}/../../../gui/brookesia_gui_lvgl"
    "${CMAKE_CURRENT_LIST_DIR}/../../../hal/brookesia_hal_interface"
    "${CMAKE_CURRENT_LIST_DIR}/../../../hal/brookesia_hal_adaptor"
    "${CMAKE_CURRENT_LIST_DIR}/../../../hal/brookesia_hal_boards"
    "${CMAKE_CURRENT_LIST_DIR}/../../../utils/brookesia_lib_utils"
    "${CMAKE_CURRENT_LIST_DIR}/../../../service/framework/brookesia_service_manager"
    "${CMAKE_CURRENT_LIST_DIR}/../../../service/framework/brookesia_service_helper"
    "${CMAKE_CURRENT_LIST_DIR}/../../../service/media/brookesia_service_display"
    "${CMAKE_CURRENT_LIST_DIR}/../../../service/system/brookesia_service_storage"
)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(smart_home_launcher)
