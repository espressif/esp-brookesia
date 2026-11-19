# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

import contextlib
import io
import unittest

from brookesia_gui_perf.parser import RunRecords
from brookesia_gui_perf.report import build_report, judgment_value, validate_report

META_KEYS = [
    "board_id", "git_sha", "idf_version", "idf_preview", "sdkconfig_hash",
    "cpu_freq_mhz", "lvgl_version", "esp_lv_adapter_version",
    "json_ui_document_version", "fixture_version", "fixture_provenance",
    "golden_case", "resource_scheme", "mem_budget_kb", "display", "touch",
    "core_affinity", "profile_switches", "fast_action_dispatch", "doc_complexity",
    "stat_basis", "present_semantics", "benchmark_validity",
]


def full_metadata():
    meta = {k: None for k in META_KEYS}
    meta.update(
        board_id="esp32_p4x_function_ev",
        git_sha="abc1234",
        fixture_provenance="in_repo_super",
        stat_basis="p95_for_latency",
        present_semantics="submitted",
        mem_budget_kb={"sram": 1024, "psram": 8192},
        display={"refresh_period_ms": 16.7},
        benchmark_validity={
            "draw_buf_ratio": 0.25,
            "asserts_enabled": False,
            "opt_enabled": True,
            "log_level": "WARN",
            "heap_trace_overflow": False,
        },
    )
    return meta


# Runtime-specific metadata beyond META_KEYS: a GSP bundle capture carries these
# instead of the four LVGL document fields.
LVGL_META_KEYS = [
    "lvgl_version", "esp_lv_adapter_version", "json_ui_document_version",
    "doc_complexity",
]

GSP_META_KEYS = [
    "gspc_version", "bundle_name", "bundle_scenes", "bundle_bytes",
    "bundle_queue_depth", "content_complexity",
]


def gsp_metadata():
    """Head record for a GSP_BUNDLE capture: universal + GSP fields, no LVGL fields."""
    common = full_metadata()
    meta = {key: common[key] for key in META_KEYS if key not in LVGL_META_KEYS}
    meta.update({key: None for key in GSP_META_KEYS})
    return {
        "record": "metadata",
        "test_suite": "ESP-Brookesia-Perf",
        "app_id": "com.bench.app_a",
        "runtime_type": "GSP_BUNDLE",
        "metadata": meta,
    }


def make_records(n_samples=33, warmup_values=(999.0, 998.0, 997.0)):
    metadata = {
        "record": "metadata",
        "test_suite": "ESP-Brookesia-Perf",
        "app_id": "com.bench.app_a",
        "runtime_type": "JSON_UI",
        "metadata": full_metadata(),
    }
    samples = []
    kept = list(range(n_samples - len(warmup_values)))
    values = list(warmup_values) + [100.0 + i for i in kept]
    for i, v in enumerate(values):
        samples.append(
            {
                "record": "sample",
                "scenario": "app_a_scroll",
                "sample_index": i,
                "metrics": {"first_frame_ms": v, "note": "steady"},
            }
        )
    return RunRecords(metadata=metadata, samples=samples)


class ReportTests(unittest.TestCase):
    def test_warmup_dropped_then_min_samples(self):
        report = build_report(make_records(33))
        self.assertEqual(report["sample_count"], 30)
        stats = report["scenarios"]["app_a_scroll"]["metrics"]["first_frame_ms"]
        self.assertEqual(stats["n"], 30)
        self.assertLess(stats["mean"], 150.0)  # warmup 999 outliers excluded

    def test_too_few_samples_is_flagged_not_fatal(self):
        # A metric with fewer than the minimum samples (e.g. a torn UART record that
        # corrupted one key) must not abort the whole aggregate; it is skipped and its
        # shortfall recorded so the gap stays explicit rather than silently dropped.
        report = build_report(make_records(30))  # 30 - 3 warmup = 27
        scenario = report["scenarios"]["app_a_scroll"]
        self.assertNotIn("first_frame_ms", scenario["metrics"])
        self.assertEqual(scenario["insufficient_metrics"]["first_frame_ms"], 27)
        # Every scenario declared a shortfall, so the run-wide count states the
        # capture's real (short) budget and the top-level gate decides the run.
        self.assertEqual(report["sample_count"], 27)

    def test_min_kept_excludes_short_scenarios(self):
        # One short scenario (insufficient) + one healthy scenario: the run-wide
        # sample_count states the healthy scenario's kept count, so a retracted
        # ladder (the S31 binding_stress shape) cannot drag the capture below
        # the section 1.2 minimum for the scenarios that did meet it. The short
        # scenario's own kept count must never become the report's number.
        records = make_records(40)  # healthy scenario: 37 kept
        for sample in make_records(30).samples:  # short scenario: 27 kept
            sample["scenario"] = "app_a_ladder"
            records.samples.append(sample)
        report = build_report(records)
        self.assertEqual(report["sample_count"], 37)
        ladder = report["scenarios"]["app_a_ladder"]
        self.assertNotIn("first_frame_ms", ladder["metrics"])
        self.assertEqual(ladder["insufficient_metrics"]["first_frame_ms"], 27)
        self.assertEqual(report["scenarios"]["app_a_scroll"]["metrics"]["first_frame_ms"]["n"], 37)

    def test_diagnostic_only_capture_raises_instead_of_asserting(self):
        # A capture carrying only refresh_probe_* samples has no graded
        # scenario to summarize: the builder states that as a ValueError (the
        # CLI turns it into exit 2 with the message), not a stale assert whose
        # "no scenarios" text is false - the scenarios exist, they are
        # diagnostic and stay out of the shared budget by design.
        records = make_records(30)
        records.samples[:] = [{
            "record": "sample",
            "scenario": "refresh_probe_full",
            "sample_index": 0,
            "metrics": {"frame_us": 16000},
        }]
        with self.assertRaisesRegex(ValueError, "no graded scenarios"):
            build_report(records)

    def test_non_numeric_passthrough(self):
        report = build_report(make_records(33))
        note = report["scenarios"]["app_a_scroll"]["metrics"]["note"]
        self.assertEqual(note, {"value": "steady"})

    def test_validate_full_report_passes(self):
        report = build_report(make_records(33))
        self.assertEqual(validate_report(report), [])

    def test_validate_missing_metadata_field(self):
        report = build_report(make_records(33))
        del report["metadata"]["present_semantics"]
        violations = validate_report(report)
        self.assertTrue(any("present_semantics" in v for v in violations))

    def test_json_ui_report_with_legacy_fields_passes(self):
        # Compatibility: a JSON_UI report carrying exactly the legacy metadata (and
        # no warmup_rounds, as on-disk reports written before that key existed) must
        # still validate.
        report = build_report(make_records(33))
        report["metadata"].pop("warmup_rounds", None)
        self.assertEqual(validate_report(report), [])

    def test_gsp_report_passes_validation(self):
        recs = make_records(33)
        recs.metadata = gsp_metadata()
        report = build_report(recs)
        self.assertEqual(validate_report(report), [])

    def test_gsp_report_missing_gsp_field_fails(self):
        recs = make_records(33)
        recs.metadata = gsp_metadata()
        recs.metadata["metadata"].pop("bundle_bytes")
        report = build_report(recs)
        self.assertTrue(any("bundle_bytes" in v for v in validate_report(report)))

    def test_warmup_recorded_in_metadata(self):
        report = build_report(make_records(33), warmup=3)
        self.assertEqual(report["metadata"]["warmup_rounds"], 3)

    def test_negative_warmup_is_rejected(self):
        # samples[warmup:] drops the HEAD of the capture; a negative warmup
        # would slice the TAIL instead, silently discarding the real samples,
        # so the library refuses it instead of mis-slicing.
        with self.assertRaises(ValueError):
            build_report(make_records(33), warmup=-1)

    def test_judgment_value(self):
        stats = {"mean": 1.0, "p95": 2.0, "p99": 3.0}
        self.assertEqual(judgment_value(stats, "p95"), 2.0)
        with self.assertRaises(KeyError):
            judgment_value(stats, "p50")


class CorruptionArtifactTests(unittest.TestCase):
    """Transport corruption can rename a metric key in a parseable record.

    The rehearsal capture (/tmp/task8_lvgl_full2.log) lost a character of
    "fps" on the wire in exactly one composite_stress record, leaving a
    JSON-parseable sample with a bogus "ps" metric that hard-failed the whole
    aggregate on `metric ps: only 1 samples (needs 30)`.
    """

    @staticmethod
    def corrupt_records(bogus_indices):
        records = make_records(33)  # 33 - 3 warmup = 30 kept records
        for index in bogus_indices:
            records.samples[index]["metrics"]["ps"] = 7.0
        return records

    def test_single_bogus_metric_dropped_with_warning(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            report = build_report(self.corrupt_records([10]))
        scenario = report["scenarios"]["app_a_scroll"]
        # The bogus metric is excluded from the report entirely...
        self.assertNotIn("ps", scenario["metrics"])
        self.assertNotIn("ps", scenario.get("insufficient_metrics", {}))
        # ...while every real metric survives untouched...
        self.assertEqual(scenario["metrics"]["first_frame_ms"]["n"], 30)
        self.assertEqual(scenario["metrics"]["note"], {"value": "steady"})
        # ...the aggregate validates, and the drop is stated, not silent.
        self.assertEqual(validate_report(report), [])
        self.assertIn(
            "dropped corrupt metric ps in scenario app_a_scroll: "
            "1 occurrence(s) (corruption artifact)",
            stderr.getvalue(),
        )

    def test_three_occurrences_still_fail_the_n_gate(self):
        # Rule boundary: three occurrences are above the corruption cutoff, so the
        # metric keeps the normal N >= 30 gate — the shortfall stays declared in
        # the report JSON (insufficient_metrics) and validate_report surfaces it
        # as a stderr warning, while the top-level sample_count gate still
        # decides the run's exit.
        report = build_report(self.corrupt_records([5, 10, 20]))
        scenario = report["scenarios"]["app_a_scroll"]
        self.assertNotIn("ps", scenario["metrics"])
        self.assertEqual(scenario["insufficient_metrics"]["ps"], 3)
        # The run's own gate still passes: the healthy metric carries 30 kept
        # samples, so the single-scenario aggregate does not fail on the gap.
        self.assertEqual(report["sample_count"], 30)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            violations = validate_report(report)
        self.assertEqual(violations, [])
        self.assertIn("metric ps: only 3 samples", stderr.getvalue())

    def test_bogus_metric_gated_when_scenario_is_unhealthy(self):
        # The corruption rule only applies to a scenario whose dominant metric
        # covers the full sample budget; below it every shortfall stays explicit.
        records = make_records(30)  # 30 - 3 warmup = 27 kept records
        records.samples[10]["metrics"]["ps"] = 7.0
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            report = build_report(records)
        scenario = report["scenarios"]["app_a_scroll"]
        self.assertEqual(scenario["insufficient_metrics"]["ps"], 1)
        self.assertEqual(scenario["insufficient_metrics"]["first_frame_ms"], 27)
        self.assertEqual(stderr.getvalue(), "")


class WorktreeMetadataTests(unittest.TestCase):
    def test_worktree_fields_present_in_report(self):
        from brookesia_gui_perf.report import build_report
        from tests.test_report import make_records

        records = make_records(40)
        report = build_report(records, worktree_dirty=True, worktree_diff_sha256="deadbeef")
        self.assertIs(report["metadata"]["worktree_dirty"], True)
        self.assertEqual(report["metadata"]["worktree_diff_sha256"], "deadbeef")

    def test_worktree_fields_always_present_with_defaults(self):
        from brookesia_gui_perf.report import build_report
        from tests.test_report import make_records

        report = build_report(make_records(40), worktree_diff_sha256="")
        # Defaults must still emit both keys; absence would let a dirty tree
        # pass unnoticed because the key would simply be absent.
        self.assertIn("worktree_dirty", report["metadata"])
        self.assertIn("worktree_diff_sha256", report["metadata"])

    def test_worktree_fields_not_in_required_set(self):
        from brookesia_gui_perf.report import REQUIRED_METADATA_FIELDS

        self.assertNotIn("worktree_dirty", REQUIRED_METADATA_FIELDS)
        self.assertNotIn("worktree_diff_sha256", REQUIRED_METADATA_FIELDS)


if __name__ == "__main__":
    unittest.main()
