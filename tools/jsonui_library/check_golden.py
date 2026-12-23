#!/usr/bin/env python3
"""MARS-7 / T4 reproducible tree + pixel golden check for the component library.

Renders `control_center` (+ migrated button/card/climate_tile) twice through the
existing host golden harness (`jsonui_golden_control_center`, B-owned tooling,
not modified here) and verifies, for BOTH comparisons:

  * tree:  ±1 px tolerance on coordinates, exact on everything else
  * pixel: RGB565 framebuffer byte-diff ratio <= 0.001

Comparisons:
  runtime vs AOT   (no stored baseline needed; mirrors run_golden.py)
  AOT vs stored    (`golden/pixel_control_center.raw` + `golden/tree_control_center_rendered.json`)

Build artifacts land under `build/`; nothing outside `tools/jsonui_library/` is
written in the source tree. No device access. SKIP/NO_DATA is reported as
INCOMPLETE and is NOT counted as PASS.

Requires a configured golden host build dir (`tools/golden/host`, sample
`control_center`) and `jsonui_ir_dump`. Example:

  python3 tools/jsonui_library/check_golden.py \
      --build-dir build/golden/host2 \
      --generated-root build/generated \
      --ir-dump build/tools/jsonui_codegen_host/jsonui_ir_dump
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = ROOT / "tools" / "jsonui_library"
COMPONENTS = ("button", "card", "climate_tile")
PIXEL_RATIO_MAX = 0.001
TREE_TOLERANCE_PX = 1

# Reuse the (B-owned) comparison helpers without modifying them.
sys.path.insert(0, str(ROOT / "tools" / "golden"))
from run_golden import compare_trees, raw_difference  # noqa: E402


def build_document() -> dict:
    assets = [json.loads((LIBRARY / "components" / name / "root.json").read_text(encoding="utf-8")) for name in COMPONENTS]
    assets += json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
    for flow in sorted((LIBRARY / "flows").glob("*.json")):
        assets.append(json.loads(flow.read_text(encoding="utf-8")))
    return {"version": "0.1.1", "assets": assets}


def generate(doc_path: Path, out_dir: Path, ir_dump: Path, env: str) -> None:
    command = [
        sys.executable, "-m", "jsonui_codegen", "build",
        "--doc", str(doc_path), "--out", str(out_dir), "--name", "control_center",
        "--ir-dump", str(ir_dump), "--env", env,
    ]
    subprocess.run(command, cwd=ROOT, env={"PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen"), **__import__("os").environ},
                   check=True, capture_output=True, text=True)


def parse_env_dimensions(env: str) -> tuple[int, int]:
    values: dict[str, str] = {}
    for entry in env.split(","):
        if "=" in entry:
            key, value = entry.split("=", 1)
            values[key.strip()] = value.strip()
    width = int(values["width"])
    height = int(values["height"])
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid env dimensions: {width}x{height}")
    return width, height


def verify_framebuffer_meta(prefix: Path, expected_width: int, expected_height: int, label: str) -> bool:
    meta_path = Path(str(prefix) + ".meta")
    raw_path = Path(str(prefix) + ".raw")
    meta: dict[str, str] = {}
    for line in meta_path.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            meta[key.strip()] = value.strip()
    expected_bytes = expected_width * expected_height * 2
    actual_bytes = raw_path.stat().st_size if raw_path.is_file() else -1
    ok = (
        meta.get("width") == str(expected_width)
        and meta.get("height") == str(expected_height)
        and meta.get("format") == "rgb565"
        and actual_bytes == expected_bytes
    )
    print(
        f"[{'PASS' if ok else 'FAIL'}] {label} framebuffer "
        f"{meta.get('width')}x{meta.get('height')} {meta.get('format')} bytes={actual_bytes} "
        f"(expected {expected_width}x{expected_height} rgb565 bytes={expected_bytes})"
    )
    return ok


def render(
    executable: Path,
    mode: str,
    out_prefix: Path,
    doc: Path | None,
    screen: str,
    asset_path: Path | None,
    env: str,
) -> None:
    command = [
        str(executable), "--mode", mode, "--screen", screen,
        "--out", str(out_prefix), "--env", env,
    ]
    if doc is not None:
        command += ["--doc", str(doc)]
    if asset_path is not None:
        command += ["--asset-path", str(asset_path)]
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def compare_tree(label: str, left_tree: object, right_tree: object) -> bool:
    tree_diffs = compare_trees(left_tree, right_tree, tolerance=TREE_TOLERANCE_PX)
    ok = not tree_diffs
    print(f"[{'PASS' if ok else 'FAIL'}] {label} tree_diffs={len(tree_diffs)}")
    for diff in tree_diffs[:8]:
        print(f"    {diff}")
    return ok


def compare_pixel(label: str, left_raw: Path, right_raw: Path) -> bool:
    differences, total = raw_difference(left_raw, right_raw)
    ratio = differences / total if total else 0.0
    ok = ratio <= PIXEL_RATIO_MAX
    print(f"[{'PASS' if ok else 'FAIL'}] {label} pixel_diff={differences}/{total} ({ratio:.6%})")
    return ok


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MARS-7 control_center tree/pixel golden")
    parser.add_argument("--build-dir", type=Path, default=ROOT / "build" / "golden" / "host2")
    parser.add_argument("--generated-root", type=Path, default=ROOT / "build" / "generated")
    parser.add_argument("--work-dir", type=Path, default=ROOT / "build" / "t4_golden")
    parser.add_argument("--ir-dump", type=Path, default=ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump")
    parser.add_argument("--env", default="width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default")
    args = parser.parse_args(argv)

    executable = args.build_dir / "jsonui_golden_control_center"
    if not executable.exists():
        print(f"INCOMPLETE: golden harness not built: {executable}")
        return 2
    if not args.ir_dump.exists():
        print(f"INCOMPLETE: jsonui_ir_dump not built: {args.ir_dump}")
        return 2

    args.work_dir.mkdir(parents=True, exist_ok=True)
    generated = args.generated_root / "control_center"
    doc_path = args.work_dir / "control_center_doc.json"
    doc_path.write_text(json.dumps(build_document()), encoding="utf-8")

    generate(doc_path, generated, args.ir_dump, args.env)
    subprocess.run(["cmake", "--build", str(args.build_dir), "-j6", "--target", "jsonui_golden_control_center"],
                   check=True, capture_output=True, text=True)

    ir = json.loads((generated / "ir.json").read_text(encoding="utf-8"))
    screen = ir["screens"][0]["id"]

    sample_root = args.work_dir / "samples" / "control_center"
    sample_root.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(doc_path, sample_root / "root.json")

    expected_width, expected_height = parse_env_dimensions(args.env)
    expected_bytes = expected_width * expected_height * 2
    runtime_prefix = args.work_dir / "control_center_runtime"
    aot_prefix = args.work_dir / "control_center_aot"
    render(executable, "runtime", runtime_prefix, sample_root / "root.json", screen, sample_root, args.env)
    render(executable, "aot", aot_prefix, None, screen, sample_root, args.env)

    runtime_tree = json.loads(Path(str(runtime_prefix) + ".json").read_text(encoding="utf-8"))
    aot_tree = json.loads(Path(str(aot_prefix) + ".json").read_text(encoding="utf-8"))
    runtime_raw = Path(str(runtime_prefix) + ".raw")
    aot_raw = Path(str(aot_prefix) + ".raw")

    stored_tree = json.loads((LIBRARY / "golden" / "tree_control_center_rendered.json").read_text(encoding="utf-8"))
    stored_raw = LIBRARY / "golden" / "pixel_control_center.raw"
    stored_size_ok = stored_raw.is_file() and stored_raw.stat().st_size == expected_bytes
    print(
        f"[{'PASS' if stored_size_ok else 'FAIL'}] stored pixel framebuffer "
        f"bytes={stored_raw.stat().st_size if stored_raw.is_file() else -1} "
        f"(expected {expected_width}x{expected_height} rgb565 bytes={expected_bytes})"
    )
    results = [
        verify_framebuffer_meta(runtime_prefix, expected_width, expected_height, "runtime"),
        verify_framebuffer_meta(aot_prefix, expected_width, expected_height, "AOT"),
        stored_size_ok,
        compare_tree("runtime vs AOT", runtime_tree, aot_tree),
        compare_pixel("runtime vs AOT", runtime_raw, aot_raw),
        compare_tree("AOT vs stored tree", stored_tree, aot_tree),
        compare_pixel("AOT vs stored pixel", stored_raw, aot_raw),
    ]
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
