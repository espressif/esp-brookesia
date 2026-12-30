#
# ESP Platform
#
idf_component_register(
    SRCS ${COMPONENT_SRCS_C} ${COMPONENT_SRCS_CPP}
    INCLUDE_DIRS ${COMPONENT_INCLUDE_DIRS}
    PRIV_INCLUDE_DIRS ${COMPONENT_PRIVATE_INCLUDE_DIRS}
    REQUIRES ${COMPONENT_REQUIRES}
    PRIV_REQUIRES ${COMPONENT_PRIV_REQUIRES}
)

# ESP-IDF profile: compile without C++ exceptions (no try/catch in this
# component's ESP sources; error paths are ESP_ERR based). Keep RTTI enabled so
# public polymorphic types (e.g. service::Device : public ServiceBase) retain
# typeinfo for RTTI callers.
if(CONFIG_BROOKESIA_SERVICE_DEVICE_NO_EXCEPTIONS)
    target_compile_options(${COMPONENT_LIB} PRIVATE -fno-exceptions)
endif()

if(CONFIG_BROOKESIA_SERVICE_DEVICE_ENABLE_AUTO_REGISTER)
    set(BROOKESIA_SERVICE_DEVICE_PLUGIN_SYMBOL service_device_symbol)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE
        BROOKESIA_SERVICE_DEVICE_PLUGIN_SYMBOL=${BROOKESIA_SERVICE_DEVICE_PLUGIN_SYMBOL}
    )
    target_link_libraries(${COMPONENT_LIB} PRIVATE "-u ${BROOKESIA_SERVICE_DEVICE_PLUGIN_SYMBOL}")
endif()

include(package_manager)
cu_pkg_define_version(${COMPONENT_DIR})
