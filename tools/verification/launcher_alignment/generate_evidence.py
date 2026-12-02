#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Generate the native mode-B Launcher T3 external inputs on host (Agent A / T1).

Produces, inside the evidence directory:

  * ``manifest.json`` — ``jsonui-native-launcher-alignment/1`` with the three
    tools/jsonui_codegen/targets geometries, the commit the evidence was built
    from, a build id and content-hashed layout dump / build config paths;
  * ``<target>.layout_dump.txt`` — the real ModeBLauncherApp home page layout
    tree at that geometry (LVGL, host);
  * ``<target>.build_config.txt`` — the build config the dump was generated with;
  * ``probe/lvgl-probe.log`` + ``probe/lvgl-probe-report.json`` — the
    ``LVGL_PROBE ... monitor=counting round=<n>`` per-round before/after
    snapshots across the start/stop life cycle and the fail-closed judge report;
  * ``allocator-selftest/selftest.log`` — the counting allocator's own contract
    test (``malloc -> realloc grow/shrink -> free`` returns ``used_cnt`` and the
    byte counters to baseline).

Nothing here touches a device, a serial port or firmware flashing.

Usage::

    python3 tools/verification/launcher_alignment/generate_evidence.py \
        --binary build/native_launcher_evidence
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[2]
TARGETS = ("480x480", "800x480", "1024x600")
SCHEMA = "jsonui-native-launcher-alignment/1"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def git_head() -> str:
    result = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise SystemExit(f"cannot resolve git HEAD in {REPO_ROOT}: {result.stderr.strip()}")
    return result.stdout.strip()


def run(command: list[str], log_path: Path) -> None:
    result = subprocess.run(command, cwd=REPO_ROOT, capture_output=True, text=True, check=False)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text(
        " ".join(command) + "\n" + result.stdout + result.stderr, encoding="utf-8"
    )
    if result.returncode != 0:
        raise SystemExit(f"command failed ({result.returncode}): {' '.join(command)}\n{result.stdout}{result.stderr}")


def positive_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"must be a positive integer, got {value!r}") from exc
    if parsed <= 0:
        raise argparse.ArgumentTypeError(f"must be a positive integer, got {value!r}")
    return parsed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--binary",
        default=str(REPO_ROOT / "build/native_launcher_evidence/native_launcher_evidence"),
        help="host evidence executable built from tools/verification/launcher_alignment",
    )
    parser.add_argument(
        "--outdir",
        default=str(REPO_ROOT / "build" / "verification" / "launcher-alignment"),
        help="evidence directory (manifest.json + artifacts)",
    )
    parser.add_argument("--source-commit", help="commit the evidence was built from (default: git HEAD)")
    parser.add_argument("--build-id", help="firmware/build identifier (default: host + commit + binary hash)")
    parser.add_argument("--probe-rounds", type=positive_int, default=10)
    parser.add_argument("--probe-config", default="1024x600", choices=list(TARGETS))
    parser.add_argument(
        "--probe-judge",
        default=str(REPO_ROOT / "tools" / "verification" / "lvgl_counting_probe.py"),
        help="path to the fail-closed LVGL probe judge script",
    )
    parser.add_argument("--skip-probe", action="store_true", help="only regenerate the alignment manifest")
    args = parser.parse_args(argv)

    binary = Path(args.binary).resolve()
    if not binary.is_file():
        raise SystemExit(f"evidence binary not found: {binary}")
    judge = Path(args.probe_judge).resolve()
    if not args.skip_probe and not judge.is_file():
        raise SystemExit(
            f"LVGL probe judge not found: {judge} "
            "(pass --probe-judge <path> or --skip-probe)"
        )
    outdir = Path(args.outdir).resolve()
    logdir = outdir / "logs"
    outdir.mkdir(parents=True, exist_ok=True)

    commit = args.source_commit or git_head()
    if len(commit) != 40 or any(char not in "0123456789abcdef" for char in commit):
        raise SystemExit(f"source commit must be 40 lowercase hex characters, got {commit!r}")
    build_id = args.build_id or f"host-native-launcher-{commit[:12]}-{sha256_file(binary)[:12]}"

    targets = []
    for target in TARGETS:
        config_source = HERE / "configs" / f"{target}.build_config.txt"
        config_copy = outdir / f"{target}.build_config.txt"
        shutil.copyfile(config_source, config_copy)
        dump_path = outdir / f"{target}.layout_dump.txt"
        run(
            [
                str(binary),
                "--layout-dump",
                "--config", str(config_source),
                "--out", str(dump_path),
                "--source-commit", commit,
                "--build-id", build_id,
            ],
            logdir / f"{target}.layout_dump.log",
        )
        if dump_path.stat().st_size == 0:
            raise SystemExit(f"layout dump is empty: {dump_path}")
        width, height = (int(value) for value in target.split("x"))
        targets.append({
            "target": target,
            "width_px": width,
            "height_px": height,
            "layout_dump_sha256": sha256_file(dump_path),
            "layout_dump_path": dump_path.name,
            "build_config_sha256": sha256_file(config_copy),
            "build_config_path": config_copy.name,
        })

    manifest = {
        "schema": SCHEMA,
        "commit": commit,
        "build_id": build_id,
        "targets": targets,
    }
    manifest_path = outdir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"manifest written: {manifest_path} (commit={commit} build_id={build_id})")

    if args.skip_probe:
        return 0

    # Allocator accounting self-test: proves used_cnt/bytes are balanced across
    # malloc -> realloc grow/shrink -> free, which is what `jsonui_resource_test`
    # reads. Runs before the probe so a broken allocator cannot look green.
    selftest_log = outdir / "allocator-selftest" / "selftest.log"
    run(
        [
            str(binary),
            "--allocator-selftest",
            "--out", str(selftest_log),
        ],
        logdir / "allocator-selftest.log",
    )

    probe_dir = outdir / "probe"
    probe_log = probe_dir / "lvgl-probe.log"
    probe_report = probe_dir / "lvgl-probe-report.json"
    run(
        [
            str(binary),
            "--probe",
            "--out", str(probe_log),
            "--config", str(HERE / "configs" / f"{args.probe_config}.build_config.txt"),
            "--rounds", str(args.probe_rounds),
        ],
        logdir / "lvgl-probe.log",
    )
    result = subprocess.run(
        [
            sys.executable, str(judge),
            "--log", str(probe_log),
            "--report", str(probe_report),
            "--expected-rounds", str(args.probe_rounds),
        ],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    print(result.stdout, end="")
    if result.returncode != 0:
        raise SystemExit(f"LVGL probe judge did not PASS (rc={result.returncode})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
