# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0
#
# Build-time stamp for the GSP bundle facts the metadata emits
# (perf_eval_gspb_stamp.h). Runs as a custom command after the bundle's gspc
# compile, because a configure-time file(SIZE) cannot see a bundle the same
# build has not generated yet — and the GSP build directory is wiped on every
# build, so no previous build's artifact survives to the next configure.
#
# Invocation (from main/CMakeLists.txt):
#   cmake -DGSPB=<path to perf_eval_settings.gspb>
#         -DGENH=<path to perf_eval_settings_gsp.h>
#         -DOUT=<path to perf_eval_gspb_stamp.h>
#         -P gspb_stamp.cmake
if(NOT DEFINED GSPB OR NOT DEFINED GENH OR NOT DEFINED OUT)
    message(FATAL_ERROR "gspb_stamp.cmake: pass -DGSPB= -DGENH= -DOUT=")
endif()
file(SIZE "${GSPB}" gspb_bytes)
# Component count straight from the generated header: every OBJ_KEY define is
# one component instance the bundle carries.
file(STRINGS "${GENH}" gspb_key_lines REGEX "_OBJ_KEY_")
list(LENGTH gspb_key_lines gspb_components)
set(gspb_stamp_content
    "#pragma once\n#define PERF_EVAL_GSPB_BYTES ${gspb_bytes}\n#define PERF_EVAL_GSP_COMPONENTS ${gspb_components}\n")
set(gspb_stamp_previous "")
if(EXISTS "${OUT}")
    file(READ "${OUT}" gspb_stamp_previous)
endif()
# Only rewrite on change: an unchanged stamp must not bump the header's mtime,
# which would needlessly recompile perf_eval_main.cpp on every build.
if(NOT gspb_stamp_previous STREQUAL gspb_stamp_content)
    file(WRITE "${OUT}" "${gspb_stamp_content}")
endif()
