/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 * Minimal in-memory Storage KV HAL device for the Smart Home Launcher example.
 * It satisfies the Display service's Storage dependency without touching device NVS/flash.
 */
#include <map>
#include <memory>
#include <string>
#include <variant>
#include <vector>

#include "brookesia/hal_interface/device.hpp"
#include "brookesia/hal_interface/interfaces/storage/key_value.hpp"
#include "brookesia/lib_utils/plugin.hpp"

using namespace esp_brookesia;

class LauncherKvIface final : public hal::storage::KeyValueIface {
public:
    static constexpr const char *NAME = "LauncherKv:StorageKv";

    bool init() override
    {
        initialized_ = true;
        return true;
    }
    void deinit() override
    {
        store_.clear();
        initialized_ = false;
    }

    bool list(const std::string &nspace, std::vector<EntryInfo> &entries) override
    {
        entries.clear();
        if (!initialized_) {
            return false;
        }
        auto it = store_.find(nspace);
        if (it == store_.end()) {
            return true;
        }
        for (const auto &[key, value] : it->second) {
            ValueType type = ValueType::String;
            if (std::holds_alternative<bool>(value)) {
                type = ValueType::Bool;
            } else if (std::holds_alternative<int32_t>(value)) {
                type = ValueType::Int;
            }
            entries.push_back(EntryInfo{nspace, key, type});
        }
        return true;
    }

    bool set(const std::string &nspace, const KeyValueMap &values) override
    {
        if (!initialized_) {
            return false;
        }
        auto &bucket = store_[nspace];
        for (const auto &[key, value] : values) {
            bucket[key] = value;
        }
        return true;
    }

    bool get(const std::string &nspace, const std::vector<std::string> &keys, KeyValueMap &values) override
    {
        values.clear();
        if (!initialized_) {
            return false;
        }
        auto it = store_.find(nspace);
        if (it == store_.end()) {
            return true;
        }
        if (keys.empty()) {
            values = it->second;
            return true;
        }
        for (const auto &key : keys) {
            auto entry = it->second.find(key);
            if (entry != it->second.end()) {
                values[key] = entry->second;
            }
        }
        return true;
    }

    bool erase(const std::string &nspace, const std::vector<std::string> &keys) override
    {
        if (!initialized_) {
            return false;
        }
        auto it = store_.find(nspace);
        if (it == store_.end()) {
            return true;
        }
        if (keys.empty()) {
            store_.erase(it);
            return true;
        }
        for (const auto &key : keys) {
            it->second.erase(key);
        }
        return true;
    }

private:
    std::map<std::string, KeyValueMap> store_;
    bool initialized_ = false;
};

class LauncherKvDevice final : public hal::Device {
public:
    static constexpr const char *NAME = "LauncherStorageKv";
    LauncherKvDevice() : hal::Device(std::string(NAME)) {}

    bool probe() override
    {
        return true;
    }

    std::vector<hal::InterfaceSpec> get_interface_specs() const override
    {
        return {{hal::storage::KeyValueIface::NAME, LauncherKvIface::NAME}};
    }

    bool on_init() override
    {
        auto iface = std::make_shared<LauncherKvIface>();
        if (!iface->init()) {
            return false;
        }
        interfaces_.emplace(LauncherKvIface::NAME, iface);
        return true;
    }

    void on_deinit() override
    {
        interfaces_.clear();
    }
};

void register_launcher_storage_kv_hal()
{
    lib_utils::PluginRegistry<hal::Device>::register_plugin<LauncherKvDevice>(
        std::string(LauncherKvDevice::NAME),
        []() -> std::shared_ptr<hal::Device> { return std::make_shared<LauncherKvDevice>(); }
    );
}
