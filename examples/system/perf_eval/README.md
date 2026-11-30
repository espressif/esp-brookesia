# perf_eval — GUI performance and memory benchmark

Measures LVGL/GUI behaviour on a real board and emits `[BENCH]` records plus JSON
reports that the paired gate (`tools/brookesia_gui_perf`) compares against a
baseline.

The carrier builds in two backend variants from the same source tree: the LVGL
desktop (default) and the GSP bundle carrier (`PERF_EVAL_BACKEND=gsp`). Both
emit the same `[BENCH]` protocol and share the preregistered scenario contract
(`main/perf_suite.hpp` ↔ `cross.py CONTRACT_METRICS` ↔ `metric_catalog.json`),
which the `cross` subcommand compares across backends.

## ⚠️ This is a destructive, benchmark-only firmware

The benchmark needs a filesystem it fully owns, so it reformats the dedicated
`perf_eval_data` LittleFS partition on every boot.

That partition occupies the **same flash region** that
`examples/system/super` uses for its own LittleFS image (`littlefs_data`): both
layouts place a 5000K data partition directly after the same 10500K `factory`
partition. Flashing or running this image on a board that previously ran
`examples/system/super` **erases the fonts, applications and user/persistent
files stored there**, and re-flashing the super app does not bring them back
unless you restore them from your own backup.

Consequences:

- Use a **board dedicated to benchmarking**. Do not use a board that holds data
  you care about.
- Back up the super volume before switching images if you need it later, and
  restore it by re-flashing the super image plus your saved files.
- Reformatting requires `CONFIG_PERF_EVAL_ALLOW_DESTRUCTIVE_FORMAT=y`. Every
  board config bundled with this example (`sdkconfig.ci.board.*`,
  `sdkconfig.ci.backend_gsp` and `sdkconfig.ci.backend_gsp_s31`) sets it to
  `y`, and `build_perf_eval.sh` always
  merges that file into `SDKCONFIG_DEFAULTS`, so **any firmware produced by the
  documented build formats the partition on boot**. Building without a board
  config leaves it at `n`; such a firmware refuses to start the benchmark
  instead of erasing anything.
- The `PERF_EVAL_ACK_ERASE=1` check only guards the `flash` path of
  `build_perf_eval.sh`. It does not protect a firmware deployed with `idf.py`
  or `esptool` directly, so never deploy this image to a board you care about.
A layout where super and perf_eval coexist on one 16MB board is not possible
with the current sizes (10.5MB factory + 5MB super + 5MB benchmark, before the
system partitions); that would need a smaller factory or larger flash.

## Build and flash

`espressif/esp32_p4x_function_ev` is the baseline board; the P4 EV board still builds
with `BOARD=espressif/esp32_p4_function_ev`.

### LVGL backend (default)

```bash
# build; no argument means "build"
./build_perf_eval.sh

# flash and monitor: the acknowledgement is mandatory because this erases the data region
PERF_EVAL_ACK_ERASE=1 ./build_perf_eval.sh flash monitor
```

### GSP backend

```bash
PERF_EVAL_BACKEND=gsp ./build_perf_eval.sh

PERF_EVAL_ACK_ERASE=1 PERF_EVAL_PORT=/dev/ttyACM0 PERF_EVAL_BACKEND=gsp ./build_perf_eval.sh flash monitor

# S31 Korvo1 board: TARGET selects the esp32s31 fragment chain (the
# backend_gsp_s31 fragment's ci-board marker resolves the board); the console
# is UART0 through the on-board USB-UART bridge, so capture on /dev/ttyUSB*
TARGET=esp32s31 BOARD=espressif/esp32_s31_korvo1 PERF_EVAL_BACKEND=gsp ./build_perf_eval.sh
```

The GSP variant drives `gen-bmgr-config` itself (bypassing build_apps'
`set-target`, whose sdkconfig would silently outrank the backend fragment),
keeps `sdkconfig.ci.backend_gsp` at the end of the defaults chain, and
isolates the build in `build_<target>_gsp`. On the S31 Korvo1 board it also
passes the `board_amend/s31_gsp_fbs3` amend manifest to `gen-bmgr-config`:
the shared board yaml stays at the LVGL framebuffer budget
(`num_fbs: 2`), while the GSP image's display-present RGB path borrows 3, so
the amend overrides `display_lcd`'s `num_fbs` to 3 for that build only. It
requires `esp-gsp-tools`
(`pip install -U esp-gsp-tools`) for the gspc bundle compiler; the
`espressif/esp-gsp` component pins the exact gspc version and downloads on
first use.

Both backends produce separate build directories
(`<idf-version>/build_<target>_board.<board-alias>` for LVGL and
`<idf-version>/build_<target>_gsp` for GSP) and separate sdkconfig hashes
stamped into `perf_eval_build_info.h` — the LVGL hash
(`sha256:10dd4d04…`) is the regression iron gate and must never change;
the GSP hash is per-build.

The wrapper derives one build directory from `BOARD` and `TARGET`
(`<idf-version>/build_<target>_board.<board-alias>`) and flashes exactly that
directory's `flash_args`, so it cannot deploy an image left behind by another board.
`PERF_EVAL_PORT` and `PERF_EVAL_BAUD` are forwarded to esptool, and
`PERF_EVAL_FLASH_FORCE=1` adds `--force` for rev 0.x silicon.

Capture from the port that carries the console: USB-Serial-JTAG on P4X
(`/dev/ttyACM*`). A capture on the other node only sees the bootloader output. The P4 EV
board has no USB-Serial-JTAG wired to the host and its board defaults still select it,
so switch the console to UART0 in `menuconfig` before capturing on `/dev/ttyUSB*`.

## Device tests

Two structural pytest files drive the carrier on a real board:

```bash
# LVGL backend (asserts Golden Case mounting, object gate, report contents)
pytest pytest_perf_eval.py --target esp32p4 --embedded-services esp,serial --port /dev/ttyACM0

# GSP backend (asserts all 10 scenarios in contract order, GSP_BUNDLE runtime type, panic guard)
pytest pytest_perf_eval_gsp.py --target esp32p4 --embedded-services esp,serial --port /dev/ttyACM0
```

Both require the corresponding firmware to be in the build directory (build
first) and the board to be connected. The GSP file carries a watchdog
subscription on the carrier task: any silent freeze self-diagnoses via the
task watchdog dump after 10 s instead of hanging blind.

## Bake-off workflow

The `cross` subcommand in `tools/brookesia_gui_perf` compares captures from
the two backends against the preregistered contract
(`CONTRACT_METRICS`: 9 scenarios × 35 metric cells). The workflow is:

1. Capture both backends (each full run ≈ 25–65 min on device).
2. Aggregate each capture:
   ```bash
   PYTHONPATH=tools/brookesia_gui_perf/src python3 -m brookesia_gui_perf.cli \
       aggregate <capture.log> -o <report.json>
   ```
3. Cross-compare:
   ```bash
   PYTHONPATH=tools/brookesia_gui_perf/src python3 -m brookesia_gui_perf.cli \
       cross --lvgl <lvgl_r1.json> <lvgl_r2.json> ... \
             --gsp  <gsp_r1.json>  <gsp_r2.json>  ... \
             -o <bakeoff.json>
   ```

`parity.ok` must be `true` (metadata-level gate); cells flagged
`not_comparable` stay in the output with their reasons declared — the report
never drops data silently.

## Baselines

`tools/brookesia_gui_perf` compares a run against
`reports/baseline/<board_id>/Baseline.<board_id>.json`. Only a capture made from a
clean tree is authoritative: `git_sha` has to resolve to a commit, `worktree_dirty`
has to be `false`, and `worktree_diff_sha256` has to be empty. The shipped baseline is
`esp32_p4x_function_ev`; captures whose `git_sha` carries a `-dirty` suffix are
historical and are not part of the comparable set.

## Running

The firmware starts the benchmark automatically and prints
`[BENCH] {"record":"completed"}` on the record channel when every stage
finished (the aggregate CLI rejects a capture log without that end marker).
`pytest_perf_eval.py` (LVGL)
or `pytest_perf_eval_gsp.py` (GSP) drives it on a device and asserts the
structural contract for the selected backend.
