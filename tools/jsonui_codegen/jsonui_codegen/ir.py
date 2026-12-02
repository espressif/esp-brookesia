"""Load and validate the authoritative IR produced by jsonui_ir_dump."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterator

from .errors import CodegenError

IR_SCHEMA = "jsonui-ir/1"
IR_TOP_LEVEL_FIELDS = {
    "schema", "source", "images", "fonts", "constants", "flows", "screens", "sidecar",
}


def load_ir(path: str | Path) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as handle:
        ir = json.load(handle)
    validate_ir(ir)
    return ir


def validate_ir(ir: dict[str, Any]) -> None:
    if not isinstance(ir, dict):
        raise CodegenError("E001", "IR root must be an object")
    for key in ir:
        if key not in IR_TOP_LEVEL_FIELDS:
            raise CodegenError("E008", f"unknown IR top-level field: {key!r}")
    if ir.get("schema") != IR_SCHEMA:
        raise CodegenError("E002", f"unsupported IR schema: {ir.get('schema')!r}")
    screens = ir.get("screens")
    if not isinstance(screens, list) or not screens:
        raise CodegenError("E003", "IR must contain at least one screen")
    for screen in screens:
        if not isinstance(screen, dict) or "id" not in screen:
            raise CodegenError("E004", "screen entry must contain id")
        root = screen.get("root")
        if not isinstance(root, dict):
            raise CodegenError("E005", f"screen {screen.get('id')} has no traced root", f"/{screen.get('id')}")
        _validate_node(root, f"/{screen.get('id')}")


def _validate_node(node: dict[str, Any], path: str) -> None:
    required = ("path", "id", "type", "common", "props", "layout", "placement", "style", "children")
    for key in required:
        if key not in node:
            raise CodegenError("E006", f"node is missing {key!r}", path)
    if not isinstance(node["children"], list):
        raise CodegenError("E007", "node children must be an array", path)
    for child in node["children"]:
        _validate_node(child, child.get("path", path))


def iter_nodes(root: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield root
    for child in root.get("children", []):
        yield from iter_nodes(child)


def collect_binding_types(
    ir: dict[str, Any], rules: dict[str, Any] | None = None,
) -> dict[str, str]:
    """Return subject key -> 'int' | 'string'.

    When ``rules`` is supplied the binding table in rules.json is the single
    source of truth; the legacy field set remains as a fallback for callers
    that validate an IR without a rules table.
    """
    string_fields = {
        "labelProps.text",
        "textInputProps.text",
        "textInputProps.placeholder",
        "dropdownProps.options",
    }
    binding_rules = rules.get("bindings") if isinstance(rules, dict) else None
    result: dict[str, str] = {}
    for screen in ir.get("screens", []):
        for node in iter_nodes(screen.get("root", {})):
            for field, key in (node.get("bindings") or {}).items():
                if binding_rules is not None:
                    entry = binding_rules.get(field)
                    kind = entry["type"] if isinstance(entry, dict) else "int"
                else:
                    kind = "string" if field in string_fields else "int"
                previous = result.get(key)
                if previous is not None and previous != kind:
                    raise CodegenError(
                        "E031",
                        f"binding key {key!r} is used with conflicting types",
                        node.get("path", ""),
                    )
                result[key] = kind
    return result
