# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0
"""The metric catalog must admit the GSP bake-off names and stay sorted."""

import importlib.resources
import json
import unittest


class CatalogTests(unittest.TestCase):
    def _catalog(self):
        text = importlib.resources.files("brookesia_gui_perf").joinpath(
            "metric_catalog.json").read_text()
        return json.loads(text)

    def test_new_common_metrics_listed(self):
        m = set(self._catalog()["metrics"])
        for name in (
            "first_present_ms", "switch_ms", "open_ms", "submit_ms",
            "updates_per_s", "updates_attempted_per_s",
            "flushes_attempted_per_s", "saturated_updates_per_s",
            "saturated_valid", "scene_ack_ms",
            "shell_relaunch_ms", "bundle_session_footprint_kb",
            "gsp_session_stop_ms", "stack_hwm_gsp_render_kb",
            "stack_hwm_gsp_decode_kb", "tap_flush_delta", "tap_px_delta",
            "tap_render_busy_ms",
            # Metrics the perf_eval carrier emits (perf_eval_lvgl.cpp: the
            # loop-cost, press->presented and touch-stack probes) that a
            # threshold or a shipped baseline may reference.
            "loop_ms", "presented_delay_ms", "stack_hwm_touch_kb",
        ):
            self.assertIn(name, m)

    def test_catalog_is_sorted(self):
        metrics = self._catalog()["metrics"]
        self.assertEqual(metrics, sorted(metrics))


if __name__ == "__main__":
    unittest.main()
