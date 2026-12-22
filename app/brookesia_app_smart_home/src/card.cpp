/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "card.hpp"

namespace esp_brookesia::app::smart_home {

lv_obj_t *BaseCard::flat_container(lv_obj_t *parent)
{
    lv_obj_t *obj = lv_obj_create(parent);
    lv_obj_add_style(obj, &theme_.style_flat, 0);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    /* Plain lv_obj is CLICKABLE by default; a clickable wrapper would swallow
     * taps meant for the card root (whole-card toggle) or its controls. */
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_CLICKABLE);
    return obj;
}

lv_obj_t *BaseCard::create(lv_obj_t *grid, const GridConfig &grid_cfg)
{
    const int span = cfg_.span < 1 ? 1 : cfg_.span;
    const int width = grid_cfg.base_width * span + grid_cfg.gap * (span - 1);

    root_ = lv_obj_create(grid);
    lv_obj_set_size(root_, width, grid_cfg.base_height);
    lv_obj_add_style(root_, &theme_.style_card, 0);
    lv_obj_remove_flag(root_, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_layout(root_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(root_, LV_FLEX_FLOW_COLUMN);

    lv_obj_t *header = flat_container(root_);
    lv_obj_set_size(header, LV_PCT(100), 22);
    lv_obj_set_layout(header, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(header, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(header, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);

    lv_obj_t *left = flat_container(header);
    lv_obj_set_size(left, LV_SIZE_CONTENT, LV_PCT(100));
    lv_obj_set_layout(left, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(left, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(left, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(left, 8, 0);

    icon_ = lv_label_create(left);
    lv_label_set_text(icon_, symbol());
    lv_obj_set_style_text_font(icon_, &lv_font_montserrat_16, 0);
    lv_obj_set_style_text_color(icon_, theme_.color(accent()), 0);

    lv_obj_t *name = lv_label_create(left);
    lv_label_set_text(name, cfg_.title.c_str());
    lv_obj_add_style(name, &theme_.style_title, 0);

    offline_ = lv_label_create(header);
    lv_label_set_text(offline_, "Offline");
    lv_obj_set_style_text_font(offline_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(offline_, theme_.color(theme_.off), 0);
    lv_obj_add_flag(offline_, LV_OBJ_FLAG_HIDDEN);

    body_ = flat_container(root_);
    lv_obj_set_size(body_, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_flex_grow(body_, 1);
    lv_obj_set_layout(body_, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(body_, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(body_, LV_FLEX_ALIGN_SPACE_BETWEEN, LV_FLEX_ALIGN_CENTER,
                          LV_FLEX_ALIGN_CENTER);

    build_body(body_);

    if (!cfg_.entity_id.empty()) {
        registry_.add(cfg_.entity_id, this);
    }
    for (const auto &member : cfg_.members) {
        if (!member.entity_id.empty()) {
            registry_.add(member.entity_id, this);
        }
    }
    apply_state(state_);
    return root_;
}

void BaseCard::apply_state(const EntityState &state)
{
    state_ = state;
    suppress_ = true;
    on_state(state_);
    suppress_ = false;
    if (icon_) {
        lv_obj_set_style_text_color(icon_, theme_.color(accent()), 0);
    }
    if (offline_) {
        if (state_.online) {
            lv_obj_add_flag(offline_, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_remove_flag(offline_, LV_OBJ_FLAG_HIDDEN);
        }
    }
}

} // namespace esp_brookesia::app::smart_home
