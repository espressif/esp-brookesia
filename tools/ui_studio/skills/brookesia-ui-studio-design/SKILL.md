---
name: brookesia-ui-studio-design
description: Collaborate live with Brookesia UI Studio to generate embedded LVGL screens from scratch or refine user-selected layers via transactional MCP batch operations and real LVGL 9.5 visual/geometry verification.
---

# Brookesia UI Studio — Live Agent Design Workflow

Use the `brookesia-ui-studio` MCP tools (`studio_get_context`, `studio_inspect_screen`, `studio_apply_ops`, `studio_get_screenshot`, `studio_undo_redo`, `studio_simulate_bindings`, `studio_interact`, `studio_export_project`) to co-design embedded ESP-Brookesia LVGL interfaces live on the user's canvas.

Every mutation runs inside UI Studio's real **LVGL 9.5 + FreeType (WASM)** engine, validates against the C++ `validator` + AOT `jsonui_codegen` rules, and commits as **one atomic `Ctrl+Z` Undo step**.

---

## Core Rules (Read Before Mutating)

1. **Always inspect live state first**: Call `studio_get_context` before your first `studio_apply_ops`. Check:
   - `project.resolution` (`width`, `height`) and `project.screenShape` (`'rect'` vs `'circle'`).
   - `selectedPaths` and `selectedNodes` — if the user says _"改一下选中的卡片 / 把这块调好看点"_, edit **only** the selected scope (`patch_nodes` with `useSelection: true`, `replace_node`, `convert_layout`, or `extract_selection_to_template`). Never wipe the whole screen when refining a selection.
   - `tokens.constants` (`${constant.colors.*}`) and `templates` — reuse existing tokens and `viewTemplate` components whenever they fit.

2. **Token-first & Component-first (No N-copy boilerplate)**:
   - Define semantic palette tokens in `upsert_tokens` (`constants: { "colors.bgCanvas": "#0B1120", "colors.surfaceCard": "#131D31", "colors.borderSubtle": "#243554", "colors.accent": "#38BDF8", "colors.textPrimary": "#F8FAFC", "colors.textMuted": "#94A3B8" }`) and reference them as `${constant.colors.surfaceCard}`.
   - Whenever a UI repeats **2 or more** structurally similar items (metric cards, scene buttons, list rows, sensor tiles), create **ONE** `viewTemplate` via `upsert_template` and place `templateRef` instances (`{ type: "templateRef", id: "tile_temp", templateId: "metric_tile", overrides: { "val_lbl": { "text": "24°C" } } }`). Never duplicate N near-identical container subtrees.

3. **Prefer Flex Auto-Layout over hardcoded coordinates**:
   - Use `layout: { type: "flex", flexFlow: "column" | "row" | "rowWrap", mainAlign: "spaceBetween" | "center" | "start", crossAlign: "stretch" | "center", gap: "10dp" }`.
   - Inside a `flex` container, children use `placement: { mode: "flow", width: "match" | "wrap" | "140dp", height: "wrap" | "64dp", flexGrow?: 1 }`.
   - Reserve `mode: "absolute"` only for layered gauges (e.g. centered value label stacked inside an `arc` ring container). **Never** insert a full-span `placement.mode: "absolute"` (`width/height: "match" | "100%"`) background layer as a child of a `flex` container alongside other siblings—LVGL Flex can still reserve layout space for it and push subsequent siblings off-screen. Put background fills on the Flex container's own `style`, or wrap background + Flex content inside an outer `layout: { type: "none" }` container.

4. **Embedded Screen & Round-Display Ergonomics**:
   - **Touch targets**: Interactive controls (`button`, `switch`, `slider`, clickable cards) should be at least `40dp` tall (`36dp` minimum on ≤240px screens).
   - **Round screens (`screenShape === "circle"`)**: Rectangular corners are physically cut off outside radius $R = \min(W, H)/2$! On round displays (e.g. `360×360`, `480×480`):
     - Center top/bottom headers (`crossAlign: "center"`), keep top/bottom elements narrow, and use generous padding (`≥ 32dp–44dp`) or a centered `arc` ring layout so zero corners intrude into `circleBezelClipped`.
   - **CJK Typography**: Always pair Chinese/mixed text with `font: "${font.zh_CN}"` (auto-applied by `studio_apply_ops` shorthands, and exported into `fontSet.json`).
   - **AOT Native C Codegen Guard (`E031` / `E060`)**: Never bind the same `storeKey` to both a numeric subject (`rangeProps.value` / `toggleProps.checked`) and a string subject (`labelProps.text`). Use companion keys (e.g. `target_temp` on `slider`/`arc` `rangeProps.value`, and `target_temp_text` on `label` `labelProps.text`, or run `{ op: "auto_repair" }`).

---

## Standard Workflows

### Workflow A: 0 → 1 Screen / Multi-Screen Generation

Pack cohesive setup into **one atomic `studio_apply_ops` transaction** so the user can review or `Ctrl+Z` in one step:

1. `reset_project` (set `projectName`, `width`, `height`, `screenShape: "rect" | "circle"` — clears legacy demo screens, templates, styles, tokens, and stale sidecar metadata so your new project exports cleanly; use `set_canvas_spec` instead if modifying an existing project in place).
2. `upsert_tokens` (define `colors.*` tokens and dot-qualified `styles` using Brookesia C++ flat `styleSet` syntax such as `"cafe.card": { bgColor, radius, stateStyles?, partStyles? }`; legacy `{ style: { bgColor, radius } }` is automatically flattened).
3. `upsert_template` (define reusable card/row/pill components; inside horizontal Flex rows, avoid `width: "match"` without `flexGrow: 1`—use fixed width + `flexGrow: 1`).
4. `upsert_screen` (assemble the screen with Flex hierarchy + `templateRef` instances + controls; `bindingFormat` accepts `{ prefix?, suffix? }` or `"{value}°C"` right on creation and renders formatted defaults on frame 1 in design mode).
5. `wire_flow` (use the trigger's path, including a template instance child such as `/home/drink_card_1/select_btn`). Multiple triggers targeting the same screen automatically disambiguate duplicate `action` names.
6. **Mandatory Self-Check & Delivery Loop**:
   - Inspect the returned **LVGL PNG screenshot** of EVERY screen (`studio_get_screenshot`) AND `geometryHealth` (`canvasOutOfBounds`, `parentClipped`, `circleBezelClipped`, `siblingOverlaps`) + `diagnostics`.
   - Call `studio_simulate_bindings` to test dynamic values & `bindingFormat` rendering under extreme data, and call `studio_interact` (`click`, `drag`, `trigger_action`, `restart_flow`, `exit_live_play`) to walk through real LVGL Live Play clicks, slider/switch local variable writeback, and `screenFlow` screen transitions.
   - Use `studio_inspect_screen` to inspect concrete `templateRef` child paths (`isTemplateInstanceChild`, `templateInstancePath`, `overrideTarget`, `lvglBox`, `bindingFormat`) instead of guessing paths inside templates.
   - Use `prune_unused_assets` for unused styles and stale metadata. Include `templates` or `constants` in `targets` only after checking their use by app code via `CreateView` or `GetConstant`.
   - Call `studio_export_project` for the Runtime or Full Project ZIP. It measures every screen at the current resolution in its exported default state. Check `structuralChecksPassed`, `readyForDelivery`, `visualWarnings`, `screenGeometryByScreen`, and `bindingFormatNotes` in the delivery report.
   - `includeScreenshots` defaults to `true`. Export returns labeled PNGs for measured screens, up to 8 screens and 4 MiB of base64 data. Use `capturedScreenshotScreenIds` to identify which screens still need `studio_get_screenshot` for visual review. Set `includeScreenshots: false` for a report and ZIP without images. The export always reports `visualReviewRequired: true`.

### Workflow B: Selection-Scoped Micro-Editing ("指哪改哪")

1. Call `studio_get_context` and inspect `selectedNodes` (each item includes `path`, `parentLayout`, `frame` pixel box, and `node` JSON).
2. Choose the smallest clean operation in `studio_apply_ops`:
   - Tweak style, spacing, text, or bindings on selected node(s): `{ op: "patch_nodes", useSelection: true, style: { ... }, layout: { ... }, text: "..." }`.
   - Restructure a selected card's internal hierarchy: `{ op: "replace_node", node: { ... } }`.
   - Turn a selected ad-hoc card into a reusable component: `{ op: "extract_selection_to_template", templateId: "..." }`.
   - Convert freeform children to clean Flex row/column: `{ op: "convert_layout", mode: "flexRow" | "flexColumn", gap: "10dp" }`.
   - Restyle palette across screen or project: `{ op: "batch_replace_color", fromColor: "#...", toColor: "#..." }` or `upsert_tokens`.
3. Verify the returned screenshot and `geometryHealth` have zero unintended regressions.
