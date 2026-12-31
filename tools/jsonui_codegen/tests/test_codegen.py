"""Unit tests for the JSON UI AOT emitter (stdlib unittest only)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jsonui_codegen.annotations import (  # noqa: E402
    apply_annotations,
    load_aot_annotations,
    load_document_preload,
)
from jsonui_codegen.emitter import Emitter  # noqa: E402
from jsonui_codegen.emit_flow import action_bindings, render_flow_functions  # noqa: E402
from jsonui_codegen.emit_init import render_init  # noqa: E402
from jsonui_codegen.emit_i18n import i18n_plan  # noqa: E402
from jsonui_codegen.errors import CodegenError  # noqa: E402
from jsonui_codegen.cli import _parse_target, _rewrite_saved_resource_paths  # noqa: E402
from jsonui_codegen.export_project import export_project  # noqa: E402
from jsonui_codegen.ir import collect_binding_types, iter_nodes, validate_ir  # noqa: E402
from jsonui_codegen.rules import default_rules, validate_rules  # noqa: E402
from jsonui_codegen.document_schema import build_document_schema  # noqa: E402
from jsonui_codegen.schema import build_schema  # noqa: E402


def style() -> dict:
    return {
        "bg_color": None, "bg_gradient_color": None, "bg_gradient_direction": None,
        "text_color": None, "border_color": None, "line_color": None,
        "arc_color": None, "arc_gradient_color": None, "font": None,
        "bg_main_stop": None, "bg_gradient_stop": None, "bg_gradient_opacity": None,
        "border_width": 0, "radius": 0, "padding": 0,
        "padding_left": None, "padding_right": None, "padding_top": None, "padding_bottom": None,
        "margin": 0, "margin_left": None, "margin_right": None,
        "margin_top": None, "margin_bottom": None,
        "shadow_width": 0, "shadow_offset_x": 0, "shadow_offset_y": 0, "shadow_color": None,
        "opacity": 255, "line_width": 0, "image_opacity": 255,
        "image_recolor": None, "image_recolor_opacity": None,
        "font_size": 16, "image_font_size": None, "text_align": None,
        "arc_width": None, "arc_opacity": None, "arc_gradient_segments": None,
        "arc_rounded": None, "clip_corner": None,
    }


def node(
    path: str,
    kind: str,
    *,
    props=None,
    events=None,
    bindings=None,
    children=None,
    style_override=None,
) -> dict:
    return {
        "path": path,
        "id": path.rsplit("/", 1)[-1],
        "type": kind,
        "common": {
            "disabled": False, "clickable": kind != "Label", "scrollable": kind in ("Screen", "Container"),
            "press_lock": True, "hidden": False, "angle": 0, "zoom": 256,
            "pivot_x": {"percent": False, "value": 0}, "pivot_y": {"percent": False, "value": 0},
        },
        "props": props or {},
        "layout": {
            "type": "None", "flex_flow": "Column", "main_align": "Start", "cross_align": "Start",
            "gap": 0, "grid_template_columns": [], "grid_template_rows": [],
        },
        "placement": {
            "mode": "Absolute", "width": {"mode": "Wrap", "value": 0},
            "height": {"mode": "Wrap", "value": 0}, "aspect_ratio": None,
            "x": {"mode": "Fixed", "value": 0}, "y": {"mode": "Fixed", "value": 0},
            "align": "TopLeft", "relative_to": "", "grid_column": 0, "grid_row": 0,
            "grid_column_span": 1, "grid_row_span": 1, "align_self": "Start", "flex_grow": 0,
        },
        "style": style_override or style(),
        "resolved_font": {},
        "resolved_image": {},
        "state_styles": {},
        "part_styles": {},
        "bindings": bindings or {},
        "animations": [],
        "events": events or [],
        "children": children or [],
    }


def document() -> dict:
    root = node(
        "/demo", "Screen",
        props={},
        children=[
            node(
                "/demo/title", "Label",
                props={"text": "Hello"},
                bindings={"labelProps.text": "title_text"},
                style_override={**style(), "text_color": "#FFFFFF", "font_size": 20},
            ),
            node(
                "/demo/cta", "Button",
                events=[{
                    "type": "Clicked",
                    "action": "clicked",
                    "effects": [{
                        "type": "SetProperties",
                        "target": "self",
                        "updates": [{
                            "target": "/demo/title",
                            "field": "labelProps.text",
                            "value": "Clicked!",
                        }],
                    }],
                }],
            ),
        ],
    )
    return {
        "schema": "jsonui-ir/1",
        "source": {"doc": "demo/root.json", "version": "0.1.1"},
        "images": [],
        "fonts": [],
        "constants": {},
        "flows": [],
        "screens": [{"id": "demo", "mount_mode": "Eager", "root": root}],
    }


class IrTests(unittest.TestCase):
    def test_validate_accepts_document(self) -> None:
        validate_ir(document())

    def test_validate_rejects_bad_schema(self) -> None:
        broken = document()
        broken["schema"] = "nope"
        with self.assertRaises(CodegenError):
            validate_ir(broken)

    def test_validate_rejects_unknown_top_level_field(self) -> None:
        broken = document()
        broken["metadata"] = {}
        with self.assertRaises(CodegenError) as context:
            validate_ir(broken)
        self.assertEqual(context.exception.code, "E008")

    def test_validate_allows_sidecar(self) -> None:
        with_sidecar = document()
        with_sidecar["sidecar"] = {"vendor": {"custom": 1}}
        validate_ir(with_sidecar)

    def test_parse_target_spec(self) -> None:
        self.assertEqual(
            _parse_target("phone=width=320,height=480,density=2.0"),
            ("phone", "width=320,height=480,density=2.0"),
        )
        with self.assertRaises(CodegenError) as context:
            _parse_target("missing-env")
        self.assertEqual(context.exception.code, "E101")
        with self.assertRaises(CodegenError):
            _parse_target("bad/name=width=320")

    def test_iter_nodes(self) -> None:
        paths = [item["path"] for item in iter_nodes(document()["screens"][0]["root"])]
        self.assertEqual(paths, ["/demo", "/demo/title", "/demo/cta"])

    def test_binding_table_is_rules_driven(self) -> None:
        """rules.json is the single source for both the subject type and the C call."""
        ir = document()
        rules = default_rules()
        self.assertEqual(collect_binding_types(ir), {"title_text": "string"})
        self.assertEqual(collect_binding_types(ir, rules), {"title_text": "string"})
        rules["bindings"]["labelProps.text"]["type"] = "int"
        self.assertEqual(collect_binding_types(ir, rules), {"title_text": "int"})
        rules["bindings"]["labelProps.text"]["call"] = "jsonui_bind_custom"
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            Emitter("demo", ir, rules, out).write()
            pages = (out / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("jsonui_bind_custom(", pages)
            self.assertNotIn("jsonui_bind_label_text(", pages)

    def test_binding_rules_validation(self) -> None:
        rules = default_rules()
        rules["bindings"]["labelProps.text"] = {"call": "x"}
        with self.assertRaises(CodegenError) as context:
            validate_rules(rules)
        self.assertEqual(context.exception.code, "E080")
        rules = default_rules()
        del rules["bindings"]
        with self.assertRaises(CodegenError) as context:
            validate_rules(rules)
        self.assertEqual(context.exception.code, "E080")

    def test_collect_binding_types(self) -> None:
        self.assertEqual(collect_binding_types(document()), {"title_text": "string"})


class RulesTests(unittest.TestCase):
    def test_rules_cover_all_style_fields(self) -> None:
        rules = default_rules()
        validate_rules(rules)
        known = {
            entry["ir"][len("style."):]
            for entry in rules["properties"].values()
            if isinstance(entry.get("ir"), str) and entry["ir"].startswith("style.")
        }
        self.assertEqual(set(style()), known)


class SchemaTests(unittest.TestCase):
    def test_schema_follows_rules(self) -> None:
        rules = default_rules()
        schema = build_schema(rules)
        node_schema = schema["$defs"]["node"]
        self.assertEqual(node_schema["properties"]["type"]["enum"], list(rules["views"].keys()))
        self.assertIn("style", schema["$defs"])
        self.assertIn("common", schema["$defs"])
        self.assertIn("layout", schema["$defs"])
        self.assertIn("placement", schema["$defs"])

        style_schema = schema["$defs"]["style"]
        self.assertFalse(style_schema["additionalProperties"])
        self.assertEqual(style_schema["properties"]["bg_color"]["pattern"], "^#[0-9A-Fa-f]{6}$")
        self.assertEqual(
            style_schema["properties"]["text_align"]["enum"],
            list(rules["enums"]["textAlign"].keys()),
        )

        common_schema = schema["$defs"]["common"]
        self.assertEqual(common_schema["properties"]["disabled"]["type"], "boolean")
        self.assertEqual(common_schema["properties"]["angle"]["type"], "integer")
        self.assertEqual(common_schema["properties"]["pivot_x"]["type"], "object")

        layout_schema = schema["$defs"]["layout"]
        self.assertEqual(
            layout_schema["properties"]["type"]["enum"],
            list(rules["enums"]["layoutType"].keys()),
        )
        self.assertEqual(
            layout_schema["properties"]["grid_template_columns"]["items"]["properties"]["mode"]["enum"],
            list(rules["enums"]["sizeMode"].keys()),
        )

        placement_schema = schema["$defs"]["placement"]
        self.assertEqual(
            placement_schema["properties"]["mode"]["enum"],
            list(rules["enums"]["placementMode"].keys()),
        )
        self.assertEqual(
            placement_schema["properties"]["width"]["properties"]["mode"]["enum"],
            list(rules["enums"]["sizeMode"].keys()),
        )
        self.assertEqual(
            placement_schema["properties"]["x"]["properties"]["mode"]["enum"],
            list(rules["enums"]["offsetMode"].keys()),
        )
        self.assertEqual(placement_schema["properties"]["relative_to"]["type"], "string")

    def test_schema_is_json_serializable(self) -> None:
        import json

        text = json.dumps(build_schema(default_rules()))
        self.assertIn("jsonui-ir.schema.json", text)

    def test_schema_has_per_view_props(self) -> None:
        schema = build_schema(default_rules())
        conditions = schema["$defs"]["node"]["allOf"]
        by_view = {
            condition["if"]["properties"]["type"]["const"]: condition
            for condition in conditions
        }
        label_props = by_view["Label"]["then"]["properties"]["props"]
        self.assertEqual(label_props["properties"]["text"]["type"], "string")
        self.assertFalse(label_props["additionalProperties"])
        slider_props = by_view["Slider"]["then"]["properties"]["props"]
        self.assertIn("step", slider_props["properties"])


class EmitterTests(unittest.TestCase):
    def emit(self, ir: dict, out: Path) -> list[Path]:
        return Emitter("demo", ir, default_rules(), out).write()

    def test_generates_expected_files_and_calls(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            written = self.emit(document(), out)
            names = {path.name for path in written}
            self.assertIn("jsonui_demo_pages.c", names)
            self.assertIn("jsonui_demo_init.c", names)
            pages = (out / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("lv_obj_t *demo_page_create(lv_obj_t *parent)", pages)
            self.assertIn('jsonui_bind_label_text(', pages)
            self.assertIn("LV_EVENT_CLICKED", pages)
            self.assertIn("jsonui_bind_event(", pages)
            self.assertIn("jsonui_apply_position(reg,", pages)
            init = (out / "jsonui_demo_init.c").read_text(encoding="utf-8")
            self.assertIn('jsonui_subject_register_string("title_text", "")', init)
            self.assertIn("jsonui_screens_register(", init)

    def test_deterministic_output(self) -> None:
        with tempfile.TemporaryDirectory() as left, tempfile.TemporaryDirectory() as right:
            self.emit(document(), Path(left))
            self.emit(document(), Path(right))
            for name in ("jsonui_demo_pages.c", "jsonui_demo_init.c", "jsonui_demo.h"):
                self.assertEqual(
                    (Path(left) / name).read_text(encoding="utf-8"),
                    (Path(right) / name).read_text(encoding="utf-8"),
                )

    def test_unknown_style_property_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"][0]["style"]["unknown_style"] = 1
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E040")

    def test_unknown_view_prop_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"][0]["props"]["bogus"] = "x"
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E040")

    def test_unknown_common_property_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["common"]["unknown_common"] = True
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E040")

    def test_range_step_default_is_accepted(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node("/demo/slider", "Slider", props={"min": 0, "max": 100, "value": 20, "step": 1})
        )
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("lv_slider_set_range(", pages)
            self.assertNotIn("jsonui_range_snap_register(", pages)

    def test_non_default_range_step_emits_snap_registration(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node("/demo/slider", "Slider", props={"min": 0, "max": 100, "value": 20, "step": 10})
        )
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("jsonui_range_snap_register(", pages)
            self.assertIn(", 0, 100, 10);", pages)

    def test_range_step_must_be_a_positive_integer(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node("/demo/slider", "Slider", props={"min": 0, "max": 100, "value": 20, "step": 0})
        )
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E055")
        self.assertIn("positive integer", context.exception.message)

    def test_click_area_is_emitted(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"][0]["common"]["click_area"] = 8
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("lv_obj_set_ext_click_area(", pages)

    def test_default_click_area_is_not_emitted(self) -> None:
        ir = document()
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertNotIn("lv_obj_set_ext_click_area(", pages)

    def test_button_children_clear_clickable_and_scrollable(self) -> None:
        ir = document()
        cta = ir["screens"][0]["root"]["children"][1]
        cta["children"] = [node("/demo/cta/ico", "Container")]
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn(
                "lv_obj_remove_flag(n__demo_cta_ico, (lv_obj_flag_t)(LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE));",
                pages,
            )

    def test_negative_click_area_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"][0]["common"]["click_area"] = -1
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E056")
        self.assertIn("clickArea", context.exception.message)

    def test_unsupported_view_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(node("/demo/tile", "TileView"))
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E010")

    def test_switch_emits_default_styles_matching_lvgl_backend(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(node("/demo/sw1", "Switch"))
        omitted = style()
        omitted["radius"] = None
        ir["screens"][0]["root"]["children"].append(
            node("/demo/sw_default", "Switch", style_override=omitted)
        )
        zero = style()
        zero["radius"] = 0
        ir["screens"][0]["root"]["children"].append(
            node("/demo/sw_zero", "Switch", style_override=zero)
        )
        round12 = style()
        round12["radius"] = 12
        ir["screens"][0]["root"]["children"].append(
            node("/demo/sw_round", "Switch", style_override=round12)
        )
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn(
                "lv_obj_set_style_bg_color(n__demo_sw1, lv_color_hex(0x2563EB), "
                "(lv_style_selector_t)LV_PART_INDICATOR | (lv_style_selector_t)LV_STATE_CHECKED);",
                pages,
            )
            self.assertIn("lv_obj_set_style_bg_color(n__demo_sw1, lv_color_hex(0xFFFFFF), LV_PART_KNOB);", pages)
            self.assertIn("lv_obj_set_style_pad_all(n__demo_sw1, -3, LV_PART_KNOB);", pages)
            self.assertIn(
                "lv_obj_set_style_radius(n__demo_sw_default, LV_RADIUS_CIRCLE, LV_PART_MAIN);", pages
            )
            self.assertNotIn("jsonui_set_num(n__demo_sw_default, LV_STYLE_RADIUS,", pages)
            # Explicit radius: 0 must override the switch default circle, matching gui_lvgl.
            self.assertIn(
                "jsonui_set_num(n__demo_sw_zero, LV_STYLE_RADIUS, 0, LV_PART_MAIN);", pages
            )
            self.assertIn(
                "jsonui_set_num(n__demo_sw_round, LV_STYLE_RADIUS, 12, LV_PART_MAIN);", pages
            )

    def test_draggable_progress_bar_emits_drag_callback_and_non_draggable_does_not(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node(
                "/demo/drag_bar",
                "ProgressBar",
                props={"min": 0, "max": 100, "value": 40, "step": 1, "draggable": True},
            )
        )
        ir["screens"][0]["root"]["children"].append(
            node(
                "/demo/static_bar",
                "ProgressBar",
                props={"min": 0, "max": 100, "value": 60, "step": 1},
            )
        )
        with tempfile.TemporaryDirectory() as directory:
            self.emit(ir, Path(directory))
            pages = (Path(directory) / "jsonui_demo_pages.c").read_text(encoding="utf-8")
            self.assertIn("static void jsonui_bar_drag_event_cb(lv_event_t *e)", pages)
            self.assertIn(
                "lv_obj_add_event_cb(n__demo_drag_bar, jsonui_bar_drag_event_cb, LV_EVENT_PRESSING, NULL);",
                pages,
            )
            self.assertIn(
                "lv_obj_add_event_cb(n__demo_drag_bar, jsonui_bar_drag_event_cb, LV_EVENT_CLICKED, NULL);",
                pages,
            )
            self.assertNotIn("lv_obj_add_event_cb(n__demo_static_bar, jsonui_bar_drag_event_cb", pages)
            # Drag mapping follows the actual bar orientation (horizontal and vertical)
            # and normalizes by the distance between the first and last pixel, so the
            # first/last pixels map exactly to min/max; single-pixel axes are skipped.
            self.assertIn("lv_bar_orientation_t orientation = lv_bar_get_orientation(bar);", pages)
            self.assertIn("orientation == LV_BAR_ORIENTATION_HORIZONTAL", pages)
            self.assertIn("orientation == LV_BAR_ORIENTATION_AUTO && w >= h", pages)
            self.assertIn("int32_t axis_len = horizontal ? w : h;", pages)
            self.assertIn("if (axis_len <= 1)", pages)
            self.assertIn("int32_t max_rel = axis_len - 1;", pages)
            self.assertIn("rel = rtl ? coords.x2 - pt.x : pt.x - coords.x1;", pages)
            self.assertIn("rel = coords.y2 - pt.y;", pages)
            self.assertIn("if (rel < 0) rel = 0;", pages)
            self.assertIn("if (rel > max_rel) rel = max_rel;", pages)
            self.assertIn(
                "int32_t val = mn + (int32_t)(((int64_t)rel * (mx - mn) + max_rel / 2) / max_rel);",
                pages,
            )

    def test_frame_view_emits_apply(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node(
                "/demo/frame",
                "FrameView",
                props={
                    "auto_register_output": True,
                    "output_name": "/demo/output",
                    "color_format": "RGB565",
                },
            )
        )
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            self.emit(ir, out)
            pages = (out / "jsonui_demo_pages.c").read_text(encoding="utf-8")
        self.assertIn(
            'jsonui_registry_find(reg, "/demo/frame")',
            pages,
        )
        self.assertIn(
            'jsonui_frame_view_apply(v, "/demo/output", true, JSONUI_FRAME_RGB565)',
            pages,
        )

    def test_frame_view_requires_auto_register(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"].append(
            node(
                "/demo/frame",
                "FrameView",
                props={"auto_register_output": False, "color_format": "RGB565"},
            )
        )
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E011")

    def test_prewarm_annotation_sets_descriptor(self) -> None:
        ir = document()
        ir["sidecar"] = {"screens": {"demo": {"prewarm": True}}}
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            self.emit(ir, out)
            init = (out / "jsonui_demo_init.c").read_text(encoding="utf-8")
        self.assertIn('"demo", "/demo", demo_page_create, false, true,', init)
        self.assertIn("demo_page_create_begin", init)

    def test_stage_annotation_sets_descriptor(self) -> None:
        ir = document()
        ir["sidecar"] = {
            "screens": {"demo": {"stage": {"budget_us": 3000, "interval_ms": 20}}}
        }
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            self.emit(ir, out)
            init = (out / "jsonui_demo_init.c").read_text(encoding="utf-8")
        self.assertIn(
            '"demo", "/demo", demo_page_create, false, false, true, 3000, 20, '
            "demo_page_create_begin",
            init,
        )

    def test_load_aot_annotations(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "root.json"
            root.write_text(
                json.dumps(
                    {
                        "assets": [
                            {"type": "viewScreen", "id": "a", "aot": {"prewarm": True}},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            (Path(directory) / "root.aot.json").write_text(
                json.dumps({"screens": {"b": {"prewarm": True}}}), encoding="utf-8"
            )
            (Path(directory) / "c.aot.json").write_text(
                json.dumps({"prewarm": True}), encoding="utf-8"
            )
            annotations = load_aot_annotations(str(root), ["a", "b", "c"])
        self.assertTrue(annotations["a"]["prewarm"])
        self.assertTrue(annotations["b"]["prewarm"])
        self.assertTrue(annotations["c"]["prewarm"])

    def test_apply_annotations_merges_sidecar(self) -> None:
        ir = document()
        apply_annotations(ir, {"demo": {"prewarm": True}})
        self.assertTrue(ir["sidecar"]["screens"]["demo"]["prewarm"])

    def test_load_document_preload(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "root.json"
            root.write_text(json.dumps({"assets": []}), encoding="utf-8")
            (Path(directory) / "root.aot.json").write_text(
                json.dumps({"preload": {"images": {"logo": "eager"}}}), encoding="utf-8"
            )
            preload = load_document_preload(str(root))
        self.assertEqual(preload["images"]["logo"], "eager")

    def test_preload_defaults_to_lazy(self) -> None:
        ir = document()
        ir["images"] = [{"id": "logo"}]
        text = render_init("demo", ir, {})
        self.assertIn("jsonui_image_set_lazy_loader(demo_lazy_image)", text)
        self.assertIn('jsonui_image_register("logo", &jsonui_image_logo)', text)
        self.assertIn("bool demo_resource_load(const char *id)", text)

    def test_preload_eager_and_ondemand(self) -> None:
        ir = document()
        ir["images"] = [{"id": "a"}, {"id": "b"}, {"id": "c"}]
        ir["sidecar"] = {"preload": {"images": {"a": "eager", "b": "ondemand"}}}
        text = render_init("demo", ir, {})
        self.assertIn('jsonui_image_register("a", &jsonui_image_a)', text)
        self.assertIn('if (strcmp(id, "b") == 0)', text)
        self.assertIn('if (strcmp(id, "c") == 0)', text)
        self.assertNotIn('if (strcmp(id, "a") == 0)', text)

    def test_preload_font_eager(self) -> None:
        ir = document()
        ir["fonts"] = [{"id": "main", "primary_src": "font.ttf", "image_font_height": 16}]
        ir["sidecar"] = {"preload": {"fonts": {"main": "eager"}}}
        text = render_init("demo", ir, {})
        self.assertIn('jsonui_font_register_file("main"', text)
        self.assertIn("s_demo_asset_path", text)
        self.assertNotIn("jsonui_font_set_lazy_loader", text)

    def test_preload_rejects_unknown_tier(self) -> None:
        ir = document()
        ir["images"] = [{"id": "logo"}]
        ir["sidecar"] = {"preload": {"images": {"logo": "bogus"}}}
        with self.assertRaises(CodegenError) as context:
            render_init("demo", ir, {})
        self.assertEqual(context.exception.code, "E103")

    def test_preload_rejects_unknown_resource(self) -> None:
        ir = document()
        ir["sidecar"] = {"preload": {"images": {"missing": "lazy"}}}
        with self.assertRaises(CodegenError) as context:
            render_init("demo", ir, {})
        self.assertEqual(context.exception.code, "E104")

    def test_i18n_table_and_binding(self) -> None:
        ir = document()
        ir["sidecar"] = {
            "i18n": {
                "default": "en",
                "languages": ["en", "zh_CN"],
                "texts": {"Hello": {"en": "Hello", "zh_CN": "你好"}},
            }
        }
        init = render_init("demo", ir, {})
        self.assertIn("demo_i18n_languages", init)
        self.assertIn("void demo_set_language(const char *language)", init)
        self.assertIn("jsonui_i18n_set_resolver(demo_i18n_resolve)", init)
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            self.emit(ir, out)
            pages = (out / "jsonui_demo_pages.c").read_text(encoding="utf-8")
        self.assertIn(
            'jsonui_i18n_bind(n__demo_title, JSONUI_I18N_LABEL, "Hello")', pages
        )

    def test_i18n_requires_all_languages(self) -> None:
        ir = document()
        ir["sidecar"] = {
            "i18n": {
                "default": "en",
                "languages": ["en", "zh_CN"],
                "texts": {"Hello": {"en": "Hello"}},
            }
        }
        with self.assertRaises(CodegenError) as context:
            i18n_plan(ir)
        self.assertEqual(context.exception.code, "E105")

    def test_i18n_rejects_unknown_default(self) -> None:
        ir = document()
        ir["sidecar"] = {
            "i18n": {
                "default": "fr",
                "languages": ["en"],
                "texts": {"Hello": {"en": "Hello"}},
            }
        }
        with self.assertRaises(CodegenError) as context:
            i18n_plan(ir)
        self.assertEqual(context.exception.code, "E105")

    def test_unsupported_binding_fails_fast(self) -> None:
        ir = document()
        ir["screens"][0]["root"]["children"][0]["bindings"] = {"style.badField": "key"}
        with tempfile.TemporaryDirectory() as directory, self.assertRaises(CodegenError) as context:
            self.emit(ir, Path(directory))
        self.assertEqual(context.exception.code, "E030")


class DocumentSchemaTests(unittest.TestCase):
    def test_document_schema_follows_rules(self) -> None:
        schema = build_document_schema(default_rules())
        self.assertIn("assets", schema["properties"])
        self.assertIn("variants", schema["properties"])
        self.assertIn("bgColor", schema["$defs"]["style"]["properties"])
        self.assertIn("fontSize", schema["$defs"]["style"]["properties"])
        self.assertIn("textInputProps", schema["$defs"]["view"]["properties"])
        self.assertIn("imageSet", json.dumps(schema["$defs"]["asset"]))
        self.assertIn("screenFlow", json.dumps(schema["$defs"]["asset"]))

    def test_document_schema_is_json_serializable(self) -> None:
        text = json.dumps(build_document_schema(default_rules()))
        self.assertIn("jsonui-document.schema.json", text)
        self.assertIn("bgColor", text)


class ExportProjectTests(unittest.TestCase):
    def test_export_writes_native_project(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "hello"
            export_project(doc, out, name="hello", repo=root)
            self.assertTrue((out / "generated" / "file_list_gen.cmake").is_file())
            self.assertTrue((out / "generated" / "jsonui_app_facade.c").is_file())
            self.assertTrue((out / "design" / "root.json").is_file())
            self.assertTrue((out / "user" / "app_hooks.cpp").is_file())
            self.assertTrue((out / "user" / "app_hooks.h").is_file())
            self.assertTrue((out / "user" / "upgrade-report.json").is_file())
            self.assertTrue((out / "host" / "CMakeLists.txt").is_file())
            self.assertTrue((out / "host" / "main.cpp").is_file())
            self.assertTrue((out / "host" / "interaction_test.cpp").is_file())
            self.assertTrue((out / "host" / "interaction.json").is_file())
            self.assertTrue((out / "host" / "interaction_scenarios.h").is_file())
            scenario_header = (out / "host" / "interaction_scenarios.h").read_text(encoding="utf-8")
            self.assertIn('kSample = "hello"', scenario_header)
            self.assertIn("StepType::Click", scenario_header)
            self.assertIn("StepType::ExpectAction", scenario_header)
            self.assertTrue((out / "idf" / "main" / "interaction_scenarios.h").is_file())
            self.assertTrue((out / "idf" / "main" / "interaction_test.cpp").is_file())
            self.assertTrue((out / "build-interaction.sh").stat().st_mode & 0o111)
            self.assertTrue((out / "flash-interaction.sh").stat().st_mode & 0o111)
            self.assertTrue((out / "monitor-interaction.sh").stat().st_mode & 0o111)
            idf_cmake = (out / "idf" / "main" / "CMakeLists.txt").read_text(encoding="utf-8")
            self.assertIn("JSONUI_INTERACTION_TEST", idf_cmake)
            self.assertTrue((out / "idf" / "main" / "main.cpp").is_file())
            main_cpp = (out / "idf" / "main" / "main.cpp").read_text(encoding="utf-8")
            self.assertIn('manifest.id = "hello";', main_cpp)
            self.assertIn("jsonui_app_facade", main_cpp)
            self.assertIn("jsonui_app_on_action", main_cpp)
            self.assertIn("app_hooks_init", main_cpp)
            handler = (out / "generated" / "ui_handlers.c").read_text(encoding="utf-8")
            self.assertIn("app_hooks_action", handler)
            main_cmake = (out / "idf" / "main" / "CMakeLists.txt").read_text(encoding="utf-8")
            self.assertIn("JSONUI_GENERATED_SOURCES", main_cmake)
            host_cmake = (out / "host" / "CMakeLists.txt").read_text(encoding="utf-8")
            self.assertIn("hello_interaction", host_cmake)
            manifest = (out / "idf" / "main" / "idf_component.yml").read_text(encoding="utf-8")
            self.assertIn("override_path", manifest)
            self.assertTrue((out / "build.sh").stat().st_mode & 0o111)
            self.assertTrue((out / "flash.sh").stat().st_mode & 0o111)
            self.assertTrue((out / "README.md").is_file())

    def test_export_s31_profile_uses_s31_target(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "hello_s31"
            export_project(
                doc, out, name="hello_s31", board="esp32_s31_korvo1", repo=root
            )
            build_script = (out / "build.sh").read_text(encoding="utf-8")
            self.assertIn('IDF_TARGET="${IDF_TARGET:-esp32s31}"', build_script)
            self.assertIn('BOARD="${BOARD:-esp32_s31_korvo1}"', build_script)
            self.assertTrue((out / "idf" / "sdkconfig.defaults.esp32s31").is_file())
            self.assertFalse((out / "idf" / "sdkconfig").exists())

    def test_export_s3_profile_is_data_driven(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        for board in ("esp32s3", "esp32_s3_korvo2_v3", "esp32_s3_lcd_ev_board"):
            with self.subTest(board=board):
                with tempfile.TemporaryDirectory() as directory:
                    out = Path(directory) / "hello_s3"
                    export_project(doc, out, name="hello_s3", board=board, repo=root)
                    self.assertTrue((out / "idf" / "sdkconfig.defaults.esp32s3").is_file())
                    manifest = (out / "export-manifest.json").read_text(encoding="utf-8")
                    self.assertIn(f'"board": "{board}"', manifest)
                    self.assertIn('"experimental": true', manifest)

    def test_export_widgets_interaction_scenario(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "widgets" / "root.json"
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "widgets"
            export_project(doc, out, name="widgets", repo=root)
            scenario_header = (out / "host" / "interaction_scenarios.h").read_text(encoding="utf-8")
            self.assertIn('kSample = "widgets"', scenario_header)
            self.assertIn("StepType::ExpectLabel", scenario_header)
            host_cmake = (out / "host" / "CMakeLists.txt").read_text(encoding="utf-8")
            self.assertIn("widgets_interaction", host_cmake)

    def test_export_dump_tree_scenario_and_virtual_flags(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc_dir = Path(__file__).resolve().parents[3] / "tools" / "jsonui_codegen" / "samples" / "hello"
        with tempfile.TemporaryDirectory() as directory:
            doc_dir = Path(directory) / "hello"
            doc_dir.mkdir()
            doc = doc_dir / "root.json"
            doc.write_text(
                (root / "tools/jsonui_codegen/samples/hello/root.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            (doc_dir / "interactions.json").write_text(
                json.dumps(
                    {
                        "version": "jsonui-interaction/1",
                        "sample": "hello",
                        "steps": [
                            {"type": "expectScreen", "screen": "hello"},
                            {"type": "dumpTree"},
                        ],
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
            out = Path(directory) / "hello_dump"
            export_project(doc, out, name="hello_dump", repo=root)
            scenario_header = (out / "host" / "interaction_scenarios.h").read_text(encoding="utf-8")
            self.assertIn("StepType::DumpTree", scenario_header)
            firmware = (out / "idf" / "main" / "interaction_test.cpp").read_text(encoding="utf-8")
            self.assertIn("INTERACTION_DUMP_BEGIN", firmware)
            self.assertIn("ext_click_pad", firmware)
            main_cmake = (out / "idf" / "main" / "CMakeLists.txt").read_text(encoding="utf-8")
            self.assertIn("JSONUI_INTERACTION_VIRTUAL", main_cmake)
            build_script = (out / "build-interaction.sh").read_text(encoding="utf-8")
            self.assertIn("JSONUI_INTERACTION_VIRTUAL=ON", build_script)

    def test_export_accepts_recording_json(self) -> None:
        root = Path(__file__).resolve().parents[3]
        with tempfile.TemporaryDirectory() as directory:
            doc_dir = Path(directory) / "hello"
            doc_dir.mkdir()
            doc = doc_dir / "root.json"
            doc.write_text(
                (root / "tools/jsonui_codegen/samples/hello/root.json").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            recording = {
                "version": "jsonui-recording/1",
                "sample": "hello",
                "screen": "hello",
                "steps": [
                    {"type": "click", "label": "Click"},
                    {"type": "screenshot", "name": "after_click"},
                ],
            }
            (doc_dir / "recording.json").write_text(
                json.dumps(recording, indent=2) + "\n", encoding="utf-8"
            )
            out = Path(directory) / "hello-export"
            export_project(doc, out, name="hello", repo=root)
            scenario_header = (out / "host" / "interaction_scenarios.h").read_text(encoding="utf-8")
            self.assertIn('kSample = "hello"', scenario_header)
            self.assertIn("StepType::Click", scenario_header)
            device_cpp = (out / "idf" / "main" / "interaction_test.cpp").read_text(encoding="utf-8")
            self.assertIn("INTERACTION_PASS", device_cpp)

    def test_export_force_preserves_user_hooks(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "hello"
            export_project(doc, out, name="hello", repo=root)
            hook = out / "user" / "app_hooks.cpp"
            hook.write_text('// user marker\n' + hook.read_text(encoding="utf-8"), encoding="utf-8")
            export_project(doc, out, name="hello", repo=root, force=True)
            self.assertIn("// user marker", hook.read_text(encoding="utf-8"))
            report = (out / "user" / "upgrade-report.json").read_text(encoding="utf-8")
            self.assertIn('"status": "preserved"', report)

    def test_user_hook_upgrade_merges_new_signatures(self) -> None:
        from jsonui_codegen import export_project as ep

        custom = ep.HOOK_SOURCE.replace(
            "void app_hooks_init(void)\n{\n}",
            "void app_hooks_init(void)\n{\n    // user implementation\n}",
        )
        newer_source = ep.HOOK_SOURCE.replace(
            "void app_hooks_stop(void)\n{\n}",
            "void app_hooks_stop(void)\n{\n}\n\nvoid app_hooks_new_hook(void)\n{\n}",
        )
        outcome = ep.merge_user_hooks(newer_source, custom, kind="functions")
        self.assertEqual(outcome["status"], "merged")
        self.assertIn("// user implementation", outcome["text"])
        self.assertIn("app_hooks_new_hook", outcome["text"])
        self.assertEqual(outcome["text"].count("void app_hooks_init(void)"), 1)
        self.assertEqual(outcome["added"], ["void app_hooks_new_hook(void)"])
        self.assertIn("void app_hooks_init(void)", outcome["preserved"])
        # Merging twice must be byte-stable.
        again = ep.merge_user_hooks(newer_source, outcome["text"], kind="functions")
        self.assertEqual(again["status"], "preserved")
        self.assertEqual(again["text"], outcome["text"])

        newer_header = ep.HOOK_HEADER.replace(
            "void app_hooks_stop(void);",
            "void app_hooks_stop(void);\nvoid app_hooks_new_hook(void);",
        )
        header = ep.merge_user_hooks(newer_header, ep.HOOK_HEADER, kind="declarations")
        self.assertEqual(header["status"], "merged")
        self.assertEqual(header["added"], ["void app_hooks_new_hook(void);"])

    def test_user_hook_upgrade_keeps_legacy_files(self) -> None:
        from jsonui_codegen import export_project as ep

        legacy = '#include "app_hooks.h"\n\nvoid app_hooks_init(void) { /* custom */ }\n'
        outcome = ep.merge_user_hooks(ep.HOOK_SOURCE, legacy, kind="functions")
        self.assertEqual(outcome["status"], "preserved")
        self.assertEqual(outcome["text"], legacy)
        self.assertIn("legacy", outcome["reason"])

    def test_write_user_files_reports_a_semantic_upgrade(self) -> None:
        from jsonui_codegen import export_project as ep

        with tempfile.TemporaryDirectory() as directory:
            user = Path(directory) / "user"
            user.mkdir()
            (user / "app_hooks.cpp").write_text(
                "// owned by the application\n" + ep.HOOK_SOURCE, encoding="utf-8"
            )
            (user / "app_hooks.h").write_text(ep.HOOK_HEADER, encoding="utf-8")
            newer = ep.HOOK_SOURCE.replace(
                "void app_hooks_stop(void)\n{\n}",
                "void app_hooks_stop(void)\n{\n}\n\nvoid app_hooks_new_hook(void)\n{\n}",
            )
            original = dict(ep.USER_TEMPLATES)
            ep.USER_TEMPLATES.clear()
            ep.USER_TEMPLATES.update({**original, "app_hooks.cpp": newer})
            try:
                report = ep._write_user_files(user)
            finally:
                ep.USER_TEMPLATES.clear()
                ep.USER_TEMPLATES.update(original)
            source_report = next(item for item in report if item["file"] == "app_hooks.cpp")
            self.assertEqual(source_report["status"], "merged")
            self.assertEqual(source_report["added_hooks"], ["void app_hooks_new_hook(void)"])
            merged_text = (user / "app_hooks.cpp").read_text(encoding="utf-8")
            self.assertIn("// owned by the application", merged_text)
            self.assertIn("app_hooks_new_hook", merged_text)

    def test_write_user_files_seeds_from_hooks_template(self) -> None:
        from jsonui_codegen import export_project as ep

        with tempfile.TemporaryDirectory() as directory:
            user = Path(directory) / "user"
            user.mkdir()
            tmpl = Path(directory) / "custom_hooks.cpp"
            tmpl.write_text("// custom starter hooks\n" + ep.HOOK_SOURCE, encoding="utf-8")
            hdr = Path(directory) / "custom_hooks.h"
            hdr.write_text(
                ep.HOOK_HEADER.replace(
                    "void app_hooks_init(void);",
                    "void smart_home_register_backend(void (*cb)(const char *, const char *, int32_t, void *), void *);\n"
                    "void app_hooks_init(void);",
                ),
                encoding="utf-8",
            )
            report = ep._write_user_files(user, hooks_template=tmpl)
            source_report = next(item for item in report if item["file"] == "app_hooks.cpp")
            header_report = next(item for item in report if item["file"] == "app_hooks.h")
            self.assertEqual(source_report["status"], "added")
            self.assertEqual(header_report["status"], "added")
            self.assertIn("// custom starter hooks", (user / "app_hooks.cpp").read_text(encoding="utf-8"))
            self.assertIn("smart_home_register_backend", (user / "app_hooks.h").read_text(encoding="utf-8"))

    def test_upgrade_existing_header_preserves_multiline_declaration(self) -> None:
        import shutil
        import subprocess
        from jsonui_codegen import export_project as ep

        multiline_decl = (
            "void smart_home_register_backend(\n"
            "    void (*cb)(const char *entity_id, const char *attr, int32_t value, void *user_ctx),\n"
            "    void *user_ctx);\n"
        )
        with tempfile.TemporaryDirectory() as directory:
            user = Path(directory) / "user"
            user.mkdir()
            (user / "app_hooks.h").write_text(ep.HOOK_HEADER, encoding="utf-8")
            (user / "app_hooks.cpp").write_text(ep.HOOK_SOURCE, encoding="utf-8")

            tmpl = Path(directory) / "custom_hooks.cpp"
            tmpl.write_text(ep.HOOK_SOURCE, encoding="utf-8")
            hdr = Path(directory) / "custom_hooks.h"
            hdr.write_text(
                ep.HOOK_HEADER.replace(
                    "void app_hooks_init(void);",
                    multiline_decl + "void app_hooks_init(void);",
                ),
                encoding="utf-8",
            )

            report = ep._write_user_files(user, hooks_template=tmpl)
            header_report = next(item for item in report if item["file"] == "app_hooks.h")
            self.assertEqual(header_report["status"], "merged")
            merged_hdr = (user / "app_hooks.h").read_text(encoding="utf-8")
            self.assertIn(multiline_decl, merged_hdr)
            self.assertEqual(merged_hdr.count("smart_home_register_backend"), 1)
            self.assertNotIn("\n    void *user_ctx);\n\n", merged_hdr)

            second_report = ep._write_user_files(user, hooks_template=tmpl)
            second_hdr_report = next(item for item in second_report if item["file"] == "app_hooks.h")
            self.assertEqual(second_hdr_report["status"], "preserved")
            self.assertEqual(
                (user / "app_hooks.h").read_text(encoding="utf-8").count("smart_home_register_backend"),
                1,
            )

            cc = shutil.which("cc") or shutil.which("gcc")
            if cc:
                stub_dir = Path(directory) / "stubs"
                stub_dir.mkdir()
                (stub_dir / "lvgl.h").write_text(
                    "#pragma once\n#include <stdint.h>\ntypedef struct _lv_obj_t lv_obj_t;\n",
                    encoding="utf-8",
                )
                probe_c = Path(directory) / "probe.c"
                probe_c.write_text('#include "app_hooks.h"\n', encoding="utf-8")
                res = subprocess.run(
                    [cc, "-fsyntax-only", f"-I{stub_dir}", f"-I{user}", str(probe_c)],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(res.returncode, 0, f"merged app_hooks.h failed to compile:\n{res.stderr}")

    def test_hooks_template_upgrade_replaces_unmodified_starter_and_guards_custom_code(self) -> None:
        import shutil
        import subprocess
        from jsonui_codegen import export_project as ep
        from jsonui_codegen.errors import CodegenError

        stateful_hdr = (
            "#pragma once\n"
            "#include <stdint.h>\n"
            '#include "lvgl.h"\n'
            "#ifdef __cplusplus\n"
            'extern "C" {\n'
            "#endif\n"
            "/* jsonui:user-hooks-begin */\n"
            "void custom_register_backend(\n"
            "    void (*cb)(const char *id, int32_t value, void *ctx),\n"
            "    void *ctx);\n"
            "uint8_t app_hooks_wired_screen_mask(void);\n"
            "void app_hooks_init(void);\n"
            "void app_hooks_started(void);\n"
            "void app_hooks_action(const char *action, lv_obj_t *target);\n"
            "void app_hooks_stop(void);\n"
            "/* jsonui:user-hooks-end */\n"
            "#ifdef __cplusplus\n"
            "}\n"
            "#endif\n"
        )
        stateful_cpp = (
            '#include "app_hooks.h"\n'
            "namespace {\n"
            "static void (*s_cb)(const char *, int32_t, void *) = nullptr;\n"
            "static void *s_ctx = nullptr;\n"
            "static uint8_t current_mask(void) { return 0x7FU; }\n"
            "}\n"
            'extern "C" {\n'
            "/* jsonui:user-hooks-begin */\n"
            "void custom_register_backend(\n"
            "    void (*cb)(const char *id, int32_t value, void *ctx),\n"
            "    void *ctx) { s_cb = cb; s_ctx = ctx; }\n"
            "uint8_t app_hooks_wired_screen_mask(void) { return current_mask(); }\n"
            "void app_hooks_init(void) {}\n"
            "void app_hooks_started(void) {}\n"
            "void app_hooks_action(const char *action, lv_obj_t *target) { (void)action; (void)target; }\n"
            "void app_hooks_stop(void) {}\n"
            "/* jsonui:user-hooks-end */\n"
            "}\n"
        )

        with tempfile.TemporaryDirectory() as directory:
            tmpl_cpp = Path(directory) / "official_hooks.cpp"
            tmpl_hdr = Path(directory) / "official_hooks.h"
            tmpl_cpp.write_text(stateful_cpp, encoding="utf-8")
            tmpl_hdr.write_text(stateful_hdr, encoding="utf-8")

            stub_dir = Path(directory) / "stubs"
            stub_dir.mkdir()
            (stub_dir / "lvgl.h").write_text(
                "#pragma once\ntypedef struct _lv_obj_t lv_obj_t;\n",
                encoding="utf-8",
            )
            gxx = shutil.which("g++")

            # Case 1: Unmodified default starter -> atomically upgraded to full template unit
            user_plain = Path(directory) / "user_plain"
            user_plain.mkdir()
            (user_plain / "app_hooks.cpp").write_text(ep.HOOK_SOURCE, encoding="utf-8")
            (user_plain / "app_hooks.h").write_text(ep.HOOK_HEADER, encoding="utf-8")

            report = ep._write_user_files(user_plain, hooks_template=tmpl_cpp)
            by_file = {item["file"]: item for item in report}
            self.assertEqual(by_file["app_hooks.cpp"]["status"], "upgraded")
            self.assertEqual(by_file["app_hooks.h"]["status"], "upgraded")
            self.assertEqual((user_plain / "app_hooks.cpp").read_text(encoding="utf-8"), stateful_cpp)
            self.assertEqual((user_plain / "app_hooks.h").read_text(encoding="utf-8"), stateful_hdr)
            if gxx:
                res = subprocess.run(
                    [gxx, "-std=c++17", "-fsyntax-only", f"-I{stub_dir}", f"-I{user_plain}", str(user_plain / "app_hooks.cpp")],
                    capture_output=True, text=True,
                )
                self.assertEqual(res.returncode, 0, f"upgraded app_hooks.cpp failed to compile:\n{res.stderr}")

            # Case 2: Customized user/app_hooks.cpp -> fail with E205, leave both files untouched & buildable
            user_custom = Path(directory) / "user_custom"
            user_custom.mkdir()
            custom_cpp = ep.HOOK_SOURCE.replace(
                "void app_hooks_init(void)\n{\n}",
                "void app_hooks_init(void)\n{\n    // user custom logic\n}",
            )
            (user_custom / "app_hooks.cpp").write_text(custom_cpp, encoding="utf-8")
            (user_custom / "app_hooks.h").write_text(ep.HOOK_HEADER, encoding="utf-8")

            with self.assertRaises(CodegenError) as ctx:
                ep._write_user_files(user_custom, hooks_template=tmpl_cpp)
            self.assertEqual(ctx.exception.code, "E205")
            self.assertIn("user/app_hooks.cpp", str(ctx.exception))
            self.assertIn("Manual migration", str(ctx.exception))
            self.assertEqual((user_custom / "app_hooks.cpp").read_text(encoding="utf-8"), custom_cpp)
            self.assertEqual((user_custom / "app_hooks.h").read_text(encoding="utf-8"), ep.HOOK_HEADER)
            if gxx:
                res = subprocess.run(
                    [gxx, "-std=c++17", "-fsyntax-only", f"-I{stub_dir}", f"-I{user_custom}", str(user_custom / "app_hooks.cpp")],
                    capture_output=True, text=True,
                )
                self.assertEqual(res.returncode, 0, f"preserved app_hooks.cpp failed to compile:\n{res.stderr}")

            # Case 3: User customized hooks inside the same template -> preserved cleanly
            customized_same = stateful_cpp.replace(
                "void app_hooks_init(void) {}",
                "void app_hooks_init(void) { /* edited inside same template */ }",
            )
            (user_plain / "app_hooks.cpp").write_text(customized_same, encoding="utf-8")
            report3 = ep._write_user_files(user_plain, hooks_template=tmpl_cpp)
            by_file3 = {item["file"]: item for item in report3}
            self.assertEqual(by_file3["app_hooks.cpp"]["status"], "preserved")
            self.assertIn("edited inside same template", (user_plain / "app_hooks.cpp").read_text(encoding="utf-8"))

    def test_export_force_with_same_markerless_hooks_template_preserves_user_and_updates_aot(self) -> None:
        import shutil

        root = Path(__file__).resolve().parents[3]
        sample_dir = root / "tools" / "jsonui_codegen" / "samples" / "hello"
        markerless_tmpl_src = (
            '#include "app_hooks.h"\n\n'
            'extern "C" {\n'
            "void app_hooks_init(void) { /* initial */ }\n"
            "void app_hooks_started(void) {}\n"
            "void app_hooks_action(const char *action, lv_obj_t *target) { (void)action; (void)target; }\n"
            "void app_hooks_stop(void) {}\n"
            "}\n"
        )
        with tempfile.TemporaryDirectory() as directory:
            design_dir = Path(directory) / "hello_design"
            shutil.copytree(sample_dir, design_dir)
            doc = design_dir / "root.json"
            tmpl = Path(directory) / "markerless_hooks.cpp"
            tmpl.write_text(markerless_tmpl_src, encoding="utf-8")
            out = Path(directory) / "exported_hello"

            # First export with markerless custom hooks template
            export_project(doc, out, name="hello", repo=root, hooks_template=tmpl)
            pages_c = out / "generated" / "jsonui_hello_pages.c"
            self.assertIn("Hello S31!", pages_c.read_text(encoding="utf-8"))

            # User edits both user/app_hooks.cpp and the design JSON
            hook_path = out / "user" / "app_hooks.cpp"
            edited_hooks = hook_path.read_text(encoding="utf-8").replace(
                "/* initial */",
                "/* user startup edit */",
            )
            hook_path.write_text(edited_hooks, encoding="utf-8")
            doc.write_text(
                doc.read_text(encoding="utf-8").replace("Hello S31!", "Updated Markerless!"),
                encoding="utf-8",
            )

            # Second export with --force and the same markerless template must succeed,
            # regenerate AOT C with the design change, and preserve user/app_hooks.cpp byte-for-byte.
            export_project(doc, out, name="hello", repo=root, force=True, hooks_template=tmpl)
            self.assertEqual(hook_path.read_text(encoding="utf-8"), edited_hooks)
            self.assertIn("Updated Markerless!", pages_c.read_text(encoding="utf-8"))
            report = json.loads((out / "user" / "upgrade-report.json").read_text(encoding="utf-8"))
            by_file = {item["file"]: item for item in report["files"]}
            self.assertEqual(by_file["app_hooks.cpp"]["status"], "preserved")

    def test_exported_idf_shell_initializes_nvs(self) -> None:
        from jsonui_codegen import export_project as ep

        for name, src in (("IDF_MAIN_CPP", ep.IDF_MAIN_CPP), ("IDF_INTERACTION_MAIN_CPP", ep.IDF_INTERACTION_MAIN_CPP)):
            self.assertIn('#include "nvs_flash.h"', src, name)
            self.assertIn("nvs_flash_init()", src, name)
            self.assertIn("ESP_ERR_NVS_NO_FREE_PAGES", src, name)
            self.assertIn("ESP_ERR_NVS_NEW_VERSION_FOUND", src, name)
            self.assertIn("nvs_flash_erase()", src, name)

    def test_export_copies_referenced_images_into_design(self) -> None:
        from jsonui_codegen.export_project import _copy_referenced_images

        with tempfile.TemporaryDirectory() as directory:
            doc_dir = Path(directory) / "doc"
            (doc_dir / "img").mkdir(parents=True)
            (doc_dir / "images").mkdir()
            (doc_dir / "img" / "a.png").write_bytes(b"png-a")
            (doc_dir / "images" / "c.png").write_bytes(b"png-c")
            doc = doc_dir / "root.json"
            doc.write_text(json.dumps({
                "version": "0.1.1",
                "assets": [
                    {
                        "type": "imageSet",
                        "images": [
                            {"id": "a", "src": "img/a.png", "width": 1, "height": 1},
                            {"id": "b", "src": "img/missing.png", "width": 1, "height": 1},
                        ],
                    },
                    "images/set.json",
                ],
            }), encoding="utf-8")
            (doc_dir / "images" / "set.json").write_text(json.dumps({
                "type": "imageSet",
                "images": [{"id": "c", "src": "c.png", "width": 1, "height": 1}],
            }), encoding="utf-8")

            design = Path(directory) / "design"
            design.mkdir()
            copied = _copy_referenced_images(doc, design)
            self.assertEqual(sorted(copied), ["images/c.png", "images/set.json", "img/a.png"])
            self.assertEqual((design / "img" / "a.png").read_bytes(), b"png-a")
            self.assertEqual((design / "images" / "c.png").read_bytes(), b"png-c")
            self.assertTrue((design / "images" / "set.json").is_file())
            self.assertFalse((design / "img" / "missing.png").exists())

            # Idempotent: unchanged sources are not rewritten.
            self.assertEqual(_copy_referenced_images(doc, design), [])

    def test_export_is_repeatable_per_target_env(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        envs = [
            "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
            "width=480,height=320,density=1.0,font_scale=1.0,language=en,theme=default",
        ]
        with tempfile.TemporaryDirectory() as directory:
            for index, env in enumerate(envs):
                first = Path(directory) / f"hello-{index}" / "first"
                second = Path(directory) / f"hello-{index}" / "second"
                export_project(doc, first, name=f"hello{index}", repo=root, env=env)
                export_project(doc, second, name=f"hello{index}", repo=root, env=env)
                manifest_first = (first / "export-manifest.json").read_text(encoding="utf-8")
                manifest_second = (second / "export-manifest.json").read_text(encoding="utf-8")
                self.assertEqual(manifest_first, manifest_second)
                self.assertTrue((first / "generated" / "file_list_gen.cmake").is_file())
                self.assertTrue((second / "generated" / "file_list_gen.cmake").is_file())


class FlowSourceTest(unittest.TestCase):
    def test_array_from_matches_screen_ids_and_emits_one_function(self) -> None:
        ir = {
            "flows": [
                {
                    "id": "main",
                    "initial": "home",
                    "transitions": [
                        {"from": ["home"], "action": "toggle", "to": "detail"},
                        {"from": ["detail"], "action": "toggle", "to": "home"},
                    ],
                }
            ]
        }
        self.assertEqual(
            action_bindings(ir),
            [("home", "toggle", "detail"), ("detail", "toggle", "home")],
        )
        source = render_flow_functions("demo", ir)
        self.assertEqual(source.count("bool demo_flow_main_toggle(void)"), 1)
        self.assertIn('jsonui_screen_navigate("toggle")', source)

    def test_wildcard_reset_stays_inside_each_flow(self) -> None:
        ir = {
            "flows": [
                {
                    "id": "store",
                    "screens": ["home", "detail"],
                    "initial": "home",
                    "transitions": [{"from": [], "action": "reset", "to": "home"}],
                },
                {
                    "id": "settings",
                    "screens": ["prefs"],
                    "initial": "prefs",
                    "transitions": [{"from": [], "action": "reset", "to": "prefs"}],
                },
            ]
        }
        self.assertEqual(
            action_bindings(ir),
            [
                ("home", "reset", "home"),
                ("detail", "reset", "home"),
                ("prefs", "reset", "prefs"),
            ],
        )
        source = render_flow_functions("demo", ir)
        self.assertEqual(source.count("bool demo_flow_store_reset(void)"), 1)
        self.assertEqual(source.count("bool demo_flow_settings_reset(void)"), 1)

    def test_explicit_source_overrides_wildcard_in_the_same_flow(self) -> None:
        ir = {
            "flows": [
                {
                    "id": "store",
                    "screens": ["home", "detail"],
                    "initial": "home",
                    "transitions": [
                        {"from": [], "action": "reset", "to": "home"},
                        {"from": ["detail"], "action": "reset", "to": "summary"},
                    ],
                },
                {
                    "id": "settings",
                    "screens": ["prefs"],
                    "initial": "prefs",
                    "transitions": [{"from": [], "action": "reset", "to": "prefs"}],
                },
            ]
        }
        self.assertEqual(
            action_bindings(ir),
            [
                ("detail", "reset", "summary"),
                ("home", "reset", "home"),
                ("prefs", "reset", "prefs"),
            ],
        )


class ExportStagingTest(unittest.TestCase):
    def test_missing_force_does_not_leave_a_scratch_directory(self) -> None:
        root = Path(__file__).resolve().parents[3]
        doc = root / "tools" / "jsonui_codegen" / "samples" / "hello" / "root.json"
        before = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "hello"
            out.mkdir()
            with self.assertRaises(CodegenError) as caught:
                export_project(doc, out, name="hello", repo=root, force=False)
            self.assertEqual(caught.exception.code, "E200")
        after = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
        self.assertEqual(before, after)

    def test_force_stages_image_set_relatives_and_removes_scratch(self) -> None:
        root = Path(__file__).resolve().parents[3]
        seen: dict[str, object] = {}

        def fake_run(command, **kwargs):
            image_set = command[command.index("--image-set") + 1]
            seen["png"] = (Path(image_set).parent / "icon.png").is_file()
            seen["read_root"] = "--read-root" in command
            seen["source_root"] = "--source-root" in command
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            out = base / "out"
            images = out / "images"
            images.mkdir(parents=True)
            (images / "icon.png").write_bytes(b"png")
            (images / "set.json").write_text(json.dumps({
                "type": "imageSet",
                "images": [{"id": "icon", "src": "icon.png", "width": 1, "height": 1}],
            }), encoding="utf-8")
            before = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(
                    doc, out, name="hello", repo=root, force=True, image_set=images / "set.json",
                )
            after = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
            readme = (out / "README.md").read_text(encoding="utf-8")
        self.assertTrue(seen["png"])
        self.assertTrue(seen["read_root"])
        self.assertTrue(seen["source_root"])
        self.assertEqual(before, after)
        self.assertIn(str(doc.resolve()), readme)
        self.assertNotIn("jsonui-export-input-", readme)

    def test_external_manifest_stages_resources_inside_output(self) -> None:
        root = Path(__file__).resolve().parents[3]
        seen: dict[str, object] = {}

        def fake_run(command, **kwargs):
            image_set = Path(command[command.index("--image-set") + 1])
            payload = json.loads(image_set.read_text(encoding="utf-8"))
            src = payload["images"][0]["src"]
            seen["resolves"] = (image_set.parent / src).is_file()
            seen["staged"] = "jsonui-export-input-" in str(image_set)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            out = base / "out"
            images = out / "images"
            images.mkdir(parents=True)
            (images / "icon.png").write_bytes(b"png")
            manifest = base / "set.json"
            manifest.write_text(json.dumps({
                "type": "imageSet",
                "images": [{"id": "icon", "src": "out/images/icon.png", "width": 1, "height": 1}],
            }), encoding="utf-8")
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            before = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(
                    doc, out, name="hello", repo=root, force=True, image_set=manifest,
                )
            after = set(Path(tempfile.gettempdir()).glob("jsonui-export-input-*"))
        self.assertTrue(seen["resolves"])
        self.assertTrue(seen["staged"])
        self.assertEqual(before, after)

    def test_mixed_manifest_survives_success_and_failure(self) -> None:
        root = Path(__file__).resolve().parents[3]
        seen: dict[str, object] = {}

        def fake_run(command, **kwargs):
            image_set = Path(command[command.index("--image-set") + 1])
            payload = json.loads(image_set.read_text(encoding="utf-8"))
            resolved = []
            for image in payload["images"]:
                src = Path(image["src"])
                path = src if src.is_absolute() else image_set.parent / src
                resolved.append(path.is_file())
            seen["resolved"] = resolved
            code = seen.get("code", 0)
            return subprocess.CompletedProcess(command, code)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            out = base / "out"
            images = out / "images"
            images.mkdir(parents=True)
            (images / "icon.png").write_bytes(b"png")
            (out / "OLD_OUTPUT").write_text("keep", encoding="utf-8")
            (base / "badge.png").write_bytes(b"badge")
            manifest = base / "set.json"
            manifest.write_text(json.dumps({
                "type": "imageSet",
                "images": [
                    {"id": "icon", "src": "out/images/icon.png", "width": 1, "height": 1},
                    {"id": "badge", "src": "badge.png", "width": 1, "height": 1},
                ],
            }), encoding="utf-8")
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            before = set(Path(tempfile.gettempdir()).glob("jsonui-export-*"))
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
                self.assertEqual(seen["resolved"], [True, True])
                self.assertTrue((out / "images" / "icon.png").is_file())
                self.assertTrue((base / "badge.png").is_file())
                original = manifest.read_text(encoding="utf-8")
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
                self.assertEqual(manifest.read_text(encoding="utf-8"), original)
                self.assertTrue((out / "images" / "icon.png").is_file())
                seen["code"] = 9
                (out / "OLD_OUTPUT").write_text("keep", encoding="utf-8")
                with self.assertRaises(CodegenError) as caught:
                    export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
                self.assertEqual(caught.exception.code, "E201")
            after = set(Path(tempfile.gettempdir()).glob("jsonui-export-*"))
            self.assertEqual((out / "OLD_OUTPUT").read_text(encoding="utf-8"), "keep")
            self.assertTrue((images / "icon.png").is_file())
            self.assertTrue((base / "badge.png").is_file())
            self.assertEqual(manifest.read_text(encoding="utf-8"), original)
            self.assertEqual(before, after)

    def test_in_output_manifest_survives_second_export(self) -> None:
        root = Path(__file__).resolve().parents[3]

        def fake_run(command, **kwargs):
            image_set = Path(command[command.index("--image-set") + 1])
            payload = json.loads(image_set.read_text(encoding="utf-8"))
            for image in payload["images"]:
                src = Path(image["src"])
                path = src if src.is_absolute() else image_set.parent / src
                if not path.is_file():
                    return subprocess.CompletedProcess(command, 9)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            out = base / "out"
            images = out / "images"
            images.mkdir(parents=True)
            (images / "icon.png").write_bytes(b"png")
            manifest = images / "set.json"
            original = json.dumps({
                "type": "imageSet",
                "images": [{"id": "icon", "src": "icon.png", "width": 1, "height": 1}],
            })
            manifest.write_text(original, encoding="utf-8")
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
                self.assertEqual(manifest.read_text(encoding="utf-8"), original)
                self.assertEqual((images / "icon.png").read_bytes(), b"png")
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
            self.assertEqual(manifest.read_text(encoding="utf-8"), original)
            self.assertEqual((images / "icon.png").read_bytes(), b"png")

    def test_publish_rename_failure_restores_previous_tree(self) -> None:
        from jsonui_codegen import export_project as ep

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            final = base / "out"
            final.mkdir()
            (final / "OLD").write_text("old", encoding="utf-8")
            published = base / "published"
            published.mkdir()
            (published / "NEW").write_text("new", encoding="utf-8")
            real_rename = os.rename
            calls = {"n": 0}

            def flaky(src, dst):
                calls["n"] += 1
                if calls["n"] == 2:
                    raise OSError("publish failed")
                return real_rename(src, dst)

            with mock.patch("jsonui_codegen.export_project.os.rename", flaky):
                with self.assertRaises(OSError):
                    ep._commit_export(final, published, [])
            self.assertEqual((final / "OLD").read_text(encoding="utf-8"), "old")
            self.assertFalse((final / "NEW").exists())
            self.assertEqual(list(base.glob(".out.jsonui-backup*")), [])
            self.assertEqual(list(base.glob(".out.jsonui-new-*")), [])

    def test_publish_restore_failure_keeps_backup(self) -> None:
        from jsonui_codegen import export_project as ep

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            final = base / "out"
            final.mkdir()
            (final / "OLD").write_text("old", encoding="utf-8")
            published = base / "published"
            published.mkdir()
            (published / "NEW").write_text("new", encoding="utf-8")
            real_rename = os.rename
            calls = {"n": 0}

            def flaky(src, dst):
                calls["n"] += 1
                if calls["n"] >= 2:
                    raise OSError("publish failed")
                return real_rename(src, dst)

            with mock.patch("jsonui_codegen.export_project.os.rename", flaky):
                with self.assertRaises(OSError):
                    ep._commit_export(final, published, [])
            self.assertFalse(final.exists())
            backups = list(base.glob(".out.jsonui-backup-*"))
            self.assertEqual(len(backups), 1)
            self.assertEqual((backups[0] / "previous" / "OLD").read_text(encoding="utf-8"), "old")

    def test_component_overrides_resolve_from_final_tree(self) -> None:
        root = Path(__file__).resolve().parents[3]

        def fake_run(command, **kwargs):
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            out = base / "nested" / "deeper" / "proj"
            doc = base / "source" / "root.json"
            doc.parent.mkdir(parents=True)
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(doc, out, name="hello", repo=root)
            manifest = (out / "idf" / "main" / "idf_component.yml").read_text(encoding="utf-8")
            main_dir = out / "idf" / "main"
            found = 0
            for line in manifest.splitlines():
                if "override_path:" not in line:
                    continue
                relative = line.split('"')[1]
                target = (main_dir / relative).resolve()
                self.assertTrue(target.is_dir(), relative)
                self.assertTrue(str(target).startswith(str(root.resolve())), relative)
                found += 1
            self.assertGreaterEqual(found, 7)

    def test_preexisting_backup_sibling_is_not_claimed(self) -> None:
        root = Path(__file__).resolve().parents[3]

        def fake_run(command, **kwargs):
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            out = base / "out"
            sibling = base / ".out.jsonui-backup"
            sibling.mkdir()
            (sibling / "KEEP").write_text("mine", encoding="utf-8")
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(doc, out, name="hello", repo=root)
            self.assertEqual((sibling / "KEEP").read_text(encoding="utf-8"), "mine")
            self.assertTrue(out.is_dir())
            self.assertFalse((out / "KEEP").exists())

    def test_in_output_manifest_external_relative_survives_second_export(self) -> None:
        root = Path(__file__).resolve().parents[3]

        def fake_run(command, **kwargs):
            image_set = Path(command[command.index("--image-set") + 1])
            payload = json.loads(image_set.read_text(encoding="utf-8"))
            for image in payload["images"]:
                src = Path(image["src"])
                path = src if src.is_absolute() else image_set.parent / src
                if not path.is_file():
                    return subprocess.CompletedProcess(command, 9)
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            (base / "badge.png").write_bytes(b"badge")
            out = base / "out"
            images = out / "images"
            images.mkdir(parents=True)
            manifest = images / "set.json"
            original = json.dumps({
                "type": "imageSet",
                "images": [{"id": "badge", "src": "../../badge.png", "width": 1, "height": 1}],
            })
            manifest.write_text(original, encoding="utf-8")
            doc = base / "source" / "root.json"
            doc.parent.mkdir()
            doc.write_text(json.dumps({"version": "0.1.1", "assets": []}), encoding="utf-8")
            with mock.patch("jsonui_codegen.export_project.subprocess.run", fake_run):
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
                self.assertEqual(manifest.read_text(encoding="utf-8"), original)
                self.assertEqual((base / "badge.png").read_bytes(), b"badge")
                export_project(doc, out, name="hello", repo=root, force=True, image_set=manifest)
            self.assertEqual(manifest.read_text(encoding="utf-8"), original)
            self.assertEqual((base / "badge.png").read_bytes(), b"badge")

    def test_saved_ir_maps_scratch_image_paths(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            scratch = base / "jsonui-export-input-abc"
            logical = base / "out"
            image = scratch / "images" / "icon.png"
            image.parent.mkdir(parents=True)
            image.write_bytes(b"png")
            ir = {
                "source": {"doc": str(logical / "root.json")},
                "screens": [{"id": str(scratch)}],
                "images": [{"id": "icon", "src": str(image)}],
                "resolved_image": {"primary_src": str(image), "fallback_srcs": [str(image)]},
            }
            saved = _rewrite_saved_resource_paths(ir, scratch, logical)
        self.assertEqual(saved["images"][0]["src"], str(logical / "images" / "icon.png"))
        self.assertEqual(saved["resolved_image"]["primary_src"], str(logical / "images" / "icon.png"))
        self.assertEqual(saved["resolved_image"]["fallback_srcs"], [str(logical / "images" / "icon.png")])
        self.assertEqual(saved["screens"][0]["id"], str(scratch))
        self.assertNotIn("jsonui-export-input-", saved["images"][0]["src"])

    def test_ensure_lvgl_montserrat_fonts_injects_studio_font_table(self) -> None:
        from jsonui_codegen.export_project import (
            REQUIRED_LVGL_FONT_DEFAULTS,
            REQUIRED_LVGL_TEXT_DEFAULTS,
            _ensure_lvgl_montserrat_fonts,
        )

        with tempfile.TemporaryDirectory() as directory:
            sdkconfig = Path(directory) / "sdkconfig.defaults"
            sdkconfig.write_text("CONFIG_LV_CONF_MINIMAL=y\n", encoding="utf-8")
            _ensure_lvgl_montserrat_fonts(sdkconfig)
            first_pass = sdkconfig.read_text(encoding="utf-8")
            for entry in (*REQUIRED_LVGL_TEXT_DEFAULTS, *REQUIRED_LVGL_FONT_DEFAULTS):
                self.assertIn(entry, first_pass)
            self.assertIn("CONFIG_LV_TXT_ENC_UTF8=y", first_pass)
            # Idempotent on second run
            _ensure_lvgl_montserrat_fonts(sdkconfig)
            self.assertEqual(sdkconfig.read_text(encoding="utf-8"), first_pass)


class InteractionAndBoardProfileTests(unittest.TestCase):
    def test_switch_emits_transparent_indicator_default_and_draggable_bar(self) -> None:
        ir = {
            "schema": "jsonui-ir/1",
            "screens": [
                {
                    "id": "home",
                    "route": "/",
                    "root": node(
                        "/home",
                        "Screen",
                        children=[
                            node("/home/sw", "Switch"),
                            node("/home/progress", "ProgressBar", props={"draggable": True}),
                        ],
                    ),
                }
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            Emitter("demo", ir, default_rules(), out).write()
            c_src = (out / "jsonui_demo_pages.c").read_text(encoding="utf-8")
        self.assertIn("lv_obj_set_style_bg_opa(", c_src)
        self.assertIn("LV_OPA_TRANSP, LV_PART_INDICATOR", c_src)
        self.assertIn("static void jsonui_bar_drag_event_cb(lv_event_t *e)", c_src)
        self.assertIn("LV_EVENT_VALUE_CHANGED", c_src)
        self.assertIn("lv_obj_add_event_cb(", c_src)

    def test_ensure_lvgl_montserrat_fonts_idempotent(self) -> None:
        from jsonui_codegen.export_project import (
            BOARD_PROFILES,
            REQUIRED_LVGL_FONT_DEFAULTS,
            _ensure_lvgl_montserrat_fonts,
        )

        with tempfile.TemporaryDirectory() as directory:
            cfg = Path(directory) / "sdkconfig.defaults"
            cfg.write_text("CONFIG_LV_CONF_MINIMAL=y\n", encoding="utf-8")
            _ensure_lvgl_montserrat_fonts(cfg)
            first = cfg.read_text(encoding="utf-8")
            for req in REQUIRED_LVGL_FONT_DEFAULTS:
                self.assertIn(req, first)
            _ensure_lvgl_montserrat_fonts(cfg)
            self.assertEqual(cfg.read_text(encoding="utf-8"), first)

        self.assertEqual(BOARD_PROFILES["esp32_p4x_function_ev"]["width"], 1024)
        self.assertEqual(BOARD_PROFILES["esp32_p4x_function_ev"]["height"], 600)
        self.assertEqual(BOARD_PROFILES["esp32_s31_korvo1"]["width"], 800)
        self.assertEqual(BOARD_PROFILES["esp32_s31_korvo1"]["height"], 480)
        self.assertEqual(BOARD_PROFILES["esp32_s31_korvo_1"]["target"], "esp32s31")

    def test_cli_export_parses_skip_littlefs_json(self) -> None:
        from jsonui_codegen.cli import build_parser

        parser = build_parser()
        args = parser.parse_args(["export", "--doc", "root.json", "--out", "out", "--skip-littlefs-json"])
        self.assertTrue(args.skip_littlefs_json)
        args_default = parser.parse_args(["export", "--doc", "root.json", "--out", "out"])
        self.assertFalse(args_default.skip_littlefs_json)

    def test_button_child_cleanup_preserves_builtin_interactive_widgets(self) -> None:
        btn = node(
            "/home/card_btn",
            "Button",
            children=[
                node("/home/card_btn/title_lbl", "Label", props={"text": "Title"}),
                node("/home/card_btn/deco_box", "Container"),
                node("/home/card_btn/bright_slider", "Slider", props={"min": 0, "max": 100, "value": 50}),
                node("/home/card_btn/power_sw", "Switch", props={"checked": True}),
                node("/home/card_btn/remember_cb", "Checkbox", props={"text": "Remember", "checked": False}),
                node("/home/card_btn/pwd_input", "TextInput", props={"text": "", "placeholder": "Pass"}),
            ],
        )
        screen = node("/home", "Screen", children=[btn])
        ir = {
            "schema": "jsonui-ir/1",
            "screens": [{"id": "home", "route": "/", "root": screen}],
        }
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            Emitter("btn_test", ir, default_rules(), out).write()
            c_src = (out / "jsonui_btn_test_pages.c").read_text(encoding="utf-8")

        def _var_for_create(fn_name: str) -> str:
            for line in c_src.splitlines():
                if f"= {fn_name}(" in line:
                    return line.split("=")[0].strip().split()[-1].lstrip("*")
            raise AssertionError(f"missing {fn_name}")

        # Decorative children inside Button have CLICKABLE|SCROLLABLE stripped
        lbl_var = _var_for_create("lv_label_create")
        self.assertIn(
            f"lv_obj_remove_flag({lbl_var}, (lv_obj_flag_t)(LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE));",
            c_src,
        )
        # Built-in interactive widgets inside Button keep CLICKABLE
        for fn_name in ("lv_slider_create", "lv_switch_create", "lv_checkbox_create", "lv_textarea_create"):
            w_var = _var_for_create(fn_name)
            self.assertNotIn(
                f"lv_obj_remove_flag({w_var}, (lv_obj_flag_t)(LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE));",
                c_src,
            )

    def test_exported_action_handler_navigates_before_hooks(self) -> None:
        from jsonui_codegen import export_project as ep

        for tpl_name in ("IDF_MAIN_CPP", "IDF_INTERACTION_MAIN_CPP"):
            tpl = getattr(ep, tpl_name)
            nav_idx = tpl.find("jsonui_screen_navigate(action)")
            hook_idx = tpl.find("jsonui_app_on_action(action, target)")
            self.assertNotEqual(nav_idx, -1, msg=f"{tpl_name} missing navigate")
            self.assertNotEqual(hook_idx, -1, msg=f"{tpl_name} missing hook")
            self.assertLess(nav_idx, hook_idx, msg=f"{tpl_name} must navigate before hooks")

    def test_split_pages_emits_per_screen_units_and_shared_helpers(self) -> None:
        from jsonui_codegen.cli import build_parser

        parser = build_parser()
        args = parser.parse_args(["build", "--doc", "root.json", "--out", "out", "--split-pages"])
        self.assertTrue(args.split_pages)
        args_emit = parser.parse_args(["emit", "--ir", "ir.json", "--out", "out", "--split-pages"])
        self.assertTrue(args_emit.split_pages)
        args_default = parser.parse_args(["build", "--doc", "root.json", "--out", "out"])
        self.assertFalse(args_default.split_pages)

        screen_a = node(
            "/home",
            "Screen",
            children=[
                node("/home/bar_a", "ProgressBar", props={"min": 0, "max": 100, "value": 40, "draggable": True}),
            ],
        )
        screen_b = node(
            "/settings",
            "Screen",
            children=[
                node("/settings/bar_b", "ProgressBar", props={"min": 0, "max": 100, "value": 75, "draggable": True}),
            ],
        )
        ir = {
            "schema": "jsonui-ir/1",
            "screens": [
                {"id": "home", "route": "/", "root": screen_a},
                {"id": "settings", "route": "/settings", "root": screen_b},
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            stale = out / "jsonui_demo_pages.c"
            stale.write_text("/* stale */\n", encoding="utf-8")
            Emitter("demo", ir, default_rules(), out, split_pages=True).write()

            self.assertFalse(stale.exists(), "split_pages must remove stale monolithic pages.c")
            common_h = (out / "jsonui_demo_pages_common.h").read_text(encoding="utf-8")
            common_c = (out / "jsonui_demo_pages_common.c").read_text(encoding="utf-8")
            page_home = (out / "jsonui_demo_page_home.c").read_text(encoding="utf-8")
            page_settings = (out / "jsonui_demo_page_settings.c").read_text(encoding="utf-8")
            file_list = (out / "file_list_gen.cmake").read_text(encoding="utf-8")

            self.assertIn("void jsonui_demo_bar_drag_event_cb(lv_event_t *e);", common_h)
            self.assertIn("void jsonui_demo_bar_drag_event_cb(lv_event_t *e)", common_c)
            self.assertIn("const jsonui_perf_t *demo_perf(void)", common_c)
            self.assertIn('#include "jsonui_demo_pages_common.h"', page_home)
            self.assertIn('#include "jsonui_demo_pages_common.h"', page_settings)
            self.assertNotIn("static void jsonui_bar_drag_event_cb", page_home)
            self.assertNotIn("static void jsonui_bar_drag_event_cb", page_settings)
            self.assertIn("jsonui_demo_bar_drag_event_cb", page_home)
            self.assertIn("jsonui_demo_bar_drag_event_cb", page_settings)
            self.assertIn("jsonui_demo_pages_common.c", file_list)
            self.assertIn("jsonui_demo_page_home.c", file_list)
            self.assertIn("jsonui_demo_page_settings.c", file_list)
            self.assertNotIn("jsonui_demo_pages.c", file_list)

            # Switching back to monolithic mode removes stale split-page artifacts
            Emitter("demo", ir, default_rules(), out, split_pages=False).write()
            self.assertTrue((out / "jsonui_demo_pages.c").is_file())
            self.assertFalse((out / "jsonui_demo_pages_common.h").exists())
            self.assertFalse((out / "jsonui_demo_pages_common.c").exists())
            self.assertFalse((out / "jsonui_demo_page_home.c").exists())
            self.assertFalse((out / "jsonui_demo_page_settings.c").exists())


if __name__ == "__main__":
    unittest.main()
