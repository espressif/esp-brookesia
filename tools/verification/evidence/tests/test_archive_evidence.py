"""Contract tests for immutable, fail-closed acceptance evidence archives."""

from __future__ import annotations

import errno
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.verification.archive_evidence import (
    archive_evidence,
    main,
    normalize_result,
    required_perf_line_names,
    validate_archive,
)


class ArchiveEvidenceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.logs = self.root / "input" / "logs"
        self.logs.mkdir(parents=True)
        self.log = self.logs / "run.log"
        self.log.write_text("current run\n", encoding="utf-8")
        self.commit = "a" * 40

    def archive(self, result: str = "PASS", *, board: str = "host", target: str = "host-golden", **kwargs):
        return archive_evidence(
            case_id="IT-02",
            commit=self.commit,
            board=board,
            target=target,
            build_id="build-1",
            result=result,
            inputs=[self.root / "input" / "logs"],
            out_root=self.root / "archive",
            **kwargs,
        )

    def destination(self) -> Path:
        return self.root / "archive" / "IT-02" / self.commit / "host" / "host-golden"

    def verify(self, **kwargs) -> dict:
        return validate_archive(
            self.destination() / "manifest.yaml", case_id="IT-02", commit=self.commit,
            board="host", target="host-golden", build_id="build-1", **kwargs,
        )

    def tamper_sums(self) -> None:
        sums = self.destination() / "SHA256SUMS"
        lines = [line for line in sums.read_text(encoding="utf-8").splitlines() if line]
        path = lines[0].split("  ", 1)[1]
        sums.write_text(
            "\n".join([f"{'b' * 64}  {path}", *lines[1:]]) + "\n", encoding="utf-8",
        )

    def test_core_skip_is_incomplete_and_never_counted_as_pass(self) -> None:
        report = self.archive("SKIP")
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertEqual(report["counts"], {"pass": 0, "fail": 0, "skip": 1, "na": 0})

    def test_core_not_applicable_fails(self) -> None:
        report = self.archive("NOT_APPLICABLE")
        self.assertEqual(report["result"], "FAIL")
        self.assertEqual(report["counts"]["na"], 1)

    def test_pass_without_log_evidence_is_incomplete(self) -> None:
        empty = self.root / "empty"
        empty.mkdir()
        report = archive_evidence(
            case_id="IT-02", commit=self.commit, board="host", target="host-golden",
            build_id="build-1", result="PASS", inputs=[empty], out_root=self.root / "archive",
        )
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertTrue(any("log evidence" in item for item in report["incomplete"]))

    def test_archive_writes_hashes_and_refuses_overwrite(self) -> None:
        report = self.archive()
        destination = self.root / "archive" / "IT-02" / self.commit / "host" / "host-golden"
        manifest_path = destination / "manifest.yaml"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        archived_log = destination / "logs" / "run.log"
        self.assertEqual(archived_log.read_bytes(), self.log.read_bytes())
        recorded = next(item for item in manifest["evidence"] if item["path"] == "logs/run.log")
        self.assertEqual(recorded["sha256"], hashlib.sha256(self.log.read_bytes()).hexdigest())
        self.assertEqual(report["result"], "PASS")
        with self.assertRaises(FileExistsError):
            self.archive()

    def test_input_symlink_is_rejected(self) -> None:
        link = self.root / "input" / "linked.log"
        link.symlink_to(self.log)
        with self.assertRaises(ValueError):
            archive_evidence(
                case_id="IT-02", commit=self.commit, board="host", target="host-golden",
                build_id="build-1", result="PASS", inputs=[link], out_root=self.root / "archive",
            )

    def test_performance_no_data_prevents_pass(self) -> None:
        perf = self.root / "perf.json"
        perf.write_text(json.dumps({"schema": "jsonui-perf-acceptance/2", "status": "INCOMPLETE"}), encoding="utf-8")
        report = self.archive(perf_report=perf)
        self.assertEqual(report["result"], "INCOMPLETE")

    def test_performance_failure_overrides_pass(self) -> None:
        perf = self.root / "perf.json"
        perf.write_text(json.dumps({"schema": "jsonui-perf-acceptance/2", "status": "FAIL"}), encoding="utf-8")
        report = self.archive(perf_report=perf)
        self.assertEqual(report["result"], "FAIL")

    def test_performance_pass_without_scope_metadata_is_fail(self) -> None:
        perf = self.root / "perf.json"
        perf.write_text(json.dumps({
            "schema": "jsonui-perf-acceptance/2", "status": "PASS",
            "lines": [{"status": "PASS"}], "schema_violations": [], "incomplete": [],
        }), encoding="utf-8")
        report = self.archive(perf_report=perf)
        self.assertEqual(report["result"], "FAIL")

    def test_archive_records_fixture_manifest_hash(self) -> None:
        fixture = self.root / "fixtures.yaml"
        fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        report = archive_evidence(
            case_id="IT-02", commit=self.commit, board="host", target="host-golden",
            build_id="build-1", result="PASS", inputs=[self.logs], out_root=self.root / "archive",
            fixture_manifest=fixture,
        )
        self.assertEqual(report["fixture_sha256"], hashlib.sha256(fixture.read_bytes()).hexdigest())

    def test_performance_report_symlink_is_rejected(self) -> None:
        perf = self.root / "perf.json"
        perf.write_text('{"schema":"jsonui-perf-acceptance/2","status":"INCOMPLETE"}\n', encoding="utf-8")
        link = self.root / "perf-link.json"
        link.symlink_to(perf)
        with self.assertRaises(ValueError):
            self.archive(perf_report=link)

    def test_performance_case_without_report_is_incomplete(self) -> None:
        report = archive_evidence(
            case_id="IT-06", commit=self.commit, board="host", target="host-golden",
            build_id="build-1", result="PASS", inputs=[self.logs], out_root=self.root / "archive",
        )
        self.assertEqual(report["result"], "INCOMPLETE")

    def test_invalid_commit_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            archive_evidence(
                case_id="IT-02", commit="not-a-sha", board="host", target="host-golden",
                build_id="build-1", result="PASS", inputs=[self.logs], out_root=self.root / "archive",
            )

    def test_normalize_unknown_result_fails_closed(self) -> None:
        self.assertEqual(normalize_result("IT-02", "MAYBE", ["logs/run.log"])[0], "FAIL")

    def test_historical_evidence_can_never_pass(self) -> None:
        report = self.archive(
            evidence_classes=["historical", "real-board"],
            board="esp32_s31_korvo1", target="800x480",
        )
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertTrue(any("historical" in item for item in report["incomplete"]))

    def test_probe_injected_is_labeled_and_not_real_finger(self) -> None:
        report = self.archive(
            evidence_classes=["real-board", "probe-injected"],
            board="esp32_s31_korvo1", target="800x480",
        )
        self.assertEqual(report["result"], "PASS")
        self.assertEqual(report["touch_mode"], "probe-injected")
        self.assertNotIn("real-finger", report["evidence_classes"])

    def test_device_board_requires_explicit_evidence_class(self) -> None:
        with self.assertRaises(ValueError):
            archive_evidence(
                case_id="IT-02", commit=self.commit, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", result="PASS",
                inputs=[self.logs], out_root=self.root / "archive",
            )

    def test_device_build_only_cannot_pass_a_runtime_case(self) -> None:
        report = archive_evidence(
            case_id="IT-02", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="firmware-7", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive",
            evidence_classes=["device-build"],
        )
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertTrue(any("real-board" in item for item in report["incomplete"]))

    def test_real_finger_and_probe_injected_are_mutually_exclusive(self) -> None:
        with self.assertRaises(ValueError):
            self.archive(evidence_classes=["real-finger", "probe-injected"])

    def test_host_archive_cannot_claim_device_provenance(self) -> None:
        with self.assertRaises(ValueError):
            self.archive(evidence_classes=["real-board"])

    def test_device_board_rejects_host_only_provenance(self) -> None:
        report = archive_evidence(
            case_id="IT-05", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="firmware-7", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive",
            evidence_classes=["host"],
        )
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertTrue(any("device-build" in item for item in report["incomplete"]))


    def test_archive_validator_accepts_an_untouched_archive(self) -> None:
        self.archive()
        checked = self.verify()
        self.assertEqual(checked["status"], "PASS")
        self.assertEqual(checked["reason"], "")

    def test_archive_validator_accepts_recorded_limitations(self) -> None:
        self.archive(limitations=["device report pending"])
        self.assertEqual(self.verify()["status"], "PASS")

    def test_archive_validator_detects_sha256sums_tampering(self) -> None:
        self.archive()
        self.tamper_sums()
        checked = self.verify()
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("checksum mismatch", checked["reason"])

    def test_archive_validator_detects_tampered_evidence(self) -> None:
        self.archive()
        (self.destination() / "logs" / "run.log").write_text("tampered\n", encoding="utf-8")
        checked = self.verify()
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("checksum mismatch", checked["reason"])

    def test_archive_validator_rejects_extra_archive_file(self) -> None:
        self.archive()
        (self.destination() / "unexpected.txt").write_text("not in the manifest\n", encoding="utf-8")
        checked = self.verify()
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("unexpected files", checked["reason"])

    def test_archive_validator_rejects_nested_manifest(self) -> None:
        self.archive()
        nested = self.destination() / "logs" / "SHA256SUMS"
        nested.write_text("nested\n", encoding="utf-8")
        checked = self.verify()
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("unexpected files", checked["reason"])

    def test_archive_validator_rejects_fixture_hash_drift(self) -> None:
        self.archive()
        checked = self.verify(expected_fixture_sha256="d" * 64)
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("fixture hash", checked["reason"])

    def test_archive_validator_reports_missing_evidence_as_incomplete(self) -> None:
        self.archive()
        (self.destination() / "logs" / "run.log").unlink()
        checked = self.verify()
        self.assertEqual(checked["status"], "INCOMPLETE")
        self.assertIn("evidence file is missing", checked["reason"])

    def test_archive_validator_rejects_metadata_mismatch(self) -> None:
        self.archive()
        checked = validate_archive(
            self.destination() / "manifest.yaml", case_id="IT-02", commit="b" * 40,
            board="host", target="host-golden", build_id="build-1",
        )
        self.assertEqual(checked["status"], "FAIL")
        self.assertIn("metadata mismatch", checked["reason"])

    def test_verify_cli_reports_fail_on_tampered_archive(self) -> None:
        self.archive()
        self.tamper_sums()
        code = main([
            "--verify", "--case", "IT-02", "--commit", self.commit,
            "--board", "host", "--target", "host-golden", "--build-id", "build-1",
            "--archive", str(self.destination()),
        ])
        self.assertEqual(code, 1)

    def _complete_perf_report(self, *, board: str = "esp32_s31_korvo1", target: str = "800x480") -> dict:
        return {
            "schema": "jsonui-perf-acceptance/2",
            "status": "PASS",
            "metadata": {
                "commit": self.commit,
                "board": board,
                "target": target,
                "build_id": "build-1",
            },
            "lines": [
                {"name": name, "status": "PASS", "detail": ""}
                for name in required_perf_line_names()
            ],
            "schema_violations": [],
            "incomplete": [],
        }

    def test_performance_pass_with_all_required_lines_passes_and_validates(self) -> None:
        perf = self.root / "perf-complete.json"
        perf.write_text(json.dumps(self._complete_perf_report()), encoding="utf-8")
        report = archive_evidence(
            case_id="IT-06", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="build-1", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive",
            perf_report=perf, evidence_classes=["real-board", "probe-injected"],
        )
        self.assertEqual(report["result"], "PASS")
        manifest = self.root / "archive" / "IT-06" / self.commit / "esp32_s31_korvo1" / "800x480" / "manifest.yaml"
        checked = validate_archive(
            manifest, case_id="IT-06", commit=self.commit,
            board="esp32_s31_korvo1", target="800x480", build_id="build-1",
        )
        self.assertEqual(checked["status"], "PASS", checked["reason"])

    def test_performance_pass_missing_stability_line_is_incomplete(self) -> None:
        payload = self._complete_perf_report()
        payload["lines"] = [
            line for line in payload["lines"]
            if "10-round stability" not in line["name"]
        ]
        self.assertEqual(len(payload["lines"]), len(required_perf_line_names()) - 1)
        perf = self.root / "perf-missing-stability.json"
        perf.write_text(json.dumps(payload), encoding="utf-8")
        report = archive_evidence(
            case_id="IT-06", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="build-1", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive",
            perf_report=perf, evidence_classes=["real-board", "probe-injected"],
        )
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertEqual(report["performance_status"], "INCOMPLETE")
        self.assertTrue(any("missing required metric line" in item for item in report["incomplete"]))
        manifest = self.root / "archive" / "IT-06" / self.commit / "esp32_s31_korvo1" / "800x480" / "manifest.yaml"
        checked = validate_archive(
            manifest, case_id="IT-06", commit=self.commit,
            board="esp32_s31_korvo1", target="800x480", build_id="build-1",
        )
        self.assertEqual(checked["status"], "INCOMPLETE")
        self.assertIn("missing required metric line", checked["reason"])

    def test_performance_pass_with_duplicate_or_malformed_lines_fails(self) -> None:
        dup_payload = self._complete_perf_report()
        dup_payload["lines"].append(dict(dup_payload["lines"][0]))
        dup_perf = self.root / "perf-dup.json"
        dup_perf.write_text(json.dumps(dup_payload), encoding="utf-8")
        dup_report = archive_evidence(
            case_id="IT-06", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="build-1", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive-dup",
            perf_report=dup_perf, evidence_classes=["real-board", "probe-injected"],
        )
        self.assertEqual(dup_report["result"], "FAIL")
        self.assertTrue(any("duplicate metric lines" in item for item in dup_report["violations"]))

        bad_payload = self._complete_perf_report()
        bad_payload["lines"][0] = {"status": "PASS"}  # missing name
        bad_perf = self.root / "perf-bad.json"
        bad_perf.write_text(json.dumps(bad_payload), encoding="utf-8")
        bad_report = archive_evidence(
            case_id="IT-06", commit=self.commit, board="esp32_s31_korvo1",
            target="800x480", build_id="build-1", result="PASS",
            inputs=[self.logs], out_root=self.root / "archive-bad",
            perf_report=bad_perf, evidence_classes=["real-board", "probe-injected"],
        )
        self.assertEqual(bad_report["result"], "FAIL")
        self.assertTrue(any("malformed metric lines" in item for item in bad_report["violations"]))

    def test_non_string_status_returns_structured_fail_in_archive_and_validator(self) -> None:
        # A JSON array/object where a string status is expected must not raise
        # TypeError (unhashable list) in the set-membership checks.  Both the
        # archiver and the re-validator must return a structured FAIL carrying
        # a diagnostic, so the failure is never silently lost.
        mutations = {
            "line-array": lambda p: p["lines"][0].__setitem__("status", ["PASS"]),
            "line-object": lambda p: p["lines"][0].__setitem__("status", {"status": "PASS"}),
            "top-array": lambda p: p.__setitem__("status", ["PASS"]),
            "top-object": lambda p: p.__setitem__("status", {"status": "PASS"}),
        }
        fixture = self.root / "local-fixtures.yaml"
        fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        for label, mutate in mutations.items():
            with self.subTest(label=label):
                payload = self._complete_perf_report()
                mutate(payload)
                perf = self.root / f"perf-{label}.json"
                perf.write_text(json.dumps(payload), encoding="utf-8")
                out_root = self.root / f"archive-{label}"
                report = archive_evidence(
                    case_id="IT-06", commit=self.commit, board="esp32_s31_korvo1",
                    target="800x480", build_id="build-1", result="PASS",
                    inputs=[self.logs], out_root=out_root,
                    perf_report=perf, evidence_classes=["real-board", "probe-injected"],
                    fixture_manifest=fixture,
                )
                self.assertEqual(report["result"], "FAIL")
                self.assertTrue(report["violations"])
                manifest = (
                    out_root / "IT-06" / self.commit / "esp32_s31_korvo1"
                    / "800x480" / "manifest.yaml"
                )
                checked = validate_archive(
                    manifest, case_id="IT-06", commit=self.commit,
                    board="esp32_s31_korvo1", target="800x480", build_id="build-1",
                )
                self.assertEqual(checked["status"], "FAIL")
                self.assertTrue(checked["reason"])

    def test_archive_validator_enforces_evidence_classes_and_touch_mode(self) -> None:
        self.archive(
            evidence_classes=["historical", "real-board"],
            board="esp32_s31_korvo1", target="800x480",
        )
        manifest = self.root / "archive" / "IT-02" / self.commit / "esp32_s31_korvo1" / "800x480" / "manifest.yaml"
        checked = validate_archive(
            manifest, case_id="IT-02", commit=self.commit,
            board="esp32_s31_korvo1", target="800x480", build_id="build-1",
        )
        self.assertEqual(checked["status"], "INCOMPLETE")
        self.assertIn("historical", checked["reason"])

        # Rewriting touch_mode + recomputing SHA256SUMS still fails provenance check.
        data = json.loads(manifest.read_text(encoding="utf-8"))
        data["touch_mode"] = "real-finger"
        manifest.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        sums_path = manifest.parent / "SHA256SUMS"
        rebuilt = []
        for line in sums_path.read_text(encoding="utf-8").splitlines():
            if not line:
                continue
            _old, rel = line.split("  ", 1)
            digest = hashlib.sha256((manifest.parent / rel).read_bytes()).hexdigest()
            rebuilt.append(f"{digest}  {rel}")
        sums_path.write_text("\n".join(rebuilt) + "\n", encoding="utf-8")
        tampered = validate_archive(
            manifest, case_id="IT-02", commit=self.commit,
            board="esp32_s31_korvo1", target="800x480", build_id="build-1",
        )
        self.assertEqual(tampered["status"], "FAIL")
        self.assertIn("touch_mode", tampered["reason"])

    def test_concurrent_publish_conflict_is_fileexists_not_enotempty(self) -> None:
        # Two callers both passed the initial destination.exists() check, then
        # raced on the final directory rename.  On Linux that losing rename
        # raises OSError(ENOTEMPTY), which must be translated into the same
        # FileExistsError the closed-loop driver already handles as a reuse.
        fixture = self.root / "local-fixtures.yaml"
        fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        self.archive(fixture_manifest=fixture)
        destination = self.destination()
        self.assertTrue(destination.is_dir())
        real_exists = Path.exists

        def fake_exists(path: Path) -> bool:
            if Path(path) == destination:
                return False
            return real_exists(path)

        with mock.patch.object(Path, "exists", fake_exists):
            with self.assertRaises(FileExistsError):
                self.archive(fixture_manifest=fixture)

    def test_other_io_errors_are_not_swallowed_as_publish_conflict(self) -> None:
        fixture = self.root / "local-fixtures-io.yaml"
        fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        with mock.patch.object(Path, "rename", side_effect=OSError(errno.EIO, "disk error")):
            with self.assertRaises(OSError) as ctx:
                archive_evidence(
                    case_id="IT-02", commit=self.commit,
                    board="host", target="host-golden", build_id="build-1",
                    result="PASS", inputs=[self.root / "input" / "logs"],
                    out_root=self.root / "archive-io",
                    fixture_manifest=fixture,
                )
        self.assertNotIsInstance(ctx.exception, FileExistsError)


if __name__ == "__main__":
    unittest.main()
