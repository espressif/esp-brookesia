# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Host checks for the perf_eval cadence, flush, and sample-priority snapshots.

The python CI image does not ship a compiler. When g++ is present these
compile the firmware headers and run the acceptance cases; otherwise the
compiler-backed cases are skipped and the source assertion still runs.
"""

import shutil
import subprocess
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
MAIN = REPO / "examples" / "system" / "perf_eval" / "main"
HOST = REPO / "examples" / "system" / "perf_eval" / "host"
PYTEST = REPO / "examples" / "system" / "perf_eval" / "pytest_perf_eval.py"


def _run_cxx(source: Path) -> None:
    compiler = shutil.which("g++")
    if compiler is None:
        raise unittest.SkipTest("g++ is not installed")
    binary = source.with_suffix("")
    compiled = subprocess.run(
        [compiler, "-std=c++17", "-pthread", "-Wall", "-Werror",
         f"-I{MAIN}", str(source), "-o", str(binary)],
        check=False, capture_output=True, text=True,
    )
    if compiled.returncode != 0:
        raise AssertionError(compiled.stderr or compiled.stdout)
    try:
        ran = subprocess.run(
            [str(binary)], check=False, capture_output=True, text=True, timeout=10,
        )
    except subprocess.TimeoutExpired as exc:
        raise AssertionError(f"{source.name} timed out") from exc
    finally:
        binary.unlink(missing_ok=True)
    if ran.returncode != 0:
        raise AssertionError(ran.stderr or ran.stdout or f"exit {ran.returncode}")


class PerfEvalHostTests(unittest.TestCase):
    def test_default_lvgl_case_requires_the_parse_profile_line(self):
        text = PYTEST.read_text(encoding="utf-8")
        profile = text.find(r"stage\(parse_root_json\)")
        marker = text.find("PerfEval: root document parsed")
        self.assertGreater(profile, 0)
        self.assertGreater(marker, profile)
        # The profile expect is not optional: a log that only has the marker
        # fails the default case, which is what doc-load needs.
        self.assertIn("dut.expect(r'profile:", text)

    def test_slow_switch_keeps_three_pushes_and_stops_at_the_window(self):
        _run_cxx(HOST / "cadence_overlap_test.cpp")

    def test_sample_task_stops_at_the_freertos_priority_ceiling(self):
        _run_cxx(HOST / "sample_priority_test.cpp")

    def test_successful_flush_snapshot_reports_zero_rejections(self):
        _run_cxx(HOST / "flush_account_test.cpp")

    def test_old_scene_frame_does_not_close_the_switch(self):
        _run_cxx(HOST / "switch_scene_test.cpp")


if __name__ == "__main__":
    unittest.main()
