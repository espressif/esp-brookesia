# Brookesia JSON UI `0.1.1` Generator Interface Reference

Reference specification for tools and native C/C++ code generators consuming packages exported by `@brookesia/ui-studio`.

## 1. Authoritative C++ Parser and Validator

The canonical parser, validator, and LVGL mapping live in the `esp-brookesia` repository root:

| Path (under `esp-brookesia` root)                                          | Responsibility                                                                                                                                                                           |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gui/brookesia_gui_interface/include/brookesia/gui_interface/document.hpp` | `CURRENT_DOCUMENT_VERSION = "0.1.1"`, AST types (`Document`, `Node`, `Style`, `Layout`, `Placement`, props, `EventBinding`, `Animation`, `ScreenFlow`)                                   |
| `gui/brookesia_gui_interface/include/brookesia/gui_interface/enums.hpp`    | Legal enum values (`NodeType`, `LayoutType`, `PlacementMode`, `SizeMode`, `FlexFlow`, `Align`, `TextAlign`, `PlacementAlign`, `EventType`, `EventEffectType`, `Animation*`, `MountMode`) |
| `gui/brookesia_gui_interface/src/parser*.cpp`                              | JSON-to-`Document` expansion (`variants[]`, `constants`, `${expr(...)}`, `styleRefs`, `interactionRefs`, `viewTemplate`/`templateRef`/`slot`/`overrides`, `dp`/`sp` scaling)             |
| `gui/brookesia_gui_interface/src/validator.cpp`                            | Whitelist and semantic validation (`validate_document`)                                                                                                                                  |
| `gui/brookesia_gui_lvgl/src/*.cpp`                                         | LVGL backend mapping                                                                                                                                                                     |

If the generator is implemented in C++ or embeds a C++ frontend, linking `brookesia_gui_interface` on host and calling `gui::parse_document_file(root_json_path, env)` + `gui::validate_document(doc)` avoids reimplementing expression evaluation, template expansion, and unit scaling.

## 2. Package Boundary and Directory Layout

UI Studio exports two directory/ZIP layouts:

1. **Runtime-only** (`golden-climate-hub-runtime.zip` or `golden-climate-hub/runtime/`):

```text
<package_root>/
├── root.json                      # Entry manifest (version: "0.1.1", assets: [...])
├── constants/*.json               # type: "constant", data: { ... }
├── styles/*.json                  # type: "styleSet", styles: { "<name>": StyleSet }
├── templates/*.json               # type: "viewTemplate", id, node (no id on root node)
├── screens/*.json                 # type: "viewScreen", id, mountMode?, layout, placement, style, children
├── flows/*.json                   # type: "screenFlow", id, screens, initial, transitions
└── images/
    ├── index.json                 # type: "imageSet", images: [{ id, src, width, height, preload }]
    └── *.png                      # Non-interlaced 8-bit PNG assets
```

2. **Full Studio project** (`golden-climate-hub-full.zip` or `golden-climate-hub/`):
   - `runtime/**`: identical to the runtime-only layout above.
   - `studio.meta.json`: editor-only sidecar metadata (`schemaVersion`, `projectName`, `canvasResolution`, `screenShape`, `viewport`, `guides`, `nodes[path]`, `bindingFormats[nodePath]`).

Boundary rules:

- Code generators read `runtime/` (starting from `root.json`) and ignore `studio.meta.json`.
- Editor metadata (including `bindingFormats` prefix/suffix display helpers) is never written into `runtime/**/*.json`.
- Pre-existing `*.aot.json` sidecar files (`root.aot.json`, `screens/*.aot.json`) and unrecognized custom JSON keys are preserved on import/export.

## 3. Sample Fixture

`tools/ui_studio/handoff/golden-climate-hub/runtime/` (and `golden-climate-hub-runtime.zip`) contains a multi-screen fixture exercising the main V1 features:

| Feature                                                  | Location in Fixture                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Document manifest (`0.1.1`)                              | `runtime/root.json`                                                                                                      |
| Constant tokens (`${constant.*}`)                        | `runtime/constants/default.json`                                                                                         |
| Named `styleSet` + `stateStyles` (`pressed`, `checked`)  | `runtime/styles/hub.json`                                                                                                |
| `viewTemplate` (`metric_tile`)                           | `runtime/templates/metric_tile.json`                                                                                     |
| `templateRef` + nested `overrides`                       | `runtime/screens/climate_hub.json` (`humidity_tile`, `aqi_tile`, `power_tile`)                                           |
| Hybrid `flex` and `relative` placement                   | `runtime/screens/climate_hub.json`                                                                                       |
| `arc` with `partStyles.indicator` gradient & `knob`      | `runtime/screens/climate_hub.json` (`temp_arc`)                                                                          |
| `slider` with `partStyles.indicator` gradient & `knob`   | `runtime/screens/climate_hub.json` (`fan_slider`)                                                                        |
| `switch` with `partStyles.indicator.stateStyles.checked` | `runtime/screens/climate_hub.json` (`eco_toggle`)                                                                        |
| `bindings` (`labelProps.text`, `rangeProps.value`)       | `runtime/screens/climate_hub.json`                                                                                       |
| Free absolute layout (`layout.type: "none"`)             | `runtime/screens/freeform_canvas.json`                                                                                   |
| `imageSet` + PNG asset + `image` widget                  | `runtime/images/index.json`, `runtime/images/studio_placeholder.png`, `runtime/screens/freeform_canvas.json` (`image_1`) |
| Dynamic screen (`mountMode: "dynamic"`) & `screenFlow`   | `runtime/screens/scene_settings.json`, `runtime/flows/main.json`                                                         |

## 4. Schema Rules (`0.1.1`)

### 4.1 Node Types and Typed Props

All node `type` values use `camelCase`.

| `Node.type`   | Allowed Props Object                                                                                                        | Notes                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `container`   | —                                                                                                                           | Supports `layout`, `placement`, `style`, `children`                           |
| `label`       | `labelProps` (`text`)                                                                                                       | Supports `style.font`, `style.fontSize`, `style.textColor`, `style.textAlign` |
| `button`      | —                                                                                                                           | Must not contain `labelProps`; button text belongs in a child `label` node    |
| `image`       | `imageProps` (`src`, `innerAlign`, `recolor`, `recolorOpacity`, `angle`, `offsetX`, `offsetY`, `zoom`, `pivotX`, `pivotY`)  | `src` uses `"${image.<id>}"`                                                  |
| `slider`      | `rangeProps` (`min`, `max`, `value`, `step`)                                                                                | Supports `partStyles.indicator`, `partStyles.knob`; requires `step >= 1`      |
| `progressBar` | `rangeProps`                                                                                                                | Supports `partStyles.indicator`; requires `step >= 1`                         |
| `arc`         | `rangeProps`                                                                                                                | Supports `style.arc*` fields and `partStyles.indicator` / `partStyles.knob`   |
| `switch`      | `toggleProps` (`checked`)                                                                                                   | Supports `partStyles.indicator.stateStyles.checked`                           |
| `checkbox`    | `labelProps` + `toggleProps`                                                                                                | Both allowed on `checkbox`                                                    |
| `textInput`   | `textInputProps` (`text`, `placeholder`, `password`, `multiline`, `maxLength`)                                              | —                                                                             |
| `dropdown`    | `dropdownProps` (`options`, `selectedIndex`)                                                                                | —                                                                             |
| `spinner`     | —                                                                                                                           | Uses `arc*` style fields on `main` and `partStyles.indicator`                 |
| `line`        | `lineProps` (`points: [{x, y}]`)                                                                                            | Uses `style.lineColor`, `style.lineWidth`                                     |
| `table`       | `tableProps` (`rows`, `columns`, `cells: [{row, column, text}]`)                                                            | —                                                                             |
| `keyboard`    | `keyboardProps` (`mode`, `popovers`, `iconSize`, `targetTextInput`, `allowedModes`, `layouts`, `keyStyles`, `keyStyleRefs`) | —                                                                             |
| `canvas`      | `canvasProps` (`commands`)                                                                                                  | `gui_lvgl` 0.1.1 renders `"fill"` and `"pixel"` commands                      |
| `frameView`   | `frameViewProps` (`autoRegisterOutput`, `outputName`, `colorFormat`)                                                        | `RGB565` / `RGB888`; requires `autoRegisterOutput !== false`                  |

Widgets also support `commonProps`, `styleRefs`, `interactionRefs`, `events`, `animations`, `bindings`, and `children`.

### 4.2 Units and Resource References

- Units:
  - number: literal `px` (not multiplied by `density`)
  - `"Ndp"`: `round(N * Environment.density)`
  - `"Nsp"`: `round(N * Environment.density * Environment.font_scale)`
  - `"N%"`: percentage / grid weight
  - `"match"` / `"wrap"`: `LV_PCT(100)` / `LV_SIZE_CONTENT`
- Namespaced references:
  - `"${constant.<path>}"`
  - `"${env.<field>}"` (`widthPx`, `heightPx`, `widthDp`, `heightDp`, `density`, `fontScale`, `theme`, `language`)
  - `"${font.<id>}"` (built-in Studio fonts: `"${font.default}"`, `"${font.zh_CN}"`)
  - `"${image.<id>}"`
  - `"${color.<path>}"` (color style fields only)
  - `"${view.<dot.path>}"` (`placement.relativeTo` only; node `id` must not contain `.`)
  - `"${expr(...)}"`

### 4.3 Style Precedence and Known V1 Constraints

Style composition order (low to high):

1. Built-in theme `styles.all`
2. Built-in theme `styles.<nodeType>`
3. Active runtime theme `styles.all`
4. Active runtime theme `styles.<nodeType>`
5. `styleRefs[]` in array order
6. Node `style` / `stateStyles` / `partStyles`
7. Backend fallback defaults

Constraints in `0.1.1`:

- `stateStyles` supports single-state selectors only (`pressed`, `checked`, `focused`, `focusKey`, `edited`, `hovered`, `scrolled`, `disabled`, `user1`..`user4`); combined selectors are not supported.
- `stateStyles` and `partStyles` must not set `font`, `fontSize`, or `imageFontSize`.
- `partStyles` supports `"indicator"` and `"knob"` only.
- `style.radius`, `style.borderWidth`, and `style.bgGradientDirection` (`none | horizontal | vertical`) are single-value fields per `Style`.
- Colors are `#RRGGBB` strings or `${color.*}` / `${constant.*}` references; opacity uses separate `0..255` integers (`opacity`, `bgGradientOpacity`, `imageOpacity`, `arcOpacity`).
- Non-empty static `events[].action` values must be globally unique across **both** expanded `screens` and `templates` (`validator.cpp` uses a single `action_owners` table). `viewTemplate.node` must not hardcode static `events[].action`; instance-specific actions belong in `templateRef.overrides`.
- `viewTemplate.node` must not carry a root `"id"` field.
- `bindings` maps `fieldPath -> storeKey` strings directly (`0.1.1` does not evaluate inline format templates); unit labels for firmware zero-code parity are modeled as adjacent `label` nodes inside a horizontal `flex` container.
- AOT codegen (`tools/jsonui_codegen`, rule `E031`) requires each `storeKey` to have a single subject type across the document (`string` for `labelProps.text` / `textInputProps.*`, `int` for `rangeProps.value` / `toggleProps.checked` / `dropdownProps.selectedIndex` / `commonProps.hidden|disabled`). Use separate companion keys (e.g., `targetTemp` and `targetTempText` / `demo_curtain_open_text`) for numeric controls and their display labels.
- AOT codegen (rule `E060`) requires each `(sourceScreen, action)` pair in `screenFlow` to map to a single target screen `to`. Wildcard transitions (`from` omitted or empty) expand across the flow's screens, and within the same flow an explicit `from` source overrides a wildcard route.
- Exported archives include a sibling `fontSet.json` next to `root.json` whenever `${font.default}` / `${font.zh_CN}` are referenced (and no custom `fontSet` is registered in `root.json`) so `jsonui_codegen export` auto-discovers file font mappings. The referenced TTF files (`Telex-Regular.ttf`, `NotoSansSC-Regular.subset.ttf`) are shipped in `esp-brookesia/system/brookesia_system_super/resource/fonts/` rather than duplicated inside the JSON ZIP.
- Raster assets for static firmware export must be non-interlaced 8-bit PNG files.
- Animation `fromMode` allows `"absolute"` or `"current"` (not `"relative"`); `toMode` allows `"absolute"` or `"relative"` (not `"current"`).
- `dropdown` widgets default their indicator glyph to `LV_SYMBOL_DOWN` (`U+F078`); when applying a FreeType TTF font (`${font.zh_CN}` / `${font.default}`) lacking FontAwesome PUA glyphs, firmware renderers should bind a symbol-capable font on `LV_PART_INDICATOR` or override the dropdown symbol.
