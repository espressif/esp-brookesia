/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "perf_gsp_surface.hpp"

#include "brookesia/gui_gsp/app_host.hpp"

#include "perf_frame_wrap_gsp.hpp"

namespace brookesia::perf_eval {

namespace {

esp_gsp_handle_t session_handle()
{
    const esp_brookesia::gui::gsp::SessionBorrowTicket ticket =
        esp_brookesia::gui::gsp::session_borrow_ticket();
    if (ticket.handle != nullptr && ticket.identity != 0u) {
        uint32_t ignored = 0;
        perf_gsp_note_session(static_cast<esp_gsp_handle_t>(ticket.handle), ticket.identity, &ignored);
    }
    auto *host = esp_brookesia::gui::gsp::AppHost::current();
    return (host != nullptr) ? host->handle() : nullptr;
}

} // namespace

std::expected<void, std::string> PerfEvalGspSurface::require_handle()
{
    if (session_handle() == nullptr) {
        return std::unexpected("GSP session is not running");
    }
    return {};
}

std::expected<void, std::string> PerfEvalGspSurface::show_scene(uint16_t scene)
{
    esp_gsp_handle_t handle = session_handle();
    if (handle == nullptr) {
        return std::unexpected("GSP session is not running");
    }
    if (esp_gsp_goto_scene(handle, scene, ESP_GSP_NO_TRANSITION) != ESP_GSP_OK) {
        return std::unexpected("esp_gsp_goto_scene failed");
    }
    return {};
}

std::expected<void, std::string> PerfEvalGspSurface::set_text(gsp_component_key_t key, const char *text)
{
    esp_gsp_handle_t handle = session_handle();
    if (handle == nullptr) {
        return std::unexpected("GSP session is not running");
    }
    if (esp_gsp_component_set_text(handle, key, text) != ESP_GSP_OK) {
        return std::unexpected("esp_gsp_component_set_text failed");
    }
    return {};
}

std::expected<void, std::string> PerfEvalGspSurface::set_value(gsp_component_key_t key, int32_t value)
{
    esp_gsp_handle_t handle = session_handle();
    if (handle == nullptr) {
        return std::unexpected("GSP session is not running");
    }
    if (esp_gsp_component_set_value(handle, key, value) != ESP_GSP_OK) {
        return std::unexpected("esp_gsp_component_set_value failed");
    }
    return {};
}

void PerfEvalGspSurface::disable_swipe()
{
    esp_gsp_handle_t handle = session_handle();
    if (handle != nullptr) {
        (void)esp_gsp_set_swipe_enabled(handle, false);
    }
}

} // namespace brookesia::perf_eval
