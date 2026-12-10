# Architecture & Maintainer Notes (`@brookesia/ui-studio`)

Compact technical invariants for maintainers and coding agents modifying `tools/ui_studio`. Preserve every invariant below when changing WASM, IR, or editor state.

## 1. Runtime & WASM Invariants

- **Strict single-flight ASYNCIFY queue** (`src/wasm-bridge/studio-wasm-client.ts`): Emscripten ASYNCIFY forbids concurrent `ccall(..., { async: true })`. Every async bridge call MUST chain onto `StudioWasmBridge.enqueue()`.
- **MEMFS root path**: JS writes bundles to `/brookesia/fs/littlefs/studio/project` (`PROJECT_FS_ROOT`), matching `wasm/studio_kernel.cpp`.
- **SDL2 hints** (`wasm/studio_kernel.cpp`):
  - `SDL_SetHint(SDL_HINT_EMSCRIPTEN_ASYNCIFY, "0")` prevents `SDL_RenderPresent()` from yielding mid-`lv_refr`, avoiding LVGL `lv_inv_area` `!disp->rendering_in_progress` assertions.
  - `SDL_SetHint(SDL_HINT_EMSCRIPTEN_KEYBOARD_ELEMENT, "#canvas")` prevents SDL2 from stealing keystrokes from React `<input>` / `<textarea>` elements.
- **Dynamic screen re-mount workaround** (`wasm/studio_kernel.cpp` & `src/App.tsx`):
  - `studio_wasm_mount_screen()` calls `unmount_screen()` before `mount_screen()` to avoid a dangling `screen_root_it` in submodule `runtime_screen.cpp` when remounting a `Dynamic` screen on a Replace layer.
  - Exiting Live Play (`mode === 'interactive'` cleanup in `App.tsx`) calls `bridge.stopScreenFlow()` followed by `bridge.mountScreen(activeScreenIdRef.current)` and `replaySimVariablesOnScreen(...)` so frames and pixels recover cleanly even when leaving a `Dynamic` screen.
- **Dropdown indicator symbol fix (Studio WASM preview only)** (`wasm/studio_kernel.cpp`):
  - LVGL `lv_dropdown` defaults its right chevron to `LV_SYMBOL_DOWN` (FontAwesome PUA `U+F078`), which is missing from FreeType `NotoSansSC` / `Telex`.
  - `patch_active_screen_dropdown_indicators()` runs on mount/update/theme/flow-transition (never inside the per-frame `pump_lvgl_frames` loop) and binds `LV_FONT_DEFAULT` to `LV_PART_INDICATOR` only when the dropdown uses a PUA symbol and has no local `LV_STYLE_TEXT_FONT` override on `LV_PART_INDICATOR`. This is preview-only and does not modify ESP32 firmware runtime code.
- **Tracked font source** (`wasm/CMakeLists.txt`): `STUDIO_FONTS_SRC_DIR` points to tracked `${BROOKESIA_REPO_ROOT}/system/brookesia_system_super/resource/fonts`. Never reference external or untracked font paths.
- **Base URL hosting** (`src/App.tsx`): Resolve `brookesia_gui_wasm.*` via `import.meta.env.BASE_URL` so subpath static hosting works.

## 2. IR, Template Scoping & Validation Invariants

- **Strict `runtime/` boundary**: `runtime/**/*.json` MUST remain valid Brookesia JSON UI `0.1.1`. Never write editor-only metadata (`projectName`, `bindingFormats`, `guides`, `nodes`) into `runtime/`. Preserve pre-existing `*.aot.json` sidecars and unrecognized keys on import/export.
- **Global action uniqueness across `screens` and `templates`** (`src/ir/bundle-ops.ts`, mirroring C++ `validator.cpp:742-774`):
  - C++ `validate_document()` shares a single `action_owners` map across expanded `screens` AND `templates`. A static `events[].action` inside `viewTemplate.node` collides with its own `templateRef` instance.
  - `extractTemplateFromNode()` strips static `events[].action` (including unnamed descendants and nested `overrides`) and `bindings` from `viewTemplate.node` and lifts them into the replacing `templateRef.overrides`.
  - `handleExtractTemplate()` (`App.tsx`) validates the extracted bundle in WASM via `bridge.loadBundle()` **before** committing to history, restoring `prevBundle` on failure so extraction never leaves the workspace broken.
  - `dedupeClonedSubtreeActions()` deduplicates both `node.events` and `node.overrides[*].events` (covering `duplicateNodeInBundle`, `pasteNodesIntoBundle`, and `duplicateScreenInBundle`).
- **Template master vs instance ownership**:
  - `instantiateTemplateInBundle()` writes only instance-local positioning (`mode`, plus `x`/`y` for absolute parents) into `overrides['.'].placement` so instances inherit `width`/`height` from the master template.
  - `patchTemplateMasterInBundle()` updates `style`, `layout`, and `placement` directly on `viewTemplate.node` (or descendant `relPath`) and strips stale identical `width`/`height` copies from existing instances so all instances stay synchronized.
  - `pushInstanceOverridesToTemplateInBundle()` keeps `placement`, `events`, `bindings`, and `labelProps` instance-local when pushing shared visual styles back to the master.
  - `updateTemplateOverrideInBundle()` treats `bindings` as a replacement map (deleting cleared keys and pruning empty override entries) while deep-merging other nested objects (`style`, `partStyles`, `stateStyles`) to match C++ `parser_node.cpp` `merge_json`.
- **Cross-reference & binding integrity**:
  - `renameScreenInBundle()` updates `screens/*.json`, `root.json`, `flows/*.json`, `keyboardProps.targetTextInput`, and `sidecarMeta.nodes`.
  - `duplicateScreenInBundle()` deduplicates actions, remaps `screenFlow` transitions, and rewrites both `keyboardProps.targetTextInput` and `events[].effects[].target` prefixes.
  - `listAllBindingsInBundle()` resolves direct node bindings AND `templateRef` default + override bindings with nested prop merging.
  - `repairIncompatibleBindingFieldInBundle()` picks the first unoccupied compatible field from `BINDING_FIELDS_BY_WIDGET` so repairs never clobber existing valid bindings.
- **PNG asset rule**: Uploaded non-PNG or interlaced images rasterize via offscreen canvas preferring `canvas.toBlob('image/png')` (validated by `inspectPngHeader` as 8-bit non-interlaced), falling back to `encodeRgbaToPng` only when needed.

## 3. Editor State, History & Live Play Invariants

- **Atomic history & deduplication**:
  - `historyState` stores `{ bundle, meta, activeScreenId, label, timestamp, coalesceKey }` (capped at 50 steps).
  - `commitBundleTransform()` skips no-op commits via `areBundlesEqual()`.
  - Container layout presets (`RichInspector.tsx` → `onConvertLayoutMode` with `postMutator`) execute conversion + layout patch in a single atomic commit.
  - `BufferedInput` / `BufferedActionInput` buffer text/color/action edits so one edit produces one undo step and action renames never orphan flow transitions mid-keystroke.
- **Cross-screen sim variables & Live Play loop** (`src/App.tsx`):
  - `replaySimVariablesOnScreen()` broadcasts `appliedSimVariables` across active + background screens (and seeds peer `labelProps.text` defaults from shared `rangeProps.value` controls), formatting `labelProps.text` via `sidecarMeta.bindingFormats` without mutating raw numeric/boolean bindings.
  - `handleResetSimVariable()` / `handleResetAllSimVariables()` call `bridge.updateBundle()` so `eager` background screens revert cleanly to JSON defaults.
  - The `mode === 'interactive'` effect keys on `primaryFlowId` (never the `screenFlows` array reference), guards polling with `pumpInFlight`, and guards async `setFrames()` writes with `wasmSyncGenRef`.
  - Entering `mode === 'interactive'` resets `rightTab` to `'design'` so every project consistently lands in the locked Live Play console (`interactive-inspector-guard`).
- **Selection & onboarding state**:
  - `layerSelectionAnchorRef` stays synchronized across layer clicks, canvas clicks, and screen switches so `Shift + Click` always computes contiguous ranges in `visibleLayerPaths`.
  - Quickstart step booleans (`stepPlacedWidget`, `stepEditedContent`, `stepWiredInteraction`, `testedInteractive`/`openedExport`) track explicit user actions (never `history.length`) and reset when switching starter templates.
- **Live Agent Bridge & MCP invariants** (`src/agent/`, `bin/studio-mcp-schema.mjs`, `bin/studio-agent-hub.mjs`, `bin/brookesia-ui-studio-mcp.mjs`):
  - `applyStudioOpsBatch()` (`src/agent/studio-agent-engine.ts`) is transport-agnostic and shared between MCP and any future in-app AI prompt bar. It enforces `root.json` load-order ranking (`fontSet` → `constants` → `styles` → `images` → `templates` → `screens` → `flows`), strips `id` and static `events[].action` from `viewTemplate.node` masters, and lifts misplaced `templateRef` root props into `overrides['.']`.
  - `useStudioAgentBridge()` validates every `apply_ops` batch in WASM before committing to `historyState`. During Live Play, it validates on a separate WASM instance and replaces the displayed instance only at commit, so rejected, cancelled, or conflicted batches preserve runtime widget state and the active flow screen.
  - Delivery preflight reads styles from the document parsed by WASM in the active environment. If style resolution cannot be verified, export reports that status and withholds delivery readiness.
  - `studio-agent-hub.mjs` exposes the local RPC/WS bridge (`/__studio_agent/*`) and Streamable HTTP MCP (`POST /mcp`) using `bin/studio-mcp-schema.mjs`. On paired deployments, each `tools/call` carries the current browser pairing code via `?code=`, `Authorization: Bearer`, `X-Studio-Pairing-Code`, or `args.sessionCode`. `Mcp-Session-Id` identifies the transport session. `/__studio_agent/status` redacts unpaired canvases, and loopback can run with pairing disabled.
  - `@brookesia/app-dev-plugin` (`plugins/brookesia-app-dev/mcp/studio-bridge.mjs` + `skills/ui-studio-design/SKILL.md`) bundles all seven `studio_*` tools alongside build, simulation, and deployment tools.

## 4. Verification Checklist

Before committing changes under `tools/ui_studio/`:

1. `corepack pnpm run build`
2. `corepack pnpm run test`
3. `corepack pnpm run test:e2e`
