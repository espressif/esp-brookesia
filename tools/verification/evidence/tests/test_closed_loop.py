"""Contract tests for closed_loop.py, capture_board.py, and CI workflow invariants."""

from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from tools.verification import capture_board as cb
from tools.verification import closed_loop as cl
from tools.verification import run_poc as rp

ROOT = Path(__file__).resolve().parents[4]


def _passing_capture_log(
    commit: str = "a" * 40,
    board: str = "esp32_s31_korvo1",
    target: str = "800x480",
    build_id: str | None = None,
) -> str:
    lines = [
        "I (10) jsonui: jsonui-firmware-identity: "
        f"commit={commit} build_id={build_id or commit} board={board} target={target}"
    ]
    lines += [
        f"I ({i * 100}) test: POC-NATIVE-MIXED round {i}/10 => PASS"
        for i in range(1, 11)
    ]
    lines.append("I (1200) test: verdict: lifecycle=PASS action=PASS")
    lines.append("I (1300) test: Mixed lifecycle test Completed: PASS")
    return "\n".join(lines) + "\n"


class CaptureBoardTests(unittest.TestCase):
    def test_evaluate_capture_log_passes_only_with_ten_rounds_verdict_and_completion(self) -> None:
        ok = cb.evaluate_capture_log(_passing_capture_log())
        self.assertEqual(ok["result"], "PASS")
        self.assertEqual(ok["rounds_pass"], 10)
        self.assertFalse(ok["panic"])

        short = cb.evaluate_capture_log("\n".join(_passing_capture_log().splitlines()[:5]))
        self.assertEqual(short["result"], "INCOMPLETE")

        panic = cb.evaluate_capture_log(_passing_capture_log() + "Guru Meditation Error: Core 0 panic'ed\n")
        self.assertEqual(panic["result"], "FAIL")
        self.assertTrue(panic["panic"])

        failed_round = cb.evaluate_capture_log(
            _passing_capture_log().replace("round 3/10 => PASS", "round 3/10 => FAIL")
        )
        self.assertEqual(failed_round["result"], "FAIL")
        self.assertEqual(failed_round["rounds_fail"], 1)


class ClosedLoopTests(unittest.TestCase):
    def test_default_device_logs_do_not_point_at_stale_commit(self) -> None:
        parsed = cl._parser().parse_args([])
        self.assertIsNone(parsed.p4_log)
        self.assertIsNone(parsed.s31_log)

    def test_build_base_args_forwards_compiler_boost_and_lvgl(self) -> None:
        parsed = cl._parser().parse_args([
            "--cc", "clang",
            "--cxx", "clang++",
            "--system-boost",
            "--lvgl-dir", "/tmp/custom-lvgl",
            "--lv-conf", "/tmp/custom-lv-conf.h",
        ])
        base = cl._build_base_args(parsed)
        self.assertEqual(base.cc, "clang")
        self.assertEqual(base.cxx, "clang++")
        self.assertTrue(base.system_boost)
        self.assertEqual(base.lvgl_dir, "/tmp/custom-lvgl")
        self.assertEqual(base.lv_conf, Path("/tmp/custom-lv-conf.h"))

    def test_it08_requires_super_startup_artifact(self) -> None:
        parsed = cl._parser().parse_args(["--case", "IT-08"])
        base = cl._build_base_args(parsed)
        default_files, super_files, wasm_files = cl._required_artifacts_by_group(["IT-08"], base)
        self.assertTrue(any(path.endswith("super_startup_runtime_test") for path in super_files))
        self.assertTrue(any(path.endswith("app_model_test") for path in default_files))
        self.assertEqual(wasm_files, [])

    def test_build_stamp_rejects_dirty_or_stale_or_tampered_binary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            artifact = repo / "build/golden/host2/app_model_test"
            artifact.parent.mkdir(parents=True)
            artifact.write_bytes(b"binary-v1")
            stamp = repo / "build/golden/host2/.build-provenance.json"
            config = {"cc": "gcc-13", "cxx": "g++-13"}
            cl._write_stamp(
                stamp,
                commit="a" * 40,
                tree="b" * 40,
                dirty=False,
                config=config,
                files=["build/golden/host2/app_model_test"],
                repo=repo,
            )
            self.assertTrue(cl._stamp_valid(
                stamp, commit="a" * 40, tree="b" * 40, dirty=False, config=config,
                required_files=["build/golden/host2/app_model_test"], repo=repo,
            ))
            # Dirty working tree can never reuse cached stamp.
            self.assertFalse(cl._stamp_valid(
                stamp, commit="a" * 40, tree="b" * 40, dirty=True, config=config,
                required_files=["build/golden/host2/app_model_test"], repo=repo,
            ))
            # Different commit/tree invalidates stamp.
            self.assertFalse(cl._stamp_valid(
                stamp, commit="c" * 40, tree="b" * 40, dirty=False, config=config,
                required_files=["build/golden/host2/app_model_test"], repo=repo,
            ))
            # Modified binary invalidates stamp.
            artifact.write_bytes(b"binary-v2")
            self.assertFalse(cl._stamp_valid(
                stamp, commit="a" * 40, tree="b" * 40, dirty=False, config=config,
                required_files=["build/golden/host2/app_model_test"], repo=repo,
            ))

    def test_device_archives_respect_recorded_identity_verdict_and_historical_class(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            old_commit = "b" * 40

            # 1. Log without capture metadata sidecar stays INCOMPLETE (never forged as PASS).
            no_meta_log = root / "no-meta.log"
            no_meta_log.write_text(_passing_capture_log(), encoding="utf-8")
            reports = cl.generate_device_archives(
                root / "evid-nometa",
                {"esp32_s31_korvo1": no_meta_log, "esp32_p4x_function_ev": None},
                fixture_manifest=fixture,
                commit=current,
                cases=["IT-02"],
            )
            self.assertEqual(reports, {})

            # 2. Old-commit capture preserves original commit + historical class; omitted from current reports.
            old_log = root / "old.log"
            old_log.write_text(_passing_capture_log(commit=old_commit), encoding="utf-8")
            cb.write_capture_metadata(old_log, board="esp32_s31_korvo1", commit=old_commit)
            reports_old = cl.generate_device_archives(
                root / "evid-old",
                {"esp32_s31_korvo1": old_log, "esp32_p4x_function_ev": None},
                fixture_manifest=fixture,
                commit=current,
                cases=["IT-02"],
            )
            self.assertEqual(reports_old, {})
            hist_manifests = sorted((root / "evid-old" / "device").rglob("manifest.yaml"))
            self.assertEqual(len(hist_manifests), 1)
            hist_data = json.loads(hist_manifests[0].read_text(encoding="utf-8"))
            self.assertEqual(hist_data["commit"], old_commit)
            self.assertIn("historical", hist_data["evidence_classes"])
            self.assertEqual(hist_data["result"], "INCOMPLETE")

            # 3. Current-commit PASS capture produces a verified PASS archive.
            cur_log = root / "cur.log"
            cur_log.write_text(_passing_capture_log(), encoding="utf-8")
            cb.write_capture_metadata(cur_log, board="esp32_s31_korvo1", commit=current)
            reports_cur = cl.generate_device_archives(
                root / "evid-cur",
                {"esp32_s31_korvo1": cur_log, "esp32_p4x_function_ev": None},
                fixture_manifest=fixture,
                commit=current,
                cases=["IT-02"],
            )
            self.assertIn("IT-02", reports_cur)
            cur_data = json.loads(reports_cur["IT-02"].read_text(encoding="utf-8"))
            self.assertEqual(cur_data["result"], "PASS")

            # 4. Current-commit panic capture produces a FAIL archive (not PASS).
            panic_log = root / "panic.log"
            panic_log.write_text(_passing_capture_log() + "Guru Meditation Error\n", encoding="utf-8")
            cb.write_capture_metadata(panic_log, board="esp32_s31_korvo1", commit=current)
            reports_panic = cl.generate_device_archives(
                root / "evid-panic",
                {"esp32_s31_korvo1": panic_log, "esp32_p4x_function_ev": None},
                fixture_manifest=fixture,
                commit=current,
                cases=["IT-02"],
            )
            panic_data = json.loads(reports_panic["IT-02"].read_text(encoding="utf-8"))
            self.assertEqual(panic_data["result"], "FAIL")

            # 5. Tampered log vs capture metadata fails closed immediately.
            cur_log.write_text("tampered\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                cl.generate_device_archives(
                    root / "evid-tampered",
                    {"esp32_s31_korvo1": cur_log, "esp32_p4x_function_ev": None},
                    fixture_manifest=fixture,
                    commit=current,
                    cases=["IT-02"],
                )

    def test_exit_code_propagates_fail_and_incomplete(self) -> None:
        self.assertEqual(cl.exit_code_for_verdict("PASS"), 0)
        self.assertEqual(cl.exit_code_for_verdict("FAIL"), 1)
        self.assertEqual(cl.exit_code_for_verdict("FAIL", allow_incomplete=True), 1)
        self.assertEqual(cl.exit_code_for_verdict("INCOMPLETE"), 2)
        self.assertEqual(cl.exit_code_for_verdict("INCOMPLETE", allow_incomplete=True), 0)

    def test_workflows_satisfy_public_lvgl_pillow_idf_and_device_contracts(self) -> None:
        host_wf = (ROOT / ".github/workflows/jsonui-host-golden.yml").read_text(encoding="utf-8")
        closed_wf = (ROOT / ".github/workflows/jsonui-closed-loop.yml").read_text(encoding="utf-8")
        target_wf = (ROOT / ".github/workflows/jsonui-target-build.yml").read_text(encoding="utf-8")
        device_wf = (ROOT / ".github/workflows/jsonui-device-validation.yml").read_text(encoding="utf-8")

        for wf in (host_wf, closed_wf):
            self.assertNotIn("cwespressif/esp-brookesia-toolkit", wf)
            self.assertIn("repository: lvgl/lvgl", wf)
            self.assertIn("85aa60d18b3d5e5588d7b247abf90198f07c8a63", wf)
            self.assertIn("pillow", wf)

        self.assertNotIn("native_lvgl_app", target_wf)
        self.assertNotIn("esp-idf-action@v1", target_wf)
        self.assertIn("espressif/esp-idf-ci-action@v1", target_wf)
        self.assertIn("mkdir -p build/verification", target_wf)

        self.assertIn("--allow-incomplete", closed_wf)
        self.assertIn("CASES_INPUT", closed_wf)
        self.assertIn("report.json", closed_wf)

        self.assertIn("--verify-device-report", device_wf)
        self.assertNotIn("- POC-LAUNCHER", device_wf)

    def test_workflows_prepare_full_commit_range_and_explicit_subject_base(self) -> None:
        host_wf = (ROOT / ".github/workflows/jsonui-host-golden.yml").read_text(encoding="utf-8")
        closed_wf = (ROOT / ".github/workflows/jsonui-closed-loop.yml").read_text(encoding="utf-8")
        for wf in (host_wf, closed_wf):
            self.assertIn("fetch-depth: 0", wf)
            self.assertIn("SUBJECT_BASE", wf)
            self.assertIn("--subject-base", wf)
        gate = (ROOT / "tools/golden/run_all_gates.py").read_text(encoding="utf-8")
        self.assertIn("--subject-base", gate)
        self.assertIn("--require-range", gate)
        checker = (ROOT / "tools/verification/check_commit_subjects.py").read_text(encoding="utf-8")
        self.assertIn("--require-range", checker)
        self.assertIn("HistoryUnavailable", checker)


class CaptureSequenceTests(unittest.TestCase):
    def test_duplicate_or_missing_round_cannot_form_a_complete_sequence(self) -> None:
        duplicated = _passing_capture_log().replace("round 2/10 => PASS", "round 1/10 => PASS")
        verdict = cb.evaluate_capture_log(duplicated)
        self.assertEqual(verdict["result"], "INCOMPLETE")
        self.assertIn("1..10", verdict["reason"])

    def test_terminal_markers_must_follow_rounds_in_order(self) -> None:
        lines = _passing_capture_log().splitlines()
        identity, rounds = lines[0], lines[1:11]
        verdict_line, completed_line = lines[11], lines[12]
        # Completion/verdict placed before the rounds.
        leading = "\n".join([identity, completed_line, verdict_line] + rounds) + "\n"
        self.assertEqual(cb.evaluate_capture_log(leading)["result"], "INCOMPLETE")
        # Overall verdict placed before round 10 (completion still at the end).
        early_verdict = "\n".join(
            [identity] + rounds[:5] + [verdict_line] + rounds[5:] + [completed_line]
        ) + "\n"
        self.assertEqual(cb.evaluate_capture_log(early_verdict)["result"], "INCOMPLETE")
        # The unmodified ordered sequence still passes.
        self.assertEqual(cb.evaluate_capture_log("\n".join(lines) + "\n")["result"], "PASS")

    def test_lines_from_two_boot_fragments_cannot_be_merged(self) -> None:
        boot = lambda commit: _passing_capture_log(commit=commit).splitlines()[0]
        rounds = [f"I ({i * 100}) test: POC-NATIVE-MIXED round {i}/10 => PASS" for i in range(1, 11)]
        tail = [
            "I (1200) test: verdict: lifecycle=PASS action=PASS",
            "I (1300) test: Mixed lifecycle test Completed: PASS",
        ]
        mixed = "\n".join([boot("a" * 40)] + rounds[:5] + [boot("b" * 40)] + rounds[5:] + tail) + "\n"
        verdict = cb.evaluate_capture_log(mixed)
        self.assertEqual(verdict["result"], "INCOMPLETE")
        self.assertEqual(verdict["sequences"], 2)


class CaptureIdentityTests(unittest.TestCase):
    def _fixture(self, root: Path) -> Path:
        path = root / "fixtures.yaml"
        path.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        return path

    def _archives(self, root: Path, log: Path, fixture: Path, current: str) -> dict:
        return cl.generate_device_archives(
            root / "evid",
            {"esp32_s31_korvo1": log, "esp32_p4x_function_ev": None},
            fixture_manifest=fixture, commit=current, cases=["IT-02"],
        )

    def test_old_firmware_log_with_current_sha_is_never_attributed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            current, old = "a" * 40, "b" * 40
            log = root / "oldfw.log"
            log.write_text(_passing_capture_log(commit=old), encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            meta = json.loads((root / "oldfw.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MISMATCH")
            self.assertEqual(self._archives(root, log, fixture, current), {})

    def test_log_without_boot_identity_is_missing_and_stays_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            current = "a" * 40
            log = root / "noid.log"
            log.write_text("\n".join(_passing_capture_log(commit=current).splitlines()[1:]) + "\n",
                           encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            meta = json.loads((root / "noid.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MISSING")
            self.assertEqual(self._archives(root, log, fixture, current), {})

    def test_flashing_receipt_must_match_the_requested_identity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            current = "a" * 40
            log = root / "ok.log"
            log.write_text(_passing_capture_log(commit=current), encoding="utf-8")
            session_sha = cb.sha256_file(log)
            receipt = root / "receipt.json"
            base = {
                "commit": current, "build_id": current,
                "board": "esp32_s31_korvo1", "target": "800x480",
            }
            # A receipt is only valid when bound to this exact capture session.
            receipt.write_text(json.dumps({**base, "log_sha256": session_sha}), encoding="utf-8")
            cb.write_capture_metadata(
                log, board="esp32_s31_korvo1", commit=current, flash_receipt=receipt,
            )
            meta = json.loads((root / "ok.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MATCH")
            self.assertTrue(meta["flash_receipt_sha256"])
            self.assertEqual(meta["flash_receipt_log_sha256"], session_sha)

            # A receipt replayed from another capture has a different log SHA.
            receipt.write_text(json.dumps({**base, "log_sha256": "f" * 64}), encoding="utf-8")
            cb.write_capture_metadata(
                log, board="esp32_s31_korvo1", commit=current, flash_receipt=receipt,
            )
            meta = json.loads((root / "ok.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MISMATCH")
            self.assertTrue(any("capture log" in item for item in meta["identity_mismatches"]))

            # Even a matching receipt cannot replace a missing boot identity.
            noid = root / "noid.log"
            noid.write_text("\n".join(_passing_capture_log(commit=current).splitlines()[1:]) + "\n",
                            encoding="utf-8")
            noid_sha = cb.sha256_file(noid)
            receipt.write_text(json.dumps({**base, "log_sha256": noid_sha}), encoding="utf-8")
            cb.write_capture_metadata(
                noid, board="esp32_s31_korvo1", commit=current, flash_receipt=receipt,
            )
            meta = json.loads((root / "noid.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MISSING")

    def test_reboot_before_first_round_cannot_reuse_previous_identity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            current = "a" * 40
            lines = _passing_capture_log(commit=current).splitlines()
            # A ROM/reset banner after the identity line but before round 1
            # means the board rebooted into an unidentified run; the earlier
            # identity must not be attributed to these rounds.
            log = root / "reboot.log"
            text = "\n".join(
                [lines[0], "ESP-ROM:esp32s3-20210927", "rst:0x1 (POWERON)"] + lines[1:]
            ) + "\n"
            log.write_text(text, encoding="utf-8")
            verdict = cb.evaluate_capture_log(text)
            self.assertEqual(verdict["result"], "INCOMPLETE")
            self.assertIsNone(verdict["observed_firmware_commit"])
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            meta = json.loads((root / "reboot.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["firmware_identity_status"], "MISSING")

    def test_stale_receipt_is_rejected_by_the_archiver(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            log = root / "ok.log"
            log.write_text(_passing_capture_log(commit=current), encoding="utf-8")
            # Hand-craft a sidecar that claims MATCH but whose receipt is bound
            # to a different capture log; the archiver must re-check the link.
            sidecar = root / "stale.meta.json"
            sidecar.write_text(json.dumps({
                "schema": cb.CAPTURE_META_SCHEMA,
                "board": "esp32_s31_korvo1", "target": "800x480",
                "commit": current, "build_id": current,
                "log_sha256": cb.sha256_file(log),
                "session_log_sha256": cb.sha256_file(log),
                "capture_verdict": "PASS",
                "firmware_identity_status": "MATCH",
                "observed_firmware_commit": current,
                "observed_build_id": current,
                "observed_board": "esp32_s31_korvo1",
                "observed_target": "800x480",
                "flash_receipt_sha256": "a" * 64,
                "flash_receipt_log_sha256": "f" * 64,
                "evidence_classes": ["real-board", "probe-injected"],
            }), encoding="utf-8")
            with self.assertRaises(SystemExit):
                cl.generate_device_archives(
                    root / "evid",
                    {"esp32_s31_korvo1": log, "esp32_p4x_function_ev": None},
                    metas={"esp32_s31_korvo1": sidecar},
                    fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )

    def test_swapped_log_between_capture_and_sidecar_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current, old = "a" * 40, "b" * 40
            log = root / "capture.log"
            original = _passing_capture_log(commit=current)
            raw = original.encode("utf-8")
            log.write_text(original, encoding="utf-8")
            # The on-disk log is replaced by a successful capture of another
            # firmware between writing the log and signing the sidecar.
            log.write_text(_passing_capture_log(commit=old), encoding="utf-8")
            # The capture CLI signs the immutable bytes it actually captured.
            cb.write_capture_metadata(
                log, board="esp32_s31_korvo1", commit=current, log_bytes=raw,
            )
            meta = json.loads((root / "capture.log.meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta["log_sha256"], hashlib.sha256(raw).hexdigest())
            self.assertEqual(meta["observed_firmware_commit"], current)
            # The archiver reads the swapped bytes: hash/session mismatch -> reject.
            with self.assertRaises(SystemExit):
                cl.generate_device_archives(
                    root / "evid",
                    {"esp32_s31_korvo1": log, "esp32_p4x_function_ev": None},
                    fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )

    def test_archiver_reverifies_full_identity_from_its_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current, old = "a" * 40, "b" * 40
            log = root / "swapped.log"
            # A successful log carrying ANOTHER firmware identity, but the
            # sidecar (hash included) is bound to these very bytes.
            log.write_text(_passing_capture_log(commit=old), encoding="utf-8")
            log_sha = cb.sha256_file(log)
            sidecar = root / "swapped.meta.json"
            sidecar.write_text(json.dumps({
                "schema": cb.CAPTURE_META_SCHEMA,
                "board": "esp32_s31_korvo1", "target": "800x480",
                "commit": current, "build_id": current,
                "log_sha256": log_sha, "session_log_sha256": log_sha,
                "capture_verdict": "PASS",
                "firmware_identity_status": "MATCH",
                "observed_firmware_commit": current,
                "observed_build_id": current,
                "observed_board": "esp32_s31_korvo1",
                "observed_target": "800x480",
                "evidence_classes": ["real-board", "probe-injected"],
            }), encoding="utf-8")
            # Comparing only the verdict would pass; re-parsing the full
            # identity from the archived snapshot must reject it.
            with self.assertRaises(SystemExit) as ctx:
                cl.generate_device_archives(
                    root / "evid",
                    {"esp32_s31_korvo1": log, "esp32_p4x_function_ev": None},
                    metas={"esp32_s31_korvo1": sidecar},
                    fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )
            self.assertIn("firmware", str(ctx.exception))


class ArchiveBindingTests(unittest.TestCase):
    def test_recapture_failure_does_not_reuse_previous_pass_archive(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            logs = {"esp32_p4x_function_ev": None}

            pass_log = root / "pass.log"
            pass_log.write_text(_passing_capture_log(commit=current), encoding="utf-8")
            cb.write_capture_metadata(pass_log, board="esp32_s31_korvo1", commit=current)
            first = cl.generate_device_archives(
                root / "evid", {**logs, "esp32_s31_korvo1": pass_log},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertIn("IT-02", first)
            self.assertEqual(
                json.loads(first["IT-02"].read_text(encoding="utf-8"))["result"], "PASS",
            )

            fail_log = root / "fail.log"
            fail_log.write_text(
                _passing_capture_log(commit=current) + "Guru Meditation Error\n", encoding="utf-8",
            )
            cb.write_capture_metadata(fail_log, board="esp32_s31_korvo1", commit=current)
            second = cl.generate_device_archives(
                root / "evid", {**logs, "esp32_s31_korvo1": fail_log},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertIn("IT-02", second)
            self.assertEqual(
                json.loads(second["IT-02"].read_text(encoding="utf-8"))["result"], "FAIL",
            )
            self.assertNotEqual(first["IT-02"], second["IT-02"])
            # The earlier write-once archive remains readable.

            # FAIL first, then a fresh PASS recapture: the report must reflect
            # the new log rather than the previous FAIL archive.
            pass_log2 = root / "pass2.log"
            pass_log2.write_text(
                _passing_capture_log(commit=current) + "I (1400) note: recaptured\n",
                encoding="utf-8",
            )
            cb.write_capture_metadata(pass_log2, board="esp32_s31_korvo1", commit=current)
            third = cl.generate_device_archives(
                root / "evid", {**logs, "esp32_s31_korvo1": pass_log2},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertEqual(
                json.loads(third["IT-02"].read_text(encoding="utf-8"))["result"], "PASS",
            )
            self.assertNotEqual(second["IT-02"], third["IT-02"])
            self.assertTrue(first["IT-02"].is_file())

    @staticmethod
    def _sidecar(root: Path, log: Path, commit: str, classes: list[str]) -> Path:
        sidecar = root / ("meta-" + "-".join(sorted(classes)) + ".json")
        sidecar.write_text(json.dumps({
            "schema": cb.CAPTURE_META_SCHEMA,
            "board": "esp32_s31_korvo1", "target": "800x480",
            "commit": commit, "build_id": commit,
            "log_sha256": cb.sha256_file(log),
            "session_log_sha256": cb.sha256_file(log),
            "capture_verdict": "PASS",
            "firmware_identity_status": "MATCH",
            "observed_firmware_commit": commit,
            "observed_build_id": commit,
            "observed_board": "esp32_s31_korvo1",
            "observed_target": "800x480",
            "evidence_classes": classes,
        }), encoding="utf-8")
        return sidecar

    def test_evidence_class_reclassification_creates_its_own_archive(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            log = root / "same.log"
            log.write_text(_passing_capture_log(commit=current), encoding="utf-8")
            live = self._sidecar(root, log, current, ["real-board", "probe-injected"])
            historical = self._sidecar(
                root, log, current, ["real-board", "probe-injected", "historical"],
            )
            logs = {"esp32_p4x_function_ev": None, "esp32_s31_korvo1": log}

            first = cl.generate_device_archives(
                root / "evid", logs, metas={"esp32_s31_korvo1": live},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            second = cl.generate_device_archives(
                root / "evid", logs, metas={"esp32_s31_korvo1": historical},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertNotEqual(first["IT-02"], second["IT-02"])
            self.assertEqual(
                json.loads(first["IT-02"].read_text(encoding="utf-8"))["result"], "PASS",
            )
            # Historical evidence must stay INCOMPLETE, never reuse the PASS.
            self.assertEqual(
                json.loads(second["IT-02"].read_text(encoding="utf-8"))["result"], "INCOMPLETE",
            )

            # Reverse direction: historical first, live evidence second.
            third = cl.generate_device_archives(
                root / "evid2", logs, metas={"esp32_s31_korvo1": historical},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            fourth = cl.generate_device_archives(
                root / "evid2", logs, metas={"esp32_s31_korvo1": live},
                fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertNotEqual(third["IT-02"], fourth["IT-02"])
            self.assertEqual(
                json.loads(third["IT-02"].read_text(encoding="utf-8"))["result"], "INCOMPLETE",
            )
            self.assertEqual(
                json.loads(fourth["IT-02"].read_text(encoding="utf-8"))["result"], "PASS",
            )

    def test_parallel_recapture_cannot_swap_archive_log(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            pass_text = _passing_capture_log(commit=current)
            fail_text = pass_text + "Guru Meditation Error\n"
            log = root / "pass.log"
            log.write_text(pass_text, encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            evid = root / "evid"
            logs = {"esp32_p4x_function_ev": None, "esp32_s31_korvo1": log}

            original = cl.ae.archive_evidence

            def sabotage(*args, **kwargs):
                # Another concurrent capture overwrites the *shared* staged
                # path just before this round's archive is written.
                shared = evid / "staged-logs" / "IT-02-lifecycle-console.log"
                shared.parent.mkdir(parents=True, exist_ok=True)
                shared.write_text(fail_text, encoding="utf-8")
                return original(*args, **kwargs)

            with mock.patch.object(cl.ae, "archive_evidence", side_effect=sabotage):
                reports = cl.generate_device_archives(
                    evid, logs, fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )
            manifest = reports["IT-02"]
            archived_log = manifest.parent / "IT-02-lifecycle-console.log"
            self.assertEqual(archived_log.read_text(encoding="utf-8"), pass_text)
            data = json.loads(manifest.read_text(encoding="utf-8"))
            binding_line = next(
                item for item in data["limitations"] if item.startswith("capture-binding/1 ")
            )
            binding = json.loads(binding_line[len("capture-binding/1 "):])
            self.assertEqual(binding["log_sha256"], cb.sha256_file(log))
            self.assertEqual(data["result"], "PASS")

    def test_same_capture_rounds_use_private_snapshots_and_reuse(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            pass_text = _passing_capture_log(commit=current)
            log = root / "same.log"
            log.write_text(pass_text, encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            evid = root / "evid"
            logs = {"esp32_p4x_function_ev": None, "esp32_s31_korvo1": log}

            # Simulate a second round overwriting the OLD shared snapshot path
            # (runs/<key>/<label>) just before the first archive is written.
            original = cl.ae.archive_evidence

            def sabotage(*args, **kwargs):
                for old_shared in (evid / "staged-logs" / "runs").glob(
                    "*/IT-02-lifecycle-console.log"
                ):
                    old_shared.write_bytes(b"")
                return original(*args, **kwargs)

            with mock.patch.object(cl.ae, "archive_evidence", side_effect=sabotage):
                first = cl.generate_device_archives(
                    evid, logs, fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )
            manifest = first["IT-02"]
            archived = manifest.parent / "IT-02-lifecycle-console.log"
            self.assertEqual(archived.read_text(encoding="utf-8"), pass_text)
            # Snapshots live in per-execution private attempt-* directories.
            private = list((evid / "staged-logs" / "runs").glob("*/attempt-*"))
            self.assertTrue(private)
            self.assertEqual(json.loads(manifest.read_text(encoding="utf-8"))["result"], "PASS")

            # A second round reusing the SAME valid capture must reuse the
            # completed archive after verifying it, not republish anything.
            second = cl.generate_device_archives(
                evid, logs, fixture_manifest=fixture, commit=current, cases=["IT-02"],
            )
            self.assertEqual(first["IT-02"], second["IT-02"])
            self.assertEqual(
                (second["IT-02"].parent / "IT-02-lifecycle-console.log").read_text(encoding="utf-8"),
                pass_text,
            )

    def test_concurrent_publish_falls_back_to_verified_reuse(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            log = root / "same.log"
            log.write_text(_passing_capture_log(commit=current), encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            logs = {"esp32_p4x_function_ev": None, "esp32_s31_korvo1": log}
            original = cl.ae.archive_evidence

            def race(*args, **kwargs):
                # Another round completed the same write-once directory first.
                original(*args, **kwargs)
                raise FileExistsError("simulated concurrent publish")

            with mock.patch.object(cl.ae, "archive_evidence", side_effect=race):
                reports = cl.generate_device_archives(
                    root / "evid-race", logs,
                    fixture_manifest=fixture, commit=current, cases=["IT-02"],
                )
            manifest = reports["IT-02"]
            self.assertEqual(json.loads(manifest.read_text(encoding="utf-8"))["result"], "PASS")
            self.assertEqual(
                (manifest.parent / "IT-02-lifecycle-console.log").read_bytes(),
                log.read_bytes(),
            )

    def test_real_concurrent_publish_both_reuse_the_verified_archive(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = root / "fixtures.yaml"
            fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
            current = "a" * 40
            pass_text = _passing_capture_log(commit=current)
            log = root / "same.log"
            log.write_text(pass_text, encoding="utf-8")
            cb.write_capture_metadata(log, board="esp32_s31_korvo1", commit=current)
            evid = root / "evid"
            logs = {"esp32_p4x_function_ev": None, "esp32_s31_korvo1": log}

            # Let both real archive calls reach the final directory rename
            # together (no mocked archive_evidence): one wins, the other hits
            # OSError(ENOTEMPTY) -> FileExistsError -> verified reuse.
            original = cl.ae.archive_evidence
            barrier = threading.Barrier(2)

            def synced(*args, **kwargs):
                try:
                    barrier.wait(timeout=5)
                except threading.BrokenBarrierError:
                    pass
                return original(*args, **kwargs)

            with mock.patch.object(cl.ae, "archive_evidence", side_effect=synced):
                with ThreadPoolExecutor(max_workers=2) as pool:
                    futures = [
                        pool.submit(
                            cl.generate_device_archives, evid, logs,
                            fixture_manifest=fixture, commit=current, cases=["IT-02"],
                        )
                        for _ in range(2)
                    ]
                    results = [future.result(timeout=30) for future in futures]

            self.assertEqual(results[0]["IT-02"], results[1]["IT-02"])
            manifest = results[0]["IT-02"]
            self.assertEqual(json.loads(manifest.read_text(encoding="utf-8"))["result"], "PASS")
            self.assertEqual(
                (manifest.parent / "IT-02-lifecycle-console.log").read_bytes(),
                pass_text.encode("utf-8"),
            )


class ClosedLoopRuntimeTests(unittest.TestCase):
    def test_subject_gate_runs_independently_of_build_cache(self) -> None:
        command = cl.subject_gate_command("refs/remotes/origin/main")
        self.assertIn("--require-range", command)
        self.assertEqual(command[command.index("--base") + 1], "refs/remotes/origin/main")
        source = (ROOT / "tools/verification/closed_loop.py").read_text(encoding="utf-8")
        # The unconditional gate must run before the cache-dependent prepare.
        self.assertLess(
            source.index("run_subject_gate(args, prereq_results)"),
            source.index("verified_paths = ensure_host_prerequisites("),
        )
        base = cl._build_base_args(cl._parser().parse_args([
            "--subject-base", "deadbeef" * 5,
        ]))
        self.assertEqual(base.subject_base, "deadbeef" * 5)

    def test_run_preserves_incomplete_returncode(self) -> None:
        sink: list = []
        command = [sys.executable, "-c", "import sys; sys.exit(2)"]
        self.assertEqual(cl.run(command, allow_incomplete=True, status_sink=sink), 2)
        self.assertEqual(sink[0]["status"], "INCOMPLETE")
        self.assertTrue(sink[0]["reason"])
        with self.assertRaises(SystemExit):
            cl.run(command, allow_incomplete=False)
        # A real gate FAIL (rc 1) must still abort with a nonzero exit.
        with self.assertRaises(SystemExit):
            cl.run([sys.executable, "-c", "import sys; sys.exit(1)"], allow_incomplete=True)

    def test_prereq_incomplete_reaches_final_verdict(self) -> None:
        self.assertEqual(cl.overall_run_verdict("PASS", [{"status": "INCOMPLETE"}]), "INCOMPLETE")
        self.assertEqual(cl.overall_run_verdict("PASS", [{"status": "FAIL"}]), "FAIL")
        self.assertEqual(cl.exit_code_for_verdict("INCOMPLETE", allow_incomplete=True), 0)
        self.assertEqual(cl.exit_code_for_verdict("FAIL", allow_incomplete=True), 1)

    def test_plan_binds_ir_dump_consumed_by_step_commands(self) -> None:
        parsed = cl._parser().parse_args(["--case", "IT-02", "--case", "IT-03"])
        base = cl._build_base_args(parsed)
        files = cl._plan_ir_dump_files(
            parsed.cases, parsed, base, ROOT / "build/verification/plan",
        )
        self.assertIn(rp.IR_DUMP, files)

    def test_host_manifests_are_only_consumed_when_written_this_round(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            parsed = cl._parser().parse_args([])
            base = cl._build_base_args(parsed)
            base.repo = root
            base.host_build = root / "build/golden/host2"
            base.ir_dump = root / "build/tools/jsonui_codegen_host/jsonui_ir_dump"
            base.wasm_dir = root / "build/wasm/web"
            base.generated_root = root / "build/generated"
            paths = list(rp.expected_host_artifacts("IT-02", base))
            with mock.patch.object(cl, "ROOT", root):
                for relative in paths:
                    artifact = root / relative
                    artifact.parent.mkdir(parents=True, exist_ok=True)
                    artifact.write_bytes(b"binary")
                stale = root / "evid" / "host-artifacts" / "IT-02.json"
                stale.parent.mkdir(parents=True, exist_ok=True)
                stale.write_text("stale", encoding="utf-8")
                self.assertEqual(
                    cl.generate_host_artifact_manifests(
                        base, root / "evid", ["IT-02"], set(paths), dirty=True,
                    ),
                    {},
                )
                written = cl.generate_host_artifact_manifests(
                    base, root / "evid", ["IT-02"], set(paths), dirty=False,
                )
                # Clean run followed by a dirty rerun at the same HEAD: the
                # stale manifest must not be returned for consumption.
                self.assertEqual(
                    cl.generate_host_artifact_manifests(
                        base, root / "evid", ["IT-02"], set(paths), dirty=True,
                    ),
                    {},
                )
            self.assertIn("IT-02", written)
            self.assertTrue(written["IT-02"].is_file())
        source = (ROOT / "tools/verification/closed_loop.py").read_text(encoding="utf-8")
        self.assertIn("host_manifests.get(case)", source)
        self.assertNotIn(
            "case_args.host_artifact_manifest = manifest if manifest.is_file() else None",
            source,
        )

    def test_stamp_binds_ir_dump_consumed_by_the_step_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            artifact = repo / "build/golden/host2/app_model_test"
            artifact.parent.mkdir(parents=True, exist_ok=True)
            artifact.write_bytes(b"binary-v1")
            ir_dump = repo / rp.IR_DUMP
            ir_dump.parent.mkdir(parents=True, exist_ok=True)
            ir_dump.write_bytes(b"ir-v1")
            stamp = repo / "build/golden/host2/.build-provenance.json"
            config = {"cc": "gcc-13", "cxx": "g++-13"}
            files = ["build/golden/host2/app_model_test", rp.IR_DUMP]
            cl._write_stamp(
                stamp, commit="a" * 40, tree="b" * 40, dirty=False,
                config=config, files=files, repo=repo,
            )
            self.assertTrue(cl._stamp_valid(
                stamp, commit="a" * 40, tree="b" * 40, dirty=False,
                config=config, required_files=files, repo=repo,
            ))
            # Replacing the IR dump before a single-case run invalidates reuse.
            ir_dump.write_bytes(b"ir-v2")
            self.assertFalse(cl._stamp_valid(
                stamp, commit="a" * 40, tree="b" * 40, dirty=False,
                config=config, required_files=files, repo=repo,
            ))

    @staticmethod
    def _full_reports(idf_status: str = "PASS", wasm_status: str = "PASS") -> list[dict]:
        reports = []
        for case in rp.CASE_IDS:
            steps = []
            if case == "POC-UI-EXPORT":
                steps.append({"step": "idf-build", "status": idf_status})
            if case == "IT-01":
                steps.append({"step": "idf-build", "status": idf_status})
                steps.append({"step": "template-idf-build", "status": idf_status})
            if case == "IT-07":
                steps.append({"step": "template-idf-build", "status": idf_status})
            if case in ("POC-UI-EXPORT", "IT-01"):
                steps.append({"step": "wasm-provenance", "status": wasm_status})
            reports.append({"case_id": case, "result": "PASS", "steps": steps})
        return reports

    @staticmethod
    def _metadata(reports, case_ids, device_archive_cases, expected_archive_cases,
                  current_device_evidence_cases=None):
        return cl.build_run_metadata(
            commit="a" * 40, tree="b" * 40, dirty=False,
            case_ids=case_ids, reports=reports,
            requested={
                "skip_wasm_build": False, "skip_idf": False,
                "skip_device_archives": False, "allow_incomplete": True,
                "subject_base": "master",
            },
            device_archive_cases=device_archive_cases,
            expected_archive_cases=expected_archive_cases,
            current_device_evidence_cases=current_device_evidence_cases or [],
            verdict="PASS",
        )

    def test_run_metadata_records_actual_execution_scope(self) -> None:
        partial = self._metadata(
            [{"case_id": "IT-08", "result": "INCOMPLETE", "steps": []}],
            ["IT-08"], [], ["IT-08"],
        )
        self.assertEqual(partial["profile"], "reduced")
        self.assertEqual(partial["scope"], "partial-1-of-14")
        self.assertFalse(partial["fresh_wasm_build"])
        self.assertFalse(partial["idf_legs"])
        self.assertFalse(partial["device_archives"])
        self.assertIn("missing current device archive for IT-08",
                      partial["missing_declared_evidence"])
        self.assertEqual(partial["cases_executed"], ["IT-08"])

        full = self._metadata(
            self._full_reports(), list(rp.CASE_IDS),
            ["IT-02", "IT-04", "IT-08"], ["IT-02", "IT-04", "IT-08"],
            current_device_evidence_cases=["IT-02", "IT-04", "IT-08"],
        )
        self.assertEqual(full["profile"], "authoritative")
        self.assertEqual(full["scope"], "full-matrix")
        self.assertTrue(full["fresh_wasm_build"])
        self.assertTrue(full["idf_legs"])
        self.assertTrue(full["device_archives"])

    def test_metadata_rejects_failed_idf_export_and_partial_board_archives(self) -> None:
        # An IDF leg that never really started is not an executed leg.
        failed_export = self._metadata(
            self._full_reports(idf_status="INCOMPLETE"), list(rp.CASE_IDS),
            ["IT-02", "IT-04", "IT-08"], ["IT-02", "IT-04", "IT-08"],
            current_device_evidence_cases=["IT-02", "IT-04", "IT-08"],
        )
        self.assertEqual(failed_export["profile"], "reduced")
        self.assertFalse(failed_export["idf_legs"])
        self.assertTrue(any("IDF leg" in item for item in failed_export["missing_declared_evidence"]))

        # A single board archive in a full matrix is not complete evidence.
        one_board = self._metadata(
            self._full_reports(), list(rp.CASE_IDS),
            ["IT-04"], ["IT-02", "IT-04", "IT-08"],
        )
        self.assertEqual(one_board["profile"], "reduced")
        self.assertFalse(one_board["device_archives"])
        self.assertIn("missing current device archive for IT-02",
                      one_board["missing_declared_evidence"])
        self.assertIn("missing current device archive for IT-08",
                      one_board["missing_declared_evidence"])

    def test_metadata_rejects_a_full_matrix_of_only_historical_archives(self) -> None:
        # All three device archives were received (and are readable), but every
        # device-evidence step validated as INCOMPLETE (historical class).
        # Receiving an archive is not obtaining current real-board evidence.
        meta = self._metadata(
            self._full_reports(), list(rp.CASE_IDS),
            ["IT-02", "IT-04", "IT-08"], ["IT-02", "IT-04", "IT-08"],
            current_device_evidence_cases=[],
        )
        self.assertEqual(meta["profile"], "reduced")
        self.assertFalse(meta["device_archives"])
        self.assertEqual(meta["device_archive_cases"], ["IT-02", "IT-04", "IT-08"])
        self.assertEqual(meta["current_device_evidence_cases"], [])
        for case in ("IT-02", "IT-04", "IT-08"):
            self.assertTrue(any(
                f"current device evidence for {case} not verified" in item
                for item in meta["missing_declared_evidence"]
            ))


if __name__ == "__main__":
    unittest.main()
