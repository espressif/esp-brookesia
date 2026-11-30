#!/usr/bin/env python3
"""Scale the settings GSP scenes from 1024x600 (P4) to 800x480 (S31 Korvo1).

The perf_eval GSP corpus (app/brookesia_app_settings/gsp/settings_*_1024.json)
is absolute-positioned, so the 800x480 board needs rescaled copies. X scales
by 800/1024, Y by 480/600; font sizes follow Y and clamp at 12; the root
page-sized objects snap to the exact target resolution.

Writes settings_<name>_800.json next to the sources. Deterministic: same
input bytes produce the same output bytes.
"""
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0

import json
import sys
from pathlib import Path

SRC_W, SRC_H = 1024, 600
DST_W, DST_H = 800, 480
SX = DST_W / SRC_W
SY = DST_H / SRC_H
MIN_FONT = 12


def scale_pos(value, factor):
    return round(value * factor)


def scale_size(value, factor):
    return max(round(value * factor), 1)


def scale_font(size):
    scaled = max(round(size * SY), MIN_FONT)
    return min(scaled, size) if size >= MIN_FONT else size


def transform(scene):
    scene["w"] = DST_W
    scene["h"] = DST_H
    for obj in scene.get("objects", []):
        obj["x"] = scale_pos(obj.get("x", 0), SX)
        obj["y"] = scale_pos(obj.get("y", 0), SY)
        obj["w"] = scale_size(obj.get("w", 0), SX)
        obj["h"] = scale_size(obj.get("h", 0), SY)
        if "font_size" in obj:
            obj["font_size"] = scale_font(obj["font_size"])
        if "radius" in obj:
            obj["radius"] = max(round(obj["radius"] * SY), 1)
    return scene


def main():
    repo = Path(__file__).resolve().parents[4]
    gsp_dirs = [
        repo / "app" / "brookesia_app_settings" / "gsp",
        repo / "system" / "brookesia_system_core" / "gsp",
    ]
    sources = []
    for gsp_dir in gsp_dirs:
        sources.extend(sorted(gsp_dir.glob("*_1024.json")))
    if not sources:
        print("no source scenes found", file=sys.stderr)
        return 1
    for src in sources:
        dst = src.with_name(src.name.replace("_1024", "_800"))
        scene = json.loads(src.read_text())
        transform(scene)
        dst.write_text(json.dumps(scene, ensure_ascii=False, indent=2) + "\n")
        print(f"{src.name} -> {dst.name} ({len(scene.get('objects', []))} objects)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
