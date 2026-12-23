#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Fail-closed judge for the LVGL heap/object/task counting probe (Agent C).

The firmware-side probe emits one snapshot before and one after the resource
lifecycle loop.  Use ``--emit-contract`` for the full integration contract.  A
snapshot looks like::

    LVGL_PROBE v=1 monitor=counting context=before heap_used=12345 \
    heap_peak=13000 objects=42 task=lv_adapter stack_hwm=512

When the firmware uses ``LV_STDLIB_CLIB`` and has no counting hooks it must
declare that explicitly instead of emitting numbers::

    LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB

This judge never turns ``after <= before`` into PASS without a real counting
or built-in monitor: CLIB/no-data declarations, absent snapshots and malformed
records are INCOMPLETE (rc 2) or FAIL (rc 1), never PASS.  The GUI/runtime
hook integration itself belongs to the owner of those files; this tool only
parses and judges the emitted lines, so it stays inside Agent C ownership.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]


def _source_label(raw: str) -> str:
    """Store a repo-relative source path so the report is reproducible.

    A runtime absolute path is machine-specific; a repo-relative path survives
    a checkout on another machine and can be re-checked against the artifact.
    """
    if not raw:
        return raw
    path = Path(raw)
    try:
        return path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


SCHEMA = "jsonui-lvgl-counting-probe/1"
IDF_PREFIX = re.compile(r"^[IWEVD]\s*\(\d+\)\s+[^:]+:\s*")
SNAPSHOT = re.compile(
    r"^LVGL_PROBE\s+v=(?P<version>\d+)\s+"
    r"monitor=(?P<monitor>\S+)\s+context=(?P<context>\S+)\s+"
    r"heap_used=(?P<heap_used>\d+)\s+heap_peak=(?P<heap_peak>\d+)\s+"
    r"objects=(?P<objects>\d+)\s+task=(?P<task>\S+)\s+"
    r"stack_hwm=(?P<stack_hwm>\d+)\s*$"
)
NO_DATA = re.compile(
    r"^LVGL_PROBE\s+v=(?P<version>\d+)\s+"
    r"monitor=(?P<monitor>\S+)\s+context=(?P<context>\S+)\s+"
    r"no_data=(?P<reason>\S+)\s*$"
)
COUNTING_MONITORS = {"counting", "builtin"}
NO_DATA_MONITORS = {"clib", "none"}
CONTEXTS = {"before", "after"}

CONTRACT = """\
LVGL counting-probe contract (schema jsonui-lvgl-counting-probe/1)
Firmware side (integrate in the file owner's GUI/runtime build, not here):
  1. With LV_USE_STDLIB_MALLOC=LV_STDLIB_CUSTOM, wrap LVGL alloc/free with a
     counter that tracks live bytes and peak bytes (lvgl_heap_used/peak).
  2. Wrap lv_obj_create/lv_obj_delete to track lvgl_object_count.
  3. Sample uxTaskGetStackHighWaterMark() for lv_adapter/gui_worker/touch;
     report each task as a separate line (stack_hwm in words).
  4. Emit one snapshot before and one after the lifecycle loop:
     LVGL_PROBE v=1 monitor=counting context=before heap_used=<n> \\
     heap_peak=<n> objects=<n> task=<name> stack_hwm=<words>
  5. If LV_USE_STDLIB_MALLOC=LV_STDLIB_CLIB and no counting hooks are
     installed, emit ONLY a declaration (no numbers):
     LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB
Host side (this tool):
  - CLIB/no-data, absent snapshots or malformed records => INCOMPLETE/FAIL;
    ``after <= before`` alone is never a PASS without a counting monitor.
  - With a counting/built-in monitor and a before/after pair, heap_used and
    objects are checked for growth after the destroy cycle (FAIL on any positive
    delta); stack HWM is recorded per task.  Before/after snapshots must come
    from the same monitor, otherwise the numbers are not comparable and FAIL.
"""


def parse_probe_log(text: str) -> tuple[list[dict], list[str], list[dict]]:
    """Return (snapshots, violations, no-data declarations) from a serial log."""
    snapshots: list[dict] = []
    declarations: list[dict] = []
    violations: list[str] = []
    for raw in text.splitlines():
        line = IDF_PREFIX.sub("", raw.strip())
        if "LVGL_PROBE" not in line:
            continue
        match = SNAPSHOT.match(line)
        if match:
            item = match.groupdict()
            if item["version"] != "1":
                violations.append(f"unsupported probe version: {item['version']}")
                continue
            if item["monitor"] not in COUNTING_MONITORS:
                violations.append(f"counting snapshot with invalid monitor: {item['monitor']}")
                continue
            if item["context"] not in CONTEXTS:
                violations.append(f"invalid context: {item['context']}")
                continue
            try:
                snapshots.append({
                    "monitor": item["monitor"],
                    "context": item["context"],
                    "heap_used": int(item["heap_used"]),
                    "heap_peak": int(item["heap_peak"]),
                    "objects": int(item["objects"]),
                    "task": item["task"],
                    "stack_hwm": int(item["stack_hwm"]),
                })
            except ValueError:
                violations.append(f"malformed numeric field: {line}")
            continue
        match = NO_DATA.match(line)
        if match:
            item = match.groupdict()
            if item["version"] != "1":
                violations.append(f"unsupported probe version: {item['version']}")
            elif item["monitor"] not in NO_DATA_MONITORS:
                violations.append(f"no-data declaration with invalid monitor: {item['monitor']}")
            elif item["context"] not in CONTEXTS:
                violations.append(f"invalid context: {item['context']}")
            else:
                declarations.append({
                    "monitor": item["monitor"],
                    "context": item["context"],
                    "reason": item["reason"],
                })
            continue
        violations.append(f"malformed LVGL_PROBE record: {line}")
    return snapshots, violations, declarations


def _line(name: str, status: str, detail: str = "") -> dict:
    return {"name": name, "status": status, "detail": detail}


def assess(text: str, source: str = "") -> dict:
    """Judge probe output; return a fail-closed report with rc semantics."""
    snapshots, violations, declarations = parse_probe_log(text)
    lines: list[dict] = []
    incomplete: list[str] = []
    metrics: dict[str, Any] = {}

    if declarations:
        reason = "; ".join(
            f"{item['context']}:{item['monitor']}({item['reason']})"
            for item in declarations
        )
        incomplete.append(f"LVGL monitor has no counting data: {reason}")

    monitors = {item["monitor"] for item in snapshots}
    if snapshots:
        lines.append(_line(
            "probe counting data collected",
            "PASS" if monitors <= COUNTING_MONITORS else "FAIL",
            f"monitors={sorted(monitors)}",
        ))
        metrics["heap_peak_bytes"] = max(item["heap_peak"] for item in snapshots)
        metrics["task_stack_hwm_words"] = {
            item["task"]: item["stack_hwm"] for item in snapshots
        }
        before = [item for item in snapshots if item["context"] == "before"]
        after = [item for item in snapshots if item["context"] == "after"]
        if not before or not after:
            lines.append(_line(
                "no-growth across lifecycle",
                "INCOMPLETE",
                "both before and after snapshots are required",
            ))
            incomplete.append("no-growth: missing before/after snapshot pair")
        else:
            before_monitors = {item["monitor"] for item in before}
            after_monitors = {item["monitor"] for item in after}
            if before_monitors != after_monitors or len(before_monitors) != 1:
                violations.append(
                    "before/after monitor mismatch: "
                    f"before={sorted(before_monitors)} after={sorted(after_monitors)}; "
                    "numbers from different monitors are not comparable"
                )
            metrics["heap_used_before_bytes"] = max(item["heap_used"] for item in before)
            metrics["heap_used_after_bytes"] = max(item["heap_used"] for item in after)
            metrics["objects_before"] = max(item["objects"] for item in before)
            metrics["objects_after"] = max(item["objects"] for item in after)
            metrics["heap_delta_bytes"] = (
                metrics["heap_used_after_bytes"] - metrics["heap_used_before_bytes"]
            )
            metrics["object_delta"] = metrics["objects_after"] - metrics["objects_before"]
            heap_growth = metrics["heap_delta_bytes"] > 0
            object_growth = metrics["object_delta"] > 0
            metrics["heap_no_growth"] = not heap_growth
            metrics["object_no_growth"] = not object_growth
            metrics["no_growth"] = not heap_growth and not object_growth
            lines.append(_line(
                "heap_used no-growth after destroy",
                "FAIL" if heap_growth else "PASS",
                f"before={metrics['heap_used_before_bytes']} after={metrics['heap_used_after_bytes']}",
            ))
            lines.append(_line(
                "object count no-growth after destroy",
                "FAIL" if object_growth else "PASS",
                f"before={metrics['objects_before']} after={metrics['objects_after']}",
            ))
    else:
        lines.append(_line("probe counting data collected", "INCOMPLETE", "no snapshots"))
        incomplete.append("no LVGL counting snapshots")

    if violations:
        status = "FAIL"
    elif any(line["status"] == "FAIL" for line in lines):
        status = "FAIL"
    elif incomplete or any(line["status"] == "INCOMPLETE" for line in lines):
        status = "INCOMPLETE"
    else:
        status = "PASS"

    return {
        "schema": SCHEMA,
        "source": source,
        "status": status,
        "monitor": sorted(monitors)[0] if len(monitors) == 1 else sorted(monitors),
        "no_growth": metrics.get("no_growth"),
        "lines": lines,
        "metrics": metrics,
        "violations": violations,
        "incomplete": incomplete,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", help="serial log containing LVGL_PROBE lines")
    parser.add_argument(
        "--report",
        default=str(ROOT / "build" / "verification" / "lvgl-probe-report.json"),
    )
    parser.add_argument(
        "--emit-contract", action="store_true",
        help="print the firmware/host probe contract and exit",
    )
    args = parser.parse_args(argv)

    if args.emit_contract:
        print(CONTRACT, end="")
        return 0

    if not args.log:
        report = assess("", "(no probe log supplied)")
    else:
        path = Path(args.log)
        if not path.is_file():
            report = {
                "schema": SCHEMA,
                "source": _source_label(args.log),
                "status": "INCOMPLETE",
                "monitor": None,
                "lines": [_line("probe counting data collected", "INCOMPLETE", "log not found")],
                "metrics": {},
                "violations": [],
                "incomplete": [f"probe log not found: {args.log}"],
            }
        else:
            text = path.read_text(encoding="utf-8", errors="replace")
            report = assess(text, _source_label(args.log))

    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(
        json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    for line in report["lines"]:
        print(f"[{line['status']}] {line['name']} {line['detail']}")
    for violation in report["violations"]:
        print(f"[FAIL] {violation}")
    for item in report["incomplete"]:
        print(f"[INCOMPLETE] {item}")
    print(f"report written: {report_path} (status={report['status']})")
    if report["status"] == "PASS":
        return 0
    return 1 if report["status"] == "FAIL" else 2


if __name__ == "__main__":
    raise SystemExit(main())
