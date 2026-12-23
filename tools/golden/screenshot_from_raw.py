#!/usr/bin/env python3
"""Convert a golden RGB565 `.raw` frame into a PNG screenshot.

Usage:
    python3 tools/golden/screenshot_from_raw.py \
        --raw build/golden/out/hello_runtime.raw \
        --meta build/golden/out/hello_runtime.meta \
        --out build/screenshots/hello.png
"""

from __future__ import annotations

import argparse
import struct
import zlib
from pathlib import Path


def parse_meta(path: Path) -> tuple[int, int, str]:
    meta: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("=")
        meta[key.strip()] = value.strip()
    width = int(meta["width"])
    height = int(meta["height"])
    return width, height, meta.get("format", "rgb565").lower()


def rgb565_to_rgba(data: bytes, width: int, height: int) -> bytes:
    pixel_count = width * height
    if len(data) < pixel_count * 2:
        raise ValueError(
            f"raw frame too small: {len(data)} bytes, expected {pixel_count * 2}"
        )
    pixels = bytearray(pixel_count * 4)
    for index in range(pixel_count):
        raw = data[index * 2] | (data[index * 2 + 1] << 8)
        pixels[index * 4] = ((raw >> 11) & 0x1F) * 255 // 31
        pixels[index * 4 + 1] = ((raw >> 5) & 0x3F) * 255 // 63
        pixels[index * 4 + 2] = (raw & 0x1F) * 255 // 31
        pixels[index * 4 + 3] = 255
    return bytes(pixels)


def _chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def write_png(path: Path, width: int, height: int, rgba: bytes) -> None:
    stride = width * 4
    raw = b"".join(
        b"\x00" + rgba[row * stride:(row + 1) * stride]
        for row in range(height)
    )
    idat = zlib.compress(raw)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
        + _chunk(b"IDAT", idat)
        + _chunk(b"IEND", b"")
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", required=True)
    parser.add_argument("--meta", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    width, height, fmt = parse_meta(Path(args.meta))
    if fmt != "rgb565":
        raise SystemExit(f"unsupported raw format: {fmt}")
    raw = Path(args.raw).read_bytes()
    rgba = rgb565_to_rgba(raw, width, height)
    write_png(Path(args.out), width, height, rgba)
    print(f"wrote {args.out} ({width}x{height})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
