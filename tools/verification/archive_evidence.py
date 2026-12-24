#!/usr/bin/env python3
"""Archive one current JSON UI PoC/IT result without overwriting evidence.

The destination layout is the 05 acceptance contract::

    build/verification/<case>/<commit>/<board>/<target>/

Core SKIP becomes INCOMPLETE, core N/A becomes FAIL, and performance FAIL takes
precedence over a claimed PASS.  This tool never flashes or touches a device.
"""

from __future__ import annotations

import argparse
import errno
import hashlib
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.golden import check_perf_acceptance as perf_acceptance  # noqa: E402

SCHEMA = "jsonui-acceptance/1"
PERF_SCHEMA = "jsonui-perf-acceptance/2"
PERF_LINE_STATUSES = {"PASS", "FAIL", "INCOMPLETE", "NO_DATA"}
CORE_CASES = {f"IT-{index:02d}" for index in range(1, 9)}
PERFORMANCE_CASES = {"POC-PERF-NM", "IT-06"}
IDENTIFIER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
RAW_RESULTS = {"PASS", "FAIL", "SKIP", "NOT_APPLICABLE", "CONDITIONAL"}
DEVICE_BOARDS = {"esp32_p4x_function_ev", "esp32_s31_korvo1"}
EVIDENCE_CLASSES = (
    "compile", "host", "simulation", "device-build",
    "real-board", "real-finger", "probe-injected", "historical",
)
RUNTIME_CLASSES = {"real-board", "real-finger"}
# Cases whose PASS needs code executing on a real board, not just a build or host run.
DEVICE_RUNTIME_CASES = {"IT-02", "IT-03", "IT-04", "IT-06", "IT-07", "IT-08"}


def normalize_evidence_classes(
    classes: list[str] | None,
    *,
    case_id: str,
    board: str,
) -> tuple[list[str], list[str]]:
    """Validate the provenance label and return (classes, incomplete reasons).

    ``historical`` can never support a current run, and compile/simulation
    evidence cannot stand in for runtime behaviour.  Device archives must state
    their provenance explicitly instead of being silently labelled real-board.
    """
    if classes is None:
        if board in DEVICE_BOARDS:
            raise ValueError("device archives require an explicit --evidence-class")
        classes = ["host"]
    if not isinstance(classes, list) or not classes:
        raise ValueError("evidence class list must be non-empty")
    unknown = [item for item in classes if item not in EVIDENCE_CLASSES]
    if unknown:
        raise ValueError(f"unknown evidence class: {', '.join(unknown)}")
    selected = sorted(set(classes))
    if "real-finger" in selected and "probe-injected" in selected:
        raise ValueError("real-finger and probe-injected are mutually exclusive")
    if board not in DEVICE_BOARDS and set(selected) & {"device-build", "real-board", "real-finger", "probe-injected"}:
        raise ValueError("host archives cannot claim device/board provenance")
    incomplete: list[str] = []
    if "historical" in selected:
        incomplete.append("historical evidence cannot satisfy a current acceptance run")
    if set(selected) <= {"compile", "simulation"}:
        incomplete.append("compile/simulation evidence does not prove runtime behaviour")
    if board in DEVICE_BOARDS:
        if not (set(selected) & {"device-build", "real-board", "real-finger"}):
            incomplete.append(
                "device archive needs device-build/real-board/real-finger provenance; "
                "host/compile evidence cannot stand in for a device board"
            )
        if case_id in DEVICE_RUNTIME_CASES and not (set(selected) & RUNTIME_CLASSES):
            incomplete.append(f"{case_id} needs real-board or real-finger runtime evidence")
    return selected, incomplete


def touch_mode_for(classes: list[str]) -> str:
    if "real-finger" in classes:
        return "real-finger"
    if "probe-injected" in classes:
        return "probe-injected"
    return "none"


def _hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_result(
    case_id: str,
    result: str,
    evidence_paths: list[str],
) -> tuple[str, list[str], list[str], dict[str, int]]:
    """Normalize a raw result; evidence absence can never be upgraded to PASS."""
    counts = {"pass": 0, "fail": 0, "skip": 0, "na": 0}
    key = {"PASS": "pass", "FAIL": "fail", "SKIP": "skip", "NOT_APPLICABLE": "na"}.get(result)
    if key is not None:
        counts[key] = 1
    violations: list[str] = []
    incomplete: list[str] = []
    if result not in RAW_RESULTS:
        return "FAIL", violations, [f"unknown raw result: {result!r}"], counts
    if result == "FAIL":
        return "FAIL", violations, incomplete, counts
    if result == "NOT_APPLICABLE":
        if case_id in CORE_CASES:
            return "FAIL", violations, ["MVP core cases do not allow N/A"], counts
        return "INCOMPLETE", violations, ["N/A is not PASS"], counts
    if result in {"SKIP", "CONDITIONAL"}:
        incomplete.append(f"raw result {result} is not PASS")
    if not any(path.startswith("logs/") or path.endswith(".log") for path in evidence_paths):
        incomplete.append("log evidence is required")
    if not evidence_paths:
        incomplete.append("at least one evidence file is required")
    return ("INCOMPLETE" if incomplete else "PASS"), violations, incomplete, counts


def required_perf_line_names() -> tuple[str, ...]:
    """Canonical required performance metric lines defined by check_perf_acceptance."""
    names = ["AOT create relative to native create"]
    for phase, p90_limit, max_limit in perf_acceptance.ABSOLUTE_LIMITS:
        names.append(f"{phase} p90 <= {p90_limit}ms")
        names.append(f"{phase} max <= {max_limit}ms")
    for state, p90_limit, max_limit in perf_acceptance.FLOW_LIMITS:
        names.append(f"flow {state} p90 <= {p90_limit}ms")
        names.append(f"flow {state} max <= {max_limit}ms")
    for phase, _mode, _flow_state in perf_acceptance.STABILITY_SAMPLES:
        names.append(f"{phase} 10-round stability (consecutive step <= 10%)")
    return tuple(names)


def _performance_status(
    path: Path | None,
    required: bool,
    expected: dict[str, str],
) -> tuple[str | None, list[str], list[str]]:
    if path is None:
        return None, [], ["performance acceptance report is required"] if required else []
    if path.is_symlink():
        return "FAIL", [f"refusing symlink performance report: {path}"], []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return "FAIL", [f"invalid performance report: {error}"], []
    if not isinstance(data, dict) or data.get("schema") != PERF_SCHEMA:
        return "FAIL", [f"performance report schema must be {PERF_SCHEMA!r}"], []
    status = data.get("status")
    if not isinstance(status, str) or status not in {"PASS", "FAIL", "INCOMPLETE"}:
        return "FAIL", [f"invalid performance status: {status!r}"], []
    if status == "PASS":
        metadata = data.get("metadata")
        if not isinstance(metadata, dict):
            return "FAIL", ["performance PASS report is missing scope metadata"], []
        mismatches = [
            f"{key}={metadata.get(key)!r}, expected {value!r}"
            for key, value in expected.items() if metadata.get(key) != value
        ]
        if mismatches:
            return "FAIL", ["performance scope mismatch: " + "; ".join(mismatches)], []
        if data.get("schema_violations") or data.get("incomplete"):
            return "FAIL", ["performance PASS report contains violations or incomplete fields"], []
        lines = data.get("lines")
        if not isinstance(lines, list):
            return "FAIL", ["performance PASS report lines must be a list"], []
        seen: dict[str, str] = {}
        duplicates: list[str] = []
        malformed = False
        non_pass: list[str] = []
        for entry in lines:
            if not isinstance(entry, dict):
                malformed = True
                continue
            name = entry.get("name")
            line_status = entry.get("status")
            if (
                not isinstance(name, str)
                or not name.strip()
                or not isinstance(line_status, str)
                or line_status not in PERF_LINE_STATUSES
            ):
                malformed = True
                continue
            if name in seen:
                duplicates.append(name)
                continue
            seen[name] = line_status
            if line_status != "PASS":
                non_pass.append(f"{name}={line_status}")
        if malformed:
            return "FAIL", ["performance PASS report contains malformed metric lines"], []
        if duplicates:
            return "FAIL", [
                "performance PASS report contains duplicate metric lines: "
                + ", ".join(sorted(set(duplicates)))
            ], []
        if non_pass:
            return "FAIL", [
                "performance PASS report contains non-PASS metric lines: "
                + ", ".join(non_pass)
            ], []
        missing = [name for name in required_perf_line_names() if name not in seen]
        if missing:
            return "INCOMPLETE", [], [
                "performance report is missing required metric line(s): "
                + ", ".join(missing)
            ]
    return status, [], [] if status != "INCOMPLETE" else ["performance report is INCOMPLETE"]


def _safe_inputs(inputs: list[Path]) -> list[tuple[str, Path]]:
    selected: list[tuple[str, Path]] = []
    seen: set[str] = set()
    for raw in inputs:
        path = Path(raw)
        if path.is_symlink():
            raise ValueError(f"refusing symlink input: {path}")
        if not path.exists():
            raise ValueError(f"evidence input not found: {path}")
        label = path.name
        if not IDENTIFIER_RE.fullmatch(label) or label in {"manifest.yaml", "SHA256SUMS"}:
            raise ValueError(f"unsafe or reserved evidence label: {label!r}")
        if label in seen:
            raise ValueError(f"duplicate evidence label: {label}")
        seen.add(label)
        if path.is_dir():
            for child in path.rglob("*"):
                if child.is_symlink():
                    raise ValueError(f"refusing symlink input: {child}")
                if not child.is_file() and not child.is_dir():
                    raise ValueError(f"unsupported evidence input: {child}")
        elif not path.is_file():
            raise ValueError(f"evidence input is not a file or directory: {path}")
        selected.append((label, path))
    return selected


def archive_evidence(
    *,
    case_id: str,
    commit: str,
    board: str,
    target: str,
    build_id: str,
    result: str,
    inputs: list[Path],
    out_root: Path,
    perf_report: Path | None = None,
    fixture_manifest: Path | None = None,
    limitations: list[str] | None = None,
    approver: str | None = None,
    evidence_classes: list[str] | None = None,
) -> dict[str, Any]:
    """Copy evidence into a new canonical directory and return its manifest."""
    if not IDENTIFIER_RE.fullmatch(case_id):
        raise ValueError(f"invalid case id: {case_id!r}")
    if not COMMIT_RE.fullmatch(commit):
        raise ValueError("commit must be a 40-character lowercase SHA-256")
    for name, value in (("board", board), ("target", target), ("build_id", build_id)):
        if not isinstance(value, str) or not IDENTIFIER_RE.fullmatch(value):
            raise ValueError(f"invalid {name}: {value!r}")
    if result not in RAW_RESULTS:
        raise ValueError(f"invalid raw result: {result!r}")
    classes, class_incomplete = normalize_evidence_classes(
        evidence_classes, case_id=case_id, board=board,
    )
    selected = _safe_inputs(inputs)
    if perf_report is not None and Path(perf_report).is_symlink():
        raise ValueError(f"refusing symlink performance report: {perf_report}")
    fixture_path = Path(fixture_manifest) if fixture_manifest is not None else ROOT / "tools/verification/fixtures.yaml"
    if fixture_path.is_symlink() or not fixture_path.is_file():
        raise ValueError(f"fixture manifest is missing or unsafe: {fixture_path}")
    fixture_hash = _hash_file(fixture_path)
    root = Path(out_root).resolve()
    root.mkdir(parents=True, exist_ok=True)
    destination = root / case_id / commit / board / target
    if destination.exists():
        raise FileExistsError(f"refusing to overwrite evidence: {destination}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".staging-", dir=destination.parent))
    try:
        evidence: list[dict[str, Any]] = []
        for label, source in selected:
            target_path = stage / label
            if source.is_dir():
                shutil.copytree(source, target_path)
            else:
                shutil.copy2(source, target_path)
        if perf_report is not None:
            perf_target = stage / "perf" / "perf-acceptance.json"
            if perf_target.exists():
                raise ValueError("inputs already contain perf/perf-acceptance.json")
            perf_target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(perf_report, perf_target)
        for path in sorted(item for item in stage.rglob("*") if item.is_file()):
            relative = path.relative_to(stage).as_posix()
            evidence.append({
                "path": relative,
                "sha256": _hash_file(path),
                "size_bytes": path.stat().st_size,
            })
        normalized, violations, incomplete, counts = normalize_result(
            case_id, result, [item["path"] for item in evidence],
        )
        perf_status, perf_violations, perf_incomplete = _performance_status(
            perf_report, case_id in PERFORMANCE_CASES,
            {"commit": commit, "board": board, "target": target, "build_id": build_id},
        )
        violations.extend(perf_violations)
        incomplete.extend(perf_incomplete)
        incomplete.extend(class_incomplete)
        if perf_status == "FAIL" or violations:
            normalized = "FAIL"
        elif (perf_status == "INCOMPLETE" or incomplete) and normalized == "PASS":
            normalized = "INCOMPLETE"
        report: dict[str, Any] = {
            "schema": SCHEMA,
            "case_id": case_id,
            "level": "core" if case_id in CORE_CASES else "poc",
            "commit": commit,
            "board": board,
            "target": target,
            "build_id": build_id,
            "fixture": "tools/verification/fixtures.yaml",
            "fixture_sha256": fixture_hash,
            "result": normalized,
            "raw_result": result,
            "evidence_classes": classes,
            "touch_mode": touch_mode_for(classes),
            "performance_status": perf_status,
            "counts": counts,
            "evidence": evidence,
            "violations": violations,
            "incomplete": incomplete,
            "limitations": limitations or [],
            "approver": approver,
        }
        manifest = stage / "manifest.yaml"
        manifest.write_text(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
        sums = ["{hash}  {path}".format(hash=item["sha256"], path=item["path"]) for item in evidence]
        sums.append(f"{_hash_file(manifest)}  manifest.yaml")
        (stage / "SHA256SUMS").write_text("\n".join(sums) + "\n", encoding="utf-8")
        try:
            stage.rename(destination)
        except OSError as error:
            # A concurrent publisher may have won the race after our initial
            # `destination.exists()` check.  On Linux, renaming a directory
            # onto an existing NON-EMPTY directory raises OSError(ENOTEMPTY),
            # not FileExistsError.  Translate only that publish conflict into
            # FileExistsError so the closed-loop driver can verify and reuse
            # the completed archive; every other I/O error must still surface.
            if (
                (isinstance(error, FileExistsError) or getattr(error, "errno", None) == errno.ENOTEMPTY)
                and destination.is_dir()
                and any(destination.iterdir())
            ):
                raise FileExistsError(
                    f"refusing to overwrite evidence: {destination}"
                ) from error
            raise
    except Exception:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    return report


def validate_archive(
    path: Path,
    *,
    case_id: str,
    commit: str,
    board: str,
    target: str,
    build_id: str,
    expected_fixture_sha256: str | None = None,
) -> dict[str, Any]:
    """Independently re-verify a canonical archive and its checksum inventory.

    Write-once is not enough: an archived result must be able to prove that
    neither its evidence files nor its SHA256SUMS/manifest were changed after
    the fact.  Any checksum, inventory or metadata inconsistency is FAIL;
    only genuinely missing evidence is INCOMPLETE.
    """
    manifest_path = Path(path)

    def fail(reason: str) -> dict[str, Any]:
        return {"status": "FAIL", "reason": reason, "report": None}

    def incomplete(reason: str, report: dict | None = None) -> dict[str, Any]:
        return {"status": "INCOMPLETE", "reason": reason, "report": report}

    if manifest_path.is_symlink() or not manifest_path.is_file():
        return fail("archive manifest is missing or a symlink")
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        return fail(f"invalid archive manifest: {error}")
    if not isinstance(data, dict) or data.get("schema") != SCHEMA:
        return fail(f"archive schema must be {SCHEMA!r}")
    expected = {"case_id": case_id, "commit": commit, "board": board, "target": target, "build_id": build_id}
    mismatches = [f"{key}={data.get(key)!r}, expected {value!r}" for key, value in expected.items() if data.get(key) != value]
    if mismatches:
        return fail("archive metadata mismatch: " + "; ".join(mismatches))
    raw = data.get("raw_result")
    if raw not in RAW_RESULTS:
        return fail("archive raw_result is invalid")
    if data.get("level") != ("core" if case_id in CORE_CASES else "poc"):
        return fail("archive level is incorrect")
    fixture_hash = data.get("fixture_sha256")
    if not isinstance(fixture_hash, str) or not SHA256_RE.fullmatch(fixture_hash):
        return fail("archive fixture hash is missing or malformed")
    if expected_fixture_sha256 is not None and fixture_hash != expected_fixture_sha256:
        return fail("archive fixture hash does not match the current ledger")
    evidence = data.get("evidence")
    if not isinstance(evidence, list):
        return fail("archive evidence inventory is malformed")
    if not evidence:
        return fail("archive raw FAIL has no evidence") if raw == "FAIL" else incomplete("archive evidence is missing", data)
    evidence_paths: set[str] = set()
    for item in evidence:
        if not isinstance(item, dict):
            return fail("archive evidence entry is not an object")
        relative = item.get("path")
        if not isinstance(relative, str) or not relative or relative.startswith("/") or "\\" in relative:
            return fail("archive evidence path is unsafe")
        if any(part in ("", ".", "..") for part in relative.split("/")):
            return fail("archive evidence path is unsafe")
        if relative in evidence_paths:
            return fail("archive evidence inventory contains duplicates")
        evidence_paths.add(relative)
        if not isinstance(item.get("sha256"), str) or not SHA256_RE.fullmatch(item["sha256"]):
            return fail("archive evidence hash is malformed")
        if not isinstance(item.get("size_bytes"), int) or isinstance(item["size_bytes"], bool) or item["size_bytes"] < 0:
            return fail("archive evidence size is malformed")
    archive_dir = manifest_path.parent
    sums_path = archive_dir / "SHA256SUMS"
    if sums_path.is_symlink() or not sums_path.is_file():
        return fail("archive SHA256SUMS is missing or a symlink")
    try:
        sums_lines = sums_path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError) as error:
        return fail(f"cannot read archive SHA256SUMS: {error}")
    sums: dict[str, str] = {}
    for line in sums_lines:
        parts = line.split("  ", 1)
        if len(parts) != 2 or not SHA256_RE.fullmatch(parts[0]) or parts[1] in sums:
            return fail("archive SHA256SUMS is malformed")
        sums[parts[1]] = parts[0]
    expected_inventory = evidence_paths | {"manifest.yaml"}
    missing_sums = expected_inventory - set(sums)
    if "manifest.yaml" in missing_sums:
        return fail("archive SHA256SUMS does not bind manifest.yaml")
    if missing_sums:
        return incomplete("archive evidence listed in SHA256SUMS is missing: " + ", ".join(sorted(missing_sums)), data)
    if set(sums) - expected_inventory:
        return fail("archive SHA256SUMS contains unexpected files")
    actual_files = {
        item.relative_to(archive_dir).as_posix()
        for item in archive_dir.rglob("*") if item.is_file() and item != sums_path
    }
    missing_files = expected_inventory - actual_files
    if missing_files:
        return incomplete("archive evidence file is missing: " + ", ".join(sorted(missing_files)), data)
    if actual_files - expected_inventory:
        return fail("archive contains unexpected files")
    for relative, recorded_hash in sums.items():
        item_path = archive_dir / relative
        if item_path.is_symlink() or not item_path.is_file():
            return fail(f"archive file is missing or a symlink: {relative}")
        if _hash_file(item_path) != recorded_hash:
            return fail(f"archive checksum mismatch: {relative}")
    for item in evidence:
        item_path = archive_dir / item["path"]
        if _hash_file(item_path) != item["sha256"]:
            return fail(f"archive evidence hash mismatch: {item['path']}")
        if item_path.stat().st_size != item["size_bytes"]:
            return fail(f"archive evidence size mismatch: {item['path']}")
    raw_classes = data.get("evidence_classes")
    if not isinstance(raw_classes, list) or not raw_classes:
        return fail("archive must declare non-empty evidence_classes")
    try:
        classes, class_incomplete = normalize_evidence_classes(
            raw_classes, case_id=case_id, board=board,
        )
    except ValueError as error:
        return fail(f"invalid archive evidence_classes: {error}")
    if raw_classes != classes:
        return fail("archive evidence_classes are not canonical")
    if data.get("touch_mode") != touch_mode_for(classes):
        return fail("archive touch_mode contradicts evidence_classes")
    normalized, violations, incomplete_reasons, counts = normalize_result(
        case_id, raw, sorted(evidence_paths),
    )
    perf_path = archive_dir / "perf" / "perf-acceptance.json"
    perf_status, perf_violations, perf_incomplete = _performance_status(
        perf_path if perf_path.is_file() else None,
        case_id in PERFORMANCE_CASES,
        {"commit": commit, "board": board, "target": target, "build_id": build_id},
    )
    violations.extend(perf_violations)
    incomplete_reasons.extend(perf_incomplete)
    incomplete_reasons.extend(class_incomplete)
    if perf_status == "FAIL" or violations:
        normalized = "FAIL"
    elif (perf_status == "INCOMPLETE" or incomplete_reasons) and normalized == "PASS":
        normalized = "INCOMPLETE"
    if data.get("result") != normalized:
        return fail(f"archive result {data.get('result')!r} is inconsistent; expected {normalized}")
    if data.get("performance_status") != perf_status:
        return fail("archive performance_status is inconsistent")
    if data.get("counts") != counts:
        return fail("archive counts are inconsistent with the normalized result")
    if normalized == "INCOMPLETE":
        return incomplete("; ".join(incomplete_reasons) or "archive is incomplete", data)
    if normalized == "FAIL":
        reason = "; ".join(violations) or f"archive result is FAIL (raw_result={raw})"
        return {"status": "FAIL", "reason": reason, "report": data}
    return {"status": "PASS", "reason": "", "report": data}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--board", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--build-id", required=True)
    parser.add_argument("--result", choices=sorted(RAW_RESULTS))
    parser.add_argument("--input", action="append", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--verify", action="store_true", help="re-verify an existing archive instead of writing a new one")
    parser.add_argument("--archive", type=Path, help="archive directory (or manifest.yaml) to verify")
    parser.add_argument("--expected-fixture-sha256", help="current fixtures.yaml hash the archive must match")
    parser.add_argument("--perf-report", type=Path)
    parser.add_argument("--fixture-manifest", type=Path, default=ROOT / "tools/verification/fixtures.yaml")
    parser.add_argument("--limitation", action="append", default=[])
    parser.add_argument("--approver")
    parser.add_argument(
        "--evidence-class", action="append", default=None,
        choices=list(EVIDENCE_CLASSES),
        help="provenance of this run; repeatable (required for device boards)",
    )
    args = parser.parse_args(argv)
    if args.verify:
        if args.archive is None:
            parser.error("--verify requires --archive")
        manifest = args.archive / "manifest.yaml" if args.archive.is_dir() else args.archive
        checked = validate_archive(
            manifest, case_id=args.case, commit=args.commit, board=args.board,
            target=args.target, build_id=args.build_id,
            expected_fixture_sha256=args.expected_fixture_sha256,
        )
        print(f"archive {args.case}: {checked['status']} {checked['reason']}")
        return 0 if checked["status"] == "PASS" else 1 if checked["status"] == "FAIL" else 2
    if not args.input:
        parser.error("--input is required unless --verify")
    if args.out is None:
        parser.error("--out is required unless --verify")
    if args.result is None:
        parser.error("--result is required unless --verify")
    try:
        report = archive_evidence(
            case_id=args.case, commit=args.commit, board=args.board, target=args.target,
            build_id=args.build_id, result=args.result, inputs=args.input, out_root=args.out,
            perf_report=args.perf_report, fixture_manifest=args.fixture_manifest,
            limitations=args.limitation, approver=args.approver,
            evidence_classes=args.evidence_class,
        )
    except (OSError, ValueError) as error:
        print(f"[FAIL] {error}", file=sys.stderr)
        return 1
    print(f"archived {args.case}: {report['result']} -> {args.out}")
    return 0 if report["result"] == "PASS" else 1 if report["result"] == "FAIL" else 2


if __name__ == "__main__":
    sys.exit(main())
