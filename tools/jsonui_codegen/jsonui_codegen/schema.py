"""Generate a JSON Schema for the JSON UI AOT IR from the single-source rules."""

from __future__ import annotations

from typing import Any

COLOR_SCHEMA = {"type": "string", "pattern": "^#[0-9A-Fa-f]{6}$"}


def _json_type(prop_type: str) -> dict[str, Any]:
    if prop_type == "array":
        return {"type": "array"}
    if prop_type == "object":
        return {"type": "object"}
    return {"type": prop_type}


def _enum_schema(rules: dict[str, Any], table: str) -> dict[str, Any]:
    return {"type": "string", "enum": list(rules["enums"][table].keys())}


def _assign(schema: dict[str, Any], key: str, value: dict[str, Any]) -> None:
    schema["properties"][key] = value


def _style_property_schema(rules: dict[str, Any], key: str, entry: dict[str, Any]) -> dict[str, Any]:
    handler = entry.get("handler")
    if handler == "color":
        return dict(COLOR_SCHEMA)
    if handler in ("num", "padding_group", "margin_group", "padding_side", "margin_side"):
        return {"type": "integer"}
    if handler in ("text_align", "grad_dir"):
        return _enum_schema(rules, entry["enum"])
    if handler == "font":
        return {"type": "integer"} if key in ("font_size", "image_font_size") else {"type": "string"}
    if handler == "arc_gradient":
        return dict(COLOR_SCHEMA)
    if handler == "arc_gradient_segments":
        return {"type": "integer"}
    return {}


def _common_property_schema(key: str, entry: dict[str, Any]) -> dict[str, Any]:
    handler = entry.get("handler")
    if handler in ("flag", "scroll_flag", "state"):
        return {"type": "boolean"}
    if handler == "ext_click_area":
        return {"type": "integer", "minimum": 0}
    if handler == "transform":
        if key in ("pivot_x", "pivot_y"):
            return {
                "type": "object",
                "properties": {
                    "percent": {"type": "boolean"},
                    "value": {"type": "integer"},
                },
                "additionalProperties": False,
            }
        return {"type": "integer"}
    return {}


def _layout_property_schema(rules: dict[str, Any], key: str, entry: dict[str, Any]) -> dict[str, Any]:
    handler = entry.get("handler")
    if handler in ("enum", "layout_type"):
        return _enum_schema(rules, entry["enum"])
    if handler == "number":
        return {"type": "integer"}
    if handler == "grid_tracks":
        return {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "mode": _enum_schema(rules, "sizeMode"),
                    "value": {"type": "integer"},
                },
                "additionalProperties": False,
            },
        }
    return {}


def _placement_property_schema(rules: dict[str, Any], key: str, entry: dict[str, Any]) -> dict[str, Any]:
    handler = entry.get("handler")
    if handler == "enum":
        return _enum_schema(rules, entry["enum"])
    if handler in ("size", "offset"):
        return {
            "type": "object",
            "properties": {
                "mode": _enum_schema(rules, entry["enum"]),
                "value": {"type": "integer"},
            },
            "additionalProperties": False,
        }
    if handler == "number":
        return {"type": "integer"}
    if handler == "string":
        return {"type": "string"}
    return {}


def _section_schema(
    rules: dict[str, Any],
    section: str,
    builder,
) -> dict[str, Any]:
    properties: dict[str, Any] = {}
    for key, entry in _section_entries(rules, section).items():
        property_schema = builder(key, entry)
        if property_schema:
            properties[key] = property_schema
    return {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }


def _section_entries(rules: dict[str, Any], section: str) -> dict[str, dict[str, Any]]:
    prefix = section + "."
    return {
        entry["ir"][len(prefix):]: entry
        for entry in rules["properties"].values()
        if isinstance(entry.get("ir"), str) and entry["ir"].startswith(prefix)
    }


def build_schema(rules: dict[str, Any]) -> dict[str, Any]:
    style = _section_schema(
        rules,
        "style",
        lambda key, entry: _style_property_schema(rules, key, entry),
    )
    common = _section_schema(
        rules,
        "common",
        lambda key, entry: _common_property_schema(key, entry),
    )
    layout = _section_schema(
        rules,
        "layout",
        lambda key, entry: _layout_property_schema(rules, key, entry),
    )
    placement = _section_schema(
        rules,
        "placement",
        lambda key, entry: _placement_property_schema(rules, key, entry),
    )

    node: dict[str, Any] = {
        "type": "object",
        "properties": {
            "path": {"type": "string"},
            "id": {"type": "string"},
            "type": {"type": "string", "enum": list(rules["views"].keys())},
            "common": {"$ref": "#/$defs/common"},
            "props": {"type": "object"},
            "layout": {"$ref": "#/$defs/layout"},
            "placement": {"$ref": "#/$defs/placement"},
            "style": {"$ref": "#/$defs/style"},
            "bindings": {"type": "object"},
            "animations": {"type": "array"},
            "events": {"type": "array"},
            "resolved_font": {"type": "object"},
            "resolved_image": {"type": "object"},
            "state_styles": {"type": "object"},
            "part_styles": {"type": "object"},
            "children": {"type": "array", "items": {"$ref": "#/$defs/node"}},
        },
        "required": [
            "path", "id", "type", "common", "props", "layout",
            "placement", "style", "children",
        ],
        "additionalProperties": True,
    }

    view_conditions: list[dict[str, Any]] = []
    for view, view_rule in rules["views"].items():
        ir_props = view_rule.get("irProps", {}) if isinstance(view_rule, dict) else {}
        view_conditions.append({
            "if": {
                "properties": {"type": {"const": view}},
                "required": ["type"],
            },
            "then": {
                "properties": {
                    "props": {
                        "type": "object",
                        "properties": {
                            prop: _json_type(prop_type)
                            for prop, prop_type in ir_props.items()
                        },
                        "additionalProperties": False,
                    },
                },
            },
        })
    node["allOf"] = view_conditions

    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://espressif.github.io/esp-brookesia/jsonui-ir.schema.json",
        "title": "JSON UI AOT intermediate representation",
        "type": "object",
        "properties": {
            "schema": {"const": "jsonui-ir/1"},
            "source": {"type": "object"},
            "images": {"type": "array"},
            "fonts": {"type": "array"},
            "constants": {"type": "object"},
            "flows": {"type": "array"},
            "screens": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "mount_mode": {"type": "string"},
                        "root": {"$ref": "#/$defs/node"},
                    },
                    "required": ["id", "root"],
                },
            },
        },
        "required": ["schema", "screens"],
        "$defs": {
            "style": style,
            "common": common,
            "layout": layout,
            "placement": placement,
            "node": node,
        },
    }
