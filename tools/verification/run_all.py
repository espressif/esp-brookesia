#!/usr/bin/env python3
"""Run the Agent C-owned JSON UI Must verification layers.

Supported layers are deliberately limited to this branch's dependency closure:

- ``unit``: C-owned performance/log/runner contract tests.
- ``data-target``: subject parity and resource lifecycle host tests.
- ``host``: the existing baseline host gate entry point.
- ``nm``: B-only JSON-runtime symbol gate.
- ``perf-host``: observational host benchmark (never device acceptance).
- ``perf``: fail-closed structured performance acceptance.
- ``resource``: numeric LVGL no-growth judgement over a ``LVGL_PROBE`` serial log.

Missing scripts, binaries or fixtures are preflighted as INCOMPLETE and prevent
execution.  INCOMPLETE and FAIL both return nonzero.  Figma, 128 examples,
32-component parity, device interaction and other owners' layers are not part
of this runner.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
KNOWN_LAYERS = ("unit", "data-target", "host", "nm", "perf-host", "perf", "resource")
DEFAULT_LAYERS = "unit,data-target,nm"
TARGETS = ("480x480", "800x480", "1024x600")
LAUNCHER_ALIGNMENT_SCHEMA = "jsonui-native-launcher-alignment/1"
LAUNCHER_REQUIRED_TARGET_KEYS = (
    "target",
    "width_px",
    "height_px",
    "layout_dump_sha256",
    "build_config_sha256",
    "layout_dump_path",
    "build_config_path",
)


def parse_layers(value: str) -> list[str]:
    layers = [item.strip() for item in value.split(",") if item.strip()]
    if not layers:
        raise SystemExit("at least one verification layer is required")
    unknown = [item for item in layers if item not in KNOWN_LAYERS]
    if unknown:
        raise SystemExit(
            f"unknown layer(s): {', '.join(unknown)}; supported: {', '.join(KNOWN_LAYERS)}"
        )
    return layers


def compiler_args(args: argparse.Namespace) -> list[str]:
    result = [f"--cc={args.cc}", f"--cxx={args.cxx}"]
    if args.system_boost:
        result.append("--system-boost")
    else:
        result.append(f"--boost-root={args.boost_root}")
    result += [f"--lvgl-dir={args.lvgl_dir}", f"--lv-conf={args.lv_conf}"]
    return result


def parse_target_env(spec: str, target: str) -> dict:
    values: dict[str, str] = {}
    for item in spec.split(","):
        key, separator, value = item.partition("=")
        if not separator or not key or not value or key in values:
            raise ValueError(f"invalid target env entry: {item!r}")
        values[key] = value
    expected = {"width", "height", "density", "font_scale", "language", "theme"}
    if set(values) != expected:
        raise ValueError(f"target env keys must be {sorted(expected)}, got {sorted(values)}")
    try:
        width, height = (int(value) for value in target.split("x"))
        env = {
            "width_px": int(values["width"]),
            "height_px": int(values["height"]),
            "density": float(values["density"]),
            "font_scale": float(values["font_scale"]),
            "language": values["language"],
            "theme_id": values["theme"],
        }
    except (TypeError, ValueError) as error:
        raise ValueError(f"invalid target env value: {error}") from error
    if env["width_px"] != width or env["height_px"] != height:
        raise ValueError(f"target {target} geometry does not match env")
    if env["density"] <= 0 or env["font_scale"] <= 0:
        raise ValueError("density and font_scale must be positive")
    if not all(math.isfinite(env[key]) for key in ("density", "font_scale")):
        raise ValueError("density and font_scale must be finite")
    return env


def canonical_environment(environment: dict) -> dict:
    return {
        "width_px": environment["width_px"],
        "height_px": environment["height_px"],
        "density": environment["density"],
        "font_scale": environment["font_scale"],
        "language": environment["language"],
        "theme_id": environment["theme_id"],
    }


def environment_hash(environment: dict) -> str:
    payload = json.dumps(canonical_environment(environment), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def display_path(path: Path) -> str:
    try:
        return path.relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def artifact_manifest_hash(manifest: list[dict]) -> str:
    payload = json.dumps(manifest, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def create_target_work_dir(report_path: Path) -> Path:
    approved_root = ROOT / "build" / "verification" / "agent-c" / "target-runs"
    approved_root.mkdir(parents=True, exist_ok=True)
    prefix = report_path.stem + "-"
    return Path(tempfile.mkdtemp(prefix=prefix, dir=approved_root))


def artifact_manifest(root: Path) -> list[dict]:
    if not root.is_dir():
        return []
    manifest = []
    for path in sorted(item for item in root.rglob("*") if item.is_file()):
        manifest.append({
            "path": path.relative_to(root).as_posix(),
            "sha256": sha256_file(path),
            "size_bytes": path.stat().st_size,
        })
    return manifest


def read_ir_environment(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    source = data.get("source")
    if not isinstance(source, dict):
        return None
    environment = source.get("environment")
    return environment if isinstance(environment, dict) else None


def _is_sha256(value: Any) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(char in "0123456789abcdefABCDEF" for char in value)


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key!r}")
        result[key] = value
    return result


def launcher_alignment_descriptor(targets_dir: Path) -> dict:
    """Machine-readable requirement for native (mode-B) Launcher alignment.

    MVP Launchers are native, so there is no codegen JSON document to compare.
    C judges the Launcher leg only from native build/layout evidence on the same
    ``targets/*.env`` geometry; missing evidence is INCOMPLETE, never FAIL.
    """
    targets = []
    for target in TARGETS:
        env_path = targets_dir / f"{target}.env"
        environment = parse_target_env(env_path.read_text(encoding="utf-8").strip(), target)
        targets.append({
            "target": target,
            "width_px": environment["width_px"],
            "height_px": environment["height_px"],
            "density": environment["density"],
            "font_scale": environment["font_scale"],
            "language": environment["language"],
            "theme_id": environment["theme_id"],
        })
    return {
        "schema": LAUNCHER_ALIGNMENT_SCHEMA,
        "owner": "Agent A / T1 (native mode-B Launcher)",
        "producer": "native mode-B Launcher build/layout evidence; not a codegen JSON document",
        "launcher_document_required": False,
        "targets": targets,
        "required_top_keys": ["schema", "commit", "build_id", "targets"],
        "required_target_keys": list(LAUNCHER_REQUIRED_TARGET_KEYS),
        "target_extra_keys": ["density", "font_scale", "language", "theme_id"],
        "verdicts": {"missing": "INCOMPLETE", "invalid_or_mismatch": "FAIL"},
        "note": "Use the same width/height as tools/jsonui_codegen/targets/<target>.env. "
                "layout_dump_sha256/build_config_sha256 are content-checked against the files "
                "referenced by layout_dump_path/build_config_path, resolved inside the manifest "
                "directory (no path traversal). A missing manifest is INCOMPLETE; geometry, "
                "commit, format or artifact content mismatches are FAIL.",
    }


def validate_launcher_native_evidence(
    data: Any,
    targets_dir: Path,
    expected_commit: str | None,
    evidence_dir: Path | None = None,
) -> tuple[dict[str, dict], list[str], list[str]]:
    """Validate a native Launcher alignment manifest; never infer or fake it.

    When ``evidence_dir`` is supplied the declared hashes are checked against the
    referenced artifact files instead of being accepted as bare 64-hex strings.
    """
    violations: list[str] = []
    incomplete: list[str] = []
    if not isinstance(data, dict):
        return {}, ["native Launcher evidence is not a JSON object"], incomplete
    expected_top = {"schema", "commit", "build_id", "targets"}
    if set(data) != expected_top:
        violations.append(
            f"native Launcher evidence keys must be exactly {sorted(expected_top)}, "
            f"got {sorted(data)}"
        )
    if data.get("schema") != LAUNCHER_ALIGNMENT_SCHEMA:
        violations.append(f"native Launcher evidence schema must be {LAUNCHER_ALIGNMENT_SCHEMA!r}")
    commit = data.get("commit")
    if not isinstance(commit, str) or len(commit) != 40 or not all(
        char in "0123456789abcdefABCDEF" for char in commit
    ):
        violations.append("native Launcher evidence commit must be a 40-character hexadecimal SHA")
    elif expected_commit is not None and commit != expected_commit:
        violations.append(
            f"native Launcher evidence commit {commit} does not match expected {expected_commit}"
        )
    build_id = data.get("build_id")
    if not isinstance(build_id, str) or not build_id.strip():
        violations.append("native Launcher evidence build_id must be a non-empty string")

    raw_targets = data.get("targets")
    if not isinstance(raw_targets, list):
        violations.append("native Launcher evidence targets must be a list")
        return {}, violations, incomplete
    if [item.get("target") if isinstance(item, dict) else None for item in raw_targets] != list(TARGETS):
        violations.append(
            f"native Launcher evidence must contain exactly {list(TARGETS)} in order"
        )
    result: dict[str, dict] = {}
    for index, item in enumerate(raw_targets):
        prefix = f"native Launcher targets[{index}]"
        if not isinstance(item, dict):
            violations.append(f"{prefix} is not an object")
            continue
        target = item.get("target")
        if not isinstance(target, str) or target not in TARGETS:
            continue
        allowed = set(LAUNCHER_REQUIRED_TARGET_KEYS) | {
            "density", "font_scale", "language", "theme_id",
        }
        missing = sorted(set(LAUNCHER_REQUIRED_TARGET_KEYS) - set(item))
        unknown = sorted(set(item) - allowed)
        violations.extend(f"{prefix}: missing field: {key}" for key in missing)
        violations.extend(f"{prefix}: unknown field: {key}" for key in unknown)
        try:
            environment = parse_target_env(
                (targets_dir / f"{target}.env").read_text(encoding="utf-8").strip(), target,
            )
        except (OSError, UnicodeError, ValueError) as error:
            violations.append(f"{prefix}: cannot read target env: {error}")
            continue
        width = item.get("width_px")
        height = item.get("height_px")
        if isinstance(width, bool) or not isinstance(width, int):
            violations.append(f"{prefix}: width_px must be an integer")
        elif width != environment["width_px"]:
            violations.append(
                f"{prefix}: width geometry {width} != target env {environment['width_px']}"
            )
        if isinstance(height, bool) or not isinstance(height, int):
            violations.append(f"{prefix}: height_px must be an integer")
        elif height != environment["height_px"]:
            violations.append(
                f"{prefix}: height geometry {height} != target env {environment['height_px']}"
            )
        for field in ("layout_dump_sha256", "build_config_sha256"):
            if not _is_sha256(item.get(field)):
                violations.append(f"{prefix}: {field} must be a 64-character SHA-256")
        if evidence_dir is not None:
            base = evidence_dir.resolve()
            for path_field, hash_field in (
                ("layout_dump_path", "layout_dump_sha256"),
                ("build_config_path", "build_config_sha256"),
            ):
                raw_path = item.get(path_field)
                if not isinstance(raw_path, str) or not raw_path.strip():
                    violations.append(f"{prefix}: {path_field} must be a non-empty relative path")
                    continue
                candidate = (base / raw_path).resolve()
                if not candidate.is_relative_to(base):
                    violations.append(f"{prefix}: {path_field} escapes evidence directory")
                    continue
                if not candidate.is_file() or candidate.stat().st_size == 0:
                    violations.append(f"{prefix}: {path_field} artifact missing or empty: {raw_path}")
                    continue
                actual = sha256_file(candidate)
                if actual != item.get(hash_field):
                    violations.append(
                        f"{prefix}: {hash_field} does not match {path_field} artifact SHA-256 "
                        f"(declared {item.get(hash_field)!r}, actual {actual})"
                    )
                    continue
                if path_field == "layout_dump_path":
                    violations.extend(
                        _validate_native_layout_dump(
                            candidate,
                            target=target,
                            environment=environment,
                            commit=commit if isinstance(commit, str) else "",
                            build_id=build_id if isinstance(build_id, str) else "",
                            prefix=prefix,
                        )
                    )
                elif path_field == "build_config_path":
                    violations.extend(
                        _validate_native_build_config(
                            candidate,
                            target=target,
                            environment=environment,
                            prefix=prefix,
                        )
                    )
        result[target] = {
            **item,
            "commit": commit,
            "build_id": build_id,
        }
    return result, violations, incomplete


def _parse_kv_lines(
    text: str,
    *,
    stop_on_non_kv: bool = False,
) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in text.splitlines():
        if stop_on_non_kv and (not raw or raw[0].isspace() or "=" not in raw):
            break
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            if stop_on_non_kv:
                break
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if not key or any(ch.isspace() for ch in key):
            if stop_on_non_kv:
                break
            continue
        values[key] = value.strip()
    return values


_LAYOUT_OBJECT_LINE = re.compile(
    r"^(?P<depth>\d+)\s+(?P<root_kind>screen|layer_bottom|layer_top|layer_sys)\s+"
    r"class=(?P<cls>\S+)\s+name=(?P<name>\S+)\s+"
    r"x=(?P<x>-?\d+)\s+y=(?P<y>-?\d+)\s+w=(?P<w>-?\d+)\s+h=(?P<h>-?\d+)\s+"
    r"children=(?P<children>\d+)$"
)
_OBJECT_COUNT_LINE = re.compile(r"^object_count=(?P<count>\d+)$")


def _validate_native_layout_dump(
    path: Path,
    *,
    target: str,
    environment: dict,
    commit: str,
    build_id: str,
    prefix: str,
) -> list[str]:
    violations: list[str] = []
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        return [f"{prefix}: cannot read layout dump {path.name}: {error}"]
    header = _parse_kv_lines(text, stop_on_non_kv=True)
    if header.get("schema") != "jsonui-native-launcher-layout-dump/1":
        violations.append(
            f"{prefix}: layout dump schema must be 'jsonui-native-launcher-layout-dump/1', "
            f"got {header.get('schema')!r}"
        )
    if header.get("target") != target:
        violations.append(
            f"{prefix}: layout dump target {header.get('target')!r} != {target!r}"
        )
    for key, env_key in (("width_px", "width_px"), ("height_px", "height_px")):
        raw = header.get(key)
        try:
            parsed = int(raw) if raw is not None else None
        except ValueError:
            parsed = None
        if parsed != environment[env_key]:
            violations.append(
                f"{prefix}: layout dump {key} {raw!r} != target env {environment[env_key]}"
            )
    for key, env_key in (("density", "density"), ("font_scale", "font_scale")):
        if key in header:
            try:
                parsed_float = float(header[key])
            except ValueError:
                violations.append(f"{prefix}: layout dump {key} is not numeric: {header[key]!r}")
            else:
                if not math.isclose(parsed_float, environment[env_key], rel_tol=0.0, abs_tol=1e-6):
                    violations.append(
                        f"{prefix}: layout dump {key} {parsed_float} != target env {environment[env_key]}"
                    )
    if "language" in header and header["language"] != environment["language"]:
        violations.append(
            f"{prefix}: layout dump language {header['language']!r} != target env {environment['language']!r}"
        )
    if "theme" in header and header["theme"] != environment["theme_id"]:
        violations.append(
            f"{prefix}: layout dump theme {header['theme']!r} != target env {environment['theme_id']!r}"
        )
    if header.get("layout_engine") != "lvgl":
        violations.append(
            f"{prefix}: layout dump layout_engine must be 'lvgl', got {header.get('layout_engine')!r}"
        )
    if header.get("source_commit") != commit:
        violations.append(
            f"{prefix}: layout dump source_commit {header.get('source_commit')!r} != manifest commit {commit!r}"
        )
    if header.get("build_id") != build_id:
        violations.append(
            f"{prefix}: layout dump build_id {header.get('build_id')!r} != manifest build_id {build_id!r}"
        )

    # Parse body lines after header: require real LVGL object layout tree,
    # active screen root matching target geometry, and exact object_count footer.
    raw_lines = text.splitlines()
    body_start = 0
    while body_start < len(raw_lines):
        raw = raw_lines[body_start]
        if not raw or raw[0].isspace() or "=" not in raw:
            break
        key = raw.split("=", 1)[0].strip()
        if not key or key == "object_count" or any(ch.isspace() for ch in key):
            break
        body_start += 1

    objects: list[dict[str, Any]] = []
    declared_count: int | None = None
    saw_count = False
    for raw in raw_lines[body_start:]:
        line = raw.strip()
        if not line:
            continue
        count_match = _OBJECT_COUNT_LINE.match(line)
        if count_match:
            if saw_count:
                violations.append(f"{prefix}: layout dump contains duplicate object_count")
            declared_count = int(count_match.group("count"))
            saw_count = True
            continue
        if saw_count:
            violations.append(
                f"{prefix}: layout dump has trailing content after object_count: {line!r}"
            )
            continue
        obj_match = _LAYOUT_OBJECT_LINE.match(line)
        if not obj_match:
            violations.append(f"{prefix}: layout dump malformed object line: {line!r}")
            continue
        objects.append({
            "depth": int(obj_match.group("depth")),
            "root_kind": obj_match.group("root_kind"),
            "cls": obj_match.group("cls"),
            "w": int(obj_match.group("w")),
            "h": int(obj_match.group("h")),
            "children": int(obj_match.group("children")),
        })

    if not objects:
        violations.append(
            f"{prefix}: layout dump body is missing rendered LVGL object entries"
        )
    if declared_count is None:
        violations.append(f"{prefix}: layout dump missing object_count footer")
    elif declared_count != len(objects) or declared_count < 1:
        violations.append(
            f"{prefix}: layout dump object_count={declared_count} does not match "
            f"parsed object lines ({len(objects)})"
        )

    # Validate preorder tree traversal: roots, depths, parent/child counts,
    # non-negative geometry, and effective active screen content.
    expected_roots = ("screen", "layer_bottom", "layer_top", "layer_sys")
    stack: list[dict[str, Any]] = []
    seen_roots: list[str] = []
    screen_descendants: list[dict[str, Any]] = []
    for index, item in enumerate(objects):
        depth = item["depth"]
        root_kind = item["root_kind"]
        declared_children = item["children"]
        if item["w"] < 0 or item["h"] < 0:
            violations.append(
                f"{prefix}: layout dump object[{index}] has negative dimensions "
                f"{item['w']}x{item['h']}"
            )
        if depth == 0:
            if stack:
                for unclosed in stack:
                    violations.append(
                        f"{prefix}: layout dump truncated subtree at {unclosed['root_kind']} "
                        f"depth={unclosed['depth']} (declared children={unclosed['declared']}, "
                        f"found {unclosed['actual']})"
                    )
                stack.clear()
            if root_kind in seen_roots:
                violations.append(
                    f"{prefix}: layout dump contains duplicate depth-0 root {root_kind!r}"
                )
            else:
                seen_roots.append(root_kind)
        else:
            if not stack:
                violations.append(
                    f"{prefix}: layout dump object[{index}] at depth={depth} ({root_kind}) "
                    "has no open parent"
                )
                continue
            parent = stack[-1]
            if root_kind != parent["root_kind"]:
                violations.append(
                    f"{prefix}: layout dump object[{index}] root_kind {root_kind!r} "
                    f"does not match parent root_kind {parent['root_kind']!r}"
                )
            if depth != parent["depth"] + 1:
                violations.append(
                    f"{prefix}: layout dump object[{index}] depth={depth} does not follow "
                    f"parent depth={parent['depth']}"
                )
            parent["actual"] += 1
            if parent["actual"] > parent["declared"]:
                violations.append(
                    f"{prefix}: layout dump {parent['root_kind']} depth={parent['depth']} "
                    f"exceeds declared children={parent['declared']}"
                )
            if root_kind == "screen":
                screen_descendants.append(item)

        stack.append({
            "root_kind": root_kind,
            "depth": depth,
            "declared": declared_children,
            "actual": 0,
        })
        while stack and stack[-1]["actual"] >= stack[-1]["declared"]:
            stack.pop()

    for unclosed in stack:
        violations.append(
            f"{prefix}: layout dump truncated subtree at {unclosed['root_kind']} "
            f"depth={unclosed['depth']} (declared children={unclosed['declared']}, "
            f"found {unclosed['actual']})"
        )

    missing_roots = [root for root in expected_roots if root not in seen_roots]
    if missing_roots:
        violations.append(
            f"{prefix}: layout dump missing required depth-0 root(s): {missing_roots}"
        )

    screen_roots = [
        item for item in objects if item["depth"] == 0 and item["root_kind"] == "screen"
    ]
    if not screen_roots:
        violations.append(
            f"{prefix}: layout dump body missing depth-0 active screen root object"
        )
    else:
        root_obj = screen_roots[0]
        if root_obj["w"] != environment["width_px"] or root_obj["h"] != environment["height_px"]:
            violations.append(
                f"{prefix}: layout dump screen root geometry "
                f"{root_obj['w']}x{root_obj['h']} != target env "
                f"{environment['width_px']}x{environment['height_px']}"
            )
        if root_obj["children"] < 1 or not screen_descendants:
            violations.append(
                f"{prefix}: layout dump active screen has no rendered Launcher child objects"
            )
        elif not any(child["w"] > 0 and child["h"] > 0 for child in screen_descendants):
            violations.append(
                f"{prefix}: layout dump active screen children all have zero rendered geometry"
            )
    return violations


def _validate_native_build_config(
    path: Path,
    *,
    target: str,
    environment: dict,
    prefix: str,
) -> list[str]:
    violations: list[str] = []
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        return [f"{prefix}: cannot read build config {path.name}: {error}"]
    config = _parse_kv_lines(text, stop_on_non_kv=False)
    if config.get("target") != target:
        violations.append(
            f"{prefix}: build config target {config.get('target')!r} != {target!r}"
        )
    for key, env_key in (("width", "width_px"), ("height", "height_px")):
        raw = config.get(key)
        try:
            parsed = int(raw) if raw is not None else None
        except ValueError:
            parsed = None
        if parsed != environment[env_key]:
            violations.append(
                f"{prefix}: build config {key} {raw!r} != target env {environment[env_key]}"
            )
    for key, env_key in (("density", "density"), ("font_scale", "font_scale")):
        raw = config.get(key)
        try:
            parsed_float = float(raw) if raw is not None else None
        except ValueError:
            parsed_float = None
        if parsed_float is None or not math.isclose(
            parsed_float, environment[env_key], rel_tol=0.0, abs_tol=1e-6
        ):
            violations.append(
                f"{prefix}: build config {key} {raw!r} != target env {environment[env_key]}"
            )
    if config.get("language") != environment["language"]:
        violations.append(
            f"{prefix}: build config language {config.get('language')!r} != target env {environment['language']!r}"
        )
    if config.get("theme") != environment["theme_id"]:
        violations.append(
            f"{prefix}: build config theme {config.get('theme')!r} != target env {environment['theme_id']!r}"
        )
    if not config.get("source"):
        violations.append(f"{prefix}: build config must declare a non-empty source")
    return violations


def parse_launcher_config(text: str, target: str) -> dict:
    """Parse either a single-line target `.env` or newline-separated `<target>.build_config.txt`."""
    stripped = text.strip()
    if not stripped:
        raise ValueError("empty launcher config")
    if "\n" not in stripped and "," in stripped:
        return parse_target_env(stripped, target)
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        key = key.strip()
        value = value.strip()
        if not separator or not key or not value or key in values:
            raise ValueError(f"invalid launcher config line: {raw!r}")
        values[key] = value
    if "target" in values and values["target"] != target:
        raise ValueError(f"launcher config target {values['target']!r} != {target!r}")
    required = {"width", "height", "density", "font_scale", "language", "theme"}
    missing = sorted(required - set(values))
    if missing:
        raise ValueError(f"launcher config missing required keys: {missing}")
    env_spec = ",".join(
        f"{key}={values[key]}"
        for key in ("width", "height", "density", "font_scale", "language", "theme")
    )
    return parse_target_env(env_spec, target)


def resolve_launcher_configs(
    raw_specs: list[str] | str | None,
) -> tuple[dict[str, Path], list[str], list[str]]:
    """Resolve --launcher-config entries (repeatable TARGET=PATH or directory)."""
    if not raw_specs:
        return {}, [], []
    specs = [raw_specs] if isinstance(raw_specs, str) else list(raw_specs)
    per_target: dict[str, Path] = {}
    missing: list[str] = []
    violations: list[str] = []
    for spec in specs:
        if "=" in spec:
            target, raw_path = spec.split("=", 1)
            target = target.strip()
            raw_path = raw_path.strip()
            if target not in TARGETS:
                violations.append(
                    f"invalid --launcher-config target {target!r} (expected one of {list(TARGETS)})"
                )
                continue
            if target in per_target:
                violations.append(f"duplicate --launcher-config for target {target!r}")
                continue
            path = Path(raw_path)
            if not path.is_absolute():
                path = ROOT / path
            if not path.is_file():
                missing.append(f"Launcher config for {target} not found: {display_path(path)}")
                continue
            per_target[target] = path
        else:
            path = Path(spec)
            if not path.is_absolute():
                path = ROOT / path
            if path.is_dir():
                for target in TARGETS:
                    env_candidate = path / f"{target}.env"
                    cfg_candidate = path / f"{target}.build_config.txt"
                    chosen = env_candidate if env_candidate.is_file() else cfg_candidate
                    if not chosen.is_file():
                        missing.append(
                            f"Launcher config for {target} not found in {display_path(path)}"
                        )
                    elif target in per_target:
                        violations.append(f"duplicate --launcher-config for target {target!r}")
                    else:
                        per_target[target] = chosen
            elif not path.is_file():
                missing.append(f"Launcher config not found: {display_path(path)}")
            else:
                violations.append(
                    f"bare single-file --launcher-config {display_path(path)!r} cannot cover all "
                    f"targets {list(TARGETS)}; supply a directory containing "
                    "<target>.env / <target>.build_config.txt or repeatable TARGET=PATH entries"
                )
    return per_target, missing, violations


def assess_target_entries(entries: list[dict]) -> tuple[str, list[str], list[str]]:
    violations: list[str] = []
    incomplete: list[str] = []
    if [entry.get("target") for entry in entries] != list(TARGETS):
        violations.append("target evidence must contain exactly 480x480, 800x480, 1024x600")
    for entry in entries:
        target = entry.get("target", "<missing>")
        if not _is_sha256(entry.get("env_sha256")) or entry.get("env_sha256") != entry.get("expected_env_sha256"):
            violations.append(f"{target}: env_sha256 does not match SHA256SUMS")
        if not _is_sha256(entry.get("config_sha256")):
            violations.append(f"{target}: missing canonical geometry/theme/language hash")
        for side in ("app", "launcher"):
            if side == "launcher" and entry.get("launcher_native") is not None:
                continue
            build = entry.get(side)
            if build is None:
                if side == "launcher":
                    incomplete.append(
                        f"{target}: native Launcher evidence not supplied (mode-B Launcher; "
                        "see --emit-launcher-requirements)"
                    )
                else:
                    violations.append(f"{target}: App build evidence missing")
                continue
            if build.get("build_returncode") != 0:
                violations.append(
                    f"{target}/{side}: build_returncode={build.get('build_returncode')!r} (codegen build failed)"
                )
            if not isinstance(build.get("build_log"), str) or not build["build_log"]:
                violations.append(f"{target}/{side}: build log missing")
            if not _is_sha256(build.get("build_log_sha256")):
                violations.append(f"{target}/{side}: build log hash missing")
            if not _is_sha256(build.get("fixture_sha256")):
                violations.append(f"{target}/{side}: fixture hash missing")
            manifest = build.get("artifact_manifest")
            if not isinstance(manifest, list) or not manifest:
                violations.append(f"{target}/{side}: artifact manifest missing")
            else:
                manifest_valid = all(
                    isinstance(item, dict)
                    and isinstance(item.get("path"), str)
                    and bool(item["path"])
                    and _is_sha256(item.get("sha256"))
                    and isinstance(item.get("size_bytes"), int)
                    and not isinstance(item.get("size_bytes"), bool)
                    and item["size_bytes"] >= 0
                    for item in manifest
                )
                if not manifest_valid:
                    violations.append(f"{target}/{side}: artifact manifest entries invalid")
                elif build.get("artifact_manifest_sha256") != artifact_manifest_hash(manifest):
                    violations.append(f"{target}/{side}: artifact manifest hash mismatch")
            artifacts = build.get("artifacts")
            if not isinstance(artifacts, list) or not all(isinstance(name, str) for name in artifacts):
                violations.append(f"{target}/{side}: artifacts list missing")
            else:
                names = set(artifacts)
                if isinstance(manifest, list) and all(isinstance(item, dict) and isinstance(item.get("path"), str) for item in manifest):
                    if names != {item["path"] for item in manifest}:
                        violations.append(f"{target}/{side}: artifacts list does not match manifest")
                if "ir.json" not in names or "file_list_gen.cmake" not in names:
                    violations.append(f"{target}/{side}: required IR/file-list artifacts missing")
                if not any(name.endswith(".c") for name in names):
                    violations.append(f"{target}/{side}: no generated C artifact")
                if not any(name.endswith(".h") for name in names):
                    violations.append(f"{target}/{side}: no generated header artifact")
            environment = build.get("ir_environment")
            if not isinstance(environment, dict):
                violations.append(f"{target}/{side}: ir_environment missing")
                continue
            required = {"width_px", "height_px", "density", "font_scale", "language", "theme_id"}
            if not required <= set(environment):
                violations.append(f"{target}/{side}: ir_environment fields missing")
                continue
            width_value = environment["width_px"]
            height_value = environment["height_px"]
            density_value = environment["density"]
            font_scale_value = environment["font_scale"]

            def valid_number(value: Any) -> bool:
                if isinstance(value, bool):
                    return False
                if isinstance(value, int):
                    return True
                return isinstance(value, float) and math.isfinite(value)

            numbers_valid = all(
                valid_number(value)
                for value in (width_value, height_value, density_value, font_scale_value)
            )
            strings_valid = all(
                isinstance(environment[key], str) and bool(environment[key])
                for key in ("language", "theme_id")
            )
            if not numbers_valid or not strings_valid:
                violations.append(f"{target}/{side}: ir_environment contains invalid values")
                continue
            try:
                expected_width, expected_height = (int(value) for value in target.split("x"))
            except ValueError:
                continue
            if width_value != expected_width or height_value != expected_height:
                violations.append(f"{target}/{side}: ir_environment geometry mismatch")
            if density_value <= 0 or font_scale_value <= 0:
                violations.append(f"{target}/{side}: IR density/font_scale must be positive")
            try:
                actual_config_hash = environment_hash(environment)
            except (KeyError, TypeError, ValueError):
                violations.append(f"{target}/{side}: cannot hash ir_environment")
            else:
                if actual_config_hash != entry.get("config_sha256"):
                    violations.append(f"{target}/{side}: ir_environment config_sha256 mismatch")
            if side == "launcher":
                for field in ("config_sha256", "config_environment_sha256", "build_config_sha256"):
                    if not _is_sha256(build.get(field)):
                        violations.append(f"{target}/{side}: {field} missing")
                if build.get("config_environment_sha256") != entry.get("config_sha256"):
                    violations.append(f"{target}/{side}: actual Launcher config_environment_sha256 mismatch")
                if build.get("config_sha256") != entry.get("config_sha256"):
                    violations.append(f"{target}/{side}: Launcher config_sha256 mismatch")
        app = entry.get("app")
        launcher = entry.get("launcher")
        native_launcher = entry.get("launcher_native")
        if native_launcher is not None:
            try:
                expected_width, expected_height = (int(value) for value in target.split("x"))
            except ValueError:
                expected_width = expected_height = None
            if (
                native_launcher.get("width_px") != expected_width
                or native_launcher.get("height_px") != expected_height
            ):
                violations.append(f"{target}: native Launcher geometry does not match target env")
        if isinstance(app, dict) and isinstance(launcher, dict):
            if app.get("ir_environment") != launcher.get("ir_environment"):
                violations.append(f"{target}: Launcher/App ir_environment mismatch")
            if entry.get("config_sha256") != launcher.get("config_sha256"):
                violations.append(f"{target}: Launcher/App config_sha256 mismatch")
    if violations:
        return "FAIL", violations, incomplete
    if incomplete:
        return "INCOMPLETE", violations, incomplete
    return "PASS", violations, incomplete


def load_target_hashes(path: Path) -> dict[str, str]:
    hashes: dict[str, str] = {}
    for line_number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not raw.strip():
            continue
        parts = raw.split(maxsplit=1)
        if len(parts) != 2 or len(parts[0]) != 64:
            raise ValueError(f"invalid SHA256SUMS line {line_number}")
        digest, filename = parts
        hashes[filename.strip()] = digest.strip()
    if not hashes:
        raise ValueError("SHA256SUMS contains no entries")
    return hashes


def build_target_side(
    doc: Path,
    out: Path,
    name: str,
    env_spec: str,
    ir_dump: Path,
    log_path: Path,
) -> dict:
    if out.exists():
        raise FileExistsError(f"refusing to replace existing target output: {out}")
    command = [
        sys.executable, "-m", "jsonui_codegen", "build",
        "--doc", str(doc),
        "--out", str(out),
        "--name", name,
        "--env", env_spec,
        "--ir-dump", str(ir_dump),
        "--force",
    ]
    env = os.environ.copy()
    env["PYTHONPATH"] = str(ROOT / "tools" / "jsonui_codegen")
    result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, check=False)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text(
        shlex.join(command) + "\n" + result.stdout + result.stderr,
        encoding="utf-8",
    )
    manifest = artifact_manifest(out)
    return {
        "build_returncode": result.returncode,
        "build_log": display_path(log_path),
        "build_log_sha256": sha256_file(log_path),
        "fixture_sha256": sha256_file(doc) if doc.is_file() else None,
        "artifacts": [item["path"] for item in manifest],
        "artifact_manifest": manifest,
        "artifact_manifest_sha256": artifact_manifest_hash(manifest),
        "ir_environment": read_ir_environment(out / "ir.json"),
    }


def run_target_consistency(args: argparse.Namespace, report_path: Path) -> int:
    targets_dir = Path(args.targets_dir)
    if not targets_dir.is_absolute():
        targets_dir = ROOT / targets_dir
    app_doc = Path(args.app_doc)
    if not app_doc.is_absolute():
        app_doc = ROOT / app_doc
    ir_dump = Path(args.ir_dump)
    if not ir_dump.is_absolute():
        ir_dump = ROOT / ir_dump
    launcher_doc = Path(args.launcher_doc) if args.launcher_doc else None
    launcher_configs, launcher_config_missing, launcher_config_violations = resolve_launcher_configs(
        args.launcher_config
    )
    launcher_native = (
        Path(args.launcher_native_evidence) if args.launcher_native_evidence else None
    )
    if launcher_doc is not None and not launcher_doc.is_absolute():
        launcher_doc = ROOT / launcher_doc
    if launcher_native is not None and not launcher_native.is_absolute():
        launcher_native = ROOT / launcher_native

    report_path.parent.mkdir(parents=True, exist_ok=True)
    missing_inputs = []
    if not app_doc.is_file():
        missing_inputs.append(f"App document not found: {display_path(app_doc)}")
    if not ir_dump.is_file():
        missing_inputs.append(f"jsonui_ir_dump not found: {display_path(ir_dump)}")
    if not (targets_dir / "SHA256SUMS").is_file():
        missing_inputs.append(f"SHA256SUMS not found: {display_path(targets_dir / 'SHA256SUMS')}")
    if launcher_doc is not None and not launcher_doc.is_file():
        missing_inputs.append(f"Launcher document not found: {display_path(launcher_doc)}")
    missing_inputs.extend(launcher_config_missing)
    if launcher_native is not None and not launcher_native.is_file():
        missing_inputs.append(
            f"native Launcher evidence not found: {display_path(launcher_native)}"
        )
    if missing_inputs:
        report = {
            "schema": "jsonui-target-consistency/1",
            "status": "INCOMPLETE",
            "board": "host",
            "commit": current_commit(),
            "build_id": current_commit(),
            "targets": [],
            "violations": [],
            "incomplete": missing_inputs,
        }
        report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(f"target consistency report: {report_path} (status=INCOMPLETE)")
        for item in missing_inputs:
            print(f"[INCOMPLETE] {item}")
        return 2

    work_dir = create_target_work_dir(report_path)
    violations: list[str] = list(launcher_config_violations)
    incomplete: list[str] = []
    try:
        expected_hashes = load_target_hashes(targets_dir / "SHA256SUMS")
    except (OSError, UnicodeError, ValueError) as error:
        expected_hashes = {}
        violations.append(f"cannot read SHA256SUMS: {error}")

    commit = current_commit()
    native_targets: dict[str, dict] = {}
    if launcher_native is not None:
        try:
            raw_native = json.loads(
                launcher_native.read_text(encoding="utf-8"),
                object_pairs_hook=_reject_duplicate_keys,
            )
        except (OSError, UnicodeError, ValueError) as error:
            violations.append(f"cannot read native Launcher evidence: {error}")
        else:
            native_targets, native_violations, native_incomplete = (
                validate_launcher_native_evidence(
                    raw_native,
                    targets_dir,
                    args.expected_commit or commit,
                    evidence_dir=launcher_native.parent.resolve(),
                )
            )
            violations.extend(native_violations)
            incomplete.extend(native_incomplete)
    entries = []
    for target in TARGETS:
        env_path = targets_dir / f"{target}.env"
        try:
            env_spec = env_path.read_text(encoding="utf-8").strip()
            environment = parse_target_env(env_spec, target)
            env_hash = sha256_file(env_path)
            config_hash = environment_hash(environment)
        except (OSError, UnicodeError, ValueError) as error:
            violations.append(f"{target}: invalid env: {error}")
            entries.append({
                "target": target,
                "env_sha256": None,
                "expected_env_sha256": expected_hashes.get(env_path.name),
                "config_sha256": None,
                "app": None,
                "launcher": None,
            })
            continue

        identifier = target.replace("x", "_")
        app = build_target_side(
            app_doc,
            work_dir / target / "app",
            f"app_{identifier}",
            env_spec,
            ir_dump,
            work_dir / target / "app-build.log",
        )
        launcher = None
        if launcher_doc is not None and (launcher_configs or launcher_config_violations):
            target_launcher_config = launcher_configs.get(target)
            if target_launcher_config is None:
                if not launcher_config_violations:
                    violations.append(f"{target}: missing --launcher-config for target")
            else:
                try:
                    launcher_config_spec = target_launcher_config.read_text(encoding="utf-8")
                    launcher_environment = parse_launcher_config(launcher_config_spec, target)
                    launcher_config_hash = environment_hash(launcher_environment)
                    launcher_build_config_hash = sha256_file(target_launcher_config)
                    launcher_env_spec = (
                        f"width={launcher_environment['width_px']},"
                        f"height={launcher_environment['height_px']},"
                        f"density={launcher_environment['density']},"
                        f"font_scale={launcher_environment['font_scale']},"
                        f"language={launcher_environment['language']},"
                        f"theme={launcher_environment['theme_id']}"
                    )
                except (OSError, UnicodeError, ValueError) as error:
                    violations.append(f"{target}: invalid Launcher config: {error}")
                else:
                    launcher = build_target_side(
                        launcher_doc,
                        work_dir / target / "launcher",
                        f"launcher_{identifier}",
                        launcher_env_spec,
                        ir_dump,
                        work_dir / target / "launcher-build.log",
                    )
                    launcher["config_sha256"] = launcher_config_hash
                    launcher["config_environment_sha256"] = launcher_config_hash
                    launcher["build_config_sha256"] = launcher_build_config_hash
        entries.append({
            "target": target,
            "env_sha256": env_hash,
            "expected_env_sha256": expected_hashes.get(env_path.name),
            "config_sha256": config_hash,
            "app": app,
            "launcher": launcher,
            "launcher_native": native_targets.get(target),
        })

    status, assessment_violations, assessment_incomplete = assess_target_entries(entries)
    violations.extend(assessment_violations)
    incomplete.extend(assessment_incomplete)
    if violations:
        status = "FAIL"
    elif incomplete:
        status = "INCOMPLETE"
    report = {
        "schema": "jsonui-target-consistency/1",
        "status": status,
        "board": "host",
        "commit": commit,
        "build_id": commit,
        "work_dir": display_path(work_dir),
        "app_fixture": {
            "path": display_path(app_doc),
            "sha256": sha256_file(app_doc) if app_doc.is_file() else None,
        },
        "launcher_inputs": {
            "doc": display_path(launcher_doc) if launcher_doc else None,
            "config": (
                {target: display_path(path) for target, path in sorted(launcher_configs.items())}
                if launcher_configs
                else None
            ),
            "native_evidence": display_path(launcher_native) if launcher_native else None,
        },
        "targets": entries,
        "violations": violations,
        "incomplete": incomplete,
    }
    report_path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"target consistency report: {report_path} (status={status})")
    for item in violations:
        print(f"[FAIL] {item}")
    for item in incomplete:
        print(f"[INCOMPLETE] {item}")
    return 0 if status == "PASS" else 1 if status == "FAIL" else 2


def make_step(
    name: str,
    command: list[str],
    *,
    cwd: Path = ROOT,
    env: dict[str, str] | None = None,
) -> tuple[str, list[str], Path, dict[str, str] | None]:
    return name, command, cwd, env


def build_steps(
    args: argparse.Namespace,
    report_dir: Path,
) -> list[tuple[str, list[str], Path, dict[str, str] | None]]:
    steps: list[tuple[str, list[str], Path, dict[str, str] | None]] = []
    env = os.environ.copy()
    python_path = [str(ROOT / "tools" / "jsonui_codegen")]
    if env.get("PYTHONPATH"):
        python_path.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(python_path)

    if "unit" in args.layers:
        steps.append(make_step(
            "c-unit-tests",
            [
                sys.executable, "-m", "unittest",
                "tools.jsonui_codegen.tests.test_perf_acceptance",
                "tools.jsonui_codegen.tests.test_collect_p5_log",
                "tools.verification.test_lvgl_counting_probe",
                "tools.verification.test_run_all",
            ],
            env=env,
        ))

    if "data-target" in args.layers:
        build_dir = Path(args.host_build_dir)
        steps.append(make_step(
            "subject-parity",
            [str(build_dir / "jsonui_binding_parity_test")],
            env=env,
        ))
        steps.append(make_step(
            "resource-lifecycle",
            [str(build_dir / "jsonui_resource_test")],
            env=env,
        ))
        target_command = [
            sys.executable, str(ROOT / "tools" / "verification" / "run_all.py"),
            "--internal-target-consistency",
            "--targets-dir", args.targets_dir,
            "--app-doc", args.app_doc,
            "--ir-dump", args.ir_dump,
            "--target-output", str(report_dir / "target-consistency.json"),
        ]
        if args.launcher_doc:
            target_command += ["--launcher-doc", args.launcher_doc]
        if args.launcher_config:
            configs = (
                [args.launcher_config]
                if isinstance(args.launcher_config, str)
                else list(args.launcher_config)
            )
            for item in configs:
                target_command += ["--launcher-config", item]
        if getattr(args, "launcher_native_evidence", None):
            target_command += [
                "--launcher-native-evidence", args.launcher_native_evidence,
            ]
        steps.append(make_step("target-consistency", target_command, env=env))

    if "host" in args.layers:
        steps.append(make_step(
            "host-gates",
            [sys.executable, "tools/golden/run_all_gates.py", *compiler_args(args)],
            env=env,
        ))

    if "nm" in args.layers:
        steps.append(make_step(
            "no-json-runtime-symbols",
            [
                sys.executable, "tools/golden/check_no_runtime_symbols.py",
                "--build-dir", args.host_build_dir,
            ],
            env=env,
        ))

    if "perf-host" in args.layers:
        command = [
            sys.executable, "tools/golden/run_bench.py",
            "--build-dir", args.host_build_dir,
            "--samples", args.bench_samples,
            "--iterations", str(args.bench_iterations),
            "--report", str(report_dir / "perf-host-report.json"),
            "--cc", args.cc,
            "--cxx", args.cxx,
            "--lvgl-dir", args.lvgl_dir,
            "--lv-conf", args.lv_conf,
        ]
        if args.system_boost:
            command.append("--system-boost")
        else:
            command.append(f"--boost-root={args.boost_root}")
        steps.append(make_step("perf-host-observational", command, env=env))

    if "resource" in args.layers:
        command = [
            sys.executable, "tools/verification/lvgl_counting_probe.py",
            "--report", str(report_dir / "lvgl-probe-report.json"),
        ]
        if getattr(args, "probe_log", None):
            command += ["--log", args.probe_log]
        if getattr(args, "probe_expected_rounds", None) is not None:
            command += ["--expected-rounds", str(args.probe_expected_rounds)]
        steps.append(make_step("resource-no-growth", command, env=env))

    if "perf" in args.layers:
        command = [
            sys.executable, "tools/golden/check_perf_acceptance.py",
            "--report", str(report_dir / "perf-acceptance.json"),
            "--expected-commit",
            getattr(args, "expected_commit", None) or current_commit(),
            "--expected-build-id",
            getattr(args, "expected_build_id", None) or current_commit(),
        ]
        if args.perf_input:
            command += ["--input", args.perf_input]
        elif args.perf_log:
            command += ["--log", args.perf_log]
        steps.append(make_step("perf-acceptance", command, env=env))

    return steps


def preflight_steps(
    steps: list[tuple[str, list[str], Path, dict[str, str] | None]],
) -> list[dict]:
    """Return missing executable/script/fixture entries without running anything."""
    file_options = {
        "--doc", "--app-doc", "--launcher-doc",
        "--perf-input", "--perf-log", "--input", "--log", "--lv-conf",
        "--probe-log", "--launcher-native-evidence",
    }
    directory_options = {"--targets-dir", "--build-dir", "--host-build-dir", "--lvgl-dir", "--boost-root"}
    executable_options = {"--ir-dump"}
    failures = []
    for name, command, _cwd, _env in steps:
        missing: list[str] = []
        executable = command[0]
        if Path(executable).is_absolute() or "/" in executable:
            path = Path(executable)
            if not path.is_absolute():
                path = ROOT / path
            if not path.is_file() or not os.access(path, os.X_OK):
                missing.append(str(path))
        elif shutil.which(executable) is None:
            missing.append(executable)
        for index, item in enumerate(command[1:], 1):
            if not isinstance(item, str):
                continue
            option = command[index - 1]
            if option == "--launcher-config":
                _per_target, cfg_missing, _cfg_violations = resolve_launcher_configs([item])
                missing.extend(cfg_missing)
            elif option in file_options | executable_options:
                path = Path(item)
                if not path.is_absolute():
                    path = ROOT / path
                if not path.is_file() or (option in executable_options and not os.access(path, os.X_OK)):
                    missing.append(str(path))
            elif option in directory_options:
                path = Path(item)
                if not path.is_absolute():
                    path = ROOT / path
                if not path.is_dir():
                    missing.append(str(path))
            elif item.startswith("tools/") and item.endswith(".py"):
                if not (ROOT / item).is_file():
                    missing.append(item)
            elif item.startswith("build/") and Path(item).suffix == "":
                if not (ROOT / item).exists():
                    missing.append(item)
        if missing:
            failures.append({"step": name, "missing": sorted(set(missing))})
    return failures


def run_step(
    name: str,
    command: list[str],
    cwd: Path,
    env: dict[str, str] | None,
) -> dict:
    print(f"+ {name}: {' '.join(str(item) for item in command)}", flush=True)
    started = time.monotonic()
    result = subprocess.run(command, cwd=cwd, env=env, check=False)
    elapsed = time.monotonic() - started
    if result.returncode == 0:
        status = "PASS"
    elif result.returncode == 2:
        status = "INCOMPLETE"
    else:
        status = "FAIL"
    return {
        "step": name,
        "command": [str(item) for item in command],
        "returncode": result.returncode,
        "elapsed_seconds": round(elapsed, 3),
        "status": status,
    }


def overall_status(results: list[dict]) -> str:
    if not results:
        return "INCOMPLETE"
    statuses = {result["status"] for result in results}
    if "FAIL" in statuses:
        return "FAIL"
    if "INCOMPLETE" in statuses:
        return "INCOMPLETE"
    return "PASS"


def current_commit() -> str:
    result = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=False,
    )
    return result.stdout.strip() if result.returncode == 0 else "unknown"


def write_report(path: Path, layers: list[str], results: list[dict]) -> dict:
    commit = current_commit()
    board_scope = []
    target_scope = []
    if any(layer != "perf" and layer != "resource" for layer in layers):
        board_scope.append("host")
        target_scope.append("host-golden")
    if "resource" in layers:
        board_scope.append("probe-input")
        target_scope.append("probe-input")
    if "perf" in layers:
        board_scope.append("perf-input")
        target_scope.append("perf-input")
    report = {
        "schema": "jsonui-verification-report/2",
        "commit": commit,
        "build_id": commit,
        "board_scope": board_scope,
        "target_scope": target_scope,
        "layers": layers,
        "status": overall_status(results),
        "steps": results,
        "failures": [result["step"] for result in results if result["status"] == "FAIL"],
        "incomplete": [result["step"] for result in results if result["status"] == "INCOMPLETE"],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--layers", default=DEFAULT_LAYERS,
        help=f"comma-separated layers; supported: {', '.join(KNOWN_LAYERS)}",
    )
    parser.add_argument("--report", default="build/verification/report.json")
    perf_inputs = parser.add_mutually_exclusive_group()
    perf_inputs.add_argument("--perf-input", help="structured performance acceptance JSON")
    perf_inputs.add_argument("--perf-log", help="legacy P5 log (diagnostic; cannot PASS)")
    parser.add_argument(
        "--require-perf-acceptance", action="store_true",
        help="deprecated: perf acceptance is fail-closed by default",
    )
    parser.add_argument("--bench-samples", default="hello")
    parser.add_argument("--bench-iterations", type=int, default=10)
    parser.add_argument("--host-build-dir", default="build/golden/host2")
    parser.add_argument("--targets-dir", default="tools/jsonui_codegen/targets")
    parser.add_argument("--app-doc", default="tools/jsonui_codegen/samples/hello/root.json")
    parser.add_argument("--launcher-doc", help="optional JSON UI Launcher document for target parity")
    parser.add_argument(
        "--launcher-config",
        action="append",
        help=(
            "optional Launcher build config: directory containing <target>.env or "
            "<target>.build_config.txt, or repeatable TARGET=PATH (one per target: "
            "480x480, 800x480, 1024x600)"
        ),
    )
    parser.add_argument(
        "--launcher-native-evidence",
        help="native mode-B Launcher alignment manifest (see --emit-launcher-requirements)",
    )
    parser.add_argument(
        "--emit-launcher-requirements", action="store_true",
        help="print the native mode-B Launcher alignment requirement and exit",
    )
    parser.add_argument(
        "--probe-log", help="serial log with LVGL_PROBE lines for numeric no-growth judging",
    )
    parser.add_argument(
        "--probe-expected-rounds",
        type=int,
        default=None,
        help="minimum complete probe rounds required when judging --probe-log",
    )
    parser.add_argument(
        "--expected-commit", help="expected commit for performance evidence (default: HEAD)",
    )
    parser.add_argument("--expected-build-id", help="expected firmware build id")
    parser.add_argument("--ir-dump", default="build/tools/jsonui_codegen_host/jsonui_ir_dump")
    parser.add_argument("--internal-target-consistency", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--target-output", default="build/verification/target-consistency.json")
    parser.add_argument("--cc", default=os.environ.get("CC", "gcc-13"))
    parser.add_argument("--cxx", default=os.environ.get("CXX", "g++-13"))
    parser.add_argument("--boost-root", default=os.environ.get("BOOST_ROOT", "/opt/boost-1.87"))
    parser.add_argument("--system-boost", action="store_true")
    parser.add_argument(
        "--lvgl-dir",
        default=os.environ.get(
            "JSONUI_LVGL_DIR",
            str(Path.home() / "sdk/code/open_source_release/code/esp-brookesia-toolkit/simulator/components/lvgl"),
        ),
    )
    parser.add_argument(
        "--lv-conf",
        default=os.environ.get("JSONUI_LV_CONF", str(ROOT / "tools/golden/host/lv_conf.h")),
    )
    args = parser.parse_args(argv)

    if args.emit_launcher_requirements:
        targets_dir = Path(args.targets_dir)
        if not targets_dir.is_absolute():
            targets_dir = ROOT / targets_dir
        print(json.dumps(launcher_alignment_descriptor(targets_dir), indent=2, sort_keys=True))
        return 0

    if args.internal_target_consistency:
        return run_target_consistency(args, Path(args.target_output).resolve())

    args.layers = parse_layers(args.layers)
    report_path = Path(args.report).resolve()
    steps = build_steps(args, report_path.parent)
    missing = preflight_steps(steps)
    if missing:
        results = [
            {"step": item["step"], "status": "INCOMPLETE", "missing": item["missing"]}
            for item in missing
        ]
        report = write_report(report_path, args.layers, results)
        print(f"verification report: {report_path} (status={report['status']})")
        for item in missing:
            print(f"  - INCOMPLETE {item['step']}: missing {', '.join(item['missing'])}", file=sys.stderr)
        return 2

    results = [run_step(name, command, cwd, env) for name, command, cwd, env in steps]
    report = write_report(report_path, args.layers, results)
    print(f"verification report: {report_path} (status={report['status']})")
    if report["status"] == "FAIL":
        for failure in report["failures"]:
            print(f"  - FAIL {failure}", file=sys.stderr)
        return 1
    if report["status"] == "INCOMPLETE":
        for incomplete in report["incomplete"]:
            print(f"  - INCOMPLETE {incomplete}", file=sys.stderr)
        return 2
    print("=== verification PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
