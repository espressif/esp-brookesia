"""Tests for recursive asset copying, asset-manifest, fonts, `--force` protection."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

from jsonui_codegen.cli import main as cli_main
from jsonui_codegen.errors import CodegenError
from jsonui_codegen.export_project import export_project

REPO_ROOT = Path(__file__).resolve().parents[3]
SUPER_FONTS = REPO_ROOT / "system" / "brookesia_system_super" / "resource" / "fonts"

MINIMAL_ROOT = {"version": "0.1.1", "assets": ["screens/main.json"]}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def make_rgb_png_1x1(r: int, g: int, b: int) -> bytes:
    """Create a valid 1x1 8-bit RGB PNG with the given pixel color."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    raw = bytes([0, r, g, b])
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def make_runtime(root: Path) -> Path:
    runtime = root / "runtime"
    runtime.mkdir(parents=True)
    (runtime / "root.json").write_text(json.dumps(MINIMAL_ROOT), encoding="utf-8")
    (runtime / "screens").mkdir()
    (runtime / "screens" / "main.json").write_text(
        json.dumps({"type": "viewScreen", "id": "main", "children": []}), encoding="utf-8")
    return runtime


def export(doc: Path, out: Path, **kwargs):
    return export_project(
        doc, out, name="app", repo=REPO_ROOT, board="esp32_p4x_function_ev",
        env="width=480,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
        **kwargs,
    )


class RecursiveAssetCopyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.runtime = make_runtime(self.root)

    def _build_full_runtime(self) -> None:
        # constants/styles/templates/screens/flows/images/fontSet + nested
        (self.runtime / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["screens/main.json"]}), encoding="utf-8")
        (self.runtime / "constants").mkdir(exist_ok=True)
        (self.runtime / "constants" / "default.json").write_text(
            json.dumps({"type": "constant", "values": {"a": 1}}), encoding="utf-8")
        (self.runtime / "styles").mkdir(exist_ok=True)
        (self.runtime / "styles" / "hub.json").write_text(
            json.dumps({"type": "styleSet", "styles": {}}), encoding="utf-8")
        (self.runtime / "templates").mkdir(exist_ok=True)
        (self.runtime / "templates" / "tile.json").write_text(
            json.dumps({"type": "viewTemplate", "root": {}}), encoding="utf-8")
        (self.runtime / "screens").mkdir(exist_ok=True)
        (self.runtime / "screens" / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": []}), encoding="utf-8")
        (self.runtime / "screens" / "main.aot.json").write_text(
            json.dumps({"version": "0.1.1"}), encoding="utf-8")
        (self.runtime / "screens" / "main.sidecar.json").write_text(
            json.dumps({"meta": 1}), encoding="utf-8")
        (self.runtime / "screens" / "nested").mkdir(exist_ok=True)
        (self.runtime / "screens" / "nested" / "deep.json").write_text(
            json.dumps({"type": "viewScreen", "id": "deep", "children": []}), encoding="utf-8")
        (self.runtime / "flows").mkdir(exist_ok=True)
        (self.runtime / "flows" / "main.json").write_text(
            json.dumps({"type": "screenFlow", "id": "main"}), encoding="utf-8")
        (self.runtime / "images").mkdir(exist_ok=True)
        (self.runtime / "images" / "a.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        (self.runtime / "images" / "nested").mkdir(exist_ok=True)
        (self.runtime / "images" / "nested" / "b.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        (self.runtime / "fontSet.json").write_text(
            json.dumps({"type": "fontSet", "fonts": [
                {"id": "zh", "kind": "file", "src": "NotoSansSC-Regular.subset.ttf",
                 "languages": ["en", "zh_CN"]}
            ]}), encoding="utf-8")
        (self.runtime / "theme.json").write_text(json.dumps({"type": "theme", "id": "default"}), encoding="utf-8")
        (self.runtime / "root.aot.json").write_text(
            json.dumps({"version": "0.1.1", "screens": []}), encoding="utf-8")

    def test_recursive_copy_into_design(self) -> None:
        self._build_full_runtime()
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        design = out / "design"
        for rel in [
            "root.json", "root.aot.json", "theme.json", "fontSet.json",
            "constants/default.json", "styles/hub.json", "templates/tile.json",
            "screens/main.json", "screens/main.aot.json", "screens/main.sidecar.json",
            "screens/nested/deep.json", "flows/main.json",
            "images/a.png", "images/nested/b.png",
        ]:
            self.assertTrue((design / rel).is_file(), rel)

    def test_recursive_copy_into_littlefs(self) -> None:
        self._build_full_runtime()
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        littlefs = out / "idf" / "littlefs"
        for rel in [
            "constants/default.json", "styles/hub.json", "templates/tile.json",
            "screens/main.json", "screens/nested/deep.json", "flows/main.json",
            "images/a.png", "images/nested/b.png", "fontSet.json",
        ]:
            self.assertTrue((littlefs / rel).is_file(), rel)

    def test_asset_manifest_lists_all_relative_paths_and_hashes(self) -> None:
        self._build_full_runtime()
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        manifest = json.loads((out / "design" / "asset-manifest.json").read_text())
        self.assertEqual(manifest["schema"], "asset-manifest/1")
        entries = {a["path"]: a["sha256"] for a in manifest["assets"]}
        self.assertIn("screens/main.json", entries)
        self.assertIn("images/nested/b.png", entries)
        self.assertIn("fontSet.json", entries)
        # hashes match real bytes
        for rel, digest in entries.items():
            self.assertEqual(digest, sha256(out / "design" / rel), rel)
        # manifest does not list itself
        self.assertNotIn("asset-manifest.json", entries)


class FontResolutionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.runtime = make_runtime(self.root)

    def _write_fontset(self, src="NotoSansSC-Regular.subset.ttf") -> None:
        (self.runtime / "fontSet.json").write_text(
            json.dumps({"type": "fontSet", "fonts": [
                {"id": "zh", "kind": "file", "src": src, "languages": ["en", "zh_CN"]}
            ]}), encoding="utf-8")

    def test_font_resolved_from_system_super_fonts_and_copied(self) -> None:
        self._write_fontset()
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        # font file resolved from system/brookesia_system_super/resource/fonts
        ttf = "NotoSansSC-Regular.subset.ttf"
        self.assertTrue((out / "design" / ttf).is_file())
        self.assertTrue((out / "idf" / "littlefs" / ttf).is_file())
        self.assertEqual(sha256(out / "design" / ttf),
                         sha256(SUPER_FONTS / ttf))
        # locked baseline hash
        self.assertEqual(sha256(out / "idf" / "littlefs" / ttf),
                         "0f8774d017db6788a6375d8ad08eb639df6e074f330e740f77fc33acbd01992e")

    def test_locked_telex_baseline(self) -> None:
        self._write_fontset(src="Telex-Regular.ttf")
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        self.assertEqual(sha256(out / "idf" / "littlefs" / "Telex-Regular.ttf"),
                         "4a5868766918974d0c56d53f4c8e70eac271dc47fd47584033d2305469a1635d")

    def test_font_resolved_from_doc_parent_first(self) -> None:
        self._write_fontset(src="local.ttf")
        (self.runtime / "local.ttf").write_bytes(b"LOCALFONT")
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        self.assertEqual((out / "idf" / "littlefs" / "local.ttf").read_bytes(), b"LOCALFONT")

    def test_missing_font_fails_fast_with_path_hint(self) -> None:
        self._write_fontset(src="does-not-exist.ttf")
        out = self.root / "out"
        with self.assertRaises(CodegenError) as ctx:
            export(self.runtime / "root.json", out)
        self.assertIn("does-not-exist.ttf", str(ctx.exception))


class MaliciousFontSetTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.runtime = make_runtime(self.root)

    def _write_fontset(self, src: str) -> None:
        (self.runtime / "fontSet.json").write_text(
            json.dumps({"type": "fontSet", "fonts": [
                {"id": "evil", "kind": "file", "src": src, "languages": ["en"]}
            ]}), encoding="utf-8")

    def test_dotdot_src_rejected_and_nothing_written_outside(self) -> None:
        outside = self.root / "outside.ttf"
        outside.write_bytes(b"OUTSIDE")
        self._write_fontset("../outside.ttf")
        out = self.root / "out"
        with self.assertRaises(CodegenError) as ctx:
            export(self.runtime / "root.json", out)
        self.assertIn("outside.ttf", str(ctx.exception))
        self.assertEqual(outside.read_bytes(), b"OUTSIDE")
        self.assertFalse((out / "design" / "outside.ttf").exists())
        self.assertFalse((out / "idf" / "littlefs" / "outside.ttf").exists())

    def test_absolute_src_rejected(self) -> None:
        absolute = self.root / "abs.ttf"
        absolute.write_bytes(b"ABS")
        self._write_fontset(str(absolute))
        with self.assertRaises(CodegenError) as ctx:
            export(self.runtime / "root.json", self.root / "out")
        self.assertIn("abs.ttf", str(ctx.exception))

    def test_windows_traversal_src_rejected(self) -> None:
        self._write_fontset(r"..\escape.ttf")
        with self.assertRaises(CodegenError):
            export(self.runtime / "root.json", self.root / "out")

    def test_windows_drive_letter_src_rejected(self) -> None:
        for src in (r"C:\Windows\Fonts\evil.ttf", "D:/fonts/evil.ttf"):
            with self.subTest(src=src):
                self._write_fontset(src)
                with self.assertRaises(CodegenError) as ctx:
                    export(self.runtime / "root.json", self.root / "out")
                self.assertIn("Windows absolute path", str(ctx.exception))

    def test_windows_unc_src_rejected(self) -> None:
        for src in (r"\\server\share\evil.ttf", "//server/share/evil.ttf"):
            with self.subTest(src=src):
                self._write_fontset(src)
                with self.assertRaises(CodegenError) as ctx:
                    export(self.runtime / "root.json", self.root / "out")
                self.assertIn("Windows absolute path", str(ctx.exception))

    def test_symlink_escaping_search_dir_rejected(self) -> None:
        secret = self.root / "secret.ttf"
        secret.write_bytes(b"SECRET")
        (self.runtime / "link.ttf").symlink_to(secret)
        self._write_fontset("link.ttf")
        with self.assertRaises(CodegenError) as ctx:
            export(self.runtime / "root.json", self.root / "out")
        self.assertIn("link.ttf", str(ctx.exception))


class ForceProtectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.runtime = make_runtime(self.root)
        (self.runtime / "screens").mkdir(exist_ok=True)
        (self.runtime / "screens" / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": []}), encoding="utf-8")

    def test_output_exists_without_force_fails(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out)
        with self.assertRaises(CodegenError):
            export(self.runtime / "root.json", out)

    def test_user_never_deleted_and_user_added_preserved_and_extra(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        # user code
        hooks = out / "user" / "app_hooks.cpp"
        hooks.write_text(hooks.read_text() + "\n// MY USER CODE\n", encoding="utf-8")
        (out / "user" / "my_helper.c").write_text("int x;\n", encoding="utf-8")
        # user-added design file
        (out / "design" / "notes.txt").write_text("hand note", encoding="utf-8")
        # unknown user file
        (out / "user" / "sub").mkdir(exist_ok=True)
        (out / "user" / "sub" / "nested.txt").write_text("nested", encoding="utf-8")

        export(self.runtime / "root.json", out, force=True)

        # user/ never deleted
        self.assertTrue((out / "user" / "app_hooks.cpp").read_text().endswith("// MY USER CODE\n"))
        self.assertEqual((out / "user" / "my_helper.c").read_text(), "int x;\n")
        self.assertEqual((out / "user" / "sub" / "nested.txt").read_text(), "nested")
        # user appended content preserved
        self.assertIn("// MY USER CODE", (out / "user" / "app_hooks.cpp").read_text())
        # user-added design preserved
        self.assertEqual((out / "design" / "notes.txt").read_text(), "hand note")
        # recorded as extra
        design_report = json.loads((out / "design" / "upgrade-report.json").read_text())
        extras = set(design_report.get("extra", []))
        self.assertIn("notes.txt", extras)
        user_report = json.loads((out / "user" / "upgrade-report.json").read_text())
        user_extras = {e["file"] for e in user_report["files"] if e["status"] == "extra"}
        self.assertIn("my_helper.c", user_extras)

    def test_source_asset_updated_per_manifest_on_force(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        # source changes
        (self.runtime / "screens" / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": [], "new": True}), encoding="utf-8")
        export(self.runtime / "root.json", out, force=True)
        self.assertIn("new", (out / "design" / "screens" / "main.json").read_text())

    def _remove_main_upstream(self) -> None:
        # Keep one valid screen so codegen still succeeds; main.json is the
        # asset deleted upstream and is the subject under test.
        (self.runtime / "screens" / "other.json").write_text(
            json.dumps({"type": "viewScreen", "id": "other", "children": []}), encoding="utf-8")
        (self.runtime / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["screens/other.json"]}), encoding="utf-8")
        (self.runtime / "screens" / "main.json").unlink()

    def test_user_modified_asset_removed_upstream_preserved(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        target = out / "design" / "screens" / "main.json"
        target.write_text(target.read_text() + "\n// user edit", encoding="utf-8")
        self._remove_main_upstream()
        export(self.runtime / "root.json", out, force=True)
        # user-modified bytes survive an upstream delete
        self.assertTrue(target.is_file())
        self.assertIn("// user edit", target.read_text())
        report = json.loads((out / "design" / "upgrade-report.json").read_text())
        self.assertIn("screens/main.json", set(report.get("extra", [])))
        self.assertTrue(any(
            c["path"] == "screens/main.json" and c.get("reason") == "removed-upstream"
            for c in report.get("conflicts", [])
        ))

    def test_preserved_design_assets_synced_to_littlefs(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        # user-added design asset
        (out / "design" / "notes.txt").write_text("hand note", encoding="utf-8")
        # user-modified asset that upstream subsequently deletes
        target = out / "design" / "screens" / "main.json"
        target.write_text(target.read_text() + "\n// user edit", encoding="utf-8")
        self._remove_main_upstream()
        export(self.runtime / "root.json", out, force=True)
        littlefs = out / "idf" / "littlefs"
        self.assertEqual((littlefs / "notes.txt").read_text(), "hand note")
        self.assertTrue((littlefs / "screens" / "main.json").is_file())
        self.assertIn("// user edit", (littlefs / "screens" / "main.json").read_text())

    def test_conflict_artifact_not_synced_to_littlefs(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        target = out / "design" / "screens" / "main.json"
        local_screen = json.dumps({
            "type": "viewScreen",
            "id": "main",
            "children": [{"type": "label", "id": "title", "labelProps": {"text": "Local Title"}}],
        })
        upstream_screen = json.dumps({
            "type": "viewScreen",
            "id": "main",
            "children": [{"type": "label", "id": "title", "labelProps": {"text": "Upstream Title"}}],
        })
        target.write_text(local_screen, encoding="utf-8")
        (self.runtime / "screens" / "main.json").write_text(upstream_screen, encoding="utf-8")
        export(self.runtime / "root.json", out, force=True)
        self.assertTrue((out / "design" / "screens" / "main.json.conflict").is_file())
        littlefs_main = out / "idf" / "littlefs" / "screens" / "main.json"
        self.assertIn("Local Title", littlefs_main.read_text(encoding="utf-8"))
        self.assertFalse(
            (out / "idf" / "littlefs" / "screens" / "main.json.conflict").exists()
        )
        # Design, LittleFS, generated IR, and generated C must all match the finalized version.
        ir_text = (out / "generated" / "ir.json").read_text(encoding="utf-8")
        pages_c = (out / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
        self.assertIn("Local Title", ir_text)
        self.assertNotIn("Upstream Title", ir_text)
        self.assertIn("Local Title", pages_c)
        self.assertNotIn("Upstream Title", pages_c)

    def test_preserved_removed_asset_survives_repeat_force(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        target = out / "design" / "screens" / "main.json"
        target.write_text(target.read_text() + "\n// user edit", encoding="utf-8")
        self._remove_main_upstream()
        export(self.runtime / "root.json", out, force=True)
        export(self.runtime / "root.json", out, force=True)
        self.assertTrue(target.is_file())
        self.assertIn("// user edit", target.read_text())

    def test_unmodified_asset_removed_upstream_dropped(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        self._remove_main_upstream()
        export(self.runtime / "root.json", out, force=True)
        self.assertFalse((out / "design" / "screens" / "main.json").exists())

    def test_user_modified_source_asset_conflicts_not_silent_overwrite(self) -> None:
        out = self.root / "out"
        export(self.runtime / "root.json", out, force=True)
        target = out / "design" / "screens" / "main.json"
        user_bytes = json.dumps({
            "type": "viewScreen",
            "id": "main",
            "children": [{"type": "label", "id": "title", "labelProps": {"text": "User Edit"}}],
        })
        target.write_text(user_bytes, encoding="utf-8")  # user modifies
        # source also changes
        upstream_text = json.dumps({
            "type": "viewScreen",
            "id": "main",
            "children": [{"type": "label", "id": "title", "labelProps": {"text": "Upstream Edit"}}],
        })
        (self.runtime / "screens" / "main.json").write_text(upstream_text, encoding="utf-8")
        export(self.runtime / "root.json", out, force=True)
        # not silently overwritten: conflict artifact + report + consistent AOT output
        conflict = target.with_name(target.name + ".conflict")
        self.assertTrue(conflict.is_file())
        self.assertEqual(target.read_text(encoding="utf-8"), user_bytes)
        self.assertEqual(conflict.read_text(encoding="utf-8"), upstream_text)
        report = json.loads((out / "design" / "upgrade-report.json").read_text())
        self.assertTrue(any(c["path"].endswith("screens/main.json") for c in report.get("conflicts", [])))
        self.assertIn("User Edit", (out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertIn("User Edit", (out / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"))

        # Re-exporting with `--force` before resolving the conflict must keep
        # the user's bytes, keep `.conflict` with upstream bytes, and keep
        # reporting the conflict.
        export(self.runtime / "root.json", out, force=True)
        self.assertTrue(conflict.is_file())
        self.assertEqual(target.read_text(encoding="utf-8"), user_bytes)
        self.assertEqual(conflict.read_text(encoding="utf-8"), upstream_text)
        report2 = json.loads((out / "design" / "upgrade-report.json").read_text())
        self.assertTrue(any(c["path"].endswith("screens/main.json") for c in report2.get("conflicts", [])))

        # Once the user explicitly accepts the upstream content, the conflict clears
        # and AOT output switches to Upstream Edit.
        target.write_text(conflict.read_text(encoding="utf-8"), encoding="utf-8")
        export(self.runtime / "root.json", out, force=True)
        self.assertFalse(conflict.exists())
        report3 = json.loads((out / "design" / "upgrade-report.json").read_text())
        self.assertEqual(report3.get("conflicts", []), [])
        self.assertIn("Upstream Edit", (out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertIn("Upstream Edit", (out / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"))

    def test_upstream_new_asset_colliding_with_local_new_asset_preserves_local_and_records_conflict(self) -> None:
        out = self.root / "out_add_add"
        export(self.runtime / "root.json", out, force=True)
        # User adds a new file locally in design/ (not in previous manifest).
        local_added = out / "design" / "screens" / "extra.json"
        local_bytes = json.dumps({"type": "viewScreen", "id": "extra", "children": [], "source": "local"})
        local_added.write_text(local_bytes, encoding="utf-8")
        # Upstream also adds the same path with different content.
        upstream_bytes = json.dumps({"type": "viewScreen", "id": "extra", "children": [], "source": "upstream"})
        (self.runtime / "screens" / "extra.json").write_text(upstream_bytes, encoding="utf-8")

        export(self.runtime / "root.json", out, force=True)
        conflict = local_added.with_name(local_added.name + ".conflict")
        self.assertEqual(local_added.read_text(encoding="utf-8"), local_bytes)
        self.assertTrue(conflict.is_file())
        self.assertEqual(conflict.read_text(encoding="utf-8"), upstream_bytes)
        report1 = json.loads((out / "design" / "upgrade-report.json").read_text(encoding="utf-8"))
        self.assertTrue(
            any(c["path"] == "screens/extra.json" and c.get("reason") == "add-add"
                for c in report1.get("conflicts", []))
        )

        # Repeating `--force` must keep both local bytes and conflict record intact.
        export(self.runtime / "root.json", out, force=True)
        self.assertEqual(local_added.read_text(encoding="utf-8"), local_bytes)
        self.assertTrue(conflict.is_file())
        self.assertEqual(conflict.read_text(encoding="utf-8"), upstream_bytes)
        report2 = json.loads((out / "design" / "upgrade-report.json").read_text(encoding="utf-8"))
        self.assertTrue(
            any(c["path"] == "screens/extra.json" for c in report2.get("conflicts", []))
        )

    def test_file_vs_directory_design_collision_aborts_cleanly_preserving_previous_export(self) -> None:
        # Case A: local file `design/notes` collides with upstream directory `notes/info.json`.
        out_a = self.root / "out_file_to_dir"
        export(self.runtime / "root.json", out_a, force=True)
        (out_a / "design" / "screens" / "slot").write_text("local-file-bytes", encoding="utf-8")
        (self.runtime / "screens" / "slot").mkdir()
        (self.runtime / "screens" / "slot" / "child.json").write_text("{}", encoding="utf-8")
        with self.assertRaises(CodegenError) as ctx_a:
            export(self.runtime / "root.json", out_a, force=True)
        self.assertEqual(ctx_a.exception.code, "E204")
        self.assertEqual(
            (out_a / "design" / "screens" / "slot").read_text(encoding="utf-8"),
            "local-file-bytes",
        )

        # Case B: local nested file `design/screens/branch/user.txt` collides with upstream file `screens/branch`.
        runtime_b = make_runtime(self.root / "rt_b")
        out_b = self.root / "out_dir_to_file"
        export(runtime_b / "root.json", out_b, force=True)
        (out_b / "design" / "screens" / "branch").mkdir()
        (out_b / "design" / "screens" / "branch" / "user.txt").write_text("keep-me", encoding="utf-8")
        (runtime_b / "screens" / "branch").write_text("upstream-file", encoding="utf-8")
        with self.assertRaises(CodegenError) as ctx_b:
            export(runtime_b / "root.json", out_b, force=True)
        self.assertEqual(ctx_b.exception.code, "E204")
        self.assertEqual(
            (out_b / "design" / "screens" / "branch" / "user.txt").read_text(encoding="utf-8"),
            "keep-me",
        )

    def test_unparseable_local_conflict_aborts_and_keeps_previous_project_intact(self) -> None:
        out = self.root / "out_corrupt_conflict"
        export(self.runtime / "root.json", out, force=True)
        old_ir = (out / "generated" / "ir.json").read_text(encoding="utf-8")
        (out / "design" / "screens" / "main.json").write_text("{broken-json", encoding="utf-8")
        (self.runtime / "screens" / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": [], "v": 2}),
            encoding="utf-8",
        )
        with self.assertRaises(CodegenError) as ctx:
            export(self.runtime / "root.json", out, force=True)
        self.assertEqual(ctx.exception.code, "E201")
        self.assertEqual((out / "generated" / "ir.json").read_text(encoding="utf-8"), old_ir)
        self.assertEqual(
            (out / "design" / "screens" / "main.json").read_text(encoding="utf-8"),
            "{broken-json",
        )

    def test_sibling_referenced_screen_copied_and_reexportable(self) -> None:
        sibling_runtime = self.root / "sibling_runtime"
        sibling_runtime.mkdir()
        (sibling_runtime / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["main.json"]}), encoding="utf-8"
        )
        (sibling_runtime / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": []}), encoding="utf-8"
        )
        out = self.root / "out_sibling"
        export(sibling_runtime / "root.json", out)
        self.assertTrue((out / "design" / "main.json").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "main.json").is_file())

        # Re-exporting from the exported design/root.json must succeed standalone.
        out2 = self.root / "out_sibling_reexport"
        export(out / "design" / "root.json", out2)
        self.assertTrue((out2 / "design" / "main.json").is_file())
        self.assertTrue((out2 / "idf" / "littlefs" / "main.json").is_file())

    def test_nested_root_json_asset_copied_and_reexportable(self) -> None:
        nested_runtime = self.root / "nested_root_runtime"
        (nested_runtime / "views").mkdir(parents=True)
        (nested_runtime / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["views/root.json"]}), encoding="utf-8"
        )
        (nested_runtime / "views" / "root.json").write_text(
            json.dumps({"type": "viewScreen", "id": "main", "children": []}), encoding="utf-8"
        )
        out = self.root / "out_nested_root"
        export(nested_runtime / "root.json", out)
        self.assertTrue((out / "design" / "views" / "root.json").is_file())
        self.assertTrue((out / "idf" / "littlefs" / "views" / "root.json").is_file())
        self.assertFalse((out / "idf" / "littlefs" / "root.json").exists())

        out2 = self.root / "out_nested_root_reexport"
        export(out / "design" / "root.json", out2)
        self.assertTrue((out2 / "design" / "views" / "root.json").is_file())
        self.assertTrue((out2 / "idf" / "littlefs" / "views" / "root.json").is_file())

    def test_image_conflict_saved_ir_emit_matches_exported_pixels(self) -> None:
        blue_png = make_rgb_png_1x1(0, 0, 255)
        red_png = make_rgb_png_1x1(255, 0, 0)    # RGB565 0xf800 -> LE 0x00, 0xf8
        green_png = make_rgb_png_1x1(0, 255, 0)  # RGB565 0x07e0 -> LE 0xe0, 0x07

        rt = self.root / "img_conflict_rt"
        (rt / "images").mkdir(parents=True)
        (rt / "screens").mkdir()
        (rt / "images" / "logo.png").write_bytes(blue_png)
        (rt / "images" / "index.json").write_text(
            json.dumps({
                "type": "imageSet",
                "images": [{"id": "logo", "src": "logo.png", "width": 1, "height": 1}],
            }),
            encoding="utf-8",
        )
        (rt / "screens" / "main.json").write_text(
            json.dumps({
                "type": "viewScreen",
                "id": "main",
                "children": [{"type": "image", "id": "pic", "imageProps": {"src": "${image.logo}"}}],
            }),
            encoding="utf-8",
        )
        (rt / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["images/index.json", "screens/main.json"]}),
            encoding="utf-8",
        )

        # Clean repeatability check across two distinct output directories.
        rep1 = self.root / "img_rep_1"
        rep2 = self.root / "img_rep_2"
        export(rt / "root.json", rep1)
        export(rt / "root.json", rep2)
        self.assertEqual(
            (rep1 / "export-manifest.json").read_text(encoding="utf-8"),
            (rep2 / "export-manifest.json").read_text(encoding="utf-8"),
        )

        out = self.root / "img_conflict_out"
        export(rt / "root.json", out)
        # Local edit -> RED; upstream change -> GREEN.
        (out / "design" / "images" / "logo.png").write_bytes(red_png)
        (rt / "images" / "logo.png").write_bytes(green_png)
        export(rt / "root.json", out, force=True)

        self.assertEqual((out / "design" / "images" / "logo.png").read_bytes(), red_png)
        self.assertEqual((out / "design" / "images" / "logo.png.conflict").read_bytes(), green_png)
        self.assertEqual((out / "idf" / "littlefs" / "images" / "logo.png").read_bytes(), red_png)

        exported_images_c = (out / "generated" / "jsonui_app_images.c").read_text(encoding="utf-8")
        self.assertIn("0x00, 0xf8", exported_images_c)
        self.assertNotIn("0xe0, 0x07", exported_images_c)

        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertEqual(ir["images"][0]["src"], "../design/images/logo.png")
        self.assertNotIn(str(rt.resolve()), ir["images"][0]["src"])

        # Re-emitting C from the saved ir.json via `emit --ir` must emit the exact
        # same finalized RED pixels (0xf800), not upstream GREEN (0x07e0).
        reemit_dir = self.root / "reemit_from_ir"
        rc = cli_main([
            "emit",
            "--ir", str(out / "generated" / "ir.json"),
            "--out", str(reemit_dir),
            "--name", "app",
        ])
        self.assertEqual(rc, 0)
        reemitted_images_c = (reemit_dir / "jsonui_app_images.c").read_text(encoding="utf-8")
        self.assertEqual(reemitted_images_c, exported_images_c)
        self.assertIn("0x00, 0xf8", reemitted_images_c)
        self.assertNotIn("0xe0, 0x07", reemitted_images_c)

        # Rebuilding from the same saved ir.json with `--doc <upstream>` must ALSO
        # resolve image assets relative to ir.json (finalized RED 0xf800, not upstream
        # GREEN 0x07e0) while still loading AOT annotations from `--doc`.
        (rt / "root.aot.json").write_text(
            json.dumps({"screens": {"main": {"prewarm": True}}}),
            encoding="utf-8",
        )
        rebuild_dir = self.root / "rebuild_from_ir_with_upstream_doc"
        rc_build = cli_main([
            "build",
            "--doc", str(rt / "root.json"),
            "--ir", str(out / "generated" / "ir.json"),
            "--out", str(rebuild_dir),
            "--name", "app",
        ])
        self.assertEqual(rc_build, 0)
        rebuilt_images_c = (rebuild_dir / "jsonui_app_images.c").read_text(encoding="utf-8")
        self.assertEqual(rebuilt_images_c, exported_images_c)
        self.assertIn("0x00, 0xf8", rebuilt_images_c)
        self.assertNotIn("0xe0, 0x07", rebuilt_images_c)
        rebuilt_init_c = (rebuild_dir / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"main", "/main", main_page_create, false, true,', rebuilt_init_c)

    def test_custom_doc_filename_preserves_doc_sidecar_and_override_order(self) -> None:
        rt = self.root / "custom_doc_rt"
        (rt / "images").mkdir(parents=True)
        (rt / "images" / "logo.png").write_bytes(make_rgb_png_1x1(255, 0, 0))
        (rt / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "imageSet",
                        "images": [{"id": "logo", "src": "images/logo.png", "width": 1, "height": 1}],
                    },
                    {
                        "type": "viewScreen",
                        "id": "card",
                        "children": [
                            {"type": "label", "id": "title", "labelProps": {"text": "Greeting"}},
                            {"type": "image", "id": "pic", "imageProps": {"src": "${image.logo}"}},
                        ],
                    },
                    {
                        "type": "viewScreen",
                        "id": "detail",
                        "children": [],
                    },
                ],
            }),
            encoding="utf-8",
        )
        # Document-level sidecar for dashboard.json
        (rt / "dashboard.aot.json").write_text(
            json.dumps({
                "screens": {
                    "card": {"prewarm": True},
                    "detail": {"prewarm": True},
                },
                "preload": {"images": {"logo": "eager"}},
                "i18n": {
                    "languages": ["en", "zh"],
                    "default": "en",
                    "texts": {"Greeting": {"en": "Hello", "zh": "你好"}},
                },
            }),
            encoding="utf-8",
        )
        # Per-screen sidecar overrides document-level sidecar for `detail`.
        (rt / "detail.aot.json").write_text(
            json.dumps({"prewarm": False}), encoding="utf-8"
        )
        # Unrelated root.aot.json in the same dir must NOT clobber dashboard.aot.json.
        (rt / "root.aot.json").write_text(
            json.dumps({"screens": {"card": {"prewarm": False}}}), encoding="utf-8"
        )

        out = self.root / "custom_doc_out"
        export(rt / "dashboard.json", out)

        self.assertTrue((out / "design" / "root.aot.json").is_file())
        self.assertTrue((out / "design" / "detail.aot.json").is_file())
        self.assertFalse((out / "design" / "dashboard.aot.json").exists())

        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(ir["sidecar"]["screens"]["card"]["prewarm"])
        self.assertFalse(ir["sidecar"]["screens"]["detail"]["prewarm"])
        self.assertEqual(ir["sidecar"]["preload"]["images"]["logo"], "eager")
        self.assertIn("Greeting", ir["sidecar"]["i18n"]["texts"])

        init_c = (out / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        pages_c = (out / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
        self.assertIn("app_i18n_languages", init_c)
        self.assertIn("jsonui_i18n_bind(", pages_c)
        self.assertIn('jsonui_image_register("logo", &jsonui_image_logo);', init_c)
        self.assertIn('{"card", "/card", card_page_create, false, true, false,', init_c)
        self.assertIn('{"detail", "/detail", detail_page_create, false, false, false,', init_c)

        # Re-export from published design/root.json must preserve identical semantics.
        out2 = self.root / "custom_doc_reexport"
        export(out / "design" / "root.json", out2)
        ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertEqual(ir2["sidecar"], ir["sidecar"])
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            init_c,
        )
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"),
            pages_c,
        )

    def test_custom_doc_sidecar_conflict_uses_finalized_sidecar(self) -> None:
        rt = self.root / "custom_conflict_rt"
        rt.mkdir(parents=True)
        (rt / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [{"type": "viewScreen", "id": "card", "children": []}],
            }),
            encoding="utf-8",
        )
        (rt / "dashboard.aot.json").write_text(
            json.dumps({"screens": {"card": {"prewarm": False}}}), encoding="utf-8"
        )
        out = self.root / "custom_conflict_out"
        export(rt / "dashboard.json", out)

        # User edits design/root.aot.json locally; upstream also edits dashboard.aot.json.
        (out / "design" / "root.aot.json").write_text(
            json.dumps({"screens": {"card": {"prewarm": True}}}), encoding="utf-8"
        )
        (rt / "dashboard.aot.json").write_text(
            json.dumps({"screens": {"card": {"prewarm": False, "note": "upstream"}}}),
            encoding="utf-8",
        )
        export(rt / "dashboard.json", out, force=True)

        self.assertTrue((out / "design" / "root.aot.json.conflict").is_file())
        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(ir["sidecar"]["screens"]["card"]["prewarm"])
        init_c = (out / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"card", "/card", card_page_create, false, true, false,', init_c)

    def test_shared_external_screen_and_images_direct_export_and_reexport(self) -> None:
        proj = self.root / "shared_proj"
        (proj / "shared" / "images").mkdir(parents=True)
        (proj / "app_a").mkdir()
        (proj / "app_b").mkdir()

        red_png = make_rgb_png_1x1(255, 0, 0)
        (proj / "shared" / "images" / "logo.png").write_bytes(red_png)
        (proj / "shared" / "images" / "index.json").write_text(
            json.dumps({
                "type": "imageSet",
                "images": [{"id": "logo", "src": "logo.png", "width": 1, "height": 1}],
            }),
            encoding="utf-8",
        )
        (proj / "shared" / "main.json").write_text(
            json.dumps({
                "type": "viewScreen",
                "id": "shared_home",
                "children": [
                    {"type": "label", "id": "title", "labelProps": {"text": "Shared Screen"}},
                ],
            }),
            encoding="utf-8",
        )
        (proj / "app_a" / "root.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": ["../shared/images/index.json", "../shared/main.json"],
            }),
            encoding="utf-8",
        )
        (proj / "app_b" / "root.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": ["../shared/main.json"],
            }),
            encoding="utf-8",
        )

        out_a = self.root / "out_shared_a"
        out_b = self.root / "out_shared_b"
        export(proj / "app_a" / "root.json", out_a)
        export(proj / "app_b" / "root.json", out_b)

        pages_a = (out_a / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
        pages_b = (out_b / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
        images_a = (out_a / "generated" / "jsonui_app_images.c").read_text(encoding="utf-8")
        self.assertIn("Shared Screen", pages_a)
        self.assertIn("Shared Screen", pages_b)
        self.assertIn("0x00, 0xf8", images_a)

        # Published design/root.json must not contain escaping `..` paths.
        design_root_a = json.loads((out_a / "design" / "root.json").read_text(encoding="utf-8"))
        for asset in design_root_a["assets"]:
            self.assertNotIn("..", asset)

        # Re-exporting from published design/root.json must succeed standalone with identical C.
        out_a2 = self.root / "out_shared_a_reexport"
        out_b2 = self.root / "out_shared_b_reexport"
        export(out_a / "design" / "root.json", out_a2)
        export(out_b / "design" / "root.json", out_b2)
        self.assertEqual(
            (out_a2 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"),
            pages_a,
        )
        self.assertEqual(
            (out_a2 / "generated" / "jsonui_app_images.c").read_text(encoding="utf-8"),
            images_a,
        )
        self.assertEqual(
            (out_b2 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"),
            pages_b,
        )

        # Re-emitting from saved ir.json must also produce identical images C.
        reemit_a = self.root / "reemit_shared_a"
        self.assertEqual(
            cli_main([
                "emit",
                "--ir", str(out_a / "generated" / "ir.json"),
                "--out", str(reemit_a),
                "--name", "app",
            ]),
            0,
        )
        self.assertEqual(
            (reemit_a / "jsonui_app_images.c").read_text(encoding="utf-8"),
            images_a,
        )

    def test_confined_export_still_rejects_parent_shared_reference(self) -> None:
        proj = self.root / "confined_shared_proj"
        (proj / "shared").mkdir(parents=True)
        (proj / "app_a").mkdir()
        (proj / "shared" / "main.json").write_text(
            json.dumps({"type": "viewScreen", "id": "shared_home", "children": []}),
            encoding="utf-8",
        )
        (proj / "app_a" / "root.json").write_text(
            json.dumps({"version": "0.1.1", "assets": ["../shared/main.json"]}),
            encoding="utf-8",
        )
        with self.assertRaises(CodegenError) as ctx:
            export(
                proj / "app_a" / "root.json",
                self.root / "out_confined_escape",
                _confinement_roots=[proj / "app_a"],
            )
        self.assertEqual(ctx.exception.code, "E304")

    def test_custom_doc_filename_preserves_root_screen_id_override(self) -> None:
        rt = self.root / "custom_doc_root_screen_rt"
        rt.mkdir(parents=True)
        (rt / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "root",
                        "children": [
                            {"type": "label", "id": "lbl", "labelProps": {"text": "Root Screen"}},
                        ],
                    },
                    {
                        "type": "viewScreen",
                        "id": "detail",
                        "children": [
                            {"type": "label", "id": "dlbl", "labelProps": {"text": "Detail"}},
                        ],
                    },
                ],
            }),
            encoding="utf-8",
        )
        # Document sidecar sets root.prewarm=false; sibling per-screen root.aot.json
        # overrides root.prewarm=true (supported override order).
        (rt / "dashboard.aot.json").write_text(
            json.dumps({
                "screens": {
                    "root": {"prewarm": False},
                    "detail": {"prewarm": True},
                },
                "i18n": {
                    "default": "en",
                    "languages": ["en", "zh"],
                    "texts": {"Root Screen": {"en": "Root Screen", "zh": "主屏"}},
                },
            }),
            encoding="utf-8",
        )
        (rt / "root.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )

        out1 = self.root / "custom_doc_root_screen_out1"
        export(rt / "dashboard.json", out1)
        ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(ir1["sidecar"]["screens"]["root"]["prewarm"])
        self.assertTrue(ir1["sidecar"]["screens"]["detail"]["prewarm"])
        self.assertNotIn("screens", ir1["sidecar"]["screens"]["root"])
        self.assertNotIn("i18n", ir1["sidecar"]["screens"]["root"])
        self.assertIn("Root Screen", ir1["sidecar"]["i18n"]["texts"])
        init1 = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"root", "/root", root_page_create, false, true,', init1)
        self.assertIn('{"detail", "/detail", detail_page_create, false, true,', init1)

        # Re-exporting from finalized design/root.json must preserve identical semantics.
        out2 = self.root / "custom_doc_root_screen_out2"
        export(out1 / "design" / "root.json", out2)
        ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(ir2["sidecar"]["screens"]["root"]["prewarm"])
        self.assertTrue(ir2["sidecar"]["screens"]["detail"]["prewarm"])
        self.assertNotIn("screens", ir2["sidecar"]["screens"]["root"])
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            init1,
        )

    def test_local_and_shared_external_mapping_collision_both_orders(self) -> None:
        for order_name, assets in (
            ("local_first", ["_external/up1/shared/main.json", "../shared/main.json"]),
            ("shared_first", ["../shared/main.json", "_external/up1/shared/main.json"]),
        ):
            with self.subTest(order=order_name):
                proj = self.root / f"collision_proj_{order_name}"
                (proj / "shared").mkdir(parents=True)
                (proj / "app" / "_external" / "up1" / "shared").mkdir(parents=True)
                (proj / "shared" / "main.json").write_text(
                    json.dumps({
                        "type": "viewScreen",
                        "id": "shared_screen",
                        "children": [
                            {"type": "label", "id": "slbl", "labelProps": {"text": "Shared Screen"}},
                        ],
                    }),
                    encoding="utf-8",
                )
                (proj / "app" / "_external" / "up1" / "shared" / "main.json").write_text(
                    json.dumps({
                        "type": "viewScreen",
                        "id": "local_screen",
                        "children": [
                            {"type": "label", "id": "llbl", "labelProps": {"text": "Local Screen"}},
                        ],
                    }),
                    encoding="utf-8",
                )
                (proj / "app" / "root.json").write_text(
                    json.dumps({"version": "0.1.1", "assets": assets}),
                    encoding="utf-8",
                )

                out1 = self.root / f"collision_out1_{order_name}"
                export(proj / "app" / "root.json", out1)
                ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                screen_ids1 = {screen["id"] for screen in ir1["screens"]}
                self.assertEqual(screen_ids1, {"local_screen", "shared_screen"})

                design_root = json.loads((out1 / "design" / "root.json").read_text(encoding="utf-8"))
                self.assertEqual(len(set(design_root["assets"])), 2)
                for ref in design_root["assets"]:
                    self.assertNotIn("..", ref)

                pages1 = (out1 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
                self.assertIn("Local Screen", pages1)
                self.assertIn("Shared Screen", pages1)

                # Re-exporting from finalized design/root.json must preserve both screens identically.
                out2 = self.root / f"collision_out2_{order_name}"
                export(out1 / "design" / "root.json", out2)
                ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
                screen_ids2 = {screen["id"] for screen in ir2["screens"]}
                self.assertEqual(screen_ids2, {"local_screen", "shared_screen"})
                self.assertEqual(
                    (out2 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"),
                    pages1,
                )

    def test_custom_doc_preserves_root_screen_sidecar_for_non_json_screen_asset(self) -> None:
        """Non-.json referenced screen assets (e.g. screen.screen, root.screen) preserve root.aot.json."""
        for asset_name in ("screen.screen", "root.screen"):
            with self.subTest(asset=asset_name):
                tag = asset_name.replace(".", "_")
                proj = self.root / f"non_json_root_screen_{tag}"
                proj.mkdir()
                (proj / asset_name).write_text(
                    json.dumps({
                        "type": "viewScreen",
                        "id": "root",
                        "children": [
                            {"type": "label", "id": "lbl", "labelProps": {"text": "Root Screen"}},
                        ],
                    }),
                    encoding="utf-8",
                )
                (proj / "dashboard.json").write_text(
                    json.dumps({"version": "0.1.1", "assets": [asset_name]}),
                    encoding="utf-8",
                )
                (proj / "root.aot.json").write_text(
                    json.dumps({"prewarm": True}),
                    encoding="utf-8",
                )

                # Direct build must see prewarm=True on screen "root".
                direct_out = self.root / f"non_json_direct_build_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(proj / "dashboard.json"),
                        "--out", str(direct_out),
                        "--name", "app",
                    ]),
                    0,
                )
                direct_ir_data = json.loads((direct_out / "ir.json").read_text(encoding="utf-8"))
                self.assertTrue(direct_ir_data["sidecar"]["screens"]["root"]["prewarm"])
                direct_init_c = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertIn('{"root", "/root", root_page_create, false, true, false,', direct_init_c)

                # Export + re-export from design/root.json must match direct build.
                out1 = self.root / f"non_json_export1_{tag}"
                export(proj / "dashboard.json", out1)
                ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                self.assertTrue(ir1["sidecar"]["screens"]["root"]["prewarm"])
                self.assertTrue((out1 / "design" / asset_name).is_file())
                self.assertFalse((out1 / "design" / "_external").exists())
                init1_c = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertIn('{"root", "/root", root_page_create, false, true, false,', init1_c)

                out2 = self.root / f"non_json_export2_{tag}"
                export(out1 / "design" / "root.json", out2)
                ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
                self.assertTrue(ir2["sidecar"]["screens"]["root"]["prewarm"])
                self.assertEqual(
                    (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    init1_c,
                )

    def test_custom_doc_root_override_preserves_other_screens_with_scalar_metadata(self) -> None:
        """Merging root.aot.json into unwrapped <doc>.aot.json with scalar metadata keeps sibling screens."""
        proj = self.root / "scalar_meta_doc_sidecar"
        proj.mkdir()
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "root",
                        "children": [{"type": "label", "id": "r", "labelProps": {"text": "Root"}}],
                    },
                    {
                        "type": "viewScreen",
                        "id": "home",
                        "children": [{"type": "label", "id": "h", "labelProps": {"text": "Home"}}],
                    },
                    {
                        "type": "viewScreen",
                        "id": "dashboard",
                        "children": [{"type": "label", "id": "d", "labelProps": {"text": "Dash"}}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        # Unwrapped document sidecar with scalar metadata ("version") plus per-screen dicts.
        (proj / "dashboard.aot.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "home": {"prewarm": True},
                "dashboard": {"prewarm": False},
                "root": {"prewarm": False, "strategy": "static"},
            }),
            encoding="utf-8",
        )
        (proj / "root.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )

        direct_out = self.root / "scalar_meta_direct_build"
        self.assertEqual(
            cli_main([
                "build",
                "--doc", str(proj / "dashboard.json"),
                "--out", str(direct_out),
                "--name", "app",
            ]),
            0,
        )
        direct_ir_data = json.loads((direct_out / "ir.json").read_text(encoding="utf-8"))
        direct_screens = direct_ir_data["sidecar"]["screens"]
        self.assertTrue(direct_screens["home"]["prewarm"])
        self.assertFalse(direct_screens["dashboard"]["prewarm"])
        self.assertTrue(direct_screens["root"]["prewarm"])
        self.assertEqual(direct_screens["root"]["strategy"], "static")

        out1 = self.root / "scalar_meta_export1"
        export(proj / "dashboard.json", out1)
        ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertEqual(ir1["sidecar"]["screens"], direct_screens)
        self.assertFalse((out1 / "design" / "dashboard.aot.json").exists())
        init1_c = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"home", "/home", home_page_create, false, true, false,', init1_c)
        self.assertIn('{"root", "/root", root_page_create, false, true, false,', init1_c)
        self.assertIn('{"dashboard", "/dashboard", dashboard_page_create, false, false, false,', init1_c)

        out2 = self.root / "scalar_meta_export2"
        export(out1 / "design" / "root.json", out2)
        ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertEqual(ir2["sidecar"]["screens"], direct_screens)
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            init1_c,
        )

    def test_external_and_local_ancestor_and_directory_prefix_collisions(self) -> None:
        """File-vs-directory prefix collisions between local and external assets never fail or clobber."""
        cases = (
            (
                "local_file_is_external_dir",
                "_external/up1/shared/card.json",
                "../shared/card.json/detail.json",
            ),
            (
                "local_dir_is_external_file",
                "_external/up1/shared/card.json/detail.json",
                "../shared/card.json",
            ),
        )
        for case_name, local_rel, external_rel in cases:
            layouts: dict[str, set[str]] = {}
            for order_name, assets in (
                ("local_first", [local_rel, external_rel]),
                ("shared_first", [external_rel, local_rel]),
            ):
                with self.subTest(case=case_name, order=order_name):
                    proj = self.root / f"prefix_{case_name}_{order_name}"
                    app_dir = proj / "app"
                    local_file = app_dir / local_rel
                    external_file = (app_dir / external_rel).resolve()
                    local_file.parent.mkdir(parents=True, exist_ok=True)
                    external_file.parent.mkdir(parents=True, exist_ok=True)
                    local_file.write_text(
                        json.dumps({
                            "type": "viewScreen",
                            "id": "local_screen",
                            "children": [
                                {"type": "label", "id": "llbl", "labelProps": {"text": "Local Prefix"}},
                            ],
                        }),
                        encoding="utf-8",
                    )
                    external_file.write_text(
                        json.dumps({
                            "type": "viewScreen",
                            "id": "shared_screen",
                            "children": [
                                {"type": "label", "id": "slbl", "labelProps": {"text": "Shared Prefix"}},
                            ],
                        }),
                        encoding="utf-8",
                    )
                    (app_dir / "root.json").write_text(
                        json.dumps({"version": "0.1.1", "assets": assets}),
                        encoding="utf-8",
                    )

                    # Direct build succeeds with both screens.
                    direct_out = self.root / f"prefix_direct_{case_name}_{order_name}"
                    self.assertEqual(
                        cli_main(["build", "--doc", str(app_dir / "root.json"), "--out", str(direct_out)]),
                        0,
                    )
                    direct_ids = {
                        s["id"]
                        for s in json.loads((direct_out / "ir.json").read_text(encoding="utf-8"))["screens"]
                    }
                    self.assertEqual(direct_ids, {"local_screen", "shared_screen"})

                    # Export succeeds in both asset orders with identical layout.
                    out1 = self.root / f"prefix_out1_{case_name}_{order_name}"
                    export(app_dir / "root.json", out1)
                    ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                    self.assertEqual(
                        {s["id"] for s in ir1["screens"]},
                        {"local_screen", "shared_screen"},
                    )
                    design_root = json.loads((out1 / "design" / "root.json").read_text(encoding="utf-8"))
                    layouts[order_name] = set(design_root["assets"])
                    self.assertEqual(len(layouts[order_name]), 2)
                    for ref in design_root["assets"]:
                        self.assertNotIn("..", ref)

                    pages1 = (out1 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8")
                    self.assertIn("Local Prefix", pages1)
                    self.assertIn("Shared Prefix", pages1)

                    # Re-export from finalized design/root.json stays identical.
                    out2 = self.root / f"prefix_out2_{case_name}_{order_name}"
                    export(out1 / "design" / "root.json", out2)
                    ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
                    self.assertEqual(
                        {s["id"] for s in ir2["screens"]},
                        {"local_screen", "shared_screen"},
                    )
                    self.assertEqual(
                        (out2 / "generated" / "jsonui_app_pages.c").read_text(encoding="utf-8"),
                        pages1,
                    )
            self.assertEqual(layouts["local_first"], layouts["shared_first"])

    def test_custom_doc_object_only_screen_sidecar_preserves_staged_config(self) -> None:
        """Object-only <doc>.aot.json (e.g. {'stage': {...}}) applies to matching <doc_stem> screen."""
        for with_root_override in (False, True):
            with self.subTest(with_root_override=with_root_override):
                tag = "with_root" if with_root_override else "solo"
                proj = self.root / f"object_only_sidecar_{tag}"
                proj.mkdir()
                assets = [
                    {
                        "type": "viewScreen",
                        "id": "dashboard",
                        "children": [
                            {"type": "label", "id": "lbl", "labelProps": {"text": "Dash"}},
                        ],
                    },
                ]
                if with_root_override:
                    assets.append({
                        "type": "viewScreen",
                        "id": "root",
                        "children": [
                            {"type": "label", "id": "rlbl", "labelProps": {"text": "Root"}},
                        ],
                    })
                    (proj / "root.aot.json").write_text(
                        json.dumps({"prewarm": True}),
                        encoding="utf-8",
                    )
                (proj / "dashboard.json").write_text(
                    json.dumps({"version": "0.1.1", "assets": assets}),
                    encoding="utf-8",
                )
                (proj / "dashboard.aot.json").write_text(
                    json.dumps({"stage": {"budget_us": 1200, "interval_ms": 24}}),
                    encoding="utf-8",
                )

                # Direct build must emit staged creation descriptor with 1200 us / 24 ms.
                direct_out = self.root / f"object_only_direct_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(proj / "dashboard.json"),
                        "--out", str(direct_out),
                        "--name", "app",
                    ]),
                    0,
                )
                direct_ir = json.loads((direct_out / "ir.json").read_text(encoding="utf-8"))
                direct_init_c = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
                expected_desc = (
                    '{"dashboard", "/dashboard", dashboard_page_create, false, false, true, 1200, 24,'
                )
                self.assertEqual(
                    direct_ir["sidecar"]["screens"]["dashboard"],
                    {"stage": {"budget_us": 1200, "interval_ms": 24}},
                )
                self.assertIn(expected_desc, direct_init_c)
                if with_root_override:
                    self.assertTrue(direct_ir["sidecar"]["screens"]["root"]["prewarm"])

                # Initial export must match direct build.
                out1 = self.root / f"object_only_export1_{tag}"
                export(proj / "dashboard.json", out1)
                ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                init1_c = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertTrue((out1 / "design" / "dashboard.aot.json").is_file())
                self.assertEqual(
                    ir1["sidecar"]["screens"]["dashboard"],
                    direct_ir["sidecar"]["screens"]["dashboard"],
                )
                self.assertIn(expected_desc, init1_c)
                self.assertEqual(init1_c, direct_init_c)
                if with_root_override:
                    self.assertTrue(ir1["sidecar"]["screens"]["root"]["prewarm"])

                # Re-export from finalized design/root.json must remain identical.
                out2 = self.root / f"object_only_export2_{tag}"
                export(out1 / "design" / "root.json", out2)
                ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
                self.assertEqual(ir2["sidecar"]["screens"], ir1["sidecar"]["screens"])
                self.assertEqual(
                    (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    init1_c,
                )

    def test_design_stager_prefix_index_handles_many_files_in_linear_time(self) -> None:
        """_DesignStager prefix index preserves O(depth) conflict checks for large asset trees."""
        from jsonui_codegen.export_project import _DesignStager

        doc_dir = self.root / "stager_perf_doc"
        design_dir = self.root / "stager_perf_design"
        sub_dir = doc_dir / "custom_styles"
        sub_dir.mkdir(parents=True)
        design_dir.mkdir(parents=True)

        stager = _DesignStager(doc_dir, design_dir)
        files: list[Path] = []
        for idx in range(1200):
            f = sub_dir / f"style_{idx:04d}.json"
            f.write_text('{"type": "styleSet", "styles": []}\n', encoding="utf-8")
            files.append(f)

        for f in files:
            stager.stage(f, doc_dir, label=f.name)

        self.assertEqual(len(stager.staged_sources), 1200)
        self.assertIn(Path("custom_styles"), stager.staged_dirs)
        # Directory-occupied path must report a conflict in O(1).
        self.assertIsNotNone(
            stager._staged_conflict_reason(Path("custom_styles"), doc_dir / "other.json")
        )
        # File-as-ancestor path must report a conflict in O(depth).
        self.assertIsNotNone(
            stager._staged_conflict_reason(
                Path("custom_styles/style_0000.json/child.json"),
                doc_dir / "other.json",
            )
        )

    def test_custom_doc_literal_and_constant_screen_id_prewarm_and_stage(self) -> None:
        """Custom doc sidecar matches direct build for literal & ${constant.*} IDs across prewarm & stage."""
        shapes = (
            (
                "prewarm",
                {"prewarm": True},
                '{"dashboard", "/dashboard", dashboard_page_create, false, true, false, 2000, 16,',
            ),
            (
                "stage",
                {"stage": {"budget_us": 1200, "interval_ms": 24}},
                '{"dashboard", "/dashboard", dashboard_page_create, false, false, true, 1200, 24,',
            ),
        )
        for id_mode, screen_id_expr in (
            ("literal", "dashboard"),
            ("constant", "${constant.screen_id}"),
        ):
            for shape_name, sidecar_payload, expected_desc in shapes:
                with self.subTest(id_mode=id_mode, shape=shape_name):
                    tag = f"{id_mode}_{shape_name}"
                    proj = self.root / f"const_id_doc_{tag}"
                    proj.mkdir()
                    assets: list[dict] = []
                    if id_mode == "constant":
                        assets.append({
                            "type": "constant",
                            "data": {"screen_id": "dashboard"},
                        })
                    assets.append({
                        "type": "viewScreen",
                        "id": screen_id_expr,
                        "children": [
                            {"type": "label", "id": "lbl", "labelProps": {"text": "Dash"}},
                        ],
                    })
                    (proj / "dashboard.json").write_text(
                        json.dumps({"version": "0.1.1", "assets": assets}),
                        encoding="utf-8",
                    )
                    (proj / "dashboard.aot.json").write_text(
                        json.dumps(sidecar_payload),
                        encoding="utf-8",
                    )

                    direct_out = self.root / f"const_id_direct_{tag}"
                    self.assertEqual(
                        cli_main([
                            "build",
                            "--doc", str(proj / "dashboard.json"),
                            "--out", str(direct_out),
                            "--name", "app",
                        ]),
                        0,
                    )
                    direct_ir = json.loads((direct_out / "ir.json").read_text(encoding="utf-8"))
                    direct_init_c = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
                    self.assertIn(expected_desc, direct_init_c)
                    self.assertEqual(
                        direct_ir["sidecar"]["screens"]["dashboard"],
                        sidecar_payload,
                    )

                    out1 = self.root / f"const_id_export1_{tag}"
                    export(proj / "dashboard.json", out1)
                    ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                    init1_c = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
                    self.assertTrue((out1 / "design" / "dashboard.aot.json").is_file())
                    self.assertEqual(
                        ir1["sidecar"]["screens"]["dashboard"],
                        sidecar_payload,
                    )
                    self.assertEqual(init1_c, direct_init_c)

                    out2 = self.root / f"const_id_export2_{tag}"
                    export(out1 / "design" / "root.json", out2)
                    ir2 = json.loads((out2 / "generated" / "ir.json").read_text(encoding="utf-8"))
                    self.assertEqual(ir2["sidecar"]["screens"], ir1["sidecar"]["screens"])
                    self.assertEqual(
                        (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                        direct_init_c,
                    )

    def test_custom_doc_constant_root_screen_id_preserves_root_sidecar(self) -> None:
        """Constant-interpolated screen ID resolving to 'root' still merges root.aot.json."""
        proj = self.root / "const_root_id_doc"
        proj.mkdir()
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {"type": "constant", "data": {"root_id": "root"}},
                    {
                        "type": "viewScreen",
                        "id": "${constant.root_id}",
                        "children": [
                            {"type": "label", "id": "lbl", "labelProps": {"text": "Root"}},
                        ],
                    },
                ],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.aot.json").write_text(
            json.dumps({"screens": {"root": {"prewarm": False}}}),
            encoding="utf-8",
        )
        (proj / "root.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )

        direct_out = self.root / "const_root_direct"
        self.assertEqual(
            cli_main([
                "build",
                "--doc", str(proj / "dashboard.json"),
                "--out", str(direct_out),
                "--name", "app",
            ]),
            0,
        )
        direct_init_c = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"root", "/root", root_page_create, false, true, false,', direct_init_c)

        out1 = self.root / "const_root_export1"
        export(proj / "dashboard.json", out1)
        init1_c = (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertEqual(init1_c, direct_init_c)

        out2 = self.root / "const_root_export2"
        export(out1 / "design" / "root.json", out2)
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            direct_init_c,
        )

    def test_custom_doc_variant_cross_env_reexport_and_force_local_variant_edit(self) -> None:
        """Custom doc sidecars survive cross-env re-export and --force local variant edits."""
        proj = self.root / "variant_sidecar_proj"
        (proj / "screens").mkdir(parents=True)
        (proj / "screens" / "dashboard.json").write_text(
            json.dumps({
                "type": "viewScreen",
                "id": "dashboard",
                "children": [{"type": "label", "id": "dlbl", "labelProps": {"text": "Dash FR"}}],
            }),
            encoding="utf-8",
        )
        (proj / "screens" / "root.json").write_text(
            json.dumps({
                "type": "viewScreen",
                "id": "root",
                "children": [{"type": "label", "id": "rlbl", "labelProps": {"text": "Root FR"}}],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "main",
                        "children": [{"type": "label", "id": "mlbl", "labelProps": {"text": "Main"}}],
                    },
                ],
                "variants": [
                    {
                        "when": '${expr(${env.language} == "fr")}',
                        "assets": ["screens/dashboard.json", "screens/root.json"],
                    },
                ],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )
        (proj / "root.aot.json").write_text(
            json.dumps({"stage": {"budget_us": 1200, "interval_ms": 24}}),
            encoding="utf-8",
        )

        env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"
        expected_dash = '{"dashboard", "/dashboard", dashboard_page_create, false, true, false, 2000, 16,'
        expected_root = '{"root", "/root", root_page_create, false, false, true, 1200, 24,'

        # Direct French build baseline.
        direct_fr = self.root / "variant_direct_fr"
        self.assertEqual(
            cli_main([
                "build",
                "--doc", str(proj / "dashboard.json"),
                "--out", str(direct_fr),
                "--name", "app",
                "--env", env_fr,
            ]),
            0,
        )
        direct_fr_init = (direct_fr / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn(expected_dash, direct_fr_init)
        self.assertIn(expected_root, direct_fr_init)

        # Cross-environment re-export: export with English, then re-export finalized design with French.
        out_en = self.root / "variant_export_en"
        export_project(proj / "dashboard.json", out_en, name="app", env=env_en)
        self.assertTrue((out_en / "design" / "dashboard.aot.json").is_file())
        self.assertTrue((out_en / "design" / "root.aot.json").is_file())

        out_reexport_fr = self.root / "variant_reexport_fr"
        export_project(out_en / "design" / "root.json", out_reexport_fr, name="app", env=env_fr)
        reexport_fr_init = (out_reexport_fr / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertEqual(reexport_fr_init, direct_fr_init)

        # --force preserving local variant edit: export in French, change finalized variant to English,
        # then re-run --force against original dashboard.json in English.
        out_force = self.root / "variant_force_edit"
        export_project(proj / "dashboard.json", out_force, name="app", env=env_fr)
        design_root_path = out_force / "design" / "root.json"
        design_root_data = json.loads(design_root_path.read_text(encoding="utf-8"))
        design_root_data["variants"][0]["when"] = '${expr(${env.language} == "en")}'
        design_root_path.write_text(
            json.dumps(design_root_data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        export_project(proj / "dashboard.json", out_force, name="app", env=env_en, force=True)
        force_init = (out_force / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertEqual(force_init, direct_fr_init)

    def test_custom_doc_flat_sidecar_never_leaks_to_root_screen(self) -> None:
        """Flat <doc>.aot.json applies only to <doc_stem> screen and never leaks onto 'root'."""
        proj = self.root / "flat_no_leak_proj"
        proj.mkdir()
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "dashboard",
                        "children": [{"type": "label", "id": "d", "labelProps": {"text": "Dash"}}],
                    },
                    {
                        "type": "viewScreen",
                        "id": "root",
                        "children": [{"type": "label", "id": "r", "labelProps": {"text": "Root"}}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )

        direct_out = self.root / "flat_no_leak_direct"
        self.assertEqual(
            cli_main([
                "build",
                "--doc", str(proj / "dashboard.json"),
                "--out", str(direct_out),
                "--name", "app",
            ]),
            0,
        )
        direct_init = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"dashboard", "/dashboard", dashboard_page_create, false, true, false,', direct_init)
        self.assertIn('{"root", "/root", root_page_create, false, false, false,', direct_init)

        out1 = self.root / "flat_no_leak_export1"
        export(proj / "dashboard.json", out1)
        self.assertEqual(
            (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            direct_init,
        )

        out2 = self.root / "flat_no_leak_export2"
        export(out1 / "design" / "root.json", out2)
        self.assertEqual(
            (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
            direct_init,
        )

    def test_root_stem_non_json_doc_preserves_root_sidecar_without_self_merge(self) -> None:
        """Non-.json doc with stem 'root' (e.g. root.screen) must not merge root.aot.json into itself."""
        for tag, sidecar_payload, expected_prewarm in (
            ("wrapper_and_flat_key", {"screens": {"root": {"prewarm": False}}, "prewarm": True}, False),
            ("flat_only", {"prewarm": True}, True),
        ):
            with self.subTest(case=tag):
                proj = self.root / f"root_stem_doc_{tag}"
                proj.mkdir()
                doc_path = proj / "root.screen"
                doc_path.write_text(
                    json.dumps({
                        "version": "0.1.1",
                        "assets": [
                            {
                                "type": "viewScreen",
                                "id": "home",
                                "children": [{"type": "label", "id": "h", "labelProps": {"text": "Home"}}],
                            },
                        ],
                        "variants": [
                            {
                                "when": '${expr(${env.language} == "fr")}',
                                "assets": [
                                    {
                                        "type": "viewScreen",
                                        "id": "root",
                                        "children": [
                                            {"type": "label", "id": "r", "labelProps": {"text": "Racine"}},
                                        ],
                                    },
                                ],
                            },
                        ],
                    }),
                    encoding="utf-8",
                )
                (proj / "root.aot.json").write_text(
                    json.dumps(sidecar_payload),
                    encoding="utf-8",
                )

                env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
                env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"

                direct_fr = self.root / f"root_stem_direct_fr_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(doc_path),
                        "--out", str(direct_fr),
                        "--name", "app",
                        "--env", env_fr,
                    ]),
                    0,
                )
                direct_ir = json.loads((direct_fr / "ir.json").read_text(encoding="utf-8"))
                direct_init = (direct_fr / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertEqual(direct_ir["sidecar"]["screens"]["root"]["prewarm"], expected_prewarm)
                self.assertNotIn("screens", direct_ir["sidecar"]["screens"]["root"])

                out_en = self.root / f"root_stem_out_en_{tag}"
                export_project(doc_path, out_en, name="app", env=env_en)
                self.assertEqual(
                    json.loads((out_en / "design" / "root.aot.json").read_text(encoding="utf-8")),
                    sidecar_payload,
                )

                out_fr = self.root / f"root_stem_out_fr_{tag}"
                export_project(out_en / "design" / "root.json", out_fr, name="app", env=env_fr)
                reexport_ir = json.loads((out_fr / "generated" / "ir.json").read_text(encoding="utf-8"))
                self.assertEqual(reexport_ir["sidecar"]["screens"]["root"], direct_ir["sidecar"]["screens"]["root"])
                self.assertEqual(
                    (out_fr / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    direct_init,
                )

    def test_unrelated_malformed_root_sidecar_only_fails_when_root_screen_used(self) -> None:
        """A broken sibling root.aot.json must not break unrelated custom docs, but fails with E102 if 'root' is used."""
        proj = self.root / "malformed_root_sidecar_proj"
        proj.mkdir()
        (proj / "root.aot.json").write_text("{not valid json", encoding="utf-8")
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "dashboard",
                        "children": [{"type": "label", "id": "d", "labelProps": {"text": "Dash"}}],
                    },
                ],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.aot.json").write_text(
            json.dumps({"screens": {"dashboard": {"prewarm": True}}}),
            encoding="utf-8",
        )
        (proj / "variant_root.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "home",
                        "children": [{"type": "label", "id": "h", "labelProps": {"text": "Home"}}],
                    },
                ],
                "variants": [
                    {
                        "when": '${expr(${env.language} == "fr")}',
                        "assets": [
                            {
                                "type": "viewScreen",
                                "id": "root",
                                "children": [{"type": "label", "id": "r", "labelProps": {"text": "Racine"}}],
                            },
                        ],
                    },
                ],
            }),
            encoding="utf-8",
        )

        # Direct build and export of unrelated dashboard.json both succeed.
        direct_dash = self.root / "malformed_root_direct_dash"
        self.assertEqual(
            cli_main([
                "build",
                "--doc", str(proj / "dashboard.json"),
                "--out", str(direct_dash),
                "--name", "app",
            ]),
            0,
        )
        out_dash = self.root / "malformed_root_out_dash"
        export(proj / "dashboard.json", out_dash)
        dash_ir = json.loads((out_dash / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(dash_ir["sidecar"]["screens"]["dashboard"]["prewarm"])
        out_dash_re = self.root / "malformed_root_out_dash_re"
        export(out_dash / "design" / "root.json", out_dash_re)
        dash_re_ir = json.loads((out_dash_re / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertTrue(dash_re_ir["sidecar"]["screens"]["dashboard"]["prewarm"])

        # Variant doc succeeds under EN (no 'root' screen) and fails with E102 under FR (uses 'root' screen),
        # both directly from the source doc and across EN-export -> FR build/export.
        env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"

        direct_fr_err = io.StringIO()
        with contextlib.redirect_stderr(direct_fr_err):
            rc = cli_main([
                "build",
                "--doc", str(proj / "variant_root.json"),
                "--out", str(self.root / "malformed_root_direct_fr"),
                "--name", "app",
                "--env", env_fr,
            ])
        self.assertEqual(rc, 2)
        self.assertIn("E102", direct_fr_err.getvalue())

        out_var = self.root / "malformed_root_out_var"
        export_project(proj / "variant_root.json", out_var, name="app", env=env_en)

        # Cross-language FR build from finalized EN design/root.json must also fail with E102.
        reexport_build_err = io.StringIO()
        with contextlib.redirect_stderr(reexport_build_err):
            rc = cli_main([
                "build",
                "--doc", str(out_var / "design" / "root.json"),
                "--out", str(self.root / "malformed_root_reexport_build_fr"),
                "--name", "app",
                "--env", env_fr,
            ])
        self.assertEqual(rc, 2)
        self.assertIn("E102", reexport_build_err.getvalue())

        # Cross-language FR export from finalized EN design/root.json must also fail with E102.
        with self.assertRaises(CodegenError) as reexport_ctx:
            export_project(
                out_var / "design" / "root.json",
                self.root / "malformed_root_reexport_out_fr",
                name="app",
                env=env_fr,
            )
        self.assertEqual(reexport_ctx.exception.code, "E102")

        # Repeated EN re-export succeeds and continues to preserve the deferred FR E102 error.
        out_var_en2 = self.root / "malformed_root_out_var_en2"
        export_project(out_var / "design" / "root.json", out_var_en2, name="app", env=env_en)
        with self.assertRaises(CodegenError) as en2_fr_ctx:
            export_project(
                out_var_en2 / "design" / "root.json",
                self.root / "malformed_root_out_var_en2_fr",
                name="app",
                env=env_fr,
            )
        self.assertEqual(en2_fr_ctx.exception.code, "E102")

        sentinel = out_var / "design" / "user_note.txt"
        sentinel.write_text("keep-me", encoding="utf-8")

        with self.assertRaises(CodegenError) as ctx:
            export_project(proj / "variant_root.json", out_var, name="app", env=env_fr, force=True)
        self.assertEqual(ctx.exception.code, "E102")
        # Failed --force export must leave existing output untouched.
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep-me")

    def test_symlinked_doc_and_root_sidecars_preserve_both_logical_bindings(self) -> None:
        """Symlinked <doc>.aot.json -> root.aot.json preserves logical screen bindings like direct build."""
        for tag, payload, expected_dash_prewarm, expected_root_prewarm, expected_extra_prewarm in (
            ("flat_symlink", {"prewarm": True}, True, True, True),
            (
                "wrapper_symlink",
                {"screens": {"root": {"prewarm": False}}, "prewarm": True},
                False,
                False,
                False,
            ),
        ):
            with self.subTest(case=tag):
                proj = self.root / f"symlink_sidecars_{tag}"
                proj.mkdir()
                doc_path = proj / "dashboard.json"
                doc_path.write_text(
                    json.dumps({
                        "version": "0.1.1",
                        "assets": [
                            {
                                "type": "viewScreen",
                                "id": "dashboard",
                                "children": [{"type": "label", "id": "d", "labelProps": {"text": "Dash"}}],
                            },
                            {
                                "type": "viewScreen",
                                "id": "root",
                                "children": [{"type": "label", "id": "r", "labelProps": {"text": "Root"}}],
                            },
                            {
                                "type": "viewScreen",
                                "id": "extra",
                                "children": [{"type": "label", "id": "e", "labelProps": {"text": "Extra"}}],
                            },
                        ],
                    }),
                    encoding="utf-8",
                )
                (proj / "root.aot.json").write_text(json.dumps(payload), encoding="utf-8")
                (proj / "dashboard.aot.json").symlink_to("root.aot.json")
                (proj / "extra.aot.json").symlink_to("root.aot.json")

                direct_out = self.root / f"symlink_direct_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(doc_path),
                        "--out", str(direct_out),
                        "--name", "app",
                    ]),
                    0,
                )
                direct_init = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertIn(
                    f'{{"dashboard", "/dashboard", dashboard_page_create, false, '
                    f'{str(expected_dash_prewarm).lower()}, false,',
                    direct_init,
                )
                self.assertIn(
                    f'{{"root", "/root", root_page_create, false, '
                    f'{str(expected_root_prewarm).lower()}, false,',
                    direct_init,
                )
                self.assertIn(
                    f'{{"extra", "/extra", extra_page_create, false, '
                    f'{str(expected_extra_prewarm).lower()}, false,',
                    direct_init,
                )

                out1 = self.root / f"symlink_export1_{tag}"
                export(doc_path, out1)
                self.assertEqual(
                    (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    direct_init,
                )
                ir1 = json.loads((out1 / "generated" / "ir.json").read_text(encoding="utf-8"))
                self.assertNotIn("screens", ir1.get("sidecar", {}).get("screens", {}).get("root", {}))

                out2 = self.root / f"symlink_export2_{tag}"
                export(out1 / "design" / "root.json", out2)
                self.assertEqual(
                    (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    direct_init,
                )

    def test_force_clears_root_sidecar_diagnostic_while_preserving_local_sidecar_edit(self) -> None:
        """Fixing upstream root.aot.json clears deferred E102 under --force while keeping local design/root.aot.json edits."""
        proj = self.root / "force_clear_diag_proj"
        proj.mkdir()
        (proj / "dashboard.json").write_text(
            json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "viewScreen",
                        "id": "main",
                        "children": [{"type": "label", "id": "m", "labelProps": {"text": "Main"}}],
                    },
                ],
                "variants": [
                    {
                        "when": '${expr(${env.language} == "fr")}',
                        "assets": [
                            {
                                "type": "viewScreen",
                                "id": "root",
                                "children": [{"type": "label", "id": "r", "labelProps": {"text": "Racine"}}],
                            },
                        ],
                    },
                ],
            }),
            encoding="utf-8",
        )
        (proj / "dashboard.aot.json").write_text(
            json.dumps({"screens": {"main": {"prewarm": True}}}),
            encoding="utf-8",
        )
        (proj / "root.aot.json").write_text("{not valid json", encoding="utf-8")

        env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"

        out = self.root / "force_clear_diag_out"
        export_project(proj / "dashboard.json", out, name="app", env=env_en)
        manifest_en = json.loads(
            (out / "design" / "asset-manifest.json").read_text(encoding="utf-8")
        )
        self.assertIn("root", manifest_en.get("deferred_screen_sidecar_errors", {}))
        self.assertFalse((out / "idf" / "littlefs" / "asset-manifest.json").exists())
        self.assertEqual(
            json.loads((out / "design" / "root.aot.json").read_text(encoding="utf-8")),
            {"screens": {"main": {"prewarm": True}}},
        )

        # User locally edits design/root.aot.json (main.prewarm -> false).
        (out / "design" / "root.aot.json").write_text(
            json.dumps({"screens": {"main": {"prewarm": False}}}, indent=2) + "\n",
            encoding="utf-8",
        )

        # Upstream fixes root.aot.json into valid JSON.
        (proj / "root.aot.json").write_text(
            json.dumps({"prewarm": True}),
            encoding="utf-8",
        )

        # French --force export succeeds, clears stale diagnostic, preserves local main edit, and emits .conflict.
        export_project(proj / "dashboard.json", out, name="app", env=env_fr, force=True)
        manifest_fr = json.loads(
            (out / "design" / "asset-manifest.json").read_text(encoding="utf-8")
        )
        self.assertNotIn("deferred_screen_sidecar_errors", manifest_fr)
        self.assertTrue((out / "design" / "root.aot.json.conflict").is_file())
        conflict_data = json.loads(
            (out / "design" / "root.aot.json.conflict").read_text(encoding="utf-8")
        )
        self.assertTrue(conflict_data["screens"]["root"]["prewarm"])
        final_ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertFalse(final_ir["sidecar"]["screens"]["main"]["prewarm"])
        final_init = (out / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8")
        self.assertIn('{"main", "/main", main_page_create, false, false, false,', final_init)

    def test_unwrapped_sidecar_allows_screen_named_screen_sidecar_errors(self) -> None:
        """Legacy unwrapped sidecar with screen ID '_screen_sidecar_errors' preserves annotations without conflict."""
        env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"

        for tag, doc_name, add_broken_root in (
            ("root_doc", "root.json", False),
            ("custom_doc_with_broken_root", "dashboard.json", True),
        ):
            with self.subTest(case=tag):
                proj = self.root / f"legacy_screen_id_{tag}"
                proj.mkdir()
                doc_path = proj / doc_name
                doc_path.write_text(
                    json.dumps({
                        "version": "0.1.1",
                        "assets": [
                            {
                                "type": "viewScreen",
                                "id": "_screen_sidecar_errors",
                                "children": [{"type": "label", "id": "lbl", "labelProps": {"text": "Legacy"}}],
                            },
                        ],
                        "variants": [
                            {
                                "when": '${expr(${env.language} == "fr")}',
                                "assets": [
                                    {
                                        "type": "viewScreen",
                                        "id": "root",
                                        "children": [{"type": "label", "id": "r", "labelProps": {"text": "Racine"}}],
                                    },
                                ],
                            },
                        ],
                    }),
                    encoding="utf-8",
                )
                doc_path.with_suffix(".aot.json").write_text(
                    json.dumps({"_screen_sidecar_errors": {"prewarm": True}}),
                    encoding="utf-8",
                )
                if add_broken_root:
                    (proj / "root.aot.json").write_text("{broken", encoding="utf-8")

                direct_out = self.root / f"legacy_screen_id_direct_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(doc_path),
                        "--out", str(direct_out),
                        "--name", "app",
                        "--env", env_en,
                    ]),
                    0,
                )
                direct_init = (direct_out / "jsonui_app_init.c").read_text(encoding="utf-8")
                self.assertIn(
                    '{"_screen_sidecar_errors", "/_screen_sidecar_errors", '
                    '_screen_sidecar_errors_page_create, false, true, false,',
                    direct_init,
                )

                out1 = self.root / f"legacy_screen_id_out1_{tag}"
                export_project(doc_path, out1, name="app", env=env_en)
                self.assertEqual(
                    (out1 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    direct_init,
                )

                out2 = self.root / f"legacy_screen_id_out2_{tag}"
                export_project(out1 / "design" / "root.json", out2, name="app", env=env_en)
                self.assertEqual(
                    (out2 / "generated" / "jsonui_app_init.c").read_text(encoding="utf-8"),
                    direct_init,
                )

                if add_broken_root:
                    with self.assertRaises(CodegenError) as fr_ctx:
                        export_project(
                            out2 / "design" / "root.json",
                            self.root / f"legacy_screen_id_fr_{tag}",
                            name="app",
                            env=env_fr,
                        )
                    self.assertEqual(fr_ctx.exception.code, "E102")

    def test_explicit_dot_aot_diagnostics_asset_preserved_in_design_and_littlefs(self) -> None:
        """Explicitly referenced .aot-diagnostics.json asset works for root & custom docs without colliding with diagnostics."""
        env_en = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"
        env_fr = "width=320,height=480,density=1.0,font_scale=1.0,language=fr,theme=default"

        style_set = {
            "type": "styleSet",
            "styles": {
                "diag.title": {
                    "style": {
                        "textColor": "#FFFFFF",
                    },
                },
            },
        }

        for tag, doc_name, add_broken_root in (
            ("root_doc", "root.json", False),
            ("custom_doc_with_broken_root", "dashboard.json", True),
        ):
            with self.subTest(case=tag):
                proj = self.root / f"explicit_dot_diag_{tag}"
                proj.mkdir()
                (proj / ".aot-diagnostics.json").write_text(
                    json.dumps(style_set),
                    encoding="utf-8",
                )
                doc_path = proj / doc_name
                doc_path.write_text(
                    json.dumps({
                        "version": "0.1.1",
                        "assets": [
                            ".aot-diagnostics.json",
                            {
                                "type": "viewScreen",
                                "id": "main",
                                "children": [
                                    {
                                        "type": "label",
                                        "id": "lbl",
                                        "styleRefs": ["diag.title"],
                                        "labelProps": {"text": "Hello"},
                                    },
                                ],
                            },
                        ],
                        "variants": [
                            {
                                "when": '${expr(${env.language} == "fr")}',
                                "assets": [
                                    {
                                        "type": "viewScreen",
                                        "id": "root",
                                        "children": [
                                            {"type": "label", "id": "r", "labelProps": {"text": "Racine"}},
                                        ],
                                    },
                                ],
                            },
                        ],
                    }),
                    encoding="utf-8",
                )
                if add_broken_root:
                    (proj / "root.aot.json").write_text("{broken", encoding="utf-8")

                direct_out = self.root / f"explicit_dot_diag_direct_{tag}"
                self.assertEqual(
                    cli_main([
                        "build",
                        "--doc", str(doc_path),
                        "--out", str(direct_out),
                        "--name", "app",
                        "--env", env_en,
                    ]),
                    0,
                )

                out1 = self.root / f"explicit_dot_diag_out1_{tag}"
                export_project(doc_path, out1, name="app", env=env_en)
                self.assertTrue((out1 / "design" / ".aot-diagnostics.json").is_file())
                self.assertTrue((out1 / "idf" / "littlefs" / ".aot-diagnostics.json").is_file())
                self.assertEqual(
                    json.loads((out1 / "idf" / "littlefs" / ".aot-diagnostics.json").read_text(encoding="utf-8")),
                    style_set,
                )
                self.assertFalse((out1 / "idf" / "littlefs" / "asset-manifest.json").exists())

                out2 = self.root / f"explicit_dot_diag_out2_{tag}"
                export_project(out1 / "design" / "root.json", out2, name="app", env=env_en)
                self.assertTrue((out2 / "design" / ".aot-diagnostics.json").is_file())
                self.assertTrue((out2 / "idf" / "littlefs" / ".aot-diagnostics.json").is_file())

                if add_broken_root:
                    # Deferred diagnostic still rides along in asset-manifest.json and fires under FR.
                    manifest2 = json.loads(
                        (out2 / "design" / "asset-manifest.json").read_text(encoding="utf-8")
                    )
                    self.assertIn("root", manifest2.get("deferred_screen_sidecar_errors", {}))
                    with self.assertRaises(CodegenError) as fr_ctx:
                        export_project(
                            out2 / "design" / "root.json",
                            self.root / f"explicit_dot_diag_fr_{tag}",
                            name="app",
                            env=env_fr,
                        )
                    self.assertEqual(fr_ctx.exception.code, "E102")


if __name__ == "__main__":
    unittest.main()
