# P3 M5-1: minimal WASM kernel build (LVGL 9.5 under Emscripten).
#
# Recipe from the browser preview design notes, section 3: stack 16 MB / initial memory 64 MB.
# The display is a plain in-memory RGB565 buffer; JavaScript reads it back
# through exported memory and paints a canvas (no SDL dependency on the
# browser path).
#
# M5-1b+: the native gui_interface pipeline (parser/Document/IBackend) is
# compiled in behind BROOKESIA_WASM_RUNTIME=ON so the browser preview runs
# the platform runtime. The platform tree already carries EMSCRIPTEN branches
# (gui_interface wasm_shims, gui_lvgl port/wasm, hal_wasm); Boost.JSON is
# supplied header-only through boost_json_src.cpp because the wasm build has
# no precompiled Boost library.
cmake_minimum_required(VERSION 3.16)

if(POLICY CMP0144)
    cmake_policy(SET CMP0144 NEW)
endif()

project(brookesia_jsonui_wasm LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

get_filename_component(BROOKESIA_WASM_ROOT "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)

set(BROOKESIA_WASM_LVGL_DIR
    "${CMAKE_CURRENT_LIST_DIR}/../../../esp-brookesia-toolkit/simulator/components/lvgl"
    CACHE PATH "LVGL 9.5 source tree")
set(BROOKESIA_WASM_LV_CONF "${CMAKE_CURRENT_LIST_DIR}/lv_conf.h"
    CACHE FILEPATH "lv_conf.h for the wasm kernel (derived from the golden host config)")
set(BROOKESIA_WASM_BOOST_INCLUDE "/opt/boost-1.87/include"
    CACHE PATH "Boost headers for the Boost.JSON header-only build")
set(BROOKESIA_WASM_WIDTH 1024 CACHE STRING "Canvas width")
set(BROOKESIA_WASM_HEIGHT 600 CACHE STRING "Canvas height")
option(BROOKESIA_WASM_RUNTIME "Compile the native gui_interface pipeline in" OFF)

if(NOT EXISTS "${BROOKESIA_WASM_LVGL_DIR}/CMakeLists.txt")
    message(FATAL_ERROR "BROOKESIA_WASM_LVGL_DIR is not an LVGL tree: ${BROOKESIA_WASM_LVGL_DIR}")
endif()
if(BROOKESIA_WASM_RUNTIME AND NOT EXISTS "${BROOKESIA_WASM_BOOST_INCLUDE}/boost/json/src.hpp")
    message(FATAL_ERROR "BROOKESIA_WASM_BOOST_INCLUDE lacks boost/json/src.hpp: ${BROOKESIA_WASM_BOOST_INCLUDE}")
endif()

set(LV_BUILD_CONF_PATH "${BROOKESIA_WASM_LV_CONF}" CACHE FILEPATH "" FORCE)
set(CONFIG_LV_BUILD_DEMOS OFF CACHE BOOL "" FORCE)
set(CONFIG_LV_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)

if(BROOKESIA_WASM_RUNTIME)
    # Boost.Thread headers require threading support; the wasm runtime path
    # only instantiates header-only types (mutex/lock_guard/future), while
    # the task scheduler uses the upstream single-thread wasm shim. Set the
    # option before any add_subdirectory so every platform component sees the
    # same threading configuration as the host build.
    add_compile_options(-pthread --use-port=sdl2 -sUSE_FREETYPE=1)
    add_link_options(-pthread -sPTHREAD_POOL_SIZE=2 --use-port=sdl2 -sUSE_FREETYPE=1)
    add_compile_definitions(BROOKESIA_SIMULATOR_USE_FREETYPE=1)
    # The wasm runtime only uses header-only Boost.Thread types; interruption
    # support is the one piece that lives in the precompiled library, so it is
    # switched off (single-threaded semantics are preserved). Boost.Chrono is
    # used header-only as well; the future error category is provided by
    # boost_thread_shim.cpp.
    add_compile_definitions(BOOST_THREAD_DONT_PROVIDE_INTERRUPTIONS BOOST_CHRONO_HEADER_ONLY)
endif()

add_subdirectory(${BROOKESIA_WASM_LVGL_DIR} ${CMAKE_BINARY_DIR}/lvgl)
get_filename_component(lvgl_parent "${BROOKESIA_WASM_LVGL_DIR}" DIRECTORY)
target_include_directories(lvgl PUBLIC ${lvgl_parent})

if(BROOKESIA_WASM_RUNTIME)
    set(BROOKESIA_BUILD_LIB_UTILS ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_HAL_INTERFACE ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_HAL_WASM ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_SERVICE_MANAGER ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_SERVICE_HELPER ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_GUI_INTERFACE ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_GUI_LVGL ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_JSONUI_AOT ON CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_SERVICE_STORAGE OFF CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_SYSTEM_CORE OFF CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_SYSTEM_SUPER OFF CACHE BOOL "" FORCE)
    set(BROOKESIA_BUILD_ALL_APPS OFF CACHE BOOL "" FORCE)

    add_library(brookesia_wasm_boost_json STATIC boost_json_src.cpp boost_thread_shim.cpp)
    target_include_directories(brookesia_wasm_boost_json PUBLIC "${BROOKESIA_WASM_BOOST_INCLUDE}")
    target_compile_definitions(brookesia_wasm_boost_json PUBLIC BOOST_JSON_NO_LIB)

    # The host build gets Boost include dirs from find_package(Boost) on every
    # component; mirror that globally for the wasm build (header-only usage).
    include_directories(${BROOKESIA_WASM_BOOST_INCLUDE})

    add_subdirectory(${BROOKESIA_WASM_ROOT} ${CMAKE_BINARY_DIR}/esp-brookesia)
    # The platform wasm branch skips the precompiled Boost::json; supply the
    # header-only build to the gui_interface and its consumers.
    if(TARGET brookesia_gui_interface_impl)
        target_link_libraries(brookesia_gui_interface_impl PUBLIC brookesia_wasm_boost_json)
    endif()
endif()

add_executable(jsonui_wasm main.cpp)
target_compile_features(jsonui_wasm PRIVATE cxx_std_23)
target_compile_definitions(jsonui_wasm PRIVATE
    BROOKESIA_WASM_WIDTH=${BROOKESIA_WASM_WIDTH}
    BROOKESIA_WASM_HEIGHT=${BROOKESIA_WASM_HEIGHT}
)
target_link_libraries(jsonui_wasm PRIVATE lvgl)
if(BROOKESIA_WASM_RUNTIME)
    target_link_libraries(jsonui_wasm PRIVATE
        brookesia::gui_lvgl brookesia::gui_interface brookesia::jsonui_aot
    )
    target_compile_definitions(jsonui_wasm PRIVATE BROOKESIA_WASM_RUNTIME=1)
endif()

set(BROOKESIA_WASM_EXPORTED_FUNCTIONS
    _jsonui_wasm_abi_version
    _jsonui_wasm_init
    _jsonui_wasm_frame
    _jsonui_wasm_buffer
    _jsonui_wasm_width
    _jsonui_wasm_height
    _jsonui_wasm_input_pointer
    _jsonui_wasm_input_key
    _jsonui_wasm_input_scroll
    _jsonui_wasm_input_reset
    _malloc
    _free
)
if(BROOKESIA_WASM_RUNTIME)
    list(APPEND BROOKESIA_WASM_EXPORTED_FUNCTIONS
        _jsonui_wasm_runtime_load
        _jsonui_wasm_runtime_load_json
        _jsonui_wasm_runtime_register_font
        _jsonui_wasm_runtime_register_theme
        _jsonui_wasm_runtime_dump
        _jsonui_wasm_runtime_active_screen
        _jsonui_wasm_runtime_binding_subjects
        _jsonui_wasm_runtime_set_binding
        _jsonui_wasm_runtime_register_i18n
        _jsonui_wasm_runtime_set_language
        _jsonui_wasm_runtime_i18n_state
        _jsonui_wasm_last_error
        _jsonui_wasm_bench
    )
endif()
string(JOIN "," BROOKESIA_WASM_EXPORTED_FUNCTIONS_CSV ${BROOKESIA_WASM_EXPORTED_FUNCTIONS})

set(BROOKESIA_WASM_LINK_FLAGS
    "-sSTACK_SIZE=16MB"
    "-sINITIAL_MEMORY=64MB"
    "-sALLOW_MEMORY_GROWTH=1"
    "-sEXPORTED_RUNTIME_METHODS=[ccall,cwrap,HEAPU8,FS,UTF8ToString]"
    "-sEXPORTED_FUNCTIONS=[${BROOKESIA_WASM_EXPORTED_FUNCTIONS_CSV}]"
    "-sEXIT_RUNTIME=0"
    "-sFORCE_FILESYSTEM=1"
    "-sUSE_FREETYPE=1"
    CACHE STRING "" FORCE)
target_link_options(jsonui_wasm PRIVATE ${BROOKESIA_WASM_LINK_FLAGS})
