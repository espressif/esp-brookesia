# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Cross-runtime comparison for the LVGL vs GSP bake-off (design section 6.2).

Unlike `compare` (a same-firmware regression gate), `cross` pairs captures from
two different runtimes: the JSON_UI/LVGL backend and the GSP_BUNDLE backend.
Both sides run the same preregistered scenarios and are graded on the
preregistered contract metrics only:

- every capture must first pass `validate_report`; failures become violations;
- each side takes only its own runtime's captures: a report whose runtime_type
  does not match the side it was passed to (the same LVGL capture on both
  sides, a GSP bundle slipped into the LVGL side) is a parity violation naming
  the side and the report's position, and it contributes nothing to that side —
  the comparison never grades a backend against itself;
- every eligible capture must also pass the spec section 1.4 benchmark
  validity rules, the same `gate.check_validity` the paired gate runs per
  report, and that filter runs BEFORE the same-side sdkconfig_hash reference
  is chosen: an invalid first capture must not become the hash the valid
  captures are rejected against. An invalid capture (opt_enabled=false set
  identically on BOTH sides is equal metadata, not valid metadata — no
  equality check can reject it) is a parity violation naming the side, the
  capture and the validity reasons, and it contributes nothing further, so
  a shared invalid config can never grade a delta. A malformed validity
  block (not a mapping, or a non-string log_level) is the same kind of
  violation — it does not raise out of the batch;
- parity metadata (board, commit, warmup, ...) must be identical across ALL
  reports, while backend-specific fields (the LVGL/GSP metadata groups)
  legitimately differ and are deliberately not compared; sdkconfig_hash is
  backend-specific ACROSS the sides (the two stacks are built from different
  sdkconfig defaults by construction) but a pairing condition WITHIN each side:
  captures of one backend averaged into the same cell must come from the same
  firmware build, and a side mixing hashes is a parity violation naming the
  side and the offending capture, which contributes nothing further;
- every preregistered common scenario must be present on both sides: absent
  from one side or from both is a violation, so the comparison never shrinks
  silently;
- every contract metric must exist on both sides in each common scenario with
  stats n >= 30; with several captures per side the judged statistic is merged
  into a cross-capture mean + CV;
- plan section 5's noise gate is enforced per cell: a capture whose recorded
  stats carry miss sentinels on a metric whose driver records them (the
  latency metrics of MISS_SENTINEL_METRICS — a miss is -1.0 and would
  otherwise be aggregated as a real sample; the signed memory deltas never
  record one, so their legitimate -1.0 readings stay data), whose
  intra-distribution CV exceeds
  stats.CV_LIMIT, whose judged stats rest on fewer than MIN_SAMPLES samples
  (a short-sample stats block, or a cell the aggregator refused to aggregate
  and declared in the scenario's insufficient_metrics), whose sample count
  is not a finite number, or whose judged statistic is not a usable number
  makes the cell not comparable — the cell stays in the output with the
  captures that did record a usable judged value and an explicit reason
  list (never silently dropped), and only its delta_pct is withdrawn,
  advisory annotation included. The short-sample case additionally
  keeps its run-wide parity violation (n_ok); cell comparability itself never
  touches parity.ok, which stays a metadata-level verdict;
- the mixed_load push shapes are asymmetric by construction (GSP has no batch
  API): the LVGL side pushes in batch mode (one gui_set_binding_values call
  per tick carrying three /debug caption updates) while the GSP side pushes
  in single mode (one set_text call per tick on the active scene's mounted
  header title; the GSP window size is an explicit per-scenario parameter and
  push_load/push_ladder keep three GSP set_text calls per tick to mirror
  their three-key batches). The LVGL batch status is whole-vector: one
  successful call credits all three updates and a failed call credits none.
  Success means the update was queued, not that /debug is the mounted
  screen — the 8 s walk mounts /debug for about one quarter of the windows,
  and that mount duty cycle is what makes the LVGL fps bimodal. submit_ms
  therefore compares one enqueue call against one enqueue call carrying
  different payloads, and the render queue absorbs a different burst shape;
  retargeting the LVGL push onto the active screen would fork the published
  series, so this stays a declared measurement-note item of both bake-off
  reports' fairness tables — never a parity or comparability condition;
- the event_dispatch_ms anchor differs per backend: the LVGL driver anchors
  press -> the LV_EVENT_PRESSED callback, the GSP driver anchors release ->
  the framework CALL event; the two anchors measure different dispatch
  windows, so their delta is a declared measurement-note item (the contract's
  dispatch acceptance evidence comes from the dedicated feedback_delay
  scenario on each side);
- extra metrics a side still emits (e.g. the LVGL legacy
  bytes_per_lvgl_object; oom_events is omitted because there is no
  failed-alloc counter, and the record-only diagnostics
  flushes_attempted_per_s / updates_attempted_per_s)
  are ignored: they are neither compared nor reported as violations. The
  GSP wrap publishes flushes_attempted and the accept in one completion
  snapshot, on the LCD call's return. That counter never enters a contract
  cell or a threshold, so the accounting change cannot move a gate.
"""

import importlib.resources as resources
import json
import math
import statistics
import sys
from typing import Any, Dict, List, Optional, Set

from brookesia_gui_perf.gate import check_validity
from brookesia_gui_perf.report import validate_report
from brookesia_gui_perf.stats import CV_LIMIT, MIN_SAMPLES

COMMON_SCENARIOS = ("startup", "scene_cycle", "open_fixed", "lifecycle_leak",
                    "push_load", "push_ladder", "mixed_load", "feedback_delay", "steady_state")
JUDGE_BY_METRIC: Dict[str, str] = {  # latency on P95, everything else on mean (design section 6.2 note A)
    "first_present_ms": "p95", "switch_ms": "p95", "open_ms": "p95",
    "feedback_delay_ms": "p95",
}   # metrics not listed here are judged on "mean"
CONTRACT_METRICS: Dict[str, List[str]] = {  # preregistered comparison cells (design section 6.2 table)
    "startup": ["first_present_ms", "submit_ms"],
    "scene_cycle": ["switch_ms", "fps", "submit_ms"],
    "open_fixed": ["open_ms", "submit_ms"],
    "lifecycle_leak": ["sram_free_kb", "psram_free_kb", "sram_leak_kb", "psram_leak_kb",
                       "sram_peak_kb", "psram_peak_kb"],
    "push_load": ["submit_ms", "updates_per_s", "fps", "flush_rate", "sram_free_kb"],
    "push_ladder": ["fps", "submit_ms", "saturated_updates_per_s"],
    "mixed_load": ["fps", "submit_ms", "event_dispatch_ms", "switch_ms"],
    "feedback_delay": ["feedback_delay_ms", "event_dispatch_ms"],
    # steady_state: oom_events stays withdrawn. The carriers omit the sample
    # (IDF has no portable failed-alloc count). A placeholder zero is not a
    # collected observation; see spec_coverage.oom_events_collected.
    "steady_state": ["sram_free_kb", "psram_free_kb", "sram_largest_kb", "psram_largest_kb",
                     "sram_frag_rate_pct", "psram_frag_rate_pct",
                     "stack_hwm_worker0_kb"],
}
# Metadata that must be identical across ALL reports on both sides. git_sha pins
# the same-commit protocol; sdkconfig_hash is deliberately absent because the two
# backends are built from different sdkconfig defaults by construction — it is
# still a pairing condition WITHIN each side (_consistent_sdkconfig below).
PARITY_METADATA_KEYS = ("board_id", "git_sha", "idf_version", "cpu_freq_mhz",
                        "stat_basis", "present_semantics", "warmup_rounds",
                        "benchmark_validity")
# display and touch are nested objects rather than flat scalars, so the constant
# above does not list them, but they are still parity conditions: display
# collapses to its width/height geometry, touch must be identical as a whole.
NESTED_PARITY_KEYS = ("display", "touch")
# Each side takes only its own runtime's captures: the lvgl side pairs with the
# JSON_UI backend and the gsp side with the GSP_BUNDLE backend. A report whose
# runtime_type names the other side must never lend its values to the side it
# was passed to.
SIDE_RUNTIME_TYPES: Dict[str, str] = {"lvgl": "JSON_UI", "gsp": "GSP_BUNDLE"}

_MISSING = object()  # an absent parity key can never be equal to a present one


def _parity_value(metadata: Dict[str, Any], key: str) -> Any:
    """Metadata value as the parity check must see it."""
    value = metadata.get(key, _MISSING)
    if key == "display" and isinstance(value, dict):
        # Only the panel geometry is a pairing condition; refresh period and the
        # rest of the display tuning may legitimately differ between the stacks.
        return {"width": value.get("width"), "height": value.get("height")}
    return value


def _usable_number(value: Any) -> bool:
    # bool is an int subclass: a stats block never carries booleans here, so a
    # True/False n or judged value must not silently read as 1/0.
    # math.isfinite converts an int through float and raises OverflowError
    # when the integer does not fit. That value is not a usable statistic;
    # it must not abort the whole report.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _side_summary(values: List[float]) -> Dict[str, Any]:
    """Cross-capture mean + CV of the judged statistic across one side's captures.

    A single capture has no cross-capture spread by definition: std is 0.0 for
    len(values) < 2, which yields cv = 0.0 without a special case. The mean == 0
    branch mirrors stats.aggregate so a degenerate metric cannot hide behind a
    negative or infinite CV.
    """
    mean = statistics.fmean(values)
    std = statistics.stdev(values) if len(values) >= 2 else 0.0
    if std == 0:
        cv = 0.0
    elif mean != 0:
        cv = std / abs(mean)
    else:
        cv = math.inf
    return {"values": list(values), "mean": mean, "cv": cv}


def _scenario_bodies(report: Dict[str, Any]) -> Dict[str, Any]:
    scenarios = report.get("scenarios")
    return scenarios if isinstance(scenarios, dict) else {}


def _metric_bodies(scenario_body: Dict[str, Any]) -> Dict[str, Any]:
    metrics = scenario_body.get("metrics")
    return metrics if isinstance(metrics, dict) else {}


# The percentile ladder of an aggregate stats block: the recorded values cross
# can see for one capture's metric distribution. A miss sentinel recorded as a
# real sample poisons the whole block, so the scan reads the ladder plus the
# judged stat (the mean of a poisoned cell stays positive whenever enough valid
# samples outweigh the -1.0 sentinels — the real mixed_load capture judged on a
# mean of ~8.5 ms while its p50/p75 were -1.0).
_LADDER_KEYS = ("p50", "p75", "p95", "p99")


# The metrics whose carrier drivers record a miss as exactly -1.0 — the
# allowlist the sentinel scan keys off, not a name pattern. Evidence:
# perf_scenarios_lvgl.cpp / perf_scenarios_gsp.cpp emit -1.0 for
# first_present_ms, submit_ms, switch_ms, open_ms, scene_ack_ms,
# event_dispatch_ms, feedback_delay_ms (GSP side), gsp_session_stop_ms and
# the tap_* extras whenever the window a latency metric times never observed
# its event; perf_eval_lvgl.cpp does the same for mount_ms /
# mount_all_screens_ms. Memory-delta metrics never record a miss:
# sram_leak_kb is sram_base - sram_free (perf_scenarios_gsp.cpp) /
# sram_after_first - sram_after_last (perf_eval_lvgl.cpp) — a signed delta
# that legitimately lands on exactly -1.0 when the scenario freed 1 KiB —
# and the peaks are totals minus the window's min-free. For those ANY
# negative value is data, so no sentinel scan applies to a metric outside
# this set; a future metric taught to record misses must be added here
# explicitly instead of inheriting a suffix.
MISS_SENTINEL_METRICS = frozenset({
    "first_present_ms", "submit_ms", "switch_ms", "open_ms", "scene_ack_ms",
    "event_dispatch_ms", "feedback_delay_ms", "gsp_session_stop_ms",
    "tap_px_delta", "tap_flush_delta", "tap_render_busy_ms",
    "mount_ms", "mount_all_screens_ms",
})


def _comparability_problems(side: str, index: int, stats: Dict[str, Any],
                            judge: str, metric: str = "") -> List[str]:
    """Reasons one capture's cell cannot be compared on its judged statistic.

    Two gates, both plan section 5 semantics ("CV>5% 的指标进不可比清单并明示，
    不静默丢弃" — a not-comparable cell is declared, never dropped):

    - miss sentinels: the drivers record a miss as -1.0, but only on the
      metrics listed in MISS_SENTINEL_METRICS. For those a recorded value
      below 0.0 in the judged stat or the percentile ladder means misses were
      aggregated as real samples and every stat of the block is poisoned.
      A metric outside the set never records one — the memory deltas
      (sram_leak_kb & co.) are signed and legitimately go negative, and a
      -1.0 among them is a heap that freed 1 KiB — so no sentinel scan
      applies to it at all;
    - intra-distribution CV: the per-capture ``cv`` the aggregate computed (the
      same ``stats["cv"]`` path compare.cv_ok gates), NOT the cross-capture CV
      cross reports in the side summary. A cv that is not a usable finite
      number in [0, CV_LIMIT] cannot pass the gate either.

    Per-sample sentinel counts are not recoverable from an aggregate block, so
    the reason names the offending recorded values instead.
    """
    problems: List[str] = []
    if metric in MISS_SENTINEL_METRICS:
        scanned = list(_LADDER_KEYS)
        if judge not in scanned:
            scanned.append(judge)
        negative = [
            f"{key}={stats[key]}"
            for key in scanned
            if _usable_number(stats.get(key)) and stats[key] < 0.0
        ]
        if negative:
            problems.append(
                f"{side} capture {index}: miss sentinels (<0 recorded values): "
                + ", ".join(negative)
            )
    cv = stats.get("cv")
    if isinstance(cv, bool) or not isinstance(cv, (int, float)) or not math.isfinite(cv):
        problems.append(f"{side} capture {index}: cv {cv!r} is not a usable finite number")
    elif cv < 0.0:
        problems.append(f"{side} capture {index}: cv {cv} is negative")
    elif cv > CV_LIMIT:
        problems.append(f"{side} capture {index}: cv {cv * 100:.1f}% > {CV_LIMIT:.0%}")
    return problems


# Advisory bands are per board family: the default table carries the P4
# observation generations, and the S31 Korvo1 board runs different
# SRAM/PSRAM budgets and S3 silicon, so its captures grade against the
# S31 table. Boards not listed here use the default (P4) table.
ADVISORY_RESOURCE_BY_BOARD: Dict[str, str] = {
    "esp32_s31_korvo1": "gsp_advisory_s31.json",
}
ADVISORY_DEFAULT_RESOURCE = "gsp_advisory.json"


def _advisory_from_text(text: str, resource: str) -> Dict[str, Any]:
    """Parse one shipped advisory table body into its per-cell mapping.

    The advisory is a non-gating annotation, so corruption degrades to an
    empty table (with a stderr warning naming the file), never to an error —
    the same contract as a missing resource. Per-entry problems drop only
    that cell, also with a warning: entries whose ``judge`` is not "mean"
    (cross annotates the cross-capture mean only, so a band derived from
    another judge would silently annotate the wrong statistic), non-mapping
    entries, and schema-malformed entries (a direction the annotator cannot
    read, or anything but exactly one finite threshold key).
    """
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        print(
            f"warning: advisory table {resource} is not valid JSON ({exc}); "
            "degrading to no annotations",
            file=sys.stderr,
        )
        return {}
    table = payload.get("advisory") if isinstance(payload, dict) else None
    if not isinstance(table, dict):
        print(
            f"warning: advisory table {resource} carries no advisory mapping; "
            "degrading to no annotations",
            file=sys.stderr,
        )
        return {}
    kept: Dict[str, Any] = {}
    for cell, entry in table.items():
        if not isinstance(entry, dict):
            print(
                f"warning: advisory cell {cell} in {resource} is not a mapping; dropped",
                file=sys.stderr,
            )
            continue
        judge = entry.get("judge")
        if judge != "mean":
            print(
                f"warning: advisory cell {cell} in {resource} judges on {judge!r}; "
                "cross annotates the cross-capture mean only, so the band is dropped",
                file=sys.stderr,
            )
            continue
        direction = entry.get("direction")
        threshold_keys = [k for k in ("advisory_above", "advisory_below") if k in entry]
        value = entry.get(threshold_keys[0]) if len(threshold_keys) == 1 else None
        schema_ok = (
            direction in ("lower_better", "higher_better")
            and len(threshold_keys) == 1
            and not isinstance(value, bool)
            and isinstance(value, (int, float))
            and math.isfinite(value)
        )
        if not schema_ok:
            print(
                f"warning: advisory cell {cell} in {resource} is schema-malformed"
                " (direction and exactly one finite threshold are required); dropped",
                file=sys.stderr,
            )
            continue
        kept[cell] = entry
    return kept


def load_advisory(board_id: Optional[str] = None) -> Dict[str, Any]:
    """The shipped GSP advisory bands for one board (per contract cell, non-gating).

    The bands are keyed by the capture's board id (the same board_id parity
    already requires across reports): esp32_s31_korvo1 maps to the S31
    table, every other board falls back to the P4 default. Advisory is
    optional by nature: a package build without the resource (or a caller
    wanting no annotations) degrades to an empty table, never to an error —
    breaches are watch flags, not verdicts. A present-but-corrupt table
    degrades the same way, after naming the file on stderr.
    """
    resource = ADVISORY_RESOURCE_BY_BOARD.get(board_id or "", ADVISORY_DEFAULT_RESOURCE)
    try:
        text = resources.files("brookesia_gui_perf").joinpath(
            resource
        ).read_text(encoding="utf-8")
    except (FileNotFoundError, ModuleNotFoundError):
        return {}
    return _advisory_from_text(text, resource)


def _consistent_sdkconfig(side: str, kept: List[Any],
                          violations: List[str]) -> List[Any]:
    """Keep only the captures of one side that share its firmware build.

    sdkconfig_hash differs ACROSS the sides by construction (LVGL and GSP are
    built from different sdkconfig defaults), so it is not a cross-side parity
    key — but two captures of ONE backend averaged into the same cell must
    come from the same build. The side's first benchmark-valid capture is
    the reference (callers drop invalid captures first, so a failed report
    cannot become the hash the valid ones are rejected against); a later
    capture whose hash differs is a parity violation
    naming the side and both ORIGINAL input positions, and it contributes
    nothing further to the side (the wrong-side rejection tier): not to the
    parity metadata, not to the scenario coverage, not to the judged
    statistics.
    """
    if not kept:
        return kept
    reference_index, reference = kept[0]
    reference_hash = (reference.get("metadata") or {}).get("sdkconfig_hash")
    consistent: List[Any] = [kept[0]]
    for index, report in kept[1:]:
        sdkconfig_hash = (report.get("metadata") or {}).get("sdkconfig_hash")
        if sdkconfig_hash != reference_hash:
            violations.append(
                f"{side} report {index} has sdkconfig_hash {sdkconfig_hash!r}; "
                f"{side}[{reference_index}] recorded {reference_hash!r}; "
                "one side's captures must share one firmware config"
            )
            continue
        consistent.append((index, report))
    return consistent


def _valid_benchmarks(side: str, kept: List[Any],
                      violations: List[str]) -> List[Any]:
    """Keep only the captures whose benchmark config is benchmark-grade.

    `gate.check_validity` is the spec section 1.4 rule set the paired gate
    runs on each of its two reports; cross runs the same check per eligible
    report. A capture whose config fails it (opt_enabled=false, asserts on,
    a VERBOSE log level, ...) measured a build that was never benchmark
    config: identical-but-invalid settings on both sides pass the
    metadata-equality parity check by construction, so each failing capture
    is a parity violation naming the side, the ORIGINAL input index and the
    validity reasons, and it contributes nothing further to the side — its
    cells never reach the statistics or the comparability verdict.
    """
    valid: List[Any] = []
    for index, report in kept:
        problems = check_validity(report.get("metadata") or {})
        if problems:
            violations.append(
                f"{side} report {index} fails the benchmark validity check: "
                + "; ".join(problems)
            )
            continue
        valid.append((index, report))
    return valid


def cross_reports(
    lvgl_reports: List[Dict],
    gsp_reports: List[Dict],
    advisory_table: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Compare LVGL and GSP capture reports on the preregistered bake-off comparison.

    Returns ``{"parity": {"ok": bool, "violations": [...]},
    "scenarios": {s: {m: {"lvgl": {...}, "gsp": {...}, "delta_pct": d,
                          "judge": ..., "n_ok": bool, "comparable": bool,
                          "not_comparable_reasons": [...]}}}}``.
    Every failure (invalid report, parity mismatch, missing scenario/metric,
    insufficient n) lands in ``parity.violations``; ``parity.ok`` is false when
    that list is non-empty. ``delta_pct`` is ``(gsp - lvgl) / abs(lvgl) * 100``
    with the sign preserved; a zero LVGL mean yields 0.0 only when GSP is also
    zero, otherwise None (same convention as compare.improvement_pct).

    The advisory bands are per board family: when the caller does not pass a
    table, the board is derived from the first eligible GSP report's
    metadata.board_id (parity already requires every report of both sides to
    carry the same board_id), so library callers grade S31 captures with the
    S31 bands without CLI wiring.

    Each side takes only its own runtime's captures, built from one firmware
    config, in a benchmark-grade configuration: a report whose runtime_type
    does not match the side it was passed to, whose metadata fails the spec
    section 1.4 validity rules (`gate.check_validity`), or whose
    sdkconfig_hash differs from its side's first *valid* capture is a parity
    violation naming the side and the report's ORIGINAL index, and it
    contributes nothing to that side afterwards — not to the parity
    metadata, not to the scenario coverage, not to the judged statistics.
    Validity is applied before the hash reference is chosen, so an invalid
    first capture cannot discard a later valid capture that was built from
    a different sdkconfig. Every diagnostic that names a capture (a
    coverage, short-sample, sentinel, unusable-stat or CV reason) keeps the
    report's ORIGINAL argument index: filtering a rejected report renumbers
    the kept list from zero, and a renumbered diagnostic would blame the
    wrong input file.

    A cell whose captures carry miss sentinels on a metric that records them
    (MISS_SENTINEL_METRICS), a per-capture CV above
    stats.CV_LIMIT, judged stats resting on fewer than MIN_SAMPLES
    samples (a short-sample stats block, or a cell the aggregator left
    ungraded and declared in the scenario's insufficient_metrics), a sample
    count that is not a finite number, or a judged statistic that is not a
    usable number is not comparable: it stays in the output with the usable
    captures' values/means intact (they feed the report's section-5 table),
    with ``not_comparable_reasons`` naming side/capture/count, and with
    ``delta_pct`` withdrawn to None —
    advisory bands included. Comparability is cell-level only —
    ``parity.ok`` never changes *because* a cell is not comparable.
    """
    violations: List[str] = []
    # Rule order follows the design: structural validity first, then parity,
    # then the contract comparison. A report that fails validation is still
    # analysed below (defensively), so its parity and coverage problems
    # surface in one pass. The capture-rejection tiers come first of all:
    # a report placed on the wrong side must be rejected before any of its
    # content can lend values to a backend it never ran on, and a report of
    # the right runtime but a different firmware build (sdkconfig_hash) or an
    # invalid benchmark config is rejected for the same reason — its samples
    # belong to a build or a measurement mode the side never preregistered.
    # Eligible entries carry the ORIGINAL argument index beside the report:
    # dropping a rejected report renumbers the kept list, and a diagnostic
    # that then names the renumbered position blames the wrong input file.
    # With nothing filtered the original index IS the argument order, so the
    # numbering a no-filter run prints never changes.
    eligible: Dict[str, List[Any]] = {}
    for side, expected, side_reports in (
        ("lvgl", SIDE_RUNTIME_TYPES["lvgl"], lvgl_reports),
        ("gsp", SIDE_RUNTIME_TYPES["gsp"], gsp_reports),
    ):
        kept: List[Any] = []
        for index, report in enumerate(side_reports):
            runtime_type = report.get("runtime_type")
            if runtime_type != expected:
                violations.append(
                    f"{side} report {index} has runtime_type {runtime_type}; "
                    f"the {side} side takes {expected} captures"
                )
                continue
            kept.append((index, report))
        if side_reports and not kept:
            violations.append(f"{side} side has no {expected} reports")
        # A rejected capture is a parity violation naming its ORIGINAL input
        # index and contributes nothing further to the side — not to the
        # parity metadata, not to the scenario coverage, not to the judged
        # statistics. Validity runs first: the hash reference is the first
        # benchmark-valid capture, so an invalid report 0 with hash A cannot
        # drop a valid report 1 with hash B (and the swapped order must keep
        # the same valid capture).
        kept = _valid_benchmarks(side, kept, violations)
        kept = _consistent_sdkconfig(side, kept, violations)
        eligible[side] = kept
    lvgl_eligible = eligible["lvgl"]
    gsp_eligible = eligible["gsp"]
    if advisory_table is None:
        board_id = None
        if gsp_eligible:
            _, first = gsp_eligible[0]
            if isinstance(first, dict):
                metadata = first.get("metadata")
                if isinstance(metadata, dict):
                    candidate = metadata.get("board_id")
                    if isinstance(candidate, str):
                        board_id = candidate
        advisory_table = load_advisory(board_id)
    advisory_breaches: List[str] = []
    if not lvgl_reports:
        violations.append("lvgl side has no reports")
    if not gsp_reports:
        violations.append("gsp side has no reports")
    for side, reports in (("lvgl", lvgl_reports), ("gsp", gsp_reports)):
        for index, report in enumerate(reports):
            for problem in validate_report(report):
                violations.append(f"{side}[{index}]: {problem}")
    # Parity metadata must be identical across ALL reports of both sides. The
    # missing-key sentinel keeps "absent" different from "present but None".
    # Wrong-side reports are excluded: their metadata belongs to the other
    # backend and must not be graded against this side's pairing conditions.
    for key in PARITY_METADATA_KEYS + NESTED_PARITY_KEYS:
        values = [
            _parity_value(report.get("metadata") or {}, key)
            for _, report in lvgl_eligible + gsp_eligible
        ]
        if values and any(value != values[0] for value in values[1:]):
            violations.append(f"parity metadata {key} differs across reports")
    scenarios_out: Dict[str, Any] = {}
    if lvgl_eligible and gsp_eligible:
        lvgl_union = set()
        for _, report in lvgl_eligible:
            lvgl_union.update(_scenario_bodies(report))
        gsp_union = set()
        for _, report in gsp_eligible:
            gsp_union.update(_scenario_bodies(report))
        # Per-capture scenario presence: a scenario absent from SOME captures
        # of a side that carries it in others is a partial-capture defect (a
        # truncated monitor window, an aggregate regression). It is a parity
        # violation naming the offending capture, and the scenario drops out
        # of the comparison entirely — mixing a partial capture's samples with
        # a full capture's would compare different workloads. The pairs carry
        # the original argument index so the violation blames the actual
        # input file even when a wrong-side report was filtered out first.
        lvgl_presence = [
            (index, set(_scenario_bodies(report))) for index, report in lvgl_eligible
        ]
        gsp_presence = [
            (index, set(_scenario_bodies(report))) for index, report in gsp_eligible
        ]
        rejected: Set[str] = set()
        compared = []
        for scenario in COMMON_SCENARIOS:
            in_lvgl = scenario in lvgl_union
            in_gsp = scenario in gsp_union
            if not in_lvgl and not in_gsp:
                # The comparison preregistered this scenario: a shared capture defect
                # (e.g. an aggregate-path regression dropping it on both
                # backends) must shrink nothing silently either.
                violations.append(f"common scenario {scenario} missing from both sides")
                continue
            if in_lvgl != in_gsp:
                # Asymmetric presence is a capture defect: the comparison preregistered
                # this scenario, so one side missing it is reported, not skipped.
                missing_side = "gsp" if in_lvgl else "lvgl"
                violations.append(f"common scenario {scenario} missing from the {missing_side} side")
                continue
            partial = False
            for side, presence in (("lvgl", lvgl_presence), ("gsp", gsp_presence)):
                if all(scenario in scenes for _, scenes in presence):
                    continue
                if not any(scenario in scenes for _, scenes in presence):
                    continue  # whole-side absence: handled by the checks above
                partial = True
                for index, scenes in presence:
                    if scenario not in scenes:
                        violations.append(
                            f"common scenario {scenario} missing from {side}[{index}]"
                        )
            if partial:
                rejected.add(scenario)
                continue
            compared.append(scenario)
        for scenario in compared:
            entries: Dict[str, Any] = {}
            for metric in CONTRACT_METRICS.get(scenario, []):
                judge = JUDGE_BY_METRIC.get(metric, "mean")
                sides: Dict[str, Any] = {}
                # Per-capture stats blocks keyed by side, for the cell-level
                # comparability gates (miss sentinels / per-capture CV; the
                # short-sample and declared-insufficient reasons are appended
                # in the loop below).
                captured: Dict[str, List[Any]] = {}
                not_comparable: List[str] = []
                n_ok = True
                for side, reports in (("lvgl", lvgl_eligible), ("gsp", gsp_eligible)):
                    values: List[float] = []
                    carrying = sum(
                        1 for _, report in reports
                        if metric in _metric_bodies(_scenario_bodies(report).get(scenario) or {})
                    )
                    # (original_index, report) pairs: every diagnostic below
                    # must name the input the caller actually passed, not the
                    # renumbered position this side's kept list shrank to.
                    for index, report in reports:
                        body = _scenario_bodies(report).get(scenario) or {}
                        bodies = _metric_bodies(body)
                        stats = bodies.get(metric)
                        if not isinstance(stats, dict):
                            declared = body.get("insufficient_metrics")
                            if isinstance(declared, dict) and metric in declared:
                                # The aggregator refused to grade this metric
                                # (below the 30-sample minimum) and declared
                                # the shortfall in the scenario's
                                # insufficient_metrics mapping. The declaration
                                # must reach the cell's reasons with the actual
                                # sample count instead of vanishing into a
                                # bare "no recorded values on this side".
                                not_comparable.append(
                                    f"{side} capture {index} declared insufficient "
                                    f"({declared[metric]} samples)"
                                )
                            if carrying > 0:
                                # Partial-capture defect: other captures of this
                                # side carry the metric, this one does not. A
                                # parity violation naming the capture, and the
                                # cell can never be comparable (different
                                # workloads would be mixed).
                                n_ok = False
                                violations.append(
                                    f"contract metric {metric} missing from {side}[{index}] "
                                    f"in scenario {scenario}"
                                )
                                not_comparable.append(
                                    f"contract metric {metric} missing from {side}[{index}]"
                                )
                            continue  # this capture does not carry scenario/metric
                        captured.setdefault(side, []).append((index, stats))
                        count = stats.get("n")
                        if not _usable_number(count):
                            n_ok = False
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"stats n {count!r} is not a finite sample count"
                            )
                            # Same cell contract as a short sample: the reason
                            # reaches this metric, the unusable capture does
                            # not enter the mean, and the other captures'
                            # judged values stay for diagnosis.
                            not_comparable.append(
                                f"{side} capture {index}: stats n {count!r} "
                                "is not a finite sample count"
                            )
                            continue
                        if count < MIN_SAMPLES:
                            n_ok = False
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"n={count} is below the {MIN_SAMPLES}-sample minimum"
                            )
                            # MR contract (per-cell n >= 30 comparability): a
                            # cell graded on short-sample stats is not
                            # comparable — the values stay in the cell for
                            # diagnosis, the delta and the advisory
                            # annotation do not.
                            not_comparable.append(
                                f"{side} capture {index}: metric stats "
                                f"n={count} < {MIN_SAMPLES}"
                            )
                        judged = stats.get(judge)
                        if not _usable_number(judged):
                            # Not an aggregate block (e.g. a passthrough
                            # {"value": ...} row, or a JSON null percentile):
                            # this capture cannot be judged. The parity
                            # violation alone used to leave the cell
                            # comparable, with delta_pct computed from the
                            # other captures. The reason belongs on the cell
                            # too; the usable captures stay in the summary.
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"no usable {judge} stat (got {judged!r})"
                            )
                            not_comparable.append(
                                f"{side} capture {index}: no usable {judge} stat "
                                f"(got {judged!r})"
                            )
                            continue
                        values.append(float(judged))
                    sides[side] = _side_summary(values) if values else None
                    if not values:
                        n_ok = False
                        violations.append(
                            f"contract metric {metric} missing in scenario {scenario} "
                            f"on the {side} side"
                        )
                lvgl_side = sides["lvgl"]
                gsp_side = sides["gsp"]
                # push_ladder's saturated throughput is comparable only when
                # every capture that contributed a judged value proves a rung
                # held 40 FPS. The drivers emit saturated_valid beside every
                # sample (1.0 when some rung held, 0.0 when the ladder fully
                # retracted — the published value is then the withdrawn
                # ladder's fallback diagnostic at the entry rate). A missing
                # flag, an unusable mean, or a mean that is not positive is
                # the same cell outcome: the diagnostic values stay, the
                # percentage is withdrawn, and the reason names that capture.
                # Older reports simply have no flag, so they no longer borrow
                # a percentage from the fallback rate.
                if scenario == "push_ladder" and metric == "saturated_updates_per_s":
                    for side, reports in (("lvgl", lvgl_eligible), ("gsp", gsp_eligible)):
                        for index, report in reports:
                            body = _scenario_bodies(report).get(scenario) or {}
                            bodies = _metric_bodies(body)
                            stats = bodies.get(metric)
                            if not isinstance(stats, dict) or not _usable_number(stats.get(judge)):
                                continue
                            flag = bodies.get("saturated_valid")
                            if flag is None:
                                not_comparable.append(
                                    f"{side} capture {index}: saturated_valid absent"
                                )
                                continue
                            if not isinstance(flag, dict):
                                not_comparable.append(
                                    f"{side} capture {index}: saturated_valid unusable "
                                    f"(got {flag!r})"
                                )
                                continue
                            judged_flag = flag.get("mean")
                            # Firmware emits 0.0 or 1.0. Only an explicit numeric
                            # 1 proves a rung held. Every other value, including
                            # an integer that does not fit in a float, keeps the
                            # diagnostic throughput and names this capture.
                            if judged_flag == 1 and _usable_number(judged_flag):
                                pass
                            elif _usable_number(judged_flag) and judged_flag <= 0:
                                not_comparable.append(
                                    f"{side} capture {index}: ladder fully retracted"
                                    " (saturated_valid=0)"
                                )
                            else:
                                shown = judged_flag
                                if isinstance(shown, int) and not isinstance(shown, bool) and shown.bit_length() > 64:
                                    shown = f"<int {shown.bit_length()} bits>"
                                not_comparable.append(
                                    f"{side} capture {index}: saturated_valid unusable "
                                    f"(got {shown!r})"
                                )
                # Cell comparability (plan section 5): declared per cell, never
                # silently dropped, and never routed into parity violations —
                # parity stays a metadata-level verdict.
                if lvgl_side is None:
                    not_comparable.append("no recorded values on the lvgl side")
                if gsp_side is None:
                    not_comparable.append("no recorded values on the gsp side")
                for side in ("lvgl", "gsp"):
                    for index, stats in captured.get(side, []):
                        not_comparable.extend(
                            _comparability_problems(side, index, stats, judge, metric)
                        )
                comparable = not not_comparable
                if lvgl_side is None or gsp_side is None:
                    delta = None
                else:
                    base = lvgl_side["mean"]
                    optimized = gsp_side["mean"]
                    if base == 0:
                        # A zero baseline cannot define a ratio (compare.py keeps
                        # the same convention): 0 -> 0 is neutral, 0 -> non-zero
                        # is neither an optimization nor an auto-pass.
                        delta = 0.0 if optimized == 0 else None
                    else:
                        delta = (optimized - base) / abs(base) * 100.0
                if not comparable:
                    # The means stay in the cell for the report's section-5
                    # table; only the delta is withdrawn.
                    delta = None
                entry: Dict[str, Any] = {
                    "lvgl": lvgl_side,
                    "gsp": gsp_side,
                    "delta_pct": delta,
                    "judge": judge,
                    "n_ok": n_ok,
                    "comparable": comparable,
                    "not_comparable_reasons": not_comparable,
                }
                # Advisory bands (non-gating): annotate comparable GSP cells
                # whose judged cross-capture mean breaches the per-cell band
                # derived from the observed GSP evidence generations. A breach
                # is a watch flag for the report, never a parity or exit
                # condition.
                advisory = advisory_table.get(f"{scenario}/{metric}")
                if advisory and comparable and gsp_side is not None:
                    judged = gsp_side["mean"]
                    if "advisory_above" in advisory:
                        threshold = advisory["advisory_above"]
                        breach = judged > threshold
                    else:
                        threshold = advisory["advisory_below"]
                        breach = judged < threshold
                    entry["advisory"] = {
                        "direction": advisory["direction"],
                        "threshold": threshold,
                        "judged": judged,
                        "breach": breach,
                    }
                    if breach:
                        advisory_breaches.append(
                            f"scenario {scenario} metric {metric}: judged {judged} "
                            f"{'above' if 'advisory_above' in advisory else 'below'} "
                            f"advisory {threshold}"
                        )
                entries[metric] = entry
            scenarios_out[scenario] = entries
    return {
        "parity": {"ok": not violations, "violations": violations},
        "scenarios": scenarios_out,
        "advisory_breaches": advisory_breaches,
    }
