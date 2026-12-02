"""Contract tests for the T5 scene-fixture generation check."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from tools.verification.check_scene_fixtures import FIXTURE_ROOT, main


class SceneFixtureTests(unittest.TestCase):
    def test_missing_ir_dump_is_incomplete_not_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "jsonui_ir_dump"
            self.assertEqual(
                main([
                    "--fixture", "launcher-mock-ab",
                    "--ir-dump", str(missing),
                    "--out", str(Path(tmp) / "out"),
                ]),
                2,
            )

    def test_all_three_fixtures_ship_documents(self) -> None:
        for relative in (
            "launcher_mock_ab/launcher_a.json",
            "launcher_mock_ab/launcher_b.json",
            "launcher_mock_ab/app.json",
            "aot_launcher/launcher.json",
            "native_mixed/root.json",
        ):
            with self.subTest(relative=relative):
                self.assertTrue((FIXTURE_ROOT / relative).is_file())


if __name__ == "__main__":
    unittest.main()
