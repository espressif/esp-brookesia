# GUI Launcher Examples

* [中文版本](./README_CN.md)

Convert LVGL C source exported by SquareLine Studio, NXP GUI Guider or LVGL Pro
into standalone UI Launcher projects running on ESP-Brookesia. The shared
[`tools/gui_import`](../../tools/gui_import/README.md) pipeline handles
preflight, import, host-project generation, build, chip check and flash.

The repository includes a SquareLine Studio **source project** example (only
the editable `.spj` project, not exported `.c/.h`) and the hand-written LVGL Pro
demo. NXP GUI Guider has no dedicated example directory and commits no
`NXP Proprietary` export source; keep its exports in local directories outside
the repository and use the shared CLI with `--init` or `--example-dir` as shown
below.

## Bundled examples

| Example | Committed content | One command | Verified boards |
| --- | --- | --- | --- |
| [`squareline_launcher`](./squareline_launcher/README.md) | SquareLine Studio source project `squareline_project/` (Smart Gadget, LVGL 9.5, 16-bit: `.spj`/`.sll`/`.slp`/components/assets) + wrapper/docs; exported C/H not committed | `./squareline.sh` | ESP32-P4X (1024×600), ESP32-S31 (800×480) |
| [`lvglpro_launcher`](./lvglpro_launcher/README.md) | LVGL Pro project/export layout `lvglpro_project/` (Aurora Home + Analytics two-screen demo; hand-written native LVGL C, not a raw LVGL Pro Editor export) | `./lvglpro.sh` | ESP32-P4X (1024×600), ESP32-S31 (800×480) |

Except for the SquareLine source project/assets and the LVGL Pro demo project
(including its logo image and generated C files), no `.spj`/`.guiguider`
projects, GUI Guider export/source assets, or conversion outputs
(`squareline_ui/`, `guider_ui/`, `lvglpro_ui/`, `main/`, `host_common/`, build
dirs) are committed.

## SquareLine Studio workflow

The repository commits the editable SquareLine Studio source project
`squareline_launcher/squareline_project/` (Smart Gadget, editor version 1.5.4,
project LVGL 9.5, 16-bit, 240×320), **not exported `.c/.h` files**.
`squareline.sh` uses the shared backend to run SquareLine Studio headless
export and generate local `squareline_ui/` C/H sources plus the host project.

1. **Design and tool requirements**:
   - SquareLine Studio **1.5.0–1.6.x** (1.6.3 verified; binary located via
     `SQUARELINE_STUDIO_BIN`/PATH/desktop entry/Downloads glob);
   - project LVGL **9.2.2 or 9.5**, exported `ui.c` header **9.1/9.2.2/9.5**,
     **16-bit** color; entry `ui_init()` is auto-detected;
   - open `squareline_project/squareline_launcher.spj` in SquareLine Studio to
     edit/save, or pass your own `.spj` or already exported `ui/` directory.
2. **One-command convert, build and flash**:

   ```bash
   cd examples/gui/squareline_launcher
   ./squareline.sh                            # .spj -> local C/H -> build + flash
   NO_FLASH=1 ./squareline.sh                 # convert/build only
   BOARD=esp32_s31_korvo1 PORT=/dev/ttyUSB0 ./squareline.sh
   ./squareline.sh path/to/project.spj        # another SquareLine source project
   ./squareline.sh path/to/exported/ui        # import an already exported C/H tree
   ```

   The wrapper runs the shared pipeline: SquareLine Studio batchmode export →
   local `squareline_ui/` C/H (include normalization, I1/I8 images to RGB565A8,
   home/widget/font audit) → ESP-IDF Launcher host project (`main/`,
   `host_common/`, `CMakeLists.txt`, `sdkconfig.defaults`, partitions) → build,
   chip check and flash; boot log is `SquareLine UI started`. To generate C/H
   and the host project without building:

   ```bash
   python3 -m brookesia_gui_import --tool squareline \
       --example-dir examples/gui/squareline_launcher \
       examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
       --apply-kconfig
   ```

3. **Clean generated files**:

   ```bash
   python3 -m brookesia_gui_import --tool squareline --clean
   ```

   Removes local `squareline_ui/`, `main/`, `host_common/`, configs/tests and
   build dirs while keeping `squareline_project/` and the wrapper script.
4. **Notes**:
   - the source canvas is 240×320 and stays native and centred on P4/S31 under
     `auto`; scale from `.spj` with `--resolution-policy auto|fill` (PNG scaling
     needs Pillow; custom `.fcfg` fonts need source fonts + `lv_font_conv`,
     reusable from GUI Guider 2.1), or use `--resolution-policy center`;
     exported `ui/` trees are imported without rewriting layout coordinates;
   - indexed I1/I8 images are transcoded to RGB565A8;
   - implement SquareLine "Call function" actions in generated
     `squareline_ui/ui_events.c`;
   - UI/fonts/images are compiled statically and take over the display; no
     filesystem asset loader. Trim assets or adjust board profile partitions
     when too large.

## NXP GUI Guider workflow

GUI Guider exports and example directories are not committed (generated files
carry `NXP Proprietary` headers). Use the shared GUI Guider backend with a
local export or `.guiguider` project:

1. **Design and version requirements**:
   - GUI Guider **2.1.x** (2.1.0-GA verified), project/export LVGL **9.4.x or
     9.5** (LVGL 8 API rejected);
   - **16-bit** color depth;
   - canvas matching the target display: **1024×600** for `esp32_p4x_function_ev`
     (P4X) or **800×480** for `esp32_s31_korvo1` (S31).
2. **Export the C source**:
   - Manual export: run `Tool > Export Code` and keep the resulting `generated/`
     + `custom/` tree in a local directory outside the repository, e.g.
     `~/guider_exports/export_1024x600`; do not commit it.
   - Optional headless export: on Linux with GUI Guider 2.1 + Node.js
     installed, pass a `.guiguider` project file or directory (including its
     `resources/`/`custom/` tree) to `--project`; the tool runs GUI Guider's
     own generator on a temporary copy. Without GUI Guider installed, export
     manually.
3. **Scaffold and run outside the repository (recommended)**:

   ```bash
   python3 -m brookesia_gui_import --init ~/my_guider_launcher \
       --tool guider \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev
   cd ~/my_guider_launcher
   ./launcher.sh --check
   ./launcher.sh
   ./launcher.sh --flash /dev/ttyACM0
   ```

   `--init` copies the export into `project/` and writes `gui_import.json`,
   `gui_bindings.json`/`gui_bindings_user.c` and `launcher.sh`.
4. **Or run the CLI directly with an explicit workspace**:

   ```bash
   python3 -m brookesia_gui_import --tool guider \
       --example-dir ~/guider_work \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
   ```

   `--example-dir` or `--init` is required; without it the CLI fails with clear
   guidance instead of creating files in the repository. An exported directory
   may also be passed as the positional argument.
5. **Notes**:
   - exported C cannot be rescaled automatically; re-export at the target
     canvas, pass the `.guiguider` project with
     `--resolution-policy auto|fill` (requires source PNGs), or use
     `--resolution-policy center` for a smaller canvas that fits;
   - expected boot log is `GUI Guider UI started`; put project-specific
     callbacks in `custom/custom.c`;
   - the backend defaults to `factory=15400K`/`littlefs_data=520K` partitions;
     override `partitions` in a board profile if needed.

## Other usage

- **LVGL Pro**: build/flash the bundled example directly, or pass another LVGL
  Pro project or exported C directory:

  ```bash
  cd examples/gui/lvglpro_launcher && ./lvglpro.sh
  ./lvglpro.sh path/to/lvglpro_project-or-export
  ```

- **Standalone workspace outside the repository**: `--init` works for all
  backends; use the generated `launcher.sh` to preflight, build and flash:

  ```bash
  python3 -m brookesia_gui_import --init ~/my_launcher \
      --project /path/to/project-or-export \
      --board esp32_p4x_function_ev
  cd ~/my_launcher
  ./launcher.sh --check
  ./launcher.sh --board esp32_s31_korvo1 --flash /dev/ttyUSB0
  ```

- **Clean generated files**:

  ```bash
  python3 -m brookesia_gui_import --tool squareline --clean
  python3 -m brookesia_gui_import --tool lvglpro --clean
  python3 -m brookesia_gui_import --tool guider --example-dir ~/guider_work --clean
  ```

See [`tools/gui_import/README.md`](../../tools/gui_import/README.md) for the
full compatibility matrix, resolution policies, board/custom LCD profiles,
declarative bindings, preflight, caching, plugins and troubleshooting.
