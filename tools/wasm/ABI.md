# P3 wasm kernel ABI (v1)

The browser shell talks to the preview kernel only through the functions in
`jsonui_wasm_api.h`. Treat that header and this document as the ABI contract:
renaming a function, changing an argument/return type, or changing ownership
requires a `JSONUI_WASM_ABI_VERSION` bump.

## Version and compatibility

- `jsonui_wasm_abi_version()` returns `1`.
- `web/main.js` refuses to run when the value is not `1` and exposes the checked
  adapter as `window.JsonUiKernel`.
- The kernel and JS shell are built from the same tree; the version check is for
  stale artifacts and future embedders.

## Functions

| Function | Contract |
|---|---|
| `abi_version` | `uint32_t`; must equal `1`. |
| `init` | Creates the LVGL display/framebuffer; returns 1. |
| `frame` | Runs one LVGL timer cycle; returns 1 if the sampled CRC changed. |
| `buffer/width/height` | RGB565 framebuffer view; valid until the next display resize. |
| `input_pointer` | Queue pointer event; `pressed=1` while down; runtime pixels. |
| `input_key` | Queue keypad event; `LV_KEY_*` or Unicode code point. |
| `input_scroll` | Scroll nearest scrollable object under the last pointer. |
| `input_reset` | Drop queued input and release pointer state. |
| `runtime_register_font` | Queue a MEMFS fontSet path; returns 1 when queued. |
| `runtime_register_theme` | Queue a MEMFS theme path + id; loads/activates before the next document load. |
| `runtime_load` | Load a file-backed document from MEMFS; 1 on success. |
| `runtime_load_json` | Load an in-memory document with a MEMFS `base_dir`; 1 on success. |
| `runtime_dump` | Return a `malloc`'d tree JSON; caller must `free()`. |
| `runtime_active_screen` | Return a `malloc`'d current-screen string for the first running screen flow declared by the document (e.g. `list_detail`); `""` when the document declares no flow, NULL when nothing is mounted. Read-only kernel flow state; caller must `free()`. |
| `runtime_binding_subjects` | Return a `malloc`'d `jsonui-binding-subjects/1` object; caller must `free()`. |
| `runtime_set_binding` | Apply a value to every view bound to `key`; returns the number of updated views (0 = unknown key / no document). |
| `runtime_register_i18n` | Register the document's i18n sidecar JSON and bind the mounted views; 1 on success. |
| `runtime_set_language` | Switch the resolver language and refresh bound views in place; returns the refreshed count (0 = unknown language / no table). |
| `runtime_i18n_state` | Return a `malloc`'d `jsonui-i18n-state/1` object; caller must `free()`. |
| `bench` | Run the runtime-caliber bench on a document text; returns a `malloc`'d `jsonui-bench/1` report; caller must `free()`. The last iteration stays mounted. |
| `last_error` | Kernel-owned string valid until the next load; NULL on success. |

### Screen flow state

`runtime_active_screen` is additive to ABI v1. The kernel starts the flows the
document declares at load time — exactly what the device app manager does at
prepare time (`start_screen_flow`) — so a preview replays the same screen flow
the device would. The shared C++ runtime routes every action used by a flow's
transitions to `Runtime::trigger_screen_flow` when the flow is started (the
same binding the generated AOT code emits via `jsonui_screen_bind_action`),
which is what makes clicking a `clicked` view switch screens in the preview.
The function reports the **current screen of the first running flow** — for a
`screenFlow` whose `screens` are viewScreen ids (the schema convention), this
is the active `viewScreen` id. `""` means the document declares no flow;
`NULL` means nothing is mounted. The replay gate reads it instead of any
client-side screen switching.

### Live data bindings

`runtime_binding_subjects` is additive to ABI v1 (no signature or ownership
break, so the version stays `1`). It reflects the **loaded document's expanded
view tree** (template refs already expanded by the parser) and returns `NULL`
when no document is mounted:

```json
{
  "schema": "jsonui-binding-subjects/1",
  "screen": "form",
  "subjects": [
    {
      "key": "heading_text",
      "paths": ["/form/card/heading"],
      "fields": ["labelProps.text"]
    }
  ]
}
```

Paths follow the runtime convention `/<screen_id>/<node_id>/...`; for views
inside a `templateRef` instance they address the **instance's** inner node
(e.g. `/component_label/instance_label`). Subject value types are **not** part
of the ABI: the editor derives them from the same
`rules.bindings` table as the emitter (`RULES_INSPECTOR_FIELDS.bindings`), so
`int` subjects are validated before a call is made. `runtime_set_binding` feeds
`Runtime::set_binding_values`, i.e. the same binding store the AOT subject API
uses; it pumps the backend before returning so the next `runtime_dump` and
framebuffer already show the new value. Values are strings for both `int` and
`string` subjects.

Both functions are listed in `CMakeLists.txt`'s `EXPORTED_FUNCTIONS`; the JS
adapter degrades to "live preview needs a rebuilt wasm kernel" when a stale
kernel lacks them.

### Runtime i18n

These three functions are also additive to ABI v1. They reproduce the **device
semantics** of the generated AOT pair `jsonui_i18n_bind` / `jsonui_i18n_refresh`:
the mounted document keeps its original strings, the original text is the
resolver key, and a language switch only re-applies resolved values to the
bound LVGL views. No document reload and no client-side text rewriting.

`runtime_register_i18n` must be called **after** a successful load (a load
resets the table and the bindings, since the old LVGL objects are destroyed).
It accepts the same `root.aot.json` structure codegen consumes:

```json
{
  "i18n": {
    "default": "en",
    "languages": ["en", "zh_CN"],
    "texts": { "Hello S31!": { "en": "Hello S31!", "zh_CN": "你好 S31!" } }
  }
}
```

Views are bound when their current text (or a textarea's placeholder) is a
table key, covering labels, checkboxes, textareas and placeholders -- the same
targets as `jsonui_i18n.c`. The resolver tries the current language, then the
table default, then returns the key itself. `runtime_set_language` rejects a
language absent from the table (matching the generated `hello_set_language`)
and returns 0 without changing anything. `runtime_i18n_state` reports
`active`, `default`, `current`, `languages`, `keys` and `bindings` for gates.

The editor's `i18n-runtime.js` mirrors the same fallback order, and keeps a
client-side `translateDocument` fallback for a stale kernel. The
`--layers i18n-live` gate asserts language switching, unknown-language
rejection, the empty-table case and, critically, that **no document load**
happens during a switch.

## Ownership and lifetime

- The kernel owns the framebuffer, runtime, display, and input devices.
- `runtime_dump`, `runtime_active_screen`, `runtime_binding_subjects`, `runtime_i18n_state` and `bench`
  transfer ownership of their returned strings to the caller.
- `last_error` is borrowed; copy it before the next load if needed.
- A load replaces the previous runtime and resets queued input. FontSet paths
  queued with `runtime_register_font` are re-applied to each new runtime.
- A load also resets the cached document text / `DocumentId` used by the live
  binding functions and clears the i18n table plus its view bindings; values
  applied with `runtime_set_binding` and the active language do not survive a
  document reload (the editor re-applies them explicitly after loading).

## Threading and environment

- Calls are made on the browser main thread; the wasm build uses the platform
  pthread/event-loop shims. Do not call the kernel concurrently from multiple JS
  contexts.
- The document/environment string uses `width=..,height=..,density=..,
  font_scale=..,language=..,theme=..`; `runtime_load` resolves relative assets
  from the document's MEMFS directory.

## Files and assets

- JS stages documents/assets under `/littlefs/...` before `runtime_load`.
- `fontSet.json` is registered through `runtime_register_font`; it is not a
  document `assets` entry per the upstream schema.
- `imageSet` and other document resources resolve relative to the document path;
  the same paths are used by host/device builds.
