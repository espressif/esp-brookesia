# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Cross-runtime (LVGL vs GSP) bake-off comparison: parity + merge + delta."""

import json
import os
import pathlib
import statistics
import subprocess
import sys
import tempfile
import unittest

from brookesia_gui_perf.cross import COMMON_SCENARIOS, CONTRACT_METRICS, cross_reports
from brookesia_gui_perf.spec_coverage import assess_coverage
from tests.test_report import full_metadata, gsp_metadata

P95_OFFSET = 5.0  # p95 sits above the mean by a fixed offset in the fixtures


def stats_block(mean: float, p95: float, n: int = 30) -> dict:
    """A complete aggregate stats block; validate_report requires every key."""
    return {
        "mean": mean, "std": 0.0, "cv": 0.0, "p50": mean, "p75": mean,
        "p95": p95, "p99": p95, "n": n,
    }


def side_scale(runtime_type: str, capture_index: int) -> float:
    """Fixture magnitude scale: GSP runs +10% vs LVGL; the second capture drifts +2%.

    The drift keeps the cross-capture mean/CV non-trivial while every delta_pct
    stays at exactly +10% by construction (both sides scale the same workload).
    """
    base = 1.0 if runtime_type == "JSON_UI" else 1.1
    return base * (1.0 + 0.02 * capture_index)


def make_side_report(runtime_type: str, capture_index: int = 0, git_sha: str = "abc1234") -> dict:
    """A valid report dict covering every COMMON_SCENARIO with its contract metrics."""
    if runtime_type == "JSON_UI":
        metadata = dict(full_metadata())
    elif runtime_type == "GSP_BUNDLE":
        metadata = dict(gsp_metadata()["metadata"])
    else:
        raise ValueError(f"unsupported fixture runtime_type: {runtime_type!r}")
    metadata["warmup_rounds"] = 3
    metadata["git_sha"] = git_sha
    if runtime_type == "GSP_BUNDLE":
        # The two backends are built from different sdkconfig defaults by
        # construction; cross must tolerate this difference (not a parity key).
        metadata["sdkconfig_hash"] = "gsp-defaults"
    scale = side_scale(runtime_type, capture_index)
    scenarios = {}
    for scenario, metrics in CONTRACT_METRICS.items():
        entries = {}
        for index, metric in enumerate(metrics):
            base = 100.0 + index
            entries[metric] = stats_block(base * scale, (base + P95_OFFSET) * scale)
        # Legacy extra metric that is not part of the contract exam: cross must
        # ignore it silently (neither compared nor reported as a violation).
        entries["bytes_per_lvgl_object"] = stats_block(7.0, 9.0)
        scenarios[scenario] = {"metrics": entries}
    report = {
        "test_suite": "ESP-Brookesia-Perf",
        "app_id": "com.bench.app_a",
        "runtime_type": runtime_type,
        "sample_count": 30,
        "malformed_records": 0,
        "metadata": metadata,
        "scenarios": scenarios,
    }
    report["metadata"]["acceptance"] = assess_coverage(report)
    return report


class CrossReportsTests(unittest.TestCase):
    def test_cross_happy_path_two_captures_per_side(self):
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        result = cross_reports(lvgl, gsp)
        self.assertEqual(result["parity"]["violations"], [])
        self.assertTrue(result["parity"]["ok"])
        self.assertEqual(sorted(result["scenarios"]), sorted(COMMON_SCENARIOS))
        # Latency metrics are judged on p95 (design section 6.2 note A).
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertEqual(entry["judge"], "p95")
        lvgl_values = [(100.0 + P95_OFFSET) * side_scale("JSON_UI", i) for i in range(2)]
        gsp_values = [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", i) for i in range(2)]
        self.assertEqual(entry["lvgl"]["values"], lvgl_values)
        self.assertEqual(entry["gsp"]["values"], gsp_values)
        # Cross-capture merge: mean of the judged stat, CV = std/|mean|.
        self.assertAlmostEqual(entry["lvgl"]["mean"], statistics.fmean(lvgl_values), places=9)
        self.assertAlmostEqual(entry["gsp"]["mean"], statistics.fmean(gsp_values), places=9)
        self.assertGreater(entry["lvgl"]["cv"], 0.0)
        self.assertAlmostEqual(
            entry["lvgl"]["cv"],
            statistics.stdev(lvgl_values) / abs(statistics.fmean(lvgl_values)),
            places=9,
        )
        # delta_pct keeps its sign: the GSP fixture is +10% by construction.
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)
        self.assertTrue(entry["n_ok"])
        # Non-latency metrics are judged on mean.
        submit = result["scenarios"]["startup"]["submit_ms"]
        self.assertEqual(submit["judge"], "mean")
        self.assertAlmostEqual(submit["delta_pct"], 10.0, places=6)
        # Extra metrics never enter the output and are never violations.
        self.assertNotIn("bytes_per_lvgl_object", result["scenarios"]["startup"])
        # The GSP fixtures carry their own sdkconfig_hash; parity tolerated it.
        self.assertNotEqual(
            lvgl[0]["metadata"]["sdkconfig_hash"], gsp[0]["metadata"]["sdkconfig_hash"]
        )

    def test_cross_rejects_git_sha_mismatch(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0, git_sha="deadbeef")]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("git_sha" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        # A single capture per side has no cross-capture spread: cv is 0.0.
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertEqual(entry["lvgl"]["cv"], 0.0)
        self.assertEqual(entry["gsp"]["cv"], 0.0)

    def test_cross_rejects_missing_common_scenario(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        del gsp[0]["scenarios"]["push_ladder"]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("push_ladder" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        # The unmatched scenario is not compared; the remaining ones still are.
        self.assertNotIn("push_ladder", result["scenarios"])
        self.assertIn("startup", result["scenarios"])

    def test_cross_rejects_scenario_missing_from_both_sides(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        # A shared capture defect (e.g. an aggregate-path regression) drops the
        # same scenario on both backends: the exam must not shrink silently.
        del lvgl[0]["scenarios"]["steady_state"]
        del gsp[0]["scenarios"]["steady_state"]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("steady_state" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        self.assertNotIn("steady_state", result["scenarios"])
        # The remaining eight preregistered scenarios are still compared.
        self.assertEqual(len(result["scenarios"]), len(COMMON_SCENARIOS) - 1)

    def test_cross_rejects_insufficient_n(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["push_load"]["metrics"]["submit_ms"]["n"] = 20
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("submit_ms" in v and "n=20" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["push_load"]["submit_ms"]
        self.assertFalse(entry["n_ok"])
        # The measured delta is still reported for the insufficient entry.
        self.assertIsNotNone(entry["delta_pct"])
        # Sibling metrics in the same scenario keep their own n_ok.
        self.assertTrue(result["scenarios"]["push_load"]["fps"]["n_ok"])

    def test_parity_display_compares_only_width_height(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        for report in lvgl + gsp:
            report["metadata"]["display"] = {
                "width": 1024, "height": 600, "refresh_period_ms": 16.7,
            }
        self.assertTrue(cross_reports(lvgl, gsp)["parity"]["ok"])
        # A different refresh period is panel tuning, not a pairing condition...
        gsp[0]["metadata"]["display"]["refresh_period_ms"] = 8.0
        self.assertTrue(cross_reports(lvgl, gsp)["parity"]["ok"])
        # ...but different panel geometry is.
        gsp[0]["metadata"]["display"]["width"] = 1280
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("display" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )

    def test_parity_touch_compares_whole(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["metadata"]["touch"] = {"driver": "gt911"}
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("touch" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )


class CrossCliTests(unittest.TestCase):
    def _write_side(self, tmp: pathlib.Path, side: str, runtime_type: str) -> list:
        paths = []
        for i in range(2):
            path = tmp / f"{side}_r{i + 1}.json"
            path.write_text(json.dumps(make_side_report(runtime_type, i)), encoding="utf-8")
            paths.append(str(path))
        return paths

    def _run_cli(self, argv: list) -> "subprocess.CompletedProcess":
        root = pathlib.Path(__file__).resolve().parents[3]
        env = dict(os.environ)
        env["PYTHONPATH"] = str(root / "tools" / "brookesia_gui_perf" / "src")
        return subprocess.run(
            [sys.executable, "-m", "brookesia_gui_perf.cli", *argv],
            cwd=str(root), capture_output=True, text=True, env=env, timeout=120,
        )

    def test_cross_cli_writes_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = self._write_side(tmp, "lvgl", "JSON_UI")
            gsp = self._write_side(tmp, "gsp", "GSP_BUNDLE")
            out = tmp / "cross.json"
            proc = self._run_cli(["cross", "--lvgl", *lvgl, "--gsp", *gsp, "-o", str(out)])
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(out.is_file())
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertTrue(payload["parity"]["ok"])
            self.assertAlmostEqual(
                payload["scenarios"]["startup"]["first_present_ms"]["delta_pct"], 10.0, places=6
            )
            self.assertIn("PARITY=OK", proc.stdout)

    def test_cross_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = self._write_side(tmp, "lvgl", "JSON_UI")
            gsp = self._write_side(tmp, "gsp", "GSP_BUNDLE")
            # Parity failure -> 1.
            bad_path = tmp / "gsp_sha_mismatch.json"
            bad_path.write_text(
                json.dumps(make_side_report("GSP_BUNDLE", 0, git_sha="deadbeef")),
                encoding="utf-8",
            )
            proc = self._run_cli(["cross", "--lvgl", lvgl[0], "--gsp", str(bad_path)])
            self.assertEqual(proc.returncode, 1, proc.stdout)
            self.assertIn("git_sha", proc.stderr)
            # Undecodable JSON -> 2 (ValueError path).
            broken = tmp / "broken.json"
            broken.write_text("{not json", encoding="utf-8")
            proc = self._run_cli(["cross", "--lvgl", str(broken), "--gsp", gsp[0]])
            self.assertEqual(proc.returncode, 2, proc.stdout)
            # Missing report file -> 2 (OSError path).
            proc = self._run_cli(["cross", "--lvgl", str(tmp / "nope.json"), "--gsp", gsp[0]])
            self.assertEqual(proc.returncode, 2, proc.stdout)


if __name__ == "__main__":
    unittest.main()
