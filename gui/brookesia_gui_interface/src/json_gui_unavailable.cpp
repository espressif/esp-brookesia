/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stub implementation of the JSON UI runtime API. It is linked when
 * BROOKESIA_GUI_INTERFACE_RUNTIME_STUB is selected so mixed firmware can keep
 * the system_core API surface while excluding the parser/Document engine.
 */
#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_interface/validator.hpp"

namespace esp_brookesia::gui {

namespace {
constexpr const char *kUnavailable = "JSON GUI runtime is unavailable";
}

class Runtime::Impl {};

Runtime::Runtime(std::unique_ptr<IBackend> backend)
{
    (void)backend;
}

Runtime::Runtime(std::unique_ptr<IBackend> backend, RuntimeTaskConfig task_config)
{
    (void)backend;
    (void)task_config;
}

Runtime::~Runtime() = default;

std::expected<DocumentId, std::string> Runtime::load(
    std::string_view, const Document &, const Environment &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<DocumentId, std::string> Runtime::load(
    std::string_view, const Document &, const Environment &, const DocumentLoadOptions &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<DocumentId, std::string> Runtime::load_json(
    std::string_view, std::string_view, std::string_view, const Environment &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<DocumentId, std::string> Runtime::load_json(
    std::string_view, std::string_view, std::string_view, const Environment &, const DocumentLoadOptions &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<DocumentId, std::string> Runtime::load_file(std::string_view, const Environment &)
{
    return std::unexpected(kUnavailable);
}

std::expected<DocumentId, std::string> Runtime::load_file(
    std::string_view, const Environment &, const DocumentLoadOptions &
)
{
    return std::unexpected(kUnavailable);
}

void Runtime::request_idle_screen_warm(DocumentId) {}

std::expected<void, std::string> Runtime::load_theme(const ThemeAsset &)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::load_theme_json(std::string_view, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::load_theme_file(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::vector<std::string> Runtime::list_supported_themes() const
{
    return {};
}

std::expected<void, std::string> Runtime::set_theme(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::set_theme(std::string_view, bool)
{
    return std::unexpected(kUnavailable);
}

std::string Runtime::get_theme() const
{
    return {};
}

std::expected<void, std::string> Runtime::register_font(const RuntimeFontResource &)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::unregister_font(std::string_view)
{
    return false;
}

std::expected<void, std::string> Runtime::register_font_json(std::string_view, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::register_font_file(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::vector<std::string> Runtime::list_supported_fonts(std::string_view) const
{
    return {};
}

std::vector<std::string> Runtime::list_supported_languages() const
{
    return {};
}

std::vector<std::string> Runtime::list_supported_languages(std::string_view) const
{
    return {};
}

std::expected<void, std::string> Runtime::set_language(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::set_language(std::string_view, bool)
{
    return std::unexpected(kUnavailable);
}

std::string Runtime::get_language() const
{
    return {};
}

std::expected<void, std::string> Runtime::set_default_font_for_language(std::string_view, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::optional<std::string> Runtime::get_default_font_for_language(std::string_view) const
{
    return std::nullopt;
}

std::expected<void, std::string> Runtime::register_image(const RuntimeImageResource &)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::unregister_image(std::string_view)
{
    return false;
}

std::expected<void, std::string> Runtime::register_image_json(std::string_view, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::register_image_file(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::preload_image(DocumentId, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::preload_images(DocumentId, const std::vector<std::string> &)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::release_preloaded_image(DocumentId, std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::release_preloaded_images(DocumentId, const std::vector<std::string> &)
{
    return std::unexpected(kUnavailable);
}

void Runtime::process_backend() {}

void Runtime::set_view_debug_enabled(bool) {}

bool Runtime::is_view_debug_enabled() const
{
    return false;
}

std::expected<void, std::string> Runtime::enable_live_preview(DocumentId, const LivePreviewOptions &)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::disable_live_preview(DocumentId)
{
    return false;
}

void Runtime::poll_live_preview() {}

bool Runtime::unload(DocumentId)
{
    return false;
}

SubscriptionId Runtime::subscribe_event_action_with_id(DocumentId, std::string_view, ActionHandler)
{
    return 0;
}

bool Runtime::unsubscribe_subscription(SubscriptionId)
{
    return false;
}

ScopedConnection Runtime::subscribe_event_action(DocumentId, std::string_view, ActionHandler)
{
    return {};
}

std::vector<GuiDisplayInfo> Runtime::list_displays() const
{
    return {};
}

std::vector<GuiLayer> Runtime::list_layers() const
{
    return {};
}

std::expected<View, std::string> Runtime::mount_screen(DocumentId, std::string_view, const MountTarget &)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::unmount_screen(DocumentId, std::string_view)
{
    return false;
}

std::expected<TransientMountId, std::string> Runtime::push_transient_screen(
    DocumentId, std::string_view, const MountTarget &
)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::pop_transient_screen(TransientMountId)
{
    return false;
}

std::expected<void, std::string> Runtime::start_screen_flow(DocumentId, std::string_view, const MountTarget &)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::trigger_screen_flow(DocumentId, std::string_view, std::string_view)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::stop_screen_flow(DocumentId, std::string_view)
{
    return false;
}

std::expected<void, std::string> Runtime::set_screen_flow_visible(DocumentId, std::string_view, bool)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::has_screen_flow(DocumentId, std::string_view) const
{
    return false;
}

std::optional<std::string> Runtime::get_screen_flow_state(DocumentId, std::string_view) const
{
    return std::nullopt;
}

View Runtime::find_view(DocumentId, std::string_view) const
{
    return {};
}

std::expected<View, std::string> Runtime::create_view(
    DocumentId, std::string_view, std::string_view, std::string_view
)
{
    return std::unexpected(kUnavailable);
}

bool Runtime::destroy_view(DocumentId, std::string_view)
{
    return false;
}

std::expected<void, std::string> Runtime::update(DocumentId, std::string_view, const Environment &)
{
    return std::unexpected(kUnavailable);
}

std::expected<void, std::string> Runtime::reapply_styles(DocumentId)
{
    return std::unexpected(kUnavailable);
}

std::expected<boost::json::value, std::string> Runtime::get_constant_value(DocumentId, std::string_view) const
{
    return std::unexpected(kUnavailable);
}

std::vector<RuntimeFontResource> Runtime::list_font_resources(DocumentId) const
{
    return {};
}

std::vector<RuntimeImageResource> Runtime::list_image_resources(DocumentId) const
{
    return {};
}

std::vector<BindingDeclaration> Runtime::list_bindings(DocumentId) const
{
    return {};
}

std::optional<ViewStateValue> Runtime::get_view_state(const View &, ViewStateKind) const
{
    return std::nullopt;
}

std::optional<ViewStateValue> Runtime::get_view_state(DocumentId, std::string_view, ViewStateKind) const
{
    return std::nullopt;
}

bool Runtime::scroll_view_to(DocumentId, std::string_view, int32_t, int32_t, bool) const
{
    return false;
}

bool Runtime::scroll_view_to(const View &, int32_t, int32_t, bool) const
{
    return false;
}

bool Runtime::scroll_view_to_visible(DocumentId, std::string_view, bool) const
{
    return false;
}

bool Runtime::scroll_view_to_visible(const View &, bool) const
{
    return false;
}

void Runtime::set_binding_value(DocumentId, std::string_view, std::string_view, std::string) const {}

void Runtime::set_binding_values(DocumentId, const std::vector<BindingValueUpdate> &) const {}

std::optional<std::string> Runtime::get_binding_value(DocumentId, std::string_view, std::string_view) const
{
    return std::nullopt;
}

SubscriptionId Runtime::subscribe_binding_value_with_id(
    DocumentId, std::string_view, std::string_view, BindingValueHandler
) const
{
    return 0;
}

ScopedConnection Runtime::subscribe_binding_value(
    DocumentId, std::string_view, std::string_view, BindingValueHandler
) const
{
    return {};
}

SubscriptionId Runtime::start_view_animation_with_id(
    DocumentId, std::string_view, const Animation &, AnimationCompletedHandler
)
{
    return 0;
}

RuntimeAnimationStartResult Runtime::start_view_animation_with_result(
    DocumentId, std::string_view, const Animation &, AnimationCompletedHandler
)
{
    return {};
}

ScopedConnection Runtime::start_view_animation(
    DocumentId, std::string_view, const Animation &, AnimationCompletedHandler
)
{
    return {};
}

SubscriptionId Runtime::start_view_animation_with_id(
    const View &, const Animation &, AnimationCompletedHandler
)
{
    return 0;
}

RuntimeAnimationStartResult Runtime::start_view_animation_with_result(
    const View &, const Animation &, AnimationCompletedHandler
)
{
    return {};
}

ScopedConnection Runtime::start_view_animation(
    const View &, const Animation &, AnimationCompletedHandler
)
{
    return {};
}

bool Runtime::set_view_src(DocumentId, std::string_view, std::string_view) const
{
    return false;
}

/* Private helpers used by the View wrappers in widget.cpp. */

bool Runtime::is_view_valid(const View &) const
{
    return false;
}

std::string Runtime::get_view_id(const View &) const
{
    return {};
}

std::string Runtime::get_view_absolute_path(const View &) const
{
    return {};
}

std::optional<ViewStateValue> Runtime::get_view_state_internal(const View &, ViewStateKind) const
{
    return std::nullopt;
}

bool Runtime::set_view_hidden(const View &, bool) const
{
    return false;
}

bool Runtime::set_view_text(const View &, std::string_view) const
{
    return false;
}

std::string Runtime::get_view_text(const View &) const
{
    return {};
}

bool Runtime::set_view_src(const View &, std::string_view) const
{
    return false;
}

std::string Runtime::get_view_src(const View &) const
{
    return {};
}

bool Runtime::set_view_value(const View &, int32_t) const
{
    return false;
}

int32_t Runtime::get_view_value(const View &) const
{
    return 0;
}

bool Runtime::set_view_checked(const View &, bool) const
{
    return false;
}

bool Runtime::get_view_checked(const View &) const
{
    return false;
}

bool Runtime::set_view_selected_index(const View &, int32_t) const
{
    return false;
}

int32_t Runtime::get_view_selected_index(const View &) const
{
    return 0;
}

bool Runtime::set_table_cell_text(const View &, int32_t, int32_t, std::string_view) const
{
    return false;
}

esp_brookesia::lib_utils::connection Runtime::connect_view_event(
    const View &, EventType, View::EventHandler
) const
{
    return {};
}

esp_brookesia::lib_utils::connection Runtime::connect_button_click(
    const Button &, Button::ClickHandler
) const
{
    return {};
}

/* Parser / validator surface ------------------------------------------------- */

std::expected<Document, std::string> parse_document(
    std::string_view, std::string_view, const Environment &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<std::vector<FontAsset>, std::string> parse_font_asset_set_json(
    std::string_view, std::string_view
)
{
    return std::unexpected(kUnavailable);
}

std::expected<std::vector<FontAsset>, std::string> parse_font_asset_set_file(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<std::vector<ImageAsset>, std::string> parse_image_asset_set_json(
    std::string_view, std::string_view
)
{
    return std::unexpected(kUnavailable);
}

std::expected<std::vector<ImageAsset>, std::string> parse_image_asset_set_file(std::string_view)
{
    return std::unexpected(kUnavailable);
}

std::expected<ThemeAsset, std::string> parse_theme_asset_json(
    std::string_view, std::string_view, const Environment &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<ThemeAsset, std::string> parse_theme_asset_file(std::string_view, const Environment &)
{
    return std::unexpected(kUnavailable);
}

std::expected<ParsedDocument, std::string> parse_document_file_with_metadata(
    std::string_view, const Environment &
)
{
    return std::unexpected(kUnavailable);
}

std::expected<Document, std::string> parse_document_file(std::string_view, const Environment &)
{
    return std::unexpected(kUnavailable);
}

ValidationResult validate_document(const Document &)
{
    ValidationResult result;
    result.success = false;
    result.errors.push_back(kUnavailable);
    return result;
}

ValidationResult validate_screen_node(
    const Node &, const std::vector<const Node *> &, const std::vector<const Node *> &
)
{
    ValidationResult result;
    result.success = false;
    result.errors.push_back(kUnavailable);
    return result;
}

} // namespace esp_brookesia::gui
