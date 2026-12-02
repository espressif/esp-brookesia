"""Unit tests for the hardware interaction verdict (no device required)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "golden"))

from run_device_interactions import (  # noqa: E402
    interaction_elf,
    interaction_verdict,
    project_for_sample,
    sanitize_serial_log,
)


class DeviceInteractionVerdictTests(unittest.TestCase):
    def test_pass_marker(self) -> None:
        log = (
            "I (123) main: JSON AOT interaction test\n"
            "[PASS] click CTA\n"
            "[PASS] expectLabel new title\n"
            "INTERACTION_PASS sample=hello\n"
        )
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["marker"], "INTERACTION_PASS sample=hello")

    def test_sample_marker_must_match(self) -> None:
        """A different sample's PASS means the board has the wrong firmware."""
        log = "INTERACTION_PASS sample=list\n"
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "MISMATCH")
        self.assertIn("sample=list", result["reason"])
        self.assertIn("reflash", result["reason"])
        self.assertEqual(result["marker"], "INTERACTION_PASS sample=list")

    def test_sample_prefix_collision_is_mismatch(self) -> None:
        """`sample=list_detail` must not satisfy expected `sample=list`."""
        log = "INTERACTION_PASS sample=list_detail\n"
        result = interaction_verdict(log, "list")
        self.assertEqual(result["status"], "MISMATCH")
        self.assertIn("sample=list_detail", result["reason"])
        self.assertEqual(result["marker"], "INTERACTION_PASS sample=list_detail")

    def test_unterminated_pass_line_after_timeout_does_not_pass(self) -> None:
        """A trailing partial PASS without newline must time out, not PASS."""
        log = "I (123) main: boot\nINTERACTION_PASS sample=hello"
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "TIMEOUT")

    def test_panic_wins_over_pass(self) -> None:
        log = "Guru Meditation Error: Core 0 panic'ed\nINTERACTION_PASS sample=hello\n"
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "FAIL")
        self.assertIn("Guru Meditation", result["reason"])

    def test_explicit_failure(self) -> None:
        self.assertEqual(
            interaction_verdict("INTERACTION_FAIL sample=hello", "hello")["status"],
            "FAIL",
        )

    def test_empty_log_times_out(self) -> None:
        self.assertEqual(interaction_verdict("", "hello")["status"], "TIMEOUT")

    def test_super_delivery_firmware_is_mismatch(self) -> None:
        """A super shell boot never prints INTERACTION_PASS: fail fast with a fix."""
        log = (
            "I (4966) SysSuper: : Super system initialized\n"
            "I (12027) SysCore: : System core initialized: type(super)\n"
            "I (31375) SysSuper: : Super shell started\n"
        )
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "MISMATCH")
        self.assertIn("super delivery firmware", result["reason"])
        self.assertIn("drop --skip-flash", result["reason"])
        self.assertEqual(result["marker"], "Super system initialized")

    def test_startup_watchdog_fails_fast(self) -> None:
        log = (
            "E (14481) task_wdt: Task watchdog got triggered. The following tasks/users "
            "did not reset the watchdog in time:\n"
            "E (14481) task_wdt:  - IDLE0 (CPU 0)\n"
        )
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "FAIL")
        self.assertIn("watchdog", result["reason"])

    def test_pass_marker_wins_over_super_boot_markers(self) -> None:
        log = (
            "I (4966) SysSuper: : Super system initialized\n"
            "INTERACTION_PASS sample=hello\n"
        )
        self.assertEqual(interaction_verdict(log, "hello")["status"], "PASS")

    def test_panic_wins_over_watchdog(self) -> None:
        log = "Guru Meditation Error: Core 0 panic'ed\ntask_wdt: Task watchdog got triggered\n"
        result = interaction_verdict(log, "hello")
        self.assertEqual(result["status"], "FAIL")
        self.assertIn("Guru Meditation", result["reason"])

    def test_panic_count_is_not_a_failure(self) -> None:
        log = "panic=0\nINTERACTION_PASS sample=hello\n"
        self.assertEqual(interaction_verdict(log, "hello")["status"], "PASS")

    def test_sanitize_serial_log(self) -> None:
        self.assertEqual(
            sanitize_serial_log("boot\x00\r\nINTERACTION_PASS sample=hello\n\ufffd"),
            "boot\nINTERACTION_PASS sample=hello\n",
        )


class ProjectLayoutTests(unittest.TestCase):
    def test_single_project_layout(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "flash-interaction.sh").write_text("#!/bin/sh\n", encoding="utf-8")
            self.assertEqual(project_for_sample(root, "hello", 1), root)

    def test_custom_app_elf(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "list_s31.elf").write_bytes(b"elf")
            self.assertEqual(interaction_elf(root, "list"), root / "list_s31.elf")
            (root / "list.elf").write_bytes(b"elf")
            self.assertEqual(interaction_elf(root, "list"), root / "list.elf")

    def test_ambiguous_elf_is_not_guessed(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "a.elf").write_bytes(b"elf")
            (root / "b.elf").write_bytes(b"elf")
            self.assertEqual(interaction_elf(root, "list"), root / "list.elf")

    def test_multi_sample_layout(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            elf = root / "hello" / "idf" / "build-interaction" / "hello.elf"
            elf.parent.mkdir(parents=True)
            elf.write_bytes(b"elf")
            self.assertEqual(project_for_sample(root, "hello", 2), root / "hello")


if __name__ == "__main__":
    unittest.main()
