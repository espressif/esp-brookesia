# ui-studio golden fixture (MARS-5 / POC-UI-EXPORT)

Repository-internal regression fixture migrated from ui-studio `feat/ui-studio`
commit `65aeab0` (`golden-climate-hub-runtime.zip`).

- Source toolkit path (not modified): `packages/ui-studio/handoff/golden-climate-hub-runtime.zip`
- `golden-climate-hub-runtime.zip` — **Runtime ZIP** as shipped by ui-studio.
  SHA-256 **`b0f567326522411145693a260e7cf878b23b90e813fcdecfea92fed61d8dd64e`**.
- `runtime/` — the same archive extracted (read-only reference).

Runtime ZIP contents (`version: "0.1.1"`):
`root.json`, `constants/`, `styles/`, `templates/`, `screens/`, `flows/`,
`images/`, `fontSet.json`. The `zh_CN` font `NotoSansSC-Regular.subset.ttf`
(`0f8774d017db6788a6375d8ad08eb639df6e074f330e740f77fc33acbd01992e`) is **not**
carried in the ZIP; it resolves per 02 §3.3 order
`doc.parent` → `system/brookesia_system_super/resource/fonts/` → explicit user
path. Screen count: 3 (`climate_hub`, `freeform_canvas`, `scene_settings`).

Usage:

```bash
PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen import-runtime \
  --archive tools/jsonui_codegen/samples/ui_studio_golden/golden-climate-hub-runtime.zip \
  --out build/import/climate --name climate \
  --env width=480,height=480,density=1.0,font_scale=1.0,language=zh_CN,theme=default
```
