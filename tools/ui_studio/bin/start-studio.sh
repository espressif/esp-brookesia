#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLED_NODE="${SCRIPT_DIR}/runtime/node"
ENTRY="${SCRIPT_DIR}/bin/brookesia-ui-studio.mjs"
if [ ! -f "${ENTRY}" ]; then
  ENTRY="${SCRIPT_DIR}/brookesia-ui-studio.mjs"
fi

if [ -x "${BUNDLED_NODE}" ]; then
  exec "${BUNDLED_NODE}" "${ENTRY}" --require-pairing-code "$@"
elif command -v node >/dev/null 2>&1; then
  exec node "${ENTRY}" --require-pairing-code "$@"
else
  echo "[brookesia-ui-studio] Embedded runtime/node not found and system Node.js is unavailable." >&2
  echo "Get a platform bundle with its embedded runtime from your project maintainer, or install Node.js 20+." >&2
  exit 1
fi
