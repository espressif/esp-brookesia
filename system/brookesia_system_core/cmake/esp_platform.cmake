#
# ESP Platform
#
# Always declare mbedtls for release verify on ESP-IDF (see package_release_verify.cpp).
if(NOT CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    list(REMOVE_ITEM COMPONENT_SRCS_CPP "${COMPONENT_SRC_DIR}/system/gsp_shell_dark.cpp")
endif()
set(_brookesia_system_core_esp_requires ${COMPONENT_REQUIRES})
list(APPEND _brookesia_system_core_esp_requires mbedtls)
if(CONFIG_BROOKESIA_SYSTEM_CORE_ENABLE_USB_BRIDGE)
    list(APPEND _brookesia_system_core_esp_requires brookesia_service_usb)
endif()

idf_component_register(
    SRCS ${COMPONENT_SRCS_C} ${COMPONENT_SRCS_CPP}
    INCLUDE_DIRS ${COMPONENT_INCLUDE_DIRS}
    PRIV_INCLUDE_DIRS ${COMPONENT_PRIVATE_INCLUDE_DIRS}
    REQUIRES ${_brookesia_system_core_esp_requires}
)

target_compile_features(${COMPONENT_LIB} PUBLIC cxx_std_23)

# ESP-IDF profile: compile without C++ exceptions (expected/error_code based
# APIs throughout; see system/gui.cpp and private/system/impl.hpp). RTTI stays
# enabled because public polymorphic bases (System, IApp, IAppProvider) declare
# out-of-line virtual key functions whose typeinfo is referenced by RTTI-enabled
# downstream app/system subclasses.
if(CONFIG_BROOKESIA_SYSTEM_CORE_NO_EXCEPTIONS)
    target_compile_options(${COMPONENT_LIB} PRIVATE -fno-exceptions)
endif()

if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    # The GSP scene-update cache in gui.cpp still catches bad_alloc; keep
    # exception handling for that translation unit in GSP builds.
    set_source_files_properties(${COMPONENT_SRC_DIR}/system/gui.cpp
        PROPERTIES COMPILE_OPTIONS "-fexceptions")
endif()

if(CONFIG_BROOKESIA_SYSTEM_CORE_ENABLE_PACKAGE_RELEASE_VERIFY)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BROOKESIA_SYSTEM_CORE_HAVE_PACKAGE_RELEASE_VERIFY=1)
endif()

if(CONFIG_BROOKESIA_SYSTEM_CORE_ENABLE_PACKAGE_PAYLOAD_ENCRYPTION)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE BROOKESIA_SYSTEM_CORE_HAVE_PACKAGE_PAYLOAD_ENCRYPTION=1)
endif()

if(CONFIG_BROOKESIA_GUI_BACKEND_GSP)
    if(NOT COMMAND brookesia_gsp_add_bundle)
        message(FATAL_ERROR "brookesia_gui_gsp bundle helper is unavailable")
    endif()
    gsp_enable_freetype()
    # Scene resolution follows the board, mirroring the perf_eval carrier's
    # corpus switch: the S31 Korvo1 board runs the 800x480 rescaled copies
    # (generated from these same sources by perf_eval's gen_s31_scenes.py), so
    # the framework shell session renders at the panel's native size instead of
    # crashing on out-of-bounds geometry.
    if(CONFIG_ESP_BOARD_ESP32_S31_KORVO1)
        set(super_shell_suffix "_800")
    else()
        set(super_shell_suffix "_1024")
    endif()
    set(super_shell_scenes
        "${COMPONENT_DIR}/gsp/super_launcher${super_shell_suffix}.json"
        "${COMPONENT_DIR}/gsp/super_keyboard${super_shell_suffix}.json"
        "${COMPONENT_DIR}/gsp/super_dialog${super_shell_suffix}.json"
    )
    brookesia_gsp_prepare_theme(super_shell_light_scenes light ${super_shell_scenes})
    brookesia_gsp_prepare_theme(super_shell_dark_scenes dark ${super_shell_scenes})
    brookesia_gsp_add_bundle(${COMPONENT_LIB}
        SCENES ${super_shell_light_scenes}
        PIXEL_FORMAT rgb565
        SYMBOL super_shell
    )
    if(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES)
        brookesia_gsp_compress_bundle(${COMPONENT_LIB} SYMBOL super_shell)
    endif()
    brookesia_gsp_add_bundle(${COMPONENT_LIB}
        SCENES ${super_shell_dark_scenes}
        PIXEL_FORMAT rgb565
        SYMBOL super_shell_dark
    )
    if(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES)
        brookesia_gsp_compress_bundle(${COMPONENT_LIB} SYMBOL super_shell_dark)
    endif()
endif()

include(package_manager)
cu_pkg_define_version(${COMPONENT_DIR})
