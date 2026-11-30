# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Cross-runtime (LVGL vs GSP) bake-off comparison: parity + merge + delta."""

import contextlib
import importlib.resources
import io
import json
import math
import os
import pathlib
import statistics
import subprocess
import sys
import tempfile
import unittest

from brookesia_gui_perf.cross import (
    COMMON_SCENARIOS,
    CONTRACT_METRICS,
    MISS_SENTINEL_METRICS,
    _advisory_from_text,
    cross_reports,
    load_advisory,
)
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

    def test_info_capture_is_excluded_and_warn_bench_is_admitted(self):
        def measured(runtime_type, log_level, asserts_enabled):
            report = make_side_report(runtime_type)
            report["metadata"]["benchmark_validity"] = {
                "draw_buf_ratio": 1.0,
                "opa_scene": False,
                "asserts_enabled": asserts_enabled,
                "opt_enabled": True,
                "log_level": log_level,
                "heap_trace_overflow": False,
                "source": "kconfig",
            }
            return report

        info = cross_reports(
            [measured("JSON_UI", "INFO", True)],
            [measured("GSP_BUNDLE", "INFO", True)],
        )
        self.assertFalse(info["parity"]["ok"])
        self.assertTrue(any(
            "benchmark validity" in item for item in info["parity"]["violations"]
        ))
        warn = cross_reports(
            [measured("JSON_UI", "WARN", False)],
            [measured("GSP_BUNDLE", "WARN", False)],
        )
        self.assertFalse(any(
            "benchmark validity" in item for item in warn["parity"]["violations"]
        ))
        self.assertTrue(warn["parity"]["ok"])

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

    def test_oom_events_cell_is_withdrawn(self):
        # MR-134 #12 (oom_events 始终报告零): both carriers emit oom_events as
        # a constant 0.0 with no backing counter - IDF exposes no readable
        # failed-allocation count (multi_heap_info_t carries watermarks only;
        # the failed-alloc hook is a single-slot callback) - so the steady
        # state contract no longer lists it and the shipped advisory tables no
        # longer band it. The emitted extra is ignored like any other extra
        # (the module docstring's rule), never compared.
        self.assertNotIn("oom_events", CONTRACT_METRICS["steady_state"])
        for name in ("gsp_advisory.json", "gsp_advisory_s31.json"):
            advisory = json.loads(importlib.resources.files(
                "brookesia_gui_perf").joinpath(name).read_text())["advisory"]
            self.assertNotIn("steady_state/oom_events", advisory, name)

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
        # MR contract (per-cell n >= 30 comparability): a cell whose judged
        # stats rest on fewer than MIN_SAMPLES samples is NOT comparable — the
        # delta is withdrawn and the reason names the side, the capture and
        # the actual sample count. This test used to assert the delta was
        # retained; the MR review declared that assertion wrong.
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "n=20 < 30" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        # The short-sample values stay in the cell for diagnosis.
        self.assertEqual(len(entry["gsp"]["values"]), 1)
        # No advisory band annotates a not-comparable cell.
        self.assertNotIn("advisory", entry)
        # Sibling metrics in the same scenario keep their own n_ok.
        self.assertTrue(result["scenarios"]["push_load"]["fps"]["n_ok"])

    def test_unusable_judged_stat_withdraws_the_cell_but_keeps_valid_samples(self):
        # A JSON null percentile used to be a parity violation only. The cell
        # stayed comparable and delta_pct was computed from the other captures.
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        gsp[0]["scenarios"]["startup"]["metrics"]["first_present_ms"]["p95"] = None
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("gsp[0]" in v and "no usable p95" in v for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "no usable p95" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 1)],
        )
        self.assertEqual(len(entry["lvgl"]["values"]), 2)
        self.assertNotIn("advisory", entry)

    def test_non_finite_n_withdraws_the_cell_but_keeps_valid_samples(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0), make_side_report("GSP_BUNDLE", 1)]
        gsp[0]["scenarios"]["startup"]["metrics"]["first_present_ms"]["n"] = None
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "not a finite sample count" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 1)],
        )

    def test_cross_marks_cells_the_aggregator_left_ungraded(self):
        # The aggregator refuses to grade a short metric and records it in the
        # scenario's insufficient_metrics instead; the declared shortfall must
        # reach the cross cell's reasons with the actual sample count rather
        # than disappearing into a bare "no recorded values on this side".
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        body = gsp[0]["scenarios"]["push_load"]
        del body["metrics"]["submit_ms"]
        body["insufficient_metrics"] = {"submit_ms": 22}
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        entry = result["scenarios"]["push_load"]["submit_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0 declared insufficient (22 samples)" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        self.assertNotIn("advisory", entry)
        # The healthy side's values stay in the cell for the section-5 table.
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertIsNone(entry["gsp"])

    def test_cross_rejects_a_report_placed_on_the_wrong_side(self):
        # MR contract: the same backend's report passed to both sides used to
        # pass with PARITY=OK — the second side's values were relabeled and
        # the advisory table graded them. A wrong-side report must fail parity
        # naming the side and the report's position, and must contribute no
        # statistics to that side.
        report = make_side_report("JSON_UI", 0)
        result = cross_reports([report], [report])
        self.assertFalse(result["parity"]["ok"])
        self.assertIn(
            "gsp report 0 has runtime_type JSON_UI; "
            "the gsp side takes GSP_BUNDLE captures",
            result["parity"]["violations"],
        )
        self.assertIn(
            "gsp side has no GSP_BUNDLE reports", result["parity"]["violations"]
        )
        # The wrong-side report lent nothing to the comparison: no cell exists.
        self.assertEqual(result["scenarios"], {})

    def test_cross_excludes_a_wrong_side_report_from_aggregation(self):
        # A swapped pair: one GSP_BUNDLE report slipped into the lvgl side
        # among valid captures. The offending report is excluded from the
        # side's statistics while the valid pairing still compares.
        lvgl = [make_side_report("JSON_UI", 0), make_side_report("GSP_BUNDLE", 1)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertIn(
            "lvgl report 1 has runtime_type GSP_BUNDLE; "
            "the lvgl side takes JSON_UI captures",
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["startup"]["first_present_ms"]
        # Only the valid LVGL capture feeds the side summary: the GSP drift
        # scale of capture 1 never enters the lvgl values.
        self.assertEqual(
            entry["lvgl"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("JSON_UI", 0)],
        )
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 0)],
        )

    def test_cross_rejects_mixed_sdkconfig_hash_within_one_side(self):
        # MR comment (sdkconfig_hash consistency within a side): two captures
        # of one backend built from different firmware configs used to
        # silently average into the same cell with PARITY=OK. The side's
        # first capture is the reference; a later capture with a different
        # hash is a parity violation naming the side and the ORIGINAL input
        # index, and it contributes nothing to that side afterwards.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0), make_side_report("GSP_BUNDLE", 1)]
        gsp[1]["metadata"]["sdkconfig_hash"] = "gsp-alt-defaults"
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("gsp report 1 has sdkconfig_hash 'gsp-alt-defaults'; "
                "gsp[0] recorded 'gsp-defaults'" in v
                for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        # The wrong-build capture lent nothing to the side's statistics.
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 0)],
        )
        # The surviving pairing still compares.
        self.assertTrue(entry["comparable"])
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)

    def test_invalid_first_capture_does_not_steal_the_sdkconfig_reference(self):
        # An invalid report 0 with hash A used to be the reference, so a valid
        # report 1 with hash B was dropped for the mismatch and the side was
        # empty. Swapping the files then kept the valid capture. Both orders
        # must keep that capture and name the invalid one by its original index.
        def run(invalid_first):
            invalid = make_side_report("GSP_BUNDLE", 0)
            invalid["metadata"]["benchmark_validity"]["opt_enabled"] = False
            invalid["metadata"]["sdkconfig_hash"] = "hash-A"
            valid = make_side_report("GSP_BUNDLE", 1)
            valid["metadata"]["sdkconfig_hash"] = "hash-B"
            gsp = [invalid, valid] if invalid_first else [valid, invalid]
            return cross_reports([make_side_report("JSON_UI", 0)], gsp)

        invalid_first = run(True)
        valid_first = run(False)
        for result, invalid_index in ((invalid_first, 0), (valid_first, 1)):
            self.assertFalse(result["parity"]["ok"])
            self.assertTrue(
                any(f"gsp report {invalid_index} fails the benchmark validity check" in v
                    and "opt_enabled" in v
                    for v in result["parity"]["violations"]),
                result["parity"]["violations"],
            )
            self.assertFalse(
                any("sdkconfig_hash" in v for v in result["parity"]["violations"]),
                result["parity"]["violations"],
            )
            self.assertIn("startup", result["scenarios"])
        self.assertEqual(
            invalid_first["scenarios"]["startup"]["first_present_ms"]["gsp"]["values"],
            valid_first["scenarios"]["startup"]["first_present_ms"]["gsp"]["values"],
        )
        self.assertEqual(
            invalid_first["scenarios"]["startup"]["first_present_ms"]["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 1)],
        )

    def test_non_mapping_benchmark_validity_stays_in_the_batch(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        bad = make_side_report("GSP_BUNDLE", 0)
        good = make_side_report("GSP_BUNDLE", 1)
        bad["metadata"]["benchmark_validity"] = True
        result = cross_reports(lvgl, [bad, good])
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("gsp report 0 fails the benchmark validity check" in v
                and "must be a mapping" in v
                for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 1)],
        )
        self.assertTrue(entry["comparable"], entry["not_comparable_reasons"])

    def test_cross_tolerates_backend_specific_sdkconfig_hashes(self):
        # The declared backend difference: LVGL and GSP are built from
        # different sdkconfig defaults by construction, so the per-side
        # consistency check must never turn into a cross-side parity key.
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        for report in lvgl:
            report["metadata"]["sdkconfig_hash"] = "lvgl-defaults"
        for report in gsp:
            report["metadata"]["sdkconfig_hash"] = "gsp-defaults"
        result = cross_reports(lvgl, gsp)
        self.assertTrue(result["parity"]["ok"], result["parity"]["violations"])
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertTrue(entry["comparable"])
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)

    def test_cross_rejects_mixed_sdkconfig_hash_within_the_lvgl_side(self):
        # The same rejection pattern on the other side: the lvgl fixtures
        # carry sdkconfig_hash None, so the second capture's explicit hash is
        # the mismatch, and only the first capture feeds the side.
        lvgl = [make_side_report("JSON_UI", 0), make_side_report("JSON_UI", 1)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        lvgl[1]["metadata"]["sdkconfig_hash"] = "lvgl-alt-defaults"
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("lvgl report 1 has sdkconfig_hash 'lvgl-alt-defaults'; "
                "lvgl[0] recorded None" in v
                for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertEqual(
            entry["lvgl"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("JSON_UI", 0)],
        )

    def test_cross_rejects_invalid_benchmark_validity_on_both_sides(self):
        # MR comment (benchmark_validity): setting opt_enabled=false on BOTH
        # sides used to pass with PARITY=OK and a delta — the metadata
        # equality parity check saw two identical (invalid) configs and
        # nothing ever ran the spec section 1.4 rules. Each failing report is
        # now its own parity violation naming the side, the original input
        # index and the validity reason, and it contributes nothing.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        for report in lvgl + gsp:
            report["metadata"]["benchmark_validity"]["opt_enabled"] = False
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertEqual(
            result["parity"]["violations"],
            [
                "lvgl report 0 fails the benchmark validity check: "
                "benchmark_validity.opt_enabled must be true",
                "gsp report 0 fails the benchmark validity check: "
                "benchmark_validity.opt_enabled must be true",
            ],
        )
        # Both sides' only captures were rejected: no cell exists to compare,
        # so nothing is comparable and no delta is ever computed.
        self.assertEqual(result["scenarios"], {})

    def test_cross_excludes_one_sides_invalid_report_but_keeps_the_pairing(self):
        # Only one side carries an invalid capture: the offender is excluded
        # (violation + no statistics) while the valid captures on both sides
        # still compare — the other side's values stay diagnostic.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0), make_side_report("GSP_BUNDLE", 1)]
        gsp[1]["metadata"]["benchmark_validity"]["opt_enabled"] = False
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertEqual(
            result["parity"]["violations"],
            [
                "gsp report 1 fails the benchmark validity check: "
                "benchmark_validity.opt_enabled must be true",
            ],
        )
        entry = result["scenarios"]["startup"]["first_present_ms"]
        # The invalid capture's drift never entered the gsp values; the valid
        # capture 0 keeps feeding the side.
        self.assertEqual(
            entry["gsp"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 0)],
        )
        # The other side's values stay diagnostic and the pairing compares.
        self.assertEqual(
            entry["lvgl"]["values"],
            [(100.0 + P95_OFFSET) * side_scale("JSON_UI", 0)],
        )
        self.assertTrue(entry["comparable"])
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)

    def test_valid_benchmarks_on_both_sides_still_compare(self):
        # The mirror case: every capture passes check_validity, so the
        # comparison runs exactly as it did before the check existed.
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        result = cross_reports(lvgl, gsp)
        self.assertTrue(result["parity"]["ok"], result["parity"]["violations"])
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertTrue(entry["comparable"])
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)

    def test_diagnostics_name_the_original_input_index_after_a_wrong_side_filter(self):
        # The wrong-side filter renumbers the kept list from zero, so with
        # [wrong-backend, missing-scenario, complete] on one side the
        # missing-scenario violation used to blame the first KEPT capture --
        # the same input file the backend violation had already named. Every
        # capture-level diagnostic must name the ORIGINAL argument index:
        # the backend error is input 0, the scenario gap is input 1.
        lvgl = [make_side_report("JSON_UI", 0)]
        wrong_backend = make_side_report("JSON_UI", 1)
        missing_scenario = make_side_report("GSP_BUNDLE", 0)
        del missing_scenario["scenarios"]["steady_state"]
        complete = make_side_report("GSP_BUNDLE", 1)
        result = cross_reports(lvgl, [wrong_backend, missing_scenario, complete])
        self.assertFalse(result["parity"]["ok"])
        self.assertEqual(
            result["parity"]["violations"],
            [
                "gsp report 0 has runtime_type JSON_UI; "
                "the gsp side takes GSP_BUNDLE captures",
                "common scenario steady_state missing from gsp[1]",
            ],
        )
        # The partial side still compares the scenarios its complete
        # captures carry.
        self.assertNotIn("steady_state", result["scenarios"])
        self.assertIn("startup", result["scenarios"])

    def test_capture_numbering_without_a_filter_keeps_argument_order(self):
        # Nothing was filtered on either side: the diagnostic index is the
        # argument order of that side's inputs, unchanged.
        lvgl = [make_side_report("JSON_UI", i) for i in range(3)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(3)]
        del gsp[1]["scenarios"]["steady_state"]
        result = cross_reports(lvgl, gsp)
        self.assertEqual(
            result["parity"]["violations"],
            ["common scenario steady_state missing from gsp[1]"],
        )

    def test_cross_rejects_scenario_missing_from_one_capture(self):
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        del gsp[1]["scenarios"]["steady_state"]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("steady_state" in v and "gsp[1]" in v
                for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        self.assertNotIn("steady_state", result["scenarios"])

    def test_cross_rejects_metric_missing_from_one_capture(self):
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        del lvgl[1]["scenarios"]["open_fixed"]["metrics"]["open_ms"]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        self.assertTrue(
            any("open_fixed" in v and "open_ms" in v and "lvgl[1]" in v
                for v in result["parity"]["violations"]),
            result["parity"]["violations"],
        )
        entry = result["scenarios"]["open_fixed"]["open_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertTrue(
            any("lvgl[1]" in reason for reason in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )

    def test_negative_memory_delta_is_not_a_miss_sentinel(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["lifecycle_leak"]["metrics"]["sram_leak_kb"] = stats_block(-0.018, -0.0039)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["lifecycle_leak"]["sram_leak_kb"]
        self.assertTrue(result["parity"]["ok"], result["parity"]["violations"])
        self.assertTrue(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNotNone(entry["delta_pct"])
        self.assertFalse(
            any("miss sentinels" in reason for reason in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )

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


class CrossComparabilityTests(unittest.TestCase):
    """Plan section 5 cell gates: CV limit + miss sentinels, declared not dropped.

    The fixtures shape the stats blocks the way make_records/aggregate produce
    them: a complete aggregate block (all PERCENTILE_KEYS present, cv computed
    by stats.aggregate) per scenario/metric per capture.
    """

    def test_cv_over_limit_marks_cell_not_comparable(self):
        # (a) One capture's intra-distribution CV exceeds stats.CV_LIMIT: the
        # cell is declared not comparable, keeps its values/means, and its
        # delta_pct is withdrawn — while parity (metadata level) stays ok.
        lvgl = [make_side_report("JSON_UI", i) for i in range(2)]
        gsp = [make_side_report("GSP_BUNDLE", i) for i in range(2)]
        lvgl[0]["scenarios"]["startup"]["metrics"]["first_present_ms"]["cv"] = 0.12
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["startup"]["first_present_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("lvgl capture 0" in r and "cv 12.0%" in r and "> 5%" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        # The measured values stay in the cell for the report's section-5 table.
        self.assertEqual(len(entry["lvgl"]["values"]), 2)
        self.assertEqual(len(entry["gsp"]["values"]), 2)
        # Only the offending cell is affected: sibling metrics keep their delta.
        sibling = result["scenarios"]["startup"]["submit_ms"]
        self.assertTrue(sibling["comparable"])
        self.assertAlmostEqual(sibling["delta_pct"], 10.0, places=6)
        # (d) Cell comparability never touches parity.ok.
        self.assertTrue(result["parity"]["ok"])
        self.assertEqual(result["parity"]["violations"], [])

    def test_miss_sentinels_mark_cell_not_comparable(self):
        # (b) The real GSP mixed_load shape: the judged mean is positive
        # (~8.5 ms) but the recorded percentile ladder carries the -1.0 miss
        # sentinels (93 of 105 samples). cv here is 0.0 so this isolates the
        # sentinel gate; the combined shape is asserted below.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        poisoned = stats_block(8.52, 82.51, n=105)
        poisoned["p50"] = -1.0
        poisoned["p75"] = -1.0
        gsp[0]["scenarios"]["mixed_load"]["metrics"]["event_dispatch_ms"] = poisoned
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["mixed_load"]["event_dispatch_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "miss sentinels" in r
                and "p50=-1.0" in r and "p75=-1.0" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        # The means stay for the section-5 table even though the delta is gone.
        self.assertEqual(entry["gsp"]["mean"], 8.52)
        self.assertTrue(result["parity"]["ok"])
        self.assertEqual(result["parity"]["violations"], [])

    def test_negative_judged_stat_flags_sentinel(self):
        # A judged stat below 0 on a clean ladder is still a sentinel signature
        # (the instruction's "for the judged stat" branch).
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["startup"]["metrics"]["submit_ms"]["mean"] = -0.018
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["startup"]["submit_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "miss sentinels" in r and "mean=-0.018" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        self.assertTrue(result["parity"]["ok"])

    def test_cv_and_sentinel_reasons_accumulate_on_one_cell(self):
        # The real capture's combined shape (cv 312.6% AND p50/p75 = -1.0):
        # both gates fire and both reasons are listed on the same cell.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        poisoned = stats_block(8.52, 82.51, n=105)
        poisoned["cv"] = 3.1255
        poisoned["p50"] = -1.0
        poisoned["p75"] = -1.0
        gsp[0]["scenarios"]["mixed_load"]["metrics"]["event_dispatch_ms"] = poisoned
        result = cross_reports(lvgl, gsp)
        reasons = result["scenarios"]["mixed_load"]["event_dispatch_ms"]["not_comparable_reasons"]
        self.assertTrue(
            any("miss sentinels" in r and "p50=-1.0" in r for r in reasons), reasons
        )
        self.assertTrue(
            any("gsp capture 0" in r and "cv" in r and "> 5%" in r for r in reasons), reasons
        )
        self.assertFalse(result["scenarios"]["mixed_load"]["event_dispatch_ms"]["comparable"])
        self.assertTrue(result["parity"]["ok"])

    def test_exact_sentinel_value_on_sram_leak_is_data_not_a_miss(self):
        # MR comment (miss sentinels on signed memory deltas): sram_leak_kb
        # is sram_base - sram_free — a lifecycle cycle that FREED 1 KiB
        # records exactly -1.0, which the blanket <0 sentinel scan used to
        # read as a miss. The sentinel check now applies only to the metrics
        # whose drivers record one (MISS_SENTINEL_METRICS), so the -1.0 leak
        # reading stays comparable data.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["lifecycle_leak"]["metrics"]["sram_leak_kb"] = stats_block(-1.0, -1.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["lifecycle_leak"]["sram_leak_kb"]
        self.assertTrue(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNotNone(entry["delta_pct"])
        self.assertEqual(entry["gsp"]["values"], [-1.0])
        self.assertFalse(
            any("miss sentinels" in r for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )

    def test_exact_sentinel_value_on_psram_leak_is_data_not_a_miss(self):
        # The same signed-delta contract on the PSRAM side of the cell pair.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["lifecycle_leak"]["metrics"]["psram_leak_kb"] = stats_block(-1.0, -1.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["lifecycle_leak"]["psram_leak_kb"]
        self.assertTrue(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNotNone(entry["delta_pct"])
        self.assertFalse(
            any("miss sentinels" in r for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )

    def test_latency_metric_judged_sentinel_is_still_flagged(self):
        # The restriction must not weaken the original gate: switch_ms is a
        # latency metric whose drivers record -1.0 when the paint never
        # landed, so a judged -1.0 still marks the cell not comparable.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        gsp[0]["scenarios"]["scene_cycle"]["metrics"]["switch_ms"] = stats_block(8.52, -1.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["scene_cycle"]["switch_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("gsp capture 0" in r and "miss sentinels" in r and "p95=-1.0" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        # The means stay for the section-5 table even though the delta is gone.
        self.assertEqual(entry["gsp"]["values"], [-1.0])
        self.assertTrue(result["parity"]["ok"])

    def test_miss_sentinel_allowlist_covers_the_drivers_not_a_name_pattern(self):
        # The allowlist is the driver contract, not a name pattern: the four
        # signed memory deltas must be absent from it and the contract
        # latency metrics present, so a future metric taught to record
        # misses has to be added explicitly rather than inherit a suffix.
        for metric in ("sram_leak_kb", "psram_leak_kb", "sram_peak_kb", "psram_peak_kb"):
            self.assertNotIn(metric, MISS_SENTINEL_METRICS, metric)
        for metric in ("first_present_ms", "submit_ms", "switch_ms", "open_ms",
                       "event_dispatch_ms", "feedback_delay_ms", "scene_ack_ms"):
            self.assertIn(metric, MISS_SENTINEL_METRICS, metric)

    def test_missing_side_cell_is_not_comparable(self):
        # A metric present on one side only already violates parity; the cell
        # itself is declared not comparable with an explicit reason instead of
        # silently carrying no delta.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        del gsp[0]["scenarios"]["open_fixed"]["metrics"]["open_ms"]
        result = cross_reports(lvgl, gsp)
        self.assertFalse(result["parity"]["ok"])
        entry = result["scenarios"]["open_fixed"]["open_ms"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("no recorded values on the gsp side" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )

    def test_retracted_ladder_marks_saturated_cell_not_comparable(self):
        # MR #5: a ladder that lost its first rung used to publish the batch
        # confirm at the entry rate as a valid saturated throughput. The
        # drivers now emit saturated_valid beside every
        # saturated_updates_per_s sample (0.0 when the ladder fully
        # retracted, 1.0 when some rung held); a capture whose flag judged 0
        # must keep its measured value for the report table but lose the
        # delta, the advisory and the comparability.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        for report in lvgl + gsp:
            report["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = stats_block(1.0, 1.0)
        lvgl[0]["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = stats_block(0.0, 0.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["push_ladder"]["saturated_updates_per_s"]
        self.assertFalse(entry["comparable"])
        self.assertIsNone(entry["delta_pct"])
        self.assertTrue(
            any("lvgl capture 0" in r and "saturated_valid=0" in r
                for r in entry["not_comparable_reasons"]),
            entry["not_comparable_reasons"],
        )
        # The measured fallback throughput stays in the cell for the table.
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertEqual(len(entry["gsp"]["values"]), 1)
        # No advisory band annotates a not-comparable cell.
        self.assertNotIn("advisory", entry)
        # The cell-level verdict never touches parity, and sibling cells of the
        # same scenario keep their own comparability.
        self.assertTrue(result["parity"]["ok"], result["parity"]["violations"])
        self.assertTrue(result["scenarios"]["push_ladder"]["fps"]["comparable"])
        self.assertAlmostEqual(
            result["scenarios"]["push_ladder"]["fps"]["delta_pct"], 10.0, places=6
        )

    def test_held_ladder_stays_comparable(self):
        # The mirror case: saturated_valid judged 1 on both sides means the
        # confirm pass ran at a rate the fps gate actually held, so the cell
        # compares exactly as it did before the flag existed.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        for report in lvgl + gsp:
            report["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = stats_block(1.0, 1.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["push_ladder"]["saturated_updates_per_s"]
        self.assertTrue(entry["comparable"], entry["not_comparable_reasons"])
        self.assertAlmostEqual(entry["delta_pct"], 10.0, places=6)

    def test_capture_without_the_validity_flag_is_not_comparable(self):
        # A capture that predates saturated_valid still publishes a diagnostic
        # throughput. That number is not evidence a rung held 40 FPS, so the
        # cell keeps the value and withdraws the percentage, naming the capture.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["push_ladder"]["saturated_updates_per_s"]
        self.assertFalse(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNone(entry["delta_pct"])
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertEqual(len(entry["gsp"]["values"]), 1)
        reasons = " ".join(entry["not_comparable_reasons"])
        self.assertIn("lvgl capture 0: saturated_valid absent", reasons)
        self.assertIn("gsp capture 0: saturated_valid absent", reasons)
        self.assertTrue(result["scenarios"]["push_ladder"]["fps"]["comparable"])

    def test_unusable_validity_flag_names_the_capture(self):
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        lvgl[0]["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = {"mean": None, "n": 30}
        gsp[0]["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = [1.0]
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["push_ladder"]["saturated_updates_per_s"]
        self.assertFalse(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNone(entry["delta_pct"])
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        reasons = " ".join(entry["not_comparable_reasons"])
        self.assertIn("lvgl capture 0: saturated_valid unusable", reasons)
        self.assertIn("gsp capture 0: saturated_valid unusable", reasons)

    def test_oversized_validity_integer_still_reports(self):
        # A JSON integer that does not fit in a float used to raise
        # OverflowError inside the finiteness check and drop the whole report.
        lvgl = [make_side_report("JSON_UI", 0)]
        gsp = [make_side_report("GSP_BUNDLE", 0)]
        lvgl[0]["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = {
            "mean": 10 ** 400, "n": 30,
        }
        gsp[0]["scenarios"]["push_ladder"]["metrics"]["saturated_valid"] = stats_block(1.0, 1.0)
        result = cross_reports(lvgl, gsp)
        entry = result["scenarios"]["push_ladder"]["saturated_updates_per_s"]
        self.assertFalse(entry["comparable"], entry["not_comparable_reasons"])
        self.assertIsNone(entry["delta_pct"])
        self.assertEqual(len(entry["lvgl"]["values"]), 1)
        self.assertIn(
            "lvgl capture 0: saturated_valid unusable",
            " ".join(entry["not_comparable_reasons"]),
        )
        self.assertTrue(result["scenarios"]["push_ladder"]["fps"]["comparable"])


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

    def test_cross_cli_writes_diagnostics_for_a_malformed_validity_block(self):
        # A bool benchmark_validity used to raise AttributeError inside
        # check_validity, so the command never reached the JSON write.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = tmp / "lvgl.json"
            bad = tmp / "gsp_bad.json"
            good = tmp / "gsp_good.json"
            lvgl.write_text(json.dumps(make_side_report("JSON_UI", 0)), encoding="utf-8")
            bad_report = make_side_report("GSP_BUNDLE", 0)
            bad_report["metadata"]["benchmark_validity"] = True
            bad.write_text(json.dumps(bad_report), encoding="utf-8")
            good.write_text(json.dumps(make_side_report("GSP_BUNDLE", 1)), encoding="utf-8")
            out = tmp / "cross.json"
            proc = self._run_cli([
                "cross", "--lvgl", str(lvgl), "--gsp", str(bad), str(good), "-o", str(out),
            ])
            self.assertEqual(proc.returncode, 1, proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)
            self.assertIn("gsp report 0", proc.stderr)
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertFalse(payload["parity"]["ok"])
            self.assertIn("startup", payload["scenarios"])
            self.assertEqual(
                payload["scenarios"]["startup"]["first_present_ms"]["gsp"]["values"],
                [(100.0 + P95_OFFSET) * side_scale("GSP_BUNDLE", 1)],
            )

    def test_cross_cli_writes_diagnostics_for_an_oversized_integer_ratio(self):
        # A JSON number with no decimal point stays an int. float() of 1
        # followed by 309 zeros raises OverflowError, which used to exit
        # before -o was written. 1e309 is covered as float inf in the gate.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = tmp / "lvgl.json"
            bad = tmp / "gsp_bad.json"
            good = tmp / "gsp_good.json"
            lvgl.write_text(json.dumps(make_side_report("JSON_UI", 0)), encoding="utf-8")
            bad_report = make_side_report("GSP_BUNDLE", 0)
            bad_report["metadata"]["benchmark_validity"]["draw_buf_ratio"] = 10 ** 309
            bad.write_text(json.dumps(bad_report), encoding="utf-8")
            good.write_text(json.dumps(make_side_report("GSP_BUNDLE", 1)), encoding="utf-8")
            out = tmp / "cross.json"
            proc = self._run_cli([
                "cross", "--lvgl", str(lvgl), "--gsp", str(bad), str(good), "-o", str(out),
            ])
            self.assertEqual(proc.returncode, 1, proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)
            self.assertIn("not a finite value", proc.stderr)
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertFalse(payload["parity"]["ok"])
            self.assertIn("startup", payload["scenarios"])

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

    def test_cross_cli_rejects_the_same_report_on_both_sides(self):
        # The MR comment's scenario: the same LVGL report JSON passed to both
        # --lvgl and --gsp used to print PARITY=OK with the second side's
        # values relabeled GSP. The CLI must exit 1 naming the side and the
        # report's position.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            report = tmp / "lvgl_r1.json"
            report.write_text(json.dumps(make_side_report("JSON_UI", 0)), encoding="utf-8")
            proc = self._run_cli(["cross", "--lvgl", str(report), "--gsp", str(report)])
            self.assertEqual(proc.returncode, 1, proc.stdout)
            self.assertIn("PARITY=FAIL", proc.stdout)
            self.assertIn(
                "gsp report 0 has runtime_type JSON_UI; "
                "the gsp side takes GSP_BUNDLE captures",
                proc.stderr,
            )

    def test_cross_cli_reports_warmup_rounds_parity_mismatch(self):
        # warmup_rounds is parity metadata like git_sha: a capture processed
        # with a different warmup drop must fail the bake-off parity, not pass.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = self._write_side(tmp, "lvgl", "JSON_UI")
            gsp = self._write_side(tmp, "gsp", "GSP_BUNDLE")
            report = json.loads(pathlib.Path(gsp[0]).read_text(encoding="utf-8"))
            report["metadata"]["warmup_rounds"] = 5
            pathlib.Path(gsp[0]).write_text(json.dumps(report), encoding="utf-8")
            proc = self._run_cli(["cross", "--lvgl", *lvgl, "--gsp", *gsp])
            self.assertEqual(proc.returncode, 1, proc.stdout)
            self.assertIn("warmup_rounds", proc.stderr)

    def test_cross_cli_prints_advisory_breaches(self):
        # A breach is a watch flag on stderr, never an exit condition: the CLI
        # still exits 0 with PARITY=OK while naming the crossed band.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            lvgl = self._write_side(tmp, "lvgl", "JSON_UI")
            gsp = self._write_side(tmp, "gsp", "GSP_BUNDLE")
            for path in gsp:
                report = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
                report["scenarios"]["push_load"]["metrics"]["fps"]["mean"] = 10.0
                pathlib.Path(path).write_text(json.dumps(report), encoding="utf-8")
            proc = self._run_cli(["cross", "--lvgl", *lvgl, "--gsp", *gsp])
            self.assertEqual(proc.returncode, 0, proc.stdout)
            self.assertIn("PARITY=OK", proc.stdout)
            self.assertIn(
                "advisory: scenario push_load metric fps: judged", proc.stderr
            )

    @staticmethod
    def _write_side_board(tmp: pathlib.Path, side: str, runtime_type: str, board_id: str) -> list:
        """Both sides' fixtures re-labelled for one board (parity requires equal ids)."""
        paths = []
        for i in range(2):
            report = make_side_report(runtime_type, i)
            report["metadata"]["board_id"] = board_id
            path = tmp / f"{side}_{board_id}_r{i + 1}.json"
            path.write_text(json.dumps(report), encoding="utf-8")
            paths.append(str(path))
        return paths

    def test_cross_cli_grades_s31_captures_against_the_s31_bands(self):
        # The advisory bands are per board family: an esp32_s31_korvo1 capture
        # must be annotated with the S31 thresholds, not the P4 ones. The
        # fixture's push_load/fps sits above both bands' floors, so the cell
        # carries the threshold it was graded against — the observable proof
        # of which table the CLI selected.
        with tempfile.TemporaryDirectory() as tmp:
            tmp = pathlib.Path(tmp)
            s31_lvgl = self._write_side_board(tmp, "lvgl", "JSON_UI", "esp32_s31_korvo1")
            s31_gsp = self._write_side_board(tmp, "gsp", "GSP_BUNDLE", "esp32_s31_korvo1")
            s31_out = tmp / "cross_s31.json"
            proc = self._run_cli(
                ["cross", "--lvgl", *s31_lvgl, "--gsp", *s31_gsp, "-o", str(s31_out)]
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            s31_cell = json.loads(s31_out.read_text(encoding="utf-8"))
            self.assertEqual(s31_cell["scenarios"]["push_load"]["fps"]["advisory"]["threshold"],
                             46.09)
            p4_lvgl = self._write_side_board(tmp, "lvgl4", "JSON_UI", "esp32_p4x_function_ev")
            p4_gsp = self._write_side_board(tmp, "gsp4", "GSP_BUNDLE", "esp32_p4x_function_ev")
            p4_out = tmp / "cross_p4.json"
            proc = self._run_cli(
                ["cross", "--lvgl", *p4_lvgl, "--gsp", *p4_gsp, "-o", str(p4_out)]
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            p4_cell = json.loads(p4_out.read_text(encoding="utf-8"))
            self.assertEqual(p4_cell["scenarios"]["push_load"]["fps"]["advisory"]["threshold"],
                             44.51)


class AdvisoryTests(unittest.TestCase):
    """The GSP advisory bands annotate comparable cells without gating."""

    def _advisory(self):
        return {
            "push_load/fps": {"direction": "higher_better", "judge": "mean",
                              "advisory_below": 44.5},
            "push_load/submit_ms": {"direction": "lower_better", "judge": "mean",
                                    "advisory_above": 676.5},
        }

    def test_breach_and_no_breach_annotated_non_gating(self):
        lvgl = [make_side_report("JSON_UI"), make_side_report("JSON_UI", 1)]
        gsp_ok = make_side_report("GSP_BUNDLE")
        gsp_ok["scenarios"]["push_load"]["metrics"]["fps"]["mean"] = 59.0
        gsp_bad = make_side_report("GSP_BUNDLE")
        gsp_bad["scenarios"]["push_load"]["metrics"]["fps"]["mean"] = 10.0
        ok = cross_reports(lvgl, [gsp_ok], advisory_table=self._advisory())
        cell = ok["scenarios"]["push_load"]["fps"]
        self.assertFalse(cell["advisory"]["breach"])
        self.assertEqual(cell["advisory"]["threshold"], 44.5)
        bad = cross_reports(lvgl, [gsp_bad], advisory_table=self._advisory())
        cell = bad["scenarios"]["push_load"]["fps"]
        self.assertTrue(cell["advisory"]["breach"])
        self.assertTrue(any("push_load" in b and "fps" in b for b in bad["advisory_breaches"]))
        # Non-gating: parity and exit-relevant verdicts are untouched.
        self.assertTrue(ok["parity"]["ok"])
        self.assertTrue(bad["parity"]["ok"])

    def test_missing_resource_degrades_to_empty(self):
        from brookesia_gui_perf import cross as cross_module
        saved = cross_module.load_advisory
        cross_module.load_advisory = lambda board_id=None: {}
        try:
            result = cross_reports([make_side_report("JSON_UI")],
                                   [make_side_report("GSP_BUNDLE")])
        finally:
            cross_module.load_advisory = saved
        self.assertEqual(result["advisory_breaches"], [])
        self.assertFalse(any("advisory" in c for cells in result["scenarios"].values()
                             for c in cells.values()))

    def test_no_entry_means_no_annotation(self):
        result = cross_reports([make_side_report("JSON_UI")], [make_side_report("GSP_BUNDLE")],
                               advisory_table={"app_session_cycle/scene_ack_ms": {
                                   "direction": "lower_better", "judge": "mean",
                                   "advisory_above": 5.0}})
        self.assertNotIn("advisory", result["scenarios"]["push_load"]["fps"])
        self.assertEqual(result["advisory_breaches"], [])


class AdvisoryLoadTests(unittest.TestCase):
    """A non-gating annotation must degrade, never error (and never lie).

    A corrupt shipped table and a band derived from another judge are both
    handled at load time: the file degrades to no annotations after naming
    itself on stderr, and foreign-judge entries are dropped because cross
    annotates the cross-capture mean only.
    """

    def test_corrupt_json_degrades_to_empty_with_a_warning(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            self.assertEqual(_advisory_from_text("{not json", "table.json"), {})
        self.assertIn("table.json", stderr.getvalue())
        self.assertIn("not valid JSON", stderr.getvalue())

    def test_body_without_an_advisory_mapping_degrades_to_empty(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            self.assertEqual(_advisory_from_text("[]", "table.json"), {})
        self.assertIn("no advisory mapping", stderr.getvalue())

    def test_non_mean_judge_entries_are_dropped_with_a_warning(self):
        table = {
            "push_load/fps": {"direction": "higher_better", "judge": "p95",
                              "advisory_below": 10.0},
            "push_load/submit_ms": {"direction": "lower_better", "judge": "mean",
                                    "advisory_above": 5.0},
        }
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            kept = _advisory_from_text(json.dumps({"advisory": table}), "table.json")
        self.assertEqual(list(kept), ["push_load/submit_ms"])
        self.assertIn("judges on 'p95'", stderr.getvalue())
        self.assertIn("push_load/fps", stderr.getvalue())

    def test_schema_malformed_entries_degrade_to_a_warning(self):
        # A schema-malformed entry used to escape main()'s (ValueError,
        # OSError) handler as a KeyError (missing direction/threshold keys) or
        # a TypeError (a string threshold compared with a float) - the
        # annotation contract requires a degrade, never an error.
        table = {
            "push_load/fps": {"judge": "mean"},
            "push_load/submit_ms": {"direction": "lower_better", "judge": "mean",
                                    "advisory_above": "fast"},
            "lifecycle_leak/sram_free_kb": {"judge": "mean",
                                            "advisory_below": 1.0,
                                            "advisory_above": 2.0},
            "push_ladder/saturated_updates_per_s": {
                "direction": "higher_better", "judge": "mean",
                "advisory_below": 5000.0,
            },
        }
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            kept = _advisory_from_text(json.dumps({"advisory": table}), "table.json")
        self.assertEqual(list(kept), ["push_ladder/saturated_updates_per_s"])
        self.assertIn("schema-malformed", stderr.getvalue())
        self.assertIn("push_load/fps", stderr.getvalue())

    def test_non_mapping_entries_are_dropped_with_a_warning(self):
        table = {
            "push_load/fps": "oops",
            "push_load/submit_ms": {"direction": "lower_better", "judge": "mean",
                                    "advisory_above": 5.0},
        }
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            kept = _advisory_from_text(json.dumps({"advisory": table}), "table.json")
        self.assertEqual(list(kept), ["push_load/submit_ms"])
        self.assertIn("not a mapping", stderr.getvalue())


class AdvisoryBoardSelectionTests(unittest.TestCase):
    """load_advisory maps each board to that board's shipped band table."""

    def test_s31_board_selects_the_s31_table(self):
        s31 = load_advisory("esp32_s31_korvo1")
        p4 = load_advisory("esp32_p4x_function_ev")
        # A cell both tables carry with different observed values: the two
        # boards' bands must not silently grade each other's captures.
        self.assertIn("push_load/fps", s31)
        self.assertIn("push_load/fps", p4)
        self.assertEqual(s31["push_load/fps"]["advisory_below"], 46.09)
        self.assertEqual(p4["push_load/fps"]["advisory_below"], 44.51)
        self.assertNotEqual(
            s31["push_load/fps"]["advisory_below"], p4["push_load/fps"]["advisory_below"]
        )

    def test_unmapped_and_unnamed_boards_fall_back_to_the_p4_table(self):
        p4 = load_advisory("esp32_p4x_function_ev")
        self.assertEqual(load_advisory("esp32_s3_box_2"), p4)
        self.assertEqual(load_advisory(None), p4)
        self.assertEqual(load_advisory(), p4)

    def test_cross_reports_derives_the_board_from_the_gsp_capture(self):
        # The board selection lives in the library, not the CLI: a caller
        # grading S31 captures gets the S31 bands without wiring a table. The
        # fixture's push_load/fps breaches both tables' floors, so the cell
        # carries the threshold it was graded against.
        lvgl = [make_side_report("JSON_UI")]
        gsp = [make_side_report("GSP_BUNDLE")]
        for report in lvgl + gsp:
            report["metadata"]["board_id"] = "esp32_s31_korvo1"
        result = cross_reports(lvgl, gsp)
        cell = result["scenarios"]["push_load"]["fps"]
        self.assertEqual(cell["advisory"]["threshold"], 46.09)

    def test_unhashable_board_id_falls_back_to_the_p4_table(self):
        # A torn or corrupt metadata block can carry a non-string board_id;
        # the selection must degrade to the P4 default, not raise an
        # unhashable-type TypeError from the resource lookup.
        lvgl = [make_side_report("JSON_UI")]
        gsp = [make_side_report("GSP_BUNDLE")]
        for report in lvgl + gsp:
            report["metadata"]["board_id"] = {"family": "esp32"}
        result = cross_reports(lvgl, gsp)
        cell = result["scenarios"]["push_load"]["fps"]
        self.assertEqual(cell["advisory"]["threshold"], 44.51)


class AdvisorySchemaTests(unittest.TestCase):
    """Both shipped advisory tables stay schema-clean and catalog-backed.

    cross_reports reads direction plus exactly one threshold key per entry,
    and every cell key is a ``scenario/metric`` cell whose metric the catalog
    admits — an advisory naming an uncatalogued metric would annotate a cell
    the exam never grades.
    """

    FILES = ("gsp_advisory.json", "gsp_advisory_s31.json")

    @staticmethod
    def _load_raw(name: str) -> dict:
        text = importlib.resources.files("brookesia_gui_perf").joinpath(name).read_text()
        return json.loads(text)["advisory"]

    @staticmethod
    def _catalog() -> set:
        text = importlib.resources.files("brookesia_gui_perf").joinpath(
            "metric_catalog.json").read_text()
        return set(json.loads(text)["metrics"])

    def test_every_entry_has_direction_and_exactly_one_threshold(self):
        for name in self.FILES:
            advisory = self._load_raw(name)
            self.assertTrue(advisory, name)
            for cell, entry in advisory.items():
                where = f"{name}: {cell}"
                self.assertIn(entry.get("direction"), ("lower_better", "higher_better"), where)
                thresholds = [k for k in ("advisory_above", "advisory_below") if k in entry]
                self.assertEqual(len(thresholds), 1, where)
                value = entry[thresholds[0]]
                self.assertNotIsInstance(value, bool, where)
                self.assertIsInstance(value, (int, float), where)
                self.assertTrue(math.isfinite(value), where)

    def test_cells_are_scenario_metric_pairs_with_catalogued_metrics(self):
        catalog = self._catalog()
        for name in self.FILES:
            for cell in self._load_raw(name):
                scenario, sep, metric = cell.partition("/")
                where = f"{name}: {cell}"
                self.assertTrue(scenario and sep and metric, where)
                self.assertIn(metric, catalog, f"{where}: metric not in the catalog")

    def test_every_shipped_entry_judges_on_mean(self):
        # cross annotates the cross-capture mean only; load_advisory drops
        # foreign-judge entries, so the shipped tables must never carry one.
        for name in self.FILES:
            for cell, entry in self._load_raw(name).items():
                self.assertEqual(entry.get("judge"), "mean", f"{name}: {cell}")

    def test_every_entry_is_a_preregistered_contract_cell(self):
        # Catalog membership alone still admits dead cells the exam never
        # reads (app_session_cycle/*, mixed_load/tap_*, scene_ack_ms once did).
        # Every advisory entry must name a scenario in COMMON_SCENARIOS and a
        # metric in that scenario's CONTRACT_METRICS.
        for name in self.FILES:
            for cell in self._load_raw(name):
                scenario, sep, metric = cell.partition("/")
                where = f"{name}: {cell}"
                self.assertTrue(sep, where)
                self.assertIn(
                    scenario, COMMON_SCENARIOS, f"{where}: scenario not in COMMON_SCENARIOS"
                )
                self.assertIn(
                    metric, CONTRACT_METRICS.get(scenario, []),
                    f"{where}: metric is not a contract metric of {scenario}",
                )


if __name__ == "__main__":
    unittest.main()
