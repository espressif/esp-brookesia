"""Tests for safe ui-studio runtime ZIP import (`import-runtime`)."""

from __future__ import annotations

import io
import json
import os
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from jsonui_codegen.errors import CodegenError
from jsonui_codegen.importer import (
    SUPPORTED_RUNTIME_VERSION,
    extract_runtime_archive,
    import_runtime,
    sha256_file,
)

GOLDEN_RUNTIME = {
    "root.json": json.dumps({"version": SUPPORTED_RUNTIME_VERSION, "assets": []}),
    "constants/default.json": json.dumps({"type": "constant", "values": {}}),
    "styles/hub.json": json.dumps({"type": "styleSet", "styles": {}}),
    "templates/metric_tile.json": json.dumps({"type": "viewTemplate", "root": {}}),
    "screens/climate_hub.json": json.dumps({"type": "viewScreen", "id": "climate_hub"}),
    "flows/main.json": json.dumps({"type": "screenFlow", "id": "main"}),
    "images/index.json": json.dumps({"type": "imageSet", "images": []}),
    "fontSet.json": json.dumps({"type": "fontSet", "fonts": []}),
    "images/studio_placeholder.png": b"\x89PNG\r\n\x1a\n",
    "root.aot.json": json.dumps({"version": SUPPORTED_RUNTIME_VERSION, "screens": []}),
    "screens/climate_hub.json.sidecar": json.dumps({"meta": True}),
    "studio.meta.json": json.dumps({"editor": "ui-studio"}),
}


def make_zip(entries, *, name="runtime.zip", symlinks=None, modes=None):
    """Build an in-memory zip from a {name: bytes|str} mapping."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for arcname, data in entries.items():
            info = zipfile.ZipInfo(arcname)
            info.compress_type = zipfile.ZIP_DEFLATED
            mode = (modes or {}).get(arcname)
            if arcname in (symlinks or {}):
                info.external_attr = (stat.S_IFLNK | 0o777) << 16
            elif mode is not None:
                info.external_attr = (mode) << 16
            else:
                info.external_attr = (stat.S_IFREG | 0o644) << 16
            payload = data.encode("utf-8") if isinstance(data, str) else data
            zf.writestr(info, payload)
    return buffer.getvalue()


def write_zip(path: Path, entries, **kwargs) -> Path:
    path.write_bytes(make_zip(entries, **kwargs))
    return path


def valid_runtime_entries():
    return dict(GOLDEN_RUNTIME)


class SafeExtractionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_only_zip_accepted(self) -> None:
        bad = self.root / "runtime.tar"
        bad.write_bytes(make_zip(valid_runtime_entries()))
        with self.assertRaises(CodegenError):
            extract_runtime_archive(bad, self.root / "out")

    def test_rejects_nested_archives(self) -> None:
        entries = valid_runtime_entries()
        entries["nested.zip"] = make_zip({"a": "b"})
        archive = write_zip(self.root / "nested.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_absolute_paths(self) -> None:
        entries = valid_runtime_entries()
        entries["/etc/passwd"] = "x"
        archive = write_zip(self.root / "abs.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_windows_absolute_and_drive_paths(self) -> None:
        for evil in (r"C:\windows\system32\evil", r"\\server\share\evil", r"\etc\evil"):
            entries = valid_runtime_entries()
            entries[evil] = "x"
            archive = write_zip(self.root / "win.zip", entries)
            with self.assertRaises(CodegenError, msg=evil):
                extract_runtime_archive(archive, self.root / "out")

    def test_rejects_dotdot_traversal(self) -> None:
        for evil in ("../escape.txt", "screens/../../escape.txt", r"..\escape.txt", "screens/.."):
            entries = valid_runtime_entries()
            entries[evil] = "x"
            archive = write_zip(self.root / "traversal.zip", entries)
            with self.assertRaises(CodegenError, msg=evil):
                extract_runtime_archive(archive, self.root / "out")

    def test_rejects_symlinks(self) -> None:
        entries = valid_runtime_entries()
        entries["screens/link.json"] = "screens/climate_hub.json"
        archive = write_zip(self.root / "link.zip", entries, symlinks={"screens/link.json": True})
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_device_files(self) -> None:
        entries = valid_runtime_entries()
        entries["screens/dev0"] = "x"
        archive = write_zip(
            self.root / "dev.zip", entries, modes={"screens/dev0": stat.S_IFCHR | 0o666}
        )
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_duplicate_paths(self) -> None:
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as zf:
            for arcname, data in valid_runtime_entries().items():
                zf.writestr(arcname, data.encode() if isinstance(data, str) else data)
            zf.writestr("screens/climate_hub.json", "{}")
        archive = self.root / "dup.zip"
        archive.write_bytes(buffer.getvalue())
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_case_insensitive_collisions(self) -> None:
        entries = valid_runtime_entries()
        entries["SCREENS/Climate_Hub.json"] = "{}"
        archive = write_zip(self.root / "case.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_rejects_oversized_single_file(self) -> None:
        entries = valid_runtime_entries()
        entries["images/big.bin"] = b"0" * 4096
        archive = write_zip(self.root / "big.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out", max_file_size=1024)

    def test_rejects_oversized_total(self) -> None:
        entries = valid_runtime_entries()
        entries["images/a.bin"] = b"0" * 2048
        entries["images/b.bin"] = b"0" * 2048
        archive = write_zip(self.root / "bigtotal.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out", max_total_size=4096)

    def test_default_size_limit_is_256_mib(self) -> None:
        from jsonui_codegen.importer import DEFAULT_MAX_ARCHIVE_BYTES

        self.assertEqual(DEFAULT_MAX_ARCHIVE_BYTES, 256 * 1024 * 1024)


class RuntimeValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_missing_root_json_fails(self) -> None:
        entries = valid_runtime_entries()
        del entries["root.json"]
        archive = write_zip(self.root / "noroot.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_unsupported_version_fails(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps({"version": "9.9.9", "assets": []})
        archive = write_zip(self.root / "ver.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_nested_root_json_asset_allowed_in_both_layouts_and_entry_required(self) -> None:
        nested_screen = json.dumps({"type": "viewScreen", "id": "main", "children": []})
        # 1. Runtime layout: top-level root.json + referenced views/root.json.
        runtime_entries = {
            "root.json": json.dumps(
                {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["views/root.json"]}
            ),
            "views/root.json": nested_screen,
        }
        runtime_zip = write_zip(self.root / "nested_runtime.zip", runtime_entries)
        res_rt = import_runtime(
            runtime_zip,
            self.root / "work_nested_rt",
            name="nested_rt",
            export=True,
        )
        exported_rt = Path(res_rt.manifest["exported_project"])
        self.assertTrue((exported_rt / "design" / "views" / "root.json").is_file())
        self.assertTrue((exported_rt / "idf" / "littlefs" / "views" / "root.json").is_file())

        # 2. Full-project layout: runtime/root.json + referenced runtime/views/root.json.
        full_entries = {
            "runtime/root.json": json.dumps(
                {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["views/root.json"]}
            ),
            "runtime/views/root.json": nested_screen,
            "studio.meta.json": json.dumps({"tool": "ui-studio"}),
        }
        full_zip = write_zip(self.root / "nested_full.zip", full_entries)
        res_full = import_runtime(
            full_zip,
            self.root / "work_nested_full",
            name="nested_full",
            export=True,
        )
        exported_full = Path(res_full.manifest["exported_project"])
        self.assertTrue((exported_full / "design" / "views" / "root.json").is_file())
        self.assertTrue((exported_full / "idf" / "littlefs" / "views" / "root.json").is_file())

        # 3. Only nested views/root.json without either entry layout must still fail E305.
        orphan_zip = write_zip(self.root / "orphan_root.zip", {"views/root.json": nested_screen})
        with self.assertRaises(CodegenError) as ctx_orphan:
            extract_runtime_archive(orphan_zip, self.root / "work_orphan")
        self.assertEqual(ctx_orphan.exception.code, "E305")

    def test_root_ambiguity_runtime_vs_full(self) -> None:
        entries = valid_runtime_entries()
        entries["runtime/root.json"] = json.dumps({"version": SUPPORTED_RUNTIME_VERSION})
        archive = write_zip(self.root / "ambig.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_missing_referenced_asset_fails(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["screens/missing.json"]}
        )
        archive = write_zip(self.root / "missing.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_out_of_bounds_reference_fails(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["../secret.json"]}
        )
        archive = write_zip(self.root / "oob.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_unknown_asset_type_fails(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {
                "version": SUPPORTED_RUNTIME_VERSION,
                "assets": [{"type": "definitely-not-a-known-type", "id": "x"}],
            }
        )
        archive = write_zip(self.root / "unknown.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, self.root / "out")

    def test_nested_image_set_relative_image_accepted(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/index.json"]}
        )
        entries["images/nested/icon.png"] = b"\x89PNG\r\n\x1a\n"
        entries["images/index.json"] = json.dumps(
            {
                "type": "imageSet",
                "images": [
                    {"id": "logo", "src": "studio_placeholder.png", "width": 8, "height": 8},
                    {"id": "icon", "src": "nested/icon.png", "width": 8, "height": 8},
                ],
            }
        )
        archive = write_zip(self.root / "nested_img.zip", entries)
        result = extract_runtime_archive(archive, self.root / "out")
        self.assertTrue((result.runtime_root / "images" / "nested" / "icon.png").is_file())

    def test_nested_image_set_out_of_bounds_image_rejected(self) -> None:
        secret = self.root / "secret.png"
        secret.write_bytes(b"\x89PNG\r\n\x1a\nSECRET")
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/index.json"]}
        )
        entries["images/index.json"] = json.dumps(
            {
                "type": "imageSet",
                "images": [{"id": "leak", "src": "../../../../secret.png", "width": 8, "height": 8}],
            }
        )
        archive = write_zip(self.root / "oob_img.zip", entries)
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(archive, self.root / "out")
        self.assertIn("E304", str(ctx.exception))
        self.assertFalse((self.root / "out").exists())

    def test_variant_assets_out_of_bounds_rejected(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {
                "version": SUPPORTED_RUNTIME_VERSION,
                "assets": ["screens/climate_hub.json"],
                "variants": [
                    {
                        "when": "${expr(true)}",
                        "assets": ["../outside.json"],
                    }
                ],
            }
        )
        archive = write_zip(self.root / "variant_oob.zip", entries)
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(archive, self.root / "out")
        self.assertIn("E304", str(ctx.exception))

    def test_variant_image_set_out_of_bounds_image_rejected(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {
                "version": SUPPORTED_RUNTIME_VERSION,
                "assets": ["screens/climate_hub.json"],
                "variants": [
                    {
                        "when": "${expr(true)}",
                        "assets": ["images/index.json"],
                    }
                ],
            }
        )
        entries["images/index.json"] = json.dumps(
            {
                "type": "imageSet",
                "images": [{"id": "leak", "src": "../../outside.png", "width": 8, "height": 8}],
            }
        )
        archive = write_zip(self.root / "variant_img_oob.zip", entries)
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(archive, self.root / "out")
        self.assertIn("E304", str(ctx.exception))

    def test_archive_font_set_out_of_bounds_src_rejected(self) -> None:
        entries = valid_runtime_entries()
        entries["fontSet.json"] = json.dumps(
            {
                "type": "fontSet",
                "fonts": [{"id": "bad", "kind": "file", "src": "../outside.ttf", "languages": ["en"]}],
            }
        )
        archive = write_zip(self.root / "font_oob.zip", entries)
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(archive, self.root / "out")
        self.assertIn("E304", str(ctx.exception))


class RuntimeLayoutTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_runtime_zip_extracted_to_workdir_runtime(self) -> None:
        archive = write_zip(self.root / "golden.zip", valid_runtime_entries())
        result = extract_runtime_archive(archive, self.root / "work")
        runtime = self.root / "work" / "runtime"
        self.assertTrue((runtime / "root.json").is_file())
        self.assertEqual(result.runtime_root, runtime)
        self.assertEqual(result.kind, "runtime")

    def test_full_project_zip_extracted_to_workdir_only_runtime_handed_to_codegen(self) -> None:
        entries = {"runtime/" + k: v for k, v in valid_runtime_entries().items()}
        entries["user/app_hooks.cpp"] = "// user code"
        entries["generated/ignored.txt"] = "x"
        entries["studio.meta.json"] = json.dumps({"editor": True})
        archive = write_zip(self.root / "full.zip", entries)
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertEqual(result.kind, "full-project")
        self.assertEqual(result.runtime_root, self.root / "work" / "runtime")
        self.assertTrue((self.root / "work" / "runtime" / "root.json").is_file())
        self.assertTrue((self.root / "work" / "user" / "app_hooks.cpp").is_file())
        self.assertFalse((result.runtime_root / "studio.meta.json").exists())

    def test_studio_meta_json_ignored(self) -> None:
        archive = write_zip(self.root / "meta.zip", valid_runtime_entries())
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertFalse((result.runtime_root / "studio.meta.json").exists())
        self.assertNotIn(
            "studio.meta.json", {a.path for a in result.assets}
        )

    def test_aot_json_kept(self) -> None:
        archive = write_zip(self.root / "aot.zip", valid_runtime_entries())
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertTrue((result.runtime_root / "root.aot.json").is_file())
        self.assertIn("root.aot.json", {a.path for a in result.assets})

    def test_recursive_asset_directories_preserved(self) -> None:
        entries = valid_runtime_entries()
        entries["images/nested/deep/tile.png"] = b"\x89PNG\r\n\x1a\n"
        entries["screens/nested/screen.json"] = json.dumps({"type": "viewScreen", "id": "n"})
        archive = write_zip(self.root / "rec.zip", entries)
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertTrue((result.runtime_root / "images/nested/deep/tile.png").is_file())
        self.assertTrue((result.runtime_root / "screens/nested/screen.json").is_file())

    def test_posix_separators_normalized(self) -> None:
        entries = valid_runtime_entries()
        entries["screens\\backslash.json"] = json.dumps({"type": "viewScreen", "id": "b"})
        archive = write_zip(self.root / "sep.zip", entries)
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertTrue((result.runtime_root / "screens" / "backslash.json").is_file())

    def test_utf8_names(self) -> None:
        entries = valid_runtime_entries()
        entries["images/中文-é.png"] = b"\x89PNG\r\n\x1a\n"
        archive = write_zip(self.root / "utf8.zip", entries)
        result = extract_runtime_archive(archive, self.root / "work")
        self.assertTrue((result.runtime_root / "images" / "中文-é.png").is_file())


class OutDirProtectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.archive = write_zip(self.root / "golden.zip", valid_runtime_entries())

    def _make_nonempty_out(self) -> Path:
        out = self.root / "out"
        out.mkdir()
        (out / "sentinel.txt").write_text("keep me", encoding="utf-8")
        return out

    def test_nonempty_out_refused_without_replace(self) -> None:
        out = self._make_nonempty_out()
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(self.archive, out)
        self.assertIn("--replace-out", str(ctx.exception))
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")

    def test_nonempty_out_replaced_with_explicit_replace(self) -> None:
        out = self._make_nonempty_out()
        result = extract_runtime_archive(self.archive, out, replace=True)
        self.assertFalse((out / "sentinel.txt").exists())
        self.assertTrue((result.runtime_root / "root.json").is_file())

    def test_empty_existing_out_accepted(self) -> None:
        out = self.root / "out"
        out.mkdir()
        result = extract_runtime_archive(self.archive, out)
        self.assertTrue((result.runtime_root / "root.json").is_file())

    def test_out_containing_archive_refused_even_with_replace(self) -> None:
        out = self.root / "container"
        out.mkdir()
        archive = write_zip(out / "inside.zip", valid_runtime_entries())
        with self.assertRaises(CodegenError):
            extract_runtime_archive(archive, out, replace=True)
        self.assertTrue(archive.is_file())

    def test_repo_root_out_refused_even_with_replace(self) -> None:
        out = self._make_nonempty_out()
        (out / ".git").mkdir()
        with self.assertRaises(CodegenError):
            extract_runtime_archive(self.archive, out, replace=True)
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")

    def test_filesystem_root_refused(self) -> None:
        with self.assertRaises(CodegenError):
            extract_runtime_archive(self.archive, Path("/"), replace=True)

    def test_home_dir_refused(self) -> None:
        with self.assertRaises(CodegenError):
            extract_runtime_archive(self.archive, Path.home(), replace=True)

    def test_ancestor_of_cwd_refused(self) -> None:
        out = self.root / "out"
        (out / "sub").mkdir(parents=True)
        old_cwd = Path.cwd()
        os.chdir(out / "sub")
        self.addCleanup(os.chdir, old_cwd)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(self.archive, out, replace=True)

    def test_out_path_is_file_refused(self) -> None:
        out = self.root / "out"
        out.write_text("i am a file", encoding="utf-8")
        with self.assertRaises(CodegenError):
            extract_runtime_archive(self.archive, out, replace=True)
        self.assertEqual(out.read_text(), "i am a file")

    def test_failed_validation_keeps_existing_out_and_no_staging(self) -> None:
        out = self._make_nonempty_out()
        entries = valid_runtime_entries()
        del entries["root.json"]
        bad = write_zip(self.root / "bad.zip", entries)
        with self.assertRaises(CodegenError):
            extract_runtime_archive(bad, out, replace=True)
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")
        leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".jsonui-import-")]
        self.assertEqual(leftovers, [])

    def test_failed_extraction_leaves_no_half_written_out(self) -> None:
        entries = valid_runtime_entries()
        entries["../escape.txt"] = "x"
        bad = write_zip(self.root / "traversal.zip", entries)
        out = self.root / "out"
        with self.assertRaises(CodegenError):
            extract_runtime_archive(bad, out)
        self.assertFalse(out.exists())
        leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".jsonui-import-")]
        self.assertEqual(leftovers, [])

    def test_export_failure_rolls_back_replaced_out_and_sentinel(self) -> None:
        out = self._make_nonempty_out()
        with mock.patch(
            "jsonui_codegen.export_project.export_project",
            side_effect=RuntimeError("export failed"),
        ):
            with self.assertRaises(RuntimeError):
                import_runtime(self.archive, out, name="climate", replace_out=True)
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")
        leftovers = [p.name for p in self.root.iterdir() if ".jsonui-backup-" in p.name]
        self.assertEqual(leftovers, [])

    def test_import_runtime_refuses_nonempty_out_without_replace_and_keeps_sentinel(self) -> None:
        out = self._make_nonempty_out()
        with self.assertRaises(CodegenError) as ctx:
            import_runtime(self.archive, out, name="climate", export=False)
        self.assertIn("--replace-out", str(ctx.exception))
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")

    def test_import_runtime_invalid_zip_with_replace_keeps_sentinel(self) -> None:
        out = self._make_nonempty_out()
        entries = valid_runtime_entries()
        del entries["root.json"]
        bad = write_zip(self.root / "bad.zip", entries)
        with self.assertRaises(CodegenError):
            import_runtime(bad, out, name="climate", replace_out=True, export=False)
        self.assertEqual((out / "sentinel.txt").read_text(), "keep me")

    def test_default_export_repeat_preserves_user_and_ignores_archive_exported_tree(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        entries = {
            "root.json": json.dumps({"version": SUPPORTED_RUNTIME_VERSION, "assets": ["screens/main.json"]}),
            "screens/main.json": json.dumps({"type": "viewScreen", "id": "main", "children": []}),
        }
        runtime_zip = write_zip(self.root / "rt.zip", entries)
        work = self.root / "work"
        import_runtime(runtime_zip, work, name="app", repo=repo)
        hooks = work / "exported" / "user" / "app_hooks.cpp"
        extra = work / "exported" / "user" / "custom_user.c"
        hooks_before = hooks.read_text(encoding="utf-8") + "\n// USER HOOK KEEP\n"
        hooks.write_text(hooks_before, encoding="utf-8")
        extra.write_text("int kept = 1;\n", encoding="utf-8")

        # Second import on the same --out with a Full Project ZIP that also
        # ships an untrusted `exported/user/` directory.
        full_entries = {"runtime/" + k: v for k, v in entries.items()}
        full_entries["exported/user/app_hooks.cpp"] = "// UNTRUSTED FROM ZIP\n"
        full_entries["exported/user/from_zip.cpp"] = "// MUST NOT APPEAR\n"
        full_zip = write_zip(self.root / "full.zip", full_entries)
        import_runtime(full_zip, work, name="app", repo=repo, replace_out=True, force=True)

        self.assertEqual(hooks.read_text(encoding="utf-8"), hooks_before)
        self.assertEqual(extra.read_text(encoding="utf-8"), "int kept = 1;\n")
        self.assertFalse((work / "exported" / "user" / "from_zip.cpp").exists())

    def test_external_font_set_copies_relative_ttf_for_export(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        entries = {
            "root.json": json.dumps({"version": SUPPORTED_RUNTIME_VERSION, "assets": ["screens/main.json"]}),
            "screens/main.json": json.dumps({"type": "viewScreen", "id": "main", "children": []}),
        }
        archive = write_zip(self.root / "nofont.zip", entries)
        ext_fonts = self.root / "ext_fonts"
        (ext_fonts / "sub").mkdir(parents=True)
        ttf_bytes = b"CUSTOM-TTF-BYTES"
        (ext_fonts / "sub" / "brand.ttf").write_bytes(ttf_bytes)
        ext_font_set = ext_fonts / "fontSet.json"
        ext_font_set.write_text(
            json.dumps(
                {
                    "type": "fontSet",
                    "fonts": [
                        {"id": "brand", "kind": "file", "src": "sub/brand.ttf", "languages": ["en"]}
                    ],
                }
            ),
            encoding="utf-8",
        )
        work = self.root / "work"
        import_runtime(archive, work, name="app", repo=repo, font_set=ext_font_set)
        self.assertEqual((work / "exported" / "design" / "sub" / "brand.ttf").read_bytes(), ttf_bytes)
        self.assertEqual((work / "exported" / "idf" / "littlefs" / "sub" / "brand.ttf").read_bytes(), ttf_bytes)

    def test_archive_font_set_takes_priority_over_external_font_set(self) -> None:
        entries = valid_runtime_entries()
        entries["fontSet.json"] = json.dumps(
            {
                "type": "fontSet",
                "fonts": [{"id": "bundled", "kind": "file", "src": "bundled.ttf", "languages": ["en"]}],
            }
        )
        entries["bundled.ttf"] = b"BUNDLED"
        archive = write_zip(self.root / "bundled.zip", entries)
        ext_fonts = self.root / "ext_fonts"
        ext_fonts.mkdir()
        (ext_fonts / "external.ttf").write_bytes(b"EXTERNAL")
        ext_font_set = ext_fonts / "fontSet.json"
        ext_font_set.write_text(
            json.dumps(
                {
                    "type": "fontSet",
                    "fonts": [{"id": "ext", "kind": "file", "src": "external.ttf", "languages": ["en"]}],
                }
            ),
            encoding="utf-8",
        )
        result = extract_runtime_archive(archive, self.root / "work", font_set=ext_font_set)
        loaded = json.loads((result.runtime_root / "fontSet.json").read_text(encoding="utf-8"))
        self.assertEqual(loaded["fonts"][0]["id"], "bundled")
        self.assertFalse((result.runtime_root / "external.ttf").exists())

    def test_rejects_dynamic_constant_image_source(self) -> None:
        entries = valid_runtime_entries()
        entries["root.json"] = json.dumps(
            {
                "version": SUPPORTED_RUNTIME_VERSION,
                "assets": ["constants/default.json", "images/index.json"],
            }
        )
        entries["constants/default.json"] = json.dumps(
            {"type": "constant", "values": {"outside_img": "../../outside.png"}}
        )
        entries["images/index.json"] = json.dumps(
            {"type": "imageSet", "images": [{"id": "escape", "src": "$const.outside_img"}]}
        )
        archive = write_zip(self.root / "dynamic_img.zip", entries)
        with self.assertRaises(CodegenError) as ctx:
            extract_runtime_archive(archive, self.root / "work_dynamic_img")
        self.assertEqual(ctx.exception.code, "E304")

        entries["images/index.json"] = json.dumps(
            {"type": "imageSet", "images": [{"id": "escape_expr", "src": "${const.outside_img}"}]}
        )
        archive_expr = write_zip(self.root / "dynamic_expr_img.zip", entries)
        with self.assertRaises(CodegenError) as ctx2:
            extract_runtime_archive(archive_expr, self.root / "work_dynamic_expr_img")
        self.assertEqual(ctx2.exception.code, "E304")

        entries["images/index.json"] = json.dumps(
            {"type": "imageSet", "images": ["${const.outside_img}"]}
        )
        archive_entry_expr = write_zip(self.root / "dynamic_entry_img.zip", entries)
        with self.assertRaises(CodegenError) as ctx3:
            extract_runtime_archive(archive_entry_expr, self.root / "work_dynamic_entry_img")
        self.assertEqual(ctx3.exception.code, "E307")

    def test_validates_non_lowercase_json_and_custom_extension_asset_manifests(self) -> None:
        # Uppercase .JSON imageSet with out-of-bounds src must be rejected.
        entries_upper = valid_runtime_entries()
        del entries_upper["images/index.json"]
        entries_upper["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/index.JSON"]}
        )
        entries_upper["images/index.JSON"] = json.dumps(
            {"type": "imageSet", "images": [{"id": "escape", "src": "../../outside.png"}]}
        )
        archive_upper = write_zip(self.root / "upper_json.zip", entries_upper)
        with self.assertRaises(CodegenError) as ctx_upper:
            extract_runtime_archive(archive_upper, self.root / "work_upper_json")
        self.assertEqual(ctx_upper.exception.code, "E304")

        # Non-.json extension imageSet with out-of-bounds src must also be rejected.
        entries_dat = valid_runtime_entries()
        entries_dat["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/index.dat"]}
        )
        entries_dat["images/index.dat"] = json.dumps(
            {"type": "imageSet", "images": [{"id": "escape", "src": "../../outside.png"}]}
        )
        archive_dat = write_zip(self.root / "dat_escape.zip", entries_dat)
        with self.assertRaises(CodegenError) as ctx_dat:
            extract_runtime_archive(archive_dat, self.root / "work_dat_escape")
        self.assertEqual(ctx_dat.exception.code, "E304")

        # Non-.json extension imageSet with valid in-bounds src succeeds.
        entries_dat_ok = valid_runtime_entries()
        entries_dat_ok["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/index.dat"]}
        )
        entries_dat_ok["images/index.dat"] = json.dumps(
            {"type": "imageSet", "images": [{"id": "ok", "src": "studio_placeholder.png"}]}
        )
        archive_dat_ok = write_zip(self.root / "dat_ok.zip", entries_dat_ok)
        result = extract_runtime_archive(archive_dat_ok, self.root / "work_dat_ok")
        self.assertTrue((result.runtime_root / "images" / "index.dat").is_file())

        # Unparseable non-JSON string asset fails fast with E303.
        entries_bad = valid_runtime_entries()
        entries_bad["root.json"] = json.dumps(
            {"version": SUPPORTED_RUNTIME_VERSION, "assets": ["images/garbage.bin"]}
        )
        entries_bad["images/garbage.bin"] = b"not-json"
        archive_bad = write_zip(self.root / "bad_asset.zip", entries_bad)
        with self.assertRaises(CodegenError) as ctx_bad:
            extract_runtime_archive(archive_bad, self.root / "work_bad_asset")
        self.assertEqual(ctx_bad.exception.code, "E303")

    def test_normalized_parser_keys_and_export_confinement_enforce_runtime_boundary(self) -> None:
        import struct
        import zlib

        from jsonui_codegen.emit_images import render_images, validate_image_confinement
        from jsonui_codegen.export_project import export_project

        def make_png_1x1() -> bytes:
            def chunk(tag: bytes, payload: bytes) -> bytes:
                crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
                return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

            ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
            idat = zlib.compress(b"\x00\x11\x22\x33")
            return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")

        png_bytes = make_png_1x1()
        outside_png = self.root / "outside_secret.png"
        outside_png.write_bytes(png_bytes)

        # 1. Normalized keys (`Type`, `Images`, `Src`, `Assets`, `Version`) pointing outside
        #    runtime_root must be rejected by importer validation with E304.
        entries_escape = {
            "root.json": json.dumps({
                "Version": SUPPORTED_RUNTIME_VERSION,
                "Assets": ["images/index.json", "screens/main.json"],
            }),
            "images/index.json": json.dumps({
                "Type": "imageSet",
                "Images": [{"Id": "leak", "Src": "../../outside_secret.png", "Width": 1, "Height": 1}],
            }),
            "screens/main.json": json.dumps({"type": "viewScreen", "id": "main", "children": []}),
        }
        archive_escape = write_zip(self.root / "norm_escape.zip", entries_escape)
        with self.assertRaises(CodegenError) as ctx_escape:
            import_runtime(archive_escape, self.root / "work_norm_escape", export=True)
        self.assertEqual(ctx_escape.exception.code, "E304")

        # 2. Normalized keys pointing INSIDE runtime_root are allowed and export cleanly.
        entries_ok = {
            "root.json": json.dumps({
                "Version": SUPPORTED_RUNTIME_VERSION,
                "Assets": ["images/index.json", "screens/main.json"],
            }),
            "images/index.json": json.dumps({
                "Type": "imageSet",
                "Images": [{"Id": "ok_icon", "Src": "inside.png", "Width": 1, "Height": 1}],
            }),
            "images/inside.png": png_bytes,
            "screens/main.json": json.dumps({"type": "viewScreen", "id": "main", "children": []}),
        }
        archive_ok = write_zip(self.root / "norm_ok.zip", entries_ok)
        res_ok = import_runtime(archive_ok, self.root / "work_norm_ok", name="norm_ok", export=True)
        exported_ok = Path(res_ok.manifest["exported_project"])
        images_c = (exported_ok / "generated" / "jsonui_norm_ok_images.c").read_text(encoding="utf-8")
        self.assertIn("jsonui_image_ok_icon", images_c)

        # 3. Direct parsed-IR & exporter confinement check rejects outside paths and allows inside.
        rt_dir = self.root / "confined_rt"
        (rt_dir / "images").mkdir(parents=True)
        inside_png = rt_dir / "images" / "inside.png"
        inside_png.write_bytes(png_bytes)
        (rt_dir / "root.json").write_text(
            json.dumps({
                "version": SUPPORTED_RUNTIME_VERSION,
                "assets": [
                    {
                        "type": "imageSet",
                        "images": [{"id": "leak", "src": str(outside_png), "width": 1, "height": 1}],
                    },
                    {"type": "viewScreen", "id": "main", "children": []},
                ],
            }),
            encoding="utf-8",
        )
        with self.assertRaises(CodegenError) as ctx_export:
            export_project(
                rt_dir / "root.json",
                self.root / "confined_out",
                name="confined",
                _confinement_roots=[rt_dir],
            )
        self.assertEqual(ctx_export.exception.code, "E304")

        ir_inside = {"images": [{"id": "ok_icon", "src": str(inside_png)}]}
        validate_image_confinement(ir_inside, rt_dir / "root.json", [rt_dir])
        self.assertIn("jsonui_image_ok_icon", render_images("app", ir_inside, rt_dir / "root.json", allowed_roots=[rt_dir]))

        ir_outside = {"images": [{"id": "leak", "src": str(outside_png)}]}
        with self.assertRaises(CodegenError) as ctx_ir:
            validate_image_confinement(ir_outside, rt_dir / "root.json", [rt_dir])
        self.assertEqual(ctx_ir.exception.code, "E304")

    def test_rejects_export_out_inside_runtime_subdirectory_and_preserves_workdir(self) -> None:
        work = self.root / "work_overlap"
        work.mkdir()
        sentinel = work / "keep.txt"
        sentinel.write_text("existing-workdir-sentinel", encoding="utf-8")
        archive = write_zip(self.root / "golden.zip", valid_runtime_entries())
        with self.assertRaises(CodegenError) as ctx:
            import_runtime(
                archive,
                work,
                name="overlap_sub",
                export=True,
                export_out=work / "runtime" / "screens",
                replace_out=True,
            )
        self.assertEqual(ctx.exception.code, "E312")
        self.assertTrue(sentinel.is_file())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "existing-workdir-sentinel")


class ManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_manifest_fields_and_sha256(self) -> None:
        archive = write_zip(self.root / "golden.zip", valid_runtime_entries())
        result = import_runtime(archive, self.root / "work", name="climate", export=False)
        manifest = result.manifest
        for key in ("source_archive", "root_json", "assets", "font_set", "sha256"):
            self.assertIn(key, manifest, key)
        self.assertEqual(manifest["source_archive_sha256"], sha256_file(archive))
        self.assertTrue(manifest["root_json"].endswith("root.json"))
        self.assertTrue(manifest["font_set"].endswith("fontSet.json"))
        asset_paths = {a["path"] for a in manifest["assets"]}
        self.assertIn("screens/climate_hub.json", asset_paths)
        self.assertIn("constants/default.json", asset_paths)
        self.assertIn("images/studio_placeholder.png", asset_paths)
        for asset in manifest["assets"]:
            self.assertIn("sha256", asset)
            self.assertIn("size", asset)
        # manifest written to disk
        written = json.loads((self.root / "work" / "import-manifest.json").read_text())
        self.assertEqual(written["sha256"], manifest["sha256"])

    def test_no_font_set_when_absent(self) -> None:
        entries = valid_runtime_entries()
        del entries["fontSet.json"]
        archive = write_zip(self.root / "nofont.zip", entries)
        result = import_runtime(archive, self.root / "work", name="climate", export=False)
        self.assertIsNone(result.manifest["font_set"])


if __name__ == "__main__":
    unittest.main()
