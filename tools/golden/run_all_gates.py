#!/usr/bin/env python3
"""Run all JSON UI AOT host gates (G1-G8).

The defaults match the local development environment. CI overrides the compiler,
Boost and LVGL locations:

  python3 tools/golden/run_all_gates.py --system-boost \
      --lvgl-dir "$RUNNER_TEMP/lvgl" \
      --lv-conf "$GITHUB_WORKSPACE/tools/golden/host/lv_conf.h"
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TOOLKIT = Path.home() / "sdk/code/open_source_release/code/esp-brookesia-toolkit/simulator"
SAMPLES = (
    "hello", "free_layout", "form", "list", "widgets", "image", "mixed", "font",
    "keyboard_layout", "component_gallery",
)
SUPER_BUILD_DIR = "build/golden/host2-super"
SUPER_TEST = "super_startup_runtime_test"


def run(command: list[str], cwd: Path = REPO_ROOT) -> None:
    print("+", " ".join(str(item) for item in command))
    subprocess.run(command, cwd=cwd, check=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run JSON UI AOT host gates")
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument("--cc", default=os.environ.get("CC", "gcc-13"))
    parser.add_argument("--cxx", default=os.environ.get("CXX", "g++-13"))
    parser.add_argument("--boost-root", default=os.environ.get("BOOST_ROOT", "/opt/boost-1.87"))
    parser.add_argument("--system-boost", action="store_true",
                        help="omit BOOST_ROOT/Boost_NO_SYSTEM_PATHS and use the system Boost")
    parser.add_argument("--lvgl-dir", default=os.environ.get(
        "JSONUI_LVGL_DIR", str(TOOLKIT / "components/lvgl")))
    parser.add_argument("--lv-conf", default=os.environ.get(
        "JSONUI_LV_CONF", str(REPO_ROOT / "tools/golden/host/lv_conf.h")))
    parser.add_argument(
        "--super-startup", action="store_true",
        help=(
            "also build/run super_startup_runtime_test in the independent "
            "-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON variant"
        ),
    )
    parser.add_argument(
        "--skip-super-build", action="store_true",
        help="reuse an existing build/golden/host2-super instead of configuring it",
    )
    args = parser.parse_args(argv)

    compiler_args = [
        f"-DCMAKE_C_COMPILER={args.cc}",
        f"-DCMAKE_CXX_COMPILER={args.cxx}",
    ]
    if args.system_boost:
        boost_args: list[str] = []
    else:
        boost_args = [
            f"-DBOOST_ROOT={args.boost_root}",
            f"-DBoost_ROOT={args.boost_root}",
            f"-DCMAKE_PREFIX_PATH={args.boost_root}",
            "-DBoost_NO_SYSTEM_PATHS=ON",
        ]

    if not args.skip_build:
        run([
            "cmake", "-S", "tools/jsonui_codegen/host", "-B", "build/tools/jsonui_codegen_host",
            "-DCMAKE_BUILD_TYPE=Release", *compiler_args, *boost_args,
        ])
        run(["cmake", "--build", "build/tools/jsonui_codegen_host", "-j6"])
        for sample in SAMPLES:
            command = [
                sys.executable, "-m", "jsonui_codegen", "build",
                "--doc", f"tools/jsonui_codegen/samples/{sample}/root.json",
                "--out", f"build/generated/{sample}",
                "--name", sample,
                "--ir-dump", "build/tools/jsonui_codegen_host/jsonui_ir_dump",
            ]
            font_set = REPO_ROOT / "tools/jsonui_codegen/samples" / sample / "fontSet.json"
            if font_set.exists():
                command += ["--font-set", str(font_set)]
            run(command)
        run([
            "cmake", "-S", "tools/golden/host", "-B", "build/golden/host2",
            "-DCMAKE_BUILD_TYPE=Release", *compiler_args, *boost_args,
            f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
            f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
            f"-DBROOKESIA_GOLDEN_SAMPLES={';'.join(SAMPLES)}",
        ])
        run(["cmake", "--build", "build/golden/host2", "-j6"])
        for sample in SAMPLES:
            run([
                "cmake", "--build", "build/golden/host2", "-j6",
                "--target", f"jsonui_aot_only_{sample}",
            ])

    run([sys.executable, "-m", "unittest", "discover", "-s", "tools/jsonui_codegen/tests", "-v"])
    run([sys.executable, "tools/golden/run_golden.py"])
    run([sys.executable, "tools/golden/check_no_runtime_symbols.py"])
    run([sys.executable, "tools/golden/check_mode_matrix.py"])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_multiple_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_screen_manager_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_screen_registry_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_interaction_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_live_preview_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_frame_view_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_keyboard_image_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_range_snap_test")])
    run([str(REPO_ROOT / "build/golden/host2/jsonui_binding_parity_test")])
    run([str(REPO_ROOT / "build/golden/host2/app_model_test")])
    run([str(REPO_ROOT / "build/golden/host2/app_model_no_aot_test")])
    run([sys.executable, "tools/verification/check_commit_subjects.py", "--self-test"])
    run([sys.executable, "tools/verification/check_commit_subjects.py",
         "--branches", "HEAD", "--base", "master"])
    if args.super_startup:
        if not args.skip_super_build:
            run([
                "cmake", "-S", "tools/golden/host", "-B", SUPER_BUILD_DIR,
                "-DCMAKE_BUILD_TYPE=Release", *compiler_args, *boost_args,
                f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
                f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
                f"-DBROOKESIA_GOLDEN_SAMPLES={';'.join(SAMPLES)}",
                "-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON",
            ])
            run(["cmake", "--build", SUPER_BUILD_DIR, "-j6", "--target", SUPER_TEST])
        run([str(REPO_ROOT / SUPER_BUILD_DIR / SUPER_TEST)])
    return 0


if __name__ == "__main__":
    env = os.environ.copy()
    env["PYTHONPATH"] = str(REPO_ROOT / "tools/jsonui_codegen")
    os.environ.update(env)
    sys.exit(main())
