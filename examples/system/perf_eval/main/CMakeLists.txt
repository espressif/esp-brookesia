# Sources are grouped by backend: the LVGL flow and the frame probe compile
# only into the LVGL backend build, the GSP flow only into the GSP one, and
# the shared carrier files compile into both. Task 5 fills the GSP sets in.
set(_PERF_EVAL_COMMON_SRCS
    "perf_eval_main.cpp"
    "perf_common.cpp"
    "perf_bench.cpp"
    "perf_eval_res.c"
    "perf_eval_app.cpp"
)
set(_PERF_EVAL_LVGL_SRCS
    "perf_eval_lvgl.cpp"
    "perf_frame_probe.cpp"
)
set(_PERF_EVAL_GSP_SRCS "")
set(_PERF_EVAL_GSP_REQUIRES "")
if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    # Task 5 appends the GSP flow sources here and adds brookesia_gui_gsp to
    # the requirements, together with the --wrap link option; the sets stay
    # empty until then.
endif()

set(_PERF_EVAL_COMMON_REQUIRES
    esp_app_format
    brookesia_service_manager
    brookesia_service_display
    brookesia_service_storage
    brookesia_system_core
)
# esp_lvgl_adapter/brookesia_gui_lvgl back the LVGL flow only; the GSP
# requirements live in the guarded set above.
set(_PERF_EVAL_LVGL_REQUIRES
    esp_lvgl_adapter
    brookesia_gui_lvgl
)

idf_component_register(
    SRCS ${_PERF_EVAL_COMMON_SRCS}
         ${_PERF_EVAL_LVGL_SRCS}
         ${_PERF_EVAL_GSP_SRCS}
    INCLUDE_DIRS "."
    REQUIRES ${_PERF_EVAL_COMMON_REQUIRES}
             ${_PERF_EVAL_LVGL_REQUIRES}
             ${_PERF_EVAL_GSP_REQUIRES}
)

# v1.8 section 2.3 Golden Case carrier: the JSON UI document tree is embedded in
# the firmware so the measurement does not depend on a mounted filesystem and a
# capture is reproducible from the binary alone.
#
# EMBED_TXTFILES only covers text, and this tree also carries .bin/.png assets,
# so every file is embedded through target_add_binary_data and perf_eval_res.c
# looks the bytes up by path.
# v1.8 section 2.3 Golden Case carrier: the JSON UI document tree is embedded in
# the firmware so the measurement needs no mounted filesystem and a capture is
# reproducible from the binary alone.
#
# ESP-IDF names target_add_binary_data symbols after the BASENAME only
# (_binary_<basename with . replaced by _>), not the path. In this tree
# flows/header.json and screens/header.json collide on _binary_header_json and
# one silently overwrites the other, so a document load would read the wrong file
# and still look healthy. Every file is therefore staged into a flat directory
# under a name derived from its full path, which is unique by construction.
# perf_eval_res.c maps the original paths onto those staged symbols.
set(PERF_EVAL_RES_DIR "${CMAKE_CURRENT_LIST_DIR}/../res")
set(PERF_EVAL_RES_STAGE "${CMAKE_CURRENT_BINARY_DIR}/res_stage")
file(REMOVE_RECURSE "${PERF_EVAL_RES_STAGE}")
file(MAKE_DIRECTORY "${PERF_EVAL_RES_STAGE}")
file(GLOB_RECURSE PERF_EVAL_RES_FILES "${PERF_EVAL_RES_DIR}/*")
foreach(res_file ${PERF_EVAL_RES_FILES})
    file(RELATIVE_PATH res_rel "${PERF_EVAL_RES_DIR}" "${res_file}")
    string(REPLACE "/" "_" res_flat "${res_rel}")
    string(REPLACE "." "_" res_flat "${res_flat}")
    # The font assets carry hyphens (system/fonts/NotoSansSC-Regular.subset.ttf),
    # which are not valid in a C identifier, so the symbol would not compile.
    string(REPLACE "-" "_" res_flat "${res_flat}")
    set(res_staged "${PERF_EVAL_RES_STAGE}/${res_flat}")
    configure_file("${res_file}" "${res_staged}" COPYONLY)
    target_add_binary_data(${COMPONENT_LIB} "${res_staged}" BINARY)
    # Give the staged file the basename the symbol is derived from.
    get_filename_component(res_base "${res_staged}" NAME)
    set_target_properties(${COMPONENT_LIB} PROPERTIES
        LINK_DEPENDS "${res_staged}")
endforeach()
message(STATUS "perf_eval: staged ${CMAKE_CURRENT_BINARY_DIR}/res_stage")

# Packed asset bundles: one per document root. The runtime opens
# <resource root>/assets.bundle once and serves every JSON asset from it, which
# replaces one littlefs open per asset (5.25 ms each) with a single open plus a
# seek. The packer lives in tools/gui_asset_bundle and is invoked with the same
# Python that drives the build.
#
# This runs at configure time because target_add_binary_data needs the file when
# the component is registered, mirroring how res/ itself is staged above.
# Only the bundle-enabled build pays for the embedded bundles (about 600 KB):
# the manifest rows are compiled out under the same symbol, so an unset switch
# leaves both the flash image and the firmware unchanged.
if(CONFIG_BROOKESIA_GUI_INTERFACE_ENABLE_ASSET_BUNDLE)
if(NOT PYTHON)
    set(PYTHON python3)
endif()
set(PERF_EVAL_ASSET_BUNDLE_SRC
    "${CMAKE_CURRENT_LIST_DIR}/../../../../tools/gui_asset_bundle/src")
file(GLOB_RECURSE PERF_EVAL_DOC_ROOTS "${PERF_EVAL_RES_DIR}/*/root.json")
foreach(doc_root ${PERF_EVAL_DOC_ROOTS})
    get_filename_component(doc_dir "${doc_root}" DIRECTORY)
    file(RELATIVE_PATH doc_rel "${PERF_EVAL_RES_DIR}" "${doc_dir}")
    set(bundle_rel "${doc_rel}/assets.bundle")
    string(REPLACE "/" "_" bundle_flat "${bundle_rel}")
    string(REPLACE "." "_" bundle_flat "${bundle_flat}")
    string(REPLACE "-" "_" bundle_flat "${bundle_flat}")
    set(bundle_staged "${PERF_EVAL_RES_STAGE}/${bundle_flat}")
    execute_process(
        COMMAND ${CMAKE_COMMAND} -E env "PYTHONPATH=${PERF_EVAL_ASSET_BUNDLE_SRC}"
                "${PYTHON}" -m brookesia_gui_asset_bundle.cli pack
                --res-root "${doc_dir}" --out "${bundle_staged}"
                --include "*.json" --include "*.png" --include "*.jpg" --include "*.jpeg"
                --include "*.bin"
        RESULT_VARIABLE bundle_status
        OUTPUT_VARIABLE bundle_output
        ERROR_VARIABLE bundle_error
    )
    if(NOT bundle_status EQUAL 0)
        message(FATAL_ERROR "perf_eval: packing ${doc_dir} failed: ${bundle_error}")
    endif()
    message(STATUS "perf_eval: ${bundle_output}")
    target_add_binary_data(${COMPONENT_LIB} "${bundle_staged}" BINARY)
endforeach()
endif()

# v1.8 section 5.1: sdkconfig_hash must identify the build configuration so a
# baseline and an optimized run from the same config share it. Hash the
# *effective* configuration (enabled symbols only): a tree that merely defines an
# extra, disabled Kconfig symbol resolves a different sdkconfig file while
# compiling the identical build, and a whole-file hash wrongly blocked such paired
# comparisons.
if(EXISTS "${CMAKE_SOURCE_DIR}/sdkconfig")
    file(STRINGS "${CMAKE_SOURCE_DIR}/sdkconfig" _perf_eval_sdk_lines)
    set(_perf_eval_sdk_effective "")
    foreach(_line IN LISTS _perf_eval_sdk_lines)
        if(_line MATCHES "^CONFIG_[A-Za-z0-9_]+=" AND NOT _line MATCHES "=n$" AND NOT _line MATCHES "=0$")
            list(APPEND _perf_eval_sdk_effective "${_line}")
        endif()
    endforeach()
    list(SORT _perf_eval_sdk_effective)
    string(REPLACE ";" "\n" _perf_eval_sdk_effective "${_perf_eval_sdk_effective}")
    string(SHA256 PERF_EVAL_SDKCONFIG_SHA "${_perf_eval_sdk_effective}")
else()
    set(PERF_EVAL_SDKCONFIG_SHA "unavailable")
endif()
# A generated header is used instead of a quoted compile definition: CMake strips
# the inner quotes of -DMACRO="..." so the value landed in the metadata JSON
# without its closing quote, producing an unparsable record.
# The board id must come from the board this build selected: the target-test job runs
# on esp32_p4x_function_ev_board, and a hardcoded id would archive p4x numbers as the
# p4_function_ev baseline and defeat the metadata check the paired gate relies on.
if(BOARD)
    string(REGEX REPLACE "^espressif/" "" PERF_EVAL_BOARD_ALIAS "${BOARD}")
else()
    # idf_build_apps does not pass BOARD and hands us a generated sdkconfig path,
    # so each board config declares its own id; an unresolved id must fail instead
    # of archiving the report under "unknown".
    set(PERF_EVAL_BOARD_ALIAS "${CONFIG_PERF_EVAL_BOARD_ID}")
endif()
if(NOT PERF_EVAL_BOARD_ALIAS)
    # The set-target pre-hook runs cmake before sdkconfig.ci.board.* is merged, so
    # the id can legitimately be empty there; the real build resolves it and the
    # firmware refuses to run when it is still unknown.
    set(PERF_EVAL_BOARD_ALIAS "unknown")
    message(WARNING "perf_eval: board id unresolved at configure time "
        "(BOARD='${BOARD}', CONFIG_PERF_EVAL_BOARD_ID='${CONFIG_PERF_EVAL_BOARD_ID}')")
endif()
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/perf_eval_build_info.h"
    "#pragma once\n#define PERF_EVAL_SDKCONFIG_HASH \"sha256:${PERF_EVAL_SDKCONFIG_SHA}\"\n"
    "#define PERF_EVAL_BOARD_ID \"${PERF_EVAL_BOARD_ALIAS}\"\n")
target_include_directories(${COMPONENT_LIB} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
