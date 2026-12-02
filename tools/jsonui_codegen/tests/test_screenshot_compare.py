import unittest
from pathlib import Path
import subprocess
import zlib
import struct

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "tools" / "golden" / "compare_screenshot.py"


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


class ScreenshotComparisonTest(unittest.TestCase):
    def test_identical_png_passes(self) -> None:
        from tempfile import TemporaryDirectory

        with TemporaryDirectory() as directory:
            root = Path(directory)
            png(root / "a.png", (255, 0, 0, 255))
            png(root / "b.png", (255, 0, 0, 255))
            result = subprocess.run(
                [str(SCRIPT), "--expected", str(root / "a.png"), "--actual", str(root / "b.png")],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0)

    def test_different_png_fails(self) -> None:
        from tempfile import TemporaryDirectory

        with TemporaryDirectory() as directory:
            root = Path(directory)
            png(root / "a.png", (255, 0, 0, 255))
            png(root / "b.png", (0, 255, 0, 255))
            result = subprocess.run(
                [str(SCRIPT), "--expected", str(root / "a.png"), "--actual", str(root / "b.png")],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
