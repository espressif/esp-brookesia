#!/usr/bin/env python3
"""Build the super product-shell firmware and run the nm mode check.

The super shell carries the FULL JSON UI runtime with the native built-in
Settings/App Store/Files apps. After the build, check_firmware_modes.py verifies
the linked runtime symbols.
"""

from __future__ import annotations

import argparse
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

BUILDS = [
    ("super", ROOT / "examples/system/super", ROOT / "examples/system/super/build"),
]

CLEAN_DIRS = [
    ROOT / "examples/system/super/build",
]


def make_builder(idf_path: str | None):
    build_env = {**os.environ, "IDF_TARGET": "esp32p4"}
    if idf_path and (Path(idf_path) / "export.sh").is_file():
        export = shlex.quote(str(Path(idf_path) / "export.sh"))

        def build(cwd: Path, build_dir: Path, extra: list[str]) -> None:
            args = " ".join(shlex.quote(item) for item in [*extra, "build"])
            command = (
                f"source {export} >/dev/null 2>&1 && "
                f"idf.py -B {shlex.quote(str(build_dir))} {args}"
            )
            print(f"+ (idf) {command}  [cwd={cwd}]", flush=True)
            subprocess.run(["bash", "-lc", command], cwd=cwd, env=build_env, check=True)

        return build

    idf = shutil.which("idf.py")
    if idf is None:
        raise SystemExit("idf.py not found; set IDF_PATH or pass --idf-path")

    def build(cwd: Path, build_dir: Path, extra: list[str]) -> None:
        command = [idf, "-B", str(build_dir), *extra, "build"]
        print(f"+ {shlex.join(command)}  [cwd={cwd}]", flush=True)
        subprocess.run(command, cwd=cwd, env=build_env, check=True)

    return build


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH"))
    parser.add_argument("--clean", action="store_true", help="remove the matrix build directories first")
    parser.add_argument("--skip-check", action="store_true", help="only build, do not run nm checks")
    args = parser.parse_args(argv)

    if args.clean:
        for path in CLEAN_DIRS:
            if path.exists():
                print(f"removing {path}", flush=True)
                shutil.rmtree(path)

    build = make_builder(args.idf_path)

    for name, cwd, build_dir in BUILDS:
        print(f"=== {name}", flush=True)
        build(cwd, build_dir, [])

    if not args.skip_check:
        print("=== firmware mode check", flush=True)
        subprocess.run(
            [sys.executable, "tools/golden/check_firmware_modes.py"],
            cwd=ROOT,
            check=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
