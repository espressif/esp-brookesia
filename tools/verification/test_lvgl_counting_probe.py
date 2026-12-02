"""Tests for the fail-closed LVGL counting-probe judge."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "verification"))

from lvgl_counting_probe import CONTRACT, SCHEMA, assess, main as probe_main, parse_probe_log  # noqa: E402

SCRIPT = ROOT / "tools" / "verification" / "lvgl_counting_probe.py"


def snapshot(context: str, *, heap: int = 100, peak: int = 120, objects: int = 10,
             monitor: str = "counting", task: str = "lv_adapter", hwm: int = 512,
             round_id: int | None = None) -> str:
    round_part = f"round={round_id} " if round_id is not None else ""
    return (
        f"I (123) main: LVGL_PROBE v=1 monitor={monitor} {round_part}context={context} "
        f"heap_used={heap} heap_peak={peak} objects={objects} "
        f"task={task} stack_hwm={hwm}"
    )


class LvglCountingProbeTests(unittest.TestCase):
    def test_parses_idf_prefixed_snapshot(self) -> None:
        snapshots, violations, declarations = parse_probe_log(snapshot("before"))
        self.assertEqual(violations, [])
        self.assertEqual(declarations, [])
        self.assertEqual(len(snapshots), 1)
        self.assertEqual(snapshots[0]["heap_used"], 100)
        self.assertEqual(snapshots[0]["stack_hwm"], 512)

    def test_clib_declaration_is_incomplete_never_pass(self) -> None:
        text = "LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB\n"
        report = assess(text, "clib")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(report["incomplete"])
        self.assertEqual(report["metrics"], {})

    def test_no_snapshots_is_incomplete(self) -> None:
        report = assess("boot only\n")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any(line["status"] == "INCOMPLETE" for line in report["lines"]))

    def test_malformed_record_is_fail(self) -> None:
        report = assess("LVGL_PROBE v=1 monitor=counting context=before heap_used=x\n")
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(report["violations"])

    def test_single_snapshot_cannot_claim_no_growth(self) -> None:
        report = assess(snapshot("before") + "\n")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any("before/after" in item for item in report["incomplete"]))

    def test_before_after_no_growth_passes_with_real_monitor(self) -> None:
        text = "\n".join([
            snapshot("before", heap=100, peak=140, objects=10),
            snapshot("after", heap=100, peak=140, objects=10),
        ]) + "\n"
        report = assess(text, "pair")
        self.assertEqual(report["status"], "PASS", report)
        self.assertEqual(report["metrics"]["heap_used_before_bytes"], 100)
        self.assertEqual(report["metrics"]["objects_after"], 10)
        self.assertIs(report["metrics"]["no_growth"], True)
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 0)
        self.assertEqual(report["metrics"]["object_delta"], 0)

    def test_mixed_monitor_before_and_after_is_fail(self) -> None:
        text = "\n".join([
            snapshot("before", monitor="counting"),
            snapshot("after", monitor="builtin"),
        ]) + "\n"
        report = assess(text, "mixed-monitor")
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("monitor" in item for item in report["violations"]))

    def test_heap_growth_is_fail_even_when_after_equals_nothing_else(self) -> None:
        text = "\n".join([
            snapshot("before", heap=100),
            snapshot("after", heap=101),
        ]) + "\n"
        report = assess(text, "growth")
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("heap_used" in line["name"] for line in report["lines"]
                            if line["status"] == "FAIL"))

    def test_object_growth_is_fail(self) -> None:
        text = "\n".join([
            snapshot("before", objects=10),
            snapshot("after", objects=11),
        ]) + "\n"
        report = assess(text, "growth")
        self.assertEqual(report["status"], "FAIL")

    def test_reversed_after_before_order_is_incomplete(self) -> None:
        text = "\n".join([
            snapshot("after", heap=100, objects=10),
            snapshot("before", heap=100, objects=10),
        ]) + "\n"
        report = assess(text, "reversed")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertIsNone(report["no_growth"])
        self.assertTrue(any("out-of-order" in item for item in report["incomplete"]))

    def test_multi_round_growth_in_one_round_is_not_masked_by_higher_round(self) -> None:
        text = "\n".join([
            # Round 1 grows by +50 bytes
            snapshot("before", heap=100, objects=10),
            snapshot("after", heap=150, objects=10),
            # Round 2 starts higher and drops, which would mask round 1 under global max()
            snapshot("before", heap=300, objects=12),
            snapshot("after", heap=120, objects=10),
        ]) + "\n"
        report = assess(text, "multi-round-growth")
        self.assertEqual(report["status"], "FAIL")
        self.assertEqual(report["metrics"]["round_count"], 2)
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 50)
        self.assertIs(report["no_growth"], False)

    def test_trailing_unpaired_before_is_incomplete(self) -> None:
        text = "\n".join([
            snapshot("before", heap=100, objects=10),
            snapshot("after", heap=100, objects=10),
            snapshot("before", heap=100, objects=10),
        ]) + "\n"
        report = assess(text, "trailing")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any("unpaired" in item for item in report["incomplete"]))

    def test_dropped_after_before_next_round_for_same_task_cannot_mask_growth(self) -> None:
        # Exact reproducer: round 1 drops its after (before=400/40), round 2 grows 100/10 -> 125/11.
        text = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter"),
            snapshot("before", heap=100, objects=10, task="lv_adapter"),
            snapshot("after", heap=125, objects=11, task="lv_adapter"),
        ]) + "\n"
        report = assess(text, "dropped-after-growth")
        self.assertEqual(report["status"], "FAIL", report)
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 25)
        self.assertEqual(report["metrics"]["object_delta"], 1)
        self.assertTrue(any("unpaired before" in item for item in report["incomplete"]))

        # Even if round 2 has no growth, the missing round 1 after keeps status INCOMPLETE.
        text_no_growth = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter"),
            snapshot("before", heap=100, objects=10, task="lv_adapter"),
            snapshot("after", heap=100, objects=10, task="lv_adapter"),
        ]) + "\n"
        report_inc = assess(text_no_growth, "dropped-after-no-growth")
        self.assertEqual(report_inc["status"], "INCOMPLETE", report_inc)
        self.assertTrue(any("unpaired before" in item for item in report_inc["incomplete"]))

        # Multi-task round missing one task's after snapshot is INCOMPLETE.
        text_missing_task = "\n".join([
            snapshot("before", heap=100, objects=10, task="lv_adapter", round_id=1),
            snapshot("before", heap=100, objects=10, task="gui_worker", round_id=1),
            snapshot("after", heap=100, objects=10, task="lv_adapter", round_id=1),
        ]) + "\n"
        report_task = assess(text_missing_task, "missing-task-after")
        self.assertEqual(report_task["status"], "INCOMPLETE", report_task)
        self.assertTrue(any("missing after snapshot for task gui_worker" in item for item in report_task["incomplete"]))

    def test_multitask_cross_round_dropped_snapshots_cannot_mask_growth_or_pass(self) -> None:
        # Exact reviewer reproducer WITHOUT round id:
        # round 1 keeps before lv_adapter=400/40 (drops after),
        # round 2 has before gui_worker=100/10, after gui_worker=125/11, after lv_adapter=400/40.
        text_legacy_growth = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter"),
            snapshot("before", heap=100, objects=10, task="gui_worker"),
            snapshot("after", heap=125, objects=11, task="gui_worker"),
            snapshot("after", heap=400, objects=40, task="lv_adapter"),
        ]) + "\n"
        report = assess(text_legacy_growth, "multitask-cross-round-legacy")
        self.assertEqual(report["status"], "FAIL", report)
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 25)
        self.assertEqual(report["metrics"]["object_delta"], 1)
        self.assertTrue(any("lack producer round=<id>" in item for item in report["incomplete"]))

        # Same shape WITHOUT round id and NO growth must still be INCOMPLETE (cannot prove alignment).
        text_legacy_no_growth = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter"),
            snapshot("before", heap=100, objects=10, task="gui_worker"),
            snapshot("after", heap=100, objects=10, task="gui_worker"),
            snapshot("after", heap=400, objects=40, task="lv_adapter"),
        ]) + "\n"
        report_legacy_inc = assess(text_legacy_no_growth, "multitask-legacy-no-round")
        self.assertEqual(report_legacy_inc["status"], "INCOMPLETE", report_legacy_inc)

        # With producer round IDs: round 1 drops after, round 2 drops lv_adapter before,
        # gui_worker grows 100/10 -> 125/11 => FAIL + missing records noted in incomplete.
        text_round_growth = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter", round_id=1),
            snapshot("before", heap=100, objects=10, task="gui_worker", round_id=2),
            snapshot("after", heap=125, objects=11, task="gui_worker", round_id=2),
            snapshot("after", heap=400, objects=40, task="lv_adapter", round_id=2),
        ]) + "\n"
        report_rg = assess(text_round_growth, "multitask-round-growth")
        self.assertEqual(report_rg["status"], "FAIL", report_rg)
        self.assertEqual(report_rg["metrics"]["heap_delta_bytes"], 25)
        self.assertEqual(report_rg["metrics"]["object_delta"], 1)
        self.assertTrue(any("round 1 missing after" in item for item in report_rg["incomplete"]))
        self.assertTrue(any("round 2 missing before" in item for item in report_rg["incomplete"]))

        # Same with NO growth in round 2 => INCOMPLETE (never PASS when either round drops records).
        text_round_inc = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter", round_id=1),
            snapshot("before", heap=100, objects=10, task="gui_worker", round_id=2),
            snapshot("after", heap=100, objects=10, task="gui_worker", round_id=2),
            snapshot("after", heap=400, objects=40, task="lv_adapter", round_id=2),
        ]) + "\n"
        report_ri = assess(text_round_inc, "multitask-round-incomplete")
        self.assertEqual(report_ri["status"], "INCOMPLETE", report_ri)

        # Complete multi-task two-round log with producer round IDs => PASS.
        text_complete = "\n".join([
            snapshot("before", heap=400, objects=40, task="lv_adapter", round_id=1),
            snapshot("before", heap=100, objects=10, task="gui_worker", round_id=1),
            snapshot("after", heap=400, objects=40, task="lv_adapter", round_id=1),
            snapshot("after", heap=100, objects=10, task="gui_worker", round_id=1),
            snapshot("before", heap=400, objects=40, task="lv_adapter", round_id=2),
            snapshot("before", heap=100, objects=10, task="gui_worker", round_id=2),
            snapshot("after", heap=400, objects=40, task="lv_adapter", round_id=2),
            snapshot("after", heap=100, objects=10, task="gui_worker", round_id=2),
        ]) + "\n"
        report_ok = assess(text_complete, "multitask-round-complete")
        self.assertEqual(report_ok["status"], "PASS", report_ok)
        self.assertEqual(report_ok["metrics"]["round_count"], 2)

    def test_clib_declaration_blocks_pass_even_with_numbers(self) -> None:
        text = "\n".join([
            "LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB",
            snapshot("before"),
            snapshot("after"),
        ]) + "\n"
        report = assess(text, "mixed")
        self.assertEqual(report["status"], "INCOMPLETE")

    def test_contract_documents_clib_and_hooks(self) -> None:
        self.assertIn("LV_STDLIB_CLIB", CONTRACT)
        self.assertIn("LV_USE_STDLIB_MALLOC=LV_STDLIB_CUSTOM", CONTRACT)
        self.assertIn("heap_used", CONTRACT)
        self.assertIn("objects", CONTRACT)
        self.assertIn("stack_hwm", CONTRACT)

    def test_cli_clib_returns_two(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log = root / "probe.log"
            log.write_text(
                "LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB\n",
                encoding="utf-8",
            )
            output = root / "report.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--log", str(log), "--report", str(output)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            body = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(body["status"], "INCOMPLETE")
            self.assertEqual(body["schema"], SCHEMA)

    def test_cli_emit_contract(self) -> None:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--emit-contract"],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("LVGL_PROBE v=1 monitor=counting", result.stdout)


class LvglCountingProbeFixtureTests(unittest.TestCase):
    """Deterministic fixtures prove PASS/FAIL/INCOMPLETE without device data."""

    FIXTURES = ROOT / "tools" / "verification" / "fixtures" / "lvgl_probe"

    def run_fixture(self, name: str) -> tuple[int, dict]:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "report.json"
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--log", str(self.FIXTURES / name),
                    "--report", str(output),
                ],
                capture_output=True, text=True,
            )
            self.assertTrue(output.is_file(), result.stdout + result.stderr)
            return result.returncode, json.loads(output.read_text(encoding="utf-8"))

    def test_counting_no_growth_fixture_passes(self) -> None:
        code, report = self.run_fixture("counting_no_growth.log")
        self.assertEqual(code, 0, report)
        self.assertEqual(report["status"], "PASS")
        self.assertTrue(report["no_growth"])
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 0)
        self.assertEqual(report["metrics"]["object_delta"], 0)
        self.assertEqual(
            report["metrics"]["task_stack_hwm_words"],
            {"lv_adapter": 1024, "gui_worker": 2048},
        )

    def test_counting_growth_fixture_fails(self) -> None:
        code, report = self.run_fixture("counting_growth.log")
        self.assertEqual(code, 1, report)
        self.assertEqual(report["status"], "FAIL")
        self.assertFalse(report["no_growth"])
        self.assertEqual(report["metrics"]["heap_delta_bytes"], 4096)
        self.assertEqual(report["metrics"]["object_delta"], 1)

    def test_clib_fixture_stays_incomplete(self) -> None:
        code, report = self.run_fixture("clib_no_data.log")
        self.assertEqual(code, 2, report)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertIsNone(report["no_growth"])
        self.assertEqual(report["metrics"], {})

    def test_expected_rounds_enforces_per_round_coverage(self) -> None:
        one_round = "\n".join([
            "LVGL_PROBE v=1 monitor=counting round=1 context=before heap_used=1000 heap_peak=1200 objects=10 task=host_main stack_hwm=0",
            "LVGL_PROBE v=1 monitor=counting round=1 context=after heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
        ])
        two_rounds = "\n".join([
            one_round,
            "LVGL_PROBE v=1 monitor=counting round=2 context=before heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
            "LVGL_PROBE v=1 monitor=counting round=2 context=after heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
        ])
        two_rounds_r1_growth = "\n".join([
            "LVGL_PROBE v=1 monitor=counting round=1 context=before heap_used=1000 heap_peak=1200 objects=10 task=host_main stack_hwm=0",
            "LVGL_PROBE v=1 monitor=counting round=1 context=after heap_used=1128 heap_peak=1300 objects=11 task=host_main stack_hwm=0",
            "LVGL_PROBE v=1 monitor=counting round=2 context=before heap_used=1128 heap_peak=1300 objects=11 task=host_main stack_hwm=0",
            "LVGL_PROBE v=1 monitor=counting round=2 context=after heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
        ])

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            one_path = root / "one.log"
            two_path = root / "two.log"
            r1_growth_path = root / "r1_growth.log"
            rep = root / "report.json"
            one_path.write_text(one_round + "\n", encoding="utf-8")
            two_path.write_text(two_rounds + "\n", encoding="utf-8")
            r1_growth_path.write_text(two_rounds_r1_growth + "\n", encoding="utf-8")

            # 1 round when 2 rounds expected -> INCOMPLETE (rc=2)
            code = probe_main(["--log", str(one_path), "--report", str(rep), "--expected-rounds", "2"])
            report = json.loads(rep.read_text(encoding="utf-8"))
            self.assertEqual(code, 2, report)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertFalse(report["no_growth"])
            self.assertEqual(report["metrics"]["round_count"], 1)
            self.assertEqual(report["metrics"]["expected_rounds"], 2)

            # 2 complete no-growth rounds when 2 rounds expected -> PASS (rc=0)
            code = probe_main(["--log", str(two_path), "--report", str(rep), "--expected-rounds", "2"])
            report = json.loads(rep.read_text(encoding="utf-8"))
            self.assertEqual(code, 0, report)
            self.assertEqual(report["status"], "PASS")
            self.assertTrue(report["no_growth"])
            self.assertEqual(report["metrics"]["round_count"], 2)

            # Round 1 grows and round 2 reclaims -> per-round judge still FAIL (rc=1)
            code = probe_main(["--log", str(r1_growth_path), "--report", str(rep), "--expected-rounds", "2"])
            report = json.loads(rep.read_text(encoding="utf-8"))
            self.assertEqual(code, 1, report)
            self.assertEqual(report["status"], "FAIL")
            self.assertFalse(report["no_growth"])
            self.assertEqual(report["metrics"]["heap_delta_bytes"], 128)
            self.assertEqual(report["metrics"]["object_delta"], 1)

            # Round 1 and round 3 (missing round 2) under --expected-rounds 2 -> INCOMPLETE (rc=2)
            gap_rounds = "\n".join([
                one_round,
                "LVGL_PROBE v=1 monitor=counting round=3 context=before heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
                "LVGL_PROBE v=1 monitor=counting round=3 context=after heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
            ])
            gap_path = root / "gap_r1_r3.log"
            gap_path.write_text(gap_rounds + "\n", encoding="utf-8")
            code = probe_main(["--log", str(gap_path), "--report", str(rep), "--expected-rounds", "2"])
            report = json.loads(rep.read_text(encoding="utf-8"))
            self.assertEqual(code, 2, report)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertFalse(report["no_growth"])
            self.assertTrue(any("missing 1 expected complete round(s) in 1..2: [2]" in item for item in report["incomplete"]))

            # Even without --expected-rounds, non-contiguous round=1, round=3 -> INCOMPLETE (rc=2)
            code = probe_main(["--log", str(gap_path), "--report", str(rep)])
            report = json.loads(rep.read_text(encoding="utf-8"))
            self.assertEqual(code, 2, report)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertFalse(report["no_growth"])
            self.assertTrue(any("non-contiguous round coverage" in item for item in report["incomplete"]))

            # Sparse round IDs (round=1, round=100000) must stay INCOMPLETE with compact JSON report
            sparse_rounds = "\n".join([
                one_round,
                "LVGL_PROBE v=1 monitor=counting round=100000 context=before heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
                "LVGL_PROBE v=1 monitor=counting round=100000 context=after heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
            ])
            sparse_path = root / "sparse_100000.log"
            sparse_path.write_text(sparse_rounds + "\n", encoding="utf-8")
            code = probe_main(["--log", str(sparse_path), "--report", str(rep), "--expected-rounds", "2"])
            raw_report = rep.read_text(encoding="utf-8")
            report = json.loads(raw_report)
            self.assertEqual(code, 2, report)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertFalse(report["no_growth"])
            self.assertLess(len(raw_report), 4096)
            self.assertTrue(any("2-99999" in item for item in report["incomplete"]))

            # Sparse rounds with growth in round 100000 still FAIL (rc=1) with compact report
            sparse_growth = "\n".join([
                one_round,
                "LVGL_PROBE v=1 monitor=counting round=100000 context=before heap_used=1000 heap_peak=1300 objects=10 task=host_main stack_hwm=0",
                "LVGL_PROBE v=1 monitor=counting round=100000 context=after heap_used=1064 heap_peak=1300 objects=11 task=host_main stack_hwm=0",
            ])
            sparse_growth_path = root / "sparse_growth.log"
            sparse_growth_path.write_text(sparse_growth + "\n", encoding="utf-8")
            code = probe_main(["--log", str(sparse_growth_path), "--report", str(rep), "--expected-rounds", "2"])
            raw_report = rep.read_text(encoding="utf-8")
            report = json.loads(raw_report)
            self.assertEqual(code, 1, report)
            self.assertEqual(report["status"], "FAIL")
            self.assertLess(len(raw_report), 4096)

            # Large --expected-rounds on normal 2-round log stays INCOMPLETE and compact
            code = probe_main(["--log", str(two_path), "--report", str(rep), "--expected-rounds", "100000000"])
            raw_report = rep.read_text(encoding="utf-8")
            report = json.loads(raw_report)
            self.assertEqual(code, 2, report)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertFalse(report["no_growth"])
            self.assertLess(len(raw_report), 4096)
            self.assertTrue(any("3-100000000" in item for item in report["incomplete"]))


if __name__ == "__main__":
    unittest.main()
