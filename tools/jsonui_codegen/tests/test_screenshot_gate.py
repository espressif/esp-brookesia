import subprocess
import sys
import tempfile
import unittest
import zlib
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "tools" / "golden" / "screenshot_gate.py"


def png(path: Path, color: tuple[int, int, int, int], width: int = 2, height: int = 2) -> None:
    raw = b"".join(b"\x00" + bytes(color) * width for _ in range(height))
    idat = zlib.compress(raw)

    def chunk(kind: bytes, payload: bytes) -> bytes:
        return (
            struct.pack(">I", len(payload))
            + kind
            + payload
            + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
        )

    data = b"\x89PNG\r\n\x1a\n"
    data += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    data += chunk(b"IDAT", idat)
    data += chunk(b"IEND", b"")
    path.write_bytes(data)


class ScreenshotGateTest(unittest.TestCase):
    def test_identical_screenshots_pass(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            baseline.mkdir()
            actual.mkdir()
            png(baseline / "home.png", (255, 0, 0, 255))
            png(actual / "home.png", (255, 0, 0, 255))
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--baseline-dir", str(baseline), "--actual-dir", str(actual)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0)

    def test_changed_screenshot_fails(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            baseline.mkdir()
            actual.mkdir()
            png(baseline / "home.png", (255, 0, 0, 255))
            png(actual / "home.png", (0, 255, 0, 255))
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--baseline-dir", str(baseline), "--actual-dir", str(actual)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)

    def test_missing_actual_fails(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            baseline.mkdir()
            actual.mkdir()
            png(baseline / "home.png", (255, 0, 0, 255))
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--baseline-dir", str(baseline), "--actual-dir", str(actual)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)

    def test_generate_actual_from_raw_and_write_diff(self) -> None:
        """The CI path: raw frames become actual PNGs and every comparison emits a diff."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            raw_dir = root / "raw"
            reports = root / "reports"
            baseline.mkdir()
            raw_dir.mkdir()
            (raw_dir / "home.meta").write_text(
                "width=2\nheight=2\nformat=rgb565\n", encoding="utf-8"
            )
            (raw_dir / "home.raw").write_bytes(b"\x00\xf8" * 4)
            png(baseline / "home.png", (255, 0, 0, 255))
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--baseline-dir", str(baseline),
                    "--actual-dir", str(actual),
                    "--generate-actual", str(raw_dir),
                    "--report-dir", str(reports),
                    "--report", str(root / "combined.json"),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertTrue((actual / "home.png").is_file())
            self.assertTrue((reports / "home.diff.png").is_file())
            self.assertTrue((reports / "home.json").is_file())
            # Reports must never be written into the committed baseline directory.
            self.assertEqual(
                sorted(path.suffix for path in baseline.iterdir()), [".png"]
            )

    def test_changed_frame_produces_a_visual_diff(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            reports = root / "reports"
            baseline.mkdir()
            actual.mkdir()
            png(baseline / "home.png", (255, 0, 0, 255))
            png(actual / "home.png", (0, 255, 0, 255))
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--baseline-dir", str(baseline),
                    "--actual-dir", str(actual),
                    "--report-dir", str(reports),
                    "--report", str(root / "combined.json"),
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue((reports / "home.diff.png").is_file())
            self.assertGreater((reports / "home.diff.png").stat().st_size, 0)

    def test_generate_baseline_from_raw(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            raw_dir = root / "raw"
            baseline = root / "baseline"
            actual = root / "actual"
            raw_dir.mkdir()
            actual.mkdir()
            meta = raw_dir / "home.meta"
            raw = raw_dir / "home.raw"
            meta.write_text("width=2\nheight=2\nformat=rgb565\n", encoding="utf-8")
            raw.write_bytes(b"\x00\xf8" * 4)
            png(actual / "home.png", (255, 0, 0, 255))
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--baseline-dir", str(baseline),
                    "--actual-dir", str(actual),
                    "--generate-baseline", str(raw_dir),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertTrue((baseline / "home.png").is_file())

    def test_generate_actual_reused_dir_does_not_pass_on_stale_png(self) -> None:
        import json

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "baseline"
            actual = root / "actual"
            raw_round1 = root / "raw1"
            raw_round2 = root / "raw2"
            baseline.mkdir()
            raw_round1.mkdir()
            raw_round2.mkdir()
            for name in ("home", "settings"):
                png(baseline / f"{name}.png", (255, 0, 0, 255))
                (raw_round1 / f"{name}.meta").write_text(
                    "width=2\nheight=2\nformat=rgb565\n", encoding="utf-8"
                )
                (raw_round1 / f"{name}.raw").write_bytes(b"\x00\xf8" * 4)
            # Round 1: both pairs present -> PASS.
            first = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--baseline-dir", str(baseline),
                    "--actual-dir", str(actual),
                    "--generate-actual", str(raw_round1),
                    "--report", str(root / "report1.json"),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
            unrelated = actual / "keep_me.txt"
            unrelated.write_text("keep", encoding="utf-8")

            # Round 2: only `home` is generated; `settings` is absent from raw_round2
            # even though stale `actual/settings.png` remains on disk.
            (raw_round2 / "home.meta").write_text(
                "width=2\nheight=2\nformat=rgb565\n", encoding="utf-8"
            )
            (raw_round2 / "home.raw").write_bytes(b"\x00\xf8" * 4)
            second = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--baseline-dir", str(baseline),
                    "--actual-dir", str(actual),
                    "--generate-actual", str(raw_round2),
                    "--report", str(root / "report2.json"),
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(second.returncode, 0)
            self.assertIn("[MISSING] settings.png", second.stdout)
            report = json.loads((root / "report2.json").read_text(encoding="utf-8"))
            self.assertEqual(report["status"], "FAIL")
            self.assertEqual(report["missing"], ["settings.png"])
            # Caller directory files must not be deleted.
            self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")


if __name__ == "__main__":
    unittest.main()
