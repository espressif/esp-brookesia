/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

/* Icon plus a word so each transport control's function reads at a glance. */
lv_obj_t *media_button(lv_obj_t *parent, Theme &theme, const char *glyph, const char *text,
                       bool primary)
{
    lv_obj_t *btn = lv_button_create(parent);
    lv_obj_set_size(btn, 64, 44);
    lv_obj_add_style(btn, primary ? &theme.style_btn_primary : &theme.style_btn_neutral, 0);
    lv_obj_set_layout(btn, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(btn, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(btn, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(btn, 2, 0);
    lv_obj_t *g = lv_label_create(btn);
    lv_label_set_text(g, glyph);
    lv_obj_set_style_text_font(g, &lv_font_montserrat_16, 0);
    lv_obj_t *t = lv_label_create(btn);
    lv_label_set_text(t, text);
    lv_obj_set_style_text_font(t, &lv_font_montserrat_12, 0);
    return btn;
}

} // namespace

void MediaCard::play_cb(lv_event_t *e)
{
    auto *self = static_cast<MediaCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.playing = !state.playing;
    });
    self->apply_state(self->state_);
}

void MediaCard::prev_cb(lv_event_t *e)
{
    auto *self = static_cast<MediaCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.progress = 0;
    });
    self->apply_state(self->state_);
}

void MediaCard::next_cb(lv_event_t *e)
{
    auto *self = static_cast<MediaCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.progress = 0;
    });
    self->apply_state(self->state_);
}

void MediaCard::build_body(lv_obj_t *body)
{
    lv_obj_t *info = flat_container(body);
    lv_obj_set_size(info, 0, LV_SIZE_CONTENT);
    lv_obj_set_flex_grow(info, 1);
    lv_obj_set_layout(info, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(info, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(info, 4, 0);

    track_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(track_label_, &lv_font_montserrat_16, 0);
    lv_obj_set_style_text_color(track_label_, theme_.color(theme_.text), 0);
    lv_label_set_long_mode(track_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(track_label_, LV_PCT(100));

    artist_label_ = lv_label_create(info);
    lv_obj_set_style_text_font(artist_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(artist_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_long_mode(artist_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(artist_label_, LV_PCT(100));

    progress_ = lv_bar_create(info);
    lv_obj_set_size(progress_, LV_PCT(100), 6);
    lv_bar_set_range(progress_, 0, 100);
    lv_obj_set_style_bg_color(progress_, theme_.color(theme_.border), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(progress_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(progress_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(progress_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(progress_, 3, LV_PART_MAIN);
    lv_obj_set_style_radius(progress_, 3, LV_PART_INDICATOR);

    lv_obj_t *ctrl = flat_container(body);
    lv_obj_set_size(ctrl, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_layout(ctrl, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(ctrl, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_column(ctrl, 8, 0);

    lv_obj_t *prev = media_button(ctrl, theme_, LV_SYMBOL_PREV, "Prev", false);
    lv_obj_t *play = media_button(ctrl, theme_, LV_SYMBOL_PLAY, "Play", true);
    play_glyph_ = lv_obj_get_child(play, 0);
    play_text_ = lv_obj_get_child(play, 1);
    lv_obj_t *next = media_button(ctrl, theme_, LV_SYMBOL_NEXT, "Next", false);

    lv_obj_add_event_cb(prev, &MediaCard::prev_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(play, &MediaCard::play_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(next, &MediaCard::next_cb, LV_EVENT_CLICKED, this);
}

void MediaCard::on_state(const EntityState &state)
{
    lv_label_set_text(track_label_, state.track.c_str());
    lv_label_set_text(artist_label_, state.artist.c_str());
    lv_bar_set_value(progress_, state.progress, LV_ANIM_OFF);
    lv_label_set_text(play_glyph_, state.playing ? LV_SYMBOL_PAUSE : LV_SYMBOL_PLAY);
    lv_label_set_text(play_text_, state.playing ? "Pause" : "Play");
}

} // namespace esp_brookesia::app::smart_home
