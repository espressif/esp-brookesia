/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <memory>
#include <span>
#include <string>

#include "brookesia/gui_gsp/session.hpp"

namespace esp_brookesia::gui::gsp {

/**
 * @brief Loads one compiled bundle and runs it in a Session for a system app.
 *
 * Owns loaded deployable bundles and decompressed bytes until stop() succeeds.
 * The display lease and callback owner keep borrowed resources alive while the
 * session is running, including during deferred cleanup after destruction.
 */
class AppHost {
public:
    AppHost();
    ~AppHost();

    AppHost(const AppHost &) = delete;
    AppHost &operator=(const AppHost &) = delete;

    std::expected<void, std::string> start(
        std::span<const std::byte> bytes, const DisplayLease &display, Session::EventCallback on_event, void *user_ctx,
        std::shared_ptr<void> callback_owner = {}
    );
    std::expected<void, std::string> start(
        std::shared_ptr<const Bundle> bundle, const DisplayLease &display, Session::EventCallback on_event,
        void *user_ctx, std::shared_ptr<void> callback_owner = {}
    );
    std::expected<void, std::string> start(
        const esp_gsp_config_t &config, const DisplayLease &display, Session::EventCallback on_event, void *user_ctx,
        std::shared_ptr<void> callback_owner, std::shared_ptr<const void> bundle_owner
    );
    std::expected<void, std::string> stop();

    bool running() const;
    esp_gsp_handle_t handle() const;
    static AppHost *current();
    const std::shared_ptr<const Bundle> &bundle() const;
    void *event_user_ctx() const;

private:
    class Impl;
    std::unique_ptr<Impl> impl_;
};

// One published session instance. identity 0 means nothing is borrowable.
// stop() clears the identity before Session::stop frees the object. The next
// successful start publishes a new identity, including when the address is reused.
struct SessionBorrowTicket {
    void *handle = nullptr;
    uint64_t identity = 0;
};

SessionBorrowTicket session_borrow_ticket();

// publish runs after a session exists. release runs before that object is freed
// and must revoke the identity publish created. copy snapshots the current
// ticket. Null hooks leave the host unchanged.
void set_session_probe(void (*publish)(void *handle), void (*release)(void *handle),
                       void (*copy)(void **handle, uint64_t *identity));
} // namespace esp_brookesia::gui::gsp
