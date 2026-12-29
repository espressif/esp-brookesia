# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Pipeline extension registry: designer backends, boards and plugins.

Public extension API (also re-exported from ``brookesia_gui_import``):

- ``register_backend(name, factory, example_dir=None)`` -- register a
  designer backend. ``factory()`` returns a ``HostSpec`` with
  ``import_export(...)`` and optionally ``is_project(path)`` and
  ``export_project(project, target_resolution=None, resolution_policy="auto")``
  (a context manager yielding the exported UI directory).
- ``register_board(BoardSpec(...))`` -- register a custom board/display.
- ``--plugin <file.py|module>`` (repeatable) loads a plugin module; the
  module can call the functions above either at import time or from an
  optional ``register()`` function.

The flow is intentionally independent of any one panel driver: a custom
board profile directory (ESP Board Manager YAML + panel driver dependency)
plus a ``BoardSpec`` is enough for the import/export pipeline to target it.
"""

import importlib
import importlib.util
from pathlib import Path
import sys

BACKENDS = {}
DEFAULT_EXAMPLE_DIRS = {}


def register_backend(name, factory, example_dir=None):
    """Register a designer backend factory under ``name``."""
    if not callable(factory):
        raise TypeError("register_backend() expects a callable factory")
    BACKENDS[name] = factory
    if example_dir:
        DEFAULT_EXAMPLE_DIRS[name] = example_dir
    return factory


def load_plugin(spec):
    """Load a plugin from a Python file path or an importable module name."""
    path = Path(spec).expanduser()
    if path.is_file():
        module_name = f"brookesia_gui_import_plugin_{path.stem}"
        module_spec = importlib.util.spec_from_file_location(module_name, path)
        if module_spec is None or module_spec.loader is None:
            raise SystemExit(f"error: cannot load plugin file {path}")
        module = importlib.util.module_from_spec(module_spec)
        sys.modules[module_name] = module
        module_spec.loader.exec_module(module)
    else:
        try:
            module = importlib.import_module(str(spec))
        except ImportError as exc:
            raise SystemExit(
                f"error: cannot import plugin {spec!r}: {exc}")
    hook = getattr(module, "register", None)
    if callable(hook):
        hook()
    return module


def load_plugins(specs):
    for spec in specs or ():
        load_plugin(spec)


def register_builtin_backends():
    """Register SquareLine, NXP GUI Guider and LVGL Pro/generic export backends."""
    if "squareline" not in BACKENDS:
        from brookesia_gui_import import squareline
        register_backend("squareline", squareline.get_backend, "squareline_launcher")
    if "guider" not in BACKENDS:
        from brookesia_gui_import import guider
        # No bundled GUI Guider example: NXP-generated exports stay local;
        # callers pass --example-dir or create a workspace with --init.
        register_backend("guider", guider.get_backend)
    if "lvglpro" not in BACKENDS:
        from brookesia_gui_import import lvglpro
        register_backend("lvglpro", lvglpro.get_backend, "lvglpro_launcher")


register_builtin_backends()
