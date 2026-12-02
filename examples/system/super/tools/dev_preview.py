#!/usr/bin/env python3
"""Build (and optionally flash/monitor) the System Super dev preview.

The dev build enables ``System::Config::enable_gui_live_preview`` for the
file-backed shell document. Edit the shell JSON on the device storage and the
SystemGui task reloads the mounted screen in place; the reload is logged as
``Live preview reload triggered`` / ``Live preview reload applied``.

``--push`` / ``--watch`` use the device USB service's ``put`` operation (via
``brookesia-usb``) to upload a local JSON into the dev-preview upload root, so
editing the local file can update the running shell without rebuilding the
firmware.
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
DEFAULT_BUILD_DIR = PROJECT / "build_dev_preview"
MIXED_SDKCONFIG = PROJECT / "sdkconfig"
DEV_DEFAULTS = PROJECT / "sdkconfig.dev_preview"
LIVE_PREVIEW_OPTIONS = "CONFIG_BROOKESIA_EXAMPLE_SUPER_"
USB_OPTIONS = "CONFIG_BROOKESIA_SERVICE_USB_"
DEFAULT_LOCAL_FILE = PROJECT / "littlefs/system/super/shell/root.json"
DEFAULT_DEVICE_PATH = "system/super/shell/root.json"
USB_CLI_SRC = PROJECT.parents[2] / "tools/brookesia_usb/src"


def make_idf_runner(idf_path: str | None):
    env = {**os.environ, "IDF_TARGET": "esp32p4"}
    if idf_path and (Path(idf_path) / "export.sh").is_file():
        export = shlex.quote(str(Path(idf_path) / "export.sh"))

        def run(args: list[str]) -> None:
            command = f"source {export} >/dev/null 2>&1 && idf.py " + " ".join(
                shlex.quote(item) for item in args
            )
            print(f"+ (idf) {command}", flush=True)
            subprocess.run(["bash", "-lc", command], cwd=PROJECT, env=env, check=True)

        return run

    idf = shutil.which("idf.py")
    if idf is None:
        raise SystemExit("idf.py not found; set IDF_PATH or pass --idf-path")

    def run(args: list[str]) -> None:
        command = [idf, *args]
        print(f"+ {shlex.join(command)}", flush=True)
        subprocess.run(command, cwd=PROJECT, env=env, check=True)

    return run


def push_file(port: str, local: Path, device_path: str, baud: int) -> bool:
    env = {**os.environ, "PYTHONPATH": f"{USB_CLI_SRC}:{os.environ.get('PYTHONPATH', '')}"}
    command = [
        sys.executable,
        "-m",
        "brookesia_usb.cli",
        "--port",
        port,
        "--baudrate",
        str(baud),
        "put",
        str(local),
        device_path,
        "--overwrite",
    ]
    print(f"+ {shlex.join(command)}", flush=True)
    result = subprocess.run(command, env=env)
    ok = result.returncode == 0
    # The USB service suppresses device logs while the control session is open;
    # drain briefly afterwards so live-preview reload logs are visible.
    try:
        import serial

        with serial.Serial(port, baud, timeout=0.2) as ser:
            drain_end = time.time() + 0.8
            buffer = b""
            while time.time() < drain_end:
                chunk = ser.read(4096)
                if chunk:
                    buffer += chunk
        text = buffer.decode(errors="replace")
        if text:
            print(text, end="" if text.endswith("\n") else "\n", flush=True)
    except Exception as exc:  # noqa: BLE001 - best-effort log drain
        print(f"(serial drain skipped: {exc})", flush=True)
    return ok


def watch_file(port: str, local: Path, device_path: str, baud: int) -> None:
    last_mtime = None
    print(f"watching {local} -> {device_path}", flush=True)
    while True:
        try:
            mtime = local.stat().st_mtime_ns
        except FileNotFoundError:
            time.sleep(0.5)
            continue
        if last_mtime is None or mtime != last_mtime:
            last_mtime = mtime
            print(f"+ push {local} -> {device_path}", flush=True)
            ok = push_file(port, local, device_path, baud)
            print(f"push {'OK' if ok else 'FAILED'}", flush=True)
        time.sleep(0.5)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--idf-path", default=os.environ.get("IDF_PATH"))
    parser.add_argument("--build-dir", type=Path, default=DEFAULT_BUILD_DIR)
    parser.add_argument("--port", help="flash and monitor the given serial port")
    parser.add_argument("--monitor", action="store_true", help="open the serial monitor after flashing")
    parser.add_argument("--clean", action="store_true", help="remove the dev build directory first")
    parser.add_argument(
        "--local",
        type=Path,
        default=DEFAULT_LOCAL_FILE,
        help="local file to push (default: shell root.json)",
    )
    parser.add_argument(
        "--device-path",
        default=DEFAULT_DEVICE_PATH,
        help="device path relative to the USB upload root (default: shell root.json)",
    )
    parser.add_argument("--baud", type=int, default=115200, help="serial baud for --push/--watch")
    parser.add_argument("--push", action="store_true", help="push the local file once after flashing")
    parser.add_argument("--watch", action="store_true", help="watch the local file and push on change")
    parser.add_argument("--no-build", action="store_true", help="skip the firmware build")
    parser.add_argument("--no-flash", action="store_true", help="skip flashing before push/watch")
    args = parser.parse_args(argv)

    if (args.push or args.watch) and not args.port:
        parser.error("--push/--watch require --port")
    if args.monitor and (args.push or args.watch):
        parser.error("--monitor cannot be combined with --push/--watch")

    if not args.no_build:
        if not DEV_DEFAULTS.is_file():
            raise SystemExit(f"missing dev defaults: {DEV_DEFAULTS}")

        build_dir = args.build_dir.resolve()
        if args.clean and build_dir.exists():
            shutil.rmtree(build_dir)

        run = make_idf_runner(args.idf_path)
        if not MIXED_SDKCONFIG.is_file():
            print(
                "mixed sdkconfig is missing; building the mixed super baseline first",
                flush=True,
            )
            run(["-B", str(PROJECT / "build"), "build"])

        base = MIXED_SDKCONFIG.read_text(encoding="utf-8")
        base = re.sub(rf"(?m)^${LIVE_PREVIEW_OPTIONS}.*$", "", base)
        base = re.sub(rf"(?m)^${USB_OPTIONS}.*$", "", base)
        base = base.rstrip() + "\n\n" + DEV_DEFAULTS.read_text(encoding="utf-8")
        build_dir.mkdir(parents=True, exist_ok=True)
        sdkconfig = build_dir / "sdkconfig"
        sdkconfig.write_text(base, encoding="utf-8")

        build_args = [
            "-B", str(build_dir),
            "-D", f"SDKCONFIG={sdkconfig}",
            "build",
        ]
        run(build_args)
    else:
        run = make_idf_runner(args.idf_path)

    if args.port and not args.no_flash:
        run(["-B", str(args.build_dir.resolve()), "-p", args.port, "flash"])

    if args.watch:
        try:
            watch_file(args.port, args.local, args.device_path, args.baud)
        except KeyboardInterrupt:
            return 0
        return 0

    if args.push:
        return 0 if push_file(args.port, args.local, args.device_path, args.baud) else 1

    if args.port and args.monitor:
        run(["-B", str(args.build_dir.resolve()), "-p", args.port, "monitor"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
