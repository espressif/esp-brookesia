# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0

'''
Steps to run these test cases:

## Build

1. Setup ESP-IDF environment:
   ```bash
   . ${IDF_PATH}/export.sh
   export IDF_CI_BUILD=y
   ```

2. Build the GSP carrier:

   ```bash
   cd examples/system/perf_eval
   PERF_EVAL_BACKEND=gsp ./build_perf_eval.sh
   ```

   The wrapper drives gen-bmgr-config itself, rebuilds the gspc bundle from
   scratch (expected on a fresh GSP build) and names the output directory
   6.2/build_esp32p4_gsp, which is what the `config` fixture below resolves.
   The board defaults to espressif/esp32_p4x_function_ev: the *default* GSP
   fragment (sdkconfig.ci.backend_gsp) is P4X-only and carries the ci-board
   marker; the S31 Korvo1 build uses sdkconfig.ci.backend_gsp_s31 (test at
   the bottom of this file), so there is no esp32_p4_function_ev twin like
   the LVGL file has.

## Test

1. Install pytest dependencies:
   ```bash
   ${IDF_PATH}/install.sh --enable-ci
   ${IDF_PATH}/install.sh --enable-test-specific
   ```

2. Run pytest:
   ```bash
   pytest examples/system/perf_eval/pytest_perf_eval_gsp.py --target esp32p4 --env esp32p4x_function_ev_board
   ```

## What is asserted

Structural presence only. Serial capture on this console loses 3-11 interior
lines per full run (both backends, rehearsal captures), so nothing here pins a
per-scenario sample count; app_session_cycle emits 36 cycles on purpose and the
counts are judged by the host aggregate, not by this file. The numbers are
produced by brookesia-gui-perf from a capture of the whole run:

```bash
PYTHONPATH=tools/brookesia_gui_perf/src python3 -m brookesia_gui_perf.cli \
    doc-load <capture.log> -o profile.json
```

The structure asserted, in firmware order:

1. `perf_eval(gsp): board=...` - the carrier names its backend on the first
   PerfEval line, so this file can never pass against an LVGL image, and the
   board id is pinned to the only board the GSP carrier ships for.
2. the `[BENCH] {"record":"metadata"}` record carries
   `"runtime_type":"GSP_BUNDLE"`.
3. `SystemCore started; GSP shell is the framework-mandated session` - the
   framework shell is live before anything is measured.
4. each of the 10 scenario names has a `PerfEval: scenario <name> begin` and a
   `PerfEval: scenario <name> end` marker, consumed strictly in the firmware's
   contract order (perf_eval_gsp.cpp).
5. the `[BENCH] {"record":"completed"}` record, written after every driver
   returned and the bench app was uninstalled.

Every expect also carries the panic guard: the bytes consumed between two
markers must not contain a firmware panic signature. The monitor's own
argument line contains `--decode-panic backtrace`; that string is host-side
output, not firmware output, and a bare `panic` substring match would flag it,
so the guard uses `(?<!decode-)panic` plus explicit signatures, none of which
appear in that line.
'''

import re

import pytest
from pytest_embedded import Dut

# The full GSP bench is ~25 min of firmware runtime (all 10 scenarios incl. the
# 300 s steady-state loop and the 36 app session cycles); the pytest timeout
# must cover it, while early boot probes only need a short bound so a dead
# device fails fast instead of burning the whole budget.
EXPECT_TIMEOUT_S = 5 * 60
# Longest single scenario window: push_ladder ran ~7.5 min on the rehearsal
# capture and steady_state is a 300 s contract constant. 10 min bounds each
# scenario end without letting a dead scenario eat the whole test budget.
SCENARIO_TIMEOUT_S = 10 * 60
BENCH_TIMEOUT_S = 45 * 60

GSP_RUNTIME_TYPE = 'GSP_BUNDLE'
COMPLETION_MARKER = r'\[BENCH\] \{"record":"completed"\}'

# The GSP drivers in perf_eval_gsp.cpp's contract order (design section 6.2);
# the sequence of expects below pins that order, not just set membership.
GSP_SCENARIOS = [
    'startup',
    'scene_cycle',
    'open_fixed',
    'lifecycle_leak',
    'push_load',
    'push_ladder',
    'mixed_load',
    'feedback_delay',
    'steady_state',
    'app_session_cycle',
]

# Firmware panic signatures. The monitor's own argument line contains
# "--decode-panic backtrace"; that string is host-side output, so a bare
# "panic" substring match would flag it. The lookbehind keeps that line out,
# and the explicit signatures below never appear in it either.
# The backtrace pattern requires the IDF addr:addr form
# ("Backtrace: 0x400d1234:0x3ffb1e80"). A bare "Backtrace: 0x" also matches
# truncated or documentary text that is not a panic dump; Guru Meditation,
# abort, assert and reboot lines still catch a panic whose backtrace is corrupt.
PANIC_PATTERNS = [
    r'(?<!decode-)panic',  # "Guru Meditation Error: Core 0 panic'ed" / "panicked at"
    r'abort\(\) was called',
    r'assert failed:',
    r'Backtrace:\s*0x[0-9a-fA-F]+:0x',
    r'Rebooting\.\.\.',
]


def run_test(dut: Dut, board_alias: str) -> None:
    # The carrier names its backend on the first PerfEval line. A non-GSP image
    # fails here instead of later on the runtime_type mismatch below. The board
    # alias follows the image under test: each carrier build pins exactly one
    # board (the ci-board marker in its GSP fragment).
    dut.expect(
        r'perf_eval\(gsp\): board=' + re.escape(board_alias),
        timeout=EXPECT_TIMEOUT_S,
        not_matching=PANIC_PATTERNS,
    )

    # [BENCH] records are direct stdout writes, so they survive a soaked render
    # loop where ESP_LOG would not. The captured group is only satisfiable once
    # the runtime_type value and its closing quote are fully received, so the
    # assertion reads a complete value, not a partial read of a still-streaming
    # line.
    metadata = dut.expect(
        r'\[BENCH\] \{"record":"metadata".*"runtime_type":"([^"]*)"',
        timeout=EXPECT_TIMEOUT_S,
        not_matching=PANIC_PATTERNS,
    )
    runtime_type = metadata.group(1).decode()
    assert runtime_type == GSP_RUNTIME_TYPE, (
        'metadata record is not from the GSP carrier: '
        f'runtime_type={runtime_type}, expected {GSP_RUNTIME_TYPE}'
    )

    # The framework-mandated shell session must be live before any driver runs.
    dut.expect(
        r'PerfEval: SystemCore started; GSP shell is the framework-mandated session',
        timeout=EXPECT_TIMEOUT_S,
        not_matching=PANIC_PATTERNS,
    )

    # One begin/end pair per driver, consumed strictly in firmware order: each
    # expect scans forward from the previous match, so an out-of-order or
    # missing scenario fails here rather than in the host aggregate. The end
    # markers carry no sample counts on purpose: interior sample lines are lost
    # to serial capture (3-11 per run) and that is not a firmware failure.
    for scenario in GSP_SCENARIOS:
        dut.expect(
            rf'PerfEval: scenario {scenario} begin',
            timeout=EXPECT_TIMEOUT_S,
            not_matching=PANIC_PATTERNS,
        )
        dut.expect(
            rf'PerfEval: scenario {scenario} end',
            timeout=SCENARIO_TIMEOUT_S,
            not_matching=PANIC_PATTERNS,
        )

    # Doubles as the no-panic guard: this record is written after every driver
    # returned and the bench app was uninstalled, so a device that panicked
    # never reaches it, and the panic guard on each expect above already
    # raised on the panic text itself.
    dut.expect(COMPLETION_MARKER, timeout=BENCH_TIMEOUT_S, not_matching=PANIC_PATTERNS)


@pytest.mark.target('esp32p4')
@pytest.mark.env('esp32p4x_function_ev_board')
@pytest.mark.parametrize(
    'target, config',
    [
        ('esp32p4', 'gsp'),
    ],
)
@pytest.mark.timeout(BENCH_TIMEOUT_S)
def test_esp32_p4x_function_ev_gsp(dut: Dut) -> None:
    run_test(dut, 'esp32_p4x_function_ev')


@pytest.mark.target('esp32s31')
@pytest.mark.env('esp32_s31_korvo1_board')
@pytest.mark.parametrize(
    'target, config',
    [
        ('esp32s31', 'gsp'),
    ],
)
@pytest.mark.timeout(BENCH_TIMEOUT_S)
def test_esp32_s31_korvo1_gsp(dut: Dut) -> None:
    run_test(dut, 'esp32_s31_korvo1')
