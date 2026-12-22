# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Unified project configuration (``gui_import.json``/``.yaml``).

A scaffolded example (``--init``) keeps one config file describing tool,
project path, board/display profile, resolution policy, build/flash flags and
optional bindings file/payload. Paths in the config are resolved relative to
the config file directory, so the example can be launched from anywhere.
"""

import json
from pathlib import Path

from brookesia_gui_import.bindings import load_document

CONFIG_NAMES = ("gui_import.json", "gui_import.yaml", "gui_import.yml")
PATH_KEYS = ("project", "board_profile", "example_dir", "bindings")


def _resolve(value, base):
    if value is None:
        return None
    text = str(value)
    if text.startswith(("http://", "https://")):
        return text
    path = Path(text).expanduser()
    if path.is_absolute():
        return str(path)
    return str((base / path).resolve())


def load_config(path):
    """Load and normalize a unified config; returns dict with resolved paths."""
    path = Path(path).expanduser().resolve()
    data = load_document(path)
    if not isinstance(data, dict):
        raise SystemExit(f"error: config {path} must be a JSON/YAML object")
    base = path.parent
    result = dict(data)
    for key in PATH_KEYS:
        value = result.get(key)
        if isinstance(value, str) and value:
            result[key] = _resolve(value, base)
    # board may be a name or a path (JSON profile / board directory)
    board = result.get("board")
    if isinstance(board, str) and board:
        candidate = Path(board).expanduser()
        if not candidate.is_absolute():
            resolved = (base / candidate).resolve()
            if resolved.exists():
                result["board"] = str(resolved)
    # plugin paths relative to config
    plugins = result.get("plugins")
    if isinstance(plugins, list):
        result["plugins"] = [
            _resolve(item, base) if isinstance(item, str) and
            (base / item).expanduser().exists() else item for item in plugins]
    return result


def find_cwd_config(directory=None):
    """Return an existing config path in `directory` (or cwd), or None."""
    directory = Path(directory or Path.cwd())
    for name in CONFIG_NAMES:
        candidate = directory / name
        if candidate.is_file():
            return str(candidate)
    return None


def write_default_config(example_dir, tool, project_rel, board="esp32_p4x_function_ev",
                         resolution_policy="auto", bindings="gui_bindings.json",
                         repo_root=None, idf_target=None):
    """Write a scaffolded example's unified config; returns its path."""
    data = {
        "tool": tool,
        "project": project_rel,
        "board": board,
        "resolution_policy": resolution_policy,
        "apply_kconfig": True,
        "build": True,
        "flash": False,
        "bindings": bindings,
    }
    if repo_root:
        data["repo_root"] = repo_root
    if idf_target:
        data["idf_target"] = idf_target
    path = Path(example_dir) / "gui_import.json"
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8")
    return path
