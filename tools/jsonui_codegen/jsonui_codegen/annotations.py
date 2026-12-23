# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Load AOT extension annotations from embedded source fields or sidecars."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .errors import CodegenError

AOT_EXTENSION_KEY = "aot"
DESIGN_MANIFEST_FILENAME = "asset-manifest.json"
DEFERRED_SCREEN_ERRORS_FIELD = "deferred_screen_sidecar_errors"


def load_deferred_screen_errors(doc_dir: Path) -> dict[str, str]:
    """Read tool-managed deferred screen sidecar diagnostics from asset-manifest.json."""
    manifest_path = doc_dir / DESIGN_MANIFEST_FILENAME
    if not manifest_path.is_file():
        return {}
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict) or data.get("schema") != "asset-manifest/1":
        return {}
    raw = data.get(DEFERRED_SCREEN_ERRORS_FIELD)
    if not isinstance(raw, dict):
        return {}
    return {
        str(key): value
        for key, value in raw.items()
        if isinstance(value, str) and value
    }


def _load_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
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


def extract_doc_sidecar_screens(
    data: dict[str, Any],
) -> tuple[bool, dict[str, dict[str, Any]]]:
    """Classify a document-level ``.aot.json`` object and extract per-screen maps."""
    raw_screens = data.get("screens")
    is_wrapper = isinstance(raw_screens, dict) or any(
        key in data for key in ("preload", "i18n", "aot")
    )
    if isinstance(raw_screens, dict):
        screens = {
            str(key): value
            for key, value in raw_screens.items()
            if isinstance(value, dict)
        }
    else:
        screens = {
            str(key): value
            for key, value in data.items()
            if isinstance(value, dict) and key not in ("preload", "i18n", "aot")
        }
    return is_wrapper, screens


def doc_sidecar_applies_as_screen_override(
    data: dict[str, Any], screen_id: str
) -> bool:
    """Return True when ``<doc>.aot.json`` is also applied as ``<screen_id>.aot.json``."""
    is_wrapper, screens = extract_doc_sidecar_screens(data)
    return not is_wrapper and screen_id not in screens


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
    doc_sidecar_resolved = doc_sidecar.resolve() if doc_sidecar.is_file() else None
    doc_sidecar_data: dict[str, Any] | None = None
    if doc_sidecar.is_file():
        doc_sidecar_data = _load_json(doc_sidecar)
        _, screens = extract_doc_sidecar_screens(doc_sidecar_data)
        for screen_id, extension in screens.items():
            _merge(annotations.setdefault(str(screen_id), {}), extension)

    deferred_errors = (
        load_deferred_screen_errors(doc_path.parent)
        if doc_sidecar.name == "root.aot.json"
        else {}
    )

    for screen_id in screen_ids:
        deferred_msg = deferred_errors.get(screen_id)
        if deferred_msg:
            raise CodegenError("E102", deferred_msg)
        sidecar = doc_path.parent / f"{screen_id}.aot.json"
        if sidecar.is_file():
            if (
                doc_sidecar_resolved is not None
                and doc_sidecar_data is not None
                and sidecar.resolve() == doc_sidecar_resolved
                and not doc_sidecar_applies_as_screen_override(doc_sidecar_data, screen_id)
            ):
                continue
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
