/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// Pre-registered scenario set for the LVGL/GSP benchmark (the bake-off scenario contract): scenario
// names, contract parameters and metric names that BOTH backend drivers must
// implement with identical values. Pure constants — no logic, no storage.
//
// Two consistency anchors are checked at build time by the drivers' greps and
// once against the host side (see the frame-source task report):
//   - metric names must exist verbatim in
//     tools/brookesia_gui_perf/src/brookesia_gui_perf/metric_catalog.json;
//   - scenario names must match COMMON_SCENARIOS in
//     tools/brookesia_gui_perf/src/brookesia_gui_perf/cross.py, and the
//     per-scenario metric names must match CONTRACT_METRICS there.
#pragma once

#include <cstdint>

namespace brookesia::perf_eval {

// ---------------------------------------------------------------------------
// Scenario names (both backends register the same strings).
// ---------------------------------------------------------------------------
inline constexpr const char *kScenarioStartup = "startup";
inline constexpr const char *kScenarioSceneCycle = "scene_cycle";
inline constexpr const char *kScenarioOpenFixed = "open_fixed";
inline constexpr const char *kScenarioLifecycleLeak = "lifecycle_leak";
inline constexpr const char *kScenarioPushLoad = "push_load";
inline constexpr const char *kScenarioPushLadder = "push_ladder";
inline constexpr const char *kScenarioMixedLoad = "mixed_load";
inline constexpr const char *kScenarioFeedbackDelay = "feedback_delay";
inline constexpr const char *kScenarioSteadyState = "steady_state";
// gsp_only: app-level start/stop cycles including the framework-mandated
// shell relaunch (record-only, never enters the common-suite comparison).
inline constexpr const char *kScenarioAppSessionCycle = "app_session_cycle";

// ---------------------------------------------------------------------------
// Contract parameters, values fixed by the bake-off scenario contract. Sampling
// discipline (v1.8 section 1.2): every metric N >= 30, latency scenarios are
// judged on P95, so their cycle counts must be >= 33; warmup rounds never
// emit samples.
// ---------------------------------------------------------------------------
inline constexpr uint32_t kWarmupRounds = 3;

// startup: 40 full app start/stop cycles, each ending at the first px>0
// flush; N=40 covers the P95 latency judge.
inline constexpr uint32_t kStartupCycles = 40;

// scene_cycle: 60 screen switches with a 1 s settle. The LVGL walk carries 11
// settings screens per lap, so kSceneCycleLaps laps cover the 60 switches;
// the GSP corpus walks only 9 scenes per lap, so its driver runs
// kSceneCycleLaps + 1 laps (perf_scenarios_gsp.cpp) to reach the same 60.
inline constexpr uint32_t kSceneCycleSwitches = 60;
inline constexpr uint32_t kSceneCycleLaps = 6;
inline constexpr uint32_t kSceneCycleSettleMs = 1000;

// open_fixed: 40 samples per repeat, 4 repeats (40 samples >= 30 floor for
// the P95 open_ms judge).
inline constexpr uint32_t kOpenFixedSamples = 40;
inline constexpr uint32_t kOpenFixedRepeats = 4;

// lifecycle_leak: 100 open/close cycles with heap sampling.
inline constexpr uint32_t kLeakCycles = 100;

// push_load: 100 Hz batched updates (3 components per tick) for 210 s.
inline constexpr uint32_t kPushSeconds = 210;
inline constexpr uint32_t kPushRateHz = 100;
inline constexpr uint32_t kPushBatch = 3;

// push_ladder: stepped update rate, 4 rounds per step, 10 s per round. A rung
// only counts as held when all 4 of its rounds held fps >= 40 (fps < 40
// withdraws the step, matching the legacy ladder rule), and the
// saturated_updates_per_s metric is confirmed at the highest held rate. When
// NO rung held in either mode the ladder is fully retracted: the confirm pass
// still runs (batch mode, entry rate) so the captured log keeps a measured
// fallback throughput as a diagnostic, but that value is NOT a saturated
// throughput — every confirm sample then carries saturated_valid=0.0 (1.0 when
// some rung held), and the host cross comparison must not compare the
// saturated_updates_per_s cell of such a capture. The confirm pass runs in a
// mode that actually PASSED: batch when batch held the winning rung, single
// when only single held it.
inline constexpr uint32_t kLadderRates[] = {100, 250, 500, 1000, 2000};
inline constexpr uint32_t kLadderRatesCount =
    sizeof(kLadderRates) / sizeof(kLadderRates[0]);
inline constexpr uint32_t kLadderRounds = 4;
inline constexpr uint32_t kLadderRoundSeconds = 10;

// mixed_load: 50 Hz push plus a screen switch every 2 s for 210 s, without
// animations (both backends share the no-animation contract).
inline constexpr uint32_t kMixedSeconds = 210;
inline constexpr uint32_t kMixedPushHz = 50;
inline constexpr uint32_t kMixedSwitchEveryS = 2;

// feedback_delay: 40 synthetic taps; each tap's delay runs to the first px>0
// flush completing after the press.
inline constexpr uint32_t kFeedbackTaps = 40;

// steady_state: 300 s at 1 Hz, heap residency + stack high-water marks.
inline constexpr uint32_t kSteadySeconds = 300;

// app_session_cycle (gsp_only): 36 full app start/stop cycles including the
// framework-mandated shell relaunch between them. shell_relaunch_ms is a
// latency-class judge (P95), so >= 33 usable samples are required; the
// device-side warmup cycles emit nothing and the host aggregate drops 3 more
// of the emitted samples, and the rehearsal GSP capture ended at exactly 27
// usable of 30 (shell_relaunch_ms: only 27 samples (needs 30)). 36 cycles =
// 33 required + 3 serial-loss margin: zero loss still yields 33, three lost
// lines still yield 30.
inline constexpr uint32_t kAppSessionCycles = 36;

// ---------------------------------------------------------------------------
// Metric-name constants. Values must match metric_catalog.json and
// cross.py CONTRACT_METRICS one character at a time.
// ---------------------------------------------------------------------------
inline constexpr const char *kMetricFirstPresentMs = "first_present_ms";
inline constexpr const char *kMetricSwitchMs = "switch_ms";
inline constexpr const char *kMetricOpenMs = "open_ms";
inline constexpr const char *kMetricSubmitMs = "submit_ms";
inline constexpr const char *kMetricFps = "fps";
inline constexpr const char *kMetricFlushRate = "flush_rate";
// push_load record-only diagnostic: the per-second flush SUBMITS behind
// flush_rate, which counts only the submits the panel accepted. Both
// counters close on the LCD call's return, so attempted minus accepted is
// the share that completed inside the window as a failure (or an empty
// region) — a successful submit that straddles the window boundary is not
// a rejection in either window.
inline constexpr const char *kMetricFlushesAttemptedPerS = "flushes_attempted_per_s";
inline constexpr const char *kMetricUpdatesPerS = "updates_per_s";
// push_load record-only diagnostic: the per-second update ATTEMPTS (per tick,
// per component) behind updates_per_s, which counts only the updates the
// backend call actually accepted - attempted minus accepted is the rejected
// share, and only accepted counts as delivered throughput.
inline constexpr const char *kMetricUpdatesAttemptedPerS = "updates_attempted_per_s";
inline constexpr const char *kMetricSaturatedUpdatesPerS = "saturated_updates_per_s";
// push_ladder record-only validity flag (see the push_ladder contract above):
// 1.0 when some rung held, 0.0 when the ladder fully retracted — a retracted
// ladder's saturated_updates_per_s is a withdrawn fallback diagnostic, and the
// cross comparison must not treat it as a comparable cell.
inline constexpr const char *kMetricSaturatedValid = "saturated_valid";
inline constexpr const char *kMetricEventDispatchMs = "event_dispatch_ms";
inline constexpr const char *kMetricFeedbackDelayMs = "feedback_delay_ms";
inline constexpr const char *kMetricSramFreeKb = "sram_free_kb";
inline constexpr const char *kMetricPsramFreeKb = "psram_free_kb";
inline constexpr const char *kMetricSramLeakKb = "sram_leak_kb";
inline constexpr const char *kMetricPsramLeakKb = "psram_leak_kb";
inline constexpr const char *kMetricSramPeakKb = "sram_peak_kb";
inline constexpr const char *kMetricPsramPeakKb = "psram_peak_kb";
inline constexpr const char *kMetricSramLargestKb = "sram_largest_kb";
inline constexpr const char *kMetricPsramLargestKb = "psram_largest_kb";
inline constexpr const char *kMetricSramFragRatePct = "sram_frag_rate_pct";
inline constexpr const char *kMetricPsramFragRatePct = "psram_frag_rate_pct";
inline constexpr const char *kMetricOomEvents = "oom_events";
inline constexpr const char *kMetricStackHwmWorker0Kb = "stack_hwm_worker0_kb";
// gsp_only record-only names.
inline constexpr const char *kMetricSceneAckMs = "scene_ack_ms";
inline constexpr const char *kMetricShellRelaunchMs = "shell_relaunch_ms";
inline constexpr const char *kMetricBundleSessionFootprintKb = "bundle_session_footprint_kb";
inline constexpr const char *kMetricGspSessionStopMs = "gsp_session_stop_ms";
// GSP-side stack high-water marks (record-only extras in steady_state; the
// contract-metric stack_hwm_worker0_kb is emitted by both backends with the
// service-manager worker 0 semantics for parity).
inline constexpr const char *kMetricStackHwmGspRenderKb = "stack_hwm_gsp_render_kb";
inline constexpr const char *kMetricStackHwmGspDecodeKb = "stack_hwm_gsp_decode_kb";
// GSP tap diagnostics (record-only extras in the two tap scenarios;
// the P1 drift analysis's verification plan consumes them for the
// full-vs-partial press-frame question). tap_px_delta / tap_flush_delta are
// plain wrap-counter deltas over the tap window, tap_render_busy_ms is the
// esp_gsp_render_stats busy_us delta over the same window.
inline constexpr const char *kMetricTapPxDelta = "tap_px_delta";
inline constexpr const char *kMetricTapFlushDelta = "tap_flush_delta";
inline constexpr const char *kMetricTapRenderBusyMs = "tap_render_busy_ms";

} // namespace brookesia::perf_eval
