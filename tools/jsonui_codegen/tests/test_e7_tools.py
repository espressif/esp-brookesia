# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""E7-b/E7-c unit tests: manifest diffing and three-way semantic merge."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jsonui_codegen.manifest_diff import diff_manifests  # noqa: E402
from jsonui_codegen.json_merge import deep_merge, merge_documents  # noqa: E402


def _screen(children=None):
    return {"type": "viewScreen", "id": "hello", "children": children or []}


def _label(node_id: str, text: str):
    return {"type": "label", "id": node_id, "labelProps": {"text": text}}


def _button(node_id: str, color: str):
    return {"type": "button", "id": node_id, "style": {"bgColor": color}}


class ManifestDiffTest(unittest.TestCase):
    def _manifest(self, files: dict) -> dict:
        return {
            "schema": "export-manifest/1",
            "name": "hello",
            "board": "esp32_s31_korvo1",
            "target": "esp32s31",
            "document": "root.json",
            "document_sha256": "a" * 64,
            "files": files,
        }

    def test_identical_manifests(self):
        diff = diff_manifests(self._manifest({"a.c": "1"}), self._manifest({"a.c": "1"}))
        self.assertTrue(diff["identical"])
        self.assertEqual(diff["added"], [])
        self.assertEqual(diff["changed"], [])

    def test_changed_and_added_files(self):
        diff = diff_manifests(
            self._manifest({"a.c": "1", "b.c": "2"}),
            self._manifest({"a.c": "1", "b.c": "3", "c.c": "4"}),
        )
        self.assertFalse(diff["identical"])
        self.assertEqual(diff["changed"], ["b.c"])
        self.assertEqual(diff["added"], ["c.c"])

    def test_removed_file(self):
        diff = diff_manifests(self._manifest({"a.c": "1"}), self._manifest({}))
        self.assertEqual(diff["removed"], ["a.c"])

    def test_metadata_change_flagged(self):
        old = self._manifest({"a.c": "1"})
        new = self._manifest({"a.c": "1"})
        new["board"] = "esp32_p4x_function_ev"
        diff = diff_manifests(old, new)
        self.assertTrue(diff["metadata_changed"])
        self.assertFalse(diff["identical"])


class ThreeWayMergeTest(unittest.TestCase):
    """hello-like document: ours changes the CTA color, theirs the title text."""

    def _doc(self, title: str, color: str):
        return {
            "version": "0.1.1",
            "assets": [
                {
                    "type": "viewScreen",
                    "id": "hello",
                    "children": [
                        {
                            "type": "container",
                            "id": "panel",
                            "children": [
                                _label("title", title),
                                _button("cta", color),
                            ],
                        }
                    ],
                }
            ],
        }

    def test_two_sided_edits_merge_cleanly(self):
        base = self._doc("Hello", "#2563eb")
        ours = self._doc("Hello", "#16a34a")  # ours edits the color
        theirs = self._doc("Merged", "#2563eb")  # theirs edits the title
        merged, report = merge_documents(base, ours, theirs)
        self.assertTrue(report["clean"])
        screen = next(a for a in merged["assets"] if a.get("type") == "viewScreen")
        panel = screen["children"][0]
        self.assertEqual(panel["children"][0]["labelProps"]["text"], "Merged")
        self.assertEqual(panel["children"][1]["style"]["bgColor"], "#16a34a")

    def test_list_positions_can_move(self):
        base = self._doc("Hello", "#2563eb")
        ours = self._doc("Hello", "#16a34a")
        # Theirs also swaps the child order (the label moves after the button).
        theirs = self._doc("Hello", "#2563eb")
        theirs["assets"][0]["children"][0]["children"].reverse()
        merged, report = merge_documents(base, ours, theirs)
        # Both sides changed the children list structurally; ours wins as the
        # recorded conflict, but the merge never crashes or drops views.
        self.assertEqual(
            len(next(a for a in merged["assets"] if a.get("type") == "viewScreen")["children"][0]["children"]),
            2,
        )

    def test_view_deleted_on_one_side(self):
        doc = {
            "version": "0.1.1",
            "assets": [
                {
                    "type": "viewScreen",
                    "id": "hello",
                    "children": [_label("title", "Hi"), _button("cta", "#2563eb")],
                }
            ],
        }
        base = doc
        ours = json.loads(json.dumps(doc))
        ours["assets"][0]["children"] = [ours["assets"][0]["children"][0]]  # ours drops cta
        theirs = doc  # theirs untouched
        merged, report = merge_documents(base, ours, theirs)
        self.assertTrue(report["clean"])
        screen = next(a for a in merged["assets"] if a.get("type") == "viewScreen")
        self.assertEqual(len(screen["children"]), 1)

    def test_conflict_recorded_when_both_change_same_scalar(self):
        base = self._doc("Base", "#2563eb")
        ours = self._doc("Ours", "#2563eb")
        theirs = self._doc("Theirs", "#2563eb")
        merged, report = merge_documents(base, ours, theirs)
        self.assertFalse(report["clean"])
        self.assertEqual(len(report["conflicts"]), 1)
        # Ours is kept in the merge (standard three-way behaviour).
        screen = next(a for a in merged["assets"] if a.get("type") == "viewScreen")
        title = screen["children"][0]["children"][0]
        self.assertEqual(title["labelProps"]["text"], "Ours")

    def test_list_merge_by_id_recursion(self):
        base = {"children": [_label("title", "Base"), _button("cta", "#111111")]}
        ours = {"children": [_label("title", "Ours"), _button("cta", "#111111")]}
        theirs = {"children": [_label("title", "Theirs"), _button("cta", "#111111")]}
        merged, conflict = deep_merge(base, ours, theirs)
        self.assertTrue(conflict)  # scalar two-sided change on the title
        texts = [child["labelProps"]["text"] for child in merged["children"]
                 if child.get("type") == "label"]
        self.assertEqual(texts, ["Ours"])

    def test_string_asset_references_survive_merge(self):
        screen = {"type": "viewScreen", "id": "home", "children": []}
        base = {"version": "0.1.1", "assets": ["templates/base.json", screen]}
        ours = {"version": "0.1.1", "assets": ["templates/base.json", screen]}
        theirs = {
            "version": "0.1.1",
            "assets": ["templates/base.json", "templates/extra.json", screen],
        }
        merged, report = merge_documents(base, ours, theirs)
        paths = [asset for asset in merged["assets"] if isinstance(asset, str)]
        self.assertIn("templates/base.json", paths)
        self.assertIn("templates/extra.json", paths)
        self.assertTrue(report["clean"])
        self.assertTrue(all(item is not None for item in merged["assets"]))

    def test_string_asset_deleted_on_both_sides_is_omitted(self):
        screen = {"type": "viewScreen", "id": "home", "children": []}
        base = {"version": "0.1.1", "assets": ["templates/base.json", screen]}
        ours = {"version": "0.1.1", "assets": [screen]}
        theirs = {"version": "0.1.1", "assets": [screen]}
        merged, report = merge_documents(base, ours, theirs)
        paths = [asset for asset in merged["assets"] if isinstance(asset, str)]
        self.assertEqual(paths, [])
        self.assertNotIn(None, merged["assets"])
        self.assertTrue(report["clean"])

    def test_string_asset_deleted_on_one_side_is_omitted(self):
        screen = {"type": "viewScreen", "id": "home", "children": []}
        base = {"version": "0.1.1", "assets": ["templates/base.json", screen]}
        ours = {"version": "0.1.1", "assets": ["templates/base.json", screen]}
        theirs = {"version": "0.1.1", "assets": [screen]}
        merged, report = merge_documents(base, ours, theirs)
        paths = [asset for asset in merged["assets"] if isinstance(asset, str)]
        self.assertEqual(paths, [])
        self.assertTrue(report["clean"])

    def test_rest_asset_delete_versus_change_conflicts(self):
        screen = {"type": "viewScreen", "id": "home", "children": []}
        style = {"type": "styleSet", "id": "theme", "styles": [{"id": "a"}]}
        changed = {"type": "styleSet", "id": "theme", "styles": [{"id": "b"}]}
        base = {"version": "0.1.1", "assets": [style, screen]}
        ours = {"version": "0.1.1", "assets": [changed, screen]}
        theirs = {"version": "0.1.1", "assets": [screen]}
        merged, report = merge_documents(base, ours, theirs)
        styles = [asset for asset in merged["assets"] if isinstance(asset, dict) and asset.get("id") == "theme"]
        self.assertEqual(styles, [changed])
        self.assertFalse(report["clean"])
        self.assertTrue(any(item["kind"] == "delete-vs-change" for item in report["conflicts"]))


if __name__ == "__main__":
    unittest.main()
