#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Fail-closed evaluator for the JSON UI performance acceptance lines.

The preferred input is a ``jsonui-perf-acceptance-input/1`` JSON report::

    {
      "schema": "jsonui-perf-acceptance-input/1",
      "commit": "<40-hex>",
      "board": "esp32_p4x_function_ev",
      "target": "esp32_p4x_function_ev",
      "build_id": "<firmware build id>",
      "load": "launcher-app-home-10s",
      "unit": "ms",
      "run_id": "<probe run id>",
      "round_count": 10,
      "raw_evidence": {"path": "build/.../raw-serial.log", "sha256": "<64-hex>"},
      "samples": [
        {"load": "launcher-app-home-10s", "mode": "aot",
         "phase": "show", "p50": 1, "p90": 2, "max": 3,
         "sample_count": 10, "warmup": 3,
         "rounds": [2, 2, 2, 2, 2, 2, 2, 2, 2, 2]}
      ]
    }

Every required AOT phase and the native ``create`` baseline must be present.
``flow`` samples additionally require ``flow_state=created|uncreated``.  All
samples share the report's board, target, build, commit and load so an AOT
sample can never be paired with a native sample from another run.  A complete
report also carries the probe provenance (``unit``/``run_id``/``raw_evidence``/
``round_count``) and one per-round series per sample; the AOT ``e2e`` series is
judged for 10-round stability (consecutive step <= 10 % after warmup).

Legacy ``P5 <mode> <field>: p50=..ms p90=..ms max=..ms`` logs remain accepted
for diagnostics, but cannot PASS because they do not carry the complete
metadata/sample schema.  Missing data is INCOMPLETE; malformed fields and
threshold breaches are FAIL.  The CLI returns nonzero for both unless the
structured report is a complete PASS.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
INPUT_SCHEMA = "jsonui-perf-acceptance-input/1"
OUTPUT_SCHEMA = "jsonui-perf-acceptance/2"
LOG_PATTERN = re.compile(
    r"P5\s+(?P<mode>\S+)\s+(?P<field>[A-Za-z0-9_]+):\s*"
    r"p50=(?P<p50>\d+)ms\s+p90=(?P<p90>\d+)ms\s+max=(?P<max>\d+)ms"
)
COMMIT_PATTERN = re.compile(r"^[0-9a-fA-F]{40}$")
SHA256_PATTERN = re.compile(r"^[0-9a-fA-F]{64}$")
ABSOLUTE_LIMITS = (
    ("show", 20, 40),
    ("hide", 20, 40),
    ("sched", 5, 10),
    ("fl", 1, 2),
    ("fw", 1, 2),
    ("e2e", 2000, 2500),
)
FLOW_LIMITS = (
    ("created", 20, 40),
    ("uncreated", 50, 100),
)
REQUIRED_TOP_KEYS = {"schema", "commit", "board", "target", "build_id", "load", "samples"}
# Provenance allowed on top of the hard shape but required for PASS.  A missing
# provenance field is INCOMPLETE (no data); a present-but-invalid one is FAIL.
PROVENANCE_KEYS = {"unit", "run_id", "raw_evidence", "round_count"}
REQUIRED_SAMPLE_KEYS = {"load", "mode", "phase", "p50", "p90", "max", "sample_count", "warmup"}
OPTIONAL_SAMPLE_KEYS = {"flow_state", "rounds"}
VALID_MODES = {"aot", "native", "runtime"}
VALID_PHASES = {"create", "show", "hide", "sched", "fl", "fw", "e2e", "flow"}
ROUND_COUNT_MIN = 10
STABILITY_WARMUP_ROUNDS = 3
STABILITY_MAX_STEP_RATIO = 0.10
STABILITY_SAMPLES: tuple[tuple[str, str, str | None], ...] = (
    ("e2e", "aot", None),
)
DEVICE_BOARD_TARGETS = {
    "esp32_p4x_function_ev": {"esp32_p4x_function_ev", "1024x600"},
    "esp32_s31_korvo1": {"esp32_s31_korvo1", "800x480"},
}
# A 10-second fixed load can never legitimately take longer than this.  The
# bound keeps native-relative thresholds finite and prevents huge integers
# from overflowing float conversion (Integrator review: 10**400 / float max).
MAX_MEASUREMENT_MS = 10 ** 9
# Canonical JSONUI_PERF_PROBE sample set.  A report missing any of these is
# INCOMPLETE, never PASS.  Exposed publicly so the probe owner (Agent B /
# Integrator) can generate a compatible jsonui-perf-acceptance-input/1 report.
CANONICAL_SAMPLES: tuple[tuple[str, str, str | None], ...] = (
    ("create", "aot", None),
    ("create", "native", None),
    ("show", "aot", None),
    ("hide", "aot", None),
    ("sched", "aot", None),
    ("fl", "aot", None),
    ("fw", "aot", None),
    ("e2e", "aot", None),
    ("flow", "aot", "created"),
    ("flow", "aot", "uncreated"),
)


def canonical_samples() -> list[dict]:
    """The exact sample set a complete JSONUI_PERF_PROBE report must contain."""
    return [
        {"phase": phase, "mode": mode, **({"flow_state": state} if state else {})}
        for phase, mode, state in CANONICAL_SAMPLES
    ]


def schema_descriptor() -> dict:
    """Machine-readable schema contract for probe authors (not an input report)."""
    return {
        "schema": "jsonui-perf-acceptance-schema/1",
        "input_schema": INPUT_SCHEMA,
        "required_top_keys": sorted(REQUIRED_TOP_KEYS),
        "required_sample_keys": sorted(REQUIRED_SAMPLE_KEYS),
        "flow_sample_extra_key": "flow_state",
        "valid_modes": sorted(VALID_MODES),
        "valid_phases": sorted(VALID_PHASES),
        "flow_states": sorted({"created", "uncreated"}),
        "canonical_samples": canonical_samples(),
        "absolute_limits_ms": {
            phase: {"p90": p90, "max": maximum}
            for phase, p90, maximum in ABSOLUTE_LIMITS
        },
        "flow_limits_ms": {
            state: {"p90": p90, "max": maximum}
            for state, p90, maximum in FLOW_LIMITS
        },
        "create_relation": "aot p90<=max(20, native p90*1.1); max<=max(50, native max*1.2)",
        "sample_count_min": 10,
        "warmup_min": 3,
        "clock_unit": "ms",
        "round_count_min": ROUND_COUNT_MIN,
        "stability_max_step_ratio": STABILITY_MAX_STEP_RATIO,
        "stability_warmup_rounds": STABILITY_WARMUP_ROUNDS,
        "stability_rule": "after the first 3 rounds every consecutive e2e step must "
                          "be <=10% of the larger value",
        "required_rounds_samples": [
            {"phase": phase, "mode": mode, **({"flow_state": state} if state else {})}
            for phase, mode, state in STABILITY_SAMPLES
        ],
        "provenance_keys": sorted(PROVENANCE_KEYS),
        "optional_sample_keys": sorted(OPTIONAL_SAMPLE_KEYS),
        "rounds_shape": "list of per-round p90 milliseconds, length == round_count",
        "raw_evidence_shape": {"path": "non-empty string", "sha256": "64-hex"},
        "exit_codes": {"PASS": 0, "FAIL": 1, "INCOMPLETE": 2},
        "note": "NO_DATA/SKIP is INCOMPLETE; missing or malformed fields are FAIL; "
                "only a complete report with all canonical samples can PASS.",
    }


def parse_log(text: str) -> list[dict]:
    samples = []
    for match in LOG_PATTERN.finditer(text):
        samples.append({
            "mode": match.group("mode"),
            "field": match.group("field").lower(),
            "p50": int(match.group("p50")),
            "p90": int(match.group("p90")),
            "max": int(match.group("max")),
        })
    return samples


def _line(name: str, samples: list[dict], *, limits: dict | None = None) -> dict:
    if not samples:
        return {
            "name": name,
            "status": "NO_DATA",
            "detail": f"no samples for {name}",
            "samples": [],
        }
    observed = {
        "p90": max(sample["p90"] for sample in samples),
        "max": max(sample["max"] for sample in samples),
    }
    passed = all(observed[key] <= value for key, value in (limits or {}).items())
    return {
        "name": name,
        "status": "PASS" if passed else "FAIL",
        "detail": "" if passed else f"observed {observed}, limits {limits}",
        "samples": samples,
        "limits": limits or {},
        "observed": observed,
    }


def _overall_status(lines: list[dict], violations: list[str], incomplete: list[str]) -> str:
    if violations or any(line["status"] == "FAIL" for line in lines):
        return "FAIL"
    if incomplete or not lines or any(line["status"] == "NO_DATA" for line in lines):
        return "INCOMPLETE"
    return "PASS"


def _report(
    source: str,
    lines: list[dict],
    violations: list[str],
    *,
    incomplete: list[str] | None = None,
    metadata: dict | None = None,
) -> dict:
    incomplete = incomplete or []
    return {
        "schema": OUTPUT_SCHEMA,
        "source": source,
        "metadata": metadata or {},
        "lines": lines,
        "schema_violations": violations,
        "incomplete": incomplete,
        "status": _overall_status(lines, violations, incomplete),
    }


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict:
    """JSON object hook that fails closed on duplicate keys (no last-key-wins)."""
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key: {key!r}")
        result[key] = value
    return result


def _number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return 0 <= value <= MAX_MEASUREMENT_MS
    return (
        isinstance(value, float)
        and math.isfinite(value)
        and 0 <= value <= MAX_MEASUREMENT_MS
    )


def _derived_limit(base: float, factor: float, floor: float) -> float:
    """Native-relative limit that can never be inf/nan or overflow."""
    value = max(floor, base * factor)
    if not math.isfinite(value):
        raise ValueError("native baseline produces a non-finite derived threshold")
    return value


def _integer(value: Any, minimum: int) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and value >= minimum


def _is_sha256(value: Any) -> bool:
    return isinstance(value, str) and bool(SHA256_PATTERN.fullmatch(value))


def _rounds_problem(
    rounds: Any,
    round_count: int | None,
    prefix: str,
    *,
    sample_p90: float | None = None,
    sample_max: float | None = None,
) -> str | None:
    """Shape and summary-consistency check for the per-round 10-round stability series."""
    if not isinstance(rounds, list):
        return f"{prefix}: rounds must be a list of per-round milliseconds"
    if len(rounds) < ROUND_COUNT_MIN:
        return f"{prefix}: rounds must contain at least {ROUND_COUNT_MIN} entries"
    if round_count is not None and len(rounds) != round_count:
        return f"{prefix}: rounds length {len(rounds)} does not match round_count {round_count}"
    for index, value in enumerate(rounds):
        if not _number(value):
            return f"{prefix}: rounds[{index}] must be a finite non-negative number"
        if sample_max is not None and value > sample_max:
            return (
                f"{prefix}: rounds[{index}] ({value}) exceeds sample max ({sample_max})"
            )
    if sample_p90 is not None and min(rounds) > sample_p90:
        return (
            f"{prefix}: every per-round p90 (min={min(rounds)}) exceeds sample p90 ({sample_p90})"
        )
    return None


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


RAW_META_PREFIX = re.compile(r"^(?:[IWEVD]\s*\(\d+\)\s+[^:]+:\s*)?JSONUI_PERF_META\s+(?P<body>.+)$")
RAW_SAMPLE_PREFIX = re.compile(r"^(?:[IWEVD]\s*\(\d+\)\s+[^:]+:\s*)?JSONUI_PERF_SAMPLE\s+(?P<body>.+)$")
RAW_JSON_PREFIX = re.compile(r"^(?:[IWEVD]\s*\(\d+\)\s+[^:]+:\s*)?JSONUI_PERF_JSON\s+(?P<body>\{.+\})\s*$")
RAW_IDENTITY_KEYS = ("commit", "board", "target", "build_id", "load", "run_id", "unit", "round_count")
RAW_REQUIRED_SAMPLE_INT_KEYS = ("sample_count", "warmup")


def _parse_kv_tokens(body: str) -> tuple[dict[str, str], list[str]]:
    values: dict[str, str] = {}
    duplicates: list[str] = []
    for token in body.strip().split():
        if "=" not in token:
            continue
        key, value = token.split("=", 1)
        if not key:
            continue
        if key in values:
            duplicates.append(f"{key} ({values[key]!r} vs {value!r})")
            continue
        values[key] = value
    return values, duplicates


def _parse_raw_evidence_log(
    text: str,
) -> tuple[dict[str, Any], dict[tuple[str, str, str], dict[str, Any]], list[dict], list[str]]:
    """Extract run identity and measurement records from a raw device evidence log.

    Supported structured formats:
      1. A standalone or ``JSONUI_PERF_JSON { ... }`` line containing a
         ``jsonui-perf-acceptance-input/1`` JSON object.
      2. Serial lines with ``JSONUI_PERF_META key=value ...`` and
         ``JSONUI_PERF_SAMPLE mode=... phase=... [flow_state=...] p50=... p90=... max=...
         [sample_count=...] [warmup=...] [rounds=a,b,...]``.
    Legacy ``P5 <mode> <field>: p50=..ms p90=..ms max=..ms`` lines are also
    parsed so mismatches against the report are rejected as FAIL.
    """
    raw_meta: dict[str, Any] = {}
    raw_samples: dict[tuple[str, str, str], dict[str, Any]] = {}
    parse_errors: list[str] = []

    def _record_meta(key: str, value: Any) -> None:
        if key in raw_meta and raw_meta[key] != value:
            parse_errors.append(
                f"raw_evidence contains conflicting {key} values: {raw_meta[key]!r} vs {value!r}"
            )
            return
        raw_meta[key] = value

    def _record_sample(sample_key: tuple[str, str, str], entry: dict[str, Any]) -> None:
        if sample_key in raw_samples:
            parse_errors.append(
                f"raw_evidence contains duplicate sample record for {sample_key}"
            )
            return
        raw_samples[sample_key] = entry

    def _ingest_json_obj(obj: Any) -> None:
        if not isinstance(obj, dict):
            return
        for key in RAW_IDENTITY_KEYS:
            if key in obj:
                _record_meta(key, obj[key])
        if isinstance(obj.get("samples"), list):
            for item in obj["samples"]:
                if not isinstance(item, dict):
                    continue
                mode = item.get("mode")
                phase = item.get("phase")
                flow_state = item.get("flow_state", "")
                if isinstance(mode, str) and isinstance(phase, str) and isinstance(flow_state, str):
                    _record_sample((mode, phase, flow_state), item)

    stripped = text.strip()
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            payload = json.loads(stripped, object_pairs_hook=_reject_duplicate_keys)
        except ValueError as error:
            parse_errors.append(f"raw_evidence contains malformed JSON payload: {error}")
        else:
            _ingest_json_obj(payload)

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        json_match = RAW_JSON_PREFIX.match(line)
        if json_match:
            try:
                payload = json.loads(json_match.group("body"), object_pairs_hook=_reject_duplicate_keys)
            except ValueError as error:
                parse_errors.append(f"raw_evidence contains malformed JSONUI_PERF_JSON line: {error}")
            else:
                _ingest_json_obj(payload)
            continue
        meta_match = RAW_META_PREFIX.match(line)
        if meta_match:
            tokens, dup_keys = _parse_kv_tokens(meta_match.group("body"))
            if dup_keys:
                parse_errors.append(
                    f"raw_evidence JSONUI_PERF_META contains duplicate key(s): {', '.join(dup_keys)}"
                )
                continue
            for key in ("commit", "board", "target", "build_id", "load", "run_id", "unit"):
                if key in tokens:
                    _record_meta(key, tokens[key])
            if "round_count" in tokens:
                try:
                    _record_meta("round_count", int(tokens["round_count"]))
                except ValueError:
                    parse_errors.append(
                        f"raw_evidence invalid round_count: {tokens['round_count']!r}"
                    )
            continue
        sample_match = RAW_SAMPLE_PREFIX.match(line)
        if sample_match:
            tokens, dup_keys = _parse_kv_tokens(sample_match.group("body"))
            if dup_keys:
                parse_errors.append(
                    f"raw_evidence JSONUI_PERF_SAMPLE contains duplicate key(s): {', '.join(dup_keys)}"
                )
                continue
            mode = tokens.get("mode")
            phase = tokens.get("phase")
            flow_state = tokens.get("flow_state", "")
            if not mode or not phase:
                parse_errors.append(f"raw_evidence sample missing mode/phase: {line}")
                continue
            entry: dict[str, Any] = {
                "mode": mode,
                "phase": phase,
            }
            if flow_state:
                entry["flow_state"] = flow_state
            try:
                for metric in ("p50", "p90", "max"):
                    if metric in tokens:
                        entry[metric] = float(tokens[metric])
                for int_key in ("sample_count", "warmup"):
                    if int_key in tokens:
                        entry[int_key] = int(tokens[int_key])
                if "rounds" in tokens:
                    entry["rounds"] = [float(item) for item in tokens["rounds"].split(",") if item]
            except ValueError as error:
                parse_errors.append(f"raw_evidence sample has non-numeric field: {error}")
                continue
            _record_sample((mode, phase, flow_state), entry)

    legacy_samples = parse_log(text)
    return raw_meta, raw_samples, legacy_samples, parse_errors


def _numbers_match(left: Any, right: Any) -> bool:
    if not _number(left) or not _number(right):
        return False
    return math.isclose(float(left), float(right), rel_tol=0.0, abs_tol=1e-6)


def _verify_raw_evidence(
    evidence: dict,
    evidence_root: Path,
    *,
    report_data: dict | None = None,
    samples: list[dict] | None = None,
) -> tuple[dict, list[str], list[str]]:
    """Resolve and verify raw_evidence readability, SHA-256, run identity and measurements."""
    violations: list[str] = []
    incomplete: list[str] = []
    raw_path = evidence.get("path")
    declared_sha = evidence.get("sha256")
    info: dict[str, Any] = {
        "path": raw_path,
        "sha256": declared_sha,
        "verified": False,
    }
    if not isinstance(raw_path, str) or not raw_path or not _is_sha256(declared_sha):
        return info, violations, incomplete

    root = evidence_root.resolve()
    rel = Path(raw_path)
    if rel.is_absolute():
        candidate = rel.resolve()
    else:
        candidate = (root / rel).resolve()
        if not candidate.is_relative_to(root):
            violations.append(
                f"raw_evidence.path escapes evidence root {root}: {raw_path!r}"
            )
            return info, violations, incomplete

    if not candidate.is_file():
        incomplete.append(f"raw_evidence log not found: {raw_path} (root={root})")
        return info, violations, incomplete
    try:
        actual_sha = _sha256_file(candidate)
        raw_text = candidate.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        violations.append(f"cannot read raw_evidence log {raw_path}: {error}")
        return info, violations, incomplete
    if actual_sha.lower() != declared_sha.lower():
        violations.append(
            f"raw_evidence sha256 mismatch for {raw_path}: "
            f"declared {declared_sha}, actual {actual_sha}"
        )
        return info, violations, incomplete

    raw_meta, raw_samples, legacy_samples, parse_errors = _parse_raw_evidence_log(raw_text)
    violations.extend(parse_errors)
    if not raw_meta and not raw_samples and not legacy_samples:
        incomplete.append(
            f"raw_evidence log {raw_path} contains no performance run identity or measurement records"
        )
        return info, violations, incomplete

    if isinstance(report_data, dict):
        missing_identity: list[str] = []
        for key in RAW_IDENTITY_KEYS:
            if key not in raw_meta:
                missing_identity.append(key)
            elif raw_meta[key] != report_data.get(key):
                violations.append(
                    f"raw_evidence {key} {raw_meta[key]!r} does not match "
                    f"report {key} {report_data.get(key)!r}"
                )
        if missing_identity:
            incomplete.append(
                f"raw_evidence log {raw_path} missing run identity/protocol field(s): "
                f"{', '.join(missing_identity)}"
            )

    if samples is not None:
        legacy_by_key: dict[tuple[str, str], list[dict]] = {}
        for item in legacy_samples:
            mode_norm = "aot" if "aot" in item["mode"].lower() else (
                "native" if "native" in item["mode"].lower() else item["mode"].lower()
            )
            legacy_by_key.setdefault((mode_norm, item["field"]), []).append(item)

        missing_samples: list[str] = []
        for item in samples:
            mode = item["mode"]
            phase = item["phase"]
            flow_state = item.get("flow_state", "")
            label = f"{mode}/{phase}" + (f"/{flow_state}" if flow_state else "")
            raw_item = raw_samples.get((mode, phase, flow_state))
            if raw_item is not None:
                for metric in ("p50", "p90", "max"):
                    if metric not in raw_item:
                        incomplete.append(
                            f"raw_evidence sample {label} missing metric {metric}"
                        )
                    elif not _numbers_match(raw_item[metric], item[metric]):
                        violations.append(
                            f"raw_evidence sample {label} {metric}={raw_item[metric]!r} "
                            f"does not match report {metric}={item[metric]!r}"
                        )
                for int_key in RAW_REQUIRED_SAMPLE_INT_KEYS:
                    if int_key not in raw_item:
                        incomplete.append(
                            f"raw_evidence sample {label} missing required {int_key}"
                        )
                    elif raw_item[int_key] != item.get(int_key):
                        violations.append(
                            f"raw_evidence sample {label} {int_key}={raw_item[int_key]!r} "
                            f"does not match report {int_key}={item.get(int_key)!r}"
                        )
                if "rounds" in raw_item and "rounds" in item:
                    raw_rounds = raw_item["rounds"]
                    rep_rounds = item["rounds"]
                    if (
                        not isinstance(raw_rounds, list)
                        or len(raw_rounds) != len(rep_rounds)
                        or not all(
                            _numbers_match(left, right)
                            for left, right in zip(raw_rounds, rep_rounds)
                        )
                    ):
                        violations.append(
                            f"raw_evidence sample {label} rounds do not match report rounds"
                        )
                elif "rounds" in item or (phase, mode, flow_state or None) in STABILITY_SAMPLES:
                    incomplete.append(
                        f"raw_evidence sample {label} missing per-round stability series"
                    )
            else:
                legacy_matches = legacy_by_key.get((mode, phase), [])
                if legacy_matches and not flow_state:
                    for legacy in legacy_matches:
                        for metric in ("p50", "p90", "max"):
                            if not _numbers_match(legacy[metric], item[metric]):
                                violations.append(
                                    f"raw_evidence legacy P5 {label} {metric}={legacy[metric]} "
                                    f"does not match report {metric}={item[metric]}"
                                )
                    incomplete.append(
                        f"raw_evidence log {raw_path} has only legacy P5 lines for {label} "
                        "(missing structured sample provenance)"
                    )
                else:
                    missing_samples.append(label)
        if missing_samples:
            incomplete.append(
                f"raw_evidence log {raw_path} missing measurement record(s): "
                f"{', '.join(missing_samples)}"
            )

    if not violations and not incomplete:
        info["verified"] = True
    return info, violations, incomplete


def _worst_stability_step(rounds: list[float]) -> tuple[float, int]:
    """Worst consecutive relative step after the warmup rounds."""
    stable = rounds[STABILITY_WARMUP_ROUNDS:]
    worst = 0.0
    index = 0
    for position, (previous, current) in enumerate(zip(stable, stable[1:])):
        larger = max(previous, current)
        if larger <= 0:
            continue
        ratio = abs(current - previous) / larger
        if ratio > worst:
            worst = ratio
            index = position + STABILITY_WARMUP_ROUNDS
    return worst, index


def _sample_key(sample: dict) -> tuple[str, str, str, str]:
    return (
        sample.get("load", ""),
        sample.get("mode", ""),
        sample.get("phase", ""),
        sample.get("flow_state", ""),
    )


def _validate_structured(data: Any) -> tuple[list[dict], list[str], list[str]]:
    violations: list[str] = []
    incomplete: list[str] = []
    if not isinstance(data, dict):
        return [], ["input is not a JSON object"], incomplete

    keys = set(data)
    missing_top = sorted(REQUIRED_TOP_KEYS - keys)
    unknown_top = sorted(keys - REQUIRED_TOP_KEYS - PROVENANCE_KEYS)
    violations.extend(f"missing top-level field: {key}" for key in missing_top)
    violations.extend(f"unknown top-level field: {key}" for key in unknown_top)
    if data.get("schema") != INPUT_SCHEMA:
        violations.append(f"schema must be {INPUT_SCHEMA!r}")
    for key in ("commit", "board", "target", "build_id", "load"):
        value = data.get(key)
        if not isinstance(value, str) or not value.strip():
            violations.append(f"{key} must be a non-empty string")
    commit = data.get("commit")
    if isinstance(commit, str) and not COMMIT_PATTERN.fullmatch(commit):
        violations.append("commit must be a 40-character hexadecimal SHA")
    board = data.get("board")
    target = data.get("target")
    if not isinstance(board, str) or board not in DEVICE_BOARD_TARGETS:
        violations.append(f"board must be one of {sorted(DEVICE_BOARD_TARGETS)}")
    elif not isinstance(target, str) or target not in DEVICE_BOARD_TARGETS[board]:
        violations.append(f"target {target!r} is not valid for board {board!r}")

    # Provenance: absent means the probe did not emit the field (INCOMPLETE);
    # present but malformed is a schema violation (FAIL).
    if "unit" not in data:
        incomplete.append("provenance missing: unit (clock unit must be 'ms')")
    elif data["unit"] != "ms":
        violations.append("unit must be 'ms'")
    if "run_id" not in data:
        incomplete.append("provenance missing: run_id")
    elif not isinstance(data["run_id"], str) or not data["run_id"].strip():
        violations.append("run_id must be a non-empty string")
    if "raw_evidence" not in data:
        incomplete.append("provenance missing: raw_evidence")
    else:
        evidence = data["raw_evidence"]
        if not isinstance(evidence, dict):
            violations.append("raw_evidence must be an object with path and sha256")
        else:
            if set(evidence) != {"path", "sha256"}:
                violations.append("raw_evidence must contain exactly path and sha256")
            if not isinstance(evidence.get("path"), str) or not evidence.get("path"):
                violations.append("raw_evidence.path must be a non-empty string")
            if not _is_sha256(evidence.get("sha256")):
                violations.append("raw_evidence.sha256 must be a 64-character hexadecimal SHA")
    round_count: int | None = None
    if "round_count" not in data:
        incomplete.append(f"provenance missing: round_count (must be >= {ROUND_COUNT_MIN})")
    elif not _integer(data["round_count"], ROUND_COUNT_MIN):
        violations.append(f"round_count must be an integer >= {ROUND_COUNT_MIN}")
    else:
        round_count = data["round_count"]

    if "samples" not in data:
        return [], violations, incomplete
    raw_samples = data["samples"]
    if not isinstance(raw_samples, list):
        violations.append("samples must be a list")
        return [], violations, incomplete
    if not raw_samples:
        return [], violations, ["samples list is empty"]

    samples: list[dict] = []
    seen: set[tuple[str, str, str, str]] = set()
    for index, item in enumerate(raw_samples):
        prefix = f"samples[{index}]"
        if not isinstance(item, dict):
            violations.append(f"{prefix} is not an object")
            continue
        local: list[str] = []
        phase = item.get("phase")
        allowed = set(REQUIRED_SAMPLE_KEYS) | set(OPTIONAL_SAMPLE_KEYS)
        if not (isinstance(phase, str) and phase == "flow"):
            allowed.discard("flow_state")
        missing = sorted(REQUIRED_SAMPLE_KEYS - set(item))
        unknown = sorted(set(item) - allowed)
        local.extend(f"{prefix}: missing field: {key}" for key in missing)
        local.extend(f"{prefix}: unknown field: {key}" for key in unknown)

        mode = item.get("mode")
        if not isinstance(mode, str) or mode not in VALID_MODES:
            local.append(f"{prefix}: invalid mode {mode!r}")
        if not isinstance(phase, str) or phase not in VALID_PHASES:
            local.append(f"{prefix}: invalid phase {phase!r}")
        load = item.get("load")
        if not isinstance(load, str) or load != data.get("load"):
            local.append(f"{prefix}: load does not match top-level load")
        if isinstance(phase, str) and phase == "flow":
            flow_state = item.get("flow_state")
            if not isinstance(flow_state, str) or flow_state not in {"created", "uncreated"}:
                local.append(f"{prefix}: flow_state must be 'created' or 'uncreated'")

        for key in ("p50", "p90", "max"):
            if key in item and not _number(item[key]):
                local.append(f"{prefix}: {key} must be a finite non-negative number")
        if all(key in item and _number(item[key]) for key in ("p50", "p90", "max")):
            if not item["p50"] <= item["p90"] <= item["max"]:
                local.append(f"{prefix}: expected p50 <= p90 <= max")
        if "sample_count" in item and not _integer(item["sample_count"], 10):
            local.append(f"{prefix}: sample_count must be an integer >= 10")
        if "warmup" in item and not _integer(item["warmup"], 3):
            local.append(f"{prefix}: warmup must be an integer >= 3")
        if "rounds" in item:
            problem = _rounds_problem(
                item["rounds"],
                round_count,
                prefix,
                sample_p90=item["p90"] if _number(item.get("p90")) else None,
                sample_max=item["max"] if _number(item.get("max")) else None,
            )
            if problem:
                local.append(problem)
        else:
            incomplete.append(f"{prefix}: per-round stability series missing (rounds)")

        if all(isinstance(value, str) for value in (load, mode, phase, item.get("flow_state", ""))):
            key = _sample_key(item)
            if key in seen:
                local.append(f"{prefix}: duplicate mode/phase/flow_state/load sample")
            seen.add(key)
        if local:
            violations.extend(local)
        else:
            samples.append(item)
    return samples, violations, incomplete


def _select(
    samples: list[dict],
    phase: str,
    *,
    mode: str = "aot",
    flow_state: str | None = None,
) -> list[dict]:
    return [
        item for item in samples
        if item["mode"] == mode
        and item["phase"] == phase
        and (flow_state is None or item.get("flow_state") == flow_state)
    ]


def _absolute_lines(samples: list[dict]) -> list[dict]:
    lines = []
    for phase, p90_limit, max_limit in ABSOLUTE_LIMITS:
        lines.append(_line(
            f"{phase} p90 <= {p90_limit}ms",
            _select(samples, phase),
            limits={"p90": p90_limit},
        ))
        lines.append(_line(
            f"{phase} max <= {max_limit}ms",
            _select(samples, phase),
            limits={"max": max_limit},
        ))
    return lines


def _flow_lines(samples: list[dict]) -> list[dict]:
    lines = []
    for state, p90_limit, max_limit in FLOW_LIMITS:
        selected = _select(samples, "flow", flow_state=state)
        lines.append(_line(
            f"flow {state} p90 <= {p90_limit}ms",
            selected,
            limits={"p90": p90_limit},
        ))
        lines.append(_line(
            f"flow {state} max <= {max_limit}ms",
            selected,
            limits={"max": max_limit},
        ))
    return lines


def _create_line(samples: list[dict]) -> dict:
    aot = _select(samples, "create", mode="aot")
    native = _select(samples, "create", mode="native")
    name = "AOT create relative to native create"
    if not aot or not native:
        return {
            "name": name,
            "status": "NO_DATA",
            "detail": "both AOT and native create samples are required",
            "samples": aot + native,
        }
    # Validation guarantees one sample per mode/phase/load.
    native_sample = native[0]
    limits = {
        "p90": _derived_limit(native_sample["p90"], 1.1, 20.0),
        "max": _derived_limit(native_sample["max"], 1.2, 50.0),
    }
    return _line(name, aot, limits=limits)


def _stability_lines(samples: list[dict]) -> list[dict]:
    """Judge the 10-round e2e stability series (05 steady-state criteria)."""
    lines = []
    for phase, mode, flow_state in STABILITY_SAMPLES:
        selected = _select(samples, phase, mode=mode, flow_state=flow_state)
        name = f"{phase} 10-round stability (consecutive step <= 10%)"
        if not selected:
            lines.append(_line(name, []))
            continue
        rounds = selected[0].get("rounds")
        if not isinstance(rounds, list) or len(rounds) < ROUND_COUNT_MIN:
            lines.append({
                "name": name,
                "status": "INCOMPLETE",
                "detail": "per-round series missing or shorter than round_count",
                "samples": selected,
            })
            continue
        worst, index = _worst_stability_step(rounds)
        passed = worst <= STABILITY_MAX_STEP_RATIO
        lines.append({
            "name": name,
            "status": "PASS" if passed else "FAIL",
            "detail": "" if passed else (
                f"worst consecutive step {worst:.3f} > {STABILITY_MAX_STEP_RATIO:.2f} "
                f"at round {index}"
            ),
            "samples": selected,
            "limits": {"max_step_ratio": STABILITY_MAX_STEP_RATIO},
            "observed": {"max_step_ratio": round(worst, 6), "worst_round": index},
        })
    return lines


def evaluate_report(
    data: Any,
    source: str = "",
    *,
    expected_commit: str | None = None,
    expected_build_id: str | None = None,
    evidence_root: Path | None = None,
) -> dict:
    """Evaluate a complete structured report; never infer missing fields."""
    samples, violations, incomplete = _validate_structured(data)
    if expected_commit is not None:
        actual = data.get("commit") if isinstance(data, dict) else None
        if actual != expected_commit:
            violations.append(
                f"report commit {actual!r} does not match expected commit {expected_commit!r}"
            )
    if expected_build_id is not None:
        actual = data.get("build_id") if isinstance(data, dict) else None
        if actual != expected_build_id:
            violations.append(
                f"report build_id {actual!r} does not match expected build_id {expected_build_id!r}"
            )
    verified_evidence: dict[str, Any] | None = None
    if isinstance(data, dict) and isinstance(data.get("raw_evidence"), dict):
        evidence = data["raw_evidence"]
        if evidence_root is not None:
            verified_evidence, ev_violations, ev_incomplete = _verify_raw_evidence(
                evidence,
                evidence_root,
                report_data=data,
                samples=samples,
            )
            violations.extend(ev_violations)
            incomplete.extend(ev_incomplete)
        else:
            verified_evidence = {
                "path": evidence.get("path"),
                "sha256": evidence.get("sha256"),
                "verified": False,
            }
    lines = [
        _create_line(samples),
        *_absolute_lines(samples),
        *_flow_lines(samples),
        *_stability_lines(samples),
    ]
    metadata = {}
    if isinstance(data, dict):
        metadata = {
            key: data.get(key)
            for key in (
                "commit", "board", "target", "build_id", "load",
                "unit", "run_id", "round_count",
            )
        }
        if verified_evidence is not None:
            metadata["raw_evidence"] = verified_evidence
    return _report(source, lines, violations, incomplete=incomplete, metadata=metadata)


def _legacy_aot(samples: list[dict], field: str) -> list[dict]:
    return [
        item for item in samples
        if item["field"] == field and "aot" in item["mode"].lower()
    ]


def evaluate(text: str, source: str = "") -> dict:
    """Evaluate legacy P5 text diagnostically; it cannot satisfy the full schema."""
    samples = parse_log(text)
    lines = [_create_line([]), *_absolute_lines([]), *_flow_lines([])]
    for index, (phase, p90_limit, max_limit) in enumerate(ABSOLUTE_LIMITS):
        selected = _legacy_aot(samples, phase)
        lines[1 + index * 2] = _line(
            f"{phase} p90 <= {p90_limit}ms", selected, limits={"p90": p90_limit},
        )
        lines[2 + index * 2] = _line(
            f"{phase} max <= {max_limit}ms", selected, limits={"max": max_limit},
        )
    # Legacy flow lines have no created/uncreated discriminator.  Do not infer it.
    lines.extend(_stability_lines([]))
    violations = []
    incomplete = []
    if samples:
        incomplete.append(
            "legacy P5 records lack commit/board/target/build_id/load/"
            "sample_count/warmup and flow_state metadata; use structured JSON input"
        )
    for raw in text.splitlines():
        if re.search(r"P5\s+\S+\s+[A-Za-z0-9_]+:", raw) and not LOG_PATTERN.search(raw):
            violations.append(f"malformed P5 record: {raw.strip()}")
            break
    return _report(source, lines, violations, incomplete=incomplete)


def _failure_report(source: str, detail: str) -> dict:
    return _report(source, [], [detail])


def _incomplete_report(source: str, detail: str) -> dict:
    return _report(source, [], [], incomplete=[detail])


def _write_report(report_path: Path, report: dict) -> None:
    """Serialize strictly; inf/nan can never leak into a report file."""
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(
        json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False, allow_nan=False) + "\n",
        encoding="utf-8",
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--input", help="jsonui-perf-acceptance-input/1 JSON report")
    inputs.add_argument("--log", help="legacy P5 device bench serial log (diagnostic only)")
    parser.add_argument(
        "--report",
        default=str(ROOT / "build" / "verification" / "perf-acceptance.json"),
    )
    parser.add_argument(
        "--require-all", action="store_true",
        help="deprecated: INCOMPLETE already returns nonzero by default",
    )
    parser.add_argument(
        "--emit-schema", action="store_true",
        help="print the JSONUI_PERF_PROBE input schema contract and exit",
    )
    parser.add_argument(
        "--expected-commit",
        help="reject a report produced from another commit (stale evidence)",
    )
    parser.add_argument(
        "--expected-build-id",
        help="reject a report produced from another firmware build",
    )
    parser.add_argument(
        "--evidence-root",
        help="root directory used to resolve relative raw_evidence.path logs "
             "(default: directory containing --input)",
    )
    args = parser.parse_args(argv)

    if args.emit_schema:
        print(json.dumps(schema_descriptor(), indent=2, sort_keys=True, ensure_ascii=False))
        return 0

    source = ""
    report_path = Path(args.report)
    try:
        if args.input:
            source = args.input
            path = Path(args.input)
            if not path.is_file():
                report = _incomplete_report(source, f"input file not found: {source}")
            else:
                try:
                    data = json.loads(
                        path.read_text(encoding="utf-8"),
                        object_pairs_hook=_reject_duplicate_keys,
                    )
                except (OSError, UnicodeError, ValueError) as error:
                    report = _failure_report(source, f"invalid JSON input: {error}")
                else:
                    evidence_root = (
                        Path(args.evidence_root).resolve()
                        if args.evidence_root
                        else path.resolve().parent
                    )
                    report = evaluate_report(
                        data,
                        source,
                        expected_commit=args.expected_commit,
                        expected_build_id=args.expected_build_id,
                        evidence_root=evidence_root,
                    )
        elif args.log:
            source = args.log
            path = Path(args.log)
            if not path.is_file():
                report = _incomplete_report(source, f"log file not found: {source}")
            else:
                try:
                    text = path.read_text(encoding="utf-8", errors="replace")
                except OSError as error:
                    report = _failure_report(source, f"cannot read log: {error}")
                else:
                    report = evaluate(text, source)
        else:
            source = "(no performance input supplied)"
            report = evaluate("", source)
        # A malformed/oversized probe must never crash the CLI without a verdict.
    except Exception as error:  # noqa: BLE001 - fail-closed gate must always report
        report = _failure_report(source, f"evaluation error: {type(error).__name__}: {error}")

    try:
        _write_report(report_path, report)
    except (OSError, TypeError, ValueError) as error:
        report = _failure_report(source, f"cannot serialize report: {error}")
        _write_report(report_path, report)
    for line in report["lines"]:
        print(f"[{line['status']}] {line['name']} {line['detail']}")
    for violation in report["schema_violations"]:
        print(f"[SCHEMA] {violation}")
    for item in report["incomplete"]:
        print(f"[INCOMPLETE] {item}")
    print(f"report written: {report_path} (status={report['status']})")
    if report["status"] == "PASS":
        return 0
    return 1 if report["status"] == "FAIL" else 2


if __name__ == "__main__":
    raise SystemExit(main())
