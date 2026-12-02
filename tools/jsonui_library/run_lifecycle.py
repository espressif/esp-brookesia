#!/usr/bin/env python3
"""MARS-7 / T4 reproducible 10-round lifecycle / no-leak check.

Generates the `control_center` AOT page (components + template + `flows/main.json`),
builds `tools/jsonui_library/host/lifecycle_test.cpp` and runs 10 create/destroy
rounds. Reports INCOMPLETE (rc 2) when the harness or a heap metric is missing;
never infers a PASS from skipped work.

Example:

  python3 tools/jsonui_library/run_lifecycle.py \
      --ir-dump build/tools/jsonui_codegen_host/jsonui_ir_dump
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = ROOT / "tools" / "jsonui_library"
COMPONENTS = ("button", "card", "climate_tile")
DEFAULT_ENV = "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default"


def default_lvgl_dir() -> Path:
    override = os.environ.get("JSONUI_LVGL_DIR")
    if override:
        return Path(override)
    return ROOT.parent / "esp-brookesia-toolkit" / "simulator" / "components" / "lvgl"


def build_document() -> dict:
    assets = [json.loads((LIBRARY / "components" / name / "root.json").read_text(encoding="utf-8")) for name in COMPONENTS]
    assets += json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
    for flow in sorted((LIBRARY / "flows").glob("*.json")):
        assets.append(json.loads(flow.read_text(encoding="utf-8")))
    return {"version": "0.1.1", "assets": assets}


def generate(generated: Path, ir_dump: Path, env: str) -> None:
    doc_path = generated.parent / "control_center_doc.json"
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_text(json.dumps(build_document()), encoding="utf-8")
    command = [
        sys.executable, "-m", "jsonui_codegen", "build",
        "--doc", str(doc_path), "--out", str(generated), "--name", "control_center",
        "--ir-dump", str(ir_dump), "--env", env,
    ]
    subprocess.run(command, cwd=ROOT, env={**os.environ, "PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")},
                   check=True, capture_output=True, text=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MARS-7 control_center 10-round lifecycle check")
    parser.add_argument("--generated-root", type=Path, default=ROOT / "build" / "generated")
    parser.add_argument("--build-dir", type=Path, default=None)
    parser.add_argument("--ir-dump", type=Path, default=ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump")
    parser.add_argument("--lvgl-dir", type=Path, default=default_lvgl_dir())
    parser.add_argument("--lv-conf", type=Path, default=ROOT / "tools" / "golden" / "host" / "lv_conf.h")
    parser.add_argument("--env", default=DEFAULT_ENV)
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument(
        "--sanitize", action=argparse.BooleanOptionalAction, default=True,
        help="build with AddressSanitizer so the live-heap metric is exact (default: on)",
    )
    args = parser.parse_args(argv)
    if args.build_dir is None:
        name = "jsonui_library_lifecycle_asan" if args.sanitize else "jsonui_library_lifecycle"
        args.build_dir = ROOT / "build" / "tools" / name

    if not args.ir_dump.is_file():
        print(f"INCOMPLETE: jsonui_ir_dump not built: {args.ir_dump}")
        return 2
    if not (args.lvgl_dir / "CMakeLists.txt").is_file():
        print(f"INCOMPLETE: LVGL tree not found: {args.lvgl_dir}")
        return 2

    generated = args.generated_root / "control_center"
    generate(generated, args.ir_dump, args.env)

    configure = [
        "cmake", "-S", str(LIBRARY / "host"), "-B", str(args.build_dir),
        f"-DCMAKE_BUILD_TYPE={'Debug' if args.sanitize else 'Release'}",
        f"-DBROOKESIA_LIFECYCLE_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_LIFECYCLE_LV_CONF={args.lv_conf}",
        f"-DBROOKESIA_LIFECYCLE_GENERATED_DIR={generated}",
    ]
    if args.sanitize:
        sanitizer = "-fsanitize=address -fno-omit-frame-pointer -g"
        configure += [
            f"-DCMAKE_C_FLAGS={sanitizer}",
            f"-DCMAKE_CXX_FLAGS={sanitizer}",
            "-DCMAKE_EXE_LINKER_FLAGS=-fsanitize=address",
        ]
    boost_root = os.environ.get("BOOST_ROOT", "/opt/boost-1.87")
    if Path(boost_root).is_dir():
        configure += [
            f"-DBOOST_ROOT={boost_root}", f"-DBoost_ROOT={boost_root}",
            f"-DCMAKE_PREFIX_PATH={boost_root}", "-DBoost_NO_SYSTEM_PATHS=ON",
        ]
    subprocess.run(configure, check=True, capture_output=True, text=True)
    subprocess.run(["cmake", "--build", str(args.build_dir), "--target", "jsonui_control_center_lifecycle",
                    "-j", str(args.jobs)], check=True, capture_output=True, text=True)

    binary = args.build_dir / "jsonui_control_center_lifecycle"
    if not binary.is_file():
        print(f"INCOMPLETE: lifecycle binary missing: {binary}")
        return 2
    run_env = dict(os.environ)
    if args.sanitize:
        run_env["ASAN_OPTIONS"] = "detect_leaks=1:abort_on_error=0"
    result = subprocess.run([str(binary)], capture_output=True, text=True, env=run_env)
    print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
