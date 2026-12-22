# LVGL Pro Launcher Example

* [中文版本](./README_CN.md)

Run an **LVGL Pro Editor** UI project (or a generic exported LVGL C directory
following the same conventions) on esp-brookesia. The exported plain LVGL C
UI takes over the display as the Launcher; esp-brookesia provides HAL,
display/touch services and system lifecycle underneath.

> **Note**: the bundled `lvglpro_project/` is a complex two-screen demo
> maintained by esp-brookesia (Aurora Home + Analytics, using LVGL Pro
> directory/XML naming and native LVGL C export layout) to demonstrate the
> imported standalone UI Launcher's screens, bound controls and runtime
> behavior. It is a hand-written native LVGL C example, **not a raw project
> exported directly by LVGL Pro Editor**; pass your own real LVGL Pro
> project/export with `./lvglpro.sh <project-dir>` or `--project`.

The bundled `lvglpro_project/` is a richer two-screen LVGL Pro-format demo:

- `project.xml` declares LVGL 9.5 and two display targets (`p4` 1024×600 and
  `s31` 800×480) so one source can target both boards;
- `globals.xml` declares subjects (temperature, humidity, brightness, volume,
  lights, air quality, eco/boost, scene name), a 64×64 logo image asset and
  shared styles;
- `screens/home/` is the **Aurora Home** dashboard: header with logo and
  online badge, temperature arc with live subject binding, air-quality card
  with bar, energy sparkline chart, brightness/volume sliders, lights/eco
  toggle buttons, four scene presets (Party/Movie/Focus/Sleep) and an
  Analytics navigation button;
- `screens/analytics/` is the **Analytics** screen: dual-series line chart,
  comfort-target slider, fan-boost/eco switches and a device-snapshot table,
  with animated back navigation;
- `*_gen.c/h` are the generated LVGL C export; `lvglpro_launcher.c/h` hold the
  user logic (2.5 s live temperature/humidity timer, scene callbacks, screen
  transitions); `images/logo.png` + `images/logo_data.c` are the image
  sources/compiled RGB565A8 asset;
- the directory layout follows LVGL Pro Editor project/export conventions:
  `project.xml`, `globals.xml`, `screens/<name>/<name>.xml` + `*_gen.c/h`,
  `images/`, `components/`, `widgets/`, `fonts/`, `CMakeLists.txt`,
  `file_list_gen.cmake`, `component_lib_list_gen.cmake`, `user_config.cmake`;
- no CLI or LVGL Pro license is needed to build the bundled export.

To design your own UI, open `lvglpro_project/` in LVGL Pro Editor, edit the
XML, press **Compile and export code** (or run `lvglpro generate` with a
signed-in CLI), then run `./lvglpro.sh` again. User edits belong in
`lvglpro_launcher.c` (and custom widgets under `widgets/`) because `*_gen.*`
files are overwritten on export.

## Quick start

```bash
./lvglpro.sh                               # auto-detect board/port, build + flash
NO_FLASH=1 ./lvglpro.sh                    # build only
BOARD=esp32_s31_korvo1 NO_FLASH=1 ./lvglpro.sh
PORT=/dev/ttyUSB0 ./lvglpro.sh
./lvglpro.sh path/to/lvgl_pro_project      # another LVGL Pro project/export dir
```

The wrapper calls the shared `tools/gui_import` pipeline:

1. Preflight: `project.xml` LVGL version must be 9.4/9.5 (runtime is 9.5;
   9.6 is rejected), display `color_format` must be 16-bit (`rgb565`), and a
   target matching the board display is selected (or a smaller canvas is
   accepted for centring with `--resolution-policy center`/`auto`);
2. Import: generated C/H are copied into `lvglpro_ui/` with include
   normalization (`lvgl/lvgl.h` → `lvgl.h`, `lvgl/lvgl_private.h` →
   `lvgl_private.h`) and widget/feature audit; `main/gui_home.h` calls
   `<project>_init("")`, selects the target via `<project>_set_target(...)`
   when generated code provides it, and loads the home screen if the user
   init did not already call `lv_screen_load(...)`;
3. Host project generation from `examples/system/super`, build per board,
   chip check and flash.

## Input shapes

- **Exported C directory**: a project folder with generated C (`*_gen.c/h`,
  `<project>_init(const char *asset_path)`, screens `*_create(void)`), with
  or without XML files. Existing generated C is imported directly (no CLI).
- **XML-only LVGL Pro source project**: if no generated C exists yet, the
  CLI `@lvgl/lvglpro` is invoked (`LVGLPRO_BIN`/PATH, sign in with
  `lvglpro login` or set `LVGLPRO_CLI_TOKEN`); install with
  `npm install -g @lvgl/lvglpro`.
- **Generic LVGL C export**: a directory containing `<screen>_create(void)`
  and/or `<name>_init(const char *asset_path)` can be passed with
  `--tool lvglpro`; use `--home-screen <name>` when several screens exist.

Projects opened in Online Share (<https://viewer.lvgl.io/>) use the same
`project.xml` + `globals.xml` layout; download the folder and export its C in
LVGL Pro Editor or with the CLI before importing.

File-based assets (`<file>` images, `as_file="true"` fonts, `<freetype>`) are
not supported by this flash-resident Launcher host; use compiled data assets
(`<data>`, `as_file="false"`) in LVGL Pro and re-export.

Verified on real ESP32-P4X (1024×600, `p4` target) and ESP32-S31-Korvo-1
(800×480, `s31` target): flash + boot logs show `LVGL Pro UI started` with no
panic/assert; runtime layout/interaction probes confirmed the selected target
masks (2/4), all home/analytics cards fit within the 1024×600 and 800×480
screens, scene/temperature/boost subjects update through callbacks and
controls, and Analytics/Home navigation works. On-site visual/touch
confirmation is still manual.

## Compatibility and usage boundaries

- **Inputs/versions**: accepts LVGL Pro project/export directories
  (`project.xml` + generated C), XML-only source projects (invokes the
  `@lvgl/lvglpro` CLI, signed in or token-authenticated), and generic exported
  LVGL C directories following `<name>_init(const char *)` /
  `<screen>_create(void)` conventions. Tool series 2.0 ≤ version < 3.0
  (exported C verified); project LVGL must be **9.4 or 9.5** (9.6 rejected);
  display format must be 16-bit (`rgb565`).
- **Resolution**: matches board resolution through `project.xml` targets (for
  example `p4` 1024×600, `s31` 800×480); generated C coordinates/fonts/images
  are not rewritten, so add a target in LVGL Pro and re-export for another
  resolution. Smaller canvases can only be centred with `auto`/`center`; a
  mismatch requiring scaling is rejected.
- **Assets/runtime**: file-based assets (`<file>` images, `as_file="true"`
  fonts, `<freetype>`) are unsupported—use compiled data assets (`<data>`,
  `as_file="false"`). UI and assets compile statically into firmware and take
  over the display with no filesystem asset or dynamic loader. Trim assets or
  adjust partitions if flash overflows; declarative `gui_bindings.json` is not
  used for LVGL Pro (use native XML subjects/events and user C callbacks).
- **Repository/verification**: `lvglpro_project/` remains the hand-written
  native LVGL C demo (not a raw Editor export); pass real LVGL Pro projects
  via the wrapper path or `--project`, and keep generated outputs local via
  `.gitignore`. The bundled demo was verified on P4X/S31; validate other
  projects with `--check` → build → hardware
  flash/boot → manual visual/touch confirmation.

## Generated files and cleanup

Every run generates `lvglpro_ui/`, `main/`, `host_common/`, root `CMakeLists.txt`,
`idf_ext.py`, `partitions_16m.csv` and `pytest_lvglpro_launcher.py`; these
are ignored via `.gitignore`. Delete them with:

```bash
python3 -m brookesia_gui_import --tool lvglpro --clean
```

More options (board profiles, custom LCD drivers, config/scaffold, preflight,
resources, cache, plugins) are documented in
[`tools/gui_import/README.md`](../../../tools/gui_import/README.md).
