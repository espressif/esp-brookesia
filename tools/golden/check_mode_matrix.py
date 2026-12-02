#!/usr/bin/env python3
"""Static runtime-mode configuration gate.

Verifies that the GUI interface runtime Kconfig choice still expresses the
FULL / STUB / NONE modes and defaults to FULL. The device builds remain the
authoritative symbol check; this gate catches configuration drift before they
run.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
failures = 0


def check(condition: bool, message: str) -> None:
    global failures
    if condition:
        print(f"[PASS] {message}")
    else:
        print(f"[FAIL] {message}")
        failures += 1


def read(path: str) -> str:
    file = ROOT / path
    if not file.is_file():
        return ""
    return file.read_text(encoding="utf-8")


def main() -> int:
    gui_kconfig = read("gui/brookesia_gui_interface/Kconfig")
    check(
        "choice BROOKESIA_GUI_INTERFACE_RUNTIME_MODE" in gui_kconfig,
        "runtime mode is a Kconfig choice",
    )
    for mode in ("FULL", "STUB", "NONE"):
        check(
            f"config BROOKESIA_GUI_INTERFACE_RUNTIME_{mode}" in gui_kconfig,
            f"runtime mode {mode} exists",
        )
    check(
        "default BROOKESIA_GUI_INTERFACE_RUNTIME_FULL" in gui_kconfig,
        "A-only/mixed default keeps the JSON runtime",
    )

    check(
        (ROOT / "tools/golden/check_no_runtime_symbols.py").is_file(),
        "B-only firmware symbol gate exists",
    )

    print("ALL PASS" if failures == 0 else f"{failures} FAILURES")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
