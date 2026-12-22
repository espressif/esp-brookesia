#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
#
# One-command LVGL Pro -> esp-brookesia flow:
#   design/save a project in LVGL Pro Editor (project.xml + globals.xml +
#   screens/), export C (Compile and export code or `lvglpro generate`), then
#   run ./lvglpro.sh (or ./lvglpro.sh <project-dir|exported-dir>).
# The bundled lvglpro_project/ already contains generated C, so it works
# offline without the LVGL Pro CLI. Board/port are auto-detected; overrides:
# BOARD=..., PORT=..., NO_FLASH=1.
set -euo pipefail

cd "$(dirname "$0")"
REPO_ROOT="$(cd ../../.. && pwd)"
export PYTHONPATH="$REPO_ROOT/tools/gui_import/src${PYTHONPATH:+:$PYTHONPATH}"

PROJECT="${1:-lvglpro_project}"
if [ ! -e "$PROJECT" ]; then
    echo "error: project not found: $PROJECT" >&2
    echo "Pass an LVGL Pro project directory (project.xml + generated C) or an" >&2
    echo "exported LVGL C directory." >&2
    exit 2
fi

BOARD_ARGS=()
if [ -n "${BOARD:-}" ]; then
    BOARD_ARGS=(--board "$BOARD")
fi

if [ "${NO_FLASH:-0}" = "1" ]; then
    python3 -m brookesia_gui_import --tool lvglpro "$PROJECT" \
        "${BOARD_ARGS[@]}" --apply-kconfig --build
elif [ -n "${PORT:-}" ]; then
    python3 -m brookesia_gui_import --tool lvglpro "$PROJECT" \
        "${BOARD_ARGS[@]}" --apply-kconfig --build --flash "$PORT"
else
    python3 -m brookesia_gui_import --tool lvglpro "$PROJECT" \
        "${BOARD_ARGS[@]}" --apply-kconfig --build --flash
fi
