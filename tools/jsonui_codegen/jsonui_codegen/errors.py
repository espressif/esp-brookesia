"""Fail-fast errors for the JSON UI AOT code generator."""

from __future__ import annotations

from typing import NoReturn


class CodegenError(Exception):
    """A compilation-time error with a stable code and a JSON path."""

    def __init__(self, code: str, message: str, path: str = "") -> None:
        self.code = code
        self.message = message
        self.path = path
        location = f" at {path}" if path else ""
        super().__init__(f"{code}: {message}{location}")


def fail(code: str, message: str, path: str = "") -> NoReturn:
    raise CodegenError(code, message, path)
