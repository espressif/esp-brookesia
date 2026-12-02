"""Load, validate and query the single-source property -> LVGL mapping table."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .errors import CodegenError

STYLE_HANDLERS = {
    "color",
    "num",
    "padding_group",
    "padding_side",
    "margin_group",
    "margin_side",
    "text_align",
    "font",
    "arc_gradient",
    "arc_gradient_segments",
    "grad_dir",
}
STYLE_PROP_HANDLERS = {"color", "num", "padding_side", "margin_side", "text_align"}
COMMON_HANDLERS = {"flag", "state", "scroll_flag", "transform", "ext_click_area"}
LAYOUT_HANDLERS = {"layout_type", "enum", "number", "grid_tracks"}
PLACEMENT_HANDLERS = {"enum", "size", "number", "offset", "string"}
VIEW_TYPES = {"string", "integer", "number", "boolean", "object", "array"}


def load_rules(path: str | Path) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def validate_rules(rules: dict[str, Any]) -> None:
    """Reject an incomplete or ambiguous rules table before emitting."""
    if not isinstance(rules, dict):
        raise CodegenError("E080", "rules root must be an object")
    for section in ("views", "properties", "events", "animations", "effects", "bindings", "enums"):
        if section not in rules:
            raise CodegenError("E080", f"rules is missing section {section!r}")
    if not isinstance(rules["bindings"], dict):
        raise CodegenError("E080", "rules bindings must be an object")
    for field, entry in rules["bindings"].items():
        if (not isinstance(entry, dict) or not entry.get("call")
                or entry.get("type") not in ("string", "int")):
            raise CodegenError("E080", f"binding rule {field!r} needs call and type")
    for name, entry in rules["views"].items():
        if isinstance(entry, dict):
            if not entry.get("create"):
                raise CodegenError("E080", f"view rule {name!r} has no create function")
            ir_props = entry.get("irProps", {})
            if not isinstance(ir_props, dict):
                raise CodegenError("E080", f"view rule {name!r} irProps must be an object")
            for prop, prop_type in ir_props.items():
                if prop_type not in VIEW_TYPES:
                    raise CodegenError(
                        "E080", f"view rule {name!r} prop {prop!r} has unknown type {prop_type!r}"
                    )
        elif not isinstance(entry, str):
            raise CodegenError("E080", f"view rule {name!r} must be a string or object")

    seen_style_ir: set[str] = set()
    for name, entry in rules["properties"].items():
        if not isinstance(entry, dict):
            raise CodegenError("E080", f"property rule {name!r} must be an object")
        if not name.startswith("style."):
            continue
        ir = entry.get("ir")
        handler = entry.get("handler")
        if not isinstance(ir, str) or not ir.startswith("style."):
            raise CodegenError("E080", f"style rule {name!r} has no style ir key")
        if handler not in STYLE_HANDLERS:
            raise CodegenError("E080", f"style rule {name!r} has unknown handler {handler!r}")
        if handler in STYLE_PROP_HANDLERS and not entry.get("prop"):
            raise CodegenError("E080", f"style rule {name!r} has no LVGL property")
        if handler in ("grad_dir", "text_align") and not entry.get("enum"):
            raise CodegenError("E080", f"style rule {name!r} has no enum table")
        if ir in seen_style_ir:
            raise CodegenError("E080", f"duplicate style ir key {ir!r}")
        seen_style_ir.add(ir)

    seen_section_ir: dict[str, set[str]] = {
        "common": set(),
        "layout": set(),
        "placement": set(),
    }
    for name, entry in rules["properties"].items():
        for section, prefix, handlers in (
            ("common", "commonProps.", COMMON_HANDLERS),
            ("layout", "layout.", LAYOUT_HANDLERS),
            ("placement", "placement.", PLACEMENT_HANDLERS),
        ):
            if not name.startswith(prefix):
                continue
            ir = entry.get("ir")
            handler = entry.get("handler")
            if not isinstance(ir, str) or not ir.startswith(section + "."):
                raise CodegenError("E080", f"{section} rule {name!r} has an invalid ir")
            if handler not in handlers:
                raise CodegenError(
                    "E080", f"{section} rule {name!r} has unknown handler {handler!r}"
                )
            if section == "common":
                if handler in ("flag", "scroll_flag") and not entry.get("flag"):
                    raise CodegenError("E080", f"{section} rule {name!r} has no flag")
                if handler == "state" and not entry.get("state"):
                    raise CodegenError("E080", f"{section} rule {name!r} has no state")
                if handler == "ext_click_area" and not entry.get("call"):
                    raise CodegenError("E080", f"{section} rule {name!r} has no call")
            elif handler in ("enum", "layout_type", "size", "offset") and not entry.get("enum"):
                raise CodegenError("E080", f"{section} rule {name!r} has no enum table")
            if ir in seen_section_ir[section]:
                raise CodegenError("E080", f"duplicate {section} ir key {ir!r}")
            seen_section_ir[section].add(ir)

    for name, code in rules["events"].items():
        if not isinstance(code, str):
            raise CodegenError("E080", f"event rule {name!r} must map to a C constant")
    for section in ("properties", "easings"):
        for name, code in rules["animations"].get(section, {}).items():
            if not isinstance(code, int):
                raise CodegenError("E080", f"animation {section} rule {name!r} must map to an int")
    for name, code in rules["effects"].get("types", {}).items():
        if not isinstance(code, int):
            raise CodegenError("E080", f"effect rule {name!r} must map to an int")
    if not isinstance(rules["effects"].get("fields"), list):
        raise CodegenError("E080", "effects.fields must be a list")
    for name in (
        "state", "part", "bgGradientDirection", "textAlign",
        "layoutType", "sizeMode", "placementMode", "offsetMode",
        "flexFlow", "align", "placementAlign", "imageInnerAlign",
    ):
        if not isinstance(rules["enums"].get(name), dict):
            raise CodegenError("E080", f"enums is missing {name!r}")


def create_function(rules: dict[str, Any], node_type: str) -> str | None:
    views = rules.get("views", {})
    entry = views.get(node_type)
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict):
        return entry.get("create")
    return None


def style_tables(rules: dict[str, Any]) -> dict[str, dict[str, str]]:
    """Derive the color/num/padding/margin tables from the rules order."""
    tables: dict[str, dict[str, str]] = {
        "color": {},
        "num": {},
        "padding": {},
        "margin": {},
    }
    for entry in rules["properties"].values():
        ir = entry.get("ir")
        if not isinstance(ir, str) or not ir.startswith("style."):
            continue
        key = ir[len("style."):]
        handler = entry.get("handler")
        prop = entry.get("prop")
        if handler == "color":
            tables["color"][key] = prop
        elif handler == "num":
            tables["num"][key] = prop
        elif handler == "padding_side":
            tables["padding"][key] = prop
        elif handler == "margin_side":
            tables["margin"][key] = prop
    return tables


def section_rule_index(rules: dict[str, Any], section: str) -> dict[str, dict[str, Any]]:
    prefix = section + "."
    return {
        entry["ir"][len(prefix):]: entry
        for entry in rules["properties"].values()
        if isinstance(entry.get("ir"), str) and entry["ir"].startswith(prefix)
    }


def style_rule_index(rules: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return section_rule_index(rules, "style")


def event_codes(rules: dict[str, Any]) -> dict[str, str]:
    return rules["events"]


def animation_properties(rules: dict[str, Any]) -> dict[str, int]:
    return rules["animations"]["properties"]


def animation_easings(rules: dict[str, Any]) -> dict[str, int]:
    return rules["animations"]["easings"]


def effect_types(rules: dict[str, Any]) -> dict[str, int]:
    return rules["effects"]["types"]


def effect_fields(rules: dict[str, Any]) -> set[str]:
    return set(rules["effects"]["fields"])


def enum_table(rules: dict[str, Any], name: str) -> dict[str, Any]:
    return rules["enums"][name]


def default_rules() -> dict[str, Any]:
    path = Path(__file__).resolve().parent.parent / "rules" / "rules.json"
    if not path.is_file():
        raise CodegenError("E080", f"packaged rules not found: {path}")
    return load_rules(path)
