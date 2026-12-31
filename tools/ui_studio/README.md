# Brookesia UI Studio

English | [简体中文](./README_CN.md)

Design ESP-Brookesia user interfaces in the browser, preview layouts and interactions live, and export JSON UI assets for firmware or native LVGL C code generation.

The canvas is rendered by a WebAssembly build of LVGL 9.5. Screens, widgets, styles, animations, and screen flows are configured in Studio, while device communication and business data are connected in firmware.

- UI language automatically follows your browser (`zh*` for Simplified Chinese, English otherwise) and can be switched anytime via the top-bar **EN / 中文** button (persisted in `localStorage`).
- To build, debug, or maintain Studio, see [Developer Guide](./DEVELOPMENT.md).
- To generate LVGL C code and integrate into firmware, see [Native Code Generation & Firmware Integration](./handoff/README.md).
- To maintain the renderer and editor internals, see [Architecture](./ARCHITECTURE.md).

## Open Studio

### Portable Bundle (Zero Setup, Recommended for Non-Development Use)

Download the portable bundle for your platform from the **Build Brookesia UI Studio** GitHub Actions workflow artifacts: `brookesia-ui-studio-v<version>-<platform>.zip`.

| Platform            | Target        | How to launch after extracting |
| ------------------- | ------------- | ------------------------------ |
| Windows x64         | `win-x64`     | Double-click `start-studio.bat` |
| macOS Apple Silicon | `macos-arm64` | Double-click `start-studio.command` |
| macOS Intel         | `macos-x64`   | Double-click `start-studio.command` |
| Linux x64           | `linux-x64`   | Run `./start-studio.sh` in terminal |

Extract the entire archive and run the launch script above. Node.js is bundled inside; keep `bin/`, `dist/`, and `runtime/` intact.

Your browser normally opens automatically, or you can open the URL printed in the launcher window. The default address is `http://127.0.0.1:5178/` (auto-incremented if busy).

Closing the browser tab keeps the local server running; reopen the same URL to resume. Press `Ctrl+C` or close the launcher terminal to stop it.

If you already have a local `esp-brookesia` repository and Node.js (>= 22, required by the pinned `pnpm@11.7.0`), you can also build and launch directly from `tools/ui_studio` (`pnpm run build:wasm && pnpm run build && pnpm start`) as described in [Developer Guide](./DEVELOPMENT.md#从源码构建), or load the cross-platform `ui-studio-dist` artifact with Node.js (>= 20). See [Other Launch Options](#other-launch-options) for CLI flags.

## Build Your First Interactive UI

This walkthrough builds a home screen and a settings screen with back-and-forth button navigation on a 480 × 480 square canvas. When designing for real hardware, pick the matching resolution in the top bar.

### 1. Create a Project and Pick a Save Location

Click **Templates** in the top bar, enter a project name, and pick an existing parent folder (or enter its full path). Choose `480 × 480` at the bottom and create a blank project. The dialog previews the full target directory and creates the project subfolder on confirm.

Once the top bar shows the **Directory** badge and folder name, edits auto-save directly to disk. Keep each project in its own directory for clean backups and easy tool upgrades.

On your first run with a portable bundle, you can also click **Build Your First UI** in the quickstart banner to choose a save folder and start from the welcome card template.

Beyond the blank canvas, **Templates** includes ready-to-preview starter projects such as **Smart Home Launcher** (ESP32-P4 `1024×600` and ESP32-S31 `800×480`, featuring 7 prewarmed screens via `root.aot.json`, 17 productized card templates, and touch-draggable `progressBar` widgets via `rangeProps.draggable`), Smart Climate Hub, Circular Watch Face, and Landscape Desktop Hub.

### 2. Add a Label and Button

1. Select the `home` screen root in the left **Layers** tree.
2. In the right **Basic** inspector, choose **Vertical Stack**.
3. Switch to the left **Widgets** tab and confirm **Insert Target** points to `home`.
4. Insert a Label and a Button; change the label text to `"My Device"` and the button text to `"Open Settings"`.

Double-click any text on the canvas for inline editing. The right **Basic** mode exposes common sizing, appearance, spacing, and alignment controls; **Pro** mode unlocks full properties.

### 3. Add a Settings Screen and Wire Navigation

1. Return to the left **Layers** tab and click **New** in the Screens section.
2. Click the pencil icon on the new screen row, rename its ID to `settings`, and press Enter.
3. Switch to **Widgets** and insert a label plus a `"Back to Home"` button on `settings`.
4. Keep that button selected, choose `home` under **Basic → Navigate on Click**, and click **Bind**.
5. Switch back to **Layers**, select `"Open Settings"` on `home`, set **Navigate on Click** to `settings`, and click **Bind**.

Studio automatically generates the action and screen-flow rules. Open the left **Flows** tab anytime to inspect all screen transitions.

### 4. Test Live and Save a Backup

Return to `home` and click **Live Play** in the top bar. Click `"Open Settings"` and `"Back to Home"` directly on the LVGL canvas.

During Live Play, the canvas and screen list highlight the active runtime screen and the right pane shows the **Interactive Test Console**. Click **Back to Design** to continue editing.

Finally, open **Export** and download a **Full Project ZIP** as a backup. See below for firmware deliverables.

## Everyday Editing

### Layout & Selection

- Pick the insert target in the left **Widgets** tab; hover **Insert** to preview placement on the canvas.
- Select any container to apply Row, Column, Control Row, or Grid presets. `padding` controls inner spacing and `gap` controls spacing between children.
- Drag items in the **Layers** tree to reorder or reparent; drop indicators distinguish sibling insertion vs. moving inside a container.
- Use `Shift + Click` for range selection and `Ctrl/Cmd + Click` to toggle individual items. Sibling widgets can be grouped or batch-styled.
- Undo, redo, and history popover are available in the top bar — including reverting changes made by an AI Agent.

### Reusable Components & Themes

Select a container and click **Save as Component** (or right-click → **Extract as Component Template**). Open the left **Components** tab to instantiate additional copies.

- **Edit Instance Only** overrides text, bindings, and local styles for a single instance.
- **Edit Master Component** updates shared size, layout, and appearance across instances (explicit instance overrides take precedence).
- You can also click **Edit Master** in the Components list.

For consistent color palettes, bind widget colors to shared color tokens and use the top-bar **Theme** popover to preview and apply presets. Toggle Studio's own dark/light UI appearance with the top-bar appearance button.

### Bind a Slider to a Value Label

Example: displaying brightness.

1. Place a Slider and a Label (e.g., `"Brightness 50%"`).
2. Select the Slider, open **Interaction · Anim · Binding**, and configure its value binding.
3. Click **Sync Bind Label** and pick the label. Studio wires the linked binding and extracts the prefix/unit automatically.
4. Select the Label to adjust its prefix, suffix, or unit format in the binding card.
5. Enter **Live Play**, make sure **Local Variable Writeback** is enabled, and drag the slider to watch the label update in real time.

Value widgets and labels use separate binding keys (such as `brightness` and `brightness_text`). Firmware business logic updates those exported binding keys at runtime.

- **Save Default** writes the authored value into the project JSON.
- **Push Sim Value** previews a value in the current session; **Reset Sim** restores authored defaults.
- The Live Play console lists recent events and active simulated values so you can verify triggers.

Unit formatting is stored in `studio.meta.json` for Studio preview. On target hardware, either click **Split into Value + Unit Row** in the label binding card or push pre-formatted strings from firmware. See [Native Code Generation & Firmware Integration](./handoff/README.md#接入业务数据和单位).

### Animations

Select any widget, open **Interaction · Anim · Binding**, pick an animation preset or customize parameters, and preview directly on the canvas.

Use **Whole-Page Stagger** and the **Screen Animation Timeline** to coordinate entrance timing across widgets. Widget events can also target another widget to trigger its animation.

## Save, Open & Recovery

### Full Project Directory

A full Studio project has the following layout. `runtime/` stores screens, assets, and flows; `studio.meta.json` stores project metadata, canvas resolution, guides, notes, and local unit formats.

```text
my-device-ui/
├── studio.meta.json
└── runtime/
    ├── root.json
    ├── screens/
    ├── flows/
    └── ...
```

Choosing a save location when creating a project binds that local directory. Click the top-bar **Directory** badge to inspect the full path, last saved timestamp, and files, or open the folder / copy the path. **Saving…** and **Backup Needed** indicate pending save states.

When you see **Temp Backup** and an unlinked-directory notice, edits live only in browser storage. Click **Choose Save Location** to bind a local directory and enable disk auto-save.

### Reopening Existing Projects

Click **Import** in the top bar and choose **Open Directory**, **Import ZIP**, or **Paste JSON** (also accessible from the **Templates** modal).

| Input                                                | Next Step |
| ---------------------------------------------------- | --------- |
| Full project directory (`runtime/` + `studio.meta.json`) | Opens bound to that directory with disk auto-save |
| Full project ZIP                                     | Imports as an editable copy; pick a local directory to save |
| Runtime directory or ZIP (`root.json` entry)         | Opens read-only; click **Save As Full Local Project (Unlock Editing)** to create an editable copy |
| Brookesia JSON exported by Figma or AI               | Imports via the JSON tab and prompts to save as a full project |

Importing a ZIP always creates a detached copy and unbinds any previously linked directory so the original folder is never overwritten unexpectedly.

Local directory picking and auto-save are powered by the local Node server. When accessing a remotely hosted Studio instance, use ZIP import/export instead (to edit a read-only Runtime archive, export a Full Project ZIP and re-import it).

### Disk Conflicts & Browser Recovery

Reopening or refreshing a bound project reads from disk while the browser keeps a recovery backup in case a write fails or the tab closes unexpectedly.

Studio can finish a pending auto-save after you close the tab if the browser allows background saves. Wait for **Saving…** to finish before quitting the browser or stopping the launcher. If the browser blocks background saves, keep the tab open until the write finishes.

When a recovery or conflict prompt appears:

- To keep the browser version, choose **Restore to Standalone Workspace** or **Save Backup to New Directory**.
- To accept the disk version, discard the backup and reload from disk after confirming the target project.
- If multiple windows or external tools modify the same directory concurrently, resolve the conflict prompt before continuing.

When upgrading a portable bundle, close the old launcher window first, extract and start the new bundle, then open your existing project directory.

## Designing with an AI Agent

Keep the Studio browser tab open and wait until the bottom status bar shows **Kernel Ready**. Open the top-right **Agent** popover to view the canvas MCP URL, pairing code, and ready-to-paste client config.

### Connecting to the Current Canvas

Configure a **Streamable HTTP MCP** client pointing to the `/mcp` endpoint shown in the popover. Portable bundles enable pairing by default via the `X-Studio-Pairing-Code` request header. Missing or invalid pairing codes return HTTP `401` without creating a session.

Example `mcpServers` JSON configuration (replace URL, port, and pairing code with values from the popover):

```json
{
  "mcpServers": {
    "brookesia-ui-studio": {
      "url": "http://127.0.0.1:5178/mcp",
      "headers": {
        "X-Studio-Pairing-Code": "<canvas-pairing-code>"
      }
    }
  }
}
```

Each canvas tab has its own pairing code. Copy the updated config whenever you refresh the code or switch tabs.

For clients that only accept a single URL without custom headers, use the compatible `?code=` link in the popover and keep it private.

### Starting a Collaboration

Create or open an editable full project first, then ask the Agent to read the current project context (verify via project name, active screen, and selection).

Example prompt for building screens from scratch:

```text
Read the current project and build a device home screen and settings screen for the current canvas resolution.
Show the temperature on the home screen with a button to open settings.
Include a brightness slider, percentage label, and back-to-home button on settings.
Verify screen navigation and slider sync in Live Play, then show screenshots of each screen.
```

Example prompt for targeted edits after selecting a button on the canvas:

```text
Read the current project and selection. Change the selected button to green, set its label to "Start", and capture a screenshot.
```

Every Agent edit can be undone via the top-bar Undo button. For full Agent design guidelines, see [Studio Design Skill](./skills/brookesia-ui-studio-design/SKILL.md).

### Available MCP Tools

| Tool                       | Purpose |
| -------------------------- | ------- |
| `studio_get_context`       | Read project metadata, screens, selection, and diagnostics summary |
| `studio_inspect_screen`    | Inspect node tree and LVGL rendered bounding boxes |
| `studio_apply_ops`         | Batch-edit screens, widgets, styles, layouts, and interactions |
| `studio_get_screenshot`    | Capture the current LVGL canvas screenshot |
| `studio_undo_redo`         | Undo or redo project edits |
| `studio_simulate_bindings` | Push or reset simulated binding values |
| `studio_interact`          | Click, drag, or type in Live Play mode |
| `studio_export_project`    | Run export preflight, capture screenshots, and export ZIP |

If you also need app build, simulation, and flashing tools, pair Studio with `@brookesia/app-dev-plugin`. For auto-launching stdio MCP configuration, see [Developer Guide](./DEVELOPMENT.md#stdio-连接).

## Export & Firmware Delivery

Open **Export** in the top bar and choose the deliverable for your use case:

| Deliverable                                           | Purpose |
| ----------------------------------------------------- | ------- |
| **Full Project ZIP** (`runtime/` + `studio.meta.json`) | Backup or hand off to another designer/developer for further editing |
| **Runtime ZIP** (`root.json` and assets)              | Deliver to firmware or `jsonui_codegen` |

Runtime assets can also be exported to a separate local directory so you can iterate and re-export cleanly. Exporting to a local directory writes `.brookesia-studio-files.json` to track managed files for safe updates (omitted from Runtime ZIP).

Expand the preflight diagnostics before exporting to resolve structure, reference, binding type, layout, and visual issues; click the locate button next to any issue to jump straight to the widget.

After generating LVGL C and CMake, verify fonts, business data bindings, touch input, memory, and performance on target hardware. See [Native Code Generation & Firmware Integration](./handoff/README.md).

## Upgrading from Earlier Versions: Rendering Defaults

Studio preview now matches Native C AOT default rendering. These shared default changes apply to every app using `brookesia_gui_lvgl`; override them explicitly when an older project depends on the previous look:

- **Switch default styles**: the main part, indicator, and knob default to `LV_RADIUS_CIRCLE`; the unchecked indicator is transparent, the checked indicator is `#2563EB`, and the knob is white with `-3dp` padding. To restore square corners or legacy colors, set explicit `radius`, `bgColor`, and `padding` fields on `style.radius` and `partStyles.indicator` / `partStyles.knob` (including `stateStyles.checked`); for example `style.radius: "0dp"` restores square corners, `partStyles.indicator.style.bgColor` makes the unchecked track visible, and `partStyles.indicator.stateStyles.checked.bgColor` overrides the checked color.
- **Default font**: the built-in `Telex-Regular.ttf` is no longer registered as the global `default` font or selected automatically for `zh_CN`; nodes without `style.font` use LVGL built-in Montserrat. For legacy Chinese projects with missing glyphs, set `style.font: "${font.zh_CN}"` on affected nodes or register and reference your own CJK font in `fontSet.json`.
- **Preview backlight**: Studio WASM preview runs at 100% backlight (previously 90%) to match AOT default undimmed output on device. For 90% or another brightness on hardware, set `CONFIG_BROOKESIA_SERVICE_DISPLAY_BACKLIGHT_BRIGHTNESS_DEFAULT=90` in `sdkconfig.defaults` or configure it explicitly through `SetBacklightBrightness` in the display service.

## Other Launch Options

### Launch Directly from the `esp-brookesia` Repository

If `tools/ui_studio/dist` is already built (or populated from the cross-platform `ui-studio-dist` Actions artifact), no Emscripten is required — launch from any app directory with Node.js:

```bash
cd my-brookesia-app
node /path/to/esp-brookesia/tools/ui_studio/bin/brookesia-ui-studio.mjs --project .
```

When using an external CLI (such as `brookesia studio --dir "/path/to/brookesia-ui-studio/dist"`), you can also point to the built assets via `BROOKESIA_UI_STUDIO_DIST` or `~/.brookesia/ui-studio/dist`.

Launching inside a Brookesia app directory discovers UI assets automatically, or pass `--project <dir>`. Runtime assets open read-only until saved as a full project.

Common CLI flags:

| Flag                     | Description |
| ------------------------ | ----------- |
| `--port 5200`            | Bind a specific port (handy for running multiple instances) |
| `--strict-port`          | Fail instead of auto-incrementing if the port is busy |
| `--no-open`              | Print the URL in terminal without auto-opening a browser |
| `--require-pairing-code` | Require a canvas pairing code for Agent MCP connections |
| `--access-token <token>` | Set the browser access token instead of generating one at startup |
| `--trusted-proxy-ips <list>` | Trust additional proxy IPs or IPv4 CIDRs when `BROOKESIA_STUDIO_TRUST_PROXY` is enabled |
| `--auto-exit-on-idle=30` | Exit 30s after the last canvas tab disconnects and Agent is idle |

When the Node launcher listens on a non-loopback address or trusts a reverse proxy, open the private launch URL containing `accessToken`, even on the same computer. Keep this URL private. The Agent uses the `/mcp` URL and the canvas pairing code, not the browser access token.

## Troubleshooting

| Symptom                                   | Resolution |
| ----------------------------------------- | ---------- |
| Browser did not open automatically        | Open the exact URL and port printed in the launcher terminal |
| Top bar shows "Temp Backup"               | Click **Choose Save Location** to bind a local directory for auto-save |
| Read-only banner appears after import     | Use the save-as action in the banner to create an editable full project |
| Disk conflict or recovery prompt appears  | Choose whether to restore the browser backup or reload from disk |
| Missing CJK glyphs when typing Chinese    | Switch to the Noto CJK font in the inspector or follow the missing-glyph hint |
| Device shows only number without unit     | Use separate value + unit widgets or push formatted text from firmware |
| "Project directory already exists" on New | Open the existing project via Import, or pick a different project name |
| Agent cannot connect or find the canvas   | Keep the tab open, confirm **Kernel Ready**, and check URL, port, and pairing code |
| Behavior looks stale after an upgrade     | Stop the old launcher process, start the new build/bundle, and refresh the tab |
