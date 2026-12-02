#!/usr/bin/env python3
"""MARS-7 / T4 single entry point for the D-side IT-01 / IT-07 acceptance gates.

Runs every gate the D->E contract declares, in dependency order, and writes a
machine-readable report in the `jsonui-acceptance/1` shape from
`docs/jsonui_platform_development/05_test_and_integration_acceptance.md` §5.5 so
Agent E can attach it to `run_poc.py` / `fixtures.yaml` without re-deriving the
D side.

  python3 tools/jsonui_library/run_acceptance.py
  python3 tools/jsonui_library/run_acceptance.py --skip-idf --report build/t4_acceptance/report.json
  python3 tools/jsonui_library/run_acceptance.py --only idf_build_esp32_s31_korvo1

`--only` re-runs a single gate and merges its result into the existing report, so
an interrupted run is resumable without redoing the gates that already passed.

A gate that cannot run because a prerequisite is missing is a **FAIL** with the
missing inputs listed; it is never reported as a pass. Compile-only IDF gates
prove the exported project builds, not that the board runs.

Exit codes: 0 = every gate PASS, 1 = at least one gate FAIL, 2 = report not written.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = ROOT / "tools" / "jsonui_library"
IR_DUMP = ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump"
IT_IDS = ["IT-01", "IT-07"]


def _run(command: list[str], cwd: Path = ROOT) -> tuple[int, str]:
    env = {**os.environ, "PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")}
    result = subprocess.run(command, cwd=cwd, capture_output=True, text=True, env=env)
    return result.returncode, (result.stdout + result.stderr).strip()


def _idf_gate(board: str, idf_path: str | None, out_dir: Path) -> dict:
    command = ["python3", "tools/jsonui_library/check_idf_build.py", "--board", board]
    if idf_path:
        command += ["--idf-path", idf_path]
    return {"id": f"idf_build_{board}", "command": command + ["--out", str(out_dir)]}


def gates(idf_path: str | None, skip_idf: bool) -> list[dict]:
    entries = [
        {"id": "contract", "command": ["python3", "tools/jsonui_library/check_contract.py"]},
        {"id": "component_library_tests",
         "command": ["python3", "-m", "unittest", "tools.jsonui_codegen.tests.test_component_library"]},
        {"id": "library_build",
         "command": ["python3", "tools/jsonui_library/validate.py", "--out", "build/t4-validate"]},
        {"id": "tree_pixel_golden", "command": ["python3", "tools/jsonui_library/check_golden.py"]},
        {"id": "it_acceptance",
         "command": ["python3", "tools/jsonui_library/acceptance/run_it_acceptance.py",
                     "--build-dir", "build/golden/host2"]},
        {"id": "it_runtime_dispatch",
         "command": ["python3", "tools/jsonui_library/acceptance/run_it_acceptance.py",
                     "--build-dir", "build/golden/host2", "--dispatch-only"]},
        {"id": "lifecycle_asan_lsan", "command": ["python3", "tools/jsonui_library/run_lifecycle.py"]},
    ]
    if not skip_idf:
        entries.append(_idf_gate("esp32_p4x_function_ev", idf_path, ROOT / "build" / "t4_idf_p4"))
        entries.append(_idf_gate("esp32_s31_korvo1", idf_path, ROOT / "build" / "t4_idf_s31"))
    return entries


def prerequisites() -> list[str]:
    missing = []
    if not IR_DUMP.is_file():
        missing.append(f"{IR_DUMP.relative_to(ROOT)} (build tools/jsonui_codegen/host)")
    return missing


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MARS-7 D-side IT-01 / IT-07 acceptance runner")
    parser.add_argument("--report", type=Path, default=ROOT / "build" / "t4_acceptance" / "report.json")
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH"), help="ESP-IDF checkout; omitted means auto-discovery")
    parser.add_argument("--skip-idf", action="store_true", help="skip both compile-only IDF gates")
    parser.add_argument("--only", action="append", default=None, metavar="GATE",
                        help="run only these gate ids, merging into an existing report (repeatable)")
    parser.add_argument("--quiet", action="store_true", help="only print the gate summary")
    args = parser.parse_args(argv)

    required_gates = gates(args.idf_path, args.skip_idf)
    required_ids = [gate["id"] for gate in required_gates]
    commit = _git_head()

    if args.only:
        unknown_only = sorted(set(args.only) - set(required_ids))
        if unknown_only:
            print(
                f"FAIL: unknown --only gate(s): {', '.join(unknown_only)} "
                f"(valid for this scope: {', '.join(required_ids)})",
                file=sys.stderr,
            )
            return 1

    previous: dict[str, dict] = {}
    prior_reuse_note = ""
    if args.only and args.report.is_file():
        try:
            prior = json.loads(args.report.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            prior = {}
        prior_commit = prior.get("commit")
        prior_ids = [gate.get("id") for gate in prior.get("gates", []) if isinstance(gate, dict)]
        if prior_commit == commit and prior_ids == required_ids:
            previous = {
                gate["id"]: gate
                for gate in prior.get("gates", [])
                if isinstance(gate, dict) and gate.get("id") in required_ids
            }
        else:
            prior_reuse_note = (
                f"prior report ignored (commit={prior_commit!r} vs {commit!r}, "
                f"gate_scope_match={prior_ids == required_ids})"
            )

    missing = prerequisites()
    results = []
    for gate in required_gates:
        command = gate["command"]
        if args.only and gate["id"] not in args.only:
            if gate["id"] in previous:
                results.append(previous[gate["id"]])
            else:
                reason = "not executed in this --only run (no matching prior result)"
                if prior_reuse_note:
                    reason = f"{reason}; {prior_reuse_note}"
                results.append({
                    "id": gate["id"], "command": " ".join(command), "rc": 2,
                    "result": "INCOMPLETE", "reason": reason,
                })
            continue
        print(f"[RUN ] {gate['id']}", file=sys.stderr, flush=True)
        if missing:
            results.append({
                "id": gate["id"], "command": " ".join(command), "rc": 2,
                "result": "INCOMPLETE", "reason": f"missing prerequisites: {', '.join(missing)}",
            })
            continue
        rc, output = _run(command)
        gate_result = "PASS" if rc == 0 else "INCOMPLETE" if rc == 2 else "FAIL"
        record = {"id": gate["id"], "command": " ".join(command), "rc": rc,
                  "result": gate_result}
        if rc != 0:
            record["reason"] = output.splitlines()[-1] if output else f"rc={rc}"
        results.append(record)
        if not args.quiet and output:
            print(output)

    passed = sum(1 for item in results if item["result"] == "PASS")
    failed = sum(1 for item in results if item["result"] == "FAIL")
    incomplete = sum(1 for item in results if item["result"] == "INCOMPLETE")
    overall = (
        "FAIL" if failed > 0
        else "INCOMPLETE" if (incomplete > 0 or passed != len(required_gates))
        else "PASS"
    )
    report = {
        "schema": "jsonui-acceptance/1",
        "case_id": IT_IDS,
        "level": "core",
        "module": "04",
        "owner": "Agent D / MARS-7 (T4 Templates / Components)",
        "commit": commit,
        "board_scope": {
            "host": (
                "contract + unit tests + library build + tree/pixel golden + "
                "IT-01/IT-07 runtime ZIP export/run + runtime pointer dispatch/bindings + ASan/LSan lifecycle"
            ),
            "idf_compile_only": [] if args.skip_idf else ["esp32_p4x_function_ev", "esp32_s31_korvo1"],
            "real_board": {"executed": False,
                           "reason": "no flash authorization and no device attached in this worktree"},
        },
        "coverage": {
            "scope": "host_only_skip_idf" if args.skip_idf else "host_and_idf_compile_only",
            "scheduled_gates": required_ids,
            "skipped_compile_only_gates": (
                ["idf_build_esp32_p4x_function_ev", "idf_build_esp32_s31_korvo1"]
                if args.skip_idf else []
            ),
        },
        "fixture": {
            "contract": "tools/jsonui_library/acceptance/d_to_e_contract.json",
            "template": "tools/jsonui_library/screens/control_center.json",
            "components": [f"tools/jsonui_library/components/{name}/root.json"
                           for name in ("button", "card", "climate_tile")],
            "hashes": "frozen in the contract; re-checked by the `contract` gate",
        },
        "gates": results,
        "counts": {"pass": passed, "fail": failed, "incomplete": incomplete, "total": len(results)},
        "result": overall,
        "notes": [
            "compile-only IDF gates do not prove device behaviour",
            "E-side fixtures.yaml / run_poc.py registration is not part of this report",
        ],
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    for item in results:
        detail = f"  ({item['reason']})" if item.get("reason") else ""
        print(f"[{item['result']}] {item['id']}{detail}")
    try:
        report_display: Path | str = args.report.relative_to(ROOT)
    except ValueError:
        # A caller-supplied relative --report is still valid evidence; only the
        # display path needs to tolerate it.
        report_display = args.report
    print(f"result={report['result']} pass={passed} fail={failed} incomplete={incomplete} report={report_display}")
    if overall == "PASS":
        return 0
    return 1 if overall == "FAIL" else 2


def _git_head() -> str:
    try:
        return subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"],
                              capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


if __name__ == "__main__":
    raise SystemExit(main())
