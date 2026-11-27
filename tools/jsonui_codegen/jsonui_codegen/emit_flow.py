"""Compile screen flows into C navigation functions."""

from __future__ import annotations

from typing import Any

from .common import c_string, sanitize_identifier
from .errors import fail


def _flow_screen_ids(flow: dict[str, Any]) -> list[str]:
    """Screens this flow owns.

    A wildcard ``from`` is only valid on these screens. Two flows may both
    define ``reset`` without sharing a source state.
    """
    screens = [str(item) for item in flow.get("screens") or [] if item]
    if screens:
        return screens
    found: list[str] = []

    def add(value: Any) -> None:
        text = str(value) if value else ""
        if text and text not in found:
            found.append(text)

    add(flow.get("initial"))
    for transition in flow.get("transitions") or []:
        raw = transition.get("from")
        if isinstance(raw, list):
            for item in raw:
                add(item)
        else:
            add(raw)
        add(transition.get("to"))
    return found


def _explicit_sources(transition: dict[str, Any]) -> list[str]:
    """Sources named by ``from``. An empty value is a wildcard, not a source."""
    raw = transition.get("from")
    if raw is None or raw == "" or raw == []:
        return []
    if isinstance(raw, list):
        return [str(item) for item in raw if item]
    return [str(raw)]


def action_bindings(ir: dict[str, Any]) -> list[tuple[str, str, str]]:
    """Return ``(from, action, to)``. An empty ``from`` is a wildcard.

    Explicit sources win inside one flow, matching FULL: a ``detail`` reset
    keeps its own target and the wildcard fills only the remaining screens.
    E060 remains when one source state maps one action to two targets.
    """
    result: list[tuple[str, str, str]] = []
    seen: dict[tuple[str, str], str] = {}

    def add(source: str, action: str, target: str, flow_id: object) -> None:
        key = (source, action)
        if key in seen and seen[key] != target:
            fail(
                "E060",
                f"action {action!r} from {source or '*'!r} maps to both "
                f"{seen[key]!r} and {target!r}",
                f"flow:{flow_id}",
            )
        if key in seen:
            return
        seen[key] = target
        result.append((source, action, target))

    for flow in ir.get("flows", []):
        screens = _flow_screen_ids(flow)
        explicit: list[tuple[str, str, str]] = []
        wildcards: list[tuple[str, str]] = []
        for transition in flow.get("transitions", []):
            action = transition.get("action")
            target = transition.get("to")
            if not action or not target:
                continue
            sources = _explicit_sources(transition)
            if sources:
                for source in sources:
                    explicit.append((source, str(action), str(target)))
            else:
                wildcards.append((str(action), str(target)))
        claimed: set[tuple[str, str]] = set()
        for source, action, target in explicit:
            add(source, action, target, flow.get("id"))
            claimed.add((source, action))
        for action, target in wildcards:
            for source in screens or [""]:
                if (source, action) in claimed:
                    continue
                add(source, action, target, flow.get("id"))
                claimed.add((source, action))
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
        # One entry per action. Two sources of the same action share the
        # runtime matcher; emitting both would define the same C function twice.
        actions: list[str] = []
        for transition in flow.get("transitions", []):
            action = transition.get("action")
            if action and str(action) not in actions:
                actions.append(str(action))
        for action in actions:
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
