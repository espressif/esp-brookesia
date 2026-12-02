# JSON UI AOT code generator

Compiles esp-brookesia JSON UI documents into plain LVGL native C. The generated
code contains no JSON parser, no `Document`, and no `IBackend` usage at runtime.

## Pipeline

```text
root.json (+ theme/fontSet/imageSet)
  │  jsonui_ir_dump (host, reuses upstream parser + validator + Runtime)
  ▼
ir.json                     authoritative resolved IR
  │  jsonui_codegen (Python 3, stdlib only) + rules/rules.json
  ▼
jsonui_<doc>_pages.c/.h      <screen>_page_create(lv_obj_t *parent)
jsonui_<doc>_init.c          <doc>_init(asset_path)  (fonts → images → subjects → screens)
jsonui_<doc>_flows.c         <doc>_flow_<flow>_<action>()
jsonui_<doc>_images.c        imageSet PNG → jsonui_image_<id> (lv_image_dsc_t)
jsonui_app_facade.c/.h       document-name-independent app entry points
ui_handlers.c/.h             jsonui_app_on_action() extension point (generated once)
file_list_gen.cmake          source list for CMake
component_lib_list_gen.cmake component dependency list
```

The IR is produced by the upstream C++ parser and `gui::Runtime`, so style refs,
themes, templates, variants, constants and expressions are resolved by the same
code that renders mode A. The Python stage only maps the resolved IR to LVGL calls.

## Requirements

| Component | Notes |
|---|---|
| Python ≥ 3.8 | stdlib only (`argparse`, `json`, `subprocess`, `unittest`). Pillow is optional and only used to convert JPEG or incompatible PNG fills during `import-figma`; without it those assets are reported by id. The default tests skip the conversion and still cover the missing-Pillow error. |
| C++23 compiler | GCC ≥ 12; this repo was verified with `g++-13` |
| Boost ≥ 1.75 with `json` | verified with `/opt/boost-1.87` |
| LVGL 9.5 | only needed to compile/run the generated code, not to generate it |

## Build the host IR dumper

```bash
cmake -S tools/jsonui_codegen/host -B build/tools/jsonui_codegen_host \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=gcc-13 -DCMAKE_CXX_COMPILER=g++-13 \
  -DBOOST_ROOT=/opt/boost-1.87 -DBoost_ROOT=/opt/boost-1.87 \
  -DCMAKE_PREFIX_PATH=/opt/boost-1.87 -DBoost_NO_SYSTEM_PATHS=ON
cmake --build build/tools/jsonui_codegen_host -j6
```

## Usage

```bash
# Dump the authoritative IR only
python3 -m jsonui_codegen ir \
  --doc tools/jsonui_codegen/samples/hello/root.json \
  --out build/tools/ir/hello.json \
  --ir-dump build/tools/jsonui_codegen_host/jsonui_ir_dump

# Dump + emit C
PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen build \
  --doc tools/jsonui_codegen/samples/hello/root.json \
  --out build/generated/hello \
  --name hello \
  --ir-dump build/tools/jsonui_codegen_host/jsonui_ir_dump

# Emit from an existing ir.json
python3 -m jsonui_codegen emit --ir build/generated/hello/ir.json --out build/generated/hello --name hello

# Validate an IR
python3 -m jsonui_codegen verify --ir build/generated/hello/ir.json

# Export a complete native project (generated C + IApp + host/IDF scaffolding)
PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen export \
  --doc tools/jsonui_codegen/samples/hello/root.json \
  --out build/export/hello \
  --name hello
```

`export` writes `generated/` (AOT C + `file_list_gen.cmake`), `idf/` (IApp shell,
ESP-IDF CMake, board-manager/partition/littlefs scaffolding, generated C
wired in), `host/` (fast smoke target), and `README.md`. The generated IDF
project uses relative `override_path` entries back to this checkout; run the
board-manager step before the first build:

```bash
source <esp-idf>/export.sh   # ESP-IDF 6.x
cd build/export/hello/idf
idf.py gen-bmgr-config -b esp32_p4x_function_ev
idf.py build
```

For S31 (Korvo1, `esp32s31` target):

```bash
PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen export \
  --doc tools/jsonui_codegen/samples/hello/root.json \
  --out build/export/hello_s31 --name hello_s31 \
  --board esp32_s31_korvo1 --force
cd build/export/hello_s31 && ./build.sh
PORT=/dev/ttyUSB0 ./flash.sh
```

The generated `build.sh` runs `gen-bmgr-config` once, then `idf.py build`;
`flash.sh` uses `PORT` when set.

The export command accepts `--board`, `--env`, `--font-set`, `--theme`,
`--image-set`, and `--repo-root`; `--force` regenerates the project while
preserving `user/`.

## User hooks

`export` writes `user/app_hooks.h` / `user/app_hooks.cpp`. The generated IApp
calls `app_hooks_init()`, `app_hooks_started()`, `app_hooks_action(action,
target)`, and `app_hooks_stop()`; `generated/ui_handlers.c` forwards actions to
the same hook. `--force` regenerates everything except `user/`, so application
code survives re-export.

Both hook files carry a `/* jsonui:user-hooks-begin */` … `/* jsonui:user-hooks-end */`
region. On re-export, user implementations inside that region are kept
byte-for-byte and only **new** hook signatures/declarations introduced by a
newer template are appended. Files from older exports without the markers are
never rewritten. `user/upgrade-report.json` records one deterministic entry per
file (`added` / `unchanged` / `preserved` / `merged` / `extra`), plus
`added_hooks` and `preserved_hooks` for a merge; a legacy file carries a
`reason`. This is a bounded hook-level merge — no C++ AST or conflict markers.

## Export gate

`check_export.py` is the batch export gate used by CI:

```bash
python3 tools/jsonui_codegen/check_export.py \
  --samples hello,form,list,widgets,mixed \
  --cc gcc-13 --cxx g++-13 --boost-root /opt/boost-1.87 \
  --lvgl-dir "$HOME/sdk/code/open_source_release/code/esp-brookesia-toolkit/simulator/components/lvgl" \
  --lv-conf tools/golden/host/lv_conf.h
```

It exports each sample, compares `generated/` against a direct
`jsonui_codegen build` (except the export-only `ui_handlers.c`), builds/runs the
exported host target, builds/runs data-driven interaction scenarios for
`hello`, `form`, `list` and `widgets`, and checks the linked binary with
`check_no_runtime_symbols.py --elf`. Add `--run-a-b` to run the host A/B golden
first; CI runs it through `run_all_gates.py` and then runs this gate.

The web editor now records `recording.json`, replays it in the browser, exports
a store-only project zip, edits component `<api>` parameters, creates/renames/
deletes assets, and provides Inspector locate.

## Interaction scenarios

A sample can define `interactions.json` next to `root.json`. `export` compiles
it into `host/interaction_scenarios.h`; the generated host target then executes
the steps through the real hook path. The same header and a dedicated
`idf/main/interaction_test.cpp` are also emitted for the device-side test
firmware. The minimal schema is:

```json
{
  "version": "interaction-scenario/1",
  "sample": "hello",
  "steps": [
    { "type": "click", "label": "Click" },
    { "type": "expectAction", "action": "hello_clicked" }
  ]
}
```

Supported steps are `click`, `expectScreen`, `expectLabel`, `expectAction`,
`screenshot`, and `wait`. `click` and `expectLabel` accept an optional `screen`;
`wait` uses `ms`. The web editor can also record `recording.json` in the same
step schema; `export` accepts it as a fallback when `interactions.json` is
absent.

For a device run:

```bash
./build-interaction.sh
PORT=/dev/ttyUSB0 ./flash-interaction.sh
PORT=/dev/ttyUSB0 ./monitor-interaction.sh
```

A successful device run logs `INTERACTION_PASS`.

`--env "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"`
selects the target environment. dp/sp values are resolved while dumping, so the
generated C is target-specific (the E3 multi-target baseline).

Optional assets: `--theme <theme.json>`, `--font-set <fontSet.json>`,
`--image-set <imageSet.json>`.

## Components and template library

Reusable UI is built from the platform's native mechanisms — no bespoke
component format:

- **viewTemplate**: define a parametric template once (assets/template
  document) and instantiate it with `templateRef`; parameters resolve through
  the template's argument scope, exactly like the upstream runtime.
- **Component `<api>`**: a template declares its `<api>` surface (name/path/
  field/default); the preview editor renders a matching parameter form and the
  codegen expands the same values, so editor edits and generated C stay in
  lockstep.
- **interactionTemplate**: shared event/effect bundles reusable across views.
- **Library layout**: put shared templates/components in a `templates/` asset
  directory next to the document; the preview editor's asset panel creates,
  renames and deletes them (viewTemplate references stay in sync), and
  `jsonui.schema.json` drives validation.

The preview editor (tools/wasm/web) exposes these through the asset panel and
the component parameter form; the exporter (see below) carries them into
native projects unchanged.

## Samples

| Sample | Covers |
|---|---|
| `hello` | screen/container/label/button, clicked action |
| `free_layout` | absolute placement, nested container, button/slider/switch/checkbox |
| `form` | constant/styleSet/textInput/slider/switch, keyboard (default layout + targetTextInput), bindings, setProperties |
| `list` | two screens + screenFlow (`open_detail` / `go_back`) |
| `widgets` | table/line/canvas/arc/progressBar/checkbox/dropdown |
| `image` | imageSet PNG → generated `lv_image_dsc_t`; AOT/nm/device (runtime golden needs a Display service) |
| `font` | file fontSet (one TTF, 16/28) — multi-size registration; AOT/nm/device (runtime golden needs a Storage service) |
| `mixed` | JSON AOT page + native page in one ScreenManager (B2) |

Every output also contains `jsonui_app_facade.h/.c` with
`jsonui_app_facade_init()` / `jsonui_app_facade_screen()`, so the ESP-IDF
examples switch documents with `-DJSONUI_DOC=...` without changing `main.cpp`.

## Supported subset (v1)

| Layer | Supported |
|---|---|
| Views | 18 类（rules.json `views`）：screen, container, label, button, image, textInput, slider, switch, checkbox, dropdown, progressBar, spinner, arc, line, table, canvas, keyboard（含自定义布局）, frameView |
| Styles | colors, gradients direction, border, radius, padding, margin, shadow, opacity, line, image recolor/opacity, font/fontSize, textAlign, arc width/opacity/rounded, clipCorner |
| Layout | none / flex / grid |
| Placement | flow / absolute / relative (including `relativeTo`), grid cells, flexGrow, aspectRatio |
| Interaction | events + effects (`emitAction`, `setProperty`/`setProperties`, `startAnimation`/`stopAnimation`), bindings (text/value/checked/selected/hidden/disabled), screen flows |
| Assets | file fonts (tiny_ttf/FreeType), imageSet PNG → generated `lv_image_dsc_t` |
| Range | `rangeProps.step`: LVGL 9.5 widgets have no native step; runtime (gui_lvgl) and AOT both snap `LV_EVENT_VALUE_CHANGED` to the min grid (round half-up, clamped to `[min, max]`); programmatic sets intentionally do not snap; the AOT `rangeProps.step` binding stays `E030` |

Fail-fast (compile-time errors, never silent degradation):

| Code | Meaning |
|---|---|
| E010 | unsupported view type |
| E011 | `frameView.autoRegisterOutput=false` not supported in v1 (`true` is supported) |
| E012 | unsupported custom keyboard mode |
| E013 | image source not resolved |
| E020 | malformed relative event target (`./child` itself is supported) |
| E055 | `rangeProps.step < 1` (step must be a positive integer) |
| E021/E022 | unknown animation id |
| E030/E031 | unsupported/conflicting binding |
| E040–E078 | unsupported enum/property/command value |

## rules.json

`rules/rules.json` is the single property→LVGL table. The emitter reads `views`
(create functions); the `properties`, `events` and `animations` blocks document
the behaviour implemented by `emit_style.py` / `emit_events.py`. The `bindings`
block maps each bindable field to its generated C call and subject type:
`emit_bindings.py`, `ir.collect_binding_types()` and the browser Inspector's
binding field list all read it. Unsupported fields fail with `E030`, and a
subject key used with two different types fails with `E031`. When the upstream
`gui_lvgl` backend changes, update this table and add a golden case.

The generated `tools/wasm/web/inspector-fields.generated.js` and
`tools/wasm/web/jsonui.schema.json` are derived from the same rules table;
`test_inspector_schema.py` asserts the staged copies are byte-identical to the
generator output, so rules changes must be restaged
(`jsonui_codegen inspector-fields` / `doc-schema`).

The browser Inspector also offers a **live bindings** panel (declaration side
plus live values). The wasm kernel reports the mounted document's subject keys
with their absolute view paths (`jsonui-binding-subjects/1`), while the editor
derives `int`/`string` validation from `rules.bindings`; applying a value calls
`Runtime::set_binding_values` so the LVGL tree updates without a reload.
See `tools/wasm/ABI.md` and `tools/verification/README.md` (`--layers
binding-live`). The wasm kernel must be rebuilt when the ABI is extended.

The same applies to **i18n**: `i18n_plan()` emits the table used by the
generated `jsonui_i18n_bind` / `jsonui_i18n_refresh` pair, and the wasm preview
now registers that sidecar and refreshes bound views at runtime instead of
rewriting the document in JavaScript. `i18n-runtime.js` mirrors the kernel's
language fallback order; a stale kernel falls back to the old client-side
translation. Verified by `--layers i18n-live`.

## Known v1 limitations

These are deliberate v1 boundaries, all fail-fast or documented:

- `frameView` creates an `lv_image` and registers a frame source through the
  AOT frame sink. `autoRegisterOutput` is required (v1); `colorFormat` supports
  `RGB565` / `RGB888`. The output name defaults to the absolute node path.
- `keyboard` supports the default LVGL layout and custom `layouts` /
  `keyStyles` / `keyStyleRefs` / `allowedModes` / `iconSize`, together with
  `mode` / `popovers` / `targetTextInput` and the `valueChanged` / `ready` /
  `cancel` events. Custom roles (`mode`, `ok`, `cancel`, `backspace`, `left`,
  `right`, `space`), per-key styles and image keys are resolved into static
  maps and drawn by the AOT runtime.
- File fonts are registered per `(id, size)`; the font file is shipped at the asset root and registered by basename (v1). The runtime golden for a file-font page needs a Storage service; the AOT/nm/device paths use the generated registrations.
- `imageSet` PNG assets are decoded by the stdlib emitter into
  `jsonui_image_<id>` (`lv_image_dsc_t`, RGB565 or ARGB8888). Non-interlaced
  8-bit PNG is supported; JPEG fails fast (convert to PNG, or use the upstream
  image_pack for GUI packages). The runtime golden for an image page needs a
  Display service to decode the file; the AOT/nm/device paths use the generated C.
- `line` points and `canvas` draw buffers are allocated per page instance and
  freed through the view registry (`jsonui_registry_add_alloc`); multiple
  instances of the same page are supported.
- Event targets support `self`, absolute paths and `./child` relative to the
event source node (the emitter resolves it to the absolute view path).
- `require_valid_press` is enforced: a click after press-lost does not emit the
  guarded action.
- AOT extensions: put `aot` on a `viewScreen` asset, or use `<doc>.aot.json`
  / `<screen_id>.aot.json`; `prewarm: true` is written to the generated screen
  descriptor and drives `ScreenManager` prewarm. `stage` emits the resumable
  `*_page_create_begin/step/finish` API and the descriptor interval/budget.
  `preload` supports `eager` / `lazy` / `ondemand` (default `lazy`); eager
  resources register in `*_init`, lazy resources register on first lookup, and
  ondemand resources register through `<doc>_resource_load(id)`.
  `i18n` emits a per-document text table and `<doc>_set_language()`; bound
  labels/checkbox/textarea text refreshes through the AOT i18n runtime.
- The target environment is fixed at dump time. Use
  `build --target name=width=...,...` to emit one output set per target under
  `<out>/<name>` (for example portrait variants or per-language i18n sets) and
  select the set at build time.

## Tests

```bash
python3 -m unittest discover -s tools/jsonui_codegen/tests -v
```

See `tools/golden/README.md` for the runtime-vs-AOT golden comparison.
