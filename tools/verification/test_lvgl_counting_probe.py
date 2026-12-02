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

from lvgl_counting_probe import CONTRACT, SCHEMA, assess, parse_probe_log  # noqa: E402

SCRIPT = ROOT / "tools" / "verification" / "lvgl_counting_probe.py"


def snapshot(context: str, *, heap: int = 100, peak: int = 120, objects: int = 10,
             monitor: str = "counting", task: str = "lv_adapter", hwm: int = 512) -> str:
    return (
        f"I (123) main: LVGL_PROBE v=1 monitor={monitor} context={context} "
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


if __name__ == "__main__":
    unittest.main()
