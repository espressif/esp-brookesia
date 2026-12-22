# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Optional export/runtime cache for the GUI import pipeline.

Cache layout defaults to ``~/.cache/brookesia-gui-import`` and can be
overridden with ``BROOKESIA_GUI_IMPORT_CACHE_DIR``; disable with
``BROOKESIA_GUI_IMPORT_NO_CACHE=1`` or CLI ``--no-cache``. Keys hash project
file contents plus target resolution/policy and designer-tool signature, so
changing the project, target board/display or updating the designer tool
invalidates cached entries.
"""

import hashlib
import os
from pathlib import Path

_IGNORE_DIRS = (
    ".git", ".vscode", ".agents", "__pycache__", "node_modules",
    "generated", "platform", "build", "preview-build", "preview-bin", "sim",
    "managed_components", "cache", "backup", "backups",
)
CACHE_SCHEMA_VERSION = "3"


def cache_dir():
    if os.environ.get("BROOKESIA_GUI_IMPORT_NO_CACHE", "").lower() in (
            "1", "true", "yes", "on"):
        return None
    configured = os.environ.get("BROOKESIA_GUI_IMPORT_CACHE_DIR")
    if configured:
        return Path(configured).expanduser()
    return Path.home() / ".cache" / "brookesia-gui-import"


def project_fingerprint(project_path, extra=""):
    """SHA-256 content fingerprint of a project file/directory."""
    digest = hashlib.sha256()
    digest.update(f"v{CACHE_SCHEMA_VERSION}:{extra}".encode("utf-8"))
    project_path = Path(project_path).expanduser().resolve()
    if project_path.is_file():
        files = [(project_path.name, project_path)]
    else:
        files = []
        for path in sorted(project_path.rglob("*")):
            if not path.is_file():
                continue
            parts = path.relative_to(project_path).parts
            if any(part in _IGNORE_DIRS for part in parts):
                continue
            files.append((str(path.relative_to(project_path)), path))
    for rel, path in files:
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(str(path.stat().st_size).encode("ascii"))
        digest.update(b"\0")
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
    return digest.hexdigest()[:32]


def export_key(kind, project_path, target_resolution, resolution_policy,
               tool_signature=""):
    extra = f"{kind}|{target_resolution}|{resolution_policy}|{tool_signature}"
    return project_fingerprint(project_path, extra=extra)


def export_cache_path(kind, key):
    root = cache_dir()
    if root is None:
        return None
    return root / "exports" / kind / key


def runtime_cache_path(kind, key):
    root = cache_dir()
    if root is None:
        return None
    return root / "runtime" / f"{kind}-{key}"
