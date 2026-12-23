import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "tools" / "golden" / "screenshot_from_raw.py"
COMPARE = ROOT / "tools" / "golden" / "compare_screenshot.py"


def png(path: Path, color: tuple[int, int, int, int], width: int = 2, height: int = 2) -> None:
    # Import from the screenshot comparison test to avoid duplicating the PNG writer.
    import zlib
    import struct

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


class ScreenshotFromRawTest(unittest.TestCase):
    def test_converts_raw_to_png(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            meta = root / "frame.meta"
            raw = root / "frame.raw"
            expected = root / "expected.png"
            actual = root / "actual.png"
            meta.write_text("width=2\nheight=2\nformat=rgb565\n", encoding="utf-8")
            # RGB565 for (255,0,0): r5=31, g6=0, b5=0 => 0xF800
            raw.write_bytes(b"\x00\xf8" * 4)
            png(expected, (255, 0, 0, 255))
            result = subprocess.run(
                [
                    sys.executable, str(SCRIPT),
                    "--raw", str(raw),
                    "--meta", str(meta),
                    "--out", str(actual),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            compare = subprocess.run(
                [
                    sys.executable, str(COMPARE),
                    "--expected", str(expected),
                    "--actual", str(actual),
                    "--threshold", "0.001",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(compare.returncode, 0, compare.stdout)


if __name__ == "__main__":
    unittest.main()
