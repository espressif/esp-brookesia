/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void MiniPlayerCard::play_cb(lv_event_t *e)
{
    auto *self = static_cast<MiniPlayerCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.playing = !state.playing;
    });
    self->apply_state(self->state_);
}

void MiniPlayerCard::build_body(lv_obj_t *body)
{
    /* Compact span-1 player: track / artist / thin progress on the left, a single
     * play-pause button on the right. Left column flex-grows to fill the width
     * left of the 44px button. Tallest child is the 44px button (<= 64px body). */
    lv_obj_set_style_pad_column(body, 8, 0);

    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, 0, LV_SIZE_CONTENT);
    lv_obj_set_flex_grow(info, 1);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(info, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(info, 3, 0);

    track_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(track_label_, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(track_label_, theme_.color(theme_.text), 0);
    lv_label_set_long_mode(track_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(track_label_, LV_PCT(100));

    artist_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(artist_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(artist_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_long_mode(artist_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(artist_label_, LV_PCT(100));

    progress_ = lv_bar_create(info);
    lv_obj_set_size(progress_, LV_PCT(100), 4);
    lv_bar_set_range(progress_, 0, 100);
    lv_obj_set_style_bg_color(progress_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(progress_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(progress_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(progress_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(progress_, 2, LV_PART_MAIN);
    lv_obj_set_style_radius(progress_, 2, LV_PART_INDICATOR);

    lv_obj_t *play = lv_button_create(body);
    lv_obj_set_size(play, 44, 44);
    lv_obj_add_style(play, &theme_.style_btn_primary, 0);
    play_glyph_ = lv_label_create(play);
    lv_obj_set_style_text_font(play_glyph_, &lv_font_montserrat_16, 0);
    lv_obj_center(play_glyph_);
    lv_obj_add_event_cb(play, &MiniPlayerCard::play_cb, LV_EVENT_CLICKED, this);
}

void MiniPlayerCard::on_state(const EntityState &state)
{
    lv_label_set_text(track_label_, state.track.c_str());
    lv_label_set_text(artist_label_, state.artist.c_str());
    lv_bar_set_value(progress_, state.progress, LV_ANIM_OFF);
    lv_label_set_text(play_glyph_, state.playing ? LV_SYMBOL_PAUSE : LV_SYMBOL_PLAY);
}

} // namespace esp_brookesia::app::smart_home
