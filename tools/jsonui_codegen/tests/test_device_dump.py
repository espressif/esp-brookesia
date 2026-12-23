#!/usr/bin/env python3
"""Pure parsing tests for the device tree/frame capture (no serial hardware)."""

from __future__ import annotations

import base64
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "verification"))

from device_dump import (  # noqa: E402
    BEGIN_MARKER,
    END_MARKER,
    FRAME_BEGIN_MARKER,
    FRAME_END_MARKER,
    FRAME_UNAVAILABLE_MARKER,
    parse_frame_meta,
    parse_session,
    process_session,
    read_serial_session,
    session_complete,
    verify_session_verdict,
)


def frame_session(payload: bytes, width: int = 2, height: int = 2, sample: str = "hello") -> list[str]:
    """A minimal valid session with a 2x2 RGB565 frame."""
    encoded = base64.b64encode(payload).decode("ascii")
    chunks = ["FRAME:" + encoded[index:index + 8]
              for index in range(0, len(encoded), 8)]
    return [
        "boot log line",
        BEGIN_MARKER,
        '{"id":"root","text":"","children":[]}',
        END_MARKER,
        f"{FRAME_BEGIN_MARKER} width={width} height={height} format=rgb565 "
        f"bytes={len(payload)}",
        *chunks,
        FRAME_END_MARKER,
        f"INTERACTION_PASS sample={sample}",
    ]


class DeviceDumpTest(unittest.TestCase):
    def test_parse_frame_meta(self) -> None:
        meta = parse_frame_meta(
            "INTERACTION_FRAME_BEGIN width=320 height=480 format=rgb565 bytes=307200",
        )
        self.assertEqual(meta, {"width": 320, "height": 480,
                                "format": "rgb565", "bytes": 307200})

    def test_parse_session_tree_and_frame(self) -> None:
        payload = bytes(range(8))
        parsed = parse_session(frame_session(payload))
        self.assertEqual(parsed["tree"]["id"], "root")
        self.assertEqual(parsed["frame"]["width"], 2)
        self.assertEqual(parsed["frame"]["format"], "rgb565")
        self.assertEqual(base64.b64decode(parsed["frame"]["data"]), payload)
        self.assertEqual(parsed["unavailable"], "")

    def test_rejects_wrong_declared_size(self) -> None:
        lines = frame_session(bytes(8))
        lines[4] = lines[4].replace("bytes=8", "bytes=7")
        with self.assertRaises(ValueError) as context:
            parse_session(lines)
        self.assertIn("size", str(context.exception))

    def test_rejects_invalid_base64(self) -> None:
        lines = frame_session(bytes(8))
        lines[5] = "FRAME:not-base64!"
        with self.assertRaises(ValueError):
            parse_session(lines)

    def test_interleaved_watchdog_log_is_ignored(self) -> None:
        """A long UART stream can interleave task_wdt logs between frame lines."""
        payload = bytes(range(8))
        lines = frame_session(payload)
        lines.insert(6, "I (13029) task_wdt: Task watchdog got triggered.")
        lines.insert(8, "E (13030) task_wdt: CPU 0: main")
        parsed = parse_session(lines)
        self.assertEqual(base64.b64decode(parsed["frame"]["data"]), payload)

    def test_unavailable_marker(self) -> None:
        parsed = parse_session([
            BEGIN_MARKER, '{"id":"root"}', END_MARKER,
            f"{FRAME_UNAVAILABLE_MARKER} reason=real-panel",
            "INTERACTION_PASS sample=hello",
        ])
        self.assertIsNone(parsed["frame"])
        self.assertEqual(parsed["unavailable"], "real-panel")

    def test_legacy_firmware_without_frame(self) -> None:
        parsed = parse_session([
            BEGIN_MARKER, '{"id":"root"}', END_MARKER,
            "INTERACTION_PASS sample=hello",
        ])
        self.assertEqual(parsed["tree"]["id"], "root")
        self.assertIsNone(parsed["frame"])

    def test_session_complete(self) -> None:
        self.assertFalse(session_complete(["boot"], True))
        self.assertTrue(session_complete(frame_session(bytes(8)), True))
        self.assertTrue(session_complete(frame_session(bytes(8)), False))
        legacy = [BEGIN_MARKER, "{}", END_MARKER, "INTERACTION_PASS sample=hello"]
        self.assertTrue(session_complete(legacy, True))
        self.assertTrue(session_complete(legacy, False))

    def test_expect_pass_verifies_exact_sample_match_before_writing_outputs(self) -> None:
        import tempfile

        payload = bytes(range(8))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            # 1. Exact match writes outputs and returns 0.
            out_ok = root / "ok_dump.json"
            frame_ok = root / "ok_frame.json"
            rc_ok = process_session(
                frame_session(payload, sample="hello"),
                sample="hello",
                out=out_ok,
                frame_out=frame_ok,
                require_frame=True,
                expect_pass=True,
            )
            self.assertEqual(rc_ok, 0)
            self.assertTrue(out_ok.is_file())
            self.assertTrue(frame_ok.is_file())

            # 2. Different sample fails with MISMATCH and writes no outputs.
            out_diff = root / "diff_dump.json"
            frame_diff = root / "diff_frame.json"
            self.assertEqual(
                verify_session_verdict(frame_session(payload, sample="list"), "hello")["status"],
                "MISMATCH",
            )
            rc_diff = process_session(
                frame_session(payload, sample="list"),
                sample="hello",
                out=out_diff,
                frame_out=frame_diff,
                require_frame=True,
                expect_pass=True,
            )
            self.assertEqual(rc_diff, 1)
            self.assertFalse(out_diff.exists())
            self.assertFalse(frame_diff.exists())

            # 3. Prefix-only sample (`hello_extra` vs `hello`) fails with MISMATCH
            #    and writes no outputs.
            out_prefix = root / "prefix_dump.json"
            frame_prefix = root / "prefix_frame.json"
            self.assertEqual(
                verify_session_verdict(frame_session(payload, sample="hello_extra"), "hello")["status"],
                "MISMATCH",
            )
            rc_prefix = process_session(
                frame_session(payload, sample="hello_extra"),
                sample="hello",
                out=out_prefix,
                frame_out=frame_prefix,
                require_frame=True,
                expect_pass=True,
            )
            self.assertEqual(rc_prefix, 1)
            self.assertFalse(out_prefix.exists())
            self.assertFalse(frame_prefix.exists())

    def test_split_serial_pass_line_waits_for_newline_and_detects_mismatch(self) -> None:
        import tempfile

        class FakeSerial:
            def __init__(self, chunks: list[bytes]) -> None:
                self._chunks = list(chunks)

            def readline(self) -> bytes:
                return self._chunks.pop(0) if self._chunks else b""

        payload = bytes(range(8))
        base_lines = "\n".join(frame_session(payload, sample="hello")[:-1]) + "\n"
        # First chunk stops right at `sample=hello` without newline; second chunk
        # completes `sample=hello_extra\n`.
        fake = FakeSerial([
            base_lines.encode("utf-8"),
            b"INTERACTION_PASS sample=hello",
            b"",
            b"_extra\n",
        ])
        ticks = iter([0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 10.0])
        complete, diagnostic = read_serial_session(
            fake,
            timeout=5.0,
            expect_pass=True,
            monotonic=lambda: next(ticks, 10.0),
        )
        self.assertIn("INTERACTION_PASS sample=hello_extra", complete)
        self.assertEqual(verify_session_verdict(complete, "hello")["status"], "MISMATCH")
        self.assertIn("INTERACTION_PASS sample=hello_extra", diagnostic)

        # If the trailing fragment never receives a newline before timeout,
        # keep it in diagnostic logs only and refuse PASS.
        fake_timeout = FakeSerial([
            base_lines.encode("utf-8"),
            b"INTERACTION_PASS sample=hello",
            b"",
        ])
        timeout_ticks = iter([0.0, 0.1, 0.2, 0.3, 10.0])
        complete_to, diagnostic_to = read_serial_session(
            fake_timeout,
            timeout=5.0,
            expect_pass=True,
            monotonic=lambda: next(timeout_ticks, 10.0),
        )
        self.assertNotIn("INTERACTION_PASS sample=hello", complete_to)
        self.assertIn("INTERACTION_PASS sample=hello", diagnostic_to)
        self.assertEqual(verify_session_verdict(complete_to, "hello")["status"], "TIMEOUT")
        with tempfile.TemporaryDirectory() as directory:
            out_to = Path(directory) / "timeout_dump.json"
            rc_to = process_session(
                complete_to,
                sample="hello",
                out=out_to,
                expect_pass=True,
            )
            self.assertEqual(rc_to, 1)
            self.assertFalse(out_to.exists())

    def test_rejects_missing_frame_end_marker_and_writes_no_outputs(self) -> None:
        import tempfile

        payload = bytes(range(8))
        full_lines = frame_session(payload, sample="hello")
        # Drop ONLY INTERACTION_FRAME_END while keeping header, complete base64
        # bytes, and INTERACTION_PASS intact.
        truncated_lines = [line for line in full_lines if line != FRAME_END_MARKER]
        with self.assertRaises(ValueError) as ctx:
            parse_session(truncated_lines)
        self.assertIn(FRAME_END_MARKER, str(ctx.exception))

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out_bad = root / "bad_dump.json"
            frame_bad = root / "bad_frame.json"
            rc_bad = process_session(
                truncated_lines,
                sample="hello",
                out=out_bad,
                frame_out=frame_bad,
                require_frame=True,
                expect_pass=True,
            )
            self.assertEqual(rc_bad, 1)
            self.assertFalse(out_bad.exists())
            self.assertFalse(frame_bad.exists())

            # Restoring FRAME_END_MARKER allows the exact same payload to pass.
            out_ok = root / "ok_dump.json"
            frame_ok = root / "ok_frame.json"
            rc_ok = process_session(
                full_lines,
                sample="hello",
                out=out_ok,
                frame_out=frame_ok,
                require_frame=True,
                expect_pass=True,
            )
            self.assertEqual(rc_ok, 0)
            self.assertTrue(out_ok.is_file())
            self.assertTrue(frame_ok.is_file())

    def test_rejects_missing_tree_end_marker_and_incomplete_frame_metadata(self) -> None:
        payload = bytes(range(8))
        full_lines = frame_session(payload, sample="hello")
        no_tree_end = [line for line in full_lines if line != END_MARKER]
        with self.assertRaises(ValueError) as ctx_tree:
            parse_session(no_tree_end)
        self.assertIn(END_MARKER, str(ctx_tree.exception))

        missing_meta = list(full_lines)
        missing_meta[4] = f"{FRAME_BEGIN_MARKER} width=2 height=2 format=rgb565"
        with self.assertRaises(ValueError) as ctx_meta:
            parse_session(missing_meta)
        self.assertIn("metadata", str(ctx_meta.exception))


if __name__ == "__main__":
    unittest.main()
