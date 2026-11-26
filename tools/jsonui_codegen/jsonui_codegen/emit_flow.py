"""Compile screen flows into C navigation functions."""

from __future__ import annotations

from typing import Any

from .common import c_string, sanitize_identifier
from .errors import fail


def action_bindings(ir: dict[str, Any]) -> list[tuple[str, str, str]]:
    """Return ``(from, action, to)``. An empty ``from`` is a wildcard.

    The same action may target different screens when ``from`` differs. E060
    remains only for one source state mapping one action to two targets.
    """
    result: list[tuple[str, str, str]] = []
    seen: dict[tuple[str, str], str] = {}
    for flow in ir.get("flows", []):
        for transition in flow.get("transitions", []):
            action = transition.get("action")
            target = transition.get("to")
            if not action or not target:
                continue
            source = str(transition.get("from") or "")
            key = (source, str(action))
            if key in seen and seen[key] != target:
                fail(
                    "E060",
                    f"action {action!r} from {source or '*'!r} maps to both {seen[key]!r} and {target!r}",
                    f"flow:{flow.get('id')}",
                )
            if key in seen:
                continue
            seen[key] = str(target)
            result.append((source, str(action), str(target)))
    return result


def render_flow_functions(doc_name: str, ir: dict[str, Any]) -> str:
    lines: list[str] = [
        "/* Generated screen flow navigation functions. */",
        '#include "jsonui_' + doc_name + '.h"',
        '#include "brookesia/jsonui_aot/jsonui_aot.h"',
        "",
    ]
    emitted = 0
    for flow in ir.get("flows", []):
        flow_id = sanitize_identifier(str(flow.get("id", "flow")))
        for transition in flow.get("transitions", []):
            action = transition.get("action")
            if not action:
                continue
            function = f"{doc_name}_flow_{flow_id}_{sanitize_identifier(action)}"
            lines.append(f"bool {function}(void)")
            lines.append("{")
            lines.append(f"    return jsonui_screen_navigate({c_string(action)});")
            lines.append("}")
            lines.append("")
            emitted += 1
    if emitted == 0:
        lines.append("/* No screen flows declared. */")
    return "\n".join(lines) + "\n"
