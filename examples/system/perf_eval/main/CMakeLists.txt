# Sources are grouped by backend: the LVGL flow and the frame probe compile
# only into the LVGL backend build, the GSP flow only into the GSP one, and
# the shared carrier files compile into both. SRCS selection by CONFIG works
# because sources register in the real configure pass (after kconfig) —
# unlike REQUIRES, which the component manager collects in an early script
# pass where no sdkconfig exists yet, so REQUIRES cannot be conditioned on
# CONFIG and the backend components stay unconditional here. The GSP build
# still links the LVGL components, but its sources never reference them and
# the linker drops the unreferenced code; the GSP adapter's headers arrive
# through brookesia_system_core's public requirement on brookesia_gui_gsp,
# whose own manifest is gated on the backend choice.
set(_PERF_EVAL_COMMON_SRCS
    "perf_eval_main.cpp"
    "perf_common.cpp"
    "perf_bench.cpp"
    "perf_eval_app.cpp"
)
set(_PERF_EVAL_BACKEND_SRCS "")
if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    list(APPEND _PERF_EVAL_BACKEND_SRCS "perf_eval_gsp.cpp" "perf_frame_wrap_gsp.cpp"
         "perf_scenarios_gsp.cpp" "perf_gsp_surface.cpp")
    # The carrier's GSP corpus: the settings scenes shared with
    # app/brookesia_app_settings (design section 6.5), compiled into this
    # example with the same helpers and the same shared CJK font. The scenes
    # are the settings app's own declared content; the mixed_load/feedback
    # tap coverage uses the scenes' native actionable header controls
    # (home: header_exit, others: header_back — commit ae687aa5), so no
    # vendored probe controls are needed and the bundle bytes/components
    # match the settings app's corpus exactly. The generated header exposes
    # the scene indices and object keys the GSP drivers use.
    set(app_settings_dir "${CMAKE_CURRENT_LIST_DIR}/../../../../app/brookesia_app_settings")
    # Scene resolution follows the board: the 1024x600 originals serve the P4
    # Golden Case boards, and the S31 Korvo1 build compiles the 800x480 rescaled
    # copies (main/gen_s31_scenes.py generates them from the same sources, so
    # both boards drive identical layouts at their native panel size).
    if(CONFIG_ESP_BOARD_ESP32_S31_KORVO1)
        set(perf_eval_scene_suffix "_800")
    else()
        set(perf_eval_scene_suffix "_1024")
    endif()
    set(perf_eval_gsp_scenes
        "${app_settings_dir}/gsp/settings_home${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_my_device${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_display${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_wifi${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_wifi_connect${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_sound${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_language${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_theme${perf_eval_scene_suffix}.json"
        "${app_settings_dir}/gsp/settings_time_zone${perf_eval_scene_suffix}.json"
    )
    # The scene list above is the single source of truth for the bundle's
    # scene count: the metadata (perf_eval_main.cpp) reads it from
    # perf_eval_build_info.h instead of a hand-copied literal that would
    # drift when the list changes (P3.3).
    list(LENGTH perf_eval_gsp_scenes PERF_EVAL_GSP_SCENE_COUNT)
    brookesia_gsp_prepare_theme(perf_eval_light_scenes light ${perf_eval_gsp_scenes})
elseif(CONFIG_BROOKESIA_GUI_BACKEND_LVGL)
    # The embedded JSON corpus backs the LVGL Golden Case only: the GSP build
    # measures the settings bundle instead, and carrying 2.9 MB of dead JSON
    # would skew the bake-off size comparison.
    list(APPEND _PERF_EVAL_BACKEND_SRCS "perf_eval_res.c" "perf_eval_lvgl.cpp"
         "perf_frame_probe.cpp" "perf_scenarios_lvgl.cpp")
endif()

set(_PERF_EVAL_COMMON_REQUIRES
    esp_app_format
    brookesia_service_manager
    brookesia_service_display
    brookesia_service_storage
    brookesia_system_core
)
# esp_lvgl_adapter/brookesia_gui_lvgl back the LVGL flow and stay unconditional
# (see the comment above). brookesia_gui_gsp is never required by name: in GSP
# builds it is present transitively through brookesia_system_core, and in LVGL
# builds system_core's own manifest gate keeps it out.
set(_PERF_EVAL_LVGL_REQUIRES
    esp_lvgl_adapter
    brookesia_gui_lvgl
)

idf_component_register(
    SRCS ${_PERF_EVAL_COMMON_SRCS}
         ${_PERF_EVAL_BACKEND_SRCS}
    INCLUDE_DIRS "."
    REQUIRES ${_PERF_EVAL_COMMON_REQUIRES}
             ${_PERF_EVAL_LVGL_REQUIRES}
)

# GSP-build-only target wiring. Everything here sits after
# idf_component_register because that call is what defines COMPONENT_LIB; the
# same trap hit both target_link_options and the bundle helper (a pre-register
# call would hand the helper an empty target and swallow the SCENES keyword).
if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    # Flush-layer frame source: every esp_lcd_panel_draw_bitmap the GSP render
    # path submits passes through the wrap shim in perf_frame_wrap_gsp.cpp,
    # which keeps only relaxed atomic counters. The wrap applies at final
    # link; gsp_app's delivery probe is the precedent.
    target_link_options(${COMPONENT_LIB} INTERFACE "LINKER:--wrap=esp_lcd_panel_draw_bitmap")
    # The carrier's bundle: the theme files prepared above compile into a
    # perf_eval_settings bundle whose generated header exposes the scene
    # indices and object keys the GSP drivers use.
    brookesia_gsp_add_bundle(${COMPONENT_LIB}
        SCENES "${perf_eval_light_scenes}"
        PIXEL_FORMAT rgb565
        DYNAMIC_FONT "${app_settings_dir}/gsp/fonts/DroidSansFallback-CommonChinese.ttf"
        SYMBOL perf_eval_settings
    )
    # Bundle facts stamp (PERF_EVAL_GSPB_BYTES / PERF_EVAL_GSP_COMPONENTS): the
    # bundle only exists at build time, and the GSP build directory is wiped on
    # every build, so a configure-time file(SIZE) always reads 0 and no later
    # incremental build ever re-runs it. This stamp command runs after the
    # bundle's gspc step instead (same-directory output dependency) and rewrites
    # the header only when the stamped values change. perf_eval_main.cpp emits
    # component_count from it; a stamped 0 would degrade the metadata's
    # content_complexity, which is why the orchestrator still warns on 0.
    set(_perf_eval_gspb
        "${CMAKE_CURRENT_BINARY_DIR}/gsp_gen_perf_eval_settings/perf_eval_settings.gspb")
    set(_perf_eval_gspb_genh
        "${CMAKE_CURRENT_BINARY_DIR}/gsp_gen_perf_eval_settings/perf_eval_settings_gsp.h")
    set(_perf_eval_gspb_stamp "${CMAKE_CURRENT_BINARY_DIR}/perf_eval_gspb_stamp.h")
    add_custom_command(
        OUTPUT "${_perf_eval_gspb_stamp}"
        # The -D values pass as bare tokens: a -DNAME="${path}" mixed token
        # keeps the quote characters in the value (verified against this CMake
        # generator), which makes file(SIZE) read a path wrapped in quotes.
        # No path in this tree contains spaces, so bare tokens are exact.
        COMMAND "${CMAKE_COMMAND}" -DGSPB=${_perf_eval_gspb} -DGENH=${_perf_eval_gspb_genh}
                -DOUT=${_perf_eval_gspb_stamp} -P ${CMAKE_CURRENT_LIST_DIR}/gspb_stamp.cmake
        DEPENDS "${_perf_eval_gspb}" "${_perf_eval_gspb_genh}"
        VERBATIM
        COMMENT "perf_eval: stamping bundle facts into perf_eval_gspb_stamp.h")
    add_custom_target(perf_eval_gspb_stamp DEPENDS "${_perf_eval_gspb_stamp}")
    # The main component compiles perf_eval_main.cpp against the stamp, so it
    # must not start before the stamp exists.
    add_dependencies(${COMPONENT_LIB} perf_eval_gspb_stamp)
endif()

# v1.8 section 2.3 Golden Case carrier: the JSON UI document tree is embedded in
# the firmware so the measurement does not depend on a mounted filesystem and a
# capture is reproducible from the binary alone.
#
# EMBED_TXTFILES only covers text, and this tree also carries .bin/.png assets,
# so every file is embedded through target_add_binary_data and perf_eval_res.c
# looks the bytes up by path.
# The GSP build skips the whole block together with perf_eval_res.c above: the
# corpus is LVGL-only content and the GSP flow never reads it.
if(NOT CONFIG_BROOKESIA_GUI_BACKEND_GSP)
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
# This stays inside the LVGL branch above. gui_interface is linked by both
# backends, so ENABLE_ASSET_BUNDLE can be on in a GSP build, but that build
# never compiles perf_eval_res.c and never initialises PERF_EVAL_RES_DIR.
# Packing from here would search /*/root.json and hand an empty directory to
# file(RELATIVE_PATH). GSP skips the LVGL corpus; an LVGL build with the
# switch on still embeds the bundles.
#
# Configure time, because target_add_binary_data needs the file when the
# component is registered, mirroring how res/ itself is staged above.
# Only the bundle-enabled LVGL build pays for the embedded bundles (about
# 600 KB): the manifest rows are compiled out under the same symbol, so an
# unset switch leaves both the flash image and the firmware unchanged.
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
set(_perf_eval_build_info "#pragma once\n#define PERF_EVAL_SDKCONFIG_HASH \"sha256:${PERF_EVAL_SDKCONFIG_SHA}\"\n")
string(APPEND _perf_eval_build_info "#define PERF_EVAL_BOARD_ID \"${PERF_EVAL_BOARD_ALIAS}\"\n")
# The GSP-only scene count rides the same header: it exists exactly when the
# GSP branch above ran, so LVGL and pending-configure builds keep the
# two-line header byte-identical to the pre-P3 shape (their sdkconfig hash
# gate compares this file's hash source, not the header, but the header
# content staying stable keeps the LVGL build's binary reproducible too).
if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    string(APPEND _perf_eval_build_info
        "#define PERF_EVAL_GSP_SCENE_COUNT ${PERF_EVAL_GSP_SCENE_COUNT}\n")
endif()
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/perf_eval_build_info.h" "${_perf_eval_build_info}")
target_include_directories(${COMPONENT_LIB} PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
