"""Generate the browser Inspector field table from rules.json.

The editor must not maintain a second hand-written field schema. This module is
the single derivation point: field names, groups, enum option lists, control
kinds and units all come from the same rules table that drives codegen and the
JSON Schemas. ``jsonui_codegen inspector-fields`` stages the result as
``tools/wasm/web/inspector-fields.generated.js``.
"""

from __future__ import annotations

import json
import re
from typing import Any

SCHEMA = "jsonui-inspector-fields/1"

# Which rules.properties group becomes which Inspector group.
GROUP_MAP = {
    "style": "style",
    "placement": "placement",
    "commonProps": "common",
    "layout": "layout",
}

# Control metadata derived from the field name/default, not a field catalogue.
COLOR_NAMES = {
    "bgColor", "bgGradientColor", "textColor", "borderColor", "lineColor",
    "arcColor", "arcGradientColor", "shadowColor", "imageRecolor",
}
SP_NAMES = {"fontSize", "imageFontSize"}
DP_NAMES = {
    "radius", "padding", "paddingLeft", "paddingRight", "paddingTop",
    "paddingBottom", "margin", "marginLeft", "marginRight", "marginTop",
    "marginBottom", "borderWidth", "shadowWidth", "shadowOffsetX",
    "shadowOffsetY",
}
INT_NAMES = {
    "opacity", "bgMainStop", "bgGradientStop", "bgGradientOpacity",
    "arcOpacity", "imageOpacity", "imageRecolorOpacity", "angle", "zoom",
    "clickArea", "lineWidth", "arcWidth", "arcGradientSegments", "arcRounded",
    "clipCorner", "gridColumn", "gridRow", "gridColumnSpan", "gridRowSpan",
    "flexGrow", "aspectRatio", "gap",
}
# `size`/`offset` also carry an `enum` key, but it describes a sub-field of an
# object value, not a scalar choice, so those must not become a select.
ENUM_VALUE_HANDLERS = {"size", "offset"}

# Supported style states are a UI subset of rules.enums.state; every entry must
# exist in that enum (asserted by the contract test).
STATE_STYLE_STATES = [
    "pressed", "checked", "focused", "disabled", "hovered", "scrolled", "edited",
]
STATE_STYLE_FIELD_NAMES = [
    "bgColor", "textColor", "radius", "opacity", "borderColor", "borderWidth",
]


def _words(value: str) -> list[str]:
    split = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", value)
    split = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", split)
    return split.split()


def _label(field: str) -> str:
    parts = field.split(".")
    words = _words(parts[-1])
    # Several views expose a `text`/`value` property; keep the props prefix so
    # labels stay distinguishable in the Inspector.
    if len(parts) > 1 and parts[0].endswith("Props"):
        words = _words(parts[0][:-len("Props")]) + words
    return " ".join(word.lower() for word in words) or parts[-1].lower()


def _enum_options(rules: dict[str, Any], enum_name: str) -> list[str]:
    values = rules["enums"].get(enum_name, {})
    return ["", *[str(key).lower() for key in values]]


def _field_entry(rules: dict[str, Any], field: str, spec: dict[str, Any]) -> dict[str, Any]:
    name = field.split(".")[-1]
    entry: dict[str, Any] = {"label": _label(field), "field": field}
    if spec.get("enum") and spec.get("handler") not in ENUM_VALUE_HANDLERS:
        entry["options"] = _enum_options(rules, spec["enum"])
    default = spec.get("default")
    if isinstance(default, bool):
        entry["kind"] = "boolean"
    elif name in COLOR_NAMES or name.endswith("Color"):
        entry["kind"] = "color"
    elif name in SP_NAMES:
        entry["unit"] = "sp"
    elif name in DP_NAMES:
        entry["unit"] = "dp"
    elif name in INT_NAMES:
        entry["unit"] = "int"
    return entry


def _props_entries(rules: dict[str, Any]) -> list[dict[str, Any]]:
    """Node-specific props come from rules.views[*].props / irProps."""
    seen: dict[str, dict[str, Any]] = {}
    for view in rules["views"].values():
        if not isinstance(view, dict):
            continue
        ir_props = view.get("irProps") or {}
        for field in view.get("props") or []:
            if field in seen:
                continue
            name = field.split(".")[-1]
            ir_name = re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()
            kind = ir_props.get(ir_name) or ir_props.get(name) or ""
            entry: dict[str, Any] = {"label": _label(field), "field": field}
            if kind == "boolean":
                entry["kind"] = "boolean"
            elif kind == "integer":
                entry["unit"] = "int"
            elif kind == "object" and name.endswith("Color"):
                entry["kind"] = "color"
            seen[field] = entry
    return list(seen.values())


def build_inspector_fields(rules: dict[str, Any]) -> dict[str, Any]:
    groups: dict[str, list[dict[str, Any]]] = {group: [] for group in GROUP_MAP.values()}
    for field, spec in rules["properties"].items():
        prefix = field.split(".")[0]
        if prefix not in GROUP_MAP:
            continue
        groups[GROUP_MAP[prefix]].append(_field_entry(rules, field, spec))
    groups["props"] = _props_entries(rules)

    state_enum = rules["enums"].get("state", {})
    missing_states = [state for state in STATE_STYLE_STATES if state not in state_enum]
    if missing_states:
        raise ValueError(f"unsupported style states in rules.enums.state: {missing_states}")

    style_by_name = {
        entry["field"].split(".")[-1]: {
            key: value for key, value in entry.items() if key != "field"
        }
        for entry in groups["style"]
    }
    state_fields = []
    for name in STATE_STYLE_FIELD_NAMES:
        metadata = dict(style_by_name.get(name, {"label": _label(name)}))
        state_fields.append({"field": name, **metadata})

    # Data bindings are also rules-driven, so the editor can offer exactly the
    # fields the emitter accepts (and no field that would fail with E030).
    bindings = [
        {"field": field, "type": entry["type"]}
        for field, entry in sorted(rules["bindings"].items())
        if isinstance(entry, dict)
    ]

    return {
        "schema": SCHEMA,
        "fields": groups,
        "bindings": bindings,
        "stateStyles": {"states": STATE_STYLE_STATES, "fields": state_fields},
    }


def render_inspector_fields_js(data: dict[str, Any]) -> str:
    header = (
        "/* SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD\n"
        " * SPDX-License-Identifier: Apache-2.0\n"
        " *\n"
        " * Generated by `jsonui_codegen inspector-fields` from rules.json.\n"
        " * DO NOT EDIT — edit rules.json or inspector_schema.py and restage.\n"
        " */\n"
    )
    return header + "var RULES_INSPECTOR_FIELDS = " + json.dumps(
        data, indent=2, ensure_ascii=False, sort_keys=False,
    ) + ";\n"
