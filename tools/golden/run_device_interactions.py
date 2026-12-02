#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Flash and verify exported JSON UI interaction firmware on a real board.

For each sample this runner:

  1. locates the exported project produced by ``check_export.py --device-build``
     (``<out>/<sample>/idf/build-interaction/<sample>.elf``),
  2. flashes it through the exported ``flash-interaction.sh``,
  3. resets the board over the USB-UART RTS line and reads the boot log until
     ``INTERACTION_PASS sample=<sample>`` (or a panic/failure marker),
  4. writes per-sample logs and a combined JSON report.

The verdict logic is a pure function so CI can test it without hardware.
Example:

    python3 tools/golden/run_device_interactions.py \
        --samples hello,list --board esp32_s31_korvo1 \
        --port /dev/ttyUSB0 --idf-path /path/to/esp-idf \
        --out build/export/device-interactions
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PASS_MARKER = "INTERACTION_PASS sample={sample}"
ANY_PASS_MARKER = "INTERACTION_PASS sample="
PASS_SAMPLE_RE = re.compile(r"INTERACTION_PASS\s+sample=(\S+)")
PASS_SAMPLE_LINE_RE = re.compile(r"(INTERACTION_PASS\s+sample=(\S+))[^\r\n]*\r?\n")
OTHER_SAMPLE = PASS_SAMPLE_RE
FAILURE_PATTERNS = (
    "Guru Meditation Error",
    "assert failed:",
    "abort() was called",
    "INTERACTION_FAIL",
    "INTERACTION_ERROR",
    "Backtrace:",
)
# Boot markers unique to the delivery "super" firmware. It never prints
# INTERACTION_PASS, so waiting for the marker only burns the whole timeout.
NON_INTERACTION_FIRMWARE_PATTERNS = (
    "Super system initialized",
    "System core initialized: type(super)",
    "Super shell started",
    "Super foreground app:",
)
# A watchdog during startup means this session cannot produce a verdict.
STALL_PATTERNS = (
    "task_wdt: Task watchdog got triggered",
    "Task watchdog got triggered",
)
BOARD_TARGETS = {
    "esp32_p4x_function_ev": "esp32p4",
    "esp32_s31_korvo1": "esp32s31",
}


def interaction_verdict(log: str, sample: str) -> dict:
    """Classify a captured device log without touching hardware."""
    marker = PASS_MARKER.format(sample=sample)
    for pattern in FAILURE_PATTERNS:
        if pattern in log:
            return {"status": "FAIL", "reason": f"device failure marker: {pattern}", "marker": ""}
    # Only newline-terminated PASS lines can confirm a sample identity; an
    # unterminated trailing line after a serial timeout may be a truncated
    # prefix of a longer sample name (e.g. `hello` vs `hello_extra`).
    matches = list(PASS_SAMPLE_LINE_RE.finditer(log))
    for match in matches:
        if match.group(2) == sample:
            return {"status": "PASS", "reason": "", "marker": match.group(1)}
    if matches:
        found = matches[0]
        return {
            "status": "MISMATCH",
            "reason": (
                f"device is running sample={found.group(2)}, expected {sample}; "
                "reflash the matching firmware or drop --skip-flash"
            ),
            "marker": found.group(1),
        }
    for pattern in NON_INTERACTION_FIRMWARE_PATTERNS:
        if pattern in log:
            return {
                "status": "MISMATCH",
                "reason": (
                    "device is running the super delivery firmware, not an interaction "
                    f"test firmware (expected {sample}); flash the exported interaction "
                    "firmware with flash-interaction.sh or drop --skip-flash"
                ),
                "marker": pattern,
            }
    for pattern in STALL_PATTERNS:
        if pattern in log:
            return {
                "status": "FAIL",
                "reason": (
                    "task watchdog triggered during startup; the board cannot reach "
                    "the interaction verdict in this session; inspect the device log"
                ),
                "marker": pattern,
            }
    return {"status": "TIMEOUT", "reason": f"no {marker!r} before timeout", "marker": ""}


def sanitize_serial_log(text: str) -> str:
    """Keep captured session logs plain text (UART may emit NUL/control bytes)."""
    return "".join(
        character if character in "\n\t" or ord(character) >= 32 else ""
        for character in text
    ).replace("\ufffd", "")


def read_serial_log(
    port: str,
    baud: int,
    timeout: float,
    sample: str,
    idle_timeout: float = 15.0,
) -> tuple[str, dict]:
    """Reset the board and collect its log until the scenario concludes.

    The wait ends as soon as the boot log proves the board cannot produce the
    requested verdict (wrong firmware, watchdog, panic) or the serial goes
    silent for ``idle_timeout`` seconds, instead of burning the full timeout.
    """
    try:
        import serial
    except ImportError as error:
        raise SystemExit(f"pyserial is required for device monitoring: {error}")

    early_patterns = FAILURE_PATTERNS + NON_INTERACTION_FIRMWARE_PATTERNS + STALL_PATTERNS
    with serial.Serial(port, baudrate=baud, timeout=0.2) as connection:
        connection.setDTR(False)
        connection.setRTS(True)
        time.sleep(0.2)
        connection.setRTS(False)
        started = time.monotonic()
        last_output = started
        chunks: list[str] = []
        while time.monotonic() - started < timeout:
            pending = connection.in_waiting
            data = connection.read(pending or 1)
            if data:
                chunks.append(data.decode("utf-8", errors="replace"))
                last_output = time.monotonic()
            text = "".join(chunks)
            # Any complete PASS line ends the wait: wait for the trailing
            # newline so a sample name like `list_detail` is never split across
            # UART reads and mistaken for `list`.
            if (PASS_SAMPLE_LINE_RE.search(text)
                    or any(pattern in text for pattern in early_patterns)):
                break
            if chunks and time.monotonic() - last_output > idle_timeout:
                break
    log = sanitize_serial_log("".join(chunks))
    return log, interaction_verdict(log, sample)


def project_for_sample(out: Path, sample: str, sample_count: int) -> Path:
    """Accept both the multi-sample layout and a single exported project."""
    nested = out / sample
    if (nested / "idf" / "build-interaction" / f"{sample}.elf").is_file():
        return nested
    if sample_count == 1 and (out / "flash-interaction.sh").is_file():
        return out
    return nested


def interaction_elf(build_dir: Path, sample: str) -> Path:
    """Resolve the interaction ELF, accepting a custom exported app name."""
    expected = build_dir / f"{sample}.elf"
    if expected.is_file():
        return expected
    candidates = sorted(build_dir.glob("*.elf")) if build_dir.is_dir() else []
    return candidates[0] if len(candidates) == 1 else expected


def flash_project(project: Path, args: argparse.Namespace) -> tuple[bool, str]:
    script = project / "flash-interaction.sh"
    if not script.is_file():
        return False, f"missing {script}"
    idf_path = args.idf_path
    if not idf_path:
        return False, "device flash requires --idf-path or IDF_PATH"
    env_command = (
        f"source {shlex.quote(str(Path(idf_path) / 'export.sh'))} >/dev/null 2>&1 && "
        f"PORT={shlex.quote(args.port)} "
        f"IDF_TARGET={shlex.quote(BOARD_TARGETS.get(args.board, 'esp32s31'))} "
        f"BOARD={shlex.quote(args.board)} ./flash-interaction.sh"
    )
    result = subprocess.run(
        ["bash", "-lc", env_command],
        cwd=project,
        capture_output=True,
        text=True,
        check=False,
    )
    output = result.stdout + result.stderr
    return result.returncode == 0, output[-2000:]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", default="hello,form,list,widgets")
    parser.add_argument("--board", default="esp32_s31_korvo1")
    parser.add_argument("--port", default="/dev/ttyUSB0")
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH"))
    parser.add_argument("--out", default=str(ROOT / "build" / "export" / "device-interactions"))
    parser.add_argument("--report", default=str(ROOT / "build" / "verification" / "device-interaction-report.json"))
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--timeout", type=float, default=45.0)
    parser.add_argument("--skip-flash", action="store_true", help="reuse firmware already on the board")
    args = parser.parse_args(argv)

    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    if not samples:
        parser.error("--samples must specify at least one sample")
    out = Path(args.out).resolve()
    log_dir = Path(args.report).resolve().parent / "device-logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for sample in samples:
        project = project_for_sample(out, sample, len(samples))
        build_dir = project / "idf" / "build-interaction"
        elf = interaction_elf(build_dir, sample)
        print(f"=== device interaction: {sample}", flush=True)
        if not elf.is_file():
            results.append({"sample": sample, "status": "FAIL", "reason": f"missing elf: {elf}"})
            print(f"[FAIL] {sample}: missing elf {elf}", file=sys.stderr)
            continue
        if not args.skip_flash:
            flashed, detail = flash_project(project, args)
            if not flashed:
                results.append({"sample": sample, "status": "FAIL", "reason": "flash failed", "detail": detail})
                print(f"[FAIL] {sample}: flash failed: {detail[-400:]}", file=sys.stderr)
                continue
        started = time.monotonic()
        log, verdict = read_serial_log(args.port, args.baud, args.timeout, sample)
        elapsed = round(time.monotonic() - started, 3)
        log_path = log_dir / f"{sample}.log"
        log_path.write_text(log, encoding="utf-8")
        entry = {
            "sample": sample,
            "status": verdict["status"],
            "reason": verdict["reason"],
            "marker": verdict["marker"],
            "elapsed_seconds": elapsed,
            "log": str(log_path),
            "panic": any(pattern in log for pattern in FAILURE_PATTERNS),
        }
        results.append(entry)
        print(f"[{entry['status']}] {sample} ({elapsed}s) {entry['reason']}")

    report = {
        "schema": "jsonui-device-interaction-report/1",
        "board": args.board,
        "port": args.port,
        "samples": results,
        "status": "PASS" if results and all(item["status"] == "PASS" for item in results) else "FAIL",
    }
    report_path = Path(args.report).resolve()
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"report written: {report_path}")
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
