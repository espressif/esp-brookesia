# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Board/display profile model, ESP-IDF selection, chip probing, build/flash.

Shared by every designer backend. A ``BoardSpec`` is the single description
of a target: IDF target/chip, minimum IDF version, native LCD resolution (and
rotation/colour depth), optional custom ESP Board Manager board directory,
Kconfig additions and partition overrides. Built-in board profiles are read
from the repository's ``brookesia_hal_boards`` tree; custom boards and other
display drivers can be added without touching this tool via a JSON profile
file, a board directory path (board_info.yaml + board_devices.yaml +
sdkconfig.defaults.board + optional setup_device.c, the standard ESP Board
Manager layout), or ``register_board()`` from a plugin.
"""

import json
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from brookesia_gui_import.audit import read_text

# board -> (idf_target, esptool chip substring)
BUILTIN_BOARDS = {
    "esp32_p4x_function_ev": ("esp32p4", "ESP32-P4"),
    "esp32_p4_function_ev": ("esp32p4", "ESP32-P4"),
    "esp32_s31_korvo1": ("esp32s31", "ESP32-S31"),
    "esp_mosaico_v1_0": ("esp32s31", "ESP32-S31"),
    "esp_mosaico_v1_2": ("esp32s31", "ESP32-S31"),
    "esp32_s3_korvo2_v3": ("esp32s3", "ESP32-S3"),
    "esp_box_3": ("esp32s3", "ESP32-S3"),
    "esp_sensair_shuttle": ("esp32c5", "ESP32-C5"),
    "esp_vocat_board_v1_0": ("esp32s3", "ESP32-S3"),
    "esp_vocat_board_v1_2": ("esp32s3", "ESP32-S3"),
}
SCAN_PORTS = ("/dev/ttyACM0", "/dev/ttyACM1", "/dev/ttyACM2",
              "/dev/ttyUSB0", "/dev/ttyUSB1")

# Chip-revision constraints for board profiles that share one chip family.
# A board is chosen by actual detected chip revision, then its display
# resolution comes from that board's profile (not hard-coded here).
_BUILTIN_CHIP_REVISIONS = {
    "esp32_p4_function_ev": (None, 2),   # P4 rev < 3 (360 MHz profile)
    "esp32_p4x_function_ev": (3, None),  # P4 rev >= 3 (400 MHz profile)
}

_CUSTOM_BOARDS = {}


@dataclass(frozen=True)
class BoardSpec:
    """Everything the pipeline needs to target one board/display driver."""

    name: str
    target: str
    chip: str
    min_idf: tuple = (6, 0)
    lcd_width: int = None
    lcd_height: int = None
    color_depth: int = 16
    rotation: int = 0
    min_chip_revision: int = None
    max_chip_revision: int = None
    board_dir: Path = None
    boards_dir: Path = None
    sdkconfig_defaults: tuple = ()
    partition_overrides: tuple = ()
    verified: bool = False
    description: str = ""

    @property
    def display_resolution(self):
        """Effective UI canvas (width, height) after driver rotation."""
        if self.lcd_width is None or self.lcd_height is None:
            return None
        if self.rotation % 180 == 90:
            return (self.lcd_height, self.lcd_width)
        return (self.lcd_width, self.lcd_height)

    def matches_chip(self, chip, revision_major=None):
        """True when this board profile matches a detected chip/revision."""
        if chip != self.chip:
            return False
        if revision_major is None:
            return self.min_chip_revision is None and self.max_chip_revision is None
        if self.min_chip_revision is not None and revision_major < self.min_chip_revision:
            return False
        if self.max_chip_revision is not None and revision_major > self.max_chip_revision:
            return False
        return True


def _repo_root():
    env_root = os.environ.get("BROOKESIA_REPO_ROOT")
    if env_root:
        root = Path(env_root).expanduser().resolve()
        if (root / "hal" / "brookesia_hal_boards").is_dir():
            return root
    root = Path(__file__).resolve().parents[4]
    if (root / "hal" / "brookesia_hal_boards").is_dir():
        return root
    raise SystemExit(
        "error: cannot locate repository board profiles; set "
        "BROOKESIA_REPO_ROOT to the esp-brookesia repository root")


def _hal_board_dir(board):
    return (_repo_root() / "hal" / "brookesia_hal_boards" / "boards"
            / "espressif" / board)


def _chip_for_target(target):
    upper = target.upper()
    return re.sub(r"^ESP32([A-Z0-9])", r"ESP32-\1", upper)


def _default_min_idf(target):
    return (6, 2) if target == "esp32s31" else (6, 0)


def _read_lcd_resolution(profile_dir):
    defaults = Path(profile_dir) / "sdkconfig.defaults.board"
    if not defaults.is_file():
        return None, None
    text = read_text(defaults)
    width = re.search(
        r"^CONFIG_BROOKESIA_HAL_ADAPTOR_DISPLAY_LCD_PANEL_H_RES=(\d+)\s*$",
        text, re.M)
    height = re.search(
        r"^CONFIG_BROOKESIA_HAL_ADAPTOR_DISPLAY_LCD_PANEL_V_RES=(\d+)\s*$",
        text, re.M)
    if not (width and height):
        return None, None
    return int(width.group(1)), int(height.group(1))


def _read_board_chip(profile_dir):
    info = Path(profile_dir) / "board_info.yaml"
    if not info.is_file():
        return None
    match = re.search(r"^chip:\s*([A-Za-z0-9_]+)\s*$", read_text(info), re.M)
    return match.group(1) if match else None


def _parse_partition_overrides(value):
    if not value:
        return ()
    if isinstance(value, dict):
        return tuple((str(k), str(v)) for k, v in value.items())
    return tuple((str(item[0]), str(item[1])) for item in value)


def _parse_min_idf(value, target):
    if value is None:
        return _default_min_idf(target)
    if isinstance(value, str):
        parts = value.split(".", 1)
    else:
        parts = list(value)
    if len(parts) != 2:
        raise SystemExit("error: board profile min_idf must be [major, minor]")
    return int(parts[0]), int(parts[1])


def _builtin_spec(name):
    target, chip = BUILTIN_BOARDS[name]
    width, height = _read_lcd_resolution(_hal_board_dir(name))
    verified = name in ("esp32_p4x_function_ev", "esp32_s31_korvo1")
    min_rev, max_rev = _BUILTIN_CHIP_REVISIONS.get(name, (None, None))
    return BoardSpec(
        name=name, target=target, chip=chip,
        min_idf=_default_min_idf(target),
        lcd_width=width, lcd_height=height,
        min_chip_revision=min_rev, max_chip_revision=max_rev,
        verified=verified)


def _spec_from_board_dir(board_dir, name=None, boards_dir=None):
    board_dir = Path(board_dir).resolve()
    if not board_dir.is_dir():
        raise SystemExit(f"error: board directory not found: {board_dir}")
    target = _read_board_chip(board_dir)
    if not target:
        raise SystemExit(
            f"error: {board_dir} has no board_info.yaml chip field; "
            "a custom board directory must follow the ESP Board Manager layout")
    width, height = _read_lcd_resolution(board_dir)
    return BoardSpec(
        name=name or board_dir.name,
        target=target,
        chip=_chip_for_target(target),
        min_idf=_default_min_idf(target),
        lcd_width=width,
        lcd_height=height,
        board_dir=board_dir,
        boards_dir=Path(boards_dir).resolve() if boards_dir else None,
        description=f"custom board profile ({board_dir})")


def register_board(spec):
    """Register a custom BoardSpec for this process (plugin/public API)."""
    if not isinstance(spec, BoardSpec):
        raise TypeError("register_board() expects a BoardSpec")
    _CUSTOM_BOARDS[spec.name] = spec
    return spec


def load_board_profile(profile_path):
    """Load a JSON board/display profile or a Board Manager board directory."""
    path = Path(profile_path).expanduser().resolve()
    if not path.exists():
        raise SystemExit(f"error: board profile not found: {profile_path}")
    if path.is_dir():
        spec = _spec_from_board_dir(path)
        return register_board(spec)
    try:
        data = json.loads(read_text(path))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"error: invalid JSON board profile {path}: {exc}")
    if not isinstance(data, dict):
        raise SystemExit(f"error: board profile {path} must be a JSON object")
    base = path.parent
    name = str(data.get("name") or path.stem)
    board_dir = None
    boards_dir = None
    if data.get("board_dir"):
        board_dir = (base / str(data["board_dir"])).resolve()
    if data.get("boards_dir"):
        boards_dir = (base / str(data["boards_dir"])).resolve()
    if board_dir is not None and not board_dir.is_dir():
        raise SystemExit(
            f"error: board profile {path} board_dir does not exist: {board_dir}")
    target = data.get("target")
    if not target and board_dir is not None:
        target = _read_board_chip(board_dir)
    if not target:
        raise SystemExit(
            f"error: board profile {path} needs 'target' or a board_dir with "
            "board_info.yaml chip")
    display = data.get("display") or {}
    lcd_width = display.get("width", data.get("lcd_width"))
    lcd_height = display.get("height", data.get("lcd_height"))
    dir_w = dir_h = None
    if board_dir is not None:
        dir_w, dir_h = _read_lcd_resolution(board_dir)
        if (lcd_width is None or lcd_height is None):
            lcd_width = lcd_width if lcd_width is not None else dir_w
            lcd_height = lcd_height if lcd_height is not None else dir_h
        elif dir_w is not None and (int(lcd_width), int(lcd_height)) != (dir_w, dir_h):
            print(f"  warning: board profile {path.name} display "
                  f"{lcd_width}x{lcd_height} differs from board_dir "
                  f"sdkconfig.defaults.board {dir_w}x{dir_h}; profile override wins")
    try:
        rotation = int(display.get("rotation", data.get("rotation", 0)))
        color_depth = int(display.get("color_depth", data.get("color_depth", 16)))
    except (TypeError, ValueError):
        raise SystemExit(f"error: invalid display rotation/color_depth in {path}")
    revision_cfg = data.get("chip_revision") or {}
    if not isinstance(revision_cfg, dict):
        raise SystemExit(f"error: board profile {path} chip_revision must be an object")
    min_rev = revision_cfg.get("min", data.get("min_chip_revision"))
    max_rev = revision_cfg.get("max", data.get("max_chip_revision"))
    try:
        min_rev = int(min_rev) if min_rev is not None else None
        max_rev = int(max_rev) if max_rev is not None else None
    except (TypeError, ValueError):
        raise SystemExit(f"error: invalid chip_revision bounds in {path}")
    sdkconfig = data.get("sdkconfig_defaults") or []
    if isinstance(sdkconfig, str):
        sdkconfig = [sdkconfig]
    spec = BoardSpec(
        name=name,
        target=str(target),
        chip=str(data.get("chip") or _chip_for_target(str(target))),
        min_idf=_parse_min_idf(data.get("min_idf"), str(target)),
        lcd_width=int(lcd_width) if lcd_width is not None else None,
        lcd_height=int(lcd_height) if lcd_height is not None else None,
        color_depth=color_depth,
        rotation=rotation,
        min_chip_revision=min_rev,
        max_chip_revision=max_rev,
        board_dir=board_dir,
        boards_dir=boards_dir,
        sdkconfig_defaults=tuple(str(line) for line in sdkconfig),
        partition_overrides=_parse_partition_overrides(data.get("partitions")),
        verified=bool(data.get("verified", False)),
        description=str(data.get("description", "")),
    )
    return register_board(spec)


def resolve_board(value):
    """Resolve a built-in board name, JSON profile path, or board directory."""
    if isinstance(value, BoardSpec):
        return value
    text = str(value)
    if text in _CUSTOM_BOARDS:
        return _CUSTOM_BOARDS[text]
    path = Path(text).expanduser()
    if path.exists():
        return load_board_profile(path)
    if path.suffix.lower() == ".json":
        raise SystemExit(f"error: board profile not found: {value}")
    if text in BUILTIN_BOARDS:
        return _builtin_spec(text)
    known = ", ".join(sorted(set(BUILTIN_BOARDS) | set(_CUSTOM_BOARDS)))
    raise SystemExit(
        f"error: unsupported board {value!r}. Known boards: {known}. "
        "Pass --board <name|profile.json|board_dir> or --board-profile.")


def board_display_resolution(board):
    """Return the board's effective LCD (width, height), or None if unknown."""
    try:
        spec = resolve_board(board)
    except SystemExit:
        return None
    return spec.display_resolution


def board_target(board, override=None):
    if isinstance(board, BoardSpec):
        spec = board
    else:
        try:
            spec = resolve_board(board)
        except SystemExit:
            raise SystemExit(
                f"error: unsupported --board {board}. Known boards: "
                f"{', '.join(sorted(set(BUILTIN_BOARDS) | set(_CUSTOM_BOARDS)))}. "
                "Add a BoardSpec/register_board() or pass a profile JSON/board dir.")
    return override or spec.target


def board_gen_config_args(board):
    """Arguments for ``idf.py gen-bmgr-config`` for a built-in/custom board."""
    spec = board if isinstance(board, BoardSpec) else resolve_board(board)
    if spec.boards_dir is not None:
        return ["gen-bmgr-config", "-b", spec.name, "-c", str(spec.boards_dir)]
    if spec.board_dir is not None:
        return ["gen-bmgr-config", "-b", str(spec.board_dir)]
    return ["gen-bmgr-config", "-b", spec.name]


def _idf_version(idf_path):
    version_file = Path(idf_path) / "tools/cmake/version.cmake"
    if not version_file.is_file():
        return (0, 0)
    text = read_text(version_file)
    major = re.search(r"IDF_VERSION_MAJOR\s+(\d+)", text)
    minor = re.search(r"IDF_VERSION_MINOR\s+(\d+)", text)
    return (int(major.group(1)), int(minor.group(1))) if major and minor else (0, 0)


def find_idf_path(target=None, min_idf=None):
    """Pick an ESP-IDF checkout satisfying the target/board minimum version."""
    home = Path.home()
    candidates = []
    if os.environ.get("IDF_PATH"):
        candidates.append(Path(os.environ["IDF_PATH"]))
    candidates += [home / "sdk/test/esp-idf",
                   home / "sdk/code/open_source_release/esp-idf",
                   home / "sdk/esp-idf"]
    minimum = tuple(min_idf) if min_idf else _default_min_idf(target)
    seen = []
    for candidate in candidates:
        if not (candidate / "export.sh").is_file():
            continue
        version = _idf_version(candidate)
        seen.append(f"{candidate} ({version[0]}.{version[1]})")
        if version >= minimum:
            return candidate
    raise SystemExit(
        f"error: no ESP-IDF >= {minimum[0]}.{minimum[1]} found for target "
        f"{target}; looked at: {', '.join(seen) or 'none'}. "
        "Set IDF_PATH to a suitable checkout.")


def probe_chip(port, target=None, timeout=180):
    """Return (chip, revision_major, output); chip is None when unanswered."""
    idf_path = find_idf_path(target)
    script = '. "$1/export.sh" >/dev/null 2>&1 && python -m esptool --port "$2" chip_id'
    try:
        result = subprocess.run(
            ["bash", "-c", script, "bash", str(idf_path), port],
            capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, None, f"timed out after {timeout}s probing {port}"
    out = result.stdout + result.stderr
    revision = re.search(r"revision v(\d+)\.(\d+)", out)
    for chip in ("ESP32-P4", "ESP32-S31", "ESP32-C61", "ESP32-C6",
                 "ESP32-S3", "ESP32-C5", "ESP32-C3", "ESP32-C2", "ESP32-H2"):
        if chip in out:
            return chip, (int(revision.group(1)) if revision else None), out
    return None, None, out


def _board_for_chip(chip, major):
    """Default board for a detected chip/revision (explicit --board wins)."""
    if chip == "ESP32-P4":
        # Use the profile revision constraints, so a new P4 board variant or
        # changed display resolution is picked up from its profile.
        for name in ("esp32_p4x_function_ev", "esp32_p4_function_ev"):
            if _builtin_spec(name).matches_chip(chip, major or 0):
                return name
        return "esp32_p4x_function_ev" if (major or 0) >= 3 else "esp32_p4_function_ev"
    if chip == "ESP32-S31":
        return "esp32_s31_korvo1"
    return None


def _scan_ports(preferred=None):
    ports = []
    if preferred:
        ports.append(preferred)
    for port in SCAN_PORTS:
        if port not in ports and Path(port).exists():
            ports.append(port)
    found = []
    for port in ports:
        chip, major, _out = probe_chip(port, timeout=30)
        if chip is not None:
            found.append((port, chip, major))
    return found


def detect_board_and_port(preferred_port=None):
    """Auto-detect (board, port); ambiguous/absent detections are explicit errors."""
    found = _scan_ports(preferred_port)
    if preferred_port:
        for port, chip, major in found:
            if port == preferred_port:
                board = _board_for_chip(chip, major)
                if board is None:
                    raise SystemExit(
                        f"error: chip {chip} on {preferred_port} has no default "
                        "board mapping (ESP32-S3 needs --board); pass --board explicitly.")
                return board, port
        raise SystemExit(
            f"error: no ESP chip answered on {preferred_port}; check the "
            "cable/board and close any serial monitor occupying the port.")
    usable = [(port, _board_for_chip(chip, major)) for port, chip, major in found]
    usable = [(port, board) for port, board in usable if board]
    if len(usable) == 1:
        return usable[0][1], usable[0][0]
    listing = ", ".join(f"{port}={chip}" for port, chip, _m in found) or "none"
    raise SystemExit(
        f"error: expected exactly one detectable board, found: {listing}. "
        "Pass --board and --flash <port> explicitly.")


def find_port_for_chip(expected_chip):
    matches = [port for port, chip, _m in _scan_ports() if chip == expected_chip]
    if len(matches) == 1:
        return matches[0]
    listing = ", ".join(matches) or "none"
    raise SystemExit(
        f"error: expected exactly one {expected_chip} board, found ports: "
        f"{listing}. Pass --flash <port> explicitly.")


def check_chip_before_flash(port, board, target):
    """Refuse to flash when the board cannot be identified or mismatches."""
    spec = board if isinstance(board, BoardSpec) else resolve_board(board)
    expected_chip = spec.chip
    chip, major, out = probe_chip(port, target)
    revision = re.search(r"revision v(\d+)\.(\d+)", out)
    if chip != expected_chip or revision is None:
        raise SystemExit(
            f"error: cannot identify {expected_chip} on {port} (port busy or "
            f"wrong board? close any serial monitor first).\n{out[-1000:]}")
    print(f"  chip check: {expected_chip} revision v{revision.group(1)}.{revision.group(2)}")
    # Board profiles are revision-pinned (see examples/system/super README):
    # e.g. esp32_p4x_function_ev needs rev >= 3 (400 MHz), rev < 3 aborts.
    rev_major = int(revision.group(1))
    if not spec.matches_chip(expected_chip, rev_major):
        bounds = []
        if spec.min_chip_revision is not None:
            bounds.append(f"rev >= {spec.min_chip_revision}")
        if spec.max_chip_revision is not None:
            bounds.append(f"rev <= {spec.max_chip_revision}")
        requirement = (" (" + ", ".join(bounds) + ")") if bounds else ""
        raise SystemExit(
            f"error: board {spec.name}{requirement} does not match detected "
            f"{expected_chip} revision v{revision.group(1)}.{revision.group(2)}; "
            "choose the board profile for this chip revision (e.g. "
            "--board esp32_p4_function_ev on P4 rev < 3) and rebuild in a "
            "fresh build directory instead of flashing this firmware.")


_idf_announced = False


def run_idf(example_dir, idf_args, target=None, min_idf=None):
    """Run idf.py in the example with an activated ESP-IDF environment."""
    global _idf_announced
    idf_path = find_idf_path(target, min_idf=min_idf)
    if not _idf_announced:
        version = _idf_version(idf_path)
        print(f"  IDF: {idf_path} (ESP-IDF {version[0]}.{version[1]})")
        _idf_announced = True
    script = '. "$1/export.sh" >/dev/null 2>&1 && shift && idf.py "$@"'
    try:
        result = subprocess.run(
            ["bash", "-c", script, "bash", str(idf_path), *idf_args],
            cwd=example_dir, timeout=1800, capture_output=True, text=True)
    except subprocess.TimeoutExpired:
        raise SystemExit(
            f"error: idf.py {' '.join(idf_args)} timed out after 1800s")
    if result.returncode != 0:
        tail = "\n".join((result.stdout + result.stderr).splitlines()[-30:])
        raise SystemExit(
            f"error: idf.py {' '.join(idf_args)} failed (exit {result.returncode}):\n{tail}")

# Rough non-asset app overhead per target (measured on Brookesia launcher
# builds); used only to raise partition sizes for asset-heavy projects.


_BASE_APP_ESTIMATE_BYTES = {
    "esp32p4": 9_700_000,
    "esp32s31": 7_800_000,
    "esp32s3": 8_500_000,
}
_PARTITION_TOTAL_KB = 15920        # safe factory+littlefs total on 16MB layout
_MIN_LITTLEFS_KB = 128
_DEFAULT_FACTORY_KB = 10600        # examples/system/super/partitions_16m.csv
_DEFAULT_LITTLEFS_KB = 5000


def _parse_kb(value, default):
    if value is None:
        return default
    text = str(value).strip().upper()
    if text.endswith("K"):
        return int(text[:-1])
    if text.endswith("M"):
        return int(text[:-1]) * 1024
    if text.endswith("KB"):
        return int(text[:-2])
    if text.endswith("MB"):
        return int(text[:-2]) * 1024
    return int(text)


def plan_partition_overrides(board, overrides, ui_bytes, protected=None):
    """Compute partition overrides from estimated UI asset bytes.

    Only grows the factory app partition (taking space from littlefs_data)
    above the configured floor; never shrinks a verified default layout.
    Explicit board-profile ``protected`` partition sizes are kept as-is and
    reported instead of being overwritten. Returns (tuple_overrides,
    report_message).
    """
    spec = board if isinstance(board, BoardSpec) else resolve_board(board)
    merged = dict(overrides or ())
    protected = dict(protected or {})
    base = _BASE_APP_ESTIMATE_BYTES.get(spec.target)
    if base is None:
        return tuple(merged.items()), (
            f"resource estimate: UI {ui_bytes / 1024:.0f} KB; no base app "
            f"estimate for target {spec.target}, keeping partition layout")
    required_kb = (base // 1024 + int(ui_bytes / 1024 * 1.02) + 256 + 3) // 4 * 4
    factory_kb = _parse_kb(merged.get("factory"), _DEFAULT_FACTORY_KB)
    littlefs_kb = _parse_kb(merged.get("littlefs_data"), _DEFAULT_LITTLEFS_KB)
    if required_kb <= factory_kb:
        return tuple(merged.items()), (
            f"resource estimate: UI {ui_bytes / 1024:.0f} KB, estimated app "
            f"{required_kb} KB <= factory {factory_kb} KB (factory unchanged)")
    if "factory" in protected:
        return tuple(merged.items()), (
            f"resource estimate: UI {ui_bytes / 1024:.0f} KB, estimated app "
            f"{required_kb} KB exceeds configured factory {factory_kb} KB; "
            "explicit board-profile partitions kept unchanged — trim "
            "images/fonts or increase factory in the board profile")
    if "littlefs_data" in protected:
        return tuple(merged.items()), (
            f"resource estimate: UI {ui_bytes / 1024:.0f} KB, estimated app "
            f"{required_kb} KB exceeds factory {factory_kb} KB, but "
            f"littlefs_data is fixed at {littlefs_kb} KB by the board profile; "
            "partitions kept unchanged — trim assets or increase factory in "
            "the board profile")
    max_factory = _PARTITION_TOTAL_KB - _MIN_LITTLEFS_KB
    new_factory = min(required_kb, max_factory)
    new_littlefs = max(_MIN_LITTLEFS_KB, _PARTITION_TOTAL_KB - new_factory)
    merged["factory"] = f"{new_factory}K"
    merged["littlefs_data"] = f"{new_littlefs}K"
    warning = ""
    if required_kb > max_factory:
        warning = (f"; estimated app {required_kb} KB exceeds maximum "
                   f"factory {max_factory} KB — trim images/fonts or use a "
                   "larger flash layout")
    return tuple(merged.items()), (
        f"resource estimate: UI {ui_bytes / 1024:.0f} KB -> raising factory "
        f"{factory_kb}K -> {new_factory}K, littlefs_data "
        f"{littlefs_kb}K -> {new_littlefs}K{warning}")


def describe_boards():
    """Return human-readable list of built-in + registered custom boards."""
    lines = []
    names = sorted(set(BUILTIN_BOARDS) | set(_CUSTOM_BOARDS))
    for name in names:
        spec = resolve_board(name)
        display = spec.display_resolution
        display_text = f"{display[0]}x{display[1]}" if display else "unknown"
        source = "custom" if name in _CUSTOM_BOARDS else "built-in"
        verified = "verified" if spec.verified else "unverified"
        lines.append(
            f"{name}: target={spec.target} chip={spec.chip} "
            f"display={display_text} source={source} {verified}"
            + (f" - {spec.description}" if spec.description else ""))
    return lines


def read_partition_sizes_kb(csv_path):
    """Parse partition CSV size column into {name: KiB}."""
    sizes = {}
    path = Path(csv_path)
    if not path.is_file():
        return sizes
    for line in read_text(path).splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        cols = [part.strip() for part in line.split(",")]
        if len(cols) < 5:
            continue
        name, raw = cols[0], cols[4].strip()
        try:
            if raw.lower().startswith("0x"):
                sizes[name] = int(raw, 16) // 1024
            elif raw.upper().endswith("K"):
                sizes[name] = int(raw[:-1])
            elif raw.upper().endswith("M"):
                sizes[name] = int(raw[:-1]) * 1024
            else:
                sizes[name] = int(raw) // 1024
        except ValueError:
            continue
    return sizes
