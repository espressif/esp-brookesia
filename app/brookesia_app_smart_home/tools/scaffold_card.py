#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Scaffold a new native Smart Home card.

A new card type needs four touches: a widget source file, a class declaration in
widgets.hpp, a register_type() line in card_factory.cpp, and a layout.json entry.
This tool writes the widget source and prints (or, with --apply, inserts) the
other three so the hot render path stays native C++ and no layout code changes.

Usage:
    python3 tools/scaffold_card.py air_quality --title "Air Quality" \
        --entity sensor.air_quality --span 1
    python3 tools/scaffold_card.py air_quality --apply   # also edit the sources

The generated card shows state.value + state.unit; edit build_body()/on_state()
to build the real widget. CMake GLOB_RECURSE picks the new .cpp up automatically.
"""
import argparse
import re
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
WIDGETS_HPP = APP_DIR / "src" / "widgets.hpp"
FACTORY_CPP = APP_DIR / "src" / "card_factory.cpp"
WIDGETS_DIR = APP_DIR / "src" / "widgets"
NS_CLOSE = "} // namespace esp_brookesia::app::smart_home"

SOURCE_TEMPLATE = """/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../widgets.hpp"

namespace esp_brookesia::app::smart_home {{

void {cls}::build_body(lv_obj_t *body)
{{
    value_label_ = lv_label_create(body);
    lv_obj_add_style(value_label_, &theme_.style_value, 0);
    lv_label_set_text(value_label_, "--");
}}

void {cls}::on_state(const EntityState &state)
{{
    lv_label_set_text_fmt(value_label_, "%.1f%s", state.value, state.unit.c_str());
}}

}} // namespace esp_brookesia::app::smart_home
"""

DECL_TEMPLATE = """/* {title} card (scaffold): edit src/widgets/{type}_card.cpp. */
class {cls} final : public BaseCard {{
public:
    using BaseCard::BaseCard;

protected:
    void build_body(lv_obj_t *body) override;
    void on_state(const EntityState &state) override;

private:
    lv_obj_t *value_label_ = nullptr;
}};
"""


def class_name(card_type: str) -> str:
    return "".join(part.capitalize() for part in card_type.split("_")) + "Card"


def main() -> int:
    parser = argparse.ArgumentParser(description="Scaffold a new Smart Home native card.")
    parser.add_argument("type", help="card type id, snake_case (e.g. air_quality)")
    parser.add_argument("--title", default=None, help="display title (default: derived from type)")
    parser.add_argument("--entity", default=None, help="entity_id (default: sensor.<type>)")
    parser.add_argument("--span", type=int, default=1, choices=[1, 2], help="grid span (default 1)")
    parser.add_argument("--apply", action="store_true",
                        help="also insert the declaration and registration into the sources")
    args = parser.parse_args()

    card_type = args.type.strip()
    if not re.fullmatch(r"[a-z][a-z0-9_]*", card_type):
        print(f"error: type '{card_type}' must be snake_case ([a-z][a-z0-9_]*)", file=sys.stderr)
        return 2
    cls = class_name(card_type)
    title = args.title or card_type.replace("_", " ").title()
    entity = args.entity or f"sensor.{card_type}"

    source_path = WIDGETS_DIR / f"{card_type}_card.cpp"
    if source_path.exists():
        print(f"error: {source_path} already exists; refusing to overwrite", file=sys.stderr)
        return 1

    decl = DECL_TEMPLATE.format(cls=cls, title=title, type=card_type)
    register = f'    register_type("{card_type}", &make_card<{cls}>);'
    layout_entry = (
        f'{{ "type": "{card_type}", "span": {args.span}, "title": "{title}", '
        f'"entity_id": "{entity}", "value": 0, "unit": "" }}'
    )

    source_path.write_text(SOURCE_TEMPLATE.format(cls=cls))
    print(f"created {source_path.relative_to(APP_DIR)}")

    if args.apply:
        hpp = WIDGETS_HPP.read_text()
        if f"class {cls} " in hpp:
            print(f"note: {cls} already declared in widgets.hpp; skipped", file=sys.stderr)
        else:
            idx = hpp.rfind(NS_CLOSE)
            if idx < 0:
                print("error: widgets.hpp namespace close marker not found", file=sys.stderr)
                return 1
            WIDGETS_HPP.write_text(hpp[:idx] + decl + "\n" + hpp[idx:])
            print(f"inserted {cls} declaration into src/widgets.hpp")

        factory = FACTORY_CPP.read_text()
        if f'"{card_type}"' in factory:
            print(f"note: type '{card_type}' already registered; skipped", file=sys.stderr)
        else:
            lines = factory.splitlines(keepends=True)
            last = max(i for i, ln in enumerate(lines) if "register_type(" in ln)
            lines.insert(last + 1, register + "\n")
            FACTORY_CPP.write_text("".join(lines))
            print("inserted register_type() into src/card_factory.cpp")
    else:
        print("\n--- add to src/widgets.hpp (before the namespace close) ---")
        print(decl)
        print("--- add to register_builtin_cards() in src/card_factory.cpp ---")
        print(register)

    print("\n--- add a card entry to a room in package/res/layout.json ---")
    print(layout_entry)
    print("\nNext: edit build_body()/on_state(), rebuild the smarthome target, and flash.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())