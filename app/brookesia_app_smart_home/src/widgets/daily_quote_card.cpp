/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void DailyQuoteCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 6, 0);

    quote_label_ = lv_label_create(body);
    lv_obj_set_style_text_font(quote_label_, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(quote_label_, theme_.color(theme_.text_sec), 0);
    lv_label_set_long_mode(quote_label_, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(quote_label_, LV_PCT(100));

    author_label_ = lv_label_create(body);
    lv_obj_set_style_text_font(author_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(author_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_long_mode(author_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(author_label_, LV_PCT(100));
}

void DailyQuoteCard::on_state(const EntityState &state)
{
    lv_label_set_text(quote_label_, state.track.c_str());
    if (state.artist.empty()) {
        lv_label_set_text(author_label_, "");
    } else {
        lv_label_set_text_fmt(author_label_, "- %s", state.artist.c_str());
    }
}

} // namespace esp_brookesia::app::smart_home
