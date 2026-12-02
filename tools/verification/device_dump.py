#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Capture a device tree dump and an RGB565 frame from the interaction firmware.

The firmware prints its LVGL tree between ``INTERACTION_DUMP_BEGIN`` and
``INTERACTION_DUMP_END`` (step type ``dumpTree``), followed by the
golden-size virtual framebuffer between ``INTERACTION_FRAME_BEGIN`` and
``INTERACTION_FRAME_END`` when built with ``JSONUI_INTERACTION_VIRTUAL=1``.
Real-panel builds print ``INTERACTION_FRAME_UNAVAILABLE`` instead. Opening the
serial console resets ESP32 boards, so the script simply waits for a fresh
firmware run and collects the payload.

Outputs:
  * ``--out``: ``{sample: tree}``, accepted by check_three_way.py --device-dump
  * ``--frame-out``: ``{"samples": {sample: {width,height,format,bytes,data}}}``
    with base64 RGB565 data, accepted by check_three_way.py --device-frame

Example:

    python3 tools/verification/device_dump.py \
        --port /dev/ttyUSB0 --sample hello \
        --out build/device/hello_dump.json \
        --frame-out build/device/hello_frame.json
"""

from __future__ import annotations

import argparse
import base64
import binascii
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_GOLDEN_DIR = str(ROOT / "tools" / "golden")
if _GOLDEN_DIR not in sys.path:
    sys.path.insert(0, _GOLDEN_DIR)

from run_device_interactions import interaction_verdict  # noqa: E402

BEGIN_MARKER = "INTERACTION_DUMP_BEGIN"
END_MARKER = "INTERACTION_DUMP_END"
FRAME_BEGIN_MARKER = "INTERACTION_FRAME_BEGIN"
FRAME_END_MARKER = "INTERACTION_FRAME_END"
FRAME_UNAVAILABLE_MARKER = "INTERACTION_FRAME_UNAVAILABLE"
FRAME_LINE_PREFIX = "FRAME:"
FRAME_META_KEYS = ("width", "height", "format", "bytes")


def parse_frame_meta(line: str) -> dict:
    """Parse ``INTERACTION_FRAME_BEGIN width=320 height=480 ...``."""
    meta = {}
    for token in line.split()[1:]:
        key, separator, value = token.partition("=")
        if separator and key in FRAME_META_KEYS:
            meta[key] = int(value) if key in ("width", "height", "bytes") else value
    return meta


def parse_session(session: list[str]) -> dict:
    """Extract the tree and frame from captured serial lines (no hardware).

    Only records bounded by paired BEGIN and END markers with complete metadata
    and payload are published. Truncated captures caused by serial timeout raise
    ``ValueError`` so callers preserve raw diagnostics without emitting partial
    artifacts.
    """
    tree_parts: list[str] = []
    frame_parts: list[str] = []
    frame_meta: dict = {}
    unavailable = ""
    tree_started = False
    tree_closed = False
    frame_started = False
    frame_closed = False
    state = ""
    for raw in session:
        text = raw if isinstance(raw, str) else raw.decode("utf-8", errors="replace")
        text = text.strip()
        if not text:
            continue
        if state == "tree":
            if text == END_MARKER or text.endswith(END_MARKER):
                tree_closed = True
                state = ""
            elif text.endswith(BEGIN_MARKER):
                tree_parts = []
                tree_closed = False
            else:
                tree_parts.append(text)
            continue
        if state == "frame":
            if text == FRAME_END_MARKER or text.endswith(FRAME_END_MARKER):
                frame_closed = True
                state = ""
            elif text.startswith(FRAME_BEGIN_MARKER):
                frame_parts = []
                frame_meta = parse_frame_meta(text)
                frame_closed = False
            elif text.startswith(FRAME_LINE_PREFIX):
                # Only tagged lines are frame data: streaming 400 KB keeps the
                # main task busy, so task_wdt/other logs can interleave on UART.
                frame_parts.append(text[len(FRAME_LINE_PREFIX):])
            continue
        if text.endswith(BEGIN_MARKER):
            tree_parts = []
            tree_started = True
            tree_closed = False
            state = "tree"
            continue
        if text.startswith(FRAME_BEGIN_MARKER):
            frame_parts = []
            frame_meta = parse_frame_meta(text)
            frame_started = True
            frame_closed = False
            state = "frame"
            continue
        if text.startswith(FRAME_UNAVAILABLE_MARKER):
            _, separator, reason = text.partition("reason=")
            unavailable = reason.strip() if separator else "unspecified"

    if tree_started and not tree_closed:
        raise ValueError(f"incomplete device tree dump: missing {END_MARKER}")
    if frame_started and not frame_closed:
        raise ValueError(f"incomplete device frame: missing {FRAME_END_MARKER}")

    result: dict = {"tree": None, "frame": None, "unavailable": unavailable}
    if tree_closed:
        if not tree_parts:
            raise ValueError("empty device tree dump")
        result["tree"] = json.loads("".join(tree_parts))
    if frame_closed:
        missing_meta = [key for key in FRAME_META_KEYS if key not in frame_meta]
        if missing_meta:
            raise ValueError(
                f"incomplete device frame metadata: missing {', '.join(missing_meta)}"
            )
        width = frame_meta["width"]
        height = frame_meta["height"]
        expected = frame_meta["bytes"]
        fmt = frame_meta["format"]
        if width <= 0 or height <= 0 or expected <= 0 or not fmt:
            raise ValueError(f"invalid device frame metadata: {frame_meta!r}")
        if not frame_parts:
            raise ValueError("empty device frame payload")
        data = "".join(frame_parts)
        try:
            decoded = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ValueError(f"device frame is not valid base64: {error}") from error
        if len(decoded) != expected:
            raise ValueError(f"device frame size {len(decoded)} != declared {expected}")
        if len(decoded) != width * height * 2:
            raise ValueError(f"device frame size {len(decoded)} != {width}x{height} RGB565")
        result["frame"] = {**frame_meta, "data": data}
    return result


def session_complete(session: list[str], expect_pass: bool) -> bool:
    """Stop once the payloads and (optionally) the verdict have arrived.

    The frame is emitted inside the dumpTree step, i.e. before
    INTERACTION_PASS, so reaching the verdict is always sufficient. The
    frame-done fallback keeps this compatible with older firmware that never
    prints a pass marker in the captured window.
    """
    joined = "\n".join(session)
    has_verdict = "INTERACTION_PASS" in joined or "INTERACTION_FAIL" in joined
    frame_done = (FRAME_END_MARKER in joined
                  or FRAME_UNAVAILABLE_MARKER in joined)
    if expect_pass:
        return has_verdict
    return has_verdict or frame_done


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="serial console device path")
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--sample", required=True, help="sample name used as the dump key")
    parser.add_argument("--out", required=True, help="output JSON path ({sample: tree})")
    parser.add_argument("--frame-out", help="output JSON path for the RGB565 frame")
    parser.add_argument("--require-frame", action="store_true",
                        help="fail if the firmware did not emit a virtual frame")
    parser.add_argument("--timeout", type=float, default=180.0,
                        help="seconds to wait for the dump/frame")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="pulse the esptool DTR/RTS sequence after opening the port so the firmware restarts",
    )
    parser.add_argument(
        "--expect-pass",
        action="store_true",
        help="also require INTERACTION_PASS in the session log (and fail on INTERACTION_FAIL)",
    )
    parser.add_argument("--log", help="optional path for the full captured session log")
    return parser.parse_args()


def verify_session_verdict(session: list[str], sample: str) -> dict:
    """Verify the session's INTERACTION_PASS verdict matches ``sample`` exactly."""
    # `session` contains complete newline-terminated lines; preserve trailing
    # newlines so `interaction_verdict` only accepts complete PASS lines.
    log = "\n".join(session) + ("\n" if session else "")
    return interaction_verdict(log, sample)


def read_serial_session(
    port,
    *,
    timeout: float,
    expect_pass: bool,
    monotonic=time.monotonic,
) -> tuple[list[str], list[str]]:
    """Read newline-terminated lines from ``port`` until complete or timeout.

    Partial chunks returned by ``readline()`` on a read timeout are buffered
    until ``\\n`` arrives so a longer sample name split across reads (e.g.
    ``hello`` followed by ``_extra\\n``) can never stop capture early or pass as
    a prefix match. Any trailing unterminated fragment at overall timeout is
    preserved only in the returned diagnostic log list, not in the complete
    session lines used for verdict evaluation.
    """
    complete: list[str] = []
    diagnostic: list[str] = []
    pending = ""
    deadline = monotonic() + timeout
    while monotonic() < deadline:
        raw = port.readline()
        if not raw:
            continue
        pending += raw.decode("utf-8", errors="replace")
        while "\n" in pending:
            line, pending = pending.split("\n", 1)
            text = line.strip()
            if text:
                complete.append(text)
                diagnostic.append(text)
        if session_complete(complete, expect_pass):
            break
    if pending.strip():
        diagnostic.append(pending.strip())
    return complete, diagnostic


def process_session(
    session: list[str],
    *,
    sample: str,
    out: Path,
    frame_out: Path | None = None,
    require_frame: bool = False,
    expect_pass: bool = False,
    timeout: float = 180.0,
) -> int:
    """Validate a captured session and write outputs only when all checks pass."""
    try:
        parsed = parse_session(session)
    except (json.JSONDecodeError, ValueError) as error:
        print(f"error: cannot parse device session: {error}", file=sys.stderr)
        return 1
    if parsed["tree"] is None:
        print(f"error: {BEGIN_MARKER} not seen within {timeout}s", file=sys.stderr)
        return 1

    if expect_pass:
        verdict = verify_session_verdict(session, sample)
        if verdict["status"] == "MISMATCH":
            print(
                f"error: sample mismatch: {verdict['reason']}; see --log output",
                file=sys.stderr,
            )
            return 1
        if verdict["status"] != "PASS":
            print(
                f"error: interaction verdict {verdict['status']}: {verdict['reason']}; "
                "see --log output",
                file=sys.stderr,
            )
            return 1
        print(f"capture: {verdict['marker']} confirmed", file=sys.stderr)

    frame = parsed["frame"]
    if frame is None and require_frame:
        print(
            f"error: no device frame ({parsed['unavailable'] or 'markers missing'}); "
            "build with JSONUI_INTERACTION_VIRTUAL=1",
            file=sys.stderr,
        )
        return 1

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({sample: parsed["tree"]}, sort_keys=True) + "\n", encoding="utf-8",
    )
    print(f"capture: wrote {out}")
    if frame_out is not None:
        frame_out.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema": "jsonui-device-frame/1",
            "samples": {sample: frame} if frame is not None else {},
        }
        if frame is None:
            payload["unavailable"] = {
                sample: parsed["unavailable"] or "frame markers missing",
            }
        frame_out.write_text(
            json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8",
        )
        print(f"capture: wrote {frame_out} ({'frame' if frame else 'unavailable'})")
    return 0


def main() -> int:
    args = parse_args()

    try:
        import serial
    except ImportError as error:
        print(f"error: pyserial is required: {error}", file=sys.stderr)
        return 1

    with serial.Serial(args.port, args.baud, timeout=1.0) as port:
        if args.reset:
            # esptool's classic hard reset: hold EN low via RTS, then release.
            port.dtr = False
            port.rts = True
            time.sleep(0.1)
            port.rts = False
        session, diagnostic = read_serial_session(
            port,
            timeout=args.timeout,
            expect_pass=args.expect_pass,
        )
    if args.log:
        log_path = Path(args.log)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text("\n".join(diagnostic) + "\n", encoding="utf-8")

    return process_session(
        session,
        sample=args.sample,
        out=Path(args.out),
        frame_out=Path(args.frame_out) if args.frame_out else None,
        require_frame=args.require_frame,
        expect_pass=args.expect_pass,
        timeout=args.timeout,
    )


if __name__ == "__main__":
    sys.exit(main())
