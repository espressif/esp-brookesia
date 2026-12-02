#!/usr/bin/env python3
"""Reproduce the 6-PoC / 8-IT closed-loop acceptance matrix.

Why a dedicated driver instead of ``run_poc.py --case all``
-----------------------------------------------------------
The fail-closed contracts require *one exact* ``jsonui-host-artifacts/1``
manifest per case (seven distinct artifact sets exist) and *one exact* current
``jsonui-acceptance/1`` device archive per case.  ``--case all`` accepts only a
single ``--host-artifact-manifest`` and a single ``--device-report``, so it can
never satisfy those contracts for all 14 cases.  This driver calls the real
``run_poc.run_case`` once per case with per-case evidence, then aggregates via
``run_poc.aggregate_reports``.  It does not reimplement any gate.

Profiles
--------
* Default (local, authoritative): fresh WASM emcc build, IDF 6.x build-only
  legs, current real-board device archives, all 14 cases.
* ``--skip-wasm-build --skip-idf --skip-device-archives`` (CI): reduced run
  for a headless runner without emcc / ESP-IDF / serial logs.  The reduced run
  is recorded in ``run-metadata.json`` and MUST NOT be presented as the
  authoritative matrix.

Nothing is fabricated: the defect ledger is deliberately absent (human QA
signoff), stale binaries from another commit are rebuilt or rejected, and
missing inputs stay INCOMPLETE.

Exit codes
----------
* ``0``: overall verdict is ``PASS`` (or ``INCOMPLETE`` when ``--allow-incomplete``
  is explicitly passed).
* ``1``: any case or verification prerequisite returned ``FAIL`` (never
  overridden by ``--allow-incomplete``).
* ``2``: overall verdict is ``INCOMPLETE`` (default fail-closed behaviour).

Examples
--------
    # Local authoritative run (requires emcc, ESP-IDF 6.x, host build artifacts)
    python3 tools/verification/closed_loop.py

    # CI reduced run
    python3 tools/verification/closed_loop.py --skip-wasm-build \\
        --skip-idf --skip-device-archives --system-boost --allow-incomplete

    # One case only
    python3 tools/verification/closed_loop.py --case IT-08
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _load(name: str, relative: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


rp = _load("run_poc", "tools/verification/run_poc.py")
ae = _load("archive_evidence", "tools/verification/archive_evidence.py")
cb = _load("capture_board", "tools/verification/capture_board.py")
rag = _load("run_all_gates", "tools/golden/run_all_gates.py")

BUILD_PROVENANCE_SCHEMA = "jsonui-host-build-provenance/1"

COMMIT = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
TREE = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], cwd=ROOT, text=True).strip()

TARGET = {
    "esp32_p4x_function_ev": "1024x600",
    "esp32_s31_korvo1": "800x480",
}
# Both device boards must appear among the IT cases.  Cases with a real current
# device archive are exactly the ones the mixed-lifecycle firmware exercises:
# native App start/stop/home (IT-02), mixed pages (IT-04), 10-round lifecycle
# (IT-08).  The other IT cases stay honestly INCOMPLETE.
IT_BOARDS = {
    "IT-01": "esp32_p4x_function_ev",
    "IT-02": "esp32_s31_korvo1",
    "IT-03": "esp32_s31_korvo1",
    "IT-04": "esp32_p4x_function_ev",
    "IT-05": "esp32_p4x_function_ev",
    "IT-06": "esp32_s31_korvo1",
    "IT-07": "esp32_p4x_function_ev",
    "IT-08": "esp32_s31_korvo1",
}
DEVICE_ARCHIVES = {
    "IT-02": "esp32_s31_korvo1",
    "IT-04": "esp32_p4x_function_ev",
    "IT-08": "esp32_s31_korvo1",
}
WASM_CASES = {"POC-UI-EXPORT", "IT-01"}
LAUNCHER_EVIDENCE_CASES = {"POC-DATA-TARGET", "IT-05"}
T4_GOLDEN_CASES = {"IT-01", "IT-05", "IT-07"}
DEVICE_LIMITATION = (
    "Board console capture from the mixed-lifecycle firmware test; probe-injected "
    "touch, not real-finger; no pixel-level visual evidence; no P5 performance samples."
)
# Cases whose step plan contains a real build-only IDF leg (used to record what
# was actually executed in run-metadata.json instead of merely what was asked).
IDF_CASES = {"POC-UI-EXPORT", "IT-01", "IT-07"}
# Step names that prove an IDF leg or a fresh WASM kernel really ran this round.
IDF_STEP_NAMES = {"idf-build", "template-idf-build"}
WASM_STEP_NAMES = {"wasm-provenance"}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_working_tree_dirty(repo: Path = ROOT) -> bool:
    result = subprocess.run(
        ["git", "status", "--porcelain", "--untracked-files=no"],
        cwd=repo, capture_output=True, text=True, check=False,
    )
    return result.returncode != 0 or bool(result.stdout.strip())


def run(
    command: list[str],
    *,
    env: dict[str, str] | None = None,
    allow_incomplete: bool = False,
    status_sink: list[dict[str, Any]] | None = None,
) -> int:
    """Run a command, preserving the gate's 0/1/2 verdict semantics.

    An aggregate Host gate returning 2 (NO_DATA/SKIP) is INCOMPLETE, not a
    command error: the caller must finish writing this round's reports and let
    the final verdict/exit code decide.  Only a real build failure or gate FAIL
    (rc 1) aborts immediately.
    """
    print("+ " + " ".join(str(item) for item in command), flush=True)
    merged = {**os.environ, **(env or {})}
    completed = subprocess.run(
        [str(item) for item in command], cwd=ROOT, env=merged,
        capture_output=True, text=True, check=False,
    )
    tail = (completed.stdout + completed.stderr).strip().splitlines()[-8:]
    for line in tail:
        print("    " + line, flush=True)
    if completed.returncode != 0:
        if allow_incomplete and completed.returncode == 2:
            if status_sink is not None:
                status_sink.append({
                    "status": "INCOMPLETE",
                    "command": [str(item) for item in command],
                    "returncode": 2,
                    "reason": " | ".join(tail[-4:]) or "Host gate returned INCOMPLETE (2)",
                })
            return 2
        raise SystemExit(f"command failed ({completed.returncode}): {command}")
    return 0


def _compiler_args(args: argparse.Namespace) -> list[str]:
    if args.system_boost:
        return ["--system-boost"]
    return [f"--boost-root={args.boost_root}"]


def _build_config_signature(args: argparse.Namespace) -> dict[str, Any]:
    return {
        "cc": str(args.cc),
        "cxx": str(args.cxx),
        "lvgl_dir": str(Path(args.lvgl_dir).resolve()),
        "lv_conf": str(Path(args.lv_conf).resolve()),
        "system_boost": bool(args.system_boost),
        "boost_root": "" if args.system_boost else str(args.boost_root),
    }


def _stamp_valid(
    stamp_path: Path,
    *,
    commit: str,
    tree: str,
    dirty: bool,
    config: dict[str, Any],
    required_files: list[str],
    repo: Path = ROOT,
    extra: dict[str, Any] | None = None,
) -> bool:
    """True only when a clean-tree build stamp matches current tree, config and file hashes."""
    if dirty or not stamp_path.is_file() or stamp_path.is_symlink():
        return False
    try:
        data = json.loads(stamp_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return False
    if not isinstance(data, dict) or data.get("schema") != BUILD_PROVENANCE_SCHEMA:
        return False
    if data.get("commit") != commit or data.get("tree") != tree or data.get("dirty") is not False:
        return False
    if data.get("config") != config:
        return False
    if extra is not None and data.get("extra") != extra:
        return False
    recorded = data.get("artifacts")
    if not isinstance(recorded, dict):
        return False
    for relative in required_files:
        artifact = repo / relative
        if artifact.is_symlink() or not artifact.is_file():
            return False
        if recorded.get(relative) != sha256(artifact):
            return False
    return True


def _write_stamp(
    stamp_path: Path,
    *,
    commit: str,
    tree: str,
    dirty: bool,
    config: dict[str, Any],
    files: list[str],
    repo: Path = ROOT,
    extra: dict[str, Any] | None = None,
) -> dict[str, str]:
    artifacts: dict[str, str] = {}
    for relative in sorted(set(files)):
        artifact = repo / relative
        if artifact.is_symlink() or not artifact.is_file():
            raise SystemExit(f"expected build artifact missing after build: {artifact}")
        artifacts[relative] = sha256(artifact)
    payload: dict[str, Any] = {
        "schema": BUILD_PROVENANCE_SCHEMA,
        "commit": commit,
        "tree": tree,
        "dirty": dirty,
        "config": config,
        "artifacts": artifacts,
    }
    if extra is not None:
        payload["extra"] = extra
    stamp_path.parent.mkdir(parents=True, exist_ok=True)
    stamp_path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return artifacts


def _build_base_args(args: argparse.Namespace) -> argparse.Namespace:
    """Create the run_poc base namespace preserving caller compiler/Boost/LVGL settings."""
    base = rp._parser().parse_args([])
    base.repo = ROOT.resolve()
    base.cc = args.cc
    base.cxx = args.cxx
    base.boost_root = args.boost_root
    base.system_boost = args.system_boost
    base.lvgl_dir = str(args.lvgl_dir)
    base.lv_conf = Path(args.lv_conf)
    base.t4_golden_build_dir = Path(args.t4_golden_build_dir)
    base.subject_base = args.subject_base
    return base


def _repo_relative(path: Path, repo: Path = ROOT) -> str:
    try:
        return Path(path).resolve().relative_to(Path(repo).resolve()).as_posix()
    except ValueError as error:
        raise ValueError(f"artifact path is outside repository: {path}") from error


def _case_namespace(
    args: argparse.Namespace,
    base: argparse.Namespace,
    case: str,
    evid: Path,
) -> argparse.Namespace:
    """Per-case namespace shared by step planning and execution (single source of truth)."""
    namespace = argparse.Namespace(**vars(base))
    namespace.case = case
    namespace.repo = ROOT.resolve()
    namespace.build_id = COMMIT
    namespace.fixture_manifest = ROOT / "tools/verification/fixtures.yaml"
    namespace.timeout = args.timeout
    namespace.skip_host_build = True
    namespace.defect_ledger = None
    namespace.perf_input = None
    namespace.idf_path = None if args.skip_idf else args.idf_path
    namespace.launcher_native_evidence = evid / "launcher-alignment" / "manifest.json"
    namespace.device_report = None
    namespace.t4_golden_build_dir = args.t4_golden_build_dir
    if case in rp.POC_IDS:
        namespace.board, namespace.target = "host", "host-golden"
    else:
        namespace.board = IT_BOARDS[case]
        namespace.target = TARGET[namespace.board]
    namespace.host_artifact_manifest = None
    return namespace


def _plan_ir_dump_files(
    case_ids: list[str],
    args: argparse.Namespace,
    base: argparse.Namespace,
    evid: Path,
) -> set[str]:
    """Repo-relative IR dumps actually consumed by the selected cases' step plans.

    A cached Host stamp must bind every input its steps will reuse, not only the
    binaries declared in EXPECTED_HOST_ARTIFACTS.  IT-02/IT-03/launcher/mixed
    cases run ``--ir-dump`` scene fixtures, so replacing that dump must
    invalidate the stamp instead of silently reusing the previous run's group.
    """
    consumed: set[str] = set()
    dummy_out = Path(args.out) / "plan"
    for case in case_ids:
        namespace = _case_namespace(args, base, case, evid)
        for step in rp.build_steps(case, namespace, dummy_out):
            command = step.get("command") or []
            for index in range(1, len(command)):
                if command[index - 1] == "--ir-dump":
                    try:
                        consumed.add(_repo_relative(Path(command[index]), ROOT))
                    except ValueError:
                        pass
    return consumed


def _required_artifacts_by_group(
    case_ids: list[str],
    base: argparse.Namespace,
    *,
    extra_files: set[str] | None = None,
) -> tuple[list[str], list[str], list[str]]:
    """Split expected Host artifacts for ``case_ids`` into default-host, super, and wasm groups."""
    default_host: set[str] = set()
    super_host: set[str] = set()
    wasm_files: set[str] = set()
    super_rel = f"{rp.SUPER_BUILD_DIR}/super_startup_runtime_test"
    for case in case_ids:
        for relative in rp.expected_host_artifacts(case, base):
            if relative == super_rel:
                super_host.add(relative)
            elif relative.startswith("build/wasm/"):
                wasm_files.add(relative)
            else:
                default_host.add(relative)
    if set(case_ids) & T4_GOLDEN_CASES:
        default_host.add(rp.IR_DUMP)
    default_host.update(extra_files or set())
    return sorted(default_host), sorted(super_host), sorted(wasm_files)


def ensure_host_prerequisites(
    args: argparse.Namespace,
    evid: Path,
    case_ids: list[str],
    base: argparse.Namespace,
    *,
    dirty: bool,
    prereq_results: list[dict[str, Any]] | None = None,
) -> set[str]:
    """Ensure Host binaries required by ``case_ids`` come from the current source tree.

    Reuses a cached build only when its ``jsonui-host-build-provenance/1`` stamp
    matches the current clean commit/tree, toolchain configuration and on-disk
    file hashes.  Any tree change, dirty worktree, missing stamp, or missing
    Super variant triggers a fresh build.
    """
    config = _build_config_signature(args)
    plan_files = _plan_ir_dump_files(case_ids, args, base, evid)
    default_host_files, super_files, _wasm_files = _required_artifacts_by_group(
        case_ids, base, extra_files=plan_files,
    )
    verified: set[str] = set()

    default_stamp = ROOT / "build/golden/host2/.build-provenance.json"
    super_stamp = ROOT / rp.SUPER_BUILD_DIR / ".build-provenance.json"
    needs_default = bool(default_host_files) or "POC-BASE" in case_ids
    needs_super = bool(super_files)

    default_ok = (
        not args.rebuild
        and needs_default
        and _stamp_valid(
            default_stamp,
            commit=COMMIT,
            tree=TREE,
            dirty=dirty,
            config=config,
            required_files=default_host_files,
        )
    )
    super_ok = (
        not args.rebuild
        and needs_super
        and _stamp_valid(
            super_stamp,
            commit=COMMIT,
            tree=TREE,
            dirty=dirty,
            config=config,
            required_files=super_files,
        )
    )

    if needs_default and not default_ok:
        command = [
            sys.executable, "tools/golden/run_all_gates.py",
            "--cc", args.cc, "--cxx", args.cxx,
            *_compiler_args(args),
            "--lvgl-dir", str(args.lvgl_dir),
            "--lv-conf", str(args.lv_conf),
            "--subject-base", args.subject_base,
        ]
        if needs_super and not super_ok:
            command.append("--super-startup")
        # run_all_gates.py returns 2 for NO_DATA/SKIP.  That is an INCOMPLETE
        # prerequisite, not a build crash: keep going and let the final verdict
        # (and --allow-incomplete) decide the exit code.
        gate_rc = run(command, allow_incomplete=True, status_sink=prereq_results)
        all_default_files, _all_super, _all_wasm = _required_artifacts_by_group(
            list(rp.CASE_IDS), base,
        )
        stamp_files = sorted(set(default_host_files) | {
            rel for rel in all_default_files if (ROOT / rel).is_file() and not (ROOT / rel).is_symlink()
        })
        # An INCOMPLETE gate must not be laundered into a reusable stamp: skip
        # signing so the next run re-runs the gate and per-case provenance stays
        # INCOMPLETE for this round.
        if stamp_files and gate_rc == 0:
            _write_stamp(
                default_stamp,
                commit=COMMIT,
                tree=TREE,
                dirty=dirty,
                config=config,
                files=stamp_files,
            )
            verified.update(stamp_files)
        if needs_super and not super_ok:
            if gate_rc == 0:
                _write_stamp(
                    super_stamp,
                    commit=COMMIT,
                    tree=TREE,
                    dirty=dirty,
                    config=config,
                    files=super_files,
                )
                verified.update(super_files)
            super_ok = True
    elif default_ok:
        verified.update(default_host_files)

    if needs_super and not super_ok:
        cmake_compiler = [
            f"-DCMAKE_C_COMPILER={args.cc}",
            f"-DCMAKE_CXX_COMPILER={args.cxx}",
        ]
        cmake_boost = [] if args.system_boost else [f"-DBOOST_ROOT={args.boost_root}"]
        for cmd in rag.super_startup_commands(
            cmake_compiler, cmake_boost, str(args.lvgl_dir), str(args.lv_conf), build=True,
        ):
            run(cmd)
        _write_stamp(
            super_stamp,
            commit=COMMIT,
            tree=TREE,
            dirty=dirty,
            config=config,
            files=super_files,
        )
        verified.update(super_files)
    elif super_ok:
        verified.update(super_files)

    if set(case_ids) & LAUNCHER_EVIDENCE_CASES:
        launcher_rel = "build/native_launcher_evidence/native_launcher_evidence"
        launcher_stamp = ROOT / "build/native_launcher_evidence/.build-provenance.json"
        launcher_ok = (
            not args.rebuild
            and _stamp_valid(
                launcher_stamp,
                commit=COMMIT,
                tree=TREE,
                dirty=dirty,
                config=config,
                required_files=[launcher_rel],
            )
        )
        if not launcher_ok:
            configure = [
                "cmake", "-S", "tools/verification/launcher_alignment",
                "-B", "build/native_launcher_evidence",
                "-DCMAKE_BUILD_TYPE=Release",
                f"-DCMAKE_C_COMPILER={args.cc}",
                f"-DCMAKE_CXX_COMPILER={args.cxx}",
                f"-DBROOKESIA_LVGL_DIR={args.lvgl_dir}",
            ]
            if not args.system_boost:
                configure.append(f"-DBOOST_ROOT={args.boost_root}")
            run(configure)
            run(["cmake", "--build", "build/native_launcher_evidence", "-j6"])
            _write_stamp(
                launcher_stamp,
                commit=COMMIT,
                tree=TREE,
                dirty=dirty,
                config=config,
                files=[launcher_rel],
            )
        verified.add(launcher_rel)

    return verified


def rebuild_wasm(args: argparse.Namespace) -> set[str]:
    """Fresh emcc kernel, or the pinned dump site on a runner without emcc."""
    if args.skip_wasm_build:
        run(["bash", "tools/wasm/build.sh", "--stage-dump"])
        # Prebuilt WASM binaries were not compiled from the current source tree;
        # do not mark them as source-verified for commit/tree provenance.
        return set()
    env = {"BROOKESIA_WASM_LVGL_DIR": str(args.lvgl_dir)}
    if not args.system_boost:
        env["BROOKESIA_WASM_BOOST_INCLUDE"] = str(Path(args.boost_root) / "include")
    run(["bash", "tools/wasm/build.sh"], env=env)
    return {"build/wasm/web/jsonui_wasm.js", "build/wasm/web/jsonui_wasm.wasm"}


def generate_launcher_manifest(evid: Path) -> None:
    out = evid / "launcher-alignment"
    run([
        sys.executable,
        "tools/verification/launcher_alignment/generate_evidence.py",
        "--binary", ROOT / "build/native_launcher_evidence/native_launcher_evidence",
        "--outdir", out,
        "--probe-rounds", "10",
        "--probe-config", "1024x600",
    ])


def _artifact_builder_hint(relative: str) -> str:
    if relative.startswith(f"{rp.SUPER_BUILD_DIR}/"):
        return "run_all_gates.py --super-startup (Super=ON variant)"
    if relative.startswith("build/wasm/"):
        return "tools/wasm/build.sh (fresh WASM build; skipped under --skip-wasm-build)"
    if relative.startswith("build/tools/jsonui_codegen_host/"):
        return "run_all_gates.py (jsonui_ir_dump host build)"
    return "run_all_gates.py (default host golden build)"


def generate_host_artifact_manifests(
    base: argparse.Namespace,
    evid: Path,
    case_ids: list[str],
    verified_paths: set[str],
    *,
    dirty: bool = False,
) -> dict[str, Path]:
    """Return only the manifests written *this* round.

    A same-HEAD rerun with a dirty tree skips writing but must not consume a
    stale manifest left in the shared evidence directory from a clean run.
    """
    out = evid / "host-artifacts"
    out.mkdir(parents=True, exist_ok=True)
    written: dict[str, Path] = {}
    for case in case_ids:
        paths = rp.expected_host_artifacts(case, base)
        if not paths:
            continue  # IT-07 has no expected Host artifacts; gate returns PASS.
        missing = []
        unverified = []
        entries = []
        for relative in paths:
            artifact = ROOT / relative
            if artifact.is_symlink() or not artifact.is_file():
                missing.append(f"{relative} (produced by {_artifact_builder_hint(relative)})")
            elif relative not in verified_paths:
                unverified.append(f"{relative} (source provenance not verified: {_artifact_builder_hint(relative)})")
            else:
                entries.append({"path": relative, "sha256": sha256(artifact)})
        if missing:
            raise SystemExit(
                f"host artifact(s) missing for {case}: " + "; ".join(missing)
            )
        if dirty:
            print(
                f"host-artifact manifest omitted for {case} (stays INCOMPLETE): "
                "working tree has uncommitted changes and cannot be bound to HEAD^{tree}",
                flush=True,
            )
            continue
        if unverified:
            print(
                f"host-artifact manifest omitted for {case} (stays INCOMPLETE): "
                + "; ".join(unverified),
                flush=True,
            )
            continue
        payload = {
            "schema": "jsonui-host-artifacts/1",
            "commit": COMMIT,
            "tree": TREE,
            "artifacts": entries,
        }
        manifest_path = out / f"{case}.json"
        manifest_path.write_text(
            json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )
        written[case] = manifest_path
    print(f"host-artifact manifests: {len(written)}/{len(case_ids)} cases", flush=True)
    return written


def _load_capture_metadata(
    log_path: Path,
    meta_override: Path | None,
) -> tuple[dict[str, Any] | None, str | None, str]:
    """Load and validate a ``jsonui-device-capture/1`` metadata sidecar.

    Returns ``(metadata, status_override, reason)`` where ``status_override`` is
    ``"FAIL"`` on tampering/corruption, ``"INCOMPLETE"`` when identity metadata
    is absent or incomplete, and ``None`` when valid.
    """
    meta_path = meta_override or cb.default_metadata_path(log_path)
    if meta_path.is_symlink():
        return None, "FAIL", f"capture metadata is a symlink: {meta_path}"
    if not meta_path.is_file():
        return None, "INCOMPLETE", (
            f"missing capture provenance sidecar {meta_path}; "
            "capture_board.py --board <board> --commit <40-hex> is required"
        )
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return None, "FAIL", f"invalid capture metadata {meta_path}: {error}"
    if not isinstance(data, dict) or data.get("schema") != cb.CAPTURE_META_SCHEMA:
        return None, "FAIL", f"capture metadata schema must be {cb.CAPTURE_META_SCHEMA!r}"
    for key in ("board", "commit", "build_id", "log_sha256"):
        if not isinstance(data.get(key), str) or not data[key].strip():
            return None, "INCOMPLETE", f"capture metadata missing required field {key!r}"
    if not cb.COMMIT_RE.fullmatch(data["commit"]):
        return None, "FAIL", f"capture metadata commit is malformed: {data['commit']!r}"
    identity_status = data.get("firmware_identity_status")
    if identity_status not in {"MATCH", "MISMATCH", "MISSING"}:
        return None, "INCOMPLETE", (
            "capture metadata has no verified firmware boot identity; "
            "capture_board.py must bind the observed commit/build id/board/target"
        )
    if identity_status != "MATCH":
        detail = "; ".join(data.get("identity_mismatches") or []) or "no boot identity in the log"
        return None, "INCOMPLETE", (
            f"capture firmware identity {identity_status}: {detail}; "
            "refusing to attribute this console log to the requested firmware build"
        )
    if data.get("observed_board") and data["observed_board"] != data["board"]:
        return None, "FAIL", "observed firmware board does not match capture metadata"
    if data.get("observed_target") and data.get("target") and data["observed_target"] != data["target"]:
        return None, "FAIL", "observed firmware target does not match capture metadata"
    # The archive must re-check that the identity belongs to this exact capture
    # session and physical board: the sidecar alone is not enough.
    if not data.get("observed_firmware_commit"):
        return None, "INCOMPLETE", (
            "capture metadata has no observed firmware identity for this boot; "
            "a flashing receipt from another capture cannot substitute for it"
        )
    if data.get("observed_firmware_commit") != data["commit"]:
        return None, "FAIL", "observed firmware commit does not match capture metadata commit"
    actual_sha = sha256(log_path)
    if data["log_sha256"] != actual_sha:
        return None, "FAIL", (
            f"capture log SHA-256 mismatch for {log_path}: "
            f"metadata={data['log_sha256']} actual={actual_sha}"
        )
    if data.get("session_log_sha256") not in (None, actual_sha):
        return None, "FAIL", "capture session log SHA-256 does not match this log"
    if data.get("flash_receipt_sha256") and data.get("flash_receipt_log_sha256") != actual_sha:
        return None, "FAIL", (
            "flashing receipt is bound to a different capture log; "
            "refusing to attribute this console log to that receipt"
        )
    return data, None, ""


def _verify_existing_device_archive(
    manifest: Path,
    *,
    binding_line: str,
    normalized_classes: list[str],
    touch_mode: str,
    raw_result: str,
    case: str,
    board: str,
) -> None:
    """Validate a pre-existing write-once archive before it may be reused."""
    if manifest.is_symlink() or not manifest.is_file():
        raise SystemExit(
            f"device archive {case}@{board} FAILED: expected archive manifest missing: {manifest}"
        )
    try:
        existing = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        existing = {}
    reuse_ok = (
        binding_line in (existing.get("limitations") or [])
        and existing.get("evidence_classes") == normalized_classes
        and existing.get("touch_mode") == touch_mode
        and existing.get("raw_result") == raw_result
    )
    if not reuse_ok:
        raise SystemExit(
            f"device archive {case}@{board} FAILED: existing archive does not "
            f"match this round's capture binding: {manifest}"
        )


def generate_device_archives(
    evid: Path,
    logs: dict[str, Path | None],
    metas: dict[str, Path | None] | None = None,
    *,
    fixture_manifest: Path = ROOT / "tools/verification/fixtures.yaml",
    commit: str = COMMIT,
    cases: list[str] | None = None,
) -> dict[str, Path]:
    """Archive real-board console logs using their recorded firmware identity and verdict.

    Never stamps the current HEAD commit or ``PASS`` onto a log lacking verified
    capture identity/verdict.  Logs captured from an older firmware commit keep
    their original commit and are archived with the ``historical`` class, so the
    current-HEAD run stays honestly ``INCOMPLETE``.
    """
    staged = evid / "staged-logs"
    staged.mkdir(parents=True, exist_ok=True)
    metas = metas or {}
    fixture_hash = sha256(fixture_manifest) if fixture_manifest.is_file() else None
    reports: dict[str, Path] = {}
    selected = cases if cases is not None else list(DEVICE_ARCHIVES)
    for case in selected:
        if case not in DEVICE_ARCHIVES:
            continue
        board = DEVICE_ARCHIVES[case]
        source = logs.get(board)
        if source is None:
            print(f"device archive {case}@{board}: no console log supplied (stays INCOMPLETE)", flush=True)
            continue
        if source.is_symlink():
            raise SystemExit(f"refusing symlink console log for {case}@{board}: {source}")
        if not source.is_file():
            print(f"device archive {case}@{board}: console log missing ({source}); stays INCOMPLETE", flush=True)
            continue

        meta, meta_err_status, meta_reason = _load_capture_metadata(source, metas.get(board))
        if meta_err_status == "FAIL":
            raise SystemExit(f"device archive {case}@{board} FAILED: {meta_reason}")
        if meta_err_status == "INCOMPLETE" or meta is None:
            print(f"device archive {case}@{board}: {meta_reason} (stays INCOMPLETE)", flush=True)
            continue
        if meta["board"] != board:
            raise SystemExit(
                f"device archive {case}@{board} FAILED: capture metadata board "
                f"{meta['board']!r} does not match expected {board!r}"
            )

        # Read the console log exactly once into an immutable snapshot.  Every
        # hash, identity check, verdict and archive input is derived from these
        # bytes, so a second concurrent capture cannot swap the file between
        # the check and the archival write.
        source_bytes = source.read_bytes()
        log_sha = hashlib.sha256(source_bytes).hexdigest()
        log_text = source_bytes.decode("utf-8", errors="replace")
        evaluation = cb.evaluate_capture_log(log_text)
        if meta["log_sha256"] != log_sha or meta.get("session_log_sha256") not in (None, log_sha):
            raise SystemExit(
                f"device archive {case}@{board} FAILED: capture log changed between "
                "the sidecar check and this round's immutable snapshot"
            )
        # Re-verify the FULL firmware identity parsed from the archived bytes,
        # not just the verdict string: a swapped log that still says PASS but
        # carries another build's boot identity must be rejected.
        rec_commit = meta["commit"]
        rec_build_id = meta["build_id"]
        rec_target = meta.get("target") or TARGET[board]
        snapshot_identity = {
            "commit": evaluation.get("observed_firmware_commit"),
            "build_id": evaluation.get("observed_build_id"),
            "board": evaluation.get("observed_board"),
            "target": evaluation.get("observed_target"),
        }
        meta_identity = {
            "commit": meta.get("observed_firmware_commit"),
            "build_id": meta.get("observed_build_id"),
            "board": meta.get("observed_board"),
            "target": meta.get("observed_target"),
        }
        expected_identity = {
            "commit": rec_commit, "build_id": rec_build_id,
            "board": board, "target": rec_target,
        }
        for key, expected in expected_identity.items():
            if snapshot_identity[key] != expected or snapshot_identity[key] != meta_identity[key]:
                raise SystemExit(
                    f"device archive {case}@{board} FAILED: archived console log firmware "
                    f"{key}={snapshot_identity[key]!r} does not match the sidecar identity "
                    f"{meta_identity[key]!r} / requested {expected!r}"
                )
        recorded_verdict = meta.get("capture_verdict")
        if recorded_verdict is not None and recorded_verdict not in {"PASS", "FAIL", "INCOMPLETE"}:
            raise SystemExit(
                f"device archive {case}@{board} FAILED: invalid capture_verdict {recorded_verdict!r}"
            )
        if recorded_verdict == "FAIL" or evaluation["result"] == "FAIL":
            raw_result = "FAIL"
        elif recorded_verdict == "PASS" and evaluation["result"] != "PASS":
            raise SystemExit(
                f"device archive {case}@{board} FAILED: capture metadata claims PASS "
                f"but log evaluation is {evaluation['result']} ({evaluation['reason']})"
            )
        elif evaluation["result"] == "PASS" and recorded_verdict in (None, "PASS"):
            raw_result = "PASS"
        else:
            raw_result = "SKIP"

        # The observed (firmware-emitted) board/target must match the archive's
        # claim; a capture from another board/resolution cannot be attributed.
        if meta.get("observed_board") and meta["observed_board"] != board:
            raise SystemExit(
                f"device archive {case}@{board} FAILED: observed firmware board "
                f"{meta['observed_board']!r} does not match {board!r}"
            )
        if meta.get("observed_target") and meta["observed_target"] != rec_target:
            raise SystemExit(
                f"device archive {case}@{board} FAILED: observed firmware target "
                f"{meta['observed_target']!r} does not match {rec_target!r}"
            )
        classes = list(meta.get("evidence_classes") or ["real-board", "probe-injected"])
        matches_current = (rec_commit == commit and rec_build_id == commit)
        limitations = [DEVICE_LIMITATION]
        if not matches_current:
            if "historical" not in classes:
                classes.append("historical")
            limitations.append(
                f"Historical capture from firmware commit={rec_commit} build_id={rec_build_id}; "
                f"does not match current HEAD {commit}."
            )
        if evaluation["reason"]:
            limitations.append(f"capture evaluation: {evaluation['reason']}")
        # Normalize the evidence classes up front and bind them (plus the touch
        # mode they imply) to the archive reuse key.  Re-classifying the same
        # bytes from live evidence to historical must produce its own archive
        # with an INCOMPLETE verdict instead of reusing the old PASS.
        try:
            normalized_classes, _class_incomplete = ae.normalize_evidence_classes(
                classes, case_id=case, board=board,
            )
        except ValueError as error:
            print(
                f"device archive {case}@{board}: invalid evidence classes {classes!r} "
                f"({error}); stays INCOMPLETE",
                flush=True,
            )
            continue
        touch_mode = ae.touch_mode_for(normalized_classes)
        label = f"{case}-lifecycle-console.log"

        # Bind this write-once archive to the immutable log bytes, the verified
        # capture identity, the normalized provenance and the verdict.  A later
        # recapture with a different log/verdict/classes gets its own archive.
        binding = {
            "schema": "jsonui-capture-binding/1",
            "log_sha256": log_sha,
            "capture_commit": rec_commit,
            "build_id": rec_build_id,
            "board": board,
            "target": rec_target,
            "observed_firmware_commit": meta.get("observed_firmware_commit"),
            "firmware_identity_status": meta.get("firmware_identity_status"),
            "capture_verdict": meta.get("capture_verdict"),
            "evaluation_result": evaluation["result"],
            "result": raw_result,
            "evidence_classes": normalized_classes,
            "touch_mode": touch_mode,
            "fixture_sha256": fixture_hash,
        }
        binding_line = "capture-binding/1 " + json.dumps(binding, sort_keys=True, ensure_ascii=False)
        limitations.append(binding_line)
        run_key = hashlib.sha256(binding_line.encode("utf-8")).hexdigest()[:12]
        out_root = evid / "device" / "runs" / run_key
        manifest = out_root / case / rec_commit / board / rec_target / "manifest.yaml"
        archived_log = manifest.parent / label
        archive_check = dict(
            binding_line=binding_line,
            normalized_classes=normalized_classes,
            touch_mode=touch_mode,
            raw_result=raw_result,
            case=case,
            board=board,
        )
        need_write = True
        if manifest.is_file():
            _verify_existing_device_archive(manifest, **archive_check)
            need_write = False
        if need_write:
            # Every execution gets a PRIVATE staging file.  Two rounds reusing
            # the same valid capture share the same run_key; a shared file
            # would be truncated by the second write_bytes() before the first
            # archive read it, publishing a 0-byte log with a PASS manifest.
            snapshot_dir = staged / "runs" / run_key / f"attempt-{uuid.uuid4().hex[:12]}"
            snapshot_dir.mkdir(parents=True, exist_ok=True)
            snapshot = snapshot_dir / label
            snapshot.write_bytes(source_bytes)
            # Check the actual staged bytes BEFORE publishing the write-once
            # archive directory.
            if hashlib.sha256(snapshot.read_bytes()).hexdigest() != log_sha:
                raise SystemExit(
                    f"device archive {case}@{board} FAILED: staged console log does not "
                    "match this round's capture binding hash"
                )
            try:
                ae.archive_evidence(
                    case_id=case,
                    commit=rec_commit,
                    board=board,
                    target=rec_target,
                    build_id=rec_build_id,
                    result=raw_result,
                    inputs=[snapshot],
                    out_root=out_root,
                    fixture_manifest=fixture_manifest,
                    evidence_classes=classes,
                    limitations=limitations,
                )
            except FileExistsError:
                # A concurrent round with the same key finished first: read
                # back and verify the completed archive, then reuse it.
                _verify_existing_device_archive(manifest, **archive_check)
        if not manifest.is_file():
            raise SystemExit(f"archive manifest not written: {manifest}")
        # Re-verify that the archived log is exactly this round's snapshot;
        # archive-internal hash consistency alone cannot prove that.
        if archived_log.is_symlink() or not archived_log.is_file() or sha256(archived_log) != log_sha:
            raise SystemExit(
                f"device archive {case}@{board} FAILED: archived console log does not "
                "match this round's capture binding hash"
            )
        checked = ae.validate_archive(
            manifest,
            case_id=case,
            commit=rec_commit,
            board=board,
            target=rec_target,
            build_id=rec_build_id,
            expected_fixture_sha256=fixture_hash,
        )
        if not matches_current:
            print(
                f"device archive {case}@{board}: archived historical capture "
                f"(commit={rec_commit[:12]}, status={checked['status']}); "
                f"current HEAD {commit[:12]} stays INCOMPLETE",
                flush=True,
            )
            continue
        if checked["status"] == "FAIL" and raw_result != "FAIL":
            raise SystemExit(f"archive {case} failed re-verification: {checked['reason']}")
        reports[case] = manifest
        print(
            f"device archive {case}@{board}: verified (status={checked['status']})",
            flush=True,
        )
    return reports


def prepare_t4_golden(
    args: argparse.Namespace,
    evid: Path,
    *,
    dirty: bool,
) -> None:
    """Build jsonui_golden_control_center in a dedicated build variant.

    The target is not part of the aggregate gate's SAMPLES, so a separate
    configure/build keeps it available even after ``run_all_gates.py``
    reconfigures the default host build.  Always regenerates and rebuilds when
    the source tree, toolchain config or ``jsonui_ir_dump`` hash changed.
    """
    config = _build_config_signature(args)
    ir_dump = ROOT / rp.IR_DUMP
    if not ir_dump.is_file():
        raise SystemExit(f"T4 golden prerequisite missing: {ir_dump}")
    ir_dump_sha = sha256(ir_dump)
    t4_build = Path(args.t4_golden_build_dir)
    t4_bin = t4_build / "jsonui_golden_control_center"
    generated = ROOT / "build/generated/control_center"
    t4_stamp = t4_build / ".build-provenance.json"

    required_files = [
        "build/generated/control_center/file_list_gen.cmake",
        "build/generated/control_center/ir.json",
    ]
    try:
        t4_bin_rel = t4_bin.resolve().relative_to(ROOT.resolve()).as_posix()
        required_files.append(t4_bin_rel)
    except ValueError:
        t4_bin_rel = ""

    if (
        not args.rebuild
        and t4_bin_rel
        and _stamp_valid(
            t4_stamp,
            commit=COMMIT,
            tree=TREE,
            dirty=dirty,
            config=config,
            required_files=required_files,
            extra={"ir_dump_sha256": ir_dump_sha},
        )
    ):
        return

    sys.path.insert(0, str(ROOT / "tools/jsonui_library"))
    import check_golden as cg

    doc_path = evid / "t4" / "control_center_doc.json"
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_text(json.dumps(cg.build_document()), encoding="utf-8")
    if generated.exists():
        shutil.rmtree(generated)
    cg.generate(
        doc_path, generated,
        ir_dump,
        "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
    )
    command = [
        "cmake", "-S", "tools/golden/host", "-B", str(t4_build),
        "-DCMAKE_BUILD_TYPE=Release",
        f"-DCMAKE_C_COMPILER={args.cc}",
        f"-DCMAKE_CXX_COMPILER={args.cxx}",
        f"-DBROOKESIA_GOLDEN_LVGL_DIR={args.lvgl_dir}",
        f"-DBROOKESIA_GOLDEN_LV_CONF={args.lv_conf}",
        "-DBROOKESIA_GOLDEN_SAMPLES=control_center",
    ]
    if not args.system_boost:
        command.append(f"-DBOOST_ROOT={args.boost_root}")
    run(command)
    run(["cmake", "--build", str(t4_build), "-j6", "--target", "jsonui_golden_control_center"])
    if t4_bin_rel:
        _write_stamp(
            t4_stamp,
            commit=COMMIT,
            tree=TREE,
            dirty=dirty,
            config=config,
            files=required_files,
            extra={"ir_dump_sha256": ir_dump_sha},
        )


def exit_code_for_verdict(verdict: str, *, allow_incomplete: bool = False) -> int:
    """Propagate overall verdict to CLI exit code (FAIL is always 1)."""
    if verdict == "FAIL":
        return 1
    if verdict == "PASS":
        return 0
    return 0 if allow_incomplete else 2


def subject_gate_command(subject_base: str) -> list[str]:
    """The commit-subject gate command, always bound to the explicit baseline."""
    return [
        sys.executable, "tools/verification/check_commit_subjects.py",
        "--branches", "HEAD", "--base", subject_base, "--require-range",
    ]


def run_subject_gate(args: argparse.Namespace, prereq_results: list[dict[str, Any]]) -> None:
    """Run the subject gate independently of any Host build-cache reuse.

    A run that only selects non-POC-BASE cases can skip the preparation gate
    entirely via a matching build stamp.  That must not skip the range check
    for a newly requested baseline, so the gate is executed unconditionally
    here and its verdict joins this round's prerequisite results.
    """
    run(subject_gate_command(args.subject_base), allow_incomplete=True, status_sink=prereq_results)


def overall_run_verdict(case_verdict: str, prereq_results: list[dict[str, Any]]) -> str:
    """Combine case results with prerequisite gate results (INCOMPLETE dominates PASS)."""
    return rp.overall_status(
        [case_verdict] + [item["status"] for item in prereq_results]
    )


def _observed_steps(
    reports: list[dict[str, Any]], names: set[str],
) -> list[tuple[str, str, str | None]]:
    """(case, step, status) for every step actually recorded in this round's reports."""
    return [
        (str(report.get("case_id")), str(step.get("step")), step.get("status"))
        for report in reports
        for step in (report.get("steps") or [])
        if step.get("step") in names
    ]


def build_run_metadata(
    *,
    commit: str,
    tree: str,
    dirty: bool,
    case_ids: list[str],
    reports: list[dict[str, Any]],
    requested: dict[str, Any],
    device_archive_cases: list[str],
    expected_archive_cases: list[str],
    current_device_evidence_cases: list[str],
    verdict: str,
) -> dict[str, Any]:
    """Derive metadata from the steps actually executed and the expected archives.

    Requesting a leg is not executing it, and *receiving* an archive is not
    *obtaining current device evidence*: a full matrix whose three device
    archives are all historical (INCOMPLETE) must never be `authoritative`.
    """
    full_matrix = len(reports) == len(rp.CASE_IDS) and len(case_ids) == len(rp.CASE_IDS)
    requested_reduced = any(
        requested[key]
        for key in ("skip_wasm_build", "skip_idf", "skip_device_archives")
    )
    idf_steps = _observed_steps(reports, IDF_STEP_NAMES)
    wasm_steps = _observed_steps(reports, WASM_STEP_NAMES)
    idf_legs = bool(idf_steps) and all(status == "PASS" for _c, _s, status in idf_steps)
    fresh_wasm_build = bool(wasm_steps) and all(status == "PASS" for _c, _s, status in wasm_steps)
    # Only cases whose `device-evidence` step actually PASSed this round count
    # as current real-board evidence.  Historical/INCOMPLETE archives are still
    # recorded, but they cannot satisfy the expected evidence set.
    missing_evidence = [
        case for case in expected_archive_cases
        if case not in current_device_evidence_cases
    ]
    device_archives = bool(expected_archive_cases) and not missing_evidence

    missing: list[str] = []
    for case, step, status in idf_steps:
        if status != "PASS":
            missing.append(f"IDF leg {case}/{step} status={status}")
    if not idf_steps and set(case_ids) & IDF_CASES:
        missing.append("IDF build-only legs did not start")
    for case, step, status in wasm_steps:
        if status != "PASS":
            missing.append(f"fresh WASM build {case}/{step} status={status}")
    if not wasm_steps and set(case_ids) & WASM_CASES:
        missing.append("fresh WASM build did not start")
    for case in missing_evidence:
        if case in device_archive_cases:
            missing.append(
                f"current device evidence for {case} not verified "
                "(archive received but INCOMPLETE/historical)"
            )
        else:
            missing.append(f"missing current device archive for {case}")
    if not full_matrix:
        missing.append(f"partial run: {len(reports)}/{len(rp.CASE_IDS)} cases")
    authoritative = (
        not requested_reduced
        and full_matrix
        and fresh_wasm_build
        and idf_legs
        and device_archives
    )
    profile = "authoritative" if authoritative else "reduced"
    if authoritative:
        note = (
            "Authoritative run: fresh WASM, IDF build-only legs and current "
            "real-board archives. release_candidate is still determined by the "
            "gates, never by this driver."
        )
    else:
        note = (
            "Reduced/partial run: "
            + ("; ".join(missing) if missing else "requested reduced profile")
            + ". The booleans below record actual execution, not merely the "
            "configuration that was requested."
        )
    return {
        "schema": "jsonui-closed-loop-run/1",
        "commit": commit,
        "tree": tree,
        "dirty": dirty,
        "profile": profile,
        "scope": "full-matrix" if full_matrix else f"partial-{len(reports)}-of-{len(rp.CASE_IDS)}",
        "cases": case_ids,
        "cases_executed": [item["case_id"] for item in reports],
        "result": verdict,
        "fresh_wasm_build": fresh_wasm_build,
        "idf_legs": idf_legs,
        "device_archives": device_archives,
        "expected_device_archive_cases": list(expected_archive_cases),
        "device_archive_cases": list(device_archive_cases),
        "current_device_evidence_cases": list(current_device_evidence_cases),
        "requested": requested,
        "missing_declared_evidence": missing,
        "note": note,
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--case", action="append", dest="cases",
        help="run only these case ids (repeatable); default: all 14",
    )
    parser.add_argument("--out", type=Path,
                        default=ROOT / "build/verification/closed-loop-final",
                        help="evidence output root")
    parser.add_argument("--idf-path", type=Path,
                        default=Path(os.environ.get("IDF_PATH", "/home/madcow/sdk/test/esp-idf")),
                        help="ESP-IDF 6.x root for build-only legs")
    parser.add_argument("--skip-idf", action="store_true",
                        help="do not pass --idf-path (IDF legs stay INCOMPLETE)")
    parser.add_argument("--skip-wasm-build", action="store_true",
                        help="stage the pinned WASM dump instead of a fresh emcc build")
    parser.add_argument("--skip-device-archives", action="store_true",
                        help="do not supply current device archives (device legs stay INCOMPLETE)")
    parser.add_argument(
        "--p4-log", type=Path, default=None,
        help="console capture log for esp32_p4x_function_ev (requires <log>.meta.json or --p4-meta)",
    )
    parser.add_argument("--p4-meta", type=Path, default=None,
                        help="explicit jsonui-device-capture/1 metadata sidecar for --p4-log")
    parser.add_argument(
        "--s31-log", type=Path, default=None,
        help="console capture log for esp32_s31_korvo1 (requires <log>.meta.json or --s31-meta)",
    )
    parser.add_argument("--s31-meta", type=Path, default=None,
                        help="explicit jsonui-device-capture/1 metadata sidecar for --s31-log")
    parser.add_argument("--t4-golden-build-dir", type=Path,
                        default=ROOT / "build/golden/host2-t4")
    parser.add_argument("--lvgl-dir", type=Path,
                        default=ROOT.parent / "esp-brookesia-toolkit/simulator/components/lvgl")
    parser.add_argument("--lv-conf", type=Path,
                        default=ROOT / "tools/golden/host/lv_conf.h")
    parser.add_argument("--cc", default="gcc-13")
    parser.add_argument("--cxx", default="g++-13")
    parser.add_argument("--boost-root", default="/opt/boost-1.87")
    parser.add_argument("--system-boost", action="store_true",
                        help="use the system Boost instead of --boost-root")
    parser.add_argument("--rebuild", action="store_true",
                        help="force rebuilding host prerequisites even if clean provenance stamps match")
    parser.add_argument(
        "--allow-incomplete", action="store_true",
        help="exit 0 when the overall verdict is INCOMPLETE (FAIL still exits 1)",
    )
    parser.add_argument(
        "--subject-base", default="master",
        help="explicit baseline ref/SHA forwarded to the commit-subject gate "
             "(CI passes the PR target SHA instead of relying on shallow history)",
    )
    parser.add_argument("--timeout", type=int, default=1800)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    case_ids = args.cases or list(rp.CASE_IDS)
    unknown = [c for c in case_ids if c not in rp.CASE_IDS]
    if unknown:
        raise SystemExit(f"unknown case ids: {unknown}")

    evid = ROOT / "build/verification/closed-loop" / COMMIT[:12]
    evid.mkdir(parents=True, exist_ok=True)
    dirty = is_working_tree_dirty(ROOT)

    reduced = args.skip_wasm_build or args.skip_idf or args.skip_device_archives
    print(f"closed-loop HEAD={COMMIT} tree={TREE} dirty={dirty} requested="
          f"{'reduced (CI)' if reduced else 'authoritative (local)'}", flush=True)

    if not args.skip_idf and not args.idf_path.joinpath("export.sh").is_file():
        raise SystemExit(f"ESP-IDF export.sh missing: {args.idf_path}; "
                         "pass --skip-idf on a runner without ESP-IDF")

    base = _build_base_args(args)
    prereq_results: list[dict[str, Any]] = []
    # Always verify the commit-subject range with the explicit baseline, even
    # when a cached Host stamp lets the preparation gate be skipped entirely.
    run_subject_gate(args, prereq_results)
    verified_paths = ensure_host_prerequisites(
        args, evid, case_ids, base, dirty=dirty, prereq_results=prereq_results,
    )
    if set(case_ids) & WASM_CASES:
        verified_paths.update(rebuild_wasm(args))
    if set(case_ids) & LAUNCHER_EVIDENCE_CASES:
        generate_launcher_manifest(evid)
    if set(case_ids) & T4_GOLDEN_CASES:
        prepare_t4_golden(args, evid, dirty=dirty)

    # Only manifests written in this round may be consumed; a stale manifest in
    # the shared evidence directory from a previous same-HEAD run is ignored.
    host_manifests = generate_host_artifact_manifests(
        base, evid, case_ids, verified_paths, dirty=dirty,
    )

    logs = {
        "esp32_p4x_function_ev": args.p4_log,
        "esp32_s31_korvo1": args.s31_log,
    }
    metas = {
        "esp32_p4x_function_ev": args.p4_meta,
        "esp32_s31_korvo1": args.s31_meta,
    }
    device_reports = (
        {} if args.skip_device_archives
        else generate_device_archives(evid, logs, metas, cases=case_ids)
    )
    expected_archive_cases = sorted(set(DEVICE_ARCHIVES) & set(case_ids))

    args.out.mkdir(parents=True, exist_ok=True)
    reports = []
    for case in case_ids:
        case_args = _case_namespace(args, base, case, evid)
        case_args.device_report = device_reports.get(case)
        case_args.host_artifact_manifest = host_manifests.get(case)
        out = args.out / case / COMMIT[:12] / case_args.board / case_args.target
        if out.exists() and any(out.iterdir()):
            raise SystemExit(f"refusing to overwrite non-empty evidence dir: {out}")
        report = rp.run_case(case, case_args, out)
        reports.append(report)
        print(f"{case}: {report['result']} ({out})", flush=True)

    summary: dict[str, Any] | None = None
    if len(reports) == len(rp.CASE_IDS):
        summary = rp.aggregate_reports(reports)
        case_verdict = summary["result"]
    else:
        case_verdict = rp.overall_status([item["result"] for item in reports])

    # A prerequisite Host gate INCOMPLETE (rc 2) must reach this round's report
    # and final exit code instead of aborting before reports are written.
    prereq_verdict = (
        rp.overall_status([item["status"] for item in prereq_results])
        if prereq_results else "PASS"
    )
    verdict = overall_run_verdict(case_verdict, prereq_results)
    prereq_reasons = [item["reason"] for item in prereq_results]
    if prereq_results:
        (args.out / "prerequisites.json").write_text(
            json.dumps({
                "schema": "jsonui-closed-loop-prerequisites/1",
                "verdict": prereq_verdict,
                "results": prereq_results,
            }, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    if summary is not None:
        summary["result"] = verdict
        if verdict != "PASS":
            summary["release_candidate"] = False
        if prereq_results:
            summary["prerequisite_gates"] = {
                "verdict": prereq_verdict,
                "reasons": prereq_reasons,
            }
        if prereq_verdict != "PASS":
            summary["limitations"] = list(summary.get("limitations") or []) + [
                f"prerequisite Host gate {prereq_verdict}: " + "; ".join(prereq_reasons)
            ]
        (args.out / "summary.json").write_text(
            json.dumps(summary, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        (args.out / "acceptance_matrix.md").write_text(
            rp.render_acceptance_matrix(summary), encoding="utf-8"
        )
        print(
            f"result={verdict} counts={summary['counts']} "
            f"release_candidate={summary['release_candidate']}",
            flush=True,
        )
    else:
        print(
            f"partial run: {len(reports)} cases; verdict={verdict}; no aggregate summary written",
            flush=True,
        )

    metadata = build_run_metadata(
        commit=COMMIT,
        tree=TREE,
        dirty=dirty,
        case_ids=case_ids,
        reports=reports,
        requested={
            "skip_wasm_build": args.skip_wasm_build,
            "skip_idf": args.skip_idf,
            "skip_device_archives": args.skip_device_archives,
            "allow_incomplete": args.allow_incomplete,
            "subject_base": args.subject_base,
        },
        device_archive_cases=sorted(device_reports),
        expected_archive_cases=expected_archive_cases,
        current_device_evidence_cases=[
            str(report["case_id"])
            for report in reports
            if any(
                step.get("step") == "device-evidence" and step.get("status") == "PASS"
                for step in (report.get("steps") or [])
            )
        ],
        verdict=verdict,
    )
    (args.out / "run-metadata.json").write_text(
        json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )

    code = exit_code_for_verdict(verdict, allow_incomplete=args.allow_incomplete)
    if verdict == "INCOMPLETE" and args.allow_incomplete:
        print(
            "exit code overridden to 0 by --allow-incomplete (verdict remains INCOMPLETE, not PASS)",
            flush=True,
        )
    return code


if __name__ == "__main__":
    raise SystemExit(main())
