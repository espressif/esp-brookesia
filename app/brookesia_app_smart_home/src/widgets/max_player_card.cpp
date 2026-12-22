/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {
namespace {

/* Compact round transport button carrying a single glyph; the button style
 * supplies the glyph colour (dark on primary, white on neutral). */
lv_obj_t *transport_button(lv_obj_t *parent, Theme &theme, const char *glyph, bool primary)
{
    lv_obj_t *btn = lv_button_create(parent);
    lv_obj_set_size(btn, 26, 26);
    lv_obj_add_style(btn, primary ? &theme.style_btn_primary : &theme.style_btn_neutral, 0);
    lv_obj_set_style_radius(btn, 13, 0);
    lv_obj_set_style_pad_all(btn, 0, 0);
    lv_obj_set_layout(btn, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(btn, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(btn, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *g = lv_label_create(btn);
    lv_label_set_text(g, glyph);
    lv_obj_set_style_text_font(g, &lv_font_montserrat_16, 0);
    return btn;
}

} // namespace

void MaxPlayerCard::play_cb(lv_event_t *e)
{
    auto *self = static_cast<MaxPlayerCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.playing = !state.playing;
    });
    self->apply_state(self->state_);
}

void MaxPlayerCard::prev_cb(lv_event_t *e)
{
    auto *self = static_cast<MaxPlayerCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.progress = 0;
    });
    self->apply_state(self->state_);
}

void MaxPlayerCard::next_cb(lv_event_t *e)
{
    auto *self = static_cast<MaxPlayerCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    self->commit_state([](EntityState & state) {
        state.progress = 0;
    });
    self->apply_state(self->state_);
}

void MaxPlayerCard::volume_cb(lv_event_t *e)
{
    auto *self = static_cast<MaxPlayerCard *>(lv_event_get_user_data(e));
    if (self->suppress_) {
        return;
    }
    const int volume = static_cast<int>(lv_slider_get_value(lv_event_get_target_obj(e)));
    self->commit_state([volume](EntityState & state) {
        state.volume = volume;
    });
}

void MaxPlayerCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(body, 12, 0);

    /* Cover-art placeholder: without an image asset a tinted music glyph stands
     * in for the album cover. */
    lv_obj_t *cover = flat_container(body);
    lv_obj_set_size(cover, 56, 56);
    lv_obj_set_style_bg_color(cover, theme_.color(theme_.border), 0);
    lv_obj_set_style_bg_opa(cover, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(cover, 8, 0);
    lv_obj_set_layout(cover, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(cover, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(cover, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *cover_glyph = lv_label_create(cover);
    lv_label_set_text(cover_glyph, LV_SYMBOL_AUDIO);
    lv_obj_set_style_text_font(cover_glyph, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_color(cover_glyph, theme_.color(theme_.primary), 0);

    lv_obj_t *right = flat_container(body);
    lv_obj_set_size(right, 0, LV_SIZE_CONTENT);
    lv_obj_set_flex_grow(right, 1);
    lv_obj_set_layout(right, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(right, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(right, 2, 0);

    track_label_ = lv_label_create(right);
    lv_obj_set_style_text_font(track_label_, &lv_font_montserrat_16, 0);
    lv_obj_set_style_text_color(track_label_, theme_.color(theme_.text), 0);
    lv_label_set_long_mode(track_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(track_label_, LV_PCT(100));

    artist_label_ = lv_label_create(right);
    lv_obj_set_style_text_font(artist_label_, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(artist_label_, theme_.color(theme_.text_ter), 0);
    lv_label_set_long_mode(artist_label_, LV_LABEL_LONG_DOT);
    lv_obj_set_width(artist_label_, LV_PCT(100));

    lv_obj_t *ctrl = flat_container(right);
    lv_obj_set_size(ctrl, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_layout(ctrl, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(ctrl, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(ctrl, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(ctrl, 6, 0);

    lv_obj_t *prev = transport_button(ctrl, theme_, LV_SYMBOL_PREV, false);
    lv_obj_t *play = transport_button(ctrl, theme_, LV_SYMBOL_PLAY, true);
    play_glyph_ = lv_obj_get_child(play, 0);
    lv_obj_t *next = transport_button(ctrl, theme_, LV_SYMBOL_NEXT, false);
    lv_obj_add_event_cb(prev, &MaxPlayerCard::prev_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(play, &MaxPlayerCard::play_cb, LV_EVENT_CLICKED, this);
    lv_obj_add_event_cb(next, &MaxPlayerCard::next_cb, LV_EVENT_CLICKED, this);

    lv_obj_t *vol_group = flat_container(ctrl);
    lv_obj_set_size(vol_group, 0, LV_SIZE_CONTENT);
    lv_obj_set_flex_grow(vol_group, 1);
    lv_obj_set_layout(vol_group, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(vol_group, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(vol_group, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(vol_group, 6, 0);

    lv_obj_t *vol_glyph = lv_label_create(vol_group);
    lv_label_set_text(vol_glyph, LV_SYMBOL_VOLUME_MAX);
    lv_obj_set_style_text_font(vol_glyph, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(vol_glyph, theme_.color(theme_.text_sec), 0);

    volume_slider_ = lv_slider_create(vol_group);
    lv_obj_set_size(volume_slider_, 0, 6);
    lv_obj_set_flex_grow(volume_slider_, 1);
    lv_slider_set_range(volume_slider_, 0, 100);
    lv_slider_set_value(volume_slider_, state_.volume, LV_ANIM_OFF);
    lv_obj_set_style_bg_color(volume_slider_, theme_.color(theme_.off), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(volume_slider_, LV_OPA_40, LV_PART_MAIN);
    lv_obj_set_style_radius(volume_slider_, 3, LV_PART_MAIN);
    lv_obj_set_style_bg_color(volume_slider_, theme_.color(theme_.primary), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(volume_slider_, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(volume_slider_, 3, LV_PART_INDICATOR);
    lv_obj_set_style_bg_color(volume_slider_, theme_.color(theme_.text), LV_PART_KNOB);
    lv_obj_set_style_bg_opa(volume_slider_, LV_OPA_COVER, LV_PART_KNOB);
    lv_obj_set_style_pad_all(volume_slider_, 3, LV_PART_KNOB);
    lv_obj_set_style_radius(volume_slider_, LV_RADIUS_CIRCLE, LV_PART_KNOB);
    lv_obj_add_event_cb(volume_slider_, &MaxPlayerCard::volume_cb, LV_EVENT_VALUE_CHANGED, this);
}

void MaxPlayerCard::on_state(const EntityState &state)
{
    lv_label_set_text(track_label_, state.track.c_str());
    lv_label_set_text(artist_label_, state.artist.c_str());
    lv_label_set_text(play_glyph_, state.playing ? LV_SYMBOL_PAUSE : LV_SYMBOL_PLAY);
    lv_slider_set_value(volume_slider_, state.volume, LV_ANIM_OFF);
}

} // namespace esp_brookesia::app::smart_home
