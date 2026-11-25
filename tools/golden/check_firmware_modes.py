#!/usr/bin/env python3
"""Firmware-level runtime-mode check via nm.

The JSON UI runtime is identified by gui::Runtime symbols. The STUB mode is
identified by the json_gui_unavailable symbols. The AOT app is identified by
jsonui_app_facade_init; the B2 manager by jsonui_aot::ScreenManager. The super
product shell carries the FULL runtime and no AOT facade or B2 manager: the
built-in Settings/App Store/Files apps are native IApps.

boost::json::parse can still appear through the gui_lvgl theme path; it is not
the JSON UI runtime and is reported for visibility only.
"""

from __future__ import annotations

import subprocess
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


def nm_symbols(elf: Path) -> str:
    result = subprocess.run(
        ["nm", "-C", str(elf)],
        capture_output=True,
        text=True,
        check=False,
    )
    return result.stdout


def count(symbols: str, pattern: str) -> int:
    return sum(1 for line in symbols.splitlines() if pattern in line)


def verify(name: str, relative: str, runtime: str, aot: bool, b2: bool, optional: bool = False) -> None:
    elf = ROOT / relative
    if not elf.is_file():
        if optional:
            print(f"[SKIP] {name}: {relative} not built")
        else:
            check(False, f"{name}: missing {relative}")
        return
    symbols = nm_symbols(elf)
    gui_runtime = count(symbols, "esp_brookesia::gui::Runtime")
    runtime_impl = count(symbols, "gui::Runtime::Impl")
    facade = count(symbols, "_app_facade_init")
    manager = count(symbols, "jsonui_aot::ScreenManager")
    boost_parse = count(symbols, "boost::json::parse")

    if runtime == "full":
        check(gui_runtime > 0 and runtime_impl > 0, f"{name}: full JSON UI runtime linked")
    elif runtime == "stub":
        check(gui_runtime > 0 and runtime_impl == 0, f"{name}: JSON UI runtime stub linked")
    elif runtime == "none":
        check(gui_runtime == 0 and runtime_impl == 0, f"{name}: no JSON UI runtime")
    else:
        check(False, f"{name}: invalid runtime expectation {runtime!r}")

    check(facade > 0 if aot else facade == 0, f"{name}: AOT app {'present' if aot else 'absent'}")
    check(manager > 0 if b2 else manager == 0, f"{name}: B2 manager {'present' if b2 else 'absent'}")
    print(f"       gui::Runtime={gui_runtime} Impl={runtime_impl} facade={facade} b2={manager} boost::json::parse={boost_parse}")


def main() -> int:
    verify(
        "super",
        "examples/system/super/build/example_system_super.elf",
        "full", aot=False, b2=False,
    )
    print("ALL PASS" if failures == 0 else f"{failures} FAILURES")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
