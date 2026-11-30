/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <atomic>
#include <cstring>
#include <utility>

#if defined(BROOKESIA_GUI_GSP_DESKTOP)
#   include <cstdlib>
namespace {
void heap_caps_free(void *pointer)
{
    std::free(pointer);
}
#if defined(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES) && CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES
constexpr int MALLOC_CAP_SPIRAM = 0;
constexpr int MALLOC_CAP_8BIT = 0;
void *heap_caps_aligned_alloc(size_t alignment, size_t size, int)
{
    return std::aligned_alloc(alignment, ((size + alignment - 1) / alignment) * alignment);
}
#endif
}
#else
#   include "esp_heap_caps.h"
#endif
#if defined(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES) && CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES
#   include <cstdint>
#   include "zlib.h"
#endif

#if defined(BROOKESIA_GUI_GSP_HOST_TEST)
#   include "sdk_stubs.hpp"
#   include "host_log_stubs.hpp"
#else
#   include "private/utils.hpp"
#endif

#include "brookesia/gui_gsp/app_host.hpp"
#include "brookesia/gui_gsp/bundle.hpp"

namespace esp_brookesia::gui::gsp {

namespace {

std::atomic<AppHost *> s_current{nullptr};

void clear_current(AppHost *host)
{
    s_current.compare_exchange_strong(host, nullptr, std::memory_order_acq_rel);
}
#if defined(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES) && CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES
constexpr char COMPRESSED_MAGIC[] = "BGZ1";
constexpr size_t COMPRESSED_HEADER_SIZE = 16;
constexpr size_t MAX_EXPANDED_BUNDLE_BYTES = 8 * 1024 * 1024;
constexpr size_t BUNDLE_ALIGNMENT = 64;

struct HeapDeleter {
    void operator()(std::byte *bytes) const
    {
        heap_caps_free(bytes);
    }
};

struct ExpandedBundle {
    std::unique_ptr<std::byte, HeapDeleter> bytes;
    size_t size = 0;
};

bool has_compressed_magic(std::span<const std::byte> bytes)
{
    return bytes.size() >= 4 && std::memcmp(bytes.data(), COMPRESSED_MAGIC, 4) == 0;
}

uint32_t read_u32_le(const std::byte *bytes)
{
    return static_cast<uint32_t>(std::to_integer<uint8_t>(bytes[0])) |
           (static_cast<uint32_t>(std::to_integer<uint8_t>(bytes[1])) << 8) |
           (static_cast<uint32_t>(std::to_integer<uint8_t>(bytes[2])) << 16) |
           (static_cast<uint32_t>(std::to_integer<uint8_t>(bytes[3])) << 24);
}

std::expected<ExpandedBundle, std::string> expand_compiled_bundle(std::span<const std::byte> envelope)
{
    if (envelope.size() < COMPRESSED_HEADER_SIZE) {
        return std::unexpected("Compressed GSP bundle header is truncated");
    }
    const auto expanded_size = read_u32_le(envelope.data() + 4);
    const auto compressed_size = read_u32_le(envelope.data() + 8);
    const auto expected_crc = read_u32_le(envelope.data() + 12);
    if (expanded_size < 4 || expanded_size > MAX_EXPANDED_BUNDLE_BYTES ||
            compressed_size == 0 || compressed_size != envelope.size() - COMPRESSED_HEADER_SIZE) {
        return std::unexpected("Compressed GSP bundle has an invalid size");
    }

    ExpandedBundle result;
    result.size = expanded_size;
    result.bytes.reset(static_cast<std::byte *>(heap_caps_aligned_alloc(
                           BUNDLE_ALIGNMENT, result.size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
    if (!result.bytes) {
        return std::unexpected("Unable to allocate aligned PSRAM for expanded GSP bundle");
    }
    z_stream stream{};
    stream.next_in = reinterpret_cast<Bytef *>(const_cast<std::byte *>(envelope.data() + COMPRESSED_HEADER_SIZE));
    stream.avail_in = compressed_size;
    stream.next_out = reinterpret_cast<Bytef *>(result.bytes.get());
    stream.avail_out = expanded_size;
    if (inflateInit(&stream) != Z_OK) {
        return std::unexpected("Unable to initialize GSP bundle decompression");
    }
    const int decode_result = inflate(&stream, Z_FINISH);
    const int finish_result = inflateEnd(&stream);
    if (decode_result != Z_STREAM_END || finish_result != Z_OK ||
            stream.total_in != compressed_size || stream.total_out != expanded_size ||
            std::memcmp(result.bytes.get(), "GSPB", 4) != 0) {
        return std::unexpected("Compressed GSP bundle is truncated or invalid");
    }
    const auto actual_crc = crc32(0, reinterpret_cast<const Bytef *>(result.bytes.get()), result.size);
    if (actual_crc != expected_crc) {
        return std::unexpected("Compressed GSP bundle CRC does not match the compiled original");
    }
    return result;
}
#endif

using PublishHook = void (*)(void *);
using ReleaseHook = void (*)(void *);
using CopyHook = void (*)(void **, uint64_t *);

std::atomic<PublishHook> s_publish{nullptr};
std::atomic<ReleaseHook> s_release{nullptr};
std::atomic<CopyHook> s_copy{nullptr};

void publish_borrow(Session &session)
{
    if (!session.running()) {
        return;
    }
    void *handle = session.handle();
    const PublishHook publish = s_publish.load(std::memory_order_acquire);
    if (handle != nullptr && publish != nullptr) {
        publish(handle);
    }
}

} // namespace

class AppHost::Impl {
public:
    Session session{};
    std::shared_ptr<const Bundle> bundle{};
    std::shared_ptr<std::byte> owned_bytes;
    void *event_user_ctx = nullptr;
};

AppHost::AppHost()
    : impl_(std::make_unique<Impl>())
{
}

AppHost::~AppHost()
{
    // Session cleanup frees the object after this destructor returns. Revoke
    // the borrow first, including when the caller destroyed the host without
    // an explicit stop().
    void *borrowed = nullptr;
    if ((impl_ != nullptr) && impl_->session.running()) {
        borrowed = impl_->session.handle();
    }
    if (borrowed != nullptr) {
        const auto release = s_release.load(std::memory_order_acquire);
        if (release != nullptr) {
            release(borrowed);
        }
    }
    clear_current(this);
}

std::expected<void, std::string> AppHost::start(
    std::span<const std::byte> bytes, const DisplayLease &display, Session::EventCallback on_event, void *user_ctx,
    std::shared_ptr<void> callback_owner
)
{
    if (running()) {
        return std::unexpected("GSP app host is already running");
    }

    auto loaded = Bundle::load(bytes);
    if (!loaded) {
        return std::unexpected(loaded.error());
    }
    return start(std::move(loaded.value()), display, on_event, user_ctx, std::move(callback_owner));
}

std::expected<void, std::string> AppHost::start(
    std::shared_ptr<const Bundle> bundle, const DisplayLease &display, Session::EventCallback on_event, void *user_ctx,
    std::shared_ptr<void> callback_owner
)
{
    if (running()) {
        return std::unexpected("GSP app host is already running");
    }
    if (!bundle) {
        return std::unexpected("GSP bundle is null");
    }

    impl_->bundle = std::move(bundle);
    impl_->event_user_ctx = user_ctx;
    s_current.store(this, std::memory_order_release);
    if (!impl_->session.start(impl_->bundle, display, on_event, user_ctx, std::move(callback_owner))) {
        if (impl_->session.running()) {
            return std::unexpected("GSP session event registration failed and the session is still running");
        }
        clear_current(this);
        impl_->bundle.reset();
        impl_->event_user_ctx = nullptr;
        return std::unexpected("Failed to start GSP session");
    }
    publish_borrow(impl_->session);
    return {};
}

std::expected<void, std::string> AppHost::start(
    const esp_gsp_config_t &config, const DisplayLease &display, Session::EventCallback on_event, void *user_ctx,
    std::shared_ptr<void> callback_owner, std::shared_ptr<const void> bundle_owner
)
{
    if (running()) {
        return std::unexpected("GSP app host is already running");
    }
    if ((config.bundle == nullptr) || (config.bundle_size == 0)) {
        return std::unexpected("GSP compiler config has no bundle");
    }
    if (!bundle_owner) {
        return std::unexpected("GSP compiler config has no lifetime owner");
    }
    const auto bytes = std::span<const std::byte>(
                           reinterpret_cast<const std::byte *>(config.bundle), config.bundle_size);
#if defined(CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES) && CONFIG_BROOKESIA_GSP_COMPRESS_COMPILED_BUNDLES
    if (has_compressed_magic(bytes)) {
        auto expanded = expand_compiled_bundle(bytes);
        if (!expanded) {
            return std::unexpected(expanded.error());
        }
        // GSPC's generated directories are independent C tables. The bundle
        // bytes are borrowed until stop() succeeds, so retain the expansion.
        esp_gsp_config_t expanded_config = config;
        expanded_config.bundle = expanded->bytes.get();
        expanded_config.bundle_size = expanded->size;
        impl_->owned_bytes = std::shared_ptr<std::byte>(expanded->bytes.release(), HeapDeleter{});
        struct ConfigOwners {
            std::shared_ptr<std::byte> expanded;
            std::shared_ptr<const void> original;
        };
        auto owners = std::make_shared<ConfigOwners>(impl_->owned_bytes, std::move(bundle_owner));
        impl_->event_user_ctx = user_ctx;
        s_current.store(this, std::memory_order_release);
        if (!impl_->session.start(expanded_config, display, on_event, user_ctx, std::move(callback_owner), owners)) {
            if (impl_->session.running()) {
                return std::unexpected("GSP session event registration failed and the session is still running");
            }
            clear_current(this);
            impl_->owned_bytes.reset();
            impl_->event_user_ctx = nullptr;
            return std::unexpected("Failed to start GSP session with expanded compiler bundle");
        }
        publish_borrow(impl_->session);
        return {};
    }
#endif
    if (bytes.size() < 4 || std::memcmp(bytes.data(), "GSPB", 4) != 0) {
        return std::unexpected("GSP compiler config has an unknown bundle format");
    }
    auto loaded = Bundle::load(bytes);
    if (loaded) {
        return start(std::move(*loaded), display, on_event, user_ctx, std::move(callback_owner));
    }

#if defined(BROOKESIA_GUI_GSP_DESKTOP)
    return std::unexpected(loaded.error());
#else
    // Ordinary compiler bundles use the separately generated directory tables.
    // Retain the supplied config when self-describing metadata is absent.
    BROOKESIA_LOGW("GSP deployable open failed (%1%); using the compiler config in place", loaded.error());
    impl_->event_user_ctx = user_ctx;
    s_current.store(this, std::memory_order_release);
    if (!impl_->session.start(config, display, on_event, user_ctx, std::move(callback_owner), std::move(bundle_owner))) {
        if (impl_->session.running()) {
            return std::unexpected("GSP session event registration failed and the session is still running");
        }
        clear_current(this);
        impl_->event_user_ctx = nullptr;
        return std::unexpected("Failed to start GSP session");
    }
    publish_borrow(impl_->session);
    return {};
#endif
}

SessionBorrowTicket session_borrow_ticket()
{
    SessionBorrowTicket ticket;
    const CopyHook copy = s_copy.load(std::memory_order_acquire);
    if (copy != nullptr) {
        copy(&ticket.handle, &ticket.identity);
    }
    return ticket;
}

void set_session_probe(void (*publish)(void *handle), void (*release)(void *handle),
                       void (*copy)(void **handle, uint64_t *identity))
{
    s_publish.store(publish, std::memory_order_release);
    s_release.store(release, std::memory_order_release);
    s_copy.store(copy, std::memory_order_release);
}

std::expected<void, std::string> AppHost::stop()
{
    void *borrowed = nullptr;
    if (impl_->session.running()) {
        borrowed = impl_->session.handle();
    }
    if (borrowed != nullptr) {
        const auto release = s_release.load(std::memory_order_acquire);
        if (release != nullptr) {
            release(borrowed);
        }
    }
    if (!impl_->session.stop()) {
        return std::unexpected("Failed to stop GSP session");
    }
    impl_->bundle.reset();
    impl_->owned_bytes.reset();
    impl_->event_user_ctx = nullptr;
    clear_current(this);
    return {};
}

bool AppHost::running() const
{
    return (impl_ != nullptr) && impl_->session.running();
}

esp_gsp_handle_t AppHost::handle() const
{
    return running() ? impl_->session.handle() : nullptr;
}

AppHost *AppHost::current()
{
    return s_current.load(std::memory_order_acquire);
}

const std::shared_ptr<const Bundle> &AppHost::bundle() const
{
    return impl_->bundle;
}

void *AppHost::event_user_ctx() const
{
    return impl_->event_user_ctx;
}

} // namespace esp_brookesia::gui::gsp
