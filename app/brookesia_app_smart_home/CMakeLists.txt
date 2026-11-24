if(NOT CONFIG_BROOKESIA_APP_SMART_HOME_ENABLE)
    idf_component_register(INCLUDE_DIRS "." "include")
    return()
endif()

file(GLOB_RECURSE SRCS "${CMAKE_CURRENT_LIST_DIR}/src/*.cpp")

# Embed package/res/layout.json as a firmware fallback so the dashboard works
# even without a LittleFS override. Parsing happens once at app start.
set(SMART_HOME_LAYOUT_JSON "${CMAKE_CURRENT_LIST_DIR}/package/res/layout.json")
set(SMART_HOME_LAYOUT_GEN "${CMAKE_CURRENT_BINARY_DIR}/smart_home_default_layout.cpp")
add_custom_command(
    OUTPUT "${SMART_HOME_LAYOUT_GEN}"
    COMMAND ${PYTHON} "${CMAKE_CURRENT_LIST_DIR}/cmake/embed_layout.py"
            "${SMART_HOME_LAYOUT_JSON}" "${SMART_HOME_LAYOUT_GEN}"
    DEPENDS "${SMART_HOME_LAYOUT_JSON}" "${CMAKE_CURRENT_LIST_DIR}/cmake/embed_layout.py"
    COMMENT "Embedding Smart Home default layout.json"
    VERBATIM
)

idf_component_register(
    SRCS ${SRCS} "${SMART_HOME_LAYOUT_GEN}"
    INCLUDE_DIRS "." "include" "src"
)

target_compile_features(${COMPONENT_LIB} PUBLIC cxx_std_23)

if(TARGET gen_bmgr_codes)
    add_dependencies(${COMPONENT_LIB} gen_bmgr_codes)
endif()

target_link_libraries(${COMPONENT_LIB} PUBLIC "-u smart_home_provider_symbol")

# Stage the editable package onto LittleFS (override path
# /littlefs/apps/brookesia.json.smart_home/res/layout.json) for zero-code
# secondary development. Super's main CMakeLists picks up the stage target via
# the BROOKESIA_RUNTIME_APP_STAGE_TARGETS global property.
set(smart_home_package_id "brookesia.json.smart_home")
if(DEFINED BROOKESIA_SYSTEM_CORE_COMPONENT_DIR AND NOT "${BROOKESIA_SYSTEM_CORE_COMPONENT_DIR}" STREQUAL "")
    set(brookesia_system_core_dir "${BROOKESIA_SYSTEM_CORE_COMPONENT_DIR}")
else()
    idf_build_get_property(build_components BUILD_COMPONENTS)
    if("espressif__brookesia_system_core" IN_LIST build_components)
        idf_component_get_property(brookesia_system_core_dir espressif__brookesia_system_core COMPONENT_DIR)
    else()
        idf_component_get_property(brookesia_system_core_dir brookesia_system_core COMPONENT_DIR)
    endif()
endif()
include("${brookesia_system_core_dir}/cmake/runtime_app_stage.cmake")
brookesia_system_core_get_esp_runtime_app_stage_root(smart_home_stage_root)
brookesia_stage_runtime_app_package(
    PACKAGE_ID "${smart_home_package_id}"
    SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/package"
    STAGE_ROOT "${smart_home_stage_root}"
    NO_INDEX
)
