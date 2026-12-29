# brookesia-gui-import

* [中文版本](./README_CN.md)

Convert a SquareLine Studio, NXP GUI Guider or LVGL Pro project (or a
generic exported LVGL C directory) into a native LVGL C Launcher that takes
over the display and runs on **ESP-Brookesia**. One command handles headless
export, version/compatibility validation, optional resolution conversion,
host-project generation, build, chip check and flash for ESP32-P4X/P4
Function-EV and ESP32-S31-Korvo-1 (and custom board/display profiles).

```bash
./squareline.sh          # in examples/gui/squareline_launcher
./lvglpro.sh             # in examples/gui/lvglpro_launcher
# The SquareLine example commits editable SquareLine Studio source project
# (squareline_project/); generated C/H and conversion outputs stay local/git-ignored.
# GUI Guider has no dedicated example: export locally (NXP Proprietary, not
# committed) and use --init or --example-dir (detailed workflow below).
# Generic CLI (tool auto-detected from project/export path or cwd):
python3 -m brookesia_gui_import path/to/export --build --flash
python3 -m pip install -e tools/gui_import   # optional `brookesia-gui-import` command
```

## Solution workflow

Use this flow to convert any compatible SquareLine Studio, NXP GUI Guider or
LVGL Pro project into a standalone native LVGL UI Launcher project running on
ESP-Brookesia. The SquareLine example commits the editable SquareLine Studio
source project (`squareline_project/`, LVGL 9.5 / 16-bit) and converts it
locally via `./squareline.sh` (generated C/H are not committed). The LVGL Pro
example keeps its hand-written demo `lvglpro_project/`. NXP GUI Guider has no
dedicated example directory and commits no NXP Proprietary generated source;
keep its exports in local directories outside the repository and use
`--example-dir` (or create a standalone workspace with `--init`), as detailed
in the NXP GUI Guider section below. Conversion outputs (`*_ui/`, `main/`,
`host_common/`, build directories) are never committed and remain git-ignored.

1. **Prepare a design project or export directory**
   - Export LVGL C from SquareLine Studio (`ui/`), GUI Guider (`generated/` +
     `custom/`) or LVGL Pro Editor (project/export directory), or keep the
     source project that can be exported headlessly (`.spj`, `.guiguider`,
     `project.xml`).
   - SquareLine includes the editable source project
     `examples/gui/squareline_launcher/squareline_project/` ready to convert
     (generated `ui/` C/H stays local); GUI Guider needs a local export of
     `generated/` + `custom/` (for example `~/guider_exports/export_1024x600`;
     never commit it); LVGL Pro includes the hand-written `lvglpro_project/`.
2. **Choose an entry point**
   - Quick trial in a bundled example directory: use the local default
     directory or `./squareline.sh /path/to/ui`, `./lvglpro.sh /path/to/project`.
     GUI Guider has no bundled example; use `--init` or `--example-dir` (see its
     workflow below).
   - Recommended for new or out-of-repo projects: create a standalone
     scaffold with `--init` (it writes `launcher.sh`, `gui_import.json`,
     bindings and `repo_root`; no demo script edits are needed; works for all
     three backends):

     ```bash
     python3 -m brookesia_gui_import --init ~/my_launcher \
         --project /path/to/project-or-export \
         --board esp32_p4x_function_ev
     cd ~/my_launcher && ./launcher.sh --check
     ```

   - Or use the CLI directly (from the repo root install with
     `pip install -e tools/gui_import` or set
     `PYTHONPATH=$PWD/tools/gui_import/src`):

     ```bash
     python3 -m brookesia_gui_import --tool auto /path/to/project-or-export \
         --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
     ```

     For GUI Guider pass `--tool guider --example-dir ~/guider_work` (or use
     `--init`), because that backend has no default example directory.
     SquareLine uses the bundled example by default; custom workspaces can pass
     `--example-dir` or use `--init`.
3. **Preflight**: run `--check` (or `./launcher.sh --check`) first to validate
   tool/version/LVGL/color depth/resolution/resources/dependencies without
   writing files or building.
4. **Import and generate**: rerun without `--check`; the tool performs headless
   export when needed, imports LVGL C, audits and updates Kconfig, and
   generates the standalone ESP-IDF Launcher host project. Use
   `--resolution-policy`, `--home-screen` and `--bindings`/`gui_bindings.json`
   for resolution, home-screen and event/data behavior.
5. **Build and flash**: `--build` compiles and reports app vs factory partition
   margin; `--flash [port]` validates chip/revision before flashing. For a new
   project, build with `NO_FLASH=1` (or `--build` only) before flashing. If a
   pre-existing `build-<board>` directory was preserved at takeover, IDF uses
   an independent `build-<board>-import` directory instead of reusing it, and
   the printed manual build hint uses the same selected build directory.
6. **Clean**: `--clean` removes generated host/UI-import/build outputs and
   `sdkconfig*` while keeping local exports, source projects, wrappers and
   user components (only generated `components/gen_bmgr_codes` is removed).
   It refuses to clean directories not owned by this tool: only a generated
   workspace/scaffold with an ignored `.brookesia-gui-import` marker or the
   exact repository-bundled example directory is accepted (arbitrary
   `launcher.sh`/wrapper files are not ownership proof). Pre-existing root
   entries matched by cleanup patterns (e.g. `sdkconfig.old`, `build-*`) are
   recorded in the marker on first takeover and preserved by `--clean`. For
   GUI Guider pass `--example-dir`
   explicitly (or run `./launcher.sh --clean` in a scaffold); SquareLine uses
   its bundled example by default (or the scaffold launcher).

## Supported versions and compatibility matrix

The repository runtime is **LVGL 9.5.0** (`examples/system/super/dependencies.lock`):
all exported designer files must match a supported tool series, a compatible
LVGL version and 16-bit color depth (`LV_COLOR_DEPTH=16`). Mismatches abort in
preflight/import with a clear error unless `--allow-version-mismatch` is passed
(for experiments; `--expect-lvgl <major.minor>` additionally accepts that LVGL
minor as an intentional runtime variant).

| Designer tool | Verified | Supported tool series | Project / export LVGL | Color depth | Entry point |
| --- | --- | --- | --- | --- | --- |
| SquareLine Studio | 1.6.3 | 1.5.0 ≤ version < 1.7.0 | Project **9.2.2 or 9.5**; `ui.c` header **9.1 (legacy export), 9.2.2 or 9.5** (1.6.3 exports run on runtime 9.5) | 16-bit (`info.depth=1`) | `ui_init()` / `phone_app_squareline_ui_init()` (legacy export) |
| NXP GUI Guider | 2.1.0-GA | 2.1.0 ≤ version < 2.2.0 | Project **9.4.x or 9.5** (Smart Clock is 9.4.0; generated LVGL 9 API runs on runtime 9.5); generator headers must be 2.1.x | 16-bit (`colorDepth=16`) | `setup_ui()` + `custom_init()` |
| LVGL Pro (Editor/CLI) | CLI 2.2.1; exported C verified | 2.0 ≤ version < 3.0 | Project **9.4.x or 9.5** (9.5 verified; **9.6 rejected** because generated subject APIs changed) | 16-bit (`display color_format="rgb565"`) | `<project>_init("")` + `<screen>_create()` |
| `lv_font_conv` | 1.5.3 | `LV_FONT_CONV`, PATH, global node_modules, cached/on-demand extraction from GUI Guider 2.1 `app.asar` | — | — | SquareLine custom `.fcfg` font regeneration |

Checks performed:

- **Preflight (always, or stop after checks with `--check`)**: designer tool
  availability and detected version, project tool version, LVGL version,
  color depth, resolution plan, exported-directory canvas detection, custom
  font `.fcfg`/`lv_font_conv`/Pillow availability. Exported directories are
  also checked for color depth when the export encodes it (SquareLine
  `ui.c`'s `#if LV_COLOR_DEPTH != N` guard, GUI Guider `lv_conf.h`).
- **Import**: SquareLine `ui.c` header exports are re-checked for SquareLine
  tool version, LVGL version and color-depth guard; GUI Guider generated
  headers are checked for generator version 2.1.x, LVGL 9 API generation
  (LVGL 8.x API rejected) and `lv_conf.h` color depth when present.
- **LVGL Pro / generic LVGL C**: `project.xml` `lvgl_version` and display
  `color_format`, target selection against the board display, and generated
  C availability are checked. File-based assets (`<file>` images,
  `as_file="true"` fonts, `<freetype>`) are rejected with guidance to use
  compiled data assets. Generic exported C directories without `project.xml`
  are imported as-is with unknown version/color depth/canvas notes.
- `--list-versions` prints the live compatibility matrix; `--list-boards`
  prints boards/display profiles.

## Supported boards and custom displays

| Board profile | Chip / revision | Effective display | Status |
| --- | --- | --- | --- |
| `esp32_p4x_function_ev` | ESP32-P4 rev ≥ 3 | 1024×600 | device-verified |
| `esp32_p4_function_ev` | ESP32-P4 rev < 3 | 1024×600 | supported profile |
| `esp32_s31_korvo1` | ESP32-S31 | 800×480 | device-verified |
| `esp32_s3_korvo2_v3` / `esp_box_3` | ESP32-S3 | 320×240 | profile, not device-verified |
| `esp_mosaico_v1_0` / `v1_2` | ESP32-S31 | 480×480 | profile, not device-verified |
| JSON profile / board directory | any supported ESP-IDF target | `display.width/height` + `rotation` | extension interface |

Auto board selection matches detected chip **and revision** against profile
constraints (`min_chip_revision`/`max_chip_revision`). Custom boards and
other LCD drivers use the standard ESP Board Manager board directory layout
(`board_info.yaml`, `board_devices.yaml` declaring the panel chip and
`espressif/esp_lcd_*` dependency, `board_peripherals.yaml`,
`sdkconfig.defaults.board`, optional `setup_device.c`) selected with:

```json
{
  "name": "my_panel_board",
  "target": "esp32p4",
  "chip": "ESP32-P4",
  "min_idf": [6, 0],
  "display": {"width": 1024, "height": 600, "rotation": 0, "color_depth": 16},
  "chip_revision": {"min": 3},
  "board_dir": "./my_panel_board",
  "sdkconfig_defaults": ["CONFIG_MY_PANEL_DRIVER=y"],
  "partitions": {"factory": "15400K", "littlefs_data": "520K"},
  "description": "custom panel driver board"
}
```

- `--board-profile profile.json` or `--board path/to/profile.json|board_dir`
  selects it; the bundled wrappers and scaffolded launchers accept
  `BOARD=path/to/profile.json ./squareline.sh` / `./lvglpro.sh` (or
  `BOARD=... ./launcher.sh`).
- `board_dir` is passed to `idf.py gen-bmgr-config -b <dir>`; `boards_dir`
  uses `-c <root> -b <name>`. `display.rotation` 90/270 swaps the effective
  UI resolution (the driver must apply the same rotation). A profile
  `display` differing from `board_dir/sdkconfig.defaults.board` prints a
  warning; the profile wins.
- `sdkconfig_defaults` lines are written into a managed block in the
  example's `sdkconfig.defaults`; `partitions` override the partition
  template. Python plugins can call `register_board(BoardSpec(...))`.

## Solution boundaries

These boundaries are enforced or reported by preflight/import; fix the project
or export and rerun when outside them:

- **Tool and format compatibility**: built-in backends cover only the matrix
  above (SquareLine 1.5.0–1.6.x + project LVGL 9.2.2/9.5, export header LVGL
  9.1 (legacy)/9.2/9.5 + 16-bit; GUI Guider 2.1.x + LVGL 9.4/9.5 +
  16-bit with LVGL 8 API rejected; LVGL Pro 2.x + LVGL 9.4/9.5 + 16-bit with
  9.6 rejected). Other GUI tools need a `HostSpec`
  backend registered via `--plugin`; generic LVGL C directories without XML
  must follow the `<name>_init(const char *)` / `<screen>_create(void)`
  conventions. `--allow-version-mismatch` is for experiments only, not a
  compatibility guarantee.
- **Export environment**: SquareLine headless export needs a local SquareLine
  binary (`SQUARELINE_STUDIO_BIN`/PATH/desktop/Downloads); GUI Guider headless
  export is Linux-only and needs installed GUI Guider + Node; LVGL Pro needs
  no CLI when generated C already exists, while XML-only projects need the
  `@lvgl/lvglpro` CLI signed in or `LVGLPRO_CLI_TOKEN`. Without headless
  tools, export manually in the GUI tool and pass that directory to
  `--project`/a wrapper.
- **Resolution and canvas**: source projects can be scaled/centred with
  `auto`/`fill`/`center`/`error` (SquareLine requires Pillow for PNGs and
  `lv_font_conv` for `.fcfg` custom fonts; GUI Guider requires source PNGs).
  Exported C directories cannot safely be rewritten; re-export, pass the
  source project, or explicitly use `center`. LVGL Pro does not rewrite C and
  selects a matching `project.xml` target for the board; file-based assets
  (`<file>`, `as_file="true"`, `<freetype>`) are rejected.
- **Boards and build environment**: see the board matrix above; only
  device-verified P4X/S31 combinations have real hardware boot/flash records.
  Other profiles, custom board directories and LCD drivers require their own
  ESP Board Manager config/driver and validation. Building needs ESP-IDF
  (per-target minimum versions) plus Node/Pillow/`lv_font_conv` when those
  features are used. Serial auto-detection requires a visible, unique
  recognizable board; otherwise pass `BOARD`/`PORT` explicitly. Flashing always
  checks chip and board revision first.
- **Runtime and resources**: the generated Launcher takes over the display and
  statically compiles UI/font/image assets; it is not a desktop environment or
  filesystem asset loader. The GUI Guider backend currently applies
  `factory=15400K`/`littlefs_data=520K` partition overrides tuned for large
  exports (override via board profile `partitions` if needed); trim assets or
  use a larger flash layout when resources are too large. Implement custom
  callbacks in the generated `squareline_ui/ui_events.c` (SquareLine),
  `custom/custom.c` (GUI Guider), or LVGL Pro user C/XML subjects/events;
  declarative `gui_bindings.json` is not used for LVGL Pro.
- **Repository and verification boundary**: the SquareLine example commits only
  the editable SquareLine Studio source project `squareline_project/` (no
  generated/exported C/H); its wrapper converts it locally via local SquareLine
  Studio. NXP GUI Guider has no dedicated example directory and no NXP
  Proprietary generated source is committed; exports stay in local directories
  outside the repository (`--example-dir` or `--init` scaffold). The LVGL Pro
  example keeps its hand-written `lvglpro_project/` demo. All examples keep
  conversion-generated host projects local/git-ignored. CI integration tests do
  not invoke proprietary GUI tools (SquareLine Studio and GUI Guider use
  temporary synthetic minimal exports). Validate a real new project in order:
  `--check` → `NO_FLASH=1` build → hardware flash/boot → manual visual/touch
  confirmation; compilation alone is not device acceptance.

## Resolution adaptation

The shared `resolution.py` policy converts the designer canvas to the selected
board profile's actual resolution (`--resolution-policy`):

| Policy | Behavior |
| --- | --- |
| `auto` (default) | Scale when aspect ratios differ ≤5% (Smart Clock 800×480 → P4 1024×600). If aspect differs more but the canvas is larger than the target (e.g. 800×480 on 320×240 S3), scale down to fit. A smaller mismatched canvas stays native and centred (240×320 Smart Gadget on P4/S31). |
| `fill` | Always scale to the target resolution (may stretch aspect). |
| `center` | Never scale; GUI Guider, SquareLine exported C (explicit canvas size) and LVGL Pro runtime `gui_import_fit_screen()` centres the canvas with black letterbox bands. |
| `error` | Fail on any mismatch. |

- GUI Guider scaling rewrites `.guiguider` geometry/styles/fonts/animations and
  makes its backend resample source PNGs to scaled widget sizes. Project
  exports also normalise `ARGB8888` image configs to `RGB565A8` for 16-bit
  panels even when the resolution already matches (same alpha, 25% smaller
  images; imported pre-exported C trees keep their original image format).
- SquareLine scaling rewrites `.spj`, `.ecomp` component models and `.sll`
  canvas size, snaps builtin `montserrat_N` fonts to available LVGL sizes,
  regenerates custom `.fcfg` fonts through `lv_font_conv`, and resizes PNG
  assets (requires Pillow).
- LVGL Pro projects are not rescaled (generated C coordinates/assets cannot
  be safely rewritten): multiple `project.xml` targets are matched against
  the board display and selected at runtime with `<project>_set_target(...)`;
  a smaller canvas can be centred with `auto`/`center`, while a mismatch that
  would require scaling fails with guidance to add/select a target matching
  the board resolution.

## Preflight, resources, caching and build reports

- **Exported directories**: GUI Guider and SquareLine exported C canvas sizes
  are parsed from screen initialization code; if a size differs from the
  target and would require scaling, preflight fails and asks for the source
  `.guiguider`/`.spj` project (or `--resolution-policy center` for a fitting
  native canvas). A larger-than-target canvas is always rejected. If the
  canvas cannot be detected, `--resolution-policy error`/`fill` fails and asks
  for source-project export or re-export at the target resolution, while
  `auto`/`center` report the canvas as imported as-is. Centring injection is
  only applied to real canonical unconditional screen-size statements inside
  the screen init function (comments, strings and other functions are ignored);
  conditional or otherwise non-standalone canvas sizing is rejected during
  import rather than generating invalid C. LVGL Pro exports use `project.xml`
  targets;
  generic LVGL C directories without metadata are imported as-is.
- **Resource estimate / partitions**: after import the CLI reports estimated
  image/font bytes, the five largest asset source files, and raises the
  factory partition from `littlefs_data` (minimum 128K littlefs; 16MB layout
  safe total 15920K) only when the estimate exceeds the configured floor.
  Explicit `partitions` overrides stay authoritative. After linking, the
  actual app `.bin` size vs factory partition and margin are printed; overflow
  is a clear error.
- **Cache**: successful exports and extracted GUI Guider generator runtime are
  cached under `~/.cache/brookesia-gui-import` keyed by project content hash +
  target resolution/policy + tool signature + cache schema version (change any
  of them or raise schema version to invalidate). Override with
  `BROOKESIA_GUI_IMPORT_CACHE_DIR`, disable with
  `BROOKESIA_GUI_IMPORT_NO_CACHE=1` or `--no-cache`.
- **`--check`**: runs preflight only and exits without writing/building.
- **`--list-boards`, `--list-plugins`, `--list-versions`**: discovery output.
- Generated projects copy `host_common/` glue into the project; the generated `pytest_<tool>_launcher.py` uses the selected `--board` for `target`/`env` markers and test name (P4X, S31 or custom boards).

## CLI reference

```bash
python3 -m brookesia_gui_import [--tool auto|squareline|guider|lvglpro] [path] ...
```

| Option | Purpose |
| --- | --- |
| `--tool` | Backend; default `auto` detects from project/export path or example cwd (SquareLine `.spj`/project/`ui.c`; Guider `.guiguider`/project/`generated/gui_guider.h`/`gui_guider.h`; LVGL Pro `project.xml`/`file_list_gen.cmake`/`*_gen.h`). |
| `--project`, positional path | Designer source project (auto headless export) **or** exported directory (import only): SquareLine `.spj` file/dir, GUI Guider `.guiguider` file/dir, LVGL Pro `project.xml`/dir. `--spj` is the legacy SquareLine alias. |
| `--board`, `--board-profile`, `--idf-target` | Board name, JSON profile, board directory, or explicit IDF target. |
| `--resolution-policy` | `auto`/`fill`/`center`/`error`. |
| `--check`, `--list-boards`, `--list-plugins`, `--list-versions` | Dry-run validation and discovery. |
| `--apply-kconfig`, `--build`, `--flash [port]` | Append audited `LV_USE_*`/`LV_FONT_*` enables, build, chip-check and flash (bare `--flash` auto-detects port). |
| `--home-screen`, `--expect-lvgl`, `--allow-version-mismatch` | Backend overrides / compatibility escape hatch. |
| `--config FILE` | Unified project config (`gui_import.json`/`.yaml`): tool, project, board, resolution policy, build/flash flags, bindings and plugins. |
| `--bindings FILE` | Declarative event/data bindings JSON/YAML (or auto-detected `gui_bindings.json` in the example directory). |
| `--init DIR` | Scaffold a new generic launcher example in `DIR` from `--project` (copies project, writes config/bindings/launcher/hooks/README; copies `--board-profile` plus its referenced `board_dir`/`boards_dir` and stores `--idf-target`). |
| `--plugin`, `--no-cache`, `--clean` | Extensions, cache control and cleanup. |
| `--example-dir DIR` | Explicit example/workspace root; required for GUI Guider (no bundled example) unless `--config`/`--init` supplies it; SquareLine uses the bundled example by default. |

Board/port detection: with `PORT` provided, board is derived from the port's
chip/revision; with `BOARD` provided but no port, the port is found by chip
family; with neither, ports are scanned and exactly one board must answer.
A mandatory chip/revision check runs before flashing and blocks wrong board
or P4 rev<3 vs P4X profile mismatches.

## Declarative bindings (no hand-written glue C)

Put `gui_bindings.json` in the example directory (or pass `--bindings file`,
or reference it from `gui_import.json`). During import the tool resolves
widget/screen names against the generated LVGL C symbols and writes
`main/gui_bindings.c/.h`; the shared host calls `gui_bindings_init()` under
the LVGL lock after `GUI_UI_INIT()`. No per-project C glue is needed for
common interactions.

```json
{
  "events": [
    {"widget": "guider_ui.MainScr.btn_Home", "event": "clicked",
     "actions": [{"action": "screen_load", "screen": "ClockScr",
                  "animation": "FADE_ON"}]},
    {"widget": "ui_btn_Backlight", "event": "value_changed",
     "actions": [{"action": "hook", "name": "backlight",
                  "value_from": "target_value"}]}
  ],
  "data": [
    {"widget": "guider_ui.MainScr.label_Clock", "source": "time",
     "format": "%H:%M", "interval_ms": 1000},
    {"widget": "ui_Date", "source": "date", "format": "%d %b %Y"}
  ]
}
```

- Widgets: SquareLine `ui_<name>`/`cui_<name>` (prefix optional); GUI Guider
  `guider_ui.<Screen>.<field>`, `<Screen>.<field>`, or a unique field name.
- Events: common LVGL events (`clicked`, `pressed`, `released`,
  `value_changed`, `long_pressed`, `screen_loaded`, ... or explicit
  `LV_EVENT_*`).
- Event actions: `screen_load` (SquareLine `lv_screen_load*`; GUI Guider
  `gg_load_screen_animation` with `setup_<Screen>` so lazy screens work, optional
  `animation`), `set_text`, `set_visible`, `set_checked`, `set_value`
  (`slider`/`bar`/`arc`, optional `widget_type`), `call` (optional weak
  developer function), and `hook` (`name`, `value` or
  `value_from: "target_value"`).
- Data bindings: `source` is `time`, `date` (`strftime` format, fresh RTC/time)
  or `hook` (integer from `brookesia_gui_binding_value(name)` formatted with
  an integer/`%%` format). Only label `text` property is currently supported.
- GUI Guider bindings follow lazy screen creation/deletion: callbacks attach
  as soon as a screen is created (before the switch/animation fires), data
  updates run on screen load, timers skip NULL widgets, and screen deletion
  clears widget pointers so recreated screens rebind.
- Service hooks have weak defaults; implement once in an optional
  example-root `gui_bindings_user.c` (automatically compiled when present):
  `void brookesia_gui_binding_action(const char *name, int value, const char *text);`
  and `int brookesia_gui_binding_value(const char *name);`.

```c
/* gui_bindings_user.c (optional, compiled when present) */
#include "gui_bindings.h"
void brookesia_gui_binding_action(const char *name, int value, const char *text)
{
    if (strcmp(name, "backlight") == 0) { /* call product display service */ }
}
int brookesia_gui_binding_value(const char *name)
{
    if (strcmp(name, "battery") == 0) { return 85; }
    return 0;
}
```

## Scaffolding and unified project config (`--init`)

Create a complete generic launcher example without copying scripts/files by
hand (works for all three backends and can live inside or outside the repository when
`REPO_ROOT`/`BROOKESIA_REPO_ROOT` points to the repo):

```bash
python3 -m brookesia_gui_import --init examples/gui/my_clock \
    --project path/to/designer_project \
    --tool auto --board esp32_p4x_function_ev \
    --bindings my_bindings.json
```

Generated layout:

```
my_clock/
  gui_import.json        # unified config: tool, project, board, policy, build/flash, bindings
  gui_bindings.json      # declarative bindings (editable)
  gui_bindings_user.c    # optional strong service hooks (editable)
  launcher.sh            # executable generic wrapper
  project/               # copied designer source/export (GUI Guider: generated/ + platform/ dropped)
  README.md
  .gitignore
```

`--init` copies a custom `--board-profile`/`--board <path>` into the workspace
as `board_profile.json` or `board/` (including relative `board_dir`/`boards_dir`
trees), and stores `--idf-target` in `gui_import.json`.

`gui_import.json` fields: `tool`, `project`, `board`/`board_profile`,
`resolution_policy`, `apply_kconfig`, `build`, `flash`, `bindings`, optional
`plugins`, `no_cache`, `expect_lvgl`, `idf_target`, `example_dir`, `repo_root`;
relative paths are resolved from the config file directory; a config file in the
current working directory is auto-detected when `--config` is omitted.
`--init` writes `repo_root`; the generated `launcher.sh` prefers the `REPO_ROOT`
environment variable, then `gui_import.json`'s `repo_root`, and finally
`git rev-parse`, so running outside the repository no longer requires a
manually exported environment variable. Command-line flags override config values:

```bash
./launcher.sh --check                  # preflight only
./launcher.sh                          # export/import + build (flash config-driven)
./launcher.sh --flash                  # build + auto-detect port + flash
./launcher.sh --board esp32_s31_korvo1 --flash /dev/ttyUSB0
```

`launcher.sh` runs `python3 -m brookesia_gui_import --config gui_import.json
--example-dir . "$@"`. `main/idf_component.yml` override paths and
`main/CMakeLists.txt` common-dir path are rewritten relative to the actual
example location, so examples no longer depend on fixed repository depth.

## Architecture

```
designer project ──export──▶ LVGL C tree ──import/audit──▶ host project ──build/flash──▶ device
 (compat checks)            (resolution)    (skeleton/boards)
```

| Layer | Module | Responsibility |
| --- | --- | --- |
| Compatibility | `compat.py` | Central tool/LVGL/color-depth matrix and version checks. |
| Backends | `squareline.py`, `guider.py`, `guider_export.py`, `lvglpro.py` | Tool discovery/export, home detection, include normalization, index image transcoding, `gui_home.h` (`GUI_UI_INIT()` + started-log line). |
| Resolution | `resolution.py`, `font_conv.py` | Shared canvas-to-display policy, GUI Guider/SquareLine scaling, custom font regeneration. |
| Audit | `audit.py` | Mechanical include/indexed-image fixes, LVGL 9 widget/layout/font audit → `sdkconfig.defaults` enables, UI asset size estimation and largest-asset breakdown. |
| Host/boards | `skeleton.py`, `boards.py`, `templates/` | Generate ESP-IDF host project from `examples/system/super` and copy `host_common/` (display/general-services glue) into the generated project; `BoardSpec` profiles, partitions, IDF chip/revision checks, build/flash. |
| Extensions | `pipeline.py`, `boards.py`, `cache.py` | `register_backend`/`register_board`, JSON profiles, export/runtime cache. |

The host app is identical for every backend: it starts common ESP-Brookesia
services/display and calls `GUI_UI_INIT()` under the LVGL lock (takeover UI
Launcher). Generated navigation, screens, components and animations run
natively; developer callbacks live in `ui_events.c` (SquareLine) or
`custom/custom.c` (GUI Guider).

## Backend notes

### SquareLine Studio

The repository commits the editable SquareLine Studio source project at
`examples/gui/squareline_launcher/squareline_project/` (`squareline_launcher.spj`,
Smart Gadget, editor 1.5.4, project LVGL 9.5, 16-bit) with its wrapper and
README. Exported `.c/.h` files are not committed: `./squareline.sh` or the CLI
runs SquareLine Studio batchmode export and generates local `squareline_ui/`
C/H plus the host project.

1. **Design/configure in SquareLine Studio 1.5.0–1.6.x** (verified 1.6.3):
   source project LVGL **9.2.2 or 9.5**, exported `ui.c` headers
   **9.1/9.2.2/9.5**, **16-bit** color (`info.depth=1`); edit
   `squareline_project/squareline_launcher.spj` or pass another `.spj`/exported
   `ui/` directory. `ui_init()` is auto-detected; `--home-screen` overrides
   home-screen detection and initialises a Temporary/non-persistent target
   screen before loading it.
2. **Convert via the bundled wrapper**:

   ```bash
   cd examples/gui/squareline_launcher
   ./squareline.sh                            # .spj -> local C/H -> build + flash
   NO_FLASH=1 ./squareline.sh                 # convert/build only
   ./squareline.sh path/to/project.spj        # another source project
   ./squareline.sh path/to/exported/ui        # already exported C/H tree
   ```

   The wrapper runs the shared importer: headless `-batchmode` export using
   local `SQUARELINE_STUDIO_BIN` / PATH / desktop entry / Downloads glob →
   `squareline_ui/` C/H (include normalization, I1/I8 images to RGB565A8,
   home/widget/font audit) → host skeleton; generated C/H stay local and
   git-ignored. Without the SquareLine binary, export manually and pass `ui/`.
3. **Generate C/H only via CLI**:

   ```bash
   python3 -m brookesia_gui_import --tool squareline \
       --example-dir examples/gui/squareline_launcher \
       examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
       --apply-kconfig
   ```

   The bundled example is the default for `--tool squareline`; for custom
   workspaces pass `--example-dir` or use `--init`.
4. **Resolution/runtime notes**:
   - the source canvas is 240×320 and stays native and centred on P4/S31 under
     `auto`; scale from `.spj` with `--resolution-policy auto|fill` (PNG scaling
     needs Pillow; custom `.fcfg` fonts need source fonts + `lv_font_conv`,
     reusable from GUI Guider 2.1), or use `--resolution-policy center`;
     exported C trees carry no canvas metadata and are imported as-is;
   - indexed I1/I8 images are transcoded to RGB565A8; expected boot log is
     `SquareLine UI started`; implement "Call function" actions in generated
     `squareline_ui/ui_events.c`; UI/fonts/images are compiled statically and
     take over the display (no filesystem asset loader). Trim assets or adjust
     partitions when too large.

Technical notes:

- `.spj` schema version tested with 1.6.3; headless `-batchmode` export uses
  `SQUARELINE_STUDIO_BIN` / PATH / desktop entry / Downloads glob.
- Custom fonts require `.fcfg` sources and `lv_font_conv` (bundled in GUI
  Guider 2.1 can be reused).

### NXP GUI Guider

GUI Guider has no dedicated example directory: generated files carry `NXP
Proprietary` headers and are never committed. Use the shared import pipeline
with a local export or source project:

1. **Design/export in GUI Guider 2.1.x** (verified 2.1.0-GA): use LVGL **9.4.x
   or 9.5** and **16-bit** color; canvas should match the target display
   (`1024×600` for P4X / `800×480` for S31). Run `Tool > Export Code` and keep
   the resulting `generated/` + `custom/` tree in a local directory outside the
   repository, e.g. `~/guider_exports/export_1024x600` (do not commit it).
2. **Scaffold a standalone workspace (recommended)**:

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

3. **Or use the CLI with an explicit workspace**:

   ```bash
   python3 -m brookesia_gui_import --tool guider \
       --example-dir ~/guider_work \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
   ```

   `--example-dir` or `--init` is required; the backend registers no default
   example directory and exits with guidance if neither is supplied. A
   positional path is accepted instead of `--project`.
4. **Resolution/headless notes**:
   - exported C trees cannot be rescaled; re-export at the target resolution,
     pass the `.guiguider` source project with `--resolution-policy auto|fill`
     (requires source PNGs), or use `--resolution-policy center` for a smaller
     canvas that fits;
   - headless project export is Linux-only and needs installed GUI Guider 2.1
     + Node.js: pass the `.guiguider` project file or directory to `--project`;
     the tool runs GUI Guider's own generator on a temporary copy. Without the
     IDE, use manual `Tool > Export Code` and pass that directory;
   - expected boot log is `GUI Guider UI started`; project callbacks belong in
     `custom/custom.c`; the backend defaults to `factory=15400K` /
     `littlefs_data=520K` partitions (override via board profile `partitions`).

Technical notes:

- GUI Guider 2.1.0 has no headless CLI; `guider_export.py` extracts and runs
  the installed generator (`/opt/GUIGuider/resources/app.asar`,
  `backend/uic/uic_generator.js`) with system Node, dropping `platform/` and
  using a pass-through astyle (bundled binary needs newer glibc).
- Export shape: `generated/` (`gui_guider.h`/`gg_utils.c`, `screens/gg_*.c`,
  `events/gg_event*.c`, `assets/...`) + `custom/`; `lv_conf.h`/`*.mk`
  simulator artifacts excluded. 2.1 events register inside `setup_ui()`;
  `gui_home.h` calls `setup_ui(&guider_ui)` then `custom_init(&guider_ui)`;
  `main/gui_home.c` defines `gg_ui_t guider_ui;` (referenced by `custom.c`).
- `gui_import_fit_screen()` is injected as runtime safety net for smaller
  exported canvases on larger panels.
- Project exports rewrite `ARGB8888` image configs to `RGB565A8` for the
  16-bit panel; `lv_conf.h` is excluded from the host build but inspected for
  color-depth validation when present.

### LVGL Pro Editor / generic LVGL C export

- Inputs: an LVGL Pro project folder (`project.xml`, `globals.xml`, screens/
  components/widgets and generated `*_gen.c/h`), or any generic LVGL C export
  directory following the same conventions (`<name>_init(const char *asset_path)`
  and/or `<screen>_create(void)`). Existing generated C is imported directly
  without requiring the CLI or a license; XML-only projects are generated with
  the installed `@lvgl/lvglpro` CLI (`LVGLPRO_BIN` or PATH, requires
  `lvglpro login` / `LVGLPRO_CLI_TOKEN`) and cached.
- Contract: calls `<project>_init("")`, selects the matching `project.xml`
  target with `<project>_set_target(...)` when available, auto-loads the home
  screen (`<screen>_create()`, or the global pointer for permanent screens)
  unless user init code already calls `lv_screen_load(...)`, and injects
  `gui_import_fit_screen()` for a smaller canvas centred on a larger panel.
  `--home-screen` overrides auto-detection.
- `screens/`, `components/`, `widgets/` (including custom C widget
  implementations and user `<project>.c`) are copied; simulator/build/tests
  directories are skipped. `lvgl/lvgl.h` and `lvgl/lvgl_private.h` includes are
  normalized. Widget/feature audit enables `LV_USE_OBJ_NAME`,
  `LV_USE_OBSERVER`, `LV_USE_FLOAT`, `LV_USE_TRANSLATION`, `LV_USE_TINY_TTF`
  and standard widgets/layouts automatically.
- Online Share / <https://viewer.lvgl.io/> projects use the same
  `project.xml` + `globals.xml` layout: download the folder, then pass it
  with `--tool lvglpro` (uses the CLI when XML-only) or export C in the
  Editor first.
- Declarative `gui_bindings.json` is not used for LVGL Pro (its native XML
  subjects/events and user C callbacks cover interactions); file-based assets
  are rejected—use compiled data assets (`<data>`, `as_file="false"`).

## Extension interfaces

Plugins are Python files/modules loaded via `--plugin <file.py|module>`; a
module may call `register_backend`/`register_board` at import time or from a
`register()` function.

```python
from brookesia_gui_import import BoardSpec, HostSpec, register_backend, register_board

def get_backend():
    return HostSpec(
        tool_name="my_tool", ui_dir_name="my_tool_ui",
        home_header_name="gui_home.h", init_macro="GUI_UI_INIT()",
        started_log="My Tool UI started", project_name="example_my_tool",
        pytest_name="pytest_my_tool.py", import_export=my_import_export,
        is_project=lambda p: (p / "project.mytool").exists(),
        export_project=my_export_project,   # optional contextmanager -> UI dir
        preflight=my_preflight,            # optional dict(notes=[])
    )

def register():
    register_backend("my_tool", get_backend, "my_tool_launcher")
    register_board(BoardSpec(name="my_panel", target="esp32p4", chip="ESP32-P4",
                             min_idf=(6, 0), lcd_width=1024, lcd_height=600))
```

The shared pipeline provides board/IDF/chip checks, skeleton generation,
audit, resource estimate, partitions, cache, build/flash and version checks;
a custom backend only needs to implement `import_export(source, dest,
home_header, ...) -> info` (write `gui_home.h` with `GUI_UI_INIT()` and
`GUI_UI_STARTED_LOG`) plus optional project/export callbacks.

## Verification, CI and container

- Unit tests: 97 tests covering compatibility checks, resolution policy,
  SquareLine/GUI Guider scalers, LVGL Pro project/export import, generic
  LVGL C export fallback, target/version/color-depth gates, CLI export
  integration, font regeneration integration, preflight, canvas detection,
  imported/exported color-depth checks, LVGL 9 widget/feature Kconfig audit,
  resource estimates, partitions, cache keys, board profiles, plugins, auto
  tool detection, declarative bindings and project scaffolding/config
  resolution.
- Integration regression: `test_integration.py` runs the CLI end-to-end on
  temporary synthetic minimal SquareLine and GUI Guider exports and the LVGL
  Pro project; it verifies the committed SquareLine source project exists,
  default example resolution for SquareLine, missing-workspace error for GUI
  Guider, generated host contracts (local `host_common`, resolvable component
  `override_path`s, generic pytest template, `--clean`) and scaffolds all three
  backends outside the repository including `repo_root` auto-resolution. No
  generated/exported C/H or conversion-generated host project is committed.
- Commands: `python3 -m unittest discover -s tools/gui_import/tests -v`,
  `python3 -m flake8 --config=.flake8 tools/gui_import/src tools/gui_import/tests`.
- CI: `.gitlab/ci/pre/check.yml` job `check_gui_import` runs tests + flake8 on
  `tools/gui_import/**` or `examples/gui/**` changes.
- Container: `tools/gui_import/Dockerfile` (Python + Node + Pillow +
  `lv_font_conv`). Build `docker build -t brookesia-gui-import -f
  tools/gui_import/Dockerfile .`; run with the repo mounted at `/work` and
  optional `/opt/GUIGuider` / SquareLine mounts, e.g.
  SquareLine (bundled source project; mount a local SquareLine Studio binary
  for `--check`/export):
  `docker run --rm -v "$PWD":/work -v "$HOME/Downloads/SquareLine_Studio_Linux_v1_6_3:/squareline:ro"
  -e SQUARELINE_STUDIO_BIN=/squareline/SquareLine_Studio.x86_64 brookesia-gui-import
  --check --tool squareline /work/examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj`.
  GUI Guider (local export mounted separately; `--example-dir` required):
  `docker run --rm -v "$PWD":/work -v /opt/GUIGuider:/opt/GUIGuider:ro
  -v "$HOME/guider_exports:/guider:ro" brookesia-gui-import --check --tool guider
  --example-dir /tmp/guider_work /guider/export_1024x600`.
  Build and container `--check` for SquareLine and GUI Guider were verified locally.
- Device verification: GUI Guider Smart Clock 2.1.0 exports (local exports, not
  committed) build/flash and boot cleanly full-screen on P4 (1024×600) and S31
  (800×480): `GUI Guider UI started`, no panic/assert; the bundled
  source project `examples/gui/squareline_launcher/squareline_project/`
  converted with SquareLine Studio 1.6.3 builds/flashes and boots cleanly on
  P4/S31 (`SquareLine UI started`, no panic/assert); SquareLine scaled export
  with regenerated custom font compiles cleanly.
  Scaffold + declarative bindings verified end-to-end: generated examples for
  all three backends built cleanly outside the repository (with `REPO_ROOT`), and the
  GUI Guider scaffold with event + time data binding flashed and booted cleanly
  on P4; SquareLine scaffold with bindings built cleanly.
  LVGL Pro exports: the real metronome_ui project (LVGL 9.5, custom C widget
  and compiled fonts/images) and the bundled `examples/gui/lvglpro_launcher`
  multi-target complex two-screen demo (Aurora Home + Analytics; hand-written
  native LVGL C example, not a raw LVGL Pro Editor export) build, flash and
  boot cleanly on P4X (1024×600) and S31 (800×480) (`LVGL Pro UI started`, no
  panic/assert); a temporary diagnostic timer confirmed P4/S31 target masks
  (2/4), home/analytics layouts fit 1024×600 and 800×480, controls/subjects
  (brightness, temperature, fan boost, scene presets) update and navigation
  works at runtime. On-site visual/touch confirmation remains a
  hardware-dependent manual check.

## Development

```bash
python3 -m unittest discover -s tools/gui_import/tests -v
python3 -m flake8 --config=.flake8 tools/gui_import/src tools/gui_import/tests
pre-commit run --all-files
```

## Troubleshooting

- **Version mismatch error**: align SquareLine to 1.5.0–1.6.x + LVGL
  9.2.2/9.5 projects (or 9.1/9.2/9.5 export headers) and 16-bit, GUI Guider to
  2.1.0-GA + LVGL 9.4/9.5 and 16-bit, or LVGL Pro to 9.4/9.5 and 16-bit, then
  re-export; or use `--allow-version-mismatch` for an experiment.
- **Tool not found**: set `SQUARELINE_STUDIO_BIN`, `GUIGUIDER_HOME`/install
  `/opt/GUIGuider`, `NODE`/PATH; fallback is manual `Tool > Export Code` and
  passing the exported directory.
- **Custom font scaling error**: provide `.fcfg` + source font; install
  `lv_font_conv` or GUI Guider 2.1 (bundled), or set `LV_FONT_CONV`; PNG
  scaling requires Pillow.
- **Exported directory resolution error**: pass the source project with
  `--project` so it can be exported at the target resolution; for a smaller
  canvas choose `--resolution-policy center`.
- **GUI Guider "no default example directory" error**: pass
  `--example-dir <workspace>` or create one with
  `--init <dir> --tool guider --project <export>`; no bundled GUI Guider
  example directory exists. SquareLine has the bundled source-project example;
  custom SquareLine workspaces can also use `--example-dir`/`--init`.
- **Partition error**: check generated resource estimate / app size report;
  trim images/fonts or set board profile `partitions`.
- **Stale cached export**: run with `--no-cache` or remove the cache directory.
