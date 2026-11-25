"""Shared naming and escaping helpers for the AOT emitter."""

from __future__ import annotations

import re
from typing import Any

C_KEYWORDS = {
    "auto", "break", "case", "char", "const", "continue", "default", "do",
    "double", "else", "enum", "extern", "float", "for", "goto", "if", "inline",
    "int", "long", "register", "restrict", "return", "short", "signed",
    "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned",
    "void", "volatile", "while", "bool", "true", "false", "nullptr",
}


def sanitize_identifier(value: str) -> str:
    """Turn an arbitrary id into a valid C identifier."""
    text = re.sub(r"[^0-9A-Za-z_]", "_", value)
    if not text:
        text = "jsonui"
    if text[0].isdigit():
        text = "_" + text
    if text in C_KEYWORDS:
        text += "_"
    return text


def c_string(value: Any) -> str:
    """Render a C string literal (UTF-8 preserved)."""
    if value is None:
        return "NULL"
    text = str(value)
    escaped = (
        text.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return '"' + escaped + '"'


def parse_color(value: str | None) -> int | None:
    if not isinstance(value, str) or len(value) != 7 or not value.startswith("#"):
        return None
    try:
        return int(value[1:], 16)
    except ValueError:
        return None


def enum_index(table: dict[str, int], value: str, what: str, path: str) -> int:
    if value not in table:
        from .errors import fail  # local import avoids a cycle at module load

        fail("E040", f"unsupported {what}: {value!r}", path)
    return table[value]


def enum_pair(table: dict[str, int], value: str, what: str, path: str) -> tuple[int, str]:
    return enum_index(table, value, what, path), value
