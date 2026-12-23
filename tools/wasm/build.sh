#!/usr/bin/env bash
#
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
#
# SPDX-License-Identifier: Apache-2.0
#
# Build the minimal WASM kernel (native gui_interface + LVGL behind
# Emscripten) and stage the headless dump site used by check_three_way.py.
# The kernel sources and ABI are in this directory; generated artifacts go to
# build/wasm/web so the product tree stays clean.
#
# Provenance: tools/wasm/web/jsonui_wasm.{js,wasm} are prebuilt fallback
# fixtures, not authoritative build output. A fresh emcc build stages its own
# binaries LAST (after the static dump assets) so they can never be overwritten
# by the prebuilt web/ binaries, and records build-provenance.json. --stage-dump
# uses the prebuilt binary and explicitly marks the site INCOMPLETE for that run.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WASM_DIR="${REPO_ROOT}/tools/wasm"
STAGE_DIR="${REPO_ROOT}/build/wasm/web"
DUMP_SAMPLES=(hello free_layout form list widgets mixed image font)
PROVENANCE="${STAGE_DIR}/build-provenance.json"

# Static dump-page assets only. WASM binaries are staged by the dedicated
# functions below so a fresh build cannot be clobbered by web/jsonui_wasm.*.
stage_static_site() {
    mkdir -p "${STAGE_DIR}/samples"
    for rel in dump.html dump.js; do
        cp "${WASM_DIR}/web/${rel}" "${STAGE_DIR}/${rel}"
    done
    for sample in "${DUMP_SAMPLES[@]}"; do
        mkdir -p "${STAGE_DIR}/samples/${sample}"
        cp -R "${REPO_ROOT}/tools/jsonui_codegen/samples/${sample}/." \
            "${STAGE_DIR}/samples/${sample}/"
    done
    echo "staged static dump site at ${STAGE_DIR}"
}

stage_prebuilt_kernel() {
    # Pinned fixture; host three-way evidence from this site is INCOMPLETE
    # until the kernel is rebuilt with emcc in this run.
    for rel in jsonui_wasm.js jsonui_wasm.wasm; do
        cp "${WASM_DIR}/web/${rel}" "${STAGE_DIR}/${rel}"
    done
    cat > "${PROVENANCE}" <<EOF
{
  "schema": "wasm-build-provenance/1",
  "source": "prebuilt",
  "artifacts": ["web/jsonui_wasm.js", "web/jsonui_wasm.wasm"],
  "pinned_from": "tools/wasm (in-repo prebuilt snapshot)",
  "status": "INCOMPLETE",
  "note": "kernel not rebuilt in this run; host evidence from pinned prebuilt binary"
}
EOF
}

stage_fresh_kernel() {
    # Staged AFTER stage_static_site: fresh output always wins over web/*.
    cp "${WASM_DIR}/build/jsonui_wasm.js" "${WASM_DIR}/build/jsonui_wasm.wasm" \
        "${STAGE_DIR}/"
    if [[ -f "${WASM_DIR}/build/jsonui_wasm.worker.js" ]]; then
        cp "${WASM_DIR}/build/jsonui_wasm.worker.js" "${STAGE_DIR}/"
    fi
    local commit
    commit="$(git -C "${REPO_ROOT}" rev-parse --short HEAD 2>/dev/null || echo unknown)"
    cat > "${PROVENANCE}" <<EOF
{
  "schema": "wasm-build-provenance/1",
  "source": "fresh-build",
  "commit": "${commit}",
  "artifacts": ["build/jsonui_wasm.js", "build/jsonui_wasm.wasm"],
  "status": "built",
  "note": "fresh emcc output staged after static assets; overrides web/ prebuilt fixtures"
}
EOF
}

check_dump_site() {
    local ok=0
    local rel
    for rel in dump.html dump.js jsonui_wasm.js jsonui_wasm.wasm build-provenance.json; do
        if [[ ! -f "${STAGE_DIR}/${rel}" ]]; then
            echo "dump site check: missing staged ${rel}" >&2
            ok=1
        fi
    done
    for sample in "${DUMP_SAMPLES[@]}"; do
        if [[ ! -f "${STAGE_DIR}/samples/${sample}/root.json" ]]; then
            echo "dump site check: missing staged samples/${sample}/root.json" >&2
            ok=1
        fi
    done
    if [[ "${ok}" -ne 0 ]]; then
        echo "dump site check FAILED" >&2
        return 1
    fi
    echo "dump site check passed (${STAGE_DIR})"
}

case "${1:-}" in
    --clean)
        rm -rf "${WASM_DIR}/build" "${REPO_ROOT}/build/wasm"
        echo "cleaned wasm build and staged site"
        exit 0
        ;;
    --check-dump|--check-static)
        check_dump_site
        exit $?
        ;;
    --stage-dump)
        stage_static_site
        stage_prebuilt_kernel
        check_dump_site
        exit $?
        ;;
esac

source "${HOME}/emsdk/emsdk_env.sh" > /dev/null 2>&1 || true
command -v emcc > /dev/null || { echo "emcc not found; use --stage-dump with the prebuilt kernel" >&2; exit 1; }

LVGL_DIR="${BROOKESIA_WASM_LVGL_DIR:-${WASM_DIR}/../../../esp-brookesia-toolkit/simulator/components/lvgl}"
BOOST_INCLUDE="${BROOKESIA_WASM_BOOST_INCLUDE:-/opt/boost-1.87/include}"
emcmake cmake -S "${WASM_DIR}" -B "${WASM_DIR}/build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBROOKESIA_WASM_RUNTIME=ON \
    -DBROOKESIA_WASM_LVGL_DIR="${LVGL_DIR}" \
    -DBROOKESIA_WASM_BOOST_INCLUDE="${BOOST_INCLUDE}"
cmake --build "${WASM_DIR}/build" -j"$(nproc)"
# Order matters: static site first, fresh kernel binaries last.
stage_static_site
stage_fresh_kernel
check_dump_site
