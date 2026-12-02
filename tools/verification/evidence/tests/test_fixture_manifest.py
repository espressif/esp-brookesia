"""Contract tests for the reviewed JSON UI fixture ledger."""

from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from tools.verification.fixture_manifest import (
    check_closure,
    check_manifest,
    generate_manifest,
    sha256_path,
)


def entry(identifier: str, path: str, digest: str | None, *, locked: bool = True) -> dict:
    return {
        "id": identifier,
        "path": path,
        "sha256": digest,
        "locked": locked,
        "cases": ["POC-BASE"],
        "source": "test fixture",
    }


def document(entries: list[dict], closure: list[dict] | None = None) -> dict:
    data = {"schema": "jsonui-fixtures/1", "fixtures": entries}
    if closure is not None:
        data["migration_closure"] = closure
    return data


def closure_entry(*, files: list[str] | None = None, tests: list[str] | None = None, fixtures: list[str] | None = None) -> dict:
    return {
        "id": "pkg",
        "owner": "B",
        "cases": ["IT-01"],
        "files": files if files is not None else ["fixture.json"],
        "tests": tests if tests is not None else ["test.py"],
        "fixtures": fixtures if fixtures is not None else ["hello"],
        "source": "test closure",
    }


class FixtureManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.payload = b"locked fixture\n"
        (self.root / "fixture.json").write_bytes(self.payload)
        self.digest = hashlib.sha256(self.payload).hexdigest()

    def test_locked_fixture_with_matching_hash_passes(self) -> None:
        report = check_manifest(document([entry("hello", "fixture.json", self.digest)]), self.root)
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["fixtures"][0]["actual_sha256"], self.digest)

    def test_changed_fixture_fails_instead_of_relocking(self) -> None:
        (self.root / "fixture.json").write_bytes(b"changed\n")
        report = check_manifest(document([entry("hello", "fixture.json", self.digest)]), self.root)
        self.assertEqual(report["status"], "FAIL")
        self.assertIn("hash mismatch", report["violations"][0])

    def test_missing_locked_fixture_is_incomplete(self) -> None:
        report = check_manifest(document([entry("hello", "missing.json", self.digest)]), self.root)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertEqual(report["failures"], [])
        self.assertTrue(report["incomplete"])

    def test_unlocked_fixture_does_not_pass_require_all(self) -> None:
        data = document([entry("template", "missing.json", None, locked=False)])
        self.assertEqual(check_manifest(data, self.root)["status"], "PASS")
        report = check_manifest(data, self.root, include_unlocked=True)
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertEqual(report["fixtures"][0]["status"], "UNLOCKED")

    def test_absolute_and_parent_paths_are_rejected(self) -> None:
        for path in ("/etc/passwd", "../outside.json", "nested/../../outside.json"):
            with self.subTest(path=path):
                report = check_manifest(document([entry("bad", path, self.digest)]), self.root)
                self.assertEqual(report["status"], "FAIL")
                self.assertTrue(any("relative path" in item for item in report["violations"]))

    def test_symlink_escape_is_rejected(self) -> None:
        outside = self.root.parent / (self.root.name + "-outside.json")
        outside.write_bytes(self.payload)
        self.addCleanup(outside.unlink, missing_ok=True)
        (self.root / "link.json").symlink_to(outside)
        report = check_manifest(document([entry("bad", "link.json", self.digest)]), self.root)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("symlink" in item for item in report["violations"]))

    def test_duplicate_fixture_ids_fail(self) -> None:
        data = document([
            entry("same", "fixture.json", self.digest),
            entry("same", "fixture.json", self.digest),
        ])
        report = check_manifest(data, self.root)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("duplicate fixture id" in item for item in report["violations"]))

    def test_directory_hash_ignores_build_and_python_cache_artifacts(self) -> None:
        tree = self.root / "tree"
        tree.mkdir()
        (tree / "source.txt").write_bytes(b"payload")
        before = sha256_path(tree)
        (tree / "build").mkdir()
        (tree / "build" / "generated.txt").write_bytes(b"generated")
        (tree / "__pycache__").mkdir()
        (tree / "__pycache__" / "module.pyc").write_bytes(b"bytecode")
        self.assertEqual(sha256_path(tree), before)

    def test_generate_preserves_metadata_and_computes_hashes(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        source = document(
            [entry("hello", "fixture.json", None, locked=False)],
            [closure_entry()],
        )
        source["note"] = "reviewed ledger metadata"
        generated = generate_manifest(source, self.root)
        self.assertEqual(generated["schema"], "jsonui-fixtures/1")
        self.assertEqual(generated["note"], "reviewed ledger metadata")
        self.assertEqual(generated["migration_closure"], source["migration_closure"])
        self.assertIsNot(generated["migration_closure"], source["migration_closure"])
        self.assertEqual(generated["fixtures"][0]["sha256"], self.digest)
        self.assertFalse(generated["fixtures"][0]["locked"])
        self.assertEqual(generated["fixtures"][0]["source"], "test fixture")
        self.assertEqual(json.loads(json.dumps(generated)), generated)

    def test_generate_rejects_invalid_migration_closure(self) -> None:
        source = document(
            [entry("hello", "fixture.json", self.digest)],
            [closure_entry(fixtures=["unknown-id"])],
        )
        from tools.verification.fixture_manifest import ManifestError
        with self.assertRaises(ManifestError):
            generate_manifest(source, self.root)

    def test_complete_migration_closure_passes(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        data = document(
            [entry("hello", "fixture.json", self.digest)],
            [closure_entry()],
        )
        report = check_closure(data, self.root, cases=["IT-01"])
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["entries"][0]["owner"], "B")

    def test_missing_closure_file_or_test_is_incomplete(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        for kwargs in ({"files": ["missing.py"]}, {"tests": ["missing_test.py"]}):
            with self.subTest(kwargs=kwargs):
                data = document([entry("hello", "fixture.json", self.digest)], [closure_entry(**kwargs)])
                report = check_closure(data, self.root)
                self.assertEqual(report["status"], "INCOMPLETE")
                self.assertTrue(report["incomplete"])

    def test_closure_unknown_fixture_and_bad_owner_fail(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        bad_fixture = closure_entry(fixtures=["not-registered"])
        report = check_closure(document([entry("hello", "fixture.json", self.digest)], [bad_fixture]), self.root)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(any("unknown fixture" in item for item in report["violations"]))
        bad_owner = closure_entry()
        bad_owner["owner"] = "Z"
        report = check_closure(document([entry("hello", "fixture.json", self.digest)], [bad_owner]), self.root)
        self.assertEqual(report["status"], "FAIL")

    def test_closure_unsafe_path_fails(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        data = document([entry("hello", "fixture.json", self.digest)], [closure_entry(files=["../escape.py"])])
        report = check_closure(data, self.root)
        self.assertEqual(report["status"], "FAIL")
        self.assertTrue(report["violations"])

    def test_case_without_closure_is_incomplete(self) -> None:
        data = document([entry("hello", "fixture.json", self.digest)], [closure_entry()])
        report = check_closure(data, self.root, cases=["IT-08"])
        self.assertEqual(report["status"], "INCOMPLETE")
        self.assertTrue(any("no migration closure" in item for item in report["incomplete"]))

    def test_check_manifest_with_closure_combines_statuses(self) -> None:
        (self.root / "test.py").write_text("pass\n", encoding="utf-8")
        data = document([entry("hello", "fixture.json", self.digest)], [closure_entry(files=["missing.py"])])
        manifest_path = self.root / "manifest.json"
        manifest_path.write_text(json.dumps(data), encoding="utf-8")
        from tools.verification.fixture_manifest import main as manifest_main
        report_path = self.root / "report.json"
        self.assertEqual(
            manifest_main([
                "check", "--manifest", str(manifest_path), "--repo", str(self.root),
                "--case", "IT-01", "--require-all", "--check-closure", "--report", str(report_path),
            ]),
            2,
        )
        self.assertEqual(json.loads(report_path.read_text(encoding="utf-8"))["status"], "INCOMPLETE")


if __name__ == "__main__":
    unittest.main()
