#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
#
# One-command SquareLine Studio -> esp-brookesia flow:
#   design/save squareline_project/squareline_launcher.spj in SquareLine Studio,
#   then run ./squareline.sh (or ./squareline.sh <project.spj|exported-ui-dir>).
# The shared importer exports the project through SquareLine Studio's batchmode
# CLI, converts it into local squareline_ui/ C/H sources, generates the
# standalone Launcher host project, builds and flashes it.
# Overrides: BOARD=..., PORT=..., NO_FLASH=1.
set -euo pipefail

cd "$(dirname "$0")"
REPO_ROOT="$(cd ../../.. && pwd)"
export PYTHONPATH="$REPO_ROOT/tools/gui_import/src${PYTHONPATH:+:$PYTHONPATH}"

PROJECT="${1:-squareline_project/squareline_launcher.spj}"
if [ ! -e "$PROJECT" ]; then
    echo "error: SquareLine source/export not found: $PROJECT" >&2
    echo "Use squareline_project/squareline_launcher.spj or pass a .spj/exported ui/ path." >&2
    exit 2
fi

BOARD_ARGS=()
if [ -n "${BOARD:-}" ]; then
    BOARD_ARGS=(--board "$BOARD")
fi

if [ "${NO_FLASH:-0}" = "1" ]; then
    python3 -m brookesia_gui_import --tool squareline --example-dir . \
        "$PROJECT" "${BOARD_ARGS[@]}" --apply-kconfig --build
elif [ -n "${PORT:-}" ]; then
    python3 -m brookesia_gui_import --tool squareline --example-dir . \
        "$PROJECT" "${BOARD_ARGS[@]}" --apply-kconfig --build --flash "$PORT"
else
    python3 -m brookesia_gui_import --tool squareline --example-dir . \
        "$PROJECT" "${BOARD_ARGS[@]}" --apply-kconfig --build --flash
fi
