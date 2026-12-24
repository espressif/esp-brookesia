#!/usr/bin/env python3
"""Capture a fresh boot log from a real board after a normal reset.

Uses the reset/read sequence proven by tools/verification/collect_p5_log.py.
No flashing, no erase, no NVS clear.  The board is only reset (DTR/RTS) and
its console output is read until the mixed-lifecycle verdict or a timeout.

When ``--board`` and ``--commit`` are supplied, writes a sibling
``jsonui-device-capture/1`` metadata sidecar.  The sidecar is only trustworthy
when the identity emitted by *this boot* matches the requested commit/build
id/board/target.  An optional flashing receipt must additionally be bound to
this exact capture session (``log_sha256``) and agree with the observed
identity; it can never replace a missing boot identity.  A mismatch, a stale
receipt or a missing identity leaves the capture unusable for a current device
archive, so an operator cannot re-label an old-firmware log with the current
HEAD SHA or replay a receipt from another capture.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

CAPTURE_META_SCHEMA = "jsonui-device-capture/1"
BOARD_TARGETS = {
    "esp32_p4x_function_ev": "1024x600",
    "esp32_s31_korvo1": "800x480",
}
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
PANIC_TOKENS = (
    "Guru Meditation Error",
    "panic'ed",
    "abort() was called",
    "--- Backtrace:",
)
# The firmware emits exactly one identity line at each boot.  It is the
# *observed* build identity, never a value supplied by the operator.
FIRMWARE_IDENTITY_RE = re.compile(
    r"jsonui-firmware-identity:\s*commit=([0-9a-f]{40})"
    r"(?:\s+build_id=(\S+))?(?:\s+board=(\S+))?(?:\s+target=(\S+))?"
)
# The firmware emits exactly one identity line per boot; it anchors the boot
# whose lifecycle test we are evaluating.  A ROM/reset banner seen *after* that
# identity line means the board rebooted into a different ( unidentified ) run,
# so the earlier identity can no longer be attributed to the observed rounds.
IDENTITY_MARKER_RE = re.compile(r"jsonui-firmware-identity:", re.IGNORECASE)
REBOOT_MARKER_RE = re.compile(
    r"rst:0x[0-9a-fA-F]+|ESP-ROM:|ets Jun\s|"
    r"boot: ESP-IDF|Mixed lifecycle test Start",
    re.IGNORECASE,
)
ROUND_RE = re.compile(r"POC-NATIVE-MIXED round (\d+)/10 => (PASS|FAIL)")
VERDICT_PASS = "verdict: lifecycle=PASS action=PASS"
COMPLETED_PASS = "Mixed lifecycle test Completed: PASS"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def parse_firmware_identity(line: str) -> dict[str, str] | None:
    match = FIRMWARE_IDENTITY_RE.search(line)
    if not match:
        return None
    return {
        "commit": match.group(1),
        "build_id": match.group(2) or "",
        "board": match.group(3) or "",
        "target": match.group(4) or "",
    }


def evaluate_capture_log(text: str) -> dict[str, Any]:
    """Evaluate one *ordered* lifecycle test belonging to a single boot.

    A PASS requires exactly one firmware identity line that anchors the boot,
    no reboot marker after it, rounds 1..10 in order (each once, all PASS),
    then the overall verdict, then the completion banner -- all in that order
    within the same test.  Identity from an earlier boot or terminal markers
    moved before/around the rounds can never produce a PASS.
    """
    lines = text.splitlines()
    identity_hits: list[tuple[int, dict[str, str]]] = []
    reboot_indices: list[int] = []
    round_hits: list[tuple[int, int, str]] = []
    verdict_indices: list[int] = []
    completed_indices: list[int] = []
    verdict_fail = False
    completed_fail = False
    for index, line in enumerate(lines):
        if IDENTITY_MARKER_RE.search(line):
            identity = parse_firmware_identity(line)
            if identity is not None:
                identity_hits.append((index, identity))
        if REBOOT_MARKER_RE.search(line):
            reboot_indices.append(index)
        match = ROUND_RE.search(line)
        if match:
            round_hits.append((index, int(match.group(1)), match.group(2)))
        if VERDICT_PASS in line:
            verdict_indices.append(index)
        if "verdict:" in line and ("lifecycle=FAIL" in line or "action=FAIL" in line):
            verdict_fail = True
        if COMPLETED_PASS in line:
            completed_indices.append(index)
        if "Mixed lifecycle test Completed: FAIL" in line:
            completed_fail = True

    rounds_pass = sum(1 for _index, _number, status in round_hits if status == "PASS")
    rounds_fail = sum(1 for _index, _number, status in round_hits if status == "FAIL")
    panic = any(token in text for token in PANIC_TOKENS)

    # Only the identity emitted by the boot that actually ran this test counts.
    # A reboot marker after the identity means the subsequent rounds belong to
    # a different, unidentified boot; more than one identity means two boots.
    anchor: dict[str, str] | None = None
    if len(identity_hits) == 1:
        anchor_index, candidate = identity_hits[0]
        later_reboots = [index for index in reboot_indices if index > anchor_index]
        before_first_round = not round_hits or anchor_index < round_hits[0][0]
        if not later_reboots and before_first_round:
            anchor = candidate

    order = [number for _index, number, _status in round_hits]
    rounds_complete = (
        order == list(range(1, 11))
        and all(status == "PASS" for _index, _number, status in round_hits)
    )
    # The verdict must follow round 10 and the completion banner must follow
    # the verdict, inside the same ordered sequence (each exactly once).
    terminals_ordered = bool(
        len(verdict_indices) == 1
        and len(completed_indices) == 1
        and round_hits
        and verdict_indices[0] > round_hits[-1][0]
        and completed_indices[0] > verdict_indices[0]
    )
    single_boot = len(identity_hits) <= 1 and not [
        index for index in reboot_indices
        if identity_hits and index > identity_hits[0][0]
    ]
    sequence_ok = bool(
        single_boot
        and anchor is not None
        and rounds_complete
        and terminals_ordered
    )

    reasons: list[str] = []
    if panic:
        reasons.append("device panic/abort detected in console log")
    if rounds_fail:
        reasons.append(f"{rounds_fail} lifecycle round(s) reported FAIL")
    if verdict_fail:
        reasons.append("mixed-lifecycle verdict reported FAIL")
    if completed_fail:
        reasons.append("mixed-lifecycle completion banner reported FAIL")

    if reasons:
        result = "FAIL"
    elif sequence_ok:
        result = "PASS"
    else:
        result = "INCOMPLETE"
        if not single_boot or anchor is None:
            reasons.append(
                "no usable firmware identity for this boot "
                f"(identity lines={len(identity_hits)}, reboots after identity="
                f"{len([i for i in reboot_indices if identity_hits and i > identity_hits[0][0]])}); "
                "an identity from another boot or capture cannot be attributed"
            )
        if not rounds_complete:
            reasons.append(f"expected rounds 1..10 in order once each, observed {order}")
        if not terminals_ordered:
            reasons.append(
                "within the same test the overall verdict must follow round 10 "
                "and the completion banner must follow the verdict"
            )

    segments = len(identity_hits) if identity_hits else 1
    segments += len([
        index for index in reboot_indices
        if identity_hits and index > identity_hits[0][0]
    ])
    return {
        "line_count": len(lines),
        "rounds_pass": rounds_pass,
        "rounds_fail": rounds_fail,
        "verdict_pass": bool(verdict_indices),
        "verdict_fail": verdict_fail,
        "completed_pass": bool(completed_indices),
        "completed_fail": completed_fail,
        "panic": panic,
        "sequences": segments,
        "round_order": order,
        "terminals_ordered": terminals_ordered,
        "observed_firmware_commit": anchor["commit"] if anchor else None,
        "observed_build_id": anchor["build_id"] if anchor else None,
        "observed_board": anchor["board"] if anchor else None,
        "observed_target": anchor["target"] if anchor else None,
        "result": result,
        "reason": "; ".join(reasons),
    }


def default_metadata_path(log_path: Path) -> Path:
    return Path(f"{log_path}.meta.json")


def write_capture_metadata(
    log_path: Path,
    *,
    board: str,
    commit: str,
    build_id: str | None = None,
    target: str | None = None,
    evaluation: dict[str, Any] | None = None,
    metadata_out: Path | None = None,
    evidence_classes: list[str] | None = None,
    flash_receipt: Path | None = None,
    log_bytes: bytes | None = None,
) -> Path:
    """Write a ``jsonui-device-capture/1`` sidecar bound to the observed firmware identity.

    When ``log_bytes`` is supplied, the verdict, observed identity and log hash
    are all derived from that single immutable byte buffer.  This prevents a
    swapped on-disk log from being signed with a verdict computed from earlier
    (or different) bytes.
    """
    if board not in BOARD_TARGETS:
        raise ValueError(f"unsupported board: {board!r}")
    if not COMMIT_RE.fullmatch(commit):
        raise ValueError(f"commit must be a 40-character lowercase SHA: {commit!r}")
    resolved_target = target or BOARD_TARGETS[board]
    resolved_build_id = build_id or commit
    if log_bytes is None:
        raw = log_path.read_bytes()
        text = raw.decode("utf-8", errors="replace")
        verdict = evaluation if evaluation is not None else evaluate_capture_log(text)
    else:
        raw = log_bytes
        text = raw.decode("utf-8", errors="replace")
        # Never trust a caller-supplied in-memory verdict when signing bytes:
        # re-evaluate so identity, verdict and hash share one immutable source.
        verdict = evaluate_capture_log(text)
    log_sha = hashlib.sha256(raw).hexdigest()

    receipt: dict[str, Any] | None = None
    receipt_sha: str | None = None
    receipt_session_sha: str | None = None
    if flash_receipt is not None:
        receipt_path = Path(flash_receipt)
        receipt_sha = sha256_file(receipt_path)
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        if not isinstance(receipt, dict):
            raise ValueError(f"flashing receipt must be a JSON object: {receipt_path}")
        receipt_session_sha = receipt.get("log_sha256")

    observed = {
        "commit": verdict.get("observed_firmware_commit"),
        "build_id": verdict.get("observed_build_id"),
        "board": verdict.get("observed_board"),
        "target": verdict.get("observed_target"),
    }
    requested = {
        "commit": commit,
        "build_id": resolved_build_id,
        "board": board,
        "target": resolved_target,
    }
    mismatches: list[str] = []
    # The observed identity of *this boot* is mandatory: a flashing receipt is
    # only corroborating evidence and can never replace the firmware's own
    # boot-time declaration.
    if observed["commit"] is None:
        identity_status = "MISSING"
    else:
        for key in ("commit", "build_id", "board", "target"):
            if observed[key] != requested[key]:
                mismatches.append(
                    f"firmware log {key}={observed[key]!r}, requested {requested[key]!r}"
                )
        if receipt is not None:
            # Bind the receipt to this exact capture session and physical board:
            # a receipt from another capture has a different log_sha256.
            if not isinstance(receipt_session_sha, str) or receipt_session_sha != log_sha:
                mismatches.append(
                    f"flashing receipt log_sha256={receipt_session_sha!r} is not bound "
                    f"to this capture log ({log_sha})"
                )
            for key in ("commit", "build_id", "board", "target"):
                if receipt.get(key) != requested[key]:
                    mismatches.append(
                        f"flashing receipt {key}={receipt.get(key)!r}, requested {requested[key]!r}"
                    )
                if receipt.get(key) != observed[key]:
                    mismatches.append(
                        f"flashing receipt {key}={receipt.get(key)!r} contradicts the "
                        f"firmware identity {observed[key]!r}"
                    )
        identity_status = "MISMATCH" if mismatches else "MATCH"

    payload = {
        "schema": CAPTURE_META_SCHEMA,
        "board": board,
        "target": resolved_target,
        "commit": commit,
        "build_id": resolved_build_id,
        "log": log_path.name,
        "log_sha256": log_sha,
        "session_log_sha256": log_sha,
        "capture_verdict": verdict["result"],
        "rounds_pass": verdict["rounds_pass"],
        "rounds_fail": verdict["rounds_fail"],
        "verdict_pass": verdict["verdict_pass"],
        "completed_pass": verdict["completed_pass"],
        "panic": verdict["panic"],
        "reason": verdict["reason"],
        "observed_firmware_commit": observed["commit"],
        "observed_build_id": observed["build_id"],
        "observed_board": observed["board"],
        "observed_target": observed["target"],
        "firmware_identity_status": identity_status,
        "identity_mismatches": mismatches,
        "flash_receipt_sha256": receipt_sha,
        "flash_receipt_log_sha256": receipt_session_sha,
        "evidence_classes": sorted(set(evidence_classes or ["real-board", "probe-injected"])),
    }
    meta_path = metadata_out or default_metadata_path(log_path)
    meta_path.parent.mkdir(parents=True, exist_ok=True)
    meta_path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return meta_path


def capture(port: str, baud: int, seconds: float) -> str:
    import serial

    connection = serial.Serial(port, baud, timeout=0.2)
    chunks: list[bytes] = []
    try:
        connection.setDTR(False)
        connection.setRTS(True)
        time.sleep(0.2)
        connection.setRTS(False)
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            pending = connection.in_waiting
            data = connection.read(pending or 1)
            if data:
                chunks.append(data)
                text = b"".join(chunks).decode("utf-8", errors="replace")
                if "Mixed lifecycle test Completed" in text:
                    break
    finally:
        connection.close()
    return b"".join(chunks).decode("utf-8", errors="replace")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--baud", type=int, default=115200)
    parser.add_argument("--seconds", type=float, default=40.0)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--board", choices=sorted(BOARD_TARGETS))
    parser.add_argument("--target", help="target resolution (default derived from --board)")
    parser.add_argument("--commit", help="40-char commit SHA of the flashed firmware")
    parser.add_argument("--build-id", help="firmware build id (defaults to --commit)")
    parser.add_argument(
        "--flash-receipt", type=Path,
        help="verifiable flashing receipt JSON (commit/build_id/board/target) for this capture",
    )
    parser.add_argument("--metadata-out", type=Path, help="explicit jsonui-device-capture/1 output path")
    parser.add_argument(
        "--evidence-class", action="append", default=None,
        help="provenance classes to record in the capture metadata",
    )
    args = parser.parse_args(argv)

    text = capture(args.port, args.baud, args.seconds)
    raw = text.encode("utf-8")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(raw)
    verdict = evaluate_capture_log(text)
    print(f"captured {verdict['line_count']} lines to {args.out}")
    print(
        f"rounds_pass={verdict['rounds_pass']} rounds_fail={verdict['rounds_fail']} "
        f"verdict_pass={verdict['verdict_pass']} completed_pass={verdict['completed_pass']} "
        f"panic={verdict['panic']} sequences={verdict['sequences']} "
        f"firmware_commit={verdict['observed_firmware_commit']}"
    )
    if args.board or args.commit or args.metadata_out or args.flash_receipt:
        if not args.board or not args.commit:
            parser.error("writing capture metadata requires both --board and --commit")
        meta_path = write_capture_metadata(
            args.out,
            board=args.board,
            commit=args.commit,
            build_id=args.build_id,
            target=args.target,
            metadata_out=args.metadata_out,
            evidence_classes=args.evidence_class,
            flash_receipt=args.flash_receipt,
            log_bytes=raw,
        )
        print(f"capture metadata written to {meta_path}")
    print("capture_verdict=" + verdict["result"])
    if verdict["reason"]:
        print("capture_reason=" + verdict["reason"])
    return 0 if verdict["result"] == "PASS" else 1 if verdict["result"] == "FAIL" else 2


if __name__ == "__main__":
    sys.exit(main())
