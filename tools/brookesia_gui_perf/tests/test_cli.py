# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

import contextlib
import io
import json
import pathlib
import tempfile
import unittest

from brookesia_gui_perf.cli import main
from brookesia_gui_perf.report import build_report
from tests.test_report import make_records


def write_report(path: pathlib.Path, scale: float = 1.0):
    records = make_records(33)
    for sample in records.samples[3:]:
        sample["metrics"]["first_frame_ms"] = 100.0 * scale + (sample["sample_index"] % 7)
    path.write_text(json.dumps(build_report(records)), encoding="utf-8")


class CliTests(unittest.TestCase):
    def test_aggregate_writes_valid_report(self):
        records = make_records(33)
        header = json.dumps(
            {
                "record": "metadata",
                "test_suite": records.metadata["test_suite"],
                "app_id": records.metadata["app_id"],
                "runtime_type": records.metadata["runtime_type"],
                "metadata": records.metadata["metadata"],
            }
        )
        lines = [f"[BENCH] {header}"]
        for sample in records.samples:
            lines.append(f"[BENCH] {json.dumps(sample)}")
        lines.append('[BENCH] {"record": "completed"}')
        with tempfile.TemporaryDirectory() as tmp:
            log_path = pathlib.Path(tmp) / "run.log"
            out_path = pathlib.Path(tmp) / "Baseline.esp32_p4x_function_ev.json"
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            rc = main(["aggregate", str(log_path), "-o", str(out_path)])
            self.assertEqual(rc, 0)
            report = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(report["sample_count"], 30)

    def test_aggregate_survives_corruption_artifact_metric(self):
        # One kept record of an otherwise-healthy 30-sample scenario carries an
        # extra renamed metric ("fps" losing a character on the wire, as in the
        # rehearsal capture): the aggregate must succeed, state the drop on
        # stderr, and exclude the bogus metric while keeping the real ones.
        records = make_records(33)
        records.samples[10]["metrics"]["ps"] = 7.0
        header = json.dumps(
            {
                "record": "metadata",
                "test_suite": records.metadata["test_suite"],
                "app_id": records.metadata["app_id"],
                "runtime_type": records.metadata["runtime_type"],
                "metadata": records.metadata["metadata"],
            }
        )
        lines = [f"[BENCH] {header}"]
        for sample in records.samples:
            lines.append(f"[BENCH] {json.dumps(sample)}")
        lines.append('[BENCH] {"record": "completed"}')
        with tempfile.TemporaryDirectory() as tmp:
            log_path = pathlib.Path(tmp) / "run.log"
            out_path = pathlib.Path(tmp) / "Baseline.esp32_p4x_function_ev.json"
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(["aggregate", str(log_path), "-o", str(out_path)])
            self.assertEqual(rc, 0)
            self.assertIn(
                "dropped corrupt metric ps in scenario app_a_scroll: "
                "1 occurrence(s) (corruption artifact)",
                stderr.getvalue(),
            )
            report = json.loads(out_path.read_text(encoding="utf-8"))
            scenario = report["scenarios"]["app_a_scroll"]
            self.assertNotIn("ps", scenario["metrics"])
            self.assertEqual(scenario["metrics"]["first_frame_ms"]["n"], 30)
            self.assertNotIn("insufficient_metrics", scenario)

    def test_aggregate_warns_for_insufficient_metric(self):
        # Per-metric shortfalls are declared measurement gaps, not capture
        # failures (the S31 binding_stress ladder retracts early on the S3):
        # the aggregate warns on stderr and still writes the report JSON,
        # while the run-wide sample_count — the healthy scenario — stays the
        # hard gate the exit code reflects.
        records = make_records(33)  # healthy scenario: 30 kept
        for sample in make_records(30).samples:  # short scenario: 27 kept
            sample["scenario"] = "app_a_ladder"
            records.samples.append(sample)
        header = json.dumps(
            {
                "record": "metadata",
                "test_suite": records.metadata["test_suite"],
                "app_id": records.metadata["app_id"],
                "runtime_type": records.metadata["runtime_type"],
                "metadata": records.metadata["metadata"],
            }
        )
        lines = [f"[BENCH] {header}"]
        for sample in records.samples:
            lines.append(f"[BENCH] {json.dumps(sample)}")
        lines.append('[BENCH] {"record": "completed"}')
        with tempfile.TemporaryDirectory() as tmp:
            log_path = pathlib.Path(tmp) / "run.log"
            out_path = pathlib.Path(tmp) / "report.json"
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(["aggregate", str(log_path), "-o", str(out_path)])
            self.assertEqual(rc, 0)
            stderr_text = stderr.getvalue()
            self.assertIn(
                "warning: scenario app_a_ladder metric first_frame_ms: "
                "only 27 samples (needs 30); cell left ungraded",
                stderr_text,
            )
            # validate_report is the single source of this warning: the
            # aggregate's own loop used to repeat every short cell a second
            # time on the same stderr.
            self.assertEqual(stderr_text.count("cell left ungraded"), 1)
            report = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(report["sample_count"], 30)
            self.assertEqual(
                report["scenarios"]["app_a_ladder"]["insufficient_metrics"]["first_frame_ms"],
                27,
            )

    def test_load_json_rejects_non_object_payload(self):
        # A JSON array payload used to survive loading and crash the caller's
        # .get with an AttributeError traceback; it must exit 2 cleanly.
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "array.json"
            path.write_text("[1, 2, 3]", encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(["gate", str(path), str(path)])
            self.assertEqual(rc, 2)
            self.assertIn("must be an object", stderr.getvalue())
            self.assertNotIn("Traceback", stderr.getvalue())

    def test_aggregate_rejects_negative_warmup(self):
        # --warmup -3 would slice samples[warmup:] into the TAIL of the
        # capture (keeping the last 3 records); argparse rejects it with a
        # clean exit 2 instead.
        records = make_records(33)
        header = json.dumps(
            {
                "record": "metadata",
                "test_suite": records.metadata["test_suite"],
                "app_id": records.metadata["app_id"],
                "runtime_type": records.metadata["runtime_type"],
                "metadata": records.metadata["metadata"],
            }
        )
        lines = [f"[BENCH] {header}"]
        for sample in records.samples:
            lines.append(f"[BENCH] {json.dumps(sample)}")
        lines.append('[BENCH] {"record": "completed"}')
        with tempfile.TemporaryDirectory() as tmp:
            log_path = pathlib.Path(tmp) / "run.log"
            out_path = pathlib.Path(tmp) / "report.json"
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as ctx:
                    main(
                        [
                            "aggregate", str(log_path), "-o", str(out_path),
                            "--warmup", "-3",
                        ]
                    )
            self.assertEqual(ctx.exception.code, 2)
            self.assertIn("--warmup", stderr.getvalue())
            self.assertFalse(out_path.exists())
            self.assertNotIn("Traceback", stderr.getvalue())

    def test_verify_error_paths(self):
        # No Baseline.*.json in the baseline dir -> exit 2 with an explicit
        # message; a baseline whose Optimized counterpart is missing -> a
        # per-board failure, exit 1, naming the board. The missing-optimized
        # branch had no coverage before.
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            bdir, odir = root / "baseline", root / "optimized"
            bdir.mkdir(), odir.mkdir()
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(
                    ["verify", "--baseline-dir", str(bdir), "--optimized-dir", str(odir)]
                )
            self.assertEqual(rc, 2)
            self.assertIn("no Baseline.*.json found", stderr.getvalue())
            write_report(bdir / "Baseline.esp32_p4x_function_ev.json", 1.0)
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(
                    ["verify", "--baseline-dir", str(bdir), "--optimized-dir", str(odir)]
                )
            self.assertEqual(rc, 1)
            self.assertIn("esp32_p4x_function_ev: missing optimized report", stderr.getvalue())

    def test_verify_ignores_archived_baselines(self):
        # MR contract: an archived baseline (the pre-GSP capture) lives in an
        # archive/ subdirectory the current-baseline glob never touches. verify
        # must judge only the current pairing (Baseline.<board>.json +
        # Optimized.<board>.json) and stay strict about whatever the glob does
        # find — no skip-with-freeze — so a stray archive at the top level
        # still fails loudly instead of being waved through.
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            bdir, odir = root / "baseline", root / "optimized"
            archive = bdir / "archive"
            bdir.mkdir(), odir.mkdir(), archive.mkdir()
            write_report(bdir / "Baseline.a.json", 1.0)
            write_report(odir / "Optimized.a.json", 0.85)
            write_report(archive / "Baseline.a.pre-gsp.json", 1.0)
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                rc = main(
                    ["verify", "--baseline-dir", str(bdir), "--optimized-dir", str(odir)]
                )
            # Only board "a" is judged; the archived pair asks for no
            # Optimized counterpart of its own.
            self.assertEqual(rc, 0)
            self.assertIn("a: PASS", stdout.getvalue())
            self.assertNotIn("pre-gsp", stdout.getvalue() + stderr.getvalue())
            # The verdict still tracks the current pair's grade.
            write_report(odir / "Optimized.a.json", 1.05)
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = main(
                    ["verify", "--baseline-dir", str(bdir), "--optimized-dir", str(odir)]
                )
            self.assertEqual(rc, 1)
            self.assertIn("a: FAIL", stdout.getvalue())
            # Strictness is kept for the glob itself: an archive dropped at
            # the top level is still treated as a board id demanding its
            # optimized report, never skipped.
            write_report(bdir / "Baseline.b.pre-gsp.json", 1.0)
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                rc = main(
                    ["verify", "--baseline-dir", str(bdir), "--optimized-dir", str(odir)]
                )
            self.assertEqual(rc, 1)
            self.assertIn(
                "b.pre-gsp: missing optimized report", stderr.getvalue()
            )

    def test_gate_exit_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = pathlib.Path(tmp) / "Baseline.esp32_p4x_function_ev.json"
            opt_ok = pathlib.Path(tmp) / "Optimized.esp32_p4x_function_ev.json"
            opt_bad = pathlib.Path(tmp) / "Optimized.esp32_p4x_function_ev.bad.json"
            write_report(base, 1.0)
            write_report(opt_ok, 0.9)
            write_report(opt_bad, 0.9)
            data = json.loads(opt_bad.read_text(encoding="utf-8"))
            data["metadata"]["idf_version"] = "9.9.9"
            opt_bad.write_text(json.dumps(data), encoding="utf-8")
            self.assertEqual(main(["gate", str(base), str(opt_ok)]), 0)
            self.assertEqual(main(["gate", str(base), str(opt_bad)]), 1)

    def test_compare_exit_and_verify_multi_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            bdir, odir = root / "baseline", root / "optimized"
            bdir.mkdir(), odir.mkdir()
            for board in ("esp32_p4x_function_ev", "esp32_s31_korvo1"):
                write_report(bdir / f"Baseline.{board}.json", 1.0)
                write_report(odir / f"Optimized.{board}.json", 0.85)
            rc = main(
                [
                    "verify",
                    "--baseline-dir", str(bdir),
                    "--optimized-dir", str(odir),
                ]
            )
            self.assertEqual(rc, 0)
            write_report(odir / "Optimized.esp32_s31_korvo1.json", 1.05)
            rc = main(
                [
                    "verify",
                    "--baseline-dir", str(bdir),
                    "--optimized-dir", str(odir),
                ]
            )
            self.assertEqual(rc, 1)
            empty = root / "empty"
            empty.mkdir()
            rc = main(
                [
                    "verify",
                    "--baseline-dir", str(empty),
                    "--optimized-dir", str(odir),
                ]
            )
            self.assertEqual(rc, 2)


if __name__ == "__main__":
    unittest.main()
