/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <string_view>

namespace esp_brookesia::lib_utils {

enum class ScreenSource {
    Json,
    Native,
};

enum class ScreenLayer {
    SystemBottom = 0,
    AppDefault = 1,
    AppTop = 2,
};

inline constexpr std::string_view SYSTEM_SCREEN_OWNER = "system";

struct ScreenDescriptor {
    std::string id;
    std::string path;
    std::string owner;
    ScreenLayer layer = ScreenLayer::AppDefault;
    int32_t z_order = 0;
    ScreenSource source = ScreenSource::Json;
    std::function<void()> show;
    std::function<void()> hide;
    std::function<void()> destroy;
    std::function<void()> prewarm;
    bool prewarm_on_start = false;
};

class ScreenRegistry {
public:
    void register_screen(ScreenDescriptor descriptor)
    {
        if (descriptor.id.empty()) {
            return;
        }
        Entry entry;
        entry.descriptor = std::move(descriptor);
        entries_[entry.descriptor.id] = std::move(entry);
    }

    bool unregister_screen(std::string_view id)
    {
        auto it = entries_.find(std::string(id));
        if (it == entries_.end()) {
            return false;
        }
        entries_.erase(it);
        for (auto action = actions_.begin(); action != actions_.end();) {
            if (action->second == id) {
                action = actions_.erase(action);
            } else {
                ++action;
            }
        }
        if (active_id_ == id) {
            active_id_.clear();
        }
        for (auto active = active_by_owner_.begin(); active != active_by_owner_.end();) {
            if (active->second == id) {
                active = active_by_owner_.erase(active);
            } else {
                ++active;
            }
        }
        for (auto active = last_active_by_owner_.begin(); active != last_active_by_owner_.end();) {
            if (active->second == id) {
                active = last_active_by_owner_.erase(active);
            } else {
                ++active;
            }
        }
        return true;
    }

    void bind_action(std::string action, std::string screen_id)
    {
        if (action.empty() || screen_id.empty()) {
            return;
        }
        actions_[std::move(action)] = std::move(screen_id);
    }

    bool navigate(std::string_view action)
    {
        const auto it = actions_.find(std::string(action));
        return it != actions_.end() && show(it->second);
    }

    bool show(std::string_view id)
    {
        Entry *entry = find(id);
        if (entry == nullptr) {
            return false;
        }
        for (auto &pair : entries_) {
            if (pair.first != id && same_group(pair.second, *entry)) {
                hide_entry(pair.second);
            }
        }
        entry->created = true;
        if (entry->descriptor.show) {
            entry->descriptor.show();
        }
        entry->visible = true;
        active_id_ = std::string(id);
        active_by_owner_[entry->descriptor.owner] = std::string(id);
        /* Overlay and system layers must not replace the main page that
         * show_group restores. Only a primary screen updates that history. */
        if (entry->descriptor.layer == ScreenLayer::AppDefault) {
            last_active_by_owner_[entry->descriptor.owner] = std::string(id);
        }
        return true;
    }

    bool hide(std::string_view id)
    {
        Entry *entry = find(id);
        if (entry == nullptr) {
            return false;
        }
        hide_entry(*entry);
        if (active_id_ == id) {
            active_id_.clear();
        }
        auto active = active_by_owner_.find(entry->descriptor.owner);
        if (active != active_by_owner_.end() && active->second == id) {
            active_by_owner_.erase(active);
        }
        return true;
    }

    bool destroy(std::string_view id)
    {
        Entry *entry = find(id);
        if (entry == nullptr) {
            return false;
        }
        destroy_entry(*entry);
        return true;
    }

    bool prewarm(std::string_view id)
    {
        Entry *entry = find(id);
        if (entry == nullptr) {
            return false;
        }
        if (entry->created) {
            return true;
        }
        entry->created = true;
        if (entry->descriptor.prewarm) {
            entry->descriptor.prewarm();
        }
        hide_entry(*entry);
        return true;
    }

    void show_group(std::string_view owner)
    {
        for (auto &pair : entries_) {
            if (pair.first != owner &&
                    pair.second.descriptor.owner != SYSTEM_SCREEN_OWNER &&
                    pair.second.descriptor.layer != ScreenLayer::SystemBottom) {
                hide_entry(pair.second);
            }
        }
        for (auto it = active_by_owner_.begin(); it != active_by_owner_.end();) {
            if (it->first != owner && it->first != SYSTEM_SCREEN_OWNER) {
                if (active_id_ == it->second) {
                    active_id_.clear();
                }
                it = active_by_owner_.erase(it);
            } else {
                ++it;
            }
        }
        /* Snapshot before the overlay shows. show() no longer records overlays
         * as the last main page, and reading first keeps that independent of
         * map order if a future caller does. */
        const std::string restore(last_active(owner));
        for (auto &pair : entries_) {
            if (pair.second.descriptor.owner == owner &&
                    pair.second.descriptor.layer != ScreenLayer::AppDefault) {
                (void)show(pair.first);
            }
        }
        auto last = restore;
        if (!last.empty()) {
            Entry *entry = find(last);
            if (entry != nullptr && entry->descriptor.layer == ScreenLayer::AppDefault) {
                (void)show(last);
                return;
            }
        }
        for (auto &pair : entries_) {
            if (pair.second.descriptor.owner == owner &&
                    pair.second.descriptor.layer == ScreenLayer::AppDefault) {
                (void)show(pair.first);
                return;
            }
        }
    }

    void hide_group(std::string_view owner)
    {
        for (auto &pair : entries_) {
            if (pair.second.descriptor.owner == owner) {
                hide_entry(pair.second);
            }
        }
        auto active = active_by_owner_.find(std::string(owner));
        if (active != active_by_owner_.end()) {
            if (active_id_ == active->second) {
                active_id_.clear();
            }
            active_by_owner_.erase(active);
        }
    }

    void hide_group(std::string_view owner, ScreenLayer layer)
    {
        for (auto &pair : entries_) {
            if (pair.second.descriptor.owner == owner && pair.second.descriptor.layer == layer) {
                hide_entry(pair.second);
            }
        }
        auto active = active_by_owner_.find(std::string(owner));
        if (active != active_by_owner_.end()) {
            Entry *entry = find(active->second);
            if (entry == nullptr || entry->descriptor.layer == layer) {
                if (active_id_ == active->second) {
                    active_id_.clear();
                }
                active_by_owner_.erase(active);
            }
        }
    }

    void destroy_group(std::string_view owner)
    {
        for (auto &pair : entries_) {
            if (pair.second.descriptor.owner == owner) {
                destroy_entry(pair.second);
            }
        }
        auto active = active_by_owner_.find(std::string(owner));
        if (active != active_by_owner_.end()) {
            if (active_id_ == active->second) {
                active_id_.clear();
            }
            active_by_owner_.erase(active);
        }
        last_active_by_owner_.erase(std::string(owner));
    }

    void prewarm_group(std::string_view owner)
    {
        for (auto &pair : entries_) {
            Entry &entry = pair.second;
            if (entry.descriptor.owner != owner || !entry.descriptor.prewarm_on_start ||
                    entry.created) {
                continue;
            }
            prewarm(pair.first);
        }
    }

    void prewarm_all()
    {
        for (auto &pair : entries_) {
            Entry &entry = pair.second;
            if (!entry.descriptor.prewarm_on_start || entry.created) {
                continue;
            }
            prewarm(pair.first);
        }
    }

    bool contains(std::string_view id) const
    {
        return entries_.find(std::string(id)) != entries_.end();
    }

    bool is_visible(std::string_view id) const
    {
        auto it = entries_.find(std::string(id));
        return it != entries_.end() && it->second.visible;
    }

    std::string_view active() const
    {
        return active_id_;
    }

    std::string_view active(std::string_view owner) const
    {
        auto it = active_by_owner_.find(std::string(owner));
        return it == active_by_owner_.end() ? std::string_view() : std::string_view(it->second);
    }

    std::string_view last_active(std::string_view owner) const
    {
        auto it = last_active_by_owner_.find(std::string(owner));
        return it == last_active_by_owner_.end() ? std::string_view() : std::string_view(it->second);
    }

private:
    struct Entry {
        ScreenDescriptor descriptor;
        bool created = false;
        bool visible = false;
    };

    Entry *find(std::string_view id)
    {
        auto it = entries_.find(std::string(id));
        return it == entries_.end() ? nullptr : &it->second;
    }

    static bool same_group(const Entry &lhs, const Entry &rhs)
    {
        return lhs.descriptor.owner == rhs.descriptor.owner &&
               lhs.descriptor.layer == rhs.descriptor.layer;
    }

    void hide_entry(Entry &entry)
    {
        if (!entry.created) {
            return;
        }
        if (entry.descriptor.hide) {
            entry.descriptor.hide();
        }
        entry.visible = false;
    }

    void destroy_entry(Entry &entry)
    {
        if (entry.created && entry.descriptor.destroy) {
            entry.descriptor.destroy();
        }
        entry.created = false;
        entry.visible = false;
        if (active_id_ == entry.descriptor.id) {
            active_id_.clear();
        }
        auto active = active_by_owner_.find(entry.descriptor.owner);
        if (active != active_by_owner_.end() && active->second == entry.descriptor.id) {
            active_by_owner_.erase(active);
        }
        auto last = last_active_by_owner_.find(entry.descriptor.owner);
        if (last != last_active_by_owner_.end() && last->second == entry.descriptor.id) {
            last_active_by_owner_.erase(last);
        }
    }

    std::map<std::string, Entry> entries_;
    std::map<std::string, std::string> actions_;
    std::map<std::string, std::string> active_by_owner_;
    std::map<std::string, std::string> last_active_by_owner_;
    std::string active_id_;
};

} // namespace esp_brookesia::lib_utils
