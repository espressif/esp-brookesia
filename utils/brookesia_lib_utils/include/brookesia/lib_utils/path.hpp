/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <iterator>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace esp_brookesia::lib_utils {

/// Minimal path value type replacing std::filesystem::path across
/// brookesia components to avoid pulling libstdc++ filesystem/locale code
/// into ESP firmware. Provides string joining/decomposition/normalization
/// and component iteration for POSIX ('/') and Windows drive ('X:/') roots.
/// Known deviations from std::filesystem::path: lexically_normal() drops a
/// trailing separator (except for root "/" or "X:/"), operator== compares
/// raw normalized/unnormalized strings verbatim, ComponentIterator yields
/// Path values, and lexically_relative() normalizes both operands first.
class Path {
public:
    Path() = default;
    Path(const char *text) : value_(text ? text : "") {}
    Path(std::string_view text) : value_(text) {}
    Path(const std::string &text) : value_(text) {}
    Path(std::string &&text) : value_(std::move(text)) {}

    std::string string() const
    {
        return value_;
    }
    std::string generic_string() const
    {
        return value_;
    }
    const std::string &native() const noexcept
    {
        return value_;
    }
    const char *c_str() const noexcept
    {
        return value_.c_str();
    }
    bool empty() const
    {
        return value_.empty();
    }
    bool is_absolute() const
    {
        return root_prefix_length() > 0;
    }

    Path root_path() const
    {
        const size_t root_len = root_prefix_length();
        return root_len > 0 ? Path(value_.substr(0, root_len)) : Path();
    }

    Path relative_path() const
    {
        const size_t root_len = root_prefix_length();
        if (root_len == 0) {
            return *this;
        }
        const size_t pos = value_.find_first_not_of('/', root_len);
        return (pos == std::string::npos) ? Path() : Path(value_.substr(pos));
    }

    Path &operator/=(const Path &rhs)
    {
        if (rhs.value_.empty()) {
            return *this;
        }
        if (rhs.is_absolute()) {
            if (this != &rhs) {
                value_ = rhs.value_;
            }
        } else if (value_.empty()) {
            value_ = rhs.value_;
        } else {
            const std::string rhs_copy = (this == &rhs) ? value_ : std::string();
            const std::string &rhs_ref = (this == &rhs) ? rhs_copy : rhs.value_;
            if (value_.back() != '/') {
                value_ += '/';
            }
            value_ += rhs_ref;
        }
        return *this;
    }

    friend Path operator/(const Path &lhs, const Path &rhs)
    {
        Path result(lhs);
        result /= rhs;
        return result;
    }

    Path filename() const
    {
        const size_t pos = value_.rfind('/');
        if (pos == std::string::npos) {
            return Path(value_);
        }
        return Path(value_.substr(pos + 1));
    }

    bool has_filename() const
    {
        return !filename().empty();
    }

    Path parent_path() const
    {
        if (value_.empty()) {
            return Path();
        }
        const size_t root_len = root_prefix_length();
        if (root_len > 0 && value_.size() == root_len) {
            return Path(value_);
        }
        /* Trailing separator: the filename component is empty, so the
         * parent is the path without the trailing separator(s), preserving
         * the root prefix ("/" or "X:/"). */
        if (value_.size() > root_len && value_.back() == '/') {
            std::string trimmed = value_;
            const size_t min_len = (root_len > 0) ? root_len : 1;
            while (trimmed.size() > min_len && trimmed.back() == '/') {
                trimmed.pop_back();
            }
            return Path(std::move(trimmed));
        }
        const size_t pos = value_.rfind('/');
        if (pos == std::string::npos) {
            return Path();
        }
        if (root_len > 0 && pos < root_len) {
            return Path(value_.substr(0, root_len));
        }
        std::string parent = value_.substr(0, pos);
        const size_t min_len = (root_len > 0) ? root_len : 1;
        while (parent.size() > min_len && parent.back() == '/') {
            parent.pop_back();
        }
        return Path(std::move(parent));
    }

    bool has_parent_path() const
    {
        return parent_path() != Path();
    }

    Path extension() const
    {
        const std::string name = filename().value_;
        if (name == "." || name == "..") {
            return Path();
        }
        const size_t pos = name.rfind('.');
        if (pos == std::string::npos || pos == 0) {
            return Path();
        }
        return Path(name.substr(pos));
    }

    Path stem() const
    {
        const std::string name = filename().value_;
        const std::string ext = extension().value_;
        return Path(name.substr(0, name.size() - ext.size()));
    }

    Path lexically_normal() const
    {
        if (value_.empty()) {
            return Path();
        }
        const size_t root_len = root_prefix_length();
        const bool absolute = (root_len > 0);
        std::vector<std::string> parts;
        size_t i = root_len;
        while (i <= value_.size()) {
            size_t j = value_.find('/', i);
            if (j == std::string::npos) {
                j = value_.size();
            }
            std::string_view comp(value_.data() + i, j - i);
            if (comp == "..") {
                if (!parts.empty() && parts.back() != "..") {
                    parts.pop_back();
                } else if (!absolute) {
                    parts.emplace_back("..");
                }
            } else if (!comp.empty() && comp != ".") {
                parts.emplace_back(comp);
            }
            if (j == value_.size()) {
                break;
            }
            i = j + 1;
        }
        std::string result = absolute ? value_.substr(0, root_len) : "";
        for (size_t k = 0; k < parts.size(); k++) {
            if (k > 0) {
                result += '/';
            }
            result += parts[k];
        }
        if (result.empty()) {
            return Path(".");
        }
        return Path(result);
    }

    Path lexically_relative(const Path &base) const
    {
        const Path self = lexically_normal();
        const Path base_normalized = base.lexically_normal();
        const size_t self_root_len = self.root_prefix_length();
        const size_t base_root_len = base_normalized.root_prefix_length();
        if (self_root_len != base_root_len ||
                self.value_.compare(0, self_root_len, base_normalized.value_, 0, base_root_len) != 0) {
            return Path();
        }
        const std::vector<std::string> self_parts = self.split_components(self_root_len);
        const std::vector<std::string> base_parts = base_normalized.split_components(base_root_len);
        size_t common = 0;
        while (common < self_parts.size() && common < base_parts.size() &&
                self_parts[common] == base_parts[common]) {
            common++;
        }
        int up_count = 0;
        for (size_t i = common; i < base_parts.size(); i++) {
            if (base_parts[i] == "..") {
                up_count--;
            } else {
                up_count++;
            }
        }
        if (up_count < 0) {
            return Path();
        }
        std::string result;
        for (int i = 0; i < up_count; i++) {
            if (!result.empty()) {
                result += '/';
            }
            result += "..";
        }
        for (size_t i = common; i < self_parts.size(); i++) {
            if (!result.empty()) {
                result += '/';
            }
            result += self_parts[i];
        }
        if (result.empty()) {
            return Path(".");
        }
        return Path(result);
    }

    /* Forward iteration over '/'-separated components, mirroring
     * std::filesystem::path iteration: an absolute path yields "/" as its
     * first component and empty components (repeated separators) are
     * skipped. */
    class ComponentIterator {
    public:
        using iterator_category = std::forward_iterator_tag;
        using value_type = Path;
        using difference_type = std::ptrdiff_t;
        using pointer = Path;
        using reference = Path;

        ComponentIterator() : path_(nullptr), pos_(std::string::npos), root_stage_(0) {}
        ComponentIterator(const Path *path, size_t pos, int root_stage)
            : path_(path), pos_(pos), root_stage_(root_stage) {}

        Path operator*() const
        {
            if (root_stage_ == 2) {
                return Path(path_->value_.substr(0, 2));
            }
            if (root_stage_ == 1) {
                return Path("/");
            }
            const size_t end = path_->value_.find('/', pos_);
            return Path(path_->value_.substr(pos_, end - pos_));
        }
        ComponentIterator &operator++()
        {
            if (root_stage_ == 2) {
                root_stage_ = 1;
                return *this;
            }
            if (root_stage_ == 1) {
                root_stage_ = 0;
                pos_ = path_->value_.find_first_not_of('/', path_->root_prefix_length());
                return *this;
            }
            const size_t end = path_->value_.find('/', pos_);
            if (end == std::string::npos) {
                pos_ = std::string::npos;
                return *this;
            }
            pos_ = path_->value_.find_first_not_of('/', end);
            return *this;
        }
        ComponentIterator operator++(int)
        {
            ComponentIterator tmp(*this);
            ++(*this);
            return tmp;
        }
        bool operator==(const ComponentIterator &other) const
        {
            return path_ == other.path_ && pos_ == other.pos_ && root_stage_ == other.root_stage_;
        }
        bool operator!=(const ComponentIterator &other) const
        {
            return !(*this == other);
        }

    private:
        const Path *path_;
        size_t pos_;
        int root_stage_;
    };

    ComponentIterator begin() const
    {
        if (value_.empty()) {
            return end();
        }
        const size_t root_len = root_prefix_length();
        if (root_len == 3) {
            return ComponentIterator(this, 0, 2);
        }
        if (root_len == 1) {
            return ComponentIterator(this, 0, 1);
        }
        const size_t pos = value_.find_first_not_of('/');
        return ComponentIterator(this, pos, 0);
    }
    ComponentIterator end() const
    {
        return ComponentIterator(this, std::string::npos, 0);
    }

    friend bool operator==(const Path &lhs, const Path &rhs)
    {
        return lhs.value_ == rhs.value_;
    }
    friend bool operator!=(const Path &lhs, const Path &rhs)
    {
        return !(lhs == rhs);
    }
    friend bool operator<(const Path &lhs, const Path &rhs)
    {
        return lhs.value_ < rhs.value_;
    }

private:
    static bool is_ascii_alpha(char ch) noexcept
    {
        return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
    }

    size_t root_prefix_length() const noexcept
    {
        if (value_.empty()) {
            return 0;
        }
        if (value_.front() == '/') {
            return 1;
        }
        if (value_.size() >= 3 && is_ascii_alpha(value_[0]) && value_[1] == ':' && value_[2] == '/') {
            return 3;
        }
        return 0;
    }

    std::vector<std::string> split_components(size_t start_pos = 0) const
    {
        std::vector<std::string> parts;
        size_t i = value_.find_first_not_of('/', start_pos);
        while (i != std::string::npos) {
            size_t j = value_.find('/', i);
            if (j == std::string::npos) {
                j = value_.size();
            }
            const std::string_view component(value_.data() + i, j - i);
            if (component != ".") {
                parts.emplace_back(component);
            }
            i = (j < value_.size()) ? value_.find_first_not_of('/', j) : std::string::npos;
        }
        return parts;
    }

    std::string value_;
};

} // namespace esp_brookesia::lib_utils

namespace std {
template<> struct hash<esp_brookesia::lib_utils::Path> {
    size_t operator()(const esp_brookesia::lib_utils::Path &path) const noexcept
    {
        return std::hash<std::string_view> {}(path.native());
    }
};
} // namespace std
