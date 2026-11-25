"""Generate a JSON Schema for the JSON UI document format used by the editor.

The AOT IR schema in ``schema.py`` describes the compiler IR.  The editor edits
the upstream document JSON (``version`` + ``assets``), so it needs a separate
schema.  This builder takes the vocabulary (view/property names) from the same
``rules.json`` as codegen while keeping value types permissive where the
runtime accepts units such as ``12dp`` or expressions.
"""

from __future__ import annotations

from typing import Any

COLOR_SCHEMA = {
    "oneOf": [
        {"type": "string", "pattern": "^#[0-9A-Fa-f]{6}$"},
        {"type": "string", "pattern": r"^\$\{[^}]+\}$"},
    ]
}

# Document node type names accepted by parser_node.cpp.  Aliases are included so
# the editor accepts both the canonical camelCase form and known spellings.
VIEW_TYPES = [
    "screen",
    "container",
    "label",
    "button",
    "image",
    "frameView",
    "frame_view",
    "textInput",
    "text_input",
    "textarea",
    "textArea",
    "slider",
    "switch",
    "checkbox",
    "dropdown",
    "progressBar",
    "progress_bar",
    "spinner",
    "arc",
    "line",
    "table",
    "keyboard",
    "canvas",
    "slot",
]

ASSET_TYPES = [
    "constant",
    "styleSet",
    "imageSet",
    "viewScreen",
    "viewTemplate",
    "interactionTemplate",
    "screenFlow",
]

# Values are strings/numbers/objects depending on units and expressions.  Keep
# these permissive: the runtime validator remains the semantic authority.
SCALAR = {
    "oneOf": [
        {"type": "string"},
        {"type": "integer"},
        {"type": "number"},
        {"type": "boolean"},
    ]
}
ANY_VALUE = {"oneOf": [SCALAR, {"type": "object"}, {"type": "array"}]}


def _property_value(entry: dict[str, Any]) -> dict[str, Any]:
    handler = entry.get("handler")
    if handler == "color":
        return dict(COLOR_SCHEMA)
    if handler in ("num", "padding_group", "margin_group", "padding_side", "margin_side"):
        return dict(SCALAR)
    if handler in ("text_align", "grad_dir"):
        return {"type": "string"}
    if handler == "grid_tracks":
        return {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "mode": {"type": "string"},
                    "value": {"type": "integer"},
                },
                "additionalProperties": True,
            },
        }
    if handler in ("flag", "scroll_flag", "state"):
        return {"type": "boolean"}
    if handler == "ext_click_area":
        return {"type": "integer"}
    if handler == "transform":
        return ANY_VALUE
    if handler == "font":
        return SCALAR
    if handler == "arc_gradient":
        return dict(COLOR_SCHEMA)
    if handler == "arc_gradient_segments":
        return SCALAR
    return ANY_VALUE


def _section(rules: dict[str, Any], section: str) -> dict[str, Any]:
    prefix = section + "."
    properties: dict[str, Any] = {}
    for path, entry in rules["properties"].items():
        if not isinstance(path, str) or not path.startswith(prefix):
            continue
        key = path[len(prefix):]
        properties[key] = _property_value(entry)
    return {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }


def _nested_props_schema(rules: dict[str, Any]) -> dict[str, Any]:
    """Build known ``labelProps.text``-style keys as nested completion hints."""
    root: dict[str, Any] = {"type": "object", "properties": {}, "additionalProperties": True}
    for view_rule in rules.get("views", {}).values():
        for prop_path in view_rule.get("props", []):
            if not isinstance(prop_path, str):
                continue
            current = root["properties"]
            parts = prop_path.split(".")
            for part in parts[:-1]:
                node = current.setdefault(part, {"type": "object", "properties": {}, "additionalProperties": True})
                current = node["properties"]
            current[parts[-1]] = ANY_VALUE
    return root


def _children_schema() -> dict[str, Any]:
    return {"type": "array", "items": {"$ref": "#/$defs/view"}}


def _view_schema(rules: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "type": {"type": "string", "enum": VIEW_TYPES},
            "id": {"type": "string"},
            "style": {"$ref": "#/$defs/style"},
            "styleRefs": {"type": "array", "items": {"type": "string"}},
            "layout": {"$ref": "#/$defs/layout"},
            "placement": {"$ref": "#/$defs/placement"},
            "common": {"$ref": "#/$defs/common"},
            "props": {"$ref": "#/$defs/props"},
            "labelProps": {"type": "object"},
            "imageProps": {"type": "object"},
            "frameViewProps": {"type": "object"},
            "textInputProps": {"type": "object"},
            "rangeProps": {"type": "object"},
            "toggleProps": {"type": "object"},
            "keyboardProps": {"type": "object"},
            "bindings": {"type": "object"},
            "events": {"type": "array"},
            "animations": {"type": "array"},
            "stateStyles": {"type": "object"},
            "partStyles": {"type": "object"},
            "children": _children_schema(),
            "aot": {"type": "object"},
        },
        "required": [],
        "additionalProperties": True,
    }


def _view_screen_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "type": {"const": "viewScreen"},
            "id": {"type": "string"},
            "style": {"$ref": "#/$defs/style"},
            "styleRefs": {"type": "array", "items": {"type": "string"}},
            "layout": {"$ref": "#/$defs/layout"},
            "placement": {"$ref": "#/$defs/placement"},
            "common": {"$ref": "#/$defs/common"},
            "children": _children_schema(),
            "bindings": {"type": "object"},
            "events": {"type": "array"},
            "aot": {"type": "object"},
        },
        "required": ["type", "id"],
        "additionalProperties": True,
    }


def _image_set_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "type": {"const": "imageSet"},
            "images": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "src": {"type": "string"},
                        "width": {"type": "integer"},
                        "height": {"type": "integer"},
                        "preload": {"type": "boolean"},
                    },
                    "required": ["id", "src", "width", "height"],
                    "additionalProperties": True,
                },
            },
        },
        "required": ["type", "images"],
        "additionalProperties": True,
    }


def _style_set_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "type": {"const": "styleSet"},
            "styles": {
                "type": "object",
                "additionalProperties": {"$ref": "#/$defs/style"},
            },
        },
        "required": ["type", "styles"],
        "additionalProperties": True,
    }


def _screen_flow_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "type": {"const": "screenFlow"},
            "id": {"type": "string"},
            "screens": {"type": "array", "items": {"type": "string"}},
            "initial": {"type": "string"},
            "transitions": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "from": {"type": "array", "items": {"type": "string"}},
                        "action": {"type": "string"},
                        "to": {"type": "string"},
                    },
                    "additionalProperties": True,
                },
            },
        },
        "required": ["type", "id", "screens", "initial"],
        "additionalProperties": True,
    }


def build_document_schema(rules: dict[str, Any]) -> dict[str, Any]:
    style = _section(rules, "style")
    common = _section(rules, "common")
    layout = _section(rules, "layout")
    placement = _section(rules, "placement")
    props = _nested_props_schema(rules)
    view = _view_schema(rules)

    asset = {
        "oneOf": [
            {"type": "string"},
            _view_screen_schema(),
            {
                "type": "object",
                "properties": {"type": {"const": "constant"}, "data": {"type": "object"}},
                "required": ["type", "data"],
                "additionalProperties": True,
            },
            _style_set_schema(),
            _image_set_schema(),
            {
                "type": "object",
                "properties": {
                    "type": {"const": "viewTemplate"},
                    "id": {"type": "string"},
                    "node": {"type": "object"},
                    "api": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "path": {"type": "string"},
                                "field": {"type": "string"},
                                "value": {},
                            },
                            "required": ["name", "path", "field"],
                            "additionalProperties": False,
                        },
                    },
                    "children": _children_schema(),
                },
                "required": ["type", "id"],
                "additionalProperties": True,
            },
            {
                "type": "object",
                "properties": {
                    "type": {"const": "interactionTemplate"},
                    "id": {"type": "string"},
                },
                "required": ["type", "id"],
                "additionalProperties": True,
            },
            _screen_flow_schema(),
        ]
    }

    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "$id": "https://espressif.github.io/esp-brookesia/jsonui-document.schema.json",
        "title": "ESP-Brookesia JSON UI document",
        "type": "object",
        "properties": {
            "version": {"type": "string"},
            "assets": {"type": "array", "items": {"$ref": "#/$defs/asset"}},
            "variants": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "when": {"type": "string"},
                        "assets": {"type": "array", "items": {"$ref": "#/$defs/asset"}},
                    },
                    "required": ["when", "assets"],
                    "additionalProperties": True,
                },
            },
        },
        "required": ["version", "assets"],
        "additionalProperties": True,
        "$defs": {
            "style": style,
            "common": common,
            "layout": layout,
            "placement": placement,
            "props": props,
            "view": view,
            "asset": asset,
        },
    }
