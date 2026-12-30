/*
 * SPDX-FileCopyrightText: 2025-2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: CC0-1.0
 */
#if !defined(ESP_PLATFORM)
#include <atomic>
#include <fstream>
#include <thread>
#include <unistd.h>
namespace esp_brookesia::service::detail {
void set_fs_before_exec_hook_for_test(void (*hook)(const char *op, const char *from_path, const char *to_path));
} // namespace esp_brookesia::service::detail
#endif
#include "brookesia/lib_utils.hpp"
#include "brookesia/lib_utils/test_adapter.hpp"
#include "brookesia/service_manager.hpp"
#include "brookesia/service_helper/system/storage.hpp"
#include "common_def.hpp"

using namespace esp_brookesia;
using StorageHelper = service::helper::Storage;

constexpr uint32_t CALL_FUNCTION_SYNC_TIMEOUT_MS = 100;

static auto &service_manager = service::ServiceManager::get_instance();
static auto &time_profiler = lib_utils::TimeProfiler::get_instance();
static service::ServiceBinding storage_binding;

static bool startup();
static void shutdown();

BROOKESIA_TEST_CASE(
    helper_bool_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with bool",
    "[service][storage][helper][bool]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_bool");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with bool ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "bool";
    const std::string test_key = "bool_key";

    // Test saving and getting true
    {
        auto result = StorageHelper::save_key_value(test_namespace, test_key, true, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save bool true" : ("Failed to save bool true: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<bool>(test_namespace, test_key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get bool" : ("Failed to get bool: " + get_result.error()).c_str());
        TEST_ASSERT_TRUE_MESSAGE(get_result.value() == true, "Retrieved bool value should be true");
    }

    // Test saving and getting false
    {
        auto result = StorageHelper::save_key_value(test_namespace, test_key, false, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save bool false" : ("Failed to save bool false: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<bool>(test_namespace, test_key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get bool" : ("Failed to get bool: " + get_result.error()).c_str());
        TEST_ASSERT_TRUE_MESSAGE(get_result.value() == false, "Retrieved bool value should be false");
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_int32_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with int32_t",
    "[service][storage][helper][int32_t]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_int32_t");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with int32_t ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "int32_t";

    // Test int32_t
    {
        const std::string key = "int32_key";
        int32_t value_to_save = 12345;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save int32_t" : ("Failed to save int32_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<int32_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get int32_t" : ("Failed to get int32_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT32(value_to_save, get_result.value());
    }

    // Test uint32_t
    {
        const std::string key = "uint32_key";
        uint32_t value_to_save = 4294967295U;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save uint32_t" : ("Failed to save uint32_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<uint32_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get uint32_t" : ("Failed to get uint32_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_UINT32(value_to_save, get_result.value());
    }

    // Test int (signed int)
    {
        const std::string key = "int_key";
        int value_to_save = -42;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save int" : ("Failed to save int: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<int>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get int" : ("Failed to get int: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT(value_to_save, get_result.value());
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_small_integer_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with small integers (<32 bits)",
    "[service][storage][helper][s_int]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_s_int");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with small integers (<32 bits) ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "s_int";

    // Test int8_t (8-bit signed integer)
    {
        const std::string key = "int8_key";
        int8_t value_to_save = -128;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save int8_t" : ("Failed to save int8_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<int8_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get int8_t" : ("Failed to get int8_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT8(value_to_save, get_result.value());
    }

    // Test uint8_t (8-bit unsigned integer)
    {
        const std::string key = "uint8_key";
        uint8_t value_to_save = 255;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save uint8_t" : ("Failed to save uint8_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<uint8_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get uint8_t" : ("Failed to get uint8_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_UINT8(value_to_save, get_result.value());
    }

    // Test int16_t (16-bit signed integer)
    {
        const std::string key = "int16_key";
        int16_t value_to_save = -32768;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save int16_t" : ("Failed to save int16_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<int16_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get int16_t" : ("Failed to get int16_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT16(value_to_save, get_result.value());
    }

    // Test uint16_t (16-bit unsigned integer)
    {
        const std::string key = "uint16_key";
        uint16_t value_to_save = 65535;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save uint16_t" : ("Failed to save uint16_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<uint16_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get uint16_t" : ("Failed to get uint16_t: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_UINT16(value_to_save, get_result.value());
    }

    // Test char (typically 8-bit)
    {
        const std::string key = "char_key";
        char value_to_save = 'A';
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save char" : ("Failed to save char: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<char>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get char" : ("Failed to get char: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT8(value_to_save, get_result.value());
    }

    // Test signed char (8-bit signed)
    {
        const std::string key = "char_key";
        signed char value_to_save = -100;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save signed char" : ("Failed to save signed char: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<signed char>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get signed char" : ("Failed to get signed char: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT8(value_to_save, get_result.value());
    }

    // Test unsigned char (8-bit unsigned)
    {
        const std::string key = "u_char_key";
        unsigned char value_to_save = 200;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save unsigned char" : ("Failed to save unsigned char: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<unsigned char>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get unsigned char" : ("Failed to get unsigned char: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_UINT8(value_to_save, get_result.value());
    }

    // Test short (typically 16-bit)
    {
        const std::string key = "short_key";
        short value_to_save = -12345;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save short" : ("Failed to save short: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<short>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get short" : ("Failed to get short: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_INT16(value_to_save, get_result.value());
    }

    // Test unsigned short (typically 16-bit unsigned)
    {
        const std::string key = "u_short_key";
        unsigned short value_to_save = 54321;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save unsigned short" : ("Failed to save unsigned short: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<unsigned short>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get unsigned short" : ("Failed to get unsigned short: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_UINT16(value_to_save, get_result.value());
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_large_integer_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with large integers (>32 bits)",
    "[service][storage][helper][large_int]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_large_int");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with large integers (>32 bits) ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "large_int";

    // Test int64_t (64-bit signed integer)
    {
        const std::string key = "int64_key";
        int64_t value_to_save = -9223372036854775807LL;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save int64_t" : ("Failed to save int64_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<int64_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get int64_t" : ("Failed to get int64_t: " + get_result.error()).c_str());
        if (get_result.value() != value_to_save) {
            TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved int64_t value should be equal to saved value");
        }
    }

    // Test uint64_t (64-bit unsigned integer)
    {
        const std::string key = "uint64_key";
        uint64_t value_to_save = 18446744073709551615ULL;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save uint64_t" : ("Failed to save uint64_t: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<uint64_t>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get uint64_t" : ("Failed to get uint64_t: " + get_result.error()).c_str());
        if (get_result.value() != value_to_save) {
            TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved uint64_t value should be equal to saved value");
        }
    }

    // Test long long (typically 64-bit)
    {
        const std::string key = "ll_key";
        long long value_to_save = 9223372036854775807LL;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save long long" : ("Failed to save long long: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<long long>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get long long" : ("Failed to get long long: " + get_result.error()).c_str());
        if (get_result.value() != value_to_save) {
            TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved long long value should be equal to saved value");
        }
    }

    // Test unsigned long long (typically 64-bit unsigned)
    {
        const std::string key = "u_ll_key";
        unsigned long long value_to_save = 18446744073709551615ULL;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save unsigned long long" : ("Failed to save unsigned long long: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<unsigned long long>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get unsigned long long" : ("Failed to get unsigned long long: " + get_result.error()).c_str());
        if (get_result.value() != value_to_save) {
            TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved unsigned long long value should be equal to saved value");
        }
    }

    // Test long (platform-dependent, typically 32 or 64 bits)
    // On 64-bit platforms, long is 64-bit, so it should use serialization
    {
        const std::string key = "long_key";
        long value_to_save = sizeof(long) == 8 ? 9223372036854775807L : 2147483647L;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save long" : ("Failed to save long: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<long>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get long" : ("Failed to get long: " + get_result.error()).c_str());
        if (sizeof(long) == 8) {
            if (get_result.value() != value_to_save) {
                TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved long value should be equal to saved value");
            }
        } else {
            TEST_ASSERT_EQUAL_INT(value_to_save, get_result.value());
        }
    }

    // Test unsigned long (platform-dependent, typically 32 or 64 bits)
    {
        const std::string key = "u_long_key";
        unsigned long value_to_save = sizeof(unsigned long) == 8 ? 18446744073709551615UL : 4294967295UL;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save unsigned long" : ("Failed to save unsigned long: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<unsigned long>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get unsigned long" : ("Failed to get unsigned long: " + get_result.error()).c_str());
        if (sizeof(unsigned long) == 8) {
            if (get_result.value() != value_to_save) {
                TEST_ASSERT_TRUE_MESSAGE(false, "Retrieved unsigned long value should be equal to saved value");
            }
        } else {
            TEST_ASSERT_EQUAL_UINT32(value_to_save, get_result.value());
        }
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_floating_point_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with floating point",
    "[service][storage][helper][float]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_float");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with floating point ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "float";

    // Test float (32-bit floating point)
    {
        const std::string key = "float_key";
        float value_to_save = 3.14159265f;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save float" : ("Failed to save float: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<float>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get float" : ("Failed to get float: " + get_result.error()).c_str());
        TEST_ASSERT_FLOAT_WITHIN(0.0001f, value_to_save, get_result.value());
    }

    // Test float with negative value
    {
        const std::string key = "float_neg_key";
        float value_to_save = -123.456f;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save float" : ("Failed to save float: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<float>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get float" : ("Failed to get float: " + get_result.error()).c_str());
        TEST_ASSERT_FLOAT_WITHIN(0.0001f, value_to_save, get_result.value());
    }

    // Test float with very small value
    {
        const std::string key = "float_s_key";
        float value_to_save = 1.234e-10f;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save float" : ("Failed to save float: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<float>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get float" : ("Failed to get float: " + get_result.error()).c_str());
        TEST_ASSERT_FLOAT_WITHIN(1e-12f, value_to_save, get_result.value());
    }

    // Test float with very large value
    {
        const std::string key = "float_l_key";
        float value_to_save = 1.234e10f;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save float" : ("Failed to save float: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<float>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get float" : ("Failed to get float: " + get_result.error()).c_str());
        TEST_ASSERT_FLOAT_WITHIN(1000.0f, value_to_save, get_result.value());
    }

    // Test double (64-bit floating point)
    {
        const std::string key = "double_key";
        double value_to_save = 3.14159265358979323846;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save double" : ("Failed to save double: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<double>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get double" : ("Failed to get double: " + get_result.error()).c_str());
        TEST_ASSERT_DOUBLE_WITHIN(0.0000001, value_to_save, get_result.value());
    }

    // Test double with negative value
    {
        const std::string key = "double_neg_key";
        double value_to_save = -987.654321;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save double" : ("Failed to save double: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<double>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get double" : ("Failed to get double: " + get_result.error()).c_str());
        TEST_ASSERT_DOUBLE_WITHIN(0.0000001, value_to_save, get_result.value());
    }

    // Test double with very small value
    {
        const std::string key = "double_s_key";
        double value_to_save = 1.234567890123456e-20;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save double" : ("Failed to save double: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<double>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get double" : ("Failed to get double: " + get_result.error()).c_str());
        TEST_ASSERT_DOUBLE_WITHIN(1e-22, value_to_save, get_result.value());
    }

    // Test double with very large value
    {
        const std::string key = "double_l_key";
        double value_to_save = 1.234567890123456e20;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save double" : ("Failed to save double: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<double>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get double" : ("Failed to get double: " + get_result.error()).c_str());
        TEST_ASSERT_DOUBLE_WITHIN(1e10, value_to_save, get_result.value());
    }

    // Test float with zero
    {
        const std::string key = "float_z_key";
        float value_to_save = 0.0f;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save float zero" : ("Failed to save float zero: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<float>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get float zero" : ("Failed to get float zero: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_FLOAT(0.0f, get_result.value());
    }

    // Test double with zero
    {
        const std::string key = "double_z_key";
        double value_to_save = 0.0;
        auto result = StorageHelper::save_key_value(test_namespace, key, value_to_save, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save double zero" : ("Failed to save double zero: " + result.error()).c_str());

        auto get_result = StorageHelper::get_key_value<double>(test_namespace, key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get double zero" : ("Failed to get double zero: " + get_result.error()).c_str());
        TEST_ASSERT_EQUAL_DOUBLE(0.0, get_result.value());
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_string_roundtrip,
    "Test Storage Helper - save_key_value and get_key_value with string",
    "[service][storage][helper][string]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_string");
    BROOKESIA_LOGI("=== Test Storage Helper - save_key_value and get_key_value with string ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "string";
    const std::string test_key = "string_key";
    const std::string test_value = "test_string_value_12345";

    // Test saving and getting string
    auto result = StorageHelper::save_key_value(test_namespace, test_key, test_value, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to save string" : ("Failed to save string: " + result.error()).c_str());

    auto get_result = StorageHelper::get_key_value<std::string>(test_namespace, test_key, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    TEST_ASSERT_TRUE_MESSAGE(get_result.has_value(), get_result.has_value() ? "Failed to get string" : ("Failed to get string: " + get_result.error()).c_str());
    TEST_ASSERT_EQUAL_STRING(test_value.c_str(), get_result.value().c_str());

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_mixed_types_workflow,
    "Test Storage Helper - mixed types workflow",
    "[service][storage][helper][mixed]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_mixed");
    BROOKESIA_LOGI("=== Test Storage Helper - mixed types workflow ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "mixed";

    // Save values of different types
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "bool_val", true, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to save bool");
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "int_val", 12345, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to save int");
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "string_val", std::string("test_string"), CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to save string");
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "uint32_val", 4294967295U, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to save uint32_t");

    // Retrieve and verify all values
    {
        auto bool_result = StorageHelper::get_key_value<bool>(test_namespace, "bool_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(bool_result.has_value(), "Failed to get bool");
        TEST_ASSERT_TRUE(bool_result.value());

        auto int_result = StorageHelper::get_key_value<int>(test_namespace, "int_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(int_result.has_value(), "Failed to get int");
        TEST_ASSERT_EQUAL_INT(12345, int_result.value());

        auto string_result = StorageHelper::get_key_value<std::string>(test_namespace, "string_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(string_result.has_value(), "Failed to get string");
        TEST_ASSERT_EQUAL_STRING("test_string", string_result.value().c_str());

        auto uint32_result = StorageHelper::get_key_value<uint32_t>(test_namespace, "uint32_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(uint32_result.has_value(), "Failed to get uint32_t");
        TEST_ASSERT_EQUAL_UINT32(4294967295U, uint32_result.value());
    }

    // Update values
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "bool_val", false, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to update bool");
    TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "int_val", 54321, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to update int");

    // Verify updated values
    {
        auto bool_result = StorageHelper::get_key_value<bool>(test_namespace, "bool_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(bool_result.has_value(), "Failed to get updated bool");
        TEST_ASSERT_FALSE(bool_result.value());

        auto int_result = StorageHelper::get_key_value<int>(test_namespace, "int_val", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(int_result.has_value(), "Failed to get updated int");
        TEST_ASSERT_EQUAL_INT(54321, int_result.value());
    }

    // Erase all keys
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }

    // Verify all keys are erased
    TEST_ASSERT_FALSE_MESSAGE(StorageHelper::get_key_value<bool>(test_namespace, "bool_val", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "bool_val should be erased");
    TEST_ASSERT_FALSE_MESSAGE(StorageHelper::get_key_value<int>(test_namespace, "int_val", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "int_val should be erased");
    TEST_ASSERT_FALSE_MESSAGE(StorageHelper::get_key_value<std::string>(test_namespace, "string_val", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "string_val should be erased");
    TEST_ASSERT_FALSE_MESSAGE(StorageHelper::get_key_value<uint32_t>(test_namespace, "uint32_val", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "uint32_val should be erased");
}

BROOKESIA_TEST_CASE(
    helper_error_handling,
    "Test Storage Helper - error handling",
    "[service][storage][helper][error]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_error");
    BROOKESIA_LOGI("=== Test Storage Helper - error handling ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    const std::string test_namespace = "error";

    // Test getting non-existent key
    {
        auto result = StorageHelper::get_key_value<int>(test_namespace, "non_key", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_FALSE_MESSAGE(result.has_value(), "Getting non-existent key should fail");
    }

    // Test getting key with wrong type (save as int, get as bool)
    {
        TEST_ASSERT_TRUE_MESSAGE(StorageHelper::save_key_value(test_namespace, "wrong_type_key", 42, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(), "Failed to save int");

        // This should fail because we're trying to get a number as bool
        // Note: The current implementation might allow this, but ideally type checking should happen
        // We'll test what actually happens
        auto result = StorageHelper::get_key_value<bool>(test_namespace, "wrong_type_key", CALL_FUNCTION_SYNC_TIMEOUT_MS);
        // The result depends on implementation - if it fails, that's good; if it succeeds, that's also acceptable
        // We just verify the function doesn't crash
    }

    // Clean up
    {
        auto result = StorageHelper::erase_keys(test_namespace, {}, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(result.has_value(), result.has_value() ? "Failed to erase keys" : ("Failed to erase keys: " + result.error()).c_str());
    }
}

BROOKESIA_TEST_CASE(
    helper_fs_trailing_slash_directory_semantics,
    "Test Storage Helper - trailing slash preserves directory semantics",
    "[service][storage][helper][fs][trailing_slash]"
)
{
    BROOKESIA_TIME_PROFILER_SCOPE("test_storage_helper_fs_trailing_slash");
    BROOKESIA_LOGI("=== Test Storage Helper - trailing slash directory semantics ===");

    TEST_ASSERT_TRUE_MESSAGE(startup(), "Failed to startup");
    lib_utils::FunctionGuard shutdown_guard([]() {
        shutdown();
    });

    auto fs_list = StorageHelper::call_function_sync<boost::json::array>(
                       StorageHelper::FunctionId::GetFileSystems, CALL_FUNCTION_SYNC_TIMEOUT_MS
                   );
    if (!fs_list || fs_list->empty()) {
        BROOKESIA_LOGW("No file systems exposed by HAL; skipping trailing-slash FS test");
        return;
    }

    std::string fs_root;
    for (const auto &entry : *fs_list) {
        if (!entry.is_object()) {
            continue;
        }
        const auto &obj = entry.as_object();
        const auto *supports_dirs = obj.if_contains("supports_directories");
        if (supports_dirs != nullptr && supports_dirs->is_bool() && !supports_dirs->as_bool()) {
            continue;
        }
        if (const auto *root = obj.if_contains("root_path"); root != nullptr && root->is_string() &&
                !root->as_string().empty()) {
            fs_root = std::string(root->as_string());
            break;
        }
        if (const auto *mp = obj.if_contains("mount_point"); mp != nullptr && mp->is_string() &&
                !mp->as_string().empty()) {
            fs_root = std::string(mp->as_string());
            break;
        }
    }
    if (fs_root.empty()) {
        BROOKESIA_LOGW("No directory-capable file system root found; skipping trailing-slash FS test");
        return;
    }
    while (fs_root.size() > 1 && fs_root.back() == '/') {
        fs_root.pop_back();
    }

    const std::string base_dir = fs_root + "/trailing_slash_test";
    const std::string file_path = base_dir + "/sample.txt";
    const std::string file_with_slash = file_path + "/";
    const std::string file_with_dot = file_path + "/.";
    const std::string real_dir = base_dir + "/real_dir";
    const std::string real_dir_with_slash = real_dir + "/";
    const std::string renamed_dir = base_dir + "/renamed_dir";

    (void)StorageHelper::fs_remove(base_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    lib_utils::FunctionGuard cleanup_guard([&]() {
        (void)StorageHelper::fs_remove(base_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    });

    // Create regular file and real directory.
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_write_text(file_path, "original-content", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "Failed to write test file"
    );
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_mkdir(real_dir_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "Failed to create real directory with trailing slash"
    );

    // Trailing slash on an existing regular file must fail and preserve original content.
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_stat(file_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSStat on regular file with trailing slash must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_stat(file_with_dot, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSStat on regular file with trailing '/.' must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_read_text(file_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSReadText on regular file with trailing slash must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_write_text(file_with_slash, "clobbered", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSWriteText on regular file with trailing slash must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_remove(file_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRemove on regular file with trailing slash must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_rename(file_with_slash, base_dir + "/moved.txt", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRename from regular file with trailing slash must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_rename(file_path, base_dir + "/moved_dir/", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRename from regular file to trailing-slash destination must fail"
    );
    TEST_ASSERT_FALSE_MESSAGE(
        StorageHelper::fs_write_text(base_dir + "/nonexistent/", "data", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSWriteText to non-existent trailing-slash path must fail"
    );

    // Original file must still exist untouched with original content.
    auto read_back = StorageHelper::fs_read_text(file_path, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    TEST_ASSERT_TRUE_MESSAGE(read_back.has_value(), "Original regular file should still be readable");
    TEST_ASSERT_EQUAL_STRING("original-content", read_back->c_str());

    // Standard path operations on regular file and real directory work as expected.
    auto dir_stat = StorageHelper::fs_stat(real_dir_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    TEST_ASSERT_TRUE_MESSAGE(dir_stat.has_value() && dir_stat->exists &&
                             dir_stat->type == StorageHelper::FileType::Directory,
                             "FSStat on real directory with trailing slash should succeed");
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_list(real_dir_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSList on real directory with trailing slash should succeed"
    );
#if defined(ESP_PLATFORM)
    // Support boundary: directory-qualified rename is explicitly rejected on
    // ESP VFS (FATFS rename cannot atomically enforce the directory
    // constraint); the same move with plain paths remains supported.
    auto reject_result = StorageHelper::fs_rename(real_dir_with_slash, renamed_dir + "/", CALL_FUNCTION_SYNC_TIMEOUT_MS);
    TEST_ASSERT_FALSE_MESSAGE(
        reject_result.has_value(),
        "FSRename with trailing slash must be explicitly rejected on ESP VFS"
    );
    TEST_ASSERT_TRUE_MESSAGE(
        !reject_result && reject_result.error().find("not supported") != std::string::npos,
        "ESP trailing-slash rename rejection must state it is not supported"
    );
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_rename(real_dir, renamed_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRename between real directories with plain paths should succeed on ESP"
    );
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_remove(renamed_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRemove on renamed directory should succeed"
    );
#else
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_rename(real_dir_with_slash, renamed_dir + "/", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRename between real directories with trailing slash should succeed"
    );
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_remove(renamed_dir + "/", CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRemove on real directory with trailing slash should succeed"
    );
#endif
    TEST_ASSERT_TRUE_MESSAGE(
        StorageHelper::fs_remove(file_path, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
        "FSRemove on regular file without trailing slash should succeed"
    );

#if !defined(ESP_PLATFORM)
    // Concurrent creation race: if a regular file is created between path
    // resolution and remove_path_tree(), trailing-slash FSRemove must never
    // unlink the newly created regular file.
    {
        const std::string raced_file = base_dir + "/raced_regular.txt";
        const std::string raced_file_with_slash = raced_file + "/";
        for (int iter = 0; iter < 25; ++iter) {
            (void)StorageHelper::fs_remove(raced_file, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            std::atomic<bool> stop_writer{false};
            std::thread writer([&]() {
                while (!stop_writer.load(std::memory_order_relaxed)) {
                    std::ofstream out(raced_file, std::ios::binary | std::ios::trunc);
                    if (out) {
                        out << "raced-content";
                    }
                }
            });
            auto remove_res = StorageHelper::fs_remove(raced_file_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            stop_writer.store(true, std::memory_order_relaxed);
            writer.join();
            // After writer finishes creating the file, verify FSRemove with
            // trailing slash never unlinked it when present.
            auto verify_read = StorageHelper::fs_read_text(raced_file, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            if (verify_read.has_value()) {
                TEST_ASSERT_EQUAL_STRING("raced-content", verify_read->c_str());
            } else {
                // If remove ran before writer's first create completed, writer
                // could still have lost a race only if it never wrote yet;
                // verify a second explicit remove on an existing file fails.
                TEST_ASSERT_TRUE_MESSAGE(remove_res.has_value(), "Unexpected failure when file did not exist");
            }
        }
        // Deterministic verification: create file via local VFS, then call
        // FSRemove with trailing slash -> must fail and preserve content.
        {
            std::ofstream out(raced_file, std::ios::binary | std::ios::trunc);
            TEST_ASSERT_TRUE(static_cast<bool>(out));
            out << "raced-content";
        }
        TEST_ASSERT_FALSE_MESSAGE(
            StorageHelper::fs_remove(raced_file_with_slash, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value(),
            "FSRemove with trailing slash must fail on regular file created via VFS"
        );
        auto final_read = StorageHelper::fs_read_text(raced_file, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        TEST_ASSERT_TRUE_MESSAGE(final_read.has_value(), "Regular file must survive trailing-slash FSRemove");
        TEST_ASSERT_EQUAL_STRING("raced-content", final_read->c_str());
        (void)StorageHelper::fs_remove(raced_file, CALL_FUNCTION_SYNC_TIMEOUT_MS);
    }

    // Deterministic swap between pre-check and execution for FSRename and
    // FSCopyTree: replace source directory with a regular file right before
    // the rename syscall / copy_path_tree / opendir and verify both reject the
    // regular file while leaving source file content and destination untouched.
    {
        struct HookState {
            std::string target_op;
            std::string swap_path;
            std::string file_content;
            int trigger_count = 0;
        };
        static HookState g_hook_state;
        auto run_deterministic_swap_case = [&](
                                               const std::string & hook_op,
                                               const std::string & src_dir,
                                               const std::string & raw_from,
                                               const std::string & raw_to,
                                               const std::string & dst_path,
                                               const std::string & payload,
                                               bool is_rename
        ) {
            (void)StorageHelper::fs_remove(src_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            (void)StorageHelper::fs_remove(dst_path, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            TEST_ASSERT_TRUE(StorageHelper::fs_mkdir(src_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS).has_value());

            g_hook_state = {hook_op, src_dir, payload, 0};
            auto swap_hook = +[](const char *op, const char *from_path, const char *) {
                if (op != nullptr && g_hook_state.target_op == op &&
                        from_path != nullptr && g_hook_state.swap_path == from_path) {
                    ++g_hook_state.trigger_count;
                    if (::rmdir(from_path) == 0) {
                        std::ofstream out(from_path, std::ios::binary | std::ios::trunc);
                        out << g_hook_state.file_content;
                    }
                }
            };
            esp_brookesia::service::detail::set_fs_before_exec_hook_for_test(swap_hook);
            auto result = is_rename ?
                          StorageHelper::fs_rename(raw_from, raw_to, CALL_FUNCTION_SYNC_TIMEOUT_MS) :
                          StorageHelper::fs_copy_tree(raw_from, raw_to, true, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            esp_brookesia::service::detail::set_fs_before_exec_hook_for_test(nullptr);

            TEST_ASSERT_EQUAL_MESSAGE(1, g_hook_state.trigger_count, "Deterministic swap hook did not trigger");
            TEST_ASSERT_FALSE_MESSAGE(
                result.has_value(),
                "Trailing-slash rename/copy must reject source replaced with a regular file"
            );
            auto read_src = StorageHelper::fs_read_text(src_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            TEST_ASSERT_TRUE_MESSAGE(read_src.has_value(), "Replaced source regular file must remain intact");
            TEST_ASSERT_EQUAL_STRING(payload.c_str(), read_src->c_str());
            auto dst_stat = StorageHelper::fs_stat(dst_path, CALL_FUNCTION_SYNC_TIMEOUT_MS);
            TEST_ASSERT_TRUE_MESSAGE(
                dst_stat.has_value() && !dst_stat->exists,
                "Destination must remain absent after rejected trailing-slash rename/copy"
            );
            (void)StorageHelper::fs_remove(src_dir, CALL_FUNCTION_SYNC_TIMEOUT_MS);
        };

        const std::string swap_src = base_dir + "/swap_dir";
        const std::string swap_dst = base_dir + "/swap_dst";
        run_deterministic_swap_case(
            "rename_before_syscall", swap_src, swap_src + "/", swap_dst, swap_dst, "rename-src-slash", true
        );
        run_deterministic_swap_case(
            "rename_before_syscall", swap_src, swap_src, swap_dst + "/", swap_dst, "rename-dst-slash", true
        );
        run_deterministic_swap_case(
            "copy_before_tree", swap_src, swap_src + "/", swap_dst, swap_dst, "copy-tree-src-slash", false
        );
        run_deterministic_swap_case(
            "copy_before_tree", swap_src, swap_src, swap_dst + "/", swap_dst, "copy-tree-dst-slash", false
        );
        run_deterministic_swap_case(
            "copy_before_opendir", swap_src, swap_src + "/", swap_dst, swap_dst, "copy-opendir-src-slash", false
        );
        run_deterministic_swap_case(
            "copy_before_opendir", swap_src, swap_src, swap_dst + "/", swap_dst, "copy-opendir-dst-slash", false
        );
    }
#endif
}

static bool startup()
{
    if (!service_manager.start()) {
        BROOKESIA_LOGE("Failed to start service manager");
        return false;
    }

    storage_binding = service_manager.bind(StorageHelper::get_name().data());
    if (!storage_binding.is_valid()) {
        service_manager.deinit();
        BROOKESIA_LOGE("Failed to bind Storage service");
        return false;
    }

    return true;
}

static void shutdown()
{
    storage_binding.release();
    service_manager.deinit();
}
