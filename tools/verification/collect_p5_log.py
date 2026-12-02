#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Collect and normalise a P5 device bench log for the §8.2 acceptance gate.

`examples/system/json_aot_bench` prints ``P5 <mode> <field>: p50=..ms
p90=..ms max=..ms`` lines through the ESP-IDF console, which prefixes them
with ``I (1234) main:``. This tool keeps only the P5 lines, producing a stable
log that `tools/golden/check_perf_acceptance.py --log` can consume, plus a
`jsonui-p5-log/1` metadata sidecar (no timestamps or machine paths).

    # live serial capture (resets the board, waits for "Bench Completed")
    python3 tools/verification/collect_p5_log.py \
        --port /dev/ttyUSB0 --board esp32_s31_korvo1 --target esp32s31 \
        --out build/device/p5.log

    # offline extraction from an existing monitor capture
    python3 tools/verification/collect_p5_log.py \
        --from-log raw-monitor.log --out build/device/p5.log
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

P5_LINE = re.compile(
    r"P5\s+\S+\s+[A-Za-z0-9_]+:\s*"
    r"p50=\d+ms\s+p90=\d+ms\s+max=\d+ms"
)
COMPLETION_MARKERS = ("JSON AOT P5 Bench Completed", "P5 BENCH_DONE")
LOG_PREFIX = re.compile(r"^[IWEVD]\s*\(\d+\)\s+[^:]+:\s*")


def normalize_p5_log(text: str) -> list[str]:
    """Strip console prefixes and keep only well-formed P5 counter lines."""
    lines = []
    for raw in text.splitlines():
        line = LOG_PREFIX.sub("", raw.strip())
        match = P5_LINE.search(line)
        if match:
            lines.append(match.group(0))
    return lines


def metadata(board: str, target: str, source: str, lines: list[str]) -> dict:
    return {
        "schema": "jsonui-p5-log/1",
        "board": board,
        "target": target,
        "source": source,
        "lines": len(lines),
        "fields": sorted({line.split()[2].rstrip(":") for line in lines}),
    }


def read_serial(port: str, baud: int, timeout: float) -> str:
    try:
        import serial
    except ImportError as error:
        raise SystemExit(f"pyserial is required: {error}")
    chunks: list[str] = []
    deadline = time.monotonic() + timeout
    with serial.Serial(port, baud, timeout=0.2) as connection:
        connection.setDTR(False)
        connection.setRTS(True)
        time.sleep(0.2)
        connection.setRTS(False)
        while time.monotonic() < deadline:
            pending = connection.in_waiting
            data = connection.read(pending or 1)
            if data:
                chunks.append(data.decode("utf-8", errors="replace"))
                captured = "".join(chunks)
                if any(marker in captured for marker in COMPLETION_MARKERS):
                    break
    return "".join(chunks)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", help="serial console device path")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--timeout", type=float, default=180.0)
    parser.add_argument("--from-log", help="extract from an existing monitor log")
    parser.add_argument("--board", default="esp32_p4x_function_ev")
    parser.add_argument("--target", default="esp32p4")
    parser.add_argument("--out", required=True, help="normalised P5 log path")
    parser.add_argument("--meta", help="write a jsonui-p5-log/1 metadata sidecar")
    parser.add_argument("--raw-out", help="also save the raw serial capture")
    args = parser.parse_args(argv)
    if not args.port and not args.from_log:
        parser.error("provide --port or --from-log")
    if args.port and args.from_log:
        parser.error("use either --port or --from-log")

    if args.from_log:
        text = Path(args.from_log).read_text(encoding="utf-8", errors="replace")
        source = "offline-monitor-log"
    else:
        text = read_serial(args.port, args.baud, args.timeout)
        source = "serial"
    if args.raw_out:
        raw_path = Path(args.raw_out)
        raw_path.parent.mkdir(parents=True, exist_ok=True)
        raw_path.write_text(text, encoding="utf-8")
    lines = normalize_p5_log(text)
    if not lines:
        print("error: no P5 counter lines captured", file=sys.stderr)
        return 1
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    if args.meta:
        meta_path = Path(args.meta)
        meta_path.parent.mkdir(parents=True, exist_ok=True)
        meta_path.write_text(
            json.dumps(metadata(args.board, args.target, source, lines),
                       indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
    print(f"captured {len(lines)} P5 lines -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
