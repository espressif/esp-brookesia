# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Unit tests for the pure helpers of brookesia_gui_import.

Hardware-facing paths (chip probing, flashing) are covered by the
examples' on-device runs, not here.
"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from brookesia_gui_import import bindings, cache, project_config, scaffold  # noqa: E402
from brookesia_gui_import.audit import (  # noqa: E402
    apply_sdkconfig_enables, audit, convert_indexed_image, estimate_ui_flash_bytes,
    format_size,
)
from brookesia_gui_import.boards import (  # noqa: E402
    BoardSpec, _board_for_chip, board_display_resolution, board_gen_config_args,
    board_target, load_board_profile, register_board, resolve_board,
)
from brookesia_gui_import import (  # noqa: E402
    compat, guider, lvglpro, pipeline, resolution, skeleton, squareline,
)
from brookesia_gui_import.cli import detect_tool_from_paths  # noqa: E402
from brookesia_gui_import.guider import detect_guider_export  # noqa: E402
from brookesia_gui_import.guider_export import is_guider_project  # noqa: E402
from brookesia_gui_import.squareline import is_squareline_project  # noqa: E402


def _i1_descriptor():
    # 2x1 I1 image: palette[0] red opaque, palette[1] green opaque (BGRA);
    # one packed index byte: pixel0 = index 0 (MSB), pixel1 = index 1.
    palette = bytes([0x00, 0x00, 0xFF, 0xFF, 0x00, 0xFF, 0x00, 0xFF])
    indices = bytes([0x40])
    data = palette + indices
    body = ", ".join(f"0x{b:02x}" for b in data)
    return (
        "const lv_image_dsc_t img = {\n"
        "  .header.cf = LV_COLOR_FORMAT_I1,\n"
        "  .header.w = 2,\n  .header.h = 1,\n"
        f"  .data_size = {len(data)},\n"
        "  .data = img_map,\n};\n"
        f"const uint8_t img_map[] = {{{body}}};\n"
    )


class TestAuditHelpers(unittest.TestCase):
    def test_convert_indexed_image_i1(self):
        text, converted = convert_indexed_image(_i1_descriptor())
        self.assertTrue(converted)
        self.assertIn("LV_COLOR_FORMAT_RGB565A8", text)
        self.assertIn(".data_size = 2 * 1 * 3,", text)
        # red -> 0xf800, green -> 0x07e0 (little-endian RGB565), alpha 0xff x2
        self.assertIn("0x00, 0xf8, 0xe0, 0x07, 0xff, 0xff", text)

    def test_convert_non_indexed_untouched(self):
        text = "const lv_image_dsc_t i = {.header.cf = LV_COLOR_FORMAT_RGB565};\n"
        new_text, converted = convert_indexed_image(text)
        self.assertFalse(converted)
        self.assertEqual(new_text, text)

    def test_audit_finds_fonts_and_widgets(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "ui.c"
            src.write_text(
                "lv_label_create(p); lv_font_montserrat_18; lv_slider_set_value(s, 1, 0);\n"
                "LV_FONT_DECLARE(ui_font_Number);\n",
                encoding="utf-8")
            fonts, widgets, custom = audit(tmp)
        self.assertEqual(fonts, ["montserrat_18"])
        self.assertIn("label", widgets)
        self.assertIn("slider", widgets)
        self.assertEqual(custom, ["ui_font_Number"])

    def test_audit_widget_aliases_layouts_and_fonts(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "ui.c"
            src.write_text(
                "lv_buttonmatrix_create(p);\n"
                "lv_imagebutton_create(p);\n"
                "lv_led_create(p);\n"
                "lv_spangroup_add_span(s);\n"
                "lv_obj_set_flex_flow(p, LV_FLEX_FLOW_ROW);\n"
                "lv_obj_set_grid_dsc_array(p, c, r);\n"
                "lv_obj_set_name_static(p, \"p_#\");\n"
                "lv_subject_init_int(s, 0);\n"
                "lv_translation_set_language(\"en\");\n"
                "lv_tiny_ttf_create_data(d, n, 20);\n"
                "lv_font_unscii_16; lv_font_montserrat_28_compressed;\n",
                encoding="utf-8")
            fonts, widgets, _custom = audit(tmp)
        self.assertEqual(fonts, ["montserrat_28_compressed", "unscii_16"])
        for widget in ("buttonmatrix", "imagebutton", "led", "span", "flex",
                       "grid", "obj_name", "observer", "translation", "tiny_ttf"):
            self.assertIn(widget, widgets)

    def test_apply_sdkconfig_enables_lvgl9_symbols(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "sdkconfig.defaults").write_text(
                "CONFIG_FOO=y\n# CONFIG_LV_USE_IMAGEBUTTON is not set\n",
                encoding="utf-8")
            apply_sdkconfig_enables(
                root, ["montserrat_18", "unscii_16"],
                ["imagebutton", "buttonmatrix", "flex", "grid"])
            text = (root / "sdkconfig.defaults").read_text(encoding="utf-8")
        self.assertIn("CONFIG_LV_FONT_MONTSERRAT_18=y", text)
        self.assertIn("CONFIG_LV_FONT_UNSCII_16=y", text)
        self.assertIn("CONFIG_LV_USE_IMAGEBUTTON=y", text)
        self.assertNotIn("# CONFIG_LV_USE_IMAGEBUTTON is not set", text)
        self.assertIn("CONFIG_LV_USE_BUTTONMATRIX=y", text)
        self.assertIn("CONFIG_LV_USE_FLEX=y", text)
        self.assertIn("CONFIG_LV_USE_GRID=y", text)


class TestBoards(unittest.TestCase):
    def test_board_for_chip(self):
        self.assertEqual(_board_for_chip("ESP32-P4", 3), "esp32_p4x_function_ev")
        self.assertEqual(_board_for_chip("ESP32-P4", 1), "esp32_p4_function_ev")
        self.assertEqual(_board_for_chip("ESP32-S31", 0), "esp32_s31_korvo1")
        self.assertIsNone(_board_for_chip("ESP32-S3", 0))

    def test_board_target_derivation_and_override(self):
        self.assertEqual(board_target("esp32_s31_korvo1"), "esp32s31")
        self.assertEqual(board_target("esp32_s31_korvo1", "esp32s3"), "esp32s3")
        with self.assertRaises(SystemExit):
            board_target("no_such_board")

    def test_board_display_resolution(self):
        self.assertEqual(board_display_resolution("esp32_p4x_function_ev"), (1024, 600))
        self.assertEqual(board_display_resolution("esp32_p4_function_ev"), (1024, 600))
        self.assertEqual(board_display_resolution("esp32_s31_korvo1"), (800, 480))
        self.assertEqual(board_display_resolution("esp32_s3_korvo2_v3"), (320, 240))
        self.assertEqual(board_display_resolution("esp_mosaico_v1_0"), (480, 480))
        self.assertIsNone(board_display_resolution("no_such_board"))

    def test_chip_revision_selects_board_and_its_resolution(self):
        self.assertEqual(_board_for_chip("ESP32-P4", 3), "esp32_p4x_function_ev")
        self.assertEqual(_board_for_chip("ESP32-P4", 1), "esp32_p4_function_ev")
        self.assertEqual(_board_for_chip("ESP32-S31", 0), "esp32_s31_korvo1")
        p4 = _board_for_chip("ESP32-P4", 3)
        p4_old = _board_for_chip("ESP32-P4", 1)
        self.assertEqual(board_display_resolution(p4), (1024, 600))
        self.assertEqual(board_display_resolution(p4_old), (1024, 600))
        self.assertEqual(board_display_resolution(_board_for_chip("ESP32-S31", 0)),
                         (800, 480))


class TestGuiderDetection(unittest.TestCase):
    def test_detect_generated_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated = Path(tmp) / "generated"
            custom = Path(tmp) / "custom"
            generated.mkdir()
            custom.mkdir()
            (generated / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen_home; } lv_ui;\n"
                "void setup_ui(lv_ui *ui);\n", encoding="utf-8")
            (generated / "gui_guider.c").write_text(
                "void setup_ui(lv_ui *ui) { setup_scr_home(ui); lv_scr_load(ui->screen_home); }\n",
                encoding="utf-8")
            (custom / "custom.c").write_text("void custom_init(lv_ui *ui) {}\n", encoding="utf-8")
            info = detect_guider_export(tmp)
        self.assertTrue(info["generated"])
        self.assertTrue(info["custom"])
        self.assertTrue(info["entry"])
        self.assertEqual(info["home_field"], "screen_home")

    def test_detect_gg_ui_style_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            generated = Path(tmp) / "generated"
            generated.mkdir()
            (generated / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\nvoid setup_home(gg_ui_t *ui);\n",
                encoding="utf-8")
            (generated / "gg_utils.h").write_text(
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (generated / "gg_utils.c").write_text(
                "void setup_ui(gg_ui_t *ui) { setup_home(ui); lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            info = detect_guider_export(tmp)
        self.assertTrue(info["entry"])
        self.assertEqual(info["ui_type"], "gg_ui_t")
        self.assertEqual(info["home_field"], "home")

    def test_detect_missing_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            info = detect_guider_export(tmp)
        self.assertFalse(info["generated"])
        self.assertIsNone(info["home_field"])


class TestGuiderProjectScaling(unittest.TestCase):
    def test_scale_guider_project_data_to_1024x600(self):
        data = {
            "projectSettings": {
                "width": 800, "height": 480,
                "imageConfig": {"color_format": "ARGB8888"},
                "fontConfig": {"default_size": 14},
            },
            "UI": {"screen_list": [{
                "type": "screen", "id": "s", "name": "MainScr",
                "width": 800, "height": 480, "width_unit": "px", "height_unit": "px",
                "style": {"LV_PART_MAIN|LV_STATE_DEFAULT": {
                    "bg_image_src": "resources/image/main_bg.png",
                    "bg_image_config": {"color_format": "ARGB8888", "dither": "Thresh"},
                }},
                "children": [
                    {
                        "type": "label", "name": "clock",
                        "x": 50, "x_unit": "px", "y": 100, "y_unit": "px",
                        "width": 200, "width_unit": "px",
                        "height": 100, "height_unit": "px",
                        "align": "LV_ALIGN_TOP_LEFT",
                        "style": {"LV_PART_MAIN|LV_STATE_DEFAULT": {
                            "text_size": 100, "radius": 10, "pad_left": 4,
                        }},
                        "children": [],
                    },
                    {
                        "type": "image", "name": "hand",
                        "x": 384, "x_unit": "px", "y": 69, "y_unit": "px",
                        "width": 33, "width_unit": "px",
                        "height": 198, "height_unit": "px",
                        "pivot_x": 16, "pivot_y": 171,
                        "src_config": {"color_format": "ARGB8888"},
                        "children": [],
                    },
                    {
                        "type": "label", "name": "content",
                        "x": 7, "x_unit": "px", "y": 9, "y_unit": "px",
                        "width": 0, "width_unit": "content",
                        "height": 0, "height_unit": "content",
                        "style": {}, "children": [],
                    },
                    {
                        "type": "line", "name": "div",
                        "x": 0, "x_unit": "px", "y": -4, "y_unit": "px",
                        "width": 0, "width_unit": "content",
                        "height": 0, "height_unit": "content",
                        "style": {"LV_PART_MAIN|LV_STATE_DEFAULT": {
                            "line_width": 2, "line_rounded": 1,
                        }},
                        "points": [{"x": 0, "y": 0}, {"x": 760, "y": 0}],
                        "children": [],
                    },
                ],
            }]},
        }
        src = resolution.scale_guider_project_data(data, 1024, 600, 1.28, 1.25)
        self.assertEqual(src, (800, 480))
        ps = data["projectSettings"]
        self.assertEqual((ps["width"], ps["height"]), (1024, 600))
        self.assertEqual(ps["imageConfig"]["color_format"], "RGB565A8")
        self.assertEqual(ps["fontConfig"]["default_size"], 18)
        scr = data["UI"]["screen_list"][0]
        self.assertEqual((scr["width"], scr["height"]), (1024, 600))
        self.assertEqual(scr["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]
                         ["bg_image_config"]["color_format"], "RGB565A8")
        label, hand, content, line = scr["children"]
        self.assertEqual((label["x"], label["y"], label["width"], label["height"]),
                         (64, 125, 256, 125))
        self.assertEqual(label["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]["text_size"], 125)
        self.assertEqual(label["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]["radius"], 13)
        self.assertEqual(label["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]["pad_left"], 5)
        self.assertEqual((hand["x"], hand["y"], hand["width"], hand["height"]),
                         (492, 86, 42, 248))
        self.assertEqual((hand["pivot_x"], hand["pivot_y"]), (20, 214))
        self.assertEqual(hand["src_config"]["color_format"], "RGB565A8")
        self.assertEqual((content["x"], content["y"]), (9, 11))
        self.assertEqual((content["width_unit"], content["height_unit"]), ("content", "content"))
        self.assertEqual((line["y"], line["points"][1]["x"]), (-5, 973))
        self.assertEqual(line["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]["line_width"], 3)
        self.assertEqual(line["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]["line_rounded"], 1)

    def test_scale_guider_project_data_noop_when_matching(self):
        data = {"projectSettings": {"width": 800, "height": 480}}
        self.assertEqual(
            resolution.scale_guider_project_data(data, 800, 480, 1.0, 1.0),
            (800, 480))
        self.assertNotIn("imageConfig", data["projectSettings"])

    def test_export_normalises_images_without_rescaling(self):
        from brookesia_gui_import.guider_export import _adapt_project_resolution
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            project.mkdir()
            data = {
                "projectSettings": {
                    "width": 800, "height": 480,
                    "imageConfig": {"color_format": "ARGB8888"},
                },
                "UI": {"screen_list": [{
                    "type": "screen", "id": "s", "name": "MainScr",
                    "width": 800, "height": 480,
                    "width_unit": "px", "height_unit": "px",
                    "style": {"LV_PART_MAIN|LV_STATE_DEFAULT": {
                        "bg_image_config": {"color_format": "ARGB8888"},
                    }},
                    "children": [],
                }]},
            }
            spj = project / "Demo.guiguider"
            spj.write_text(__import__("json").dumps(data), encoding="utf-8")
            plan = _adapt_project_resolution(project, "Demo.guiguider", 800, 480)
            saved = __import__("json").loads(spj.read_text(encoding="utf-8"))
        self.assertEqual(plan.action, "none")
        self.assertEqual(saved["projectSettings"]["imageConfig"]["color_format"],
                         "RGB565A8")
        self.assertEqual(
            saved["UI"]["screen_list"][0]["style"]["LV_PART_MAIN|LV_STATE_DEFAULT"]
            ["bg_image_config"]["color_format"], "RGB565A8")
        self.assertEqual((saved["projectSettings"]["width"],
                          saved["projectSettings"]["height"]), (800, 480))

    def test_guider_explicit_project_file_selection_and_ambiguity(self):
        from brookesia_gui_import import guider_export
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            project.mkdir()
            for name, width, height in (("a.guiguider", 800, 480),
                                        ("z.guiguider", 1024, 600)):
                (project / name).write_text(
                    __import__("json").dumps({"projectSettings": {
                        "lvglVersion": "9.5.0", "width": width,
                        "height": height}}), encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                guider_export.find_project_file(project)
            self.assertIn("multiple .guiguider", str(ctx.exception))
            self.assertEqual(guider_export.find_project_file(
                project / "z.guiguider").name, "z.guiguider")
            (project / "a.guiguider").unlink()
            self.assertEqual(guider_export.find_project_file(project).name,
                             "z.guiguider")


class TestGuiderImport(unittest.TestCase):
    def test_is_guider_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            project.mkdir()
            spj = project / "Demo.guiguider"
            spj.write_text("{}", encoding="utf-8")
            self.assertTrue(is_guider_project(project))
            self.assertTrue(is_guider_project(spj))
            (project / "generated").mkdir()
            (project / "generated" / "gui_guider.h").write_text("", encoding="utf-8")
            self.assertFalse(is_guider_project(project))

    def test_legacy_events_init_runs_after_setup_ui(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "project"
            gen = src / "generated"
            gen.mkdir(parents=True)
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\n"
                "void events_init(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "events_init.h").write_text(
                "void events_init(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gui_guider.c").write_text(
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            custom = src / "custom"
            custom.mkdir()
            (custom / "custom.h").write_text(
                "void custom_init(gg_ui_t *ui);\n", encoding="utf-8")
            (custom / "custom.c").write_text(
                "void custom_init(gg_ui_t *ui) {}\n", encoding="utf-8")
            home_header = Path(tmp) / "example" / "main" / "gui_home.h"
            guider.import_export(src, Path(tmp) / "example" / "guider_ui",
                                 home_header, expect_lvgl="9.5")
            header = home_header.read_text()
            setup_pos = header.index("setup_ui(&guider_ui);")
            events_pos = header.index("events_init(&guider_ui);")
            custom_pos = header.index("custom_init(&guider_ui);")
            self.assertLess(setup_pos, events_pos)
            self.assertLess(events_pos, custom_pos)
            self.assertIn('__has_include("gg_utils.h")', header)

            # When setup_ui itself already calls events_init, do not call twice.
            (gen / "gui_guider.c").write_text(
                "void setup_ui(gg_ui_t *ui) { events_init(&guider_ui); "
                "lv_screen_load(ui->home.screen); }\n", encoding="utf-8")
            guider.import_export(src, Path(tmp) / "example" / "guider_ui",
                                 home_header, expect_lvgl="9.5")
            header = home_header.read_text()
            self.assertNotIn("    events_init(&guider_ui);", header)

    def test_detect_canvas_accepts_lv_screen_create(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "project"
            gen = src / "generated"
            (gen / "screens").mkdir(parents=True)
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.c").write_text(
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            (gen / "screens" / "gg_Home.c").write_text(
                '#include "gui_guider.h"\n'
                "void setup_home(gg_ui_t *ui)\n{\n"
                "  ui->home.screen = lv_screen_create();\n"
                "  lv_obj_set_width(ui->home.screen, 800);\n"
                "  lv_obj_set_height(ui->home.screen, 480);\n"
                "}\n", encoding="utf-8")
            self.assertEqual(guider.detect_export_canvas(src), (800, 480))
            custom = src / "custom"
            custom.mkdir()
            (custom / "custom.c").write_text("void custom_init(gg_ui_t *ui) {}\n",
                                             encoding="utf-8")
            home_header = Path(tmp) / "example" / "main" / "gui_home.h"
            guider.import_export(
                src, Path(tmp) / "example" / "guider_ui", home_header,
                expect_lvgl="9.5", target_resolution=(1024, 600))
            imported = (Path(tmp) / "example" / "guider_ui" / "generated" /
                        "screens" / "gg_Home.c").read_text()
            self.assertIn("gui_import_fit_screen(ui->home.screen, 800, 480);",
                          imported)

    def test_import_writes_guider_global_and_host_calls(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "project"
            gen = src / "generated"
            (gen / "screens").mkdir(parents=True)
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.h").write_text("void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.c").write_text(
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            custom = src / "custom"
            custom.mkdir()
            (custom / "custom.c").write_text("void custom_init(gg_ui_t *ui) {}\n", encoding="utf-8")
            home_header = Path(tmp) / "example" / "main" / "gui_home.h"
            info = guider.import_export(src, Path(tmp) / "example" / "guider_ui",
                                        home_header, expect_lvgl="9.5")
            self.assertEqual(info["home_obj"], "guider_ui.home.screen")
            header_text = home_header.read_text()
            self.assertIn("setup_ui(&guider_ui);", header_text)
            self.assertIn("custom_init(&guider_ui);", header_text)
            home_c = (home_header.parent / "gui_home.c").read_text()
            self.assertIn("gg_ui_t guider_ui;", home_c)
            self.assertTrue((Path(tmp) / "example" / "guider_ui" / "generated" / "gui_guider.h").is_file())

    def test_import_centres_design_canvas_on_larger_panels(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "project"
            gen = src / "generated"
            (gen / "screens").mkdir(parents=True)
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.h").write_text("void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.c").write_text(
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            screen_c = gen / "screens" / "gg_Home.c"
            screen_c.write_text(
                '#include "gui_guider.h"\n'
                "void setup_home(gg_ui_t *ui)\n{\n"
                "  ui->home.screen = lv_obj_create(NULL);\n"
                "  lv_obj_set_width(ui->home.screen, 800);\n"
                "lv_obj_set_height(ui->home.screen, 480);\n"
                "}\n", encoding="utf-8")
            custom = src / "custom"
            custom.mkdir()
            (custom / "custom.c").write_text("void custom_init(gg_ui_t *ui) {}\n", encoding="utf-8")
            home_header = Path(tmp) / "example" / "main" / "gui_home.h"
            info = guider.import_export(src, Path(tmp) / "example" / "guider_ui",
                                        home_header, expect_lvgl="9.5")
            imported = (Path(tmp) / "example" / "guider_ui" / "generated" / "screens"
                        / "gg_Home.c").read_text()
            self.assertIn("gui_import_fit_screen(ui->home.screen, 800, 480);", imported)
            self.assertIn('#include "gui_import_fit.h"', imported)
            self.assertTrue((Path(tmp) / "example" / "guider_ui" / "generated"
                             / "gui_import_fit.h").is_file())
            self.assertTrue(any("800x480" in note for note in info["notes"]))

    def test_matching_canvas_skips_fit_helper(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "project"
            gen = src / "generated"
            (gen / "screens").mkdir(parents=True)
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.h").write_text("void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.c").write_text(
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            (gen / "screens" / "gg_Home.c").write_text(
                '#include "gui_guider.h"\n'
                "void setup_home(gg_ui_t *ui)\n{\n"
                "  ui->home.screen = lv_obj_create(NULL);\n"
                "  lv_obj_set_width(ui->home.screen, 1024);\n"
                "lv_obj_set_height(ui->home.screen, 600);\n"
                "}\n", encoding="utf-8")
            custom = src / "custom"
            custom.mkdir()
            (custom / "custom.c").write_text("void custom_init(gg_ui_t *ui) {}\n", encoding="utf-8")
            home_header = Path(tmp) / "example" / "main" / "gui_home.h"
            info = guider.import_export(
                src, Path(tmp) / "example" / "guider_ui", home_header,
                expect_lvgl="9.5", target_resolution=(1024, 600))
            imported = (Path(tmp) / "example" / "guider_ui" / "generated" / "screens"
                        / "gg_Home.c").read_text()
            self.assertNotIn("gui_import_fit_screen", imported)
            self.assertFalse((Path(tmp) / "example" / "guider_ui" / "generated"
                              / "gui_import_fit.h").exists())
            self.assertTrue(any("matches target display" in note
                                for note in info["notes"]))


class TestResolutionPlanning(unittest.TestCase):
    def test_exact_match_is_noop(self):
        plan = resolution.plan_resolution(1024, 600, 1024, 600)
        self.assertEqual(plan.action, "none")
        self.assertEqual((plan.scale_x, plan.scale_y), (1.0, 1.0))

    def test_auto_scales_near_aspect(self):
        plan = resolution.plan_resolution(800, 480, 1024, 600)
        self.assertEqual(plan.action, "scale")
        self.assertAlmostEqual(plan.scale_x, 1.28)
        self.assertAlmostEqual(plan.scale_y, 1.25)

    def test_auto_keeps_bad_aspect_centred_when_it_fits(self):
        plan = resolution.plan_resolution(240, 320, 1024, 600)
        self.assertEqual(plan.action, "keep")
        self.assertIn("aspect mismatch", plan.note)
        plan = resolution.plan_resolution(240, 320, 800, 480)
        self.assertEqual(plan.action, "keep")

    def test_auto_scales_down_when_canvas_would_not_fit(self):
        plan = resolution.plan_resolution(800, 480, 320, 240)
        self.assertEqual(plan.action, "scale")
        self.assertAlmostEqual(plan.scale_x, 0.4)
        self.assertAlmostEqual(plan.scale_y, 0.5)
        self.assertIn("larger than display", plan.note)

    def test_fill_center_and_error_policies(self):
        plan = resolution.plan_resolution(240, 320, 1024, 600, policy="fill")
        self.assertEqual(plan.action, "scale")
        plan = resolution.plan_resolution(240, 320, 1024, 600, policy="center")
        self.assertEqual(plan.action, "keep")
        with self.assertRaises(SystemExit):
            resolution.plan_resolution(240, 320, 1024, 600, policy="error")


class TestSquareLineScaling(unittest.TestCase):
    def _project(self):
        return {
            "info": {"width": 240, "height": 320, "rotation": 0},
            "root": {"children": [{
                "saved_objtypeKey": "SCREEN",
                "children": [{
                    "saved_objtypeKey": "PANEL",
                    "properties": [
                        {"strtype": "OBJECT/Name", "strval": "Widget"},
                        {"strtype": "OBJECT/Position", "flags": 17, "intarray": [10, 20]},
                        {"strtype": "OBJECT/Size", "flags": 17, "intarray": [60, 12]},
                        {"strtype": "OBJECT/Position", "flags": 34, "intarray": [50, 50]},
                        {"strtype": "OBJECT/Size", "flags": 34, "intarray": [100, 100]},
                        {"strtype": "OBJECT/Size", "flags": 51, "intarray": [1, 1]},
                        {"strtype": "OBJECT/Size", "flags": 18, "intarray": [100, 100]},
                        {"strtype": "IMAGE/Pivot", "intarray": [16, 171]},
                        {"strtype": "_style/Padding", "intarray": [12, 12, 0, 0]},
                        {"strtype": "_style/Bg_Radius", "integer": 10},
                        {"strtype": "_style/Border width", "integer": 2},
                        {"strtype": "_style/Text_Font", "strval": "montserrat_18"},
                        {"strtype": "_style/Text_Font", "strval": "Number"},
                    ],
                }],
            }]},
            "animations": [{
                "saved_objtypeKey": "ELOANIMATION",
                "propertyAnimations": [{
                    "saved_objtypeKey": "PROPERTYANIMATION",
                    "properties": [
                        {"strtype": "PROPERTYANIMATION/PropertyFunction",
                         "strval": "anim_callback_set_y"},
                        {"strtype": "PROPERTYANIMATION/StartValue", "integer": 30},
                        {"strtype": "PROPERTYANIMATION/EndValue", "integer": -8},
                        {"strtype": "PROPERTYANIMATION/PropertyFunction",
                         "strval": "anim_callback_set_opacity"},
                    ],
                    "KeyFrames": [{"Value": 30, "Time": 0.0}, {"Value": -8, "Time": 300.0}],
                }],
            }],
        }

    def test_scale_squareline_project_data(self):
        data = self._project()
        src = resolution.squareline_project_size(data)
        self.assertEqual(src, (240, 320))
        self.assertEqual(resolution.plan_resolution(*src, 1024, 600, policy="fill").action, "scale")
        out = resolution.scale_squareline_project_data(data, 1024, 600)
        self.assertEqual((out[0], out[1]), (240, 320))
        self.assertEqual((data["info"]["width"], data["info"]["height"]), (1024, 600))
        props = data["root"]["children"][0]["children"][0]["properties"]
        self.assertEqual(props[1]["intarray"], [43, 38])       # px x/y * 1024/240, 600/320
        self.assertEqual(props[2]["intarray"], [256, 23])      # px size
        self.assertEqual(props[3]["intarray"], [50, 50])       # pct position
        self.assertEqual(props[4]["intarray"], [100, 100])     # pct size
        self.assertEqual(props[5]["intarray"], [1, 1])         # content size
        self.assertEqual(props[6]["intarray"], [100, 188])     # width pct, height px
        self.assertEqual(props[7]["intarray"], [68, 321])      # pivot
        self.assertEqual(props[8]["intarray"], [51, 51, 0, 0])  # padding
        self.assertEqual(props[9]["integer"], 19)              # radius * 1.875
        self.assertEqual(props[10]["integer"], 4)              # border * 1.875
        self.assertEqual(props[11]["strval"], "montserrat_36")
        self.assertEqual(props[12]["strval"], "Number")
        self.assertTrue(any("custom font 'Number'" in note for note in out[2]))
        anim = data["animations"][0]["propertyAnimations"][0]
        self.assertEqual(anim["properties"][1]["integer"], 56)
        self.assertEqual(anim["properties"][2]["integer"], -15)
        self.assertEqual([f["Value"] for f in anim["KeyFrames"]], [56, -15])

    def test_squareline_project_and_element_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            self.assertFalse(is_squareline_project(project))
            (project / "Demo.spj").write_text("{}", encoding="utf-8")
            self.assertTrue(is_squareline_project(project))
            self.assertTrue(is_squareline_project(project / "Demo.spj"))

    def test_scale_squareline_copy_with_assets(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            (project / "assets").mkdir(parents=True)
            (project / "components").mkdir()
            data = self._project()
            (project / "Demo.spj").write_text(
                __import__("json").dumps(data), encoding="utf-8")
            ecomp = self._project()["root"]["children"][0]["children"][0]
            (project / "components" / "Widget.ecomp").write_text(
                __import__("json").dumps(ecomp), encoding="utf-8")
            (project / "Demo.sll").write_text(
                __import__("json").dumps({"width": 240, "height": 320}), encoding="utf-8")
            Image.new("RGBA", (10, 20), (255, 0, 0, 255)).save(
                project / "assets" / "icon.png")
            notes, assets = resolution.scale_squareline_project_copy(
                project, "Demo.spj", 1024, 600, 1.28, 1.25)
            self.assertEqual(assets, 1)
            with Image.open(project / "assets" / "icon.png") as image:
                self.assertEqual(image.size, (13, 25))
            ecomp_data = __import__("json").loads(
                (project  / "components" / "Widget.ecomp").read_text())
            eprops = ecomp_data["properties"]
            self.assertEqual(eprops[1]["intarray"], [13, 25])
            sll = __import__("json").loads((project / "Demo.sll").read_text())
            self.assertEqual((sll["width"], sll["height"]), (1024, 600))
            self.assertTrue(notes)


class TestBoardProfiles(unittest.TestCase):
    def test_rotation_swaps_effective_resolution(self):
        spec = BoardSpec(name="x", target="esp32p4", chip="ESP32-P4",
                         lcd_width=1024, lcd_height=600, rotation=90)
        self.assertEqual(spec.display_resolution, (600, 1024))
        spec0 = BoardSpec(name="x", target="esp32p4", chip="ESP32-P4",
                          lcd_width=1024, lcd_height=600)
        self.assertEqual(spec0.display_resolution, (1024, 600))

    def test_custom_board_profile_json_and_board_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            board_dir = Path(tmp) / "my_panel"
            board_dir.mkdir()
            (board_dir / "board_info.yaml").write_text(
                "board: my_panel\nchip: esp32s3\n", encoding="utf-8")
            (board_dir / "sdkconfig.defaults.board").write_text(
                "CONFIG_BROOKESIA_HAL_ADAPTOR_DISPLAY_LCD_PANEL_H_RES=320\n"
                "CONFIG_BROOKESIA_HAL_ADAPTOR_DISPLAY_LCD_PANEL_V_RES=240\n",
                encoding="utf-8")
            profile = Path(tmp) / "panel.json"
            profile.write_text(__import__("json").dumps({
                "name": "my_custom_panel",
                "target": "esp32s3",
                "min_idf": [6, 0],
                "display": {"rotation": 90, "color_depth": 16},
                "chip_revision": {"min": 3},
                "board_dir": "./my_panel",
                "sdkconfig_defaults": ["CONFIG_MY_PANEL_DRIVER=y"],
                "partitions": {"factory": "15400K"},
                "description": "custom panel",
            }), encoding="utf-8")
            invalid_profile = Path(tmp) / "invalid.json"
            invalid_profile.write_text("[]", encoding="utf-8")
            with self.assertRaises(SystemExit):
                load_board_profile(invalid_profile)
            spec = load_board_profile(profile)
            self.assertEqual(spec.name, "my_custom_panel")
            self.assertEqual(spec.chip, "ESP32-S3")
            self.assertEqual(spec.lcd_width, 320)
            self.assertEqual(spec.lcd_height, 240)
            self.assertEqual(spec.display_resolution, (240, 320))
            self.assertTrue(spec.matches_chip("ESP32-S3", 3))
            self.assertFalse(spec.matches_chip("ESP32-S4", 3))
            self.assertEqual((spec.min_chip_revision, spec.max_chip_revision), (3, None))
            self.assertEqual(spec.sdkconfig_defaults, ("CONFIG_MY_PANEL_DRIVER=y",))
            self.assertEqual(spec.partition_overrides, (("factory", "15400K"),))
            args = board_gen_config_args(spec)
            self.assertEqual(args[:2], ["gen-bmgr-config", "-b"])
            self.assertEqual(Path(args[2]), board_dir.resolve())
            self.assertEqual(resolve_board(str(profile)).name, "my_custom_panel")
            self.assertEqual(resolve_board(str(board_dir)).target, "esp32s3")
            self.assertEqual(board_display_resolution("my_custom_panel"), (240, 320))

    def test_register_board_api(self):
        spec = register_board(BoardSpec(
            name="test_display_ext", target="esp32p4", chip="ESP32-P4",
            lcd_width=1280, lcd_height=800))
        self.assertIs(resolve_board("test_display_ext"), spec)
        self.assertEqual(board_display_resolution("test_display_ext"), (1280, 800))

    def test_managed_sdkconfig_block_replaces_previous(self):
        with tempfile.TemporaryDirectory() as tmp:
            example = Path(tmp)
            (example / "sdkconfig.defaults").write_text(
                "CONFIG_BASE=y\n", encoding="utf-8")
            board = BoardSpec(name="panel_a", target="esp32p4", chip="ESP32-P4",
                              sdkconfig_defaults=("CONFIG_PANEL_A=y",))
            skeleton._apply_sdkconfig_defaults(example, board)
            board_b = BoardSpec(name="panel_b", target="esp32p4", chip="ESP32-P4",
                                sdkconfig_defaults=("CONFIG_PANEL_B=y",))
            skeleton._apply_sdkconfig_defaults(example, board_b)
            text = (example / "sdkconfig.defaults").read_text()
            self.assertIn("CONFIG_BASE=y", text)
            self.assertNotIn("CONFIG_PANEL_A=y", text)
            self.assertEqual(text.count("CONFIG_PANEL_B=y"), 1)
            builtin = BoardSpec(name="p4", target="esp32p4", chip="ESP32-P4")
            skeleton._apply_sdkconfig_defaults(example, builtin)
            text = (example / "sdkconfig.defaults").read_text()
            self.assertNotIn("CONFIG_PANEL_B=y", text)
            self.assertNotIn("brookesia-gui-import board profile", text)
            self.assertIn("CONFIG_BASE=y", text)


class TestExtensionRegistry(unittest.TestCase):
    def test_plugin_registers_backend_and_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            plugin = Path(tmp) / "my_plugin.py"
            plugin.write_text(
                "from brookesia_gui_import import BoardSpec, HostSpec, register_backend, register_board\n"
                "def get_backend():\n"
                "    return HostSpec(tool_name='demo', ui_dir_name='demo_ui',\n"
                "        home_header_name='gui_home.h', init_macro='GUI_UI_INIT()',\n"
                "        started_log='Demo UI started', project_name='demo',\n"
                "        pytest_name='pytest_demo.py', import_export=lambda *a, **k: {})\n"
                "def register():\n"
                "    register_backend('demo_tool', get_backend, 'demo_launcher')\n"
                "    register_board(BoardSpec(name='demo_board', target='esp32p4',\n"
                "        chip='ESP32-P4', lcd_width=640, lcd_height=480))\n",
                encoding="utf-8")
            pipeline.load_plugin(str(plugin))
            try:
                self.assertIn("demo_tool", pipeline.BACKENDS)
                self.assertEqual(pipeline.DEFAULT_EXAMPLE_DIRS["demo_tool"], "demo_launcher")
                spec = pipeline.BACKENDS["demo_tool"]()
                self.assertEqual(spec.started_log, "Demo UI started")
                self.assertEqual(resolve_board("demo_board").display_resolution, (640, 480))
            finally:
                pipeline.BACKENDS.pop("demo_tool", None)
                pipeline.DEFAULT_EXAMPLE_DIRS.pop("demo_tool", None)


class TestResourceEstimateAndPartitions(unittest.TestCase):
    def test_estimate_ui_flash_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            ui = Path(tmp)
            (ui / "images").mkdir()
            (ui / "fonts").mkdir()
            (ui / "images" / "bg.c").write_text(
                "const lv_image_dsc_t bg = {\n"
                "  .header.cf = LV_COLOR_FORMAT_RGB565A8,\n"
                "  .header.w = 10, .header.h = 20,\n};\n", encoding="utf-8")
            (ui / "images" / "pro.c").write_text(
                "const lv_image_dsc_t pro = {\n"
                "  .header = {\n"
                "    .cf = LV_COLOR_FORMAT_RGB565,\n"
                "    .w = 4, .h = 5,\n"
                "  },\n  .data_size = 40,\n};\n", encoding="utf-8")
            (ui / "fonts" / "font.c").write_text(
                "// glyph_bitmap\nstatic const uint8_t b[] = {0x01, 0x02, 0x03};\n",
                encoding="utf-8")
            (ui / "screen.c").write_text(
                "lv_obj_set_style_bg_color(o, lv_color_hex(0x123456), 0);\n",
                encoding="utf-8")
            est = estimate_ui_flash_bytes(ui)
        self.assertEqual(est["images"], 10 * 20 * 3 + 4 * 5 * 2)
        self.assertEqual(est["fonts"], 3)
        self.assertEqual(est["total"], 643)
        self.assertEqual(est["top"][0], ("images/bg.c", 600))
        self.assertIn(("images/pro.c", 40), est["top"])
        self.assertEqual(format_size(1536), "1.5 KB")

    def test_plan_partition_overrides_keeps_floor_and_grows_if_needed(self):
        board = BoardSpec(name="p4", target="esp32p4", chip="ESP32-P4",
                          lcd_width=1024, lcd_height=600)
        _ov, note = boards_plan(board, {"factory": "15400K", "littlefs_data": "520K"}, 1000)
        self.assertIn("factory unchanged", note)
        ov, note = boards_plan(board, {"factory": "10600K", "littlefs_data": "5000K"},
                               12 * 1024 * 1024)
        merged = dict(ov)
        self.assertGreater(int(merged["factory"].rstrip("K")), 10600)
        self.assertGreaterEqual(int(merged["littlefs_data"].rstrip("K")), 128)
        self.assertIn("raising factory", note)
        protected = {"factory": "3000K", "littlefs_data": "1000K"}
        ov, note = boards_plan(
            board, protected, 12 * 1024 * 1024, protected=protected)
        self.assertEqual(dict(ov), protected)
        self.assertIn("explicit board-profile partitions kept", note)

    def test_read_partition_sizes_and_cache_schema_version(self):
        from brookesia_gui_import.boards import read_partition_sizes_kb
        with tempfile.TemporaryDirectory() as tmp:
            csv = Path(tmp) / "partitions.csv"
            csv.write_text(
                "nvs, data, nvs, , 0x6000,\n"
                "factory, app, factory, , 15400K,\n"
                "littlefs_data, data, littlefs, , 520K,\n", encoding="utf-8")
            sizes = read_partition_sizes_kb(csv)
        self.assertEqual(sizes["nvs"], 24)
        self.assertEqual(sizes["factory"], 15400)
        self.assertEqual(sizes["littlefs_data"], 520)
        self.assertEqual(cache.CACHE_SCHEMA_VERSION, "3")

    def test_describe_boards_lists_builtins(self):
        lines = boards_describe()
        self.assertTrue(any("esp32_p4x_function_ev" in line and "1024x600" in line
                            for line in lines))
        self.assertTrue(any("esp32_s31_korvo1" in line and "800x480" in line
                            for line in lines))


def boards_plan(board, overrides, ui_bytes, **kwargs):
    from brookesia_gui_import.boards import plan_partition_overrides
    return plan_partition_overrides(board, overrides, ui_bytes, **kwargs)


def boards_describe():
    from brookesia_gui_import.boards import describe_boards
    return describe_boards()


class TestPreflightAndCanvasDetection(unittest.TestCase):
    def _guider_export(self, root, width=800, height=480):
        gen = root / "generated"
        (gen / "screens").mkdir(parents=True)
        (root / "custom").mkdir(exist_ok=True)
        (gen / "gui_guider.h").write_text(
            "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
            "typedef struct { gg_home_t home; } gg_ui_t;\n"
            "extern gg_ui_t guider_ui;\nvoid setup_ui(gg_ui_t *ui);\n",
            encoding="utf-8")
        (gen / "gg_utils.h").write_text("void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
        (gen / "gg_utils.c").write_text(
            "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
            encoding="utf-8")
        (gen / "screens" / "gg_Home.c").write_text(
            '#include "gui_guider.h"\n'
            "void setup_home(gg_ui_t *ui)\n{\n"
            "  ui->home.screen = lv_obj_create(NULL);\n"
            f"  lv_obj_set_width(ui->home.screen, {width});\n"
            f"lv_obj_set_height(ui->home.screen, {height});\n"
            "}\n", encoding="utf-8")
        return root

    def test_detect_guider_export_canvas_and_preflight(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._guider_export(Path(tmp), 800, 480)
            self.assertEqual(guider.detect_export_canvas(root), (800, 480))
            res = guider.preflight(root, target_resolution=(800, 480))
            self.assertTrue(any("800x480" in n for n in res["notes"]))
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(root, target_resolution=(1024, 600),
                                 resolution_policy="auto")
            self.assertIn("cannot be rescaled", str(ctx.exception))
            res = guider.preflight(root, target_resolution=(1024, 600),
                                   resolution_policy="center")
            self.assertTrue(any("centred" in n for n in res["notes"]))
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(root, target_resolution=(640, 480),
                                 resolution_policy="center")
            self.assertIn("larger than target", str(ctx.exception))

    def test_guider_preflight_rejects_lvgl8_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            project.mkdir()
            (project / "Demo.guiguider").write_text(
                __import__("json").dumps({"projectSettings": {
                    "lvglVersion": "8.3.0", "width": 800, "height": 480}}),
                encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(project)
            self.assertIn("LVGL 8", str(ctx.exception))

    def test_guider_preflight_accepts_file_and_requires_canvas(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            project.mkdir()
            spj = project / "Demo.guiguider"
            spj.write_text(__import__("json").dumps({"projectSettings": {
                "lvglVersion": "9.5.0", "width": 800, "height": 480}}),
                encoding="utf-8")
            self.assertTrue(is_guider_project(spj))
            spj.write_text(__import__("json").dumps({"projectSettings": {
                "lvglVersion": "9.5.0"}}), encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(spj, target_resolution=(800, 480))
            self.assertIn("projectSettings.width/height", str(ctx.exception))
            spj.write_text("{bad json", encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(spj)
            self.assertIn("invalid JSON", str(ctx.exception))

    def test_squareline_preflight_project_and_exported_ui(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dummy_bin = root / "SquareLine_Studio.x86_64"
            dummy_bin.write_text("#!/bin/sh\n", encoding="utf-8")
            dummy_bin.chmod(0o755)
            project = root / "project"
            project.mkdir()
            data = {
                "info": {"width": 800, "height": 480, "lvgl_version": "9.5",
                         "BitDepth": 16},
                "root": {"children": []},
            }
            (project / "Demo.spj").write_text(
                __import__("json").dumps(data), encoding="utf-8")
            old_bin = __import__("os").environ.get("SQUARELINE_STUDIO_BIN")
            __import__("os").environ["SQUARELINE_STUDIO_BIN"] = str(dummy_bin)
            try:
                res = squareline.preflight(project, target_resolution=(1024, 600))
                self.assertTrue(any("scaling project" in n for n in res["notes"]))
                data["info"]["lvgl_version"] = "9.2"
                (project / "Demo.spj").write_text(
                    __import__("json").dumps(data), encoding="utf-8")
                res = squareline.preflight(project, target_resolution=(1024, 600))
                self.assertTrue(any("9.2" in n for n in res["notes"]))
                data["info"]["lvgl_version"] = "9.4"
                (project / "Demo.spj").write_text(
                    __import__("json").dumps(data), encoding="utf-8")
                with self.assertRaises(SystemExit):
                    squareline.preflight(project, target_resolution=(1024, 600))
            finally:
                if old_bin is None:
                    __import__("os").environ.pop("SQUARELINE_STUDIO_BIN", None)
                else:
                    __import__("os").environ["SQUARELINE_STUDIO_BIN"] = old_bin
            exported = root / "ui"
            exported.mkdir()
            (exported / "ui.c").write_text(
                "// LVGL version: 9.5\n"
                "#if LV_COLOR_DEPTH != 16\n#error wrong depth\n#endif\n",
                encoding="utf-8")
            res = squareline.preflight(exported)
            self.assertTrue(any("not detected" in n for n in res["notes"]))
            self.assertTrue(any("16-bit color depth" in n for n in res["notes"]))
            (exported / "ui.c").write_text(
                "// LVGL version: 9.5\n"
                "#if LV_COLOR_DEPTH != 32\n#error wrong depth\n#endif\n",
                encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                squareline.preflight(exported)
            self.assertIn("color depth", str(ctx.exception))

    def test_guider_export_color_depth_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._guider_export(Path(tmp), 800, 480)
            (root / "generated" / "lv_conf.h").write_text(
                "#define LV_COLOR_DEPTH 32\n", encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                guider.preflight(root, target_resolution=(800, 480))
            self.assertIn("color depth", str(ctx.exception))
            (root / "generated" / "lv_conf.h").write_text(
                "#define LV_COLOR_DEPTH 16\n", encoding="utf-8")
            res = guider.preflight(root, target_resolution=(800, 480))
            self.assertTrue(any("16-bit color depth" in n for n in res["notes"]))

    def test_exported_canvas_policies_and_set_size_detection(self):
        from brookesia_gui_import.audit import detect_canvas_resolution
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "ui"
            root.mkdir()
            (root / "screen.c").write_text(
                "void screen_init(void) {\n"
                "  ui_s = lv_obj_create(NULL);\n"
                "  lv_obj_set_size(ui_s, 240, 320);\n"
                "}\n", encoding="utf-8")
            self.assertEqual(detect_canvas_resolution(root), (240, 320))
            guider_root = self._guider_export(Path(tmp) / "guider", 240, 320)
            res = guider.preflight(guider_root, target_resolution=(240, 320),
                                   resolution_policy="error")
            self.assertTrue(any("matches target display 240x320" in n
                                for n in res["notes"]))
            with self.assertRaises(SystemExit):
                guider.preflight(guider_root, target_resolution=(1024, 600),
                                 resolution_policy="error")
            with self.assertRaises(SystemExit):
                guider.preflight(guider_root, target_resolution=(1024, 600),
                                 resolution_policy="fill")
            fit_root = Path(tmp) / "fit_ui"
            fit_root.mkdir()
            (fit_root / "ui.h").write_text(
                "void ui_s_screen_init(void);\n"
                "extern lv_obj_t *ui_s;\n", encoding="utf-8")
            (fit_root / "ui.c").write_text(
                "// LVGL version: 9.5\n"
                "lv_obj_t *ui_s;\n"
                "void ui_s_screen_init(void) {\n"
                "  ui_s = lv_obj_create(NULL);\n"
                "  lv_obj_set_size(ui_s, 240, 320);\n"
                "}\n", encoding="utf-8")
            dest = Path(tmp) / "fit_out"
            squareline.import_export(
                fit_root, dest, Path(tmp) / "gui_home.h",
                target_resolution=(1024, 600),
                resolution_policy="center")
            screen_src = (dest / "ui.c").read_text(encoding="utf-8")
            self.assertIn("gui_import_fit_screen(ui_s, 240, 320);", screen_src)
            self.assertTrue((dest / "gui_import_fit.h").is_file())


class TestLvglProBackend(unittest.TestCase):
    def _make_project(self, root, name="demo_ui", lvgl_version="9.5.0",
                      targets=None, user_loads=False, preview_load=True,
                      permanent=False, globals_extra=""):
        root = Path(root)
        root.mkdir(parents=True, exist_ok=True)
        if targets is None:
            targets = [("target1", 480, 480, "rgb565")]
        target_xml = "".join(
            f'<target name="{tname}"><display width="{w}" height="{h}"'
            + (f' color_format="{fmt}"' if fmt else "") + "/></target>"
            for tname, w, h, fmt in targets)
        (root / "project.xml").write_text(
            f'<project name="{name}" lvgl_version="{lvgl_version}">'
            f"<targets>{target_xml}</targets></project>",
            encoding="utf-8")
        (root / "globals.xml").write_text(
            "<globals>" + globals_extra + "</globals>", encoding="utf-8")
        prefix = "".join(c if c.isalnum() else "_" for c in name).upper()
        macros = "".join(
            f"#define {prefix}_TARGET_{''.join(c if c.isalnum() else '_' for c in t[0]).upper()} (1 << {i + 1})\n"
            for i, t in enumerate(targets))
        permanent_block = ""
        if permanent:
            permanent_block = (
                "/*-------------------\n * Permanent screens\n *-------------------*/\n"
                "extern lv_obj_t * screen_main;\n\n"
                "/*----------------\n * Global styles\n *----------------*/\n")
        (root / f"{name}_gen.h").write_text(
            "#pragma once\n#include \"lvgl.h\"\n"
            f"void {name}_init_gen(const char * asset_path);\n"
            f"void {name}_set_target(uint32_t target);\n"
            f"#define {prefix}_TARGET_UNDEFINED (0 << 1)\n"
            f"{macros}"
            f"#define {prefix}_TARGET_ALL 0x0FFFFFFF\n"
            + permanent_block, encoding="utf-8")
        (root / f"{name}.h").write_text(
            "#pragma once\n"
            f'#include "{name}_gen.h"\n'
            f"void {name}_init(const char * asset_path);\n",
            encoding="utf-8")
        user_body = []
        if preview_load:
            user_body.append(
                "#if defined(LV_EDITOR_PREVIEW)\n"
                "void preview_screen_loader(void) { lv_screen_load(preview_create()); }\n"
                "#endif\n")
        user_body.append(
            f"void {name}_init(const char * asset_path)\n{{\n"
            f"    {name}_init_gen(asset_path);\n")
        if user_loads:
            user_body.append(
                "#if !defined(LV_EDITOR_PREVIEW)\n"
                "    lv_screen_load(main_create());\n"
                "#endif\n")
        user_body.append("}\n")
        (root / f"{name}.c").write_text("".join(user_body), encoding="utf-8")
        (root / f"{name}_gen.c").write_text(
            f'#include "{name}_gen.h"\n'
            f"static uint32_t {name}_target = {prefix}_TARGET_ALL;\n"
            f"void {name}_init_gen(const char * asset_path)\n{{\n"
            "    (void)asset_path;\n"
            + ("    screen_main = lv_obj_create(NULL);\n" if permanent else "")
            + "}\n"
            f"void {name}_set_target(uint32_t target) {{ {name}_target = target; }}\n",
            encoding="utf-8")
        screen_dir = root / "screens" / "home"
        screen_dir.mkdir(parents=True, exist_ok=True)
        if permanent:
            (screen_dir / "screen_main_gen.h").write_text(
                "lv_obj_t *screen_main_create(void);\n", encoding="utf-8")
            (screen_dir / "screen_main_gen.c").write_text(
                f'#include "{name}.h"\n'
                '#include "lvgl/lvgl_private.h"\n'
                "lv_obj_t *screen_main_create(void)\n{\n"
                "    if(!screen_main) screen_main = lv_obj_create(NULL);\n"
                "    lv_obj_set_name_static(screen_main, \"screen_main_#\");\n"
                "    return screen_main;\n}\n", encoding="utf-8")
            (screen_dir / "main_gen.c").write_text(
                f'#include "{name}.h"\n'
                "lv_obj_t *main_create(void)\n{\n"
                "    lv_obj_t *s = lv_obj_create(NULL);\n"
                "    lv_obj_set_name_static(s, \"main_#\");\n"
                "    return s;\n}\n", encoding="utf-8")
        else:
            (screen_dir / "home_gen.c").write_text(
                f'#include "{name}.h"\n'
                '#include "lvgl/lvgl.h"\n'
                '#include "lvgl/lvgl_private.h"\n'
                "lv_obj_t *home_create(void)\n{\n"
                "    lv_obj_t *s = lv_obj_create(NULL);\n"
                "    lv_obj_set_name_static(s, \"home_#\");\n"
                "    lv_obj_set_name(s, \"home\");\n"
                "    lv_subject_init_int(&g_subj, 0);\n"
                "    return s;\n}\n", encoding="utf-8")
            (screen_dir / "main_gen.c").write_text(
                f'#include "{name}.h"\n'
                "lv_obj_t *main_create(void)\n{\n"
                "    lv_obj_t *s = lv_obj_create(NULL);\n"
                "    lv_obj_set_name_static(s, \"main_#\");\n"
                "    return s;\n}\n", encoding="utf-8")
        (root / "sim").mkdir(exist_ok=True)
        (root / "sim" / "hal.c").write_text("bad sim source\n", encoding="utf-8")
        (root / "tests").mkdir(exist_ok=True)
        (root / "tests" / "t.c").write_text("lv_obj_t *test_create(void) {}\n",
                                            encoding="utf-8")
        return root

    def test_import_lvglpro_autoload_centres_and_normalizes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj")
            res = lvglpro.preflight(root, target_resolution=(1024, 600))
            self.assertTrue(any("centred" in n for n in res["notes"]))
            self.assertTrue(any("using existing generated" in n for n in res["notes"]))
            dest = Path(tmp) / "out"
            home_header = dest / "main" / "gui_home.h"
            info = lvglpro.import_export(
                root, dest / "lvglpro_ui", home_header,
                target_resolution=(1024, 600))
            header = home_header.read_text(encoding="utf-8")
            self.assertIn("demo_ui_set_target(DEMO_UI_TARGET_TARGET1);", header)
            self.assertIn('demo_ui_init("");', header)
            self.assertIn("gui_import_fit_screen(home_screen, 480, 480);", header)
            self.assertIn("lv_screen_load(home_screen);", header)
            self.assertIn('#include "gui_import_fit.h"', header)
            self.assertTrue((dest / "lvglpro_ui" / "gui_import_fit.h").is_file())
            self.assertFalse((dest / "lvglpro_ui" / "sim").exists())
            self.assertFalse((dest / "lvglpro_ui" / "tests").exists())
            screen = (dest / "lvglpro_ui" / "screens" / "home" /
                      "home_gen.c").read_text(encoding="utf-8")
            self.assertNotIn("lvgl/lvgl.h", screen)
            self.assertNotIn("lvgl/lvgl_private.h", screen)
            self.assertIn('#include "lvgl.h"', screen)
            self.assertIn('#include "lvgl_private.h"', screen)
            self.assertEqual(info["export_version"], "9.5.0")
            self.assertEqual(info["home_obj"], "home_create()")
            self.assertTrue(any("centred" in n for n in info["notes"]))

    def test_lvglpro_user_init_screen_load_and_preview_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj", user_loads=True)
            info = lvglpro.detect_export(root)
            self.assertTrue(info["user_loads_screen"])
            self.assertEqual(info["user_loaded_screen"], "main")
            dest = Path(tmp) / "out"
            result = lvglpro.import_export(
                root, dest / "lvglpro_ui", dest / "main" / "gui_home.h")
            header = (dest / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn('demo_ui_init("");', header)
            self.assertNotIn("lv_screen_load", header)
            self.assertIn("user init loads screen: main",
                          "\n".join(result["notes"]))
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj", user_loads=False,
                                      preview_load=True)
            # Navigation callbacks in the same user file must not be mistaken
            # for a screen load inside <project>_init().
            user_c = root / "demo_ui.c"
            user_c.write_text(
                user_c.read_text(encoding="utf-8")
                + "\nvoid go_home_cb(lv_event_t * e)\n{\n"
                "    (void)e;\n"
                "    lv_screen_load_anim(main_create(), "
                "LV_SCREEN_LOAD_ANIM_MOVE_RIGHT, 200, 0, true);\n}\n",
                encoding="utf-8")
            info = lvglpro.detect_export(root)
            self.assertFalse(info["user_loads_screen"])
            self.assertIsNone(info["user_loaded_screen"])
            dest = Path(tmp) / "out2"
            lvglpro.import_export(
                root, dest / "ui", dest / "main" / "gui_home.h")
            header = (dest / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("lv_screen_load(home_create());", header)

    def test_lvglpro_ignores_commented_load_and_safe_condition(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj", user_loads=False,
                                      preview_load=False)
            user_c = root / "demo_ui.c"
            user_c.write_text(
                user_c.read_text(encoding="utf-8")
                .replace(
                    "    demo_ui_init_gen(asset_path);\n",
                    "    demo_ui_init_gen(asset_path);\n"
                    "    // lv_screen_load(main_create());\n"
                    "    /* lv_screen_load(main_create()); */\n"),
                encoding="utf-8")
            info = lvglpro.detect_export(root)
            self.assertFalse(info["user_loads_screen"])
            dest = Path(tmp) / "out"
            lvglpro.import_export(
                root, dest / "ui", dest / "main" / "gui_home.h")
            header = (dest / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("lv_screen_load(home_create());", header)
        self.assertFalse(lvglpro._eval_pp_condition(
            "if", "defined(LV_EDITOR_PREVIEW)"))
        self.assertTrue(lvglpro._eval_pp_condition(
            "if", "!defined(LV_EDITOR_PREVIEW)"))
        self.assertIsNone(lvglpro._eval_pp_condition("if", "9**9**9"))
        self.assertIsNone(lvglpro._eval_pp_condition("if", "True"))

    def test_lvglpro_permanent_screen_and_home_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj", permanent=True)
            info = lvglpro.detect_export(root)
            self.assertIn("screen_main", info["permanent_screens"])
            dest = Path(tmp) / "out"
            lvglpro.import_export(root, dest / "ui", dest / "main" / "gui_home.h")
            header = (dest / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("lv_screen_load(screen_main);", header)
            self.assertNotIn("screen_main_create", header)
            with self.assertRaises(SystemExit):
                lvglpro.import_export(
                    root, dest / "ui2", dest / "main" / "h2.h",
                    home_override="does_not_exist")
            lvglpro.import_export(
                root, dest / "ui3", dest / "main" / "h3.h",
                home_override="main")
            header3 = (dest / "main" / "h3.h").read_text(encoding="utf-8")
            self.assertIn("lv_screen_load(main_create());", header3)
            with self.assertRaises(SystemExit):
                lvglpro._select_home_screen({
                    "screens": {}, "permanent_screens": set(),
                    "screen_order": [], "user_loads_screen": False,
                    "user_loaded_screen": None,
                }, "does_not_exist")

    def test_lvglpro_generic_export_without_xml(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "export_c"
            src.mkdir()
            (src / "ui.c").write_text(
                '#include "lvgl.h"\n'
                "lv_obj_t *main_screen_create(void)\n{\n"
                "    return lv_obj_create(NULL);\n}\n", encoding="utf-8")
            notes = lvglpro.preflight(src)["notes"]
            self.assertTrue(any("generic LVGL C export" in n for n in notes))
            dest = Path(tmp) / "out"
            info = lvglpro.import_export(
                src, dest / "ui", dest / "main" / "gui_home.h")
            header = (dest / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("lv_obj_t *main_screen_create(void);", header)
            self.assertIn("lv_screen_load(main_screen_create());", header)
            self.assertEqual(info["export_version"], "unknown")
            self.assertEqual(info["home_obj"], "main_screen_create()")

    def test_lvglpro_version_color_resolution_and_asset_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj",
                                      targets=[("wide", 800, 480, "rgb565")])
            with self.assertRaises(SystemExit) as ctx:
                lvglpro.preflight(root, target_resolution=(1024, 600))
            self.assertIn("not rescaled", str(ctx.exception))
            res = lvglpro.preflight(
                root, target_resolution=(1024, 600),
                resolution_policy="center")
            self.assertTrue(any("centred" in n for n in res["notes"]))
            with self.assertRaises(SystemExit) as ctx:
                lvglpro.preflight(root, target_resolution=(640, 480),
                                  resolution_policy="center")
            self.assertIn("larger than target", str(ctx.exception))
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj", lvgl_version="9.6.0")
            with self.assertRaises(SystemExit) as ctx:
                lvglpro.preflight(root)
            self.assertIn("9.6.0", str(ctx.exception))
            root2 = self._make_project(
                Path(tmp) / "proj2",
                targets=[("t", 480, 480, "argb8888")])
            with self.assertRaises(SystemExit) as ctx:
                lvglpro.preflight(root2)
            self.assertIn("color depth", str(ctx.exception))
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(
                Path(tmp) / "proj",
                globals_extra='<images><file name="bg" src_path="images/bg.png"/></images>')
            with self.assertRaises(SystemExit) as ctx:
                lvglpro.preflight(root)
            self.assertIn("file-based asset", str(ctx.exception))

    def test_lvglpro_source_only_and_cli_export(self):
        import unittest.mock as mock
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj")
            # Remove generated C to simulate an XML-only source project.
            for path in list(root.rglob("*.c")):
                path.unlink()
            with mock.patch.object(lvglpro, "find_lvglpro_bin", return_value=None):
                with self.assertRaises(SystemExit) as ctx:
                    lvglpro.preflight(root)
                self.assertIn("lvglpro CLI was not found", str(ctx.exception))
            fake_bin = Path(tmp) / "lvglpro"
            fake_bin.write_text("#!/bin/sh\n", encoding="utf-8")
            fake_bin.chmod(0o755)
            with mock.patch.object(lvglpro, "find_lvglpro_bin", return_value=fake_bin):
                res = lvglpro.preflight(root)
                self.assertTrue(any("lvglpro generate" in n for n in res["notes"]))
                # Existing generated projects never invoke the CLI.
                root2 = self._make_project(Path(tmp) / "proj2")
                with mock.patch.object(lvglpro.subprocess, "run") as run:
                    with lvglpro.exported_tree(root2) as exported:
                        self.assertEqual(Path(exported), root2.resolve())
                    run.assert_not_called()
                # Source-only export invokes `lvglpro generate`.

                def fake_run(args, **kwargs):
                    project = Path(args[-1])
                    self._make_project(project, name="demo_ui")
                    return mock.Mock(returncode=0, stdout="[SUCCESS]", stderr="")
                with mock.patch.object(lvglpro, "detect_lvglpro_cli_version",
                                       return_value="2.2.1"), \
                        mock.patch.object(lvglpro.subprocess, "run",
                                          side_effect=fake_run) as run:
                    with mock.patch.dict(
                            __import__("os").environ,
                            {"BROOKESIA_GUI_IMPORT_NO_CACHE": "1"}), \
                            lvglpro.exported_tree(root) as exported:
                        self.assertTrue((Path(exported) / "demo_ui.c").is_file())
                    self.assertEqual(run.call_args[0][0][1], "generate")

    def test_scaffold_creates_lvglpro_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = self._make_project(Path(tmp) / "proj")
            dest = Path(tmp) / "scaffold"
            result = scaffold.create_scaffold(dest, root)
            self.assertEqual(result["tool"], "lvglpro")
            self.assertTrue((dest / "project" / "project.xml").is_file())
            self.assertFalse((dest / "project" / "sim").exists())
            config = project_config.load_config(dest / "gui_import.json")
            self.assertEqual(config["tool"], "lvglpro")


class TestCustomFontRegenerationIntegration(unittest.TestCase):
    def test_squareline_scaled_copy_calls_font_regeneration(self):
        import unittest.mock as mock
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "proj"
            (project / "assets" / "fonts").mkdir(parents=True)
            data = TestSquareLineScaling()._project()
            (project / "Demo.spj").write_text(
                __import__("json").dumps(data), encoding="utf-8")
            fcfg = project / "assets" / "fonts" / "ui_font_Number.fcfg"
            fcfg.write_text(__import__("json").dumps({
                "codename": "Number", "ttf_path": "/assets/fonts/F.otf",
                "c_path": "/assets/fonts/ui_font_Number.c",
                "size": 66, "bpp": 4, "ranges": ["0x20-0x7f"],
                "symbols": "0123456789", "customparams": "",
            }), encoding="utf-8")
            calls = []

            def fake_regen(path, project_dir, new_size):
                calls.append((Path(path), Path(project_dir), new_size))
                return 66, new_size
            with mock.patch.object(resolution.font_conv, "regenerate_font",
                                   side_effect=fake_regen):
                notes, assets = resolution.scale_squareline_project_copy(
                    project, "Demo.spj", 480, 640, 2.0, 2.0)
            self.assertEqual(calls[0][2], 132)
            self.assertEqual(assets, 0)
            self.assertTrue(any("regenerated custom font 'Number': 66px -> 132px"
                                in note for note in notes))

    def test_squareline_tool_version_detection(self):
        version = squareline.detect_squareline_version(
            Path("/opt/SquareLine_Studio_Linux_v1_6_3/SquareLine_Studio.x86_64"))
        self.assertEqual(version, "1.6.3")


class TestCompatAndAutoTool(unittest.TestCase):
    def test_compat_matrix_and_checks(self):
        self.assertEqual(compat.parse_version("2.1.0-GA"), (2, 1, 0))
        self.assertEqual(compat.parse_version("9.5"), (9, 5, 0))
        self.assertIn("verified", compat.check_tool_version("squareline", "1.6.3"))
        self.assertIn("verified", compat.check_tool_version("guider", "2.1.0-GA"))
        self.assertIn("compatible", compat.check_tool_version(
            "squareline", "1.5.0"))
        with self.assertRaises(SystemExit):
            compat.check_tool_version("squareline", "1.4.0")
        with self.assertRaises(SystemExit):
            compat.check_tool_version("guider", "2.2.0-GA")
        self.assertIn("allowed", compat.check_tool_version(
            "guider", "2.2.0-GA", allow_mismatch=True))
        with self.assertRaises(SystemExit):
            compat.check_project_lvgl("squareline", "9.4.0")
        self.assertIn("supported", compat.check_project_lvgl("guider", "9.4.0"))
        with self.assertRaises(SystemExit):
            compat.check_project_lvgl("guider", "9.3.0")
        with self.assertRaises(SystemExit):
            compat.check_color_depth("guider", 24)
        self.assertIn("supported", compat.check_project_lvgl("lvglpro", "9.5.0"))
        self.assertIn("supported", compat.check_project_lvgl("lvglpro", "9.4.0"))
        with self.assertRaises(SystemExit):
            compat.check_project_lvgl("lvglpro", "9.6.0")
        self.assertIn("accepted via --expect-lvgl", compat.check_project_lvgl(
            "lvglpro", "9.6.0", expect_lvgl="9.6"))
        self.assertIn("accepted via --expect-lvgl", compat.check_export_lvgl(
            "squareline", "9.6", expect_lvgl="9.6"))
        self.assertIn("supported", compat.check_project_lvgl(
            "guider", "9.4.0", expect_lvgl="9.6"))
        self.assertIn("16-bit", compat.check_color_depth("lvglpro", 16))
        rows = "\n".join(compat.matrix_rows())
        self.assertIn("Runtime LVGL: 9.5.0", rows)
        self.assertIn("verified=1.6.3", rows)
        self.assertIn("verified=2.1.0-GA", rows)
        self.assertIn("lvglpro: LVGL Pro", rows)

    def test_auto_tool_detection(self):
        self.assertIn("squareline", pipeline.DEFAULT_EXAMPLE_DIRS)
        self.assertNotIn("guider", pipeline.DEFAULT_EXAMPLE_DIRS)
        self.assertIn("lvglpro", pipeline.DEFAULT_EXAMPLE_DIRS)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            spj = root / "Demo.spj"
            spj.write_text("{}", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(spj), "squareline")
            guider_dir = root / "project"
            guider_dir.mkdir()
            (guider_dir / "Demo.guiguider").write_text("{}", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(guider_dir), "guider")
            export_dir = root / "export"
            (export_dir / "generated").mkdir(parents=True)
            (export_dir / "generated" / "gui_guider.h").write_text("", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(export_dir), "guider")
            ui_dir = root / "ui"
            ui_dir.mkdir()
            (ui_dir / "ui.c").write_text("", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(ui_dir), "squareline")
            pro = root / "pro"
            pro.mkdir()
            (pro / "project.xml").write_text("<project/>", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(pro), "lvglpro")
            self.assertEqual(detect_tool_from_paths(pro / "project.xml"),
                             "lvglpro")
            export_c = root / "export_c"
            export_c.mkdir()
            (export_c / "file_list_gen.cmake").write_text("", encoding="utf-8")
            self.assertEqual(detect_tool_from_paths(export_c), "lvglpro")
            import os
            old_cwd = Path.cwd()
            try:
                os.chdir(export_dir)
                self.assertEqual(detect_tool_from_paths(None), "guider")
                os.chdir(ui_dir)
                self.assertEqual(detect_tool_from_paths(None), "squareline")
                marker_dir = root / "workspace"
                marker_dir.mkdir()
                skeleton.write_workspace_marker(marker_dir, "lvglpro")
                os.chdir(marker_dir)
                self.assertEqual(detect_tool_from_paths(None), "lvglpro")
            finally:
                os.chdir(old_cwd)

    def test_export_header_tool_version_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "ui"
            root.mkdir()
            (root / "ui.c").write_text(
                "// SquareLine Studio version: SquareLine Studio 1.4.0\n"
                "// LVGL version: 9.5\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                squareline.preflight(root)
            (root / "ui.c").write_text(
                "// SquareLine Studio version: SquareLine Studio 1.5.0\n"
                "// LVGL version: 9.1.0\n", encoding="utf-8")
            squareline.preflight(root)
            (root / "ui.c").write_text(
                "// SquareLine Studio version: SquareLine Studio 1.6.3\n"
                "// LVGL version: 9.4\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                squareline.preflight(root)
            res = squareline.preflight(root, allow_version_mismatch=True)
            self.assertTrue(any("warning" in n for n in res["notes"]))

    def test_guider_generated_version_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "export"
            gen = root / "generated"
            (gen / "screens").mkdir(parents=True)
            (root / "custom").mkdir()
            (gen / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\nvoid setup_ui(gg_ui_t *ui);\n",
                encoding="utf-8")
            (gen / "gg_utils.h").write_text("void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (gen / "gg_utils.c").write_text(
                "/*\n * Tool : GUI Guider\n * Version : 2.2.0\n */\n"
                "void setup_ui(gg_ui_t *ui) { lv_screen_load(ui->home.screen); }\n",
                encoding="utf-8")
            (gen / "screens" / "gg_Home.c").write_text(
                '#include "gui_guider.h"\n'
                "void setup_home(gg_ui_t *ui) {\n"
                " ui->home.screen = lv_obj_create(NULL);\n"
                " lv_obj_set_width(ui->home.screen, 800);\n"
                " lv_obj_set_height(ui->home.screen, 480);\n}\n",
                encoding="utf-8")
            with self.assertRaises(SystemExit):
                guider.preflight(root, target_resolution=(800, 480))
            res = guider.preflight(root, target_resolution=(800, 480),
                                   allow_version_mismatch=True)
            self.assertTrue(any("allowed" in n for n in res["notes"]))


class TestDeclarativeBindings(unittest.TestCase):
    def _squareline_ui(self, root):
        ui = root / "ui"
        (ui / "screens").mkdir(parents=True)
        (ui / "ui.h").write_text(
            "lv_obj_t * ui_Clock;\nlv_obj_t * ui_label;\nlv_obj_t * ui_btn;\n"
            "lv_obj_t * ui_slider;\n", encoding="utf-8")
        (ui / "screens" / "ui_Clock.c").write_text(
            "void ui_Clock_screen_init(void) {\n"
            "  ui_Clock = lv_obj_create(NULL);\n"
            "  ui_label = lv_label_create(ui_Clock);\n"
            "  ui_btn = lv_button_create(ui_Clock);\n"
            "  ui_slider = lv_slider_create(ui_Clock);\n}\n",
            encoding="utf-8")
        return ui

    def _guider_ui(self, root):
        ui = root / "generated"
        (ui / "screens").mkdir(parents=True)
        (ui / "gui_guider.h").write_text(
            "typedef struct { lv_obj_t *screen; lv_obj_t *btn_Home; "
            "lv_obj_t *label_Clock; } gg_MainScr_t;\n"
            "typedef struct { lv_obj_t *screen; lv_obj_t *label_Date; } gg_ClockScr_t;\n"
            "typedef struct { gg_MainScr_t MainScr; gg_ClockScr_t ClockScr; } gg_ui_t;\n"
            "extern gg_ui_t guider_ui;\n"
            "void setup_MainScr(gg_ui_t *ui);\n"
            "void setup_ClockScr(gg_ui_t *ui);\n", encoding="utf-8")
        (ui / "screens" / "gg_MainScr.c").write_text(
            "void setup_MainScr(gg_ui_t *ui) {\n"
            "  ui->MainScr.screen = lv_obj_create(NULL);\n"
            "  ui->MainScr.btn_Home = lv_button_create(ui->MainScr.screen);\n"
            "  ui->MainScr.label_Clock = lv_label_create(ui->MainScr.screen);\n}\n",
            encoding="utf-8")
        (ui / "gg_utils.c").write_text(
            '#include "gui_guider.h"\n\n'
            "void setup_ui(gg_ui_t *ui) { setup_MainScr(ui); }\n\n"
            "void gg_load_screen_animation(gg_ui_t * ui, "
            "gg_screen_load_cfg_t * cfg)\n{\n"
            "    if(*cfg->scr == NULL) {\n"
            "        cfg->setup_fn(ui);\n"
            "        if(*cfg->scr == NULL) {\n"
            "            return;\n"
            "        }\n"
            "    }\n"
            "}\n", encoding="utf-8")
        (ui / "screens" / "gg_ClockScr.c").write_text(
            "void setup_ClockScr(gg_ui_t *ui) {\n"
            "  ui->ClockScr.screen = lv_obj_create(NULL);\n"
            "  ui->ClockScr.label_Date = lv_label_create(ui->ClockScr.screen);\n"
            "}\n", encoding="utf-8")
        return ui

    def test_squareline_bindings_generation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ui = self._squareline_ui(root)
            main = root / "main"
            config = {
                "events": [
                    {"widget": "btn", "event": "clicked", "actions": [
                        {"action": "screen_load", "screen": "Clock"},
                        {"action": "set_visible", "widget": "label", "visible": False},
                    ]},
                    {"widget": "ui_slider", "event": "value_changed", "actions": [
                        {"action": "hook", "name": "backlight",
                         "value_from": "target_value"},
                    ]},
                ],
                "data": [
                    {"widget": "label", "source": "time", "format": "%H:%M",
                     "interval_ms": 1000},
                ],
            }
            result = bindings.generate_bindings(main, ui, "squareline", config)
            self.assertEqual((result["events"], result["data"]), (2, 1))
            text = (main / "gui_bindings.c").read_text()
            self.assertIn("lv_screen_load(ui_Clock);", text)
            self.assertIn("lv_obj_add_flag(ui_label, LV_OBJ_FLAG_HIDDEN);", text)
            self.assertIn("lv_slider_get_value(lv_event_get_target(e))", text)
            self.assertIn('brookesia_gui_binding_action("backlight"', text)
            self.assertIn('strftime(buf, sizeof(buf), "%H:%M", &tm_now);', text)
            self.assertIn("lv_label_set_text(ui_label, buf);", text)
            self.assertIn("lv_obj_add_event_cb(ui_btn, gui_binding_event_0, "
                          "LV_EVENT_CLICKED, NULL);", text)
            self.assertIn("lv_timer_create(gui_binding_timer_0, 1000, NULL);", text)
            self.assertIn("void gui_bindings_init(void)", text)

    def test_guider_bindings_generation_and_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ui = self._guider_ui(root)
            main = root / "main"
            config = {
                "events": [
                    {"widget": "guider_ui.MainScr.btn_Home", "event": "clicked",
                     "actions": [{"action": "screen_load", "screen": "ClockScr",
                                  "animation": "FADE_ON"}]},
                ],
                "data": [
                    {"widget": "MainScr.label_Clock", "source": "time",
                     "format": "%H:%M"},
                ],
            }
            result = bindings.generate_bindings(main, ui, "guider", config)
            self.assertEqual((result["events"], result["data"]), (1, 1))
            text = (main / "gui_bindings.c").read_text()
            self.assertIn("gg_screen_load_cfg_t cfg_0_0", text)
            self.assertIn("gg_load_screen_animation(&guider_ui, &cfg_0_0);", text)
            self.assertIn(".setup_fn = setup_ClockScr", text)
            self.assertIn(".anim_type = LV_SCREEN_LOAD_ANIM_FADE_ON", text)
            self.assertIn("lv_label_set_text(guider_ui.MainScr.label_Clock, buf);",
                          text)
            with self.assertRaises(SystemExit):
                bindings.generate_bindings(
                    root / "m2", ui, "guider",
                    {"events": [{"widget": "NoSuchWidget", "event": "clicked",
                                 "action": "set_visible", "visible": True}]})
            with self.assertRaises(SystemExit):
                bindings.validate_config({"events": [{"widget": "x",
                                                      "event": "clicked",
                                                      "action": "bad"}]})
            with self.assertRaises(SystemExit):
                bindings.validate_config({"data": [{"widget": "x",
                                                    "source": "hook",
                                                    "name": "n",
                                                    "format": "%s"}]})
            with self.assertRaises(SystemExit):
                bindings.generate_bindings(
                    root / "m3", ui, "guider",
                    {"events": [{"widget": "MainScr.btn_Home",
                                 "event": "clicked",
                                 "actions": [{"action": "hook",
                                              "name": "x",
                                              "value_from": "target_value"}]}]})
            empty = bindings.generate_bindings(root / "m4", ui, "guider", {})
            self.assertTrue(empty["empty"])
            self.assertIn("void gui_bindings_init(void)",
                          (root / "m4" / "gui_bindings.c").read_text())

    def test_guider_lazy_screen_bindings_follow_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ui = self._guider_ui(root)
            main = root / "main"
            config = {
                "events": [
                    {"widget": "ClockScr.label_Date", "event": "clicked",
                     "actions": [{"action": "set_text",
                                  "widget": "ClockScr.label_Date",
                                  "text": "ok"}]},
                ],
                "data": [
                    {"widget": "ClockScr.label_Date", "source": "time",
                     "format": "%H:%M", "interval_ms": 1000},
                ],
            }
            bindings.generate_bindings(main, ui, "guider", config)
            text = (main / "gui_bindings.c").read_text(encoding="utf-8")
            init_body = text.split("void gui_bindings_init(void)", 1)[1]
            self.assertNotIn(
                "lv_obj_add_event_cb(guider_ui.ClockScr.label_Date", init_body)
            self.assertIn(
                "lv_display_add_event_cb(display, gui_binding_display_event, "
                "LV_EVENT_SCREEN_LOADED, NULL);", init_body)
            self.assertIn("gui_binding_screen_loaded(lv_screen_active());",
                          init_body)
            self.assertIn("lv_timer_create(gui_binding_timer_0, 1000, NULL);",
                          init_body)
            self.assertIn("static lv_obj_t *gui_binding_event_0_widget = NULL;",
                          text)
            self.assertIn(
                "if (guider_ui.ClockScr.label_Date == NULL) return;", text)
            self.assertIn(
                "lv_obj_add_event_cb(screen, "
                "gui_binding_screen_ClockScr_deleted, LV_EVENT_DELETE, NULL);",
                text)
            self.assertIn(
                "lv_obj_add_event_cb(screen, "
                "gui_binding_screen_ClockScr_unloaded, "
                "LV_EVENT_SCREEN_UNLOADED, NULL);", text)
            self.assertIn(
                "lv_obj_add_event_cb(screen, "
                "gui_binding_screen_ClockScr_unload_start, "
                "LV_EVENT_SCREEN_UNLOAD_START, NULL);", text)
            self.assertIn(
                "lv_obj_add_event_cb(screen, "
                "gui_binding_screen_ClockScr_activated, "
                "LV_EVENT_SCREEN_LOADED, NULL);", text)
            self.assertIn("guider_ui.ClockScr.label_Date = NULL;", text)
            self.assertIn("gui_binding_event_0_bind();", text)
            self.assertIn("gui_binding_data_update_0();", text)
            self.assertIn("static void gui_binding_screen_loaded("
                          "lv_obj_t *screen);", text)
            self.assertIn("void gui_bindings_screen_created(void)", text)
            self.assertIn("gui_binding_bind_all_screens();", init_body)
            ui_utils = (ui / "gg_utils.c").read_text(encoding="utf-8")
            self.assertIn("extern void gui_bindings_screen_created(void);",
                          ui_utils)
            self.assertIn("cfg->setup_fn(ui);\n"
                          "        gui_bindings_screen_created();", ui_utils)
            clock_ui = (ui / "screens" / "gg_ClockScr.c").read_text(
                encoding="utf-8")
            self.assertIn("gui_bindings_screen_created();", clock_ui)
            main_ui = (ui / "screens" / "gg_MainScr.c").read_text(
                encoding="utf-8")
            self.assertNotIn("gui_bindings_screen_created", main_ui)

    def test_guider_screen_loaded_binding_registered_before_switch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ui = self._guider_ui(root)
            main = root / "main"
            config = {
                "events": [
                    {"widget": "guider_ui.ClockScr.screen",
                     "event": "screen_loaded",
                     "actions": [{"action": "hook", "name": "shown",
                                  "value": 1}]},
                ],
                "data": [],
            }
            bindings.generate_bindings(main, ui, "guider", config)
            text = (main / "gui_bindings.c").read_text(encoding="utf-8")
            self.assertIn(
                "lv_obj_add_event_cb(guider_ui.ClockScr.screen, "
                "gui_binding_event_0, LV_EVENT_SCREEN_LOADED, NULL);", text)
            self.assertIn(
                "static void gui_binding_screen_ClockScr_watch(void)", text)
            watch = text[
                text.index("static void gui_binding_screen_ClockScr_watch(void)"):
                text.index("static void gui_binding_screen_ClockScr_loaded(")]
            self.assertLess(
                watch.index("gui_binding_screen_ClockScr_activated"),
                watch.index("gui_binding_event_0_bind();"))


class TestConfigDiscovery(unittest.TestCase):
    def test_cwd_config_auto_discovery_and_yaml(self):
        import os
        from brookesia_gui_import.cli import _load_cli_config
        old_cwd = Path.cwd()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "proj"
            project.mkdir()
            (project / "Demo.spj").write_text("{}", encoding="utf-8")
            (root / "gui_import.json").write_text(
                __import__("json").dumps({
                    "tool": "squareline", "project": "proj",
                    "board": "esp32_p4x_function_ev",
                }), encoding="utf-8")
            try:
                os.chdir(root)
                path, cfg = _load_cli_config([])
                self.assertIsNotNone(path)
                self.assertEqual(cfg["tool"], "squareline")
                self.assertEqual(cfg["project"], str(project.resolve()))
            finally:
                os.chdir(old_cwd)
            try:
                import yaml  # noqa: F401
            except ImportError:
                return
            (root / "gui_import.yaml").write_text(
                "tool: guider\nproject: proj\nboard: esp32_s31_korvo1\n"
                "bindings: gui_bindings.yaml\n", encoding="utf-8")
            (root / "gui_bindings.yaml").write_text(
                "events:\n  - widget: MainScr.btn\n    event: clicked\n"
                "    action: screen_load\n    screen: ClockScr\n", encoding="utf-8")
            loaded = project_config.load_config(root / "gui_import.yaml")
            self.assertEqual(loaded["tool"], "guider")
            self.assertTrue(loaded["bindings"].endswith("gui_bindings.yaml"))
            doc = bindings.load_document(root / "gui_bindings.yaml")
            self.assertEqual(doc["events"][0]["screen"], "ClockScr")


class TestScaffoldAndConfig(unittest.TestCase):
    def test_scaffold_creates_config_bindings_and_launcher(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            project = tmp_path / "Smart Clock"
            project.mkdir()
            (project / "Smart Clock.guiguider").write_text("{}", encoding="utf-8")
            (project / "custom").mkdir()
            (project / "custom" / "custom.c").write_text("", encoding="utf-8")
            (project / "generated").mkdir()
            (project / "generated" / "stale.c").write_text("stale", encoding="utf-8")
            bindings_in = tmp_path / "in_bindings.json"
            bindings_in.write_text(__import__("json").dumps({
                "events": [{"widget": "btn", "event": "clicked",
                            "action": "screen_load", "screen": "Clock"}],
                "data": [],
            }), encoding="utf-8")
            dest = tmp_path / "new_launcher"
            result = scaffold.create_scaffold(
                dest, project, tool="auto", board="esp32_p4x_function_ev",
                bindings_path=bindings_in)
            self.assertEqual(result["tool"], "guider")
            config = project_config.load_config(dest / "gui_import.json")
            self.assertEqual(config["tool"], "guider")
            self.assertEqual(config["project"], str((dest / "project").resolve()))
            self.assertEqual(config["board"], "esp32_p4x_function_ev")
            self.assertTrue((dest / "project" / "Smart Clock.guiguider").is_file())
            self.assertFalse((dest / "project" / "generated").exists())
            self.assertEqual(
                __import__("json").loads((dest / "gui_bindings.json").read_text())
                ["events"][0]["action"], "screen_load")
            self.assertTrue((dest / "gui_bindings_user.c").is_file())
            self.assertTrue((dest / "README.md").is_file())
            self.assertTrue((dest / "launcher.sh").stat().st_mode & 0o111)
            self.assertIn("--config gui_import.json", (dest / "launcher.sh").read_text())
            self.assertIn("brookesia_gui_binding_action",
                          (dest / "gui_bindings_user.c").read_text())
            # board profile path gets copied into the scaffold
            board_profile = tmp_path / "panel.json"
            board_profile.write_text('{"name":"p","target":"esp32p4","chip":"ESP32-P4"}',
                                     encoding="utf-8")
            dest2 = tmp_path / "board_launcher"
            result2 = scaffold.create_scaffold(
                dest2, project, tool="guider", board=str(board_profile))
            self.assertEqual(result2["tool"], "guider")
            self.assertTrue((dest2 / "board_profile.json").is_file())
            self.assertEqual(
                project_config.load_config(dest2 / "gui_import.json")["board"],
                str((dest2 / "board_profile.json").resolve()))

    def test_scaffold_relative_board_dir_and_guiguider_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "guider_proj"
            project.mkdir()
            spj = project / "Demo.guiguider"
            spj.write_text("{}", encoding="utf-8")
            board_dir = root / "panel"
            board_dir.mkdir()
            (board_dir / "board_info.yaml").write_text(
                "board: panel\nchip: esp32p4\n", encoding="utf-8")
            profile = root / "panel.json"
            profile.write_text(__import__("json").dumps({
                "name": "panel", "board_dir": "panel",
                "display": {"width": 800, "height": 480},
            }), encoding="utf-8")
            dest = root / "launcher"
            result = scaffold.create_scaffold(
                dest, spj, board=str(profile), idf_target="esp32p4")
            self.assertEqual(result["tool"], "guider")
            self.assertTrue((dest / "project" / "Demo.guiguider").is_file())
            self.assertTrue((dest / "board_dir" / "board_info.yaml").is_file())
            copied_profile = __import__("json").loads(
                (dest / "board_profile.json").read_text(encoding="utf-8"))
            self.assertEqual(copied_profile["board_dir"], "board_dir")
            config = project_config.load_config(dest / "gui_import.json")
            self.assertEqual(config["idf_target"], "esp32p4")
            self.assertEqual(config["board"], str((dest / "board_profile.json").resolve()))
            spec = load_board_profile(dest / "board_profile.json")
            self.assertEqual(spec.display_resolution, (800, 480))
            missing = root / "missing_profile.json"
            missing.write_text(__import__("json").dumps({
                "name": "missing", "board_dir": "does_not_exist",
            }), encoding="utf-8")
            with self.assertRaises(SystemExit):
                scaffold.create_scaffold(root / "bad_launcher", spj,
                                         board=str(missing))

    def test_workspace_ownership_only_accepts_registered_example_or_marker(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "fake"
            (project / "squareline_project").mkdir(parents=True)
            (project / "squareline.sh").write_text(
                "#!/bin/sh\n# mentions brookesia_gui_import only in a comment\n",
                encoding="utf-8")
            self.assertFalse(
                skeleton._known_workspace(project, "squareline"))
            repo_example = (Path(__file__).resolve().parents[3] /
                            "examples" / "gui" / "squareline_launcher")
            self.assertTrue(
                skeleton._known_workspace(repo_example, "squareline"))

    def test_scaffold_explicit_guiguider_with_generated_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "proj"
            (project / "generated").mkdir(parents=True)
            (project / "generated" / "gui_guider.h").write_text(
                "/* stale export */\n", encoding="utf-8")
            (project / "a.guiguider").write_text("{}", encoding="utf-8")
            (project / "z.guiguider").write_text("{}", encoding="utf-8")
            dest = root / "out"
            result = scaffold.create_scaffold(
                dest, project / "z.guiguider", tool="guider")
            self.assertEqual(result["tool"], "guider")
            self.assertEqual(result["project"], "project/z.guiguider")
            self.assertFalse((dest / "project" / "generated").exists())
            self.assertTrue((dest / "project" / "a.guiguider").is_file())
            self.assertTrue((dest / "project" / "z.guiguider").is_file())
            self.assertTrue((dest / ".brookesia-gui-import").is_file())

    def test_scaffold_requires_supported_project_and_empty_destination(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            empty_project = root / "empty"
            empty_project.mkdir()
            with self.assertRaises(SystemExit):
                scaffold.create_scaffold(root / "out", empty_project)
            project = root / "proj"
            project.mkdir()
            (project / "Demo.spj").write_text("{}", encoding="utf-8")
            dest = root / "out"
            dest.mkdir()
            (dest / "existing").write_text("x", encoding="utf-8")
            with self.assertRaises(SystemExit):
                scaffold.create_scaffold(dest, project)


class TestCacheHelpers(unittest.TestCase):
    def test_project_fingerprint_tracks_content_and_ignores_generated(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / "Demo.guiguider").write_text("{}", encoding="utf-8")
            (project / "generated").mkdir()
            (project / "generated" / "junk.c").write_text("x", encoding="utf-8")
            for name in ("generated", "node_modules", "preview-build"):
                (project / name).mkdir(exist_ok=True)
                (project / name / "ignored.bin").write_bytes(b"ignored")
            first = cache.project_fingerprint(project)
            for name in ("generated", "node_modules", "preview-build"):
                (project / name / "ignored.bin").write_bytes(b"changed")
            self.assertEqual(cache.project_fingerprint(project), first)
            (project / "Demo.guiguider").write_text('{"a":1}', encoding="utf-8")
            self.assertNotEqual(cache.project_fingerprint(project), first)
            key1 = cache.export_key("guider", project, (1024, 600), "auto")
            key2 = cache.export_key("guider", project, (800, 480), "auto")
            self.assertNotEqual(key1, key2)

    def test_cache_dir_env_and_disable(self):
        import os
        old_dir = os.environ.get("BROOKESIA_GUI_IMPORT_CACHE_DIR")
        old_no = os.environ.get("BROOKESIA_GUI_IMPORT_NO_CACHE")
        try:
            os.environ["BROOKESIA_GUI_IMPORT_CACHE_DIR"] = "/tmp/custom-cache"
            os.environ.pop("BROOKESIA_GUI_IMPORT_NO_CACHE", None)
            self.assertEqual(cache.cache_dir(), Path("/tmp/custom-cache"))
            os.environ["BROOKESIA_GUI_IMPORT_NO_CACHE"] = "1"
            self.assertIsNone(cache.cache_dir())
        finally:
            if old_dir is None:
                os.environ.pop("BROOKESIA_GUI_IMPORT_CACHE_DIR", None)
            else:
                os.environ["BROOKESIA_GUI_IMPORT_CACHE_DIR"] = old_dir
            if old_no is None:
                os.environ.pop("BROOKESIA_GUI_IMPORT_NO_CACHE", None)
            else:
                os.environ["BROOKESIA_GUI_IMPORT_NO_CACHE"] = old_no


if __name__ == "__main__":
    unittest.main()
