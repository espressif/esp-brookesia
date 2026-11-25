# ESP-Brookesia system examples

Index of the system examples. `super` is the complete product shell (launcher
with the built-in Settings/App Store/Files apps); `common`, `gsp_app` and
`perf_eval` hold shared resources, the GSP backend example and performance
evaluation. Device examples are verified on ESP32-P4X-Function-EV (1024×600) and
ESP32-S31-Korvo1 (800×480) unless noted.

## Verified default launcher (ESP32-P4X)

`super` on `esp32_p4x_function_ev` installs the shell and the built-in apps and
brings the shell to the foreground:

```text
I SysCore: : Native app installed: id(1), manifest(brookesia.system.super.shell)
I SysCore: : Native app installed: id(2), manifest(brookesia.general.app_store)
I SysCore: : Native app installed: id(3), manifest(brookesia.general.files)
I SysCore: : Native app installed: id(4), manifest(brookesia.general.settings)
I SysSuper: : Super foreground app: id(1), name(Shell)
I SysCore: : App started: id(1), manifest(brookesia.system.super.shell), total_ms(1220)
```

The launcher shows the Settings/App Store/Files icons; tapping a tile starts the
app and the shell restores when it exits (the “pure native desktop” shell and
the “File mix” Files app are both installed through the same descriptor).

## JSON UI codegen samples

The JSON → IR → C emitter and its samples live in `tools/jsonui_codegen/samples`
(`hello`, `free_layout`, `form`, `list`, `widgets`, `image`, `mixed`, `font`,
`keyboard_layout`, `component_gallery`). Every output contains
`jsonui_app_facade.h/.c`, so a device project switches documents with
`-DJSONUI_DOC=<repo>/tools/jsonui_codegen/samples/<sample>/root.json` without
changing `main.cpp`.

The `font` sample (one TTF at 16/28) is AOT/nm and device verified; its runtime
golden needs a Storage service. `imageSet` PNG files are decoded by the codegen
into `jsonui_image_<id>` (`lv_image_dsc_t`) with no hand-written descriptor; the
runtime golden for image pages needs a Display service. The `keyboard_layout`
sample covers custom layouts, `keyStyleRefs` and image keys with icon fallback;
it compiles in the golden harness and is covered by `keyboard_image_test`
(runtime-side golden comparison needs the Display service to decode PNGs).

## Shared tools and docs

- `tools/jsonui_codegen` — JSON → IR → C emitter (Python stdlib only), samples
  and the native-project exporter (`templates/device_idf` device scaffold).
- `tools/golden` — runtime vs AOT object-tree/framebuffer golden, `nm` ban and
  the one-shot `run_all_gates.py`.
- `docs/开源GUI方案/JSON-GUI技术栈/` — spec, implementation baseline, IApp
  porting checklist and release checklist.
- `.github/workflows/jsonui-aot-host.yml` — host gate CI (LVGL 9.5 + Boost).

## Build (device)

```bash
. ~/sdk/code/open_source_release/esp-idf/export.sh
cd examples/system/super
idf.py gen-bmgr-config -b esp32_p4x_function_ev

idf.py -DIDF_TARGET=esp32p4 \
  -DSDKCONFIG_DEFAULTS="components/gen_bmgr_codes/board_manager.defaults;sdkconfig.defaults;sdkconfig.defaults.esp32p4;sdkconfig.ci.board.esp32_p4x_function_ev" \
  build

idf.py -p /dev/ttyACM1 flash monitor
```

See the `super` README for board selection, console/host-control port pairing
and build-performance tuning.

## Verification

```bash
python3 tools/golden/run_all_gates.py
```

See `docs/开源GUI方案/JSON-GUI技术栈/发布检查表.md` for the release gate list.
