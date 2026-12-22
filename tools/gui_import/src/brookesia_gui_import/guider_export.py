# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Export C code from a GUI Guider 2.1 project using its own backend generator.

GUI Guider 2.1.0 has no headless CLI (its ``guiguider`` binary just opens the
Electron IDE), but the IDE ships the actual code generator in
``resources/app.asar/backend/uic/uic_generator.js``. This module runs that
generator directly with system Node on a temporary copy of the project, so
the developer flow mirrors SquareLine Studio:

    edit ``<project>.guiguider``  ->  brookesia-gui-import --tool guider
    --example-dir <workspace> --project <project-dir>

There is no bundled GUI Guider example directory or committed export source
(NXP Proprietary). Use ``--init`` to create a standalone workspace or pass
``--example-dir``; alternatively export in the IDE (``Tool > Export Code``)
and pass the resulting directory to the CLI.

The temp copy drops ``platform/`` (an armgcc/MCUXpresso middleware tree
that is irrelevant to esp-brookesia) and pre-creates the two empty dirs the
generator writes ``lv_conf.h`` into. The generator's bundled astyle binary
needs a newer glibc than some distros provide, so a pass-through formatter
is mounted in its place (code formatting only; generated logic is
identical). Fallback: export in the GUI Guider IDE (``Tool > Export Code``)
and pass the resulting directory to the importer instead.
"""

import contextlib
import hashlib
import json
import os
import platform
import shutil
import stat
import struct
import subprocess
import tempfile
from pathlib import Path

from brookesia_gui_import import cache, resolution

ELECTRON_STUB = '''const app = {
  getPath: (name) => ({ userData: process.env.GG_USER_DATA || '/tmp',
    home: process.env.HOME, temp: '/tmp' }[name] || '/tmp'),
  getVersion: () => '2.1.0-GA',
  getName: () => 'GUIGuider',
  getAppPath: () => process.cwd(),
  isPackaged: true,
  on: () => {}, whenReady: async () => {}, quit: () => {},
};
const net = { request: () => { throw new Error('offline'); } };
const ipcMain = { handle: () => {}, on: () => {} };
const ipcRenderer = { invoke: async () => ({}), on: () => {} };
const dialog = {};
const shell = {};
const BrowserWindow = class {};
const desktopCapturer = {};
const screen = {};
const contextBridge = { exposeInMainWorld: () => {} };
exports.app = app;
exports.net = net;
exports.ipcMain = ipcMain;
exports.ipcRenderer = ipcRenderer;
exports.dialog = dialog;
exports.shell = shell;
exports.BrowserWindow = BrowserWindow;
exports.desktopCapturer = desktopCapturer;
exports.screen = screen;
exports.contextBridge = contextBridge;
'''

RUNNER_TEMPLATE = r'''
process.resourcesPath = process.env.GG_RESOURCES_PATH;
import fs from 'node:fs';
import path from 'node:path';
const projectDir = process.env.GG_PROJECT_DIR;
const spj = process.env.GG_PROJECT_FILE;
const spjPath = spj ? path.join(projectDir, spj) : '';
if (!spjPath || !spjPath.endsWith('.guiguider') || !fs.existsSync(spjPath)) {
  console.error('invalid .guiguider project file in ' + projectDir);
  process.exit(2);
}
const projectJson = JSON.parse(fs.readFileSync(spjPath, 'utf-8'));
projectJson.projectPath = projectDir;
const { default: UICGenerator } = await import(
  path.join(process.env.GG_RUNTIME_DIR, 'backend', 'uic', 'uic_generator.js'));
const gen = new UICGenerator('brookesia-export', 'uic-generation');
try {
  await gen.initProjectData(projectJson, process.env.GG_USER_DATA_DIR, null);
  const res = await gen.generate();
  if (!res || res.success === false) throw new Error(res?.error || 'generation failed');
  console.log('GUI_GUIDER_EXPORT_OK');
} catch (error) {
  console.error('GUI_GUIDER_EXPORT_ERROR', error?.stack || error);
  process.exitCode = 1;
} finally {
  try { gen.cleanup(); } catch { /* ignore */ }
}
'''


def find_guider_resources():
    """Locate the installed GUI Guider's resources directory."""
    candidates = []
    if os.environ.get("GUIGUIDER_HOME"):
        candidates.append(Path(os.environ["GUIGUIDER_HOME"]))
    candidates += [Path("/opt/GUIGuider"), Path.home() / "GUIGuider"]
    for home in candidates:
        resources = home / "resources"
        if (resources / "app.asar").is_file():
            return home, resources
    raise SystemExit(
        "error: GUI Guider installation not found (looked for resources/app.asar "
        "under /opt/GUIGuider or $GUIGUIDER_HOME). Either install GUI Guider or "
        "export the project in the IDE (Tool > Export Code) and pass the exported "
        "directory (generated/ + custom/) to this tool instead.")


def read_asar_header(asar):
    """Read an Electron ASAR header; returns (header_dict, data_start_offset)."""
    with open(asar, "rb") as handle:
        head = handle.read(16)
        if len(head) != 16:
            raise SystemExit(f"error: cannot parse {asar}")
        _a, pickle_size, _c, json_size = struct.unpack("<4I", head)
        handle.seek(16)
        header = json.loads(handle.read(json_size))
    return header, 8 + pickle_size


def detect_guider_version(resources=None):
    """Read GUI Guider's package.json version directly from app.asar."""
    try:
        if resources is None:
            _home, resources = find_guider_resources()
        asar = Path(resources) / "app.asar"
        header, data_start = read_asar_header(asar)
        node = header.get("files", {}).get("package.json")
        if not node or "offset" not in node:
            return None
        with open(asar, "rb") as handle:
            handle.seek(data_start + int(node["offset"]))
            data = json.loads(handle.read(node["size"]).decode("utf-8"))
        return str(data.get("version") or "") or None
    except Exception:
        return None


def find_node():
    explicit = os.environ.get("NODE")
    candidates = [explicit] if explicit else []
    found = shutil.which("node")
    if found:
        candidates.append(found)
    candidates += [str(Path.home() / ".n/bin/node"), "/usr/bin/node", "/usr/local/bin/node"]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    raise SystemExit(
        "error: Node.js not found (needed to run GUI Guider's code generator "
        "headlessly). Install Node.js or export in the GUI Guider IDE "
        "(Tool > Export Code) and pass the exported directory instead.")


def is_guider_project(path):
    """True when `path` is a .guiguider source project (not an export tree)."""
    path = Path(path).expanduser()
    if path.is_file():
        return path.suffix.lower() == ".guiguider"
    return (path.is_dir() and not (path / "generated" / "gui_guider.h").is_file()
            and any(path.glob("*.guiguider")))


def _extract_runtime(asar, unpacked, dest):
    """Extract only what the generator needs from GUI Guider's app.asar."""
    header, data_start = read_asar_header(asar)
    files = header.get("files", {})
    wanted_top = ("backend", "node_modules", "package.json")

    def write_node(node, rel_parts):
        out = dest.joinpath(*rel_parts)
        if "files" in node:
            out.mkdir(parents=True, exist_ok=True)
            for child_name, child in node["files"].items():
                if len(rel_parts) == 0 and child_name not in wanted_top:
                    continue
                write_node(child, rel_parts + [child_name])
            return
        if node.get("unpacked") or "offset" not in node:
            return
        out.parent.mkdir(parents=True, exist_ok=True)
        with open(asar, "rb") as f:
            f.seek(data_start + int(node["offset"]))
            data = f.read(node["size"])
        out.write_bytes(data)

    for top in wanted_top:
        if top in files:
            write_node(files[top], [top])

    unpacked_modules = unpacked / "node_modules"
    if unpacked_modules.is_dir():
        shutil.copytree(unpacked_modules, dest / "node_modules", dirs_exist_ok=True)

    stub_dir = dest / "node_modules" / "electron"
    if not stub_dir.is_dir():
        stub_dir.mkdir(parents=True, exist_ok=True)
        (stub_dir / "index.js").write_text(ELECTRON_STUB, encoding="utf-8")
        (stub_dir / "package.json").write_text(
            '{"name":"electron","version":"0.0.1-stub","main":"index.js","type":"commonjs"}\n',
            encoding="utf-8")


def _make_resources_stub(resources, work_root):
    """Overlay resources for the generator: builtin fonts + cat-as-astyle."""
    stub = work_root / "resources"
    assets = stub / "assets"
    assets.mkdir(parents=True)
    fonts = resources / "assets" / "font"
    if fonts.is_dir():
        os.symlink(fonts, assets / "font")
    astyle_dir = assets / "astyle" / "linux"
    astyle_dir.mkdir(parents=True, exist_ok=True)
    astyle = astyle_dir / "astyle"
    astyle.write_text("#!/bin/sh\nexec cat\n", encoding="utf-8")
    astyle.chmod(astyle.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return stub


def find_project_file(project_path):
    """Return the explicitly selected .guiguider file; reject ambiguity."""
    path = Path(project_path).expanduser().resolve()
    if path.is_file():
        if path.suffix.lower() != ".guiguider":
            raise SystemExit(
                f"error: expected a .guiguider project file or directory, got "
                f"{path}")
        return path
    if not path.is_dir():
        raise SystemExit(
            f"error: expected a .guiguider project file or directory, got "
            f"{path}")
    files = sorted(path.glob("*.guiguider"))
    if not files:
        raise SystemExit(f"error: no .guiguider project file in {path}")
    if len(files) > 1:
        raise SystemExit(
            f"error: multiple .guiguider project files found in {path}: "
            f"{', '.join(p.name for p in files)}; pass the specific "
            ".guiguider file to --project")
    return files[0]


def _copy_project(source, dest, project_file):
    """Copy a GUI Guider project, dropping heavy irrelevant subtrees."""
    ignore = shutil.ignore_patterns(
        "generated", "platform", "cache", "backup", "backups", ".git")
    shutil.copytree(source, dest, ignore=ignore)
    for other in dest.glob("*.guiguider"):
        if other.name != project_file:
            other.unlink()
    # The generator expects platform/<toolchain> to exist; the actual
    # middleware there is MCUXpresso/armgcc only and unused by esp-brookesia.
    (dest / "platform" / "armgcc").mkdir(parents=True, exist_ok=True)
    (dest / "platform" / "simulator").mkdir(parents=True, exist_ok=True)
    return dest


def _convert_guider_image_formats(project_copy, project_file):
    """Rewrite ARGB8888 image configs to RGB565A8 in a copied project."""
    spj = Path(project_copy) / project_file
    if not spj.is_file():
        return 0
    data = json.loads(spj.read_text(encoding="utf-8"))
    changed = resolution.convert_guider_image_formats(data)
    if changed:
        spj.write_text(json.dumps(data, indent=2, ensure_ascii=False),
                       encoding="utf-8")
    return changed


def _adapt_project_resolution(project_copy, project_file, target_width,
                              target_height, resolution_policy="auto"):
    spj = Path(project_copy) / project_file
    if not spj.is_file():
        raise SystemExit("error: no .guiguider project file to scale")
    data = json.loads(spj.read_text(encoding="utf-8"))
    settings = data.setdefault("projectSettings", {})
    src_w = int(settings.get("width") or 0)
    src_h = int(settings.get("height") or 0)
    plan = resolution.plan_resolution(
        src_w, src_h, target_width, target_height, policy=resolution_policy)
    if plan.action == "scale":
        resolution.scale_guider_project_data(
            data, target_width, target_height, plan.scale_x, plan.scale_y)
        spj.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        return plan
    if plan.note:
        print(f"  export: {plan.note}")
    changed = _convert_guider_image_formats(project_copy, project_file)
    if changed:
        print(f"  export: converted {changed} ARGB8888 image config(s) to "
              "RGB565A8 for the 16-bit display")
    return plan


def _runtime_signature(asar, unpacked):
    stat = asar.stat()
    modules = unpacked / "node_modules"
    modules_mtime = modules.stat().st_mtime_ns if modules.is_dir() else 0
    return f"guider-runtime-v2:{asar}:{stat.st_size}:{stat.st_mtime_ns}:{modules_mtime}"


def _prepare_runtime(asar, unpacked, work_root):
    """Extract the generator runtime once and reuse it from the cache."""
    signature = _runtime_signature(asar, unpacked)
    key = hashlib.sha256(signature.encode("utf-8")).hexdigest()[:24]
    cached = cache.runtime_cache_path("guider", key)
    if cached is not None and (cached / "backend" / "uic" / "uic_generator.js").is_file():
        print(f"  export: reusing cached GUI Guider backend {cached}")
        return cached
    if cached is None:
        runtime = work_root / "runtime"
        runtime.mkdir()
        print(f"  export: extracting GUI Guider backend from {asar} ...")
        _extract_runtime(asar, unpacked, runtime)
        return runtime
    tmp = cached.parent / f".tmp-{key}-{os.getpid()}"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    print(f"  export: extracting GUI Guider backend from {asar} ...")
    try:
        _extract_runtime(asar, unpacked, tmp)
        try:
            os.replace(tmp, cached)
        except OSError:
            if not (cached / "backend" / "uic" / "uic_generator.js").is_file():
                raise
            shutil.rmtree(tmp, ignore_errors=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return cached


def _store_export_cache(cached, project_copy):
    if cached is None:
        return None
    if (cached / "generated" / "gui_guider.h").is_file():
        return cached
    tmp = cached.parent / f".tmp-{cached.name}-{os.getpid()}"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    try:
        shutil.copytree(project_copy / "generated", tmp / "generated")
        if (project_copy / "custom").is_dir():
            shutil.copytree(project_copy / "custom", tmp / "custom")
        if cached.exists():
            shutil.rmtree(cached, ignore_errors=True)
        os.replace(tmp, cached)
    except OSError:
        shutil.rmtree(tmp, ignore_errors=True)
        if not (cached / "generated" / "gui_guider.h").is_file():
            return None
    return cached


@contextlib.contextmanager
def exported_tree(project_dir, target_resolution=None, resolution_policy="auto"):
    """Yield a merged export tree (`generated/` + `custom/`) from a project.

    When `target_resolution=(w, h)` differs from the project canvas, the
    shared resolution adapter decides per policy whether to scale the
    temporary copy's .guiguider JSON or keep the native canvas centred
    (reported in the export log), so one source project can target multiple
    boards/displays.
    """
    if platform.system() != "Linux":
        raise SystemExit(
            "error: headless GUI Guider export is implemented for Linux only; "
            "export in the GUI Guider IDE (Tool > Export Code) and pass the "
            "exported directory instead.")
    project_arg = Path(project_dir).expanduser().resolve()
    spj_path = find_project_file(project_arg)
    project_dir = spj_path.parent
    _home, resources = find_guider_resources()
    node = find_node()
    asar = resources / "app.asar"
    unpacked = resources / "app.asar.unpacked"
    tool_signature = (
        f"{_runtime_signature(asar, unpacked)}:{node}:{spj_path.name}")
    key = cache.export_key(
        "guider", project_dir,
        tuple(target_resolution) if target_resolution else None,
        resolution_policy, tool_signature=tool_signature)
    cached_export = cache.export_cache_path("guider", key)
    if cached_export is not None and (cached_export / "generated" / "gui_guider.h").is_file():
        print(f"  export: reusing cached export {cached_export}")
        yield cached_export
        return
    work_root = Path(tempfile.mkdtemp(prefix="brookesia-guider-export-"))
    try:
        runtime = _prepare_runtime(asar, unpacked, work_root)
        resources_stub = _make_resources_stub(resources, work_root)
        project_copy = _copy_project(
            project_dir, work_root / "project", spj_path.name)
        if target_resolution:
            tw, th = int(target_resolution[0]), int(target_resolution[1])
            plan = _adapt_project_resolution(
                project_copy, spj_path.name, tw, th,
                resolution_policy=resolution_policy)
            if plan.action == "scale":
                print(f"  export: {plan.note} (RGB565A8 images) ...")
        else:
            changed = _convert_guider_image_formats(
                project_copy, spj_path.name)
            if changed:
                print(f"  export: converted {changed} ARGB8888 image config(s) "
                      "to RGB565A8 for the 16-bit display")
        user_data = work_root / "user-data"
        user_data.mkdir()
        runner = work_root / "run_export.mjs"
        runner.write_text(RUNNER_TEMPLATE, encoding="utf-8")
        env = dict(os.environ)
        env.update({
            "GG_RESOURCES_PATH": str(resources_stub),
            "GG_RUNTIME_DIR": str(runtime),
            "GG_PROJECT_DIR": str(project_copy),
            "GG_PROJECT_FILE": spj_path.name,
            "GG_USER_DATA_DIR": str(user_data),
        })
        print(f"  export: generating code with GUI Guider backend ({project_dir.name}) ...")
        try:
            result = subprocess.run(
                [node, str(runner)], cwd=str(runtime), env=env,
                capture_output=True, text=True, timeout=1800)
        except subprocess.TimeoutExpired:
            raise SystemExit(
                "error: GUI Guider headless export timed out after 1800s")
        if result.returncode != 0 or not (project_copy / "generated" / "gui_guider.h").is_file():
            tail = "\n".join((result.stdout + result.stderr).splitlines()[-25:])
            raise SystemExit(
                f"error: GUI Guider headless export failed (exit {result.returncode}):\n{tail}")
        print("  export: generated/ + custom/ ready")
        stored = _store_export_cache(cached_export, project_copy)
        yield stored if stored is not None else project_copy
    finally:
        shutil.rmtree(work_root, ignore_errors=True)
