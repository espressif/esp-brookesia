#
# ESP Platform
#
# Optional validator: excluding the TU saves flash; call sites degrade to a
# default-constructed (successful) ValidationResult via macro_configs.h.
# Must run before idf_component_register consumes COMPONENT_SRCS_CPP.
if(CONFIG_BROOKESIA_GUI_INTERFACE_ENABLE_VALIDATOR)
    list(REMOVE_ITEM COMPONENT_SRCS_CPP ${COMPONENT_SRC_DIR}/validator_stub.cpp)
else()
    list(REMOVE_ITEM COMPONENT_SRCS_CPP ${COMPONENT_SRC_DIR}/validator.cpp)
endif()

idf_component_register(
    SRCS ${COMPONENT_SRCS_C} ${COMPONENT_SRCS_CPP}
    INCLUDE_DIRS ${COMPONENT_INCLUDE_DIRS}
    PRIV_INCLUDE_DIRS ${COMPONENT_PRIVATE_INCLUDE_DIRS}
    REQUIRES ${COMPONENT_REQUIRES}
)

include(package_manager)
cu_pkg_define_version(${COMPONENT_DIR})

# ESP-IDF profile: compile without C++ exceptions. Keep RTTI enabled so public
# polymorphic types (e.g. MemoryDataStore : public IDataStore) still emit
# typeinfo for downstream RTTI callers. The parser/runtime are
# std::expected/error_code based throughout; with exceptions disabled,
# out-of-memory during document load aborts instead of returning an error.
if(CONFIG_BROOKESIA_GUI_INTERFACE_NO_EXCEPTIONS)
    target_compile_options(${COMPONENT_LIB} PRIVATE -fno-exceptions)
endif()
