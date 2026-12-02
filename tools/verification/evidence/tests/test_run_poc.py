"""Contract tests for the six-PoC/eight-IT orchestration boundary."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.verification.archive_evidence import archive_evidence
from tools.verification.run_poc import (
    CASE_IDS,
    IT_IDS,
    ROOT,
    _d_side_acceptance_step,
    _execute_step,
    _missing_inputs,
    _perf_steps,
    acceptance_checklist,
    aggregate_reports,
    build_steps,
    current_commit,
    defect_ledger_status,
    evaluate_device_report,
    expected_host_artifacts,
    host_artifact_manifest_status,
    main as run_poc_main,
    overall_status,
    perf_input_scope,
    render_acceptance_matrix,
    reported_missing_data,
    run_case,
    step_status,
    wasm_provenance_status,
)


def args(*, repo: Path | None = None, board: str = "host") -> argparse.Namespace:
    root = repo or Path.cwd()
    return argparse.Namespace(
        repo=root,
        host_build=Path.cwd() / "build/golden/host2",
        generated_root=Path.cwd() / "build/generated",
        wasm_dir=Path.cwd() / "build/wasm/web",
        ir_dump=Path.cwd() / "build/tools/jsonui_codegen_host/jsonui_ir_dump",
        perf_input=None,
        device_report=None,
        idf_path=None,
        launcher_doc=None,
        launcher_config=None,
        board=board,
        target="host-golden",
        cc="gcc-13",
        cxx="g++-13",
        boost_root=Path("/opt/boost-1.87"),
        lvgl_dir=Path("/tmp/lvgl"),
        lv_conf=Path.cwd() / "tools/golden/host/lv_conf.h",
        system_boost=False,
        skip_host_build=False,
        build_id="b" * 40,
        timeout=30,
        fixture_manifest=None,
        defect_ledger=None,
        host_artifact_manifest=None,
    )


class RunPocTests(unittest.TestCase):
    def test_case_registry_contains_exact_mvp_matrix(self) -> None:
        self.assertEqual(
            CASE_IDS,
            (
                "POC-BASE", "POC-LAUNCHER", "POC-UI-EXPORT", "POC-NATIVE-MIXED",
                "POC-DATA-TARGET", "POC-PERF-NM", "IT-01", "IT-02", "IT-03",
                "IT-04", "IT-05", "IT-06", "IT-07", "IT-08",
            ),
        )

    def test_command_plan_normalizes_path_arguments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("POC-BASE", args(), Path(tmp))
        for step in steps:
            for item in step["command"]:
                self.assertIsInstance(item, str)

    def test_result_precedence_is_fail_then_incomplete_then_pass(self) -> None:
        self.assertEqual(overall_status(["PASS", "INCOMPLETE", "FAIL"]), "FAIL")
        self.assertEqual(overall_status(["PASS", "INCOMPLETE"]), "INCOMPLETE")
        self.assertEqual(overall_status(["PASS"]), "PASS")
        self.assertEqual(overall_status([]), "INCOMPLETE")

    def test_returncode_two_is_incomplete_not_pass(self) -> None:
        self.assertEqual(step_status(0), "PASS")
        self.assertEqual(step_status(2), "INCOMPLETE")
        self.assertEqual(step_status(1), "FAIL")
        self.assertEqual(step_status(127), "FAIL")

    def test_clean_exit_with_no_data_marker_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            step = {
                "step": "probe", "status": "READY", "reason": "", "env": {},
                "command": ["python3", "-c", "print('NO_DATA: heap monitor unavailable')"],
            }
            result = _execute_step(step, Path.cwd(), Path(tmp), 30)
        self.assertEqual(result["status"], "INCOMPLETE")
        self.assertIn("NO_DATA", result["reason"])

    def test_clean_exit_with_skip_marker_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            step = {
                "step": "probe", "status": "READY", "reason": "", "env": {},
                "command": ["python3", "-c", "print('[SKIP] sample not built')"],
            }
            result = _execute_step(step, Path.cwd(), Path(tmp), 30)
        self.assertEqual(result["status"], "INCOMPLETE")

    def test_unittest_negative_case_markers_do_not_downgrade(self) -> None:
        command = ["python3", "-m", "unittest", "discover", "-s", "tests"]
        self.assertFalse(reported_missing_data(
            command, "[INCOMPLETE] expected negative fixture\nOK\n",
        ))
        self.assertTrue(reported_missing_data(command, "OK (skipped=2)"))

    def test_non_unittest_no_data_marker_is_detected(self) -> None:
        self.assertTrue(reported_missing_data(["python3", "gate.py"], "[NO_DATA] flow\n"))
        self.assertFalse(reported_missing_data(["python3", "gate.py"], "all samples PASS\n"))

    def test_missing_fixture_manifest_reports_incomplete_without_crashing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ns = args(repo=Path.cwd())
            ns.fixture_manifest = Path(tmp) / "missing.yaml"
            report = run_case("POC-LAUNCHER", ns, Path(tmp) / "out")
        self.assertEqual(report["result"], "INCOMPLETE")
        self.assertEqual(report["fixture_manifest_sha256"], "")

    def test_missing_defect_ledger_is_not_a_no_open_defects_verdict(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ns = args(repo=Path.cwd())
            ns.fixture_manifest = root / "missing.yaml"
            ns.defect_ledger = root / "missing-defects.json"
            report = run_case("POC-LAUNCHER", ns, root / "out")
        self.assertEqual(report["defect_ledger_verdict"], "INCOMPLETE")
        self.assertIsNone(report["open_defects"])
        checklist = {item["id"]: item for item in acceptance_checklist([report])}
        self.assertFalse(checklist["no-open-p0-p1"]["ok"])

    def test_valid_defect_ledger_verdict_is_recorded_as_empty_defect_list(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ledger = root / "defects.json"
            ledger.write_text(json.dumps({
                "schema": "jsonui-defect-ledger/1",
                "commit": current_commit(ROOT),
                "open_p0_p1": [],
            }), encoding="utf-8")
            ns = args(repo=ROOT)
            ns.fixture_manifest = root / "missing.yaml"
            ns.defect_ledger = ledger
            report = run_case("POC-LAUNCHER", ns, root / "out")
        self.assertEqual(report["defect_ledger_verdict"], "PASS")
        self.assertEqual(report["open_defects"], [])

    def test_it01_plans_three_way_check_and_never_flashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-01", args(), Path(tmp))
        names = {step["step"] for step in steps}
        self.assertIn("host-three-way", names)
        self.assertIn("wasm-provenance", names)
        self.assertIn("device-evidence", names)
        self.assertFalse(any("flash" in " ".join(step.get("command", [])).lower() for step in steps))

    def test_pinned_prebuilt_wasm_cannot_prove_this_run(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            js_file = root / "jsonui_wasm.js"
            wasm_file = root / "jsonui_wasm.wasm"
            js_file.write_bytes(b"console.log('wasm');\n")
            wasm_file.write_bytes(b"\x00asm\x01\x00\x00\x00")
            js_sha = hashlib.sha256(js_file.read_bytes()).hexdigest()
            wasm_sha = hashlib.sha256(wasm_file.read_bytes()).hexdigest()
            commit = "a" * 40
            tree = "b" * 40
            provenance = root / "build-provenance.json"
            self.assertEqual(wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)[0], "INCOMPLETE")
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "prebuilt", "status": "INCOMPLETE",
            }), encoding="utf-8")
            status, reason = wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)
            self.assertEqual(status, "INCOMPLETE")
            self.assertIn("prebuilt", reason)
            # Missing commit and artifact hashes stay INCOMPLETE even for fresh-build.
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "fresh-build", "status": "built",
            }), encoding="utf-8")
            self.assertEqual(wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)[0], "INCOMPLETE")
            # Stale commit from another checkout fails.
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "fresh-build", "status": "built",
                "commit": "c" * 40, "tree": tree,
                "artifact_hashes": {"jsonui_wasm.js": js_sha, "jsonui_wasm.wasm": wasm_sha},
            }), encoding="utf-8")
            status, reason = wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)
            self.assertEqual(status, "FAIL")
            self.assertIn("commit", reason)
            # Valid fresh build with matching commit, tree and JS/WASM hashes passes.
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "fresh-build", "status": "built",
                "commit": commit, "tree": tree,
                "worktree_dirty": False, "source_fingerprint": "f" * 64,
                "artifact_hashes": {"jsonui_wasm.js": js_sha, "jsonui_wasm.wasm": wasm_sha},
            }), encoding="utf-8")
            self.assertEqual(wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)[0], "PASS")
            # A fresh-build signature without the clean-tree binding cannot PASS.
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "fresh-build", "status": "built",
                "commit": commit, "tree": tree,
                "artifact_hashes": {"jsonui_wasm.js": js_sha, "jsonui_wasm.wasm": wasm_sha},
            }), encoding="utf-8")
            self.assertEqual(wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)[0], "INCOMPLETE")
            # Restore the valid provenance for the tampering check below.
            provenance.write_text(json.dumps({
                "schema": "wasm-build-provenance/1", "source": "fresh-build", "status": "built",
                "commit": commit, "tree": tree,
                "worktree_dirty": False, "source_fingerprint": "f" * 64,
                "artifact_hashes": {"jsonui_wasm.js": js_sha, "jsonui_wasm.wasm": wasm_sha},
            }), encoding="utf-8")
            # Tampering staged JS or WASM fails closed.
            js_file.write_bytes(b"tampered\n")
            status, reason = wasm_provenance_status(root, expected_commit=commit, expected_tree=tree)
            self.assertEqual(status, "FAIL")
            self.assertIn("jsonui_wasm.js", reason)

    def test_stock_wasm_gate_does_not_substitute_for_ui_studio_fixture_parity(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-01", args(), Path(tmp))
        fixture_parity = next(step for step in steps if step["step"] == "ui-studio-fixture-three-way")
        self.assertEqual(fixture_parity["status"], "INCOMPLETE")
        self.assertIn("climate", fixture_parity["reason"])

    def test_it07_is_incomplete_until_t4_fixture_exists(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            steps = build_steps("IT-07", args(repo=repo), repo / "out")
        device = next(step for step in steps if step["step"] == "template-component-evidence")
        self.assertEqual(device["status"], "INCOMPLETE")
        self.assertIn("T4", device["reason"])

    def test_it07_runs_t4_library_validation_when_integrated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-07", args(repo=ROOT), Path(tmp))
        device = next(step for step in steps if step["step"] == "template-component-evidence")
        self.assertEqual(device["status"], "READY")
        command = " ".join(device["command"])
        self.assertIn("tools/jsonui_library/validate.py", command)
        self.assertIn("--env", command)

    def test_it01_it05_it07_call_the_t4_tree_pixel_golden(self) -> None:
        for case in ("IT-01", "IT-05", "IT-07"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            golden = next(step for step in steps if step["step"] == "template-golden")
            self.assertEqual(golden["status"], "READY")
            command = " ".join(golden["command"])
            self.assertIn("tools/jsonui_library/check_golden.py", command)
            self.assertIn("--build-dir", command)
            self.assertIn("--ir-dump", command)

    def test_template_golden_keeps_the_stored_baseline_geometry(self) -> None:
        """A board/target geometry can never match the stored 800x480 golden."""
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-07", args(repo=ROOT, board="esp32_p4x_function_ev"), Path(tmp))
        golden = next(step for step in steps if step["step"] == "template-golden")
        self.assertNotIn("--env", golden["command"])

    def test_missing_t4_golden_entry_is_incomplete_not_skipped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            steps = build_steps("IT-07", args(repo=repo), repo / "out")
        golden = next(step for step in steps if step["step"] == "template-golden")
        self.assertEqual(golden["status"], "INCOMPLETE")
        self.assertIn("not integrated", golden["reason"])

    def test_launcher_cases_run_t1_no_aot_and_super_startup_tests(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            for case in ("POC-LAUNCHER", "IT-02", "POC-NATIVE-MIXED", "IT-04"):
                with self.subTest(case=case):
                    names = {step["step"] for step in build_steps(case, args(repo=ROOT), Path(tmp))}
                    self.assertIn("app-model-no-aot", names)
                    self.assertIn("super-startup-runtime", names)

    def test_t1_host_binaries_are_in_expected_artifacts(self) -> None:
        namespace = args(repo=ROOT)
        for case in ("POC-BASE", "POC-LAUNCHER", "IT-02", "POC-NATIVE-MIXED", "IT-04"):
            with self.subTest(case=case):
                paths = expected_host_artifacts(case, namespace)
                self.assertTrue(any(item.endswith("app_model_no_aot_test") for item in paths))
                self.assertTrue(any(item.endswith("super_startup_runtime_test") for item in paths))

    def test_status_only_step_is_not_executed(self) -> None:
        step = {
            "step": "host-artifact-provenance", "command": [], "status": "PASS",
            "reason": "", "env": {},
        }
        with tempfile.TemporaryDirectory() as tmp:
            result = _execute_step(step, ROOT, Path(tmp), 30)
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["command"], [])

    def test_it03_aot_launcher_fixture_is_wired(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-03", args(repo=ROOT), Path(tmp))
        launcher = next(step for step in steps if step["step"] == "aot-launcher-fixture")
        self.assertEqual(launcher["status"], "READY")
        self.assertIn("check_scene_fixtures.py", " ".join(launcher["command"]))
        self.assertIn("aot-launcher", launcher["command"])

    def test_launcher_cases_run_the_no_aot_contract_and_mock_ab(self) -> None:
        for case in ("POC-LAUNCHER", "IT-02"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            names = {step["step"] for step in steps}
            self.assertIn("app_model_no_aot_test", names)
            self.assertIn("launcher-mock-ab-fixture", names)

    def test_native_mixed_cases_run_the_mixed_page_fixture(self) -> None:
        for case in ("POC-NATIVE-MIXED", "IT-04"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            names = {step["step"] for step in steps}
            self.assertIn("native-mixed-fixture", names)

    def test_it01_and_it07_plan_the_template_idf_build(self) -> None:
        for case in ("IT-01", "IT-07"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            idf = next(step for step in steps if step["step"] == "template-idf-build")
            self.assertEqual(idf["status"], "INCOMPLETE")
            with tempfile.TemporaryDirectory() as idf_root, tempfile.TemporaryDirectory() as tmp:
                namespace = args(repo=ROOT)
                namespace.idf_path = Path(idf_root)
                steps = build_steps(case, namespace, Path(tmp))
            idf = next(step for step in steps if step["step"] == "template-idf-build")
            self.assertEqual(idf["status"], "READY")
            self.assertIn("check_idf_build.py", " ".join(idf["command"]))
            self.assertNotIn("flash", " ".join(idf["command"]).lower())

    def test_every_case_has_a_planned_automation_chain(self) -> None:
        for case in CASE_IDS:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            names = [step["step"] for step in steps]
            self.assertIn("fixture-ledger", names)
            self.assertTrue(
                any(step["status"] == "READY" for step in steps),
                f"{case} has no executable automation step",
            )
            if case in IT_IDS:
                self.assertIn("device-evidence", names)

    def test_no_case_plans_a_flash_reset_or_erase(self) -> None:
        for case in CASE_IDS:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                steps = build_steps(case, args(repo=ROOT), Path(tmp))
            for step in steps:
                command = " ".join(step.get("command", [])).lower()
                for forbidden in ("flash", "erase", "esptool"):
                    self.assertNotIn(forbidden, command, f"{case}/{step['step']} plans {forbidden}")

    def test_it01_idf_leg_uses_the_exported_build_script_without_flashing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            steps = build_steps("IT-01", args(), Path(tmp))
        idf = next(step for step in steps if step["step"] == "idf-build")
        self.assertEqual(idf["status"], "INCOMPLETE")
        with tempfile.TemporaryDirectory() as idf_root, tempfile.TemporaryDirectory() as tmp:
            namespace = args()
            namespace.idf_path = Path(idf_root)
            steps = build_steps("IT-01", namespace, Path(tmp))
        idf = next(step for step in steps if step["step"] == "idf-build")
        self.assertEqual(idf["status"], "READY")
        rendered = " ".join(idf["command"])
        self.assertIn("export.sh", rendered)
        self.assertIn("build.sh", rendered)
        self.assertNotIn("flash", rendered)

    def _create_device_archive(
        self,
        root: Path,
        *,
        case_id: str = "IT-02",
        commit: str = "a" * 40,
        board: str = "esp32_s31_korvo1",
        target: str = "800x480",
        build_id: str = "firmware-7",
        result: str = "PASS",
        evidence_classes: list[str] | None = None,
        log_name: str = "serial.log",
        perf_report: Path | None = None,
    ) -> tuple[Path, Path, str]:
        logs = root / "input" / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        log_file = logs / log_name
        log_file.write_text("current serial evidence\n", encoding="utf-8")
        fixture = root / "fixtures.yaml"
        fixture.write_text('{"schema":"jsonui-fixtures/1","fixtures":[]}\n', encoding="utf-8")
        fixture_sha = hashlib.sha256(fixture.read_bytes()).hexdigest()
        archive_evidence(
            case_id=case_id,
            commit=commit,
            board=board,
            target=target,
            build_id=build_id,
            result=result,
            inputs=[logs],
            out_root=root / "archive",
            fixture_manifest=fixture,
            perf_report=perf_report,
            evidence_classes=evidence_classes if evidence_classes is not None else ["real-board", "probe-injected"],
        )
        manifest = root / "archive" / case_id / commit / board / target / "manifest.yaml"
        return manifest, manifest.parent / "logs" / log_name, fixture_sha

    def test_device_report_must_match_case_commit_board_target_and_build(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest, _archived_log, fixture_sha = self._create_device_archive(Path(tmp))
            matched = evaluate_device_report(
                manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(matched["status"], "PASS", matched["reason"])
            mismatched = evaluate_device_report(
                manifest, case_id="IT-02", commit="c" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(mismatched["status"], "FAIL")
            drifted = evaluate_device_report(
                manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256="f" * 64,
            )
            self.assertEqual(drifted["status"], "FAIL")
            self.assertIn("fixture hash", drifted["reason"])

    def test_device_evidence_hash_is_verified_against_the_archived_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest, archived_log, fixture_sha = self._create_device_archive(
                Path(tmp), evidence_classes=["real-board"],
            )
            archived_log.write_text("tampered\n", encoding="utf-8")
            checked = evaluate_device_report(
                manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("checksum mismatch", checked["reason"])

    def test_device_report_checks_sha256sums_skip_it06_perf_and_it08_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Missing SHA256SUMS is rejected as FAIL (not bypassed).
            manifest, _log, fixture_sha = self._create_device_archive(root / "no-sums")
            (manifest.parent / "SHA256SUMS").unlink()
            checked = evaluate_device_report(
                manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("SHA256SUMS", checked["reason"])

            # Core SKIP archive remains INCOMPLETE (not misclassified as FAIL).
            skip_manifest, _skip_log, skip_fixture_sha = self._create_device_archive(
                root / "skip", result="SKIP",
            )
            skip_checked = evaluate_device_report(
                skip_manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=skip_fixture_sha,
            )
            self.assertEqual(skip_checked["status"], "INCOMPLETE", skip_checked["reason"])

            # IT-06 without performance report remains INCOMPLETE.
            it06_manifest, _it06_log, it06_fixture_sha = self._create_device_archive(
                root / "it06", case_id="IT-06",
            )
            it06_checked = evaluate_device_report(
                it06_manifest, case_id="IT-06", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=it06_fixture_sha,
            )
            self.assertEqual(it06_checked["status"], "INCOMPLETE", it06_checked["reason"])

            # IT-08 without lifecycle/stability evidence remains INCOMPLETE.
            it08_manifest, _it08_log, it08_fixture_sha = self._create_device_archive(
                root / "it08", case_id="IT-08", log_name="boot.log",
            )
            it08_checked = evaluate_device_report(
                it08_manifest, case_id="IT-08", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=it08_fixture_sha,
            )
            self.assertEqual(it08_checked["status"], "INCOMPLETE", it08_checked["reason"])
            self.assertIn("lifecycle", it08_checked["reason"])

    def test_device_report_rejects_historical_or_build_only_evidence(self) -> None:
        for index, (classes, expected) in enumerate((
            (["real-board", "historical"], "INCOMPLETE"),
            (["device-build"], "INCOMPLETE"),
            (["compile"], "INCOMPLETE"),
            (["real-board"], "PASS"),
        )):
            with self.subTest(classes=classes), tempfile.TemporaryDirectory() as tmp:
                manifest, _log, fixture_sha = self._create_device_archive(
                    Path(tmp), evidence_classes=classes,
                )
                checked = evaluate_device_report(
                    manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                    target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
                )
                self.assertEqual(checked["status"], expected, checked["reason"])

        # Contradicting touch_mode after recomputing SHA256SUMS still FAILS.
        with tempfile.TemporaryDirectory() as tmp:
            manifest, _log, fixture_sha = self._create_device_archive(
                Path(tmp), evidence_classes=["real-board"],
            )
            data = json.loads(manifest.read_text(encoding="utf-8"))
            data["touch_mode"] = "real-finger"
            manifest.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            sums_path = manifest.parent / "SHA256SUMS"
            lines = []
            for line in sums_path.read_text(encoding="utf-8").splitlines():
                if line:
                    _old, rel = line.split("  ", 1)
                    lines.append(f"{hashlib.sha256((manifest.parent / rel).read_bytes()).hexdigest()}  {rel}")
            sums_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            checked = evaluate_device_report(
                manifest, case_id="IT-02", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("touch_mode", checked["reason"])

    def test_performance_input_from_another_commit_cannot_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "perf.json"
            path.write_text(json.dumps({
                "schema": "jsonui-perf-acceptance-input/1", "commit": "a" * 40,
                "board": "esp32_s31_korvo1", "target": "800x480",
                "build_id": "firmware-7", "load": "fixed", "samples": [],
            }), encoding="utf-8")
            checked = perf_input_scope(
                path, commit="b" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7",
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("commit", checked["reason"])

    def test_missing_performance_input_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            checked = perf_input_scope(
                Path(tmp) / "missing.json", commit="a" * 40,
                board="esp32_s31_korvo1", target="800x480", build_id="firmware-7",
            )
            self.assertEqual(checked["status"], "INCOMPLETE")

    def test_incomplete_command_keeps_the_reason_from_its_log(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            step = {
                "step": "probe", "status": "READY", "reason": "", "env": {},
                "command": [
                    "python3", "-c",
                    "import sys; print('NO_DATA: heap monitor unavailable'); sys.exit(2)",
                ],
            }
            result = _execute_step(step, Path.cwd(), out, 30)
            self.assertEqual(result["status"], "INCOMPLETE")
            self.assertIn("NO_DATA", result["reason"])
            self.assertIn("probe.log", result["log"])

    def test_summary_cannot_be_release_candidate_with_incomplete_case(self) -> None:
        summary = aggregate_reports([
            {"case_id": "IT-02", "result": "PASS"},
            {"case_id": "IT-07", "result": "INCOMPLETE"},
        ])
        self.assertEqual(summary["result"], "INCOMPLETE")
        self.assertFalse(summary["release_candidate"])
        self.assertEqual(summary["counts"], {"pass": 1, "fail": 0, "skip": 0, "na": 0, "incomplete": 1})

    def _full_matrix(self, *, commit: str = "a" * 40, it_board: str = "esp32_p4x_function_ev",
                     fixture: str = "c" * 64, second_it_board: str | None = None,
                     open_defects: list[dict] | None = None) -> list[dict]:
        s31_cases = {"IT-05", "IT-06", "IT-07", "IT-08"}
        reports = []
        for case in CASE_IDS:
            board = it_board if case in IT_IDS else "host"
            if second_it_board and case in s31_cases:
                board = second_it_board
            reports.append({
                "case_id": case,
                "result": "PASS",
                "commit": commit,
                "board": board,
                "fixture_manifest_sha256": fixture,
                "counts": {"pass": 1, "fail": 0, "skip": 0, "na": 0, "incomplete": 0},
                "steps": [
                    {"step": "fixture-ledger", "status": "PASS", "reason": ""},
                    {"step": "defect-ledger", "status": "PASS", "reason": ""},
                    {"step": "host-artifact-provenance", "status": "PASS", "reason": ""},
                ],
                "open_defects": open_defects or [],
            })
        return reports

    def test_full_pass_matrix_on_device_is_a_release_candidate(self) -> None:
        summary = aggregate_reports(self._full_matrix(second_it_board="esp32_s31_korvo1"))
        self.assertEqual(summary["result"], "PASS")
        self.assertTrue(summary["release_candidate"])
        self.assertEqual(summary["limitations"], [])
        self.assertTrue(all(item["ok"] for item in summary["checklist"]))

    def test_single_board_matrix_is_incomplete_not_a_release_candidate(self) -> None:
        summary = aggregate_reports(self._full_matrix())
        self.assertEqual(summary["result"], "INCOMPLETE")
        self.assertFalse(summary["release_candidate"])
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertFalse(checklist["device-boards"]["ok"])
        self.assertTrue(any("esp32_s31_korvo1" in item for item in summary["limitations"]))

    def test_unknown_it_board_is_not_a_release_candidate(self) -> None:
        summary = aggregate_reports(self._full_matrix(
            it_board="esp32_unknown", second_it_board="also_unknown",
        ))
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertFalse(checklist["device-boards"]["ok"])
        self.assertFalse(summary["release_candidate"])

    def test_defect_ledger_status_is_fail_closed(self) -> None:
        commit = current_commit(ROOT)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(defect_ledger_status(root / "missing.json", commit)["status"], "INCOMPLETE")
            path = root / "defects.json"
            path.write_text(json.dumps({
                "schema": "jsonui-defect-ledger/1", "commit": commit, "open_p0_p1": [],
            }), encoding="utf-8")
            self.assertEqual(defect_ledger_status(path, commit)["status"], "PASS")
            self.assertEqual(defect_ledger_status(path, "b" * 40)["status"], "FAIL")
            path.write_text(json.dumps({
                "schema": "jsonui-defect-ledger/1", "commit": commit,
                "open_p0_p1": [{"id": "P0-1", "status": "open"}],
            }), encoding="utf-8")
            checked = defect_ledger_status(path, commit)
            self.assertEqual(checked["status"], "FAIL")
            self.assertEqual(checked["open_p0_p1"], [{"id": "P0-1", "status": "open"}])
            path.write_text("not json", encoding="utf-8")
            self.assertEqual(defect_ledger_status(path, commit)["status"], "FAIL")
            link = root / "linked.json"
            link.symlink_to(path)
            self.assertEqual(defect_ledger_status(link, commit)["status"], "FAIL")

    def test_defect_ledger_step_is_planned_and_bound_to_the_run(self) -> None:
        commit = current_commit(ROOT)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            namespace = args(repo=ROOT)
            namespace.defect_ledger = root / "missing.json"
            steps = build_steps("IT-02", namespace, root / "out")
            ledger = next(step for step in steps if step["step"] == "defect-ledger")
            self.assertEqual(ledger["status"], "INCOMPLETE")
            path = root / "defects.json"
            path.write_text(json.dumps({
                "schema": "jsonui-defect-ledger/1", "commit": commit, "open_p0_p1": [],
            }), encoding="utf-8")
            namespace.defect_ledger = path
            steps = build_steps("IT-02", namespace, root / "out")
            ledger = next(step for step in steps if step["step"] == "defect-ledger")
            self.assertEqual(ledger["status"], "PASS")

    def test_open_p0_p1_defect_fails_the_matrix(self) -> None:
        reports = self._full_matrix(
            second_it_board="esp32_s31_korvo1",
            open_defects=[{"id": "P0-1", "status": "open"}],
        )
        summary = aggregate_reports(reports)
        self.assertEqual(summary["result"], "FAIL")
        self.assertFalse(summary["release_candidate"])
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertFalse(checklist["no-open-p0-p1"]["ok"])

    def test_matrix_without_defect_verdict_cannot_release(self) -> None:
        reports = [
            {key: value for key, value in item.items() if key != "open_defects"}
            for item in self._full_matrix(second_it_board="esp32_s31_korvo1")
        ]
        summary = aggregate_reports(reports)
        self.assertEqual(summary["result"], "INCOMPLETE")
        self.assertFalse(summary["release_candidate"])
        self.assertTrue(any("defect" in item for item in summary["limitations"]))
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertFalse(checklist["no-open-p0-p1"]["ok"])

    def test_host_artifact_manifest_hash_mismatch_is_fail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            namespace = args(repo=root)
            namespace.host_build = root / "build/golden/host2"
            namespace.ir_dump = root / "build/tools/jsonui_codegen_host/jsonui_ir_dump"
            namespace.wasm_dir = root / "build/wasm/web"
            namespace.generated_root = root / "build/generated"
            artifacts = []
            for relative in expected_host_artifacts("IT-02", namespace):
                artifact = root / relative
                artifact.parent.mkdir(parents=True, exist_ok=True)
                artifact.write_bytes(b"actual")
                artifacts.append({"path": relative, "sha256": "c" * 64})
            manifest = root / "artifacts.json"
            manifest.write_text(json.dumps({
                "schema": "jsonui-host-artifacts/1", "commit": "a" * 40, "tree": "b" * 40,
                "artifacts": artifacts,
            }), encoding="utf-8")
            checked = host_artifact_manifest_status(
                manifest, commit="a" * 40, tree="b" * 40, repo=root, case_id="IT-02",
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("hash mismatch", checked["reason"])

    def test_host_artifact_manifest_is_required_path_safe_and_verifiable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(host_artifact_manifest_status(
                root / "missing.json", commit="a" * 40, tree="b" * 40,
                repo=root, case_id="IT-02",
            )["status"], "INCOMPLETE")
            manifest = root / "artifacts.json"
            manifest.write_text(json.dumps({
                "schema": "jsonui-host-artifacts/1", "commit": "a" * 40, "tree": "b" * 40,
                "artifacts": [{"path": "../escape", "sha256": "c" * 64}],
            }), encoding="utf-8")
            checked = host_artifact_manifest_status(
                manifest, commit="a" * 40, tree="b" * 40, repo=root,
                case_id="IT-02", expected_paths={"../escape"},
            )
            self.assertEqual(checked["status"], "FAIL")
            self.assertIn("unsafe", checked["reason"])
            artifact = root / "app_model_test"
            artifact.write_bytes(b"actual")
            manifest.write_text(json.dumps({
                "schema": "jsonui-host-artifacts/1", "commit": "a" * 40, "tree": "b" * 40,
                "artifacts": [{
                    "path": "app_model_test",
                    "sha256": hashlib.sha256(artifact.read_bytes()).hexdigest(),
                }],
            }), encoding="utf-8")
            checked = host_artifact_manifest_status(
                manifest, commit="a" * 40, tree="b" * 40, repo=root,
                case_id="IT-02", expected_paths={"app_model_test"},
            )
            self.assertEqual(checked["status"], "PASS")

    def test_checklist_names_every_unmet_exit_condition(self) -> None:
        summary = aggregate_reports(self._full_matrix(it_board="host"))
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertTrue(checklist["matrix-complete"]["ok"])
        self.assertTrue(checklist["it-all-pass"]["ok"])
        self.assertFalse(checklist["device-boards"]["ok"])
        self.assertFalse(summary["release_candidate"])

    def test_matrix_cannot_be_release_candidate_when_fixture_ledger_drifted(self) -> None:
        reports = self._full_matrix()
        reports[-1] = {**reports[-1], "fixture_manifest_sha256": "d" * 64}
        summary = aggregate_reports(reports)
        self.assertFalse(summary["release_candidate"])
        self.assertTrue(any("fixtures.yaml" in item for item in summary["limitations"]))
        checklist = {item["id"]: item for item in summary["checklist"]}
        self.assertFalse(checklist["fixture-ledger-synced"]["ok"])

    def test_matrix_without_fixture_hash_is_not_a_release_candidate(self) -> None:
        reports = [{key: value for key, value in item.items() if key != "fixture_manifest_sha256"}
                   for item in self._full_matrix()]
        summary = aggregate_reports(reports)
        self.assertFalse(summary["release_candidate"])

    def test_rendered_matrix_shows_blocking_steps_and_checklist(self) -> None:
        reports = self._full_matrix(it_board="host")
        reports[6] = {**reports[6], "result": "INCOMPLETE", "steps": [{
            "step": "device-evidence", "status": "INCOMPLETE",
            "reason": "current IT-01 device report not supplied",
        }], "counts": {"pass": 0, "fail": 0, "skip": 0, "na": 0, "incomplete": 1}}
        summary = aggregate_reports(reports)
        rendered = render_acceptance_matrix(summary)
        self.assertIn("| IT-01 | INCOMPLETE |", rendered)
        self.assertIn("device-evidence: current IT-01 device report not supplied", rendered)
        self.assertIn("fixture-ledger-synced", rendered)
        self.assertIn("release_candidate: `false`", rendered)

    def test_rendered_matrix_keeps_table_cells_single_line_and_bounded(self) -> None:
        reports = self._full_matrix()
        reports[6] = {**reports[6], "result": "INCOMPLETE", "steps": [{
            "step": "device-evidence", "status": "INCOMPLETE",
            "reason": "line one | line two\n" + "x" * 500,
        }], "counts": {"pass": 0, "fail": 0, "skip": 0, "na": 0, "incomplete": 1}}
        rendered = render_acceptance_matrix(aggregate_reports(reports))
        row = next(line for line in rendered.splitlines() if line.startswith("| IT-01 |"))
        self.assertEqual(row.count("|"), 7)
        self.assertNotIn("\n", row)
        self.assertLess(len(row), 400)

    def test_host_only_it_reports_cannot_be_a_release_candidate(self) -> None:
        summary = aggregate_reports(self._full_matrix(it_board="host"))
        self.assertFalse(summary["release_candidate"])
        self.assertTrue(any("device boards" in item for item in summary["limitations"]))

    def test_mixed_commit_matrix_cannot_be_a_release_candidate(self) -> None:
        reports = self._full_matrix()
        reports[-1] = {**reports[-1], "commit": "b" * 40}
        summary = aggregate_reports(reports)
        self.assertFalse(summary["release_candidate"])
        self.assertTrue(any("different commits" in item for item in summary["limitations"]))

    def test_device_board_archive_with_host_only_provenance_is_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manifest, _log, fixture_sha = self._create_device_archive(
                Path(tmp), case_id="IT-05", evidence_classes=["host"],
            )
            checked = evaluate_device_report(
                manifest, case_id="IT-05", commit="a" * 40, board="esp32_s31_korvo1",
                target="800x480", build_id="firmware-7", expected_fixture_sha256=fixture_sha,
            )
            self.assertEqual(checked["status"], "INCOMPLETE", checked["reason"])
            self.assertIn("device-build", checked["reason"])

    def test_outside_repo_host_artifact_paths_fail_closed_as_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outside = Path(tmp) / "outside"
            outside.mkdir()
            ns = args(repo=ROOT)
            ns.host_build = outside / "host2"
            steps = build_steps("IT-02", ns, Path(tmp) / "out")
            prov = next(step for step in steps if step["step"] == "host-artifact-provenance")
            self.assertEqual(prov["status"], "INCOMPLETE")
            self.assertIn("outside repository", prov["reason"])
            # IT-07 genuinely declares no Host artifacts and stays PASS.
            it07_steps = build_steps("IT-07", ns, Path(tmp) / "out-it07")
            it07_prov = next(step for step in it07_steps if step["step"] == "host-artifact-provenance")
            self.assertEqual(it07_prov["status"], "PASS")

    def test_mixed_golden_uses_same_host_build_and_generated_root_as_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ns = args(repo=ROOT)
            ns.host_build = ROOT / "build/golden/custom-host"
            ns.generated_root = ROOT / "build/custom-generated"
            for case in ("POC-NATIVE-MIXED", "IT-04"):
                with self.subTest(case=case):
                    steps = build_steps(case, ns, Path(tmp) / case)
                    mixed = next(step for step in steps if step["step"] == "mixed-golden")
                    self.assertIn("--build-dir", mixed["command"])
                    self.assertIn(str(ns.host_build), mixed["command"])
                    self.assertIn("--generated-root", mixed["command"])
                    self.assertIn(str(ns.generated_root), mixed["command"])

    def test_verify_device_report_cli_returns_archive_verdict(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            commit = current_commit(ROOT)
            manifest, _log, _fixture_sha = self._create_device_archive(
                root, case_id="IT-02", commit=commit, build_id="fw-1",
            )
            fixture = root / "fixtures.yaml"
            code = run_poc_main([
                "--verify-device-report",
                "--repo", str(ROOT),
                "--case", "IT-02",
                "--board", "esp32_s31_korvo1",
                "--target", "800x480",
                "--build-id", "fw-1",
                "--device-report", str(manifest),
                "--fixture-manifest", str(fixture),
            ])
            self.assertEqual(code, 0)

    def test_perf_identity_mismatch_stays_fail_and_skips_numeric_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "perf.json"
            path.write_text(json.dumps({
                "schema": "jsonui-perf-acceptance-input/1", "commit": "a" * 40,
                "board": "esp32_s31_korvo1", "target": "800x480",
                "build_id": "firmware-7", "load": "fixed", "samples": [],
            }), encoding="utf-8")
            namespace = args(board="esp32_s31_korvo1")
            namespace.perf_input = path
            namespace.build_id = "firmware-7"
            steps = _perf_steps(namespace, Path(tmp) / "out")
            scope = next(item for item in steps if item["step"] == "perf-input-scope")
            self.assertEqual(scope["status"], "FAIL")
            numeric = next(item for item in steps if item["step"] == "perf-acceptance")
            self.assertNotIn("--input", numeric["command"])

    def test_missing_perf_input_keeps_incomplete_and_skips_numeric_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            namespace = args(board="esp32_s31_korvo1")
            namespace.perf_input = Path(tmp) / "missing.json"
            steps = _perf_steps(namespace, Path(tmp) / "out")
            scope = next(item for item in steps if item["step"] == "perf-input-scope")
            self.assertEqual(scope["status"], "INCOMPLETE")
            numeric = next(item for item in steps if item["step"] == "perf-acceptance")
            self.assertNotIn("--input", numeric["command"])

    def test_valid_perf_input_is_passed_to_numeric_gate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            commit = current_commit(ROOT)
            path = Path(tmp) / "perf.json"
            path.write_text(json.dumps({
                "schema": "jsonui-perf-acceptance-input/1", "commit": commit,
                "board": "esp32_s31_korvo1", "target": "800x480",
                "build_id": "firmware-7", "load": "fixed", "samples": [],
            }), encoding="utf-8")
            namespace = args(board="esp32_s31_korvo1")
            namespace.target = "800x480"
            namespace.perf_input = path
            namespace.build_id = "firmware-7"
            steps = _perf_steps(namespace, Path(tmp) / "out")
            self.assertFalse(any(item["step"] == "perf-input-scope" for item in steps))
            numeric = next(item for item in steps if item["step"] == "perf-acceptance")
            self.assertIn("--input", numeric["command"])

    def test_d_side_acceptance_forwards_lvgl_config_and_system_boost(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            namespace = args()
            namespace.system_boost = True
            namespace.lvgl_dir = Path("/opt/lvgl-custom")
            command = _d_side_acceptance_step(namespace, Path(tmp))["command"]
            for flag in ("--lvgl-dir", "--lv-conf", "--boost-root", "--cc", "--cxx",
                         "--generated-root", "--ir-dump", "--system-boost"):
                self.assertIn(flag, command)
            self.assertIn("/opt/lvgl-custom", command)
        runner = (ROOT / "tools/jsonui_library/acceptance/run_it_acceptance.py").read_text(encoding="utf-8")
        self.assertIn("--system-boost", runner)
        self.assertIn("boost_cmake_args", runner)
        build_sh = (ROOT / "tools/wasm/build.sh").read_text(encoding="utf-8")
        self.assertIn("worktree_matches_head", build_sh)
        self.assertIn("source_fingerprint", build_sh)

    def test_poc_base_host_gate_uses_explicit_subject_base(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            namespace = args()
            namespace.subject_base = "cafebabe" * 5
            steps = build_steps("POC-BASE", namespace, Path(tmp))
            gate = next(item for item in steps if item["step"] == "host-gates")
            command = gate["command"]
            self.assertEqual(command[command.index("--subject-base") + 1], "cafebabe" * 5)

    def test_d_side_build_dir_is_isolated_by_toolchain_inputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            first = args()
            first.lvgl_dir = Path("/opt/lvgl-a")
            second = args()
            second.lvgl_dir = Path("/opt/lvgl-b")
            command_a = _d_side_acceptance_step(first, out)["command"]
            command_b = _d_side_acceptance_step(second, out)["command"]
            self.assertIn("--build-dir", command_a)
            path_a = command_a[command_a.index("--build-dir") + 1]
            path_b = command_b[command_b.index("--build-dir") + 1]
            self.assertNotEqual(path_a, path_b)
            # Same toolchain must be stable (cache can be reused).
            stable = _d_side_acceptance_step(first, out)["command"]
            self.assertEqual(path_a, stable[stable.index("--build-dir") + 1])

    def test_d_side_build_dir_is_a_creatable_output_not_a_required_input(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            out = base / "case-out"
            lvgl = base / "lvgl"
            lvgl.mkdir()
            generated = base / "generated"
            generated.mkdir()
            boost = base / "boost"
            boost.mkdir()
            lv_conf = base / "lv_conf.h"
            lv_conf.write_text("// conf\n", encoding="utf-8")
            namespace = args()
            namespace.lvgl_dir = lvgl
            namespace.lv_conf = lv_conf
            namespace.generated_root = generated
            namespace.boost_root = boost
            step = _d_side_acceptance_step(namespace, out)
            command = step["command"]
            build_dir = Path(command[command.index("--build-dir") + 1])
            # A fresh per-case build dir does not exist yet on the first run.
            self.assertFalse(build_dir.is_dir())
            self.assertEqual(step["output_dirs"], [str(build_dir)])
            # Without the output-dir exemption the leg would be INCOMPLETE.
            self.assertIn(str(build_dir), _missing_inputs(command, ROOT))
            # With it, all other inputs are available and nothing is missing.
            self.assertEqual(_missing_inputs(command, ROOT, step["output_dirs"]), [])
            # Other callers still have their pre-existing input dirs checked.
            self.assertIn(
                str(base / "definitely-missing"),
                _missing_inputs(
                    [sys.executable, "x.py", "--build-dir", str(base / "definitely-missing")],
                    ROOT,
                ),
            )
            with mock.patch.object(subprocess, "run") as fake:
                fake.return_value = subprocess.CompletedProcess([], 0, "", "")
                result = _execute_step(step, ROOT, out, 30)
            self.assertNotEqual(result["status"], "INCOMPLETE")
            self.assertNotIn("output_dirs", result)

    def test_needs_reconfigure_detects_changed_lvgl_and_boost(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "ria", ROOT / "tools/jsonui_library/acceptance/run_it_acceptance.py",
        )
        ria = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        spec.loader.exec_module(ria)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            build = root / "golden"
            build.mkdir()
            gen = root / "generated"
            gen.mkdir()
            lvgl_a = root / "lvgl-a"
            lvgl_b = root / "lvgl-b"
            lvgl_a.mkdir()
            lvgl_b.mkdir()
            lv_conf = root / "lv_conf.h"
            lv_conf.write_text("// conf\n", encoding="utf-8")
            boost = root / "boost"
            boost.mkdir()
            namespace = argparse.Namespace(
                generated_root=gen, cc="gcc-13", cxx="g++-13",
                lvgl_dir=lvgl_a, lv_conf=lv_conf, boost_root=boost,
                system_boost=False,
            )
            wanted = sorted(set(ria.REQUIRED_SAMPLES))

            def write_cache(lvgl: Path, system: bool) -> None:
                (build / "CMakeCache.txt").write_text("\n".join([
                    f"BROOKESIA_GOLDEN_SAMPLES:STRING={';'.join(wanted)}",
                    f"BROOKESIA_GOLDEN_GENERATED_ROOT:PATH={gen}",
                    "CMAKE_C_COMPILER:FILEPATH=gcc-13",
                    "CMAKE_CXX_COMPILER:FILEPATH=g++-13",
                    f"BROOKESIA_GOLDEN_LVGL_DIR:PATH={lvgl}",
                    f"BROOKESIA_GOLDEN_LV_CONF:FILEPATH={lv_conf}",
                    "" if system else f"BOOST_ROOT:PATH={boost}",
                    "Boost_NO_SYSTEM_PATHS:BOOL=OFF" if system else "Boost_NO_SYSTEM_PATHS:BOOL=ON",
                ]) + "\n", encoding="utf-8")

            write_cache(lvgl_a, False)
            self.assertFalse(ria.needs_reconfigure(build, namespace, wanted))
            namespace.lvgl_dir = lvgl_b
            self.assertTrue(ria.needs_reconfigure(build, namespace, wanted))
            namespace.lvgl_dir = lvgl_a
            write_cache(lvgl_a, True)
            namespace.system_boost = True
            self.assertFalse(ria.needs_reconfigure(build, namespace, wanted))
            namespace.system_boost = False
            self.assertTrue(ria.needs_reconfigure(build, namespace, wanted))

    def test_wasm_provenance_covers_all_tracked_inputs(self) -> None:
        build_sh = (ROOT / "tools/wasm/build.sh").read_text(encoding="utf-8")
        self.assertIn('git -C "${REPO_ROOT}" diff --quiet HEAD --', build_sh)
        self.assertNotIn("WASM_SOURCE_PATHS", build_sh)
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = base / "repo"
            repo.mkdir()
            subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "t@t"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "t"], check=True)
            aot = repo / "gui" / "brookesia_jsonui_aot" / "runtime.cpp"
            aot.parent.mkdir(parents=True)
            aot.write_text("int a;\n", encoding="utf-8")
            (repo / "tools" / "wasm").mkdir(parents=True)
            (repo / "tools" / "wasm" / "kernel.cpp").write_text("int b;\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "-q", "-m", "init"], check=True)

            prelude = build_sh.split('case "${1:-}"')[0]
            probe = base / "probe.sh"
            probe.write_text(
                prelude
                + f'\nREPO_ROOT="{repo}"\n'
                + 'if worktree_matches_head; then echo CLEAN; else echo DIRTY; fi\n'
                + 'echo FP=$(wasm_source_fingerprint)\n',
                encoding="utf-8",
            )

            def run_probe() -> str:
                result = subprocess.run(
                    ["bash", str(probe)], cwd=base, capture_output=True, text=True, check=True,
                )
                return result.stdout

            clean = run_probe()
            self.assertIn("CLEAN", clean)
            clean_fp = next(line for line in clean.splitlines() if line.startswith("FP="))
            # A tracked AOT runtime source (outside the old three directories)
            # must invalidate provenance.
            aot.write_text("int a = 1;\n", encoding="utf-8")
            dirty = run_probe()
            self.assertIn("DIRTY", dirty)
            dirty_fp = next(line for line in dirty.splitlines() if line.startswith("FP="))
            self.assertNotEqual(clean_fp, dirty_fp)

    def test_wasm_provenance_rejects_dirty_worktree_build(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "jsonui_wasm.js").write_bytes(b"js")
            (root / "jsonui_wasm.wasm").write_bytes(b"wasm")
            provenance = root / "build-provenance.json"
            for payload in (
                {"schema": "wasm-build-provenance/1", "source": "unverified-worktree",
                 "status": "INCOMPLETE", "worktree_dirty": True},
                {"schema": "wasm-build-provenance/1", "source": "fresh-build",
                 "status": "built", "commit": "a" * 40, "tree": "b" * 40,
                 "worktree_dirty": True, "source_fingerprint": "f" * 64,
                 "artifact_hashes": {}},
            ):
                provenance.write_text(json.dumps(payload), encoding="utf-8")
                status, reason = wasm_provenance_status(
                    root, expected_commit="a" * 40, expected_tree="b" * 40,
                )
                self.assertEqual(status, "INCOMPLETE")
                self.assertTrue(reason)


if __name__ == "__main__":
    unittest.main()
