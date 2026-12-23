"""ui-studio golden fixture regression (POC-UI-EXPORT, ZIP→IR→C closure)."""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
CODEGEN_ROOT = REPO_ROOT / "tools" / "jsonui_codegen"
GOLDEN_DIR = CODEGEN_ROOT / "samples" / "ui_studio_golden"
GOLDEN_ZIP = GOLDEN_DIR / "golden-climate-hub-runtime.zip"
GOLDEN_SHA256 = "b0f567326522411145693a260e7cf878b23b90e813fcdecfea92fed61d8dd64e"
EXPECTED_SCREENS = {"climate_hub", "freeform_canvas", "scene_settings"}
IR_DUMP_CANDIDATES = [
    REPO_ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump",
    CODEGEN_ROOT / "host" / "build" / "jsonui_ir_dump",
]


def ir_dump() -> str | None:
    for candidate in IR_DUMP_CANDIDATES:
        if candidate.is_file():
            return str(candidate)
    return shutil.which("jsonui_ir_dump")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class GoldenFixtureTests(unittest.TestCase):
    def test_golden_zip_sha256_locked(self) -> None:
        self.assertEqual(sha256(GOLDEN_ZIP), GOLDEN_SHA256)

    def test_golden_runtime_layout(self) -> None:
        runtime = GOLDEN_DIR / "runtime"
        self.assertEqual(json.loads((runtime / "root.json").read_text())["version"], "0.1.1")
        for rel in ["constants", "styles", "templates", "screens", "flows", "images", "fontSet.json"]:
            self.assertTrue((runtime / rel).exists(), rel)
        screens = {p.stem for p in (runtime / "screens").glob("*.json")}
        self.assertEqual(screens, EXPECTED_SCREENS)
        font_set = json.loads((runtime / "fontSet.json").read_text())
        self.assertEqual(font_set["type"], "fontSet")
        self.assertEqual(font_set["fonts"][0]["src"], "NotoSansSC-Regular.subset.ttf")


class GoldenClosureTests(unittest.TestCase):
    """ZIP → safe extract → IR → C → IDF, fontSet effective, asset manifest."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)

    def test_zip_to_ir_to_c_closure(self) -> None:
        dumper = ir_dump()
        if dumper is None:
            self.skipTest("jsonui_ir_dump host binary not built; NOT a PASS")
        workdir = self.work / "import"
        env = "width=480,height=480,density=1.0,font_scale=1.0,language=zh_CN,theme=default"
        out = self.work / "export"
        command = [
            sys.executable, "-m", "jsonui_codegen", "import-runtime",
            "--archive", str(GOLDEN_ZIP),
            "--out", str(workdir), "--name", "climate",
            "--board", "esp32_p4x_function_ev", "--env", env,
            "--export-out", str(out),
        ]
        environment = {"PYTHONPATH": str(CODEGEN_ROOT), "PATH": "/usr/bin:/bin",
                       "JSONUI_IR_DUMP": dumper}
        result = subprocess.run(command, cwd=REPO_ROOT, env=environment, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)

        # manifest
        manifest = json.loads((workdir / "import-manifest.json").read_text())
        self.assertEqual(manifest["source_archive_sha256"], GOLDEN_SHA256)
        self.assertTrue(manifest["font_set"].endswith("fontSet.json"))
        self.assertGreaterEqual(manifest["asset_count"], 10)

        # IR has 3 screens
        ir = json.loads((out / "generated" / "ir.json").read_text())
        self.assertEqual(len(ir["screens"]), 3)
        self.assertEqual({s["id"] for s in ir["screens"]}, EXPECTED_SCREENS)

        # C generated
        self.assertTrue(list((out / "generated").glob("*.c")))
        # IDF project scaffold + fontSet + TTF in littlefs + asset-manifest
        self.assertTrue((out / "idf" / "CMakeLists.txt").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "fontSet.json").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "NotoSansSC-Regular.subset.ttf").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "screens" / "climate_hub.json").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "constants" / "default.json").is_file())
        self.assertTrue((out / "design" / "asset-manifest.json").is_file())
        # locked font baseline
        self.assertEqual(
            sha256(out / "idf" / "littlefs" / "NotoSansSC-Regular.subset.ttf"),
            "0f8774d017db6788a6375d8ad08eb639df6e074f330e740f77fc33acbd01992e",
        )
        # recursive source assets preserved
        self.assertTrue((out / "design" / "templates" / "metric_tile.json").is_file())
        self.assertTrue((out / "design" / "images" / "studio_placeholder.png").is_file())

    def test_repeat_export_keeps_assets_and_user(self) -> None:
        dumper = ir_dump()
        if dumper is None:
            self.skipTest("jsonui_ir_dump host binary not built; NOT a PASS")
        workdir = self.work / "import"
        out = self.work / "export"
        env = "width=480,height=480,density=1.0,font_scale=1.0,language=zh_CN,theme=default"
        environment = {"PYTHONPATH": str(CODEGEN_ROOT), "PATH": "/usr/bin:/bin",
                       "JSONUI_IR_DUMP": dumper}
        base = [
            sys.executable, "-m", "jsonui_codegen", "import-runtime",
            "--archive", str(GOLDEN_ZIP), "--name", "climate",
            "--board", "esp32_p4x_function_ev", "--env", env, "--export-out", str(out),
        ]
        first = subprocess.run(base + ["--out", str(workdir)], cwd=REPO_ROOT, env=environment,
                               capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr + first.stdout)
        # user edits
        hooks = out / "user" / "app_hooks.cpp"
        hooks.write_text(hooks.read_text() + "\n// KEEP ME\n", encoding="utf-8")
        (out / "user" / "extra_user_file.c").write_text("int keep;\n", encoding="utf-8")
        before = json.loads((out / "design" / "asset-manifest.json").read_text())
        before_sha = {a["path"]: a["sha256"] for a in before["assets"]}

        second = subprocess.run(base + ["--out", str(self.work / "import2"), "--force"],
                                cwd=REPO_ROOT, env=environment, capture_output=True, text=True)
        self.assertEqual(second.returncode, 0, second.stderr + second.stdout)
        after = json.loads((out / "design" / "asset-manifest.json").read_text())
        after_sha = {a["path"]: a["sha256"] for a in after["assets"]}
        # source assets intact + unchanged hashes
        self.assertEqual(before_sha, after_sha)
        # user/ preserved
        self.assertIn("// KEEP ME", hooks.read_text())
        self.assertEqual((out / "user" / "extra_user_file.c").read_text(), "int keep;\n")
        self.assertTrue((out / "idf" / "littlefs" / "screens" / "climate_hub.json").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "NotoSansSC-Regular.subset.ttf").is_file())


if __name__ == "__main__":
    unittest.main()
