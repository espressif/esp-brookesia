# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Integration/contract tests for generated hosts, exports and scaffolds.

These tests do not require ESP-IDF or the proprietary designer tools. They
exercise the pipeline CLI on synthetic minimal SquareLine and GUI Guider
exports (third-party generated exports are not committed) and the bundled
LVGL Pro project, then verify the generated host project is a complete,
path-resolvable build unit (host_common copied in, component override paths
valid, generic pytest template, clean works), and exercise ``--init``
scaffolds for all three backends outside the repository.
"""

import json
import os
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SRC_DIR = REPO_ROOT / "tools" / "gui_import" / "src"
LVGLPRO_PROJECT = REPO_ROOT / "examples" / "gui" / "lvglpro_launcher" / "lvglpro_project"
sys.path.insert(0, str(SRC_DIR))

from brookesia_gui_import import scaffold  # noqa: E402


def _write_squareline_export(root, width=240, height=320):
    """Create a minimal valid SquareLine 1.6.3/LVGL 9.5 export tree."""
    root = Path(root)
    screens = root / "screens"
    screens.mkdir(parents=True, exist_ok=True)
    (root / "ui.h").write_text(
        '#pragma once\n#include "lvgl.h"\n'
        "void ui_screen_splash_screen_init(void);\n"
        "void ui_init(void);\n"
        "extern lv_obj_t *ui_screen_splash;\n",
        encoding="utf-8")
    (root / "ui.c").write_text(
        "/*\n"
        " * SquareLine Studio version: SquareLine Studio 1.6.3\n"
        " * LVGL version: 9.5.0\n"
        " */\n"
        '#include "ui.h"\n'
        "#if LV_COLOR_DEPTH != 16\n"
        '#error "expected 16-bit color depth"\n'
        "#endif\n"
        "lv_obj_t *ui_screen_splash;\n"
        "void ui_init(void)\n{\n"
        "    lv_display_t *d = lv_display_get_default();\n"
        "    lv_disp_set_theme(d, lv_theme_simple_init(d));\n"
        "    ui_screen_splash_screen_init();\n"
        "    lv_screen_load(ui_screen_splash);\n"
        "}\n",
        encoding="utf-8")
    (screens / "ui_screen_splash.c").write_text(
        '#include "../ui.h"\n\n'
        "void ui_screen_splash_screen_init(void)\n{\n"
        "    ui_screen_splash = lv_obj_create(NULL);\n"
        f"    lv_obj_set_width(ui_screen_splash, {width});\n"
        f"    lv_obj_set_height(ui_screen_splash, {height});\n"
        "}\n",
        encoding="utf-8")
    return root


def _write_guider_export(root, width, height):
    """Create a minimal valid GUI Guider 2.1 LVGL 9 export tree."""
    root = Path(root)
    generated = root / "generated"
    (generated / "screens").mkdir(parents=True, exist_ok=True)
    custom = root / "custom"
    custom.mkdir(parents=True, exist_ok=True)
    (generated / "gui_guider.h").write_text(
        '#pragma once\n#include "lvgl.h"\n'
        "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
        "typedef struct { gg_home_t home; } gg_ui_t;\n"
        "extern gg_ui_t guider_ui;\n"
        "void setup_ui(gg_ui_t *ui);\n"
        "void setup_home(gg_ui_t *ui);\n",
        encoding="utf-8")
    (generated / "gg_utils.h").write_text(
        '#pragma once\n#include "gui_guider.h"\n'
        "void setup_ui(gg_ui_t *ui);\n",
        encoding="utf-8")
    (generated / "gg_utils.c").write_text(
        '#include "gg_utils.h"\n\n'
        "void setup_ui(gg_ui_t *ui)\n{\n"
        "    setup_home(ui);\n"
        "    lv_screen_load(ui->home.screen);\n"
        "}\n",
        encoding="utf-8")
    (generated / "screens" / "gg_Home.c").write_text(
        '#include "gui_guider.h"\n'
        "/*\n"
        " * Tool            : GUI Guider\n"
        " * Version         : 2.1.0\n"
        " */\n"
        "void setup_home(gg_ui_t *ui)\n{\n"
        "    ui->home.screen = lv_obj_create(NULL);\n"
        f"    lv_obj_set_width(ui->home.screen, {width});\n"
        f"    lv_obj_set_height(ui->home.screen, {height});\n"
        "}\n",
        encoding="utf-8")
    (custom / "custom.h").write_text(
        '#pragma once\n#include "gui_guider.h"\n'
        "void custom_init(gg_ui_t *ui);\n",
        encoding="utf-8")
    (custom / "custom.c").write_text(
        '#include "custom.h"\n\n'
        "void custom_init(gg_ui_t *ui)\n{\n"
        "    (void)ui;\n"
        "}\n",
        encoding="utf-8")
    return root


def _write_two_screen_squareline_export(root, width=1024, height=600):
    root = Path(root)
    screens = root / "screens"
    screens.mkdir(parents=True, exist_ok=True)
    (root / "ui.h").write_text(
        '#pragma once\n#include "lvgl.h"\n'
        "void ui_home_screen_init(void);\n"
        "void ui_settings_screen_init(void);\n"
        "void ui_init(void);\n"
        "extern lv_obj_t *ui_home;\n"
        "extern lv_obj_t *ui_settings;\n", encoding="utf-8")
    (root / "ui.c").write_text(
        "/*\n * SquareLine Studio version: SquareLine Studio 1.6.3\n"
        " * LVGL version: 9.5.0\n */\n"
        '#include "ui.h"\n'
        "#if LV_COLOR_DEPTH != 16\n#error wrong depth\n#endif\n"
        "lv_obj_t *ui_home;\nlv_obj_t *ui_settings;\n"
        "void ui_init(void)\n{\n"
        "    lv_display_t *d = lv_display_get_default();\n"
        "    lv_disp_set_theme(d, lv_theme_simple_init(d));\n"
        "    ui_home_screen_init();\n"
        "    lv_screen_load(ui_home);\n"
        "}\n", encoding="utf-8")
    for name in ("home", "settings"):
        (screens / f"ui_{name}.c").write_text(
            '#include "../ui.h"\n\n'
            f"void ui_{name}_screen_init(void)\n{{\n"
            f"    ui_{name} = lv_obj_create(NULL);\n"
            f"    lv_obj_set_width(ui_{name}, {width});\n"
            f"    lv_obj_set_height(ui_{name}, {height});\n"
            "}\n", encoding="utf-8")
    return root


def _write_two_screen_guider_export(root, width=1024, height=600):
    root = Path(root)
    generated = root / "generated"
    (generated / "screens").mkdir(parents=True, exist_ok=True)
    custom = root / "custom"
    custom.mkdir(parents=True, exist_ok=True)
    (generated / "gui_guider.h").write_text(
        '#pragma once\n#include "lvgl.h"\n'
        "typedef struct { lv_obj_t *screen; lv_obj_t *label_Home; } gg_home_t;\n"
        "typedef struct { lv_obj_t *screen; lv_obj_t *label_Settings; } "
        "gg_settings_t;\n"
        "typedef struct { gg_home_t home; gg_settings_t settings; } gg_ui_t;\n"
        "extern gg_ui_t guider_ui;\n"
        "void setup_ui(gg_ui_t *ui);\n"
        "void setup_home(gg_ui_t *ui);\n"
        "void setup_settings(gg_ui_t *ui);\n", encoding="utf-8")
    (generated / "gg_utils.h").write_text(
        '#pragma once\n#include "gui_guider.h"\n'
        "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
    (generated / "gg_utils.c").write_text(
        '#include "gg_utils.h"\n\n'
        "void setup_ui(gg_ui_t *ui)\n{\n"
        "    setup_home(ui);\n"
        "    lv_screen_load(ui->home.screen);\n"
        "}\n", encoding="utf-8")
    (generated / "screens" / "gg_home.c").write_text(
        '#include "gui_guider.h"\n'
        "/*\n * Tool            : GUI Guider\n * Version         : 2.1.0\n */\n"
        "void setup_home(gg_ui_t *ui)\n{\n"
        "    ui->home.screen = lv_obj_create(NULL);\n"
        f"    lv_obj_set_width(ui->home.screen, {width});\n"
        f"    lv_obj_set_height(ui->home.screen, {height});\n"
        "    ui->home.label_Home = lv_label_create(ui->home.screen);\n"
        "}\n", encoding="utf-8")
    (generated / "screens" / "gg_settings.c").write_text(
        '#include "gui_guider.h"\n'
        "/*\n * Tool            : GUI Guider\n * Version         : 2.1.0\n */\n"
        "void setup_settings(gg_ui_t *ui)\n{\n"
        "    ui->settings.screen = lv_obj_create(NULL);\n"
        f"    lv_obj_set_width(ui->settings.screen, {width});\n"
        f"    lv_obj_set_height(ui->settings.screen, {height});\n"
        "    ui->settings.label_Settings = lv_label_create(ui->settings.screen);\n"
        "}\n", encoding="utf-8")
    (custom / "custom.h").write_text(
        '#pragma once\n#include "gui_guider.h"\n'
        "void custom_init(gg_ui_t *ui);\n", encoding="utf-8")
    (custom / "custom.c").write_text(
        '#include "custom.h"\n\n'
        "void custom_init(gg_ui_t *ui)\n{\n    (void)ui;\n}\n",
        encoding="utf-8")
    return root


def _write_fake_asar(path, files):
    """Write a minimal Electron ASAR containing {rel_path: bytes}."""
    data = bytearray()
    root = {"files": {}}
    for rel, content in files.items():
        node = root
        parts = rel.split("/")
        for part in parts[:-1]:
            node = node.setdefault("files", {}).setdefault(
                part, {"files": {}})
        node.setdefault("files", {})[parts[-1]] = {
            "size": len(content), "offset": str(len(data))}
        data.extend(content)
    header_json = json.dumps(root, separators=(",", ":")).encode("utf-8")
    size = len(header_json)
    pad = (-size) % 4
    pickle_size = 8 + size + pad
    c = 4 + size + pad
    with open(path, "wb") as handle:
        handle.write(struct.pack("<4I", 4, pickle_size, c, size))
        handle.write(header_json)
        handle.write(b"\0" * pad)
        handle.write(data)


FAKE_GUIDER_NODE = r"""
import json
import os
import pathlib
import sys

project = pathlib.Path(os.environ["GG_PROJECT_DIR"])
selected = os.environ["GG_PROJECT_FILE"]
project_files = sorted(path.name for path in project.glob("*.guiguider"))
if project_files != [selected]:
    raise SystemExit(f"unexpected project files: {project_files} != {selected}")
runner = pathlib.Path(sys.argv[1])
if not runner.is_file():
    raise SystemExit(f"missing runner: {runner}")
data = json.loads((project / selected).read_text(encoding="utf-8"))
settings = data["projectSettings"]
screen = data["UI"]["screen_list"][0]
child = screen["children"][0]
width, height = settings["width"], settings["height"]
x = child["x"]
generated = project / "generated"
(generated / "screens").mkdir(parents=True, exist_ok=True)
(generated / "custom").mkdir(exist_ok=True)
(generated / "gui_guider.h").write_text(
    '#pragma once\n#include "lvgl.h"\n'
    "typedef struct { lv_obj_t *screen; lv_obj_t *label_Home; } gg_home_t;\n"
    "typedef struct { gg_home_t Home; } gg_ui_t;\n"
    "extern gg_ui_t guider_ui;\n"
    "void setup_ui(gg_ui_t *ui);\n"
    "void setup_Home(gg_ui_t *ui);\n", encoding="utf-8")
(generated / "gg_utils.h").write_text(
    '#pragma once\n#include "gui_guider.h"\n'
    "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
(generated / "gg_utils.c").write_text(
    '#include "gg_utils.h"\n\n'
    "void setup_ui(gg_ui_t *ui)\n{\n"
    "    setup_Home(ui);\n"
    "    lv_screen_load(ui->Home.screen);\n"
    "}\n", encoding="utf-8")
(generated / "screens" / "gg_Home.c").write_text(
    '#include "gui_guider.h"\n'
    f"/* GUIGUIDER_TEST selected={selected} width={width} height={height} "
    f"x={x} */\n"
    "void setup_Home(gg_ui_t *ui)\n{\n"
    "    ui->Home.screen = lv_obj_create(NULL);\n"
    f"    lv_obj_set_width(ui->Home.screen, {width});\n"
    f"    lv_obj_set_height(ui->Home.screen, {height});\n"
    "    ui->Home.label_Home = lv_label_create(ui->Home.screen);\n"
    "}\n", encoding="utf-8")
(project / "custom").mkdir(exist_ok=True)
(project / "custom" / "custom.h").write_text(
    '#pragma once\n#include "gui_guider.h"\n'
    "void custom_init(gg_ui_t *ui);\n", encoding="utf-8")
(project / "custom" / "custom.c").write_text(
    '#include "custom.h"\n\n'
    "void custom_init(gg_ui_t *ui)\n{\n    (void)ui;\n}\n",
    encoding="utf-8")
"""


def _guider_project_data(width, height, label_x):
    return {
        "version": "2.1.0",
        "projectSettings": {
            "lvglVersion": "9.5.0", "width": width, "height": height,
            "targetConfig": {"colorDepth": 16},
        },
        "UI": {"screen_list": [{
            "type": "screen", "id": "s", "name": "Home",
            "width": width, "height": height,
            "width_unit": "px", "height_unit": "px",
            "children": [{
                "type": "label", "id": "l", "name": "label_Home",
                "x": label_x, "y": 0, "x_unit": "px", "y_unit": "px",
                "width": 100, "height": 40,
                "width_unit": "px", "height_unit": "px",
                "children": [],
            }],
        }]},
    }


LVGL_STUB = (
    "#pragma once\n"
    "#include <stddef.h>\n#include <stdint.h>\n"
    "typedef struct lv_obj_t lv_obj_t;\n"
    "typedef struct lv_display_t lv_display_t;\n"
    "typedef struct { int dummy; } lv_style_value_t;\n"
    "typedef int lv_style_prop_t;\n"
    "typedef int lv_part_t;\n"
    "#define LV_PART_MAIN 0\n"
    "#define LV_STYLE_BG_COLOR 1\n"
    "#define LV_STYLE_RES_FOUND 0\n"
    "#define LV_OPA_COVER 1\n"
    "#define LV_LOG_WARN(...) ((void)0)\n"
    "lv_obj_t *lv_obj_create(lv_obj_t *parent);\n"
    "void lv_obj_set_width(lv_obj_t *, int32_t);\n"
    "void lv_obj_set_height(lv_obj_t *, int32_t);\n"
    "void lv_obj_set_size(lv_obj_t *, int32_t, int32_t);\n"
    "lv_display_t *lv_obj_get_display(lv_obj_t *);\n"
    "int32_t lv_display_get_horizontal_resolution(lv_display_t *);\n"
    "int32_t lv_display_get_vertical_resolution(lv_display_t *);\n"
    "lv_obj_t *lv_obj_get_parent(lv_obj_t *);\n"
    "void lv_obj_set_style_pad_left(lv_obj_t *, int32_t, lv_part_t);\n"
    "void lv_obj_set_style_pad_right(lv_obj_t *, int32_t, lv_part_t);\n"
    "void lv_obj_set_style_pad_top(lv_obj_t *, int32_t, lv_part_t);\n"
    "void lv_obj_set_style_pad_bottom(lv_obj_t *, int32_t, lv_part_t);\n"
    "void lv_obj_set_style_border_width(lv_obj_t *, int32_t, lv_part_t);\n"
    "const void *lv_obj_get_style_bg_image_src(lv_obj_t *, lv_part_t);\n"
    "lv_style_prop_t lv_obj_get_local_style_prop(lv_obj_t *, "
    "lv_style_prop_t, lv_style_value_t *, lv_part_t);\n"
    "void lv_obj_set_style_bg_color(lv_obj_t *, uint32_t, lv_part_t);\n"
    "void lv_obj_set_style_bg_opa(lv_obj_t *, int32_t, lv_part_t);\n"
    "uint32_t lv_color_hex(uint32_t);\n"
)


def _check_c_syntax(test, root, source_path, include_dirs,
                    preprocessed_must_contain=None):
    cc = shutil.which("cc") or shutil.which("gcc")
    if cc is None:
        return
    stub = Path(root) / "stub"
    stub.mkdir(exist_ok=True)
    (stub / "lvgl.h").write_text(LVGL_STUB, encoding="utf-8")
    cmd = [cc, "-fsyntax-only", "-I", str(stub)]
    for include_dir in include_dirs:
        cmd += ["-I", str(include_dir)]
    cmd.append(str(source_path))
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    test.assertEqual(proc.returncode, 0, proc.stderr)
    if preprocessed_must_contain is not None:
        pre_cmd = [cc, "-E", "-I", str(stub)]
        for include_dir in include_dirs:
            pre_cmd += ["-I", str(include_dir)]
        pre_cmd.append(str(source_path))
        pre = subprocess.run(pre_cmd, capture_output=True, text=True,
                             timeout=60)
        test.assertEqual(pre.returncode, 0, pre.stderr)
        test.assertIn(preprocessed_must_contain, pre.stdout)


FAKE_IDF_SCRIPT = r"""
import json
import os
import sys
from pathlib import Path

args = sys.argv[1:]
log = Path(os.environ["FAKE_IDF_LOG"])
with log.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps(args) + "\n")
if "build" in args:
    if "-B" in args:
        build_dir = Path(args[args.index("-B") + 1])
    else:
        build_dir = Path("build")
    build_dir.mkdir(parents=True, exist_ok=True)
    (build_dir / "sdkconfig").write_text("# fake build\n", encoding="utf-8")
"""


def _make_fake_idf(root):
    root = Path(root)
    idf = root / "fake_idf"
    (idf / "tools" / "cmake").mkdir(parents=True)
    (idf / "tools" / "cmake" / "version.cmake").write_text(
        "set(IDF_VERSION_MAJOR 6)\nset(IDF_VERSION_MINOR 2)\n",
        encoding="utf-8")
    bin_dir = root / "fake_bin"
    bin_dir.mkdir()
    script = root / "fake_idf.py"
    script.write_text(FAKE_IDF_SCRIPT, encoding="utf-8")
    idf_py = bin_dir / "idf.py"
    idf_py.write_text(
        "#!/bin/sh\nexec " + shlex.quote(sys.executable) + " "
        + shlex.quote(str(script)) + ' "$@"\n', encoding="utf-8")
    idf_py.chmod(0o755)
    (idf / "export.sh").write_text(
        "export PATH=" + shlex.quote(str(bin_dir)) + ":$PATH\n",
        encoding="utf-8")
    log = root / "idf_args.log"
    return idf, log


def _prepare_fake_guider(root):
    root = Path(root)
    project = root / "guider_project"
    project.mkdir(parents=True, exist_ok=True)
    (project / "a.guiguider").write_text(
        json.dumps(_guider_project_data(800, 480, 50)), encoding="utf-8")
    (project / "z.guiguider").write_text(
        json.dumps(_guider_project_data(1024, 600, 100)), encoding="utf-8")
    home = root / "GUIGuider"
    resources = home / "resources"
    resources.mkdir(parents=True)
    _write_fake_asar(resources / "app.asar", {
        "backend/uic/uic_generator.js": b"// stub generator\n",
        "package.json": json.dumps({"version": "2.1.0"}).encode("utf-8"),
    })
    stub_py = root / "fake_guider_node.py"
    stub_py.write_text(FAKE_GUIDER_NODE, encoding="utf-8")
    node = root / "fake-node"
    node.write_text(
        "#!/bin/sh\nexec " + shlex.quote(sys.executable) + " "
        + shlex.quote(str(stub_py)) + ' "$@"\n', encoding="utf-8")
    node.chmod(0o755)
    return project, home, node


def _clean_env(**extra):
    env = {k: v for k, v in os.environ.items()
           if k not in ("PYTHONPATH", "BROOKESIA_REPO_ROOT", "REPO_ROOT")}
    env["PYTHONPATH"] = str(SRC_DIR)
    env["BROOKESIA_REPO_ROOT"] = str(REPO_ROOT)
    env["BROOKESIA_GUI_IMPORT_NO_CACHE"] = "1"
    env.update(extra)
    return env


def _run_cli(args, **env_extra):
    return subprocess.run(
        [sys.executable, "-m", "brookesia_gui_import", *args],
        cwd=REPO_ROOT, env=_clean_env(**env_extra),
        capture_output=True, text=True, timeout=120)


def _assert_host_contract(test, example_dir, ui_dir_name, home_contains):
    example_dir = Path(example_dir)
    for rel in ("CMakeLists.txt", "partitions_16m.csv", ".gitignore",
                "main/main.cpp", "main/gui_home.h", "main/CMakeLists.txt",
                "main/idf_component.yml", "main/gui_bindings.c",
                "main/gui_bindings.h", "host_common/common.cmake",
                "host_common/common/component_manager.py",
                "host_common/common/python_launcher.py",
                "host_common/common/lvgl/display.cpp",
                "host_common/common/lvgl/display.hpp",
                "host_common/common/lvgl/general_services.cpp",
                "host_common/common/lvgl/general_services.hpp",
                "host_common/common/lvgl/log.hpp"):
        test.assertTrue((example_dir / rel).is_file(), f"missing generated file: {rel}")
    test.assertTrue((example_dir / ui_dir_name).is_dir())

    root_cmake = (example_dir / "CMakeLists.txt").read_text(encoding="utf-8")
    test.assertIn('"${CMAKE_CURRENT_LIST_DIR}/host_common/common.cmake"', root_cmake)
    test.assertNotIn("../common.cmake", root_cmake)
    main_cmake = (example_dir / "main" / "CMakeLists.txt").read_text(encoding="utf-8")
    test.assertIn("${CMAKE_CURRENT_LIST_DIR}/../host_common/common", main_cmake)
    test.assertTrue((example_dir / "host_common" / "common" / "lvgl" /
                     "display.cpp").is_file())
    manifest = (example_dir / "main" / "idf_component.yml").read_text(encoding="utf-8")
    overrides = [line.split("override_path:", 1)[1].strip()
                 for line in manifest.splitlines() if "override_path:" in line]
    test.assertTrue(overrides)
    for rel in overrides:
        resolved = (example_dir / "main" / rel).resolve()
        test.assertTrue(resolved.exists(), f"unresolved override_path: {rel} -> {resolved}")

    home_header = (example_dir / "main" / "gui_home.h").read_text(encoding="utf-8")
    test.assertIn("#define GUI_UI_INIT() gui_ui_init()", home_header)
    test.assertIn(home_contains, home_header)

    gitignore = (example_dir / ".gitignore").read_text(encoding="utf-8")
    test.assertIn("host_common/", gitignore)
    test.assertIn("main/", gitignore)

    pytest_files = list(example_dir.glob("pytest_*_launcher.py"))
    test.assertEqual(len(pytest_files), 1)
    pytest_text = pytest_files[0].read_text(encoding="utf-8")
    test.assertIn("def test_gui_launcher_esp32p4", pytest_text)
    test.assertNotIn("test_squareline_launcher_esp32p4", pytest_text)


class TestRealExportHostIntegration(unittest.TestCase):
    def test_squareline_export_generates_host(self):
        self.assertTrue((REPO_ROOT / "examples" / "gui" / "squareline_launcher" /
                         "squareline_project" / "squareline_launcher.spj").is_file())
        with tempfile.TemporaryDirectory() as tmp:
            export = _write_squareline_export(Path(tmp) / "export")
            preflight = _run_cli([
                "--tool", "squareline", "--check", str(export),
            ])
            self.assertEqual(preflight.returncode, 0,
                             preflight.stderr + preflight.stdout)
            self.assertIn("preflight: OK", preflight.stdout)
            example = Path(tmp) / "example"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(example),
                "--apply-kconfig", str(export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            _assert_host_contract(self, example, "squareline_ui", "SquareLine UI started")
            home_header = (example / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("ui_init();", home_header)
            screen_src = (example / "squareline_ui" / "screens" /
                          "ui_screen_splash.c").read_text(encoding="utf-8")
            self.assertIn("gui_import_fit_screen(ui_screen_splash, 240, 320);",
                          screen_src)
            self.assertTrue(
                (example / "squareline_ui" / "gui_import_fit.h").is_file())
            self.assertTrue((example / ".brookesia-gui-import").is_file())
            self.assertIn(".brookesia-gui-import",
                          (example / ".gitignore").read_text(encoding="utf-8"))

            clean = _run_cli([
                "--tool", "squareline", "--example-dir", str(example), "--clean",
            ])
            self.assertEqual(clean.returncode, 0, clean.stderr + clean.stdout)
            self.assertFalse((example / "squareline_ui").exists())
            self.assertFalse((example / "host_common").exists())
            self.assertFalse((example / "main").exists())
            self.assertTrue((export / "ui.c").is_file())

    def test_preflight_check_rejects_missing_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.spj"
            result = _run_cli([
                "--tool", "squareline", "--example-dir",
                str(Path(tmp) / "workspace"), "--check", str(missing),
            ])
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("preflight: OK", result.stdout)
            self.assertIn("not found", result.stderr + result.stdout)

    def test_clean_and_import_guard_unknown_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            export = _write_squareline_export(Path(tmp) / "export")
            unrelated = Path(tmp) / "unrelated"
            (unrelated / "main").mkdir(parents=True)
            user_file = unrelated / "main" / "user.c"
            user_file.write_text("int keep_me = 1;\n", encoding="utf-8")
            clean = _run_cli([
                "--tool", "squareline", "--example-dir", str(unrelated),
                "--clean",
            ])
            self.assertNotEqual(clean.returncode, 0)
            self.assertTrue(user_file.is_file())
            self.assertIn("refusing to clean", clean.stderr + clean.stdout)
            imported = _run_cli([
                "--tool", "squareline", "--example-dir", str(unrelated),
                str(export),
            ])
            self.assertNotEqual(imported.returncode, 0)
            self.assertTrue(user_file.is_file())
            self.assertIn("refusing to write", imported.stderr + imported.stdout)

    def test_init_cli_accepts_board_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = _write_squareline_export(root / "export")
            profile = root / "panel.json"
            profile.write_text(json.dumps({
                "name": "panel", "target": "esp32p4",
                "display": {"width": 800, "height": 480},
            }), encoding="utf-8")
            dest = root / "scaffold"
            result = _run_cli([
                "--init", str(dest), "--project", str(export),
                "--board-profile", str(profile), "--idf-target", "esp32p4",
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertTrue((dest / "board_profile.json").is_file())
            config = json.loads(
                (dest / "gui_import.json").read_text(encoding="utf-8"))
            self.assertEqual(config["board"], "board_profile.json")
            self.assertEqual(config["idf_target"], "esp32p4")

    def test_guider_export_generates_host(self):
        with tempfile.TemporaryDirectory() as tmp:
            export = _write_guider_export(Path(tmp) / "export", 1024, 600)
            missing = _run_cli([
                "--tool", "guider", "--check", str(export),
            ])
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("--example-dir", missing.stderr + missing.stdout)
            example = Path(tmp) / "example"
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(example),
                "--apply-kconfig", str(export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            _assert_host_contract(self, example, "guider_ui", "GUI Guider UI started")
            home_header = (example / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn("custom_init(&guider_ui);", home_header)
            self.assertIn("exported canvas 1024x600 matches target display 1024x600",
                          result.stdout)
            self.assertFalse((example / "guider_ui" / "generated" /
                              "gui_import_fit.h").exists())

    def test_guider_exports_match_board_resolutions(self):
        with tempfile.TemporaryDirectory() as tmp:
            cases = [
                (_write_guider_export(Path(tmp) / "s31", 800, 480),
                 "esp32_s31_korvo1", "800x480"),
                (_write_guider_export(Path(tmp) / "p4", 1024, 600),
                 "esp32_p4x_function_ev", "1024x600"),
            ]
            for export, board, canvas in cases:
                with self.subTest(board=board):
                    result = _run_cli([
                        "--tool", "guider", "--example-dir",
                        str(Path(tmp) / "workspace"),
                        "--board", board, "--check", str(export),
                    ])
                    self.assertEqual(result.returncode, 0,
                                     result.stderr + result.stdout)
                    self.assertIn(
                        f"exported canvas {canvas} matches target display {canvas}",
                        result.stdout)

    def test_lvglpro_example_generates_host_and_cleans(self):
        with tempfile.TemporaryDirectory() as tmp:
            example = Path(tmp) / "example"
            source = LVGLPRO_PROJECT
            result = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(example),
                "--apply-kconfig", "--project", str(source),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            _assert_host_contract(self, example, "lvglpro_ui", "LVGL Pro UI started")
            clean = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(example), "--clean",
            ])
            self.assertEqual(clean.returncode, 0, clean.stderr + clean.stdout)
            self.assertFalse((example / "lvglpro_ui").exists())
            self.assertFalse((example / "host_common").exists())
            self.assertTrue((source / "project.xml").is_file())

    def test_pytest_template_uses_selected_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            example = Path(tmp) / "example"
            source = LVGLPRO_PROJECT
            result = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(example),
                "--board", "esp32_s31_korvo1", "--project", str(source),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            pytest_text = (example / "pytest_lvglpro_launcher.py").read_text(
                encoding="utf-8")
            self.assertIn("@pytest.mark.target('esp32s31')", pytest_text)
            self.assertIn("@pytest.mark.env('esp32_s31_korvo1_board')", pytest_text)
            self.assertIn("('esp32s31', 'esp32_s31_korvo1')", pytest_text)
            self.assertIn("def test_gui_launcher_esp32s31", pytest_text)
            self.assertNotIn("__TARGET__", pytest_text)
            self.assertNotIn("__PYTEST_ENV__", pytest_text)

            # Re-running in the same workspace for another board must refresh
            # the generated pytest metadata as well.
            rerun = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(example),
                "--board", "esp32_p4x_function_ev", "--project", str(source),
            ])
            self.assertEqual(rerun.returncode, 0, rerun.stderr + rerun.stdout)
            pytest_text = (example / "pytest_lvglpro_launcher.py").read_text(
                encoding="utf-8")
            self.assertIn("@pytest.mark.target('esp32p4')", pytest_text)
            self.assertIn("@pytest.mark.env('esp32p4x_function_ev_board')",
                          pytest_text)
            self.assertIn("('esp32p4', 'esp32_p4x_function_ev')", pytest_text)
            self.assertNotIn("esp32_s31_korvo1", pytest_text)

    def test_rerun_without_input_or_with_dest_preserves_ui(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # GUI Guider: initial import then no-input and explicit-dest reruns.
            gexport = _write_guider_export(root / "guider_src", 1024, 600)
            gws = root / "guider_ws"
            first = _run_cli([
                "--tool", "guider", "--example-dir", str(gws),
                "--apply-kconfig", str(gexport),
            ])
            self.assertEqual(first.returncode, 0, first.stderr + first.stdout)
            gui_dir = gws / "guider_ui"
            g_before = sorted(
                p.relative_to(gui_dir).as_posix()
                for p in gui_dir.rglob("*") if p.suffix in (".c", ".h"))
            self.assertGreater(len(g_before), 0)
            for extra in ([], [str(gui_dir)]):
                with self.subTest(backend="guider", extra=extra):
                    result = _run_cli([
                        "--tool", "guider", "--example-dir", str(gws), *extra,
                    ])
                    self.assertEqual(result.returncode, 0,
                                     result.stderr + result.stdout)
                    _assert_host_contract(self, gws, "guider_ui",
                                          "GUI Guider UI started")
                    g_after = sorted(
                        p.relative_to(gui_dir).as_posix()
                        for p in gui_dir.rglob("*")
                        if p.suffix in (".c", ".h"))
                    self.assertEqual(g_after, g_before)
                    self.assertIn("setup_ui(&guider_ui);",
                                  (gws / "main" / "gui_home.h").read_text())
                    self.assertIn("void setup_ui(gg_ui_t *ui);",
                                  (gui_dir / "generated" / "gui_guider.h").read_text())

            # Explicit generated/ subdir inside guider_ui must stage the
            # enclosing export tree before replacing guider_ui.
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(gws),
                str(gui_dir / "generated"),
            ])
            self.assertEqual(result.returncode, 0,
                             result.stderr + result.stdout)
            _assert_host_contract(self, gws, "guider_ui",
                                  "GUI Guider UI started")
            g_after_generated = sorted(
                p.relative_to(gui_dir).as_posix()
                for p in gui_dir.rglob("*") if p.suffix in (".c", ".h"))
            self.assertEqual(g_after_generated, g_before)

            # LVGL Pro: source project first import, then both rerun modes.
            lws = root / "lvglpro_ws"
            lfirst = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(lws),
                "--apply-kconfig", "--project", str(LVGLPRO_PROJECT),
            ])
            self.assertEqual(lfirst.returncode, 0, lfirst.stderr + lfirst.stdout)
            lui_dir = lws / "lvglpro_ui"
            l_before = sorted(
                p.relative_to(lui_dir).as_posix()
                for p in lui_dir.rglob("*") if p.suffix in (".c", ".h"))
            self.assertGreater(len(l_before), 0)
            l_home_before = (lws / "main" / "gui_home.h").read_text()
            for extra in ([], [str(lui_dir)]):
                with self.subTest(backend="lvglpro", extra=extra):
                    result = _run_cli([
                        "--tool", "lvglpro", "--example-dir", str(lws), *extra,
                    ])
                    self.assertEqual(result.returncode, 0,
                                     result.stderr + result.stdout)
                    _assert_host_contract(self, lws, "lvglpro_ui",
                                          "LVGL Pro UI started")
                    l_after = sorted(
                        p.relative_to(lui_dir).as_posix()
                        for p in lui_dir.rglob("*")
                        if p.suffix in (".c", ".h"))
                    self.assertEqual(l_after, l_before)
                    home = (lws / "main" / "gui_home.h").read_text()
                    for text in (l_home_before, home):
                        self.assertIn("static inline void gui_ui_init(void)",
                                      text)
                        self.assertIn('lvglpro_launcher_init("");', text)
                        self.assertIn("lv_screen_load(", text)

    def test_clean_and_import_reject_generic_launcher_or_config_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = _write_squareline_export(root / "export")
            for marker in ("launcher.sh", "gui_import.json"):
                with self.subTest(marker=marker):
                    project = root / f"existing_{marker.replace('.', '_')}"
                    (project / "main").mkdir(parents=True)
                    (project / marker).write_text("#!/bin/sh\n",
                                                  encoding="utf-8")
                    user_file = project / "main" / "user.c"
                    user_file.write_text("int keep_me = 1;\n", encoding="utf-8")
                    clean = _run_cli([
                        "--tool", "squareline", "--example-dir", str(project),
                        "--clean",
                    ])
                    self.assertNotEqual(clean.returncode, 0)
                    self.assertIn("refusing to clean",
                                  clean.stderr + clean.stdout)
                    self.assertTrue(user_file.is_file())
                    imported = _run_cli([
                        "--tool", "squareline", "--example-dir", str(project),
                        str(export),
                    ])
                    self.assertNotEqual(imported.returncode, 0)
                    self.assertIn("refusing to write",
                                  imported.stderr + imported.stdout)
                    self.assertTrue(user_file.is_file())

    def test_clean_rejects_script_mentioning_module_outside_example(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "manual_project"
            (project / "main").mkdir(parents=True)
            user_file = project / "main" / "user.c"
            user_file.write_text("int keep_me = 1;\n", encoding="utf-8")
            (project / "squareline.sh").write_text(
                "#!/bin/sh\n# Maintenance note: see brookesia_gui_import docs\n",
                encoding="utf-8")
            clean = _run_cli([
                "--tool", "squareline", "--example-dir", str(project),
                "--clean",
            ])
            self.assertNotEqual(clean.returncode, 0)
            self.assertIn("refusing to clean", clean.stderr + clean.stdout)
            self.assertTrue(user_file.is_file())

    def test_squareline_export_canvas_preflight_policy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            matched = _write_squareline_export(root / "matched", 240, 320)
            profile = root / "panel.json"
            profile.write_text(json.dumps({
                "name": "panel_240x320", "target": "esp32p4",
                "display": {"width": 240, "height": 320},
            }), encoding="utf-8")
            result = _run_cli([
                "--tool", "squareline", "--board-profile", str(profile),
                "--check", str(matched),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertIn("matches target display 240x320", result.stdout)

            for policy in ("error", "fill"):
                with self.subTest(policy=policy):
                    bad = _run_cli([
                        "--tool", "squareline", "--resolution-policy", policy,
                        "--check", str(matched),
                    ])
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertNotIn("preflight: OK", bad.stdout)

            unknown = _write_squareline_export(root / "unknown", 240, 320)
            screen_file = unknown / "screens" / "ui_screen_splash.c"
            screen_file.write_text(
                '#include "../ui.h"\n\n'
                "void ui_screen_splash_screen_init(void)\n{\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "}\n", encoding="utf-8")
            auto = _run_cli(["--tool", "squareline", "--check", str(unknown)])
            self.assertEqual(auto.returncode, 0, auto.stderr + auto.stdout)
            self.assertIn("not detected", auto.stdout)
            for policy in ("error", "fill"):
                with self.subTest(unknown_policy=policy):
                    bad = _run_cli([
                        "--tool", "squareline", "--resolution-policy", policy,
                        "--check", str(unknown),
                    ])
                    self.assertNotEqual(bad.returncode, 0)
                    self.assertIn("cannot be detected",
                                  bad.stderr + bad.stdout)

            center_ws = root / "center_ws"
            center = _run_cli([
                "--tool", "squareline", "--example-dir", str(center_ws),
                "--resolution-policy", "center", str(matched),
            ])
            self.assertEqual(center.returncode, 0,
                             center.stderr + center.stdout)
            ui_dir = center_ws / "squareline_ui"
            screen_src = (ui_dir / "screens" / "ui_screen_splash.c").read_text()
            self.assertIn('#include "gui_import_fit.h"', screen_src)
            self.assertIn(
                "gui_import_fit_screen(ui_screen_splash, 240, 320);", screen_src)
            self.assertTrue((ui_dir / "gui_import_fit.h").is_file())

    def test_home_screen_override_loads_selected_screen(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sl_export = _write_two_screen_squareline_export(
                root / "squareline_src")
            sl_ws = root / "sl_default"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(sl_ws),
                str(sl_export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            header = (sl_ws / "main" / "gui_home.h").read_text()
            self.assertIn("ui_init();", header)
            self.assertNotIn("ui_settings_screen_init();", header)
            self.assertNotIn("lv_screen_load(ui_settings);", header)
            sl_override_ws = root / "sl_override"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(sl_override_ws),
                "--home-screen", "settings", str(sl_export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            header = (sl_override_ws / "main" / "gui_home.h").read_text()
            self.assertIn("if (ui_settings == NULL) {", header)
            self.assertIn("ui_settings_screen_init();", header)
            self.assertIn("lv_screen_load(ui_settings);", header)
            self.assertLess(header.index("ui_init();"),
                            header.index("if (ui_settings == NULL) {"))
            self.assertLess(header.index("ui_settings_screen_init();"),
                            header.index("lv_screen_load(ui_settings);"))

            gg_export = _write_two_screen_guider_export(root / "guider_src")
            gg_ws = root / "gg_default"
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(gg_ws),
                str(gg_export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            header = (gg_ws / "main" / "gui_home.h").read_text()
            self.assertIn("setup_ui(&guider_ui);", header)
            self.assertNotIn("setup_settings(&guider_ui);", header)
            self.assertNotIn("lv_screen_load(guider_ui.settings.screen);", header)
            gg_override_ws = root / "gg_override"
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(gg_override_ws),
                "--home-screen", "settings", str(gg_export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            header = (gg_override_ws / "main" / "gui_home.h").read_text()
            self.assertIn("if (guider_ui.settings.screen == NULL) {", header)
            self.assertIn("setup_settings(&guider_ui);", header)
            self.assertIn("lv_screen_load(guider_ui.settings.screen);", header)
            self.assertLess(header.index("custom_init(&guider_ui);"),
                            header.index("setup_settings(&guider_ui);"))
            bad_ws = root / "gg_bad_home"
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(bad_ws),
                "--home-screen", "missing", str(gg_export),
            ])
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("not in export screens",
                          result.stderr + result.stdout)

    def test_explicit_guiguider_file_selection_with_and_without_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project, home, node = _prepare_fake_guider(root)
            env_base = {
                "GUIGUIDER_HOME": str(home),
                "NODE": str(node),
            }
            ambiguous = _run_cli([
                "--tool", "guider", "--example-dir", str(root / "ambig"),
                "--project", str(project),
            ], **env_base)
            self.assertNotEqual(ambiguous.returncode, 0)
            self.assertIn("multiple .guiguider",
                          ambiguous.stderr + ambiguous.stdout)
            for name, ok in (("z.guiguider", True), ("a.guiguider", False)):
                preflight = _run_cli([
                    "--tool", "guider", "--resolution-policy", "error",
                    "--example-dir", str(root / "check_ws"), "--check",
                    "--project", str(project / name),
                ], **env_base)
                if ok:
                    self.assertEqual(preflight.returncode, 0,
                                     preflight.stderr + preflight.stdout)
                else:
                    self.assertNotEqual(preflight.returncode, 0,
                                        preflight.stderr + preflight.stdout)
            for cache_mode in ("disabled", "enabled"):
                cache_dir = root / "cache"
                env = dict(env_base)
                if cache_mode == "disabled":
                    env["BROOKESIA_GUI_IMPORT_NO_CACHE"] = "1"
                else:
                    env["BROOKESIA_GUI_IMPORT_NO_CACHE"] = "0"
                    env["BROOKESIA_GUI_IMPORT_CACHE_DIR"] = str(cache_dir)
                for selected, expected_x in (("z.guiguider", 100),
                                             ("a.guiguider", 64)):
                    with self.subTest(cache=cache_mode, selected=selected):
                        example = root / f"ws_{cache_mode}_{selected[0]}"
                        result = _run_cli([
                            "--tool", "guider", "--example-dir", str(example),
                            "--project", str(project / selected),
                        ], **env)
                        self.assertEqual(result.returncode, 0,
                                         result.stderr + result.stdout)
                        screen = (example / "guider_ui" / "generated" /
                                  "screens" / "gg_Home.c").read_text()
                        self.assertIn(f"selected={selected}", screen)
                        self.assertIn("width=1024 height=600", screen)
                        self.assertIn(f"x={expected_x} ", screen)

    def test_squareline_font_assets_use_redistributable_font(self):
        fonts = (REPO_ROOT / "examples" / "gui" / "squareline_launcher" /
                 "squareline_project" / "assets" / "fonts")
        self.assertFalse((fonts / "FuturaStdCondensedLightObl.otf").exists())
        self.assertTrue((fonts / "DejaVuSansCondensed-Oblique.ttf").is_file())
        self.assertTrue((fonts / "DejaVuSans-LICENSE.txt").is_file())
        cfg = json.loads((fonts / "ui_font_Number.fcfg").read_text(
            encoding="utf-8"))
        self.assertEqual(cfg["ttf_path"],
                         "/assets/fonts/DejaVuSansCondensed-Oblique.ttf")
        self.assertNotIn("Futura", (fonts / "ui_font_Number.c").read_text(
            encoding="utf-8", errors="replace")[:2000])

    def test_nested_overlap_rerun_imports_selected_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # GUI Guider: nested alternate export inside guider_ui.
            gbase = _write_guider_export(root / "gbase", 1024, 600)
            (gbase / "generated" / "base_unique.c").write_text(
                "int base_unique_symbol;\n", encoding="utf-8")
            (gbase / "custom" / "base_custom.c").write_text(
                "int base_custom_symbol;\n", encoding="utf-8")
            gws = root / "gws"
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(gws), str(gbase),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            gui_dir = gws / "guider_ui"
            alt = gui_dir / "alternate_export"
            (alt / "generated" / "screens").mkdir(parents=True)
            (alt / "custom").mkdir()
            (alt / "generated" / "gui_guider.h").write_text(
                "typedef struct { lv_obj_t *screen; } gg_home_t;\n"
                "typedef struct { gg_home_t home; } gg_ui_t;\n"
                "extern gg_ui_t guider_ui;\n"
                "void setup_ui(gg_ui_t *ui);\nvoid setup_home(gg_ui_t *ui);\n",
                encoding="utf-8")
            (alt / "generated" / "gg_utils.h").write_text(
                "void setup_ui(gg_ui_t *ui);\n", encoding="utf-8")
            (alt / "generated" / "gg_utils.c").write_text(
                '#include "gg_utils.h"\n'
                "void setup_ui(gg_ui_t *ui) { setup_home(ui); "
                "lv_screen_load(ui->home.screen); }\n", encoding="utf-8")
            (alt / "generated" / "screens" / "gg_Home.c").write_text(
                '#include "gui_guider.h"\n'
                "/* GUI Guider 2.1.0 */\n"
                "void setup_home(gg_ui_t *ui) {\n"
                "  ui->home.screen = lv_obj_create(NULL);\n"
                "  lv_obj_set_width(ui->home.screen, 1024);\n"
                "  lv_obj_set_height(ui->home.screen, 600);\n}\n",
                encoding="utf-8")
            (alt / "custom" / "custom.c").write_text(
                "void custom_init(gg_ui_t *ui) { (void)ui; }\n",
                encoding="utf-8")
            (alt / "generated" / "alt_unique.c").write_text(
                "int alt_unique_symbol;\n", encoding="utf-8")
            (alt / "custom" / "alt_custom.c").write_text(
                "int alt_custom_symbol;\n", encoding="utf-8")
            result = _run_cli([
                "--tool", "guider", "--example-dir", str(gws),
                str(alt / "generated"),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertTrue((gui_dir / "generated" / "alt_unique.c").is_file())
            self.assertFalse((gui_dir / "generated" / "base_unique.c").exists())
            self.assertTrue((gui_dir / "custom" / "alt_custom.c").is_file())
            self.assertFalse((gui_dir / "custom" / "base_custom.c").exists())

            # LVGL Pro: nested export inside lvglpro_ui.
            lpbase = root / "lpbase"
            lpbase.mkdir()
            (lpbase / "ui.c").write_text(
                '#include "lvgl.h"\n'
                "lv_obj_t *base_screen_create(void) {\n"
                "    return lv_obj_create(NULL);\n}\n", encoding="utf-8")
            lws = root / "lws"
            result = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(lws), str(lpbase),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            lp_ui = lws / "lvglpro_ui"
            nested = lp_ui / "nested"
            nested.mkdir()
            (nested / "nested_ui.c").write_text(
                '#include "lvgl.h"\n'
                "lv_obj_t *nested_screen_create(void) {\n"
                "    return lv_obj_create(NULL);\n}\n"
                "void nested_launcher_init(const char *asset_path) {\n"
                "    (void)asset_path;\n}\n", encoding="utf-8")
            (nested / "nested_marker.c").write_text(
                "int nested_marker_symbol;\n", encoding="utf-8")
            result = _run_cli([
                "--tool", "lvglpro", "--example-dir", str(lws), str(nested),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            home = (lws / "main" / "gui_home.h").read_text(encoding="utf-8")
            self.assertIn('nested_launcher_init("");', home)
            self.assertIn("nested_screen_create", home)
            self.assertNotIn("base_screen_create", home)
            self.assertTrue((lp_ui / "nested_marker.c").is_file())
            self.assertFalse((lp_ui / "ui.c").exists())

    def test_squareline_same_line_function_close_fit_compiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = _write_squareline_export(root / "export", 240, 320)
            (export / "screens" / "ui_screen_splash.c").write_text(
                '#include "../ui.h"\n\n'
                "void ui_screen_splash_screen_init(void) {\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "    lv_obj_set_size(ui_screen_splash, 240, 320); }\n",
                encoding="utf-8")
            ws = root / "ws"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(ws),
                "--resolution-policy", "center", str(export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            screen_path = (ws / "squareline_ui" / "screens" /
                           "ui_screen_splash.c")
            text = screen_path.read_text(encoding="utf-8")
            call = "gui_import_fit_screen(ui_screen_splash, 240, 320);"
            self.assertIn(call, text)
            func = text.split("void ui_screen_splash_screen_init(void)", 1)[1]
            self.assertLess(func.index("lv_obj_set_size"), func.index(call))
            self.assertLess(func.index(call), func.index("}"))
            _check_c_syntax(self, root, screen_path, [ws / "squareline_ui"])

    def test_squareline_conditional_canvas_sizing_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = _write_squareline_export(root / "export", 240, 320)
            (export / "screens" / "ui_screen_splash.c").write_text(
                '#include "../ui.h"\n\n'
                "void ui_screen_splash_screen_init(void)\n{\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "    if (use_big_layout) "
                "lv_obj_set_size(ui_screen_splash, 240, 320); "
                "else lv_obj_set_size(ui_screen_splash, 200, 300);\n}\n",
                encoding="utf-8")
            ws = root / "ws"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(ws),
                "--resolution-policy", "center", str(export),
            ])
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("cannot safely inject", result.stderr + result.stdout)
            generated = (ws / "squareline_ui" / "screens" /
                         "ui_screen_splash.c")
            if generated.is_file():
                self.assertNotIn("gui_import_fit_screen",
                                 generated.read_text(encoding="utf-8"))

    def test_build_avoids_preserved_board_build_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_guider_export(root / "export", 1024, 600)
            idf, log = _make_fake_idf(root)
            env = {"IDF_PATH": str(idf), "FAKE_IDF_LOG": str(log)}

            target = root / "manual_ws"
            target.mkdir()
            config = target / "gui_import.json"
            config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            preserved_build = target / "build-esp32_p4x_function_ev"
            preserved_build.mkdir()
            old_cache = preserved_build / "CMakeCache.txt"
            old_cache.write_text("CMAKE_HOME_DIRECTORY=/old/path\n",
                                 encoding="utf-8")
            old_sdkconfig = preserved_build / "sdkconfig"
            old_sdkconfig.write_text("OLD=1\n", encoding="utf-8")
            result = _run_cli([
                "--config", str(config), "--build",
            ], **env)
            self.assertEqual(result.returncode, 0,
                             result.stderr + result.stdout)
            calls = [json.loads(line) for line in
                     log.read_text(encoding="utf-8").splitlines()]
            build_calls = [call for call in calls if "build" in call]
            self.assertEqual(len(build_calls), 1)
            first = build_calls[0]
            build_dir = first[first.index("-B") + 1]
            self.assertNotEqual(build_dir, "build-esp32_p4x_function_ev")
            self.assertIn("IDF_TARGET=esp32p4", first)
            self.assertTrue(any(arg.startswith("SDKCONFIG_DEFAULTS=")
                                for arg in first))
            self.assertEqual(old_cache.read_text(),
                             "CMAKE_HOME_DIRECTORY=/old/path\n")
            self.assertEqual(old_sdkconfig.read_text(), "OLD=1\n")

            log.unlink()
            again = _run_cli([
                "--config", str(config), "--build",
            ], **env)
            self.assertEqual(again.returncode, 0,
                             again.stderr + again.stdout)
            second_calls = [json.loads(line) for line in
                            log.read_text(encoding="utf-8").splitlines()]
            second_builds = [call for call in second_calls
                             if "build" in call]
            self.assertEqual(second_builds, [["-B", build_dir, "build"]])

            clean = _run_cli([
                "--tool", "guider", "--example-dir", str(target), "--clean",
            ], **env)
            self.assertEqual(clean.returncode, 0, clean.stderr + clean.stdout)
            self.assertEqual(old_cache.read_text(),
                             "CMAKE_HOME_DIRECTORY=/old/path\n")
            self.assertEqual(old_sdkconfig.read_text(), "OLD=1\n")
            self.assertFalse((target / build_dir).exists())

            # A clean generated workspace still uses the standard build dir.
            clean_ws = root / "clean_ws"
            clean_ws.mkdir()
            clean_config = clean_ws / "gui_import.json"
            clean_config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            log.unlink()
            first_clean = _run_cli([
                "--config", str(clean_config), "--build",
            ], **env)
            self.assertEqual(first_clean.returncode, 0,
                             first_clean.stderr + first_clean.stdout)
            clean_calls = [json.loads(line) for line in
                           log.read_text(encoding="utf-8").splitlines()]
            clean_build = [call for call in clean_calls if "build" in call][0]
            self.assertEqual(clean_build[clean_build.index("-B") + 1],
                             "build-esp32_p4x_function_ev")
            log.unlink()
            second_clean = _run_cli([
                "--config", str(clean_config), "--build",
            ], **env)
            self.assertEqual(second_clean.returncode, 0,
                             second_clean.stderr + second_clean.stdout)
            clean_calls2 = [json.loads(line) for line in
                            log.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(
                [call for call in clean_calls2 if "build" in call],
                [["-B", "build-esp32_p4x_function_ev", "build"]])

    def test_squareline_unbraced_if_child_fit_compiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            export = _write_squareline_export(root / "export", 240, 320)
            (export / "screens" / "ui_screen_splash.c").write_text(
                '#include "../ui.h"\n\n'
                "int use_big_layout;\n"
                "lv_obj_t *ui_child;\n\n"
                "void ui_screen_splash_screen_init(void)\n{\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "    lv_obj_set_size(ui_screen_splash, 240, 320);\n"
                "    if (use_big_layout)\n"
                "        ui_child = lv_obj_create(ui_screen_splash);\n"
                "    else\n"
                "        ui_child = lv_obj_create(NULL);\n}\n",
                encoding="utf-8")
            ws = root / "ws"
            result = _run_cli([
                "--tool", "squareline", "--example-dir", str(ws),
                "--resolution-policy", "center", str(export),
            ])
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            screen_path = (ws / "squareline_ui" / "screens" /
                           "ui_screen_splash.c")
            text = screen_path.read_text(encoding="utf-8")
            call = "gui_import_fit_screen(ui_screen_splash, 240, 320);"
            self.assertIn(call, text)
            self.assertLess(text.index("lv_obj_set_size"), text.index(call))
            self.assertLess(text.index(call), text.index("if (use_big_layout)"))
            _check_c_syntax(self, root, screen_path, [ws / "squareline_ui"])

    def test_squareline_label_and_comment_block_fit_compiles(self):
        cases = {
            "label": (
                "    setup_widgets: if (use_big_layout) "
                "ui_child = lv_obj_create(ui_screen_splash);\n"
                "    else\n"
                "        ui_child = lv_obj_create(NULL);\n"),
            "block_comment": (
                "    /* widget setup\n"
                "     */ if (use_big_layout)\n"
                "        ui_child = lv_obj_create(ui_screen_splash);\n"
                "    else\n"
                "        ui_child = lv_obj_create(NULL);\n"),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, suffix in cases.items():
                with self.subTest(case=name):
                    export = _write_squareline_export(
                        root / f"export_{name}", 240, 320)
                    (export / "screens" / "ui_screen_splash.c").write_text(
                        '#include "../ui.h"\n\n'
                        "int use_big_layout;\n"
                        "lv_obj_t *ui_child;\n\n"
                        "void ui_screen_splash_screen_init(void)\n{\n"
                        "    ui_screen_splash = lv_obj_create(NULL);\n"
                        "    lv_obj_set_size(ui_screen_splash, 240, 320);\n"
                        + suffix + "}\n", encoding="utf-8")
                    ws = root / f"ws_{name}"
                    result = _run_cli([
                        "--tool", "squareline", "--example-dir", str(ws),
                        "--resolution-policy", "center", str(export),
                    ])
                    self.assertEqual(result.returncode, 0,
                                     result.stderr + result.stdout)
                    screen_path = (ws / "squareline_ui" / "screens" /
                                   "ui_screen_splash.c")
                    text = screen_path.read_text(encoding="utf-8")
                    call = "gui_import_fit_screen(ui_screen_splash, 240, 320);"
                    self.assertIn(call, text)
                    self.assertLess(text.index("lv_obj_set_size"),
                                    text.index(call))
                    if name == "label":
                        self.assertLess(text.index(call),
                                        text.index("setup_widgets:"))
                    else:
                        self.assertLess(text.index(call),
                                        text.index("/* widget setup"))
                    _check_c_syntax(
                        self, root, screen_path, [ws / "squareline_ui"],
                        preprocessed_must_contain=call)

    def test_squareline_comments_and_other_functions_ignored_for_canvas(self):
        variants = {
            "comment": (
                '#include "../ui.h"\n\n'
                "void ui_screen_splash_screen_init(void)\n{\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "    lv_obj_set_size(ui_screen_splash, 240, 320);\n"
                "    // lv_obj_set_size(ui_screen_splash, 200, 300);\n"
                "}\n"),
            "other_function": (
                '#include "../ui.h"\n\n'
                "void ui_screen_splash_screen_init(void)\n{\n"
                "    ui_screen_splash = lv_obj_create(NULL);\n"
                "    lv_obj_set_size(ui_screen_splash, 240, 320);\n"
                "}\n\n"
                "void helper_screen_init(void)\n{\n"
                "    lv_obj_set_size(ui_screen_splash, 200, 300);\n"
                "}\n"),
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name, content in variants.items():
                with self.subTest(variant=name):
                    export = _write_squareline_export(
                        root / f"export_{name}", 240, 320)
                    (export / "screens" / "ui_screen_splash.c").write_text(
                        content, encoding="utf-8")
                    ws = root / f"ws_{name}"
                    result = _run_cli([
                        "--tool", "squareline", "--example-dir", str(ws),
                        "--resolution-policy", "center", str(export),
                    ])
                    self.assertEqual(result.returncode, 0,
                                     result.stderr + result.stdout)
                    screen_path = (ws / "squareline_ui" / "screens" /
                                   "ui_screen_splash.c")
                    text = screen_path.read_text(encoding="utf-8")
                    self.assertIn(
                        "gui_import_fit_screen(ui_screen_splash, 240, 320);",
                        text)
                    self.assertNotIn(
                        "gui_import_fit_screen(ui_screen_splash, 200, 300);",
                        text)
                    _check_c_syntax(self, root, screen_path,
                                    [ws / "squareline_ui"])

    def test_manual_build_hint_matches_tool_build_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_guider_export(root / "export", 1024, 600)
            idf, log = _make_fake_idf(root)
            env = {"IDF_PATH": str(idf), "FAKE_IDF_LOG": str(log)}
            ws = root / "hint_ws"
            ws.mkdir()
            config = ws / "gui_import.json"
            config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            preserved_base = ws / "build-esp32_p4x_function_ev"
            preserved_base.mkdir()
            (preserved_base / "sdkconfig").write_text(
                "OLD=1\n", encoding="utf-8")
            preserved_alt = ws / "build-esp32_p4x_function_ev-import"
            preserved_alt.mkdir()
            (preserved_alt / "keep.txt").write_text(
                "KEEP\n", encoding="utf-8")
            result = _run_cli(["--config", str(config)], **env)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            expected_dir = "build-esp32_p4x_function_ev-import-2"
            self.assertIn(f"idf.py -B {expected_dir}",
                          result.stdout + result.stderr)
            build = _run_cli(["--config", str(config), "--build"], **env)
            self.assertEqual(build.returncode, 0, build.stderr + build.stdout)
            calls = [json.loads(line) for line in
                     log.read_text(encoding="utf-8").splitlines()]
            build_calls = [call for call in calls if "build" in call]
            self.assertEqual(build_calls[0][build_calls[0].index("-B") + 1],
                             expected_dir)
            self.assertEqual((preserved_base / "sdkconfig").read_text(),
                             "OLD=1\n")
            self.assertEqual((preserved_alt / "keep.txt").read_text(),
                             "KEEP\n")

    def test_preexisting_config_and_build_entries_survive_clean(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_guider_export(root / "export", 1024, 600)
            target = root / "manual_ws"
            target.mkdir()
            config = target / "gui_import.json"
            config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            old_cfg = target / "sdkconfig.old"
            old_cfg.write_text("KEEP=1\n", encoding="utf-8")
            custom_cfg = target / "sdkconfig.custom"
            custom_cfg.write_text("CUSTOM=1\n", encoding="utf-8")
            build_dir = target / "build-user"
            build_dir.mkdir()
            build_keep = build_dir / "keep.txt"
            build_keep.write_text("KEEP_BUILD\n", encoding="utf-8")
            result = _run_cli([
                "--config", str(config), "--apply-kconfig",
            ])
            self.assertEqual(result.returncode, 0,
                             result.stderr + result.stdout)
            marker = json.loads((target / ".brookesia-gui-import").read_text())
            for name in ("sdkconfig.old", "sdkconfig.custom", "build-user"):
                self.assertIn(name, marker.get("preserved", []))
            self.assertEqual(old_cfg.read_text(), "KEEP=1\n")
            self.assertEqual(custom_cfg.read_text(), "CUSTOM=1\n")
            self.assertEqual(build_keep.read_text(), "KEEP_BUILD\n")
            clean = _run_cli([
                "--tool", "guider", "--example-dir", str(target), "--clean",
            ])
            self.assertEqual(clean.returncode, 0, clean.stderr + clean.stdout)
            self.assertEqual(old_cfg.read_text(), "KEEP=1\n")
            self.assertEqual(custom_cfg.read_text(), "CUSTOM=1\n")
            self.assertEqual(build_keep.read_text(), "KEEP_BUILD\n")
            self.assertFalse((target / "guider_ui").exists())

    def test_cli_config_only_directory_initializes_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_guider_export(root / "export", 1024, 600)
            target = root / "manual_ws"
            target.mkdir()
            config = target / "gui_import.json"
            config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            result = _run_cli([
                "--config", str(config), "--apply-kconfig",
            ])
            self.assertEqual(result.returncode, 0,
                             result.stderr + result.stdout)
            self.assertTrue((target / ".brookesia-gui-import").is_file())
            self.assertTrue((target / "main" / "main.cpp").is_file())
            self.assertTrue(config.is_file())
            self.assertTrue((target / "guider_ui" / "generated" /
                             "gui_guider.h").is_file())

            bad = root / "bad_ws"
            (bad / "main").mkdir(parents=True)
            user_file = bad / "main" / "user.c"
            user_file.write_text("int keep_me = 1;\n", encoding="utf-8")
            bad_config = bad / "gui_import.json"
            bad_config.write_text(json.dumps({
                "tool": "guider", "project": "../export",
            }), encoding="utf-8")
            refused = _run_cli([
                "--config", str(bad_config), "--apply-kconfig",
            ])
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("refusing to write",
                          refused.stderr + refused.stdout)
            self.assertTrue(user_file.is_file())


class TestScaffoldBackends(unittest.TestCase):
    def test_scaffold_all_three_backends_outside_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            squareline_export = _write_squareline_export(
                Path(tmp) / "squareline_export")
            guider_export = _write_guider_export(Path(tmp) / "guider_export", 800, 480)
            cases = [
                (squareline_export, "squareline", "auto"),
                (guider_export, "guider", "center"),
                (LVGLPRO_PROJECT, "lvglpro", "auto"),
            ]
            for project, expected_tool, policy in cases:
                dest = Path(tmp) / f"launcher_{expected_tool}"
                result = scaffold.create_scaffold(
                    dest, project, tool="auto", resolution_policy=policy)
                self.assertEqual(result["tool"], expected_tool)
                self.assertEqual(result["project"], "project")
                self.assertTrue((dest / "gui_import.json").is_file())
                self.assertTrue((dest / "gui_bindings.json").is_file())
                self.assertTrue((dest / "gui_bindings_user.c").is_file())
                self.assertTrue((dest / "launcher.sh").is_file())
                self.assertTrue((dest / "project").is_dir())
                marker = json.loads(
                    (dest / ".brookesia-gui-import").read_text(encoding="utf-8"))
                self.assertEqual(marker["tool"], expected_tool)
                if expected_tool == "squareline":
                    self.assertTrue((dest / "project" / "ui.c").is_file())
                if expected_tool == "guider":
                    self.assertTrue((dest / "project" / "generated" /
                                     "gui_guider.h").is_file())
                    self.assertTrue((dest / "project" / "custom").is_dir())
                    self.assertFalse(any((dest / "project").glob("*.guiguider")))
                config = json.loads((dest / "gui_import.json").read_text(encoding="utf-8"))
                self.assertIn("repo_root", config)
                resolved_root = (dest / config["repo_root"]).resolve()
                self.assertEqual(resolved_root, REPO_ROOT)
                readme = (dest / "README.md").read_text(encoding="utf-8")
                self.assertIn("lvglpro", readme)
                gitignore = (dest / ".gitignore").read_text(encoding="utf-8")
                self.assertIn("host_common/", gitignore)

            # launcher.sh resolves repo_root from gui_import.json without env
            # for all three exported-source scaffolds.
            env = _clean_env()
            env.pop("BROOKESIA_REPO_ROOT", None)
            for tool in ("squareline", "guider", "lvglpro"):
                dest = Path(tmp) / f"launcher_{tool}"
                result = subprocess.run(
                    [str(dest / "launcher.sh"), "--check"],
                    cwd=dest, env=env, capture_output=True, text=True, timeout=120)
                self.assertEqual(result.returncode, 0,
                                 result.stderr + result.stdout)
                self.assertIn("preflight: OK", result.stdout)

            # --init marker is sufficient for --clean and preserves scaffold config.
            clean_dest = Path(tmp) / "launcher_squareline"
            clean = _run_cli([
                "--tool", "squareline", "--example-dir", str(clean_dest),
                "--clean",
            ])
            self.assertEqual(clean.returncode, 0, clean.stderr + clean.stdout)
            self.assertTrue((clean_dest / "gui_import.json").is_file())
            self.assertTrue((clean_dest / "launcher.sh").is_file())
            self.assertTrue((clean_dest / "project").is_dir())


if __name__ == "__main__":
    unittest.main()
