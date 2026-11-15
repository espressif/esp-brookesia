# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

"""Cross-runtime comparison for the LVGL vs GSP bake-off (design section 6.2).

Unlike `compare` (a same-firmware regression gate), `cross` pairs captures from
two different runtimes: the JSON_UI/LVGL backend and the GSP_BUNDLE backend.
Both sides run the same preregistered scenarios and are graded on the
preregistered contract metrics only:

- every capture must first pass `validate_report`; failures become violations;
- parity metadata (board, commit, warmup, ...) must be identical across ALL
  reports, while backend-specific fields (sdkconfig_hash, the LVGL/GSP metadata
  groups) legitimately differ and are deliberately not compared;
- every preregistered common scenario must be present on both sides: absent
  from one side or from both is a violation, so the exam never shrinks
  silently;
- every contract metric must exist on both sides in each common scenario with
  stats n >= 30; with several captures per side the judged statistic is merged
  into a cross-capture mean + CV;
- extra metrics a side still emits (e.g. the LVGL legacy bytes_per_lvgl_object)
  are ignored: they are neither compared nor reported as violations.
"""

import math
import statistics
from typing import Any, Dict, List

from brookesia_gui_perf.report import validate_report
from brookesia_gui_perf.stats import MIN_SAMPLES

COMMON_SCENARIOS = ("startup", "scene_cycle", "open_fixed", "lifecycle_leak",
                    "push_load", "push_ladder", "mixed_load", "feedback_delay", "steady_state")
JUDGE_BY_METRIC: Dict[str, str] = {  # latency on P95, everything else on mean (design section 6.2 note A)
    "first_present_ms": "p95", "switch_ms": "p95", "open_ms": "p95",
    "feedback_delay_ms": "p95",
}   # metrics not listed here are judged on "mean"
CONTRACT_METRICS: Dict[str, List[str]] = {  # preregistered exam (design section 6.2 table)
    "startup": ["first_present_ms", "submit_ms"],
    "scene_cycle": ["switch_ms", "fps", "submit_ms"],
    "open_fixed": ["open_ms", "submit_ms"],
    "lifecycle_leak": ["sram_free_kb", "psram_free_kb", "sram_leak_kb", "psram_leak_kb",
                       "sram_peak_kb", "psram_peak_kb"],
    "push_load": ["submit_ms", "updates_per_s", "fps", "flush_rate", "sram_free_kb"],
    "push_ladder": ["fps", "submit_ms", "saturated_updates_per_s"],
    "mixed_load": ["fps", "submit_ms", "event_dispatch_ms", "switch_ms"],
    "feedback_delay": ["feedback_delay_ms", "event_dispatch_ms"],
    "steady_state": ["sram_free_kb", "psram_free_kb", "sram_largest_kb", "psram_largest_kb",
                     "sram_frag_rate_pct", "psram_frag_rate_pct", "oom_events",
                     "stack_hwm_worker0_kb"],
}
# Metadata that must be identical across ALL reports on both sides. git_sha pins
# the same-commit protocol; sdkconfig_hash is deliberately absent because the two
# backends are built from different sdkconfig defaults by construction.
PARITY_METADATA_KEYS = ("board_id", "git_sha", "idf_version", "cpu_freq_mhz",
                        "stat_basis", "present_semantics", "warmup_rounds",
                        "benchmark_validity")
# display and touch are nested objects rather than flat scalars, so the constant
# above does not list them, but they are still parity conditions: display
# collapses to its width/height geometry, touch must be identical as a whole.
NESTED_PARITY_KEYS = ("display", "touch")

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
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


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


def cross_reports(lvgl_reports: List[Dict], gsp_reports: List[Dict]) -> Dict[str, Any]:
    """Compare LVGL and GSP capture reports on the preregistered bake-off exam.

    Returns ``{"parity": {"ok": bool, "violations": [...]},
    "scenarios": {s: {m: {"lvgl": {...}, "gsp": {...}, "delta_pct": d,
                          "judge": ..., "n_ok": bool}}}}``.
    Every failure (invalid report, parity mismatch, missing scenario/metric,
    insufficient n) lands in ``parity.violations``; ``parity.ok`` is false when
    that list is non-empty. ``delta_pct`` is ``(gsp - lvgl) / abs(lvgl) * 100``
    with the sign preserved; a zero LVGL mean yields 0.0 only when GSP is also
    zero, otherwise None (same convention as compare.improvement_pct).
    """
    violations: List[str] = []
    if not lvgl_reports:
        violations.append("lvgl side has no reports")
    if not gsp_reports:
        violations.append("gsp side has no reports")
    # Rule order follows the design: structural validity first, then parity, then
    # the contract exam. A report that fails validation is still analysed below
    # (defensively), so its parity and coverage problems surface in one pass.
    for side, reports in (("lvgl", lvgl_reports), ("gsp", gsp_reports)):
        for index, report in enumerate(reports):
            for problem in validate_report(report):
                violations.append(f"{side}[{index}]: {problem}")
    # Parity metadata must be identical across ALL reports of both sides. The
    # missing-key sentinel keeps "absent" different from "present but None".
    for key in PARITY_METADATA_KEYS + NESTED_PARITY_KEYS:
        values = [
            _parity_value(report.get("metadata") or {}, key)
            for report in lvgl_reports + gsp_reports
        ]
        if values and any(value != values[0] for value in values[1:]):
            violations.append(f"parity metadata {key} differs across reports")
    scenarios_out: Dict[str, Any] = {}
    if lvgl_reports and gsp_reports:
        lvgl_union = set()
        for report in lvgl_reports:
            lvgl_union.update(_scenario_bodies(report))
        gsp_union = set()
        for report in gsp_reports:
            gsp_union.update(_scenario_bodies(report))
        compared = []
        for scenario in COMMON_SCENARIOS:
            in_lvgl = scenario in lvgl_union
            in_gsp = scenario in gsp_union
            if not in_lvgl and not in_gsp:
                # The exam preregistered this scenario: a shared capture defect
                # (e.g. an aggregate-path regression dropping it on both
                # backends) must shrink nothing silently either.
                violations.append(f"common scenario {scenario} missing from both sides")
                continue
            if in_lvgl != in_gsp:
                # Asymmetric presence is a capture defect: the exam preregistered
                # this scenario, so one side missing it is reported, not skipped.
                missing_side = "gsp" if in_lvgl else "lvgl"
                violations.append(f"common scenario {scenario} missing from the {missing_side} side")
                continue
            compared.append(scenario)
        for scenario in compared:
            entries: Dict[str, Any] = {}
            for metric in CONTRACT_METRICS.get(scenario, []):
                judge = JUDGE_BY_METRIC.get(metric, "mean")
                sides: Dict[str, Any] = {}
                n_ok = True
                for side, reports in (("lvgl", lvgl_reports), ("gsp", gsp_reports)):
                    values: List[float] = []
                    for index, report in enumerate(reports):
                        bodies = _metric_bodies(_scenario_bodies(report).get(scenario) or {})
                        stats = bodies.get(metric)
                        if not isinstance(stats, dict):
                            continue  # this capture does not carry scenario/metric
                        count = stats.get("n")
                        if not _usable_number(count):
                            n_ok = False
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"stats n {count!r} is not a finite sample count"
                            )
                            continue
                        if count < MIN_SAMPLES:
                            n_ok = False
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"n={count} is below the {MIN_SAMPLES}-sample minimum"
                            )
                        judged = stats.get(judge)
                        if not _usable_number(judged):
                            # Not an aggregate block (e.g. a passthrough
                            # {"value": ...} row): this capture cannot be judged.
                            violations.append(
                                f"scenario {scenario} metric {metric} on {side}[{index}]: "
                                f"no usable {judge} stat (got {judged!r})"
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
                entries[metric] = {
                    "lvgl": lvgl_side,
                    "gsp": gsp_side,
                    "delta_pct": delta,
                    "judge": judge,
                    "n_ok": n_ok,
                }
            scenarios_out[scenario] = entries
    return {
        "parity": {"ok": not violations, "violations": violations},
        "scenarios": scenarios_out,
    }
