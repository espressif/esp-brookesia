# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
#
# Resolve the JSON UI codegen environment for the current ESP-IDF target.
#
# AOT output bakes dp/sp values into pixels, so the environment used at build
# time must match the runtime environment the platform passes to the JSON
# runtime: density 1.0 and font scale 1.0 in the current system configuration.
# Only the physical panel size changes per target.

function(jsonui_codegen_target_env out_var)
    idf_build_get_property(target IDF_TARGET)
    if(target STREQUAL "esp32s31")
        set(panel_width 800)
        set(panel_height 480)
    elseif(target STREQUAL "esp32p4")
        set(panel_width 1024)
        set(panel_height 600)
    elseif(target STREQUAL "esp32s3")
        set(panel_width 480)
        set(panel_height 480)
    else()
        set(panel_width 320)
        set(panel_height 480)
    endif()
    set(${out_var}
        "width=${panel_width},height=${panel_height},density=1.0,font_scale=1.0,language=en,theme=default"
        PARENT_SCOPE
    )
endfunction()
