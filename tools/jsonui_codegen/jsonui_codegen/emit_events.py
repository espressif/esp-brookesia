"""Compile events, effects and animations into static C tables."""

from __future__ import annotations

from typing import Any

from .common import c_string
from .errors import fail


def _animation_spec(emitter, animation: dict[str, Any], name: str, path: str) -> str:
    anim_properties = emitter.anim_properties
    anim_easings = emitter.anim_easings
    property_name = animation.get("property", "Opacity")
    if property_name not in anim_properties:
        fail("E061", f"unsupported animation property: {property_name!r}", path)
    easing_name = animation.get("easing", "Linear")
    if easing_name not in anim_easings:
        fail("E063", f"unsupported animation easing: {easing_name!r}", path)
    from_mode = 1 if animation.get("from_mode") == "Current" else 0
    to_mode = 1 if animation.get("to_mode") == "Relative" else 0
    lines = [
        f"static const jsonui_anim_spec_t {name} = {{",
        f"    .property = {anim_properties[property_name]},",
        f"    .from_mode = {from_mode},",
        f"    .from = {int(animation.get('from', 0))},",
        f"    .to_mode = {to_mode},",
        f"    .to = {int(animation.get('to', 0))},",
        f"    .duration = {int(animation.get('duration', 150))},",
        f"    .delay = {int(animation.get('delay', 0))},",
        f"    .easing = {anim_easings[easing_name]},",
        f"    .repeat = {int(animation.get('repeat', 0))},",
        f"    .playback = {'true' if animation.get('playback') else 'false'},",
        "};",
    ]
    emitter.file_scope.extend(lines)
    emitter.file_scope.append("")
    return name


def emit_animations(emitter, var: str, node: dict[str, Any]) -> dict[str, str]:
    """Emit trigger animations and return animation-id -> spec-name."""
    path = node.get("path", "")
    specs_by_id: dict[str, str] = {}
    hidden = bool((node.get("common") or {}).get("hidden", False))
    for index, animation in enumerate(node.get("animations") or []):
        name = emitter.unique(f"{var}_anim{index}")
        _animation_spec(emitter, animation, name, path)
        animation_id = animation.get("id") or ""
        if animation_id:
            specs_by_id[animation_id] = name
        trigger = animation.get("trigger", "Manual")
        if trigger == "Mount" or (trigger == "Show" and not hidden):
            emitter.emit(f"    jsonui_anim_start({var}, &{name});")
    return specs_by_id


def _resolve_target(node_path: str, target: Any) -> str:
    """Resolve self / absolute / ./child relative to the event source node."""
    value = str(target or "self")
    if value == "self" or value.startswith("/"):
        return value
    if value.startswith("./"):
        base = node_path.rstrip("/")
        relative = value[2:].strip("/")
        return f"{base}/{relative}" if relative else base
    return value


def _updates_table(emitter, updates: list[dict[str, Any]], name: str, path: str) -> str:
    lines = [f"static const jsonui_property_update_t {name}[] = {{"]
    for update in updates:
        field = update.get("field", "")
        if field not in emitter.effect_fields:
            fail("E066", f"unsupported setProperty field: {field!r}", path)
        target = _resolve_target(path, update.get("target"))
        lines.append(
            f"    {{{c_string(target)}, {c_string(update.get('field', ''))}, "
            f"{c_string(update.get('value', ''))}}},"
        )
    lines.append("};")
    emitter.file_scope.extend(lines)
    emitter.file_scope.append("")
    return name


def _effect_lines(
    emitter,
    node: dict[str, Any],
    effect: dict[str, Any],
    anim_specs: dict[str, str],
    prefix: str,
    index: int,
) -> list[str]:
    path = node.get("path", "")
    effect_type = effect.get("type", "EmitAction")
    effect_types = emitter.effect_types
    if effect_type not in effect_types:
        fail("E062", f"unsupported event effect: {effect_type!r}", path)
    kind = effect_types[effect_type]
    target = _resolve_target(path, effect.get("target"))
    action = effect.get("action") or None
    animation_pointer = "NULL"
    stop_property = 0
    updates_name = "NULL"
    update_count = 0

    if kind == 1:  # SetProperty / SetProperties
        updates = list(effect.get("updates") or [])
        if not updates and effect.get("field"):
            updates = [{
                "target": effect.get("target") or "self",
                "field": effect.get("field", ""),
                "value": effect.get("value", ""),
            }]
        if not updates:
            fail("E064", "setProperties effect must contain updates", path)
        updates_name = _updates_table(emitter, updates, f"{prefix}_updates{index}", path)
        update_count = len(updates)
    elif kind == 2:  # StartAnimation
        animation_id = effect.get("animation_id") or ""
        if animation_id:
            if animation_id not in anim_specs:
                fail("E021", f"startAnimation references unknown animation {animation_id!r}", path)
            animation_pointer = "&" + anim_specs[animation_id]
        else:
            inline = effect.get("animation")
            if not inline:
                fail("E067", "startAnimation requires an id or an inline animation", path)
            animation_pointer = "&" + _animation_spec(
                emitter, inline, emitter.unique(f"{prefix}_anim{index}"), path
            )
    elif kind == 3:  # StopAnimation
        animation_id = effect.get("animation_id") or ""
        found = None
        for animation in node.get("animations") or []:
            if animation.get("id") == animation_id:
                found = animation
                break
        if found is None:
            fail("E022", f"stopAnimation references unknown animation {animation_id!r}", path)
        property_name = found.get("property", "Opacity")
        if property_name not in emitter.anim_properties:
            fail("E061", f"unsupported animation property: {property_name!r}", path)
        stop_property = emitter.anim_properties[property_name]

    return [
        "    {",
        f"        .type = {kind},",
        f"        .target = {c_string(target)},",
        f"        .action = {c_string(action)},",
        f"        .animation_id = {c_string(effect.get('animation_id'))},",
        f"        .animation = {animation_pointer},",
        f"        .stop_property = {stop_property},",
        f"        .updates = {updates_name},",
        f"        .update_count = {update_count},",
        f"        .require_valid_press = {'true' if effect.get('require_valid_press') else 'false'},",
        "    },",
    ]


def emit_events(emitter, var: str, node: dict[str, Any], anim_specs: dict[str, str]) -> None:
    path = node.get("path", "")
    event_codes = emitter.event_codes
    for event_index, event in enumerate(node.get("events") or []):
        event_type = event.get("type", "Clicked")
        if event_type not in event_codes:
            fail("E065", f"unsupported event type: {event_type!r}", path)
        effects = event.get("effects") or []
        effects_name = "NULL"
        if effects:
            effects_name = emitter.unique(f"{var}_effects{event_index}")
            table = [f"static const jsonui_effect_t {effects_name}[] = {{"]
            for effect_index, effect in enumerate(effects):
                table.extend(
                    _effect_lines(emitter, node, effect, anim_specs, effects_name, effect_index)
                )
            table.append("};")
            emitter.file_scope.extend(table)
            emitter.file_scope.append("")

        action = event.get("action") or None
        binding_name = emitter.unique(f"{var}_bindings{event_index}")
        emitter.file_scope.append(f"static const jsonui_event_binding_t {binding_name}[] = {{")
        emitter.file_scope.append(
            f"    {{ {event_codes[event_type]}, {c_string(action)}, {effects_name}, {len(effects)} }},"
        )
        emitter.file_scope.append("};")
        emitter.file_scope.append("")
        emitter.emit(
            f"    for (size_t i = 0; i < sizeof({binding_name}) / sizeof({binding_name}[0]); ++i) {{"
        )
        emitter.emit(f"        jsonui_bind_event({var}, reg, &{binding_name}[i]);")
        emitter.emit("    }")
