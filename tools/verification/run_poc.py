#!/usr/bin/env python3
"""Run the six MVP PoCs and eight core integration cases.

This is an orchestration boundary, not a replacement for A/B/C/D's checks.  It
calls their real scripts/binaries, archives each command log, and fails closed:
return code 2 or a missing prerequisite is INCOMPLETE; core SKIP/N/A never
becomes PASS.  Device legs consume a current ``jsonui-acceptance/1`` archive;
this runner never flashes, resets, or erases a device.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.golden.run_all_gates import HOST_BINARIES, SUPER_BUILD_DIR  # noqa: E402

CASE_IDS = (
    "POC-BASE", "POC-LAUNCHER", "POC-UI-EXPORT", "POC-NATIVE-MIXED",
    "POC-DATA-TARGET", "POC-PERF-NM",
    "IT-01", "IT-02", "IT-03", "IT-04", "IT-05", "IT-06", "IT-07", "IT-08",
)
POC_IDS = CASE_IDS[:6]
IT_IDS = CASE_IDS[6:]
DEVICE_BOARDS = {"esp32_p4x_function_ev", "esp32_s31_korvo1"}
EVIDENCE_CLASSES = {
    "compile", "host", "simulation", "device-build",
    "real-board", "real-finger", "probe-injected", "historical",
}
RUNTIME_CLASSES = {"real-board", "real-finger"}
DEVICE_RUNTIME_CASES = {"IT-02", "IT-03", "IT-04", "IT-06", "IT-07", "IT-08"}
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
# MARS-8 fail-closed defect-ledger / Host artifact provenance contracts.  A
# release candidate must never be derived from a missing ledger or from a
# manifest whose source scope is not bound to this exact commit and tree.
DEFECT_LEDGER_SCHEMA = "jsonui-defect-ledger/1"
HOST_ARTIFACT_SCHEMA = "jsonui-host-artifacts/1"
HOST_BIN = "build/golden/host2/"
IR_DUMP = "build/tools/jsonui_codegen_host/jsonui_ir_dump"
LAUNCHER_ARTIFACTS = (
    HOST_BIN + "app_model_test", HOST_BIN + "jsonui_screen_manager_test",
    HOST_BIN + "jsonui_screen_registry_test", HOST_BIN + "app_model_no_aot_test",
    SUPER_BUILD_DIR + "/super_startup_runtime_test",
)
DATA_ARTIFACTS = (
    HOST_BIN + "jsonui_binding_parity_test", HOST_BIN + "jsonui_resource_test", IR_DUMP,
)
MIXED_ARTIFACTS = (
    HOST_BIN + "app_model_test", HOST_BIN + "jsonui_screen_manager_test",
    HOST_BIN + "jsonui_golden_mixed", HOST_BIN + "app_model_no_aot_test",
    SUPER_BUILD_DIR + "/super_startup_runtime_test",
)
PERF_ARTIFACTS = tuple(
    HOST_BIN + f"aot_only/libjsonui_aot_only_{sample}.a" for sample in (
        "hello", "free_layout", "form", "list", "widgets", "image", "mixed", "font",
        "keyboard_layout", "component_gallery",
    )
)
EXPECTED_HOST_ARTIFACTS = {
    "POC-BASE": (IR_DUMP, *LAUNCHER_ARTIFACTS, *DATA_ARTIFACTS, *MIXED_ARTIFACTS, *PERF_ARTIFACTS),
    "POC-LAUNCHER": LAUNCHER_ARTIFACTS,
    "POC-UI-EXPORT": (
        IR_DUMP,
        *(HOST_BIN + f"jsonui_golden_{sample}" for sample in (
            "hello", "free_layout", "form", "list", "widgets", "mixed",
        )),
        "tools/wasm/web/jsonui_wasm.wasm",
    ),
    "POC-NATIVE-MIXED": MIXED_ARTIFACTS,
    "POC-DATA-TARGET": DATA_ARTIFACTS,
    "POC-PERF-NM": PERF_ARTIFACTS,
    "IT-01": (
        IR_DUMP,
        *(HOST_BIN + f"jsonui_golden_{sample}" for sample in (
            "hello", "free_layout", "form", "list", "widgets", "mixed",
        )),
        "tools/wasm/web/jsonui_wasm.wasm",
    ),
    "IT-02": LAUNCHER_ARTIFACTS,
    "IT-03": LAUNCHER_ARTIFACTS,
    "IT-04": MIXED_ARTIFACTS,
    "IT-05": DATA_ARTIFACTS,
    "IT-06": PERF_ARTIFACTS,
    "IT-07": (),
    "IT-08": LAUNCHER_ARTIFACTS,
}
# A command that exits 0 but still reports missing data must not become PASS.
# This mirrors run_all_gates.py so the per-case runner cannot launder
# NO_DATA/SKIP into a pass just because the underlying tool returned 0.
INCOMPLETE_MARKERS = re.compile(
    r"\[INCOMPLETE\]|\bNO_DATA\b|INCOMPLETE metric|\[SKIP\]|skipped=[1-9]\d*"
)


# These gates already apply the same marker rule to every step they run and
# return nonzero when a leg is INCOMPLETE. Their stdout also echoes contract
# suites' negative cases ("[INCOMPLETE] ...", "NO_DATA"), so re-scanning it here
# would turn a fail-closed gate that returned 0 into a false INCOMPLETE.
# check_three_way.py belongs here too: it returns 0 only when all six host
# runtime/AOT/WASM legs PASS, while its "[SKIP] device ..." lines describe the
# OPTIONAL fourth leg that this host gate deliberately does not run. Its exit
# code is therefore authoritative for the three-way step.
AGGREGATE_GATES = {"run_all_gates.py", "run_all.py", "check_three_way.py"}


def _is_unittest_runner(command: list[str]) -> bool:
    return any(item == "unittest" for item in command[1:3])


def _is_aggregate_gate(command: list[str]) -> bool:
    return any(Path(str(item)).name in AGGREGATE_GATES for item in command[:3])


def reported_missing_data(command: list[str], output: str) -> bool:
    """True when a clean-exiting command still declares missing data.

    Contract unittest suites deliberately print negative-case ``[INCOMPLETE]``
    lines, so only a real skip summary may downgrade them.
    """
    if _is_unittest_runner(command):
        return bool(re.search(r"skipped=[1-9]\d*", output))
    if _is_aggregate_gate(command):
        return False
    return bool(INCOMPLETE_MARKERS.search(output))


def current_commit(repo: Path) -> str:
    result = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True, check=False,
    )
    return result.stdout.strip() if result.returncode == 0 else "unknown"


def current_tree(repo: Path) -> str:
    """Tree hash binding a Host artifact manifest to this exact source tree."""
    result = subprocess.run(
        ["git", "rev-parse", "HEAD^{tree}"], cwd=repo, capture_output=True, text=True, check=False,
    )
    return result.stdout.strip() if result.returncode == 0 else ""


def _repo_relative(path: Path, repo: Path) -> str:
    try:
        return Path(path).resolve().relative_to(Path(repo).resolve()).as_posix()
    except ValueError as error:
        raise ValueError(f"artifact path is outside repository: {path}") from error


def expected_host_artifacts(case_id: str, args: argparse.Namespace) -> tuple[str, ...]:
    """Repo-relative Host artifacts whose provenance a case must prove."""
    repo = Path(args.repo)
    host_build = _repo_relative(Path(args.host_build), repo)
    ir_dump = _repo_relative(Path(args.ir_dump), repo)
    wasm_dir = _repo_relative(Path(args.wasm_dir), repo)
    paths: set[str] = set()
    for default in EXPECTED_HOST_ARTIFACTS[case_id]:
        # The SUPER=ON binary is declared with its own repo-relative build dir
        # (see _t1_host_steps) and is passed through untouched; only HOST_BIN
        # defaults are rebased onto the configurable --host-build.
        if default.startswith(HOST_BIN):
            paths.add(f"{host_build}/{default[len(HOST_BIN):]}")
        elif default == IR_DUMP:
            paths.add(ir_dump)
        elif default.startswith("tools/wasm/web/"):
            paths.add(f"{wasm_dir}/{default[len('tools/wasm/web/'):]}")
        else:
            paths.add(default)
    if case_id == "POC-BASE":
        generated_root = _repo_relative(Path(args.generated_root), repo)
        for sample in (
            "hello", "free_layout", "form", "list", "widgets", "image", "mixed",
            "font", "keyboard_layout", "component_gallery",
        ):
            paths.add(host_build + f"/jsonui_golden_{sample}")
            generated = f"{generated_root}/{sample}"
            paths.add(generated + "/ir.json")
            paths.add(generated + "/file_list_gen.cmake")
        for name in (
            "jsonui_multiple_test", "jsonui_screen_manager_test", "jsonui_screen_registry_test",
            "jsonui_interaction_test", "jsonui_live_preview_test", "jsonui_frame_view_test",
            "jsonui_keyboard_image_test", "jsonui_range_snap_test", "jsonui_binding_parity_test",
            "jsonui_resource_test", "app_model_test", "app_model_no_aot_test",
            "super_startup_runtime_test",
        ):
            base = SUPER_BUILD_DIR if name == "super_startup_runtime_test" else host_build
            paths.add(f"{base}/{name}")
    return tuple(sorted(paths))


def step_status(returncode: int) -> str:
    if returncode == 0:
        return "PASS"
    if returncode == 2:
        return "INCOMPLETE"
    return "FAIL"


def overall_status(statuses: list[str]) -> str:
    if not statuses:
        return "INCOMPLETE"
    values = set(statuses)
    if "FAIL" in values:
        return "FAIL"
    if "INCOMPLETE" in values:
        return "INCOMPLETE"
    return "PASS"


def _python(*items: object) -> list[str]:
    return [sys.executable, *[str(item) for item in items]]


def _host(args: argparse.Namespace, name: str) -> list[str]:
    return [str(Path(args.host_build) / name)]


def _target_env(board: str, target: str) -> str:
    geometry = {
        "esp32_p4x_function_ev": (1024, 600),
        "esp32_s31_korvo1": (800, 480),
        "host": (480, 480),
    }.get(board)
    if geometry is None and re.fullmatch(r"\d+x\d+", target):
        geometry = tuple(int(value) for value in target.split("x"))
    if geometry is None:
        geometry = (480, 480)
    width, height = geometry
    return f"width={width},height={height},density=1.0,font_scale=1.0,language=zh_CN,theme=default"


def _step(name: str, command: list[str] | None = None, *, reason: str = "", env: dict[str, str] | None = None) -> dict:
    return {
        "step": name,
        "command": [str(item) for item in command] if command else [],
        "status": "READY" if command else "INCOMPLETE",
        "reason": reason,
        "env": env or {},
    }


def _fixture_step(args: argparse.Namespace, case_id: str, out: Path) -> dict:
    manifest = Path(
        getattr(args, "fixture_manifest", None)
        or (Path(args.repo) / "tools/verification/fixtures.yaml")
    )
    command = _python(
        ROOT / "tools/verification/fixture_manifest.py", "check",
        "--manifest", manifest, "--repo", args.repo, "--case", case_id,
        "--require-all", "--check-closure", "--report", out / "fixtures.json",
    )
    return _step("fixture-ledger", command)


def _device_step(args: argparse.Namespace, case_id: str) -> dict:
    if not getattr(args, "device_report", None):
        return _step(
            "device-evidence", reason=(
                f"current {case_id} device report not supplied; use --device-report from "
                "archive_evidence.py (no flashing is performed)"
            ),
        )
    return _step("device-evidence", _python(ROOT / "tools/verification/run_poc.py", "--internal-device-check", "--device-report", args.device_report, "--case", case_id, "--commit", current_commit(args.repo), "--board", args.board, "--target", args.target, "--build-id", args.build_id))


def wasm_provenance_status(wasm_dir: Path) -> tuple[str, str]:
    """A pinned prebuilt kernel cannot prove the host parity of this run."""
    path = Path(wasm_dir) / "build-provenance.json"
    if not path.is_file():
        return "INCOMPLETE", (
            "WASM dump site has no build provenance; host three-way parity cannot be "
            "attributed to this run"
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return "INCOMPLETE", f"invalid WASM build provenance: {error}"
    if not isinstance(data, dict) or data.get("schema") != "wasm-build-provenance/1":
        return "INCOMPLETE", "WASM build provenance schema is not wasm-build-provenance/1"
    if data.get("source") != "fresh-build" or data.get("status") != "built":
        return "INCOMPLETE", (
            f"WASM kernel provenance is source={data.get('source')!r} "
            f"status={data.get('status')!r}; pinned prebuilt output cannot prove this run's kernel"
        )
    return "PASS", ""


def _ui_steps(args: argparse.Namespace, out: Path, *, include_idf: bool = True) -> list[dict]:
    repo = Path(args.repo)
    archive = repo / "tools/jsonui_codegen/samples/ui_studio_golden/golden-climate-hub-runtime.zip"
    export = out / "work" / "export"
    board = args.board if args.board in DEVICE_BOARDS else "esp32_p4x_function_ev"
    env = os.environ.copy()
    env["PYTHONPATH"] = str(repo / "tools/jsonui_codegen")
    env["JSONUI_IR_DUMP"] = str(args.ir_dump)
    steps = [
        _step("export-unit-tests", _python(
            "-m", "unittest",
            "tools.jsonui_codegen.tests.test_importer",
            "tools.jsonui_codegen.tests.test_export_assets",
            "tools.jsonui_codegen.tests.test_ui_studio_golden",
            "tools.jsonui_codegen.tests.test_three_way_device",
            "tools.jsonui_codegen.tests.test_wasm_dump_entry",
            "-v",
        ), env=env),
        _step("runtime-zip-export", _python(
            "-m", "jsonui_codegen", "import-runtime",
            "--archive", archive, "--out", out / "work" / "import",
            "--name", "climate", "--board", board,
            "--repo-root", repo, "--env", _target_env(board, args.target),
            "--export-out", export,
        ), env=env),
        _step("host-three-way", _python(
            ROOT / "tools/wasm/check_three_way.py",
            "--samples", "hello,free_layout,form,list,widgets,mixed",
            "--host-build", args.host_build,
            "--generated-root", args.generated_root,
            "--wasm-dir", args.wasm_dir,
        ), env=env),
        # Static check resolved in run_case: a pinned prebuilt kernel proves
        # nothing about this run, so parity cannot PASS on its own.
        {"step": "wasm-provenance", "command": [], "status": "PENDING", "reason": "", "env": {}},
        _step(
            "ui-studio-fixture-three-way",
            reason=(
                "climate-hub Runtime ZIP is not a configurable sample in tools/wasm/check_three_way.py; "
                "stock-sample WASM parity cannot substitute for ui-studio fixture parity"
            ),
        ),
    ]
    if include_idf:
        steps.append(_idf_step(args, export))
    return steps


def _idf_step(args: argparse.Namespace, export: Path) -> dict:
    """Build-only IDF leg through the export's own build.sh (never flash)."""
    idf_path = getattr(args, "idf_path", None)
    if not idf_path:
        return _step(
            "idf-build",
            reason="ESP-IDF path not supplied; pass --idf-path for a build-only check (no flashing)",
        )
    if not Path(idf_path).is_dir():
        return _step("idf-build", reason=f"ESP-IDF path does not exist: {idf_path}")
    env = {"IDF_PATH": str(idf_path)}
    if args.board in DEVICE_BOARDS:
        env["BOARD"] = args.board
        env["IDF_TARGET"] = {
            "esp32_p4x_function_ev": "esp32p4",
            "esp32_s31_korvo1": "esp32s31",
        }[args.board]
    setup = 'source "$IDF_PATH/export.sh" >/dev/null 2>&1 && exec "$@"'
    return _step(
        "idf-build",
        ["bash", "-c", setup, "_", str(export / "build.sh")],
        env=env,
    )


def _data_steps(args: argparse.Namespace, out: Path) -> list[dict]:
    command = _python(
        ROOT / "tools/verification/run_all.py", "--internal-target-consistency",
        "--targets-dir", Path(args.repo) / "tools/jsonui_codegen/targets",
        "--app-doc", Path(args.repo) / "tools/jsonui_codegen/samples/hello/root.json",
        "--ir-dump", args.ir_dump,
        "--target-output", out / "target-consistency.json",
    )
    if args.launcher_doc:
        command += ["--launcher-doc", args.launcher_doc]
    if args.launcher_config:
        command += ["--launcher-config", args.launcher_config]
    if getattr(args, "launcher_native_evidence", None):
        # Native mode-B Launcher alignment manifest (jsonui-native-launcher-alignment/1).
        # Its `commit` must equal the run HEAD, so it is regenerated with
        # tools/verification/launcher_alignment/generate_evidence.py for
        # every gated commit; a missing file stays INCOMPLETE, never skipped.
        command += ["--launcher-native-evidence", str(args.launcher_native_evidence)]
    return [
        _step("subject-parity", _host(args, "jsonui_binding_parity_test")),
        _step("resource-lifecycle", _host(args, "jsonui_resource_test")),
        _step("target-consistency", command),
    ]


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _sha256_or_empty(path: Path) -> str:
    """A missing manifest must not crash the report; the step already fails closed."""
    try:
        return _sha256_file(path)
    except OSError:
        return ""


def _status_step(name: str, status: str, reason: str) -> dict:
    step = _step(name, reason=reason)
    step["status"] = status
    return step


def defect_ledger_status(path: Path | None, commit: str) -> dict[str, Any]:
    """Machine verdict for 05 §8: a missing ledger is INCOMPLETE, open P0/P1 is FAIL."""
    if path is None or not Path(path).is_file():
        return {"status": "INCOMPLETE", "reason": "defect ledger is required", "open_p0_p1": []}
    path = Path(path)
    if path.is_symlink():
        return {"status": "FAIL", "reason": "defect ledger is a symlink", "open_p0_p1": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return {"status": "FAIL", "reason": f"invalid defect ledger: {error}", "open_p0_p1": []}
    if not isinstance(data, dict) or data.get("schema") != DEFECT_LEDGER_SCHEMA or data.get("commit") != commit:
        return {"status": "FAIL", "reason": "defect ledger schema/commit mismatch", "open_p0_p1": []}
    defects = data.get("open_p0_p1")
    if not isinstance(defects, list) or any(not isinstance(item, dict) for item in defects):
        return {"status": "FAIL", "reason": "defect ledger open_p0_p1 must be an object list", "open_p0_p1": []}
    if defects:
        return {
            "status": "FAIL", "reason": "open P0/P1 defects prevent PASS",
            "open_p0_p1": defects,
        }
    return {"status": "PASS", "reason": "", "open_p0_p1": []}


def host_artifact_manifest_status(
    path: Path | None,
    *,
    commit: str,
    tree: str,
    repo: Path,
    case_id: str,
    expected_paths: set[str] | None = None,
) -> dict[str, Any]:
    """Verify each declared Host artifact hash against the file on disk."""
    expected = set(expected_paths) if expected_paths is not None else set(EXPECTED_HOST_ARTIFACTS[case_id])
    if not expected:
        return {"status": "PASS", "reason": ""}
    if path is None or not Path(path).is_file():
        return {"status": "INCOMPLETE", "reason": "source-bound Host artifact manifest is required"}
    path = Path(path)
    if path.is_symlink():
        return {"status": "FAIL", "reason": "Host artifact manifest is a symlink"}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return {"status": "FAIL", "reason": f"invalid Host artifact manifest: {error}"}
    if not isinstance(data, dict) or data.get("schema") != HOST_ARTIFACT_SCHEMA:
        return {"status": "FAIL", "reason": "Host artifact manifest schema is invalid"}
    if data.get("commit") != commit or data.get("tree") != tree:
        return {"status": "FAIL", "reason": "Host artifact manifest source scope mismatch"}
    artifacts = data.get("artifacts")
    if not isinstance(artifacts, list) or not artifacts:
        return {"status": "INCOMPLETE", "reason": "Host artifact manifest is empty"}
    for item in artifacts:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str):
            return {"status": "FAIL", "reason": "Host artifact manifest entry is malformed"}
    for item in artifacts:
        relative = item["path"]
        if relative.startswith("/") or "\\" in relative or any(part in ("", ".", "..") for part in relative.split("/")):
            return {"status": "FAIL", "reason": "Host artifact path is unsafe"}
        if not SHA256_RE.fullmatch(str(item.get("sha256", ""))):
            return {"status": "FAIL", "reason": "Host artifact manifest entry is malformed"}
    actual = {item["path"] for item in artifacts}
    if actual != expected:
        return {
            "status": "INCOMPLETE",
            "reason": (
                f"Host artifact set mismatch; missing={sorted(expected - actual)}, "
                f"unexpected={sorted(actual - expected)}"
            ),
        }
    for item in artifacts:
        artifact = Path(repo) / item["path"]
        if artifact.is_symlink():
            return {"status": "FAIL", "reason": "Host artifact is a symlink"}
        if not artifact.is_file():
            return {"status": "INCOMPLETE", "reason": f"Host artifact missing: {item['path']}"}
        if _sha256_file(artifact) != item["sha256"]:
            return {"status": "FAIL", "reason": f"Host artifact hash mismatch: {item['path']}"}
    return {"status": "PASS", "reason": ""}


def perf_input_scope(
    path: Path,
    *,
    commit: str,
    board: str,
    target: str,
    build_id: str,
) -> dict[str, str]:
    """Reject performance samples captured for another build or board."""
    path = Path(path)
    if path.is_symlink():
        return {"status": "FAIL", "reason": "performance input is a symlink"}
    if not path.is_file():
        return {"status": "INCOMPLETE", "reason": "performance input is missing"}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return {"status": "FAIL", "reason": f"invalid performance input: {error}"}
    if not isinstance(data, dict) or data.get("schema") != "jsonui-perf-acceptance-input/1":
        return {"status": "FAIL", "reason": "performance input schema must be jsonui-perf-acceptance-input/1"}
    expected = {"commit": commit, "board": board, "target": target, "build_id": build_id}
    mismatches = [f"{key}={data.get(key)!r}, expected {value!r}" for key, value in expected.items() if data.get(key) != value]
    if mismatches:
        return {"status": "FAIL", "reason": "performance scope mismatch: " + "; ".join(mismatches)}
    return {"status": "PASS", "reason": ""}


def _perf_steps(args: argparse.Namespace, out: Path) -> list[dict]:
    steps: list[dict] = []
    if args.perf_input:
        scope = perf_input_scope(
            Path(args.perf_input), commit=current_commit(args.repo), board=args.board,
            target=args.target, build_id=getattr(args, "build_id", current_commit(args.repo)),
        )
        if scope["status"] != "PASS":
            steps.append(_step("perf-input-scope", reason=scope["reason"]))
    command = _python(
        ROOT / "tools/golden/check_perf_acceptance.py",
        "--report", out / "perf" / "perf-acceptance.json",
    )
    if args.perf_input:
        command += ["--input", args.perf_input]
    steps.extend([
        _step("no-json-runtime-symbols", _python(
            ROOT / "tools/golden/check_no_runtime_symbols.py", "--build-dir", args.host_build,
        )),
        _step("perf-acceptance", command),
    ])
    return steps


def _scene_fixture_step(args: argparse.Namespace, fixture: str, out: Path) -> dict:
    """Compile a T5 scene fixture through codegen (generation, not runtime)."""
    return _step(f"{fixture}-fixture", _python(
        ROOT / "tools/verification/check_scene_fixtures.py",
        "--fixture", fixture,
        "--ir-dump", args.ir_dump,
        "--out", out / "work" / "scene-fixtures",
    ))


def _launcher_steps(args: argparse.Namespace, out: Path) -> list[dict]:
    # HOST_BINARIES is the single source of truth shared with run_all_gates.py,
    # so a newly declared host target cannot be missing from the PoC runner.
    steps = [
        _step(name, _host(args, name))
        for name in HOST_BINARIES
        if name in {
            "app_model_test",
            "app_model_no_aot_test",
            "jsonui_screen_manager_test",
            "jsonui_screen_registry_test",
        }
    ]
    steps.append(_scene_fixture_step(args, "launcher-mock-ab", out))
    return steps


def _template_step(args: argparse.Namespace, out: Path) -> dict:
    repo = Path(args.repo)
    library = repo / "tools/jsonui_library"
    required = [
        library / "index.json",
        library / "screens/control_center.json",
        library / "components/button/root.json",
        library / "components/card/root.json",
        library / "components/climate_tile/root.json",
        library / "validate.py",
    ]
    if not all(path.is_file() for path in required):
        return _step("template-component-evidence", reason="T4 template/component fixture closure is not integrated")
    # T4's own entry point: compile the template + components through jsonui_codegen.
    return _step("template-component-evidence", _python(
        library / "validate.py",
        "--out", out / "work" / "jsonui_library",
        "--env", _target_env(args.board, args.target),
    ))


def _template_idf_step(args: argparse.Namespace, out: Path) -> dict:
    """Build-only IDF leg for the T4 template through its own entry point."""
    library = Path(args.repo) / "tools/jsonui_library"
    if not (library / "check_idf_build.py").is_file():
        return _step("template-idf-build", reason="T4 check_idf_build.py is not integrated")
    idf_path = getattr(args, "idf_path", None)
    if not idf_path:
        return _step(
            "template-idf-build",
            reason="ESP-IDF path not supplied; pass --idf-path for a build-only template check (no flashing)",
        )
    return _step("template-idf-build", _python(
        library / "check_idf_build.py",
        "--idf-path", idf_path,
        "--board", args.board if args.board in DEVICE_BOARDS else "esp32_p4x_function_ev",
        "--out", out / "work" / "template_idf",
    ))


def _t1_host_steps(args: argparse.Namespace) -> list[dict]:
    """T1's two standalone Host contracts: degraded AOT build and real Super startup.

    super_startup_runtime_test is only produced by the separate SUPER=ON build
    variant, so it lives in SUPER_BUILD_DIR rather than the default host build.
    """
    super_binary = str(ROOT / SUPER_BUILD_DIR / "super_startup_runtime_test")
    return [
        _step("app-model-no-aot", _host(args, "app_model_no_aot_test")),
        _step("super-startup-runtime", [super_binary]),
    ]


def _template_golden_step(args: argparse.Namespace, out: Path) -> dict:
    """T4's own tree/pixel golden for the control_center template (MARS-8).

    The stored baseline is rendered at the script's default 800x480 environment,
    so the board/target env is intentionally not forwarded (a different geometry
    can never match the baseline and would be a false FAIL).
    """
    library = Path(args.repo) / "tools/jsonui_library"
    if not (library / "check_golden.py").is_file():
        return _step("template-golden", reason="T4 tree/pixel golden entry point is not integrated")
    return _step("template-golden", _python(
        library / "check_golden.py",
        "--build-dir", args.host_build,
        "--generated-root", args.generated_root,
        "--work-dir", out / "work" / "t4_golden",
        "--ir-dump", args.ir_dump,
    ))


def _d_side_acceptance_step(args: argparse.Namespace, out: Path) -> dict:
    """Consume T4's executable D-side IT-01/IT-07 acceptance on the E side.

    The orchestrator must run the real D-side acceptance, not just the template
    ``validate.py`` compile leg.  A missing runner or prerequisite stays
    INCOMPLETE; the D-side report written by the runner is the consumed artifact.
    """
    runner = Path(args.repo) / "tools/jsonui_library/acceptance/run_it_acceptance.py"
    if not runner.is_file():
        return _step("d-side-it-acceptance", reason="T4 D-side IT-01/IT-07 acceptance runner is not integrated")
    return _step("d-side-it-acceptance", _python(
        runner,
        "--ir-dump", args.ir_dump,
        "--work-dir", out / "work" / "d_side",
    ))


def build_steps(case_id: str, args: argparse.Namespace, out: Path) -> list[dict]:
    """Build a deterministic plan; no command is executed here."""
    if case_id not in CASE_IDS:
        raise ValueError(f"unknown case: {case_id}")
    steps = [_fixture_step(args, case_id, out)]
    # MARS-8 fail-closed: a missing defect ledger is INCOMPLETE (never an empty
    # "no open P0/P1" verdict) and a Host artifact manifest must be bound to
    # this exact commit/tree.  Both are status-only steps with no command.
    commit = current_commit(args.repo)
    ledger = defect_ledger_status(getattr(args, "defect_ledger", None), commit)
    steps.append(_status_step("defect-ledger", ledger["status"], ledger["reason"]))
    try:
        artifact_paths = set(expected_host_artifacts(case_id, args))
    except ValueError:
        # A scratch repo has no checkout-relative artifact paths; the manifest
        # step still fails closed below instead of crashing the plan builder.
        artifact_paths = set()
    artifact = host_artifact_manifest_status(
        getattr(args, "host_artifact_manifest", None), commit=commit,
        tree=current_tree(args.repo), repo=Path(args.repo), case_id=case_id,
        expected_paths=artifact_paths,
    )
    steps.append(_status_step("host-artifact-provenance", artifact["status"], artifact["reason"]))
    if case_id == "POC-BASE":
        command = _python(ROOT / "tools/golden/run_all_gates.py")
        if getattr(args, "skip_host_build", False):
            command.append("--skip-build")
        command += ["--cc", args.cc, "--cxx", args.cxx]
        if args.system_boost:
            command.append("--system-boost")
        else:
            command.append(f"--boost-root={args.boost_root}")
        command += ["--lvgl-dir", args.lvgl_dir, "--lv-conf", args.lv_conf]
        steps.append(_step("host-gates", command))
    elif case_id == "POC-LAUNCHER":
        steps.extend(_launcher_steps(args, out))
        steps.extend(_t1_host_steps(args))
    elif case_id == "POC-UI-EXPORT":
        steps.extend(_ui_steps(args, out))
    elif case_id == "POC-NATIVE-MIXED":
        steps.extend([
            _step("mixed-golden", _python(ROOT / "tools/golden/run_golden.py", "--samples", "mixed")),
            _scene_fixture_step(args, "native-mixed", out),
            _step("app-model", _host(args, "app_model_test")),
            _step("screen-manager", _host(args, "jsonui_screen_manager_test")),
            *_t1_host_steps(args),
        ])
    elif case_id == "POC-DATA-TARGET":
        steps.extend(_data_steps(args, out))
    elif case_id == "POC-PERF-NM":
        steps.extend(_perf_steps(args, out))
    elif case_id == "IT-01":
        steps.extend(_ui_steps(args, out))
        steps.append(_template_step(args, out))
        steps.append(_template_golden_step(args, out))
        steps.append(_template_idf_step(args, out))
        steps.append(_d_side_acceptance_step(args, out))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-02":
        steps.extend(_launcher_steps(args, out))
        steps.extend(_t1_host_steps(args))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-03":
        steps.append(_step("app-model", _host(args, "app_model_test")))
        steps.append(_scene_fixture_step(args, "aot-launcher", out))
        steps.extend(_t1_host_steps(args))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-04":
        steps.extend([
            _step("mixed-golden", _python(ROOT / "tools/golden/run_golden.py", "--samples", "mixed")),
            _scene_fixture_step(args, "native-mixed", out),
            _step("app-model", _host(args, "app_model_test")),
            _step("screen-manager", _host(args, "jsonui_screen_manager_test")),
            *_t1_host_steps(args),
            _device_step(args, case_id),
        ])
    elif case_id == "IT-05":
        steps.extend(_data_steps(args, out))
        steps.append(_template_step(args, out))
        steps.append(_template_golden_step(args, out))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-06":
        steps.extend(_perf_steps(args, out))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-07":
        steps.append(_template_step(args, out))
        steps.append(_template_golden_step(args, out))
        steps.append(_template_idf_step(args, out))
        steps.append(_d_side_acceptance_step(args, out))
        steps.append(_device_step(args, case_id))
    elif case_id == "IT-08":
        steps.append(_step("app-model-lifecycle", _host(args, "app_model_test")))
        steps.extend(_t1_host_steps(args))
        steps.append(_device_step(args, case_id))
    return steps


def _missing_inputs(command: list[str], repo: Path) -> list[str]:
    missing: list[str] = []
    if not command:
        return missing
    executable = Path(command[0])
    if executable.is_absolute() or "/" in command[0]:
        if not executable.is_file():
            missing.append(command[0])
    file_options = {"--manifest", "--input", "--perf-input", "--device-report", "--launcher-doc", "--launcher-config", "--launcher-native-evidence", "--archive", "--doc", "--app-doc", "--lv-conf"}
    dir_options = {"--repo", "--host-build", "--generated-root", "--wasm-dir", "--build-dir", "--targets-dir", "--lvgl-dir", "--boost-root"}
    for index, item in enumerate(command[1:], 1):
        option = command[index - 1]
        path = Path(item)
        candidate = path if path.is_absolute() else repo / path
        if option in file_options and not candidate.is_file():
            missing.append(str(candidate))
        elif option in dir_options and not candidate.is_dir():
            missing.append(str(candidate))
        elif item.startswith("tools/") and item.endswith(".py") and not candidate.is_file():
            missing.append(str(candidate))
    return missing


def evaluate_device_report(
    path: Path,
    *,
    case_id: str,
    commit: str,
    board: str,
    target: str,
    build_id: str,
) -> dict[str, Any]:
    """Validate a current device archive; historical or partial evidence cannot PASS."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return {"status": "FAIL", "reason": f"invalid device report: {error}"}
    if not isinstance(data, dict) or data.get("schema") != "jsonui-acceptance/1":
        return {"status": "FAIL", "reason": "device report schema must be jsonui-acceptance/1"}
    expected = {"case_id": case_id, "commit": commit, "board": board, "target": target, "build_id": build_id}
    mismatches = [f"{key}={data.get(key)!r}, expected {value!r}" for key, value in expected.items() if data.get(key) != value]
    if mismatches:
        return {"status": "FAIL", "reason": "device report metadata mismatch: " + "; ".join(mismatches)}
    if board not in DEVICE_BOARDS:
        return {"status": "FAIL", "reason": "core device evidence must name P4 or S31, not host"}
    classes = data.get("evidence_classes")
    if not isinstance(classes, list) or not classes or any(item not in EVIDENCE_CLASSES for item in classes):
        return {"status": "FAIL", "reason": "device report must declare valid evidence_classes"}
    if "real-finger" in classes and "probe-injected" in classes:
        return {"status": "FAIL", "reason": "real-finger and probe-injected evidence are mutually exclusive"}
    expected_touch = "real-finger" if "real-finger" in classes else (
        "probe-injected" if "probe-injected" in classes else "none"
    )
    if data.get("touch_mode") != expected_touch:
        return {"status": "FAIL", "reason": "device report touch_mode contradicts evidence_classes"}
    if "historical" in classes:
        return {"status": "INCOMPLETE", "reason": "historical evidence cannot satisfy a current acceptance run"}
    if set(classes) <= {"compile", "simulation"}:
        return {"status": "INCOMPLETE", "reason": "compile/simulation evidence does not prove runtime behaviour"}
    if not (set(classes) & {"device-build", "real-board", "real-finger"}):
        return {
            "status": "INCOMPLETE",
            "reason": "device archive needs device-build/real-board/real-finger provenance; "
                      "host/compile evidence cannot stand in for a device board",
        }
    if case_id in DEVICE_RUNTIME_CASES and not (set(classes) & RUNTIME_CLASSES):
        return {"status": "INCOMPLETE", "reason": f"{case_id} needs real-board or real-finger runtime evidence"}
    result = data.get("result")
    if result == "SKIP":
        return {"status": "INCOMPLETE", "reason": "device case is SKIP"}
    if result != "PASS":
        return {"status": "FAIL", "reason": f"device result is {result!r}, not PASS"}
    evidence = data.get("evidence")
    if not isinstance(evidence, list) or not evidence:
        return {"status": "INCOMPLETE", "reason": "device report has no evidence"}
    manifest_path = Path(path).resolve()
    for item in evidence:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not SHA256_RE.fullmatch(str(item.get("sha256", ""))):
            return {"status": "FAIL", "reason": "device evidence entry is malformed"}
        relative = item["path"]
        if relative.startswith("/") or "\\" in relative or any(part in ("", ".", "..") for part in relative.split("/")):
            return {"status": "FAIL", "reason": "device evidence path is unsafe"}
        evidence_path = manifest_path.parent / relative
        if evidence_path.is_symlink():
            return {"status": "FAIL", "reason": "device evidence is a symlink"}
        evidence_path = evidence_path.resolve()
        try:
            evidence_path.relative_to(manifest_path.parent)
        except ValueError:
            return {"status": "FAIL", "reason": "device evidence path escapes archive"}
        if not evidence_path.is_file():
            return {"status": "INCOMPLETE", "reason": f"device evidence file missing: {relative}"}
        digest = hashlib.sha256(evidence_path.read_bytes()).hexdigest()
        if digest != item["sha256"]:
            return {"status": "FAIL", "reason": f"device evidence hash mismatch: {relative}"}
    if case_id == "IT-08" and not any("lifecycle" in item["path"] or "stability" in item["path"] for item in evidence):
        return {"status": "INCOMPLETE", "reason": "IT-08 requires lifecycle/stability evidence"}
    return {"status": "PASS", "reason": ""}


def _execute_step(step: dict, repo: Path, out: Path, timeout: int) -> dict:
    result = dict(step)
    if step["status"] == "INCOMPLETE":
        return result
    if not step["command"]:
        # A status-only step (_status_step) carries a pre-computed verdict and
        # has no command to run; executing it would raise IndexError.
        return result
    missing = _missing_inputs(step["command"], repo)
    if missing:
        result.update(status="INCOMPLETE", reason="missing prerequisites: " + ", ".join(missing), returncode=None)
        return result
    logs = out / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    log_path = logs / f"{step['step']}.log"
    env = os.environ.copy()
    env.update(step.get("env") or {})
    started = time.monotonic()
    try:
        with log_path.open("w", encoding="utf-8") as handle:
            handle.write("+ " + " ".join(step["command"]) + "\n")
            handle.flush()
            completed = subprocess.run(
                step["command"], cwd=repo, env=env, stdout=handle, stderr=subprocess.STDOUT,
                check=False, timeout=timeout,
            )
        returncode = completed.returncode
    except subprocess.TimeoutExpired:
        status = "FAIL"
        result.update(status=status, returncode=None, reason=f"timed out after {timeout}s")
    except OSError as error:
        status = "INCOMPLETE"
        result.update(status=status, returncode=None, reason=f"cannot execute: {error}")
    else:
        output = ""
        try:
            output = log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
        status = step_status(returncode)
        result.update(status=status, returncode=returncode, reason="")
        if status == "PASS" and reported_missing_data(step["command"], output):
            result.update(
                status="INCOMPLETE",
                reason="command exited 0 but reported NO_DATA/SKIP (fail-closed)",
            )
    if result["status"] == "INCOMPLETE" and not result["reason"]:
        # Preserve why the command chose INCOMPLETE (NO_DATA, unlocked fixture,
        # missing Launcher input, ...) instead of archiving an empty reason.
        try:
            lines = [line.strip() for line in log_path.read_text(encoding="utf-8", errors="replace").splitlines()]
            tail = [line for line in lines if line and not line.startswith("+ ")][-4:]
            result["reason"] = ("command returned INCOMPLETE: " + " | ".join(tail))[-500:]
        except OSError:
            pass
    result["elapsed_seconds"] = round(time.monotonic() - started, 3)
    result["log"] = log_path.relative_to(out).as_posix()
    return result


def run_case(case_id: str, args: argparse.Namespace, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    steps = build_steps(case_id, args, out)
    results = []
    for step in steps:
        if step["step"] == "device-evidence" and args.device_report:
            checked = evaluate_device_report(
                Path(args.device_report), case_id=case_id, commit=current_commit(args.repo),
                board=args.board, target=args.target, build_id=args.build_id,
            )
            step.update(status=checked["status"], reason=checked["reason"], returncode=0 if checked["status"] == "PASS" else None)
            results.append(step)
        elif step["step"] == "wasm-provenance":
            status, reason = wasm_provenance_status(Path(args.wasm_dir))
            step.update(status=status, reason=reason, returncode=0 if status == "PASS" else None)
            results.append(step)
        else:
            results.append(_execute_step(step, Path(args.repo), out, args.timeout))
    status = overall_status([item["status"] for item in results])
    manifest_path = Path(
        getattr(args, "fixture_manifest", None)
        or (Path(args.repo) / "tools/verification/fixtures.yaml")
    )
    commit = current_commit(args.repo)
    ledger_path = getattr(args, "defect_ledger", None)
    ledger = defect_ledger_status(ledger_path, commit)
    ledger_hash = (
        _sha256_or_empty(ledger_path)
        if ledger_path and not Path(ledger_path).is_symlink() and Path(ledger_path).is_file() else ""
    )
    # Only a real ledger verdict may claim "no open P0/P1".  A missing or
    # unusable ledger yields status INCOMPLETE/FAIL with an empty defect list;
    # recording that empty list would falsely turn the `no-open-p0-p1`
    # checklist green while no verdict was ever produced.
    if ledger["status"] == "PASS":
        open_defects: list[dict] | None = []
    elif ledger["status"] == "FAIL" and ledger["open_p0_p1"]:
        open_defects = ledger["open_p0_p1"]
    else:
        open_defects = None
    report = {
        "schema": "jsonui-poc-report/1" if case_id in POC_IDS else "jsonui-acceptance/1",
        "case_id": case_id,
        "level": "poc" if case_id in POC_IDS else "core",
        "commit": commit,
        "board": args.board,
        "target": args.target,
        "build_id": args.build_id,
        "fixture_manifest_sha256": _sha256_or_empty(manifest_path),
        "defect_ledger_sha256": ledger_hash,
        "defect_ledger_verdict": ledger["status"],
        "open_defects": open_defects,
        "result": status,
        "counts": {
            "pass": sum(item["status"] == "PASS" for item in results),
            "fail": sum(item["status"] == "FAIL" for item in results),
            "skip": 0,
            "na": 0,
            "incomplete": sum(item["status"] == "INCOMPLETE" for item in results),
        },
        "steps": results,
        "release_candidate": False,
        "limitations": ["single-case result; release requires all 6 PoCs and 8 core ITs PASS"],
    }
    (out / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def acceptance_checklist(reports: list[dict]) -> list[dict]:
    """Machine-checkable 6 PoC / 8 IT exit checklist (05 §8/§8.5)."""
    by_id = {item["case_id"]: item for item in reports}
    poc = [by_id[case]["result"] for case in POC_IDS if case in by_id]
    its = [by_id[case]["result"] for case in IT_IDS if case in by_id]
    commits = {item.get("commit") for item in reports}
    it_boards = {item.get("board") for item in reports if item.get("case_id") in IT_IDS}
    fixtures = {item.get("fixture_manifest_sha256") for item in reports}
    open_defects = [defect for item in reports for defect in (item.get("open_defects") or [])]
    with_verdict = [item for item in reports if isinstance(item.get("open_defects"), list)]
    missing_boards = DEVICE_BOARDS - it_boards
    unexpected_boards = it_boards - DEVICE_BOARDS
    known_commit = len(commits) == 1 and next(iter(commits)) not in (None, "", "unknown")
    checks = [
        ("matrix-complete", len(by_id) == len(CASE_IDS) and len(reports) == len(CASE_IDS),
         f"{len(by_id)}/{len(CASE_IDS)} cases reported"),
        ("poc-all-pass", len(poc) == len(POC_IDS) and all(item == "PASS" for item in poc),
         f"{sum(item == 'PASS' for item in poc)}/{len(POC_IDS)} PoCs PASS"),
        ("it-all-pass", len(its) == len(IT_IDS) and all(item == "PASS" for item in its),
         f"{sum(item == 'PASS' for item in its)}/{len(IT_IDS)} core ITs PASS"),
        ("no-fail", not any(item["result"] == "FAIL" for item in reports),
         f"{sum(item['result'] == 'FAIL' for item in reports)} FAIL cases"),
        ("no-open-p0-p1", bool(reports) and len(with_verdict) == len(reports) and not open_defects,
         f"{len(open_defects)} open P0/P1 defect(s); "
         f"{len(reports) - len(with_verdict)} report(s) without a defect-ledger verdict"),
        ("same-commit", known_commit,
         f"commits: {sorted(str(item) for item in commits)}"),
        ("device-boards", not missing_boards and not unexpected_boards,
         f"IT boards: {sorted(str(item) for item in it_boards)}; "
         f"missing: {sorted(str(item) for item in missing_boards)}; "
         f"unexpected: {sorted(str(item) for item in unexpected_boards)}"),
        ("fixture-ledger-synced",
         len(fixtures) == 1 and all(isinstance(item, str) and SHA256_RE.fullmatch(item) for item in fixtures),
         "every case must record the same fixtures.yaml sha256"),
        ("no-skip-or-na", not any(
            int(item.get("counts", {}).get("skip", 0)) or int(item.get("counts", {}).get("na", 0))
            for item in reports
        ), "MVP core cases must not report SKIP or N/A"),
    ]
    return [{"id": name, "ok": ok, "detail": detail} for name, ok, detail in checks]


def _cell(text: object, limit: int = 200) -> str:
    """One safe Markdown table cell: no pipes, no newlines, bounded length."""
    value = " ".join(str(text).split()).replace("|", "/")
    return value if len(value) <= limit else value[: limit - 1] + "…"


def render_acceptance_matrix(summary: dict) -> str:
    """Render the per-case matrix plus the exit checklist as Markdown."""
    lines = [
        f"# 6 PoC / 8 IT acceptance matrix ({summary['result']})",
        "",
        f"- release_candidate: `{str(summary['release_candidate']).lower()}`",
        f"- counts: {summary['counts']}",
        "",
        "| case | result | PASS | INCOMPLETE | FAIL | blocking steps |",
        "|---|---|---|---|---|---|",
    ]
    for report in summary["cases"]:
        counts = report.get("counts", {})
        blocked = [
            f"{step['step']}: {step.get('reason') or step['status']}"
            for step in report.get("steps", [])
            if step.get("status") in {"INCOMPLETE", "FAIL"}
        ]
        lines.append(
            f"| {_cell(report['case_id'], 40)} | {_cell(report['result'], 20)} | {counts.get('pass', 0)} | "
            f"{counts.get('incomplete', 0)} | {counts.get('fail', 0)} | "
            f"{_cell('; '.join(blocked) if blocked else '-')} |"
        )
    lines += ["", "## Exit checklist", "", "| item | ok | detail |", "|---|---|---|"]
    for item in summary.get("checklist", []):
        lines.append(f"| {_cell(item['id'], 40)} | {'yes' if item['ok'] else 'no'} | {_cell(item['detail'])} |")
    if summary.get("limitations"):
        lines += ["", "## Limitations", ""] + [f"- {item}" for item in summary["limitations"]]
    return "\n".join(lines) + "\n"


def aggregate_reports(reports: list[dict]) -> dict:
    statuses = [item["result"] for item in reports]
    result = overall_status(statuses)
    by_id = {item["case_id"]: item for item in reports}
    complete = set(by_id) == set(CASE_IDS) and len(reports) == len(CASE_IDS)
    limitations: list[str] = []
    if not complete:
        limitations.append("full 6 PoC / 8 IT PASS matrix is required")
    commits = {item.get("commit") for item in reports}
    if len(commits) > 1:
        limitations.append("cases were produced from different commits")
    it_boards = {item.get("board") for item in reports if item.get("case_id") in IT_IDS}
    missing_boards = DEVICE_BOARDS - it_boards
    unexpected_boards = it_boards - DEVICE_BOARDS
    if not (it_boards & DEVICE_BOARDS):
        limitations.append(
            "core IT cases must run on P4/S31 device boards; host or compile evidence cannot substitute"
        )
    if missing_boards or unexpected_boards:
        gaps = []
        if missing_boards:
            gaps.append("missing board evidence for " + ", ".join(sorted(str(item) for item in missing_boards)))
        if unexpected_boards:
            gaps.append("unexpected IT boards " + ", ".join(sorted(str(item) for item in unexpected_boards)))
        limitations.append("IT board coverage incomplete; " + "; ".join(gaps))
    fixtures = {item.get("fixture_manifest_sha256") for item in reports}
    if not (len(fixtures) == 1 and all(
        isinstance(item, str) and SHA256_RE.fullmatch(item) for item in fixtures
    )):
        limitations.append("every case must record the same fixtures.yaml sha256")
    open_defects = [defect for item in reports for defect in (item.get("open_defects") or [])]
    with_verdict = [item for item in reports if isinstance(item.get("open_defects"), list)]
    if open_defects:
        limitations.append(f"{len(open_defects)} open P0/P1 defect(s) prevent release")
    elif len(with_verdict) != len(reports):
        limitations.append("defect-ledger verdict is missing from the matrix")
    checklist = acceptance_checklist(reports)
    if open_defects:
        result = "FAIL"
    elif result == "PASS" and limitations:
        result = "INCOMPLETE"
    release_candidate = complete and result == "PASS" and not limitations
    return {
        "schema": "jsonui-summary/1",
        "scope": "integration",
        "result": result,
        "poc_result": overall_status([by_id[case]["result"] for case in POC_IDS if case in by_id]),
        "it_result": overall_status([by_id[case]["result"] for case in IT_IDS if case in by_id]),
        "counts": {
            "pass": sum(item["result"] == "PASS" for item in reports),
            "fail": sum(item["result"] == "FAIL" for item in reports),
            "skip": 0,
            "na": 0,
            "incomplete": sum(item["result"] == "INCOMPLETE" for item in reports),
        },
        "release_candidate": release_candidate,
        "checklist": checklist,
        "cases": reports,
        "limitations": limitations,
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=(*CASE_IDS, "all"), default="all")
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--fixture-manifest", type=Path)
    parser.add_argument("--board", default="host")
    parser.add_argument("--target", default="host-golden")
    parser.add_argument("--build-id")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--host-build", type=Path, default=ROOT / "build/golden/host2")
    parser.add_argument("--generated-root", type=Path, default=ROOT / "build/generated")
    parser.add_argument("--wasm-dir", type=Path, default=ROOT / "build/wasm/web")
    parser.add_argument("--ir-dump", type=Path, default=ROOT / "build/tools/jsonui_codegen_host/jsonui_ir_dump")
    parser.add_argument("--perf-input", type=Path)
    parser.add_argument("--device-report", type=Path)
    parser.add_argument("--defect-ledger", type=Path, help="jsonui-defect-ledger/1 bound to this commit; missing => INCOMPLETE, never 'no open P0/P1'")
    parser.add_argument("--host-artifact-manifest", type=Path, help="jsonui-host-artifacts/1 bound to commit and tree")
    parser.add_argument("--idf-path", type=Path, help="ESP-IDF root containing export.sh for build-only checks; never used for flash")
    parser.add_argument("--launcher-doc", type=Path)
    parser.add_argument("--launcher-config", type=Path)
    parser.add_argument(
        "--launcher-native-evidence",
        type=Path,
        default=ROOT / "build/verification/launcher-alignment/manifest.json",
        help=(
            "native mode-B Launcher alignment manifest for the data-target case; "
            "must be regenerated at the run commit (missing => INCOMPLETE)"
        ),
    )
    parser.add_argument("--skip-host-build", action="store_true")
    parser.add_argument("--cc", default=os.environ.get("CC", "gcc-13"))
    parser.add_argument("--cxx", default=os.environ.get("CXX", "g++-13"))
    parser.add_argument("--boost-root", default=os.environ.get("BOOST_ROOT", "/opt/boost-1.87"))
    parser.add_argument("--lvgl-dir", default=os.environ.get("JSONUI_LVGL_DIR", str(Path.home() / "sdk/code/open_source_release/code/esp-brookesia-toolkit/simulator/components/lvgl")))
    parser.add_argument("--lv-conf", type=Path, default=ROOT / "tools/golden/host/lv_conf.h")
    parser.add_argument("--system-boost", action="store_true")
    parser.add_argument("--timeout", type=int, default=1800)
    parser.add_argument("--internal-device-check", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--commit", help=argparse.SUPPRESS)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if args.list:
        for case_id in CASE_IDS:
            print(case_id)
        return 0
    args.repo = args.repo.resolve()
    args.build_id = args.build_id or current_commit(args.repo)
    if args.fixture_manifest is None:
        args.fixture_manifest = args.repo / "tools/verification/fixtures.yaml"
    if args.internal_device_check:
        checked = evaluate_device_report(
            args.device_report, case_id=args.case, commit=args.commit or current_commit(args.repo),
            board=args.board, target=args.target, build_id=args.build_id,
        )
        print(f"device evidence: {checked['status']} {checked['reason']}")
        return 0 if checked["status"] == "PASS" else 1 if checked["status"] == "FAIL" else 2
    if args.timeout <= 0:
        parser.error("--timeout must be positive")
    cases = CASE_IDS if args.case == "all" else (args.case,)
    out_root = args.out or Path(args.repo) / "build/verification" / ("integration" if args.case == "all" else args.case)
    reports = []
    for case_id in cases:
        if args.case == "all":
            out = out_root / case_id / current_commit(args.repo) / args.board / args.target
        else:
            out = out_root / current_commit(args.repo) / args.board / args.target
        if out.exists() and any(out.iterdir()):
            print(f"[FAIL] refusing to overwrite non-empty evidence directory: {out}", file=sys.stderr)
            return 1
        report = run_case(case_id, args, out)
        reports.append(report)
        print(f"{case_id}: {report['result']} ({out})")
    summary = reports[0] if len(reports) == 1 else aggregate_reports(reports)
    if len(reports) > 1:
        out_root.mkdir(parents=True, exist_ok=True)
        (out_root / "summary.json").write_text(json.dumps(summary, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
        (out_root / "acceptance_matrix.md").write_text(render_acceptance_matrix(summary), encoding="utf-8")
    print(f"result={summary['result']} release_candidate={summary['release_candidate']}")
    return 0 if summary["result"] == "PASS" else 1 if summary["result"] == "FAIL" else 2


if __name__ == "__main__":
    sys.exit(main())
