/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "brookesia/gui_interface/validator.hpp"
#include "private/sparse_validator.hpp"

#if !BROOKESIA_GUI_INTERFACE_ENABLE_VALIDATOR

namespace esp_brookesia::gui {

namespace {
constexpr const char *kValidatorDisabled = "GUI validator is disabled "
        "(BROOKESIA_GUI_INTERFACE_ENABLE_VALIDATOR=n)";
ValidationResult disabled_result()
{
    ValidationResult result;
    result.success = false;
    result.errors.push_back(kValidatorDisabled);
    return result;
}
} // namespace

ValidationResult validate_document(const Document &)
{
    return disabled_result();
}

ValidationResult validate_screen_node(
    const Node &, const std::vector<const Node *> &, const std::vector<const Node *> &
)
{
    return disabled_result();
}

ValidationResult validate_sparse_document(const SparseDocument &)
{
    // Internal load paths skip validation entirely when the validator is
    // disabled (guarded call sites); keep the default success result here
    // so any direct caller observes the same "not validated" outcome.
    return ValidationResult{};
}

ValidationResult validate_sparse_screen_node(
    const SparseNode &, const std::vector<const SparseNode *> &, const std::vector<const SparseNode *> &
)
{
    return disabled_result();
}

} // namespace esp_brookesia::gui

#endif // !BROOKESIA_GUI_INTERFACE_ENABLE_VALIDATOR
