#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0
#
# Reproducible build/flash wrapper for the perf_eval app.
#
# The build itself is delegated to .gitlab/tools/build_apps.py. Its pre-build hook is
# what runs gen-bmgr-config, and a tree configured without that hook ends up with a
# board-manager component whose include dirs miss the board device headers
# (dev_display_lcd.h, dev_audio_codec.h), so it cannot link. Keeping a second build
# path here is how the two drifted apart before; this wrapper only picks the
# configuration and guards flashing.
#
# The board is selected through sdkconfig.ci.board.<alias>, which also fixes the build
# directory: build_apps names it <idf-version>/build_<target>_board.<alias>. flash and
# monitor reuse exactly that directory, so they can never pick up a build left behind
# by another board or by a hand-run idf.py.
set -euo pipefail

IDF_PATH="${IDF_PATH:-$HOME/sdk/test/esp-idf}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"

# The P4X board is the baseline board (spec v1.8 section 1.1), and its USB-Serial-JTAG
# console lets the [BENCH] records share the download port. The P4 EV board still
# builds on the LVGL backend with BOARD=espressif/esp32_p4_function_ev; the GSP
# path below accepts the exact P4X board only.
BOARD="${BOARD:-espressif/esp32_p4x_function_ev}"
TARGET="${TARGET:-esp32p4}"

# sdkconfig.ci.board.* is keyed by the board alias without its vendor prefix. The
# explicit =NAME is what makes build_apps put the output in build_<target>_board.<alias>
# instead of a shared build_<target> directory.
BOARD_ALIAS="${BOARD##*/}"
CONFIG_FILE="sdkconfig.ci.board.$BOARD_ALIAS"
CONFIG_SPEC="$CONFIG_FILE=board.$BOARD_ALIAS"

# BOARD and TARGET must agree: the GSP branch passes -DIDF_TARGET explicitly, so a
# mismatched pair would build the fragment against the wrong board's target. The
# alias carries the silicon (esp32_s31_korvo1 -> esp32s31, the P4 boards -> esp32p4).
case "$BOARD_ALIAS" in
    *s31*) BOARD_EXPECTED_TARGET="esp32s31" ;;
    *p4*) BOARD_EXPECTED_TARGET="esp32p4" ;;
    *) echo "perf_eval: unknown board family: BOARD='$BOARD' (expected a P4 or an S31 Korvo board alias)" >&2
       exit 1 ;;
esac
if [ "$BOARD_EXPECTED_TARGET" != "$TARGET" ]; then
    echo "perf_eval: BOARD '$BOARD' implies target '$BOARD_EXPECTED_TARGET' but TARGET is '$TARGET'; re-run with TARGET=$BOARD_EXPECTED_TARGET" >&2
    exit 1
fi

# Backend selection. The default path below stays byte-identical to the LVGL
# legacy build; PERF_EVAL_BACKEND=gsp swaps the config spec so the two backends
# never share sdkconfig state. The GSP file is named sdkconfig.ci.backend_gsp
# rather than sdkconfig.ci.board.* on purpose: that keeps it out of the
# wildcard branch below, and the pre-build hook then resolves the board from
# the file's first-line "# ci-board:" marker instead of the file name.
PERF_EVAL_BACKEND="${PERF_EVAL_BACKEND:-lvgl}"
if [ "$PERF_EVAL_BACKEND" = "gsp" ]; then
    # The GSP path is per exact board, not per family: the family check above
    # only serves the LVGL path, which keeps accepting both P4 aliases. Each
    # GSP fragment pins its board twice (the "# ci-board:" marker the
    # build_apps pre-hook reads and CONFIG_PERF_EVAL_BOARD_ID the metadata
    # stamps), and the build directory is shared per target (build_${TARGET}_gsp),
    # so BOARD=espressif/esp32_p4_function_ev would pass the family check, run
    # gen-bmgr-config for the P4 EV devices, then build the P4X-pinned fragment
    # into the P4X directory: mislabeled metadata at best, clobbered P4X
    # artifacts at worst. Whitelist the exact (alias,target) pairs the fragments
    # pin, and fail before gen-bmgr-config runs or any build directory is
    # touched.
    case "$BOARD_ALIAS:$TARGET" in
        esp32_p4x_function_ev:esp32p4|esp32_s31_korvo1:esp32s31) ;;
        *)
            echo "perf_eval: BOARD '$BOARD' is not supported on the GSP backend (PERF_EVAL_BACKEND=gsp)." >&2
            echo "perf_eval: supported GSP boards: espressif/esp32_p4x_function_ev (TARGET=esp32p4), espressif/esp32_s31_korvo1 (TARGET=esp32s31)." >&2
            echo "perf_eval: the P4 EV board is LVGL-only in this carrier; leave PERF_EVAL_BACKEND unset (default: lvgl) to build it." >&2
            exit 1
            ;;
    esac
    # The GSP fragment follows the validated board: the S31 file carries the
    # S31 target and its own ci-board marker (which the build_apps pre-hook
    # reads), while the P4 file is pinned to the P4X board. The config name
    # stays "gsp" for both, so build_apps' directory naming convention is
    # unchanged.
    case "$TARGET" in
        esp32s31) CONFIG_FILE="sdkconfig.ci.backend_gsp_s31" ;;
        *) CONFIG_FILE="sdkconfig.ci.backend_gsp" ;;
    esac
    CONFIG_SPEC="$CONFIG_FILE=gsp"
fi

# No argument means "build": that is the documented entry point, and reading $1
# directly made the bare invocation die on `unbound variable`.
action="${1:-build}"
if [ "$#" -gt 0 ]; then
    shift
fi

# Flashing this image reformats the flash region that examples/system/super uses for
# its LittleFS volume, so a plain `flash` would silently erase that data.
# The wildcard branch forwards "$action" plus every extra argument to idf.py, so
# checking only $action let `size erase-flash` bypass the gate. Inspect the whole
# command line, while leaving genuinely read-only actions alone.
needs_ack=0
for arg in "$action" "$@"; do
    case "$arg" in
        read-flash|partition-table|size|size-components|size-files|monitor) ;;
        *flash*|*erase*|*partition*) needs_ack=1 ;;
    esac
done
if [ "$needs_ack" = "1" ] && [ "${PERF_EVAL_ACK_ERASE:-0}" != "1" ]; then
    echo "refusing to flash: this image erases the shared LittleFS region." >&2
    echo "on a board dedicated to benchmarking, re-run with PERF_EVAL_ACK_ERASE=1." >&2
    exit 1
fi

# shellcheck disable=SC1091
. "$IDF_PATH/export.sh" >/dev/null 2>&1

# build_apps derives both the IDF version and the build directory name from these two
# inputs, so mirror them instead of guessing at whichever directory looks newest.
IDF_VER="$(awk -F'[ )]+' '
    /^set\(IDF_VERSION_MAJOR/ { major = $2 }
    /^set\(IDF_VERSION_MINOR/ { minor = $2 }
    END { print major "." minor }
' "$IDF_PATH/tools/cmake/version.cmake")"
# The GSP backend gets its own directory (config name "gsp"): sharing one build
# directory with the LVGL config would leave stale LVGL-only sources in the
# ninja graph, and the sdkconfig_hash baseline compares per-backend.
if [ "$PERF_EVAL_BACKEND" = "gsp" ]; then
    BUILD_DIR="$HERE/$IDF_VER/build_${TARGET}_gsp"
else
    BUILD_DIR="$HERE/$IDF_VER/build_${TARGET}_board.${BOARD_ALIAS}"
fi

# An empty capture is otherwise indistinguishable from a quiet boot: if the console is
# on UART0 the USB-Serial-JTAG node only carries the bootloader output.
describe_console() {
    if [ ! -f "$BUILD_DIR/sdkconfig" ]; then
        return 0
    fi
    if grep -q '^CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y' "$BUILD_DIR/sdkconfig"; then
        echo "perf_eval: console is USB-Serial-JTAG; capture on the /dev/ttyACM* node"
    else
        echo "perf_eval: console is UART0; capture on the /dev/ttyUSB* node"
    fi
}

case "$action" in
    build|all)
        if [ ! -f "$HERE/$CONFIG_FILE" ]; then
            echo "perf_eval: no $CONFIG_FILE for board '$BOARD'" >&2
            exit 1
        fi
        echo "perf_eval: building BOARD=$BOARD target=$TARGET ($CONFIG_FILE)"
        cd "$REPO_ROOT"
        if [ "$PERF_EVAL_BACKEND" = "gsp" ]; then
            # build_apps' pre-build hook set-targets into an sdkconfig built from
            # board_manager.defaults + sdkconfig.defaults alone, which resolves the
            # GUI backend choice to its LVGL default; the real build's fragment
            # could then only add new symbols, never flip that choice, because an
            # existing sdkconfig outranks defaults files. Drive the same hook steps
            # here instead and keep the GSP fragment at the end of the defaults
            # chain, so confgen reads it before any sdkconfig exists. The LVGL
            # path below stays byte-identical to the legacy build.
            # python "$IDF_PATH/tools/idf.py" -C "$HERE" gen-bmgr-config -b "$BOARD_ALIAS"
            # The pre-hook's idf_ext rewrites the board alias to the full board
            # directory path; a bare alias makes the generator scan all 28 boards
            # and emit a selection-only Kconfig without the device menus, which
            # then strips the board device includes. Pass the resolved path.
            # The S31 Korvo1 board carries the shared LVGL framebuffer budget
            # (num_fbs: 2 in its board_devices.yaml); the GSP build's
            # display-present RGB path needs 3, so this branch alone appends
            # the -a/--amend manifest that overrides display_lcd's num_fbs to 3
            # (esp_board_manager's amend deep-merges the fragment over the
            # generated board config). The P4X GSP build needs no amend.
            BMGR_AMEND_ARGS=()
            if [ "$BOARD_ALIAS" = "esp32_s31_korvo1" ]; then
                BMGR_AMEND_ARGS=(-a "$HERE/board_amend/s31_gsp_fbs3")
            fi
            # idf_ext.py registers the gen-bmgr-config subcommand only when
            # sys.argv[1] is exactly "gen-bmgr-config"; an "-C <dir>" prefix
            # makes sys.argv[1] "-C", so the extension never loads and Click
            # dies on the unknown "-b" option. Clean runners (no
            # managed_components cache for esp_board_manager) hit this
            # immediately. Run from the example directory instead.
            (cd "$HERE" && python "$IDF_PATH/tools/idf.py" gen-bmgr-config \
                -b "$REPO_ROOT/hal/brookesia_hal_boards/boards/$BOARD" \
                "${BMGR_AMEND_ARGS[@]}")
            rm -f "$HERE/sdkconfig"
            rm -rf "$BUILD_DIR"
            # board_manager.defaults leads the chain: in the build_apps flow the
            # board manager callback prepends it for set-target, and those board
            # device/peripheral selections then persist into the real build's
            # sdkconfig. A direct build has no such carrier, so the generated
            # file is listed here explicitly (the device includes of the board
            # manager component depend on those symbols).
            # The target fragment follows the board: esp32p4 on the P4 Golden
            # Case boards, esp32s31 on the Korvo1 board (each carries the
            # optimization level, the hal chains the carrier does not exercise
            # and the GUI cache settings for its silicon).
            case "$TARGET" in
                esp32s31) TARGET_DEFAULTS="sdkconfig.defaults.esp32s31" ;;
                *) TARGET_DEFAULTS="sdkconfig.defaults.esp32p4" ;;
            esac
            # The bench-validity fragment is not on the regression entry. It
            # sets WARN and assertions-disable, which changes the sdkconfig
            # hash away from the archived P4X baseline. CI does not pass this
            # flag, and build_apps does not merge a file outside
            # sdkconfig.defaults / sdkconfig.ci.*.
            BENCH_VALIDITY_DEFAULTS=""
            if [ "${PERF_EVAL_BENCH_VALIDITY:-0}" = "1" ]; then
                BENCH_VALIDITY_DEFAULTS=";$HERE/sdkconfig.defaults.bench_validity"
            fi
            python "$IDF_PATH/tools/idf.py" -C "$HERE" -B "$BUILD_DIR" \
                -DIDF_TARGET="$TARGET" \
                -DSDKCONFIG_DEFAULTS="$HERE/components/gen_bmgr_codes/board_manager.defaults;$HERE/sdkconfig.defaults;$HERE/$TARGET_DEFAULTS${BENCH_VALIDITY_DEFAULTS};$HERE/$CONFIG_FILE" \
                build "$@"
            # build_apps' copy_sdkconfig step: the flash consistency check and
            # monitor read the build-directory sdkconfig, while confgen wrote
            # the project-directory one (which the build-info hash reads).
            cp "$HERE/sdkconfig" "$BUILD_DIR/sdkconfig"
        else
            python .gitlab/tools/build_apps.py examples/system/perf_eval \
                -t "$TARGET" --config "$CONFIG_SPEC" -vv "$@"
        fi
        echo "perf_eval: build dir: $BUILD_DIR"
        describe_console
        ;;
    flash|app-flash|flash-only)
        # esptool is called directly instead of through `idf.py flash`: idf.py re-runs
        # cmake in the project directory, and this app derives the sdkconfig_hash
        # stamped into the firmware from that directory's sdkconfig. A reconfigure
        # there rewrites the file and silently changes the recorded hash, which then
        # no longer matches the baseline.
        if [ ! -f "$BUILD_DIR/flash_args" ]; then
            echo "perf_eval: $BUILD_DIR has no flash_args; run ./build_perf_eval.sh first." >&2
            exit 1
        fi
        # A directory left half-reconfigured (flash_args from one layout, sdkconfig
        # from another) would flash a partition table that does not match the image.
        args_size="$(sed -n '1s/.*--flash-size \([^ ]*\).*/\1/p' "$BUILD_DIR/flash_args")"
        cfg_size="$(sed -n 's/^CONFIG_ESPTOOLPY_FLASHSIZE="\(.*\)"/\1/p' "$BUILD_DIR/sdkconfig")"
        if [ -n "$args_size" ] && [ -n "$cfg_size" ] && [ "$args_size" != "$cfg_size" ]; then
            echo "perf_eval: $BUILD_DIR is inconsistent: flash_args=$args_size, sdkconfig=$cfg_size." >&2
            echo "perf_eval: re-run ./build_perf_eval.sh before flashing." >&2
            exit 1
        fi
        # --port and --baud are global options: esptool parses them before the
        # subcommand, and after it they are mistaken for image pairs.
        esptool_args=(--chip "$TARGET")
        if [ -n "${PERF_EVAL_PORT:-}" ]; then
            esptool_args+=(-p "$PERF_EVAL_PORT")
        fi
        if [ -n "${PERF_EVAL_BAUD:-}" ]; then
            esptool_args+=(-b "$PERF_EVAL_BAUD")
        fi
        esptool_args+=(write-flash)
        if [ "${PERF_EVAL_FLASH_FORCE:-0}" = "1" ]; then
            esptool_args+=(--force)
        fi
        echo "perf_eval: flashing $BUILD_DIR/flash_args"
        (cd "$BUILD_DIR" && python -m esptool "${esptool_args[@]}" @flash_args)

        # `flash monitor` is the documented invocation; the leftover argument is
        # consumed here because esptool, unlike idf.py, does not start a monitor.
        for extra in "$@"; do
            if [ "$extra" = "monitor" ]; then
                cd "$HERE"
                if [ -n "${PERF_EVAL_PORT:-}" ]; then
                    exec idf.py -B "$BUILD_DIR" -p "$PERF_EVAL_PORT" monitor
                fi
                exec idf.py -B "$BUILD_DIR" monitor
            fi
        done
        ;;
    *)
        if [ ! -d "$BUILD_DIR" ]; then
            echo "perf_eval: $BUILD_DIR does not exist; run ./build_perf_eval.sh first." >&2
            exit 1
        fi
        echo "perf_eval: reusing build dir: $BUILD_DIR"
        cd "$HERE"
        idf.py -B "$BUILD_DIR" "$action" "$@"
        ;;
esac
