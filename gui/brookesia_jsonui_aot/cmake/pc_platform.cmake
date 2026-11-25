#
# PC Platform
#
if(NOT TARGET lvgl)
    message(FATAL_ERROR "brookesia_jsonui_aot requires an existing lvgl target")
endif()

set(COMPONENT_LIB brookesia_jsonui_aot_impl)

add_library(${COMPONENT_LIB} STATIC
    ${COMPONENT_SRCS_C}
    ${COMPONENT_SRCS_CPP}
)

target_compile_features(${COMPONENT_LIB} PUBLIC cxx_std_23)
target_include_directories(${COMPONENT_LIB}
    PUBLIC
        ${COMPONENT_INCLUDE_DIRS}
    PRIVATE
        ${COMPONENT_PRIVATE_INCLUDE_DIRS}
)
target_link_libraries(${COMPONENT_LIB}
    PUBLIC
        lvgl
        brookesia::lib_utils
)

if(DEFINED BROOKESIA_JSONUI_AOT_PC_COMPILE_OPTIONS AND
    NOT "${BROOKESIA_JSONUI_AOT_PC_COMPILE_OPTIONS}" STREQUAL "")
    target_compile_options(${COMPONENT_LIB}
        PRIVATE
            ${BROOKESIA_JSONUI_AOT_PC_COMPILE_OPTIONS}
    )
endif()

add_library(brookesia::jsonui_aot ALIAS ${COMPONENT_LIB})
