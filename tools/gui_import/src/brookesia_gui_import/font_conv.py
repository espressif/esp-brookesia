# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Regenerate SquareLine custom LVGL fonts at a scaled size.

SquareLine Studio stores custom fonts as ``assets/fonts/<codename>.fcfg``
(plus pre-generated ``.c``/``.bin``). Its batchmode exporter copies the
existing ``.c`` verbatim and ignores the size in ``.fcfg``, so scaling a
project's resolution requires re-running ``lv_font_conv`` ourselves.

We use the MIT-licensed ``lv_font_conv`` CLI if available on PATH / via
``LV_FONT_CONV`` / in global node_modules, or extract the copy bundled in an
installed NXP GUI Guider 2.1 ``app.asar`` (only the lv_font_conv dependency
closure) into the import cache.
"""

import contextlib
import hashlib
import json
import os
import shlex
import shutil
import subprocess
import tempfile
from pathlib import Path

from brookesia_gui_import import cache
from brookesia_gui_import.audit import read_text

_FONTCONV_PACKAGES = ["lv_font_conv"]


def _node_binary():
    from brookesia_gui_import import guider_export
    try:
        return guider_export.find_node()
    except SystemExit:
        raise SystemExit(
            "error: Node.js is required to run lv_font_conv for scaling "
            "SquareLine custom fonts")


def _command_if_path(path):
    path = Path(path).expanduser()
    if not path.exists():
        return None
    if path.is_dir():
        for candidate in (
                path / "lv_font_conv.js",
                path / "node_modules" / "lv_font_conv" / "lv_font_conv.js",
                path / "lib" / "node_modules" / "lv_font_conv" / "lv_font_conv.js"):
            if candidate.is_file():
                return [_node_binary(), str(candidate)]
        return None
    if path.suffix == ".js":
        return [_node_binary(), str(path)]
    return [str(path)]


def _find_cached_lv_font_conv():
    candidates = []
    env_path = os.environ.get("LV_FONT_CONV")
    if env_path:
        cmd = _command_if_path(env_path)
        if cmd:
            return cmd, f"LV_FONT_CONV={env_path}"
    which = shutil.which("lv_font_conv")
    if which:
        return [which], which
    home = Path.home()
    candidates += [
        home / ".npm-global" / "lib" / "node_modules" / "lv_font_conv" / "lv_font_conv.js",
        Path("/usr/lib/node_modules/lv_font_conv/lv_font_conv.js"),
        Path("/usr/local/lib/node_modules/lv_font_conv/lv_font_conv.js"),
    ]
    cache_roots = [home / ".cache" / "brookesia-gui-import"]
    env_cache = os.environ.get("BROOKESIA_GUI_IMPORT_CACHE_DIR")
    if env_cache:
        cache_roots.append(Path(env_cache).expanduser())
    for root in cache_roots:
        runtime_root = root / "runtime"
        if runtime_root.is_dir():
            candidates += sorted(runtime_root.glob(
                "guider-*/node_modules/lv_font_conv/lv_font_conv.js"))
            candidates += sorted(runtime_root.glob(
                "fontconv-*/node_modules/lv_font_conv/lv_font_conv.js"))
    for candidate in candidates:
        if candidate.is_file():
            return [_node_binary(), str(candidate)], f"cached module {candidate}"
    return None


def _asar_header(asar):
    from brookesia_gui_import import guider_export
    return guider_export.read_asar_header(asar)


def _read_asar_node(asar, data_start, node, unpacked, package, rel_parts):
    if "files" in node:
        raise ValueError("expected file node")
    if node.get("unpacked") or "offset" not in node:
        source = unpacked / "node_modules" / str(package) / Path(*rel_parts)
        return source.read_bytes()
    with open(asar, "rb") as handle:
        handle.seek(data_start + int(node["offset"]))
        return handle.read(node["size"])


def _extract_lv_font_conv_packages(resources, dest):
    """Extract lv_font_conv + dependency closure from GUI Guider's app.asar."""
    asar = resources / "app.asar"
    unpacked = resources / "app.asar.unpacked"
    header, data_start = _asar_header(asar)
    files = header.get("files", {})
    nm_node = files.get("node_modules", {}).get("files", {})

    def package_node(name):
        node = nm_node.get(name)
        if node is None:
            unpacked_pkg = unpacked / "node_modules" / name
            if unpacked_pkg.is_dir():
                return {"files": {}}
        return node

    resolved = {}
    queue = list(_FONTCONV_PACKAGES)
    while queue:
        name = queue.pop(0)
        if name in resolved:
            continue
        node = package_node(name)
        if node is None:
            continue
        resolved[name] = node

        pkg_json = node.get("files", {}).get("package.json")
        deps = []
        if pkg_json is not None:
            try:
                raw = _read_asar_node(asar, data_start, pkg_json, unpacked,
                                      name, ("package.json",))
                deps = list((json.loads(raw.decode("utf-8")) or {}).get(
                    "dependencies", {}).keys())
            except Exception:
                deps = []
        elif (unpacked / "node_modules" / name / "package.json").is_file():
            try:
                deps = list((json.loads(read_text(
                    unpacked / "node_modules" / name / "package.json")) or {}).get(
                        "dependencies", {}).keys())
            except Exception:
                deps = []
        for dep in deps:
            if dep not in resolved and dep not in queue:
                queue.append(dep)

    def write_node(node, out_dir, package_name, rel_parts=()):
        if "files" in node:
            for key, child in node["files"].items():
                write_node(child, out_dir, package_name, rel_parts + (key,))
            return
        out = out_dir.joinpath(*rel_parts) if rel_parts else out_dir
        out.parent.mkdir(parents=True, exist_ok=True)
        if node.get("unpacked") or "offset" not in node:
            source = unpacked / "node_modules" / package_name / Path(*rel_parts)
            if source.is_file():
                shutil.copy2(source, out)
            return
        with open(asar, "rb") as handle:
            handle.seek(data_start + int(node["offset"]))
            out.write_bytes(handle.read(node["size"]))

    nm_root = dest / "node_modules"
    for name, node in resolved.items():
        pkg_dir = nm_root / name
        if node and node.get("files"):
            pkg_dir.mkdir(parents=True, exist_ok=True)
            write_node(node, pkg_dir, name)
        elif (unpacked / "node_modules" / name).is_dir():
            shutil.copytree(unpacked / "node_modules" / name, pkg_dir, dirs_exist_ok=True)
    entry = nm_root / "lv_font_conv" / "lv_font_conv.js"
    if not entry.is_file():
        raise SystemExit(
            "error: failed to extract lv_font_conv from GUI Guider resources; "
            "install lv_font_conv (npm i -g lv_font_conv) or set LV_FONT_CONV")
    return entry


def availability():
    """Return (available, description) without extracting anything."""
    cmd = _find_cached_lv_font_conv()
    if cmd:
        return True, cmd[1]
    try:
        from brookesia_gui_import import guider_export
        _home, resources = guider_export.find_guider_resources()
        if (resources / "app.asar").is_file():
            return True, f"GUI Guider bundled lv_font_conv ({resources / 'app.asar'})"
    except SystemExit:
        pass
    return False, ""


@contextlib.contextmanager
def lv_font_conv_command():
    """Yield the command prefix for lv_font_conv, extracting from GUI Guider if needed."""
    cmd = _find_cached_lv_font_conv()
    if cmd:
        yield cmd[0]
        return
    temp_dir = None
    try:
        from brookesia_gui_import import guider_export
        _home, resources = guider_export.find_guider_resources()
        asar = resources / "app.asar"
        stat = asar.stat()
        signature = f"fontconv-v2:{asar}:{stat.st_size}:{stat.st_mtime_ns}"
        key = hashlib.sha256(signature.encode("utf-8")).hexdigest()[:24]
        root = cache.cache_dir() or Path.home() / ".cache" / "brookesia-gui-import"
        cached = root / "runtime" / f"fontconv-{key}"
        entry = cached / "node_modules" / "lv_font_conv" / "lv_font_conv.js"
        if not entry.is_file():
            if cache.cache_dir() is None:
                temp_dir = Path(tempfile.mkdtemp(prefix="brookesia-fontconv-"))
                extract_dir = temp_dir
            else:
                cached.parent.mkdir(parents=True, exist_ok=True)
                extract_dir = cached.parent / f".tmp-{key}-{os.getpid()}"
                shutil.rmtree(extract_dir, ignore_errors=True)
            try:
                _extract_lv_font_conv_packages(resources, extract_dir)
                if temp_dir is None:
                    if cached.exists():
                        shutil.rmtree(cached, ignore_errors=True)
                    os.replace(extract_dir, cached)
                    entry = cached / "node_modules" / "lv_font_conv" / "lv_font_conv.js"
                else:
                    entry = extract_dir / "node_modules" / "lv_font_conv" / "lv_font_conv.js"
            finally:
                if temp_dir is None:
                    shutil.rmtree(extract_dir, ignore_errors=True)
        yield [_node_binary(), str(entry)]
    except SystemExit:
        raise SystemExit(
            "error: scaling SquareLine custom fonts requires lv_font_conv. "
            "Install it (npm install -g lv_font_conv), set LV_FONT_CONV, "
            "install GUI Guider 2.1 (bundles lv_font_conv), or pass "
            "--resolution-policy center to skip scaling.")
    finally:
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)


def _resolve_font_path(project_dir, value):
    if not value:
        return None
    root = Path(project_dir).resolve()
    normalized = str(value).replace("\\", "/").lstrip("/")
    candidate = root / normalized
    if not candidate.is_file():
        alt = root / "assets" / "fonts" / Path(
            str(value).replace("\\", "/")).name
        if alt.is_file():
            candidate = alt
    try:
        resolved = candidate.resolve()
    except OSError:
        return None
    if resolved != root and root not in resolved.parents:
        raise SystemExit(
            f"error: font path {value!r} escapes project directory {root}")
    return resolved


def regenerate_font(fcfg_path, project_dir, new_size):
    """Regenerate one SquareLine .fcfg font's .c at new_size; updates .fcfg."""
    fcfg_path = Path(fcfg_path)
    project_dir = Path(project_dir)
    data = json.loads(read_text(fcfg_path))
    old_size = int(data.get("size") or 0)
    new_size = int(new_size)
    if new_size <= 0:
        raise SystemExit(f"error: invalid target font size {new_size}")
    ttf = _resolve_font_path(project_dir, data.get("ttf_path"))
    if ttf is None or not ttf.is_file():
        raise SystemExit(
            f"error: custom font {data.get('codename')!r} source font not found "
            f"({data.get('ttf_path')}) in {project_dir}")
    c_path = _resolve_font_path(project_dir, data.get("c_path"))
    if c_path is None:
        raise SystemExit(f"error: custom font {fcfg_path} has no c_path")
    c_path.parent.mkdir(parents=True, exist_ok=True)
    args = [
        "--bpp", str(data.get("bpp") or 4),
        "--size", str(new_size),
        "--font", str(ttf),
        "-o", str(c_path),
        "--format", "lvgl",
    ]
    for glyph_range in data.get("ranges") or []:
        args += ["-r", str(glyph_range)]
    symbols = data.get("symbols")
    if symbols:
        args += ["--symbols", str(symbols)]
    custom = data.get("customparams") or ""
    args += shlex.split(custom)
    with lv_font_conv_command() as cmd_prefix:
        try:
            result = subprocess.run(
                [*cmd_prefix, *args], cwd=str(project_dir),
                capture_output=True, text=True, timeout=600)
        except subprocess.TimeoutExpired:
            raise SystemExit(
                f"error: lv_font_conv timed out after 600s for custom font "
                f"{data.get('codename')!r}")
    if result.returncode != 0 or not c_path.is_file():
        tail = "\n".join((result.stdout + result.stderr).splitlines()[-15:])
        raise SystemExit(
            f"error: lv_font_conv failed for custom font "
            f"{data.get('codename')!r} ({old_size}px -> {new_size}px):\n{tail}")
    data["size"] = new_size
    fcfg_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return old_size, new_size


def find_fcfg_files(project_dir):
    assets = Path(project_dir) / "assets"
    if not assets.is_dir():
        return {}
    result = {}
    for path in sorted(assets.rglob("*.fcfg")):
        try:
            data = json.loads(read_text(path))
        except (OSError, json.JSONDecodeError):
            continue
        codename = data.get("codename")
        if codename:
            result[str(codename)] = path
    return result
