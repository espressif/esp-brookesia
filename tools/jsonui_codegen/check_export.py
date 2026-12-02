#!/usr/bin/env python3
"""Batch export gate for E3-c/E4-b-1.

For each sample this script:
  1. exports a complete native project through `jsonui_codegen export`;
  2. compares the exported generated C with a direct `jsonui_codegen build`;
  3. builds and runs the exported host smoke target;
  4. builds and runs data-driven interaction scenarios;
  5. checks the linked host binary for JSON runtime symbols.
"""

from __future__ import annotations

import argparse
import filecmp
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CODEGEN_ROOT = ROOT / "tools" / "jsonui_codegen"
DEFAULT_SAMPLES = "hello,form,list,widgets,mixed"
SAFE_SAMPLES = {"hello", "form", "list", "widgets", "mixed"}
DEFAULT_INTERACTION_SAMPLES = "hello,form,list,widgets"


def run(command: list[str], *, cwd: Path = ROOT, env: dict[str, str] | None = None) -> int:
    print("+", " ".join(str(item) for item in command), flush=True)
    result = subprocess.run(command, cwd=cwd, env=env, check=False)
    return result.returncode


def codegen_env() -> dict[str, str]:
    environment = os.environ.copy()
    environment["PYTHONPATH"] = str(CODEGEN_ROOT)
    return environment


def build_baseline(sample: str, out: Path) -> bool:
    doc = CODEGEN_ROOT / "samples" / sample / "root.json"
    if out.exists():
        shutil.rmtree(out)
    command = [
        sys.executable, "-m", "jsonui_codegen", "build",
        "--doc", str(doc),
        "--out", str(out),
        "--name", sample,
    ]
    font_set = doc.parent / "fontSet.json"
    if font_set.is_file():
        command += ["--font-set", str(font_set)]
    return run(command, env=codegen_env()) == 0


def compare_generated(expected: Path, actual: Path) -> list[str]:
    differences: list[str] = []
    expected_files = {
        path.relative_to(expected): path
        for path in expected.rglob("*")
        if path.is_file() and path.name != "ui_handlers.c"
    }
    actual_files = {
        path.relative_to(actual): path
        for path in actual.rglob("*")
        if path.is_file() and path.name != "ui_handlers.c"
    }
    for relative in sorted(set(expected_files) | set(actual_files)):
        if relative not in expected_files:
            differences.append(f"only in export: {relative}")
        elif relative not in actual_files:
            differences.append(f"only in baseline: {relative}")
        elif not filecmp.cmp(expected_files[relative], actual_files[relative], shallow=False):
            differences.append(f"content differs: {relative}")
    return differences


def cmake_arguments(args: argparse.Namespace) -> list[str]:
    result = [
        f"-DCMAKE_C_COMPILER={args.cc}",
        f"-DCMAKE_CXX_COMPILER={args.cxx}",
        f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
    ]
    if not args.system_boost:
        result += [
            f"-DBOOST_ROOT={args.boost_root}",
            f"-DBoost_ROOT={args.boost_root}",
            f"-DCMAKE_PREFIX_PATH={args.boost_root}",
            "-DBoost_NO_SYSTEM_PATHS=ON",
        ]
    return result


def build_host(project: Path, sample: str, args: argparse.Namespace) -> Path | None:
    build = project / "host" / "build"
    configure = [
        "cmake", "-S", str(project / "host"), "-B", str(build),
        "-DCMAKE_BUILD_TYPE=Release", *cmake_arguments(args),
    ]
    if run(configure) != 0:
        return None
    if run(["cmake", "--build", str(build), "--target", f"{sample}_host", "-j", str(args.jobs)]) != 0:
        return None
    binary = build / f"{sample}_host"
    return binary if binary.is_file() else None


def build_interaction(project: Path, sample: str, args: argparse.Namespace) -> Path | None:
    build = project / "host" / "build"
    target = f"{sample}_interaction"
    if run(["cmake", "--build", str(build), "--target", target, "-j", str(args.jobs)]) != 0:
        return None
    binary = build / target
    return binary if binary.is_file() else None


BOARD_TARGETS = {
    "esp32_p4x_function_ev": "esp32p4",
    "esp32_s31_korvo1": "esp32s31",
}


def build_device_interaction(
    project: Path, sample: str, args: argparse.Namespace
) -> tuple[Path | None, str]:
    """Compile the exported interaction firmware with ESP-IDF.

    Returns (elf path or None, human-readable failure reason)."""
    if not args.idf_path:
        return None, "device build requires --idf-path"
    script = project / "build-interaction.sh"
    if not script.is_file():
        return None, "exported project has no build-interaction.sh"
    env = os.environ.copy()
    env["IDF_PATH"] = args.idf_path
    env["IDF_TARGET"] = BOARD_TARGETS.get(args.board, "esp32s31")
    if run(["bash", str(script)], env=env) != 0:
        return None, "idf.py build failed"
    elf = project / "idf" / "build-interaction" / f"{sample}.elf"
    if not elf.is_file():
        return None, f"expected elf missing: {elf}"
    return elf, ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", default=DEFAULT_SAMPLES)
    parser.add_argument(
        "--interaction-samples",
        default=DEFAULT_INTERACTION_SAMPLES,
        help="comma-separated subset of --samples to run scripted interactions on",
    )
    parser.add_argument("--out", default=str(ROOT / "build" / "export" / "gate"))
    parser.add_argument("--board", default="esp32_p4x_function_ev")
    parser.add_argument("--repo-root", default=str(ROOT))
    parser.add_argument("--cc", default=os.environ.get("CC", "gcc-13"))
    parser.add_argument("--cxx", default=os.environ.get("CXX", "g++-13"))
    parser.add_argument("--boost-root", default=os.environ.get("BOOST_ROOT", "/opt/boost-1.87"))
    parser.add_argument("--system-boost", action="store_true")
    parser.add_argument(
        "--lvgl-dir",
        default=os.environ.get(
            "JSONUI_LVGL_DIR",
            str(ROOT.parent / "esp-brookesia-toolkit" / "simulator" / "components" / "lvgl"),
        ),
    )
    parser.add_argument(
        "--lv-conf",
        default=os.environ.get("JSONUI_LV_CONF", str(ROOT / "tools" / "golden" / "host" / "lv_conf.h")),
    )
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument(
        "--device-build", action="store_true",
        help="also compile the exported interaction firmware with ESP-IDF and run the nm ban",
    )
    parser.add_argument(
        "--idf-path",
        default=os.environ.get("IDF_PATH", "/home/madcow/sdk/code/open_source_release/esp-idf"),
    )
    parser.add_argument(
        "--repeatability", action="store_true",
        help="export every sample a second time and require byte-identical "
             "generated output and export manifests",
    )
    parser.add_argument(
        "--report", default=None,
        help="write a unified JSON report of every check to this path",
    )
    parser.add_argument("--skip-compare", action="store_true")
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument("--skip-run", action="store_true")
    parser.add_argument("--skip-nm", action="store_true")
    parser.add_argument("--run-a-b", action="store_true", help="run host golden A/B first")
    args = parser.parse_args(argv)

    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    unknown = [sample for sample in samples if sample not in SAFE_SAMPLES]
    if unknown:
        print(f"unsupported export-gate sample(s): {', '.join(unknown)}", file=sys.stderr)
        print(f"supported: {', '.join(sorted(SAFE_SAMPLES))}", file=sys.stderr)
        return 2

    interaction_samples = [
        item.strip() for item in args.interaction_samples.split(",") if item.strip()
    ]
    unsupported_interaction = [
        sample for sample in interaction_samples if sample not in SAFE_SAMPLES
    ]
    if unsupported_interaction:
        print(
            f"unsupported interaction sample(s): {', '.join(unsupported_interaction)}",
            file=sys.stderr,
        )
        print(f"supported: {', '.join(sorted(SAFE_SAMPLES))}", file=sys.stderr)
        return 2
    missing_scenario = [
        sample for sample in interaction_samples
        if not (CODEGEN_ROOT / "samples" / sample / "interactions.json").is_file()
    ]
    if missing_scenario:
        print(
            "missing interaction scenario for sample(s): "
            f"{', '.join(missing_scenario)}",
            file=sys.stderr,
        )
        return 2
    missing_interaction = [
        sample for sample in interaction_samples if sample not in samples
    ]
    if missing_interaction:
        print(
            "interaction sample(s) not in --samples: "
            f"{', '.join(missing_interaction)}",
            file=sys.stderr,
        )
        return 2

    if args.run_a_b:
        if run([sys.executable, "tools/golden/run_golden.py", "--samples", ",".join(samples)]) != 0:
            print("[FAIL] host A/B golden", file=sys.stderr)
            return 1

    out_root = Path(args.out)
    baseline_root = out_root / "baseline"
    out_root.mkdir(parents=True, exist_ok=True)
    failures: list[str] = []
    report: dict = {
        "schema": "export-gate-report/1",
        "board": args.board,
        "samples": {},
        "device_build": args.device_build,
        "repeatability": args.repeatability,
    }

    def record(sample: str, check: str, ok: bool, detail: str = "") -> None:
        report["samples"].setdefault(sample, []).append(
            {"check": check, "status": "PASS" if ok else "FAIL", "detail": detail}
        )

    from jsonui_codegen.export_project import export_project

    for sample in samples:
        doc = CODEGEN_ROOT / "samples" / sample / "root.json"
        project = out_root / sample
        baseline = baseline_root / sample

        print(f"=== export gate: {sample}", flush=True)
        if not args.skip_compare:
            if not build_baseline(sample, baseline):
                failures.append(f"{sample}: baseline codegen")
                continue

        try:
            export_project(
                doc,
                project,
                name=sample,
                board=args.board,
                repo=Path(args.repo_root),
                force=True,
            )
        except Exception as error:
            failures.append(f"{sample}: export failed ({error})")
            record(sample, "export", False, str(error))
            print(f"[FAIL] {sample}: export failed: {error}", file=sys.stderr)
            continue
        record(sample, "export", True)
        if not args.skip_compare:
            differences = compare_generated(baseline, project / "generated")
            if differences:
                failures.append(f"{sample}: generated C differs ({len(differences)})")
                record(sample, "generated_matches_codegen", False, "; ".join(differences[:4]))
                for difference in differences[:8]:
                    print(f"    {difference}")
            else:
                record(sample, "generated_matches_codegen", True)
                print(f"[PASS] {sample}: exported generated C matches direct codegen")

        if args.repeatability:
            repeat_project = out_root / f"{sample}-repeat"
            try:
                export_project(
                    doc,
                    repeat_project,
                    name=sample,
                    board=args.board,
                    repo=Path(args.repo_root),
                    force=True,
                )
            except Exception as error:
                failures.append(f"{sample}: repeat export failed ({error})")
                record(sample, "repeat_export", False, str(error))
            else:
                manifest_name = "export-manifest.json"
                first = (project / manifest_name).read_text(encoding="utf-8")
                second = (repeat_project / manifest_name).read_text(encoding="utf-8")
                differences = compare_generated(project / "generated", repeat_project / "generated")
                if first != second or differences:
                    detail = "manifest differs" if first != second else "; ".join(differences[:4])
                    failures.append(f"{sample}: repeat export not identical ({detail})")
                    record(sample, "repeat_export_identical", False, detail)
                    print(f"[FAIL] {sample}: repeat export not identical: {detail}", file=sys.stderr)
                else:
                    record(sample, "repeat_export_identical", True)
                    print(f"[PASS] {sample}: repeat export byte-identical")

        if args.skip_build:
            continue
        binary = build_host(project, sample, args)
        if binary is None:
            failures.append(f"{sample}: host build")
            record(sample, "host_build", False)
            continue
        record(sample, "host_build", True, str(binary))
        print(f"[PASS] {sample}: host build -> {binary}")
        if not args.skip_run:
            result = subprocess.run([str(binary)], check=False, capture_output=True, text=True)
            if result.returncode != 0:
                failures.append(f"{sample}: host run exited {result.returncode}")
                record(sample, "host_run", False, result.stderr[-200:])
                print(result.stdout, end="")
                print(result.stderr, end="", file=sys.stderr)
            else:
                record(sample, "host_run", True)
                print(f"[PASS] {sample}: host run")

        if sample in interaction_samples:
            interaction_binary = build_interaction(project, sample, args)
            if interaction_binary is None:
                failures.append(f"{sample}: interaction build")
                record(sample, "interaction_build", False)
            else:
                record(sample, "interaction_build", True, str(interaction_binary))
                print(f"[PASS] {sample}: interaction build -> {interaction_binary}")
                if not args.skip_run:
                    result = subprocess.run(
                        [str(interaction_binary), sample],
                        check=False,
                        capture_output=True,
                        text=True,
                    )
                    if result.returncode != 0:
                        failures.append(f"{sample}: interaction exited {result.returncode}")
                        record(sample, "interaction_run", False, result.stderr[-200:])
                        print(result.stdout, end="")
                        print(result.stderr, end="", file=sys.stderr)
                    else:
                        record(sample, "interaction_run", True)
                        print(f"[PASS] {sample}: interaction")

        if not args.skip_nm:
            check = run([
                sys.executable, "tools/golden/check_no_runtime_symbols.py",
                "--elf", str(binary),
            ])
            record(sample, "host_nm_ban", check == 0)
            if check != 0:
                failures.append(f"{sample}: runtime symbol check")

        if args.device_build and sample in interaction_samples:
            device_elf, reason = build_device_interaction(project, sample, args)
            if device_elf is None:
                failures.append(f"{sample}: device interaction build ({reason})")
                record(sample, "device_interaction_build", False, reason)
            else:
                record(sample, "device_interaction_build", True, str(device_elf))
                print(f"[PASS] {sample}: device interaction build -> {device_elf}")
                if not args.skip_nm:
                    check = run([
                        sys.executable, "tools/golden/check_no_runtime_symbols.py",
                        "--elf", str(device_elf),
                    ])
                    record(sample, "device_nm_ban", check == 0)
                    if check != 0:
                        failures.append(f"{sample}: device runtime symbol check")
                    else:
                        print(f"[PASS] {sample}: device elf has no JSON runtime symbols")

    if args.report:
        report["failures"] = failures
        report["status"] = "PASS" if not failures else "FAIL"
        report_path = Path(args.report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(f"report written: {report_path}")

    if failures:
        print("=== export gate FAILED", file=sys.stderr)
        for failure in failures:
            print(f"  - {failure}", file=sys.stderr)
        return 1
    print("=== export gate PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
