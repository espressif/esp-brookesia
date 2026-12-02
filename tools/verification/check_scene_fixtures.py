#!/usr/bin/env python3
"""Compile the T5 scene fixtures through jsonui_codegen and check their shape.

Three fixtures back the T1/T3/T4 seams that the fixture ledger used to leave
unlocked:

``launcher-mock-ab``
    Two interchangeable Launcher documents and one shared app document.  Each
    launcher must generate its own screen and the app IR must be identical in
    both builds (host half of "two launchers start the same app").
``aot-launcher``
    An AOT ``viewScreen`` that must compile for every MVP target geometry
    (480x480 / 800x480 / 1024x600) and keep ``aot.prewarm`` in the IR.
``native-mixed``
    A runtime page plus an AOT page that must generate together and mark only
    the AOT page as AOT.

This is a generation check, not a runtime/device check: startup selection,
owner/layer and no-orphan assertions stay in ``app_model_test`` /
``screen_manager_test``, and the real-board legs stay device acceptance
reports.  Missing codegen/IR tooling is INCOMPLETE; a failed generation or an
unexpected IR shape is FAIL.  Nothing here ever becomes PASS from a SKIP.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
FIXTURE_ROOT = ROOT / "tools/verification/evidence/fixtures"
TARGET_ENVS = ("480x480", "800x480", "1024x600")
HOST_ENV = "width=480,height=480,density=1.0,font_scale=1.0,language=en,theme=default"


class CheckError(RuntimeError):
    """A fixture did not generate the expected shape (FAIL, not INCOMPLETE)."""


class MissingTooling(RuntimeError):
    """Codegen/IR tooling is absent, so this run cannot judge the fixture."""


def _codegen_env() -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(ROOT / "tools/jsonui_codegen")
    return env


def build(doc: Path, out: Path, name: str, ir_dump: Path, env_spec: str) -> Path:
    """Run codegen for one document and return its IR path."""
    if not ir_dump.is_file():
        raise MissingTooling(f"jsonui_ir_dump not built: {ir_dump}")
    out.mkdir(parents=True, exist_ok=True)
    command = [
        sys.executable, "-m", "jsonui_codegen", "build",
        "--doc", str(doc), "--out", str(out), "--name", name,
        "--ir-dump", str(ir_dump), "--env", env_spec,
    ]
    completed = subprocess.run(
        command, cwd=ROOT, env=_codegen_env(), capture_output=True, text=True, check=False,
    )
    if completed.returncode != 0:
        raise CheckError(
            f"codegen failed for {doc.name} ({name}): "
            + (completed.stderr.strip() or completed.stdout.strip())[-600:]
        )
    ir_path = out / "ir.json"
    if not ir_path.is_file():
        raise CheckError(f"codegen produced no IR for {doc.name}: {ir_path}")
    return ir_path


def load_ir(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise CheckError(f"cannot read IR {path}: {error}") from error
    if not isinstance(data, dict):
        raise CheckError(f"IR is not an object: {path}")
    return data


def screen_ids(ir: dict[str, Any]) -> list[str]:
    screens = ir.get("screens")
    if not isinstance(screens, list):
        raise CheckError("IR has no screens list")
    return [str(screen.get("id")) for screen in screens if isinstance(screen, dict)]


def _walk_actions(node: Any) -> list[str]:
    actions: list[str] = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key in {"action", "actions"}:
                if isinstance(value, str):
                    actions.append(value)
                elif isinstance(value, list):
                    actions.extend(str(item) for item in value)
            actions.extend(_walk_actions(value))
    elif isinstance(node, list):
        for item in node:
            actions.extend(_walk_actions(item))
    return actions


def aot_screens(ir: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Return the per-screen AOT extensions written by codegen.

    ``apply_annotations`` stores the viewScreen ``aot`` fields directly under
    ``sidecar.screens.<id>`` (``prewarm``, ``stage``, ...), not nested under an
    ``aot`` key.
    """
    sidecar = ir.get("sidecar")
    if not isinstance(sidecar, dict):
        return {}
    screens = sidecar.get("screens")
    if not isinstance(screens, dict):
        return {}
    return {
        str(identifier): extension
        for identifier, extension in screens.items()
        if isinstance(extension, dict)
        and (extension.get("prewarm") is True or "stage" in extension)
    }


def check_launcher_mock_ab(ir_dump: Path, out: Path) -> list[str]:
    base = FIXTURE_ROOT / "launcher_mock_ab"
    passes: list[str] = []
    launcher_irs: dict[str, dict[str, Any]] = {}
    for launcher in ("launcher_a", "launcher_b"):
        ir = load_ir(build(base / f"{launcher}.json", out / launcher, launcher, ir_dump, HOST_ENV))
        launcher_irs[launcher] = ir
        expected = [launcher]
        if screen_ids(ir) != expected:
            raise CheckError(f"{launcher}: expected screens {expected}, got {screen_ids(ir)}")
        if "open_app" not in _walk_actions(ir):
            raise CheckError(f"{launcher}: launcher does not expose the shared 'open_app' action")
        passes.append(f"{launcher}: screen={launcher} action=open_app")

    app_irs = [
        build(base / "app.json", out / f"app_{launcher}", "mock_app", ir_dump, HOST_ENV)
        for launcher in ("launcher_a", "launcher_b")
    ]
    app_a = load_ir(app_irs[0])
    app_b = load_ir(app_irs[1])
    if screen_ids(app_a) != ["mock_app"]:
        raise CheckError(f"app: expected screens ['mock_app'], got {screen_ids(app_a)}")
    if json.dumps(app_a, sort_keys=True) != json.dumps(app_b, sort_keys=True):
        raise CheckError("app IR differs between the two launcher builds")
    passes.append("shared app IR identical under launcher A and launcher B")
    return passes


def check_aot_launcher(ir_dump: Path, out: Path) -> list[str]:
    doc = FIXTURE_ROOT / "aot_launcher/launcher.json"
    passes: list[str] = []
    for target in TARGET_ENVS:
        env_path = ROOT / "tools/jsonui_codegen/targets" / f"{target}.env"
        if not env_path.is_file():
            raise MissingTooling(f"target env missing: {env_path}")
        env_spec = env_path.read_text(encoding="utf-8").strip()
        target_out = out / target
        ir = load_ir(build(doc, target_out, "aot_launcher", ir_dump, env_spec))
        if screen_ids(ir) != ["aot_launcher"]:
            raise CheckError(f"{target}: expected screens ['aot_launcher'], got {screen_ids(ir)}")
        aot = aot_screens(ir)
        if not aot.get("aot_launcher", {}).get("prewarm"):
            raise CheckError(f"{target}: aot_launcher lost aot.prewarm in the IR")
        pages = target_out / "jsonui_aot_launcher_pages.c"
        if not pages.is_file():
            raise CheckError(f"{target}: generated AOT pages are missing: {pages}")
        passes.append(f"{target}: aot_launcher generated with aot.prewarm")
    return passes


def check_native_mixed(ir_dump: Path, out: Path) -> list[str]:
    doc = FIXTURE_ROOT / "native_mixed/root.json"
    ir = load_ir(build(doc, out, "native_mixed", ir_dump, HOST_ENV))
    expected = ["mixed_runtime", "mixed_aot"]
    if screen_ids(ir) != expected:
        raise CheckError(f"expected screens {expected}, got {screen_ids(ir)}")
    aot = aot_screens(ir)
    if set(aot) != {"mixed_aot"}:
        raise CheckError(f"only mixed_aot may be AOT, got {sorted(aot)}")
    if not aot["mixed_aot"].get("prewarm"):
        raise CheckError("mixed_aot lost aot.prewarm in the IR")
    pages = out / "jsonui_native_mixed_pages.c"
    if not pages.is_file():
        raise CheckError(f"generated pages are missing: {pages}")
    return ["mixed_runtime + mixed_aot generated; only mixed_aot is AOT"]


CHECKS = {
    "launcher-mock-ab": check_launcher_mock_ab,
    "aot-launcher": check_aot_launcher,
    "native-mixed": check_native_mixed,
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", required=True, choices=sorted(CHECKS))
    parser.add_argument("--ir-dump", type=Path, default=ROOT / "build/tools/jsonui_codegen_host/jsonui_ir_dump")
    parser.add_argument("--out", type=Path, default=ROOT / "build/verification/scene-fixtures")
    args = parser.parse_args(argv)
    try:
        passes = CHECKS[args.fixture](args.ir_dump, args.out / args.fixture)
    except MissingTooling as error:
        print(f"[INCOMPLETE] {args.fixture}: {error}")
        return 2
    except CheckError as error:
        print(f"[FAIL] {args.fixture}: {error}")
        return 1
    for line in passes:
        print(f"[PASS] {args.fixture}: {line}")
    print(f"{args.fixture}: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
