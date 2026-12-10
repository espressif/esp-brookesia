/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <cstdint>
#include <cstring>
#include <cerrno>
#include <dirent.h>
#include <sys/stat.h>
#include <vector>
#include <limits>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include "brookesia/hal_adaptor/macro_configs.h"
#if !BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_DEBUG_LOG
#   define BROOKESIA_LOG_DISABLE_DEBUG_TRACE 1
#endif
#include "private/utils.hpp"
#include "brookesia/lib_utils/thread_config.hpp"
#include "brookesia/lib_utils/function_guard.hpp"
#include "brookesia/lib_utils/path.hpp"
#include "private/board_custom_device_bridges.h"
#include "file_system_impl.hpp"
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS || \
    BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND || \
    BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
#include "esp_board_manager_includes.h"
#include "brookesia/hal_adaptor/board_manager.h"
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS
#include "esp_spiffs.h"
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_LITTLEFS
#include "esp_littlefs.h"
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_FLASH || \
    BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND || \
    BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
#include "esp_vfs_fat.h"
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
#include "dev_fs_fat.h"
#endif

#if BROOKESIA_HAL_ADAPTOR_STORAGE_ENABLE_FILE_SYSTEM_IMPL

namespace esp_brookesia::hal {
namespace {

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND
constexpr const char *FATFS_NAND_DEVICE_NAME = "fs_nand";
#endif

std::string get_capacity_root_path(const storage::FileSystemIface::Info &info)
{
    if (!info.root_path.empty()) {
        return info.root_path;
    }
    return info.mount_point == nullptr ? std::string() : std::string(info.mount_point);
}

bool estimate_used_bytes_from_tree(std::string_view root_path, uint64_t &used_bytes)
{
    if (root_path.empty()) {
        return false;
    }

    // POSIX recursive walk (replaces std::filesystem::recursive_directory_iterator;
    // VFS backends have no symlinks, so stat-based traversal is equivalent).
    using Path = esp_brookesia::lib_utils::Path;
    const Path root{std::string(root_path)};
    struct stat root_stat {};
    if (::stat(root.c_str(), &root_stat) != 0 || !S_ISDIR(root_stat.st_mode)) {
        return false;
    }

    uint64_t total_file_size = 0;
    std::vector<Path> pending{root};
    while (!pending.empty()) {
        const Path dir = pending.back();
        pending.pop_back();
        DIR *handle = ::opendir(dir.c_str());
        if (handle == nullptr) {
            const int open_error = errno;
            if ((open_error == EACCES) || (open_error == EPERM)) {
                continue; // skip_permission_denied equivalent
            }
            BROOKESIA_LOGD("Failed to open storage capacity fallback directory: %1%",
                           std::string(std::strerror(open_error)));
            return false;
        }
        bool failed = false;
        int read_error = 0;
        struct dirent *entry = nullptr;
        while (true) {
            errno = 0;
            entry = ::readdir(handle);
            if (entry == nullptr) {
                read_error = errno;
                break;
            }
            const std::string_view name(entry->d_name);
            if (name == "." || name == "..") {
                continue;
            }
            const Path child = dir / Path(name);
            struct stat st {};
            if (::stat(child.c_str(), &st) != 0) {
                BROOKESIA_LOGD("Failed to inspect storage capacity fallback entry: %1%",
                               std::string(std::strerror(errno)));
                failed = true;
                break;
            }
            // Note: ESP VFS provides stat() only (no lstat) and its backends
            // have no symlinks, so stat-based traversal cannot cycle here.
            if (S_ISREG(st.st_mode)) {
                const uint64_t file_size = (st.st_size > 0) ? static_cast<uint64_t>(st.st_size) : 0;
                if (std::numeric_limits<uint64_t>::max() - total_file_size < file_size) {
                    total_file_size = std::numeric_limits<uint64_t>::max();
                } else {
                    total_file_size += file_size;
                }
            } else if (S_ISDIR(st.st_mode)) {
                pending.push_back(child);
            }
        }
        ::closedir(handle);
        if (failed) {
            return false;
        }
        if (read_error != 0) {
            BROOKESIA_LOGD("Failed to advance storage capacity fallback iterator: %1%",
                           std::string(std::strerror(read_error)));
            return false;
        }
    }

    used_bytes = total_file_size;
    return true;
}

storage::FileSystemIface::Capacity make_flash_capacity(
    const char *fs_name,
    const char *mount_point,
    const std::string &root_path,
    uint64_t total_size,
    uint64_t used_size
)
{
    BROOKESIA_LOGD(
        "%1% capacity raw: mount(%2%), total(%3%), used(%4%)",
        fs_name, mount_point == nullptr ? "" : mount_point, total_size, used_size
    );

    auto used_bytes = used_size;
    if (total_size > 0 && used_bytes >= total_size) {
        uint64_t estimated_used = 0;
        if (estimate_used_bytes_from_tree(root_path, estimated_used)) {
            BROOKESIA_LOGW(
                "%1% capacity raw values leave no free space: mount(%2%), total(%3%), used(%4%), "
                "estimated_used(%5%)",
                fs_name, mount_point == nullptr ? "" : mount_point, total_size, used_size, estimated_used
            );
            used_bytes = estimated_used;
        }
    }
    if (used_bytes > total_size) {
        BROOKESIA_LOGW(
            "%1% capacity used bytes exceed total bytes: mount(%2%), total(%3%), used(%4%)",
            fs_name, mount_point == nullptr ? "" : mount_point, total_size, used_bytes
        );
        used_bytes = total_size;
    }

    return {
        .total_bytes = total_size,
        .used_bytes = used_bytes,
        .free_bytes = total_size - used_bytes,
    };
}

} // namespace

StorageFileSystemImpl::StorageFileSystemImpl()
{
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS
    BROOKESIA_CHECK_FALSE_EXECUTE(init_spiffs(), {}, { BROOKESIA_LOGE("Failed to initialize SPIFFS"); });
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_LITTLEFS
    BROOKESIA_CHECK_FALSE_EXECUTE(init_littlefs(), {}, { BROOKESIA_LOGE("Failed to initialize LittleFS"); });
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_FLASH
    BROOKESIA_CHECK_FALSE_EXECUTE(init_fatfs_flash(), {}, { BROOKESIA_LOGE("Failed to initialize flash FATFS"); });
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND
    BROOKESIA_CHECK_FALSE_EXECUTE(init_fatfs_nand(), {}, { BROOKESIA_LOGE("Failed to initialize SPI NAND FATFS"); });
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
    BROOKESIA_CHECK_FALSE_EXECUTE(init_sdcard(), {}, { BROOKESIA_LOGE("Failed to initialize SD card"); });
#endif
}

StorageFileSystemImpl::~StorageFileSystemImpl()
{
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS
    deinit_spiffs();
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_LITTLEFS
    deinit_littlefs();
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_FLASH
    deinit_fatfs_flash();
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND
    deinit_fatfs_nand();
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
    deinit_sdcard();
#endif
}

bool StorageFileSystemImpl::get_capacity(const char *mount_point, Capacity &capacity)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
    BROOKESIA_CHECK_NULL_RETURN(mount_point, false, "Invalid mount point");

    for (const auto &entry : entries_) {
        if (std::strcmp(entry.info.mount_point, mount_point) != 0) {
            continue;
        }

        switch (entry.info.fs_type) {
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS
        case FileSystemType::SPIFFS: {
            size_t total_size = 0;
            size_t used_size = 0;
            auto ret = esp_spiffs_info(entry.partition_label, &total_size, &used_size);
            BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SPIFFS capacity");
            capacity = make_flash_capacity(
                           "SPIFFS",
                           entry.info.mount_point,
                           get_capacity_root_path(entry.info),
                           total_size,
                           used_size
                       );
            return true;
        }
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_LITTLEFS
        case FileSystemType::LittleFS: {
            size_t total_size = 0;
            size_t used_size = 0;
            auto ret = esp_littlefs_info(entry.partition_label, &total_size, &used_size);
            BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get LittleFS capacity");
            capacity = make_flash_capacity(
                           "LittleFS",
                           entry.info.mount_point,
                           get_capacity_root_path(entry.info),
                           total_size,
                           used_size
                       );
            return true;
        }
#endif
#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_FLASH || \
BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND || \
BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
        case FileSystemType::FATFS: {
            uint64_t total_size = 0;
            uint64_t free_size = 0;
            auto ret = esp_vfs_fat_info(entry.info.mount_point, &total_size, &free_size);
            BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get FATFS capacity");
            capacity = {
                .total_bytes = total_size,
                .used_bytes = total_size - free_size,
                .free_bytes = free_size,
            };
            return true;
        }
#endif
        default:
            return false;
        }
    }

    BROOKESIA_LOGW("File system not found for mount point: %1%", mount_point);
    return false;
}

void StorageFileSystemImpl::add_entry(Info info, const char *partition_label)
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (info.root_path.empty()) {
        info.root_path = info.mount_point == nullptr ? std::string() : std::string(info.mount_point);
    }
    entries_.push_back(Entry{
        .info = info,
        .partition_label = partition_label,
    });
    info_list_.push_back(entries_.back().info);
}

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SPIFFS
bool StorageFileSystemImpl::init_spiffs()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (!brookesia_hal_board_manager_check_name(ESP_BOARD_DEVICE_NAME_FS_SPIFFS)) {
        BROOKESIA_LOGW("SPIFFS device not found, skip");
        return false;
    }

    esp_err_t ret = ESP_OK;
    auto init_func = [&ret]() {
        BROOKESIA_LOG_TRACE_GUARD();
        ret = brookesia_hal_board_manager_init_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SPIFFS);
    };
    if (!lib_utils::ThreadConfig::check_stack_cache_safe()) {
        // Since initializing SPIFFS operates on Flash,
        // a separate thread with its stack located in SRAM needs to be created to prevent a crash.
        BROOKESIA_THREAD_CONFIG_GUARD({
            .stack_in_ext = false,
        });
        std::thread(init_func).join();
    } else {
        init_func();
    }
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to initialize SPIFFS");
    lib_utils::FunctionGuard deinit_guard([this]() {
        BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
        brookesia_hal_board_manager_deinit_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SPIFFS);
    });

    dev_fs_spiffs_config_t *cfg = NULL;
    ret = brookesia_hal_board_manager_get_device_config(ESP_BOARD_DEVICE_NAME_FS_SPIFFS, reinterpret_cast<void **>(&cfg));
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SPIFFS configuration");
    BROOKESIA_CHECK_NULL_RETURN(cfg, false, "Failed to get SPIFFS configuration");

    brookesia_hal_board_device_show(ESP_BOARD_DEVICE_NAME_FS_SPIFFS);

    add_entry(Info {
        .fs_type = FileSystemType::SPIFFS,
        .medium_type = MediumType::Flash,
        .mount_point = cfg->base_path,
        .supports_directories = false,
    }, cfg->partition_label);

    deinit_guard.release();

    return true;
}

void StorageFileSystemImpl::deinit_spiffs()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    auto ret = brookesia_hal_board_manager_deinit_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SPIFFS);
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(ret, {}, { BROOKESIA_LOGE("Failed to deinitialize SPIFFS"); });
}
#endif

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_LITTLEFS
bool StorageFileSystemImpl::init_littlefs()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    esp_err_t ret = ESP_OK;
    esp_vfs_littlefs_conf_t config = {};
    config.base_path = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_BASE_PATH;
    config.partition_label = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_PARTITION_LABEL;
    config.format_if_mount_failed = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_FORMAT_IF_MOUNT_FAILED;
    config.dont_mount = false;
    auto init_func = [&ret, &config]() {
        BROOKESIA_LOG_TRACE_GUARD();
        ret = esp_vfs_littlefs_register(&config);
        BROOKESIA_CHECK_ESP_ERR_EXIT(ret, "Failed to register LittleFS");
        lib_utils::FunctionGuard deinit_guard([]() {
            esp_vfs_littlefs_unregister(BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_PARTITION_LABEL);
        });

        size_t total_size = 0;
        size_t used_size = 0;
        ret = esp_littlefs_info(
                  BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_PARTITION_LABEL, &total_size, &used_size
              );
        BROOKESIA_CHECK_ESP_ERR_EXIT(ret, "Failed to get LittleFS partition information");
        BROOKESIA_LOGI("LittleFS partition size: total: %1%, used: %2%", total_size, used_size);
        deinit_guard.release();
    };
    if (!lib_utils::ThreadConfig::check_stack_cache_safe()) {
        // Since initializing LittleFS operates on Flash,
        // a separate thread with its stack located in SRAM needs to be created to prevent a crash.
        BROOKESIA_THREAD_CONFIG_GUARD({
            .stack_in_ext = false,
        });
        std::thread(init_func).join();
    } else {
        init_func();
    }
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to initialize LittleFS");

    add_entry(Info {
        .fs_type = FileSystemType::LittleFS,
        .medium_type = MediumType::Flash,
        .mount_point = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_BASE_PATH,
        .root_path = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_BASE_PATH,
        .supports_directories = true,
    }, BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_PARTITION_LABEL);

    return true;
}

void StorageFileSystemImpl::deinit_littlefs()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    auto ret = esp_vfs_littlefs_unregister(BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_LITTLEFS_PARTITION_LABEL);
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(ret, {}, { BROOKESIA_LOGE("Failed to deinitialize LittleFS"); });
}
#endif

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_FLASH
bool StorageFileSystemImpl::init_fatfs_flash()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    esp_err_t ret = ESP_OK;
    esp_vfs_fat_mount_config_t config = {};
    config.max_files = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_MAX_FILES;
    config.format_if_mount_failed = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_FORMAT_IF_MOUNT_FAILED;
    config.allocation_unit_size = CONFIG_WL_SECTOR_SIZE;
    config.use_one_fat = false;
    auto init_func = [&ret, &config, this]() {
        BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
        ret = esp_vfs_fat_spiflash_mount_rw_wl(
                  BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH,
                  BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_PARTITION_LABEL,
                  &config,
                  &fatfs_flash_wl_handle_
              );
        BROOKESIA_CHECK_ESP_ERR_EXIT(ret, "Failed to mount flash FATFS");
        lib_utils::FunctionGuard deinit_guard([this]() {
            if (fatfs_flash_wl_handle_ == WL_INVALID_HANDLE) {
                return;
            }
            esp_vfs_fat_spiflash_unmount_rw_wl(
                BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH, fatfs_flash_wl_handle_
            );
            fatfs_flash_wl_handle_ = WL_INVALID_HANDLE;
        });

        uint64_t total_size = 0;
        uint64_t free_size = 0;
        ret = esp_vfs_fat_info(
                  BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH, &total_size, &free_size
              );
        BROOKESIA_CHECK_ESP_ERR_EXIT(ret, "Failed to get flash FATFS partition information");
        BROOKESIA_LOGI(
            "Flash FATFS partition size: total: %1%, used: %2%, free: %3%",
            total_size, total_size - free_size, free_size
        );
        deinit_guard.release();
    };
    if (!lib_utils::ThreadConfig::check_stack_cache_safe()) {
        // Since initializing flash FATFS operates on Flash, use an SRAM stack when needed.
        BROOKESIA_THREAD_CONFIG_GUARD({
            .stack_in_ext = false,
        });
        std::thread(init_func).join();
    } else {
        init_func();
    }
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to initialize flash FATFS");

    add_entry(Info {
        .fs_type = FileSystemType::FATFS,
        .medium_type = MediumType::Flash,
        .mount_point = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH,
        .root_path = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH,
        .supports_directories = true,
    }, BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_PARTITION_LABEL);

    return true;
}

void StorageFileSystemImpl::deinit_fatfs_flash()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (fatfs_flash_wl_handle_ == WL_INVALID_HANDLE) {
        return;
    }

    auto ret = esp_vfs_fat_spiflash_unmount_rw_wl(
                   BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_FLASH_BASE_PATH, fatfs_flash_wl_handle_
               );
    fatfs_flash_wl_handle_ = WL_INVALID_HANDLE;
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(ret, {}, { BROOKESIA_LOGE("Failed to deinitialize flash FATFS"); });
}
#endif

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_FATFS_NAND
bool StorageFileSystemImpl::init_fatfs_nand()
{
    esp_brookesia::hal::detail::LifecycleGuard lifecycle_guard;
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (!brookesia_hal_board_manager_check_name(FATFS_NAND_DEVICE_NAME)) {
        BROOKESIA_LOGW("SPI NAND device not found, skip");
        return false;
    }
    BROOKESIA_CHECK_NULL_RETURN(fs_nand_get_bdl_handle, false, "SPI NAND BDL API is unavailable");

    auto ret = brookesia_hal_board_manager_init_device_by_name(FATFS_NAND_DEVICE_NAME);
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to initialize SPI NAND device");
    lib_utils::FunctionGuard deinit_guard([]() {
        auto deinit_ret = brookesia_hal_board_manager_deinit_device_by_name(FATFS_NAND_DEVICE_NAME);
        BROOKESIA_CHECK_ESP_ERR_EXECUTE(
            deinit_ret, {}, { BROOKESIA_LOGE("Failed to release SPI NAND after initialization failure"); }
        );
    });

    void *device_handle = nullptr;
    ret = brookesia_hal_board_manager_get_device_handle(FATFS_NAND_DEVICE_NAME, &device_handle);
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SPI NAND device handle");
    BROOKESIA_CHECK_NULL_RETURN(device_handle, false, "SPI NAND device handle is null");

    esp_blockdev_handle_t bdl_handle = nullptr;
    ret = fs_nand_get_bdl_handle(device_handle, &bdl_handle);
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SPI NAND BDL handle");
    BROOKESIA_CHECK_NULL_RETURN(bdl_handle, false, "SPI NAND BDL handle is null");

    const esp_vfs_fat_mount_config_t config = {
        .format_if_mount_failed =
        BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_FORMAT_IF_MOUNT_FAILED,
        .max_files = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_MAX_FILES,
        .allocation_unit_size = 0,
        .disk_status_check_enable = false,
        .use_one_fat = false,
        .read_only = false,
    };
    ret = esp_vfs_fat_bdl_mount(
              BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH, bdl_handle, &config
          );
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to mount SPI NAND FATFS");
    lib_utils::FunctionGuard unmount_guard([bdl_handle]() {
        auto unmount_ret = esp_vfs_fat_bdl_unmount(
                               BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH, bdl_handle
                           );
        BROOKESIA_CHECK_ESP_ERR_EXECUTE(
            unmount_ret, {}, { BROOKESIA_LOGE("Failed to unmount SPI NAND after initialization failure"); }
        );
    });

    uint64_t total_size = 0;
    uint64_t free_size = 0;
    ret = esp_vfs_fat_info(
              BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH, &total_size, &free_size
          );
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SPI NAND FATFS information");

    fatfs_nand_bdl_handle_ = bdl_handle;
    fatfs_nand_device_initialized_ = true;
    add_entry(Info {
        .fs_type = FileSystemType::FATFS,
        .medium_type = MediumType::Flash,
        .mount_point = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH,
        .root_path = BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH,
        .supports_directories = true,
    }, "");

    BROOKESIA_LOGI(
        "SPI NAND FATFS size: total: %1%, used: %2%, free: %3%",
        total_size, total_size - free_size, free_size
    );
    unmount_guard.release();
    deinit_guard.release();
    return true;
}

void StorageFileSystemImpl::deinit_fatfs_nand()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (!fatfs_nand_device_initialized_ || (fatfs_nand_bdl_handle_ == nullptr)) {
        return;
    }

    auto ret = esp_vfs_fat_bdl_unmount(
                   BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_FATFS_NAND_BASE_PATH, fatfs_nand_bdl_handle_
               );
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(
        ret, {}, { BROOKESIA_LOGE("Failed to unmount SPI NAND FATFS"); }
    );

    ret = brookesia_hal_board_manager_deinit_device_by_name(FATFS_NAND_DEVICE_NAME);
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(
        ret, {}, { BROOKESIA_LOGE("Failed to deinitialize SPI NAND device"); }
    );

    fatfs_nand_bdl_handle_ = nullptr;
    fatfs_nand_device_initialized_ = false;
}
#endif

#if BROOKESIA_HAL_ADAPTOR_STORAGE_FILE_SYSTEM_ENABLE_SDCARD
bool StorageFileSystemImpl::init_sdcard()
{
    esp_brookesia::hal::detail::LifecycleGuard lifecycle_guard;
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    if (!brookesia_hal_board_manager_check_name(ESP_BOARD_DEVICE_NAME_FS_SDCARD)) {
        BROOKESIA_LOGW("SD card device not found, skip");
        return false;
    }

    auto ret = brookesia_hal_board_manager_init_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SDCARD);
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to initialize SD card");
    lib_utils::FunctionGuard deinit_guard([this]() {
        BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();
        brookesia_hal_board_manager_deinit_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SDCARD);
    });

    dev_fs_fat_config_t *cfg = NULL;
    ret = brookesia_hal_board_manager_get_device_config(ESP_BOARD_DEVICE_NAME_FS_SDCARD, reinterpret_cast<void **>(&cfg));
    BROOKESIA_CHECK_ESP_ERR_RETURN(ret, false, "Failed to get SD card configuration");
    BROOKESIA_CHECK_NULL_RETURN(cfg, false, "Failed to get SD card configuration");

    brookesia_hal_board_device_show(ESP_BOARD_DEVICE_NAME_FS_SDCARD);

    add_entry(Info {
        .fs_type = FileSystemType::FATFS,
        .medium_type = MediumType::SDCard,
        .mount_point = cfg->mount_point,
        .root_path = cfg->mount_point,
        .supports_directories = true,
    }, "");

    deinit_guard.release();

    return true;
}

void StorageFileSystemImpl::deinit_sdcard()
{
    BROOKESIA_LOG_TRACE_GUARD_WITH_THIS();

    auto ret = brookesia_hal_board_manager_deinit_device_by_name(ESP_BOARD_DEVICE_NAME_FS_SDCARD);
    BROOKESIA_CHECK_ESP_ERR_EXECUTE(ret, {}, { BROOKESIA_LOGE("Failed to deinitialize SD card"); });
}
#endif

} // namespace esp_brookesia::hal

#endif // BROOKESIA_HAL_ADAPTOR_STORAGE_ENABLE_FILE_SYSTEM_IMPL
