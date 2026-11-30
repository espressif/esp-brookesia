# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

import hashlib
import json
import math
from typing import Any, Dict, List

from brookesia_gui_perf.report import validate_report
from brookesia_gui_perf.spec_coverage import assess_coverage

# Spec section 5.2 step 1: everything except git_sha and test time must match
# between a baseline and an optimized run. The worktree provenance fields
# (worktree_dirty / worktree_diff_sha256) are deliberately NOT volatile: this
# repository carries an intentional uncommitted change, so a dirty-tree run must
# not be paired with a clean-tree run.
VOLATILE_METADATA_FIELDS = {"git_sha"}
# scenario_contract selects the coverage rule. The shipped baseline predates
# the field, so a new capture that declares it must still pair. It is not a
# build-configuration property; sdkconfig_hash stays in the equality check.
UNPAIRED_METADATA_FIELDS = VOLATILE_METADATA_FIELDS | {"scenario_contract"}
VALID_LOG_LEVELS = {"WARN", "ERROR", "NONE"}
# The shipped P4X baseline stored this block as a declaration. Current
# firmware reports the Kconfig it was built with and sets source=kconfig.
ARCHIVED_BENCHMARK_VALIDITY = {
    "draw_buf_ratio": 1.0,
    "opa_scene": False,
    "asserts_enabled": False,
    "opt_enabled": True,
    "log_level": "WARN",
    "heap_trace_overflow": False,
}
# Canonical JSON of the shipped P4X baseline file. Board, sdkconfig hash, and
# the declaration text also appear on an ordinary recapture of that config, so
# they are not the identity. The pairing entry hashes the report it was given.
SHIPPED_P4X_REPORT_SHA256 = (
    "d348af9e40e8cd028734da494af9ac78699443d1d101f6b48a04fdc5d799f49e"
)
# The default firmware reports INFO with asserts enabled. The archived file
# reports WARN with asserts disabled. No other pair of values is migrated.
_MEASURED_VALIDITY_KEYS = {
    "draw_buf_ratio",
    "opa_scene",
    "asserts_enabled",
    "opt_enabled",
    "log_level",
    "heap_trace_overflow",
    "source",
}


def check_validity(metadata: Dict[str, Any]) -> List[str]:
    """Spec section 1.4 benchmark-validity rules. Empty list means valid.

    A present ``benchmark_validity`` that is not a mapping, and a
    ``log_level`` that is not a string, are validity violations. They used
    to raise (``AttributeError`` on ``True.get``, ``TypeError`` when a list
    is tested for set membership) and abort the whole cross batch before
    any diagnostic JSON was written.
    """
    violations: List[str] = []
    raw = metadata.get("benchmark_validity", {})
    if not isinstance(raw, dict):
        return [
            "benchmark_validity must be a mapping, "
            f"got {type(raw).__name__}"
        ]
    bv = raw
    ratio = bv.get("draw_buf_ratio")
    min_ratio = 0.05 if bv.get("opa_scene") else 0.10
    # JSON ``1e309`` becomes inf. A number with no decimal point stays an
    # int, and float() of 1 followed by 309 zeros raises OverflowError.
    # Either one used to escape the lower-bound check or abort the batch.
    if not _ratio_is_finite(ratio):
        violations.append(
            "benchmark_validity.draw_buf_ratio "
            f"{_ratio_text(ratio)} is not a finite value >= {min_ratio}"
        )
    elif ratio < min_ratio:
        violations.append(f"benchmark_validity.draw_buf_ratio {ratio!r} < {min_ratio}")
    if bv.get("asserts_enabled") is not False:
        violations.append("benchmark_validity.asserts_enabled must be false")
    if bv.get("opt_enabled") is not True:
        violations.append("benchmark_validity.opt_enabled must be true")
    log_level = bv.get("log_level")
    if not isinstance(log_level, str):
        violations.append(
            f"benchmark_validity.log_level must be a string, got {log_level!r}"
        )
    elif log_level not in VALID_LOG_LEVELS:
        violations.append(
            f"benchmark_validity.log_level {log_level!r} not in {sorted(VALID_LOG_LEVELS)}"
        )
    if bv.get("heap_trace_overflow") is not False:
        violations.append("benchmark_validity.heap_trace_overflow must be false")
    return violations


def _ratio_is_finite(ratio: Any) -> bool:
    if isinstance(ratio, bool) or not isinstance(ratio, (int, float)):
        return False
    try:
        return math.isfinite(float(ratio))
    except (OverflowError, ValueError):
        return False


def _ratio_text(ratio: Any) -> str:
    text = repr(ratio)
    if len(text) > 40:
        return f"{type(ratio).__name__} ({len(text)} digits)"
    return text


def _comparable_metadata(report: Dict[str, Any]) -> Dict[str, Any]:
    """Metadata as the paired gate must see it.

    ``stat_exemptions`` carries a per-run ``measured_cv``, which by construction
    cannot be equal across two runs; only its declared content (kind / reason /
    limit) is a configuration property and must match between baseline and
    optimized.

    ``acceptance.oom_events`` is re-resolved from the samples. The shipped
    baseline still stores ``collected`` for its placeholder zero, and a new
    aggregate stores ``pending`` because the carriers omit the sample. Those
    are the same state. The rest of acceptance, and ``sdkconfig_hash``, stay
    in the equality check.
    """
    metadata = report.get("metadata") or {}
    comparable = dict(metadata)
    exemptions = comparable.get("stat_exemptions")
    if isinstance(exemptions, dict):
        comparable["stat_exemptions"] = {
            metric: (
                {key: value for key, value in info.items() if key != "measured_cv"}
                if isinstance(info, dict) else info
            )
            for metric, info in exemptions.items()
        }
    acceptance = comparable.get("acceptance")
    if isinstance(acceptance, dict):
        resolved = dict(acceptance)
        resolved["oom_events"] = assess_coverage(report)["oom_events"]
        comparable["acceptance"] = resolved
    return comparable


def _unprovable_worktree(metadata: Dict[str, Any]) -> bool:
    """True when the source state could not be fingerprinted (git unavailable).

    A dirty flag with no fingerprint cannot be compared with another unknown state:
    equality of two unknowns proves nothing about the sources matching.
    """
    if metadata.get("worktree_exempt") is True:
        return False
    if metadata.get("worktree_state_known") is False:
        return True
    # Legacy reports predate worktree_state_known: an empty fingerprint with the dirty
    # flag set is the same "cannot prove" state and must not be treated as known.
    return bool(metadata.get("worktree_dirty")) and not metadata.get("worktree_diff_sha256")


def _kconfig_validity(value: Any) -> bool:
    return isinstance(value, dict) and value.get("source") == "kconfig"


def _report_identity(report: Dict[str, Any]) -> str:
    payload = json.dumps(report, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _is_shipped_p4x_report(report: Dict[str, Any]) -> bool:
    """True only for the shipped baseline artifact, not a same-config recapture."""
    return isinstance(report, dict) and _report_identity(report) == SHIPPED_P4X_REPORT_SHA256


def _migration_pair(value: Any) -> bool:
    """The archived declaration, or the default INFO build's two differing fields."""
    if not isinstance(value, dict):
        return False
    log_level = value.get("log_level")
    asserts_enabled = value.get("asserts_enabled")
    archived = log_level == "WARN" and asserts_enabled is False
    default_info = log_level == "INFO" and asserts_enabled is True
    return archived or default_info


def _migrated_validity(value: Any) -> Any:
    if not _migration_pair(value):
        return value
    migrated = dict(value)
    migrated["log_level"] = "WARN"
    migrated["asserts_enabled"] = False
    migrated.pop("source", None)
    return migrated


def _admit_measured_against_archive(metadata: Dict[str, Any]) -> List[str]:
    """§1.4 for a measured block paired with the shipped file.

    Only INFO-with-asserts or WARN-without-asserts may stand in for the
    declaration. A list, a string, or any other combination is judged as
    written. A missing field is not filled in.
    """
    raw = metadata.get("benchmark_validity")
    if not isinstance(raw, dict):
        return check_validity(metadata)
    missing = sorted(_MEASURED_VALIDITY_KEYS - set(raw))
    if missing:
        return ["benchmark_validity missing " + ", ".join(missing)]
    log_level = raw.get("log_level")
    asserts_enabled = raw.get("asserts_enabled")
    if not isinstance(log_level, str):
        return [f"benchmark_validity.log_level must be a string, got {log_level!r}"]
    if not isinstance(asserts_enabled, bool):
        return [
            "benchmark_validity.asserts_enabled must be a bool, "
            f"got {asserts_enabled!r}"
        ]
    if not _migration_pair(raw):
        return [
            "benchmark_validity log_level and asserts_enabled are not the "
            f"archived pair, got {log_level!r} and {asserts_enabled!r}"
        ]
    judged = dict(metadata)
    judged["benchmark_validity"] = _migrated_validity(raw)
    return check_validity(judged)


def check_gate(baseline: Dict[str, Any], optimized: Dict[str, Any]) -> List[str]:
    """Spec section 5.2 step 1 paired-comparison gate. Empty list means pass."""
    violations: List[str] = []
    violations += [f"baseline: {v}" for v in validate_report(baseline)]
    violations += [f"optimized: {v}" for v in validate_report(optimized)]
    base_meta = _comparable_metadata(baseline)
    opt_meta = _comparable_metadata(optimized)
    # Only the shipped file may differ from a measured capture, and only by
    # the default build's log level and asserts. The measured block stays in
    # the comparison, and §1.4 still runs on it.
    archived_pair = (
        _is_shipped_p4x_report(baseline)
        and _kconfig_validity(opt_meta.get("benchmark_validity"))
    )
    if archived_pair:
        base_meta["benchmark_validity"] = _migrated_validity(
            base_meta.get("benchmark_validity")
        )
        opt_meta["benchmark_validity"] = _migrated_validity(
            opt_meta.get("benchmark_validity")
        )
    if base_meta.get("board_id") != opt_meta.get("board_id"):
        violations.append(
            f"board_id mismatch: {base_meta.get('board_id')!r} != {opt_meta.get('board_id')!r}"
        )
    keys = set(base_meta) | set(opt_meta)
    for key in sorted(keys - UNPAIRED_METADATA_FIELDS):
        if base_meta.get(key, "<missing>") != opt_meta.get(key, "<missing>"):
            violations.append(f"metadata field differs: {key}")
    if archived_pair:
        violations += [
            f"baseline: {item}"
            for item in check_validity(baseline.get("metadata") or {})
        ]
        violations += [
            f"optimized: {item}"
            for item in _admit_measured_against_archive(optimized.get("metadata") or {})
        ]
    else:
        violations += [f"baseline: {v}" for v in check_validity(base_meta)]
        violations += [f"optimized: {v}" for v in check_validity(opt_meta)]
    for side, meta in (("baseline", base_meta), ("optimized", opt_meta)):
        if _unprovable_worktree(meta):
            violations.append(
                f"{side}: worktree provenance unknown (git unavailable); "
                "a pair cannot be validated without a source fingerprint"
            )
    return violations
