#!/usr/bin/env python3
"""P5 log normalisation and §8.2 acceptance integration tests."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "verification"))
sys.path.insert(0, str(ROOT / "tools" / "golden"))

from check_perf_acceptance import evaluate  # noqa: E402
from collect_p5_log import metadata, normalize_p5_log  # noqa: E402

SCRIPT = ROOT / "tools" / "verification" / "collect_p5_log.py"
COUNTERS = (
    ("show", 0, 1, 1), ("hide", 0, 1, 1), ("e2e", 2, 3, 4),
    ("sched", 0, 1, 1), ("fl", 0, 0, 0), ("fw", 0, 0, 0),
)


def serial_log() -> str:
    lines = ["I (12) main: === JSON AOT P5 Bench ===", "boot noise"]
    lines += [
        f"I ({100 + i}) main: P5 B(aot) {field}: "
        f"p50={p50}ms p90={p90}ms max={maximum}ms"
        for i, (field, p50, p90, maximum) in enumerate(COUNTERS)
    ]
    lines += ["E (999) task_wdt: unrelated", "I (200) main: JSON AOT P5 Bench Completed"]
    return "\n".join(lines) + "\n"


class P5LogTest(unittest.TestCase):
    def test_normalize_strips_console_prefix_and_noise(self) -> None:
        lines = normalize_p5_log(serial_log())
        self.assertEqual(len(lines), 6)
        self.assertTrue(all(line.startswith("P5 B(aot) ") for line in lines))
        self.assertIn("P5 B(aot) sched: p50=0ms p90=1ms max=1ms", lines)
        self.assertFalse(any("task_wdt" in line for line in lines))

    def test_normalized_log_cannot_pass_without_full_schema(self) -> None:
        report = evaluate("\n".join(normalize_p5_log(serial_log())), "unit")
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertEqual(report["schema_violations"], [])
        self.assertTrue(report["incomplete"])
        self.assertTrue(any(line["status"] == "NO_DATA" for line in report["lines"]))

    def test_missing_phase_probe_never_passes(self) -> None:
        log = "\n".join(normalize_p5_log(serial_log()))
        log = "\n".join(line for line in log.splitlines()
                        if " sched:" not in line and " fl:" not in line and " fw:" not in line)
        report = evaluate(log, "unit")
        self.assertNotEqual(report["status"], "PASS")
        missing = [line["name"] for line in report["lines"] if line["status"] == "NO_DATA"]
        self.assertTrue(any(name.startswith("sched ") for name in missing))
        self.assertTrue(any(name.startswith("fl ") for name in missing))
        self.assertTrue(any(name.startswith("fw ") for name in missing))

    def test_phase_violation_fails(self) -> None:
        log = "\n".join(normalize_p5_log(serial_log())).replace(
            "sched: p50=0ms p90=1ms", "sched: p50=9ms p90=9ms",
        )
        self.assertEqual(evaluate(log)["status"], "FAIL")

    def test_metadata_is_deterministic(self) -> None:
        lines = normalize_p5_log(serial_log())
        expected = {
            "schema": "jsonui-p5-log/1", "board": "esp32_s31_korvo1",
            "target": "esp32s31", "source": "serial", "lines": 6,
            "fields": ["e2e", "fl", "fw", "hide", "sched", "show"],
        }
        self.assertEqual(metadata("esp32_s31_korvo1", "esp32s31", "serial", lines), expected)

    def test_offline_cli(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            raw = root / "raw.log"
            raw.write_text(serial_log(), encoding="utf-8")
            out, meta = root / "p5.log", root / "p5.json"
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--from-log", str(raw),
                 "--out", str(out), "--meta", str(meta),
                 "--board", "esp32_s31_korvo1", "--target", "esp32s31"],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(len(out.read_text().strip().splitlines()), 6)
            self.assertNotEqual(evaluate(out.read_text())["status"], "PASS")
            self.assertEqual(json.loads(meta.read_text())["schema"], "jsonui-p5-log/1")
            empty = root / "empty.log"
            empty.write_text("boot only\n", encoding="utf-8")
            failed = subprocess.run(
                [sys.executable, str(SCRIPT), "--from-log", str(empty),
                 "--out", str(root / "no.log")],
                capture_output=True, text=True,
            )
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn("no P5 counter lines", failed.stderr)


if __name__ == "__main__":
    unittest.main()
