#!/usr/bin/env python3
"""MARS-7 / T4 standalone ESP-IDF build for the component library.

Exports `control_center` (+ button/card/climate_tile + `flows/main.json`) as a
complete native project and runs the exported `build.sh` (`idf.py build`).
This is a compile-only check: no flash, no device, no erase.

Reports INCOMPLETE (rc 2) when ESP-IDF or the exported project is unavailable;
never turns a skipped build into a PASS.

Example:

  python3 tools/jsonui_library/check_idf_build.py \
      --idf-path /path/to/esp-idf \
      --board esp32_p4x_function_ev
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
BOARD_TARGETS = {
    "esp32_p4x_function_ev": "esp32p4",
    "esp32_s31_korvo1": "esp32s31",
}


def build_document() -> dict:
    assets = [json.loads((LIBRARY / "components" / name / "root.json").read_text(encoding="utf-8")) for name in COMPONENTS]
    assets += json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
    for flow in sorted((LIBRARY / "flows").glob("*.json")):
        assets.append(json.loads(flow.read_text(encoding="utf-8")))
    return {"version": "0.1.1", "assets": assets}


def export_project(out: Path, board: str, env: str) -> None:
    doc_path = out.parent / "control_center_idf_doc.json"
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_text(json.dumps(build_document()), encoding="utf-8")
    command = [
        sys.executable, "-m", "jsonui_codegen", "export",
        "--doc", str(doc_path), "--out", str(out), "--name", "control_center",
        "--board", board, "--repo-root", str(ROOT), "--env", env, "--force",
    ]
    subprocess.run(command, cwd=ROOT, env={**os.environ, "PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")},
                   check=True, capture_output=True, text=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MARS-7 standalone idf.py build for the component library")
    parser.add_argument("--out", type=Path, default=ROOT / "build" / "t4_idf")
    parser.add_argument("--board", default="esp32_p4x_function_ev", choices=sorted(BOARD_TARGETS))
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH", "/home/madcow/sdk/test/esp-idf"))
    parser.add_argument("--env", default=DEFAULT_ENV)
    args = parser.parse_args(argv)

    idf_path = Path(args.idf_path)
    if not (idf_path / "export.sh").is_file():
        print(f"INCOMPLETE: ESP-IDF export.sh not found under {idf_path}")
        return 2
    if not shutil.which("bash"):
        print("INCOMPLETE: bash not available")
        return 2

    export_project(args.out, args.board, args.env)
    target = BOARD_TARGETS[args.board]
    script = args.out / "build.sh"
    if not script.is_file():
        print(f"INCOMPLETE: exported project has no build.sh: {args.out}")
        return 2

    command = (
        f"source {idf_path / 'export.sh'} >/dev/null 2>&1 && "
        f"IDF_TARGET={target} BOARD={args.board} ./build.sh"
    )
    result = subprocess.run(["bash", "-lc", command], cwd=args.out, capture_output=True, text=True)
    if result.stdout:
        print(result.stdout, end="")
    if result.stderr:
        print(result.stderr, end="", file=sys.stderr)

    elf = args.out / "idf" / "build" / "control_center.elf"
    if result.returncode != 0:
        print(f"FAIL: idf.py build rc={result.returncode}")
        return 1
    if not elf.is_file():
        print(f"INCOMPLETE: build rc=0 but expected elf missing: {elf}")
        return 2
    print(f"PASS: standalone idf.py build ({args.board}/{target}) -> {elf}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
