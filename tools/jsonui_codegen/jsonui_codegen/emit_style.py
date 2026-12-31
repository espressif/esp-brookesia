"""Emit LVGL style calls from the resolved IR."""

from __future__ import annotations

from typing import Any

from .common import c_string, parse_color
from .errors import fail
from .rules import style_rule_index

# These keys are already set to the same value by jsonui_style_defaults().
_DEFAULT_NUM_VALUES = {
    "border_width": 0,
    "radius": 0,
    "shadow_width": 0,
    "shadow_offset_x": 0,
    "shadow_offset_y": 0,
    "opacity": 255,
    "line_width": 0,
    "image_opacity": 255,
    "clip_corner": 0,
}


def _is_default_num(key: str, value: Any) -> bool:
    return key in _DEFAULT_NUM_VALUES and int(value) == _DEFAULT_NUM_VALUES[key]


def _color_value(value: str, path: str) -> int:
    rgb = parse_color(value)
    if rgb is None:
        fail("E050", f"invalid color {value!r} (expected #RRGGBB)", path)
    return rgb


def _check_style_keys(emitter, style: dict[str, Any], path: str) -> None:
    known = style_rule_index(emitter.rules)
    for key, value in style.items():
        if value is not None and key not in known:
            fail("E040", f"unsupported style property: {key!r}", path)


def _emit_color(emitter, var: str, prop: str, rgb: int, selector: str) -> None:
    emitter.emit(f"    jsonui_set_color({var}, {prop}, 0x{rgb:06X}, {selector});")


def _emit_num(emitter, var: str, prop: str, value: Any, selector: str) -> None:
    emitter.emit(f"    jsonui_set_num({var}, {prop}, {int(value)}, {selector});")


def _emit_font(emitter, var: str, node: dict[str, Any], selector: str) -> None:
    style = node.get("style") or {}
    size = style.get("font_size")
    if size is None:
        size = style.get("image_font_size")
    if size is None:
        return
    resolved = node.get("resolved_font") or {}
    font_id = resolved.get("font_id") or ""
    if not font_id:
        font = style.get("font")
        if isinstance(font, str):
            font_id = font
            if font_id.startswith("${font.") and font_id.endswith("}"):
                font_id = font_id[len("${font."):-1]
    emitter.emit(
        f"    lv_obj_set_style_text_font({var}, jsonui_font_get({c_string(font_id)}, {int(size)}), {selector});"
    )


def _arc_gradient(emitter, var: str, style: dict[str, Any], part: int, path: str) -> None:
    end_value = style.get("arc_gradient_color")
    if end_value is None:
        return
    end = _color_value(end_value, path)
    start = None
    for key in ("arc_color", "line_color", "bg_color"):
        value = style.get(key)
        if value is not None:
            start = _color_value(value, path)
            break
    if start is None:
        fail("E050", "arcGradientColor requires arcColor, lineColor or bgColor", path)
    segments = int(style.get("arc_gradient_segments") or 32)
    emitter.emit(
        f"    jsonui_arc_gradient_add({var}, reg, {part}, "
        f"0x{start:06X}, 0x{end:06X}, {segments});"
    )


def _emit_present_fields(emitter, var: str, style: dict[str, Any], selector: str, path: str,
                         part: int = 0) -> None:
    _check_style_keys(emitter, style, path)
    _arc_gradient(emitter, var, style, part, path)

    colors = emitter.style_tables["color"]
    nums = emitter.style_tables["num"]
    padding_props = emitter.style_tables["padding"]
    margin_props = emitter.style_tables["margin"]
    grad_dirs = emitter.enums["bgGradientDirection"]
    text_aligns = emitter.enums["textAlign"]

    for key, prop in colors.items():
        value = style.get(key)
        if value is not None:
            _emit_color(emitter, var, prop, _color_value(value, path), selector)
            if key == "bg_color":
                _emit_num(emitter, var, "LV_STYLE_BG_OPA", 255, selector)
            if key == "bg_gradient_color":
                opacity = style.get("bg_gradient_opacity")
                _emit_num(emitter, var, "LV_STYLE_BG_GRAD_OPA", 255 if opacity is None else opacity, selector)

    direction = style.get("bg_gradient_direction")
    if direction is not None:
        if direction not in grad_dirs:
            fail("E051", f"unsupported bgGradientDirection: {direction!r}", path)
        emitter.emit(f"    lv_obj_set_style_bg_grad_dir({var}, {grad_dirs[direction]}, {selector});")

    for key, prop in nums.items():
        value = style.get(key)
        if value is not None:
            _emit_num(emitter, var, prop, value, selector)

    padding = style.get("padding")
    if padding is not None:
        for side in ("LV_STYLE_PAD_LEFT", "LV_STYLE_PAD_RIGHT", "LV_STYLE_PAD_TOP", "LV_STYLE_PAD_BOTTOM"):
            _emit_num(emitter, var, side, padding, selector)
    for key, prop in padding_props.items():
        value = style.get(key)
        if value is not None:
            _emit_num(emitter, var, prop, value, selector)

    margin = style.get("margin")
    if margin is not None:
        for side in ("LV_STYLE_MARGIN_LEFT", "LV_STYLE_MARGIN_RIGHT", "LV_STYLE_MARGIN_TOP", "LV_STYLE_MARGIN_BOTTOM"):
            _emit_num(emitter, var, side, margin, selector)
    for key, prop in margin_props.items():
        value = style.get(key)
        if value is not None:
            _emit_num(emitter, var, prop, value, selector)

    align = style.get("text_align")
    if align is not None:
        if align not in text_aligns:
            fail("E052", f"unsupported textAlign: {align!r}", path)
        _emit_num(emitter, var, "LV_STYLE_TEXT_ALIGN", text_aligns[align], selector)


def emit_base_style(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    style = node.get("style") or {}
    _check_style_keys(emitter, style, path)
    emitter.emit("    {")
    emitter.emit("        uint64_t style_start;")
    emitter.emit("        jsonui_profile_begin_style(&style_start);")
    emitter.emit(f"    jsonui_style_defaults({var});")

    colors = emitter.style_tables["color"]
    nums = emitter.style_tables["num"]
    padding_props = emitter.style_tables["padding"]
    margin_props = emitter.style_tables["margin"]
    grad_dirs = emitter.enums["bgGradientDirection"]
    text_aligns = emitter.enums["textAlign"]

    # Colors: absent values remove the local property, matching gui_lvgl.
    for key, prop in colors.items():
        value = style.get(key)
        if value is None:
            emitter.emit(f"    jsonui_remove_prop({var}, {prop}, LV_PART_MAIN);")
            continue
        _emit_color(emitter, var, prop, _color_value(value, path), "LV_PART_MAIN")
        if key == "bg_color":
            _emit_num(emitter, var, "LV_STYLE_BG_OPA", 255, "LV_PART_MAIN")
        if key == "bg_gradient_color":
            opacity = style.get("bg_gradient_opacity")
            _emit_num(emitter, var, "LV_STYLE_BG_GRAD_OPA", 255 if opacity is None else opacity, "LV_PART_MAIN")

    direction = style.get("bg_gradient_direction")
    if direction is not None:
        if direction not in grad_dirs:
            fail("E051", f"unsupported bgGradientDirection: {direction!r}", path)
        emitter.emit(f"    lv_obj_set_style_bg_grad_dir({var}, {grad_dirs[direction]}, LV_PART_MAIN);")

    kind = str(node.get("type") or "").lower()
    for key, prop in nums.items():
        value = style.get(key)
        if value is None:
            continue
        if _is_default_num(key, value) and not (kind == "switch" and key == "radius"):
            continue
        _emit_num(emitter, var, prop, value, "LV_PART_MAIN")

    padding = style.get("padding")
    if padding is not None and int(padding) != 0:
        for side in ("LV_STYLE_PAD_LEFT", "LV_STYLE_PAD_RIGHT", "LV_STYLE_PAD_TOP", "LV_STYLE_PAD_BOTTOM"):
            _emit_num(emitter, var, side, padding, "LV_PART_MAIN")
    for key, prop in padding_props.items():
        value = style.get(key)
        if value is not None and int(value) != 0:
            _emit_num(emitter, var, prop, value, "LV_PART_MAIN")

    margin = style.get("margin")
    if margin is not None and int(margin) != 0:
        for side in ("LV_STYLE_MARGIN_LEFT", "LV_STYLE_MARGIN_RIGHT", "LV_STYLE_MARGIN_TOP", "LV_STYLE_MARGIN_BOTTOM"):
            _emit_num(emitter, var, side, margin, "LV_PART_MAIN")
    for key, prop in margin_props.items():
        value = style.get(key)
        if value is not None and int(value) != 0:
            _emit_num(emitter, var, prop, value, "LV_PART_MAIN")

    align = style.get("text_align")
    if align is None:
        emitter.emit(f"    jsonui_remove_prop({var}, LV_STYLE_TEXT_ALIGN, LV_PART_MAIN);")
    else:
        if align not in text_aligns:
            fail("E052", f"unsupported textAlign: {align!r}", path)
        _emit_num(emitter, var, "LV_STYLE_TEXT_ALIGN", text_aligns[align], "LV_PART_MAIN")

    _emit_font(emitter, var, node, "LV_PART_MAIN")

    _arc_gradient(emitter, var, style, 0, path)
    emitter.emit("        jsonui_profile_end_style(&style_start);")

    state_codes = emitter.enums["state"]
    part_codes = emitter.enums["part"]
    for state, state_style in (node.get("state_styles") or {}).items():
        if state not in state_codes:
            fail("E053", f"unsupported style state: {state!r}", path)
        selector = f"jsonui_selector(0, {state_codes[state]})"
        _emit_present_fields(emitter, var, state_style or {}, selector, path, 0)

    for part, part_set in (node.get("part_styles") or {}).items():
        if part not in part_codes:
            fail("E054", f"unsupported style part: {part!r}", path)
        if part == "main":
            continue
        selector = f"jsonui_selector({part_codes[part]}, 0)"
        _emit_present_fields(emitter, var, (part_set or {}).get("style") or {}, selector, path, part_codes[part])
        for state, state_style in (part_set or {}).get("state_styles", {}).items():
            if state not in state_codes:
                fail("E053", f"unsupported style state: {state!r}", path)
            state_selector = f"jsonui_selector({part_codes[part]}, {state_codes[state]})"
            _emit_present_fields(emitter, var, state_style or {}, state_selector, path, part_codes[part])
    emitter.emit("    }")
