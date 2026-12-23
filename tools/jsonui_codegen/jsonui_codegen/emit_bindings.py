"""Emit subject bindings (data -> view)."""

from __future__ import annotations

from typing import Any

from .common import c_string
from .errors import fail


def emit_binding_calls(emitter, var: str, node: dict[str, Any]) -> None:
    bindings = node.get("bindings") or {}
    # rules.json is the single source of truth for field -> (C call, type).
    rules = getattr(emitter, "rules", None) or {}
    table = rules.get("bindings") or {}
    for field in sorted(bindings):
        key = bindings[field]
        entry = table.get(field)
        if not isinstance(entry, dict) or not entry.get("call"):
            fail("E030", f"unsupported binding field: {field!r}", node.get("path", ""))
        function, kind = entry["call"], entry["type"]
        previous = emitter.subject_types.get(key)
        if previous is not None and previous != kind:
            fail("E031", f"binding key {key!r} has conflicting types", node.get("path", ""))
        emitter.subject_types[key] = kind
        emitter.emit(f"    if (!{function}({var}, {c_string(key)})) {{ *bind_ok = false; }}")
