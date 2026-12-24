#!/usr/bin/env python3
"""Check and generate the reviewed JSON UI fixture ledger.

``tools/verification/fixtures.yaml`` intentionally uses JSON-compatible
YAML so the gate remains standard-library-only on Python 3.8+.  A hash mismatch is
FAIL; a missing required fixture is INCOMPLETE.  Unlocked fixtures are inventoried
but never silently treated as accepted core inputs.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import re
import sys
from pathlib import Path, PurePosixPath
from typing import Any

SCHEMA = "jsonui-fixtures/1"
CLOSURE_SCHEMA = "jsonui-migration-closure/1"
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
MIGRATION_OWNERS = {"0", "A", "B", "C", "D", "E"}
CASE_ID_RE = re.compile(r"^(POC-[A-Z][A-Z0-9-]*|IT-0[1-8])$")


class ManifestError(ValueError):
    """The ledger itself is malformed and cannot be trusted."""


def load_document(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ManifestError(f"cannot read JSON-compatible YAML manifest {path}: {error}") from error
    if not isinstance(data, dict):
        raise ManifestError("fixture manifest must be an object")
    return data


def _safe_relative_path(value: Any) -> PurePosixPath:
    if not isinstance(value, str) or not value or "\\" in value or "\x00" in value:
        raise ManifestError("fixture path must be a non-empty POSIX relative path")
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
        raise ManifestError(f"fixture path must be a relative path without '..': {value!r}")
    return path


def resolve_fixture(root: Path, relative: str) -> Path:
    """Resolve a ledger path without permitting absolute paths or symlink escapes."""
    relative_path = _safe_relative_path(relative)
    resolved_root = root.resolve()
    candidate = resolved_root.joinpath(*relative_path.parts)
    current = resolved_root
    for part in relative_path.parts:
        current = current / part
        if current.is_symlink():
            raise ManifestError(f"fixture path contains a symlink: {relative!r}")
    try:
        candidate.resolve().relative_to(resolved_root)
    except ValueError as error:
        raise ManifestError(f"fixture path escapes repository root: {relative!r}") from error
    return candidate


def sha256_path(path: Path) -> str:
    """Hash a file or a deterministic directory tree."""
    digest = hashlib.sha256()
    if path.is_symlink():
        raise ManifestError(f"refusing to hash symlink: {path}")
    if path.is_file():
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    if not path.is_dir():
        raise ManifestError(f"fixture is not a regular file or directory: {path}")
    def ignored(name: str) -> bool:
        return (
            name in {".git", "__pycache__", ".pytest_cache"}
            or name == "build"
            or name.startswith("build_")
        )

    collected: list[Path] = []
    for current, dirnames, filenames in os.walk(path):
        dirnames[:] = sorted(name for name in dirnames if not ignored(name))
        current_path = Path(current)
        collected.extend(current_path / name for name in dirnames)
        collected.extend(
            current_path / name for name in filenames
            if not ignored(name) and not name.endswith((".pyc", ".pyo"))
        )
    for child in sorted(collected, key=lambda item: item.relative_to(path).as_posix()):
        if child.is_symlink():
            raise ManifestError(f"refusing to hash symlink: {child}")
        relative = child.relative_to(path).as_posix()
        digest.update(relative.encode("utf-8") + b"\0")
        if child.is_file():
            digest.update(b"file\0")
            with child.open("rb") as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    digest.update(chunk)
        elif child.is_dir():
            digest.update(b"dir\0")
        else:
            raise ManifestError(f"unsupported fixture entry: {child}")
        digest.update(b"\0")
    return digest.hexdigest()


def _validate(data: dict) -> list[dict]:
    if data.get("schema") != SCHEMA:
        raise ManifestError(f"schema must be {SCHEMA!r}")
    fixtures = data.get("fixtures")
    if not isinstance(fixtures, list) or not fixtures:
        raise ManifestError("fixtures must be a non-empty list")
    identifiers: set[str] = set()
    paths: set[str] = set()
    validated: list[dict] = []
    for index, raw in enumerate(fixtures):
        prefix = f"fixtures[{index}]"
        if not isinstance(raw, dict):
            raise ManifestError(f"{prefix} must be an object")
        identifier = raw.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", identifier):
            raise ManifestError(f"{prefix}.id is invalid")
        if identifier in identifiers:
            raise ManifestError(f"duplicate fixture id: {identifier}")
        identifiers.add(identifier)
        relative = raw.get("path")
        _safe_relative_path(relative)
        if relative in paths:
            raise ManifestError(f"duplicate fixture path: {relative}")
        paths.add(relative)
        locked = raw.get("locked")
        if not isinstance(locked, bool):
            raise ManifestError(f"{prefix}.locked must be boolean")
        expected = raw.get("sha256")
        if expected is not None and (not isinstance(expected, str) or not SHA256_RE.fullmatch(expected)):
            raise ManifestError(f"{prefix}.sha256 must be null or 64 lowercase hexadecimal characters")
        if locked and expected is None:
            raise ManifestError(f"{prefix}: locked fixture requires sha256")
        cases = raw.get("cases")
        if not isinstance(cases, list) or not cases or not all(isinstance(item, str) and item for item in cases):
            raise ManifestError(f"{prefix}.cases must be a non-empty string list")
        if not isinstance(raw.get("source"), str) or not raw["source"]:
            raise ManifestError(f"{prefix}.source must be a non-empty string")
        validated.append(dict(raw))
    return validated


def _validate_closure(data: dict, fixture_ids: set[str]) -> list[dict]:
    """Validate the migration-closure ledger (06 §9) without touching the tree."""
    entries = data.get("migration_closure", [])
    if not isinstance(entries, list):
        raise ManifestError("migration_closure must be a list")
    identifiers: set[str] = set()
    validated: list[dict] = []
    for index, raw in enumerate(entries):
        prefix = f"migration_closure[{index}]"
        if not isinstance(raw, dict):
            raise ManifestError(f"{prefix} must be an object")
        identifier = raw.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", identifier):
            raise ManifestError(f"{prefix}.id is invalid")
        if identifier in identifiers:
            raise ManifestError(f"duplicate migration closure id: {identifier}")
        identifiers.add(identifier)
        if raw.get("owner") not in MIGRATION_OWNERS:
            raise ManifestError(f"{prefix}.owner must be one of {sorted(MIGRATION_OWNERS)}")
        cases = raw.get("cases")
        if not isinstance(cases, list) or not cases or not all(
            isinstance(item, str) and CASE_ID_RE.fullmatch(item) for item in cases
        ):
            raise ManifestError(f"{prefix}.cases must be a non-empty list of PoC/IT ids")
        for key in ("files", "tests"):
            values = raw.get(key)
            if not isinstance(values, list) or not values:
                raise ManifestError(f"{prefix}.{key} must be a non-empty list")
            for value in values:
                _safe_relative_path(value)
        fixtures = raw.get("fixtures")
        if not isinstance(fixtures, list) or not fixtures:
            raise ManifestError(f"{prefix}.fixtures must be a non-empty list")
        unknown = [item for item in fixtures if item not in fixture_ids]
        if unknown:
            raise ManifestError(f"{prefix}.fixtures references unknown fixture(s): {', '.join(unknown)}")
        if not isinstance(raw.get("source"), str) or not raw["source"]:
            raise ManifestError(f"{prefix}.source must be a non-empty string")
        validated.append(dict(raw))
    return validated


def check_closure(
    data: dict,
    root: Path,
    *,
    cases: list[str] | None = None,
) -> dict:
    """Check that each migrated package still ships its full dependency closure.

    A missing file/test/fixture is INCOMPLETE (06 §9: missing dependencies may
    not be replaced by historical PASS).  A malformed ledger or unsafe path is
    FAIL.  The check never creates or repairs files.
    """
    try:
        fixtures = _validate(data)
        fixture_ids = {item["id"] for item in fixtures}
        entries = _validate_closure(data, fixture_ids)
    except ManifestError as error:
        return {
            "schema": CLOSURE_SCHEMA,
            "status": "FAIL",
            "scope": "invalid-migration-closure",
            "entries": [],
            "violations": [str(error)],
            "incomplete": [],
        }
    selected = [
        item for item in entries
        if cases is None or set(item["cases"]) & set(cases)
    ]
    if cases is not None and not selected:
        return {
            "schema": CLOSURE_SCHEMA,
            "status": "INCOMPLETE",
            "scope": "case-migration-closure",
            "entries": [],
            "violations": [],
            "incomplete": [f"no migration closure registered for case(s): {', '.join(cases)}"],
        }
    results: list[dict] = []
    violations: list[str] = []
    incomplete: list[str] = []
    for item in selected:
        identifier = item["id"]
        missing: list[str] = []
        for kind in ("files", "tests"):
            for relative in item[kind]:
                try:
                    path = resolve_fixture(root, relative)
                except ManifestError as error:
                    violations.append(f"{identifier}: {error}")
                    continue
                if not path.exists():
                    missing.append(f"{kind}: {relative}")
        for relative in item["fixtures"]:
            fixture = next(entry for entry in fixtures if entry["id"] == relative)
            try:
                path = resolve_fixture(root, fixture["path"])
            except ManifestError as error:
                violations.append(f"{identifier}: fixture {relative}: {error}")
                continue
            if not path.exists():
                missing.append(f"fixtures: {relative} ({fixture['path']})")
        if missing:
            incomplete.extend(f"{identifier}: missing {entry}" for entry in missing)
        results.append({
            "id": identifier,
            "owner": item["owner"],
            "cases": item["cases"],
            "status": "FAIL" if violations else ("INCOMPLETE" if missing else "PASS"),
            "missing": missing,
        })
    status = "FAIL" if violations else ("INCOMPLETE" if incomplete else "PASS")
    return {
        "schema": CLOSURE_SCHEMA,
        "status": status,
        "scope": "all-migration-closures" if cases is None else "case-migration-closure",
        "entries": results,
        "violations": violations,
        "incomplete": incomplete,
    }


def check_manifest(
    data: dict,
    root: Path,
    *,
    cases: list[str] | None = None,
    include_unlocked: bool = False,
) -> dict:
    """Inspect fixtures without changing their locked values."""
    try:
        fixtures = _validate(data)
    except ManifestError as error:
        return {
            "schema": "jsonui-fixture-report/1",
            "status": "FAIL",
            "scope": "invalid-manifest",
            "fixtures": [],
            "violations": [str(error)],
            "incomplete": [],
        }
    selected = [
        item for item in fixtures
        if cases is None or set(item["cases"]) & set(cases)
    ]
    if cases is not None and not selected:
        return {
            "schema": "jsonui-fixture-report/1",
            "status": "INCOMPLETE",
            "scope": "case-fixtures",
            "fixtures": [],
            "violations": [],
            "incomplete": [f"no fixtures registered for case(s): {', '.join(cases)}"],
        }
    results: list[dict] = []
    violations: list[str] = []
    incomplete: list[str] = []
    for item in selected:
        identifier = item["id"]
        relative = item["path"]
        actual = None
        try:
            path = resolve_fixture(root, relative)
            if not path.exists():
                if item["locked"] or include_unlocked:
                    incomplete.append(f"{identifier}: required fixture missing: {relative}")
                results.append({**item, "status": "MISSING" if item["locked"] else "UNLOCKED", "actual_sha256": None})
                continue
            actual = sha256_path(path)
        except ManifestError as error:
            violations.append(f"{identifier}: {error}")
            results.append({**item, "status": "INVALID", "actual_sha256": None})
            continue
        if item["locked"]:
            if actual != item["sha256"]:
                violations.append(f"{identifier}: hash mismatch for {relative}")
                status = "FAIL"
            else:
                status = "PASS"
        else:
            status = "UNLOCKED"
            if include_unlocked:
                incomplete.append(f"{identifier}: fixture is not locked: {relative}")
        results.append({**item, "status": status, "actual_sha256": actual})
    if violations:
        status = "FAIL"
    elif incomplete:
        status = "INCOMPLETE"
    else:
        status = "PASS"
    return {
        "schema": "jsonui-fixture-report/1",
        "status": status,
        "scope": "all-selected-fixtures" if include_unlocked else "locked-fixtures",
        "fixtures": results,
        "violations": violations,
        "failures": violations,
        "incomplete": incomplete,
        "unlocked_count": sum(not item["locked"] for item in selected),
    }


def generate_manifest(data: dict, root: Path) -> dict:
    """Generate reviewed hash candidates while preserving validated top-level fields."""
    fixtures = _validate(data)
    if "migration_closure" in data:
        _validate_closure(data, {item["id"] for item in fixtures})
    generated = []
    for item in fixtures:
        path = resolve_fixture(root, item["path"])
        digest = sha256_path(path) if path.exists() else None
        generated.append({**item, "sha256": digest})
    result = {
        key: copy.deepcopy(value)
        for key, value in data.items()
        if key != "fixtures"
    }
    result["schema"] = SCHEMA
    result["fixtures"] = generated
    return result


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    for name in ("check", "generate", "closure"):
        sub = subparsers.add_parser(name)
        sub.add_argument("--manifest", required=True)
        sub.add_argument("--repo", default=".")
        sub.add_argument("--case", action="append", default=[], help="case id; repeat to select fixtures")
        sub.add_argument("--report")
        if name == "check":
            sub.add_argument("--require-all", action="store_true", help="missing/unlocked selected fixtures are INCOMPLETE")
            sub.add_argument("--check-closure", action="store_true", help="also require each migrated package dependency closure")
        elif name == "generate":
            sub.add_argument("--output", required=True, help="generated JSON-compatible YAML candidate")
    args = parser.parse_args(argv)
    manifest_path = Path(args.manifest)
    root = Path(args.repo)
    try:
        data = load_document(manifest_path)
        if args.command == "generate":
            report = generate_manifest(data, root)
            _write_json(Path(args.output), report)
            print(f"fixture manifest candidate written: {args.output}")
            return 0
        if args.command == "closure":
            report = check_closure(data, root, cases=args.case or None)
        else:
            report = check_manifest(
                data, root,
                cases=args.case or None,
                include_unlocked=args.require_all,
            )
            if args.check_closure:
                closure = check_closure(data, root, cases=args.case or None)
                report["closure"] = closure
                report["violations"].extend(closure["violations"])
                report["failures"] = report["violations"]
                report["incomplete"].extend(closure["incomplete"])
                if closure["status"] == "FAIL":
                    report["status"] = "FAIL"
                elif closure["status"] == "INCOMPLETE" and report["status"] == "PASS":
                    report["status"] = "INCOMPLETE"
    except ManifestError as error:
        report = {
            "schema": "jsonui-fixture-report/1", "status": "FAIL", "fixtures": [],
            "violations": [str(error)], "incomplete": [],
        }
    if args.report:
        _write_json(Path(args.report), report)
    print(f"fixture status={report['status']} violations={len(report['violations'])} incomplete={len(report['incomplete'])}")
    for item in report["violations"]:
        print(f"[FAIL] {item}")
    for item in report["incomplete"]:
        print(f"[INCOMPLETE] {item}")
    return 0 if report["status"] == "PASS" else 1 if report["status"] == "FAIL" else 2


if __name__ == "__main__":
    sys.exit(main())
