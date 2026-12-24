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
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
# A gate that reports missing data but exits 0 must not become PASS.  The exit
# code stays authoritative for FAIL; these markers downgrade a clean exit to
# INCOMPLETE so NO_DATA/SKIP can never be counted as a pass.
INCOMPLETE_MARKERS = re.compile(
    r"\[INCOMPLETE\]|\bNO_DATA\b|INCOMPLETE metric|\[SKIP\]|skipped=[1-9]\d*"
)
FAIL_MARKERS = re.compile(r"^\[FAIL\]", re.MULTILINE)
TOOLKIT = Path.home() / "sdk/code/open_source_release/code/esp-brookesia-toolkit/simulator"
SAMPLES = (
    "hello", "free_layout", "form", "list", "widgets", "image", "mixed", "font",
    "keyboard_layout", "component_gallery",
)


def run(command: list[str], cwd: Path = REPO_ROOT) -> None:
    print("+", " ".join(str(item) for item in command))
    subprocess.run(command, cwd=cwd, check=True)


# Host binaries that every merged Must owner contributes to the default gate.
# run_poc.py imports this tuple so the PoC/IT runner cannot drift from the
# aggregate gate.  app_model_no_aot_test is the T1 degraded-build contract
# (system_core compiled without the AOT runtime) and must fail the gate when
# the declared target is missing, never be skipped.
HOST_BINARIES = (
    "jsonui_multiple_test",
    "jsonui_screen_manager_test",
    "jsonui_screen_registry_test",
    "jsonui_interaction_test",
    "jsonui_live_preview_test",
    "jsonui_frame_view_test",
    "jsonui_keyboard_image_test",
    "jsonui_range_snap_test",
    "jsonui_binding_parity_test",
    "jsonui_resource_test",
    "heap_metric_criteria_test",
    "app_model_test",
    "app_model_no_aot_test",
)

# Super startup runtime is a separate build variant: it needs
# -DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON and a full brookesia_system_super build, so
# it is NOT part of the default gate and is requested with --super-startup.
SUPER_BUILD_DIR = "build/golden/host2-super"
SUPER_TEST = "super_startup_runtime_test"


def super_startup_commands(
    compiler_args: list[str],
    boost_args: list[str],
    lvgl_dir: str,
    lv_conf: str,
    *,
    build: bool = True,
) -> list[list[str]]:
    """Return the independent SUPER=ON configure/build/run sequence."""
    build_dir = REPO_ROOT / SUPER_BUILD_DIR
    commands: list[list[str]] = []
    if build:
        commands.extend([
            [
                "cmake", "-S", "tools/golden/host", "-B", SUPER_BUILD_DIR,
                "-DCMAKE_BUILD_TYPE=Release", *compiler_args, *boost_args,
                f"-DBROOKESIA_GOLDEN_LVGL_DIR={lvgl_dir}",
                f"-DBROOKESIA_GOLDEN_LV_CONF={lv_conf}",
                f"-DBROOKESIA_GOLDEN_SAMPLES={';'.join(SAMPLES)}",
                "-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON",
            ],
            ["cmake", "--build", SUPER_BUILD_DIR, "-j6", "--target", SUPER_TEST],
        ])
    commands.append([str(build_dir / SUPER_TEST)])
    return commands


def host_test_commands(
    lvgl_dir: str | None = None,
    lv_conf: str | None = None,
    subject_base: str = "master",
) -> list[list[str]]:
    """Return the post-build Host gate sequence for every merged Must owner."""
    build = REPO_ROOT / "build" / "golden" / "host2"
    binaries = HOST_BINARIES
    return [
        # Build+run T4's 10-round lifecycle harness first: the component-library
        # unittest skips when this harness is absent, and a skip is INCOMPLETE.
        [
            sys.executable, "tools/jsonui_library/run_lifecycle.py",
            "--generated-root", str(REPO_ROOT / "build/generated"),
            "--ir-dump", str(REPO_ROOT / "build/tools/jsonui_codegen_host/jsonui_ir_dump"),
            "--lvgl-dir", lvgl_dir or str(TOOLKIT / "components/lvgl"),
            "--lv-conf", lv_conf or str(REPO_ROOT / "tools/golden/host/lv_conf.h"),
        ],
        [sys.executable, "-m", "unittest", "discover", "-s", "tools/jsonui_codegen/tests", "-v"],
        [sys.executable, "-m", "unittest", "discover", "-s", "tools/verification/evidence/tests", "-v"],
        [sys.executable, "tools/golden/run_golden.py"],
        [sys.executable, "tools/golden/check_no_runtime_symbols.py"],
        [sys.executable, "tools/golden/check_mode_matrix.py"],
        *[[str(build / name)] for name in binaries],
        [sys.executable, "tools/verification/check_commit_subjects.py", "--self-test"],
        [sys.executable, "tools/verification/check_commit_subjects.py",
         "--branches", "HEAD", "--base", subject_base, "--require-range"],
    ]


def _is_unittest_runner(command: list[str]) -> bool:
    return any(item == "unittest" for item in command[1:3])


# Binaries whose clean exit is authoritative for INCOMPLETE (their output names
# the NO_DATA verdict as an assertion label instead of reporting missing data).
# heap_metric_criteria_test is a pure predicate unit test: it asserts that
# 0/0 becomes NO_DATA, so the literal token appears in a PASS line. Its exit
# code and its [FAIL] lines stay authoritative.
EXIT_CODE_ONLY_INCOMPLETE = {"heap_metric_criteria_test"}


def marker_verdict(command: list[str], output: str) -> str | None:
    """Downgrade a clean exit when the output still reports missing data.

    Test runners are only checked for skipped tests: the contract suites
    deliberately print ``[INCOMPLETE]`` fixtures, so their verdict comes from
    the exit code, never from marker text.
    """
    if _is_unittest_runner(command):
        return "INCOMPLETE" if re.search(r"skipped=[1-9]\d*", output) else None
    if FAIL_MARKERS.search(output):
        return "FAIL"
    if Path(str(command[0])).name not in EXIT_CODE_ONLY_INCOMPLETE:
        if INCOMPLETE_MARKERS.search(output):
            return "INCOMPLETE"
    return None


def run_gate_commands(
    commands: list[list[str]],
    cwd: Path = REPO_ROOT,
    log_dir: Path | None = None,
) -> int:
    """Run every post-build gate; code 2 is INCOMPLETE, not an exception."""
    returncodes: list[int] = []
    if log_dir is not None:
        # Stale logs from an earlier gate layout must not look like this run's
        # evidence (index-based names shift when a command is inserted).
        log_dir.mkdir(parents=True, exist_ok=True)
        for stale in log_dir.glob("*.log"):
            stale.unlink()
    for index, command in enumerate(commands):
        print("+", " ".join(str(item) for item in command), flush=True)
        executable = Path(str(command[0]))
        if executable.is_absolute() and not executable.is_file():
            # A declared target that was not produced is a broken build, not
            # missing data: fail the gate instead of silently skipping it.
            message = f"[FAIL] declared gate artifact is missing: {executable}\n"
            print(message, end="", file=sys.stderr)
            if log_dir is not None:
                log_dir.mkdir(parents=True, exist_ok=True)
                name = f"{index:02d}-{executable.name}.log"
                (log_dir / name).write_text(
                    "+ " + " ".join(str(item) for item in command) + "\n" + message,
                    encoding="utf-8",
                )
            returncodes.append(1)
            continue
        completed = subprocess.run(
            command, cwd=cwd, check=False, capture_output=True, text=True, errors="replace",
        )
        output = (completed.stdout or "") + (completed.stderr or "")
        print(output, end="", flush=True)
        if log_dir is not None:
            log_dir.mkdir(parents=True, exist_ok=True)
            name = f"{index:02d}-{Path(str(command[0])).name}.log"
            (log_dir / name).write_text(
                "+ " + " ".join(str(item) for item in command) + "\n" + output,
                encoding="utf-8",
            )
        code = completed.returncode
        verdict = marker_verdict(command, output) if code == 0 else None
        if verdict == "FAIL":
            print(f"[FAIL] gate output reports FAIL with a clean exit: {command[0]}", file=sys.stderr)
            code = 1
        elif verdict == "INCOMPLETE":
            print(f"[INCOMPLETE] gate output reports NO_DATA/SKIP with a clean exit: {command[0]}", file=sys.stderr)
            code = 2
        returncodes.append(code)
    if any(code not in (0, 2) for code in returncodes):
        print("=== host gates FAIL", file=sys.stderr)
        return 1
    if 2 in returncodes:
        print("=== host gates INCOMPLETE", file=sys.stderr)
        return 2
    print("=== host gates PASS")
    return 0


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
            "-DBROOKESIA_GOLDEN_SYSTEM_SUPER=ON variant (not part of the default gate)"
        ),
    )
    parser.add_argument(
        "--skip-super-build", action="store_true",
        help="reuse an existing build/golden/host2-super instead of configuring it",
    )
    parser.add_argument(
        "--subject-base", default="master",
        help="explicit baseline ref/SHA for the commit-subject gate "
             "(CI passes the PR target SHA; shallow history then fails closed)",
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

    status = run_gate_commands(
        host_test_commands(args.lvgl_dir, str(args.lv_conf), args.subject_base),
        log_dir=REPO_ROOT / "build" / "logs" / "gates",
    )
    if args.super_startup:
        super_status = run_gate_commands(
            super_startup_commands(
                compiler_args, boost_args, args.lvgl_dir, str(args.lv_conf),
                build=not args.skip_super_build,
            ),
            log_dir=REPO_ROOT / "build" / "logs" / "gates-super",
        )
        if super_status == 1 or status == 1:
            status = 1
        elif super_status == 2 or status == 2:
            status = 2
    return status


if __name__ == "__main__":
    env = os.environ.copy()
    env["PYTHONPATH"] = str(REPO_ROOT / "tools/jsonui_codegen")
    os.environ.update(env)
    sys.exit(main())
