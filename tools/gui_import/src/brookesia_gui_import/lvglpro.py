# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Generic exported-LVGL-C backend with first-class LVGL Pro support.

Accepted inputs:

- **LVGL Pro project / export directory**: ``project.xml`` + ``globals.xml``
  and the generated LVGL C tree (``*_gen.c/h``, ``<project>.c/h``, screens,
  components, widgets, images/fonts data).  If generated C is already present
  (Editor "Compile & export code" or ``lvglpro generate``) it is imported
  directly without requiring the proprietary CLI or a license.  If only XML
  sources exist, the installed ``@lvgl/lvglpro`` CLI is invoked headlessly
  (requires a signed-in session or ``LVGLPRO_CLI_TOKEN``).
- **Generic exported LVGL C directory** following the same generated-code
  conventions (``<name>_init(const char *asset_path)`` and/or
  ``<screen>_create(void)``).  No XML metadata is required; version, color
  depth and canvas size are then reported as undeclared and imported as-is.

The generated C follows LVGL Pro's public integration contract (see
https://lvgl.io/docs/pro/integration/using-exported-c-code): generated files
are compiled statically, XML runtime files are not needed (``LV_USE_XML=0``),
``<project>_init("")`` initializes compiled-in images/fonts/subjects and the
home screen is loaded with ``lv_screen_load()``.  File-based assets
(``<file>`` images, ``as_file="true"`` fonts, ``<freetype>``) are rejected
with an actionable error because the native Launcher host embeds assets in
flash rather than shipping a filesystem.
"""

import ast
import contextlib
import os
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from brookesia_gui_import import cache, compat, resolution
from brookesia_gui_import.audit import (
    convert_indexed_image, is_within, normalize_include, read_text,
)
from brookesia_gui_import.skeleton import HostSpec, write_fit_header

_SKIP_DIRS = {
    ".git", ".vscode", ".agents", "__pycache__", "node_modules",
    "build", "preview-build", "preview-bin", "sim", "tests",
    "cache", "backup", "backups", "managed_components",
}
_COPY_IGNORE = (
    ".git", ".vscode", ".agents", "build", "preview-build", "preview-bin",
    "sim", "cache", "backup", "backups", ".cache.json", "__pycache__",
)
_SKIP_NAMES = {"lv_conf.h", "lv_conf_ext.h", "lv_drv_conf.h", "lv_ex_conf.h"}

_INIT_DECL_RE = re.compile(
    r"\bvoid\s+([A-Za-z_]\w*_init)\s*\(\s*const\s+char\s*\*")
_SCREEN_DEF_RE = re.compile(
    r"\blv_obj_t\s*\*\s*([A-Za-z_]\w*)\s*_create\s*"
    r"\(\s*(?:void\s*)?\)\s*\{")
_SCREEN_DECL_RE = re.compile(
    r"\blv_obj_t\s*\*\s*([A-Za-z_]\w*)\s*_create\s*"
    r"\(\s*(?:void\s*)?\)\s*;")
_PERMANENT_BLOCK_RE = re.compile(
    r"Permanent screens.*?\*/\s*(.*?)"
    r"(?=/\*[-]{5,}|Global styles|Fonts|Images|Subjects|Translations|\Z)",
    re.S)

_DISPLAY_COLOR_DEPTH = {
    "i1": 1, "i2": 2, "i4": 4, "i8": 8,
    "a1": 1, "a2": 2, "a4": 4, "a8": 8,
    "rgb565": 16, "rgb565a8": 16, "argb8565": 16,
    "rgb888": 24, "bgr888": 24,
    "xrgb8888": 32, "argb8888": 32, "bgrx8888": 32, "bgra8888": 32,
}

_HOME_PREFERENCES = (
    "screen_main", "home", "screen_home", "home_screen", "main", "launcher",
)


def _resolve_dir(path):
    path = Path(path).expanduser().resolve()
    if path.is_file():
        if path.name == "project.xml":
            return path.parent
        raise SystemExit(
            f"error: expected an LVGL Pro project/export directory, got file {path}")
    if not path.is_dir():
        raise SystemExit(f"error: directory not found: {path}")
    return path


def _parse_xml(path):
    try:
        return ET.parse(path).getroot()
    except (ET.ParseError, OSError) as exc:
        raise SystemExit(f"error: cannot parse {path}: {exc}")


def _sanitize_ident(name):
    ident = re.sub(r"[^A-Za-z0-9_]", "_", str(name))
    if not ident or ident[0].isdigit():
        ident = "_" + ident
    return ident


def parse_project_xml(path):
    """Parse ``project.xml`` into name/version/target metadata or None."""
    project_xml = Path(path) / "project.xml"
    if not project_xml.is_file():
        return None
    root = _parse_xml(project_xml)
    if root.tag != "project":
        raise SystemExit(
            f"error: {project_xml} root tag is <{root.tag}>, expected <project>")
    targets = []
    for index, target in enumerate(root.findall("./targets/target"), 1):
        display = target.find("display")
        if display is None:
            continue
        try:
            width = int(display.get("width"))
            height = int(display.get("height"))
        except (TypeError, ValueError):
            raise SystemExit(
                f"error: {project_xml} target {target.get('name')!r} has no "
                "valid <display width height>")
        targets.append({
            "name": target.get("name") or f"target{index}",
            "width": width,
            "height": height,
            "color_format": display.get("color_format"),
        })
    return {
        "name": root.get("name") or None,
        "lvgl_version": root.get("lvgl_version") or None,
        "theme": root.get("theme") or "default",
        "targets": targets,
        "path": project_xml,
    }


def detect_file_based_assets(path):
    """Return descriptions of runtime-file assets from globals.xml."""
    globals_path = Path(path) / "globals.xml"
    if not globals_path.is_file():
        return []
    root = _parse_xml(globals_path)
    issues = []
    for images in root.findall("images"):
        for child in images:
            if child.tag == "file":
                issues.append(
                    f"image {child.get('name') or '?'} (<file>)")
    for fonts in root.findall("fonts"):
        for child in fonts:
            if child.tag not in ("bin", "tiny_ttf", "freetype"):
                continue
            name = child.get("name") or "?"
            as_file = (child.get("as_file") or "").strip().lower()
            if child.tag == "freetype":
                issues.append(f"font {name} (<freetype>)")
            elif as_file == "true":
                issues.append(f"font {name} (as_file=true)")
            elif child.tag == "tiny_ttf" and as_file == "":
                issues.append(f"font {name} (<tiny_ttf> without as_file=false)")
    return issues


def _display_color_depth(color_format):
    if not color_format:
        return 16
    normalized = str(color_format).strip().lower()
    if normalized in _DISPLAY_COLOR_DEPTH:
        return _DISPLAY_COLOR_DEPTH[normalized]
    raise SystemExit(
        f"error: unsupported LVGL Pro display color_format {color_format!r}; "
        "supported 16-bit value is rgb565")


def _iter_files(source_dir):
    root = Path(source_dir)
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        if any(part in _SKIP_DIRS for part in rel.parts):
            continue
        yield path, rel


def _eval_pp_condition(kind, expression):
    """Evaluate simple conditions for macros that are false in host builds.

    Only ``LV_EDITOR_PREVIEW`` and ``LV_USE_XML`` are known false; unknown
    identifiers return None so both branches are treated as possible and
    detection does not miss user init code hidden behind other guards.
    """
    known = {"LV_EDITOR_PREVIEW": "0", "LV_USE_XML": "0"}
    expression = expression.strip()
    if kind == "ifdef":
        match = re.fullmatch(r"([A-Za-z_]\w*)", expression)
        if not match:
            return None
        if match.group(1) in known:
            return known[match.group(1)] != "0"
        return None
    if kind == "ifndef":
        match = re.fullmatch(r"([A-Za-z_]\w*)", expression)
        if not match:
            return None
        if match.group(1) in known:
            return known[match.group(1)] == "0"
        return None
    if not expression:
        return None

    def replace_defined(match):
        name = match.group(1) or match.group(2)
        return "1" if known.get(name, "0") != "0" else "0"

    expr = re.sub(
        r"defined\s*\(\s*([A-Za-z_]\w*)\s*\)|defined\s+([A-Za-z_]\w*)",
        replace_defined, expression)
    expr = expr.replace("&&", " and ").replace("||", " or ")
    expr = re.sub(r"!(?!=)", " not ", expr)

    def replace_ident(match):
        ident = match.group(0)
        if ident in ("and", "or", "not"):
            return ident
        if ident in known:
            return known[ident]
        if re.fullmatch(r"0[xX][0-9a-fA-F]+|\d+", ident):
            return ident
        return "__unknown__"

    expr = re.sub(r"\b[A-Za-z_]\w*\b", replace_ident, expr)
    if "__unknown__" in expr:
        return None
    return _safe_eval_condition(expr)


def _safe_eval_condition(expr):
    """Evaluate a sanitized integer/boolean preprocessor expression safely."""
    expr = expr.strip()
    if not expr or len(expr) > 512:
        return None
    try:
        tree = ast.parse(expr, mode="eval")
    except (SyntaxError, ValueError):
        return None

    def bounded(value):
        if isinstance(value, bool):
            return value
        if isinstance(value, int) and value.bit_length() > 128:
            raise ValueError("condition integer too large")
        return value

    def evaluate(node):
        if isinstance(node, ast.Expression):
            return evaluate(node.body)
        if isinstance(node, ast.Constant):
            if isinstance(node.value, (int, bool)):
                return bounded(node.value)
            raise ValueError("unsupported constant")
        if isinstance(node, ast.BoolOp):
            values = [evaluate(item) for item in node.values]
            if isinstance(node.op, ast.And):
                return all(bool(item) for item in values)
            if isinstance(node.op, ast.Or):
                return any(bool(item) for item in values)
            raise ValueError("unsupported boolean op")
        if isinstance(node, ast.UnaryOp):
            value = evaluate(node.operand)
            if isinstance(node.op, ast.Not):
                return not bool(value)
            if isinstance(node.op, ast.USub):
                return bounded(-value)
            if isinstance(node.op, ast.UAdd):
                return bounded(+value)
            if isinstance(node.op, ast.Invert):
                return bounded(~int(value))
            raise ValueError("unsupported unary op")
        if isinstance(node, ast.BinOp):
            left, right = evaluate(node.left), evaluate(node.right)
            if isinstance(node.op, ast.Add):
                return bounded(left + right)
            if isinstance(node.op, ast.Sub):
                return bounded(left - right)
            if isinstance(node.op, ast.Mult):
                result = left * right
                return True if abs(result) > (1 << 128) else result
            if isinstance(node.op, ast.Div):
                if right == 0:
                    raise ValueError("division by zero")
                return int(left / right)
            if isinstance(node.op, ast.Mod):
                if right == 0:
                    raise ValueError("modulo by zero")
                return left % right
            if isinstance(node.op, ast.BitAnd):
                return bounded(int(left) & int(right))
            if isinstance(node.op, ast.BitOr):
                return bounded(int(left) | int(right))
            if isinstance(node.op, ast.BitXor):
                return bounded(int(left) ^ int(right))
            if isinstance(node.op, ast.LShift):
                if right < 0 or right > 128:
                    raise ValueError("shift out of range")
                return bounded(int(left) << int(right))
            if isinstance(node.op, ast.RShift):
                if right < 0:
                    raise ValueError("shift out of range")
                return bounded(int(left) >> int(right))
            raise ValueError("unsupported binary op")
        if isinstance(node, ast.Compare):
            left = evaluate(node.left)
            for op, comparator in zip(node.ops, node.comparators):
                right = evaluate(comparator)
                if isinstance(op, ast.Eq):
                    ok = left == right
                elif isinstance(op, ast.NotEq):
                    ok = left != right
                elif isinstance(op, ast.Lt):
                    ok = left < right
                elif isinstance(op, ast.LtE):
                    ok = left <= right
                elif isinstance(op, ast.Gt):
                    ok = left > right
                elif isinstance(op, ast.GtE):
                    ok = left >= right
                else:
                    raise ValueError("unsupported comparison")
                if not ok:
                    return False
                left = right
            return True
        raise ValueError("unsupported expression")

    try:
        return bool(evaluate(tree))
    except (TypeError, ValueError, ZeroDivisionError, OverflowError):
        return None


def strip_editor_preview_blocks(text):
    """Return code active when LV_EDITOR_PREVIEW / LV_USE_XML are undefined."""
    output = []
    stack = []

    def active():
        return stack[-1]["active"] if stack else True

    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        if stripped.startswith("#"):
            match = re.match(r"#\s*(if|ifdef|ifndef)\b(.*)", stripped)
            if match:
                parent = active()
                condition = _eval_pp_condition(match.group(1), match.group(2))
                if condition is None:
                    branch_active = True
                else:
                    branch_active = condition
                stack.append({
                    "parent": parent,
                    "active": parent and branch_active,
                    "taken": condition is True,
                    "unknown": condition is None,
                    "kind": match.group(1),
                })
                continue
            match = re.match(r"#\s*(elif|else)\b(.*)", stripped)
            if match and stack:
                top = stack[-1]
                if top["unknown"]:
                    top["active"] = top["parent"]
                elif top["kind"] != "ifndef":
                    if match.group(1) == "elif":
                        condition = _eval_pp_condition("if", match.group(2))
                    else:
                        condition = True
                    if condition is None:
                        top["active"] = top["parent"] and not top["taken"]
                        top["unknown"] = True
                    else:
                        top["active"] = (
                            top["parent"] and not top["taken"] and condition)
                        if condition:
                            top["taken"] = True
                else:
                    top["active"] = top["parent"] and not top["taken"]
                    top["taken"] = True
                continue
            if re.match(r"#\s*endif\b", stripped):
                if stack:
                    stack.pop()
                continue
        if active():
            output.append(line)
    return "".join(output)


def _find_init_function(files, texts, expected_name):
    candidates = []
    for suffix in (".h", ".c"):
        for path, rel in files:
            if path.suffix != suffix:
                continue
            for match in _INIT_DECL_RE.finditer(texts[path]):
                name = match.group(1)
                if name.endswith("_init_gen"):
                    continue
                candidates.append((name, rel, path))
        if candidates:
            break
    if expected_name:
        wanted = f"{expected_name}_init"
        for name, rel, _path in candidates:
            if name == wanted:
                return name, rel
    for name, rel, _path in candidates:
        return name, rel
    return None, None


def _has_definition(files, texts, function_name):
    pattern = re.compile(
        r"\bvoid\s+" + re.escape(function_name)
        + r"\s*\(\s*const\s+char\s*\*")
    return any(
        path.suffix == ".c" and pattern.search(texts[path])
        for path, _rel in files)


def _find_screens(files, texts):
    order = []
    map_paths = {}
    for path, rel in files:
        if path.suffix != ".c":
            continue
        for name in _SCREEN_DEF_RE.findall(texts[path]):
            if name not in map_paths:
                order.append(name)
                map_paths[name] = rel
    # Fall back to headers if definitions are unavailable (e.g. partial export).
    for path, rel in files:
        if path.suffix != ".h":
            continue
        for name in _SCREEN_DECL_RE.findall(texts[path]):
            if name not in map_paths:
                order.append(name)
                map_paths[name] = rel
    return order, map_paths


def _find_permanent_screens(files, texts):
    permanent = set()
    for path, _rel in files:
        if path.suffix != ".h":
            continue
        for block in _PERMANENT_BLOCK_RE.findall(texts[path]):
            permanent.update(re.findall(
                r"\bextern\s+lv_obj_t\s*\*\s*([A-Za-z_]\w*)\s*;", block))
    return permanent


def _find_target_macros(files, texts, project_name):
    prefix = _sanitize_ident(project_name).upper()
    macros = {}
    for path, _rel in files:
        if path.suffix != ".h":
            continue
        for macro in re.findall(r"#define\s+([A-Za-z_]\w*)\b", texts[path]):
            marker = "_TARGET_"
            if marker not in macro:
                continue
            head, tail = macro.split(marker, 1)
            if head == prefix and tail not in ("UNDEFINED", "ALL"):
                macros[tail] = macro
    return macros


def _user_init_file(files, texts, init_name):
    if not init_name:
        return None
    pattern = re.compile(
        r"\bvoid\s+" + re.escape(init_name)
        + r"\s*\(\s*const\s+char\s*\*")
    candidates = []
    for path, rel in files:
        if path.suffix != ".c":
            continue
        if pattern.search(texts[path]):
            candidates.append((path, rel))
    if not candidates:
        return None
    for path, rel in candidates:
        if len(Path(rel).parts) == 1:
            return path, rel
    return candidates[0]


def _extract_function_body(text, function_name):
    """Return the brace-matched body of ``void <function_name>(...)``."""
    stripped = _strip_c_comments(text)
    pattern = re.compile(
        r"\bvoid\s+" + re.escape(function_name)
        + r"\s*\([^)]*\)\s*\{")
    match = pattern.search(stripped)
    if not match:
        return None
    start = match.end()
    depth = 1
    for index in range(start, len(stripped)):
        char = stripped[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return stripped[start:index]
    return None


def _strip_c_comments(text):
    """Replace C comments and string/char literals with spaces (keep lines)."""
    output = []
    index = 0
    state = None
    quote = None
    while index < len(text):
        char = text[index]
        nxt = text[index + 1] if index + 1 < len(text) else ""
        if state == "line":
            if char == "\n":
                state = None
                output.append(char)
            else:
                output.append(" ")
        elif state == "block":
            if char == "*" and nxt == "/":
                output.extend((" ", " "))
                index += 2
                state = None
                continue
            output.append(char if char == "\n" else " ")
        elif state == "literal":
            if char == "\\" and index + 1 < len(text):
                output.extend((" ", "\n" if nxt == "\n" else " "))
                index += 2
                continue
            if char == quote:
                state = None
            output.append(char if char == "\n" else " ")
        elif char == "/" and nxt == "/":
            state = "line"
            output.extend((" ", " "))
            index += 2
            continue
        elif char == "/" and nxt == "*":
            state = "block"
            output.extend((" ", " "))
            index += 2
            continue
        elif char in ('"', "'"):
            state = "literal"
            quote = char
            output.append(" ")
        else:
            output.append(char)
        index += 1
    return "".join(output)


def _detect_user_loaded_screen(text, permanent):
    active = strip_editor_preview_blocks(text)
    for match in re.finditer(
            r"\blv_screen_load(?:_anim)?\s*\(\s*(&?\s*\w+[^,)]*)", active):
        argument = match.group(1).strip().lstrip("&").strip()
        created = re.search(
            r"([A-Za-z_]\w*)\s*_create\s*\(\s*\)", argument)
        if created:
            return True, created.group(1)
        ident = re.match(r"([A-Za-z_]\w*)", argument)
        if ident:
            name = ident.group(1)
            if name.endswith("_create"):
                return True, name[:-len("_create")]
            if name in permanent:
                return True, name
        return True, None
    return False, None


def detect_export(source_dir):
    """Describe an LVGL Pro/generic LVGL C project or export directory."""
    source_dir = _resolve_dir(source_dir)
    project = parse_project_xml(source_dir)
    all_files = list(_iter_files(source_dir))
    metadata = [
        (path, rel) for path, rel in all_files
        if path.suffix in (".c", ".h")
        and not path.name.endswith("_data.c")
        and path.name not in _SKIP_NAMES
    ]
    texts = {path: read_text(path) for path, _rel in metadata}

    expected_name = project["name"] if project else None
    init_name, header_rel = _find_init_function(metadata, texts, expected_name)
    if init_name and not _has_definition(metadata, texts, init_name):
        init_name, header_rel = None, None

    project_name = expected_name
    if not project_name and init_name:
        project_name = init_name[:-len("_init")]
    if not project_name:
        project_name = _sanitize_ident(source_dir.name)

    screen_order, screen_map = _find_screens(metadata, texts)
    permanent = _find_permanent_screens(metadata, texts)
    init_file = _user_init_file(metadata, texts, init_name)
    user_loads, user_loaded_screen = (False, None)
    if init_file is not None and init_name:
        init_body = _extract_function_body(texts[init_file[0]], init_name)
        if init_body is not None:
            user_loads, user_loaded_screen = _detect_user_loaded_screen(
                init_body, permanent)

    has_c = any(path.suffix == ".c" for path, _rel in all_files)
    generated = bool(has_c and (init_name or screen_order))
    target_macros = _find_target_macros(metadata, texts, project_name)
    has_target_setter = bool(any(
        re.search(r"\b" + re.escape(project_name) + r"_set_target\s*\(",
                  texts[path])
        for path, _rel in metadata))

    return {
        "source": source_dir,
        "project": project,
        "project_name": project_name,
        "lvgl_version": project["lvgl_version"] if project else None,
        "targets": project["targets"] if project else [],
        "init_name": init_name,
        "header_rel": header_rel,
        "screens": screen_map,
        "screen_order": screen_order,
        "permanent_screens": permanent,
        "user_loads_screen": user_loads,
        "user_loaded_screen": user_loaded_screen,
        "user_init_file": init_file[1] if init_file else None,
        "target_macros": target_macros,
        "has_target_setter": has_target_setter,
        "generated": generated,
        "source_file_count": sum(
            1 for path, _rel in all_files if path.suffix in (".c", ".h")),
    }


def is_lvglpro_project(path):
    """True for an LVGL Pro project/export folder or project.xml file."""
    path = Path(path).expanduser()
    if path.is_file():
        return path.name == "project.xml"
    if not path.is_dir():
        return False
    if (path / "project.xml").is_file():
        return True
    if (path / "file_list_gen.cmake").is_file():
        return True
    cmake = path / "CMakeLists.txt"
    if cmake.is_file() and "LV_EDITOR_PROJECT_SOURCES" in read_text(cmake):
        return True
    if any(path.glob("*_gen.h")) or any(path.glob("*_gen.c")):
        return True
    return False


def find_lvglpro_bin():
    """Locate the @lvgl/lvglpro CLI executable, or return None."""
    candidates = []
    for env_name in ("LVGLPRO_BIN", "LVGLPRO_CLI"):
        value = os.environ.get(env_name)
        if value:
            candidates.append(Path(value).expanduser())
    found = shutil.which("lvglpro")
    if found:
        candidates.append(Path(found))
    home = Path.home()
    candidates += [
        home / ".npm-global" / "bin" / "lvglpro",
        home / ".n" / "bin" / "lvglpro",
        home / ".local" / "bin" / "lvglpro",
        Path("/usr/local/bin/lvglpro"),
        Path("/usr/bin/lvglpro"),
    ]
    seen = set()
    for candidate in candidates:
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def detect_lvglpro_cli_version(bin_path):
    if bin_path is None:
        return None
    try:
        result = subprocess.run(
            [str(bin_path), "--version"], capture_output=True, text=True,
            timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    version = (result.stdout or result.stderr).strip().splitlines()
    return version[0].strip() if version else None


def _target_plan(project, target_resolution, resolution_policy):
    """Choose an LVGL Pro target and validate it against the board display."""
    if not project:
        return None, None, None
    targets = project.get("targets") or []
    if not targets:
        if target_resolution:
            raise SystemExit(
                "error: LVGL Pro project.xml declares no target/display; add a "
                "<target><display width=... height=.../></target> and re-export")
        return None, None, "LVGL Pro project.xml declares no target/display"
    if not target_resolution:
        chosen = targets[0]
        return chosen, None, (
            f"LVGL Pro target '{chosen['name']}' canvas "
            f"{chosen['width']}x{chosen['height']}")
    target_w, target_h = int(target_resolution[0]), int(target_resolution[1])

    for target in targets:
        if (target["width"], target["height"]) == (target_w, target_h):
            plan = resolution.plan_resolution(
                target["width"], target["height"], target_w, target_h,
                policy="auto")
            return target, plan, (
                f"LVGL Pro target '{target['name']}' canvas "
                f"{target['width']}x{target['height']} matches "
                f"{target_w}x{target_h}")

    chosen = None
    if len(targets) > 1:
        for target in targets:
            fits = (target["width"] <= target_w and target["height"] <= target_h)
            if not fits:
                continue
            plan = resolution.plan_resolution(
                target["width"], target["height"], target_w, target_h,
                policy=resolution_policy)
            if plan.action in ("none", "keep"):
                chosen = target
                break
    if chosen is None:
        chosen = targets[0]

    plan = resolution.plan_resolution(
        chosen["width"], chosen["height"], target_w, target_h,
        policy=resolution_policy)
    fits = chosen["width"] <= target_w and chosen["height"] <= target_h
    if plan.action == "scale":
        hint = (
            "pass --resolution-policy center to keep the canvas centred "
            "instead" if fits else
            "add a target matching the board display in LVGL Pro or choose a "
            "board with a larger display")
        raise SystemExit(
            f"error: LVGL Pro target '{chosen['name']}' canvas "
            f"{chosen['width']}x{chosen['height']} differs from target display "
            f"{target_w}x{target_h} ({plan.note}); generated LVGL Pro C is not "
            f"rescaled automatically; {hint}.")
    if not fits:
        raise SystemExit(
            f"error: LVGL Pro target '{chosen['name']}' canvas "
            f"{chosen['width']}x{chosen['height']} is larger than target "
            f"display {target_w}x{target_h}; add a target matching the board "
            "display in LVGL Pro and re-export.")
    if plan.action == "none":
        note = (f"LVGL Pro target '{chosen['name']}' canvas "
                f"{chosen['width']}x{chosen['height']} matches "
                f"{target_w}x{target_h}")
    else:
        note = (f"LVGL Pro target '{chosen['name']}' canvas "
                f"{chosen['width']}x{chosen['height']} centred on "
                f"{target_w}x{target_h} display ({plan.note})")
    return chosen, plan, note


def _normalize_screen_name(value):
    name = str(value)
    if name.endswith("_create"):
        name = name[:-len("_create")]
    return name


def _select_home_screen(info, home_override):
    screens = info["screens"]
    permanent = info["permanent_screens"]
    known = list(info["screen_order"])
    for name in sorted(permanent):
        if name not in known:
            known.append(name)

    if home_override:
        home = _normalize_screen_name(home_override)
        if home not in screens and home not in permanent:
            found = ", ".join(sorted(known)) or "none"
            raise SystemExit(
                f"error: --home-screen {home_override!r} is not an LVGL Pro "
                f"screen; found: {found}")
        return home, True, "home screen overridden by --home-screen"

    if info["user_loads_screen"]:
        return info["user_loaded_screen"] or "user init", False, (
            f"user init loads screen: {info['user_loaded_screen'] or 'detected'}"
        )

    for preferred in _HOME_PREFERENCES:
        if preferred in screens or preferred in permanent:
            return preferred, True, f"auto-selected home screen '{preferred}'"
    if info["screen_order"]:
        return info["screen_order"][0], True, (
            f"auto-selected first screen '{info['screen_order'][0]}'; override "
            "with --home-screen")
    if permanent:
        chosen = sorted(permanent)[0]
        return chosen, True, f"auto-selected permanent screen '{chosen}'"
    return None, False, "no screen create function detected"


def _target_macro(info, target):
    if not target:
        return None
    suffix = _sanitize_ident(target["name"]).upper()
    return info["target_macros"].get(suffix)


def _copy_project_tree(source, dest):
    shutil.copytree(source, dest, ignore=shutil.ignore_patterns(*_COPY_IGNORE))
    return dest


@contextlib.contextmanager
def exported_tree(project_path, target_resolution=None, resolution_policy="auto"):
    """Yield a directory containing generated LVGL Pro C.

    Already-generated projects are yielded as-is (no CLI/license needed).
    XML-only projects are copied to a temporary tree and generated with the
    installed ``lvglpro`` CLI; successful results are cached.
    """
    path = _resolve_dir(project_path)
    info = detect_export(path)
    if info["generated"]:
        yield path
        return
    if not info["project"]:
        raise SystemExit(
            f"error: {path} has no generated LVGL C (*_gen.c or "
            "*_init(const char *)) and no project.xml")
    bin_path = find_lvglpro_bin()
    if bin_path is None:
        raise SystemExit(
            "error: LVGL Pro project has no generated C yet and the "
            "@lvgl/lvglpro CLI was not found. Install it with "
            "`npm install -g @lvgl/lvglpro`, sign in (`lvglpro login`) or set "
            "LVGLPRO_CLI_TOKEN, then retry; alternatively press 'Compile and "
            "export code' in LVGL Pro Editor and pass the exported directory.")
    version = detect_lvglpro_cli_version(bin_path)
    signature = f"lvglpro:{version or bin_path}"
    key = cache.export_key(
        "lvglpro", path,
        tuple(target_resolution) if target_resolution else None,
        resolution_policy, tool_signature=signature)
    cached = cache.export_cache_path("lvglpro", key)
    if cached is not None and (cached / "project.xml").is_file() \
            and detect_export(cached)["generated"]:
        print(f"  export: reusing cached LVGL Pro export {cached}")
        yield cached
        return

    work_root = Path(tempfile.mkdtemp(prefix="brookesia-lvglpro-"))
    try:
        project_copy = _copy_project_tree(path, work_root / "project")
        env = dict(os.environ)
        env.setdefault("CI", "true")
        env.setdefault("LVGLPRO_NO_UPDATE_CHECK", "1")
        print(f"  export: generating C with {bin_path} ({path.name}) ...")
        try:
            result = subprocess.run(
                [str(bin_path), "generate", str(project_copy)],
                cwd=str(project_copy), env=env, capture_output=True, text=True,
                timeout=1800)
        except subprocess.TimeoutExpired:
            raise SystemExit("error: lvglpro generate timed out after 1800s")
        if result.returncode != 0 or not detect_export(project_copy)["generated"]:
            tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
            raise SystemExit(
                f"error: lvglpro generate failed (exit {result.returncode}):\n"
                f"{tail}\nHint: sign in with `lvglpro login` or set "
                "LVGLPRO_CLI_TOKEN (the CLI requires a license for generate), "
                "or export the C in LVGL Pro Editor and pass that folder.")
        print("  export: generated LVGL Pro C ready")
        if cached is not None and cache.cache_dir() is not None:
            tmp = cached.parent / f".tmp-{key}-{os.getpid()}"
            shutil.rmtree(tmp, ignore_errors=True)
            stored = project_copy
            try:
                _copy_project_tree(project_copy, tmp)
                if cached.exists():
                    shutil.rmtree(cached, ignore_errors=True)
                os.replace(tmp, cached)
                stored = cached
            except OSError:
                shutil.rmtree(tmp, ignore_errors=True)
            yield stored
        else:
            yield project_copy
    finally:
        shutil.rmtree(work_root, ignore_errors=True)


def _validate_metadata(source_dir, expect_lvgl, allow_version_mismatch,
                       target_resolution, resolution_policy, notes,
                       note_prefix):
    project = parse_project_xml(source_dir)
    chosen_target = None
    plan = None
    if project is not None:
        if project["lvgl_version"]:
            notes.append(note_prefix + compat.check_project_lvgl(
                "lvglpro", project["lvgl_version"], expect_lvgl=expect_lvgl,
                allow_mismatch=allow_version_mismatch))
        else:
            notes.append(note_prefix + "project.xml has no lvgl_version; "
                         "compatibility with LVGL 9.5 cannot be verified")
        chosen_target, plan, target_note = _target_plan(
            project, target_resolution, resolution_policy)
        if target_note:
            notes.append(note_prefix + target_note)
        if chosen_target is not None:
            depth = _display_color_depth(chosen_target.get("color_format"))
            notes.append(note_prefix + compat.check_color_depth(
                "lvglpro", depth, allow_mismatch=allow_version_mismatch))
        assets = detect_file_based_assets(source_dir)
        if assets:
            raise SystemExit(
                "error: LVGL Pro file-based asset(s) are not supported by the "
                "native Launcher host: " + ", ".join(assets) + ". Use compiled "
                "data assets instead (<data> for images, as_file=\"false\" for "
                "bin fonts, tiny_ttf as_file=\"false\") and re-export in LVGL "
                "Pro.")
    return project, chosen_target, plan


def preflight(path, target_resolution=None, resolution_policy="auto",
              expect_lvgl="9.5", allow_version_mismatch=False, **_kwargs):
    """Cheap validation before export/import (also used by --check)."""
    source_dir = _resolve_dir(path)
    notes = []
    info = detect_export(source_dir)
    _project, _target, _plan = _validate_metadata(
        source_dir, expect_lvgl, allow_version_mismatch, target_resolution,
        resolution_policy, notes, "")
    if info["project"] is not None:
        if not info["generated"]:
            bin_path = find_lvglpro_bin()
            if bin_path is None:
                raise SystemExit(
                    "error: LVGL Pro project has no generated C yet and the "
                    "@lvgl/lvglpro CLI was not found. Install "
                    "`npm install -g @lvgl/lvglpro` and sign in or set "
                    "LVGLPRO_CLI_TOKEN, or export the C in LVGL Pro Editor "
                    "(Compile and export code) and pass that directory.")
            version = detect_lvglpro_cli_version(bin_path)
            label = f" ({version})" if version else ""
            notes.append(
                f"generated C not found; will run lvglpro generate via "
                f"{bin_path}{label}")
        else:
            notes.append("using existing generated LVGL Pro C files")
    else:
        if not info["generated"]:
            raise SystemExit(
                f"error: {source_dir} is neither an LVGL Pro project "
                "(project.xml + globals.xml) nor an exported LVGL C directory "
                "(no screen *_create(void) / *_init(const char *) found)")
        notes.append(
            "no project.xml: generic LVGL C export; LVGL version, color depth "
            "and canvas resolution are not declared (imported as-is)")
    return {"notes": notes}


def import_export(source_dir, dest_dir, home_header_path, home_override=None,
                  expect_lvgl="9.5", allow_version_mismatch=False,
                  target_resolution=None, resolution_policy="auto", **_kwargs):
    """Import an LVGL Pro/generic LVGL C export into dest_dir; write gui_home.h."""
    source_dir = _resolve_dir(source_dir)
    dest_dir = Path(dest_dir)
    if dest_dir.exists() and is_within(source_dir, dest_dir):
        rel = source_dir.resolve().relative_to(dest_dir.resolve())
        with tempfile.TemporaryDirectory(prefix="brookesia-lvglpro-reimport-") as tmp:
            staged_root = Path(tmp) / "source"
            shutil.copytree(dest_dir, staged_root)
            staged = staged_root if rel == Path(".") else staged_root / rel
            return import_export(
                staged, dest_dir, home_header_path, home_override=home_override,
                expect_lvgl=expect_lvgl,
                allow_version_mismatch=allow_version_mismatch,
                target_resolution=target_resolution,
                resolution_policy=resolution_policy, **_kwargs)
    notes = []
    project, chosen_target, plan = _validate_metadata(
        source_dir, expect_lvgl, allow_version_mismatch, target_resolution,
        resolution_policy, notes, "  lvglpro: ")
    info = detect_export(source_dir)
    if not info["generated"]:
        raise SystemExit(
            f"error: {source_dir} has no generated LVGL C (*_gen.c or "
            "*_init(const char *)); run `lvglpro generate` or export from LVGL "
            "Pro Editor first.")

    home, auto_load, home_note = _select_home_screen(info, home_override)
    notes.append("  lvglpro: " + home_note)

    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    converted = 0
    copied = 0
    for source, rel in _iter_files(source_dir):
        if source.suffix not in (".c", ".h") or source.name in _SKIP_NAMES:
            continue
        dest_file = dest_dir / rel
        dest_file.parent.mkdir(parents=True, exist_ok=True)
        text = normalize_include(read_text(source))
        text, was_converted = convert_indexed_image(text)
        if was_converted:
            converted += 1
        dest_file.write_text(text, encoding="utf-8")
        copied += 1

    centered = bool(
        plan is not None and plan.action == "keep" and chosen_target is not None)
    design_w = chosen_target["width"] if centered else None
    design_h = chosen_target["height"] if centered else None
    permanent = info["permanent_screens"]
    screens = info["screens"]

    calls = []
    if chosen_target is not None and info["has_target_setter"]:
        macro = _target_macro(info, chosen_target)
        if macro:
            calls.append(
                f"    {info['project_name']}_set_target({macro});")
    if info["init_name"]:
        calls.append(f"    {info['init_name']}(\"\");")

    fit_used = False
    load_expr = None
    if auto_load and home:
        if home in permanent:
            load_expr = home
        elif home in screens:
            load_expr = f"{home}_create()"
    if auto_load and load_expr:
        if centered:
            calls.append(f"    lv_obj_t *home_screen = {load_expr};")
            calls.append(
                f"    gui_import_fit_screen(home_screen, {design_w}, {design_h});")
            calls.append("    lv_screen_load(home_screen);")
            fit_used = True
        else:
            calls.append(f"    lv_screen_load({load_expr});")
    elif not auto_load and centered:
        calls.append(
            f"    gui_import_fit_screen(lv_screen_active(), {design_w}, {design_h});")
        fit_used = True

    includes = ['#include "lvgl.h"']
    if fit_used:
        includes.append('#include "gui_import_fit.h"')
    if info["header_rel"]:
        header_rel = Path(info["header_rel"]).as_posix()
        includes.append(f'#include "{header_rel}"')
    elif info["init_name"]:
        includes.append(
            f"void {info['init_name']}(const char *asset_path);")
    if home and home not in permanent:
        includes.append(f"lv_obj_t *{home}_create(void);")
    if home and home in permanent:
        includes.append(f"extern lv_obj_t *{home};")

    body = "\n".join(calls) if calls else "    /* no init/screen detected */"
    header_text = (
        "/*\n"
        " * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD\n"
        " *\n"
        " * SPDX-License-Identifier: Apache-2.0\n"
        " */\n"
        "#pragma once\n\n"
        "/* Generated by brookesia-gui-import (LVGL Pro/generic LVGL export "
        "backend) — do not edit by hand. */\n"
        + "\n".join(includes) + "\n\n"
        "static inline void gui_ui_init(void)\n"
        "{\n"
        f"{body}\n"
        "}\n"
        "#define GUI_UI_INIT() gui_ui_init()\n"
        "#define GUI_UI_STARTED_LOG \"LVGL Pro UI started\"\n"
    )
    home_header_path = Path(home_header_path)
    home_header_path.parent.mkdir(parents=True, exist_ok=True)
    home_header_path.write_text(header_text, encoding="utf-8")
    if fit_used:
        write_fit_header(dest_dir)

    home_obj = "none"
    if auto_load and home:
        home_obj = home if home in permanent else f"{home}_create()"
    elif not auto_load:
        home_obj = info["user_loaded_screen"] or "user init"

    return {
        "export_version": info["lvgl_version"] or "unknown",
        "home_obj": home_obj,
        "home_init": info["init_name"] or (
            f"{home}_create" if home and home not in permanent else "none"),
        "converted": converted,
        "copied": copied,
        "notes": notes,
    }


def export_project(project_path, target_resolution=None, resolution_policy="auto"):
    return exported_tree(
        project_path, target_resolution=target_resolution,
        resolution_policy=resolution_policy)


def get_backend():
    return HostSpec(
        tool_name="lvglpro",
        ui_dir_name="lvglpro_ui",
        home_header_name="gui_home.h",
        init_macro="GUI_UI_INIT()",
        started_log="LVGL Pro UI started",
        project_name="example_gui_lvglpro_launcher",
        pytest_name="pytest_lvglpro_launcher.py",
        import_export=import_export,
        is_project=is_lvglpro_project,
        export_project=export_project,
        preflight=preflight,
        include_dirs=(),
    )
