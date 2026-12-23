"""Contract tests for the Agent C-owned verification runner."""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "verification"))

import run_all  # noqa: E402


def make_args(**overrides: object) -> argparse.Namespace:
    values = {
        "layers": ["unit", "data-target", "host", "nm", "perf-host", "perf"],
        "report": "build/verification/report.json",
        "perf_input": None,
        "perf_log": None,
        "require_perf_acceptance": False,
        "bench_samples": "hello",
        "bench_iterations": 10,
        "host_build_dir": "build/golden/host2",
        "cc": "gcc-13",
        "cxx": "g++-13",
        "system_boost": False,
        "boost_root": "/opt/boost-1.87",
        "lvgl_dir": "lvgl",
        "lv_conf": "tools/golden/host/lv_conf.h",
        "targets_dir": "tools/jsonui_codegen/targets",
        "app_doc": "tools/jsonui_codegen/samples/hello/root.json",
        "launcher_doc": None,
        "launcher_config": None,
        "launcher_native_evidence": None,
        "probe_log": None,
        "expected_commit": None,
        "expected_build_id": None,
        "ir_dump": "build/tools/jsonui_codegen_host/jsonui_ir_dump",
    }
    values.update(overrides)
    return argparse.Namespace(**values)


class RunAllTests(unittest.TestCase):
    def test_known_layers_are_only_c_must_entrypoints(self) -> None:
        self.assertEqual(
            set(run_all.KNOWN_LAYERS),
            {"unit", "data-target", "host", "nm", "perf-host", "perf", "resource"},
        )

    def test_empty_layer_selection_is_rejected_and_never_pass(self) -> None:
        with self.assertRaises(SystemExit):
            run_all.parse_layers("")
        self.assertEqual(run_all.overall_status([]), "INCOMPLETE")

    def test_v2_and_other_owner_layers_are_rejected(self) -> None:
        for layer in ("figma", "examples", "three-way", "component-parity", "device-interaction"):
            with self.subTest(layer=layer):
                with self.assertRaises(SystemExit):
                    run_all.parse_layers(layer)

    def test_all_steps_reference_only_existing_repo_scripts(self) -> None:
        steps = run_all.build_steps(make_args(), Path("build/verification"))
        for name, command, _cwd, _env in steps:
            for item in command:
                if isinstance(item, str) and item.startswith("tools/") and item.endswith(".py"):
                    with self.subTest(step=name, script=item):
                        self.assertTrue((ROOT / item).is_file(), item)

    def test_perf_layer_uses_fail_closed_acceptance_by_default(self) -> None:
        steps = run_all.build_steps(make_args(layers=["perf"]), Path("build/verification"))
        self.assertEqual(len(steps), 1)
        name, command, _cwd, _env = steps[0]
        self.assertEqual(name, "perf-acceptance")
        self.assertIn("tools/golden/check_perf_acceptance.py", command)
        self.assertNotIn("--require-all", command)

    def test_perf_layer_forwards_structured_input(self) -> None:
        steps = run_all.build_steps(
            make_args(layers=["perf"], perf_input="build/device/p4.json"),
            Path("build/verification"),
        )
        command = steps[0][1]
        self.assertIn("--input", command)
        self.assertIn("build/device/p4.json", command)

    def test_perf_layer_duplicate_key_input_fails_closed(self) -> None:
        """A last-key-wins spoof must not make the runner report PASS (review #1)."""
        sys.path.insert(0, str(ROOT / "tools" / "jsonui_codegen" / "tests"))
        from test_perf_acceptance import complete_report  # local import: test-only helper

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "dup-board.json"
            text = json.dumps(complete_report()).replace(
                '"board": "esp32_p4x_function_ev"',
                '"board": "host", "board": "esp32_p4x_function_ev"',
                1,
            )
            source.write_text(text, encoding="utf-8")
            report = root / "report.json"
            result = run_all.main(["--layers", "perf", "--perf-input", str(source), "--report", str(report)])
            self.assertEqual(result, 1)
            payload = json.loads(report.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertEqual(payload["steps"][0]["status"], "FAIL")

    def test_missing_dependency_is_preflight_incomplete(self) -> None:
        steps = [("missing-step", [sys.executable, "tools/does-not-exist.py"], ROOT, None)]
        failures = run_all.preflight_steps(steps)
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0]["step"], "missing-step")
        self.assertIn("tools/does-not-exist.py", failures[0]["missing"])

    def test_missing_perf_input_is_preflight_incomplete(self) -> None:
        args = make_args(layers=["perf"], perf_input="build/verification/missing-perf.json")
        steps = run_all.build_steps(args, Path("build/verification"))
        failures = run_all.preflight_steps(steps)
        self.assertEqual(len(failures), 1)
        self.assertTrue(any(item.endswith("build/verification/missing-perf.json") for item in failures[0]["missing"]))

    def test_missing_dependency_prevents_execution_and_returns_incomplete(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            steps = [("missing-step", [sys.executable, "tools/does-not-exist.py"], ROOT, None)]
            with mock.patch.object(run_all, "build_steps", return_value=steps), mock.patch.object(
                run_all, "current_commit", return_value="a" * 40
            ), mock.patch.object(run_all.subprocess, "run") as run:
                result = run_all.main(["--layers", "unit", "--report", str(report)])
            self.assertEqual(result, 2)
            run.assert_not_called()
            payload = json.loads(report.read_text())
            self.assertEqual(payload["status"], "INCOMPLETE")
            self.assertEqual(payload["steps"][0]["step"], "missing-step")

    def test_returncode_two_is_incomplete_not_pass(self) -> None:
        completed = subprocess.CompletedProcess(args=["gate"], returncode=2)
        with mock.patch.object(run_all.subprocess, "run", return_value=completed):
            result = run_all.run_step("gate", ["gate"], ROOT, None)
        self.assertEqual(result["status"], "INCOMPLETE")

    def test_host_bench_is_observational_separate_layer(self) -> None:
        steps = run_all.build_steps(make_args(layers=["perf-host"]), Path("build/verification"))
        self.assertEqual(len(steps), 1)
        name, command, _cwd, _env = steps[0]
        self.assertEqual(name, "perf-host-observational")
        self.assertIn("tools/golden/run_bench.py", command)
        self.assertIn("10", command)

    def test_resource_layer_runs_the_no_growth_judge(self) -> None:
        steps = run_all.build_steps(
            make_args(layers=["resource"], probe_log="build/device/p4/lvgl-probe.log"),
            Path("build/verification"),
        )
        self.assertEqual(len(steps), 1)
        name, command, _cwd, _env = steps[0]
        self.assertEqual(name, "resource-no-growth")
        self.assertIn("tools/verification/lvgl_counting_probe.py", command)
        self.assertIn("--log", command)
        self.assertIn("build/device/p4/lvgl-probe.log", command)

    def test_resource_layer_without_probe_log_stays_incomplete(self) -> None:
        steps = run_all.build_steps(make_args(layers=["resource"]), Path("build/verification"))
        self.assertEqual(steps[0][0], "resource-no-growth")
        self.assertNotIn("--log", steps[0][1])
        self.assertEqual(run_all.preflight_steps(steps), [])

    def test_missing_probe_log_is_preflight_incomplete(self) -> None:
        steps = run_all.build_steps(
            make_args(layers=["resource"], probe_log="build/verification/missing-probe.log"),
            Path("build/verification"),
        )
        failures = run_all.preflight_steps(steps)
        self.assertEqual(len(failures), 1)
        self.assertTrue(any(
            item.endswith("build/verification/missing-probe.log")
            for item in failures[0]["missing"]
        ))

    def test_resource_layer_report_scope_is_probe_input(self) -> None:
        fixture = Path("tools/verification/fixtures/lvgl_probe/counting_no_growth.log")
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            exit_code = run_all.main([
                "--layers", "resource",
                "--probe-log", str(fixture),
                "--report", str(report),
            ])
            payload = json.loads(report.read_text())
        self.assertEqual(exit_code, 0, payload)
        self.assertEqual(payload["status"], "PASS")
        self.assertEqual(payload["board_scope"], ["probe-input"])
        self.assertEqual(payload["target_scope"], ["probe-input"])

    def test_perf_layer_binds_the_expected_commit(self) -> None:
        with mock.patch.object(run_all, "current_commit", return_value="d" * 40):
            steps = run_all.build_steps(make_args(layers=["perf"]), Path("build/verification"))
        command = steps[0][1]
        self.assertIn("--expected-commit", command)
        self.assertIn("d" * 40, command)

    def test_perf_layer_binds_build_id_by_default(self) -> None:
        with mock.patch.object(run_all, "current_commit", return_value="d" * 40):
            steps = run_all.build_steps(make_args(layers=["perf"]), Path("build/verification"))
        command = steps[0][1]
        self.assertIn("--expected-build-id", command)
        self.assertEqual(command[command.index("--expected-build-id") + 1], "d" * 40)

        with mock.patch.object(run_all, "current_commit", return_value="d" * 40):
            steps = run_all.build_steps(
                make_args(layers=["perf"], expected_build_id="firmware-2026-11-30"),
                Path("build/verification"),
            )
        command = steps[0][1]
        self.assertEqual(command.count("--expected-build-id"), 1)
        self.assertEqual(command[command.index("--expected-build-id") + 1], "firmware-2026-11-30")


class TargetEvidenceTests(unittest.TestCase):
    def test_parse_target_env(self) -> None:
        env = run_all.parse_target_env(
            "width=800,height=480,density=1.25,font_scale=1.1,language=zh_CN,theme=dark",
            "800x480",
        )
        self.assertEqual(env, {
            "width_px": 800,
            "height_px": 480,
            "density": 1.25,
            "font_scale": 1.1,
            "language": "zh_CN",
            "theme_id": "dark",
        })

    def test_parse_target_env_rejects_missing_unknown_and_wrong_geometry(self) -> None:
        for spec in (
            "width=800,height=480,density=1.0,font_scale=1.0,language=en",
            "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default,extra=1",
            "width=1024,height=600,density=1.0,font_scale=1.0,language=en,theme=default",
        ):
            with self.subTest(spec=spec):
                with self.assertRaises(ValueError):
                    run_all.parse_target_env(spec, "800x480")

    def test_artifact_manifest_hashes_every_file_with_relative_paths(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "nested").mkdir()
            (root / "a.c").write_text("a", encoding="utf-8")
            (root / "nested" / "b.h").write_text("bb", encoding="utf-8")
            manifest = run_all.artifact_manifest(root)
            self.assertEqual([item["path"] for item in manifest], ["a.c", "nested/b.h"])
            self.assertTrue(all(len(item["sha256"]) == 64 for item in manifest))
            self.assertTrue(all(not Path(item["path"]).is_absolute() for item in manifest))

    def test_target_work_dir_is_confined_to_approved_build_root(self) -> None:
        report = ROOT / "build" / "verification" / "test-report.json"
        work_dir = run_all.create_target_work_dir(report)
        try:
            approved = ROOT / "build" / "verification" / "agent-c" / "target-runs"
            self.assertEqual(work_dir.parent, approved)
            self.assertTrue(work_dir.is_dir())
        finally:
            shutil.rmtree(work_dir)

    def test_build_target_side_refuses_existing_output_without_deleting_it(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "app"
            out.mkdir()
            sentinel = out / "keep.txt"
            sentinel.write_text("keep", encoding="utf-8")
            with mock.patch.object(run_all.subprocess, "run") as run:
                with self.assertRaises(FileExistsError):
                    run_all.build_target_side(
                        ROOT / "tools/jsonui_codegen/samples/hello/root.json",
                        out,
                        "app",
                        "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
                        ROOT / "build/tools/jsonui_codegen_host/jsonui_ir_dump",
                        root / "build.log",
                    )
            run.assert_not_called()
            self.assertEqual(sentinel.read_text(), "keep")

    def test_malformed_ir_and_hash_files_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ir = root / "ir.json"
            ir.write_text("[]", encoding="utf-8")
            self.assertIsNone(run_all.read_ir_environment(ir))
            hashes = root / "SHA256SUMS"
            hashes.write_text("\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                run_all.load_target_hashes(hashes)

    def test_non_geometry_ir_mismatch_is_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["app"]["ir_environment"].update({
            "density": 2.0,
            "font_scale": 1.5,
            "language": "zh_CN",
            "theme_id": "dark",
        })
        status, violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")
        self.assertTrue(any("config_sha256" in item for item in violations))

    def test_missing_build_logs_manifests_and_fixture_hashes_are_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["app"]["build_log"] = ""
        entries[1]["app"]["artifact_manifest"] = []
        entries[2]["launcher"]["fixture_sha256"] = None
        status, _violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")

    def test_actual_launcher_config_hash_mismatch_is_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["launcher"]["config_environment_sha256"] = "c" * 64
        status, violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")
        self.assertTrue(any("config_environment_sha256" in item for item in violations))

    def test_complete_launcher_and_app_evidence_passes(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        status, violations, incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "PASS")
        self.assertEqual(violations, [])
        self.assertEqual(incomplete, [])

    def test_missing_launcher_is_incomplete(self) -> None:
        entries = [target_entry(target, with_launcher=False) for target in run_all.TARGETS]
        status, _violations, incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "INCOMPLETE")
        self.assertTrue(incomplete)

    def test_launcher_config_mismatch_is_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["launcher"]["config_sha256"] = "c" * 64
        status, violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")
        self.assertTrue(any("config_sha256" in item for item in violations))

    def test_build_failure_missing_artifact_and_ir_mismatch_are_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["app"]["build_returncode"] = 1
        entries[1]["app"]["artifacts"] = ["ir.json"]
        entries[2]["app"]["ir_environment"]["width_px"] = 800
        status, violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")
        self.assertTrue(any("build_returncode" in item for item in violations))
        self.assertTrue(any("artifacts" in item for item in violations))
        self.assertTrue(any("ir_environment" in item for item in violations))

    def test_invalid_ir_environment_values_are_fail_not_exceptions(self) -> None:
        for field, value in (
            ("width_px", True),
            ("density", "bad"),
            ("font_scale", math.nan),
            ("language", ""),
            ("theme_id", None),
        ):
            with self.subTest(field=field, value=value):
                entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
                entries[0]["app"]["ir_environment"][field] = value
                status, _violations, _incomplete = run_all.assess_target_entries(entries)
                self.assertEqual(status, "FAIL")

    def test_env_hash_mismatch_is_fail(self) -> None:
        entries = [target_entry(target, with_launcher=True) for target in run_all.TARGETS]
        entries[0]["env_sha256"] = "d" * 64
        status, violations, _incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "FAIL")
        self.assertTrue(any("env_sha256" in item for item in violations))

    def test_data_target_layer_includes_real_target_build_step(self) -> None:
        steps = run_all.build_steps(make_args(layers=["data-target"]), Path("build/verification"))
        names = [step[0] for step in steps]
        self.assertIn("target-consistency", names)
        command = next(step[1] for step in steps if step[0] == "target-consistency")
        self.assertIn("--internal-target-consistency", command)
        self.assertIn("--app-doc", command)

    def test_launcher_alignment_requires_native_evidence_not_a_json_document(self) -> None:
        descriptor = run_all.launcher_alignment_descriptor(run_all.ROOT / "tools/jsonui_codegen/targets")
        self.assertEqual(descriptor["schema"], "jsonui-native-launcher-alignment/1")
        self.assertFalse(descriptor["launcher_document_required"])
        self.assertEqual([item["target"] for item in descriptor["targets"]], list(run_all.TARGETS))
        self.assertIn("layout_dump_sha256", descriptor["required_target_keys"])
        self.assertIn("build_config_sha256", descriptor["required_target_keys"])
        self.assertIn("native", descriptor["producer"].lower())
        self.assertEqual(
            descriptor["verdicts"],
            {"missing": "INCOMPLETE", "invalid_or_mismatch": "FAIL"},
        )

    def test_complete_native_launcher_evidence_closes_the_parity_leg(self) -> None:
        evidence = native_launcher_evidence()
        targets, violations, incomplete = run_all.validate_launcher_native_evidence(
            evidence, run_all.ROOT / "tools/jsonui_codegen/targets", evidence["commit"],
        )
        self.assertEqual((violations, incomplete), ([], []), (violations, incomplete))
        entries = [target_entry(target, with_launcher=False) for target in run_all.TARGETS]
        for entry in entries:
            entry["launcher_native"] = targets[entry["target"]]
        status, violations, incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "PASS", (violations, incomplete))

    def test_missing_native_launcher_evidence_is_incomplete_never_fail(self) -> None:
        entries = [target_entry(target, with_launcher=False) for target in run_all.TARGETS]
        status, violations, incomplete = run_all.assess_target_entries(entries)
        self.assertEqual(status, "INCOMPLETE")
        self.assertEqual(violations, [])
        self.assertTrue(any("native Launcher" in item for item in incomplete))

    def test_native_launcher_geometry_mismatch_and_stale_commit_are_fail(self) -> None:
        evidence = native_launcher_evidence()
        evidence["targets"][0]["width_px"] = 800
        _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
            evidence, run_all.ROOT / "tools/jsonui_codegen/targets", evidence["commit"],
        )
        self.assertTrue(any("geometry" in item for item in violations))

        evidence = native_launcher_evidence()
        _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
            evidence, run_all.ROOT / "tools/jsonui_codegen/targets", "e" * 40,
        )
        self.assertTrue(any("commit" in item for item in violations))

    def test_native_launcher_evidence_rejects_unknown_and_malformed_fields(self) -> None:
        for mutate in (
            lambda item: item.update(schema="other/1"),
            lambda item: item.update(unknown=True),
            lambda item: item["targets"][0].update(layout_dump_sha256="bad"),
            lambda item: item["targets"][0].pop("build_config_sha256"),
            lambda item: item["targets"].pop(),
        ):
            with self.subTest(mutate=mutate):
                evidence = native_launcher_evidence()
                mutate(evidence)
                _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                    evidence, run_all.ROOT / "tools/jsonui_codegen/targets", evidence["commit"],
                )
                self.assertTrue(violations)

    def test_launcher_descriptor_requires_artifact_paths(self) -> None:
        descriptor = run_all.launcher_alignment_descriptor(run_all.ROOT / "tools/jsonui_codegen/targets")
        self.assertIn("layout_dump_path", descriptor["required_target_keys"])
        self.assertIn("build_config_path", descriptor["required_target_keys"])

    def test_native_launcher_hashes_must_match_real_artifacts(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            _targets, violations, incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertEqual((violations, incomplete), ([], []), (violations, incomplete))

            stale = copy.deepcopy(evidence)
            stale["targets"][0]["layout_dump_sha256"] = "9" * 64
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                stale, targets_dir, stale["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("layout_dump" in item and "match" in item for item in violations), violations)

            stale = copy.deepcopy(evidence)
            stale["targets"][1]["build_config_sha256"] = "8" * 64
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                stale, targets_dir, stale["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("build_config" in item and "match" in item for item in violations), violations)

            missing = copy.deepcopy(evidence)
            missing["targets"][2]["build_config_path"] = "absent.txt"
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                missing, targets_dir, missing["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("build_config" in item and "missing" in item.lower() for item in violations), violations)

    def test_native_launcher_artifact_path_traversal_is_fail(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            evidence["targets"][0]["layout_dump_path"] = "../outside.txt"
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("escape" in item.lower() for item in violations), violations)

    def test_native_launcher_layout_dump_and_build_config_content_mismatch_is_fail(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            # Mutate width_px inside layout_dump to 799 and update its hash to match
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            layout_file.write_text(
                layout_file.read_text(encoding="utf-8").replace("width_px=800", "width_px=799", 1),
                encoding="utf-8",
            )
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("layout dump width_px" in item for item in violations), violations)

        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            cfg_file = evidence_dir / "800x480.build_config.txt"
            cfg_file.write_text(
                cfg_file.read_text(encoding="utf-8").replace("width=800", "width=799", 1),
                encoding="utf-8",
            )
            evidence["targets"][1]["build_config_sha256"] = hashlib.sha256(cfg_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("build config width" in item for item in violations), violations)

    def test_native_launcher_layout_dump_body_truncation_and_screen_geometry_mismatch_is_fail(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"

        # 1. Valid header truncated to omit object lines + object_count, with updated SHA-256 -> FAIL
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            header_only = "\n".join(
                line for line in layout_file.read_text(encoding="utf-8").splitlines()
                if "=" in line and not line.startswith("0 ") and not line.startswith("1 ")
                and not line.startswith("object_count=")
            ) + "\n"
            layout_file.write_text(header_only, encoding="utf-8")
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("missing rendered LVGL object" in item for item in violations), violations)
            self.assertTrue(any("object_count" in item for item in violations), violations)

        # 2. Body screen root w/h disagrees with target env, with updated SHA-256 -> FAIL
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            layout_file.write_text(
                layout_file.read_text(encoding="utf-8").replace(
                    "0 screen class=lv_obj name=- x=0 y=0 w=800 h=480 children=1",
                    "0 screen class=lv_obj name=- x=0 y=0 w=480 h=480 children=1",
                    1,
                ),
                encoding="utf-8",
            )
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("screen root geometry" in item for item in violations), violations)

        # 3. Mismatched object_count footer with updated SHA-256 -> FAIL
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            layout_file.write_text(
                layout_file.read_text(encoding="utf-8").replace("object_count=5", "object_count=99", 1),
                encoding="utf-8",
            )
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("object_count=99" in item for item in violations), violations)

        # 4. Deleting the sole screen child while keeping children=1 and updating object_count 5->4 -> FAIL
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            lines = [
                line for line in layout_file.read_text(encoding="utf-8").splitlines()
                if not line.startswith("1 screen ")
            ]
            mutated = "\n".join(
                "object_count=4" if line == "object_count=5" else line
                for line in lines
            ) + "\n"
            layout_file.write_text(mutated, encoding="utf-8")
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("truncated subtree" in item for item in violations), violations)
            self.assertTrue(any("no rendered Launcher child" in item for item in violations), violations)

        # 5. Empty screen (children=0 with no screen descendants, object_count=4) -> FAIL
        with tempfile.TemporaryDirectory() as tmp:
            evidence_dir = Path(tmp)
            evidence = native_launcher_evidence(artifacts_dir=evidence_dir)
            layout_file = evidence_dir / "800x480.layout_dump.txt"
            lines = [
                line.replace("children=1", "children=0") if line.startswith("0 screen ") else line
                for line in layout_file.read_text(encoding="utf-8").splitlines()
                if not line.startswith("1 screen ")
            ]
            mutated = "\n".join(
                "object_count=4" if line == "object_count=5" else line
                for line in lines
            ) + "\n"
            layout_file.write_text(mutated, encoding="utf-8")
            evidence["targets"][1]["layout_dump_sha256"] = hashlib.sha256(layout_file.read_bytes()).hexdigest()
            _targets, violations, _incomplete = run_all.validate_launcher_native_evidence(
                evidence, targets_dir, evidence["commit"], evidence_dir=evidence_dir,
            )
            self.assertTrue(any("no rendered Launcher child" in item for item in violations), violations)

    def test_launcher_config_build_config_dir_passes_and_bare_single_file_fails(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
        build_cfg_dir = run_all.ROOT / "tools/verification/launcher_alignment/configs"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_ir = root / "jsonui_ir_dump"
            fake_ir.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            fake_ir.chmod(0o755)
            launcher_doc = root / "launcher.json"
            launcher_doc.write_text("{}", encoding="utf-8")

            def fake_build(doc, out, prefix, env_spec, ir_dump, log_path):
                target = out.parent.name
                side = target_entry(target, with_launcher=False)["app"]
                side["ir_environment"] = run_all.parse_target_env(env_spec, target)
                return side

            # Directory containing only <target>.build_config.txt passes all three targets
            report_dir = root / "dir.json"
            args_dir = make_args(
                targets_dir=str(targets_dir),
                app_doc=str(launcher_doc),
                ir_dump=str(fake_ir),
                launcher_doc=str(launcher_doc),
                launcher_config=[str(build_cfg_dir)],
            )
            with mock.patch.object(run_all, "build_target_side", side_effect=fake_build):
                rc = run_all.run_target_consistency(args_dir, report_dir)
            self.assertEqual(rc, 0, report_dir.read_text())
            self.assertEqual(json.loads(report_dir.read_text())["status"], "PASS")

            # Bare single file (800x480.env) is rejected explicitly as FAIL
            report_single = root / "single.json"
            args_single = make_args(
                targets_dir=str(targets_dir),
                app_doc=str(launcher_doc),
                ir_dump=str(fake_ir),
                launcher_doc=str(launcher_doc),
                launcher_config=[str(targets_dir / "800x480.env")],
            )
            with mock.patch.object(run_all, "build_target_side", side_effect=fake_build):
                rc_single = run_all.run_target_consistency(args_single, report_single)
            self.assertEqual(rc_single, 1)
            payload = json.loads(report_single.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertTrue(
                any("bare single-file" in item for item in payload["violations"]),
                payload["violations"],
            )

    def test_launcher_config_per_target_passes_and_isolates_single_target_mismatch(self) -> None:
        targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_ir = root / "jsonui_ir_dump"
            fake_ir.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            fake_ir.chmod(0o755)
            launcher_doc = root / "launcher.json"
            launcher_doc.write_text("{}", encoding="utf-8")
            cfg_specs = [f"{target}={targets_dir / f'{target}.env'}" for target in run_all.TARGETS]

            # Preflight accepts TARGET=PATH and directory configs
            steps = run_all.build_steps(
                make_args(
                    layers=["data-target"],
                    launcher_doc=str(launcher_doc),
                    launcher_config=cfg_specs,
                    ir_dump=str(fake_ir),
                    host_build_dir=str(root),
                ),
                root,
            )
            target_step = [step for step in steps if step[0] == "target-consistency"]
            self.assertEqual(run_all.preflight_steps(target_step), [])

            def fake_build(doc, out, prefix, env_spec, ir_dump, log_path):
                target = out.parent.name
                side = target_entry(target, with_launcher=False)["app"]
                side["ir_environment"] = run_all.parse_target_env(env_spec, target)
                return side

            report_ok = root / "ok.json"
            args_ok = make_args(
                targets_dir=str(targets_dir),
                app_doc=str(launcher_doc),
                ir_dump=str(fake_ir),
                launcher_doc=str(launcher_doc),
                launcher_config=cfg_specs,
            )
            with mock.patch.object(run_all, "build_target_side", side_effect=fake_build):
                rc = run_all.run_target_consistency(args_ok, report_ok)
            self.assertEqual(rc, 0, report_ok.read_text())
            self.assertEqual(json.loads(report_ok.read_text())["status"], "PASS")

            # Now swap ONLY 800x480 to point to a mismatched config
            bad_cfg = root / "bad_800x480.env"
            bad_cfg.write_text(
                "width=799,height=480,density=1.0,font_scale=1.0,language=en,theme=default\n",
                encoding="utf-8",
            )
            bad_specs = [
                f"480x480={targets_dir / '480x480.env'}",
                f"800x480={bad_cfg}",
                f"1024x600={targets_dir / '1024x600.env'}",
            ]
            report_bad = root / "bad.json"
            args_bad = make_args(
                targets_dir=str(targets_dir),
                app_doc=str(launcher_doc),
                ir_dump=str(fake_ir),
                launcher_doc=str(launcher_doc),
                launcher_config=bad_specs,
            )
            with mock.patch.object(run_all, "build_target_side", side_effect=fake_build):
                rc = run_all.run_target_consistency(args_bad, report_bad)
            self.assertEqual(rc, 1)
            payload = json.loads(report_bad.read_text())
            self.assertEqual(payload["status"], "FAIL")
            self.assertEqual(len(payload["violations"]), 1, payload["violations"])
            self.assertIn("800x480", payload["violations"][0])


def native_launcher_evidence(commit: str = "a" * 40, artifacts_dir: Path | None = None) -> dict:
    targets_dir = run_all.ROOT / "tools/jsonui_codegen/targets"
    build_id = "launcher-build-001"
    targets = []
    for target in run_all.TARGETS:
        layout_path = f"{target}.layout_dump.txt"
        config_path = f"{target}.build_config.txt"
        env = run_all.parse_target_env(
            (targets_dir / f"{target}.env").read_text(encoding="utf-8").strip(), target,
        )
        if artifacts_dir is None:
            layout_hash, config_hash = "1" * 64, "2" * 64
        else:
            (artifacts_dir / layout_path).write_text(
                "\n".join([
                    "schema=jsonui-native-launcher-layout-dump/1",
                    f"target={target}",
                    f"width_px={env['width_px']}",
                    f"height_px={env['height_px']}",
                    f"density={env['density']}",
                    f"font_scale={env['font_scale']}",
                    f"language={env['language']}",
                    f"theme={env['theme_id']}",
                    "layout_engine=lvgl",
                    f"source_commit={commit}",
                    f"build_id={build_id}",
                    f"0 screen class=lv_obj name=- x=0 y=0 w={env['width_px']} h={env['height_px']} children=1",
                    f"1 screen class=lv_obj name=- x=0 y=0 w={env['width_px']} h={env['height_px']} children=0",
                    f"0 layer_bottom class=lv_obj name=- x=0 y=0 w={env['width_px']} h={env['height_px']} children=0",
                    f"0 layer_top class=lv_obj name=- x=0 y=0 w={env['width_px']} h={env['height_px']} children=0",
                    f"0 layer_sys class=lv_obj name=- x=0 y=0 w={env['width_px']} h={env['height_px']} children=0",
                    "object_count=5",
                ]) + "\n",
                encoding="utf-8",
            )
            (artifacts_dir / config_path).write_text(
                "\n".join([
                    f"target={target}",
                    f"width={env['width_px']}",
                    f"height={env['height_px']}",
                    f"density={env['density']}",
                    f"font_scale={env['font_scale']}",
                    f"language={env['language']}",
                    f"theme={env['theme_id']}",
                    "source=native_mode_b_launcher",
                ]) + "\n",
                encoding="utf-8",
            )
            layout_hash = hashlib.sha256((artifacts_dir / layout_path).read_bytes()).hexdigest()
            config_hash = hashlib.sha256((artifacts_dir / config_path).read_bytes()).hexdigest()
        targets.append({
            "target": target,
            "width_px": env["width_px"],
            "height_px": env["height_px"],
            "layout_dump_sha256": layout_hash,
            "build_config_sha256": config_hash,
            "layout_dump_path": layout_path,
            "build_config_path": config_path,
        })
    return {
        "schema": "jsonui-native-launcher-alignment/1",
        "commit": commit,
        "build_id": build_id,
        "targets": targets,
    }


def target_entry(target: str, *, with_launcher: bool) -> dict:
    width, height = (int(value) for value in target.split("x"))
    environment = {
        "width_px": width,
        "height_px": height,
        "density": 1.0,
        "font_scale": 1.0,
        "language": "en",
        "theme_id": "default",
    }
    artifacts = ["ir.json", "file_list_gen.cmake", "jsonui_app.c", "jsonui_app.h"]
    manifest = [
        {"path": name, "sha256": "e" * 64, "size_bytes": index + 1}
        for index, name in enumerate(artifacts)
    ]
    manifest_hash = hashlib.sha256(
        json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()
    config_hash = run_all.environment_hash(environment)

    def side() -> dict:
        return {
            "build_returncode": 0,
            "build_log": "app-build.log",
            "build_log_sha256": "f" * 64,
            "fixture_sha256": "0" * 64,
            "artifacts": list(artifacts),
            "artifact_manifest": copy.deepcopy(manifest),
            "artifact_manifest_sha256": manifest_hash,
            "ir_environment": dict(environment),
        }

    entry = {
        "target": target,
        "env_sha256": "a" * 64,
        "expected_env_sha256": "a" * 64,
        "config_sha256": config_hash,
        "app": side(),
        "launcher": None,
    }
    if with_launcher:
        entry["launcher"] = side()
        entry["launcher"]["build_log"] = "launcher-build.log"
        entry["launcher"]["fixture_sha256"] = "1" * 64
        entry["launcher"]["config_sha256"] = config_hash
        entry["launcher"]["config_environment_sha256"] = config_hash
        entry["launcher"]["build_config_sha256"] = "2" * 64
    return entry


if __name__ == "__main__":
    unittest.main()
