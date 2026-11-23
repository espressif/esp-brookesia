# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

import copy
import unittest

from brookesia_gui_perf.gate import check_gate, check_validity
from brookesia_gui_perf.report import build_report
from tests.test_report import make_records


class GateTests(unittest.TestCase):
    def setUp(self):
        self.base = build_report(make_records(33))

    def test_identical_pair_passes_despite_git_sha(self):
        opt = copy.deepcopy(self.base)
        opt["metadata"]["git_sha"] = "def5678"
        self.assertEqual(check_gate(self.base, opt), [])

    def test_board_id_mismatch(self):
        opt = copy.deepcopy(self.base)
        opt["metadata"]["board_id"] = "esp32_s31_korvo1"
        violations = check_gate(self.base, opt)
        self.assertTrue(any("board_id" in v for v in violations))

    def test_environment_field_mismatch(self):
        opt = copy.deepcopy(self.base)
        opt["metadata"]["idf_version"] = "6.1.0"
        violations = check_gate(self.base, opt)
        self.assertTrue(any("idf_version" in v for v in violations))

    def test_invalid_benchmark_validity(self):
        opt = copy.deepcopy(self.base)
        opt["metadata"]["benchmark_validity"]["heap_trace_overflow"] = True
        violations = check_gate(self.base, opt)
        self.assertTrue(any("heap_trace_overflow" in v for v in violations))

    def test_validity_rules(self):
        meta = copy.deepcopy(self.base["metadata"])
        self.assertEqual(check_validity(meta), [])
        bv = meta["benchmark_validity"]
        bv["asserts_enabled"] = True
        bv["log_level"] = "DEBUG"
        violations = check_validity(meta)
        self.assertEqual(len(violations), 2)

    def test_opa_scene_accepts_half_buffer(self):
        meta = copy.deepcopy(self.base["metadata"])
        bv = meta["benchmark_validity"]
        bv["draw_buf_ratio"] = 0.06
        # Spec section 1.4: opa_layer scenes may use >= 1/20 screen area, all
        # others >= 1/10. The opa branch is keyed on an explicit opa_scene
        # flag, so the test must set it rather than rely on it being present.
        bv["opa_scene"] = True
        self.assertEqual(check_validity(meta), [])
        bv["opa_scene"] = False
        violations = check_validity(meta)
        self.assertTrue(any("draw_buf_ratio" in v for v in violations))

    def test_non_mapping_benchmark_validity_does_not_raise(self):
        meta = copy.deepcopy(self.base["metadata"])
        meta["benchmark_validity"] = True
        violations = check_validity(meta)
        self.assertEqual(
            violations,
            ["benchmark_validity must be a mapping, got bool"],
        )

    def test_non_finite_draw_buf_ratio_is_rejected(self):
        # JSON 1e309 loads as inf. A lower-bound compare is false for inf, so
        # both sides used to pass validity and cross would grade them.
        meta = copy.deepcopy(self.base["metadata"])
        meta["benchmark_validity"]["draw_buf_ratio"] = float("inf")
        violations = check_validity(meta)
        self.assertEqual(len(violations), 1)
        self.assertIn("not a finite value", violations[0])
        self.assertNotIn("<", violations[0])
        other = copy.deepcopy(self.base)
        other["metadata"]["benchmark_validity"]["draw_buf_ratio"] = float("inf")
        paired = check_gate(self.base, other)
        self.assertTrue(any("not a finite value" in item for item in paired))

    def test_oversized_integer_draw_buf_ratio_does_not_raise(self):
        # JSON without a decimal point stays an int. float() of 1 followed
        # by 309 zeros raises OverflowError, which used to abort cross
        # before any diagnostic file was written. 1e309 is the float-inf case.
        huge = 10 ** 309
        meta = copy.deepcopy(self.base["metadata"])
        meta["benchmark_validity"]["draw_buf_ratio"] = huge
        violations = check_validity(meta)
        self.assertEqual(len(violations), 1)
        self.assertIn("not a finite value", violations[0])
        self.assertNotIn("<", violations[0])
        other = copy.deepcopy(self.base)
        other["metadata"]["benchmark_validity"]["draw_buf_ratio"] = huge
        paired = check_gate(self.base, other)
        self.assertTrue(any("not a finite value" in item for item in paired))

    def test_non_string_log_level_does_not_raise(self):
        meta = copy.deepcopy(self.base["metadata"])
        meta["benchmark_validity"]["log_level"] = ["WARN"]
        violations = check_validity(meta)
        self.assertEqual(
            violations,
            ["benchmark_validity.log_level must be a string, got ['WARN']"],
        )


class WorktreeGateTests(unittest.TestCase):
    """A dirty-tree baseline must not be paired with a clean-tree run.

    The two fields are set explicitly rather than through build_report
    kwargs: build_report auto-detects the real working-tree state, so in
    this intentionally-dirty repo an empty diff digest argument is
    backfilled with the real digest and no "clean" report can be produced
    that way. These tests exercise the gate's field comparison, which is
    the behaviour under test.
    """

    def test_gate_rejects_dirty_vs_clean_worktree(self):
        base = build_report(make_records(40))
        opt = copy.deepcopy(base)
        base["metadata"]["worktree_dirty"] = True
        opt["metadata"]["worktree_dirty"] = False
        self.assertTrue(
            any("worktree_dirty" in v for v in check_gate(base, opt)),
            "gate must refuse pairing a dirty-tree baseline with a clean-tree run",
        )

    def test_gate_rejects_differing_worktree_diff(self):
        base = build_report(make_records(40))
        opt = copy.deepcopy(base)
        base["metadata"]["worktree_diff_sha256"] = "a" * 64
        opt["metadata"]["worktree_diff_sha256"] = "b" * 64
        self.assertTrue(
            any("worktree_diff_sha256" in v for v in check_gate(base, opt)),
            "gate must refuse two runs with different dirty-state digests",
        )

    def test_gate_accepts_identical_worktree_state(self):
        base = build_report(make_records(40))
        opt = copy.deepcopy(base)
        opt["metadata"]["git_sha"] = "deadbee"
        self.assertEqual(check_gate(base, opt), [])

    def test_stat_exemptions_measured_cv_is_not_a_config_field(self):
        # stat_exemptions embeds a per-run measured CV; two runs can never agree on
        # it, so it must not fail the paired metadata gate. The declared content
        # (kind / reason / limit) still must match.
        base = build_report(make_records(40))
        opt = copy.deepcopy(base)
        for info in opt["metadata"]["stat_exemptions"].values():
            info["measured_cv"] = (info.get("measured_cv") or 0.0) + 0.5
        self.assertEqual(check_gate(base, opt), [])

    def test_stat_exemptions_kind_mismatch_still_fails(self):
        base = build_report(make_records(40))
        opt = copy.deepcopy(base)
        first = next(iter(opt["metadata"]["stat_exemptions"].values()))
        first["kind"] = "not-the-same"
        self.assertTrue(any("stat_exemptions" in v for v in check_gate(base, opt)))


if __name__ == "__main__":
    unittest.main()
