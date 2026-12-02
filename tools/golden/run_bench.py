#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Build and run the host performance bench for the golden samples.

Observational only: the report records p50/p90/min/max/mean in microseconds
for the AOT page-create caliber and the runtime load-to-first-frame caliber.
No threshold gate is applied; trends are compared across runs by CI artifacts.

Example:

    python3 tools/golden/run_bench.py \
        --build-dir build/golden/host2 \
        --samples hello,widgets \
        --report build/verification/perf-report.json
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SAMPLES = "hello,widgets"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-dir", default=str(REPO_ROOT / "build" / "golden" / "host2"))
    parser.add_argument("--samples", default=DEFAULT_SAMPLES)
    parser.add_argument("--report", default=str(REPO_ROOT / "build" / "verification" / "perf-report.json"))
    parser.add_argument("--iterations", type=int, default=50)
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument("--cc", default="gcc-13")
    parser.add_argument("--cxx", default="g++-13")
    parser.add_argument("--boost-root", default="/opt/boost-1.87")
    parser.add_argument("--system-boost", action="store_true")
    parser.add_argument("--lvgl-dir", default=str(REPO_ROOT.parent / "esp-brookesia-toolkit" / "simulator" / "components" / "lvgl"))
    parser.add_argument("--lv-conf", default=str(REPO_ROOT / "tools" / "golden" / "host" / "lv_conf.h"))
    return parser.parse_args()


def configure(build_dir: Path, args: argparse.Namespace) -> None:
    """Configure the golden host build directory if it does not exist yet."""
    if (build_dir / "CMakeCache.txt").is_file():
        return
    compiler_args = [f"-DCMAKE_C_COMPILER={args.cc}", f"-DCMAKE_CXX_COMPILER={args.cxx}"]
    # With --system-boost the system Boost install is found by default, so no
    # Boost hint flags are passed (mirrors run_all_gates.py).
    boost_args = [] if args.system_boost else [
        f"-DBOOST_ROOT={args.boost_root}",
        f"-DBoost_ROOT={args.boost_root}",
        f"-DCMAKE_PREFIX_PATH={args.boost_root}",
        "-DBoost_NO_SYSTEM_PATHS=ON",
    ]
    command = [
        "cmake", "-S", "tools/golden/host", "-B", str(build_dir),
        "-DCMAKE_BUILD_TYPE=Release", *compiler_args, *boost_args,
        f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
        f"-DBROOKESIA_GOLDEN_GENERATED_ROOT={REPO_ROOT / 'build' / 'generated'}",
    ]
    print("+ configure:", " ".join(command), flush=True)
    subprocess.run(command, cwd=REPO_ROOT, check=True)


def main() -> int:
    args = parse_args()
    build_dir = Path(args.build_dir)
    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    if not samples:
        print("error: no samples requested", file=sys.stderr)
        return 1

    configure(build_dir, args)
    targets = [f"jsonui_bench_{sample}" for sample in samples]
    subprocess.run(
        ["cmake", "--build", str(build_dir), f"-j{args.jobs}", "--target", *targets],
        cwd=REPO_ROOT,
        check=True,
    )

    entries: list[dict] = []
    for sample in samples:
        doc = REPO_ROOT / "tools" / "jsonui_codegen" / "samples" / sample / "root.json"
        for mode in ("aot", "runtime"):
            command = [
                str(build_dir / f"jsonui_bench_{sample}"),
                "--mode", mode,
                "--screen", sample,
                "--sample", sample,
                "--iterations", str(args.iterations),
            ]
            if mode == "runtime":
                command += ["--doc", str(doc)]
            print("+ bench:", " ".join(command), flush=True)
            result = subprocess.run(command, cwd=REPO_ROOT, capture_output=True, text=True)
            if result.returncode != 0:
                print(result.stderr, file=sys.stderr)
                print(f"error: bench {sample}/{mode} failed", file=sys.stderr)
                return 1
            line = result.stdout.strip().splitlines()[-1]
            entries.append(json.loads(line))

    report = {"schema": "jsonui-perf-report/1", "entries": entries}
    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    for entry in entries:
        print(
            f"[bench] {entry['sample']}/{entry['mode']}: "
            f"p50={entry['p50']:.0f}us p90={entry['p90']:.0f}us "
            f"(n={entry['iterations']})"
        )
    print(f"perf report: {report_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
