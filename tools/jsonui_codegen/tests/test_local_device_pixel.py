#!/usr/bin/env python3
"""Pure tests for merging local device capture payloads (no hardware needed)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "verification"))

import run_local_device_pixel  # noqa: E402
from run_local_device_pixel import merge_capture, validate_wasm_dir  # noqa: E402


FAKE_HEAD_SHA = "1234567890abcdef1234567890abcdef12345678"


def stage_fake_wasm_site(
    wasm_dir: Path,
    samples: list[str],
    *,
    provenance: dict | None = None,
    write_provenance: bool = True,
) -> Path:
    wasm_dir.mkdir(parents=True, exist_ok=True)
    for name in ("jsonui_wasm.js", "jsonui_wasm.wasm", "dump.html", "dump.js"):
        (wasm_dir / name).write_text("ok", encoding="utf-8")
    for sample in samples:
        sample_root = wasm_dir / "samples" / sample / "root.json"
        sample_root.parent.mkdir(parents=True, exist_ok=True)
        sample_root.write_text('{"version":"0.1.1"}', encoding="utf-8")
    if write_provenance:
        payload = provenance if provenance is not None else {
            "schema": "wasm-build-provenance/1",
            "source": "fresh-build",
            "commit": FAKE_HEAD_SHA[:9],
            "status": "built",
        }
        (wasm_dir / "build-provenance.json").write_text(
            json.dumps(payload, indent=2) + "\n", encoding="utf-8"
        )
    return wasm_dir


def write_capture(directory: Path, sample: str, tree=None, frame=None,
                  unavailable: str | None = None) -> None:
    (directory / f"{sample}_dump.json").write_text(
        json.dumps({sample: tree if tree is not None else {"id": sample}}), encoding="utf-8",
    )
    payload: dict = {"schema": "jsonui-device-frame/1", "samples": {}}
    if frame is not None:
        payload["samples"][sample] = frame
    if unavailable is not None:
        payload["unavailable"] = {sample: unavailable}
    (directory / f"{sample}_frame.json").write_text(
        json.dumps(payload), encoding="utf-8",
    )


class MergeCaptureTests(unittest.TestCase):
    def test_merges_multiple_samples(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_capture(root, "hello", {"id": "h"},
                          {"width": 320, "height": 480, "format": "rgb565",
                           "bytes": 8, "data": "AAAAAAAA"})
            write_capture(root, "form", {"id": "f"},
                          {"width": 320, "height": 480, "format": "rgb565",
                           "bytes": 8, "data": "BBBBBBBB"})
            trees, frames = merge_capture(root, ["hello", "form"])
            self.assertEqual(trees["schema"], "jsonui-device-dump/1")
            self.assertEqual(sorted(trees["samples"]), ["form", "hello"])
            self.assertEqual(frames["schema"], "jsonui-device-frame/1")
            self.assertEqual(frames["samples"]["hello"]["data"], "AAAAAAAA")
            self.assertNotIn("unavailable", frames)

    def test_unavailable_frame_is_preserved(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_capture(root, "hello", unavailable="real-panel")
            _, frames = merge_capture(root, ["hello"])
            self.assertEqual(frames["samples"], {})
            self.assertEqual(frames["unavailable"], {"hello": "real-panel"})

    def test_missing_files_fail_fast(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaises(FileNotFoundError):
                merge_capture(root, ["hello"])
            write_capture(root, "hello")
            (root / "hello_frame.json").unlink()
            with self.assertRaises(FileNotFoundError):
                merge_capture(root, ["hello"])

    def test_missing_tree_for_sample_fails(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "hello_dump.json").write_text('{"other": {}}', encoding="utf-8")
            (root / "hello_frame.json").write_text(
                json.dumps({"samples": {"hello": {"data": "AAAA"}}}), encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                merge_capture(root, ["hello"])

    def test_nested_samples_form_is_accepted(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "hello_dump.json").write_text(
                json.dumps({"samples": {"hello": {"id": "h"}}}), encoding="utf-8",
            )
            (root / "hello_frame.json").write_text(
                json.dumps({"samples": {"hello": {"data": "AAAA"}}}), encoding="utf-8",
            )
            trees, _ = merge_capture(root, ["hello"])
            self.assertEqual(trees["samples"]["hello"], {"id": "h"})


class LocalDevicePixelCliTests(unittest.TestCase):
    def test_frames_only_uses_default_staged_wasm_dir_and_skips_capture(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frames_dir = root / "frames"
            frames_dir.mkdir()
            write_capture(
                frames_dir,
                "hello",
                {"id": "h"},
                {"width": 2, "height": 2, "format": "rgb565", "bytes": 8, "data": "AAAAAAAA"},
            )
            default_wasm = stage_fake_wasm_site(root / "build_wasm_web", ["hello"])
            report_path = root / "report.json"

            fake_proc = mock.Mock(returncode=0, stdout="[PASS] device hello pixel_diff=0/4\nALL PASS\n", stderr="")
            with mock.patch.object(run_local_device_pixel, "DEFAULT_WASM_DIR", default_wasm), \
                 mock.patch.object(run_local_device_pixel, "current_repo_commit", return_value=FAKE_HEAD_SHA), \
                 mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc) as run_mock:
                rc = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--report", str(report_path),
                    ]
                )
            self.assertEqual(rc, 0)
            cmd = run_mock.call_args[0][0]
            self.assertIn("--wasm-dir", cmd)
            self.assertEqual(cmd[cmd.index("--wasm-dir") + 1], str(default_wasm.resolve()))
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "PASS")
            self.assertTrue(report["wasm_provenance"]["commit_matches"])

    def test_custom_wasm_dir_override_is_forwarded(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frames_dir = root / "frames"
            frames_dir.mkdir()
            write_capture(
                frames_dir,
                "form",
                {"id": "f"},
                {"width": 2, "height": 2, "format": "rgb565", "bytes": 8, "data": "AAAAAAAA"},
            )
            custom_wasm = stage_fake_wasm_site(root / "custom_wasm", ["form"])
            report_path = root / "report.json"
            fake_proc = mock.Mock(returncode=0, stdout="ALL PASS\n", stderr="")
            with mock.patch.object(run_local_device_pixel, "current_repo_commit", return_value=FAKE_HEAD_SHA), \
                 mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc) as run_mock:
                rc = run_local_device_pixel.main(
                    [
                        "--samples", "form",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(custom_wasm),
                        "--report", str(report_path),
                    ]
                )
            self.assertEqual(rc, 0)
            cmd = run_mock.call_args[0][0]
            self.assertEqual(cmd[cmd.index("--wasm-dir") + 1], str(custom_wasm.resolve()))

    def test_missing_wasm_sample_fails_before_capture(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            incomplete_wasm = stage_fake_wasm_site(root / "incomplete_wasm", ["hello"])
            report_path = root / "report.json"
            with self.assertRaises(FileNotFoundError):
                validate_wasm_dir(incomplete_wasm, ["hello", "form"])
            with mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")):
                rc = run_local_device_pixel.main(
                    [
                        "--samples", "hello,form",
                        "--frames-dir", str(root / "frames"),
                        "--wasm-dir", str(incomplete_wasm),
                        "--report", str(report_path),
                    ]
                )
            self.assertEqual(rc, 1)
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "FAIL")

    def test_docstring_recompare_example_includes_frames_only(self) -> None:
        doc = run_local_device_pixel.__doc__ or ""
        self.assertIn("--frames-only", doc)

    def test_prebuilt_wasm_keeps_overall_status_incomplete_even_when_comparison_passes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frames_dir = root / "frames"
            frames_dir.mkdir()
            write_capture(
                frames_dir,
                "hello",
                {"id": "h"},
                {"width": 2, "height": 2, "format": "rgb565", "bytes": 8, "data": "AAAAAAAA"},
            )
            prebuilt_wasm = stage_fake_wasm_site(
                root / "prebuilt_wasm",
                ["hello"],
                provenance={
                    "schema": "wasm-build-provenance/1",
                    "source": "prebuilt",
                    "pinned_from": "esp-brookesia-toolkit feat/ui-studio 65aeab0",
                    "status": "INCOMPLETE",
                },
            )
            report_path = root / "prebuilt_report.json"
            fake_proc = mock.Mock(returncode=0, stdout="[PASS] device hello pixel_diff=0/4\nALL PASS\n", stderr="")
            with mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc):
                rc = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(prebuilt_wasm),
                        "--report", str(report_path),
                    ]
                )
            self.assertEqual(rc, 1)
            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertEqual(report["comparison"]["exit"], 0)
            self.assertEqual(report["wasm_provenance"]["source"], "prebuilt")
            self.assertFalse(report["wasm_provenance"]["complete"])

            # A custom --wasm-dir without build-provenance.json must also stay
            # INCOMPLETE and record its unknown provenance in the report.
            untracked_wasm = stage_fake_wasm_site(
                root / "untracked_wasm",
                ["hello"],
                write_provenance=False,
            )
            report_untracked = root / "untracked_report.json"
            with mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc):
                rc_u = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(untracked_wasm),
                        "--report", str(report_untracked),
                    ]
                )
            self.assertEqual(rc_u, 1)
            report_u = json.loads(report_untracked.read_text(encoding="utf-8"))
            self.assertEqual(report_u["status"], "INCOMPLETE")
            self.assertEqual(report_u["wasm_dir"], str(untracked_wasm.resolve()))
            self.assertEqual(report_u["wasm_provenance"]["source"], "unknown")
            self.assertFalse(report_u["wasm_provenance"]["present"])

    def test_fresh_build_requires_matching_current_head_commit(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frames_dir = root / "frames"
            frames_dir.mkdir()
            write_capture(
                frames_dir,
                "hello",
                {"id": "h"},
                {"width": 2, "height": 2, "format": "rgb565", "bytes": 8, "data": "AAAAAAAA"},
            )
            fake_proc = mock.Mock(returncode=0, stdout="[PASS] device hello pixel_diff=0/4\nALL PASS\n", stderr="")

            # 1. Stale commit (previous commit SHA) must stay INCOMPLETE even when
            #    comparison exits 0.
            stale_wasm = stage_fake_wasm_site(
                root / "stale_wasm",
                ["hello"],
                provenance={
                    "schema": "wasm-build-provenance/1",
                    "source": "fresh-build",
                    "commit": "deadbeef1",
                    "status": "built",
                },
            )
            stale_report = root / "stale_report.json"
            with mock.patch.object(run_local_device_pixel, "current_repo_commit", return_value=FAKE_HEAD_SHA), \
                 mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc):
                rc_stale = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(stale_wasm),
                        "--report", str(stale_report),
                    ]
                )
            self.assertEqual(rc_stale, 1)
            rep_stale = json.loads(stale_report.read_text(encoding="utf-8"))
            self.assertEqual(rep_stale["status"], "INCOMPLETE")
            self.assertEqual(rep_stale["comparison"]["exit"], 0)
            self.assertFalse(rep_stale["wasm_provenance"]["commit_matches"])
            self.assertFalse(rep_stale["wasm_provenance"]["complete"])

            # 2. Missing/unknown commit or unresolvable HEAD must stay INCOMPLETE.
            unknown_commit_wasm = stage_fake_wasm_site(
                root / "unknown_commit_wasm",
                ["hello"],
                provenance={
                    "schema": "wasm-build-provenance/1",
                    "source": "fresh-build",
                    "commit": "unknown",
                    "status": "built",
                },
            )
            unknown_report = root / "unknown_commit_report.json"
            with mock.patch.object(run_local_device_pixel, "current_repo_commit", return_value=FAKE_HEAD_SHA), \
                 mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc):
                rc_unk = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(unknown_commit_wasm),
                        "--report", str(unknown_report),
                    ]
                )
            self.assertEqual(rc_unk, 1)
            self.assertEqual(json.loads(unknown_report.read_text(encoding="utf-8"))["status"], "INCOMPLETE")

            # 3. Matching short SHA (7 chars) against current HEAD returns PASS.
            matching_wasm = stage_fake_wasm_site(
                root / "matching_wasm",
                ["hello"],
                provenance={
                    "schema": "wasm-build-provenance/1",
                    "source": "fresh-build",
                    "commit": FAKE_HEAD_SHA[:7],
                    "status": "built",
                },
            )
            ok_report = root / "ok_report.json"
            with mock.patch.object(run_local_device_pixel, "current_repo_commit", return_value=FAKE_HEAD_SHA), \
                 mock.patch.object(run_local_device_pixel, "capture", side_effect=AssertionError("capture must not run")), \
                 mock.patch.object(run_local_device_pixel.subprocess, "run", return_value=fake_proc):
                rc_ok = run_local_device_pixel.main(
                    [
                        "--samples", "hello",
                        "--frames-dir", str(frames_dir),
                        "--frames-only",
                        "--wasm-dir", str(matching_wasm),
                        "--report", str(ok_report),
                    ]
                )
            self.assertEqual(rc_ok, 0)
            rep_ok = json.loads(ok_report.read_text(encoding="utf-8"))
            self.assertEqual(rep_ok["status"], "PASS")
            self.assertTrue(rep_ok["wasm_provenance"]["commit_matches"])
            self.assertTrue(rep_ok["wasm_provenance"]["complete"])

    def test_default_samples_define_explicit_dump_tree_and_validate_capture_samples(self) -> None:
        default_samples = [
            item.strip()
            for item in run_local_device_pixel.DEFAULT_SAMPLES.split(",")
            if item.strip()
        ]
        # Every default sample must pass pre-build capture validation.
        run_local_device_pixel.validate_capture_samples(default_samples)
        # Specifically verify `form/interactions.json` dumps BEFORE mutating the screen via click.
        form_scenario = json.loads(
            (ROOT / "tools" / "jsonui_codegen" / "samples" / "form" / "interactions.json")
            .read_text(encoding="utf-8")
        )
        step_types = [step["type"] for step in form_scenario["steps"]]
        self.assertIn("dumpTree", step_types)
        self.assertLess(step_types.index("dumpTree"), step_types.index("click"))

        # Verify producer -> serial parser -> merge chain for all default samples:
        # exporting each default sample emits StepType::DumpTree in interaction_scenarios.h.
        import base64

        from jsonui_codegen.export_project import export_project  # noqa: E402
        sys.path.insert(0, str(ROOT / "tools" / "verification"))
        import device_dump  # noqa: E402

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            capture_dir = tmp_root / "capture"
            payload = bytes(range(8))
            encoded = base64.b64encode(payload).decode("ascii")
            for sample in default_samples:
                proj = tmp_root / f"proj_{sample}"
                export_project(
                    ROOT / "tools" / "jsonui_codegen" / "samples" / sample / "root.json",
                    proj,
                    name=sample,
                    board="esp32_s31_korvo1",
                    repo=ROOT,
                )
                header = (proj / "idf" / "main" / "interaction_scenarios.h").read_text(encoding="utf-8")
                self.assertIn("StepType::DumpTree", header, f"{sample} missing StepType::DumpTree")
                serial_lines = [
                    device_dump.BEGIN_MARKER,
                    '{"type":"obj","x":0,"y":0,"w":2,"h":2,"children":[]}',
                    device_dump.END_MARKER,
                    f"{device_dump.FRAME_BEGIN_MARKER} width=2 height=2 format=rgb565 bytes=8",
                    f"FRAME:{encoded}",
                    device_dump.FRAME_END_MARKER,
                    f"INTERACTION_PASS sample={sample}",
                ]
                rc = device_dump.process_session(
                    serial_lines,
                    sample=sample,
                    out=capture_dir / f"{sample}_dump.json",
                    frame_out=capture_dir / f"{sample}_frame.json",
                    require_frame=True,
                    expect_pass=True,
                )
                self.assertEqual(rc, 0)
            trees, frames = run_local_device_pixel.merge_capture(capture_dir, default_samples)
            self.assertEqual(sorted(trees["samples"]), sorted(default_samples))
            self.assertEqual(sorted(frames["samples"]), sorted(default_samples))

        # Validation rejects missing scenario or scenario lacking dumpTree before build/flash.
        with tempfile.TemporaryDirectory() as tmp:
            samples_dir = Path(tmp)
            (samples_dir / "no_scenario").mkdir()
            (samples_dir / "no_scenario" / "root.json").write_text("{}", encoding="utf-8")
            with self.assertRaises(FileNotFoundError):
                run_local_device_pixel.validate_capture_samples(["no_scenario"], samples_dir=samples_dir)

            (samples_dir / "no_dump").mkdir()
            (samples_dir / "no_dump" / "root.json").write_text("{}", encoding="utf-8")
            (samples_dir / "no_dump" / "interactions.json").write_text(
                json.dumps({"version": "interaction-scenario/1", "sample": "no_dump", "steps": []}),
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                run_local_device_pixel.validate_capture_samples(["no_dump"], samples_dir=samples_dir)

    def test_rejects_empty_samples_argument_across_runners(self) -> None:
        sys.path.insert(0, str(ROOT / "tools" / "wasm"))
        sys.path.insert(0, str(ROOT / "tools" / "golden"))
        import check_three_way  # noqa: E402
        import run_device_interactions  # noqa: E402

        for bad in ("", "   ", ",", " , , "):
            with self.assertRaises(SystemExit) as ctx_pixel:
                run_local_device_pixel.main(["--samples", bad, "--frames-only"])
            self.assertEqual(ctx_pixel.exception.code, 2)

            with self.assertRaises(SystemExit) as ctx_three:
                check_three_way.main(["--samples", bad])
            self.assertEqual(ctx_three.exception.code, 2)

            with self.assertRaises(SystemExit) as ctx_inter:
                run_device_interactions.main(["--samples", bad])
            self.assertEqual(ctx_inter.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
