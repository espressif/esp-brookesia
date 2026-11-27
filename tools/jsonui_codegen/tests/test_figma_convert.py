# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""E5-a unit tests: Figma REST node trees convert into JSON UI documents.

The fixtures mirror the REST response shapes documented at
developers.figma.com (FRAME/TEXT/RECTANGLE nodes, auto layout fields,
SOLID/IMAGE fills, component metadata), so the converter is exercised
offline without network access.
"""

from __future__ import annotations

import importlib.util
import json
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jsonui_codegen.emit_images import PNG_SIGNATURE, decode_png  # noqa: E402
from jsonui_codegen.figma_convert import convert_document  # noqa: E402
from jsonui_codegen.figma_fetch import FigmaImageError, fill_to_png, parse_file_url  # noqa: E402


def _solid(r: float, g: float, b: float, a: float = 1.0) -> dict:
    return {"type": "SOLID", "visible": True, "color": {"r": r, "g": g, "b": b, "a": a}}


def _frame(name: str, x: float, y: float, w: float, h: float, **extra) -> dict:
    node = {
        "id": f"1:{name}",
        "name": name,
        "type": "FRAME",
        "visible": True,
        "absoluteBoundingBox": {"x": x, "y": y, "width": w, "height": h},
        "children": [],
    }
    node.update(extra)
    return node


class FigmaUrlTest(unittest.TestCase):
    def test_parse_design_url(self):
        ref = parse_file_url("https://www.figma.com/design/AbCd1234/Shell?node-id=12-34")
        self.assertEqual(ref.file_key, "AbCd1234")
        self.assertEqual(ref.node_id, "12:34")

    def test_rejects_non_file_url(self):
        with self.assertRaises(ValueError):
            parse_file_url("https://www.figma.com/community/plugins")


class AutoLayoutConversionTest(unittest.TestCase):
    def _fixture(self):
        root = _frame(
            "Main Screen",
            0,
            0,
            320,
            480,
            layoutMode="VERTICAL",
            itemSpacing=12,
            paddingLeft=16,
            paddingRight=16,
            paddingTop=8,
            paddingBottom=8,
            primaryAxisAlignItems="CENTER",
            counterAxisAlignItems="CENTER",
            fills=[_solid(0x0F / 255, 0x17 / 255, 0x2A / 255)],
            cornerRadius=8,
            children=[
                _frame(
                    "Title Row",
                    16,
                    8,
                    288,
                    40,
                    layoutMode="HORIZONTAL",
                    itemSpacing=8,
                    fills=[_solid(0.12, 0.16, 0.23)],
                    children=[
                        {
                            "id": "1:label",
                            "name": "Title",
                            "type": "TEXT",
                            "visible": True,
                            "characters": "Hello",
                            "absoluteBoundingBox": {"x": 16, "y": 8, "width": 100, "height": 40},
                            "style": {
                                "fontFamily": "Inter",
                                "fontSize": 20,
                                "textAlignHorizontal": "CENTER",
                            },
                            "fills": [_solid(1, 1, 1)],
                        },
                        {
                            "id": "1:hidden",
                            "name": "Hidden Guide",
                            "type": "RECTANGLE",
                            "visible": False,
                            "absoluteBoundingBox": {"x": 0, "y": 0, "width": 10, "height": 10},
                        },
                    ],
                )
            ],
        )
        return {"document": {"id": "0:0", "name": "doc", "type": "DOCUMENT", "children": [root]}}

    def test_document_structure(self):
        result = convert_document(self._fixture())
        doc = result.document
        self.assertEqual(doc["version"], "0.1.1")
        screens = [a for a in doc["assets"] if a.get("type") == "viewScreen"]
        self.assertEqual(len(screens), 1)
        self.assertEqual(screens[0]["id"], "Main_Screen")

    def test_auto_layout_maps_to_flex(self):
        result = convert_document(self._fixture())
        screen = next(a for a in result.document["assets"] if a.get("type") == "viewScreen")
        layout = screen.get("layout") or {}
        self.assertEqual(layout.get("type"), "flex")
        self.assertEqual(layout.get("flexFlow"), "column")
        self.assertEqual(layout.get("gap"), "12dp")
        # Mixed paddings (L/R=16, T/B=8) keep the four-side form.
        self.assertEqual(layout.get("paddingLeft"), "16dp")
        self.assertEqual(layout.get("paddingTop"), "8dp")
        self.assertEqual(layout.get("mainAlign"), "center")
        self.assertEqual(layout.get("crossAlign"), "center")
        self.assertEqual(screen["style"]["bgColor"], "#0F172A")
        self.assertEqual(screen["style"]["radius"], "8dp")

    def test_text_maps_to_label(self):
        result = convert_document(self._fixture())
        screen = next(a for a in result.document["assets"] if a.get("type") == "viewScreen")
        row = screen["children"][0]
        self.assertEqual(row["layout"]["flexFlow"], "row")
        label = row["children"][0]
        self.assertEqual(label["type"], "label")
        self.assertEqual(label["labelProps"]["text"], "Hello")
        self.assertEqual(label["style"]["fontSize"], "20sp")
        self.assertEqual(label["style"]["textColor"], "#FFFFFF")

    def test_hidden_node_skipped_with_report(self):
        result = convert_document(self._fixture())
        screen = next(a for a in result.document["assets"] if a.get("type") == "viewScreen")
        row = screen["children"][0]
        self.assertEqual(len(row["children"]), 1)  # hidden rectangle dropped
        warnings = [i for i in result.report["issues"] if i["level"] == "warning"]
        self.assertTrue(any("Hidden Guide" in i["node"] or "not exported" in i["message"]
                            for i in warnings))

    def test_conversion_report(self):
        result = convert_document(self._fixture())
        self.assertEqual(result.report["schema"], "figma-import-report/1")
        self.assertGreater(result.report["converted_nodes"], 0)
        self.assertIsInstance(result.report["issues"], list)


class AbsolutePlacementTest(unittest.TestCase):
    def test_free_form_frame_uses_absolute_positions(self):
        root = _frame(
            "Free Screen",
            0,
            0,
            320,
            480,
            fills=[_solid(0, 0, 0)],
            children=[
                _frame("Box A", 40, 60, 120, 80, fills=[_solid(1, 0, 0)]),
                _frame("Box B", 200, 300, 100, 100, fills=[_solid(0, 1, 0)]),
            ],
        )
        result = convert_document({"document": {"children": [root]}})
        screen = next(a for a in result.document["assets"] if a.get("type") == "viewScreen")
        self.assertNotIn("layout", screen)
        first = screen["children"][0]
        self.assertEqual(first["placement"]["mode"], "Absolute")
        self.assertEqual(first["placement"]["x"], "40dp")
        self.assertEqual(first["placement"]["y"], "60dp")
        self.assertEqual(first["placement"]["width"], "120dp")


class UnsupportedFeatureTest(unittest.TestCase):
    def test_vector_node_fails_with_report(self):
        root = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            children=[
                {
                    "id": "1:vec",
                    "name": "Logo Path",
                    "type": "VECTOR",
                    "visible": True,
                    "absoluteBoundingBox": {"x": 0, "y": 0, "width": 32, "height": 32},
                }
            ],
        )
        result = convert_document({"document": {"children": [root]}})
        self.assertTrue(result.has_errors)
        errors = [i for i in result.report["issues"] if i["level"] == "error"]
        self.assertTrue(any("not expressible" in i["message"] for i in errors))

    def test_gradient_fill_warns(self):
        root = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            fills=[
                {
                    "type": "GRADIENT_LINEAR",
                    "visible": True,
                    "gradientStops": [],
                }
            ],
        )
        result = convert_document({"document": {"children": [root]}})
        self.assertFalse(result.has_errors)
        self.assertTrue(
            any("gradient fill dropped" in i["message"] for i in result.report["issues"])
        )

    def test_shadow_effect_warns(self):
        root = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            effects=[{"type": "DROP_SHADOW", "visible": True}],
        )
        result = convert_document({"document": {"children": [root]}})
        self.assertTrue(any("DROP_SHADOW" in i["message"] for i in result.report["issues"]))

    def test_image_fill_produces_image_set(self):
        root = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            children=[
                _frame(
                    "Thumb",
                    10,
                    10,
                    64,
                    64,
                    fills=[{"type": "IMAGE", "visible": True, "imageRef": "abc123", "scaleMode": "FILL"}],
                )
            ],
        )
        result = convert_document({"document": {"children": [root]}})
        image_sets = [a for a in result.document["assets"] if a.get("type") == "imageSet"]
        self.assertEqual(len(image_sets), 1)
        self.assertEqual(image_sets[0]["images"][0]["id"], "figma_" +
                         __import__("hashlib").sha1(b"abc123").hexdigest()[:8])
        self.assertEqual(result.report["images"][0]["image_ref"], "abc123")
        images = [
            child for child in result.document["assets"][-1].get("children", [])
            if child.get("type") == "image"
        ]
        image_id = image_sets[0]["images"][0]["id"]
        self.assertEqual(images[0]["imageProps"]["src"], f"${{image.{image_id}}}")

    def test_canvas_wrapped_file_selects_first_visible_frame(self):
        hidden = _frame("Hidden", 0, 0, 10, 10)
        hidden["visible"] = False
        visible = _frame("Visible", 0, 0, 320, 480)
        document = {
            "document": {
                "type": "DOCUMENT",
                "children": [
                    {
                        "type": "CANVAS",
                        "children": [hidden, visible],
                    }
                ],
            }
        }
        result = convert_document(document)
        screens = [asset for asset in result.document["assets"] if asset.get("type") == "viewScreen"]
        self.assertEqual(screens[0]["id"], "Visible")


class ComponentBridgeTest(unittest.TestCase):
    """E5-b: Figma COMPONENT/INSTANCE → viewTemplate/templateRef."""

    def _fixture(self):
        master = {
            "id": "10:1",
            "name": "Menu Item",
            "type": "COMPONENT",
            "componentId": None,
            "visible": True,
            "absoluteBoundingBox": {"x": 0, "y": 0, "width": 200, "height": 48},
            "children": [
                {"id": "10:2", "name": "Title", "type": "TEXT", "visible": True,
                 "characters": "Item",
                 "absoluteBoundingBox": {"x": 0, "y": 0, "width": 200, "height": 48},
                 "style": {"fontFamily": "Inter", "fontSize": 14},
                 "fills": [_solid(1, 1, 1)]},
            ],
        }
        instance_a = {
            "id": "20:1",
            "name": "Wi-Fi Row",
            "type": "INSTANCE",
            "componentId": "10:1",
            "visible": True,
            "absoluteBoundingBox": {"x": 10, "y": 10, "width": 200, "height": 48},
            "children": [
                {"id": "20:2", "name": "Title", "type": "TEXT", "visible": True,
                 "characters": "Wi-Fi",
                 "absoluteBoundingBox": {"x": 10, "y": 10, "width": 200, "height": 48},
                 "style": {"fontFamily": "Inter", "fontSize": 14},
                 "fills": [_solid(1, 1, 1)]},
            ],
        }
        instance_b = {
            "id": "20:10",
            "name": "Bluetooth Row",
            "type": "INSTANCE",
            "componentId": "10:1",
            "visible": True,
            "absoluteBoundingBox": {"x": 10, "y": 70, "width": 200, "height": 48},
            "children": [
                {"id": "20:11", "name": "Title", "type": "TEXT", "visible": True,
                 "characters": "Bluetooth",
                 "absoluteBoundingBox": {"x": 10, "y": 70, "width": 200, "height": 48},
                 "style": {"fontFamily": "Inter", "fontSize": 14},
                 "fills": [_solid(1, 1, 1)]},
            ],
        }
        screen = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            layoutMode="VERTICAL",
            itemSpacing=8,
            children=[instance_a, instance_b],
        )
        return {
            "document": {
                "id": "0:0",
                "name": "doc",
                "type": "DOCUMENT",
                "children": [master, screen],
            }
        }

    def _screen(self, result):
        return next(a for a in result.document["assets"] if a.get("type") == "viewScreen")

    def test_templates_emitted(self):
        result = convert_document(self._fixture())
        templates = [a for a in result.document["assets"] if a.get("type") == "viewTemplate"]
        self.assertEqual(len(templates), 1)
        self.assertEqual(templates[0]["id"], "Menu_Item")
        # The template root carries no id (parser injects it).
        self.assertNotIn("id", templates[0]["node"])
        self.assertEqual(templates[0]["node"]["children"][0]["labelProps"]["text"], "Item")

    def test_instances_become_template_refs_with_overrides(self):
        result = convert_document(self._fixture())
        screen = self._screen(result)
        refs = [c for c in screen["children"] if c.get("type") == "templateRef"]
        self.assertEqual(len(refs), 2)
        self.assertEqual(refs[0]["templateId"], "Menu_Item")
        self.assertEqual(
            refs[0]["overrides"], {"Title": {"labelProps": {"text": "Wi-Fi"}}}
        )
        self.assertEqual(
            refs[1]["overrides"], {"Title": {"labelProps": {"text": "Bluetooth"}}}
        )

    def test_report_lists_templates(self):
        result = convert_document(self._fixture())
        self.assertEqual(result.report["templates"][0]["id"], "Menu_Item")

    def test_missing_component_definition_is_reported(self):
        fixture = self._fixture()
        # Drop the master so the instance has no definition in the tree.
        fixture["document"]["children"] = [c for c in fixture["document"]["children"]
                                           if c.get("type") != "COMPONENT"]
        result = convert_document(fixture)
        self.assertTrue(result.has_errors)
        self.assertTrue(any("outside the imported tree" in i["message"]
                            for i in result.report["issues"]))


class SchemaParityTest(unittest.TestCase):
    def test_converted_document_matches_document_schema(self):
        """The import output must satisfy the same document schema the editor uses."""
        try:
            from jsonui_codegen.document_schema import build_document_schema
            from jsonui_codegen.rules import default_rules
        except ImportError:
            self.skipTest("document schema module unavailable")
        schema = build_document_schema(default_rules())
        root = _frame(
            "Screen",
            0,
            0,
            320,
            480,
            layoutMode="VERTICAL",
            itemSpacing=8,
            fills=[_solid(0, 0, 0)],
            children=[
                {"id": "1:t", "name": "T", "type": "TEXT", "visible": True,
                 "characters": "Hi",
                 "absoluteBoundingBox": {"x": 0, "y": 0, "width": 40, "height": 20},
                 "style": {"fontFamily": "Inter", "fontSize": 14},
                 "fills": [_solid(1, 1, 1)]},
            ],
        )
        result = convert_document({"document": {"children": [root]}})
        doc = result.document

        # Structural sanity: every view has type/id and children are nested lists.
        def validate(node):
            self.assertIn("type", node)
            self.assertIn("id", node)
            if "style" in node:
                self.assertIsInstance(node["style"], dict)
            for child in node.get("children", []):
                validate(child)
        for asset in doc["assets"]:
            if asset.get("type") == "viewScreen":
                validate(asset)
        # The generated C for this document must build through the normal path
        # (covered by the export gate); here we assert the document is JSON round
        # trip stable, i.e. deterministic output.
        text = json.dumps(doc, indent=2, ensure_ascii=False)
        reparsed = json.loads(text)
        self.assertEqual(doc, reparsed)
        # Real parity with the editor's rules-driven document schema: the
        # converted document must declare every required top-level field, and
        # any view types it emits must be in the schema's view enum.
        self.assertTrue(schema.get("required"))
        for field in schema["required"]:
            self.assertIn(field, doc, f"converted document misses {field!r}")
        allowed_views = {
            item
            for item in schema.get("$defs", {}).get("view", {}).get("properties", {})
            .get("type", {}).get("enum", [])
        }
        if not allowed_views:
            for definition in schema.get("$defs", {}).values():
                node = definition.get("properties", {}).get("type", {}) if isinstance(definition, dict) else {}
                allowed_views.update(item for item in node.get("enum", []) if isinstance(item, str))
        self.assertIn("version", schema.get("properties", {}))
        self.assertIn("assets", schema.get("properties", {}))
        if allowed_views:
            asset_types = {
                "viewScreen", "viewTemplate", "interactionTemplate", "templateRef",
                "slot", "constant", "font", "image", "theme",
            }

            def check_types(value):
                if isinstance(value, dict):
                    if ("type" in value and "children" in value
                            and value["type"] not in asset_types):
                        self.assertIn(value["type"], allowed_views,
                                      f"unknown view type {value['type']!r}")
                    for child in value.values():
                        check_types(child)
                elif isinstance(value, list):
                    for child in value:
                        check_types(child)
            check_types(doc["assets"])


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def _minimal_png(bit_depth: int, interlace: int = 0) -> bytes:
    ihdr = struct.pack(">IIBBBBB", 1, 1, bit_depth, 0, 0, 0, interlace)
    return PNG_SIGNATURE + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IEND", b"")


def _adam7_gray_png(value: int) -> bytes:
    """1x1 8-bit gray PNG with a real Adam7 pass (IHDR interlace = 1).

    Pillow's PNG writer ignores ``interlace=True`` and always stores 0 in
    IHDR, so conversion tests cannot use it as an Adam7 fixture.
    """
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 1)
    # Pass 1 holds pixel (0, 0). Passes 2-7 are empty for a 1x1 image.
    raw = bytes((0, value))
    return (
        PNG_SIGNATURE
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw))
        + _png_chunk(b"IEND", b"")
    )


_JPEG_1X1 = (
    b"\xff\xd8\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t"
    b"\x08\n\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a\x1f\x1e\x1d"
    b"\x1a\x1c\x1c $.\' \",#\x1c\x1c(7),01444\x1f\'9=82<.342\xff\xc0\x00\x0b"
    b"\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4\x00\x14\x00\x01\x00\x00\x00"
    b"\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xda\x00\x08\x01"
    b"\x01\x00\x00?\x00T\xff\xd9"
)


def _pillow_available() -> bool:
    return importlib.util.find_spec("PIL") is not None


class FigmaFillBytesTest(unittest.TestCase):
    def _assert_decodes(self, png: bytes, size: tuple[int, int]) -> None:
        self.assertTrue(png.startswith(PNG_SIGNATURE))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "logo.png"
            path.write_bytes(png)
            width, height, pixels = decode_png(path)
        self.assertEqual((width, height), size)
        self.assertEqual(len(pixels), size[0] * size[1] * 4)

    def test_compatible_png_passes_through(self) -> None:
        sample = Path(__file__).resolve().parents[1] / "samples" / "image" / "logo.png"
        png = fill_to_png("figma_logo", sample.read_bytes())
        self.assertEqual(png, sample.read_bytes())
        self._assert_decodes(png, (32, 32))

    def test_incompatible_png_without_pillow_names_the_asset(self) -> None:
        with mock.patch.dict(sys.modules, {"PIL": None}):
            with self.assertRaises(FigmaImageError) as caught:
                fill_to_png("figma_logo", _minimal_png(bit_depth=1, interlace=1))
        self.assertIn("figma_logo", str(caught.exception))

    def test_jpeg_without_pillow_names_the_asset(self) -> None:
        with mock.patch.dict(sys.modules, {"PIL": None}):
            with self.assertRaises(FigmaImageError) as caught:
                fill_to_png("figma_logo", _JPEG_1X1)
        self.assertIn("figma_logo", str(caught.exception))
        self.assertIn("Pillow", str(caught.exception))

    @unittest.skipUnless(_pillow_available(), "Pillow is an optional import dependency")
    def test_jpeg_fill_becomes_png_codegen_can_decode(self) -> None:
        png = fill_to_png("figma_logo", _JPEG_1X1)
        self._assert_decodes(png, (1, 1))

    @unittest.skipUnless(_pillow_available(), "Pillow is an optional import dependency")
    def test_low_depth_png_becomes_decodable(self) -> None:
        from PIL import Image
        import io

        buffer = io.BytesIO()
        Image.new("1", (2, 2), 0).save(buffer, format="PNG")
        png = fill_to_png("figma_logo", buffer.getvalue())
        self._assert_decodes(png, (2, 2))

    @unittest.skipUnless(_pillow_available(), "Pillow is an optional import dependency")
    def test_adam7_png_is_rejected_then_converted(self) -> None:
        original = _adam7_gray_png(0x3C)
        self.assertEqual(original[28], 1)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "adam7.png"
            path.write_bytes(original)
            with self.assertRaises(ValueError) as caught:
                decode_png(path)
        self.assertIn("Interlaced", str(caught.exception))
        converted = fill_to_png("figma_logo", original)
        self.assertEqual(converted[28], 0)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "converted.png"
            path.write_bytes(converted)
            _width, _height, pixels = decode_png(path)
        self._assert_decodes(converted, (1, 1))
        self.assertEqual(pixels[:4], bytes((0x3C, 0x3C, 0x3C, 255)))

    def test_unknown_fill_names_the_asset(self) -> None:
        with self.assertRaises(FigmaImageError) as caught:
            fill_to_png("figma_logo", b"GIF89a-not-a-png")
        self.assertIn("figma_logo", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
