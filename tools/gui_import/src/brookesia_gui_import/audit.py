# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Designer-agnostic LVGL export audit and mechanical conversions.

Used by every backend: include-path normalization, indexed-image transcoding,
widget/font usage audit, and sdkconfig enable application.
"""

import re
from pathlib import Path

WIDGET_MAP = {
    "animimg": "LV_USE_ANIMIMG",
    "arc": "LV_USE_ARC",
    "arclabel": "LV_USE_ARCLABEL",
    "bar": "LV_USE_BAR",
    "button": "LV_USE_BUTTON",
    "buttonmatrix": "LV_USE_BUTTONMATRIX",
    "calendar": "LV_USE_CALENDAR",
    "canvas": "LV_USE_CANVAS",
    "chart": "LV_USE_CHART",
    "checkbox": "LV_USE_CHECKBOX",
    "dropdown": "LV_USE_DROPDOWN",
    "gif": "LV_USE_GIF",
    "image": "LV_USE_IMAGE",
    "imagebutton": "LV_USE_IMAGEBUTTON",
    "keyboard": "LV_USE_KEYBOARD",
    "label": "LV_USE_LABEL",
    "led": "LV_USE_LED",
    "line": "LV_USE_LINE",
    "list": "LV_USE_LIST",
    "menu": "LV_USE_MENU",
    "msgbox": "LV_USE_MSGBOX",
    "qrcode": "LV_USE_QRCODE",
    "barcode": "LV_USE_BARCODE",
    "roller": "LV_USE_ROLLER",
    "scale": "LV_USE_SCALE",
    "slider": "LV_USE_SLIDER",
    "span": "LV_USE_SPAN",
    "spinbox": "LV_USE_SPINBOX",
    "spinner": "LV_USE_SPINNER",
    "switch": "LV_USE_SWITCH",
    "table": "LV_USE_TABLE",
    "tabview": "LV_USE_TABVIEW",
    "textarea": "LV_USE_TEXTAREA",
    "tileview": "LV_USE_TILEVIEW",
    "win": "LV_USE_WIN",
    "theme_default": "LV_USE_THEME_DEFAULT",
    "theme_simple": "LV_USE_THEME_SIMPLE",
    "theme_mono": "LV_USE_THEME_MONO",
    "flex": "LV_USE_FLEX",
    "grid": "LV_USE_GRID",
    # LVGL Pro / generated LVGL C feature switches (not widgets, but required
    # Kconfig symbols for the generated APIs).
    "obj_name": "LV_USE_OBJ_NAME",
    "observer": "LV_USE_OBSERVER",
    "float": "LV_USE_FLOAT",
    "translation": "LV_USE_TRANSLATION",
    "tiny_ttf": "LV_USE_TINY_TTF",
}

# Widget API prefixes (LVGL 9 names plus selected legacy aliases emitted by
# older designers) used to detect which Kconfig options must be enabled.
_WIDGET_API_PREFIXES = {
    "animimg": ("animimg", "animimage"),
    "buttonmatrix": ("buttonmatrix", "btnmatrix"),
    "imagebutton": ("imagebutton", "imgbtn"),
    "span": ("span", "spangroup"),
}

_FEATURE_API_PATTERNS = {
    "obj_name": (
        r"\blv_obj_(?:set_name(?:_static)?|get_name(?:_resolved)?|"
        r"find_by_name)\s*\("),
    "observer": (
        r"\blv_(?:subject|observer)_\w+\s*\(|\blv_\w+_bind_\w+\s*\("),
    "float": r"\blv_subject_(?:init|set|get)_float\s*\(",
    "translation": (
        r"\blv_translation_\w+\s*\(|"
        r"\blv_label_set_translation_tag\s*\("),
    "tiny_ttf": r"\blv_tiny_ttf_\w+\s*\(",
}

# Built-in LVGL 9.5 fonts that can be referenced by designer exports.
BUILTIN_FONTS = (
    "montserrat_8", "montserrat_10", "montserrat_12", "montserrat_14",
    "montserrat_16", "montserrat_18", "montserrat_20", "montserrat_22",
    "montserrat_24", "montserrat_26", "montserrat_28", "montserrat_30",
    "montserrat_32", "montserrat_34", "montserrat_36", "montserrat_38",
    "montserrat_40", "montserrat_42", "montserrat_44", "montserrat_46",
    "montserrat_48", "montserrat_28_compressed",
    "dejavu_16_persian_hebrew",
    "source_han_sans_sc_14_cjk", "source_han_sans_sc_16_cjk",
    "unscii_8", "unscii_16",
)


def read_text(path):
    return Path(path).read_text(encoding="utf-8", errors="replace")


def is_within(path, parent):
    """True when *path* resolves inside (or equals) *parent*."""
    try:
        Path(path).resolve().relative_to(Path(parent).resolve())
        return True
    except ValueError:
        return False


SCREEN_CREATE_RE = re.compile(
    r"(?P<var>[A-Za-z_]\w*(?:\s*(?:->|\.)\s*[A-Za-z_]\w*)*)\s*=\s*"
    r"lv_(?:obj_create\s*\(\s*NULL\s*\)|screen_create\s*\(\s*\))\s*;")


def detect_canvas_resolution(export_dir):
    """Return a single explicit screen canvas (width, height) or None."""
    root = Path(export_dir)
    if not root.is_dir():
        return None
    sizes = set()
    for source in sorted(root.rglob("*.c")):
        text = read_text(source)
        for match in SCREEN_CREATE_RE.finditer(text):
            var = re.sub(r"\s+", "", match.group("var"))
            width = re.search(
                r"lv_obj_set_width\(\s*" + re.escape(var) + r"\s*,\s*(\d+)\s*\)",
                text)
            height = re.search(
                r"lv_obj_set_height\(\s*" + re.escape(var) + r"\s*,\s*(\d+)\s*\)",
                text)
            if width and height:
                sizes.add((int(width.group(1)), int(height.group(1))))
                continue
            size = re.search(
                r"lv_obj_set_size\(\s*" + re.escape(var)
                + r"\s*,\s*(\d+)\s*,\s*(\d+)\s*\)", text)
            if size:
                w = int(width.group(1)) if width else int(size.group(1))
                h = int(height.group(1)) if height else int(size.group(2))
                sizes.add((w, h))
    if len(sizes) == 1:
        return next(iter(sizes))
    return None


def normalize_include(text):
    """Point designer exports at the ESP-IDF ``lvgl.h`` component root."""
    text = text.replace('#include "lvgl/lvgl.h"', '#include "lvgl.h"')
    return text.replace('#include "lvgl/lvgl_private.h"',
                        '#include "lvgl_private.h"')


def convert_indexed_image(text):
    """Rewrite an I1/I8 image descriptor + data array as RGB565A8.

    SquareLine exports small icons as indexed C arrays; LVGL 9.5.0's
    bin_decoder palette path mishandles them (crash in decode_indexed_line),
    while RGB565A8 arrays decode reliably. Layout (verified against data_size):
    palette of lv_color32_t (B,G,R,A bytes) followed by packed indices.
    Returns (new_text, True) or (text, False) when not applicable/unparsable.
    """
    cf_match = re.search(r"\.header\.cf = LV_COLOR_FORMAT_(I1|I8)\b", text)
    if not cf_match:
        return text, False
    cf = cf_match.group(1)
    width_match = re.search(r"\.header\.w = (\d+)", text)
    height_match = re.search(r"\.header\.h = (\d+)", text)
    if not (width_match and height_match):
        return text, False
    w = int(width_match.group(1))
    h = int(height_match.group(1))
    array_match = re.search(r"(uint8_t\s+\w+_map\[\]\s*=\s*\{)(.*?)(\};)", text, re.S)
    if not array_match:
        return text, False
    data = bytes(int(b, 16) for b in re.findall(r"0x([0-9a-fA-F]{2})", array_match.group(2)))
    palette_count = 2 if cf == "I1" else 256
    palette_len = palette_count * 4
    row_bytes = (w + 7) // 8 if cf == "I1" else w
    if len(data) != palette_len + row_bytes * h:
        return text, False
    palette = [tuple(data[i * 4:(i + 1) * 4]) for i in range(palette_count)]  # B,G,R,A
    rgb = bytearray()
    alpha = bytearray()
    for y in range(h):
        row_start = palette_len + y * row_bytes
        for x in range(w):
            if cf == "I1":
                idx = (data[row_start + x // 8] >> (7 - (x % 8))) & 1
            else:
                idx = data[row_start + x]
            b, g, r, a = palette[idx]
            rgb565 = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
            rgb += bytes((rgb565 & 0xFF, rgb565 >> 8))
            alpha.append(a)
    raw = bytes(rgb) + bytes(alpha)
    lines = []
    for i in range(0, len(raw), 16):
        lines.append("  " + " ".join(f"0x{b:02x}," for b in raw[i:i + 16]))
    new_array = array_match.group(1) + "\n" + "\n".join(lines) + "\n" + array_match.group(3)
    text = text[:array_match.start()] + new_array + text[array_match.end():]
    text = text.replace(f"LV_COLOR_FORMAT_{cf}", "LV_COLOR_FORMAT_RGB565A8", 1)
    text = re.sub(r"\.data_size = [^,]+,", f".data_size = {w} * {h} * 3,", text, count=1)
    return text, True


def audit(export_dir):
    """Return (builtin_fonts, widgets, custom_font_names) used by an export."""
    fonts = set()
    widgets = set()
    custom_fonts = set()
    # Designer helpers also call widget APIs directly (set_selected,
    # increment, ...), so audit any lv_<widget>* call, not only *_create.
    # Longest names first so theme_simple wins over a hypothetical theme.
    font_alternatives = "|".join(
        re.escape(name) for name in sorted(BUILTIN_FONTS, key=len, reverse=True))
    font_pattern = re.compile(r"\blv_font_(" + font_alternatives + r")\b")
    widget_patterns = []
    for name in sorted(WIDGET_MAP, key=len, reverse=True):
        if name == "flex":
            pattern = re.compile(r"\blv_obj_set_(?:style_)?flex_\w+\s*\(")
        elif name == "grid":
            pattern = re.compile(
                r"\blv_obj_set_(?:style_)?grid_\w+\s*\(")
        elif name in _FEATURE_API_PATTERNS:
            pattern = re.compile(_FEATURE_API_PATTERNS[name])
        else:
            prefixes = _WIDGET_API_PREFIXES.get(name, (name,))
            alternatives = "|".join(re.escape(p) for p in prefixes)
            pattern = re.compile(
                r"\blv_(?:" + alternatives + r")_\w+\s*\(")
        widget_patterns.append((name, pattern))
    for source in sorted(Path(export_dir).rglob("*")):
        if source.suffix not in (".c", ".h"):
            continue
        text = read_text(source)
        fonts.update(font_pattern.findall(text))
        custom_fonts.update(re.findall(r"LV_FONT_DECLARE\s*\(\s*(\w+)", text))
        for name, pattern in widget_patterns:
            if pattern.search(text):
                widgets.add(name)
    return sorted(fonts), sorted(widgets), sorted(custom_fonts)


def apply_sdkconfig_enables(example_dir, fonts, widgets):
    """Append missing LV_USE_*/LV_FONT_* enables to sdkconfig.defaults."""
    defaults_path = Path(example_dir) / "sdkconfig.defaults"
    text = read_text(defaults_path)
    needed = [f"LV_FONT_{name.upper()}" for name in fonts]
    needed += [WIDGET_MAP[name] for name in widgets]
    missing = []
    for symbol in sorted(set(needed)):
        if f"CONFIG_{symbol}=y" in text:
            continue
        disabled = f"# CONFIG_{symbol} is not set"
        if disabled in text:
            text = text.replace(disabled, f"CONFIG_{symbol}=y", 1)
        else:
            missing.append(symbol)
    if missing:
        if not text.endswith("\n"):
            text += "\n"
        text += "".join(f"CONFIG_{symbol}=y\n" for symbol in missing)
    defaults_path.write_text(text, encoding="utf-8")
    print("  sdkconfig.defaults selects added: " + (", ".join(missing) if missing else "none (already enabled)"))


_COLOR_FORMAT_BPP = {
    "ARGB8888": 4, "XRGB8888": 4, "RGB888": 3, "RGB565": 2,
    "RGB565A8": 3, "ARGB8565": 3, "I1": 1, "I2": 1, "I4": 1, "I8": 1,
}


def estimate_ui_flash_bytes(export_dir):
    """Estimate compiled asset bytes (images + custom fonts) from UI sources.

    GUI designers emit raw pixel/font arrays as C literals. Parsing image
    descriptors by width/height/format and counting font byte literals gives
    a quick pre-build size estimate used for resource reports and partition
    planning (not a replacement for the linker's exact size). ``top`` lists
    the largest asset sources so oversized projects are easy to trim.
    """
    export_dir = Path(export_dir)
    images = 0
    fonts = 0
    per_file = []
    for source in sorted(export_dir.rglob("*.c")):
        text = read_text(source)
        file_images = 0
        file_fonts = 0
        for match in re.finditer(
                r"const\s+lv_image_dsc_t\s+\w+\s*=\s*\{(.*?)\};",
                text, re.S):
            body = match.group(1)
            # Two descriptor layouts exist: flat ``.header.w = ...`` and
            # LVGL Pro's nested ``.header = { .w = ... }``.
            nested = re.search(r"\.header\s*=\s*\{(.*?)\}", body, re.S)
            if nested:
                header = nested.group(1)
                w = re.search(r"\.w\s*=\s*(\d+)", header)
                h = re.search(r"\.h\s*=\s*(\d+)", header)
                cf = re.search(
                    r"\.cf\s*=\s*LV_COLOR_FORMAT_(\w+)", header)
            else:
                w = re.search(r"\.header\.w\s*=\s*(\d+)", body)
                h = re.search(r"\.header\.h\s*=\s*(\d+)", body)
                cf = re.search(
                    r"\.header\.cf\s*=\s*LV_COLOR_FORMAT_(\w+)", body)
            if not (w and h):
                continue
            bpp = _COLOR_FORMAT_BPP.get(cf.group(1) if cf else "", 4)
            file_images += int(w.group(1)) * int(h.group(1)) * bpp
        if ("fonts" in source.parts
                or "glyph_bitmap" in text
                or "lv_font_fmt_txt_glyph_dsc" in text):
            file_fonts = len(re.findall(r"0x[0-9a-fA-F]{2}\b", text))
        images += file_images
        fonts += file_fonts
        if file_images or file_fonts:
            per_file.append((
                str(source.relative_to(export_dir)),
                file_images + file_fonts,
            ))
    per_file.sort(key=lambda item: (-item[1], item[0]))
    return {
        "images": images,
        "fonts": fonts,
        "total": images + fonts,
        "top": per_file[:5],
    }


def format_size(num_bytes):
    """Human-friendly byte size for logs/preflight reports."""
    value = float(num_bytes)
    for unit in ("B", "KB", "MB"):
        if value < 1024 or unit == "MB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024
    return f"{value:.1f} MB"
