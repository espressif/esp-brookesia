#!/usr/bin/env python3
"""Compare screenshot artifacts against baselines with a pixel threshold."""

from __future__ import annotations

import argparse
import json
import struct
import zlib
from pathlib import Path


def load_png(path: Path) -> tuple[tuple[int, int], bytes]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"not a PNG: {path}")
    offset = 8
    width = height = 0
    bit_depth = color_type = 0
    chunks: list[tuple[bytes, bytes]] = []
    while offset < len(data):
        if offset + 12 > len(data):
            raise ValueError(f"truncated PNG chunk header in {path}")
        length = struct.unpack(">I", data[offset:offset + 4])[0]
        if offset + 12 + length > len(data):
            raise ValueError(f"truncated PNG chunk payload in {path}")
        kind = data[offset + 4:offset + 8]
        payload = data[offset + 8:offset + 8 + length]
        chunks.append((kind, payload))
        if kind == b"IHDR":
            if len(payload) < 10:
                raise ValueError(f"invalid IHDR chunk in {path}")
            width, height, bit_depth, color_type = struct.unpack(">IIBB", payload[:10])
        elif kind == b"IEND":
            break
        offset += 12 + length
    if width <= 0 or height <= 0:
        raise ValueError(f"invalid PNG dimensions {width}x{height} in {path}")
    if bit_depth != 8 or color_type != 6:
        raise ValueError(f"unsupported PNG type: depth={bit_depth} color={color_type}")
    compressed = b"".join(payload for kind, payload in chunks if kind == b"IDAT")
    raw = zlib.decompress(compressed)
    stride = width * 4
    expected_raw = height * (1 + stride)
    if len(raw) < expected_raw:
        raise ValueError(
            f"truncated PNG scanlines in {path}: got {len(raw)} bytes, expected {expected_raw}"
        )
    pixels = bytearray()
    previous = bytearray(stride)
    cursor = 0
    filters = {0, 1, 2, 3, 4}
    for _ in range(height):
        filter_type = raw[cursor]
        cursor += 1
        if filter_type not in filters:
            raise ValueError(f"unsupported PNG filter {filter_type}")
        line = bytearray(raw[cursor:cursor + stride])
        cursor += stride
        if filter_type == 1:
            for i in range(4, stride):
                line[i] = (line[i] + line[i - 4]) & 0xFF
        elif filter_type == 2:
            for i in range(stride):
                line[i] = (line[i] + previous[i]) & 0xFF
        elif filter_type == 3:
            for i in range(stride):
                left = line[i - 4] if i >= 4 else 0
                line[i] = (line[i] + ((left + previous[i]) >> 1)) & 0xFF
        elif filter_type == 4:
            for i in range(stride):
                left = line[i - 4] if i >= 4 else 0
                up = previous[i]
                upper_left = previous[i - 4] if i >= 4 else 0
                pa = abs(up - upper_left)
                pb = abs(left - upper_left)
                pc = abs(left + up - 2 * upper_left)
                predictor = left if pa <= pb and pa <= pc else (up if pb <= pc else upper_left)
                line[i] = (line[i] + predictor) & 0xFF
        pixels.extend(line)
        previous = line
    return (width, height), bytes(pixels)


def difference(left: tuple[int, int], left_pixels: bytes, right: tuple[int, int], right_pixels: bytes) -> tuple[int, int]:
    if left != right:
        return max(left[0] * left[1], right[0] * right[1]), max(left[0] * left[1], right[0] * right[1])
    total = left[0] * left[1]
    differences = 0
    for index in range(0, len(left_pixels), 4):
        alpha_left = left_pixels[index + 3]
        alpha_right = right_pixels[index + 3]
        if alpha_left != alpha_right or (alpha_left or alpha_right):
            if left_pixels[index:index + 4] != right_pixels[index:index + 4]:
                differences += 1
    return differences, total


def write_diff_png(
    path: Path,
    left: tuple[tuple[int, int], bytes],
    right: tuple[tuple[int, int], bytes],
) -> None:
    """Write a visual diff: changed pixels are red, unchanged pixels are dimmed."""
    from screenshot_from_raw import write_png

    (left_size, left_pixels) = left
    (right_size, right_pixels) = right
    width = max(left_size[0], right_size[0])
    height = max(left_size[1], right_size[1])
    output = bytearray(width * height * 4)
    for y in range(height):
        for x in range(width):
            target = (y * width + x) * 4
            left_index = (y * left_size[0] + x) * 4 if x < left_size[0] and y < left_size[1] else -1
            right_index = (y * right_size[0] + x) * 4 if x < right_size[0] and y < right_size[1] else -1
            left_pixel = left_pixels[left_index:left_index + 4] if left_index >= 0 else b"\x00\x00\x00\x00"
            right_pixel = right_pixels[right_index:right_index + 4] if right_index >= 0 else b"\x00\x00\x00\x00"
            if left_pixel != right_pixel:
                output[target:target + 4] = b"\xff\x20\x20\xff"
            else:
                gray = (left_pixel[0] + left_pixel[1] + left_pixel[2]) // 3
                output[target:target + 4] = bytes((gray, gray, gray, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    write_png(path, width, height, bytes(output))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected", required=True)
    parser.add_argument("--actual", required=True)
    parser.add_argument("--diff", help="optional output PNG visualizing changed pixels")
    parser.add_argument("--threshold", type=float, default=0.001)
    parser.add_argument("--report", help="optional JSON report path")
    args = parser.parse_args()

    expected = Path(args.expected)
    actual = Path(args.actual)
    (expected_size, expected_pixels) = load_png(expected)
    (actual_size, actual_pixels) = load_png(actual)
    if args.diff:
        write_diff_png(Path(args.diff), (expected_size, expected_pixels), (actual_size, actual_pixels))
    changed, total = difference(expected_size, expected_pixels, actual_size, actual_pixels)
    ratio = changed / total if total else 0.0
    ok = ratio <= args.threshold
    report = {
        "expected": str(expected),
        "actual": str(actual),
        "changed": changed,
        "total": total,
        "ratio": ratio,
        "threshold": args.threshold,
        "status": "PASS" if ok else "FAIL",
    }
    if args.report:
        Path(args.report).write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(report, sort_keys=True))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
