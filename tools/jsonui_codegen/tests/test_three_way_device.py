#!/usr/bin/env python3
"""Pure tests for the device (fourth leg) pixel comparison."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "wasm"))

from check_three_way import compare_trees, evaluate_three_way_sample, host_dump, pixel_diff  # noqa: E402


class DevicePixelDiffTest(unittest.TestCase):
    def test_identical_frames(self) -> None:
        device = bytes(range(64))
        # Host stores each 2-byte RGB565 pixel in a 3-byte lv_color_t slot, but
        # the leading width*height*2 bytes are the display data.
        host = device + b"\x00" * 32
        changed, total = pixel_diff(
            host,
            device,
            expected_width=8,
            expected_height=4,
            other_width=8,
            other_height=4,
            other_format="rgb565",
            other_declared_bytes=64,
        )
        self.assertEqual((changed, total), (0, 32))
        self.assertEqual(pixel_diff(host, device), (0, 32))

    def test_single_changed_pixel(self) -> None:
        device = bytearray(range(64))
        device[0] ^= 0xFF
        changed, total = pixel_diff(
            bytes(range(64)) + b"\x00" * 32,
            bytes(device),
            expected_width=8,
            expected_height=4,
            other_width=8,
            other_height=4,
            other_format="rgb565",
            other_declared_bytes=64,
        )
        self.assertEqual((changed, total), (1, 32))

    def test_truncated_prefix_matching_frame_fails_closed(self) -> None:
        full_device = bytes(range(64))
        host = full_device + b"\x00" * 32
        truncated = full_device[:16]
        changed, total = pixel_diff(
            host,
            truncated,
            expected_width=8,
            expected_height=4,
            other_width=8,
            other_height=4,
            other_format="rgb565",
            other_declared_bytes=len(truncated),
        )
        self.assertEqual((changed, total), (32, 32))
        # Even without explicit metadata, arbitrary prefix slicing is rejected.
        changed_no_meta, total_no_meta = pixel_diff(b"\x00" * 10, b"\x00" * 4)
        self.assertGreater(changed_no_meta, 0)
        self.assertGreater(total_no_meta, 0)
        # A host frame shorter than the device frame fails closed.
        self.assertEqual(pixel_diff(b"\x00" * 2, b"\x00" * 4), (2, 4))

    def test_swapped_dimensions_fail_closed(self) -> None:
        frame = bytes(range(64))
        host = frame + b"\x00" * 32
        changed, total = pixel_diff(
            host,
            frame,
            expected_width=8,
            expected_height=4,
            other_width=4,
            other_height=8,
            other_format="rgb565",
            other_declared_bytes=64,
        )
        self.assertEqual((changed, total), (32, 32))

    def test_empty_device_frame_fails_closed(self) -> None:
        changed, total = pixel_diff(b"\x00" * 10, b"")
        self.assertEqual((changed, total), (10, 10))


class ThreeWayHostAotParityTest(unittest.TestCase):
    def test_fails_when_only_host_aot_pixels_differ(self) -> None:
        tree = {"type": "obj", "x": 0, "y": 0, "w": 8, "h": 4, "children": []}
        packed = bytes(range(64))
        host_rt = packed + b"\x00" * 32
        mutated = bytearray(packed)
        mutated[0] ^= 0xFF
        host_aot = bytes(mutated) + b"\x00" * 32
        verdict = evaluate_three_way_sample(
            host_runtime_tree=tree,
            host_aot_tree=tree,
            wasm_tree={"id": "root", **tree},
            host_runtime_raw=host_rt,
            host_runtime_meta=(8, 4, "rgb565"),
            host_aot_raw=host_aot,
            host_aot_meta=(8, 4, "rgb565"),
            wasm_raw=packed,
            wasm_width=8,
            wasm_height=4,
            wasm_format="rgb565",
            wasm_bytes=64,
        )
        self.assertFalse(verdict["ok"])
        self.assertEqual((verdict["wasm_changed"], verdict["wasm_total"]), (0, 32))
        self.assertEqual((verdict["aot_changed"], verdict["aot_total"]), (1, 32))

    def test_passes_when_all_three_frames_match(self) -> None:
        tree = {"type": "obj", "x": 0, "y": 0, "w": 8, "h": 4, "children": []}
        packed = bytes(range(64))
        host_padded = packed + b"\x00" * 32
        verdict = evaluate_three_way_sample(
            host_runtime_tree=tree,
            host_aot_tree=tree,
            wasm_tree={"id": "root", **tree},
            host_runtime_raw=host_padded,
            host_runtime_meta=(8, 4, "rgb565"),
            host_aot_raw=host_padded,
            host_aot_meta=(8, 4, "rgb565"),
            wasm_raw=packed,
            wasm_width=8,
            wasm_height=4,
            wasm_format="rgb565",
            wasm_bytes=64,
        )
        self.assertTrue(verdict["ok"])
        self.assertEqual(verdict["aot_changed"], 0)

    def test_host_dump_passes_asset_path_in_aot_mode(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / "sample_aot"
            out.with_suffix(".json").write_text('{"type":"obj"}', encoding="utf-8")
            with mock.patch("check_three_way.subprocess.run") as run_mock:
                host_dump(
                    root / "exe",
                    "font",
                    "aot",
                    root / "root.json",
                    "font_demo",
                    out,
                    asset_path=root / "staged_assets",
                )
            cmd = run_mock.call_args[0][0]
            self.assertIn("--asset-path", cmd)
            self.assertIn(str(root / "staged_assets"), cmd)

    def test_compare_trees_applies_tolerance_only_to_geometry_fields(self) -> None:
        base = {
            "type": "button",
            "x": 10,
            "y": 20,
            "w": 100,
            "h": 40,
            "text": "OK",
            "bg_color": 0x102030,
            "bg_opa": 255,
            "radius": 8,
            "border_width": 0,
            "text_color": 0xFFFFFF,
            "opa": 255,
            "pad_left": 4,
            "hidden": False,
            "ext_click_pad": 0,
            "children": [],
        }
        # 1px coordinate/size difference is tolerated.
        shifted = {**base, "x": 11, "y": 19, "w": 101, "h": 39}
        self.assertEqual(compare_trees(base, shifted, tolerance=1), [])
        # >1px coordinate difference fails.
        self.assertTrue(compare_trees(base, {**base, "x": 12}, tolerance=1))

        # Boolean visibility (`hidden`), interaction (`ext_click_pad`), and colors
        # must NEVER be swallowed by pixel tolerance.
        self.assertTrue(compare_trees(base, {**base, "hidden": True}, tolerance=1))
        self.assertTrue(compare_trees(base, {**base, "ext_click_pad": 1}, tolerance=1))
        self.assertTrue(compare_trees(base, {**base, "bg_color": 0x102031}, tolerance=1))
        self.assertTrue(compare_trees(base, {**base, "text_color": 0xFFFFFE}, tolerance=1))
        self.assertTrue(compare_trees(base, {**base, "opa": 254}, tolerance=1))

        # Full evaluate_three_way_sample fails when hidden or ext_click_pad differs
        # even when pixel frames are identical.
        packed = bytes(range(64))
        host_padded = packed + b"\x00" * 32
        for field, mutated_value in (("hidden", True), ("ext_click_pad", 1)):
            verdict = evaluate_three_way_sample(
                host_runtime_tree=base,
                host_aot_tree=base,
                wasm_tree={**base, field: mutated_value},
                host_runtime_raw=host_padded,
                host_runtime_meta=(8, 4, "rgb565"),
                host_aot_raw=host_padded,
                host_aot_meta=(8, 4, "rgb565"),
                wasm_raw=packed,
                wasm_width=8,
                wasm_height=4,
                wasm_format="rgb565",
                wasm_bytes=64,
            )
            self.assertFalse(verdict["ok"], f"expected failure when {field} differs")
            self.assertTrue(verdict["runtime_diffs"])


if __name__ == "__main__":
    unittest.main()
