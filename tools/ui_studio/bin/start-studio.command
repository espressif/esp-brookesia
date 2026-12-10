#!/usr/bin/env bash
set -euo pipefail

# macOS Finder double-click entry point for Brookesia UI Studio
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "${SCRIPT_DIR}/start-studio.sh" "$@"
