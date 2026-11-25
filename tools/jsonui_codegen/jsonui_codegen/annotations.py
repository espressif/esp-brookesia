# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Load AOT extension annotations from embedded source fields or sidecars."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .errors import CodegenError

AOT_EXTENSION_KEY = "aot"


def _load_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise CodegenError("E102", f"failed to read AOT annotations {path}: {error}") from error
    if not isinstance(data, dict):
        raise CodegenError("E102", f"AOT annotations must be an object: {path}")
    return data


def _merge(target: dict[str, Any], source: dict[str, Any]) -> None:
    for key, value in source.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            _merge(target[key], value)
        else:
            target[key] = value


def load_aot_annotations(
    doc: str | None, screen_ids: list[str]
) -> dict[str, dict[str, Any]]:
    """Collect per-screen AOT annotations from the source and its sidecars.

    Priority (later overrides earlier): viewScreen ``aot`` field,
    ``<doc>.aot.json``, ``<screen_id>.aot.json``.
    """
    annotations: dict[str, dict[str, Any]] = {}
    if not doc:
        return annotations
    doc_path = Path(doc)
    if not doc_path.is_file():
        return annotations

    source = _load_json(doc_path)
    for asset in source.get("assets") or []:
        if not isinstance(asset, dict) or asset.get("type") != "viewScreen":
            continue
        screen_id = asset.get("id")
        extension = asset.get(AOT_EXTENSION_KEY)
        if isinstance(screen_id, str) and isinstance(extension, dict):
            _merge(annotations.setdefault(screen_id, {}), extension)

    doc_sidecar = doc_path.with_suffix(".aot.json")
    if doc_sidecar.is_file():
        data = _load_json(doc_sidecar)
        screens = data.get("screens")
        if not isinstance(screens, dict):
            screens = {
                str(key): value
                for key, value in data.items()
                if isinstance(value, dict) and key not in ("preload", "i18n", "aot")
            }
        for screen_id, extension in screens.items():
            if isinstance(extension, dict):
                _merge(annotations.setdefault(str(screen_id), {}), extension)

    for screen_id in screen_ids:
        sidecar = doc_path.parent / f"{screen_id}.aot.json"
        if sidecar.is_file():
            _merge(annotations.setdefault(screen_id, {}), _load_json(sidecar))

    return annotations


def load_document_preload(doc: str | None) -> dict[str, Any]:
    """Collect the document-level preload tiers from the source and sidecar."""
    preload: dict[str, Any] = {}
    if not doc:
        return preload
    doc_path = Path(doc)
    if not doc_path.is_file():
        return preload

    source = _load_json(doc_path)
    top = source.get(AOT_EXTENSION_KEY)
    if isinstance(top, dict) and isinstance(top.get("preload"), dict):
        _merge(preload, top["preload"])
    for asset in source.get("assets") or []:
        if not isinstance(asset, dict):
            continue
        extension = asset.get(AOT_EXTENSION_KEY)
        if isinstance(extension, dict) and isinstance(extension.get("preload"), dict):
            _merge(preload, extension["preload"])

    doc_sidecar = doc_path.with_suffix(".aot.json")
    if doc_sidecar.is_file():
        data = _load_json(doc_sidecar)
        if isinstance(data.get("preload"), dict):
            _merge(preload, data["preload"])
    return preload


def load_document_i18n(doc: str | None) -> dict[str, Any]:
    """Collect the document-level i18n table from the source and sidecar."""
    i18n: dict[str, Any] = {}
    if not doc:
        return i18n
    doc_path = Path(doc)
    if not doc_path.is_file():
        return i18n

    source = _load_json(doc_path)
    top = source.get(AOT_EXTENSION_KEY)
    if isinstance(top, dict) and isinstance(top.get("i18n"), dict):
        _merge(i18n, top["i18n"])
    for asset in source.get("assets") or []:
        if not isinstance(asset, dict):
            continue
        extension = asset.get(AOT_EXTENSION_KEY)
        if isinstance(extension, dict) and isinstance(extension.get("i18n"), dict):
            _merge(i18n, extension["i18n"])

    doc_sidecar = doc_path.with_suffix(".aot.json")
    if doc_sidecar.is_file():
        data = _load_json(doc_sidecar)
        if isinstance(data.get("i18n"), dict):
            _merge(i18n, data["i18n"])
    return i18n


def apply_document_i18n(ir: dict[str, Any], i18n: dict[str, Any]) -> None:
    if not i18n:
        return
    sidecar = ir.setdefault("sidecar", {})
    if not isinstance(sidecar, dict):
        raise CodegenError("E102", "IR sidecar must be an object")
    existing = sidecar.get("i18n")
    if isinstance(existing, dict):
        _merge(existing, i18n)
    else:
        sidecar["i18n"] = i18n


def apply_document_annotations(ir: dict[str, Any], preload: dict[str, Any]) -> None:
    if not preload:
        return
    sidecar = ir.setdefault("sidecar", {})
    if not isinstance(sidecar, dict):
        raise CodegenError("E102", "IR sidecar must be an object")
    existing = sidecar.get("preload")
    if isinstance(existing, dict):
        _merge(existing, preload)
    else:
        sidecar["preload"] = preload


def apply_annotations(ir: dict[str, Any], annotations: dict[str, dict[str, Any]]) -> None:
    if not annotations:
        return
    sidecar = ir.setdefault("sidecar", {})
    if not isinstance(sidecar, dict):
        raise CodegenError("E102", "IR sidecar must be an object")
    screens = sidecar.setdefault("screens", {})
    if not isinstance(screens, dict):
        raise CodegenError("E102", "IR sidecar.screens must be an object")
    for screen_id, extension in annotations.items():
        target = screens.setdefault(str(screen_id), {})
        if not isinstance(target, dict):
            target = {}
            screens[str(screen_id)] = target
        _merge(target, extension)
