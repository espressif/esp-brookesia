#!/usr/bin/env python3
"""Compare a screenshot baseline directory against actual screenshots.

This is a small wrapper around compare_screenshot.py so a screenshot baseline
can be used as a CI gate. Matching is done by relative PNG path. If
``--generate-baseline`` is given, RGB565 ``.raw``/``.meta`` pairs are first
converted into PNG baselines.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def convert_raw_frames(raw_dir: Path, output_dir: Path) -> list[Path]:
    """Convert RGB565 ``.raw``/``.meta`` pairs into PNG screenshots."""
    from screenshot_from_raw import parse_meta, rgb565_to_rgba, write_png

    output_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for raw in sorted(raw_dir.rglob("*.raw")):
        meta = raw.with_suffix(".meta")
        if not meta.is_file():
            continue
        relative = raw.relative_to(raw_dir).with_suffix(".png")
        output = output_dir / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        width, height, fmt = parse_meta(meta)
        if fmt != "rgb565":
            raise ValueError(f"unsupported raw format in {meta}: {fmt}")
        rgba = rgb565_to_rgba(raw.read_bytes(), width, height)
        write_png(output, width, height, rgba)
        written.append(output)
    return written


# Backwards-compatible alias used by the baseline bootstrap scripts/tests.
generate_baseline = convert_raw_frames


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline-dir", required=True)
    parser.add_argument("--actual-dir", required=True)
    parser.add_argument("--threshold", type=float, default=0.001)
    parser.add_argument("--report", help="write a combined JSON report")
    parser.add_argument(
        "--report-dir",
        default=str(ROOT / "build" / "screenshots" / "reports"),
        help="directory for per-frame JSON reports and visual diff PNGs",
    )
    parser.add_argument(
        "--generate-baseline",
        help="bootstrap PNG baselines from RGB565 raw/meta pairs (release-time only)",
    )
    parser.add_argument(
        "--generate-actual",
        help="convert the current run's RGB565 raw/meta pairs into actual PNGs first",
    )
    args = parser.parse_args()

    baseline_dir = Path(args.baseline_dir).resolve()
    actual_dir = Path(args.actual_dir).resolve()
    report_dir = Path(args.report_dir).resolve()
    report_dir.mkdir(parents=True, exist_ok=True)
    if args.generate_baseline:
        convert_raw_frames(Path(args.generate_baseline).resolve(), baseline_dir)
    generated_actuals: set[Path] | None = None
    if args.generate_actual:
        written_actuals = convert_raw_frames(Path(args.generate_actual).resolve(), actual_dir)
        generated_actuals = {path.resolve() for path in written_actuals}

    baseline_pngs = sorted(baseline_dir.rglob("*.png"))
    if not baseline_pngs:
        print(f"no baseline screenshots found in {baseline_dir}", file=sys.stderr)
        return 2

    missing: list[str] = []
    comparisons = []
    for expected in baseline_pngs:
        actual = actual_dir / expected.relative_to(baseline_dir)
        if not actual.is_file() or (
            generated_actuals is not None and actual.resolve() not in generated_actuals
        ):
            missing.append(expected.relative_to(baseline_dir).as_posix())
            continue
        relative = expected.relative_to(baseline_dir).with_suffix(".json")
        report_path = report_dir / relative
        diff_path = report_path.with_suffix(".diff.png")
        report_path.parent.mkdir(parents=True, exist_ok=True)
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "tools/golden/compare_screenshot.py"),
                "--expected", str(expected),
                "--actual", str(actual),
                "--threshold", str(args.threshold),
                "--report", str(report_path),
                "--diff", str(diff_path),
            ],
            cwd=ROOT,
            check=False,
        )
        comparisons.append({
            "expected": str(expected),
            "actual": str(actual),
            "report": str(report_path),
            "diff": str(diff_path),
            "returncode": result.returncode,
            "status": "PASS" if result.returncode == 0 else "FAIL",
        })

    report = {
        "schema": "screenshot-gate-report/1",
        "baseline_dir": str(baseline_dir),
        "actual_dir": str(actual_dir),
        "threshold": args.threshold,
        "comparisons": comparisons,
        "missing": missing,
        "status": "PASS" if not missing and all(c["returncode"] == 0 for c in comparisons) else "FAIL",
    }
    if args.report:
        report_path = Path(args.report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    for comparison in comparisons:
        print(f"[{comparison['status']}] {comparison['expected']}")
    for item in missing:
        print(f"[MISSING] {item}")
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
