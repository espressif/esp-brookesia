#!/usr/bin/env python3
"""One-command local hardware check for the device pixel parity leg.

This is a *local* tool: it does not upload anything, needs no CI runner and is
not wired into the verification ladder. For each sample it exports a project,
builds the interaction firmware on the golden-size virtual display
(``JSONUI_INTERACTION_VIRTUAL=1``), flashes an attached board, captures the
LVGL tree + RGB565 frame over the serial console, merges the per-sample
payloads and finally runs the existing three-way gate with both device legs
required.

Examples:

    # Full local run on an attached ESP32-S31-Korvo1
    python3 tools/verification/run_local_device_pixel.py \
        --samples hello,form --idf-path /path/to/esp-idf

    # Re-run only the comparison from a previous capture (skips build, flash,
    # and serial capture; also used for negative testing after mutating a frame)
    python3 tools/verification/run_local_device_pixel.py \
        --samples hello,form --frames-dir build/device/local-pixel --frames-only
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))

SAMPLES_DIR = ROOT / "tools" / "jsonui_codegen" / "samples"
DEFAULT_SAMPLES = "hello,form"
DEFAULT_WASM_DIR = ROOT / "build" / "wasm" / "web"
BOARD_TARGETS = {"esp32_s31_korvo1": "esp32s31", "esp32_p4x_function_ev": "esp32p4"}


def current_repo_commit(repo_root: Path = ROOT) -> str | None:
    """Return the full lowercase Git HEAD SHA for ``repo_root``, or None."""
    try:
        result = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    if result.returncode != 0:
        return None
    sha = result.stdout.strip().lower()
    if len(sha) < 7 or any(ch not in "0123456789abcdef" for ch in sha):
        return None
    return sha


def commit_matches_head(recorded_commit: object, head_commit: str | None) -> bool:
    """Verify a provenance commit (short or full SHA) matches ``head_commit``."""
    if not isinstance(recorded_commit, str) or not head_commit:
        return False
    recorded = recorded_commit.strip().lower()
    expected = head_commit.strip().lower()
    if len(recorded) < 7 or len(recorded) > len(expected):
        return False
    if any(ch not in "0123456789abcdef" for ch in recorded):
        return False
    return expected.startswith(recorded)


def inspect_wasm_provenance(
    wasm_dir: Path,
    *,
    expected_commit: str | None = None,
) -> dict:
    """Read WASM build provenance and classify whether evidence is complete.

    Only a fresh local emcc build (``source == "fresh-build"`` and
    ``status == "built"``) whose recorded ``commit`` matches the repository's
    current ``HEAD`` provides complete three-way acceptance evidence. Prebuilt
    fixtures (``build.sh --stage-dump`` or ``tools/wasm/web``), sites from an
    older/unknown commit, and sites without valid provenance may still run
    comparisons, but the overall acceptance status must remain ``INCOMPLETE``.
    """
    wasm_resolved = wasm_dir.resolve()
    provenance_path = wasm_resolved / "build-provenance.json"
    head_commit = expected_commit if expected_commit is not None else current_repo_commit()
    if not provenance_path.is_file():
        is_pinned_web = wasm_resolved == (ROOT / "tools" / "wasm" / "web").resolve()
        return {
            "wasm_dir": str(wasm_resolved),
            "provenance_file": str(provenance_path),
            "present": False,
            "source": "prebuilt" if is_pinned_web else "unknown",
            "expected_commit": head_commit,
            "commit_matches": False,
            "status": "INCOMPLETE",
            "complete": False,
            "note": (
                "pinned prebuilt kernel directory; rebuild with tools/wasm/build.sh "
                "for complete acceptance evidence"
                if is_pinned_web
                else "build-provenance.json missing; cannot verify current-commit WASM build"
            ),
        }
    try:
        data = json.loads(provenance_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        return {
            "wasm_dir": str(wasm_resolved),
            "provenance_file": str(provenance_path),
            "present": True,
            "source": "invalid",
            "expected_commit": head_commit,
            "commit_matches": False,
            "status": "INCOMPLETE",
            "complete": False,
            "note": f"unreadable build-provenance.json: {error}",
        }
    if not isinstance(data, dict):
        return {
            "wasm_dir": str(wasm_resolved),
            "provenance_file": str(provenance_path),
            "present": True,
            "source": "invalid",
            "expected_commit": head_commit,
            "commit_matches": False,
            "status": "INCOMPLETE",
            "complete": False,
            "note": "build-provenance.json must be a JSON object",
        }
    source = str(data.get("source") or "unknown")
    prov_status = str(data.get("status") or "INCOMPLETE")
    recorded_commit = data.get("commit")
    matched = commit_matches_head(recorded_commit, head_commit)
    complete = source == "fresh-build" and prov_status == "built" and matched
    info = {
        "wasm_dir": str(wasm_resolved),
        "provenance_file": str(provenance_path),
        "present": True,
        "source": source,
        "expected_commit": head_commit,
        "commit_matches": matched,
        "status": prov_status if complete else "INCOMPLETE",
        "complete": complete,
    }
    for key in ("schema", "commit", "pinned_from", "note"):
        if key in data:
            info[key] = data[key]
    if source == "fresh-build" and prov_status == "built" and not matched:
        if not head_commit:
            info["note"] = "unable to determine repository HEAD commit; marking provenance INCOMPLETE"
        elif not recorded_commit or str(recorded_commit).strip().lower() == "unknown":
            info["note"] = (
                f"build-provenance.json missing valid commit (expected {head_commit[:12]}); "
                "rebuild with tools/wasm/build.sh"
            )
        else:
            info["note"] = (
                f"stale WASM build commit {recorded_commit!r} does not match current HEAD "
                f"{head_commit[:12]}; rebuild with tools/wasm/build.sh"
            )
    return info


def validate_wasm_dir(
    wasm_dir: Path,
    samples: list[str],
    *,
    expected_commit: str | None = None,
) -> dict:
    """Verify the staged WASM dump site contains the kernel, entry, and samples."""
    required = [
        wasm_dir / "jsonui_wasm.js",
        wasm_dir / "jsonui_wasm.wasm",
        wasm_dir / "dump.html",
        wasm_dir / "dump.js",
    ]
    for sample in samples:
        required.append(wasm_dir / "samples" / sample / "root.json")
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        raise FileNotFoundError(
            f"missing wasm dump artifacts in {wasm_dir}: {', '.join(missing)}; "
            "run tools/wasm/build.sh (or --stage-dump) or pass --wasm-dir"
        )
    return inspect_wasm_provenance(wasm_dir, expected_commit=expected_commit)


def validate_capture_samples(samples: list[str], samples_dir: Path = SAMPLES_DIR) -> None:
    """Verify each sample to be built/captured defines an explicit dumpTree step.

    The device pixel gate runs with ``--require-frame --expect-pass``; checking
    the scenario script up front prevents spending minutes building and flashing
    a sample whose interaction scenario cannot emit the required tree/frame
    evidence.
    """
    for sample in samples:
        sample_dir = samples_dir / sample
        doc_path = sample_dir / "root.json"
        if not doc_path.is_file():
            raise FileNotFoundError(f"missing sample document: {doc_path}")
        scenario_path = sample_dir / "interactions.json"
        if not scenario_path.is_file():
            scenario_path = sample_dir / "recording.json"
        if not scenario_path.is_file():
            raise FileNotFoundError(
                f"sample {sample!r} has no interactions.json/recording.json in {sample_dir}; "
                "device pixel capture requires an interaction scenario with a dumpTree step"
            )
        try:
            scenario = json.loads(scenario_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise ValueError(f"invalid scenario {scenario_path}: {error}") from error
        steps = scenario.get("steps") if isinstance(scenario, dict) else None
        has_dump = isinstance(steps, list) and any(
            isinstance(step, dict) and step.get("type") == "dumpTree"
            for step in steps
        )
        if not has_dump:
            raise ValueError(
                f"sample {sample!r} scenario {scenario_path} has no 'dumpTree' step; "
                "add a dumpTree capture point matching the host golden state"
            )


def merge_capture(work_dir: Path, samples: list[str]) -> tuple[dict, dict]:
    """Merge per-sample dump/frame files into the three-way gate's format."""
    trees: dict = {}
    frames: dict = {}
    unavailable: dict = {}
    for sample in samples:
        dump_path = work_dir / f"{sample}_dump.json"
        frame_path = work_dir / f"{sample}_frame.json"
        if not dump_path.is_file():
            raise FileNotFoundError(f"missing device tree capture: {dump_path}")
        if not frame_path.is_file():
            raise FileNotFoundError(f"missing device frame capture: {frame_path}")
        dump = json.loads(dump_path.read_text(encoding="utf-8"))
        tree = dump.get("samples", dump).get(sample) if isinstance(dump, dict) else None
        if tree is None:
            raise ValueError(f"{dump_path}: no tree for {sample}")
        trees[sample] = tree
        payload = json.loads(frame_path.read_text(encoding="utf-8"))
        entry = payload.get("samples", {}).get(sample)
        if not isinstance(entry, dict) or not entry.get("data"):
            unavailable[sample] = payload.get("unavailable", {}).get(
                sample, "frame markers missing",
            )
        else:
            frames[sample] = entry
    document: dict = {"schema": "jsonui-device-frame/1", "samples": frames}
    if unavailable:
        document["unavailable"] = unavailable
    return {"schema": "jsonui-device-dump/1", "samples": trees}, document


def idf_env(idf_path: str | None) -> str:
    if not idf_path:
        raise RuntimeError("--idf-path (or IDF_PATH) is required to build/flash firmware")
    export = Path(idf_path) / "export.sh"
    if not export.is_file():
        raise RuntimeError(f"ESP-IDF export.sh not found: {export}")
    return f"source {shlex.quote(str(export))} >/dev/null 2>&1 && "


def run_step(name: str, command: list[str] | str, cwd: Path | None = None) -> None:
    print(f"--- {name}", flush=True)
    env = os.environ.copy()
    codegen = str(ROOT / "tools" / "jsonui_codegen")
    env["PYTHONPATH"] = codegen + (os.pathsep + env["PYTHONPATH"]
                                   if env.get("PYTHONPATH") else "")
    if isinstance(command, str):
        result = subprocess.run(["bash", "-lc", command], cwd=cwd, env=env, check=False)
    else:
        result = subprocess.run(command, cwd=cwd, env=env, check=False)
    if result.returncode != 0:
        raise RuntimeError(f"{name} failed (exit {result.returncode})")


def seed_components(project: Path, sample: str) -> int:
    """Copy missing managed components from an already-built export.

    A freshly exported project makes the IDF component manager refresh its
    global cache, which some sandboxes block as a bulk deletion. Reusing the
    local copies from an existing build is a pure copy (never a delete) and
    keeps the offline build reproducible.
    """
    destination = project / "idf" / "managed_components"
    destination.mkdir(parents=True, exist_ok=True)
    candidates = [
        ROOT / "build" / "export" / f"e4b2_{sample}_s31" / "idf" / "managed_components",
        ROOT / "build" / "export" / "device-interactions" / sample / "idf"
        / "managed_components",
    ]
    copied = 0
    for source in candidates:
        if not source.is_dir() or source == destination:
            continue
        for entry in sorted(source.iterdir()):
            target = destination / entry.name
            if target.exists():
                continue
            shutil.copytree(entry, target, symlinks=True)
            copied += 1
    return copied


def capture(args: argparse.Namespace, samples: list[str], work_dir: Path) -> None:
    export_root = Path(args.export_root).resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    env_prefix = idf_env(args.idf_path) if not (args.skip_build and args.skip_flash) else ""
    target = BOARD_TARGETS.get(args.board, "esp32s31")
    for sample in samples:
        project = Path(args.project_root).resolve() if args.project_root else export_root / sample
        if args.project_root:
            print(f"    reusing existing project {project}", flush=True)
            build_script = project / "build-interaction.sh"
            if not build_script.is_file() or "JSONUI_INTERACTION_VIRTUAL" not in build_script.read_text(
                    encoding="utf-8"):
                raise RuntimeError(
                    f"{project}/build-interaction.sh does not support the virtual "
                    "display flag; regenerate the exported project first",
                )
        elif not (project / "build-interaction.sh").is_file():
            run_step(
                f"export {sample}",
                [sys.executable, "-m", "jsonui_codegen", "export",
                 "--doc", str(SAMPLES_DIR / sample / "root.json"),
                 "--out", str(project), "--name", sample,
                 "--board", args.board, "--force"],
                cwd=ROOT,
            )
        copied = seed_components(project, sample)
        if copied:
            print(f"    seeded {copied} managed component(s) from an existing export",
                  flush=True)
        if not args.skip_build:
            run_step(
                f"build virtual firmware {sample}",
                f"{env_prefix}JSONUI_INTERACTION_VIRTUAL=1 "
                f"IDF_TARGET={shlex.quote(target)} BOARD={shlex.quote(args.board)} "
                "./build-interaction.sh",
                cwd=project,
            )
        if not args.skip_flash:
            run_step(
                f"flash {sample}",
                f"{env_prefix}PORT={shlex.quote(args.port)} "
                f"IDF_TARGET={shlex.quote(target)} BOARD={shlex.quote(args.board)} "
                "./flash-interaction.sh",
                cwd=project,
            )
        run_step(
            f"capture {sample}",
            [sys.executable, "tools/verification/device_dump.py",
             "--port", args.port, "--sample", sample,
             "--out", str(work_dir / f"{sample}_dump.json"),
             "--frame-out", str(work_dir / f"{sample}_frame.json"),
             "--require-frame", "--expect-pass",
             "--timeout", str(args.capture_timeout),
             "--log", str(work_dir / f"{sample}.log")],
            cwd=ROOT,
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", default=DEFAULT_SAMPLES)
    parser.add_argument("--board", default="esp32_s31_korvo1")
    parser.add_argument("--port", default="/dev/ttyUSB0")
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH"))
    parser.add_argument("--export-root", default="build/export/local-device-pixel")
    parser.add_argument(
        "--project-root",
        help="reuse one already-exported project with a warm build/component cache "
             "(single sample only); skips export and component seeding",
    )
    parser.add_argument("--frames-dir", default="build/device/local-pixel",
                        help="directory holding <sample>_dump.json/_frame.json")
    parser.add_argument("--frames-only", action="store_true",
                        help="skip build/flash/capture and compare existing frames")
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument("--skip-flash", action="store_true")
    parser.add_argument("--capture-timeout", type=float, default=180.0)
    parser.add_argument("--host-build", default=str(ROOT / "build" / "golden" / "host2"))
    parser.add_argument(
        "--wasm-dir",
        default=str(DEFAULT_WASM_DIR),
        help="staged WASM dump site directory (default: build/wasm/web from tools/wasm/build.sh)",
    )
    parser.add_argument("--report", default="build/verification/local-device-pixel.json")
    args = parser.parse_args(argv)

    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    if not samples:
        parser.error("--samples must specify at least one sample")
    if args.project_root and len(samples) != 1:
        parser.error("--project-root requires exactly one sample")
    work_dir = Path(args.frames_dir).resolve()
    wasm_dir = Path(args.wasm_dir).resolve()
    steps: list[dict] = []
    failure = ""
    wasm_provenance = inspect_wasm_provenance(wasm_dir)

    try:
        wasm_provenance = validate_wasm_dir(wasm_dir, samples)
        if not args.frames_only:
            if not args.project_root:
                validate_capture_samples(samples)
            capture(args, samples, work_dir)
            steps.append({"step": "capture", "status": "PASS", "samples": samples})
        trees, frames = merge_capture(work_dir, samples)
        trees_path = work_dir / "device_trees.json"
        frames_path = work_dir / "device_frames.json"
        trees_path.write_text(json.dumps(trees, indent=2, sort_keys=True) + "\n",
                              encoding="utf-8")
        frames_path.write_text(json.dumps(frames, indent=2, sort_keys=True) + "\n",
                               encoding="utf-8")
        steps.append({"step": "merge", "status": "PASS",
                      "trees": len(trees["samples"]), "frames": len(frames["samples"])})
    except (FileNotFoundError, ValueError, RuntimeError, OSError) as error:
        failure = str(error)
        steps.append({"step": "capture/merge", "status": "FAIL", "reason": failure})

    comparison = None
    if not failure:
        result = subprocess.run(
            [sys.executable, "tools/wasm/check_three_way.py",
             "--samples", ",".join(samples),
             "--host-build", args.host_build,
             "--wasm-dir", str(wasm_dir),
             "--device-dump", str(work_dir / "device_trees.json"),
             "--device-frame", str(work_dir / "device_frames.json"),
             "--require-device-pixel", "--require-device"],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )
        output = result.stdout + result.stderr
        pixel_lines = [line for line in output.splitlines() if " pixel" in line]
        tree_lines = [line for line in output.splitlines() if "device " in line and "tree_diffs" in line]
        comparison = {
            "exit": result.returncode,
            "pixel": pixel_lines,
            "tree": tree_lines,
            "tail": output.strip().splitlines()[-4:],
        }
        steps.append({"step": "three-way device legs",
                      "status": "PASS" if result.returncode == 0 else "FAIL",
                      "pixel": pixel_lines, "tree": tree_lines})
        print("\n".join(tree_lines + pixel_lines), flush=True)
        print(output.strip().splitlines()[-1] if output.strip() else "", flush=True)

    if failure or not comparison or comparison["exit"] != 0:
        status = "FAIL"
    elif not wasm_provenance["complete"]:
        status = "INCOMPLETE"
    else:
        status = "PASS"
    report = {
        "schema": "jsonui-local-device-pixel/1",
        "board": args.board,
        "port": args.port,
        "samples": samples,
        "wasm_dir": str(wasm_dir),
        "wasm_provenance": wasm_provenance,
        "steps": steps,
        "comparison": comparison,
        "status": status,
    }
    report_path = Path(args.report).resolve()
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n",
                           encoding="utf-8")
    print(f"local device pixel report: {report_path} ({status})")
    if failure:
        print(f"error: {failure}", file=sys.stderr)
    return 0 if status == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
