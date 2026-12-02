/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Minimal host Storage/Device services for app_model_test. SystemCore binds a
 * hard "Storage" dependency at init(); on host nothing auto-registers it, so the
 * test must provide a filesystem-backed service (same contract as the
 * system_core host_test integration harness). No fault injection is needed here.
 */
#pragma once

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "boost/json.hpp"
#include "brookesia/service_helper/system/device.hpp"
#include "brookesia/service_helper/system/storage.hpp"
#include "brookesia/service_manager.hpp"

namespace app_model_host {

using esp_brookesia::service::FunctionParameterMap;
using esp_brookesia::service::FunctionResult;
using esp_brookesia::service::FunctionSchema;
using esp_brookesia::service::FunctionValue;
using esp_brookesia::service::RawBuffer;
using esp_brookesia::service::ServiceBase;
using esp_brookesia::service::ServiceManager;
using DeviceHelper = esp_brookesia::service::helper::Device;
using StorageHelper = esp_brookesia::service::helper::Storage;
using FunctionHandlerMap = ServiceBase::FunctionHandlerMap;

template <typename T>
const T *get_parameter(const FunctionParameterMap &parameters, std::string_view name)
{
    const auto it = parameters.find(std::string(name));
    return it == parameters.end() ? nullptr : std::get_if<T>(&it->second);
}

inline FunctionResult make_error(std::string message)
{
    return {.success = false, .error_message = std::move(message)};
}

inline FunctionResult make_success(std::optional<FunctionValue> data = std::nullopt)
{
    return {.success = true, .data = std::move(data)};
}

inline boost::json::object make_file_info(const std::filesystem::path &path)
{
    std::error_code error;
    const auto status = std::filesystem::status(path, error);
    if (error || !std::filesystem::exists(status)) {
        return {{"type", "Missing"}, {"size", 0}, {"mtime_ms", 0}, {"exists", false}};
    }
    std::string_view type = "Other";
    uint64_t size = 0;
    if (std::filesystem::is_regular_file(status)) {
        type = "File";
        size = std::filesystem::file_size(path, error);
        if (error) {
            size = 0;
        }
    } else if (std::filesystem::is_directory(status)) {
        type = "Directory";
    }
    return {{"type", type}, {"size", size}, {"mtime_ms", 0}, {"exists", true}};
}

class HostStorageService final : public ServiceBase {
public:
    HostStorageService()
        : ServiceBase(Attributes{
        .name = std::string(StorageHelper::get_name()),
        .description = "Host filesystem service for app_model_test.",
        .version = "0.8.2",
    })
    {}

    std::vector<FunctionSchema> get_function_schemas() override
    {
        // register_functions() requires schema/handler counts to match by index;
        // keep only the schemas this host service actually handles (same subset
        // as the system_core host_test integration harness).
        constexpr std::string_view REQUIRED_SCHEMAS[] = {
            "KVGet", "GetFileSystems", "FSStat", "FSList", "FSMkdir", "FSReadText", "FSRead",
            "FSWriteText", "FSWrite", "FSRemove", "FSRename", "FSCopyTree", "MakeKVKey", "MakeKVNamespace",
        };
        std::vector<FunctionSchema> result;
        for (const auto &schema : StorageHelper::get_function_schemas()) {
            if (std::find(std::begin(REQUIRED_SCHEMAS), std::end(REQUIRED_SCHEMAS), schema.name) !=
                    std::end(REQUIRED_SCHEMAS)) {
                result.push_back(schema);
            }
        }
        return result;
    }

protected:
    FunctionHandlerMap get_function_handlers() override
    {
        auto kv_get = [](FunctionParameterMap &&) {
            return make_success(boost::json::object{});
        };
        auto get_file_systems = [](FunctionParameterMap &&) {
            return make_success(boost::json::array{});
        };
        auto fs_stat = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            if (path == nullptr) {
                return make_error("Missing Path");
            }
            return make_success(make_file_info(*path));
        };
        auto fs_list = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            if (path == nullptr) {
                return make_error("Missing Path");
            }
            std::error_code error;
            boost::json::array entries;
            for (std::filesystem::directory_iterator it(*path, error), end; !error && it != end; it.increment(error)) {
                entries.emplace_back(boost::json::object{
                    {"name", it->path().filename().generic_string()},
                    {"info", make_file_info(it->path())},
                });
            }
            return error ? make_error(error.message()) : make_success(std::move(entries));
        };
        auto fs_mkdir = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            if (path == nullptr) {
                return make_error("Missing Path");
            }
            std::error_code error;
            std::filesystem::create_directories(*path, error);
            return error ? make_error(error.message()) : make_success();
        };
        auto fs_read_text = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            if (path == nullptr) {
                return make_error("Missing Path");
            }
            std::ifstream input(*path, std::ios::binary);
            if (!input.is_open()) {
                return make_error("Failed to open file: " + *path);
            }
            std::string contents{std::istreambuf_iterator<char>(input), std::istreambuf_iterator<char>()};
            return make_success(std::move(contents));
        };
        auto fs_read = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            const auto *buffer = get_parameter<RawBuffer>(parameters, "Buffer");
            if (path == nullptr || buffer == nullptr || buffer->to_ptr<uint8_t>() == nullptr) {
                return make_error("Invalid FSRead parameters");
            }
            std::ifstream input(*path, std::ios::binary);
            if (!input.is_open()) {
                return make_error("Failed to open file: " + *path);
            }
            input.read(reinterpret_cast<char *>(buffer->to_ptr<uint8_t>()),
                       static_cast<std::streamsize>(buffer->data_size));
            if (!input && !input.eof()) {
                return make_error("Failed to read file: " + *path);
            }
            const auto read_count = input.gcount();
            return make_success(static_cast<double>(read_count));
        };
        auto fs_write_text = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            const auto *data = get_parameter<std::string>(parameters, "Data");
            if (path == nullptr || data == nullptr) {
                return make_error("Invalid FSWriteText parameters");
            }
            std::ofstream output(*path, std::ios::binary | std::ios::trunc);
            output << *data;
            return output ? make_success() : make_error("Failed to write file: " + *path);
        };
        auto fs_write = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            const auto *data = get_parameter<RawBuffer>(parameters, "Data");
            if (path == nullptr || data == nullptr) {
                return make_error("Invalid FSWrite parameters");
            }
            std::ofstream output(*path, std::ios::binary | std::ios::trunc);
            output.write(reinterpret_cast<const char *>(data->to_const_ptr<uint8_t>()),
                         static_cast<std::streamsize>(data->data_size));
            return output ? make_success() : make_error("Failed to write file: " + *path);
        };
        auto fs_remove = [](FunctionParameterMap && parameters) {
            const auto *path = get_parameter<std::string>(parameters, "Path");
            if (path == nullptr) {
                return make_error("Missing Path");
            }
            std::error_code error;
            std::filesystem::remove_all(*path, error);
            return error ? make_error(error.message()) : make_success();
        };
        auto fs_rename = [](FunctionParameterMap && parameters) {
            const auto *from = get_parameter<std::string>(parameters, "From");
            const auto *to = get_parameter<std::string>(parameters, "To");
            if (from == nullptr || to == nullptr) {
                return make_error("Invalid FSRename parameters");
            }
            std::error_code error;
            std::filesystem::rename(*from, *to, error);
            return error ? make_error(error.message()) : make_success();
        };
        auto fs_copy_tree = [](FunctionParameterMap && parameters) {
            const auto *from = get_parameter<std::string>(parameters, "From");
            const auto *to = get_parameter<std::string>(parameters, "To");
            const auto *overwrite = get_parameter<bool>(parameters, "Overwrite");
            if (from == nullptr || to == nullptr || overwrite == nullptr) {
                return make_error("Invalid FSCopyTree parameters");
            }
            std::error_code error;
            auto options = std::filesystem::copy_options::recursive;
            if (*overwrite) {
                options |= std::filesystem::copy_options::overwrite_existing;
            }
            std::filesystem::copy(*from, *to, options, error);
            return error ? make_error(error.message()) : make_success();
        };
        auto make_kv_name = [](FunctionParameterMap && parameters) {
            const auto *parts = get_parameter<boost::json::array>(parameters, "Parts");
            const auto *separator = get_parameter<std::string>(parameters, "Separator");
            if (parts == nullptr || separator == nullptr) {
                return make_error("Invalid KV name parameters");
            }
            std::string name;
            for (const auto &part : *parts) {
                if (!part.is_string()) {
                    return make_error("KV name part is not a string");
                }
                if (!name.empty()) {
                    name += *separator;
                }
                name += part.as_string().c_str();
            }
            return make_success(boost::json::object{
                {"name", name}, {"original_name", name}, {"hashed", false}, {"warning", ""},
            });
        };

        return {
            {"KVGet", std::move(kv_get)},
            {"GetFileSystems", std::move(get_file_systems)},
            {"FSStat", std::move(fs_stat)},
            {"FSList", std::move(fs_list)},
            {"FSMkdir", std::move(fs_mkdir)},
            {"FSReadText", std::move(fs_read_text)},
            {"FSRead", std::move(fs_read)},
            {"FSWriteText", std::move(fs_write_text)},
            {"FSWrite", std::move(fs_write)},
            {"FSRemove", std::move(fs_remove)},
            {"FSRename", std::move(fs_rename)},
            {"FSCopyTree", std::move(fs_copy_tree)},
            {"MakeKVKey", make_kv_name},
            {"MakeKVNamespace", std::move(make_kv_name)},
        };
    }
};

class HostDeviceService final : public ServiceBase {
public:
    HostDeviceService()
        : ServiceBase(Attributes{
        .name = std::string(DeviceHelper::get_name()),
        .description = "Host device dependency for app_model_test.",
        .version = "0.8.2",
    })
    {}
};

// Initialize the global ServiceManager once and register the host dependencies
// SystemCore binds at init(). Returns false on failure.
inline bool init_host_services()
{
    auto &manager = ServiceManager::get_instance();
    if (!manager.init()) {
        return false;
    }
    if (!manager.add_service(std::make_shared<HostStorageService>())) {
        return false;
    }
    if (!manager.add_service(std::make_shared<HostDeviceService>())) {
        return false;
    }
    return true;
}

inline void deinit_host_services()
{
    auto &manager = ServiceManager::get_instance();
    manager.stop();
    manager.deinit();
}

} // namespace app_model_host
