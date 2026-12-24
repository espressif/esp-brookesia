/**
 * Shared MCP Tool & Resource Definitions for Brookesia UI Studio.
 * Consumed by both:
 *   - Streamable HTTP MCP (`/mcp` in `studio-agent-hub.mjs`, local or hosted URL)
 *   - Stdio MCP (`brookesia-ui-studio-mcp.mjs`)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

export const STUDIO_PKG_VERSION = (() => {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')).version || '0.1.0'
    );
  } catch {
    return '0.1.0';
  }
})();

const SKILL_PATH = path.join(pkgRoot, 'skills', 'brookesia-ui-studio-design', 'SKILL.md');
export const STUDIO_DESIGN_SKILL_MARKDOWN = fs.existsSync(SKILL_PATH)
  ? fs.readFileSync(SKILL_PATH, 'utf8')
  : '# Brookesia UI Studio Design Guide\nCall studio_get_context before studio_apply_ops.';

export const STUDIO_MCP_INSTRUCTIONS = [
  'Brookesia UI Studio Live Canvas MCP Server (real LVGL 9.5 + FreeType WASM).',
  '1. Call `studio_get_context` BEFORE mutating to inspect resolution, `screenShape` ("rect" vs "circle"), `selectedNodes` (user canvas selection, including expanded template instance children), existing `tokens`, and `templates`.',
  '2. When starting a brand-new 0->1 project from scratch, put `reset_project` FIRST in your `studio_apply_ops` batch (clears legacy demo screens, templates, styles, tokens, and stale sidecar metadata), followed by `upsert_tokens`, `upsert_template` (for 2+ repeated items), and `upsert_screen` — all in ONE atomic batch (= 1 Undo step).',
  '3. Creation vs patch vs template contract: set `bindingFormat` directly on screen nodes during `upsert_screen`/`insert_nodes`, OR later via `patch_nodes`; NEVER set `bindingFormat` inside `upsert_template` (template masters are shared). For bound numeric labels with units (e.g. temperature/pressure/volume), include the unit in static `text` (e.g. `"93°C"`) AND set `bindingFormat` (e.g. `"{value}°C"`)—Studio formatting is idempotent, so both hardware frame 1 (exported runtime JSON) and live binding pushes display units. For a `templateRef` child, read its exact `path` + `overrideTarget` from `studio_inspect_screen` (which auto-expands template children), use `patch_nodes` with `targets: [templateInstancePath]` + `overrideTarget: "childRelPath"`, and wire flows directly with `wire_flow` using the concrete child `sourcePath` (e.g. `"/home/card_1/select_btn"`).',
  '4. Always inspect the returned LVGL screenshot, `autoAdjustments`, `geometryHealth` (`canvasOutOfBounds`, `parentClipped`, `circleBezelClipped`, `siblingOverlaps`), and `diagnostics`; fix any overlap, clipping, Flex+absolute full-span warning, or AOT conflict before finishing.',
  '5. Use `studio_simulate_bindings` to test dynamic values & `bindingFormat` rendering, and use `studio_interact` (`click`, `drag`, `trigger_action`, `restart_flow`, `exit_live_play`) to verify real LVGL Live Play clicks, slider/switch local variable writeback (requires a `valueChanged` event on bound switches/sliders), and `screenFlow` screen transitions.',
  '6. Run `studio_export_project` for all-screen default-state geometry, screenshots, and Runtime/Full ZIP export. Visually review every screen (`visualReviewRequired: true`) and use `studio_get_screenshot` for any that were omitted.',
  '7. Streamable HTTP transport note: use `ping` or `studio_get_context` for health checks; NEVER send `DELETE /mcp` as a probe because `DELETE` terminates the active MCP session.',
].join('\n');

export const STUDIO_MCP_TOOLS = [
  {
    name: 'studio_get_context',
    description:
      'Read live Brookesia UI Studio project context: resolution, screenShape (rect/circle), activeScreenId, currently selected canvas nodes (authored JSON + LVGL pixel boxes), screens, constant tokens, reusable viewTemplate components, screenFlows, bindings, compatibility diagnostics, and LVGL geometry/overflow health.',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        includeScreenshot: {
          type: 'boolean',
          description:
            'If true, also attach the current LVGL 9.5 rendered PNG screenshot of the active screen.',
        },
        includeTree: {
          type: 'boolean',
          description: 'If true, include the full authored node tree of the active screen.',
        },
        includeDiagnostics: {
          type: 'boolean',
          description: 'Include compatibility diagnostics and geometry health (default: true).',
        },
        sessionCode: {
          type: 'string',
          description:
            'Optional 6-character Pairing Code shown in UI Studio top-right Agent panel (required on shared/remote deployments or when targeting a specific browser tab).',
        },
        sessionId: {
          type: 'string',
          description: 'Optional browser tab sessionId.',
        },
      },
    },
  },
  {
    name: 'studio_inspect_screen',
    description:
      'Inspect the authored node hierarchy and computed LVGL bounding boxes ({x, y, width, height}) of a screen or specific subtree path, plus parent/canvas/circle-bezel clipping diagnostics. Automatically expands `templateRef` instances into concrete child nodes annotated with `isTemplateInstanceChild`, `templateInstancePath`, `overrideTarget`, `lvglBox`, and `bindingFormat` so you never have to guess template child paths.',
    inputSchema: {
      type: 'object',
      properties: {
        screenId: {
          type: 'string',
          description: 'Screen ID to inspect (defaults to activeScreenId).',
        },
        targetPath: {
          type: 'string',
          description: 'Optional subtree path such as "/climate_hub/hero_card".',
        },
        maxDepth: {
          type: 'number',
          description: 'Maximum tree depth to return (default: 8).',
        },
        switchScreen: {
          type: 'boolean',
          description:
            'If true and screenId differs from activeScreenId, mount screenId on the canvas so live LVGL boxes and screenshot are computed.',
        },
        includeScreenshot: {
          type: 'boolean',
          description: 'If true, attach the rendered LVGL PNG screenshot.',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_apply_ops',
    description:
      'Execute an atomic, transactional batch of UI design operations on the live Brookesia UI Studio canvas (modeled on Figma $fig). Validates against the real C++ LVGL 9.5 WASM engine before committing as ONE Undo step (Ctrl+Z); automatically rolls back on C++ validation failure and returns the LVGL PNG screenshot + geometry overflow/overlap/bezel health + AOT diagnostics.\n\n' +
      'Supported `ops` items (`op` discriminator):\n' +
      '- `reset_project`: `{ op, projectName?, width?, height?, density?, screenShape?: "rect"|"circle", initialScreenId?, bgColor? }` (true 0->1 reset: clears all legacy screens/templates/styles/tokens/meta)\n' +
      '- `set_canvas_spec`: `{ op, width?, height?, density?, screenShape?: "rect"|"circle", projectName? }` (omitted dimensions retain their current values. Supply dimensions as integers from 120 to 2048 px.)\n' +
      '- `upsert_tokens`: `{ op, constants?: { "colors.bgCanvas": "#0B1120", ... }, styles?: { "hub.card": { bgColor, radius, stateStyles?, partStyles? } } }` (local style names must be dot-qualified e.g. `"cafe.card"`; Brookesia C++ `styleSet` puts base style fields flat at top level alongside `stateStyles`/`partStyles`, and legacy wrapped `{ style: {...} }` is automatically flattened)\n' +
      '- `upsert_template`: `{ op, templateId, node }` (reusable `viewTemplate`; shorthands `text`, `value`, `row`/`column` supported; nodes with `styleRefs` do not get overwritten by default widget inline chrome; set per-instance `bindingFormat` on screen instances via `patch_nodes` with `overrideTarget`, not on `upsert_template`)\n' +
      '- `delete_template`: `{ op, templateId }` (deletes an unused `viewTemplate`)\n' +
      '- `prune_unused_assets`: `{ op, targets?: ["styles","meta","templates","constants"] }` (defaults to `["styles","meta"]` only; `templates` and `constants` are opt-in because app business code may reference them dynamically via `CreateView`/`GetConstant`)\n' +
      '- `patch_template_master`: `{ op, templateId, relPath?: ".", style?, layout?, placement? }`\n' +
      '- `extract_selection_to_template`: `{ op, templateId, path? }`\n' +
      '- `instantiate_template`: `{ op, templateId, parentPath?, index?, id?, overrides?: { subId: { text?, style?, ... } } }`\n' +
      '- `upsert_screen`: `{ op, screenId, replaceExisting?, style?, layout?, children?, setInitial?, activate? }` (`bindingFormat` on child nodes is applied on creation: `{ prefix?: string, suffix?: string }` or `"{value}°C"`)\n' +
      '- `delete_screen`: `{ op, screenId }` (deletes screen and prunes its stale sidecar metadata)\n' +
      '- `insert_nodes`: `{ op, parentPath?, index?, nodes: [...], selectInserted? }`\n' +
      '- `replace_node`: `{ op, targetPath?, node }` (replaces selected or target node in place)\n' +
      '- `patch_nodes`: `{ op, targets?, useSelection?: true, text?, style?, layout?, placement?, labelProps?, rangeProps?, toggleProps?, dropdownProps?, bindings?, bindingFormat?: { prefix?: string, suffix?: string } | "{value}°C" | null, events?, animations?, overrides?, overrideTarget? }`\n' +
      '- `convert_layout`: `{ op, path?, mode: "flexRow"|"flexColumn"|"free", gap?, mainAlign?, crossAlign?, padding? }`\n' +
      '- `move_node`: `{ op, path, targetPath, position?: "before"|"inside"|"after" }`\n' +
      '- `delete_nodes`: `{ op, paths?, useSelection?: true }`\n' +
      '- `batch_replace_color`: `{ op, fromColor, toColor, scopeScreenId? }`\n' +
      '- `wire_flow`: `{ op, sourcePath?, targetScreenId, eventType?: "clicked", action?, strictAction?: false }` (supports direct screen widgets AND concrete templateRef child paths such as `"/home/card_1/select_btn"`; multiple triggers targeting the same screen automatically disambiguate duplicate `action` names unless `strictAction: true`)\n' +
      '- `apply_stagger_entrance`: `{ op, screenId?, preset?: "fade"|"pop"|"slide", stepDelayMs? }`\n' +
      '- `auto_repair`: `{ op, fixes?: ["zh_fonts","aot_binding_conflicts","incompatible_bindings","orphan_flows"] }` (defaults to `["zh_fonts","aot_binding_conflicts","incompatible_bindings"]`; `orphan_flows` is opt-in so transitions triggered by app code via `TriggerScreenFlow` are never deleted by default)\n\n' +
      'Authoring conventions:\n' +
      '- Creation time (`upsert_screen`/`insert_nodes`): pass `text`, `style`, `layout`, `placement`, `bindings`, `bindingFormat` (`"{value}°C"` or `{ prefix, suffix }`), and `children` directly on screen nodes.\n' +
      '- Template masters (`upsert_template`): NEVER put static `events[].action` or `bindingFormat` on the master; put instance-specific overrides in `instantiate_template.overrides` or follow up with `patch_nodes` (`targets: [instancePath], overrideTarget: "subRelPath"`).\n' +
      '- Template child navigation: use `studio_inspect_screen` to read expanded child `path` + `overrideTarget`, then pass the concrete child `path` directly as `wire_flow.sourcePath`.\n' +
      '- Style file naming: `upsert_tokens` auto-names new style files from the shared dot-prefix (e.g. `cafe.*` -> `styles/cafe.json`) unless `styleFile` is specified.',
    inputSchema: {
      type: 'object',
      required: ['ops'],
      properties: {
        summary: {
          type: 'string',
          description:
            'Short description shown in UI Studio Undo history (e.g. "生成 360x360 圆屏咖啡机主页").',
        },
        activeScreenId: {
          type: 'string',
          description: 'Optional screen ID to target before executing relative ops.',
        },
        ops: {
          type: 'array',
          minItems: 1,
          description: 'Ordered array of StudioAgentOp objects applied atomically.',
          items: {
            type: 'object',
            required: ['op'],
            properties: {
              op: {
                type: 'string',
                enum: [
                  'reset_project',
                  'set_canvas_spec',
                  'upsert_tokens',
                  'upsert_template',
                  'delete_template',
                  'prune_unused_assets',
                  'patch_template_master',
                  'extract_selection_to_template',
                  'instantiate_template',
                  'upsert_screen',
                  'delete_screen',
                  'insert_nodes',
                  'replace_node',
                  'patch_nodes',
                  'convert_layout',
                  'move_node',
                  'delete_nodes',
                  'batch_replace_color',
                  'wire_flow',
                  'apply_stagger_entrance',
                  'auto_repair',
                ],
              },
              projectName: { type: 'string', description: 'reset_project / set_canvas_spec' },
              width: {
                type: 'number',
                description: 'reset_project / set_canvas_spec (120..2048 px)',
              },
              height: {
                type: 'number',
                description: 'reset_project / set_canvas_spec (120..2048 px)',
              },
              density: { type: 'number', description: 'reset_project / set_canvas_spec' },
              screenShape: {
                type: 'string',
                enum: ['rect', 'circle'],
                description: 'reset_project / set_canvas_spec',
              },
              initialScreenId: { type: 'string', description: 'reset_project' },
              bgColor: { type: 'string', description: 'reset_project' },
              constants: {
                type: 'object',
                description: 'upsert_tokens: dot-key -> value map',
                additionalProperties: true,
              },
              styles: {
                type: 'object',
                description: 'upsert_tokens: dot-qualified styleName -> flat StyleSet object',
                additionalProperties: true,
              },
              constantFile: {
                type: 'string',
                description: 'upsert_tokens: optional constants/*.json target',
              },
              styleFile: {
                type: 'string',
                description:
                  'upsert_tokens: optional styles/*.json target (auto-derived from style prefix when omitted)',
              },
              templateId: {
                type: 'string',
                description:
                  'upsert_template / delete_template / patch_template_master / extract_selection_to_template / instantiate_template',
              },
              screenId: {
                type: 'string',
                description: 'upsert_screen / delete_screen / apply_stagger_entrance',
              },
              replaceExisting: { type: 'boolean', description: 'upsert_screen' },
              setInitial: { type: 'boolean', description: 'upsert_screen' },
              activate: { type: 'boolean', description: 'upsert_screen' },
              parentPath: { type: 'string', description: 'instantiate_template / insert_nodes' },
              targetPath: { type: 'string', description: 'replace_node / move_node' },
              path: {
                type: 'string',
                description: 'extract_selection_to_template / convert_layout / move_node',
              },
              paths: { type: 'array', items: { type: 'string' }, description: 'delete_nodes' },
              targets: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'patch_nodes: node paths (for template child overrides pass the templateRef instance path here + overrideTarget)',
              },
              useSelection: { type: 'boolean', description: 'patch_nodes / delete_nodes' },
              overrideTarget: {
                type: 'string',
                description:
                  'patch_nodes: relative child path inside a templateRef instance (e.g. "select_btn" or "footer/value")',
              },
              relPath: {
                type: 'string',
                description: 'patch_template_master: "." or relative descendant path',
              },
              id: { type: 'string', description: 'instantiate_template: instance node id' },
              index: {
                type: 'number',
                description: 'instantiate_template / insert_nodes: insertion index',
              },
              position: {
                type: 'string',
                enum: ['before', 'inside', 'after'],
                description: 'move_node',
              },
              mode: {
                type: 'string',
                enum: ['flexRow', 'flexColumn', 'free'],
                description: 'convert_layout',
              },
              node: {
                type: 'object',
                description: 'upsert_template / replace_node',
                additionalProperties: true,
              },
              nodes: {
                type: 'array',
                items: { type: 'object', additionalProperties: true },
                description: 'insert_nodes',
              },
              children: {
                type: 'array',
                items: { type: 'object', additionalProperties: true },
                description: 'upsert_screen',
              },
              text: {
                type: 'string',
                description: 'patch_nodes: shorthand for label/button/textInput text',
              },
              style: {
                type: 'object',
                description: 'upsert_screen / patch_nodes / patch_template_master',
                additionalProperties: true,
              },
              layout: {
                type: 'object',
                description: 'upsert_screen / patch_nodes / patch_template_master',
                additionalProperties: true,
              },
              placement: {
                type: 'object',
                description: 'patch_nodes / patch_template_master',
                additionalProperties: true,
              },
              bindings: {
                type: 'object',
                description: 'patch_nodes: fieldPath -> storeKey map',
                additionalProperties: true,
              },
              bindingFormat: {
                description:
                  'patch_nodes (or node during upsert_screen/insert_nodes): "{value}°C" | { prefix?, suffix? } | null (never on upsert_template)',
              },
              overrides: {
                type: 'object',
                description: 'instantiate_template / patch_nodes: subId -> override patch map',
                additionalProperties: true,
              },
              sourcePath: {
                type: 'string',
                description:
                  'wire_flow: trigger widget path (including concrete templateRef child paths)',
              },
              targetScreenId: { type: 'string', description: 'wire_flow: destination screen id' },
              eventType: { type: 'string', description: 'wire_flow: default "clicked"' },
              action: { type: 'string', description: 'wire_flow: optional explicit action name' },
              strictAction: {
                type: 'boolean',
                description: 'wire_flow: error instead of auto-disambiguating duplicate action',
              },
              fromColor: { type: 'string', description: 'batch_replace_color' },
              toColor: { type: 'string', description: 'batch_replace_color' },
              preset: {
                type: 'string',
                enum: ['fade', 'pop', 'slide'],
                description: 'apply_stagger_entrance',
              },
              fixes: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: [
                    'zh_fonts',
                    'aot_binding_conflicts',
                    'incompatible_bindings',
                    'orphan_flows',
                  ],
                },
                description: 'auto_repair',
              },
            },
            additionalProperties: true,
          },
        },
        includeScreenshot: {
          type: 'boolean',
          description:
            'Attach the rendered LVGL PNG screenshot after applying ops (default: true).',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_get_screenshot',
    description:
      'Capture a pixel-accurate PNG screenshot directly from UI Studio’s LVGL 9.5 + FreeType WASM display buffer (with circular bezel boundary overlay on round screens) plus geometry overflow diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        screenId: {
          type: 'string',
          description: 'Optional screenId to mount before capturing screenshot.',
        },
        includeCircleMask: {
          type: 'boolean',
          description: 'Apply circular bezel mask when screenShape is circle (default: true).',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_undo_redo',
    description: 'Undo or redo the latest step on the live UI Studio canvas.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['undo', 'redo'],
        },
        steps: { type: 'number', description: 'Number of undo/redo steps (default: 1).' },
        includeScreenshot: { type: 'boolean' },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_simulate_bindings',
    description:
      'Binding-value simulation (NOT interactive Live Play / screenFlow preview): push test runtime binding values (or reset them back to authored JSON defaults) on the live LVGL 9.5 design canvas to verify dynamic bindings, `bindingFormat` formatting, and layout stability under varying data, returning the rendered PNG screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        screenId: {
          type: 'string',
          description: 'Optional screen ID to mount before pushing simulated values.',
        },
        values: {
          type: 'object',
          description:
            'Map of binding storeKey -> simulated value (e.g. `{ "boilerTemp": 95, "steamAutoPreheat": false }`).',
          additionalProperties: true,
        },
        reset: {
          type: 'boolean',
          description:
            'If true, clear all previously pushed simulated variables before applying `values`.',
        },
        includeScreenshot: {
          type: 'boolean',
          description:
            'Attach the rendered LVGL PNG screenshot after updating bindings (default: true).',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_interact',
    description:
      'Drive real LVGL 9.5 Live Play interactive walkthroughs on the live UI Studio canvas: click buttons/switches (by `targetPath` or canvas coordinates), drag sliders/arcs to verify bidirectional local variable writeback (`valueChanged` -> peer bound labels), trigger or restart `screenFlow` transitions, and exit Live Play back to Design mode. Returns fired runtime events, active screen navigation state, writeback updates, geometry health, and the resulting LVGL PNG screenshot.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'enter_live_play',
            'click',
            'drag',
            'trigger_action',
            'restart_flow',
            'exit_live_play',
          ],
          description:
            'Interactive walkthrough action: "click" or "drag" auto-enters Live Play and drives real LVGL pointer input; "trigger_action" fires a screenFlow action programmatically; "restart_flow" resets flow to its initial screen; "exit_live_play" returns Studio to Design mode.',
        },
        targetPath: {
          type: 'string',
          description:
            'Widget path on the active screen for "click" or "drag" (e.g. "/home/card_1/select_btn" or "/brew/temp_slider"). Use `studio_inspect_screen` to inspect exact paths including template children.',
        },
        x: {
          type: 'number',
          description: 'Explicit canvas X pixel for "click" when targetPath is omitted.',
        },
        y: {
          type: 'number',
          description: 'Explicit canvas Y pixel for "click" when targetPath is omitted.',
        },
        fromX: {
          type: 'number',
          description: 'Start X pixel for "drag" when targetPath is omitted.',
        },
        fromY: {
          type: 'number',
          description: 'Start Y pixel for "drag" when targetPath is omitted.',
        },
        toX: { type: 'number', description: 'End X pixel for "drag" when targetPath is omitted.' },
        toY: { type: 'number', description: 'End Y pixel for "drag" when targetPath is omitted.' },
        fromRatio: {
          type: 'number',
          description:
            'Normalized 0..1 start position along targetPath major axis for "drag" (default: 0.25).',
        },
        toRatio: {
          type: 'number',
          description:
            'Normalized 0..1 end position along targetPath major axis for "drag" (default: 0.85).',
        },
        steps: {
          type: 'number',
          description: 'Intermediate pointer move steps for "drag" (2..24, default: 8).',
        },
        flowId: {
          type: 'string',
          description:
            'Optional screenFlow ID for "trigger_action" or "restart_flow" (defaults to primary flow).',
        },
        flowAction: {
          type: 'string',
          description: 'Action name to fire for "trigger_action" (e.g. "open_scenes").',
        },
        enableWriteback: {
          type: 'boolean',
          description:
            'Enable Live Play bidirectional local variable writeback so slider/switch/dropdown interactions sync peer bound labels (default: true).',
        },
        includeScreenshot: {
          type: 'boolean',
          description:
            'Attach the rendered LVGL PNG screenshot after the interaction (default: true).',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_export_project',
    description:
      'Run automated delivery preflight checks for JSON UI 0.1.1 structure and references, styleSet resolution, button fills and borders, unused templates, stale metadata, and flows. Measure all screens at the current resolution in their authored default state and return their screenshots by default, subject to the screenshot limits. Export a Runtime ZIP (`runtime-only`) or Full Project ZIP (`full-project`, including `studio.meta.json`). Review every screen visually (`visualReviewRequired: true`).',
    inputSchema: {
      type: 'object',
      properties: {
        layout: {
          type: 'string',
          enum: ['runtime-only', 'full-project'],
          description:
            '"runtime-only" (default) exports flat firmware/simulator JSON UI files; "full-project" includes `runtime/` + `studio.meta.json`.',
        },
        includeZipBase64: {
          type: 'boolean',
          description: 'Include base64-encoded ZIP archive bytes in the response (default: true).',
        },
        includeScreenshots: {
          type: 'boolean',
          default: true,
          description:
            'Include default-state PNGs for measured screens, up to 8 screens and 4 MiB of base64 data.',
        },
        triggerBrowserDownload: {
          type: 'boolean',
          description:
            'Also trigger a browser download of the ZIP file in UI Studio (default: false).',
        },
        sessionCode: { type: 'string' },
        sessionId: { type: 'string' },
      },
    },
  },
];

export const STUDIO_MCP_RESOURCES = [
  {
    uri: 'brookesia-studio://skills/design-workflow',
    name: 'Brookesia UI Studio Live Design Workflow Skill',
    description:
      'Best-practice workflow for 0->1 LVGL screen generation, componentization, round-screen ergonomics, and selection-scoped editing in UI Studio.',
    mimeType: 'text/markdown',
    content: STUDIO_DESIGN_SKILL_MARKDOWN,
  },
];

export const STUDIO_COMMIT_GRACE_MS = 5000;

export function tracksWorkspaceCommit(method) {
  return method === 'apply_ops' || method === 'undo_redo';
}

// Keep the same retry information on the browser RPC, HTTP MCP and stdio MCP paths.
export function rpcCommitDetails(source) {
  const { alreadyCommitted, commitStatus, partialResult } = source ?? {};
  return {
    ...(typeof alreadyCommitted === 'boolean'
      ? { alreadyCommitted, commitStatus: alreadyCommitted ? 'committed' : 'not_committed' }
      : commitStatus === 'unknown'
        ? { commitStatus }
        : {}),
    ...(partialResult !== undefined ? { partialResult } : {}),
  };
}

export function formatMcpToolResult(payload) {
  if (!payload || typeof payload !== 'object') {
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  }
  const { screenshotPngBase64, screenScreenshots, ...rest } = payload;
  const content = [{ type: 'text', text: JSON.stringify(rest, null, 2) }];
  if (typeof screenshotPngBase64 === 'string' && screenshotPngBase64.length > 0) {
    content.push({
      type: 'image',
      data: screenshotPngBase64,
      mimeType: 'image/png',
    });
  }
  if (Array.isArray(screenScreenshots)) {
    for (const screenshot of screenScreenshots) {
      if (
        typeof screenshot?.screenId !== 'string' ||
        typeof screenshot.pngBase64 !== 'string' ||
        !screenshot.pngBase64
      )
        continue;
      content.push(
        { type: 'text', text: `Screenshot: /${screenshot.screenId} (exported default state)` },
        { type: 'image', data: screenshot.pngBase64, mimeType: 'image/png' },
      );
    }
  }
  return {
    content,
    ...(payload.ok === false ? { isError: true } : {}),
  };
}

export function mapStudioToolToRpc(name, args = {}) {
  switch (name) {
    case 'studio_get_context':
      return {
        method: 'get_context',
        params: {
          includeScreenshot: Boolean(args.includeScreenshot),
          includeTree: Boolean(args.includeTree),
          includeDiagnostics: args.includeDiagnostics !== false,
        },
        timeoutMs: 25000,
      };
    case 'studio_inspect_screen':
      return {
        method: 'inspect_screen',
        params: {
          screenId: args.screenId,
          targetPath: args.targetPath,
          maxDepth: args.maxDepth,
          switchScreen: Boolean(args.switchScreen),
          includeScreenshot: Boolean(args.includeScreenshot),
        },
        timeoutMs: 25000,
      };
    case 'studio_apply_ops':
      return {
        method: 'apply_ops',
        params: {
          summary: args.summary,
          activeScreenId: args.activeScreenId,
          ops: args.ops,
          includeScreenshot: args.includeScreenshot !== false,
        },
        timeoutMs: 35000,
      };
    case 'studio_get_screenshot':
      return {
        method: 'get_screenshot',
        params: {
          screenId: args.screenId,
          includeCircleMask: args.includeCircleMask !== false,
        },
        timeoutMs: 25000,
      };
    case 'studio_undo_redo':
      return {
        method: 'undo_redo',
        params: {
          action: args.action,
          steps: args.steps,
          includeScreenshot: Boolean(args.includeScreenshot),
        },
        timeoutMs: 25000,
      };
    case 'studio_simulate_bindings':
      return {
        method: 'simulate_bindings',
        params: {
          screenId: args.screenId,
          values: args.values,
          reset: Boolean(args.reset),
          includeScreenshot: args.includeScreenshot !== false,
        },
        timeoutMs: 25000,
      };
    case 'studio_interact':
      return {
        method: 'interact',
        params: {
          action: args.action,
          targetPath: args.targetPath,
          x: args.x,
          y: args.y,
          fromX: args.fromX,
          fromY: args.fromY,
          toX: args.toX,
          toY: args.toY,
          fromRatio: args.fromRatio,
          toRatio: args.toRatio,
          steps: args.steps,
          flowId: args.flowId,
          flowAction: args.flowAction,
          enableWriteback: args.enableWriteback !== false,
          includeScreenshot: args.includeScreenshot !== false,
        },
        timeoutMs: 25000,
      };
    case 'studio_export_project':
      return {
        method: 'export_project',
        params: {
          layout: args.layout,
          includeZipBase64: args.includeZipBase64 !== false,
          includeScreenshots: args.includeScreenshots !== false,
          triggerBrowserDownload: Boolean(args.triggerBrowserDownload),
        },
        timeoutMs: 30000,
      };
    default:
      return null;
  }
}
