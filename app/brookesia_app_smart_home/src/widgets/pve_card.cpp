/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {

void PveCard::build_body(lv_obj_t *body)
{
    lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(body, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(body, 2, 0);

    const size_t limit = cfg_.members.size() < 4 ? cfg_.members.size() : 4;
    for (size_t i = 0; i < limit; ++i) {
        const auto &ref = cfg_.members[i];
        VmRow row;
        row.entity_id = ref.entity_id;

        lv_obj_t *line = flat_container(body);
        lv_obj_set_size(line, LV_PCT(100), LV_SIZE_CONTENT);
        lv_obj_set_layout(line, LV_LAYOUT_FLEX);
        lv_obj_set_flex_flow(line, LV_FLEX_FLOW_ROW);
        lv_obj_set_flex_align(line, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
        lv_obj_set_style_pad_column(line, 8, 0);

        row.icon = lv_label_create(line);
        lv_label_set_text(row.icon, LV_SYMBOL_DRIVE);
        lv_obj_set_style_text_font(row.icon, &lv_font_montserrat_12, 0);

        lv_obj_t *name = lv_label_create(line);
        lv_label_set_text(name, ref.name.c_str());
        lv_obj_set_style_text_font(name, &lv_font_montserrat_12, 0);
        lv_obj_set_style_text_color(name, theme_.color(theme_.text_sec), 0);
        lv_obj_set_flex_grow(name, 1);
        lv_label_set_long_mode(name, LV_LABEL_LONG_DOT);

        row.cpu = lv_label_create(line);
        lv_obj_set_style_text_font(row.cpu, &lv_font_montserrat_12, 0);
        lv_obj_set_style_text_color(row.cpu, theme_.color(theme_.text_ter), 0);

        row.status = lv_label_create(line);
        lv_obj_set_style_text_font(row.status, &lv_font_montserrat_12, 0);

        rows_.push_back(std::move(row));
    }
    render_rows();
}

void PveCard::on_state(const EntityState &state)
{
    render_rows();
}

void PveCard::render_rows()
{
    for (auto &row : rows_) {
        const EntityState st = store_.get(row.entity_id);
        lv_label_set_text_fmt(row.cpu, "CPU %.0f%%", st.value);
        lv_label_set_text(row.status, st.on ? "Running" : "Stopped");
        lv_obj_set_style_text_color(row.status, theme_.color(st.on ? theme_.success : theme_.off), 0);
        lv_obj_set_style_text_color(row.icon, theme_.color(st.on ? theme_.success : theme_.off), 0);
    }
    if (offline_) {
        lv_obj_add_flag(offline_, LV_OBJ_FLAG_HIDDEN);
    }
}

} // namespace esp_brookesia::app::smart_home
