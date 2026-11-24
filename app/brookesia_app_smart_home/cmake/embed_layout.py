#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Embed package/res/layout.json into a C++ raw-string literal so the firmware
carries a flash-resident default layout. The LittleFS staged copy of the same
file acts as the user override; this generator keeps a single source of truth."""
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: embed_layout.py <layout.json> <out.cpp>", file=sys.stderr)
        return 2
    source = Path(sys.argv[1]).read_text(encoding="utf-8")
    delimiter = "SMARTLAYOUT"
    if f"){delimiter}\"" in source:
        print("layout.json contains the raw-string delimiter", file=sys.stderr)
        return 1
    out = Path(sys.argv[2])
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        "/* Generated from package/res/layout.json. Do not edit. */\n"
        f'extern const char smart_home_default_layout_json[] = R"{delimiter}(\n'
        f"{source}\n"
        f'){delimiter}";\n',
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
