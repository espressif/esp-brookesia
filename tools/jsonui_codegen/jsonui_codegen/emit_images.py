"""Emit lv_image_dsc_t data for imageSet PNG assets (stdlib PNG decoder)."""

from __future__ import annotations

import struct
import zlib
from pathlib import Path
from typing import Any

from .common import sanitize_identifier
from .errors import CodegenError

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}


def _is_within_roots(path: Path, allowed_roots: list[Path] | tuple[Path, ...]) -> bool:
    resolved = path.resolve()
    for root in allowed_roots:
        try:
            resolved.relative_to(root.resolve())
            return True
        except ValueError:
            continue
    return False


def _resolve_image(
    src: str,
    doc_path: str | Path | None,
    *,
    allowed_roots: list[Path] | tuple[Path, ...] | None = None,
) -> Path:
    """Resolve an IR image src against CWD, repo root and the document dir.

    When ``allowed_roots`` is set (runtime ZIP import mode), resolution is
    confined strictly to ``allowed_roots`` and escapes fail-fast with ``E304``.
    """
    path = Path(src)
    if allowed_roots is not None:
        roots = [Path(root).resolve() for root in allowed_roots]
        candidates: list[Path] = []
        if path.is_absolute():
            candidates.append(path)
        elif doc_path is not None:
            doc_dir = Path(doc_path).resolve().parent
            candidates.append(doc_dir / path)
        for candidate in candidates:
            resolved = candidate.resolve()
            if not _is_within_roots(resolved, roots):
                raise CodegenError(
                    "E304",
                    f"image asset escapes allowed runtime root: {src!r} ({resolved})",
                )
            if resolved.is_file():
                return resolved
        raise CodegenError(
            "E304",
            f"image asset not found within allowed runtime root: {src!r}",
        )

    candidates = []
    if path.is_absolute():
        candidates.append(path)
    if doc_path is not None:
        doc_dir = Path(doc_path).resolve().parent
        candidates.append(doc_dir / path)
    candidates.append(Path.cwd() / path)
    candidates.append(Path(__file__).resolve().parents[3] / path)
    if doc_path is not None:
        doc_dir = Path(doc_path).resolve().parent
        candidates.append(doc_dir / path.name)
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise ValueError(f"Image source not found: {src}")


def validate_image_confinement(
    ir: dict[str, Any],
    doc_path: str | Path | None,
    allowed_roots: list[Path] | tuple[Path, ...],
) -> None:
    """Ensure every parsed IR image resolves inside ``allowed_roots``."""
    for image in ir.get("images", []):
        if not isinstance(image, dict):
            continue
        image_id = image.get("id")
        source = image.get("src")
        if not image_id or not source:
            continue
        _resolve_image(str(source), doc_path, allowed_roots=allowed_roots)


def decode_png_bytes(data: bytes, path: str = "<bytes>") -> tuple[int, int, bytes]:
    """Decode a non-interlaced 8-bit PNG into RGBA bytes (one byte per channel)."""
    if data[:8] != PNG_SIGNATURE:
        raise ValueError(f"Not a PNG file: {path}")

    position = 8
    idat = bytearray()
    width = height = 0
    bit_depth = color_type = 0
    interlace = 0
    palette: bytes | None = None
    transparency: bytes | None = None
    while position + 8 <= len(data):
        length = int.from_bytes(data[position:position + 4], "big")
        tag = data[position + 4:position + 8]
        chunk = data[position + 8:position + 8 + length]
        position += 12 + length
        if tag == b"IHDR":
            width, height, bit_depth, color_type, _comp, _filter, interlace = struct.unpack(
                ">IIBBBBB", chunk
            )
        elif tag == b"PLTE":
            palette = chunk
        elif tag == b"tRNS":
            transparency = chunk
        elif tag == b"IDAT":
            idat.extend(chunk)
        elif tag == b"IEND":
            break

    if interlace != 0:
        raise ValueError(f"Interlaced PNG is not supported: {path}")
    if bit_depth != 8:
        raise ValueError(f"Only 8-bit PNG is supported: {path}")
    channels = _PNG_CHANNELS.get(color_type)
    if channels is None:
        raise ValueError(f"Unsupported PNG color type {color_type}: {path}")
    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid PNG dimensions: {path}")

    stride = width * channels
    raw = zlib.decompress(bytes(idat))
    if len(raw) < height * (stride + 1):
        raise ValueError(f"Truncated PNG data: {path}")

    previous = bytearray(stride)
    offset = 0
    rgba = bytearray()
    for _ in range(height):
        filter_type = raw[offset]
        offset += 1
        scan = bytearray(raw[offset:offset + stride])
        offset += stride
        for index in range(stride):
            left = scan[index - channels] if index >= channels else 0
            up = previous[index]
            up_left = previous[index - channels] if index >= channels else 0
            if filter_type == 1:
                scan[index] = (scan[index] + left) & 0xFF
            elif filter_type == 2:
                scan[index] = (scan[index] + up) & 0xFF
            elif filter_type == 3:
                scan[index] = (scan[index] + ((left + up) // 2)) & 0xFF
            elif filter_type == 4:
                predictor = left + up - up_left
                pa = abs(predictor - left)
                pb = abs(predictor - up)
                pc = abs(predictor - up_left)
                paeth = left if pa <= pb and pa <= pc else (up if pb <= pc else up_left)
                scan[index] = (scan[index] + paeth) & 0xFF
            elif filter_type != 0:
                raise ValueError(f"Unsupported PNG filter {filter_type}: {path}")

        if color_type == 2:
            for x in range(width):
                r, g, b = scan[3 * x:3 * x + 3]
                rgba += bytes((r, g, b, 255))
        elif color_type == 6:
            rgba += scan
        elif color_type == 0:
            for value in scan:
                rgba += bytes((value, value, value, 255))
        elif color_type == 4:
            for x in range(width):
                value, alpha = scan[2 * x:2 * x + 2]
                rgba += bytes((value, value, value, alpha))
        else:
            if palette is None:
                raise ValueError(f"Palette PNG without PLTE: {path}")
            for index in scan:
                base = 3 * index
                r, g, b = palette[base:base + 3]
                alpha = transparency[index] if transparency and index < len(transparency) else 255
                rgba += bytes((r, g, b, alpha))
        previous = scan

    return width, height, bytes(rgba)


def decode_png(path: str | Path) -> tuple[int, int, bytes]:
    """Decode a PNG file with the same rules as ``decode_png_bytes``."""
    file = Path(path)
    return decode_png_bytes(file.read_bytes(), str(file))


def _c_array(name: str, data: bytes) -> str:
    lines = [f"static const uint8_t {name}[] = {{"]
    for offset in range(0, len(data), 12):
        lines.append("    " + ", ".join(f"0x{value:02x}" for value in data[offset:offset + 12]) + ",")
    lines.append("};")
    return "\n".join(lines)


def render_images(
    doc_name: str,
    ir: dict[str, Any],
    doc_path: str | Path | None = None,
    *,
    allowed_roots: list[Path] | tuple[Path, ...] | None = None,
) -> str:
    """Render one ``jsonui_image_<id>`` descriptor per imageSet PNG."""
    del doc_name  # the symbol is derived from the image id, not the document
    lines = [
        "/* Generated by jsonui_codegen from imageSet PNG assets. */",
        '#include "lvgl.h"',
        "",
    ]
    for image in ir.get("images", []):
        image_id = image.get("id")
        source = image.get("src")
        if not image_id or not source:
            continue
        path = _resolve_image(str(source), doc_path, allowed_roots=allowed_roots)
        if path.suffix.lower() != ".png":
            raise ValueError(
                f"Only PNG image assets are supported in v1: {path} "
                "(convert JPEG to PNG before adding it to imageSet)"
            )
        width, height, rgba = decode_png(path)
        symbol = "jsonui_image_" + sanitize_identifier(str(image_id))
        has_alpha = any(rgba[index] != 0xFF for index in range(3, len(rgba), 4))
        if has_alpha:
            color_format = "LV_COLOR_FORMAT_ARGB8888"
            stride = width * 4
            data = bytes(
                channel
                for index in range(0, len(rgba), 4)
                for channel in (rgba[index + 2], rgba[index + 1], rgba[index], rgba[index + 3])
            )
        else:
            color_format = "LV_COLOR_FORMAT_RGB565"
            stride = width * 2
            packed = bytearray()
            for index in range(0, len(rgba), 4):
                r, g, b = rgba[index:index + 3]
                value = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
                packed += bytes((value & 0xFF, value >> 8))
            data = bytes(packed)

        lines.append(_c_array(symbol + "_map", data))
        lines.append("")
        lines.append(
            f"const lv_image_dsc_t {symbol} = {{\n"
            "    .header = {\n"
            "        .magic = LV_IMAGE_HEADER_MAGIC,\n"
            f"        .cf = {color_format},\n"
            "        .flags = 0,\n"
            f"        .w = {width},\n"
            f"        .h = {height},\n"
            f"        .stride = {stride},\n"
            "        .reserved_2 = 0,\n"
            "    },\n"
            f"    .data_size = sizeof({symbol}_map),\n"
            f"    .data = {symbol}_map,\n"
            "};"
        )
        lines.append("")
    return "\n".join(lines)
