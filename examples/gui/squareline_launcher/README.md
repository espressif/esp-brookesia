# SquareLine Launcher Example

* [中文版本](./README_CN.md)

Convert a SquareLine Studio source project into a standalone native LVGL UI
Launcher project running on esp-brookesia. The repository commits only the
editable SquareLine Studio source project under `squareline_project/`; exported
LVGL C/H files are not committed. `squareline.sh` (backed by the shared
[`tools/gui_import`](../../../tools/gui_import/README.md) pipeline) invokes the
local SquareLine Studio headless exporter and generates `squareline_ui/` C/H
sources plus the host project locally.

## Source project

- `squareline_project/squareline_launcher.spj`: editable SquareLine Studio
  Smart Gadget source project (editor version 1.5.4, project LVGL **9.5**,
  16-bit color, 240×320 canvas), with `.sll`/`.slp`, `components/` and `assets/`
  (PNG images and custom font resources).
- Requirements: SquareLine Studio **1.5.0–1.6.x** (1.6.3 verified; binary is
  located via `SQUARELINE_STUDIO_BIN`/PATH/desktop entry/Downloads glob),
  project LVGL **9.2.2 or 9.5**, **16-bit** color.
- The exported entry `ui_init()` is detected automatically; `--home-screen`
  overrides home-screen detection.

## Workflow

### 1. Optionally edit the source project in SquareLine Studio

Open and save `squareline_project/squareline_launcher.spj`, or replace it with
your own `.spj` project. Without SquareLine Studio installed, pass an already
exported `ui/` directory instead.

### 2. Convert, build and flash

Run inside this example directory:

```bash
./squareline.sh                            # export source project -> local C/H -> build + flash
NO_FLASH=1 ./squareline.sh                 # convert/build only
BOARD=esp32_s31_korvo1 PORT=/dev/ttyUSB0 ./squareline.sh
./squareline.sh path/to/project.spj        # another SquareLine source project
./squareline.sh path/to/exported/ui        # import an already exported C/H tree
```

The wrapper uses the shared importer to: run SquareLine Studio batchmode export
→ generate local `squareline_ui/` C/H sources (include normalization, I1/I8
indexed images to RGB565A8, home-screen/widget/font audit) → generate the
standalone ESP-IDF Launcher host project (`main/`, `host_common/`,
`CMakeLists.txt`, `sdkconfig.defaults`, partition table) → build, validate chip
and flash. The boot log reports `SquareLine UI started`.

To generate C/H and the host project without building, run from the repository
root:

```bash
python3 -m brookesia_gui_import --tool squareline \
    --example-dir examples/gui/squareline_launcher \
    examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
    --apply-kconfig
```

### 3. Clean generated files

```bash
python3 -m brookesia_gui_import --tool squareline --clean
```

This removes `squareline_ui/`, `main/`, `host_common/`, generated configs,
partitions, pytest file and build directories while keeping
`squareline_project/` and the wrapper script.

## Notes

- **Repository boundary**: `squareline_project/`, `squareline.sh`, `.gitignore`
  and READMEs are committed; generated `squareline_ui/` C/H, `main/`,
  `host_common/`, `sdkconfig*`, `pytest_*` and build directories are generated
  locally and ignored by `.gitignore`.
- **Resolution and fonts**: the source canvas is 240×320 and stays native and
  centred on P4 (1024×600) / S31 (800×480) under the default `auto` policy; for
  scaling from the source `.spj`, use `--resolution-policy auto|fill` (PNG
  scaling requires Pillow; custom `.fcfg` fonts require source fonts and
  `lv_font_conv`, reusable from GUI Guider 2.1), or use
  `--resolution-policy center`/re-export. Already exported `ui/` trees are
  imported without rewriting layout coordinates.
- **Font license**: the custom `Number` font is generated from DejaVu Sans
  Condensed Oblique (Bitstream Vera/DejaVu license; see
  `squareline_project/assets/fonts/DejaVuSans-LICENSE.txt`).
- **Callbacks and resources**: implement SquareLine "Call function" actions in
  generated `squareline_ui/ui_events.c`; UI/fonts/images are compiled
  statically into firmware and take over the display (no filesystem asset
  loader). Trim assets or adjust board profile partitions when too large.

See [`tools/gui_import/README.md`](../../../tools/gui_import/README.md) for
board profiles, custom LCD drivers, declarative bindings, caching, plugins and
troubleshooting.
