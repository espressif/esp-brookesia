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
    r"monitor=(?P<monitor>\S+)\s+"
    r"(?:round=(?P<round>\d+)\s+)?"
    r"context=(?P<context>\S+)\s+"
    r"(?:round=(?P<round_after>\d+)\s+)?"
    r"heap_used=(?P<heap_used>\d+)\s+heap_peak=(?P<heap_peak>\d+)\s+"
    r"objects=(?P<objects>\d+)\s+task=(?P<task>\S+)\s+"
    r"stack_hwm=(?P<stack_hwm>\d+)\s*$"
)
NO_DATA = re.compile(
    r"^LVGL_PROBE\s+v=(?P<version>\d+)\s+"
    r"monitor=(?P<monitor>\S+)\s+"
    r"(?:round=(?P<round>\d+)\s+)?"
    r"context=(?P<context>\S+)\s+"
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
  4. Emit one snapshot before and one after each lifecycle round with an
     explicit producer round id (required for multi-task logs):
     LVGL_PROBE v=1 monitor=counting round=<n> context=before heap_used=<n> \\
     heap_peak=<n> objects=<n> task=<name> stack_hwm=<words>
  5. If LV_USE_STDLIB_MALLOC=LV_STDLIB_CLIB and no counting hooks are
     installed, emit ONLY a declaration (no numbers):
     LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB
Host side (this tool):
  - CLIB/no-data, absent snapshots or malformed records => INCOMPLETE/FAIL;
    ``after <= before`` alone is never a PASS without a counting monitor.
  - Snapshots with ``round=<n>`` are bound strictly by round and compared
    per-task (``before`` vs ``after``); any missing task/phase in any round is
    INCOMPLETE, and any positive delta in a validated same-round pair is FAIL.
  - Multi-task logs without producer ``round=<n>`` cannot prove cross-task
    round alignment (INCOMPLETE if no growth, FAIL if any task grows).
  - Before/after snapshots must come from the same monitor, otherwise FAIL.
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
            if item["round"] is not None and item["round_after"] is not None:
                violations.append(f"duplicate round field in snapshot: {line}")
                continue
            raw_round = item["round"] if item["round"] is not None else item["round_after"]
            round_id: int | None = None
            if raw_round is not None:
                round_id = int(raw_round)
                if round_id < 1:
                    violations.append(f"round id must be >= 1: {line}")
                    continue
            try:
                snapshots.append({
                    "monitor": item["monitor"],
                    "round": round_id,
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


def _pair_snapshot_rounds(
    snapshots: list[dict],
) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    """Bind snapshots into verified per-round per-task ``(before, after)`` pairs.

    Returns ``(validated_pairs, unpaired_incomplete, structural_violations)``.

    - When producer ``round=<id>`` is present, snapshots are strictly grouped by
      ``round`` and paired per ``task``; any round missing ``before`` or ``after``
      for any task seen across the log yields an INCOMPLETE reason, and duplicate
      ``(round, context, task)`` records yield a FAIL violation.
    - When producer ``round=<id>`` is absent, snapshots are paired per ``task``
      in strict log order so cross-task ``max()`` can never mask growth; logs
      with more than one task also report INCOMPLETE because cross-task round
      alignment cannot be proven without producer round IDs.
    """
    validated_pairs: list[dict[str, Any]] = []
    unpaired: list[str] = []
    violations: list[str] = []

    has_round = [item.get("round") is not None for item in snapshots]
    all_tasks = sorted({item["task"] for item in snapshots})

    if any(has_round) and not all(has_round):
        unpaired.append(
            "mixed snapshots with and without producer round id; cannot safely bind rounds"
        )

    if any(has_round):
        rounds_order: list[int] = []
        round_records: dict[int, dict[str, dict[str, tuple[int, dict]]]] = {}
        for seq, item in enumerate(snapshots):
            rid = item.get("round")
            if rid is None:
                continue
            if rid not in round_records:
                rounds_order.append(rid)
                round_records[rid] = {"before": {}, "after": {}}
            phase_map = round_records[rid][item["context"]]
            task = item["task"]
            if task in phase_map:
                violations.append(
                    f"duplicate snapshot for round={rid} context={item['context']} task={task}"
                )
                continue
            phase_map[task] = (seq, item)

        for rid in rounds_order:
            before_map = round_records[rid]["before"]
            after_map = round_records[rid]["after"]
            for task in all_tasks:
                before_entry = before_map.get(task)
                after_entry = after_map.get(task)
                if before_entry is None and after_entry is None:
                    unpaired.append(f"round {rid} missing both before and after for task {task}")
                elif before_entry is None:
                    unpaired.append(f"round {rid} missing before snapshot for task {task}")
                elif after_entry is None:
                    unpaired.append(f"round {rid} missing after snapshot for task {task}")
                else:
                    before_seq, before_item = before_entry
                    after_seq, after_item = after_entry
                    if after_seq < before_seq:
                        unpaired.append(
                            f"round {rid} out-of-order after before before for task {task}"
                        )
                    else:
                        validated_pairs.append({
                            "round": rid,
                            "task": task,
                            "before": before_item,
                            "after": after_item,
                        })
        return validated_pairs, unpaired, violations

    # Legacy mode (no producer round=<id>): pair strictly per task in log order
    # so different tasks' snapshots are never combined via max().
    if len(all_tasks) > 1:
        unpaired.append(
            f"multi-task snapshots ({all_tasks}) lack producer round=<id>; "
            "cross-task round alignment cannot be verified"
        )

    pending_before: dict[str, dict] = {}
    task_round_counter: dict[str, int] = {}
    for item in snapshots:
        task = item["task"]
        ctx = item["context"]
        if ctx == "before":
            if task in pending_before:
                unpaired.append(
                    f"unpaired before block missing matching after for task {task}"
                )
            pending_before[task] = item
        else:
            if task not in pending_before:
                unpaired.append(
                    f"out-of-order after without preceding before for task {task}"
                )
            else:
                before_item = pending_before.pop(task)
                task_round_counter[task] = task_round_counter.get(task, 0) + 1
                validated_pairs.append({
                    "round": task_round_counter[task],
                    "task": task,
                    "before": before_item,
                    "after": item,
                })
    for task in sorted(pending_before):
        unpaired.append(f"unpaired before block missing matching after for task {task}")

    return validated_pairs, unpaired, violations


def _missing_round_summary(
    complete_rounds: list[int],
    upper_bound: int,
    *,
    max_ranges: int = 8,
) -> tuple[int, str]:
    """Compute missing round count and bounded interval summary over ``1..upper_bound``.

    Runs in O(len(complete_rounds)) time and O(max_ranges) output regardless of
    how large ``upper_bound`` or sparse producer round IDs are.
    """
    if upper_bound < 1:
        return 0, ""
    missing_count = 0
    ranges: list[str] = []
    truncated = 0
    cursor = 1
    for rid in complete_rounds:
        if rid < cursor:
            continue
        if rid > upper_bound:
            break
        if rid > cursor:
            gap_start = cursor
            gap_end = rid - 1
            missing_count += gap_end - gap_start + 1
            if len(ranges) < max_ranges:
                ranges.append(str(gap_start) if gap_start == gap_end else f"{gap_start}-{gap_end}")
            else:
                truncated += 1
        cursor = rid + 1
    if cursor <= upper_bound:
        gap_start = cursor
        gap_end = upper_bound
        missing_count += gap_end - gap_start + 1
        if len(ranges) < max_ranges:
            ranges.append(str(gap_start) if gap_start == gap_end else f"{gap_start}-{gap_end}")
        else:
            truncated += 1
    summary = ", ".join(ranges)
    if truncated:
        summary += f", ... (+{truncated} more range(s))"
    return missing_count, summary


def assess(text: str, source: str = "", *, expected_rounds: int | None = None) -> dict:
    """Judge probe output; return a fail-closed report with rc semantics."""
    snapshots, violations, declarations = parse_probe_log(text)
    lines: list[dict] = []
    incomplete: list[str] = []
    metrics: dict[str, Any] = {}
    if expected_rounds is not None:
        if expected_rounds < 1:
            violations.append(f"expected_rounds must be >= 1, got {expected_rounds}")
        else:
            metrics["expected_rounds"] = expected_rounds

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
        pairs, unpaired, pair_violations = _pair_snapshot_rounds(snapshots)
        violations.extend(pair_violations)
        for detail in unpaired:
            incomplete.append(f"no-growth: {detail}")
        if not pairs:
            lines.append(_line(
                "no-growth across lifecycle",
                "INCOMPLETE",
                "ordered before -> after snapshot pair is required",
            ))
            incomplete.append("no-growth: missing ordered before/after snapshot pair")
        else:
            pair_reports: list[dict[str, Any]] = []
            for pair in pairs:
                rid = pair["round"]
                task = pair["task"]
                before = pair["before"]
                after = pair["after"]
                if before["monitor"] != after["monitor"]:
                    violations.append(
                        f"round {rid} task {task} before/after monitor mismatch: "
                        f"before={before['monitor']!r} after={after['monitor']!r}; "
                        "numbers from different monitors are not comparable"
                    )
                pair_reports.append({
                    "round": rid,
                    "task": task,
                    "heap_used_before_bytes": before["heap_used"],
                    "heap_used_after_bytes": after["heap_used"],
                    "heap_delta_bytes": after["heap_used"] - before["heap_used"],
                    "objects_before": before["objects"],
                    "objects_after": after["objects"],
                    "object_delta": after["objects"] - before["objects"],
                })

            worst_heap = max(pair_reports, key=lambda item: item["heap_delta_bytes"])
            worst_obj = max(pair_reports, key=lambda item: item["object_delta"])
            all_tasks = {item["task"] for item in snapshots}
            tasks_by_round: dict[int, set[str]] = {}
            for pair in pairs:
                tasks_by_round.setdefault(pair["round"], set()).add(pair["task"])
            complete_rounds = sorted(
                rid for rid, tasks in tasks_by_round.items() if tasks == all_tasks
            )
            if expected_rounds is not None and expected_rounds >= 1:
                missing_expected_count, missing_expected_ranges = _missing_round_summary(
                    complete_rounds, expected_rounds
                )
                if missing_expected_count > 0:
                    incomplete.append(
                        f"no-growth: missing {missing_expected_count} expected complete round(s) "
                        f"in 1..{expected_rounds}: [{missing_expected_ranges}] "
                        f"(complete_count={len(complete_rounds)})"
                    )
            if any(item.get("round") is not None for item in snapshots):
                observed_rids = [
                    item["round"] for item in snapshots if item.get("round") is not None
                ]
                if observed_rids:
                    max_rid = max(observed_rids)
                    missing_gap_count, missing_gap_ranges = _missing_round_summary(
                        complete_rounds, max_rid
                    )
                    if missing_gap_count > 0 and (expected_rounds is None or max_rid > expected_rounds):
                        incomplete.append(
                            f"no-growth: non-contiguous round coverage, missing {missing_gap_count} "
                            f"round(s) in 1..{max_rid}: [{missing_gap_ranges}] "
                            f"(complete_count={len(complete_rounds)})"
                        )
            metrics["rounds"] = pair_reports
            metrics["round_count"] = len(complete_rounds)
            metrics["heap_used_before_bytes"] = worst_heap["heap_used_before_bytes"]
            metrics["heap_used_after_bytes"] = worst_heap["heap_used_after_bytes"]
            metrics["heap_delta_bytes"] = worst_heap["heap_delta_bytes"]
            metrics["objects_before"] = worst_obj["objects_before"]
            metrics["objects_after"] = worst_obj["objects_after"]
            metrics["object_delta"] = worst_obj["object_delta"]
            heap_growth = any(item["heap_delta_bytes"] > 0 for item in pair_reports)
            object_growth = any(item["object_delta"] > 0 for item in pair_reports)
            metrics["heap_no_growth"] = not heap_growth
            metrics["object_no_growth"] = not object_growth
            metrics["no_growth"] = (
                not heap_growth and not object_growth and not unpaired
                and not violations and not incomplete
            )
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
        "--expected-rounds",
        type=int,
        default=None,
        help="minimum number of complete per-round before/after pairs required for PASS",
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
        report = assess("", "(no probe log supplied)", expected_rounds=args.expected_rounds)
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
            report = assess(text, _source_label(args.log), expected_rounds=args.expected_rounds)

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
