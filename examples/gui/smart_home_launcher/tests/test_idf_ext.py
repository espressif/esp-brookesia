"""Unit tests for smart_home_launcher/idf_ext.py gen-bmgr-config wrapper."""

from __future__ import annotations

import importlib.util
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


EXT_PATH = Path(__file__).resolve().parents[1] / "idf_ext.py"
_SPEC = importlib.util.spec_from_file_location("smart_home_launcher_idf_ext", EXT_PATH)
assert _SPEC is not None and _SPEC.loader is not None
idf_ext = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(idf_ext)


def _seed_complete_board(project_root: Path, board_macro: str = "ESP32_P4_FUNCTION_EV") -> Path:
    gen_dir = project_root / "components" / "gen_bmgr_codes"
    gen_dir.mkdir(parents=True, exist_ok=True)
    (gen_dir / "board_manager.defaults").write_text(f"CONFIG_BOARD_{board_macro}=y\n", encoding="utf-8")
    (gen_dir / "Kconfig.projbuild").write_text(f"config BOARD_{board_macro}\n    bool\n", encoding="utf-8")
    (gen_dir / "CMakeLists.txt").write_text("# complete cmake\n", encoding="utf-8")
    (gen_dir / "idf_component.yml").write_text("dependencies: {}\n", encoding="utf-8")
    (gen_dir / "gen_board_periph_config.c").write_text("/* old periph */\n", encoding="utf-8")
    (gen_dir / "gen_board_device_config.c").write_text("/* old device */\n", encoding="utf-8")
    (project_root / "sdkconfig").write_text("OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n", encoding="utf-8")
    return gen_dir


class IdfExtPartialGenTests(unittest.TestCase):
    def test_board_id_normalization_matches_defaults_and_kconfig(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d1 = Path(tmp) / "d1"
            d1.mkdir()
            (d1 / "board_manager.defaults").write_text("CONFIG_BOARD_ESP32_P4_FUNCTION_EV=y\n", encoding="utf-8")
            d2 = Path(tmp) / "d2"
            d2.mkdir()
            (d2 / "Kconfig.projbuild").write_text("config BOARD_ESP32_P4_FUNCTION_EV\n    bool\n", encoding="utf-8")
            self.assertEqual(idf_ext._read_generated_board_id(d1), "ESP32_P4_FUNCTION_EV")
            self.assertEqual(idf_ext._read_generated_board_id(d2), "ESP32_P4_FUNCTION_EV")

    def test_same_board_peripherals_only_unconditionally_restores_sdkconfig(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root)

            def fake_cb():
                shutil.rmtree(gen_dir)
                gen_dir.mkdir()
                (gen_dir / "board_manager.defaults").write_text("CONFIG_BOARD_ESP32_P4_FUNCTION_EV=y\n# stripped\n", encoding="utf-8")
                (gen_dir / "gen_board_periph_config.c").write_text("/* new periph */\n", encoding="utf-8")
                # Simulate board_manager auto_fix overwriting existing root sdkconfig in place
                (root / "sdkconfig").write_text("MODIFIED-SDK\n", encoding="utf-8")

            wrapped = idf_ext._wrap_gen_bmgr_callback(fake_cb, str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "-b", "esp32_p4_function_ev", "--peripherals-only"]):
                wrapped()

            self.assertEqual((root / "sdkconfig").read_text(encoding="utf-8"), "OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n")
            self.assertEqual((gen_dir / "gen_board_periph_config.c").read_text(encoding="utf-8"), "/* new periph */\n")
            self.assertEqual((gen_dir / "gen_board_device_config.c").read_text(encoding="utf-8"), "/* old device */\n")
            self.assertTrue((gen_dir / "CMakeLists.txt").is_file())
            self.assertEqual((gen_dir / "board_manager.defaults").read_text(encoding="utf-8"), "CONFIG_BOARD_ESP32_P4_FUNCTION_EV=y\n")

    def test_same_board_kconfig_only_preserves_complete_board_files(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root)

            def fake_cb():
                shutil.rmtree(gen_dir)
                gen_dir.mkdir()
                (gen_dir / "Kconfig.projbuild").write_text("config BOARD_ESP32_P4_FUNCTION_EV\n    bool \"updated\"\n", encoding="utf-8")

            wrapped = idf_ext._wrap_gen_bmgr_callback(fake_cb, str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "-b", "esp32_p4_function_ev", "--kconfig-only"]):
                wrapped()

            self.assertIn("updated", (gen_dir / "Kconfig.projbuild").read_text(encoding="utf-8"))
            self.assertTrue((gen_dir / "CMakeLists.txt").is_file())
            self.assertTrue((gen_dir / "idf_component.yml").is_file())
            self.assertTrue((gen_dir / "gen_board_periph_config.c").is_file())
            self.assertTrue((gen_dir / "gen_board_device_config.c").is_file())
            self.assertEqual((root / "sdkconfig").read_text(encoding="utf-8"), "OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n")

    def test_cross_board_partial_generation_restores_previous_complete_board(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root, "ESP32_P4_FUNCTION_EV")

            def fake_cb():
                shutil.rmtree(gen_dir)
                gen_dir.mkdir()
                (gen_dir / "board_manager.defaults").write_text("CONFIG_BOARD_ESP32_S31_KORVO1=y\n", encoding="utf-8")
                (gen_dir / "gen_board_periph_config.c").write_text("/* s31 periph */\n", encoding="utf-8")
                (gen_dir / "sdkconfig.bmgr_board.old").write_text("moved\n", encoding="utf-8")
                (root / "sdkconfig").unlink()

            wrapped = idf_ext._wrap_gen_bmgr_callback(fake_cb, str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "-b", "esp32_s31_korvo1", "--peripherals-only"]):
                with self.assertRaises(SystemExit) as cm:
                    wrapped()
            self.assertEqual(cm.exception.code, 1)

            self.assertEqual((gen_dir / "board_manager.defaults").read_text(encoding="utf-8"), "CONFIG_BOARD_ESP32_P4_FUNCTION_EV=y\n")
            self.assertEqual((gen_dir / "gen_board_periph_config.c").read_text(encoding="utf-8"), "/* old periph */\n")
            self.assertFalse((gen_dir / "sdkconfig.bmgr_board.old").exists())
            self.assertEqual((root / "sdkconfig").read_text(encoding="utf-8"), "OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n")

    def test_cross_board_partial_generation_removes_newly_created_sdkconfig_when_absent_originally(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root, "ESP32_P4_FUNCTION_EV")
            (root / "sdkconfig").unlink()

            def fake_cb():
                shutil.rmtree(gen_dir)
                gen_dir.mkdir()
                (gen_dir / "board_manager.defaults").write_text("CONFIG_BOARD_ESP32_S31_KORVO1=y\n", encoding="utf-8")
                (gen_dir / "gen_board_periph_config.c").write_text("/* s31 periph */\n", encoding="utf-8")
                (root / "sdkconfig").write_text("NEW-S31-SDK\n", encoding="utf-8")

            wrapped = idf_ext._wrap_gen_bmgr_callback(fake_cb, str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "-b", "esp32_s31_korvo1", "--peripherals-only"]):
                with self.assertRaises(SystemExit) as cm:
                    wrapped()
            self.assertEqual(cm.exception.code, 1)

            self.assertEqual((gen_dir / "board_manager.defaults").read_text(encoding="utf-8"), "CONFIG_BOARD_ESP32_P4_FUNCTION_EV=y\n")
            self.assertFalse((root / "sdkconfig").exists())

    def test_partial_generation_without_recreated_gen_dir_restores_backup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root)

            def fake_cb():
                shutil.rmtree(gen_dir)

            wrapped = idf_ext._wrap_gen_bmgr_callback(fake_cb, str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "-b", "esp32_p4_function_ev", "--kconfig-only"]):
                wrapped()

            self.assertTrue((gen_dir / "CMakeLists.txt").is_file())
            self.assertTrue((gen_dir / "gen_board_device_config.c").is_file())
            self.assertEqual((root / "sdkconfig").read_text(encoding="utf-8"), "OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n")

    def test_readonly_list_boards_does_not_touch_backup_or_sdkconfig(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            gen_dir = _seed_complete_board(root)

            wrapped = idf_ext._wrap_gen_bmgr_callback(lambda: "listed", str(root))
            with mock.patch.object(sys, "argv", ["idf.py", "gen-bmgr-config", "--list-boards"]):
                self.assertEqual(wrapped(), "listed")

            self.assertTrue((gen_dir / "CMakeLists.txt").is_file())
            self.assertEqual((root / "sdkconfig").read_text(encoding="utf-8"), "OLD-SDK\nCONFIG_ESP_BOARD_DEV_DISPLAY_LCD_SUPPORT=y\n")


if __name__ == "__main__":
    unittest.main()
