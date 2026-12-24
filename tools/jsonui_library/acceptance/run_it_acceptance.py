#!/usr/bin/env python3
"""MARS-7 / T4 executable D-side acceptance for IT-01 (component subset) and IT-07.

`docs/jsonui_platform_development/04_templates_and_components.md` §8.5 assigns D
the *materials* for IT-01/IT-07 and Agent E the `run_poc.py` wiring. Until now the
D part was prose plus frozen hashes: nothing actually modified the template and
ran it. This script closes that gap and produces machine-readable evidence E can
consume instead of trusting the doc.

IT-07 (template modify -> export -> codegen -> run):
  * mutate `control_center` title text, screen `bgColor` and a `climate_tile`
    `<api>` override (`setpoint`);
  * the codegen IR difference must stay confined to those three declared paths;
  * the generated C must carry the mutated text and colour;
  * the mutated page must render: runtime vs AOT tree = 0 diffs, pixel = 0;
  * the mutated render must differ from the frozen baseline pixel golden;
  * the mutated document is packed as a ui-studio Runtime ZIP, taken through
    `jsonui_codegen import-runtime` (unpack + validate + manifest + export),
    then the exported host project is built and actually run. This exercises
    the "export" half of the task chain instead of only `build`.

IT-01 (component subset, 3 components x 2 instances):
  * build the six-instance screen through codegen (no fail-fast);
  * every instance id is present in the IR and the generated C, per-instance
    `<api>` overrides took effect, events and bindings were emitted;
  * runtime vs AOT tree = 0 diffs, pixel = 0;
  * runtime event dispatch: the D-owned host harness sends the real LVGL events
    to all six instances and checks the dispatched action names, the per-instance
    targets and the slider value at dispatch time (component templates keep
    `events[].action` empty and dispatch through the `emitAction` effect, because
    a non-empty action on a shared template is rejected once instantiated twice).

Boundaries kept honest: no device access, no flash; a missing harness or missing
build artifact is reported INCOMPLETE (rc 2), never PASS.

Example:

  python3 tools/jsonui_library/acceptance/run_it_acceptance.py \
      --build-dir build/golden/it \
      --ir-dump build/tools/jsonui_codegen_host/jsonui_ir_dump
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
LIBRARY = ROOT / "tools" / "jsonui_library"
COMPONENTS = ("button", "card", "climate_tile")
DEFAULT_ENV = "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
DEFAULT_LVGL = ROOT.parent / "esp-brookesia-toolkit" / "simulator" / "components" / "lvgl"
REQUIRED_SAMPLES = ("control_center", "control_center_mut", "component_subset")
TREE_TOLERANCE_PX = 1
PIXEL_RATIO_MAX = 0.001
EXPORT_NAME = "control_center_mut"
# The exported host smoke target fixes a 320x480 framebuffer; keep the export
# env aligned with it so the run exercises the exported project as shipped.
EXPORT_ENV = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"

# Declared IT-07 mutations and the IR locations they are allowed to touch.
TITLE_OLD, TITLE_NEW = "Control Center", "Control Center IT07"
BG_OLD, BG_NEW = "#0F172A", "#123456"
SETPOINT_OLD, SETPOINT_NEW = 22, 26
# compare_trees() is called on `ir["screens"]`, so paths are `[0]/root/...`.
EXPECTED_IR_PREFIXES = (
    "[0]/root/style/bg_color",
    "[0]/root/children[0]/props/text",
    "[0]/root/children[1]/children[3]/props/value",
)

sys.path.insert(0, str(ROOT / "tools" / "golden"))
from run_golden import compare_trees, raw_difference  # noqa: E402


class Report:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def add(self, case: str, check: str, ok: bool, detail: str) -> bool:
        self.rows.append({"case": case, "check": check, "status": "PASS" if ok else "FAIL", "detail": detail})
        print(f"[{'PASS' if ok else 'FAIL'}] {case} / {check}: {detail}")
        return ok

    def incomplete(self, case: str, check: str, detail: str) -> None:
        self.rows.append({"case": case, "check": check, "status": "INCOMPLETE", "detail": detail})
        print(f"[INCOMPLETE] {case} / {check}: {detail}")

    @property
    def failed_rows(self) -> int:
        return sum(1 for row in self.rows if row["status"] == "FAIL")

    @property
    def incomplete_rows(self) -> int:
        return sum(1 for row in self.rows if row["status"] == "INCOMPLETE")

    @property
    def status(self) -> str:
        if not self.rows:
            return "INCOMPLETE"
        if self.failed_rows > 0:
            return "FAIL"
        if self.incomplete_rows > 0:
            return "INCOMPLETE"
        return "PASS"

    @property
    def passed(self) -> bool:
        return self.status == "PASS"

    @property
    def exit_code(self) -> int:
        verdict = self.status
        if verdict == "PASS":
            return 0
        return 1 if verdict == "FAIL" else 2


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def components() -> list[dict]:
    return [load_json(LIBRARY / "components" / name / "root.json") for name in COMPONENTS]


def control_center_screen() -> dict:
    return load_json(LIBRARY / "screens" / "control_center.json")["assets"][0]


def flows() -> list[dict]:
    return [load_json(path) for path in sorted((LIBRARY / "flows").glob("*.json"))]


def mutated_screen(extra: bool = False) -> dict:
    screen = control_center_screen()
    screen["style"]["bgColor"] = BG_NEW
    title = next(child for child in screen["children"] if child.get("id") == "title")
    title["labelProps"]["text"] = TITLE_NEW
    living = next(child for child in screen["children"] if child.get("id") == "climate_living")
    living["overrides"]["setpoint"]["rangeProps"]["value"] = SETPOINT_NEW
    if extra:
        # Negative control: an *undeclared* change the confinement check must catch.
        summary = next(child for child in screen["children"] if child.get("id") == "summary")
        summary["overrides"]["body"]["labelProps"]["text"] = "3 zones · unexpected drift"
    return screen


def component_subset_screen() -> dict:
    """3 components x 2 instances with per-instance `<api>` overrides."""
    children: list[dict] = []
    for name in COMPONENTS:
        for index in (1, 2):
            tag = "Inst A" if index == 1 else "Inst B"
            ref: dict = {"type": "templateRef", "id": f"{name}_{index}", "templateId": name}
            if name == "button":
                ref["overrides"] = {"label": {"labelProps": {"text": tag}}}
            elif name == "card":
                ref["overrides"] = {"title": {"labelProps": {"text": tag}},
                                    "body": {"labelProps": {"text": f"{tag} body"}}}
            elif name == "climate_tile":
                ref["overrides"] = {"title": {"labelProps": {"text": tag}},
                                    "temperature": {"labelProps": {"text": f"2{index}°C"}},
                                    "setpoint": {"rangeProps": {"value": 20 + index}}}
            children.append(ref)
    return {
        "type": "viewScreen",
        "id": "component_subset",
        "layout": {"type": "flex", "flexFlow": "RowWrap", "gap": "8dp"},
        "placement": {"width": "800dp", "height": "480dp"},
        "children": children,
    }


def generate(doc: dict, out_dir: Path, name: str, ir_dump: Path, env: str) -> subprocess.CompletedProcess:
    doc_path = out_dir.parent / f"{name}_doc.json"
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return subprocess.run(
        [sys.executable, "-m", "jsonui_codegen", "build",
         "--doc", str(doc_path), "--out", str(out_dir), "--name", name,
         "--ir-dump", str(ir_dump), "--env", env],
        cwd=ROOT, env={**os.environ, "PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")},
        capture_output=True, text=True,
    )


def cache_value(build_dir: Path, key: str) -> str:
    cache = build_dir / "CMakeCache.txt"
    if not cache.is_file():
        return ""
    for line in cache.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.startswith(f"{key}:"):
            return line.split("=", 1)[1]
    return ""


def needs_reconfigure(build_dir: Path, args: argparse.Namespace, wanted: list[str]) -> bool:
    """True when the cached golden build cannot be reused for this toolchain.

    Sample list and generated root alone are not enough: a reused CMakeCache
    can still point at a different LVGL tree / lv_conf / compiler / Boost, so
    the golden leg would silently keep consuming the previous configuration.
    """
    if not (build_dir / "CMakeCache.txt").is_file():
        return True
    cached = [item for item in cache_value(build_dir, "BROOKESIA_GOLDEN_SAMPLES").split(";") if item]
    if cached != wanted:
        return True
    generated_root = args.generated_root.resolve()
    cached_generated_root = cache_value(build_dir, "BROOKESIA_GOLDEN_GENERATED_ROOT")
    if not cached_generated_root or Path(cached_generated_root).resolve() != generated_root:
        return True

    def matches(key: str, expected: object) -> bool:
        value = cache_value(build_dir, key)
        if not value:
            return False
        text = str(expected)
        if "/" in text:
            try:
                return Path(value).resolve() == Path(text).resolve()
            except OSError:
                return False
        return value == text or Path(value).name == text

    for key, expected in (
        ("CMAKE_C_COMPILER", args.cc),
        ("CMAKE_CXX_COMPILER", args.cxx),
        ("BROOKESIA_GOLDEN_LVGL_DIR", args.lvgl_dir),
        ("BROOKESIA_GOLDEN_LV_CONF", args.lv_conf),
    ):
        if not matches(key, expected):
            return True
    no_system = cache_value(build_dir, "Boost_NO_SYSTEM_PATHS").upper()
    if args.system_boost:
        if no_system in {"ON", "1", "TRUE", "YES"}:
            return True
    elif not matches("BOOST_ROOT", args.boost_root):
        return True
    return False


def ensure_samples(build_dir: Path, args: argparse.Namespace) -> None:
    cached = [item for item in cache_value(build_dir, "BROOKESIA_GOLDEN_SAMPLES").split(";") if item]
    wanted = sorted(dict.fromkeys(cached + list(REQUIRED_SAMPLES)))
    generated_root = args.generated_root.resolve()
    need_configure = needs_reconfigure(build_dir, args, wanted)
    if need_configure:
        configure = [
            "cmake", "-S", str(ROOT / "tools" / "golden" / "host"), "-B", str(build_dir),
            "-DCMAKE_BUILD_TYPE=Release",
            f"-DCMAKE_C_COMPILER={args.cc}", f"-DCMAKE_CXX_COMPILER={args.cxx}",
            *boost_cmake_args(args),
            f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
            f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
            f"-DBROOKESIA_GOLDEN_GENERATED_ROOT={generated_root}",
            f"-DBROOKESIA_GOLDEN_SAMPLES={';'.join(wanted)}",
        ]
        subprocess.run(configure, cwd=ROOT, check=True, capture_output=True, text=True)
    # Always run an incremental build after codegen so freshly regenerated C is
    # compiled into the golden targets even when the CMake configuration is reused.
    for name in REQUIRED_SAMPLES:
        subprocess.run(
            ["cmake", "--build", str(build_dir), "-j6", "--target", f"jsonui_golden_{name}"],
            cwd=ROOT, check=True, capture_output=True, text=True,
        )


def write_runtime_zip(doc: dict, archive: Path) -> None:
    """Pack a ui-studio Runtime ZIP: a single `root.json` document (+ assets)."""
    archive.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        bundle.writestr("root.json", json.dumps(doc, ensure_ascii=False))


def boost_cmake_dirs(boost_root: str) -> list[str]:
    """Pin the Boost package configs so CMake cannot pick a system Boost."""
    cmake_dir = Path(boost_root) / "lib" / "cmake"
    flags: list[str] = []
    for pattern, key in (("Boost-*", "Boost_DIR"), ("boost_json-*", "boost_json_DIR")):
        match = sorted(cmake_dir.glob(pattern)) if cmake_dir.is_dir() else []
        if match:
            flags.append(f"-D{key}={match[-1]}")
    return flags


def boost_cmake_args(args: argparse.Namespace) -> list[str]:
    """CMake Boost flags honouring the caller's --system-boost choice.

    A reduced CI runner has only system Boost: forcing a (missing) --boost-root
    with Boost_NO_SYSTEM_PATHS=ON makes the dependency check exit 2 before the
    harness ever reaches the A/B comparison or dispatch legs.
    """
    if args.system_boost:
        return []
    return [
        f"-DCMAKE_PREFIX_PATH={args.boost_root}",
        f"-DBOOST_ROOT={args.boost_root}",
        "-DBoost_NO_SYSTEM_PATHS=ON",
    ]


def export_leg(args: argparse.Namespace, report: Report, mutated_doc: dict) -> bool:
    """ui-studio Runtime ZIP -> import-runtime -> export -> build & run host app."""
    work = args.work_dir / "export_leg"
    archive = work / "runtime_mut.zip"
    imported = work / "imported"
    exported = work / "exported"
    host_build = work / "host_build"
    for path in (imported, exported):
        shutil.rmtree(path, ignore_errors=True)
    work.mkdir(parents=True, exist_ok=True)
    write_runtime_zip(mutated_doc, archive)
    archive_sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    pyenv = {**os.environ, "PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")}

    imported_result = subprocess.run(
        [sys.executable, "-m", "jsonui_codegen", "import-runtime",
         "--archive", str(archive), "--out", str(imported), "--name", EXPORT_NAME,
         "--export-out", str(exported), "--env", EXPORT_ENV],
        cwd=ROOT, env=pyenv, capture_output=True, text=True,
    )
    if imported_result.returncode != 0:
        report.add("IT-07", "runtime ZIP -> import-runtime -> export", False,
                   (imported_result.stderr or imported_result.stdout)[-400:])
        return False

    manifest = load_json(imported / "import-manifest.json")
    import_ok = (
        manifest.get("kind") == "runtime"
        and manifest.get("runtime_version") == "0.1.1"
        and manifest.get("source_archive_sha256") == archive_sha
        and manifest.get("schema") == "import-manifest/1"
    )
    report.add("IT-07", "runtime ZIP validated (manifest + archive sha256)", import_ok,
               f"kind={manifest.get('kind')!r} version={manifest.get('runtime_version')!r} "
               f"assets={manifest.get('asset_count')} sha_match={manifest.get('source_archive_sha256') == archive_sha}")

    exported_c = "\n".join(
        path.read_text(encoding="utf-8", errors="ignore")
        for path in sorted((exported / "generated").glob("*.c"))
    )
    asset_manifest_path = exported / "design" / "asset-manifest.json"
    asset_manifest = load_json(asset_manifest_path) if asset_manifest_path.is_file() else {}
    exported_ok = (
        (exported / "export-manifest.json").is_file()
        and TITLE_NEW in exported_c and "0x123456" in exported_c
        and not asset_manifest.get("conflicts")
        and (asset_manifest.get("asset_count") or 0) >= 1
    )
    report.add("IT-07", "exported project carries the mutations and an asset manifest", exported_ok,
               f"export_manifest={(exported / 'export-manifest.json').is_file()} "
               f"text={TITLE_NEW in exported_c} colour={'0x123456' in exported_c} "
               f"assets={asset_manifest.get('asset_count')} conflicts={asset_manifest.get('conflicts')}")

    boost_args = boost_cmake_args(args)
    if not args.system_boost:
        boost_args += [f"-DBoost_ROOT={args.boost_root}", *boost_cmake_dirs(args.boost_root)]
    configure = [
        "cmake", "-S", str(exported / "host"), "-B", str(host_build),
        "-DCMAKE_BUILD_TYPE=Release",
        f"-DCMAKE_C_COMPILER={args.cc}", f"-DCMAKE_CXX_COMPILER={args.cxx}",
        *boost_args,
        f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
    ]
    try:
        subprocess.run(configure, cwd=ROOT, check=True, capture_output=True, text=True)
        subprocess.run(["cmake", "--build", str(host_build), "-j6", "--target", f"{EXPORT_NAME}_host"],
                       cwd=ROOT, check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError as error:
        report.add("IT-07", "exported host project builds", False,
                   (error.stderr or error.stdout or "")[-400:])
        return False
    report.add("IT-07", "exported host project builds", True, f"{EXPORT_NAME}_host")

    executable = host_build / f"{EXPORT_NAME}_host"
    run = subprocess.run([str(executable)], cwd=ROOT, capture_output=True, text=True, timeout=180)
    children = re.search(r"children=(\d+)", run.stdout or "")
    run_ok = (
        run.returncode == 0
        and "exported app: screen=control_center" in (run.stdout or "")
        and children is not None and int(children.group(1)) > 0
    )
    last_line = (run.stdout or "").strip().splitlines()
    report.add("IT-07", "exported host app runs the mutated screen", run_ok,
               f"rc={run.returncode} children={children.group(1) if children else 'missing'} "
               f"stdout={last_line[-1] if last_line else ''}")
    return import_ok and exported_ok and run_ok


def dispatch_leg(args: argparse.Namespace, report: Report) -> bool:
    """Runtime event dispatch of the six component instances (IT-01).

    The library templates keep `node.events[].action` empty (a non-empty action
    on a shared template is rejected once it is instantiated twice), so runtime
    dispatch is carried by the event's `emitAction` effect. This leg builds the
    D-owned host harness against the generated `component_subset` page, sends the
    real LVGL events and checks the dispatched action names, the per-instance
    targets and the slider value at dispatch time.
    """
    generated = args.generated_root / "component_subset"
    if not (generated / "file_list_gen.cmake").is_file():
        report.incomplete("IT-01", "runtime event dispatch", f"component_subset not generated: {generated}")
        return False
    control_center = args.generated_root / "control_center"
    build_dir = args.dispatch_build_dir
    boost_args = boost_cmake_args(args)
    if not args.system_boost:
        boost_args += [f"-DBoost_DIR={args.boost_dir}", f"-Dboost_json_DIR={args.boost_json_dir}"]
    configure = [
        "cmake", "-S", str(LIBRARY / "host"), "-B", str(build_dir),
        "-DCMAKE_BUILD_TYPE=Release",
        f"-DCMAKE_C_COMPILER={args.cc}", f"-DCMAKE_CXX_COMPILER={args.cxx}",
        *boost_args,
        f"-DBROOKESIA_LIFECYCLE_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_LIFECYCLE_LV_CONF={args.lv_conf}",
        f"-DBROOKESIA_LIFECYCLE_GENERATED_DIR={control_center}",
        f"-DBROOKESIA_DISPATCH_GENERATED_DIR={generated}",
    ]
    try:
        subprocess.run(configure, cwd=ROOT, check=True, capture_output=True, text=True)
        subprocess.run(["cmake", "--build", str(build_dir), "-j6", "--target", "jsonui_component_subset_dispatch"],
                       cwd=ROOT, check=True, capture_output=True, text=True)
    except subprocess.CalledProcessError as error:
        report.add("IT-01", "runtime dispatch harness builds", False,
                   (error.stderr or error.stdout or "")[-400:])
        return False
    report.add("IT-01", "runtime dispatch harness builds", True, "jsonui_component_subset_dispatch")

    executable = build_dir / "jsonui_component_subset_dispatch"
    run = subprocess.run([str(executable)], cwd=ROOT, capture_output=True, text=True, timeout=180)
    rows = [line for line in (run.stdout or "").splitlines() if line.startswith(("[PASS] ", "[FAIL] ", "[INCOMPLETE] "))]
    for line in rows:
        status, detail = line.split(" ", 1)
        if status == "[INCOMPLETE]":
            report.incomplete("IT-01", detail, f"rc={run.returncode}")
        else:
            report.add("IT-01", detail, status == "[PASS]", f"rc={run.returncode} {detail}")
    if run.returncode == 0:
        if not rows:
            report.add("IT-01", "runtime dispatch harness exit", False, "rc=0 no [PASS]/[FAIL]/[INCOMPLETE] lines")
            return False
        report.add("IT-01", "runtime dispatch harness exit", True, f"rc=0 rows={len(rows)}")
        return not any(line.startswith(("[FAIL] ", "[INCOMPLETE] ")) for line in rows)
    if run.returncode == 2:
        report.incomplete("IT-01", "runtime dispatch harness exit", f"rc=2 rows={len(rows)}")
        return False
    report.add("IT-01", "runtime dispatch harness exit", False, f"non-zero exit rc={run.returncode} rows={len(rows)}")
    return False


def parse_env_dimensions(env: str) -> tuple[int, int]:
    values: dict[str, str] = {}
    for entry in env.split(","):
        if "=" in entry:
            key, value = entry.split("=", 1)
            values[key.strip()] = value.strip()
    return int(values["width"]), int(values["height"])


def verify_raw_geometry(prefix: Path, expected_width: int, expected_height: int) -> bool:
    meta_path = Path(str(prefix) + ".meta")
    raw_path = Path(str(prefix) + ".raw")
    if not meta_path.is_file() or not raw_path.is_file():
        return False
    meta: dict[str, str] = {}
    for line in meta_path.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            meta[key.strip()] = value.strip()
    return (
        meta.get("width") == str(expected_width)
        and meta.get("height") == str(expected_height)
        and meta.get("format") == "rgb565"
        and raw_path.stat().st_size == expected_width * expected_height * 2
    )


def render(
    executable: Path,
    mode: str,
    out_prefix: Path,
    doc: Path | None,
    screen: str,
    asset_path: Path,
    env: str,
) -> Path:
    command = [
        str(executable), "--mode", mode, "--screen", screen,
        "--out", str(out_prefix), "--env", env,
    ]
    if doc is not None:
        command += ["--doc", str(doc)]
    command += ["--asset-path", str(asset_path)]
    subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True)
    return Path(str(out_prefix) + ".json")


def raw_region_difference(
    left: Path,
    right: Path,
    frame_width: int,
    x: int,
    y: int,
    w: int,
    h: int,
    *,
    expected_height: int | None = None,
) -> tuple[int, int]:
    """Count differing RGB565 pixels inside the clipped rectangle [x, x+w) x [y, y+h).

    Raises ValueError on mismatched or malformed framebuffer lengths so short/corrupt
    frames can never masquerade as visible pixel changes.
    """
    if frame_width <= 0:
        raise ValueError(f"invalid frame_width: {frame_width}")
    first = left.read_bytes()
    second = right.read_bytes()
    if len(first) != len(second):
        raise ValueError(
            f"framebuffer size mismatch: {left} ({len(first)} bytes) != "
            f"{right} ({len(second)} bytes)"
        )
    if expected_height is not None:
        expected_bytes = frame_width * expected_height * 2
        if len(first) != expected_bytes:
            raise ValueError(
                f"unexpected framebuffer size: got {len(first)} bytes, "
                f"expected {expected_bytes} ({frame_width}x{expected_height} rgb565)"
            )
    elif len(first) == 0 or len(first) % (frame_width * 2) != 0:
        raise ValueError(
            f"framebuffer size {len(first)} is not a multiple of row stride {frame_width * 2}"
        )
    frame_height = len(first) // (frame_width * 2)
    x0 = max(0, x)
    y0 = max(0, y)
    x1 = min(frame_width, x + max(0, w))
    y1 = min(frame_height, y + max(0, h))
    if x1 <= x0 or y1 <= y0:
        return (0, 0)
    diffs = 0
    total = (x1 - x0) * (y1 - y0)
    for row in range(y0, y1):
        base = row * frame_width * 2
        for col in range(x0, x1):
            offset = base + col * 2
            if first[offset:offset + 2] != second[offset:offset + 2]:
                diffs += 1
    return (diffs, total)


def check_widget_visibility(
    base_prefix: Path,
    variant_prefix: Path,
    expected_width: int,
    expected_height: int,
    bx: int,
    by: int,
    bw: int,
    bh: int,
) -> tuple[bool, str]:
    """Verify both framebuffers match expected geometry before checking widget pixel delta."""
    base_ok = verify_raw_geometry(base_prefix, expected_width, expected_height)
    variant_ok = verify_raw_geometry(variant_prefix, expected_width, expected_height)
    if not base_ok or not variant_ok:
        expected_bytes = expected_width * expected_height * 2
        base_raw = Path(str(base_prefix) + ".raw")
        var_raw = Path(str(variant_prefix) + ".raw")
        base_size = base_raw.stat().st_size if base_raw.is_file() else -1
        var_size = var_raw.stat().st_size if var_raw.is_file() else -1
        return (
            False,
            f"invalid framebuffer geometry/size (base_ok={base_ok} bytes={base_size}, "
            f"variant_ok={variant_ok} bytes={var_size}, "
            f"expected={expected_width}x{expected_height} rgb565 {expected_bytes} bytes)",
        )
    base_raw = Path(str(base_prefix) + ".raw")
    variant_raw = Path(str(variant_prefix) + ".raw")
    region_diff, region_total = raw_region_difference(
        base_raw, variant_raw, expected_width, bx, by, bw, bh,
        expected_height=expected_height,
    )
    frame_diff, frame_total = raw_difference(base_raw, variant_raw)
    passed = region_total > 0 and region_diff > 0 and frame_diff > 0
    detail = (
        f"bbox=({bx},{by},{bw}x{bh}) region_diff={region_diff}/{region_total} "
        f"frame_diff={frame_diff}/{frame_total}"
    )
    return (passed, detail)


def single_prop_climate_doc(prop_name: str, value: object) -> dict:
    """Clone baseline control_center and mutate only one climate_living override."""
    screen = control_center_screen()
    living = next(child for child in screen["children"] if child.get("id") == "climate_living")
    overrides = living.setdefault("overrides", {})
    if prop_name == "setpoint":
        overrides.setdefault("setpoint", {}).setdefault("rangeProps", {})["value"] = value
    elif prop_name == "powered":
        overrides.setdefault("powered", {}).setdefault("toggleProps", {})["checked"] = value
    else:
        raise ValueError(f"unsupported climate_tile prop: {prop_name}")
    return {"version": "0.1.1", "assets": components() + [screen] + flows()}


def diff_prefixes(diffs: list[str]) -> list[str]:
    return [diff.split(": ", 1)[0] for diff in diffs]


def node_by_id(root: dict, node_id: str) -> dict | None:
    if root.get("id") == node_id:
        return root
    for child in root.get("children") or []:
        found = node_by_id(child, node_id)
        if found is not None:
            return found
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="D-side IT-01/IT-07 executable acceptance")
    parser.add_argument("--build-dir", type=Path, default=ROOT / "build" / "golden" / "it")
    parser.add_argument("--generated-root", type=Path, default=ROOT / "build" / "generated")
    parser.add_argument("--work-dir", type=Path, default=ROOT / "build" / "t4_it")
    parser.add_argument("--ir-dump", type=Path, default=ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump")
    parser.add_argument("--lvgl-dir", type=Path, default=DEFAULT_LVGL)
    parser.add_argument("--lv-conf", type=Path, default=ROOT / "tools" / "golden" / "host" / "lv_conf.h")
    parser.add_argument("--boost-root", default=os.environ.get("BOOST_ROOT", "/opt/boost-1.87"))
    parser.add_argument("--boost-dir", default="",
                        help="Boost CMake package dir (default: <boost-root>/lib/cmake/Boost-*)")
    parser.add_argument("--boost-json-dir", default="",
                        help="boost_json CMake package dir (default: <boost-root>/lib/cmake/boost_json-*)")
    parser.add_argument("--dispatch-build-dir", type=Path, default=None,
                        help="build dir for the runtime event-dispatch harness")
    parser.add_argument("--cc", default="gcc-13")
    parser.add_argument("--cxx", default="g++-13")
    parser.add_argument("--system-boost", action="store_true",
                        help="use the system Boost instead of --boost-root")
    parser.add_argument("--env", default=DEFAULT_ENV)
    parser.add_argument("--negative-control", action="store_true",
                        help="inject an undeclared 4th mutation and require the confinement check to catch it")
    parser.add_argument("--dispatch-only", action="store_true",
                        help="run only the component_subset runtime event-dispatch & subject-binding harness")
    args = parser.parse_args(argv)

    if not args.boost_dir:
        candidates = sorted((Path(args.boost_root) / "lib" / "cmake").glob("Boost-*"))
        args.boost_dir = str(candidates[-1]) if candidates else ""
    if not args.boost_json_dir:
        candidates = sorted((Path(args.boost_root) / "lib" / "cmake").glob("boost_json-*"))
        args.boost_json_dir = str(candidates[-1]) if candidates else ""
    if args.dispatch_build_dir is None:
        args.dispatch_build_dir = args.work_dir / "dispatch_host"

    if not args.ir_dump.is_file():
        print(f"INCOMPLETE: jsonui_ir_dump not built: {args.ir_dump}")
        return 2
    if not (args.lvgl_dir / "CMakeLists.txt").is_file():
        print(f"INCOMPLETE: LVGL tree not found: {args.lvgl_dir}")
        return 2
    if not args.lv_conf.is_file():
        print(f"INCOMPLETE: lv_conf.h not found: {args.lv_conf}")
        return 2

    args.work_dir.mkdir(parents=True, exist_ok=True)
    report = Report()

    subset_doc = {"version": "0.1.1", "assets": components() + [component_subset_screen()]}
    if args.dispatch_only:
        baseline_doc = {"version": "0.1.1", "assets": components() + [control_center_screen()] + flows()}
        cc_dir = args.generated_root / "control_center"
        if not (cc_dir / "file_list_gen.cmake").is_file():
            cc_result = generate(baseline_doc, cc_dir, "control_center", args.ir_dump, args.env)
            if cc_result.returncode != 0:
                report.add("IT-01", "control_center codegen build", False, (cc_result.stderr or cc_result.stdout)[-400:])
        result = generate(subset_doc, args.generated_root / "component_subset", "component_subset", args.ir_dump, args.env)
        if result.returncode != 0:
            report.add("IT-01", "component_subset codegen build", False, (result.stderr or result.stdout)[-400:])
        elif not report.failed_rows:
            dispatch_leg(args, report)
        results = {
            "status": report.status,
            "passed": report.passed,
            "mode": "dispatch_only",
            "env": args.env,
            "rows": report.rows,
        }
        out_path = args.work_dir / "it_dispatch_results.json"
        out_path.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"\nIT-01 runtime dispatch acceptance: {report.status} "
              f"({sum(1 for row in report.rows if row['status'] == 'PASS')}/{len(report.rows)})")
        print(f"results: {out_path}")
        return report.exit_code

    # ---- generate: baseline control_center, mutated control_center, component subset
    baseline_doc = {"version": "0.1.1", "assets": components() + [control_center_screen()] + flows()}
    mutated_doc = {"version": "0.1.1", "assets": components() + [mutated_screen(extra=args.negative_control)] + flows()}

    targets = (
        ("control_center", baseline_doc),
        ("control_center_mut", mutated_doc),
        ("component_subset", subset_doc),
    )
    for name, doc in targets:
        result = generate(doc, args.generated_root / name, name, args.ir_dump, args.env)
        if result.returncode != 0:
            report.add(doc["assets"][-1]["id"], "codegen build", False, (result.stderr or result.stdout)[-400:])
            print(json.dumps({"rows": report.rows}, ensure_ascii=False, indent=1))
            return 1
    report.add("IT-01/IT-07", "codegen build", True, "control_center, control_center_mut, component_subset")

    base_ir = load_json(args.generated_root / "control_center" / "ir.json")
    mut_ir = load_json(args.generated_root / "control_center_mut" / "ir.json")
    diffs = compare_trees(base_ir["screens"], mut_ir["screens"], tolerance=TREE_TOLERANCE_PX)
    prefixes = diff_prefixes(diffs)
    confined = all(prefix.startswith(EXPECTED_IR_PREFIXES) for prefix in prefixes)

    if args.negative_control:
        # Non-vacuity self-test: an undeclared mutation must be rejected.
        caught = not confined
        print(f"[{'PASS' if caught else 'FAIL'}] negative control: undeclared mutation detected "
              f"({len(prefixes)} diffs: {sorted(set(prefixes))[:6]})")
        return 0 if caught else 1

    try:
        ensure_samples(args.build_dir, args)
    except subprocess.CalledProcessError as error:
        print(f"INCOMPLETE: golden harness build failed: {error.stderr[-400:] if error.stderr else error}")
        return 2

    # ================= IT-07: template modify -> codegen -> run =================
    report.add("IT-07", "IR delta confined to declared mutations", confined and len(prefixes) >= 3,
               f"{len(prefixes)} diffs: {sorted(set(prefixes))[:6]}")

    mut_root = mut_ir["screens"][0]["root"]
    title_node = node_by_id(mut_root, "title") or {}
    living_node = node_by_id(mut_root, "climate_living") or {}
    setpoint_node = node_by_id(living_node, "setpoint") or {}
    facts_ok = (
        title_node.get("props", {}).get("text") == TITLE_NEW
        and mut_root.get("style", {}).get("bg_color") == BG_NEW
        and setpoint_node.get("props", {}).get("value") == SETPOINT_NEW
    )
    report.add("IT-07", "mutated title / bgColor / <api> setpoint in IR", facts_ok,
               f"title={title_node.get('props', {}).get('text')!r} bg={mut_root.get('style', {}).get('bg_color')!r} "
               f"setpoint={setpoint_node.get('props', {}).get('value')!r}")

    generated_c = "\n".join(
        path.read_text(encoding="utf-8", errors="ignore")
        for path in sorted((args.generated_root / "control_center_mut").glob("*.c"))
    )
    emitted_ok = TITLE_NEW in generated_c and "0x123456" in generated_c
    report.add("IT-07", "generated C carries mutated text and colour", emitted_ok,
               f"text={TITLE_NEW in generated_c} colour={'0x123456' in generated_c}")

    expected_width, expected_height = parse_env_dimensions(args.env)
    sample = args.work_dir / "samples" / "control_center_mut"
    sample.mkdir(parents=True, exist_ok=True)
    doc_path = args.generated_root / "control_center_mut_doc.json"
    shutil.copyfile(doc_path, sample / "root.json")
    executable = args.build_dir / "jsonui_golden_control_center_mut"
    it07_rt_prefix = args.work_dir / "it07_runtime"
    it07_aot_prefix = args.work_dir / "it07_aot"
    runtime_tree = load_json(render(executable, "runtime", it07_rt_prefix, sample / "root.json", "control_center", sample, args.env))
    aot_tree = load_json(render(executable, "aot", it07_aot_prefix, None, "control_center", sample, args.env))
    runtime_raw = Path(str(it07_rt_prefix) + ".raw")
    aot_raw = Path(str(it07_aot_prefix) + ".raw")

    report.add("IT-07", "mutated template framebuffer matches env geometry",
               verify_raw_geometry(it07_rt_prefix, expected_width, expected_height)
               and verify_raw_geometry(it07_aot_prefix, expected_width, expected_height),
               f"{expected_width}x{expected_height} rgb565 ({expected_width * expected_height * 2} bytes)")
    tree_diffs = compare_trees(runtime_tree, aot_tree, tolerance=TREE_TOLERANCE_PX)
    report.add("IT-07", "mutated template runs: runtime vs AOT tree", not tree_diffs, f"tree_diffs={len(tree_diffs)}")
    pixel_diff, pixel_total = raw_difference(runtime_raw, aot_raw)
    report.add("IT-07", "mutated template runs: runtime vs AOT pixel", pixel_diff / pixel_total <= PIXEL_RATIO_MAX,
               f"pixel_diff={pixel_diff}/{pixel_total}")

    stored_raw = LIBRARY / "golden" / "pixel_control_center.raw"
    stored_diff, stored_total = raw_difference(stored_raw, aot_raw)
    report.add("IT-07", "mutation is visible against frozen baseline pixel",
               stored_diff > 0 and stored_diff / stored_total < 1.0,
               f"changed={stored_diff}/{stored_total} ({stored_diff / stored_total:.4%})")

    # Verify isolated climate_tile slider (setpoint) & switch (powered) mutations
    # each produce visible pixel changes inside their own widget bounds under
    # the theme-disabled host renderer.
    base_exe = args.build_dir / "jsonui_golden_control_center"
    base_sample = args.work_dir / "samples" / "control_center_controls"
    base_sample.mkdir(parents=True, exist_ok=True)
    base_doc_file = base_sample / "baseline.json"
    base_doc_file.write_text(json.dumps(baseline_doc, ensure_ascii=False), encoding="utf-8")
    base_rt_prefix = args.work_dir / "it07_base_runtime"
    base_rt_tree = load_json(
        render(base_exe, "runtime", base_rt_prefix, base_doc_file, "control_center", base_sample, args.env)
    )
    report.add(
        "IT-07",
        "baseline control_center runtime framebuffer matches env geometry",
        verify_raw_geometry(base_rt_prefix, expected_width, expected_height),
        f"{expected_width}x{expected_height} rgb565 ({expected_width * expected_height * 2} bytes)",
    )
    root_pad = int(base_rt_tree.get("pad_left", 0))
    living_rt = (base_rt_tree.get("children") or [None, {}])[1]
    living_pad = int(living_rt.get("pad_left", 0))
    living_abs_x = int(base_rt_tree.get("x", 0)) + root_pad + int(living_rt.get("x", 0)) + living_pad
    living_abs_y = int(base_rt_tree.get("y", 0)) + root_pad + int(living_rt.get("y", 0)) + living_pad
    living_children = living_rt.get("children") or []
    for prop_name, mutated_value, widget_type, label in (
        ("setpoint", 35, "slider", "climate_tile setpoint slider change is visible in runtime pixels"),
        ("powered", False, "switch", "climate_tile powered switch toggle is visible in runtime pixels"),
    ):
        iso_doc_file = base_sample / f"{prop_name}_mut.json"
        iso_doc_file.write_text(
            json.dumps(single_prop_climate_doc(prop_name, mutated_value), ensure_ascii=False),
            encoding="utf-8",
        )
        iso_prefix = args.work_dir / f"it07_{prop_name}_runtime"
        render(base_exe, "runtime", iso_prefix, iso_doc_file, "control_center", base_sample, args.env)
        widget_node = next((c for c in living_children if c.get("type") == widget_type), {})
        bx = living_abs_x + int(widget_node.get("x", 0))
        by = living_abs_y + int(widget_node.get("y", 0))
        bw = int(widget_node.get("w", 0))
        bh = int(widget_node.get("h", 0))
        visible_ok, visible_detail = check_widget_visibility(
            base_rt_prefix, iso_prefix, expected_width, expected_height, bx, by, bw, bh
        )
        report.add("IT-07", label, visible_ok, visible_detail)

    # ================= IT-01: component subset, 3 x 2 instances =================
    subset_ir = load_json(args.generated_root / "component_subset" / "ir.json")
    subset_screen = subset_ir["screens"][0]["root"]
    instance_ids = {f"{name}_{index}" for name in COMPONENTS for index in (1, 2)}
    present = {node_id for node_id in instance_ids if node_by_id(subset_screen, node_id) is not None}
    report.add("IT-01", "six instances in IR", present == instance_ids, f"{sorted(present)}")

    subset_c = "\n".join(
        path.read_text(encoding="utf-8", errors="ignore")
        for path in sorted((args.generated_root / "component_subset").glob("*.c"))
    )
    calls_ok = all(f"n__component_subset_{node_id}" in subset_c for node_id in instance_ids)
    overrides_ok = "Inst A" in subset_c and "Inst B" in subset_c and "21" in subset_c and "22" in subset_c
    events_ok = "LV_EVENT_CLICKED" in subset_c and "LV_EVENT_VALUE_CHANGED" in subset_c
    report.add("IT-01", "per-instance nodes, overrides, events, bindings",
               calls_ok and overrides_ok and events_ok,
               f"nodes={calls_ok} overrides={overrides_ok} events={events_ok}")

    subset_sample = args.work_dir / "samples" / "component_subset"
    subset_sample.mkdir(parents=True, exist_ok=True)
    subset_doc_path = args.generated_root / "component_subset_doc.json"
    shutil.copyfile(subset_doc_path, subset_sample / "root.json")
    subset_exe = args.build_dir / "jsonui_golden_component_subset"
    it01_rt_prefix = args.work_dir / "it01_runtime"
    it01_aot_prefix = args.work_dir / "it01_aot"
    subset_runtime = load_json(render(subset_exe, "runtime", it01_rt_prefix,
                                      subset_sample / "root.json", "component_subset", subset_sample, args.env))
    subset_aot = load_json(render(subset_exe, "aot", it01_aot_prefix, None, "component_subset", subset_sample, args.env))
    report.add("IT-01", "component subset framebuffer matches env geometry",
               verify_raw_geometry(it01_rt_prefix, expected_width, expected_height)
               and verify_raw_geometry(it01_aot_prefix, expected_width, expected_height),
               f"{expected_width}x{expected_height} rgb565 ({expected_width * expected_height * 2} bytes)")
    subset_diffs = compare_trees(subset_runtime, subset_aot, tolerance=TREE_TOLERANCE_PX)
    report.add("IT-01", "runtime vs AOT tree", not subset_diffs, f"tree_diffs={len(subset_diffs)}")
    subset_pixel, subset_total = raw_difference(Path(str(it01_rt_prefix) + ".raw"), Path(str(it01_aot_prefix) + ".raw"))
    report.add("IT-01", "runtime vs AOT pixel", subset_pixel / subset_total <= PIXEL_RATIO_MAX,
               f"pixel_diff={subset_pixel}/{subset_total}")

    # ============ IT-07: ui-studio Runtime ZIP -> export -> build & run ============
    export_leg(args, report, mutated_doc)

    # ============ IT-01: runtime event dispatch of the six instances ============
    dispatch_leg(args, report)

    results = {
        "status": report.status,
        "passed": report.passed,
        "env": args.env,
        "export_env": EXPORT_ENV,
        "rows": report.rows,
    }
    (args.work_dir / "it_acceptance_results.json").write_text(
        json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nIT-01/IT-07 D-side acceptance: {report.status} "
          f"({sum(1 for row in report.rows if row['status'] == 'PASS')}/{len(report.rows)})")
    print(f"results: {args.work_dir / 'it_acceptance_results.json'}")
    return report.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
