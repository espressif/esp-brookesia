# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Shared design-canvas -> target-display resolution adaptation.

GUI designers store projects on a fixed canvas (e.g. 800x480 Smart Clock in
GUI Guider, 240x320 Smart Gadget in SquareLine). Boards expose a different
native LCD resolution (1024x600 P4, 800x480 S31, ...). This module owns the
policy (when to scale vs keep the canvas centred) and the two tool-specific
project scalers so backends do not duplicate the logic:

- ``plan_resolution()`` decides: exact match, scale to fill, or keep native
  canvas (centred by the LVGL screen fit helper at runtime);
- ``scale_guider_project_data()`` rewrites a GUI Guider ``.guiguider`` JSON;
- ``scale_squareline_project_data()`` rewrites a SquareLine ``.spj`` JSON and
  ``scale_squareline_assets()`` resizes its PNG assets.

Policies:
- ``auto``: scale when the aspect ratios differ by <= 5% (800x480 -> 1024x600
  is 2.4%, so Smart Clock scales natively), otherwise keep the native canvas
  centred (240x320 -> 1024x600 would be badly distorted, so Smart Gadget
  stays centred).
- ``fill``: always scale (non-uniform if required), unless sizes match.
- ``center``: never scale; rely on the fit helper to centre the canvas.
- ``error``: fail when the project canvas does not match the display.
"""

import json
import math
from dataclasses import dataclass
from pathlib import Path

from brookesia_gui_import import font_conv
from brookesia_gui_import.audit import read_text

DEFAULT_MAX_ASPECT_DELTA = 0.05
RESOLUTION_POLICIES = ("auto", "fill", "center", "error")


@dataclass(frozen=True)
class ResolutionPlan:
    src_width: int
    src_height: int
    target_width: int
    target_height: int
    action: str          # "none" | "scale" | "keep"
    scale_x: float
    scale_y: float
    note: str = ""


def scaled(value, factor):
    """Scale a JSON number to a rounded pixel/size value (never 0 if non-0)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    result = value * factor
    rounded = math.floor(result + 0.5) if result >= 0 else math.ceil(result - 0.5)
    if rounded == 0 and value != 0:
        rounded = 1 if value > 0 else -1
    return rounded


def plan_resolution(src_width, src_height, target_width, target_height,
                    policy="auto", max_aspect_delta=DEFAULT_MAX_ASPECT_DELTA):
    """Return a ResolutionPlan for one project on one target display."""
    src_width, src_height = int(src_width), int(src_height)
    target_width, target_height = int(target_width), int(target_height)
    if src_width <= 0 or src_height <= 0:
        raise SystemExit("error: designer project has no valid canvas size")
    if target_width <= 0 or target_height <= 0:
        raise SystemExit("error: target display resolution must be positive")
    if policy not in RESOLUTION_POLICIES:
        raise SystemExit(
            f"error: unknown --resolution-policy {policy!r}; "
            f"choose from {', '.join(RESOLUTION_POLICIES)}")
    sx = target_width / src_width
    sy = target_height / src_height
    if (src_width, src_height) == (target_width, target_height):
        return ResolutionPlan(src_width, src_height, target_width, target_height,
                              "none", 1.0, 1.0)
    if policy == "error":
        raise SystemExit(
            f"error: designer canvas {src_width}x{src_height} does not match "
            f"target display {target_width}x{target_height} "
            f"(--resolution-policy error)")
    if policy == "center":
        return ResolutionPlan(
            src_width, src_height, target_width, target_height, "keep", 1.0, 1.0,
            f"keeping {src_width}x{src_height} canvas centred on "
            f"{target_width}x{target_height} display")
    if policy == "auto":
        delta = abs(sx - sy) / max(sx, sy)
        if delta > max_aspect_delta:
            if src_width > target_width or src_height > target_height:
                # Never leave a canvas larger than the panel clipped: scale
                # it down to the target display even if the aspect differs.
                return ResolutionPlan(
                    src_width, src_height, target_width, target_height,
                    "scale", sx, sy,
                    f"canvas larger than display ({src_width}x{src_height} -> "
                    f"{target_width}x{target_height}): scaling to fit target")
            return ResolutionPlan(
                src_width, src_height, target_width, target_height, "keep", 1.0, 1.0,
                f"aspect mismatch ({src_width}x{src_height} -> "
                f"{target_width}x{target_height}, {delta * 100:.1f}%): keeping "
                "native canvas centred instead of stretching")
    return ResolutionPlan(
        src_width, src_height, target_width, target_height, "scale", sx, sy,
        f"scaling project {src_width}x{src_height} -> "
        f"{target_width}x{target_height} for the target display")


# ---------------------------------------------------------------------------
# GUI Guider (.guiguider JSON)
# ---------------------------------------------------------------------------

_GUIDER_STYLE_SCALE_X = {"pad_left", "pad_right", "translate_x", "shadow_offset_x",
                         "transform_pivot_x"}
_GUIDER_STYLE_SCALE_Y = {"pad_top", "pad_bottom", "translate_y", "shadow_offset_y",
                         "transform_pivot_y"}
_GUIDER_STYLE_SCALE_UNIFORM = {
    "text_size", "radius", "border_width", "outline_width", "line_width",
    "shadow_width", "text_line_space", "text_letter_space", "arc_width",
    "pad_row", "pad_column", "gap",
}


def _guider_scale_style_part(part, sx, sy, font_scale):
    for key in list(part):
        if key in _GUIDER_STYLE_SCALE_X:
            part[key] = scaled(part[key], sx)
        elif key in _GUIDER_STYLE_SCALE_Y:
            part[key] = scaled(part[key], sy)
        elif key in _GUIDER_STYLE_SCALE_UNIFORM:
            factor = font_scale if key == "text_size" else min(sx, sy)
            part[key] = scaled(part[key], factor)


def _guider_scale_widget(node, sx, sy, font_scale):
    if not isinstance(node, dict):
        return
    for key, factor in (("x", sx), ("y", sy), ("width", sx), ("height", sy)):
        unit = node.get(f"{key}_unit", "px")
        if key in node and unit in ("px", "", None):
            node[key] = scaled(node[key], factor)
    for key, factor in (("pivot_x", sx), ("pivot_y", sy)):
        if key in node:
            node[key] = scaled(node[key], factor)
    if isinstance(node.get("points"), list):
        for point in node["points"]:
            if isinstance(point, dict):
                for axis, factor in (("x", sx), ("y", sy)):
                    if axis in point:
                        point[axis] = scaled(point[axis], factor)
    style = node.get("style")
    if isinstance(style, dict):
        for part in style.values():
            if isinstance(part, dict):
                _guider_scale_style_part(part, sx, sy, font_scale)
    for child in node.get("children") or []:
        _guider_scale_widget(child, sx, sy, font_scale)


def _use_rgb565a8(node):
    """Rewrite ARGB8888 image configs to RGB565A8 to limit flash growth."""
    changed = 0
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "color_format" and value == "ARGB8888":
                node[key] = "RGB565A8"
                changed += 1
            else:
                changed += _use_rgb565a8(value)
    elif isinstance(node, list):
        for item in node:
            changed += _use_rgb565a8(item)
    return changed


def convert_guider_image_formats(data):
    """Normalise GUI Guider ARGB8888 image configs to RGB565A8.

    A 16-bit panel (LV_COLOR_DEPTH=16) renders RGB565 internally anyway;
    RGB565A8 preserves transparency while saving one byte per pixel (25% on
    ARGB8888 images) for both scaled and unchanged resolutions. Returns the
    number of rewritten config fields.
    """
    return _use_rgb565a8(data)


def scale_guider_project_data(data, target_width, target_height, scale_x, scale_y):
    """Scale GUI Guider project JSON in place; returns (src_w, src_h)."""
    settings = data.setdefault("projectSettings", {})
    src_w = int(settings.get("width") or 0)
    src_h = int(settings.get("height") or 0)
    if src_w <= 0 or src_h <= 0:
        raise SystemExit("error: GUI Guider project has no width/height")
    font_scale = min(scale_x, scale_y)
    settings["width"] = int(target_width)
    settings["height"] = int(target_height)
    font_cfg = settings.get("fontConfig")
    if isinstance(font_cfg, dict) and "default_size" in font_cfg:
        font_cfg["default_size"] = scaled(font_cfg["default_size"], font_scale)
    ui = data.get("UI")
    if isinstance(ui, dict):
        for screen in ui.get("screen_list") or []:
            _guider_scale_widget(screen, scale_x, scale_y, font_scale)
            if screen.get("type") == "screen":
                screen["width"] = int(target_width)
                screen["height"] = int(target_height)
    convert_guider_image_formats(data)
    return src_w, src_h


# ---------------------------------------------------------------------------
# SquareLine Studio (.spj JSON)
# ---------------------------------------------------------------------------

_SQUARELINE_FONT_SIZES = (8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 44, 48)
_SQUARELINE_STYLE_UNIFORM = {
    "bg_radius", "radius", "border_width", "border width", "shadow_width",
    "outline_width", "line_width", "text_letter_space", "text_line_space",
}


def _squareline_unit(flags, shift):
    return (int(flags) >> shift) & 0xF


def _squareline_scale_xy(values, flags, sx, sy):
    if not isinstance(values, list) or len(values) < 2:
        return values
    x_unit = _squareline_unit(flags, 0)
    y_unit = _squareline_unit(flags, 4)
    out = list(values)
    if x_unit == 1:
        out[0] = scaled(out[0], sx)
    if y_unit == 1:
        out[1] = scaled(out[1], sy)
    return out


def _squareline_font_name(name, font_scale, notes):
    if not isinstance(name, str) or not name.startswith("montserrat_"):
        if name and not any(note.startswith(f"custom font {name!r}") for note in notes):
            notes.append(
                f"custom font {name!r} size not scaled automatically "
                "(regenerate it in SquareLine Studio at the target size)")
        return name
    try:
        size = int(name.split("_", 1)[1])
    except ValueError:
        return name
    wanted = scaled(size, font_scale)
    chosen = min(_SQUARELINE_FONT_SIZES, key=lambda s: (abs(s - wanted), -s))
    if chosen != wanted and wanted > _SQUARELINE_FONT_SIZES[-1]:
        notes.append(
            f"font size {wanted} clamped to builtin montserrat_{chosen}; "
            "use a custom font for larger text")
    return f"montserrat_{chosen}"


def _squareline_scale_property(prop, sx, sy, font_scale, notes):
    stype = prop.get("strtype")
    if not stype:
        return
    if stype in ("OBJECT/Position", "OBJECT/Size"):
        if "intarray" in prop:
            flags = prop.get("flags", prop.get("mode", 0x11))
            prop["intarray"] = _squareline_scale_xy(
                prop["intarray"], flags, sx, sy)
        return
    if stype == "IMAGE/Pivot":
        if isinstance(prop.get("intarray"), list) and len(prop["intarray"]) >= 2:
            vals = list(prop["intarray"])
            vals[0] = scaled(vals[0], sx)
            vals[1] = scaled(vals[1], sy)
            prop["intarray"] = vals
        return
    if stype == "_style/Padding":
        if isinstance(prop.get("intarray"), list) and len(prop["intarray"]) == 4:
            left, right, top, bottom = prop["intarray"]
            prop["intarray"] = [
                scaled(left, sx), scaled(right, sx),
                scaled(top, sy), scaled(bottom, sy),
            ]
        return
    if stype == "_style/Text_Font" and "strval" in prop:
        prop["strval"] = _squareline_font_name(prop["strval"], font_scale, notes)
        return
    name = stype.removeprefix("_style/").lower()
    if stype.startswith("_style/") and "integer" in prop:
        if name in ("pad_left", "pad_right"):
            prop["integer"] = scaled(prop["integer"], sx)
        elif name in ("pad_top", "pad_bottom"):
            prop["integer"] = scaled(prop["integer"], sy)
        elif name in _SQUARELINE_STYLE_UNIFORM:
            prop["integer"] = scaled(prop["integer"], min(sx, sy))
        return


def _squareline_scale_animation(anim, sx, sy):
    props = anim.get("properties") or []
    functions = {
        p.get("strval") for p in props
        if isinstance(p, dict) and p.get("strtype") == "PROPERTYANIMATION/PropertyFunction"
    }
    factor = None
    if functions & {"anim_callback_set_x", "anim_callback_set_width"}:
        factor = sx
    if functions & {"anim_callback_set_y", "anim_callback_set_height"}:
        factor = sy if factor is None else factor
    if factor is None:
        return
    for prop in props:
        if not isinstance(prop, dict):
            continue
        if prop.get("strtype") in ("PROPERTYANIMATION/StartValue",
                                   "PROPERTYANIMATION/EndValue"):
            if "integer" in prop:
                prop["integer"] = scaled(prop["integer"], factor)
    for frame in anim.get("KeyFrames") or []:
        if isinstance(frame, dict) and isinstance(frame.get("Value"), (int, float)):
            frame["Value"] = scaled(frame["Value"], factor)


def _squareline_walk(node, sx, sy, font_scale, notes):
    if isinstance(node, dict):
        if node.get("saved_objtypeKey") == "PROPERTYANIMATION":
            _squareline_scale_animation(node, sx, sy)
            return
        if node.get("strtype"):
            _squareline_scale_property(node, sx, sy, font_scale, notes)
        for value in node.values():
            if isinstance(value, (dict, list)):
                _squareline_walk(value, sx, sy, font_scale, notes)
    elif isinstance(node, list):
        for item in node:
            if isinstance(item, (dict, list)):
                _squareline_walk(item, sx, sy, font_scale, notes)


def squareline_project_size(data):
    info = data.get("info") or {}
    return int(info.get("width") or 0), int(info.get("height") or 0)


def scale_squareline_project_data(data, target_width, target_height,
                                  scale_x=None, scale_y=None, notes=None):
    """Scale a SquareLine Studio .spj JSON in place.

    Returns (source_width, source_height, notes). Widget pixel geometry,
    paddings/radii/borders, builtin Montserrat font sizes and coordinate
    animations are scaled; percentage/content sizes stay untouched.
    """
    src_w, src_h = squareline_project_size(data)
    if src_w <= 0 or src_h <= 0:
        raise SystemExit("error: SquareLine project has no info.width/info.height")
    if scale_x is None:
        scale_x = target_width / src_w
    if scale_y is None:
        scale_y = target_height / src_h
    font_scale = min(scale_x, scale_y)
    if notes is None:
        notes = []
    info = data.setdefault("info", {})
    info["width"] = int(target_width)
    info["height"] = int(target_height)
    _squareline_walk(data, scale_x, scale_y, font_scale, notes)
    return src_w, src_h, notes


def scale_squareline_document(path, scale_x, scale_y, notes):
    """Scale one SquareLine JSON document (.ecomp component model)."""
    path = Path(path)
    data = json.loads(read_text(path))
    _squareline_walk(data, scale_x, scale_y, min(scale_x, scale_y), notes)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def scale_squareline_project_copy(project_dir, spj_name, target_width, target_height,
                                  scale_x, scale_y):
    """Scale a copied SquareLine project (.spj + .ecomp + .sll + PNG assets).

    Returns (notes, resized_image_count).
    """
    project_dir = Path(project_dir)
    notes = []
    spj_path = project_dir / spj_name
    data = json.loads(read_text(spj_path))
    scale_squareline_project_data(
        data, target_width, target_height, scale_x, scale_y, notes=notes)
    spj_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    components_dir = project_dir / "components"
    if components_dir.is_dir():
        for component in sorted(components_dir.glob("*.ecomp")):
            scale_squareline_document(component, scale_x, scale_y, notes)
    for layout_file in sorted(project_dir.glob("*.sll")):
        try:
            layout = json.loads(read_text(layout_file))
        except json.JSONDecodeError:
            continue
        if isinstance(layout, dict) and "width" in layout and "height" in layout:
            layout["width"] = int(target_width)
            layout["height"] = int(target_height)
            layout_file.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    used_custom_fonts = _squareline_custom_fonts(data)
    fcfg_files = font_conv.find_fcfg_files(project_dir)
    for name in sorted(used_custom_fonts):
        fcfg_path = fcfg_files.get(name)
        if fcfg_path is None:
            continue
        fcfg_data = json.loads(read_text(fcfg_path))
        old_size = int(fcfg_data.get("size") or 0)
        new_size = scaled(old_size, min(scale_x, scale_y))
        if old_size <= 0 or new_size == old_size:
            continue
        font_conv.regenerate_font(fcfg_path, project_dir, new_size)
        notes[:] = [note for note in notes
                    if not note.startswith(f"custom font {name!r}")]
        notes.append(
            f"regenerated custom font {name!r}: {old_size}px -> {new_size}px")
    assets = scale_squareline_assets(project_dir, scale_x, scale_y)
    return notes, assets


def _squareline_custom_fonts(node, found=None):
    """Collect non-Montserrat custom font codenames referenced in JSON."""
    if found is None:
        found = set()
    if isinstance(node, dict):
        if (node.get("strtype") == "_style/Text_Font"
                and isinstance(node.get("strval"), str)
                and node["strval"]
                and not node["strval"].startswith("montserrat_")):
            found.add(node["strval"])
        for value in node.values():
            if isinstance(value, (dict, list)):
                _squareline_custom_fonts(value, found)
    elif isinstance(node, list):
        for item in node:
            if isinstance(item, (dict, list)):
                _squareline_custom_fonts(item, found)
    return found


def scale_squareline_assets(project_dir, scale_x, scale_y):
    """Resize PNG assets in a copied SquareLine project; returns file count."""
    try:
        from PIL import Image
    except ImportError:
        pngs = [p for p in Path(project_dir).glob("assets/**/*.png")]
        if pngs:
            raise SystemExit(
                "error: scaling SquareLine PNG assets requires Pillow "
                "(pip install Pillow), or pass --resolution-policy center "
                "to keep the native canvas")
        return 0
    assets = Path(project_dir) / "assets"
    if not assets.is_dir():
        return 0
    count = 0
    for path in sorted(assets.rglob("*")):
        if path.suffix.lower() not in (".png", ".jpg", ".jpeg"):
            continue
        with Image.open(path) as image:
            width = max(1, scaled(image.width, scale_x))
            height = max(1, scaled(image.height, scale_y))
            if (width, height) == image.size:
                continue
            resized = image.resize((width, height), Image.LANCZOS)
            resized.save(path)
            count += 1
    return count
