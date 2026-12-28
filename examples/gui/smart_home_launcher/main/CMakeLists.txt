# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
set(common_dir "${CMAKE_CURRENT_LIST_DIR}/../../../system/common")

set(LAUNCHER_SRCS
    "main.cpp"
    "perf_trace.cpp"
    "${common_dir}/lvgl/display.cpp"
    "${common_dir}/lvgl/general_services.cpp"
)
set(LAUNCHER_INCLUDES
    "."
    "${common_dir}"
)

if(CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT)
    list(APPEND LAUNCHER_SRCS
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_pages_common.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_smart_home_dashboard.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_rooms_hub.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_climate_air_hub.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_security_doorbell.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_appliances_media.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_minimalist_cards.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_page_system_settings.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_init.c"
        "../ui/layout/generated_7screen/jsonui_smart_home_launcher_flows.c"
        "../ui/layout/generated_7screen/jsonui_app_facade.c"
        "../ui/layout/generated_7screen/ui_handlers.c"
        "../user/app_hooks.cpp"
    )
    list(APPEND LAUNCHER_INCLUDES
        "../user"
        "../ui/layout/generated_7screen"
    )
else()
    list(APPEND LAUNCHER_SRCS
        "service_bridge.cpp"
        "storage_hal_stub.cpp"
        "../ui/launcher/panel_entity_source.cpp"
        "../ui/launcher/card_registry.cpp"
        "../ui/launcher/state_binder.cpp"
        "../ui/launcher/panel_launcher_host.cpp"
        "../ui/launcher/panel_aot_adapter.cpp"
        "../ui/launcher/cards/card_base.cpp"
        "../ui/launcher/cards/card_types.cpp"
        "../ui/launcher/cards/detail_stack.cpp"
        "../ui/launcher/cards/detail_page.cpp"
        "../ui/launcher/cards/config_page.cpp"
        "../ui/launcher/cards/action_sheet.cpp"
        "../ui/launcher/cards/room_sheet.cpp"
        "../ui/launcher/cards/panel_ui_context.cpp"
        "../ui/launcher/cards/registry.cpp"
        "../ui/theme/panel_theme.cpp"
        "../ui/theme/panel_theme_lvgl.cpp"
        "../ui/theme/fonts/panel_font_display.c"
        "../ui/theme/fonts/panel_font_title.c"
        "../ui/theme/fonts/panel_font_body.c"
        "../ui/theme/fonts/panel_font_label.c"
        "../ui/theme/fonts/panel_font_caption.c"
        "../ui/theme/fonts/panel_font_icon20.c"
        "../ui/theme/fonts/panel_font_icon28.c"
        "../ui/launcher/generated/panel_bindings_generated.c"
        "../ui/launcher/generated/panel_cards_generated.cpp"
        "../ui/layout/generated/jsonui_dashboard_pages.c"
        "../ui/layout/generated/jsonui_dashboard_init.c"
        "../ui/layout/generated/jsonui_app_facade.c"
        "../ui/layout/generated/ui_handlers.c"
    )
    list(APPEND LAUNCHER_INCLUDES
        "../ui/launcher"
        "../ui/launcher/cards"
        "../ui/theme"
        "../ui/launcher/generated"
        "../ui/layout/generated"
    )
endif()

idf_component_register(
    SRCS ${LAUNCHER_SRCS}
    INCLUDE_DIRS ${LAUNCHER_INCLUDES}
    REQUIRES
        brookesia_jsonui_aot
        brookesia_gui_interface
        brookesia_gui_lvgl
        brookesia_service_display
        brookesia_service_storage
        espressif__esp_board_manager
        brookesia_hal_adaptor
        espressif__esp_lvgl_adapter
        esp_timer
        esp_wifi
        esp_netif
        nvs_flash
)
target_compile_definitions(${COMPONENT_LIB} PRIVATE
    PANEL_LVGL_UI=1
    CONFIG_BROOKESIA_HAL_ADAPTOR_DISPLAY_LCD_PANEL_INIT_THREAD_CORE_ID=1
)
option(PANEL_PERF_TRACE "Log periodic PERF samples (frame cost + heap) every 5 s" OFF)
option(PANEL_SNAPSHOT_DUMP "Dump a base64 framebuffer snapshot over UART 8 s after boot (diagnostic; blocks LVGL while dumping)" OFF)
if(PANEL_SNAPSHOT_DUMP)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE PANEL_SNAPSHOT_DUMP=1)
endif()
if(PANEL_PERF_TRACE)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE PANEL_PERF_TRACE=1)
endif()
if(NOT CONFIG_SMART_HOME_LAUNCHER_7SCREEN_AOT)
    target_link_options(${COMPONENT_LIB} PRIVATE "-u" "launcher_kv_device_plugin")
endif()
