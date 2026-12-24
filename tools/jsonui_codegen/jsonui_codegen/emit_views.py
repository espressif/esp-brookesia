"""Emit LVGL object creation, props, layout, placement and traversal."""

from __future__ import annotations

from typing import Any

from .common import c_string, parse_color
from .emit_bindings import emit_binding_calls
from .emit_events import emit_animations, emit_events
from .emit_style import emit_base_style
from .errors import fail
from .rules import create_function, section_rule_index


def _check_section_keys(emitter, section: str, data: dict[str, Any], path: str) -> None:
    known = section_rule_index(emitter.rules, section)
    for key, value in data.items():
        if value is not None and key not in known:
            fail("E040", f"unsupported {section} property: {key!r}", path)


def _grid_track(dimension: dict[str, Any], path: str) -> str:
    mode = dimension.get("mode", "Wrap")
    value = int(dimension.get("value", 0))
    if mode == "Fixed":
        return str(value)
    if mode == "Match":
        return "LV_GRID_FR(1)"
    if mode == "Percent":
        return "0" if value <= 0 else f"LV_GRID_FR({value})"
    if mode in ("Wrap", "Max"):
        return "LV_GRID_CONTENT"
    fail("E071", f"unsupported grid track mode: {mode!r}", path)
    return "LV_GRID_CONTENT"


def _emit_common_props(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    common = node.get("common") or {}
    _check_section_keys(emitter, "common", common, path)

    for key, entry in section_rule_index(emitter.rules, "common").items():
        handler = entry.get("handler")
        if handler == "state":
            value = common.get(key, entry.get("default", False))
            state = entry["state"]
            if value:
                emitter.emit(f"    lv_obj_add_state({var}, {state});")
            else:
                emitter.emit(f"    lv_obj_remove_state({var}, {state});")
        elif handler in ("flag", "scroll_flag"):
            value = common.get(key, entry.get("default", False))
            flag = entry["flag"]
            if value:
                emitter.emit(f"    lv_obj_add_flag({var}, {flag});")
            else:
                emitter.emit(f"    lv_obj_remove_flag({var}, {flag});")
            if handler == "scroll_flag":
                mode = "LV_SCROLLBAR_MODE_AUTO" if value else "LV_SCROLLBAR_MODE_OFF"
                emitter.emit(f"    lv_obj_set_scrollbar_mode({var}, {mode});")
        elif handler == "ext_click_area":
            value = int(common.get(key, entry.get("default", 0)))
            if value < 0:
                fail("E056", f"commonProps.clickArea must be >= 0, got {value}", path)
            if value > 0:
                emitter.emit(f"    lv_obj_set_ext_click_area({var}, {value});")


def _emit_checked(emitter, var: str, checked: bool) -> None:
    if checked:
        emitter.emit(f"    lv_obj_add_state({var}, LV_STATE_CHECKED);")
    else:
        emitter.emit(f"    lv_obj_remove_state({var}, LV_STATE_CHECKED);")


def _pivot_value(pivot: dict[str, Any], size: int) -> int:
    if pivot.get("percent"):
        return int(round(size * int(pivot.get("value", 0)) / 100))
    return int(pivot.get("value", 0))


def _emit_image_props(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    props = node.get("props") or {}
    resolved = node.get("resolved_image") or {}
    image_id = resolved.get("image_id") or ""
    if not image_id:
        fail("E013", "image source was not resolved by the runtime", path)
    emitter.emit(
        f"    {{ const lv_image_dsc_t *img = jsonui_image_get({c_string(image_id)}); "
        f"if (img != NULL) {{ lv_image_set_src({var}, img); }} }}"
    )

    inner = props.get("inner_align", "default")
    inner_aligns = emitter.enums["imageInnerAlign"]
    if inner not in inner_aligns:
        fail("E072", f"unsupported image innerAlign: {inner!r}", path)
    emitter.emit(f"    lv_image_set_inner_align({var}, {inner_aligns[inner]});")

    recolor = props.get("recolor")
    if recolor:
        rgb = parse_color(recolor)
        if rgb is None:
            fail("E050", f"invalid image recolor {recolor!r}", path)
        emitter.emit(
            f"    jsonui_set_color({var}, LV_STYLE_IMAGE_RECOLOR, 0x{rgb:06X}, LV_PART_MAIN);"
        )
        emitter.emit(
            f"    jsonui_set_num({var}, LV_STYLE_IMAGE_RECOLOR_OPA, "
            f"{int(props.get('recolor_opacity', 255))}, LV_PART_MAIN);"
        )
    else:
        emitter.emit(f"    jsonui_remove_prop({var}, LV_STYLE_IMAGE_RECOLOR, LV_PART_MAIN);")
        emitter.emit(f"    jsonui_remove_prop({var}, LV_STYLE_IMAGE_RECOLOR_OPA, LV_PART_MAIN);")

    angle = int(props.get("angle", 0))
    if angle != 0:
        emitter.emit(f"    lv_image_set_rotation({var}, {angle * 10});")
    offset_x = int(props.get("offset_x", 0))
    offset_y = int(props.get("offset_y", 0))
    if offset_x != 0:
        emitter.emit(f"    lv_image_set_offset_x({var}, {offset_x});")
    if offset_y != 0:
        emitter.emit(f"    lv_image_set_offset_y({var}, {offset_y});")
    zoom = int(props.get("zoom", 256))
    if zoom != 256:
        emitter.emit(f"    lv_image_set_scale({var}, {max(1, zoom)});")

    src_w = int(resolved.get("width", 0))
    src_h = int(resolved.get("height", 0))
    pivot_x = _pivot_value(props.get("pivot_x") or {}, src_w)
    pivot_y = _pivot_value(props.get("pivot_y") or {}, src_h)
    if pivot_x != 0 or pivot_y != 0 or (props.get("pivot_x") or {}).get("percent") or (
        props.get("pivot_y") or {}
    ).get("percent"):
        emitter.emit(f"    lv_image_set_pivot({var}, {pivot_x}, {pivot_y});")

    emitter.image_refresh.append((var, node))


_KEYBOARD_MODES = {
    "text": "LV_KEYBOARD_MODE_TEXT_LOWER",
    "upper": "LV_KEYBOARD_MODE_TEXT_UPPER",
    "number": "LV_KEYBOARD_MODE_NUMBER",
    "special": "LV_KEYBOARD_MODE_SPECIAL",
}

_KEYBOARD_LAYOUT_MODES = ("text", "upper", "number", "special")

_KEYBOARD_ROLE_LABELS = {
    "backspace": "LV_SYMBOL_BACKSPACE",
    "left": "LV_SYMBOL_LEFT",
    "right": "LV_SYMBOL_RIGHT",
    "space": '" "',
    "ok": "LV_SYMBOL_OK",
    "cancel": "LV_SYMBOL_KEYBOARD",
}


def _keyboard_key_dict(key: Any) -> dict[str, Any]:
    return key if isinstance(key, dict) else {"text": str(key)}


def _keyboard_key_label(key: dict[str, Any]) -> str:
    text = key.get("text") or ""
    if text:
        return c_string(text)
    return _KEYBOARD_ROLE_LABELS.get(key.get("role") or "", '""')


def _keyboard_key_ctrl(
    key: dict[str, Any], allowed_modes: list[str], popovers: bool
) -> str:
    width = max(1, min(15, int(key.get("width", 1) or 1)))
    role = key.get("role") or ""
    bits = [str(width)]
    if not role and popovers:
        bits.append("LV_BUTTONMATRIX_CTRL_POPOVER")
    if role and role != "space":
        bits.append("LV_BUTTONMATRIX_CTRL_CHECKED")
    if role == "mode" and allowed_modes and (key.get("mode") or "") not in allowed_modes:
        bits.append("LV_BUTTONMATRIX_CTRL_DISABLED")
    return "(lv_buttonmatrix_ctrl_t)(" + " | ".join(bits) + ")"


def _keyboard_style_table(styles: dict[str, Any]) -> list[str]:
    lines = []
    for name, style in styles.items():
        if not isinstance(style, dict):
            continue
        bg = parse_color(style.get("bg_color"))
        text = parse_color(style.get("text_color"))
        pressed_bg = parse_color(style.get("pressed_bg_color"))
        pressed_text = parse_color(style.get("pressed_text_color"))
        radius = int(style.get("radius", 0) or 0)
        lines.append(
            f'    {{{c_string(name)}, '
            f'{"true" if bg is not None else "false"}, 0x{(bg or 0):06X}u, '
            f'{"true" if text is not None else "false"}, 0x{(text or 0):06X}u, '
            f'{"true" if pressed_bg is not None else "false"}, 0x{(pressed_bg or 0):06X}u, '
            f'{"true" if pressed_text is not None else "false"}, 0x{(pressed_text or 0):06X}u, '
            f"{radius}}},"
        )
    return lines


def _emit_keyboard_spec(emitter, var: str, node: dict[str, Any], path: str) -> tuple[str, bool]:
    props = node.get("props") or {}
    layouts = props.get("layouts") or {}
    allowed_modes = [str(mode) for mode in (props.get("allowed_modes") or [])]
    base = emitter.unique(f"{var}_kb")
    popovers = bool(props.get("popovers"))

    mode_entries: list[str] = []
    for mode in _KEYBOARD_LAYOUT_MODES:
        layout = layouts.get(mode)
        if not layout:
            continue
        rows = layout.get("rows") if isinstance(layout, dict) else layout
        rows = rows or []
        keys = [_keyboard_key_dict(key) for row in rows for key in row]
        if not keys:
            continue

        map_entries = []
        for row_index, row in enumerate(rows):
            map_entries.extend(_keyboard_key_label(_keyboard_key_dict(key)) for key in row)
            if row_index + 1 < len(rows):
                map_entries.append('"\\n"')
        map_entries.append('""')

        map_name = f"{base}_{mode}_map"
        ctrl_name = f"{base}_{mode}_ctrl"
        keys_name = f"{base}_{mode}_keys"
        emitter.file_scope.append(
            f"static const char *const {map_name}[] = {{{', '.join(map_entries)}}};"
        )
        emitter.file_scope.append(
            f"static const lv_buttonmatrix_ctrl_t {ctrl_name}[] = {{"
            + ", ".join(_keyboard_key_ctrl(key, allowed_modes, popovers) for key in keys)
            + "};"
        )
        emitter.file_scope.append(f"static const jsonui_keyboard_key_t {keys_name}[] = {{")
        for key in keys:
            resolved = key.get("resolved_image") or {}
            emitter.file_scope.append(
                f'    {{{c_string(key.get("text") or "")}, {c_string(key.get("role") or "")}, '
                f'{c_string(key.get("mode") or "")}, {c_string(key.get("style_class") or "")}, '
                f'{c_string(resolved.get("image_id") or "")}, '
                f'{int(resolved.get("width", 0) or 0)}, {int(resolved.get("height", 0) or 0)}}},'
            )
        emitter.file_scope.append("};")
        emitter.file_scope.append("")
        mode_entries.append(
            f"    {{{_KEYBOARD_MODES[mode]}, {map_name}, {ctrl_name}, {keys_name}, {len(keys)}}},"
        )

    if not mode_entries:
        return base, False

    allowed_name = "NULL"
    if allowed_modes:
        allowed_name = f"{base}_allowed"
        emitter.file_scope.append(
            f"static const char *const {allowed_name}[] = {{"
            + ", ".join(c_string(mode) for mode in allowed_modes)
            + "};"
        )

    styles = props.get("resolved_key_styles") or props.get("key_styles") or {}
    style_lines = _keyboard_style_table(styles) if isinstance(styles, dict) else []
    styles_name = "NULL"
    if style_lines:
        styles_name = f"{base}_styles"
        emitter.file_scope.append(f"static const jsonui_keyboard_style_t {styles_name}[] = {{")
        emitter.file_scope.extend(style_lines)
        emitter.file_scope.append("};")

    modes_name = f"{base}_modes"
    emitter.file_scope.append(f"static const jsonui_keyboard_mode_map_t {modes_name}[] = {{")
    emitter.file_scope.extend(mode_entries)
    emitter.file_scope.append("};")

    icon_size = props.get("icon_size") or {}
    icon = int(icon_size.get("value", 0) or 0) if icon_size.get("mode") == "Fixed" else 0
    if icon < 0:
        icon = 0

    spec_name = base
    emitter.file_scope.append(f"static const jsonui_keyboard_spec_t {spec_name} = {{")
    emitter.file_scope.append(f"    .icon_size = {icon},")
    emitter.file_scope.append(f"    .popovers = {'true' if popovers else 'false'},")
    emitter.file_scope.append(f"    .allowed_modes = {allowed_name},")
    emitter.file_scope.append(f"    .allowed_mode_count = {len(allowed_modes)},")
    emitter.file_scope.append(f"    .modes = {modes_name},")
    emitter.file_scope.append(f"    .mode_count = {len(mode_entries)},")
    emitter.file_scope.append(f"    .styles = {styles_name},")
    emitter.file_scope.append(f"    .style_count = {len(style_lines)},")
    emitter.file_scope.append("};")
    emitter.file_scope.append("")
    return spec_name, True


def _emit_keyboard_props(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    props = node.get("props") or {}
    mode = props.get("mode") or "text"
    mode_lv = _KEYBOARD_MODES.get(mode)
    if mode_lv is None:
        fail("E012", f"unsupported keyboard mode: {mode!r}", path)
    emitter.emit(f"    lv_keyboard_set_mode({var}, {mode_lv});")
    emitter.emit(
        f"    lv_keyboard_set_popovers({var}, {'true' if props.get('popovers') else 'false'});"
    )
    if props.get("layouts"):
        spec_name, applied = _emit_keyboard_spec(emitter, var, node, path)
        if applied:
            emitter.emit(f"    jsonui_keyboard_apply({var}, &{spec_name});")
            emitter.custom_keyboards.add(var)
    if props.get("target_text_input"):
        emitter.keyboard_refresh.append((var, node))


def _emit_frame_view_props(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    props = node.get("props") or {}
    if not bool(props.get("auto_register_output", True)):
        fail("E011", "frameView autoRegisterOutput=false is not supported by AOT v1", path)
    output_name = props.get("output_name") or path
    color_format = props.get("color_format") or "RGB565"
    formats = emitter.enums["frameColorFormat"]
    if color_format not in formats:
        fail("E040", f"unsupported frameView colorFormat: {color_format!r}", path)
    emitter.frame_refresh.append((var, path, output_name, formats[color_format]))


def _emit_i18n_text(emitter, var: str, target: str, text: str, setter: str) -> None:
    if text and text in getattr(emitter, "i18n_keys", set()):
        emitter.emit(f"    jsonui_i18n_bind({var}, {target}, {c_string(text)});")
    else:
        emitter.emit(f"    {setter}({var}, {c_string(text)});")


def _emit_typed_props(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    kind = node.get("type")
    props = node.get("props") or {}
    view_rule = emitter.rules["views"].get(kind) or {}
    ir_props = view_rule.get("irProps") or {}
    for key, value in props.items():
        if value is not None and key not in ir_props:
            fail("E040", f"unsupported {kind} prop: {key!r}", path)

    # The LVGL 9.5 widgets have no native step, but the AOT path registers a
    # snap-on-value-changed callback (jsonui_range_snap_register) whenever
    # rangeProps.step != 1, mirroring the runtime backend. step itself must
    # stay a positive integer; the document validator enforces the same rule.
    try:
        step = int(props.get("step", 1))
    except (TypeError, ValueError):
        step = None
    if kind in ("Slider", "ProgressBar", "Arc") and (step is None or step < 1):
        fail(
            "E055",
            f"rangeProps.step must be a positive integer, got {props.get('step')!r}",
            path,
        )

    if kind == "Label":
        _emit_i18n_text(
            emitter, var, "JSONUI_I18N_LABEL", props.get("text", ""), "lv_label_set_text"
        )
    elif kind == "Checkbox":
        _emit_i18n_text(
            emitter, var, "JSONUI_I18N_CHECKBOX", props.get("text", ""), "lv_checkbox_set_text"
        )
        _emit_checked(emitter, var, bool(props.get("checked", False)))
    elif kind == "Switch":
        _emit_checked(emitter, var, bool(props.get("checked", False)))
    elif kind == "Image":
        _emit_image_props(emitter, var, node)
    elif kind == "FrameView":
        _emit_frame_view_props(emitter, var, node)
    elif kind == "TextInput":
        text = props.get("text", "")
        _emit_i18n_text(emitter, var, "JSONUI_I18N_TEXTAREA", text, "lv_textarea_set_text")
        emitter.emit(f"    lv_textarea_set_cursor_pos({var}, LV_TEXTAREA_CURSOR_LAST);")
        placeholder = props.get("placeholder", "")
        if placeholder and placeholder in getattr(emitter, "i18n_keys", set()):
            emitter.emit(
                f"    jsonui_i18n_bind({var}, JSONUI_I18N_PLACEHOLDER, {c_string(placeholder)});"
            )
        else:
            emitter.emit(
                f"    lv_textarea_set_placeholder_text({var}, {c_string(placeholder)});"
            )
        emitter.emit(
            f"    lv_textarea_set_password_mode({var}, {'true' if props.get('password') else 'false'});"
        )
        emitter.emit(
            f"    lv_textarea_set_one_line({var}, {'false' if props.get('multiline') else 'true'});"
        )
        max_length = int(props.get("max_length", 0))
        if max_length > 0:
            emitter.emit(f"    lv_textarea_set_max_length({var}, {max_length});")
        emitter.textinput_refresh.append((var, node))
    elif kind == "Slider":
        min_ = int(props.get("min", 0))
        max_ = int(props.get("max", 100))
        emitter.emit(
            f"    lv_slider_set_range({var}, {min_}, {max_});"
        )
        emitter.emit(
            f"    lv_slider_set_value({var}, {int(props.get('value', 0))}, LV_ANIM_OFF);"
        )
        if int(props.get("step", 1)) != 1:
            emitter.emit(f"    jsonui_range_snap_register({var}, {min_}, {max_}, {int(props.get('step'))});")
    elif kind == "ProgressBar":
        min_ = int(props.get("min", 0))
        max_ = int(props.get("max", 100))
        emitter.emit(
            f"    lv_bar_set_range({var}, {min_}, {max_});"
        )
        emitter.emit(
            f"    lv_bar_set_value({var}, {int(props.get('value', 0))}, LV_ANIM_OFF);"
        )
        if int(props.get("step", 1)) != 1:
            emitter.emit(f"    jsonui_range_snap_register({var}, {min_}, {max_}, {int(props.get('step'))});")
    elif kind == "Arc":
        min_ = int(props.get("min", 0))
        max_ = int(props.get("max", 100))
        emitter.emit(
            f"    lv_arc_set_range({var}, {min_}, {max_});"
        )
        emitter.emit(f"    lv_arc_set_value({var}, {int(props.get('value', 0))});")
        if int(props.get("step", 1)) != 1:
            emitter.emit(f"    jsonui_range_snap_register({var}, {min_}, {max_}, {int(props.get('step'))});")
    elif kind == "Dropdown":
        options = props.get("options") or []
        joined = "\n".join(str(option) for option in options)
        emitter.emit(f"    lv_dropdown_set_options({var}, {c_string(joined)});")
        emitter.emit(
            f"    lv_dropdown_set_selected({var}, {max(0, int(props.get('selected_index', 0)))});"
        )
    elif kind == "Table":
        rows = int(props.get("rows", 0))
        columns = int(props.get("columns", 0))
        if rows > 0:
            emitter.emit(f"    lv_table_set_row_count({var}, {rows});")
        if columns > 0:
            emitter.emit(f"    lv_table_set_column_count({var}, {columns});")
        for cell in props.get("cells") or []:
            emitter.emit(
                f"    lv_table_set_cell_value({var}, {int(cell.get('row', 0))}, "
                f"{int(cell.get('column', 0))}, {c_string(cell.get('text', ''))});"
            )
    elif kind == "Line":
        points = props.get("points") or []
        if points:
            array = emitter.unique(f"{var}_points")
            emitter.emit(
                f"    {{ lv_point_precise_t *{array} = (lv_point_precise_t *)lv_malloc("
                f"sizeof(lv_point_precise_t) * {len(points)}); if ({array} != NULL) {{"
            )
            emitter.emit(f"        jsonui_registry_add_alloc(reg, {array});")
            for index, point in enumerate(points):
                emitter.emit(
                    f"        {array}[{index}] = (lv_point_precise_t){{ "
                    f"{int(point.get('x', 0))}, {int(point.get('y', 0))} }};"
                )
            emitter.emit(f"        lv_line_set_points({var}, {array}, {len(points)});")
            emitter.emit("    } }")
    elif kind == "Canvas":
        placement = node.get("placement") or {}
        width = int((placement.get("width") or {}).get("value", 0))
        height = int((placement.get("height") or {}).get("value", 0))
        if (placement.get("width") or {}).get("mode") != "Fixed" or width <= 0:
            width = 96
        if (placement.get("height") or {}).get("mode") != "Fixed" or height <= 0:
            height = 96
        # Guard against 32-bit size_t wrap in the generated lv_malloc argument.
        if width * height * 4 > 0xFFFFFFFF:
            width, height = 96, 96
        buffer = emitter.unique(f"{var}_canvas_buf")
        emitter.emit(
            f"    {{ uint8_t *{buffer} = (uint8_t *)lv_malloc({width * height * 4}); "
            f"if ({buffer} != NULL) {{"
        )
        emitter.emit(f"        jsonui_registry_add_alloc(reg, {buffer});")
        emitter.emit(
            f"        lv_canvas_set_buffer({var}, {buffer}, {width}, {height}, "
            "LV_COLOR_FORMAT_NATIVE);"
        )
        emitter.emit(
            f"        lv_canvas_fill_bg({var}, lv_color_hex(0xFFFFFF), LV_OPA_COVER);"
        )
        for command in props.get("commands") or []:
            rgb = parse_color(command.get("color"))
            if rgb is None:
                fail("E050", f"invalid canvas color {command.get('color')!r}", path)
            command_type = command.get("type")
            if command_type == "fill":
                emitter.emit(
                    f"        lv_canvas_fill_bg({var}, lv_color_hex(0x{rgb:06X}), LV_OPA_COVER);"
                )
            elif command_type == "pixel":
                emitter.emit(
                    f"        lv_canvas_set_px({var}, {int(command.get('x', 0))}, "
                    f"{int(command.get('y', 0))}, lv_color_hex(0x{rgb:06X}), LV_OPA_COVER);"
                )
            else:
                fail("E073", f"unsupported canvas command: {command_type!r}", path)
        emitter.emit("    } }")
    elif kind == "Keyboard":
        _emit_keyboard_props(emitter, var, node)
    elif kind in ("Screen", "Container", "Button", "Spinner"):
        pass
    else:
        fail("E010", f"unsupported view type: {kind!r}", path)


def _emit_layout(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    layout = node.get("layout") or {}
    _check_section_keys(emitter, "layout", layout, path)
    layout_type = layout.get("type", "None")
    layout_types = emitter.enums["layoutType"]
    flex_flows = emitter.enums["flexFlow"]
    aligns = emitter.enums["align"]
    if layout_type not in layout_types:
        fail("E070", f"unsupported layout type: {layout_type!r}", path)
    if layout_type == "None":
        emitter.emit(f"    lv_obj_set_layout({var}, 0);")
        return
    if layout_type == "Flex":
        flow = layout.get("flex_flow", "Column")
        main = layout.get("main_align", "Start")
        cross = layout.get("cross_align", "Start")
        if flow not in flex_flows or main not in aligns or cross not in aligns:
            fail("E074", "unsupported flex layout values", path)
        emitter.emit(f"    lv_obj_set_layout({var}, LV_LAYOUT_FLEX);")
        emitter.emit(f"    lv_obj_set_flex_flow({var}, jsonui_flex_flow({flex_flows[flow]}));")
        emitter.emit(
            f"    lv_obj_set_flex_align({var}, jsonui_flex_align({aligns[main]}), "
            f"jsonui_flex_align({aligns[cross]}), jsonui_flex_align({aligns[cross]}));"
        )
        emitter.emit(
            f"    lv_obj_set_style_pad_gap({var}, {int(layout.get('gap', 0))}, LV_PART_MAIN);"
        )
        return
    if layout_type == "Grid":
        main = layout.get("main_align", "Start")
        cross = layout.get("cross_align", "Start")
        if main not in aligns or cross not in aligns:
            fail("E074", "unsupported grid layout values", path)
        columns = layout.get("grid_template_columns") or []
        rows = layout.get("grid_template_rows") or []
        cols_name = emitter.unique(f"{var}_cols")
        rows_name = emitter.unique(f"{var}_rows")
        cols = ", ".join(_grid_track(item, path) for item in columns)
        row_exprs = ", ".join(_grid_track(item, path) for item in rows)
        emitter.file_scope.append(
            f"static int32_t {cols_name}[] = {{ {cols}{',' if cols else ''} LV_GRID_TEMPLATE_LAST }};"
        )
        emitter.file_scope.append(
            f"static int32_t {rows_name}[] = {{ {row_exprs}{',' if row_exprs else ''} LV_GRID_TEMPLATE_LAST }};"
        )
        emitter.file_scope.append("")
        emitter.emit(f"    lv_obj_set_layout({var}, LV_LAYOUT_GRID);")
        emitter.emit(f"    lv_obj_set_grid_dsc_array({var}, {cols_name}, {rows_name});")
        emitter.emit(
            f"    lv_obj_set_grid_align({var}, jsonui_grid_align({aligns[main]}), "
            f"jsonui_grid_align({aligns[cross]}));"
        )
        emitter.emit(
            f"    lv_obj_set_style_pad_gap({var}, {int(layout.get('gap', 0))}, LV_PART_MAIN);"
        )
        return
    fail("E070", f"unsupported layout type: {layout_type!r}", path)


def _relative_path(emitter, relative: str) -> str:
    if not relative:
        return ""
    if relative.startswith("/"):
        return relative
    screen = getattr(emitter, "current_screen_id", "")
    return "/" + screen + "/" + relative.replace(".", "/")


def emit_position_only(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    placement = node.get("placement") or {}
    _check_section_keys(emitter, "placement", placement, path)
    placement_modes = emitter.enums["placementMode"]
    placement_aligns = emitter.enums["placementAlign"]
    offset_modes = emitter.enums["offsetMode"]
    mode = placement.get("mode", "Absolute")
    align = placement.get("align", "TopLeft")
    if mode not in placement_modes or align not in placement_aligns:
        fail("E076", "unsupported placement mode/align", path)
    x = placement.get("x") or {"mode": "Fixed", "value": 0}
    y = placement.get("y") or {"mode": "Fixed", "value": 0}
    x_mode = x.get("mode", "Fixed")
    y_mode = y.get("mode", "Fixed")
    if x_mode not in offset_modes or y_mode not in offset_modes:
        fail("E077", "unsupported placement offset mode", path)
    relative = _relative_path(emitter, placement.get("relative_to") or "")
    emitter.emit(
        f"    jsonui_apply_position(reg, {var}, {placement_modes[mode]}, {placement_aligns[align]}, "
        f"{offset_modes[x_mode]}, {int(x.get('value', 0))}, {offset_modes[y_mode]}, "
        f"{int(y.get('value', 0))}, {c_string(relative)});"
    )


def emit_image_sizing_only(emitter, var: str, node: dict[str, Any]) -> None:
    placement = node.get("placement") or {}
    size_modes = emitter.enums["sizeMode"]
    resolved = node.get("resolved_image") or {}
    src_w = int(resolved.get("width", 0))
    src_h = int(resolved.get("height", 0))
    if src_w <= 0 or src_h <= 0:
        return
    width = placement.get("width") or {"mode": "Wrap", "value": 0}
    height = placement.get("height") or {"mode": "Wrap", "value": 0}
    aspect = placement.get("aspect_ratio")
    has_aspect = "true" if aspect is not None else "false"
    aspect_value = float(aspect) if aspect is not None else 0.0
    emitter.emit(
        f"    jsonui_image_sizing({var}, {src_w}, {src_h}, "
        f"{size_modes.get(width.get('mode', 'Wrap'), 2)}, {int(width.get('value', 0))}, "
        f"{size_modes.get(height.get('mode', 'Wrap'), 2)}, {int(height.get('value', 0))}, "
        f"{has_aspect}, {aspect_value}f);"
    )


def emit_transform_only(emitter, var: str, node: dict[str, Any]) -> None:
    _emit_transform(emitter, var, node, record=False)


def _emit_placement(emitter, var: str, node: dict[str, Any]) -> None:
    path = node.get("path", "")
    placement = node.get("placement") or {}
    _check_section_keys(emitter, "placement", placement, path)
    size_modes = emitter.enums["sizeMode"]
    aligns = emitter.enums["align"]
    width = placement.get("width") or {"mode": "Wrap", "value": 0}
    height = placement.get("height") or {"mode": "Wrap", "value": 0}
    width_mode = width.get("mode", "Wrap")
    height_mode = height.get("mode", "Wrap")
    if width_mode not in size_modes or height_mode not in size_modes:
        fail("E075", "unsupported size mode", path)
    emitter.emit(
        f"    lv_obj_set_width({var}, jsonui_size({size_modes[width_mode]}, {int(width.get('value', 0))}));"
    )
    emitter.emit(
        f"    lv_obj_set_height({var}, jsonui_size({size_modes[height_mode]}, {int(height.get('value', 0))}));"
    )

    aspect = placement.get("aspect_ratio")
    if aspect is not None:
        emitter.emit(
            f"    jsonui_apply_aspect_ratio({var}, {size_modes[width_mode]}, "
            f"{int(width.get('value', 0))}, {size_modes[height_mode]}, "
            f"{int(height.get('value', 0))}, {float(aspect)}f);"
        )

    emit_position_only(emitter, var, node)

    grid_column = int(placement.get("grid_column", 0))
    grid_row = int(placement.get("grid_row", 0))
    column_span = int(placement.get("grid_column_span", 1))
    row_span = int(placement.get("grid_row_span", 1))
    align_self = placement.get("align_self", "Start")
    if (
        grid_column != 0
        or grid_row != 0
        or column_span != 1
        or row_span != 1
        or align_self != "Start"
    ):
        if align_self not in aligns:
            fail("E078", f"unsupported alignSelf: {align_self!r}", path)
        emitter.emit(
            f"    lv_obj_set_grid_cell({var}, jsonui_grid_align({aligns[align_self]}), "
            f"{grid_column}, {column_span}, jsonui_grid_align({aligns[align_self]}), "
            f"{grid_row}, {row_span});"
        )

    flex_grow = int(placement.get("flex_grow", 0))
    if flex_grow > 0:
        emitter.emit(f"    lv_obj_set_flex_grow({var}, {min(255, flex_grow)});")

    emitter.placement_refresh.append((var, node))


def _emit_transform(emitter, var: str, node: dict[str, Any], record: bool = True) -> None:
    common = node.get("common") or {}
    angle = int(common.get("angle", 0))
    zoom = int(common.get("zoom", 256))
    pivot_x = common.get("pivot_x") or {"percent": False, "value": 0}
    pivot_y = common.get("pivot_y") or {"percent": False, "value": 0}
    if (
        angle == 0
        and zoom == 256
        and not pivot_x.get("percent")
        and not pivot_y.get("percent")
        and int(pivot_x.get("value", 0)) == 0
        and int(pivot_y.get("value", 0)) == 0
    ):
        return
    emitter.emit(
        f"    jsonui_apply_transform({var}, {angle}, {zoom}, "
        f"{'true' if pivot_x.get('percent') else 'false'}, {int(pivot_x.get('value', 0))}, "
        f"{'true' if pivot_y.get('percent') else 'false'}, {int(pivot_y.get('value', 0))});"
    )
    if record:
        emitter.transform_refresh.append((var, node))


def render_bar_drag_event_cb(signature: str) -> list[str]:
    """Render the draggable ProgressBar LVGL event callback body."""
    return [
        signature,
        "{",
        "    lv_obj_t *bar = lv_event_get_target_obj(e);",
        "    lv_indev_t *indev = lv_indev_active();",
        "    if (!bar || !indev) {",
        "        return;",
        "    }",
        "    lv_point_t pt;",
        "    lv_indev_get_point(indev, &pt);",
        "    lv_area_t coords;",
        "    lv_obj_get_coords(bar, &coords);",
        "    int32_t w = lv_area_get_width(&coords);",
        "    int32_t h = lv_area_get_height(&coords);",
        "    lv_bar_orientation_t orientation = lv_bar_get_orientation(bar);",
        "    bool horizontal = orientation == LV_BAR_ORIENTATION_HORIZONTAL ||",
        "                      (orientation == LV_BAR_ORIENTATION_AUTO && w >= h);",
        "    int32_t axis_len = horizontal ? w : h;",
        "    if (axis_len <= 1) {",
        "        return;",
        "    }",
        "    int32_t rel;",
        "    if (horizontal) {",
        "        bool rtl = lv_obj_get_style_base_dir(bar, LV_PART_MAIN) == LV_BASE_DIR_RTL;",
        "        rel = rtl ? coords.x2 - pt.x : pt.x - coords.x1;",
        "    } else {",
        "        rel = coords.y2 - pt.y;",
        "    }",
        "    int32_t max_rel = axis_len - 1;",
        "    if (rel < 0) rel = 0;",
        "    if (rel > max_rel) rel = max_rel;",
        "    int32_t mn = lv_bar_get_min_value(bar);",
        "    int32_t mx = lv_bar_get_max_value(bar);",
        "    if (mx <= mn) {",
        "        return;",
        "    }",
        "    int32_t val = mn + (int32_t)(((int64_t)rel * (mx - mn) + max_rel / 2) / max_rel);",
        "    if (val != lv_bar_get_value(bar)) {",
        "        lv_bar_set_value(bar, val, LV_ANIM_OFF);",
        "        lv_obj_send_event(bar, LV_EVENT_VALUE_CHANGED, NULL);",
        "    }",
        "}",
        "",
    ]


def emit_node(
    emitter, node: dict[str, Any], parent_var: str, is_root: bool = False,
    emit_children: bool = True, inside_button: bool = False,
) -> str:
    path = node.get("path", "")
    kind = node.get("type", "")
    var = emitter.node_var(path)

    create = create_function(emitter.rules, kind)
    if not create:
        fail("E010", f"unsupported view type: {kind!r}", path)

    object_start = emitter.unique(f"{var}_object_start")
    emitter.emit(f"    uint64_t {object_start};")
    emitter.emit(f"    jsonui_profile_begin_object(&{object_start});")
    emitter.emit(f"    lv_obj_t *{var} = {create}({parent_var});")
    emitter.emit(f"    jsonui_profile_end_object(&{object_start});")
    emitter.emit(f"    jsonui_registry_add(reg, {c_string(path)}, {var});")
    if is_root:
        emitter.emit(
            f"    lv_obj_add_event_cb({var}, {emitter.page_delete_cb}, LV_EVENT_DELETE, reg);"
        )

    _emit_common_props(emitter, var, node)
    _emit_typed_props(emitter, var, node)
    _emit_layout(emitter, var, node)
    _emit_placement(emitter, var, node)
    if kind.lower() == "switch":
        emitter.emit(f"    lv_obj_set_style_radius({var}, LV_RADIUS_CIRCLE, LV_PART_MAIN);")
        emitter.emit(f"    lv_obj_set_style_radius({var}, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);")
        emitter.emit(f"    lv_obj_set_style_bg_opa({var}, LV_OPA_TRANSP, LV_PART_INDICATOR);")
        emitter.emit(
            f"    lv_obj_set_style_bg_color({var}, lv_color_hex(0x2563EB), "
            f"(lv_style_selector_t)LV_PART_INDICATOR | (lv_style_selector_t)LV_STATE_CHECKED);"
        )
        emitter.emit(
            f"    lv_obj_set_style_bg_opa({var}, LV_OPA_COVER, "
            f"(lv_style_selector_t)LV_PART_INDICATOR | (lv_style_selector_t)LV_STATE_CHECKED);"
        )
        emitter.emit(f"    lv_obj_set_style_radius({var}, LV_RADIUS_CIRCLE, LV_PART_KNOB);")
        emitter.emit(f"    lv_obj_set_style_bg_color({var}, lv_color_hex(0xFFFFFF), LV_PART_KNOB);")
        emitter.emit(f"    lv_obj_set_style_bg_opa({var}, LV_OPA_COVER, LV_PART_KNOB);")
        emitter.emit(f"    lv_obj_set_style_pad_all({var}, -3, LV_PART_KNOB);")
    emit_base_style(emitter, var, node)
    is_draggable_bar = kind.lower() in ("bar", "progressbar") and (
        node.get("draggable") is True or (node.get("props") or {}).get("draggable") is True
    )
    if is_draggable_bar:
        setattr(emitter, "_uses_bar_drag", True)
        bar_drag_cb = (
            f"jsonui_{emitter.doc_name}_bar_drag_event_cb"
            if getattr(emitter, "split_pages", False)
            else "jsonui_bar_drag_event_cb"
        )
        if not getattr(emitter, "split_pages", False) and not getattr(emitter, "_bar_drag_helper_emitted", False):
            setattr(emitter, "_bar_drag_helper_emitted", True)
            emitter.file_scope.extend(
                render_bar_drag_event_cb("static void jsonui_bar_drag_event_cb(lv_event_t *e)")
            )
        emitter.emit(f"    lv_obj_add_flag({var}, LV_OBJ_FLAG_CLICKABLE);")
        emitter.emit(f"    lv_obj_remove_flag({var}, LV_OBJ_FLAG_SCROLLABLE);")
        emitter.emit(f"    lv_obj_add_event_cb({var}, {bar_drag_cb}, LV_EVENT_PRESSING, NULL);")
        emitter.emit(f"    lv_obj_add_event_cb({var}, {bar_drag_cb}, LV_EVENT_CLICKED, NULL);")
    _emit_transform(emitter, var, node)

    anim_specs = emit_animations(emitter, var, node)
    emit_events(emitter, var, node, anim_specs)
    emit_binding_calls(emitter, var, node)

    _BUILTIN_INTERACTIVE_KINDS = {
        "button", "btn",
        "slider", "switch", "checkbox",
        "textinput", "textarea",
        "dropdown", "arc", "table", "keyboard",
        "roller", "spinbox", "buttonmatrix", "calendar", "list", "menu", "tabview",
    }
    kind_lower = kind.lower()
    is_button = kind_lower in ("button", "btn")
    if (
        kind_lower not in _BUILTIN_INTERACTIVE_KINDS
        and not is_draggable_bar
        and inside_button
        and not (node.get("events") or [])
    ):
        emitter.emit(
            f"    lv_obj_remove_flag({var}, (lv_obj_flag_t)(LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE));"
        )

    child_inside_button = inside_button or is_button
    for child in node.get("children") or []:
        if emit_children:
            emit_node(emitter, child, var, False, inside_button=child_inside_button)
    return var
