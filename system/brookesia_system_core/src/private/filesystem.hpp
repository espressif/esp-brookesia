/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <expected>
#include <fcntl.h>
#include <memory>
#include <new>
#include <string>
#include <string_view>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

#include "brookesia/service_helper/system/storage.hpp"
#include "private/path.hpp"
#include "private/utils.hpp"

namespace esp_brookesia::system::core {
namespace detail {

inline constexpr uint32_t STORAGE_FS_TIMEOUT_MS = 5000;

// Attempt budget for per-destination upload sibling names (backup / staging).
// Each destination gets its own hash-derived namespace, so unrelated files in
// the same directory cannot exhaust another target's candidates.
inline constexpr int UPLOAD_SIBLING_MAX_ATTEMPTS = 1000;

// ASCII case-insensitive path comparison. FATFS (and other case-insensitive
// VFS backends) resolve names without regard to case, so a byte-wise compare
// would miss collisions such as candidate `_st1a2b3.000` vs destination `_ST1A2B3.000`.
inline bool strings_equal_case_insensitive(std::string_view lhs, std::string_view rhs)
{
    if (lhs.size() != rhs.size()) {
        return false;
    }
    for (size_t i = 0; i < lhs.size(); ++i) {
        char lc = lhs[i];
        char rc = rhs[i];
        if (lc >= 'A' && lc <= 'Z') {
            lc = static_cast<char>(lc - 'A' + 'a');
        }
        if (rc >= 'A' && rc <= 'Z') {
            rc = static_cast<char>(rc - 'A' + 'a');
        }
        if (lc != rc) {
            return false;
        }
    }
    return true;
}

inline bool paths_equal_case_insensitive(const Path &lhs, const Path &rhs)
{
    return strings_equal_case_insensitive(
               lhs.lexically_normal().generic_string(), rhs.lexically_normal().generic_string()
           );
}

// Bounded-length sibling name for an upload commit side file, formatted as
// `<prefix(3)><5-hex FNV-1a hash>.<3-digit attempt>` (e.g. `_bb1a2b3.007`): the
// hash covers the normalized destination path. The name is always 12 visible
// chars regardless of the destination basename length and fits both the
// minimum FATFS LFN limit (CONFIG_FATFS_MAX_LFN=12) and the 8.3 SFN form
// (8-char body + 3-char extension) without truncation, so targets at
// NAME_MAX never overflow into ENAMETOOLONG/FR_INVALID_NAME while different
// destinations in the same directory use disjoint candidate sets. `prefix`
// must be the 3-char role prefix (`_bb` backup / `_st` staging).
inline std::string make_upload_sibling_name(const Path &destination_path, const char *prefix, int attempt)
{
    const std::string destination_text = destination_path.lexically_normal().generic_string();
    uint32_t hash = 2166136261u;
    for (const unsigned char ch : destination_text) {
        hash ^= ch;
        hash *= 16777619u;
    }
    std::string name(prefix);
    for (int i = 0; i < 5; ++i) {
        const uint32_t nibble = (hash >> (16 - i * 4)) & 0xFu;
        name += static_cast<char>(nibble < 10 ? ('0' + nibble) : ('a' + nibble - 10));
    }
    const int attempt_index = attempt % UPLOAD_SIBLING_MAX_ATTEMPTS;
    name += '.';
    name += static_cast<char>('0' + attempt_index / 100);
    name += static_cast<char>('0' + (attempt_index / 10) % 10);
    name += static_cast<char>('0' + attempt_index % 10);
    return name;
}

inline Path make_upload_sibling_path(const Path &destination_path, const char *prefix, int attempt)
{
    const Path parent_dir = destination_path.parent_path();
    const std::string name = make_upload_sibling_name(destination_path, prefix, attempt);
    return parent_dir.empty() ? Path(name) : (parent_dir / name);
}

} // namespace detail

// Each package install works in `<app root>/.installing/<unique>/`. While an update is
// replacing an installed app, the old directory waits in `previous/`. Once the new version
// is registered, `committing` is written and renamed to `committed`; only `committed`
// counts. Without it, boot recovery puts `previous/` back and moves the unconfirmed copy
// to `rejected/`.
inline constexpr const char *APP_INSTALL_STAGING_DIR = ".installing";
inline constexpr const char *APP_PREVIOUS_VERSION_DIR = "previous";
inline constexpr const char *APP_REJECTED_VERSION_DIR = "rejected";
inline constexpr const char *APP_INSTALL_COMMITTING_FILE = "committing";
inline constexpr const char *APP_INSTALL_COMMITTED_FILE = "committed";
inline constexpr const char *APP_INSTALL_TARGET_FILE = "target";
inline constexpr const char *APP_INSTALL_TRANSACTION_FILE = ".install-transaction";

inline bool is_safe_app_directory_name(std::string_view name)
{
    return !name.empty() && name.size() <= 255 && name != "." && name != ".." &&
           name != APP_INSTALL_STAGING_DIR && name != APP_PREVIOUS_VERSION_DIR &&
           name != APP_REJECTED_VERSION_DIR && name != APP_INSTALL_COMMITTING_FILE &&
           name != APP_INSTALL_COMMITTED_FILE && name != APP_INSTALL_TARGET_FILE &&
           name != APP_INSTALL_TRANSACTION_FILE && name.find('/') == std::string_view::npos &&
           name.find('\\') == std::string_view::npos && name.find('\0') == std::string_view::npos;
}

enum class PathState {
    Missing,
    Exists,
    Unknown,
};

inline PathState query_path_state(const Path &path)
{
    auto info = service::helper::Storage::fs_stat(path.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
    if (!info) {
        return PathState::Unknown;
    }
    return info->exists ? PathState::Exists : PathState::Missing;
}

inline std::expected<std::uintmax_t, std::string> remove_path_tree(
    const Path &path,
    std::string_view label
)
{
    if (path.empty()) {
        return std::unexpected("Failed to remove " + std::string(label) + ": path is empty");
    }

    auto before = service::helper::Storage::fs_stat(path.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
    if (!before) {
        return std::unexpected(
                   "Failed to check " + std::string(label) + " before removal '" + path.generic_string() +
                   "': " + before.error()
               );
    }
    const bool existed_before = before->exists;

    auto remove_result = service::helper::Storage::fs_remove(path.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
    if (!remove_result) {
        return std::unexpected(
                   "Failed to remove " + std::string(label) + " '" + path.generic_string() + "': " +
                   remove_result.error()
               );
    }

    auto after = service::helper::Storage::fs_stat(path.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
    if (!after) {
        return std::unexpected(
                   "Failed to check " + std::string(label) + " after removal '" + path.generic_string() +
                   "': " + after.error()
               );
    }
    if (after->exists) {
        return std::unexpected(
                   "Failed to remove " + std::string(label) + " '" + path.generic_string() +
                   "': path still exists after recursive removal"
               );
    }

    if (!existed_before) {
        BROOKESIA_LOGW("%1% did not exist before removal: path(%2%)", std::string(label), path.generic_string());
    }
    BROOKESIA_LOGI(
        "Removed %1%: path(%2%), entries(%3%)",
        std::string(label),
        path.generic_string(),
        existed_before ? 1ULL : 0ULL
    );
    return existed_before ? 1 : 0;
}

// mkdir -p via the storage service (replaces std::filesystem::create_directories).
// Walks upward from the target to the deepest existing ancestor so multi-segment
// mount roots (e.g. "/mnt/sdcard") never stat an unmounted parent prefix ("/mnt").
inline std::expected<void, std::string> create_directories(const Path &path)
{
    if (path.empty()) {
        return {};
    }
    const Path normalized_path = path.lexically_normal();
    std::vector<Path> missing;
    Path probe = normalized_path;
    while (!probe.empty()) {
        auto info = service::helper::Storage::fs_stat(probe.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
        if (!info) {
            return std::unexpected("Failed to check directory '" + probe.generic_string() + "': " + info.error());
        }
        if (info->exists) {
            if (info->type != service::helper::Storage::FileType::Directory) {
                return std::unexpected("Path exists and is not a directory: '" + probe.generic_string() + "'");
            }
            break;
        }
        missing.push_back(probe);
        const Path parent = probe.parent_path();
        if (parent == probe) {
            break;
        }
        probe = parent;
    }
    for (auto it = missing.rbegin(); it != missing.rend(); ++it) {
        const Path &current = *it;
        auto created = service::helper::Storage::fs_mkdir(current.generic_string(), detail::STORAGE_FS_TIMEOUT_MS);
        if (!created) {
            return std::unexpected("Failed to create directory '" + current.generic_string() + "': " + created.error());
        }
    }
    return {};
}

// mkdir -p directly over POSIX/VFS (without requiring Storage HAL root
// registration). Walks upward from the target to the deepest existing ancestor
// before creating missing segments top-down, so multi-segment mount points
// (e.g. "/mnt/sdcard") never stat/mkdir an unmounted parent prefix ("/mnt").
inline std::expected<void, std::string> create_directories_vfs(const Path &path)
{
    if (path.empty()) {
        return {};
    }
    const Path normalized_path = path.lexically_normal();
    std::vector<Path> missing;
    Path probe = normalized_path;
    while (!probe.empty()) {
        struct stat st {};
        if (::stat(probe.c_str(), &st) == 0) {
            if (!S_ISDIR(st.st_mode)) {
                return std::unexpected("Path exists and is not a directory: '" + probe.generic_string() + "'");
            }
            break;
        }
        missing.push_back(probe);
        const Path parent = probe.parent_path();
        if (parent == probe) {
            break;
        }
        probe = parent;
    }
    for (auto it = missing.rbegin(); it != missing.rend(); ++it) {
        const Path &current = *it;
        if (::mkdir(current.c_str(), 0777) != 0) {
            const int mkdir_error = errno;
            if (mkdir_error != EEXIST) {
                return std::unexpected(
                           "Failed to create directory '" + current.generic_string() + "': " +
                           std::strerror(mkdir_error)
                       );
            }
            struct stat existing {};
            if (::stat(current.c_str(), &existing) != 0 || !S_ISDIR(existing.st_mode)) {
                return std::unexpected(
                           "Path exists and is not a directory: '" + current.generic_string() + "'"
                       );
            }
        }
    }
    return {};
}

// Streaming file copy via POSIX/VFS (replaces std::filesystem::copy_file for
// potentially large artifacts that must not be loaded into memory).
inline std::expected<void, std::string> copy_file_streaming_with_write(
    const Path &src,
    const Path &dst,
    bool overwrite,
    ssize_t (*write_fn)(int, const void *, size_t)
)
{
    const Path normalized_src = src.lexically_normal();
    const Path normalized_dst = dst.lexically_normal();
    if (!normalized_src.empty() && normalized_src == normalized_dst) {
        return std::unexpected("Source and destination refer to the same file: '" + dst.generic_string() + "'");
    }

    int in_fd = ::open(src.c_str(), O_RDONLY);
    if (in_fd < 0) {
        return std::unexpected("Failed to open source '" + src.generic_string() + "'");
    }

    struct stat src_st {};
    struct stat dst_st {};
    if (::fstat(in_fd, &src_st) == 0 && ::stat(dst.c_str(), &dst_st) == 0) {
        if (src_st.st_ino != 0 && dst_st.st_ino != 0 &&
                src_st.st_dev == dst_st.st_dev && src_st.st_ino == dst_st.st_ino) {
            ::close(in_fd);
            return std::unexpected("Source and destination refer to the same file: '" + dst.generic_string() + "'");
        }
    }

    // Allocate the copy buffer before opening/truncating dst so OOM never
    // creates or truncates the destination file.
    constexpr size_t kCopyBufferSize = 4096;
    std::unique_ptr<uint8_t[]> buffer(new (std::nothrow) uint8_t[kCopyBufferSize]);
    if (!buffer) {
        ::close(in_fd);
        return std::unexpected("Failed to allocate copy buffer for '" + dst.generic_string() + "'");
    }

    const int out_flags = overwrite ? (O_WRONLY | O_CREAT | O_TRUNC) : (O_WRONLY | O_CREAT | O_EXCL);
    int out_fd = ::open(dst.c_str(), out_flags, 0666);
    if (out_fd < 0) {
        const int open_errno = errno;
        ::close(in_fd);
        if (!overwrite && open_errno == EEXIST) {
            return std::unexpected("Destination already exists: '" + dst.generic_string() + "'");
        }
        return std::unexpected("Failed to open destination '" + dst.generic_string() + "'");
    }

    std::string error;
    while (true) {
        ssize_t read_bytes = ::read(in_fd, buffer.get(), kCopyBufferSize);
        if (read_bytes == 0) {
            break;
        }
        if (read_bytes < 0) {
            if (errno == EINTR) {
                continue;
            }
            error = "Failed to read source '" + src.generic_string() + "'";
            break;
        }
        size_t written_total = 0;
        while (written_total < static_cast<size_t>(read_bytes)) {
            ssize_t written = write_fn(
                                  out_fd,
                                  buffer.get() + written_total,
                                  static_cast<size_t>(read_bytes) - written_total
                              );
            if (written < 0) {
                if (errno == EINTR) {
                    continue;
                }
                error = "Failed to write destination '" + dst.generic_string() + "'";
                break;
            }
            if (written == 0) {
                error = "Zero-byte write to destination '" + dst.generic_string() + "'";
                break;
            }
            written_total += static_cast<size_t>(written);
        }
        if (!error.empty()) {
            break;
        }
    }

    ::close(in_fd);
    if (::close(out_fd) != 0 && error.empty()) {
        error = "Failed to close destination '" + dst.generic_string() + "'";
    }
    if (!error.empty()) {
        if (!overwrite) {
            ::unlink(dst.c_str());
        }
        return std::unexpected(error);
    }
    return {};
}

inline std::expected<void, std::string> copy_file_streaming(
    const Path &src,
    const Path &dst,
    bool overwrite = true
)
{
    return copy_file_streaming_with_write(src, dst, overwrite, ::write);
}

struct VfsCommitOps {
    int (*stat_fn)(const char *, struct stat *) = ::stat;
    int (*rename_fn)(const char *, const char *) = ::rename;
    int (*unlink_fn)(const char *) = ::unlink;
    std::expected<void, std::string> (*copy_fn)(const Path &, const Path &, bool) = &copy_file_streaming;
};

// Commit a staged USB upload to its validated destination directly via
// POSIX/VFS, supporting custom application-mounted upload roots that are not
// registered with Brookesia Storage HAL while preserving multi-segment mount
// roots, atomic no-overwrite protection, and original destination contents on
// overwrite commit failures (including FATFS EEXIST and cross-mount EXDEV).
inline std::expected<void, std::string> commit_uploaded_file_vfs_with_ops(
    const Path &temporary_path,
    const Path &destination_path,
    bool overwrite,
    const VfsCommitOps &ops
)
{
    if (auto mkdir_result = create_directories_vfs(destination_path.parent_path()); !mkdir_result) {
        return std::unexpected("Failed to create upload destination directory: " + mkdir_result.error());
    }
    if (!overwrite) {
        struct stat existing {};
        if (ops.stat_fn(destination_path.c_str(), &existing) == 0) {
            return std::unexpected("Upload destination already exists");
        }
        if (errno != ENOENT) {
            return std::unexpected(
                       "Failed to inspect upload destination: " + std::string(std::strerror(errno))
                   );
        }
        if (auto copy_result = ops.copy_fn(temporary_path, destination_path, false); !copy_result) {
            if (copy_result.error().find("Destination already exists:") == 0) {
                return std::unexpected("Upload destination already exists");
            }
            return std::unexpected("Failed to commit uploaded file: " + copy_result.error());
        }
        return {};
    }

    struct stat existing {};
    if (ops.stat_fn(destination_path.c_str(), &existing) == 0 && S_ISDIR(existing.st_mode)) {
        return std::unexpected("Failed to commit uploaded file: destination is a directory");
    }

    auto make_short_sibling = [&](const char *prefix, int index) -> Path {
        return detail::make_upload_sibling_path(destination_path, prefix, index);
    };

    // Replace destination with source_on_dest_mount without ever truncating
    // destination in place: move destination aside to a short sibling backup
    // in parent_dir (length independent of destination basename), rename source
    // into place, and explicitly report if restoring the backup also fails.
    auto replace_with_backup_rollback = [&](const Path & source_on_dest_mount) -> std::expected<int, std::string> {
        Path backup_path;
        bool backed_up = false;
        for (int attempt = 0; attempt < detail::UPLOAD_SIBLING_MAX_ATTEMPTS; ++attempt)
        {
            Path candidate = make_short_sibling("_bb", attempt);
            if (detail::paths_equal_case_insensitive(candidate, destination_path) ||
                    detail::paths_equal_case_insensitive(candidate, source_on_dest_mount)) {
                continue;
            }
            struct stat st {};
            if (ops.stat_fn(candidate.c_str(), &st) == 0) {
                continue;
            }
            if (errno != ENOENT) {
                return std::unexpected(
                           "Failed to inspect backup sibling path: " + std::string(std::strerror(errno))
                       );
            }
            if (ops.rename_fn(destination_path.c_str(), candidate.c_str()) == 0) {
                backup_path = std::move(candidate);
                backed_up = true;
                break;
            }
            const int backup_errno = errno;
            if (backup_errno == EEXIST) {
                continue;
            }
            return std::unexpected(
                       "Failed to back up upload destination before overwrite: " +
                       std::string(std::strerror(backup_errno))
                   );
        }
        if (!backed_up)
        {
            return std::unexpected("Failed to allocate unique backup sibling path for upload commit");
        }
        if (ops.rename_fn(source_on_dest_mount.c_str(), destination_path.c_str()) == 0)
        {
            (void)ops.unlink_fn(backup_path.c_str());
            return 0;
        }
        const int replace_errno = errno;
        if (ops.rename_fn(backup_path.c_str(), destination_path.c_str()) != 0)
        {
            const int rollback_errno = errno;
            return std::unexpected(
                       "Failed to commit uploaded file (" + std::string(std::strerror(replace_errno)) +
                       ") and failed to restore original destination (" +
                       std::string(std::strerror(rollback_errno)) +
                       "); original file preserved at '" + backup_path.generic_string() + "'"
                   );
        }
        return replace_errno;
    };

    // Stage the upload into a short sibling file on the destination mount via
    // O_CREAT|O_EXCL (overwrite=false). If another writer claims a candidate
    // between stat() and open(), never unlink their file — try the next slot.
    // Partial files created exclusively by copy_fn are cleaned up by copy_fn.
    auto stage_onto_destination_mount = [&]() -> std::expected<Path, std::string> {
        std::string last_conflict_error;
        for (int attempt = 0; attempt < detail::UPLOAD_SIBLING_MAX_ATTEMPTS; ++attempt)
        {
            Path candidate = make_short_sibling("_st", attempt);
            // Case-insensitive compare matters on FATFS: staging must never
            // exclusively create a name that the destination mount resolves
            // to the destination itself (e.g. candidate `_st1a2b3.000` vs
            // target `_ST1A2B3.000`), which would publish the target early.
            if (detail::paths_equal_case_insensitive(candidate, destination_path) ||
                    detail::paths_equal_case_insensitive(candidate, temporary_path)) {
                continue;
            }
            struct stat st {};
            if (ops.stat_fn(candidate.c_str(), &st) == 0) {
                continue;
            }
            if (errno != ENOENT) {
                return std::unexpected(
                           "Failed to inspect temporary sibling path: " + std::string(std::strerror(errno))
                       );
            }
            auto copy_result = ops.copy_fn(temporary_path, candidate, false);
            if (copy_result) {
                return candidate;
            }
            if (copy_result.error().find("Destination already exists:") == 0) {
                last_conflict_error = copy_result.error();
                continue;
            }
            return std::unexpected(
                       "Failed to stage uploaded file onto destination mount: " + copy_result.error()
                   );
        }
        if (!last_conflict_error.empty())
        {
            return std::unexpected(
                       "Failed to stage uploaded file onto destination mount: " + last_conflict_error
                   );
        }
        return std::unexpected("Failed to allocate unique temporary sibling path for upload commit");
    };

    if (ops.rename_fn(temporary_path.c_str(), destination_path.c_str()) == 0) {
        return {};
    }
    int rename_errno = errno;

    // Some ESP VFS backends (e.g. FATFS) return EEXIST when renaming over an
    // existing regular file. Move destination aside and swap via rename with
    // rollback so the original file is preserved on any failure.
    if (rename_errno == EEXIST) {
        auto replace_result = replace_with_backup_rollback(temporary_path);
        if (!replace_result) {
            return std::unexpected(replace_result.error());
        }
        if (*replace_result == 0) {
            return {};
        }
        if (*replace_result != EXDEV) {
            return std::unexpected(
                       "Failed to commit uploaded file: " + std::string(std::strerror(*replace_result))
                   );
        }
        // Source turned out to be on a different mount; fall through to staging
        // now that the original destination has been verified restored.
        rename_errno = EXDEV;
    }

    // Cross-mount move (EXDEV): copy the complete upload to a new short sibling
    // file on the destination mount first, leaving the original destination
    // untouched if allocation, read, or write fails, then swap into place.
    if (rename_errno == EXDEV) {
        auto staged_path = stage_onto_destination_mount();
        if (!staged_path) {
            return std::unexpected(staged_path.error());
        }
        if (ops.rename_fn(staged_path->c_str(), destination_path.c_str()) == 0) {
            return {};
        }
        const int staged_rename_errno = errno;
        if (staged_rename_errno == EEXIST) {
            auto replace_result = replace_with_backup_rollback(*staged_path);
            if (!replace_result) {
                (void)ops.unlink_fn(staged_path->c_str());
                return std::unexpected(replace_result.error());
            }
            if (*replace_result == 0) {
                return {};
            }
            (void)ops.unlink_fn(staged_path->c_str());
            return std::unexpected(
                       "Failed to commit uploaded file: " + std::string(std::strerror(*replace_result))
                   );
        }
        (void)ops.unlink_fn(staged_path->c_str());
        return std::unexpected(
                   "Failed to commit uploaded file: " + std::string(std::strerror(staged_rename_errno))
               );
    }

    return std::unexpected("Failed to commit uploaded file: " + std::string(std::strerror(rename_errno)));
}

inline std::expected<void, std::string> commit_uploaded_file_vfs(
    const Path &temporary_path,
    const Path &destination_path,
    bool overwrite
)
{
    return commit_uploaded_file_vfs_with_ops(temporary_path, destination_path, overwrite, VfsCommitOps{});
}

} // namespace esp_brookesia::system::core
