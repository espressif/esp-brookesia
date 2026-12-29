# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Central designer-tool / LVGL / color-depth compatibility policy.

The repository's Brookesia examples link LVGL 9.5.0. Exported designer files
must come from a supported tool series and target a compatible LVGL version
before the shared pipeline can import, build and run them on device:

- SquareLine Studio 1.5.0-1.6.x (verified 1.6.3), 16-bit color. Projects
  target LVGL 9.2.2 or 9.5; exported LVGL 9.1 (legacy), 9.2 and 9.5 headers are
  accepted, and 1.6.3 exports run on the repository's LVGL 9.5 runtime.
- NXP GUI Guider 2.1.x (verified 2.1.0-GA), GLIBC/Node headless backend with
  generator template version 2.1.0. GUI Guider 2.1 projects target LVGL 9.4.x
  (bundled Smart Clock: 9.4.0) and generate LVGL 9 API C compatible with the
  repository's LVGL 9.5; projects may also declare 9.5. Generated headers must
  report generator version 2.1.x and LVGL 8 APIs are rejected.
- LVGL Pro (Editor 2.x / ``lvglpro`` CLI 2.x) exports plain LVGL C with
  ``project.xml``; projects may target LVGL 9.4 or 9.5 (9.5 verified), 16-bit
  color. LVGL 9.6 projects are rejected until the runtime is updated because
  generated subject/observer APIs changed in 9.6.
- 16-bit color depth is required (``LV_COLOR_DEPTH=16``).

Use ``--allow-version-mismatch`` (and ``--expect-lvgl`` for an intentional
LVGL variant) to override a rejection for a manual experiment.
"""

import re

RUNTIME_LVGL = "9.5"

TOOL_MATRIX = {
    "squareline": {
        "name": "SquareLine Studio",
        "verified_tool_version": "1.6.3",
        "tool_min": (1, 5, 0),
        "tool_max_exclusive": (1, 7, 0),
        "project_lvgl": ("9.2", "9.5"),
        "export_lvgl": ("9.1", "9.2", "9.5"),
        "color_depth": 16,
    },
    "guider": {
        "name": "NXP GUI Guider",
        "verified_tool_version": "2.1.0-GA",
        "tool_min": (2, 1, 0),
        "tool_max_exclusive": (2, 2, 0),
        "project_lvgl": ("9.4", "9.5"),
        "export_lvgl": ("9.4", "9.5"),
        "color_depth": 16,
    },
    "lvglpro": {
        "name": "LVGL Pro",
        "verified_tool_version": "2.2.1",
        "tool_min": (2, 0, 0),
        "tool_max_exclusive": (3, 0, 0),
        "project_lvgl": ("9.4", "9.5"),
        "export_lvgl": ("9.4", "9.5"),
        "color_depth": 16,
    },
}


def parse_version(value):
    """Extract the first numeric version tuple from a string (e.g. 2.1.0-GA)."""
    if value is None:
        return None
    match = re.search(r"(\d+)(?:\.(\d+))?(?:\.(\d+))?", str(value))
    if not match:
        return None
    return tuple(int(part or 0) for part in match.groups())


def lvgl_minor(value):
    parsed = parse_version(value)
    if parsed is None:
        return None
    return f"{parsed[0]}.{parsed[1]}"


def _format_version(tool, value):
    return f"{TOOL_MATRIX[tool]['name']} {value}"


def check_tool_version(tool, version, allow_mismatch=False, source=""):
    """Validate a designer tool version string; returns a note or raises."""
    matrix = TOOL_MATRIX.get(tool)
    if matrix is None or not version:
        return None
    parsed = parse_version(version)
    if parsed is None:
        return None
    compatible = (matrix["tool_min"] <= parsed < matrix["tool_max_exclusive"])
    verified = parse_version(matrix["verified_tool_version"])
    label = _format_version(tool, version)
    if source:
        label += f" ({source})"
    if not compatible:
        message = (
            f"{matrix['name']} version {version} is outside the supported "
            f"[{'.'.join(map(str, matrix['tool_min']))}, "
            f"{'.'.join(map(str, matrix['tool_max_exclusive']))}) series "
            f"(verified {matrix['verified_tool_version']}); export with a "
            "verified version or pass --allow-version-mismatch")
        if allow_mismatch:
            return f"warning: {message} (allowed by --allow-version-mismatch)"
        raise SystemExit(f"error: {message}")
    if parsed[:3] != verified[:3]:
        return f"{label}: compatible series, verified with " \
               f"{matrix['verified_tool_version']}"
    return f"{label}: supported (verified)"


def _lvgl_allowed(minor, allowed, expect_lvgl):
    if minor in allowed:
        return True
    expected = lvgl_minor(expect_lvgl) if expect_lvgl else None
    return expected is not None and minor == expected


def check_project_lvgl(tool, version, expect_lvgl=None, allow_mismatch=False):
    """Validate a project's declared LVGL version; returns a note or raises."""
    matrix = TOOL_MATRIX.get(tool)
    if matrix is None:
        return None
    if not version:
        return None
    minor = lvgl_minor(version)
    allowed = matrix["project_lvgl"]
    label = (f"{matrix['name']} project LVGL {version}"
             f" (supported: {', '.join(allowed)}; runtime LVGL {RUNTIME_LVGL})")
    if not _lvgl_allowed(minor, allowed, expect_lvgl):
        message = (
            f"{matrix['name']} project targets LVGL {version}, expected "
            f"{', '.join(allowed)} for the repository runtime LVGL "
            f"{RUNTIME_LVGL}; re-export with a compatible LVGL version, pass "
            "--expect-lvgl for an intentional variant, or pass "
            "--allow-version-mismatch")
        if allow_mismatch:
            return f"warning: {message} (allowed by --allow-version-mismatch)"
        raise SystemExit(f"error: {message}")
    if minor not in allowed:
        return (f"{matrix['name']} project LVGL {version} accepted via "
                f"--expect-lvgl {expect_lvgl} (runtime LVGL {RUNTIME_LVGL})")
    return label


def check_export_lvgl(tool, version, expect_lvgl=None, allow_mismatch=False):
    """Validate a header-reported export LVGL version; returns note or raises."""
    matrix = TOOL_MATRIX.get(tool)
    if matrix is None or not version:
        return None
    minor = lvgl_minor(version)
    allowed = matrix["export_lvgl"]
    if not _lvgl_allowed(minor, allowed, expect_lvgl):
        message = (
            f"{matrix['name']} export targets LVGL {version}, expected "
            f"{', '.join(allowed)} (repository runtime LVGL {RUNTIME_LVGL}); "
            "re-export with a supported LVGL version (or pass "
            "--allow-version-mismatch / --expect-lvgl).")
        if allow_mismatch:
            return f"warning: {message} (allowed by --allow-version-mismatch)"
        raise SystemExit(f"error: {message}")
    if minor not in allowed:
        return (f"{matrix['name']} export LVGL {version} accepted via "
                f"--expect-lvgl {expect_lvgl} (runtime LVGL {RUNTIME_LVGL})")
    return f"{matrix['name']} export LVGL {version} (runtime LVGL {RUNTIME_LVGL})"


def check_color_depth(tool, depth, allow_mismatch=False):
    """Validate 16-bit color depth; returns a note or raises."""
    if depth is None:
        return None
    matrix = TOOL_MATRIX.get(tool, {})
    # SquareLine 1.6 stores BitDepth=16; legacy depth=1 also means 16-bit.
    if str(depth) == "16" or (tool == "squareline" and str(depth) == "1"):
        return "16-bit color depth"
    message = (
        f"{matrix.get('name', tool)} color depth is {depth}; expected 16-bit "
        "to match LV_COLOR_DEPTH=16 in esp-brookesia (re-export at 16-bit or "
        "pass --allow-version-mismatch)")
    if allow_mismatch:
        return f"warning: {message} (allowed by --allow-version-mismatch)"
    raise SystemExit(f"error: {message}")


def matrix_rows():
    """Return printable compatibility matrix lines for --list-versions."""
    rows = [f"Runtime LVGL: {RUNTIME_LVGL}.0 (examples/system/super/dependencies.lock)"]
    for tool, matrix in TOOL_MATRIX.items():
        rows.append(
            f"{tool}: {matrix['name']} verified={matrix['verified_tool_version']} "
            f"supported=[{'.'.join(map(str, matrix['tool_min']))}, "
            f"{'.'.join(map(str, matrix['tool_max_exclusive']))}) "
            f"project_lvgl={','.join(matrix['project_lvgl'])} "
            f"export_lvgl={','.join(matrix['export_lvgl'])} "
            f"color_depth={matrix['color_depth']}-bit")
    return rows
