"""Unit tests for the fail-closed JSON UI performance acceptance gate."""

from __future__ import annotations

import copy
import hashlib
import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "golden"))

from check_perf_acceptance import (  # noqa: E402
    canonical_samples,
    evaluate,
    evaluate_report,
    parse_log,
    schema_descriptor,
)

SCRIPT = ROOT / "tools" / "golden" / "check_perf_acceptance.py"


def stable_rounds(p90: float, *, count: int = 10) -> list[float]:
    """Ten-round series inside the 10 % consecutive-step stability budget."""
    return [round(p90 * (1.0 + 0.01 * ((index % 3) - 1)), 3) for index in range(count)]


def sample(
    phase: str,
    *,
    mode: str = "aot",
    p50: float = 1.0,
    p90: float = 2.0,
    maximum: float = 3.0,
    load: str = "launcher-app-home-10s",
    flow_state: str | None = None,
    rounds: list[float] | None = None,
) -> dict:
    result = {
        "load": load,
        "mode": mode,
        "phase": phase,
        "p50": p50,
        "p90": p90,
        "max": maximum,
        "sample_count": 10,
        "warmup": 3,
        "rounds": stable_rounds(p90) if rounds is None else rounds,
    }
    if flow_state is not None:
        result["flow_state"] = flow_state
    return result


def complete_report() -> dict:
    return {
        "schema": "jsonui-perf-acceptance-input/1",
        "commit": "a" * 40,
        "board": "esp32_p4x_function_ev",
        "target": "esp32_p4x_function_ev",
        "build_id": "build-p4-001",
        "load": "launcher-app-home-10s",
        "unit": "ms",
        "run_id": "run-2026-11-30-001",
        "round_count": 10,
        "raw_evidence": {
            "path": "build/verification/device/p4/raw-serial.log",
            "sha256": "b" * 64,
        },
        "samples": [
            sample("create", p50=8, p90=10, maximum=12),
            sample("create", mode="native", p50=8, p90=10, maximum=12),
            sample("show"),
            sample("hide"),
            sample("sched", p50=0.5, p90=1, maximum=2),
            sample("fl", p50=0.1, p90=0.5, maximum=1),
            sample("fw", p50=0.1, p90=0.5, maximum=1),
            sample("e2e", p50=100, p90=200, maximum=300),
            sample("flow", flow_state="created"),
            sample("flow", p50=20, p90=30, maximum=40, flow_state="uncreated"),
        ],
    }


def matching_raw_log(data: dict) -> str:
    """Render a matching serial raw_evidence log for a structured perf report."""
    lines = [
        "I (100) boot: ESP-IDF device bench starting",
        (
            f"I (120) perf: JSONUI_PERF_META commit={data['commit']} "
            f"board={data['board']} target={data['target']} "
            f"build_id={data['build_id']} load={data['load']} "
            f"run_id={data['run_id']} unit={data['unit']} "
            f"round_count={data['round_count']}"
        ),
    ]
    for item in data["samples"]:
        parts = [
            f"mode={item['mode']}",
            f"phase={item['phase']}",
        ]
        if item.get("flow_state"):
            parts.append(f"flow_state={item['flow_state']}")
        parts.extend([
            f"p50={item['p50']}",
            f"p90={item['p90']}",
            f"max={item['max']}",
            f"sample_count={item['sample_count']}",
            f"warmup={item['warmup']}",
        ])
        if "rounds" in item:
            parts.append("rounds=" + ",".join(str(v) for v in item["rounds"]))
        lines.append("I (200) perf: JSONUI_PERF_SAMPLE " + " ".join(parts))
    return "\n".join(lines) + "\n"


def find_sample(report: dict, phase: str, mode: str = "aot", flow_state: str | None = None) -> dict:
    for item in report["samples"]:
        if item["mode"] != mode or item["phase"] != phase:
            continue
        if flow_state is not None and item.get("flow_state") != flow_state:
            continue
        return item
    raise AssertionError(f"sample not found: {mode}/{phase}/{flow_state}")


class PerfAcceptanceTests(unittest.TestCase):
    def test_parse_log(self) -> None:
        text = (
            "P5 B(aot) e2e: p50=2ms p90=3ms max=4ms\n"
            "P5 B(aot) show: p50=0ms p90=1ms max=2ms\n"
            "P5 A(runtime) e2e: p50=43ms p90=55ms max=61ms\n"
        )
        samples = parse_log(text)
        self.assertEqual(len(samples), 3)
        self.assertEqual(samples[0]["mode"], "B(aot)")
        self.assertEqual(samples[2]["p90"], 55)

    def test_complete_structured_report_passes(self) -> None:
        report = evaluate_report(complete_report(), "synthetic")
        self.assertEqual(report["status"], "PASS", report)
        self.assertEqual(report["schema_violations"], [])
        self.assertTrue(all(line["status"] == "PASS" for line in report["lines"]))

    def test_host_board_cannot_pass_device_acceptance(self) -> None:
        data = complete_report()
        data["board"] = "host"
        data["target"] = "host-golden"
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("board" in item for item in report["schema_violations"]))

    def test_report_echoes_validated_scope_metadata(self) -> None:
        data = complete_report()
        report = evaluate_report(data)
        self.assertEqual(report["metadata"], {
            "commit": data["commit"],
            "board": data["board"],
            "target": data["target"],
            "build_id": data["build_id"],
            "load": data["load"],
            "unit": "ms",
            "run_id": data["run_id"],
            "round_count": 10,
            "raw_evidence": {
                "path": data["raw_evidence"]["path"],
                "sha256": data["raw_evidence"]["sha256"],
                "verified": False,
            },
        })

    def test_clock_unit_must_be_ms(self) -> None:
        data = complete_report()
        data["unit"] = "us"
        self.assertEqual(evaluate_report(data)["status"], "FAIL")
        data = complete_report()
        del data["unit"]
        report = evaluate_report(data)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any("unit" in item for item in report["incomplete"]))

    def test_run_id_and_raw_evidence_are_consumed(self) -> None:
        for field in ("run_id", "raw_evidence"):
            with self.subTest(field=field):
                data = complete_report()
                del data[field]
                report = evaluate_report(data)
                self.assertEqual(report["status"], "INCOMPLETE", report)
                self.assertTrue(any(field in item for item in report["incomplete"]))

        for path, sha in ((None, "b" * 64), ("log.txt", "not-a-sha"), ("", "b" * 64)):
            with self.subTest(path=path, sha=sha):
                data = complete_report()
                data["raw_evidence"] = {"path": path, "sha256": sha}
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_round_count_and_per_sample_rounds_are_consumed(self) -> None:
        data = complete_report()
        del data["round_count"]
        self.assertEqual(evaluate_report(data)["status"], "INCOMPLETE")

        for value in (9, 10.5, True, "10"):
            with self.subTest(value=value):
                data = complete_report()
                data["round_count"] = value
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

        data = complete_report()
        find_sample(data, "show")["rounds"] = stable_rounds(2.0, count=9)
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("rounds" in item for item in report["schema_violations"]))

        for bad in ("10", [1] * 9 + [True], [1] * 9 + [-1]):
            with self.subTest(bad=bad):
                data = complete_report()
                find_sample(data, "show")["rounds"] = list(bad) if not isinstance(bad, str) else bad
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_ten_round_stability_is_wired_into_the_verdict(self) -> None:
        data = complete_report()
        report = evaluate_report(data)
        stability = [
            line for line in report["lines"] if "stability" in line["name"]
        ]
        self.assertEqual(len(stability), 1, report)
        self.assertEqual(stability[0]["status"], "PASS")

        # A >10 % consecutive step after warmup must fail the stability line.
        data = complete_report()
        item = find_sample(data, "e2e")
        item["rounds"] = [200.0] * 5 + [260.0] + [200.0] * 4
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any(
            line["status"] == "FAIL" and "stability" in line["name"]
            for line in report["lines"]
        ))

        # Missing e2e per-round series is INCOMPLETE, never PASS.
        data = complete_report()
        del find_sample(data, "e2e")["rounds"]
        report = evaluate_report(data)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any("stability" in item for item in report["incomplete"]))

    def test_expected_commit_rejects_a_stale_report(self) -> None:
        data = complete_report()
        self.assertEqual(
            evaluate_report(data, expected_commit=data["commit"])["status"], "PASS"
        )
        report = evaluate_report(data, expected_commit="c" * 40)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("commit" in item for item in report["schema_violations"]))

    def test_expected_build_id_rejects_a_stale_report(self) -> None:
        data = complete_report()
        self.assertEqual(
            evaluate_report(data, expected_build_id="build-p4-001")["status"], "PASS"
        )
        self.assertEqual(
            evaluate_report(data, expected_build_id="build-p4-999")["status"], "FAIL"
        )

    def test_every_absolute_max_limit_is_enforced(self) -> None:
        limits = {
            "show": 40,
            "hide": 40,
            "sched": 10,
            "fl": 2,
            "fw": 2,
            "e2e": 2500,
        }
        for phase, limit in limits.items():
            with self.subTest(phase=phase):
                data = complete_report()
                item = find_sample(data, phase)
                item["p50"] = 0
                item["p90"] = 0
                item["max"] = limit + 1
                item["rounds"] = [0.0] * 10
                report = evaluate_report(data)
                self.assertEqual(report["status"], "FAIL")
                self.assertTrue(any(line["status"] == "FAIL" for line in report["lines"]))

    def test_every_absolute_p90_limit_is_enforced(self) -> None:
        limits = {
            "show": 20,
            "hide": 20,
            "sched": 5,
            "fl": 1,
            "fw": 1,
            "e2e": 2000,
        }
        for phase, limit in limits.items():
            with self.subTest(phase=phase):
                data = complete_report()
                item = find_sample(data, phase)
                item["p50"] = 0
                item["p90"] = limit + 1
                item["max"] = limit + 1
                item["rounds"] = [float(limit + 1)] * 10
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_flow_limits_are_separate_for_created_and_uncreated(self) -> None:
        for flow_state, p90_limit, max_limit in (("created", 20, 40), ("uncreated", 50, 100)):
            with self.subTest(flow_state=flow_state):
                data = complete_report()
                item = find_sample(data, "flow", flow_state=flow_state)
                item["p90"] = p90_limit + 1
                item["max"] = max_limit + 1
                item["rounds"] = [float(p90_limit + 1)] * 10
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_aot_create_relative_limits_use_native_baseline(self) -> None:
        data = complete_report()
        find_sample(data, "create", mode="native").update(
            p50=10, p90=10, max=10, rounds=[10.0] * 10,
        )
        find_sample(data, "create").update(
            p50=20, p90=20, max=50, rounds=[20.0] * 10,
        )
        self.assertEqual(evaluate_report(data)["status"], "PASS")
        find_sample(data, "create")["p90"] = 20.1
        self.assertEqual(evaluate_report(data)["status"], "FAIL")
        find_sample(data, "create").update(p90=20, max=50.1)
        self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_rounds_exceeding_max_or_all_above_p90_are_fail(self) -> None:
        data = complete_report()
        item = find_sample(data, "show")
        item["rounds"] = [2.0] * 9 + [3.5]  # exceeds sample max=3.0
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("exceeds sample max" in item for item in report["schema_violations"]))

        data = complete_report()
        item = find_sample(data, "show")
        item["rounds"] = [2.5] * 10  # every round > sample p90=2.0
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("exceeds sample p90" in item for item in report["schema_violations"]))

    def test_missing_required_samples_are_incomplete(self) -> None:
        required = (
            ("create", "aot", None),
            ("create", "native", None),
            ("hide", "aot", None),
            ("fw", "aot", None),
            ("flow", "aot", "created"),
            ("flow", "aot", "uncreated"),
        )
        for phase, mode, flow_state in required:
            with self.subTest(phase=phase, mode=mode, flow_state=flow_state):
                data = complete_report()
                data["samples"] = [
                    item for item in data["samples"]
                    if not (
                        item["phase"] == phase
                        and item["mode"] == mode
                        and item.get("flow_state") == flow_state
                    )
                ]
                report = evaluate_report(data)
                self.assertEqual(report["status"], "INCOMPLETE", report)
                self.assertEqual(report["schema_violations"], [])
                self.assertTrue(any(line["status"] == "NO_DATA" for line in report["lines"]))

    def test_approximate_field_name_is_fail(self) -> None:
        data = complete_report()
        item = find_sample(data, "show")
        item["p95"] = item.pop("p90")
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("p90" in violation for violation in report["schema_violations"]))

    def test_invalid_numbers_are_fail(self) -> None:
        invalid_values = (True, -1, math.nan, math.inf, "2")
        for value in invalid_values:
            with self.subTest(value=value):
                data = complete_report()
                find_sample(data, "show")["p90"] = value
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_malformed_string_container_types_fail_without_crashing(self) -> None:
        for field, value in (
            ("mode", []),
            ("phase", {}),
            ("flow_state", []),
            ("load", {}),
        ):
            with self.subTest(field=field, value=value):
                data = complete_report()
                item = find_sample(data, "flow", flow_state="created") if field == "flow_state" else find_sample(data, "show")
                item[field] = value
                report = evaluate_report(data)
                self.assertEqual(report["status"], "FAIL")
                self.assertTrue(report["schema_violations"])

    def test_huge_integer_is_fail_without_overflow(self) -> None:
        data = complete_report()
        find_sample(data, "show")["p90"] = 10 ** 10000
        self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_empty_structured_samples_are_incomplete(self) -> None:
        data = complete_report()
        data["samples"] = []
        report = evaluate_report(data)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertEqual(report["schema_violations"], [])
        self.assertTrue(report["incomplete"])

    def test_reversed_percentiles_are_fail(self) -> None:
        data = complete_report()
        find_sample(data, "show").update(p50=3, p90=2, max=1)
        self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_sample_count_and_warmup_minimums_are_enforced(self) -> None:
        for field, value in (("sample_count", 9), ("sample_count", True), ("warmup", 2), ("warmup", True)):
            with self.subTest(field=field, value=value):
                data = complete_report()
                find_sample(data, "show")[field] = value
                self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_load_mismatch_is_fail(self) -> None:
        data = complete_report()
        find_sample(data, "show")["load"] = "different-load"
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("load" in violation for violation in report["schema_violations"]))

    def test_duplicate_phase_is_fail(self) -> None:
        data = complete_report()
        data["samples"].append(copy.deepcopy(find_sample(data, "show")))
        self.assertEqual(evaluate_report(data)["status"], "FAIL")

    def test_legacy_log_enforces_max_and_cannot_pass_without_schema(self) -> None:
        text = "\n".join(
            f"P5 B(aot) {field}: p50=0ms p90=0ms max={maximum}ms"
            for field, maximum in (
                ("show", 9999), ("hide", 1), ("e2e", 1), ("sched", 1), ("fl", 1), ("fw", 1),
            )
        )
        report = evaluate(text, "legacy")
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any(line["status"] == "FAIL" for line in report["lines"]))
        self.assertTrue(report["incomplete"])

    def test_legacy_in_budget_log_is_incomplete_exit_two_and_over_budget_is_fail_exit_one(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            in_budget = root / "in_budget.log"
            in_budget.write_text(
                "\n".join(
                    f"P5 B(aot) {field}: p50=0ms p90=0ms max=1ms"
                    for field in ("show", "hide", "e2e", "sched", "fl", "fw")
                ) + "\n",
                encoding="utf-8",
            )
            out_ok = root / "in_budget.report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--log", str(in_budget), "--report", str(out_ok)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            payload = json.loads(out_ok.read_text())
            self.assertEqual(payload["status"], "INCOMPLETE")
            self.assertEqual(payload["schema_violations"], [])
            self.assertTrue(payload["incomplete"])

            over_budget = root / "over_budget.log"
            over_budget.write_text("P5 B(aot) show: p50=0ms p90=0ms max=9999ms\n", encoding="utf-8")
            out_fail = root / "over_budget.report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--log", str(over_budget), "--report", str(out_fail)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(out_fail.read_text())["status"], "FAIL")

    def test_empty_log_is_incomplete_never_pass(self) -> None:
        report = evaluate("", "empty")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(all(line["status"] == "NO_DATA" for line in report["lines"]))

    def test_cli_incomplete_is_nonzero(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log = root / "empty.log"
            log.write_text("boot only\n", encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--log", str(log), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "INCOMPLETE")

    def test_cli_missing_input_is_incomplete_nonzero(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(root / "missing.json"), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "INCOMPLETE")

    def test_cli_invalid_utf8_writes_fail_report(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "bad.json"
            source.write_bytes(b"\xff")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "FAIL")

    def test_cli_complete_json_passes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data = complete_report()
            raw_log = root / "raw-serial.log"
            raw_log.write_text(matching_raw_log(data), encoding="utf-8")
            data["raw_evidence"] = {
                "path": "raw-serial.log",
                "sha256": hashlib.sha256(raw_log.read_bytes()).hexdigest(),
            }
            source = root / "perf.json"
            source.write_text(json.dumps(data), encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "PASS")
            self.assertTrue(payload["metadata"]["raw_evidence"]["verified"])

    def test_cli_raw_evidence_boot_only_is_incomplete_and_mismatched_run_is_fail(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"

            # 1. Boot-only log with valid SHA-256 -> INCOMPLETE (rc=2, verified=False)
            data = complete_report()
            boot_log = root / "boot-only.log"
            boot_log.write_text("I (10) boot: ESP-IDF v6.0 starting\n", encoding="utf-8")
            data["raw_evidence"] = {
                "path": "boot-only.log",
                "sha256": hashlib.sha256(boot_log.read_bytes()).hexdigest(),
            }
            source = root / "perf.json"
            source.write_text(json.dumps(data), encoding="utf-8")
            res_boot = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_boot.returncode, 2, res_boot.stdout + res_boot.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "INCOMPLETE")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])

            # 2. Another run's log (different run_id) with valid SHA-256 -> FAIL (rc=1)
            other_run = complete_report()
            other_run["run_id"] = "run-other-999"
            other_log = root / "other-run.log"
            other_log.write_text(matching_raw_log(other_run), encoding="utf-8")
            data["raw_evidence"] = {
                "path": "other-run.log",
                "sha256": hashlib.sha256(other_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_other = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_other.returncode, 1, res_other.stdout + res_other.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("run_id" in item for item in payload["schema_violations"]))

            # 3. Same run_id but mismatched measurement value with valid SHA-256 -> FAIL (rc=1)
            mutated = complete_report()
            find_sample(mutated, "show")["p90"] = 9.0
            mutated_log = root / "mutated-run.log"
            mutated_log.write_text(matching_raw_log(mutated), encoding="utf-8")
            data["raw_evidence"] = {
                "path": "mutated-run.log",
                "sha256": hashlib.sha256(mutated_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_mut = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_mut.returncode, 1, res_mut.stdout + res_mut.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("aot/show" in item for item in payload["schema_violations"]))

    def test_cli_raw_evidence_requires_sample_count_warmup_unit_and_round_count(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"
            source = root / "perf.json"

            # 1. Strip sample_count, warmup, unit, round_count from matching log -> INCOMPLETE (rc=2, verified=False)
            data = complete_report()
            stripped_lines = []
            for line in matching_raw_log(data).splitlines():
                tokens = [
                    tok for tok in line.split()
                    if not tok.startswith(("sample_count=", "warmup=", "unit=", "round_count="))
                ]
                stripped_lines.append(" ".join(tokens))
            stripped_log = root / "stripped.log"
            stripped_log.write_text("\n".join(stripped_lines) + "\n", encoding="utf-8")
            data["raw_evidence"] = {
                "path": "stripped.log",
                "sha256": hashlib.sha256(stripped_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_inc = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_inc.returncode, 2, res_inc.stdout + res_inc.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "INCOMPLETE")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("sample_count" in item for item in payload["incomplete"]))
            self.assertTrue(any("warmup" in item for item in payload["incomplete"]))
            self.assertTrue(any("unit" in item for item in payload["incomplete"]))
            self.assertTrue(any("round_count" in item for item in payload["incomplete"]))

            # 2. Mismatched sample_count / warmup in raw log -> FAIL (rc=1, verified=False)
            bad_counts = complete_report()
            find_sample(bad_counts, "show")["sample_count"] = 99
            bad_log = root / "bad-counts.log"
            bad_log.write_text(matching_raw_log(bad_counts), encoding="utf-8")
            data["raw_evidence"] = {
                "path": "bad-counts.log",
                "sha256": hashlib.sha256(bad_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_fail = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_fail.returncode, 1, res_fail.stdout + res_fail.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("sample_count" in item for item in payload["schema_violations"]))

    def test_cli_raw_evidence_rejects_duplicate_kv_fields_on_same_line(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"
            source = root / "perf.json"

            # 1. Valid single-line records -> PASS (rc=0, verified=True)
            data = complete_report()
            base_text = matching_raw_log(data)
            valid_log = root / "valid.log"
            valid_log.write_text(base_text, encoding="utf-8")
            data["raw_evidence"] = {
                "path": "valid.log",
                "sha256": hashlib.sha256(valid_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_pass = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_pass.returncode, 0, res_pass.stdout + res_pass.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "PASS")
            self.assertTrue(payload["metadata"]["raw_evidence"]["verified"])

            # 2. Missing sample_count -> INCOMPLETE (rc=2, verified=False)
            missing_text = base_text.replace("sample_count=10", "", 1)
            missing_log = root / "missing.log"
            missing_log.write_text(missing_text, encoding="utf-8")
            data["raw_evidence"] = {
                "path": "missing.log",
                "sha256": hashlib.sha256(missing_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_inc = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_inc.returncode, 2, res_inc.stdout + res_inc.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "INCOMPLETE")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])

            # 3. Duplicate sample_count on the same JSONUI_PERF_SAMPLE line -> FAIL (rc=1)
            dup_sample_text = base_text.replace(
                "sample_count=10", "sample_count=1 sample_count=10", 1
            )
            dup_sample_log = root / "dup-sample.log"
            dup_sample_log.write_text(dup_sample_text, encoding="utf-8")
            data["raw_evidence"] = {
                "path": "dup-sample.log",
                "sha256": hashlib.sha256(dup_sample_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_dup_sample = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_dup_sample.returncode, 1, res_dup_sample.stdout + res_dup_sample.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("duplicate key" in item for item in payload["schema_violations"]))

            # 4. Duplicate round_count on the same JSONUI_PERF_META line -> FAIL (rc=1)
            dup_meta_text = base_text.replace(
                "round_count=10", "round_count=1 round_count=10", 1
            )
            dup_meta_log = root / "dup-meta.log"
            dup_meta_log.write_text(dup_meta_text, encoding="utf-8")
            data["raw_evidence"] = {
                "path": "dup-meta.log",
                "sha256": hashlib.sha256(dup_meta_log.read_bytes()).hexdigest(),
            }
            source.write_text(json.dumps(data), encoding="utf-8")
            res_dup_meta = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(res_dup_meta.returncode, 1, res_dup_meta.stdout + res_dup_meta.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertFalse(payload["metadata"]["raw_evidence"]["verified"])
            self.assertTrue(any("duplicate key" in item for item in payload["schema_violations"]))

    def test_cli_raw_evidence_missing_is_incomplete_and_tampered_is_fail(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data = complete_report()
            data["raw_evidence"] = {"path": "missing-serial.log", "sha256": "b" * 64}
            source = root / "perf.json"
            source.write_text(json.dumps(data), encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "INCOMPLETE")

            raw_log = root / "raw-serial.log"
            raw_log.write_text("actual serial output\n", encoding="utf-8")
            data["raw_evidence"] = {"path": "raw-serial.log", "sha256": "0" * 64}
            source.write_text(json.dumps(data), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertTrue(any("sha256 mismatch" in item.lower() for item in payload["schema_violations"]))

            data["raw_evidence"] = {"path": "../outside.log", "sha256": "0" * 64}
            source.write_text(json.dumps(data), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "FAIL")

    def test_cli_duplicate_board_key_cannot_spoof_device_pass(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "dup-board.json"
            text = json.dumps(complete_report()).replace(
                '"board": "esp32_p4x_function_ev"',
                '"board": "host", "board": "esp32_p4x_function_ev"',
                1,
            )
            source.write_text(text, encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertTrue(any("duplicate" in item for item in payload["schema_violations"]))

    def test_cli_duplicate_p90_key_cannot_spoof_threshold_pass(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "dup-p90.json"
            text = json.dumps(complete_report()).replace(
                '"p90": 10', '"p90": 9999, "p90": 10'
            )
            source.write_text(text, encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertTrue(any("duplicate" in item for item in payload["schema_violations"]))

    def test_native_create_huge_integer_is_fail_without_overflow(self) -> None:
        data = complete_report()
        native = find_sample(data, "create", mode="native")
        native["p50"] = native["p90"] = native["max"] = 10 ** 400
        report = evaluate_report(data)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(report["schema_violations"])

    def test_native_create_float_max_is_fail_without_infinity(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "float-max.json"
            data = complete_report()
            native = find_sample(data, "create", mode="native")
            native["p50"] = native["p90"] = native["max"] = sys.float_info.max
            source.write_text(json.dumps(data), encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(source), "--report", str(output)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            raw = output.read_text()
            self.assertNotIn("Infinity", raw)
            self.assertNotIn("NaN", raw)
            self.assertEqual(json.loads(raw)["status"], "FAIL")

    def test_evaluation_exception_still_writes_fail_report(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "perf.json"
            source.write_text(json.dumps(complete_report()), encoding="utf-8")
            output = root / "report.json"
            code = (
                "import sys; sys.path.insert(0, %r); "
                "import check_perf_acceptance as m; "
                "m.evaluate_report = lambda *a, **k: (_ for _ in ()).throw(RuntimeError('boom')); "
                "raise SystemExit(m.main(['--input', %r, '--report', %r]))"
            ) % (str(ROOT / "tools" / "golden"), str(source), str(output))
            result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            payload = json.loads(output.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertTrue(any("evaluation error" in item for item in payload["schema_violations"]))


class PerfProbeSchemaTests(unittest.TestCase):
    def test_canonical_samples_match_complete_report(self) -> None:
        wanted = {
            (item["mode"], item["phase"], item.get("flow_state"))
            for item in canonical_samples()
        }
        actual = {
            (item["mode"], item["phase"], item.get("flow_state"))
            for item in complete_report()["samples"]
        }
        self.assertEqual(wanted, actual)

    def test_every_canonical_sample_is_required(self) -> None:
        for required in canonical_samples():
            with self.subTest(sample=required):
                data = complete_report()
                data["samples"] = [
                    item for item in data["samples"]
                    if (item["mode"], item["phase"], item.get("flow_state")) != (
                        required["mode"], required["phase"], required.get("flow_state")
                    )
                ]
                report = evaluate_report(data)
                self.assertEqual(report["status"], "INCOMPLETE", report)
                self.assertTrue(any(line["status"] == "NO_DATA" for line in report["lines"]))

    def test_descriptor_declares_full_schema_contract(self) -> None:
        descriptor = schema_descriptor()
        self.assertEqual(descriptor["input_schema"], "jsonui-perf-acceptance-input/1")
        self.assertEqual(len(descriptor["canonical_samples"]), 10)
        self.assertEqual(descriptor["flow_states"], ["created", "uncreated"])
        self.assertEqual(descriptor["sample_count_min"], 10)
        self.assertEqual(descriptor["warmup_min"], 3)
        self.assertEqual(descriptor["exit_codes"], {"PASS": 0, "FAIL": 1, "INCOMPLETE": 2})
        self.assertIn("native", descriptor["create_relation"])
        self.assertIn("show", descriptor["absolute_limits_ms"])
        self.assertEqual(descriptor["clock_unit"], "ms")
        self.assertEqual(descriptor["round_count_min"], 10)
        self.assertEqual(descriptor["stability_max_step_ratio"], 0.10)
        self.assertEqual(descriptor["stability_warmup_rounds"], 3)
        self.assertEqual(
            set(descriptor["provenance_keys"]), {"unit", "run_id", "raw_evidence", "round_count"}
        )
        self.assertIn("rounds", descriptor["optional_sample_keys"])
        self.assertEqual(
            descriptor["required_rounds_samples"], [{"phase": "e2e", "mode": "aot"}]
        )

    def test_cli_expected_commit_mismatch_is_fail(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "perf.json"
            source.write_text(json.dumps(complete_report()), encoding="utf-8")
            output = root / "report.json"
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT), "--input", str(source),
                    "--expected-commit", "c" * 40, "--report", str(output),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "FAIL")

    def test_emit_schema_cli_and_schema_is_not_an_input(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--emit-schema"],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            descriptor = json.loads(result.stdout)
            self.assertEqual(descriptor["schema"], "jsonui-perf-acceptance-schema/1")
            self.assertEqual(len(descriptor["canonical_samples"]), 10)

            schema_file = root / "schema.json"
            schema_file.write_text(result.stdout, encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--input", str(schema_file), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertEqual(json.loads(output.read_text())["status"], "FAIL")


if __name__ == "__main__":
    unittest.main()
