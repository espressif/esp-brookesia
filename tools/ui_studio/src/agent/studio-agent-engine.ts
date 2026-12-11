/**
 * Brookesia UI Studio — Shared Agent Collaboration & Transaction Engine
 *
 * Deep, transport-agnostic core shared by:
 *   1. The MCP Server + Live Local WebSocket Bridge (`brookesia-ui-studio-mcp` / `brookesia studio`)
 *   2. Future in-canvas AI Copilot / `⌘K` prompt bar
 *
 * Design principles (modeled on Figma's `$fig` + `get_design_context` + `get_screenshot` loop):
 *   - Selection-aware context (`activeScreenId` + `selectedPaths` + authored JSON + LVGL boxes)
 *   - Declarative batch transactions (`StudioAgentOp[]`) -> 1 turn = 1 WASM-validated commit = 1 Undo step
 *   - Ergonomic shorthand normalization (`text`, legacy snake_case/PascalCase, `templateRef` root overrides,
 *     auto CJK `${font.zh_CN}`, canonical `root.json` dependency ordering, template static-action stripping)
 *   - Deterministic LVGL geometry diagnostics (canvas overflow, parent clipping, circular bezel clipping)
 */

import { tr as localize } from '../i18n/index.ts';
import {
  analyzeTemplateUsagesInBundle,
  applyStaggerEntranceToScreen,
  areBundlesEqual,
  assertTemplateCoverage,
  assertObjectPatchable,
  assertObjectPatchPreservesReferences,
  buildAutoFontSetForBundle,
  buildConstantCandidatesMap,
  buildLayerPathMap,
  buildScreenLayerTree,
  cleanupOrphanedFlowTransitions,
  collectOutOfBoundsFrames,
  collectUsedActionsInBundle,
  convertContainerLayoutMode,
  countTemplateUsagesInBundle,
  createActiveScreensDraft,
  createResolvedScreenDraft,
  deleteNodesFromBundle,
  deleteScreenFromBundle,
  deleteTemplateFromBundle,
  diagnoseBundleCompatibility,
  ensureMainScreenFlow,
  ensurePlaceholderImageInBundle,
  extractTemplateFromNode,
  findEditableTextTargetPath,
  findNodeInBundle,
  hasCjkGlyphs,
  insertNodeIntoBundle,
  instantiateTemplateInBundle,
  listActiveTemplatesInBundle,
  listAllBindingsInBundle,
  listAuthoredScreensInBundle,
  listAuthoredTemplatesInBundle,
  listScreenFlowsInBundle,
  listScreensInBundle,
  listTemplatesInBundle,
  listTokensFromConstants,
  mergeMissingBuiltinFonts,
  mergeObjectPatch,
  moveNodeInTree,
  patchStyleObject,
  patchTemplateMasterInBundle,
  remapScreenNodeReferences,
  repairAotBindingTypeConflictInBundle,
  repairIncompatibleBindingFieldInBundle,
  repairNodeFontToZhInBundle,
  syncActionRenamesInFlows,
  updateNodeInBundle,
  updateScreenFlowInitial,
  updateTemplateOverrideInBundle,
  visitExpandedScreenNodes,
  wireWidgetNavigateToScreen,
} from '../ir/bundle-ops.ts';
import type {
  JsonUiAnimation,
  JsonUiEventBinding,
  JsonUiEventType,
  JsonUiLayout,
  JsonUiNode,
  JsonUiNodeType,
  JsonUiPackageBundle,
  JsonUiPlacement,
  JsonUiScreenAsset,
  JsonUiStyle,
  JsonUiTemplateAsset,
  StudioSidecarMeta,
  StudioVisualDocument,
  WasmResolvedFrame,
} from '../ir/types.ts';
import { encodeRgbaToPng } from '../ir/widget-catalog.ts';
import {
  chooseStudioScreenId,
  getConstantReferencePath,
  getStudioAssetAtLocation,
  getStudioConstants,
  getStudioReferencedStyles,
  getStudioStyleNames,
  listAssetLoadScopes,
  listManifestAssets,
  listManifestScopes,
  listResolvedStudioAssets,
  listScopedTemplateDefinitions,
  listStudioImages,
  replaceResolvedStudioAsset,
  resolveManifestAssetIds,
  resolveStudioAsset,
  resolveStudioConstant,
  resolveStudioString,
  rewriteManifestFileRegistrations,
  type CanvasResolution,
} from './studio-asset-resolution.ts';

// ============================================================================
// 1. Shorthand & Operation Types
// ============================================================================

export interface StudioShorthandNode {
  type: string;
  id?: string;
  templateId?: string;
  mountMode?: 'eager' | 'dynamic';
  commonProps?: JsonUiNode['commonProps'];
  labelProps?: JsonUiNode['labelProps'];
  imageProps?: JsonUiNode['imageProps'];
  rangeProps?: JsonUiNode['rangeProps'];
  toggleProps?: JsonUiNode['toggleProps'];
  textInputProps?: JsonUiNode['textInputProps'];
  dropdownProps?: JsonUiNode['dropdownProps'];
  lineProps?: JsonUiNode['lineProps'];
  tableProps?: JsonUiNode['tableProps'];
  keyboardProps?: JsonUiNode['keyboardProps'];
  canvasProps?: JsonUiNode['canvasProps'];
  frameViewProps?: JsonUiNode['frameViewProps'];
  layout?: JsonUiLayout | string;
  placement?: JsonUiPlacement;
  style?: JsonUiStyle;
  stateStyles?: Record<string, JsonUiStyle>;
  partStyles?: JsonUiNode['partStyles'];
  styleRefs?: string[];
  interactionRefs?: JsonUiNode['interactionRefs'];
  interaction_refs?: JsonUiNode['interactionRefs'];
  bindings?: Record<string, string>;
  /** Optional display format for bound value on labels/widgets: `{ prefix?, suffix? }` or template string like `"{value}°C"` */
  bindingFormat?: { prefix?: string; suffix?: string } | string | null;
  events?: JsonUiEventBinding[];
  animations?: JsonUiAnimation[];
  slots?: Record<string, JsonUiNode[]>;
  overrides?: Record<string, Record<string, unknown>>;
  /** Concise text shorthand: maps to `labelProps.text` (or child label on `button`, `textInputProps.text` on `textInput`) */
  text?: string;
  /** Concise value shorthand for `slider` / `arc` / `progressBar` (`number`) or `switch` / `checkbox` (`boolean`) */
  value?: number | boolean;
  min?: number;
  max?: number;
  checked?: boolean;
  placeholder?: string;
  options?: string[];
  src?: string;
  children?: StudioShorthandNode[];
}

export type StudioAgentOp =
  | {
      op: 'reset_project';
      projectName?: string;
      width?: number;
      height?: number;
      density?: number;
      screenShape?: 'rect' | 'circle';
      /** Initial empty screen ID to create (default 'home'; automatically pruned if replaced by another screen in the same batch) */
      initialScreenId?: string;
      /** Optional default screen background color (default '#090E17') */
      bgColor?: string;
    }
  | {
      op: 'set_canvas_spec';
      width?: number;
      height?: number;
      density?: number;
      screenShape?: 'rect' | 'circle';
      projectName?: string;
    }
  | {
      op: 'upsert_tokens';
      /** Nested or dot-keyed token map written into `constants/default.json` (e.g. `{ "colors.bgCanvas": "#0B1120", "colors.accent": "#38BDF8" }`) */
      constants?: Record<string, unknown>;
      /** Named reusable styles written into `styles/hub.json` (or `styleFile`). Uses Brookesia C++ flat `StyleSet` schema (`{ bgColor, radius, stateStyles?, partStyles? }`); legacy wrapped `{ style: { ... } }` is automatically flattened. */
      styles?: Record<string, Record<string, unknown>>;
      constantFile?: string;
      styleFile?: string;
    }
  | {
      op: 'upsert_screen';
      screenId: string;
      replaceExisting?: boolean;
      mountMode?: 'eager' | 'dynamic';
      style?: JsonUiStyle;
      layout?: JsonUiLayout;
      children?: StudioShorthandNode[];
      setInitial?: boolean;
      activate?: boolean;
    }
  | {
      op: 'delete_screen';
      screenId: string;
    }
  | {
      op: 'upsert_template';
      templateId: string;
      node: StudioShorthandNode;
    }
  | {
      op: 'delete_template';
      templateId: string;
    }
  | {
      op: 'prune_unused_assets';
      targets?: Array<'templates' | 'styles' | 'constants' | 'meta'>;
    }
  | {
      op: 'patch_template_master';
      templateId: string;
      relPath?: string;
      style?: Partial<JsonUiStyle>;
      layout?: Partial<JsonUiLayout>;
      placement?: Partial<JsonUiPlacement>;
    }
  | {
      op: 'extract_selection_to_template';
      /** Defaults to primary selected node path */
      path?: string;
      templateId: string;
    }
  | {
      op: 'instantiate_template';
      templateId: string;
      /** Defaults to selected container or active screen root */
      parentPath?: string;
      index?: number;
      id?: string;
      x?: number;
      y?: number;
      overrides?: Record<string, Record<string, unknown>>;
      selectInserted?: boolean;
    }
  | {
      op: 'insert_nodes';
      /** Defaults to selected container (if container) or active screen root `/${activeScreenId}` */
      parentPath?: string;
      index?: number;
      nodes: StudioShorthandNode[];
      selectInserted?: boolean;
    }
  | {
      op: 'replace_node';
      /** Defaults to primary selected node path (`selectedPaths[0]`) */
      targetPath?: string;
      node: StudioShorthandNode;
      preserveOriginalId?: boolean;
      selectReplaced?: boolean;
    }
  | {
      op: 'patch_nodes';
      /** Explicit node paths (`/<screenId>/...`); if omitted or `useSelection: true`, targets `selectedPaths` */
      targets?: string[];
      useSelection?: boolean;
      /** For `templateRef` targets, optional sub-node key inside `overrides` (defaults to `'.'` or target sub-node) */
      overrideTarget?: string;
      text?: string;
      style?: Partial<JsonUiStyle>;
      layout?: Partial<JsonUiLayout>;
      placement?: Partial<JsonUiPlacement>;
      labelProps?: Partial<NonNullable<JsonUiNode['labelProps']>>;
      buttonProps?: JsonUiNode['buttonProps'];
      rangeProps?: Partial<NonNullable<JsonUiNode['rangeProps']>>;
      toggleProps?: Partial<NonNullable<JsonUiNode['toggleProps']>>;
      dropdownProps?: Partial<NonNullable<JsonUiNode['dropdownProps']>>;
      textInputProps?: Partial<NonNullable<JsonUiNode['textInputProps']>>;
      imageProps?: Partial<NonNullable<JsonUiNode['imageProps']>>;
      commonProps?: Partial<NonNullable<JsonUiNode['commonProps']>>;
      keyboardProps?: Partial<NonNullable<JsonUiNode['keyboardProps']>>;
      styleRefs?: string[];
      interactionRefs?: string[];
      bindings?: Record<string, string | null>;
      bindingFormat?: { prefix?: string; suffix?: string } | string | null;
      events?: JsonUiEventBinding[];
      animations?: JsonUiAnimation[];
      overrides?: Record<string, Record<string, unknown>>;
    }
  | {
      op: 'convert_layout';
      /** Defaults to primary selected node path or active screen root */
      path?: string;
      mode: 'flexRow' | 'flexColumn' | 'free';
      gap?: number | string;
      mainAlign?: JsonUiLayout['mainAlign'];
      crossAlign?: JsonUiLayout['crossAlign'];
      padding?: number | string;
    }
  | {
      op: 'move_node';
      path: string;
      targetPath: string;
      position?: 'before' | 'inside' | 'after';
    }
  | {
      op: 'delete_nodes';
      paths?: string[];
      useSelection?: boolean;
    }
  | {
      op: 'batch_replace_color';
      fromColor: string;
      toColor: string;
      scopeScreenId?: string;
    }
  | {
      op: 'wire_flow';
      /** Defaults to primary selected node path */
      sourcePath?: string;
      eventType?: JsonUiEventType;
      action?: string;
      /** If true, throw on duplicate action name instead of auto-disambiguating for multi-trigger navigation */
      strictAction?: boolean;
      targetScreenId: string;
    }
  | {
      op: 'apply_stagger_entrance';
      screenId?: string;
      preset?: 'fade' | 'pop' | 'slide';
      stepDelayMs?: number;
    }
  | {
      op: 'auto_repair';
      fixes?: Array<
        'zh_fonts' | 'aot_binding_conflicts' | 'incompatible_bindings' | 'orphan_flows'
      >;
    };

export interface StudioAgentBatchRequest {
  /** Concise human-readable description shown in UI Studio's Undo stack (e.g. "新增双列温湿度卡片") */
  summary?: string;
  /** Optional screen to switch to before running relative operations */
  activeScreenId?: string;
  ops: StudioAgentOp[];
}

export interface StudioRuntimeSnapshot {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
  projectName: string;
  activeScreenId: string;
  selectedPaths: string[];
  mode: 'design' | 'interactive';
  kernelStatus: string;
  frames: WasmResolvedFrame[];
  bindingDocument?: StudioVisualDocument;
  historyIndex: number;
  historyTotal: number;
  historyLabel: string;
}

export interface CircleBezelClipInfo {
  path: string;
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  radiusPx: number;
  maxCornerDistancePx: number;
  intrusionPx: number;
  worstCorner: 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
}

export interface ParentClipInfo {
  path: string;
  parentPath: string;
  id: string;
  type: string;
  overflowLeft: number;
  overflowTop: number;
  overflowRight: number;
  overflowBottom: number;
}

export interface SiblingOverlapInfo {
  parentPath: string;
  pathA: string;
  pathB: string;
  idA: string;
  idB: string;
  overlapWidth: number;
  overlapHeight: number;
  overlapAreaRatio: number;
  hint: string;
}

export interface StudioGeometryHealth {
  canvasOutOfBounds: ReturnType<typeof collectOutOfBoundsFrames>;
  canvasOutOfBoundsTotalCount: number;
  canvasOutOfBoundsTruncated: boolean;
  parentClipped: ParentClipInfo[];
  parentClippedTotalCount: number;
  parentClippedTruncated: boolean;
  circleBezelClipped: CircleBezelClipInfo[];
  circleBezelClippedTotalCount: number;
  circleBezelClippedTruncated: boolean;
  siblingOverlaps: SiblingOverlapInfo[];
  siblingOverlapTotalCount: number;
  siblingOverlapsTruncated: boolean;
}

const GEOMETRY_SAMPLE_LIMIT = 50;

export interface StudioAgentAutoAdjustment {
  kind: 'horizontal_flex_template_width_rewrite';
  path: string;
  templateId?: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  reason: string;
  suggestion: string;
}

export interface StudioAgentBatchTransformResult {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
  projectName: string;
  activeScreenId: string;
  selectedPaths: string[];
  resolutionChanged: boolean;
  needsFullReload: boolean;
  changed: boolean;
  commitLabel: string;
  appliedNotes: string[];
  autoAdjustments?: StudioAgentAutoAdjustment[];
}

// ============================================================================
// 2. Canonical Normalizers (IR Purity & LLM Ergonomics)
// ============================================================================

const NODE_TYPE_ALIASES: Record<string, JsonUiNodeType> = {
  Screen: 'viewScreen',
  screen: 'viewScreen',
  ViewScreen: 'viewScreen',
  viewScreen: 'viewScreen',
  Container: 'container',
  container: 'container',
  frame: 'container',
  Frame: 'container',
  row: 'container',
  column: 'container',
  Label: 'label',
  label: 'label',
  text: 'label',
  Text: 'label',
  Button: 'button',
  button: 'button',
  Image: 'image',
  image: 'image',
  FrameView: 'frameView',
  frameView: 'frameView',
  TextInput: 'textInput',
  textInput: 'textInput',
  input: 'textInput',
  Slider: 'slider',
  slider: 'slider',
  Switch: 'switch',
  switch: 'switch',
  Checkbox: 'checkbox',
  checkbox: 'checkbox',
  Dropdown: 'dropdown',
  dropdown: 'dropdown',
  ProgressBar: 'progressBar',
  progressBar: 'progressBar',
  Spinner: 'spinner',
  spinner: 'spinner',
  Arc: 'arc',
  arc: 'arc',
  Line: 'line',
  line: 'line',
  Table: 'table',
  table: 'table',
  Keyboard: 'keyboard',
  keyboard: 'keyboard',
  Canvas: 'canvas',
  canvas: 'canvas',
  TemplateRef: 'templateRef',
  templateRef: 'templateRef',
  instance: 'templateRef',
  Slot: 'slot',
  slot: 'slot',
};

const EVENT_TYPE_ALIASES: Record<string, JsonUiEventType> = {
  pressed: 'pressed',
  Pressed: 'pressed',
  pressing: 'pressing',
  Pressing: 'pressing',
  press_lost: 'pressLost',
  PressLost: 'pressLost',
  pressLost: 'pressLost',
  released: 'released',
  Released: 'released',
  clicked: 'clicked',
  Clicked: 'clicked',
  click: 'clicked',
  tap: 'clicked',
  long_pressed: 'longPressed',
  LongPressed: 'longPressed',
  longPressed: 'longPressed',
  long_pressed_repeat: 'longPressedRepeat',
  LongPressedRepeat: 'longPressedRepeat',
  longPressedRepeat: 'longPressedRepeat',
  focused: 'focused',
  Focused: 'focused',
  defocused: 'defocused',
  Defocused: 'defocused',
  value_changed: 'valueChanged',
  ValueChanged: 'valueChanged',
  valueChanged: 'valueChanged',
  change: 'valueChanged',
  ready: 'ready',
  Ready: 'ready',
  cancel: 'cancel',
  Cancel: 'cancel',
  scroll: 'scroll',
  Scroll: 'scroll',
  gesture: 'gesture',
  Gesture: 'gesture',
};

const LEGACY_STYLE_KEY_MAP: Record<string, keyof JsonUiStyle> = {
  bg_color: 'bgColor',
  backgroundColor: 'bgColor',
  text_color: 'textColor',
  color: 'textColor',
  border_color: 'borderColor',
  border_width: 'borderWidth',
  cornerRadius: 'radius',
  borderRadius: 'radius',
  font_size: 'fontSize',
  pad_all: 'padding',
  padding_top: 'paddingTop',
  padding_right: 'paddingRight',
  padding_bottom: 'paddingBottom',
  padding_left: 'paddingLeft',
  line_color: 'lineColor',
  line_width: 'lineWidth',
  arc_color: 'arcColor',
  arc_width: 'arcWidth',
};

const TEMPLATE_REF_ROOT_ONLY_FIELDS = [
  'layout',
  'placement',
  'style',
  'styleRefs',
  'stateStyles',
  'partStyles',
  'events',
  'bindings',
  'animations',
  'commonProps',
  'labelProps',
  'rangeProps',
  'toggleProps',
  'dropdownProps',
  'textInputProps',
  'imageProps',
] as const;

function findTemplateSubNode(
  root: JsonUiNode | undefined,
  subKey: string,
  constants?: Record<string, unknown>,
): { node: JsonUiNode; relPath: string } | { ambiguous: true } | null {
  if (!root) return null;
  const cleanedKey = subKey.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleanedKey || cleanedKey === '.') return { node: root, relPath: '.' };
  const segs = cleanedKey.split('/').filter(Boolean);
  const childId = (child: JsonUiNode) =>
    constants && child.id ? resolveStudioString(child.id, constants) : child.id;
  let cur: JsonUiNode | undefined = root;
  for (const seg of segs) {
    cur = (cur?.children ?? []).find((ch) => childId(ch) === seg);
    if (!cur) break;
  }
  if (cur) return { node: cur, relPath: segs.join('/') };
  if (segs.length === 1) {
    const matches: Array<{ node: JsonUiNode; relPath: string }> = [];
    const walk = (children: JsonUiNode[] | undefined, prefix: string) => {
      if (!Array.isArray(children)) return;
      for (const n of children) {
        const id = n && childId(n);
        if (!id) continue;
        const rel = prefix ? `${prefix}/${id}` : id;
        if (id === segs[0]) matches.push({ node: n, relPath: rel });
        if (Array.isArray(n.children)) walk(n.children, rel);
      }
    };
    walk(root.children, '');
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return { ambiguous: true };
  }
  return null;
}

const sharedWidgetPropTypes: Record<string, readonly string[]> = {
  labelProps: ['label', 'checkbox'],
  rangeProps: ['slider', 'arc', 'progressBar'],
  toggleProps: ['switch', 'checkbox'],
};

function getIncompatibleOverrideField(patch: Record<string, unknown>, nodeType: string) {
  const widgetFields = Object.keys(patch);
  if (isJsonObject(patch.bindings)) {
    widgetFields.push(...Object.keys(patch.bindings).map((field) => field.split('.')[0]));
  }
  return widgetFields.find(
    (field) =>
      field.endsWith('Props') &&
      field !== 'commonProps' &&
      field !== `${nodeType}Props` &&
      !sharedWidgetPropTypes[field]?.includes(nodeType),
  );
}

function resolveExplicitAssetId(
  rawId: string,
  existingIds: Set<string>,
  fallbackPrefix: string,
  kindLabel: string,
): string {
  const trimmed = rawId.trim();
  if (existingIds.has(trimmed)) return trimmed;
  // Preserve explicit valid IDs (including hyphens like `home-page`) verbatim so they never
  // silently normalize onto and overwrite a distinct existing ID like `home_page`.
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
  const sanitized = sanitizeIdentifier(trimmed, fallbackPrefix);
  if (sanitized !== trimmed && existingIds.has(sanitized)) {
    throw new Error(
      `${kindLabel} ID '${trimmed}' normalizes to existing ID '${sanitized}'. Use an explicit unique ID (letters, digits, '_', '-') to avoid overwriting '${sanitized}'.`,
    );
  }
  return sanitized;
}

function assertGlobalTopLevelIdAvailable(
  bundle: JsonUiPackageBundle,
  id: string,
  resolution: CanvasResolution,
) {
  const entries = listManifestAssets(bundle, resolution).filter(({ confirmed }) => confirmed);
  const scopes = [
    {
      label: 'the current canvas resolution',
      entries,
      constants: getStudioConstants(bundle, resolution),
    },
    ...listManifestScopes(bundle),
  ];
  for (const scope of scopes) {
    for (const { asset } of scope.entries) {
      const entry = asset as Partial<JsonUiScreenAsset | JsonUiTemplateAsset>;
      if (
        (entry.type === 'viewScreen' || entry.type === 'viewTemplate') &&
        typeof entry.id === 'string' &&
        resolveStudioString(entry.id, scope.constants) === id
      ) {
        throw new Error(
          `Cannot register '${id}' globally because ${entry.type} '${entry.id}' resolves to the same top-level ID in ${scope.label}.`,
        );
      }
    }
  }
}

function getRenamedEventActions(
  nodePath: string,
  prevEvents: JsonUiEventBinding[],
  nextEvents: JsonUiEventBinding[],
) {
  const [screenId, ...relativePath] = nodePath.split('/').filter(Boolean);
  return prevEvents.flatMap((oldEvent) => {
    if (typeof oldEvent?.action !== 'string') return [];
    const eventType = normalizeEventType(oldEvent.type);
    const sameTypeOld = prevEvents.filter((e) => e && normalizeEventType(e.type) === eventType);
    const sameTypeNew = nextEvents.filter((e) => normalizeEventType(e.type) === eventType);
    if (sameTypeOld.length !== 1 || sameTypeNew.length !== 1) return [];
    const newAction = sameTypeNew[0].action;
    return typeof newAction === 'string' && newAction !== oldEvent.action
      ? [
          {
            oldAction: oldEvent.action,
            newAction,
            screenId,
            event: { relativePath: relativePath.join('/'), type: eventType },
          },
        ]
      : [];
  });
}

function shouldUpgradeToZhFont(currentFont: unknown, explicitStyleFont: unknown): boolean {
  if (explicitStyleFont) return false;
  return !currentFont || currentFont === '${font.default}';
}

function getTemplateButtonLabelPatch(
  bundle: JsonUiPackageBundle,
  instancePath: string,
  button: { node: JsonUiNode; relPath: string },
  labelProps: Record<string, unknown>,
  explicitStyleFont: unknown,
) {
  const label = button.node.children?.find((child) => child.type === 'label' && child.id);
  if (!label?.id) {
    throw new Error(
      `Template button '${instancePath}' (target '${button.relPath}') has no child label. Add a label to the template before patching its text.`,
    );
  }
  const labelKey = button.relPath === '.' ? label.id : `${button.relPath}/${label.id}`;
  const overrideStyle = findNodeInBundle(bundle, instancePath)?.overrides?.[labelKey]?.style;
  const font = (isJsonObject(overrideStyle) ? overrideStyle.font : undefined) ?? label.style?.font;
  const useZhFont =
    typeof labelProps.text === 'string' &&
    typeof (overrideStyle ?? label.style) !== 'string' &&
    hasCjkGlyphs(labelProps.text) &&
    shouldUpgradeToZhFont(font, explicitStyleFont);
  return {
    labelKey,
    patch: { labelProps, ...(useZhFont ? { style: { font: '${font.zh_CN}' } } : {}) },
  };
}

function allocateAssetFilePath(
  files: Record<string, unknown>,
  dir: string,
  baseId: string,
): string {
  const primary = `${dir}/${baseId}.json`;
  if (!(primary in files)) return primary;
  let suffix = 2;
  while (`${dir}/${baseId}_${suffix}.json` in files) {
    suffix++;
  }
  return `${dir}/${baseId}_${suffix}.json`;
}

export function remapSidecarPathMetadata(
  bundle: JsonUiPackageBundle,
  meta: StudioSidecarMeta,
  oldPath: string,
  newPath: string,
): StudioSidecarMeta {
  if (!oldPath || !newPath || oldPath === newPath) return meta;
  const remapRecord = <T>(rec: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!rec) return rec;
    let changed = false;
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k !== oldPath && !k.startsWith(`${oldPath}/`)) {
        out[k] = v;
        continue;
      }
      const destination = `${newPath}${k.slice(oldPath.length)}`;
      out[destination] = rec[destination] ?? v;
      if (doesMetaNodePathExistInBundle(bundle, k)) out[k] = v;
      changed = true;
    }
    return changed ? out : rec;
  };
  const nextBindingFormats = remapRecord(meta.bindingFormats);
  const nextNodes = remapRecord(meta.nodes);
  if (nextBindingFormats === meta.bindingFormats && nextNodes === meta.nodes) {
    return meta;
  }
  return {
    ...meta,
    ...(nextBindingFormats ? { bindingFormats: nextBindingFormats } : {}),
    ...(nextNodes ? { nodes: nextNodes } : {}),
  };
}

export function normalizeBindingFormatInput(
  raw: unknown,
  contextLabel = 'bindingFormat',
): { prefix?: string; suffix?: string } | null {
  if (raw === null) return null;
  if (typeof raw === 'string') {
    const match = raw.match(/^(.*?)(?:\{value\}|\{值\}|\{\})(.*)$/);
    if (!match) {
      throw new Error(
        `Invalid ${contextLabel} string '${raw}'. Use an object like { "prefix": "", "suffix": "°C" } or a template string containing {value} (e.g. "{value}°C" or "温度 {value}°C").`,
      );
    }
    const prefix = match[1] || '';
    const suffix = match[2] || '';
    const out: { prefix?: string; suffix?: string } = {};
    if (prefix) out.prefix = prefix;
    if (suffix) out.suffix = suffix;
    return out;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const allowedKeys = new Set(['prefix', 'suffix']);
    for (const k of Object.keys(obj)) {
      if (!allowedKeys.has(k)) {
        throw new Error(
          `Unsupported key '${k}' in ${contextLabel}. Valid format is { "prefix"?: string, "suffix"?: string } (or template string "{value}°C").`,
        );
      }
    }
    const out: { prefix?: string; suffix?: string } = {};
    if (obj.prefix !== undefined) {
      if (typeof obj.prefix !== 'string') {
        throw new Error(`${contextLabel}.prefix must be a string.`);
      }
      if (obj.prefix) out.prefix = obj.prefix;
    }
    if (obj.suffix !== undefined) {
      if (typeof obj.suffix !== 'string') {
        throw new Error(`${contextLabel}.suffix must be a string.`);
      }
      if (obj.suffix) out.suffix = obj.suffix;
    }
    return out;
  }
  throw new Error(
    `Invalid ${contextLabel}. Expected { "prefix"?: string, "suffix"?: string }, a "{value}..." template string, or null.`,
  );
}

export function doesMetaNodePathExistInBundle(
  bundle: JsonUiPackageBundle,
  nodePath: string,
): boolean {
  const parts = nodePath.split('/').filter(Boolean);
  const screenId = parts[0];
  if (!screenId) return false;
  const scopes = listManifestScopes(bundle);
  const templates = listAuthoredTemplatesInBundle(bundle);
  for (const screen of listAuthoredScreensInBundle(bundle)) {
    if (screen.id !== screenId && !screen.id.includes('${')) continue;
    const registeredScopes = scopes.filter(({ assets }) => assets.includes(screen));
    const namedScreen = { ...screen, id: screenId };
    for (const { constants } of registeredScopes.length ? registeredScopes : scopes) {
      if (resolveStudioString(screen.id, constants) !== screenId) continue;
      if (buildLayerPathMap(buildScreenLayerTree(namedScreen)).has(nodePath)) return true;
      let found = false;
      visitExpandedScreenNodes(
        namedScreen,
        // Variant predicates can overlap. Include every possible authored template definition
        // while resolving its ID and descendants with the constants of this scope.
        (id) =>
          templates.flatMap((template) =>
            template.node && resolveStudioString(template.id, constants) === id
              ? [template.node]
              : [],
          ),
        (_node, path) => {
          if (path === nodePath) found = true;
        },
        constants,
        (ref, path, id) => {
          if (
            path === nodePath ||
            (!id &&
              typeof ref.templateId === 'string' &&
              ref.templateId.includes('${') &&
              nodePath.startsWith(`${path}/`))
          ) {
            found = true;
          }
        },
      );
      if (found) return true;
    }
  }
  return false;
}

function pruneStaleSidecarMetadata(
  bundle: JsonUiPackageBundle,
  meta: StudioSidecarMeta,
): { meta: StudioSidecarMeta; prunedCount: number } {
  let prunedCount = 0;
  let nextNodes = meta.nodes;
  if (meta.nodes) {
    const keptNodes: StudioSidecarMeta['nodes'] = {};
    let changed = false;
    for (const [nodePath, info] of Object.entries(meta.nodes)) {
      if (doesMetaNodePathExistInBundle(bundle, nodePath)) {
        keptNodes[nodePath] = info;
      } else {
        changed = true;
        prunedCount++;
      }
    }
    if (changed) nextNodes = keptNodes;
  }
  let nextFormats = meta.bindingFormats;
  if (meta.bindingFormats) {
    const keptFormats: NonNullable<StudioSidecarMeta['bindingFormats']> = {};
    let changed = false;
    for (const [nodePath, fmt] of Object.entries(meta.bindingFormats)) {
      if (doesMetaNodePathExistInBundle(bundle, nodePath)) {
        keptFormats[nodePath] = fmt;
      } else {
        changed = true;
        prunedCount++;
      }
    }
    if (changed) nextFormats = keptFormats;
  }
  if (prunedCount === 0) return { meta, prunedCount: 0 };
  return {
    meta: {
      ...meta,
      nodes: nextNodes ?? {},
      ...(nextFormats !== undefined ? { bindingFormats: nextFormats } : {}),
    },
    prunedCount,
  };
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const NODE_PATCH_ALIASES = {
  commonProps: 'common_props',
  labelProps: 'label_props',
  buttonProps: 'button_props',
  imageProps: 'image_props',
  rangeProps: 'range_props',
  toggleProps: 'toggle_props',
  dropdownProps: 'dropdown_props',
  textInputProps: 'text_input_props',
  keyboardProps: 'keyboard_props',
  styleRefs: 'style_refs',
  interactionRefs: 'interaction_refs',
} as const;
const INTERACTION_REF_FIELDS = new Set(['interactionRefs']);

const NODE_PATCH_INNER_ALIASES: Record<string, Record<string, string>> = {
  dropdownProps: { selectedIndex: 'selected_index' },
  textInputProps: { maxLength: 'max_length' },
  layout: {
    flexFlow: 'flex_flow',
    mainAlign: 'main_align',
    crossAlign: 'cross_align',
    gridTemplateColumns: 'grid_template_columns',
    gridTemplateRows: 'grid_template_rows',
  },
  placement: {
    aspectRatio: 'aspect_ratio',
    relativeTo: 'relative_to',
    gridColumn: 'grid_column',
    gridRow: 'grid_row',
    gridColumnSpan: 'grid_column_span',
    gridRowSpan: 'grid_row_span',
    alignSelf: 'align_self',
    flexGrow: 'flex_grow',
  },
};

function canonicalizeNodePatchAliases<T extends Record<string, unknown>>(
  record: T,
  editedFields: ReadonlySet<string>,
): T {
  const result: Record<string, unknown> = { ...record };
  for (const [field, alias] of Object.entries(NODE_PATCH_ALIASES)) {
    if ((!editedFields.has(field) && !editedFields.has(alias)) || !Object.hasOwn(result, alias))
      continue;
    // The parser looks up interactionRefs by camelCase. Its other aliased node fields use snake_case first.
    if (field !== 'interactionRefs' || !Object.hasOwn(result, field)) result[field] = result[alias];
    delete result[alias];
  }
  for (const [field, aliases] of Object.entries(NODE_PATCH_INNER_ALIASES)) {
    const outerAlias = NODE_PATCH_ALIASES[field as keyof typeof NODE_PATCH_ALIASES];
    const current = result[field];
    if ((!editedFields.has(field) && !editedFields.has(outerAlias)) || !isJsonObject(current))
      continue;
    const canonical = { ...current };
    for (const [key, alias] of Object.entries(aliases)) {
      if (!Object.hasOwn(canonical, alias)) continue;
      canonical[key] = canonical[alias];
      delete canonical[alias];
    }
    result[field] = canonical;
  }
  return result as T;
}

function canonicalizeStyleSetKeys(entry: Record<string, unknown>): Record<string, unknown> {
  // The SDK prefers snake_case when imported JSON contains both spellings.
  const canonicalizeStates = ({ state_styles, ...style }: Record<string, unknown>) => {
    if (state_styles !== undefined) style.stateStyles = state_styles;
    return style;
  };
  const { part_styles, ...style } = canonicalizeStates(entry);
  const parts = part_styles === undefined ? style.partStyles : part_styles;
  if (isJsonObject(parts)) {
    style.partStyles = Object.fromEntries(
      Object.entries(parts).map(([key, part]) => [
        key,
        isJsonObject(part) ? canonicalizeStates(part) : part,
      ]),
    );
  } else if (parts !== undefined) {
    style.partStyles = parts;
  }
  return style;
}

function normalizeStyleSetEntry(
  rawEntry: Record<string, unknown>,
  existingEntry?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!isJsonObject(rawEntry)) {
    return undefined;
  }
  rawEntry = canonicalizeStyleSetKeys(rawEntry);
  const {
    style: existingStyle,
    stateStyles,
    partStyles,
    ...existingFlat
  } = isJsonObject(existingEntry) ? canonicalizeStyleSetKeys(existingEntry) : {};
  assertObjectPatchable(existingStyle, 'style');
  assertObjectPatchPreservesReferences({ stateStyles, partStyles }, rawEntry);
  const hasStructuredKeys =
    'style' in rawEntry || 'stateStyles' in rawEntry || 'partStyles' in rawEntry;

  const legacyStyle = isJsonObject(existingStyle) ? normalizeStyleObject(existingStyle) : undefined;
  const flatStyle = normalizeStyleObject(existingFlat);

  let nextStyle: Record<string, unknown> | undefined =
    legacyStyle || flatStyle ? { ...legacyStyle, ...flatStyle } : undefined;
  let nextStateStyles: Record<string, Record<string, unknown>> | undefined = isJsonObject(
    stateStyles,
  )
    ? structuredClone(stateStyles as Record<string, Record<string, unknown>>)
    : undefined;
  let nextPartStyles: Record<string, unknown> | undefined = isJsonObject(partStyles)
    ? structuredClone(partStyles)
    : undefined;

  if (hasStructuredKeys) {
    if (rawEntry.style && typeof rawEntry.style === 'object') {
      const normStyle = normalizeStyleObject(rawEntry.style as Record<string, unknown>);
      if (normStyle) nextStyle = { ...nextStyle, ...normStyle };
    }
    // Also accept any sibling flat style keys mixed alongside stateStyles/partStyles
    const flatExtras: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawEntry)) {
      if (k !== 'style' && k !== 'stateStyles' && k !== 'partStyles') {
        flatExtras[k] = v;
      }
    }
    if (Object.keys(flatExtras).length > 0) {
      const normExtras = normalizeStyleObject(flatExtras);
      if (normExtras) nextStyle = { ...nextStyle, ...normExtras };
    }
    if (rawEntry.stateStyles && typeof rawEntry.stateStyles === 'object') {
      nextStateStyles = nextStateStyles ?? {};
      for (const [stKey, stVal] of Object.entries(
        rawEntry.stateStyles as Record<string, unknown>,
      )) {
        if (stVal && typeof stVal === 'object') {
          const normSt = normalizeStyleObject(stVal as Record<string, unknown>);
          if (normSt)
            nextStateStyles[stKey] = { ...normalizeStyleObject(nextStateStyles[stKey]), ...normSt };
        }
      }
    }
    if (rawEntry.partStyles && typeof rawEntry.partStyles === 'object') {
      const mergedParts = nextPartStyles ?? {};
      for (const [partKey, rawPartVal] of Object.entries(
        rawEntry.partStyles as Record<string, unknown>,
      )) {
        if (!isJsonObject(rawPartVal)) {
          mergedParts[partKey] = structuredClone(rawPartVal);
          continue;
        }
        const existingPart = mergedParts[partKey];
        const {
          style: prevStyle,
          stateStyles: prevStates,
          ...prevFlat
        } = isJsonObject(existingPart) ? existingPart : {};
        const { style, stateStyles: patchedStates, ...flat } = rawPartVal;
        // The parser reads either the style wrapper or the flat properties. Preserve the
        // effective previous base before folding both patch forms into a single wrapper.
        const basePatch = {
          ...normalizeStyleObject(flat),
          ...normalizeStyleObject(isJsonObject(style) ? style : undefined),
        };
        if (style === undefined && Object.keys(basePatch).length) {
          assertObjectPatchable(prevStyle, `partStyles.${partKey}.style`);
        }
        const nextPart: Record<string, unknown> = {};
        if (style !== undefined && !isJsonObject(style)) {
          nextPart.style = style;
        } else if (
          prevStyle !== undefined &&
          !isJsonObject(prevStyle) &&
          style === undefined &&
          Object.keys(basePatch).length === 0
        ) {
          nextPart.style = prevStyle;
        } else {
          nextPart.style = {
            ...normalizeStyleObject(isJsonObject(prevStyle) ? prevStyle : prevFlat),
            ...basePatch,
          };
        }
        if (isJsonObject(patchedStates)) {
          const mergedStates = isJsonObject(prevStates) ? { ...prevStates } : {};
          for (const [key, value] of Object.entries(patchedStates)) {
            if (isJsonObject(value)) {
              const previousState = mergedStates[key];
              mergedStates[key] = {
                ...normalizeStyleObject(isJsonObject(previousState) ? previousState : undefined),
                ...normalizeStyleObject(value),
              };
            }
          }
          nextPart.stateStyles = mergedStates;
        } else if (patchedStates !== undefined || prevStates !== undefined) {
          nextPart.stateStyles = patchedStates === undefined ? prevStates : patchedStates;
        }
        mergedParts[partKey] = nextPart;
      }
      nextPartStyles = mergedParts;
    }
  } else {
    const normFlat = normalizeStyleObject(rawEntry);
    if (normFlat) {
      nextStyle = { ...nextStyle, ...normFlat };
    }
  }

  if (!nextStyle && !nextStateStyles && !nextPartStyles) return undefined;
  // Brookesia C++ `parse_style_set_object` reads base style properties (`bgColor`, `radius`, etc.)
  // directly at the top level of each `styleSet.styles["<name>"]` entry alongside `stateStyles`
  // and `partStyles` — a nested `style: { ... }` wrapper is silently ignored by C++ LVGL!
  return {
    ...nextStyle,
    ...(nextStateStyles && Object.keys(nextStateStyles).length > 0
      ? { stateStyles: nextStateStyles }
      : typeof stateStyles === 'string'
        ? { stateStyles }
        : {}),
    ...(nextPartStyles && Object.keys(nextPartStyles).length > 0
      ? { partStyles: nextPartStyles }
      : typeof partStyles === 'string'
        ? { partStyles }
        : {}),
  };
}

function resolveStyleRefCandidates(
  rawRef: string,
  constCandidates: Map<string, unknown[]>,
  depth = 0,
): { names: string[]; unresolved: boolean } {
  const trimmed = rawRef.trim();
  if (!trimmed) return { names: [], unresolved: false };
  if (!trimmed.includes('${')) {
    return { names: [trimmed], unresolved: false };
  }
  if (depth >= 8) {
    return { names: [], unresolved: true };
  }
  const wholeMatch = /^\$\{constant\.([A-Za-z0-9_.-]+)\}$/.exec(trimmed);
  if (wholeMatch) {
    const candidateVals = constCandidates.get(wholeMatch[1]);
    if (!candidateVals || candidateVals.length === 0) {
      return { names: [], unresolved: true };
    }
    const names = new Set<string>();
    let unresolved = false;
    for (const resolved of candidateVals) {
      if (typeof resolved === 'string') {
        const sub = resolveStyleRefCandidates(resolved, constCandidates, depth + 1);
        for (const n of sub.names) names.add(n);
        if (sub.unresolved) unresolved = true;
      } else if (Array.isArray(resolved)) {
        for (const item of resolved) {
          if (typeof item === 'string') {
            const sub = resolveStyleRefCandidates(item, constCandidates, depth + 1);
            for (const n of sub.names) names.add(n);
            if (sub.unresolved) unresolved = true;
          } else {
            unresolved = true;
          }
        }
      } else {
        unresolved = true;
      }
    }
    return { names: Array.from(names), unresolved };
  }

  // Expand inline `${constant.*}` placeholders across all variant combinations (capped at 64)
  const tokenRe = /\$\{constant\.([A-Za-z0-9_.-]+)\}/g;
  const parts: Array<string | string[]> = [];
  let lastIdx = 0;
  let unresolved = false;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(trimmed)) !== null) {
    if (m.index > lastIdx) parts.push(trimmed.slice(lastIdx, m.index));
    const vals = constCandidates.get(m[1]);
    const strVals = (vals ?? [])
      .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
      .map((v) => String(v));
    if (!vals || vals.length === 0 || strVals.length !== vals.length) {
      unresolved = true;
      parts.push(['']);
    } else {
      parts.push(Array.from(new Set(strVals)));
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < trimmed.length) parts.push(trimmed.slice(lastIdx));

  let expandedList = [''];
  for (const part of parts) {
    if (typeof part === 'string') {
      expandedList = expandedList.map((s) => s + part);
    } else {
      const next: string[] = [];
      for (const prefix of expandedList) {
        for (const v of part) {
          if (next.length >= 64) {
            unresolved = true;
            break;
          }
          next.push(prefix + v);
        }
        if (next.length >= 64) break;
      }
      expandedList = next;
    }
  }

  const names = new Set<string>();
  for (const exp of expandedList) {
    if (exp.includes('${')) {
      unresolved = true;
    } else if (exp.trim()) {
      const sub = resolveStyleRefCandidates(exp, constCandidates, depth + 1);
      for (const n of sub.names) names.add(n);
      if (sub.unresolved) unresolved = true;
    }
  }
  return { names: Array.from(names), unresolved };
}

function collectUsedStyleRefsInBundle(bundle: JsonUiPackageBundle): {
  used: Set<string>;
  hasUnresolvedDynamicRef: boolean;
} {
  const used = new Set<string>();
  let hasUnresolvedDynamicRef = false;

  // Collect ALL constant definitions across default and variant files so no variant's styles are pruned
  const constCandidates = buildConstantCandidatesMap(bundle);

  const addStyleRefString = (rawRef: string) => {
    const resolved = resolveStyleRefCandidates(rawRef, constCandidates);
    for (const n of resolved.names) used.add(n);
    if (resolved.unresolved) hasUnresolvedDynamicRef = true;
  };

  const collectKeyStyleRefs = (kbProps: unknown) => {
    const keyStyleRefs = isJsonObject(kbProps)
      ? (kbProps.key_style_refs ?? kbProps.keyStyleRefs)
      : kbProps;
    if (typeof keyStyleRefs === 'string' && keyStyleRefs.includes('${')) {
      hasUnresolvedDynamicRef = true;
    }
    if (!isJsonObject(keyStyleRefs)) return;
    for (const ref of Object.values(keyStyleRefs)) {
      if (typeof ref === 'string' && ref.trim()) addStyleRefString(ref);
    }
  };
  const walk = (node: unknown, referenceDepth = 0) => {
    if (hasUnresolvedDynamicRef) return;
    if (typeof node === 'string' && node.includes('${')) {
      const token = /^\$\{constant\.([A-Za-z0-9_.-]+)\}$/.exec(node.trim());
      const candidates = token ? constCandidates.get(token[1]) : undefined;
      if (!candidates?.length || referenceDepth >= 8) {
        hasUnresolvedDynamicRef = true;
        return;
      }
      for (const candidate of candidates) walk(candidate, referenceDepth + 1);
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, referenceDepth);
      return;
    }
    if (!isJsonObject(node)) return;
    const styleRefs = node.style_refs ?? node.styleRefs;
    if (Array.isArray(styleRefs)) {
      for (const ref of styleRefs) {
        if (typeof ref === 'string' && ref) addStyleRefString(ref);
      }
    } else if (typeof styleRefs === 'string') {
      addStyleRefString(styleRefs);
    }
    collectKeyStyleRefs(node.keyboard_props ?? node.keyboardProps);
    for (const map of [node.overrides, node.slots]) {
      if (isJsonObject(map)) {
        for (const value of Object.values(map)) walk(value, referenceDepth);
      } else if (typeof map === 'string' && map.includes('${')) {
        hasUnresolvedDynamicRef = true;
      }
    }
    walk(node.children, referenceDepth);
  };
  for (const { screen } of listScreensInBundle(bundle)) {
    walk(screen.node ?? (screen as unknown as JsonUiNode));
  }
  for (const tpl of listTemplatesInBundle(bundle)) {
    walk(tpl.asset.node);
  }
  // Also scan inline screens/templates inside root.json.assets and root.json.variants[].assets
  // so styles referenced by conditional resolution/theme variants are never pruned.
  const walkRootAssetList = (assetList: unknown) => {
    if (!Array.isArray(assetList)) return;
    for (const item of assetList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { type?: string; node?: JsonUiNode };
      if (obj.type === 'viewScreen' || obj.type === 'viewTemplate') {
        walk(obj.node ?? (obj as unknown as JsonUiNode));
      }
    }
  };
  const rootRaw = bundle.files['root.json'] as
    | { assets?: unknown[]; variants?: Array<{ assets?: unknown[] }> }
    | undefined;
  if (rootRaw && typeof rootRaw === 'object') {
    walkRootAssetList(rootRaw.assets);
    if (Array.isArray(rootRaw.variants)) {
      for (const variant of rootRaw.variants) {
        walkRootAssetList(variant?.assets);
      }
    }
  }
  return { used, hasUnresolvedDynamicRef };
}

function collectUsedConstantKeyPathsInBundle(bundle: JsonUiPackageBundle) {
  const referenced = new Set<string>();
  const aliasPrefixes = new Set<string>();
  const tokenRegex = /\$\{constant\.([^{}]+)\}/g;
  const extractTokensFromVal = (val: unknown, out: Set<string>) => {
    if (typeof val === 'string') {
      let m: RegExpExecArray | null;
      tokenRegex.lastIndex = 0;
      while ((m = tokenRegex.exec(val)) !== null) {
        out.add(m[1]);
      }
    } else if (Array.isArray(val)) {
      for (const item of val) extractTokensFromVal(item, out);
    } else if (val && typeof val === 'object') {
      for (const v of Object.values(val as Record<string, unknown>)) {
        extractTokensFromVal(v, out);
      }
    }
  };

  const candidates = buildConstantCandidatesMap(bundle);
  for (const [fp, raw] of Object.entries(bundle.files)) {
    if (fp === 'fontSet.json') continue;
    if (isJsonObject(raw) && raw.type === 'constant') {
      // A reference used as the whole data object is kept as authored.
      if (typeof raw.data === 'string') extractTokensFromVal(raw.data, referenced);
      continue;
    }
    extractTokensFromVal(raw, referenced);
  }

  // Each alias resolves its entire target object, whose members may contain more references.
  // Only enqueue authored references so even cyclic aliases reach a fixed point.
  for (const keyPath of referenced) {
    for (const value of candidates.get(keyPath) ?? []) extractTokensFromVal(value, referenced);
    for (let end = keyPath.indexOf('.'); end !== -1; end = keyPath.indexOf('.', end + 1)) {
      const prefix = keyPath.slice(0, end);
      for (const value of candidates.get(prefix) ?? []) {
        const target = typeof value === 'string' && getConstantReferencePath(value);
        if (target) {
          aliasPrefixes.add(prefix);
          referenced.add(target);
        }
      }
    }
  }
  return { referenced, aliasPrefixes };
}

function countConstantEntries(val: unknown): number {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    let total = 0;
    for (const child of Object.values(val as Record<string, unknown>)) {
      total += countConstantEntries(child);
    }
    return Math.max(1, total);
  }
  return 1;
}

function pruneUnusedConstantLeaves(
  obj: Record<string, unknown>,
  used: ReturnType<typeof collectUsedConstantKeyPathsInBundle>,
  prefix = '',
): { pruned: number; remaining: number } {
  let pruned = 0;
  let remaining = 0;
  for (const [k, v] of Object.entries(obj)) {
    const keyPath = prefix ? `${prefix}.${k}` : k;
    // If an object constant itself is referenced (e.g. `${constant.padding}`), keep its entire subtree.
    if (
      used.referenced.has(keyPath) ||
      (used.aliasPrefixes.has(keyPath) && typeof v === 'string' && getConstantReferencePath(v))
    ) {
      remaining += countConstantEntries(v);
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sub = pruneUnusedConstantLeaves(v as Record<string, unknown>, used, keyPath);
      pruned += sub.pruned;
      if (sub.remaining === 0) {
        delete obj[k];
      } else {
        remaining += sub.remaining;
      }
    } else {
      delete obj[k];
      pruned++;
    }
  }
  return { pruned, remaining };
}

function sanitizeIdentifier(raw: string | undefined, fallbackPrefix: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallbackPrefix;
}

function normalizeNodeId(raw: string | undefined, fallbackPrefix: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  // Hyphens are valid in node IDs and in relative view references.
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed)
    ? trimmed
    : sanitizeIdentifier(raw, fallbackPrefix);
}

function normalizePartialLayoutPatch(
  layout: Record<string, unknown> | string | undefined,
): Partial<JsonUiLayout> | undefined {
  if (typeof layout === 'string') {
    return normalizeLayoutObject(layout);
  }
  if (!layout || typeof layout !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(layout)) {
    if (v !== undefined) out[k] = v;
  }
  return Object.keys(out).length > 0 ? (out as Partial<JsonUiLayout>) : undefined;
}

function normalizeStyleObject(style: Record<string, unknown> | undefined): JsonUiStyle | undefined {
  if (!style || typeof style !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined || v === null) continue;
    const mappedKey = LEGACY_STYLE_KEY_MAP[k] ?? k;
    out[mappedKey] = v;
  }
  return Object.keys(out).length > 0 ? (out as JsonUiStyle) : undefined;
}

function normalizeLayoutObject(
  layout: Record<string, unknown> | string | undefined,
  shorthandType?: string,
): JsonUiLayout | undefined {
  if (typeof layout === 'string') {
    if (layout === 'flex_row' || layout === 'row' || layout === 'horizontal') {
      return {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'center',
        gap: '8dp',
      };
    }
    if (layout === 'flex_column' || layout === 'column' || layout === 'vertical') {
      return {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '8dp',
      };
    }
    if (layout === 'none' || layout === 'free' || layout === 'absolute') {
      return { type: 'none' };
    }
  }
  if (!layout || typeof layout !== 'object') {
    if (shorthandType === 'row') {
      return {
        type: 'flex',
        flexFlow: 'row',
        mainAlign: 'start',
        crossAlign: 'center',
        gap: '8dp',
      };
    }
    if (shorthandType === 'column') {
      return {
        type: 'flex',
        flexFlow: 'column',
        mainAlign: 'start',
        crossAlign: 'stretch',
        gap: '8dp',
      };
    }
    return undefined;
  }
  const out: JsonUiLayout = { ...(layout as JsonUiLayout) };
  if (
    !out.type &&
    (shorthandType === 'row' ||
      shorthandType === 'column' ||
      out.flexFlow ||
      out.mainAlign ||
      out.crossAlign ||
      out.gap !== undefined)
  ) {
    out.type = 'flex';
  }
  if (out.type === 'flex' && !out.flexFlow) {
    out.flexFlow = shorthandType === 'row' ? 'row' : 'column';
  }
  return out;
}

function normalizeEventType(type: unknown): JsonUiEventType {
  const rawType = typeof type === 'string' ? type : 'clicked';
  return EVENT_TYPE_ALIASES[rawType] ?? (rawType as JsonUiEventType);
}

function normalizeEventsList(events: unknown): JsonUiEventBinding[] | undefined {
  if (!Array.isArray(events)) return undefined;
  const result: JsonUiEventBinding[] = [];
  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const ev = { ...(raw as Record<string, unknown>) };
    ev.type = normalizeEventType(ev.type);
    result.push(ev as JsonUiEventBinding);
  }
  return result;
}

function stripTemplateMasterActions(events: JsonUiEventBinding[], id: string, notes: string[]) {
  for (const event of events) {
    if (!event.action) continue;
    notes.push(
      localize(
        `已从组件母版节点 '${id}' 移除静态事件 action '${event.action}'（避免多实例全局 action 冲突；请在实例化 overrides 中按需传入）`,
        `Removed static event action '${event.action}' from template master node '${id}' (avoids global action conflicts across instances; pass it in instance overrides instead)`,
      ),
    );
    delete event.action;
  }
  return events.filter((event) => Array.isArray(event.effects) && event.effects.length > 0);
}

function normalizeTemplateSlotEvents(node: JsonUiNode, notes: string[]) {
  const id = node.id ?? node.type;
  const events = normalizeEventsList(node.events);
  if (events) {
    const stripped = stripTemplateMasterActions(events, id, notes);
    if (stripped.length) node.events = stripped;
    else delete node.events;
  }
  for (const patch of Object.values(node.overrides ?? {})) {
    if (!isJsonObject(patch)) continue;
    const overrideEvents = normalizeEventsList(patch.events);
    if (overrideEvents) patch.events = stripTemplateMasterActions(overrideEvents, id, notes);
  }
  for (const child of node.children ?? []) normalizeTemplateSlotEvents(child, notes);
  for (const children of Object.values(node.slots ?? {})) {
    for (const child of children) normalizeTemplateSlotEvents(child, notes);
  }
}

function normalizeRootAssetPath(assetPath: string): string | undefined {
  const segments: string[] = [];
  for (const part of assetPath.replace(/\\/g, '/').split('/')) {
    if (part === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else if (part && part !== '.') {
      segments.push(part);
    }
  }
  return segments.join('/');
}

/**
 * Registers an asset path in `root.json` following C++ `parser_document.cpp` load dependency order:
 * constants -> styles -> images -> templates -> screens -> flows.
 */
export function registerAssetOrderedInRoot(
  files: Record<string, unknown>,
  assetPath: string,
): void {
  const cleanPath = normalizeRootAssetPath(assetPath);
  // `fontSet.json` is an external sibling font table for AOT/runtime font loading,
  // NEVER a `root.json` document asset (C++ rejects `Document asset type 'fontSet' is not supported`).
  if (!cleanPath || cleanPath === 'fontSet.json') return;
  const rawRoot = files['root.json'];
  const rootObj: {
    version: string;
    assets: unknown[];
    variants?: Array<{ assets?: unknown[] }>;
  } =
    rawRoot && typeof rawRoot === 'object'
      ? (structuredClone(rawRoot) as {
          version: string;
          assets: unknown[];
          variants?: Array<{ assets?: unknown[] }>;
        })
      : { version: '0.1.1', assets: [] };

  const assets = Array.isArray(rootObj.assets) ? [...rootObj.assets] : [];
  if (assets.some((a) => typeof a === 'string' && normalizeRootAssetPath(a) === cleanPath)) {
    return;
  }
  // Preserve variant-scoped registration: if already listed in any root.json.variants[].assets,
  // do NOT promote it into unconditional top-level assets.
  if (
    Array.isArray(rootObj.variants) &&
    rootObj.variants.some(
      (v) =>
        v &&
        typeof v === 'object' &&
        Array.isArray(v.assets) &&
        v.assets.some((a) => typeof a === 'string' && normalizeRootAssetPath(a) === cleanPath),
    )
  ) {
    return;
  }

  const ranksByType: Record<string, number> = {
    fontSet: 10,
    constant: 20,
    styleSet: 30,
    imageSet: 40,
    interactionTemplate: 45,
    viewTemplate: 50,
    viewScreen: 60,
    screenFlow: 70,
  };
  const rankOf = (entry: unknown): number => {
    const path = typeof entry === 'string' ? normalizeRootAssetPath(entry) : undefined;
    const asset = typeof entry === 'string' && path ? (files[path] ?? files[entry]) : entry;
    if (
      isJsonObject(asset) &&
      typeof asset.type === 'string' &&
      Object.hasOwn(ranksByType, asset.type)
    ) {
      return ranksByType[asset.type];
    }
    if (typeof entry !== 'string') return 0;
    if (!path) return 55;
    if (path === 'fontSet.json' || path.startsWith('fonts/')) return 10;
    if (path.startsWith('constants/')) return 20;
    if (path.startsWith('styles/')) return 30;
    if (path.startsWith('images/')) return 40;
    if (path.startsWith('templates/')) return 50;
    if (path.startsWith('screens/')) return 60;
    if (path.startsWith('flows/')) return 70;
    return 55;
  };

  const myRank = rankOf(cleanPath);
  const ranks = assets.map(rankOf);
  const lastPeer = ranks.lastIndexOf(myRank);
  const insertAt = lastPeer >= 0 ? lastPeer + 1 : ranks.findIndex((rank) => rank > myRank);
  assets.splice(insertAt >= 0 ? insertAt : assets.length, 0, cleanPath);
  rootObj.version = rootObj.version || '0.1.1';
  rootObj.assets = assets;
  files['root.json'] = rootObj;
}

function syncExistingFontSetIfPresent(files: Record<string, unknown>): void {
  if (!Object.hasOwn(files, 'fontSet.json')) return;
  const generated = buildAutoFontSetForBundle({ files });
  if (generated) files['fontSet.json'] = mergeMissingBuiltinFonts(files['fontSet.json'], generated);
}

interface NormalizeContext {
  inStructuredParent: boolean;
  parentFlexFlow?: 'row' | 'column';
  siblingCount?: number;
  parentPath?: string;
  styleLookup?: { bundle: JsonUiPackageBundle; resolution: CanvasResolution };
  resolveTemplate?: (id: string) => JsonUiTemplateAsset | undefined;
  collectedBindingFormats?: Record<string, { prefix?: string; suffix?: string } | null>;
  usedIdsInParent: Set<string>;
  usedActionsGlobal: Set<string>;
  stripActionsForTemplateMaster?: boolean;
  notes: string[];
  autoAdjustments?: StudioAgentAutoAdjustment[];
  needsPlaceholderImage: boolean;
}

function getFlexFlowAxis(layout: JsonUiLayout | undefined): 'row' | 'column' | undefined {
  if (!layout || layout.type !== 'flex') return undefined;
  const flow = String(layout.flex_flow ?? layout.flexFlow ?? 'row').toLowerCase();
  return flow.startsWith('column') ? 'column' : 'row';
}

function normalizeEventActionPreservingValid(
  rawActionInput: string,
  fallbackId: string,
  usedActionsGlobal: Set<string>,
): string {
  const rawAction = rawActionInput.trim();
  const hasInvalidChar =
    !rawAction ||
    /\s/.test(rawAction) ||
    Array.from(rawAction).some((ch) => ch.charCodeAt(0) <= 0x1f || ch.charCodeAt(0) === 0x7f);
  let act = hasInvalidChar ? sanitizeIdentifier(rawAction, fallbackId) : rawAction;
  while (usedActionsGlobal.has(act)) {
    act = `${act}_2`;
  }
  usedActionsGlobal.add(act);
  return act;
}

export function normalizeShorthandNode(
  input: StudioShorthandNode,
  ctx: NormalizeContext,
): JsonUiNode {
  const hasExplicitType = input.type !== undefined && String(input.type).trim() !== '';
  const rawType = hasExplicitType ? String(input.type).trim() : 'container';
  const mappedType = NODE_TYPE_ALIASES[rawType];
  if (hasExplicitType && !mappedType) {
    throw new Error(
      `Unsupported widget type '${rawType}'. Supported widget types include: container, label, button, switch, slider, arc, bar, image, dropdown, checkbox, textInput, spinner, chart, calendar, list, roller, scale, tabview, tileview, qrcode, templateRef.`,
    );
  }
  const canonicalType: JsonUiNodeType = mappedType ?? 'container';

  const basePrefix =
    canonicalType === 'templateRef' && input.templateId ? input.templateId : canonicalType;
  let id = normalizeNodeId(input.id, basePrefix);
  if (ctx.usedIdsInParent.has(id)) {
    let idx = 2;
    while (ctx.usedIdsInParent.has(`${id}_${idx}`)) idx++;
    id = `${id}_${idx}`;
  }
  ctx.usedIdsInParent.add(id);

  const interactionRefs = Object.hasOwn(input, 'interactionRefs')
    ? input.interactionRefs
    : input.interaction_refs;

  const currentNodePath = ctx.parentPath ? `${ctx.parentPath}/${id}` : undefined;
  if (input.bindingFormat !== undefined) {
    if (ctx.stripActionsForTemplateMaster) {
      throw new Error(
        `bindingFormat cannot be set on template master node '${id}' inside upsert_template because bindingFormat is stored per screen instance in studio.meta.json. Set bindingFormat on the screen instance (for example via patch_nodes with overrideTarget: '${id}').`,
      );
    }
    const normalizedFmt = normalizeBindingFormatInput(
      input.bindingFormat,
      `bindingFormat on '${currentNodePath || id}'`,
    );
    if (ctx.collectedBindingFormats && currentNodePath) {
      ctx.collectedBindingFormats[currentNodePath] = normalizedFmt;
    }
  }

  // Special handling for `templateRef`: keep top-level clean & lift misplaced props into `overrides['.']`
  if (canonicalType === 'templateRef') {
    const rawTplId = typeof input.templateId === 'string' ? input.templateId.trim() : '';
    const exactExistingTpl = rawTplId ? ctx.resolveTemplate?.(rawTplId) : undefined;
    const templateId = getConstantReferencePath(rawTplId)
      ? rawTplId
      : (exactExistingTpl?.id ?? sanitizeIdentifier(input.templateId, 'template'));
    const masterTpl =
      exactExistingTpl ?? (templateId !== rawTplId ? ctx.resolveTemplate?.(templateId) : undefined);
    const overrides: Record<string, Record<string, unknown>> = {};
    if (input.overrides && typeof input.overrides === 'object') {
      for (const [subKey, rawSubPatch] of Object.entries(input.overrides)) {
        if (!rawSubPatch || typeof rawSubPatch !== 'object') continue;
        const subPatch = canonicalizeNodePatchAliases(
          structuredClone(rawSubPatch),
          INTERACTION_REF_FIELDS,
        );
        // Allow `{ text: "..." }` shorthand inside `overrides.<subNodeId>` with widget-type awareness
        if (typeof subPatch.text === 'string') {
          const subNode = findTemplateSubNode(masterTpl?.node, subKey);
          if (subNode && 'node' in subNode && subNode.node.type === 'textInput') {
            subPatch.textInputProps = {
              ...(subPatch.textInputProps as Record<string, unknown> | undefined),
              text: subPatch.text,
            };
          } else if (!subPatch.labelProps) {
            subPatch.labelProps = { text: subPatch.text };
          }
          delete subPatch.text;
        }
        if (subPatch.style && typeof subPatch.style === 'object') {
          subPatch.style = normalizeStyleObject(subPatch.style as Record<string, unknown>);
        }
        if (subPatch.layout !== undefined) {
          const normSubLayout = normalizePartialLayoutPatch(
            subPatch.layout as Record<string, unknown> | string,
          );
          if (normSubLayout) subPatch.layout = normSubLayout;
        }
        overrides[subKey] = subPatch;
      }
    }

    const rootOverride: Record<string, unknown> = { ...overrides['.'] };
    if (interactionRefs !== undefined)
      rootOverride.interactionRefs = structuredClone(interactionRefs);
    for (const field of TEMPLATE_REF_ROOT_ONLY_FIELDS) {
      const val = (input as unknown as Record<string, unknown>)[field];
      if (val !== undefined) {
        if (field === 'style') {
          rootOverride[field] = normalizeStyleObject(val as Record<string, unknown>);
        } else if (field === 'layout') {
          const normLayout = normalizePartialLayoutPatch(val as Record<string, unknown> | string);
          if (normLayout) rootOverride[field] = normLayout;
        } else {
          rootOverride[field] = structuredClone(val);
        }
      }
    }
    const masterPlacement = masterTpl?.node.placement;
    const existingPlacement = rootOverride.placement
      ? ({ ...(rootOverride.placement as JsonUiPlacement) } as JsonUiPlacement)
      : undefined;
    const desiredMode: JsonUiPlacement['mode'] = ctx.inStructuredParent ? 'flow' : 'absolute';

    // Only synthesize root placement override when needed (avoid overwriting master flow placement)
    if (existingPlacement) {
      if (!existingPlacement.mode) {
        existingPlacement.mode = desiredMode;
      }
      if (existingPlacement.mode === 'absolute') {
        if (existingPlacement.x === undefined && masterPlacement?.x === undefined) {
          existingPlacement.x = '24dp';
        }
        if (existingPlacement.y === undefined && masterPlacement?.y === undefined) {
          existingPlacement.y = '24dp';
        }
      }
      rootOverride.placement = existingPlacement;
    } else if (!masterPlacement || masterPlacement.mode !== desiredMode) {
      rootOverride.placement = {
        mode: desiredMode,
        ...(desiredMode === 'absolute' ? { x: '24dp', y: '24dp' } : {}),
      };
    }

    // Prevent multi-instance horizontal Flex stacking when template master uses width:'match'
    if (ctx.parentFlexFlow === 'row' && (ctx.siblingCount ?? 1) >= 2) {
      const effPlacement = (rootOverride.placement ?? {}) as JsonUiPlacement;
      const effectiveWidth = effPlacement.width ?? masterPlacement?.width;
      const effectiveFlexGrow = effPlacement.flexGrow ?? masterPlacement?.flexGrow;
      if (
        effectiveWidth === 'match' &&
        !(typeof effectiveFlexGrow === 'number' && effectiveFlexGrow > 0)
      ) {
        rootOverride.placement = {
          ...(masterPlacement?.height ? { height: masterPlacement.height } : {}),
          ...effPlacement,
          mode: 'flow',
          width: '120dp',
          flexGrow: 1,
        };
        const instPath = ctx.parentPath ? `${ctx.parentPath}/${id}` : id;
        ctx.autoAdjustments?.push({
          kind: 'horizontal_flex_template_width_rewrite',
          path: instPath,
          templateId: input.templateId,
          before: { width: effectiveWidth, flexGrow: effectiveFlexGrow ?? null },
          after: { mode: 'flow', width: '120dp', flexGrow: 1 },
          reason:
            'Template master uses width:"match" inside a horizontal Flex row, which causes sibling instances to stack/overlap in LVGL.',
          suggestion:
            'Instance override was updated while the template master still keeps width:"match". Update the template master via patch_template_master if all instances live in horizontal Flex rows.',
        });
        ctx.notes.push(
          localize(
            `横向 Flex 容器内检测到模板实例 '${id}' 继承了 width:'match'，已自动设为 width:'120dp' + flexGrow:1 以避免同位置重叠（母版仍保持 width:'match'）`,
            `Template instance '${id}' inside a horizontal Flex container inherited width:'match'; automatically set width:'120dp' + flexGrow:1 to prevent overlap (master keeps width:'match')`,
          ),
        );
      }
    }

    if (Object.keys(rootOverride).length > 0) {
      overrides['.'] = rootOverride;
    }

    // Deduplicate or strip static actions inside overrides
    for (const subPatch of Object.values(overrides)) {
      if (Array.isArray(subPatch.events)) {
        const normEvs = normalizeEventsList(subPatch.events) ?? [];
        for (const ev of normEvs) {
          if (ctx.stripActionsForTemplateMaster && ev.action) {
            delete ev.action;
          } else if (ev.action) {
            ev.action = normalizeEventActionPreservingValid(
              ev.action,
              `${id}_act`,
              ctx.usedActionsGlobal,
            );
          }
        }
        subPatch.events = normEvs;
      }
    }

    // Slot replacements remain part of the master and can expand in every instance.
    const slots = input.slots && structuredClone(input.slots);
    if (slots && ctx.stripActionsForTemplateMaster) {
      for (const children of Object.values(slots)) {
        for (const child of children) normalizeTemplateSlotEvents(child, ctx.notes);
      }
    }
    return {
      type: 'templateRef',
      id,
      templateId,
      overrides,
      ...(slots ? { slots } : {}),
    };
  }

  const normalizedStyle = normalizeStyleObject(input.style as Record<string, unknown> | undefined);
  const normalizedLayout = normalizeLayoutObject(
    input.layout as Record<string, unknown> | string | undefined,
    rawType,
  );

  // Placement defaults conditioned on parent layout
  const rawPlacement = input.placement ? { ...input.placement } : {};
  const mode: JsonUiPlacement['mode'] =
    rawPlacement.mode ?? (ctx.inStructuredParent ? 'flow' : 'absolute');
  const defaultWrap = canonicalType === 'label' || canonicalType === 'checkbox';
  const inMultiItemRowFlex =
    ctx.inStructuredParent && ctx.parentFlexFlow === 'row' && (ctx.siblingCount ?? 1) >= 2;
  const placement: JsonUiPlacement = {
    ...rawPlacement,
    mode,
    width:
      rawPlacement.width ??
      (defaultWrap
        ? 'wrap'
        : canonicalType === 'container' && inMultiItemRowFlex
          ? '120dp'
          : canonicalType === 'container' && ctx.inStructuredParent
            ? 'match'
            : '120dp'),
    height:
      rawPlacement.height ??
      (defaultWrap
        ? 'wrap'
        : canonicalType === 'container' && ctx.inStructuredParent
          ? 'wrap'
          : '44dp'),
  };
  if (
    canonicalType === 'container' &&
    inMultiItemRowFlex &&
    rawPlacement.width === undefined &&
    placement.flexGrow === undefined
  ) {
    placement.flexGrow = 1;
  }
  if (mode === 'absolute') {
    if (placement.x === undefined) placement.x = '16dp';
    if (placement.y === undefined) placement.y = '16dp';
  } else if (mode !== 'relative') {
    delete placement.x;
    delete placement.y;
  }

  const node: JsonUiNode = {
    type: canonicalType,
    id,
    placement,
  };

  if (normalizedLayout) {
    node.layout = normalizedLayout;
  } else if (canonicalType === 'container') {
    node.layout = { type: 'none' };
  } else if (canonicalType === 'button') {
    node.layout = {
      type: 'flex',
      flexFlow: 'row',
      mainAlign: 'center',
      crossAlign: 'center',
    };
  }

  if (normalizedStyle) {
    node.style = normalizedStyle;
  }
  if (input.stateStyles) node.stateStyles = structuredClone(input.stateStyles);
  if (input.partStyles) node.partStyles = structuredClone(input.partStyles);
  if (input.styleRefs) node.styleRefs = [...input.styleRefs];
  if (interactionRefs !== undefined) node.interactionRefs = structuredClone(interactionRefs);
  if (input.commonProps) node.commonProps = structuredClone(input.commonProps);
  if (input.animations) node.animations = structuredClone(input.animations);
  if (input.bindings) {
    node.bindings = { ...input.bindings };
  }

  const hasStyleRefs = Array.isArray(node.styleRefs) && node.styleRefs.length > 0;

  // Widget-specific props & shorthands
  if (canonicalType === 'label') {
    const text = input.labelProps?.text ?? input.text ?? '文本';
    node.labelProps = { ...input.labelProps, text };
    node.style = {
      ...(hasStyleRefs ? {} : { fontSize: 15, textColor: '#F8FAFC' }),
      ...node.style,
    };
    if (!node.style.font && (hasCjkGlyphs(text) || !hasStyleRefs)) {
      node.style.font = '${font.zh_CN}';
    }
  } else if (canonicalType === 'checkbox') {
    const text = input.labelProps?.text ?? input.text ?? '选项';
    node.labelProps = { ...input.labelProps, text };
    node.toggleProps = {
      checked: typeof input.checked === 'boolean' ? input.checked : Boolean(input.value ?? false),
      ...input.toggleProps,
    };
    node.style = {
      font: '${font.zh_CN}',
      ...(hasStyleRefs ? {} : { fontSize: 14, textColor: '#F8FAFC' }),
      ...node.style,
    };
  } else if (canonicalType === 'switch') {
    node.toggleProps = {
      checked: typeof input.checked === 'boolean' ? input.checked : Boolean(input.value ?? false),
      ...input.toggleProps,
    };
    if (!hasStyleRefs) {
      node.style = {
        bgColor: '#334155',
        radius: '14dp',
        ...node.style,
      };
      const switchRadius = node.style.radius ?? '14dp';
      const existingInd = node.partStyles?.indicator;
      const existingKnob = node.partStyles?.knob;
      node.partStyles = {
        ...node.partStyles,
        indicator: {
          ...existingInd,
          style: {
            radius: switchRadius,
            bgColor: node.style.bgColor ?? '#334155',
            ...existingInd?.style,
          },
          stateStyles: {
            ...existingInd?.stateStyles,
            checked: existingInd?.stateStyles?.checked
              ? { radius: switchRadius, ...existingInd.stateStyles.checked }
              : { bgColor: '#38BDF8', radius: switchRadius },
          },
        },
        knob: {
          ...existingKnob,
          style: { bgColor: '#F8FAFC', radius: '12dp', ...existingKnob?.style },
        },
      };
    }
  } else if (
    canonicalType === 'slider' ||
    canonicalType === 'arc' ||
    canonicalType === 'progressBar'
  ) {
    node.rangeProps = {
      min: input.min ?? input.rangeProps?.min ?? 0,
      max: input.max ?? input.rangeProps?.max ?? 100,
      value: typeof input.value === 'number' ? input.value : (input.rangeProps?.value ?? 50),
      step: input.rangeProps?.step ?? 1,
    };
    if (canonicalType === 'arc') {
      if (!hasStyleRefs) {
        node.style = {
          arcColor: '#1E293B',
          arcWidth: '10dp',
          arcRounded: true,
          ...node.style,
        };
      }
      if (!hasStyleRefs || node.partStyles) {
        const existingInd = node.partStyles?.indicator;
        const existingKnob = node.partStyles?.knob;
        node.partStyles = {
          ...node.partStyles,
          indicator: {
            ...existingInd,
            style: {
              arcColor: '#38BDF8',
              arcWidth: node.style?.arcWidth ?? '10dp',
              arcRounded: true,
              ...existingInd?.style,
            },
          },
          knob: existingKnob ?? { style: { bgColor: '#F8FAFC', radius: '8dp' } },
        };
      }
    } else if (canonicalType === 'slider' || canonicalType === 'progressBar') {
      if (!hasStyleRefs) {
        node.style = {
          bgColor: '#1E293B',
          radius: '8dp',
          ...node.style,
        };
      }
      if (!hasStyleRefs || node.partStyles) {
        const trackRadius = node.style?.radius ?? '8dp';
        const existingInd = node.partStyles?.indicator;
        const existingKnob = node.partStyles?.knob;
        node.partStyles = {
          ...node.partStyles,
          indicator: {
            ...existingInd,
            style: {
              bgColor: '#38BDF8',
              radius: trackRadius,
              ...existingInd?.style,
            },
          },
          ...(canonicalType === 'slider'
            ? {
                knob: existingKnob ?? { style: { bgColor: '#F8FAFC', radius: '10dp' } },
              }
            : {}),
        };
      }
    }
  } else if (canonicalType === 'textInput') {
    node.textInputProps = {
      text: input.text ?? input.textInputProps?.text ?? '',
      placeholder: input.placeholder ?? input.textInputProps?.placeholder ?? '请输入...',
      password: input.textInputProps?.password ?? false,
      multiline: input.textInputProps?.multiline ?? false,
      maxLength: input.textInputProps?.maxLength ?? 64,
    };
    node.style = {
      ...(hasStyleRefs
        ? {}
        : {
            bgColor: '#0F172A',
            borderColor: '#334155',
            borderWidth: '1dp',
            radius: '8dp',
            fontSize: 14,
            textColor: '#F8FAFC',
          }),
      font: '${font.zh_CN}',
      ...node.style,
    };
  } else if (canonicalType === 'dropdown') {
    node.dropdownProps = {
      options: input.options ?? input.dropdownProps?.options ?? ['选项 1', '选项 2'],
      selectedIndex: input.dropdownProps?.selectedIndex ?? 0,
    };
    node.style = {
      ...(hasStyleRefs
        ? {}
        : {
            bgColor: '#1E293B',
            borderColor: '#334155',
            borderWidth: '1dp',
            radius: '8dp',
            fontSize: 14,
            textColor: '#F8FAFC',
          }),
      font: '${font.zh_CN}',
      ...node.style,
    };
  } else if (canonicalType === 'image') {
    const src = input.src ?? input.imageProps?.src ?? '${image.studio_placeholder}';
    if (src === '${image.studio_placeholder}') {
      ctx.needsPlaceholderImage = true;
    }
    node.imageProps = {
      ...input.imageProps,
      src,
      innerAlign: input.imageProps?.innerAlign ?? 'contain',
    };
  } else if (canonicalType === 'line' && input.lineProps) {
    node.lineProps = structuredClone(input.lineProps);
  } else if (canonicalType === 'table' && input.tableProps) {
    node.tableProps = structuredClone(input.tableProps);
    node.style = { font: '${font.zh_CN}', fontSize: 13, ...node.style };
  } else if (canonicalType === 'keyboard' && input.keyboardProps) {
    node.keyboardProps = structuredClone(input.keyboardProps);
  } else if (canonicalType === 'canvas' && input.canvasProps) {
    node.canvasProps = structuredClone(input.canvasProps);
  } else if (canonicalType === 'frameView' && input.frameViewProps) {
    node.frameViewProps = structuredClone(input.frameViewProps);
  }

  // Normalize events & maintain global action uniqueness
  const normEvents = normalizeEventsList(input.events);
  if (normEvents && normEvents.length > 0) {
    if (ctx.stripActionsForTemplateMaster) {
      const stripped = stripTemplateMasterActions(normEvents, id, ctx.notes);
      if (stripped.length > 0) node.events = stripped;
    } else {
      for (const ev of normEvents) {
        if (ev.action) {
          ev.action = normalizeEventActionPreservingValid(
            ev.action,
            `${id}_clicked`,
            ctx.usedActionsGlobal,
          );
        }
      }
      node.events = normEvents;
    }
  }

  // Normalize children (plus synthesize child label on `button` when `text` shorthand is provided!)
  const childIsStructured = node.layout?.type === 'flex' || node.layout?.type === 'grid';
  const childFlexFlow = getFlexFlowAxis(node.layout);
  const childIds = new Set<string>();
  const rawChildren = Array.isArray(input.children) ? [...input.children] : [];

  if (canonicalType === 'button') {
    if (!hasStyleRefs) {
      node.style = {
        bgColor: '#0284C7',
        radius: '10dp',
        paddingLeft: '14dp',
        paddingRight: '14dp',
        ...node.style,
      };
    }
    const btnText = input.text ?? input.labelProps?.text;
    const hasLabel = rawChildren.some(
      (child) =>
        typeof child?.type === 'string' && NODE_TYPE_ALIASES[child.type.trim()] === 'label',
    );
    if (typeof btnText === 'string' && !hasLabel) {
      // Resolve named styleRefs on the button so auto-synthesized label text inherits named style
      // typography/color instead of forcing white `#F8FAFC` over a light named-style button.
      let refTextColor: unknown;
      let refFontSize: unknown;
      let refFont: unknown;
      if (node.styleRefs?.length && ctx.styleLookup) {
        const { bundle, resolution } = ctx.styleLookup;
        for (const entry of getStudioReferencedStyles(bundle, resolution, node.styleRefs)) {
          const nested = isJsonObject(entry.style) ? entry.style : undefined;
          refTextColor = entry.textColor ?? nested?.textColor ?? refTextColor;
          refFontSize = entry.fontSize ?? nested?.fontSize ?? refFontSize;
          refFont = entry.font ?? nested?.font ?? refFont;
        }
      }
      const effectiveTextColor =
        node.style?.textColor ?? refTextColor ?? (hasStyleRefs ? undefined : '#F8FAFC');
      const effectiveFontSize = node.style?.fontSize ?? refFontSize ?? 14;
      const inheritedFont = node.style?.font ?? refFont;
      const effectiveFont =
        hasCjkGlyphs(btnText) && shouldUpgradeToZhFont(inheritedFont, undefined)
          ? '${font.zh_CN}'
          : (inheritedFont ?? '${font.zh_CN}');
      const synthesizedLabelStyle: Record<string, unknown> = {
        font: effectiveFont,
        fontSize: effectiveFontSize,
        ...(effectiveTextColor !== undefined ? { textColor: effectiveTextColor } : {}),
      };
      rawChildren.push({
        type: 'label',
        id: `${id}_lbl`,
        text: btnText,
        style: synthesizedLabelStyle,
        placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
      });
      // Clean button container's own text-only props if any
      delete node.labelProps;
    }
  }

  if (rawChildren.length > 0) {
    node.children = rawChildren.map((ch) => {
      const childCtx: NormalizeContext = {
        ...ctx,
        inStructuredParent: childIsStructured,
        parentFlexFlow: childFlexFlow,
        siblingCount: rawChildren.length,
        parentPath: currentNodePath,
        usedIdsInParent: childIds,
      };
      const normalizedChild = normalizeShorthandNode(ch, childCtx);
      if (childCtx.needsPlaceholderImage) {
        ctx.needsPlaceholderImage = true;
      }
      return normalizedChild;
    });
  } else if (canonicalType === 'container') {
    node.children = [];
  }

  return node;
}

// ============================================================================
// 3. Deterministic LVGL Geometry & Bezel Health Analysis
// ============================================================================

function indexBundleNodesByPath(
  bundle: JsonUiPackageBundle,
  screenIds: ReadonlySet<string>,
  resolution: CanvasResolution,
): Map<string, JsonUiNode> {
  const map = new Map<string, JsonUiNode>();
  const hasManifest = Object.hasOwn(bundle.files, 'root.json');
  const templates = hasManifest
    ? listResolvedStudioAssets(bundle, 'viewTemplate', resolution).map(({ asset }) => asset)
    : listTemplatesInBundle(bundle).map(({ asset }) => asset);
  const templateRoots = new Map(
    templates.filter((asset) => asset.node).map((asset) => [asset.id, [asset.node]]),
  );
  const screens = hasManifest
    ? listResolvedStudioAssets(bundle, 'viewScreen', resolution).map(({ asset }) => asset)
    : listScreensInBundle(bundle).map(({ screen }) => screen);
  const constants = getStudioConstants(bundle, resolution);
  for (const screen of screens) {
    if (!screenIds.has(screen.id)) continue;
    visitExpandedScreenNodes(
      screen,
      (id) => templateRoots.get(id),
      (node, path) => map.set(path, node),
      constants,
    );
  }
  return map;
}

export function analyzeScreenGeometryHealth(
  frames: WasmResolvedFrame[],
  canvasWidth: number,
  canvasHeight: number,
  screenShape: 'rect' | 'circle' = 'rect',
  bundle?: JsonUiPackageBundle,
  density = 1,
): StudioGeometryHealth {
  const frameByPath = new Map<string, WasmResolvedFrame>();
  const activeScreenIds = new Set<string>();
  for (const f of frames) {
    frameByPath.set(f.path, f);
    const rootSeg = f.path.split('/').filter(Boolean)[0];
    if (rootSeg) activeScreenIds.add(rootSeg);
  }
  const nodeByPath =
    bundle && activeScreenIds.size > 0
      ? indexBundleNodesByPath(bundle, activeScreenIds, {
          width: canvasWidth,
          height: canvasHeight,
          density,
        })
      : undefined;

  const readCommonProp = (node: JsonUiNode | undefined, key: 'hidden' | 'scrollable'): unknown => {
    if (!node) return undefined;
    const rawSnake = (node as Record<string, unknown>).common_props;
    if (isJsonObject(rawSnake) && Object.hasOwn(rawSnake, key)) {
      return rawSnake[key];
    }
    return node.commonProps?.[key];
  };

  // A hidden parent hides its subtree even when the children have their own flags cleared.
  const hiddenCache = new Map<string, boolean>();
  const isEffectivelyHidden = (nodePath: string): boolean => {
    const cached = hiddenCache.get(nodePath);
    if (cached !== undefined) return cached;
    const frame = frameByPath.get(nodePath);
    const selfHidden =
      frame?.hidden ?? readCommonProp(nodeByPath?.get(nodePath), 'hidden') === true;
    const hidden =
      selfHidden || Boolean(frame?.parentPath && isEffectivelyHidden(frame.parentPath));
    hiddenCache.set(nodePath, hidden);
    return hidden;
  };

  const getScrollAllowance = (frame: WasmResolvedFrame) => {
    const node = nodeByPath?.get(frame.path);
    const authored = readCommonProp(node, 'scrollable');
    // LVGL defaults screens and containers to scrollable. Only intentional scrolling
    // exempts them from Studio's overflow checks when the authored node is available.
    const intentional =
      !node ||
      authored !== undefined ||
      Object.hasOwn(node.bindings ?? {}, 'commonProps.scrollable') ||
      Object.hasOwn(node.bindings ?? {}, 'common_props.scrollable');
    const isScrollable = intentional && (frame.scrollable ?? authored === true);
    const layout =
      frame.scrollable === undefined
        ? node?.layout
        : { type: frame.layoutType, flexFlow: frame.flexFlow };
    const layoutType = layout?.type ?? 'none';
    const flexAxis = getFlexFlowAxis(layout);
    const allowRight =
      isScrollable && (layoutType === 'none' || (layoutType === 'flex' && flexAxis === 'row'));
    const allowBottom =
      isScrollable &&
      (layoutType === 'none' ||
        layoutType === 'grid' ||
        (layoutType === 'flex' && flexAxis === 'column'));
    return { isScrollable, allowRight, allowBottom };
  };

  const visibleFrames = frames.filter((f) => !isEffectivelyHidden(f.path));

  // Evaluate canvasOutOfBounds against scrollable ancestor viewports: items scrolled off the bottom
  // of a vertical scrollable container (whose own viewport is on-screen) are reachable via scroll.
  const rawCanvasOob = collectOutOfBoundsFrames(visibleFrames, canvasWidth, canvasHeight);
  const canvasOutOfBounds = rawCanvasOob.filter((oob) => {
    const f = frameByPath.get(oob.path);
    if (!f || !f.parentPath) return true;
    const oobLeft = f.x < -2;
    const oobTop = f.y < -2;
    const oobRight = f.x + f.width > canvasWidth + 2;
    const oobBottom = f.y + f.height > canvasHeight + 2;
    if (oobLeft || oobTop) return true;
    let coveredRight = !oobRight;
    let coveredBottom = !oobBottom;
    let ancPath = f.parentPath;
    let depth = 0;
    while (ancPath && depth < 32 && (!coveredRight || !coveredBottom)) {
      const ancFrame = frameByPath.get(ancPath);
      if (ancFrame) {
        const { allowRight, allowBottom } = getScrollAllowance(ancFrame);
        if (
          allowRight &&
          !coveredRight &&
          ancFrame.x >= -2 &&
          ancFrame.x + ancFrame.width <= canvasWidth + 2
        ) {
          coveredRight = true;
        }
        if (
          allowBottom &&
          !coveredBottom &&
          ancFrame.y >= -2 &&
          ancFrame.y + ancFrame.height <= canvasHeight + 2
        ) {
          coveredBottom = true;
        }
      }
      ancPath = ancFrame?.parentPath ?? '';
      depth++;
    }
    return !(coveredRight && coveredBottom);
  });
  const canvasOutOfBoundsTotalCount = canvasOutOfBounds.length;
  if (canvasOutOfBounds.length > GEOMETRY_SAMPLE_LIMIT)
    canvasOutOfBounds.length = GEOMETRY_SAMPLE_LIMIT;

  const parentClipped: ParentClipInfo[] = [];
  let parentClippedTotalCount = 0;
  for (const f of visibleFrames) {
    if (!f.parentPath) continue;
    const parent = frameByPath.get(f.parentPath);
    if (!parent || parent.contentWidth <= 0 || parent.contentHeight <= 0) continue;
    const { allowRight: allowRightScroll, allowBottom: allowBottomScroll } =
      getScrollAllowance(parent);
    const tol = 2; // 2px subpixel rounding tolerance
    const rawOverflowLeft = Math.max(0, Math.round(parent.contentX - f.x));
    const rawOverflowTop = Math.max(0, Math.round(parent.contentY - f.y));
    const rawOverflowRight = Math.max(
      0,
      Math.round(f.x + f.width - (parent.contentX + parent.contentWidth)),
    );
    const rawOverflowBottom = Math.max(
      0,
      Math.round(f.y + f.height - (parent.contentY + parent.contentHeight)),
    );
    // Scrollable containers legitimately extend beyond viewport along their scroll axis;
    // only flag cross-axis overflow or negative top/left clipping.
    const overflowLeft = rawOverflowLeft;
    const overflowTop = rawOverflowTop;
    const overflowRight = allowRightScroll ? 0 : rawOverflowRight;
    const overflowBottom = allowBottomScroll ? 0 : rawOverflowBottom;
    if (overflowLeft > tol || overflowTop > tol || overflowRight > tol || overflowBottom > tol) {
      parentClippedTotalCount++;
      if (parentClipped.length >= GEOMETRY_SAMPLE_LIMIT) continue;
      parentClipped.push({
        path: f.path,
        parentPath: f.parentPath,
        id: f.id,
        type: f.type,
        overflowLeft: overflowLeft > tol ? overflowLeft : 0,
        overflowTop: overflowTop > tol ? overflowTop : 0,
        overflowRight: overflowRight > tol ? overflowRight : 0,
        overflowBottom: overflowBottom > tol ? overflowBottom : 0,
      });
    }
  }

  const circleBezelClipped: CircleBezelClipInfo[] = [];
  let circleBezelClippedTotalCount = 0;
  if (screenShape === 'circle' && canvasWidth > 0 && canvasHeight > 0) {
    const cx = canvasWidth / 2;
    const cy = canvasHeight / 2;
    const radius = Math.min(canvasWidth, canvasHeight) / 2;
    for (const f of visibleFrames) {
      if (!f.parentPath) continue; // skip full-screen root viewScreen
      // Full-bleed background container covering entire screen is intentional
      if (f.x <= 0 && f.y <= 0 && f.width >= canvasWidth && f.height >= canvasHeight) {
        continue;
      }
      // Clip frame against any scrollable ancestor's visible viewport so off-viewport scrolled
      // rows inside a circular screen are not falsely reported as bezel-clipped.
      let visLeft = f.x;
      let visTop = f.y;
      let visRight = f.x + f.width;
      let visBottom = f.y + f.height;
      let ancPath = f.parentPath;
      let depth = 0;
      while (ancPath && depth < 32) {
        const ancFrame = frameByPath.get(ancPath);
        if (ancFrame && getScrollAllowance(ancFrame).isScrollable) {
          visLeft = Math.max(visLeft, ancFrame.contentX);
          visTop = Math.max(visTop, ancFrame.contentY);
          visRight = Math.min(visRight, ancFrame.contentX + ancFrame.contentWidth);
          visBottom = Math.min(visBottom, ancFrame.contentY + ancFrame.contentHeight);
        }
        ancPath = ancFrame?.parentPath ?? '';
        depth++;
      }
      if (visRight <= visLeft || visBottom <= visTop) {
        continue;
      }
      const corners: Array<{
        name: CircleBezelClipInfo['worstCorner'];
        px: number;
        py: number;
      }> = [
        { name: 'topLeft', px: visLeft, py: visTop },
        { name: 'topRight', px: visRight, py: visTop },
        { name: 'bottomLeft', px: visLeft, py: visBottom },
        { name: 'bottomRight', px: visRight, py: visBottom },
      ];
      let worstDist = 0;
      let worstCorner: CircleBezelClipInfo['worstCorner'] = 'topLeft';
      for (const c of corners) {
        const d = Math.hypot(c.px - cx, c.py - cy);
        if (d > worstDist) {
          worstDist = d;
          worstCorner = c.name;
        }
      }
      const intrusion = Math.round(worstDist - (radius - 2));
      if (intrusion > 2) {
        circleBezelClippedTotalCount++;
        if (circleBezelClipped.length >= GEOMETRY_SAMPLE_LIMIT) continue;
        circleBezelClipped.push({
          path: f.path,
          id: f.id,
          type: f.type,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          radiusPx: Math.round(radius),
          maxCornerDistancePx: Math.round(worstDist),
          intrusionPx: intrusion,
          worstCorner,
        });
      }
    }
  }

  // Detect overlapping direct siblings in BOTH structured (Flex/Grid) and freeform (none) containers.
  const siblingOverlaps: SiblingOverlapInfo[] = [];
  let siblingOverlapTotalCount = 0;
  const childrenByParent = new Map<string, WasmResolvedFrame[]>();
  for (const f of visibleFrames) {
    if (!f.parentPath || f.width <= 0 || f.height <= 0) continue;
    const list = childrenByParent.get(f.parentPath) ?? [];
    list.push(f);
    childrenByParent.set(f.parentPath, list);
  }
  const isIntentionalFreeformOverlay = (
    back: WasmResolvedFrame,
    front: WasmResolvedFrame,
    parentFrame?: WasmResolvedFrame,
  ): boolean => {
    const checkGaugeOverlay = (gauge: WasmResolvedFrame, inner: WasmResolvedFrame): boolean => {
      if (
        (gauge.type !== 'arc' && gauge.type !== 'spinner') ||
        inner.type === 'arc' ||
        inner.type === 'spinner'
      ) {
        return false;
      }
      const inside =
        inner.x >= gauge.x - 4 &&
        inner.y >= gauge.y - 4 &&
        inner.x + inner.width <= gauge.x + gauge.width + 4 &&
        inner.y + inner.height <= gauge.y + gauge.height + 4 &&
        inner.width * inner.height < gauge.width * gauge.height * 0.85;
      return inside;
    };
    if (checkGaugeOverlay(back, front) || checkGaugeOverlay(front, back)) return true;

    // Full-bleed background image strictly behind a smaller foreground sibling
    if (back.type === 'image' && front.type !== 'image' && parentFrame) {
      const parentArea = Math.max(1, parentFrame.width * parentFrame.height);
      const backCoversParent = (back.width * back.height) / parentArea >= 0.85;
      if (backCoversParent && front.width * front.height < back.width * back.height * 0.9) {
        return true;
      }
    }
    return false;
  };
  for (const [parentPath, siblings] of childrenByParent.entries()) {
    if (siblings.length < 2) continue;
    const parentNode = nodeByPath?.get(parentPath);
    const parentFrame = frameByPath.get(parentPath);
    const parentLayout = parentNode?.layout;
    const isStructured = parentLayout?.type === 'flex' || parentLayout?.type === 'grid';
    const isRowFlex =
      parentLayout?.type === 'flex' &&
      !String(parentLayout.flexFlow || 'row')
        .toLowerCase()
        .startsWith('column');

    for (let i = 0; i < siblings.length; i++) {
      for (let j = i + 1; j < siblings.length; j++) {
        const a = siblings[i];
        const b = siblings[j];
        const overlapW = Math.round(Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        const overlapH = Math.round(Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
        if (overlapW <= 4 || overlapH <= 4) continue;

        // In freeform containers, only exempt true intentional overlays (e.g. centered readout inside
        // an arc/spinner gauge, or full-bleed background image behind foreground content).
        if (!isStructured && isIntentionalFreeformOverlay(a, b, parentFrame)) {
          continue;
        }

        siblingOverlapTotalCount++;
        if (siblingOverlaps.length >= GEOMETRY_SAMPLE_LIMIT) continue;
        const minArea = Math.min(a.width * a.height, b.width * b.height);
        const ratio = minArea > 0 ? Number(((overlapW * overlapH) / minArea).toFixed(2)) : 0;
        const identicalStack =
          ratio >= 0.85 &&
          Math.abs(a.x - b.x) <= 4 &&
          Math.abs(a.y - b.y) <= 4 &&
          Math.abs(a.width - b.width) <= 4 &&
          Math.abs(a.height - b.height) <= 4;

        siblingOverlaps.push({
          parentPath,
          pathA: a.path,
          pathB: b.path,
          idA: a.id,
          idB: b.id,
          overlapWidth: overlapW,
          overlapHeight: overlapH,
          overlapAreaRatio: ratio,
          hint: isRowFlex
            ? `Horizontal Flex siblings '${a.id}' and '${b.id}' overlap (often caused by width:'match' on children or template master). Use fixed width (e.g. '160dp') + flexGrow: 1 instead of width:'match'.`
            : isStructured
              ? `Structured layout siblings '${a.id}' and '${b.id}' overlap; verify placement.mode:'flow' and child dimensions.`
              : identicalStack
                ? `Freeform siblings '${a.id}' and '${b.id}' are stacked on the same bounding box (${a.width}×${a.height}); adjust x/y or convert parent to Flex layout.`
                : `Freeform siblings '${a.id}' and '${b.id}' intersect by ${overlapW}×${overlapH}px (${Math.round(ratio * 100)}% of smaller box); adjust x/y/size or convert parent to Flex/Grid layout.`,
        });
      }
    }
  }

  return {
    canvasOutOfBounds,
    canvasOutOfBoundsTotalCount,
    canvasOutOfBoundsTruncated: canvasOutOfBounds.length < canvasOutOfBoundsTotalCount,
    parentClipped,
    parentClippedTotalCount,
    parentClippedTruncated: parentClipped.length < parentClippedTotalCount,
    circleBezelClipped,
    circleBezelClippedTotalCount,
    circleBezelClippedTruncated: circleBezelClipped.length < circleBezelClippedTotalCount,
    siblingOverlaps,
    siblingOverlapTotalCount,
    siblingOverlapsTruncated: siblingOverlaps.length < siblingOverlapTotalCount,
  };
}

export interface DeliveryVisualWarning {
  severity: 'warning';
  code:
    | 'button_no_visible_chrome'
    | 'empty_style_ref_resolution'
    | 'bound_numeric_label_missing_unit';
  screenId: string;
  nodePath: string;
  nodeId: string;
  nodeType: string;
  message: string;
}

export interface DeliveryBindingFormatNote {
  nodePath: string;
  storeKey: string;
  staticText: string;
  formattedPreview: string;
  note: string;
}

export interface DeliveryVisualPreflightResult {
  visualWarnings: DeliveryVisualWarning[];
  bindingFormatNotes: DeliveryBindingFormatNote[];
  styleResolutionVerified: boolean;
}

/**
 * Inspects resolved `styleRefs` + inline styles across all screens to catch visual pitfalls
 * that schema validation alone misses (such as buttons resolving to neither bgColor nor borderWidth,
 * or `styleRefs` resolving to empty style objects), plus summarizes Studio-only `bindingFormat`
 * entries whose static JSON `labelProps.text` omits the unit.
 */
export function analyzeDeliveryVisualPreflight(
  bundle: JsonUiPackageBundle,
  meta?: StudioSidecarMeta,
  resolvedDocument?: StudioVisualDocument,
): DeliveryVisualPreflightResult {
  const visualWarnings: DeliveryVisualWarning[] = [];
  const bindingFormatNotes: DeliveryBindingFormatNote[] = [];

  // Without a parsed runtime document, inspect only unconditional, registered assets.
  const unconditionalBundle: JsonUiPackageBundle = { files: {} };
  const root = bundle.files['root.json'];
  let styleResolutionVerified = Boolean(resolvedDocument);
  if (!resolvedDocument && isJsonObject(root) && Array.isArray(root.assets)) {
    const registrations = listManifestAssets(bundle).filter(
      ({ location }) => location.variantIndex === undefined,
    );
    styleResolutionVerified =
      registrations.length === root.assets.length &&
      (root.variants === undefined || (Array.isArray(root.variants) && root.variants.length === 0));
    for (const { asset, location } of registrations) {
      if (!isJsonObject(asset)) {
        styleResolutionVerified = false;
        continue;
      }
      const filePath =
        'filePath' in location ? location.filePath : `inline/${location.assetIndex}.json`;
      unconditionalBundle.files[filePath] ??= asset;
    }
  }

  const styleSetMap = new Map<string, Record<string, unknown>>(
    Object.entries(resolvedDocument?.styles ?? {}),
  );
  for (const raw of Object.values(unconditionalBundle.files)) {
    if (!raw || typeof raw !== 'object' || (raw as { type?: string }).type !== 'styleSet') {
      continue;
    }
    const stylesObj = (raw as { styles?: Record<string, unknown> }).styles;
    if (!stylesObj || typeof stylesObj !== 'object') continue;
    for (const [name, entry] of Object.entries(stylesObj)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        styleSetMap.set(name, entry as Record<string, unknown>);
      }
    }
  }

  const constCandidates = buildConstantCandidatesMap(unconditionalBundle);

  const extractFlatStyleProps = (entry: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry)) {
      if (
        k === 'style' ||
        k === 'stateStyles' ||
        k === 'partStyles' ||
        (resolvedDocument && k === 'hasProperties')
      )
        continue;
      if (v !== undefined && v !== null) out[k] = v;
    }
    return out;
  };

  const hasVisibleBorder = (borderWidth: unknown): boolean => {
    if (borderWidth === undefined || borderWidth === null) return false;
    if (typeof borderWidth === 'number') return borderWidth > 0;
    const m = /^([0-9.]+)/.exec(String(borderWidth).trim());
    return m ? Number(m[1]) > 0 : String(borderWidth).trim().length > 0;
  };

  const isTransparent = (value: unknown): boolean =>
    value === 0 || (typeof value === 'string' && value.trim() !== '' && Number(value) === 0);
  const hasColor = (value: unknown): boolean =>
    typeof value === 'string' && !['', 'transparent', 'none'].includes(value.trim().toLowerCase());

  if (
    !resolvedDocument &&
    Array.from(constCandidates.values()).some((candidates) => candidates.length > 1)
  ) {
    styleResolutionVerified = false;
  }

  const checkNodeVisual = (
    node: { id?: string; type: string; styleRefs?: string[]; style?: object },
    screenId: string,
    nodePath: string,
  ) => {
    const composedStyle: Record<string, unknown> = {};
    let resolvedRefCount = 0;
    let effectiveRefPropCount = 0;
    let unresolved = false;

    if (Array.isArray(node.styleRefs) && node.styleRefs.length > 0) {
      for (const ref of node.styleRefs) {
        if (typeof ref !== 'string') continue;
        const resolved = resolvedDocument
          ? { names: [ref], unresolved: false }
          : resolveStyleRefCandidates(ref, constCandidates);
        unresolved ||= resolved.unresolved;
        for (const styleName of resolved.names) {
          const entry = styleSetMap.get(styleName);
          if (!entry) {
            unresolved = true;
            continue;
          }
          resolvedRefCount++;
          const flatProps = extractFlatStyleProps(entry);
          const flatKeys = Object.keys(flatProps);
          const hasStateOrPart =
            (entry.stateStyles &&
              typeof entry.stateStyles === 'object' &&
              Object.keys(entry.stateStyles as Record<string, unknown>).length > 0) ||
            (entry.partStyles &&
              typeof entry.partStyles === 'object' &&
              Object.keys(entry.partStyles as Record<string, unknown>).length > 0);
          effectiveRefPropCount += resolvedDocument
            ? Number(entry.hasProperties === true)
            : flatKeys.length + (hasStateOrPart ? 1 : 0);
          Object.assign(composedStyle, flatProps);
        }
      }

      if (unresolved) {
        styleResolutionVerified = false;
        return;
      }

      if (resolvedRefCount > 0 && effectiveRefPropCount === 0) {
        visualWarnings.push({
          severity: 'warning',
          code: 'empty_style_ref_resolution',
          screenId,
          nodePath,
          nodeId: node.id || node.type,
          nodeType: node.type,
          message: `Node '${nodePath}' references styleRefs [${node.styleRefs.join(', ')}], which resolve to zero effective C++ styleSet properties (check that styleSet entries place bgColor/radius/borderWidth directly at top level, not nested under "style").`,
        });
      }
    }

    if (node.style && typeof node.style === 'object') {
      for (const [k, v] of Object.entries(node.style)) {
        if (v !== undefined && v !== null) composedStyle[k] = v;
      }
    }

    if (node.type === 'button') {
      // LVGL enables the base background only when the merged style supplies a base color.
      const invalidBackground =
        resolvedDocument &&
        typeof composedStyle.bgColor === 'string' &&
        composedStyle.bgColor !== '' &&
        isTransparent(composedStyle.bgOpa);
      if (invalidBackground) styleResolutionVerified = false;
      const hasFill =
        hasColor(composedStyle.bgColor) &&
        (!resolvedDocument || !isTransparent(composedStyle.bgOpa));
      const hasBorder =
        hasVisibleBorder(composedStyle.borderWidth) &&
        (!resolvedDocument || !isTransparent(composedStyle.borderOpa));
      if (isTransparent(composedStyle.opacity) || (!hasFill && !hasBorder)) {
        visualWarnings.push({
          severity: 'warning',
          code: 'button_no_visible_chrome',
          screenId,
          nodePath,
          nodeId: node.id || 'button',
          nodeType: 'button',
          message: invalidBackground
            ? `Button '${nodePath}' has no visible fill or border. LVGL could not resolve background color '${composedStyle.bgColor}'.`
            : `Button '${nodePath}' has no visible fill or border after resolving its styles and opacity.`,
        });
      }
    }
  };

  if (resolvedDocument) {
    for (const node of resolvedDocument.nodes) {
      const type = node.type.charAt(0).toLowerCase() + node.type.slice(1);
      checkNodeVisual({ ...node, type }, node.screenId, node.path);
    }
  } else {
    const templateRoots = new Map(
      listTemplatesInBundle(unconditionalBundle).map(({ id, asset }) => [id, [asset.node]]),
    );
    for (const { screen } of listScreensInBundle(unconditionalBundle)) {
      visitExpandedScreenNodes(
        screen,
        (id) => templateRoots.get(id),
        (node, path) => checkNodeVisual(node, screen.id, path),
      );
    }
  }

  // Note bound labels with Studio `bindingFormat` whose static JSON text omits the unit,
  // and flag bound bare-numeric labels that have neither a static unit nor a bindingFormat.
  const formats = meta?.bindingFormats ?? {};
  const allBindings = listAllBindingsInBundle(bundle, meta?.canvasResolution, resolvedDocument);
  const rangeStoreKeys = new Set(
    allBindings
      .filter((entry) => entry.fieldPath === 'rangeProps.value')
      .map((entry) => entry.storeKey),
  );
  const UNIT_METRIC_TOKEN_RE =
    /^(?:temp|temperature|celsius|fahrenheit|pressure|bar|psi|volume|vol|ml|liter|litre|weight|gram|grams|dose|yield|time|sec|secs|second|seconds|min|mins|minute|minutes|duration|percent|pct|humidity|brightness|speed|rpm|power|watt|watts|volt|volts|voltage|amp|amps|current|battery|soc|flow|ratio|freq|frequency|hz|db|level)$/;
  const hasUnitMetricStoreKey = (storeKey: string): boolean => {
    const tokens = storeKey
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    return tokens.some((tok) => UNIT_METRIC_TOKEN_RE.test(tok));
  };
  const sharesRangePeer = (storeKey: string): boolean => {
    if (rangeStoreKeys.has(storeKey)) return true;
    const lowered = storeKey.toLowerCase();
    for (const rk of rangeStoreKeys) {
      const rLow = rk.toLowerCase();
      if (
        lowered === `${rLow}text` ||
        lowered === `${rLow}_text` ||
        lowered === `${rLow}label` ||
        lowered === `${rLow}_label` ||
        lowered === `${rLow}val` ||
        lowered === `${rLow}_val` ||
        lowered === `${rLow}value` ||
        lowered === `${rLow}_value`
      ) {
        return true;
      }
    }
    return false;
  };
  const BARE_NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

  for (const b of allBindings) {
    if (b.fieldPath !== 'labelProps.text') continue;
    const fmt = formats[b.nodePath];
    const staticText = (b.defaultValue ?? '').trim();
    if (!staticText || staticText.startsWith('(')) continue;
    const hasFormat = Boolean(fmt && (fmt.prefix || fmt.suffix));
    if (!hasFormat) {
      if (
        BARE_NUMERIC_RE.test(staticText) &&
        (hasUnitMetricStoreKey(b.storeKey) || sharesRangePeer(b.storeKey))
      ) {
        const nodeId = b.nodePath.split('/').filter(Boolean).pop() ?? b.nodePath;
        visualWarnings.push({
          severity: 'warning',
          code: 'bound_numeric_label_missing_unit',
          screenId: b.screenId,
          nodePath: b.nodePath,
          nodeId,
          nodeType: 'label',
          message: `Bound numeric label '${b.nodePath}' (storeKey '${b.storeKey}', static labelProps.text='${staticText}') has no unit in its static text and no Studio bindingFormat. Add the unit to labelProps.text (for example '${staticText}°C' / '${staticText}ml') and set bindingFormat so hardware frame 1 and live binding updates both display units.`,
        });
      }
      continue;
    }
    const prefix = fmt?.prefix ?? '';
    const suffix = fmt?.suffix ?? '';
    const hasPrefix = prefix === '' || staticText.startsWith(prefix);
    const hasSuffix = suffix === '' || staticText.endsWith(suffix);
    if (!hasPrefix || !hasSuffix) {
      const formattedPreview = `${hasPrefix ? '' : prefix}${staticText}${hasSuffix ? '' : suffix}`;
      bindingFormatNotes.push({
        nodePath: b.nodePath,
        storeKey: b.storeKey,
        staticText,
        formattedPreview,
        note: `Studio renders '${formattedPreview}' on frame 1 via studio.meta.json bindingFormat; exported runtime JSON keeps static labelProps.text='${staticText}' until firmware pushes formatted binding updates.`,
      });
    }
  }

  return { visualWarnings, bindingFormatNotes, styleResolutionVerified };
}

/**
 * Encodes an LVGL RGBA framebuffer snapshot into an AOT-compliant PNG, applying a visual
 * circular bezel overlay when `screenShape === 'circle'` so multimodal vision models
 * immediately perceive corner clipping on round displays.
 */
export function encodeStudioAgentScreenshotPng(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  screenShape: 'rect' | 'circle' = 'rect',
): Uint8Array {
  if (screenShape !== 'circle') {
    return encodeRgbaToPng(rgba, width, height);
  }
  const copy = new Uint8Array(rgba.length);
  copy.set(rgba);
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      const idx = (y * width + x) * 4;
      if (d > radius) {
        // Dim clipped corner area strongly while keeping faint ghost of overflowing content visible for debugging
        copy[idx] = Math.round(copy[idx] * 0.18 + 6);
        copy[idx + 1] = Math.round(copy[idx + 1] * 0.18 + 9);
        copy[idx + 2] = Math.round(copy[idx + 2] * 0.18 + 15);
        copy[idx + 3] = 255;
      } else if (Math.abs(d - (radius - 1)) <= 0.9) {
        // Crisp cyan circular bezel ring
        copy[idx] = 56;
        copy[idx + 1] = 189;
        copy[idx + 2] = 248;
        copy[idx + 3] = 255;
      }
    }
  }
  return encodeRgbaToPng(copy, width, height);
}

// ============================================================================
// 4. Context & Screen Inspection Read Queries
// ============================================================================

function describeSubBindingFormats(
  nodePath: string,
  bindingFormats: NonNullable<StudioSidecarMeta['bindingFormats']>,
) {
  const prefix = `${nodePath}/`;
  const subBindingFormats = Object.fromEntries(
    Object.entries(bindingFormats)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, format]) => [path.slice(prefix.length), format]),
  );
  return Object.keys(subBindingFormats).length ? { subBindingFormats } : {};
}

export function buildStudioDesignContext(snapshot: StudioRuntimeSnapshot) {
  const { bundle, meta, activeScreenId, selectedPaths, frames, bindingDocument } = snapshot;
  const resolution = meta.canvasResolution;
  const bindingFormats = meta.bindingFormats ?? {};
  const frameByPath = new Map(frames.map((f) => [f.path, f]));

  const resolvedScreens = listResolvedStudioAssets(bundle, 'viewScreen', resolution, {
    loadedAssetIds: snapshot.bindingDocument?.screenIds,
  });
  const screens = resolvedScreens.map(({ asset: screen, location }) => {
    const rootNode = screen.node ?? (screen as unknown as JsonUiNode);
    const kids = Array.isArray(rootNode.children) ? rootNode.children : [];
    return {
      id: screen.id,
      filePath: 'filePath' in location ? location.filePath : 'root.json',
      mountMode: screen.mountMode ?? 'dynamic',
      layout: rootNode.layout ?? { type: 'none' },
      bgColor: rootNode.style?.bgColor ?? null,
      childCount: kids.length,
    };
  });

  const usageByTemplate = countTemplateUsagesInBundle(bundle);
  const templates = listActiveTemplatesInBundle(bundle, resolution).map((t) => ({
    id: t.id,
    filePath: t.filePath,
    rootType: t.asset.node.type,
    width: t.asset.node.placement?.width ?? null,
    height: t.asset.node.placement?.height ?? null,
    layout: t.asset.node.layout ?? null,
    descendants: t.descendants,
    usageCount: usageByTemplate.get(t.id) ?? 0,
  }));

  const activeScreen = resolvedScreens.find(({ asset }) => asset.id === activeScreenId);
  const activeScreenBundle = { files: activeScreen ? { screen: activeScreen.asset } : {} };
  const expandedSelectedNodes = new Map<string, JsonUiNode>();
  const expandedSelectedInstances = new Set<string>();
  if (
    activeScreen &&
    selectedPaths.some((nodePath) => !findNodeInBundle(activeScreenBundle, nodePath))
  ) {
    visitExpandedScreenNodes(
      activeScreen.asset,
      (id) => {
        const template = resolveStudioAsset(bundle, 'viewTemplate', id, resolution, {
          omitAmbiguous: true,
          ...(bindingDocument ? { loadedAssetIds: [id] } : {}),
        });
        return template?.asset.node ? [template.asset.node] : undefined;
      },
      (node, path) => {
        const slash = path.lastIndexOf('/');
        expandedSelectedNodes.set(path, { ...node, id: path.slice(slash + 1) });
      },
      bindingDocument?.constants ?? getStudioConstants(bundle, resolution),
      (_node, path) => {
        expandedSelectedInstances.add(path);
      },
      resolution,
    );
  }
  const findEnclosingInstancePath = (nodePath: string): string | undefined => {
    let best: string | undefined;
    for (const instPath of expandedSelectedInstances) {
      if (nodePath.startsWith(`${instPath}/`) && (!best || instPath.length > best.length)) {
        best = instPath;
      }
    }
    return best;
  };
  const selectedNodes = selectedPaths
    .map((nodePath) => {
      const authoredNode = findNodeInBundle(activeScreenBundle, nodePath);
      const node = authoredNode ?? expandedSelectedNodes.get(nodePath);
      if (!node) return null;
      const slashIdx = nodePath.lastIndexOf('/');
      const parentPath = slashIdx > 0 ? nodePath.slice(0, slashIdx) : '';
      const parentNode = parentPath
        ? (findNodeInBundle(activeScreenBundle, parentPath) ??
          expandedSelectedNodes.get(parentPath) ??
          null)
        : null;
      const enclosingInstancePath = !authoredNode ? findEnclosingInstancePath(nodePath) : undefined;
      return {
        path: nodePath,
        parentPath: parentPath || null,
        parentLayout: parentNode?.layout ?? null,
        frame: frameByPath.get(nodePath) ?? null,
        bindingFormat: bindingFormats[nodePath] ?? null,
        ...(node.type === 'templateRef' ? describeSubBindingFormats(nodePath, bindingFormats) : {}),
        ...(enclosingInstancePath
          ? {
              isTemplateInstanceChild: true,
              templateInstancePath: enclosingInstancePath,
              overrideTarget: nodePath.slice(enclosingInstancePath.length + 1),
            }
          : {}),
        node,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const diagnostics = diagnoseBundleCompatibility(bundle, resolution, snapshot.bindingDocument);
  const geometryHealth = analyzeScreenGeometryHealth(
    frames,
    meta.canvasResolution.width,
    meta.canvasResolution.height,
    meta.screenShape ?? 'rect',
    bundle,
    resolution.density,
  );
  const fontIds = new Set(['default', 'zh_CN']);
  const fontSet = bundle.files['fontSet.json'];
  if (isJsonObject(fontSet) && fontSet.type === 'fontSet' && Array.isArray(fontSet.fonts)) {
    for (const font of fontSet.fonts) {
      if (isJsonObject(font) && typeof font.id === 'string' && font.id) fontIds.add(font.id);
    }
  }
  const images = bindingDocument?.images ?? listStudioImages(bundle, resolution);

  return {
    project: {
      projectName: snapshot.projectName,
      resolution: meta.canvasResolution,
      screenShape: meta.screenShape ?? 'rect',
      mode: snapshot.mode,
      kernelStatus: snapshot.kernelStatus,
    },
    activeScreenId,
    selectedPaths,
    selectedNodes,
    screens,
    tokens: {
      constants: listTokensFromConstants(
        bindingDocument?.constants ?? getStudioConstants(bundle, resolution),
      ),
      styleRefs: bindingDocument
        ? Object.keys(bindingDocument.styles)
        : getStudioStyleNames(bundle, resolution),
      images: [...new Map(images.map((image) => [image.id, image])).values()].map((image) => ({
        id: image.id,
        ref: `\${image.${image.id}}`,
        src: image.src,
        width: image.width,
        height: image.height,
      })),
      fonts: [...fontIds].map((id) => ({ id, ref: `\${font.${id}}` })),
    },
    templates,
    flows: listScreenFlowsInBundle(bundle, resolution).map(({ flow }) => flow),
    bindingFormats,
    bindings: listAllBindingsInBundle(bundle, resolution, bindingDocument).map((entry) => ({
      ...entry,
      bindingFormat: bindingFormats[entry.nodePath] ?? null,
    })),
    diagnostics,
    activeScreenGeometryHealth: geometryHealth,
    history: {
      index: snapshot.historyIndex,
      total: snapshot.historyTotal,
      currentLabel: snapshot.historyLabel,
      canUndo: snapshot.historyIndex > 0,
      canRedo: snapshot.historyIndex < snapshot.historyTotal - 1,
    },
  };
}

export function inspectStudioScreenTree(
  snapshot: StudioRuntimeSnapshot,
  opts: { screenId?: string; targetPath?: string; maxDepth?: number } = {},
) {
  const { bundle, meta, frames } = snapshot;
  const screenId = opts.screenId || snapshot.activeScreenId;
  const targetPath = opts.targetPath || `/${screenId}`;
  const maxDepth = opts.maxDepth ?? 8;
  const bindingFormats = meta.bindingFormats ?? {};
  const inSubtree = (path: string) => path === targetPath || path.startsWith(`${targetPath}/`);
  const frameByPath = new Map(frames.map((f) => [f.path, f]));

  const resolved = resolveStudioAsset(bundle, 'viewScreen', screenId, meta.canvasResolution, {
    loadedAssetIds: snapshot.bindingDocument?.screenIds,
  });
  let rootTarget = resolved && findNodeInBundle({ files: { screen: resolved.asset } }, targetPath);
  const expandedNodes = new Map<string, JsonUiNode>();
  const expandedChildren = new Map<string, string[]>();
  const instancePaths = new Set<string>();
  const templateRefMeta = new Map<
    string,
    { templateId?: string; overrides?: Record<string, unknown> }
  >();
  if (resolved) {
    const resolution = meta.canvasResolution;
    visitExpandedScreenNodes(
      resolved.asset,
      (id) => {
        const template = resolveStudioAsset(bundle, 'viewTemplate', id, resolution, {
          omitAmbiguous: true,
          ...(snapshot.bindingDocument ? { loadedAssetIds: [id] } : {}),
        });
        return template?.asset.node ? [template.asset.node] : undefined;
      },
      (node, path) => {
        if (!inSubtree(path)) return;
        const slash = path.lastIndexOf('/');
        expandedNodes.set(path, { ...node, id: path.slice(slash + 1) });
        if (path !== targetPath) {
          const parent = path.slice(0, slash);
          const siblings = expandedChildren.get(parent) ?? [];
          siblings.push(path);
          expandedChildren.set(parent, siblings);
        }
      },
      snapshot.bindingDocument?.constants ?? getStudioConstants(bundle, resolution),
      (refNode, path, resolvedId) => {
        if (inSubtree(path) || targetPath.startsWith(`${path}/`)) {
          instancePaths.add(path);
          templateRefMeta.set(path, {
            templateId:
              resolvedId ??
              refNode.templateId ??
              (typeof refNode.template_id === 'string' ? refNode.template_id : undefined),
            ...(refNode.overrides ? { overrides: structuredClone(refNode.overrides) } : {}),
          });
        }
      },
      resolution,
    );
    if (!rootTarget) {
      rootTarget = expandedNodes.get(targetPath);
    }
  }
  if (!rootTarget) {
    throw new Error(`Target path '${targetPath}' not found in bundle`);
  }

  const findTemplateOwnership = (
    path: string,
  ): { templateInstancePath: string; overrideTarget: string } | undefined => {
    let best: string | undefined;
    for (const instPath of instancePaths) {
      if (path.startsWith(`${instPath}/`) && (!best || instPath.length > best.length)) {
        best = instPath;
      }
    }
    return best
      ? { templateInstancePath: best, overrideTarget: path.slice(best.length + 1) }
      : undefined;
  };

  const summarizeNode = (
    node: JsonUiNode,
    path: string,
    depth: number,
  ): Record<string, unknown> => {
    const f = frameByPath.get(path);
    const refMeta = templateRefMeta.get(path);
    const ownership = findTemplateOwnership(path);
    const kids = expandedNodes.has(path)
      ? (expandedChildren.get(path) ?? []).map((childPath) => ({
          path: childPath,
          node: expandedNodes.get(childPath)!,
        }))
      : (Array.isArray(node.children) ? node.children : []).map((child, index) => ({
          path: `${path}/${child.id ?? index}`,
          node: child,
        }));
    const { children: _children, ...authoredProps } = structuredClone(node);
    const base: Record<string, unknown> = {
      path,
      ...authoredProps,
      id: node.id ?? null,
      type: node.type,
      ...(refMeta
        ? {
            templateId: refMeta.templateId ?? node.templateId,
            resolvedType: expandedNodes.get(path)?.type ?? node.type,
            ...(refMeta.overrides ? { overrides: refMeta.overrides } : {}),
          }
        : {}),
      ...(ownership ? { isTemplateInstanceChild: true, ...ownership } : {}),
      ...(bindingFormats[path] !== undefined || (node.bindings && Object.keys(node.bindings).length)
        ? { bindingFormat: bindingFormats[path] ?? null }
        : {}),
      ...(node.type === 'templateRef' || instancePaths.has(path)
        ? describeSubBindingFormats(path, bindingFormats)
        : {}),
      ...(f
        ? {
            lvglBox: {
              x: f.x,
              y: f.y,
              width: f.width,
              height: f.height,
            },
          }
        : {}),
    };
    if (kids.length > 0) {
      if (depth >= maxDepth) {
        base.truncatedChildCount = kids.length;
      } else {
        base.children = kids.map((child) => summarizeNode(child.node, child.path, depth + 1));
      }
    }
    return base;
  };

  const isActiveScreen = screenId === snapshot.activeScreenId;
  const geometryHealth = isActiveScreen
    ? analyzeScreenGeometryHealth(
        frames,
        meta.canvasResolution.width,
        meta.canvasResolution.height,
        meta.screenShape ?? 'rect',
        bundle,
        meta.canvasResolution.density,
      )
    : null;

  return {
    screenId,
    targetPath,
    lvglFramesAvailable: isActiveScreen,
    tree: summarizeNode(rootTarget, targetPath, 0),
    bindingFormats: Object.fromEntries(
      Object.entries(bindingFormats).filter(([path]) => inSubtree(path)),
    ),
    bindings: listAllBindingsInBundle(bundle, meta.canvasResolution, snapshot.bindingDocument)
      .filter(
        ({ screenId: bindingScreenId, nodePath }) =>
          bindingScreenId === screenId && inSubtree(nodePath),
      )
      .map((entry) => ({ ...entry, bindingFormat: bindingFormats[entry.nodePath] ?? null })),
    geometryHealth,
  };
}

// ============================================================================
// 5. Declarative Batch Transaction Executor (`studio_apply_ops`)
// ============================================================================

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function assertSafeTokenKeySegment(key: string): void {
  if (FORBIDDEN_PROTO_KEYS.has(key)) {
    throw new Error(`Forbidden token key segment '${key}'`);
  }
}

function normalizeScopedBundleJsonPath(
  rawPath: string | undefined,
  expectedDir: 'constants' | 'styles',
  defaultPath: string,
): string {
  const input = (rawPath ?? defaultPath).trim();
  if (!input) return defaultPath;
  if (input.includes('\\') || input.includes('\0')) {
    throw new Error(`Invalid ${expectedDir} file path '${input}'`);
  }
  const clean = input.replace(/^\/+/, '');
  const segments = clean.split('/');
  if (
    segments.length < 2 ||
    segments[0] !== expectedDir ||
    !clean.endsWith('.json') ||
    segments.some((seg) => !seg || seg === '.' || seg === '..' || !/^[a-zA-Z0-9._-]+$/.test(seg))
  ) {
    throw new Error(
      `Invalid ${expectedDir} file path '${input}': must be a safe relative JSON path inside '${expectedDir}/' without '..'`,
    );
  }
  return clean;
}

function cloneTokenAsset(
  bundle: JsonUiPackageBundle,
  path: string,
  type: 'constant' | 'styleSet',
): Record<string, unknown> | undefined {
  const aliasedFile = Object.keys(bundle.files).find(
    (existing) => existing !== path && normalizeRootAssetPath(existing) === path,
  );
  const binaryFile = Object.keys(bundle.binaryAssets ?? {}).find(
    (existing) => normalizeRootAssetPath(existing) === path,
  );
  const existing = bundle.files[path];
  const occupiedPath =
    aliasedFile ?? binaryFile ?? (Object.hasOwn(bundle.files, path) ? path : undefined);
  if (occupiedPath === undefined) return undefined;
  if (aliasedFile || binaryFile || !isJsonObject(existing) || existing.type !== type) {
    const option = type === 'constant' ? 'constantFile' : 'styleFile';
    throw new Error(
      `Cannot write ${type} to '${path}': '${occupiedPath}' is already occupied. Choose an unused ${option} or an existing ${type} asset.`,
    );
  }
  return structuredClone(existing);
}

function upsertConstantToken(target: Record<string, unknown>, key: string, value: unknown): void {
  const dotPath = key.includes('.');
  const parts = dotPath
    ? key
        .split('.')
        .map((segment) => segment.trim())
        .filter(Boolean)
    : [key];
  if (parts.length === 0) return;
  for (const part of parts) {
    assertSafeTokenKeySegment(part);
  }
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const segment = parts[i];
    const curVal = Object.hasOwn(cursor, segment) ? cursor[segment] : undefined;
    if (!isJsonObject(curVal)) {
      cursor[segment] = Object.create(null) as Record<string, unknown>;
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (isJsonObject(value)) {
    const previous = Object.hasOwn(cursor, leaf) ? cursor[leaf] : undefined;
    const group = isJsonObject(previous)
      ? previous
      : (Object.create(null) as Record<string, unknown>);
    for (const [childKey, childValue] of Object.entries(value)) {
      upsertConstantToken(group, childKey, childValue);
    }
    cursor[leaf] = group;
  } else if (dotPath && (value === null || value === undefined)) {
    delete cursor[leaf];
  } else {
    cursor[leaf] = structuredClone(value);
  }
}

function resolveDefaultContainerPath(
  bundle: JsonUiPackageBundle,
  activeScreenId: string,
  selectedPaths: string[],
): string {
  const primary = selectedPaths[0];
  const screenRoot = `/${activeScreenId}`;
  if (!primary) return screenRoot;
  const node = findNodeInBundle(bundle, primary);
  if (!node) return screenRoot;
  if (node.type === 'viewScreen' || node.type === 'container') {
    return primary;
  }
  const lastSlash = primary.lastIndexOf('/');
  return lastSlash > 0 ? primary.slice(0, lastSlash) : screenRoot;
}

export function applyStudioOpsBatch(
  initial: {
    bundle: JsonUiPackageBundle;
    meta: StudioSidecarMeta;
    projectName: string;
    activeScreenId: string;
    selectedPaths: string[];
    frames?: WasmResolvedFrame[];
  },
  request: StudioAgentBatchRequest,
): StudioAgentBatchTransformResult {
  if (!Array.isArray(request.ops) || request.ops.length === 0) {
    throw new Error('ops array must contain at least one operation');
  }

  let workingBundle: JsonUiPackageBundle = {
    files: structuredClone(initial.bundle.files),
    ...(initial.bundle.binaryAssets ? { binaryAssets: { ...initial.bundle.binaryAssets } } : {}),
  };
  let workingMeta: StudioSidecarMeta = structuredClone(initial.meta);
  let workingProjectName = initial.projectName;
  let activeScreenId = request.activeScreenId || initial.activeScreenId;
  let selectedPaths = [...initial.selectedPaths];
  if (request.activeScreenId && request.activeScreenId !== initial.activeScreenId) {
    const matchingTarget = selectedPaths.filter(
      (p) => p === `/${activeScreenId}` || p.startsWith(`/${activeScreenId}/`),
    );
    selectedPaths = matchingTarget.length > 0 ? matchingTarget : [`/${activeScreenId}`];
  }
  const initialFrameMap = new Map<string, WasmResolvedFrame>();
  for (const frame of initial.frames ?? []) {
    initialFrameMap.set(frame.path, frame);
  }
  let layoutFramesDirty = false;
  const LAYOUT_MUTATING_OPS = new Set<StudioAgentOp['op']>([
    'reset_project',
    'set_canvas_spec',
    'upsert_tokens',
    'upsert_template',
    'delete_template',
    'prune_unused_assets',
    'patch_template_master',
    'instantiate_template',
    'upsert_screen',
    'delete_screen',
    'insert_nodes',
    'replace_node',
    'patch_nodes',
    'convert_layout',
    'move_node',
    'delete_nodes',
    'extract_selection_to_template',
    'auto_repair',
  ]);
  let resolutionChanged = false;
  let needsFullReload = Boolean(
    request.activeScreenId && request.activeScreenId !== initial.activeScreenId,
  );
  let resetPlaceholderScreenId: string | null = null;
  const createScreenDraft = (screenId: string, adoptUnregistered = false) =>
    createResolvedScreenDraft(
      workingBundle,
      screenId,
      workingMeta.canvasResolution,
      adoptUnregistered,
    );
  const draftForPath = (path: string) => createScreenDraft(path.split('/').filter(Boolean)[0]);
  const resolveParentLayout = (node: JsonUiNode): JsonUiLayout | undefined => {
    const layout =
      typeof node.layout === 'string'
        ? resolveStudioConstant(
            node.layout,
            getStudioConstants(workingBundle, workingMeta.canvasResolution),
          )
        : node.layout;
    return isJsonObject(layout) ? (layout as JsonUiLayout) : undefined;
  };
  const resolveTemplate = (id: string) => {
    const resolution = workingMeta.canvasResolution;
    const resolvedId = getConstantReferencePath(id)
      ? resolveStudioString(id, getStudioConstants(workingBundle, resolution))
      : id;
    return resolvedId
      ? resolveStudioAsset(workingBundle, 'viewTemplate', resolvedId, resolution)?.asset
      : undefined;
  };
  const selectAndSyncScreen = (paths: string[]) => {
    selectedPaths = paths;
    const targetScreenId = paths[0]?.split('/').filter(Boolean)[0];
    if (targetScreenId && targetScreenId !== activeScreenId) {
      activeScreenId = targetScreenId;
      needsFullReload = true;
    }
  };
  const mergeCollectedBindingFormats = (
    collected: Record<string, { prefix?: string; suffix?: string } | null>,
  ) => {
    const entries = Object.entries(collected);
    if (entries.length === 0) return;
    const nextFormats = { ...workingMeta.bindingFormats };
    for (const [nodePath, fmt] of entries) {
      if (fmt === null) {
        delete nextFormats[nodePath];
      } else {
        nextFormats[nodePath] = fmt;
      }
    }
    workingMeta = { ...workingMeta, bindingFormats: nextFormats };
  };
  const appliedNotes: string[] = [];
  const autoAdjustments: StudioAgentAutoAdjustment[] = [];

  for (let i = 0; i < request.ops.length; i++) {
    const inputStep = request.ops[i];
    if (!inputStep || typeof inputStep !== 'object' || typeof inputStep.op !== 'string') {
      throw new Error(`Invalid operation at index ${i}`);
    }
    const step =
      inputStep.op === 'patch_nodes'
        ? canonicalizeNodePatchAliases(inputStep, new Set(Object.keys(inputStep)))
        : inputStep;

    switch (step.op) {
      case 'reset_project': {
        const cleanW = Math.max(
          120,
          Math.min(
            2048,
            Math.round(Number(step.width ?? workingMeta.canvasResolution.width) || 480),
          ),
        );
        const cleanH = Math.max(
          120,
          Math.min(
            2048,
            Math.round(Number(step.height ?? workingMeta.canvasResolution.height) || 480),
          ),
        );
        const nextDensity =
          step.density !== undefined
            ? Math.max(0.5, Math.min(4, Number(step.density) || 1))
            : workingMeta.canvasResolution.density;
        const nextShape = step.screenShape ?? 'rect';
        const initId = sanitizeIdentifier(step.initialScreenId, 'home');
        const nextName = step.projectName?.trim() || localize('新建工程', 'New Project');
        const initBg = step.bgColor?.trim() || '#090E17';

        if (
          cleanW !== workingMeta.canvasResolution.width ||
          cleanH !== workingMeta.canvasResolution.height ||
          nextDensity !== workingMeta.canvasResolution.density
        ) {
          resolutionChanged = true;
        }
        needsFullReload = true;

        workingBundle = {
          files: {
            'root.json': {
              version: '0.1.1',
              assets: ['constants/default.json', `screens/${initId}.json`, 'flows/main.json'],
            },
            'constants/default.json': {
              type: 'constant',
              data: { colors: {} },
            },
            [`screens/${initId}.json`]: {
              type: 'viewScreen',
              id: initId,
              mountMode: 'dynamic',
              style: {
                bgColor: initBg,
                padding: '16dp',
              },
              layout: {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'start',
                crossAlign: 'stretch',
                gap: '12dp',
              },
              placement: {
                mode: 'absolute',
                x: 0,
                y: 0,
                width: 'match',
                height: 'match',
              },
              children: [],
            },
            'flows/main.json': {
              type: 'screenFlow',
              id: 'main',
              screens: [initId],
              initial: initId,
              transitions: [],
            },
          },
        };
        workingMeta = {
          schemaVersion: '0.1.0',
          projectName: nextName,
          canvasResolution: { width: cleanW, height: cleanH, density: nextDensity },
          screenShape: nextShape,
          viewport: { panX: 0, panY: 0, zoom: 1 },
          guides: [],
          nodes: {},
          bindingFormats: {},
        };
        workingProjectName = nextName;
        activeScreenId = initId;
        selectedPaths = [`/${initId}`];
        resetPlaceholderScreenId = step.initialScreenId ? null : initId;
        appliedNotes.push(
          localize(
            `已重置为空白工程 '${nextName}'（${cleanW}×${cleanH}${nextShape === 'circle' ? ' 圆屏' : ' 方屏'}，已清空旧页面/模板/样式/Token/元数据）`,
            `Reset to blank project '${nextName}' (${cleanW}×${cleanH} ${nextShape === 'circle' ? 'round' : 'rect'}; cleared previous screens, templates, styles, tokens, and metadata)`,
          ),
        );
        break;
      }

      case 'set_canvas_spec': {
        for (const dimension of ['width', 'height'] as const) {
          const value = step[dimension];
          if (value !== undefined && (!Number.isInteger(value) || value < 120 || value > 2048)) {
            throw new Error(`set_canvas_spec ${dimension} must be an integer from 120 to 2048 px.`);
          }
        }
        const {
          width: cleanW = workingMeta.canvasResolution.width,
          height: cleanH = workingMeta.canvasResolution.height,
        } = step;
        const nextDensity =
          step.density !== undefined
            ? Math.max(0.5, Math.min(4, Number(step.density) || 1))
            : workingMeta.canvasResolution.density;
        const nextShape = step.screenShape ?? workingMeta.screenShape ?? 'rect';
        const canvasResolutionChanged =
          cleanW !== workingMeta.canvasResolution.width ||
          cleanH !== workingMeta.canvasResolution.height ||
          nextDensity !== workingMeta.canvasResolution.density;
        if (canvasResolutionChanged) {
          resolutionChanged = true;
          needsFullReload = true;
        }
        workingMeta = {
          ...workingMeta,
          canvasResolution: { width: cleanW, height: cleanH, density: nextDensity },
          screenShape: nextShape,
          ...(step.projectName ? { projectName: step.projectName.trim() } : {}),
        };
        if (step.projectName?.trim()) {
          workingProjectName = step.projectName.trim();
        }
        if (canvasResolutionChanged && !request.activeScreenId) {
          const nextScreenId = chooseStudioScreenId(
            workingBundle,
            workingMeta.canvasResolution,
            activeScreenId,
          );
          if (nextScreenId && nextScreenId !== activeScreenId) {
            selectAndSyncScreen([`/${nextScreenId}`]);
          }
        }
        appliedNotes.push(
          localize(
            `画布规格设为 ${cleanW}×${cleanH}${nextShape === 'circle' ? ' 圆屏' : ' 方屏'}`,
            `Set canvas spec to ${cleanW}×${cleanH} (${nextShape === 'circle' ? 'round' : 'rect'})`,
          ),
        );
        break;
      }

      case 'upsert_tokens': {
        if (step.constants && Object.keys(step.constants).length > 0) {
          const constFile = normalizeScopedBundleJsonPath(
            step.constantFile,
            'constants',
            'constants/default.json',
          );
          const constDoc = cloneTokenAsset(workingBundle, constFile, 'constant') ?? {
            type: 'constant',
            data: {},
          };
          const data = constDoc.data;
          if (!isJsonObject(data)) {
            throw new Error(
              `Cannot incrementally edit '${constFile}': its data must be an inline object. Edit the referenced constants or specify a separate constantFile.`,
            );
          }

          for (const [k, v] of Object.entries(step.constants)) {
            upsertConstantToken(data, k, v);
          }
          workingBundle.files[constFile] = constDoc;
          registerAssetOrderedInRoot(workingBundle.files, constFile);
          needsFullReload = true;
          appliedNotes.push(
            localize(`已更新常量 Token (${constFile})`, `Updated constant tokens (${constFile})`),
          );
        }

        if (step.styles && Object.keys(step.styles).length > 0) {
          const resolveDefaultStyleFile = (): string => {
            const styleNames = Object.keys(step.styles!);
            // 1. If any existing styles/*.json already defines one of these style names, reuse it
            for (const [filePath, raw] of Object.entries(workingBundle.files)) {
              if (!filePath.startsWith('styles/') || !filePath.endsWith('.json')) continue;
              if (
                isJsonObject(raw) &&
                raw.type === 'styleSet' &&
                isJsonObject(raw.styles) &&
                styleNames.some((name) =>
                  Object.hasOwn(raw.styles as Record<string, unknown>, name),
                )
              ) {
                return filePath;
              }
            }
            // 2. If all style names share a single safe dot-prefix (e.g. `cafe.*`), name the file `styles/cafe.json`
            const prefixes = new Set(
              styleNames
                .map((name) => name.split('.')[0] ?? '')
                .filter((seg) => /^[A-Za-z0-9_-]+$/.test(seg)),
            );
            if (prefixes.size === 1) {
              const [prefix] = prefixes;
              return `styles/${prefix}.json`;
            }
            // 3. Otherwise reuse an existing styles/*.json file if present, or fall back to styles/theme.json
            if (Object.hasOwn(workingBundle.files, 'styles/hub.json')) return 'styles/hub.json';
            const existingStyleFile = Object.keys(workingBundle.files).find(
              (p) => p.startsWith('styles/') && p.endsWith('.json'),
            );
            return existingStyleFile ?? 'styles/theme.json';
          };
          const styleFile = normalizeScopedBundleJsonPath(
            step.styleFile,
            'styles',
            resolveDefaultStyleFile(),
          );
          const styleDoc = cloneTokenAsset(workingBundle, styleFile, 'styleSet') ?? {
            type: 'styleSet',
            styles: {},
          };
          const styles = styleDoc.styles;
          if (!isJsonObject(styles)) {
            throw new Error(
              `Cannot incrementally edit '${styleFile}': its styles must be an inline object. Edit the referenced constants or specify a separate styleFile.`,
            );
          }

          for (const [styleName, rawStyle] of Object.entries(step.styles)) {
            const segments = styleName.split('.');
            if (
              segments.length < 2 ||
              segments.some((seg) => !seg || !/^[A-Za-z0-9_-]+$/.test(seg))
            ) {
              throw new Error(
                `Invalid local style name '${styleName}'. Brookesia JSON UI requires a dot-qualified style name (for example 'hub.${styleName.replace(/[^A-Za-z0-9_-]/g, '_') || 'card'}').`,
              );
            }
            for (const seg of segments) {
              assertSafeTokenKeySegment(seg);
            }
            const previousStyle = styles[styleName];
            if (previousStyle !== undefined && !isJsonObject(previousStyle)) {
              throw new Error(
                `Cannot incrementally edit style '${styleName}' in '${styleFile}': its definition must be an inline object. Edit the referenced constants instead.`,
              );
            }
            const normEntry = normalizeStyleSetEntry(rawStyle, previousStyle);
            if (normEntry) {
              styles[styleName] = normEntry;
            }
          }
          workingBundle.files[styleFile] = styleDoc;
          registerAssetOrderedInRoot(workingBundle.files, styleFile);
          needsFullReload = true;
          appliedNotes.push(
            localize(`已更新样式表 (${styleFile})`, `Updated stylesheet (${styleFile})`),
          );
        }
        break;
      }

      case 'upsert_template': {
        const rawTemplateId = typeof step.templateId === 'string' ? step.templateId.trim() : '';
        const allTemplates = listAuthoredTemplatesInBundle(workingBundle);
        const existingTplIds = new Set(allTemplates.map((t) => t.id));
        const templateId = rawTemplateId
          ? resolveExplicitAssetId(rawTemplateId, existingTplIds, 'component', 'Template')
          : 'component';
        const activeTemplate = resolveStudioAsset(
          workingBundle,
          'viewTemplate',
          templateId,
          workingMeta.canvasResolution,
        );
        let unregisteredFile: string | undefined;
        if (!activeTemplate && existingTplIds.has(templateId)) {
          const authored = allTemplates.filter((template) => template.id === templateId);
          if (
            authored.length === 1 &&
            !listManifestAssets(workingBundle).some(({ asset }) => asset === authored[0])
          ) {
            unregisteredFile = Object.keys(workingBundle.files).find(
              (path) => workingBundle.files[path] === authored[0],
            );
          }
          if (!unregisteredFile) {
            throw new Error(
              `Template '${templateId}' has no active definition at this canvas resolution.`,
            );
          }
        }
        if (!activeTemplate) {
          assertGlobalTopLevelIdAvailable(workingBundle, templateId, workingMeta.canvasResolution);
        }
        const ctx: NormalizeContext = {
          inStructuredParent: false,
          styleLookup: { bundle: workingBundle, resolution: workingMeta.canvasResolution },
          resolveTemplate,
          usedIdsInParent: new Set<string>(),
          usedActionsGlobal: collectUsedActionsInBundle(workingBundle),
          stripActionsForTemplateMaster: true,
          notes: appliedNotes,
          autoAdjustments,
          needsPlaceholderImage: false,
        };
        const rootNode = normalizeShorthandNode(
          { ...step.node, id: step.node.id || `${templateId}_root` },
          ctx,
        );
        // Brookesia 0.1.1 invariant: `viewTemplate.node` root MUST NOT carry an `id` field
        delete rootNode.id;
        // Template master root placement keeps explicit width/height and neutral flow mode
        rootNode.placement = {
          ...rootNode.placement,
          mode: 'flow',
          width: step.node.placement?.width ?? rootNode.placement?.width ?? '160dp',
          height: step.node.placement?.height ?? rootNode.placement?.height ?? '88dp',
        };
        delete rootNode.placement.x;
        delete rootNode.placement.y;

        assertTemplateCoverage(
          workingBundle,
          {
            type: 'template',
            id: templateId,
            asset:
              activeTemplate && getStudioAssetAtLocation(workingBundle, activeTemplate.location),
          },
          [rootNode],
        );

        if (ctx.needsPlaceholderImage) {
          workingBundle = ensurePlaceholderImageInBundle(workingBundle);
        }

        const tplAsset: JsonUiTemplateAsset = {
          ...activeTemplate?.asset,
          type: 'viewTemplate',
          id: templateId,
          node: rootNode,
        };
        if (activeTemplate) {
          workingBundle = replaceResolvedStudioAsset(workingBundle, activeTemplate, tplAsset);
        } else {
          const filePath =
            unregisteredFile ??
            allocateAssetFilePath(
              workingBundle.files,
              'templates',
              sanitizeIdentifier(templateId, 'component'),
            );
          workingBundle.files[filePath] = tplAsset;
          registerAssetOrderedInRoot(workingBundle.files, filePath);
        }
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `已定义可复用组件母版 '${templateId}'`,
            `Defined reusable component template '${templateId}'`,
          ),
        );
        break;
      }

      case 'delete_template': {
        const rawTemplateId = typeof step.templateId === 'string' ? step.templateId.trim() : '';
        if (!rawTemplateId) {
          throw new Error('delete_template requires a non-empty templateId');
        }
        const deleted = deleteTemplateFromBundle(
          workingBundle,
          rawTemplateId,
          workingMeta.canvasResolution,
        );
        if (deleted.error) throw new Error(deleted.error);
        workingBundle = deleted.bundle;
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `已删除未使用模板 '${rawTemplateId}'`,
            `Deleted unused template '${rawTemplateId}'`,
          ),
        );
        break;
      }

      case 'prune_unused_assets': {
        // Only prune statically-scoped `styles` and `meta` by default; `templates` and `constants`
        // may be referenced dynamically by app code (`CreateView`, `GetConstant`) and must be opted in.
        const enabled = new Set(step.targets ?? ['styles', 'meta']);
        const summaryParts: string[] = [];

        if (enabled.has('templates')) {
          const { counts, hasUnresolvedTemplateRef } = analyzeTemplateUsagesInBundle(workingBundle);
          let removedTemplates = 0;
          if (hasUnresolvedTemplateRef) {
            appliedNotes.push(
              localize(
                '有组件引用无法静态解析，已保留所有模板',
                'Kept all templates because some template references could not be statically resolved',
              ),
            );
          } else {
            const scopes = listManifestScopes(workingBundle);
            for (const tpl of listTemplatesInBundle(workingBundle)) {
              const { ids, unresolved } = resolveManifestAssetIds(scopes, tpl.asset);
              if (!unresolved && ![...ids].some((id) => counts.has(id))) {
                delete workingBundle.files[tpl.filePath];
                rewriteManifestFileRegistrations(workingBundle.files, tpl.filePath);
                removedTemplates++;
              }
            }
          }
          if (removedTemplates > 0) {
            needsFullReload = true;
            summaryParts.push(
              localize(
                `${removedTemplates} 个未用模板`,
                `${removedTemplates} unused template(s)`,
              ),
            );
          }
        }

        if (enabled.has('styles')) {
          const { used: usedRefs, hasUnresolvedDynamicRef } =
            collectUsedStyleRefsInBundle(workingBundle);
          if (hasUnresolvedDynamicRef) {
            appliedNotes.push(
              localize(
                '检测到无法静态展开的样式或节点引用，已保守保留所有命名样式避免误删',
                'Kept all named styles conservatively because some style or node references could not be statically expanded',
              ),
            );
          } else {
            let removedStyles = 0;
            const pruneStyleSet = (raw: unknown): unknown => {
              if (!isJsonObject(raw) || raw.type !== 'styleSet' || !isJsonObject(raw.styles)) {
                return raw;
              }
              const entries = Object.entries(raw.styles);
              const kept = entries.filter(([name]) => usedRefs.has(name));
              if (kept.length === entries.length) return raw;
              removedStyles += entries.length - kept.length;
              return kept.length ? { ...raw, styles: Object.fromEntries(kept) } : undefined;
            };
            for (const [fp, raw] of Object.entries(workingBundle.files)) {
              const pruned = pruneStyleSet(raw);
              if (pruned === raw) continue;
              if (pruned === undefined) {
                delete workingBundle.files[fp];
                rewriteManifestFileRegistrations(workingBundle.files, fp);
              } else {
                workingBundle.files[fp] = pruned;
              }
            }
            const root = workingBundle.files['root.json'];
            if (isJsonObject(root)) {
              const pruneInlineStyles = (scope: Record<string, unknown>) =>
                Array.isArray(scope.assets)
                  ? {
                      ...scope,
                      assets: scope.assets.flatMap((asset) => {
                        const pruned = pruneStyleSet(asset);
                        return pruned === undefined ? [] : [pruned];
                      }),
                    }
                  : scope;
              workingBundle.files['root.json'] = {
                ...pruneInlineStyles(root),
                ...(Array.isArray(root.variants) && {
                  variants: root.variants.map((variant) =>
                    isJsonObject(variant) ? pruneInlineStyles(variant) : variant,
                  ),
                }),
              };
            }
            if (removedStyles > 0) {
              needsFullReload = true;
              summaryParts.push(
                localize(`${removedStyles} 条未用样式`, `${removedStyles} unused style(s)`),
              );
            }
          }
        }

        if (enabled.has('constants')) {
          const usedConsts = collectUsedConstantKeyPathsInBundle(workingBundle);
          let removedConsts = 0;
          for (const [fp, raw] of Object.entries(workingBundle.files)) {
            if (!raw || typeof raw !== 'object') continue;
            if ((raw as { type?: string }).type !== 'constant') continue;
            const cloned = structuredClone(raw) as {
              type: 'constant';
              data?: Record<string, unknown>;
            };
            if (!cloned.data || typeof cloned.data !== 'object') continue;
            const res = pruneUnusedConstantLeaves(cloned.data, usedConsts);
            if (res.pruned > 0) {
              removedConsts += res.pruned;
              workingBundle.files[fp] = cloned;
            }
          }
          if (removedConsts > 0) {
            needsFullReload = true;
            summaryParts.push(
              localize(
                `${removedConsts} 个未用常量 Token`,
                `${removedConsts} unused constant token(s)`,
              ),
            );
          }
        }

        if (enabled.has('meta')) {
          const prunedMeta = pruneStaleSidecarMetadata(workingBundle, workingMeta);
          workingMeta = prunedMeta.meta;
          if (prunedMeta.prunedCount > 0) {
            summaryParts.push(
              localize(
                `${prunedMeta.prunedCount} 条过期元数据`,
                `${prunedMeta.prunedCount} stale metadata entry(s)`,
              ),
            );
          }
        }

        appliedNotes.push(
          summaryParts.length > 0
            ? localize(
                `已清理未使用资产：${summaryParts.join('、')}`,
                `Pruned unused assets: ${summaryParts.join(', ')}`,
              )
            : localize('未发现需要清理的未使用资产', 'No unused assets found to prune'),
        );
        break;
      }

      case 'patch_template_master': {
        const tplEntry = resolveStudioAsset(
          workingBundle,
          'viewTemplate',
          step.templateId,
          workingMeta.canvasResolution,
        );
        if (!tplEntry) {
          throw new Error(`Template '${step.templateId}' not found`);
        }
        const relPath = step.relPath ?? '.';
        const resolvedSub = findTemplateSubNode(tplEntry.asset.node, relPath);
        if (!resolvedSub) {
          throw new Error(`Sub-node '${relPath}' not found in template '${step.templateId}'`);
        }
        if ('ambiguous' in resolvedSub) {
          throw new Error(
            `Sub-node '${relPath}' in template '${step.templateId}' matches multiple nested nodes; pass the full relative path.`,
          );
        }
        const res = patchTemplateMasterInBundle(
          workingBundle,
          step.templateId,
          resolvedSub.relPath,
          {
            style: normalizeStyleObject(step.style as Record<string, unknown> | undefined),
            layout: step.layout,
            placement: step.placement,
          },
          tplEntry,
        );
        workingBundle = res.bundle;
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `已修改组件母版 '${step.templateId}'（同步 ${res.instanceCount} 个实例）`,
            `Updated component template '${step.templateId}' (synced ${res.instanceCount} instance(s))`,
          ),
        );
        break;
      }

      case 'extract_selection_to_template': {
        const sourcePath = step.path || selectedPaths[0];
        if (!sourcePath || sourcePath === `/${activeScreenId}`) {
          throw new Error(
            'extract_selection_to_template requires a non-root node path (or an active canvas selection)',
          );
        }
        const extracted = extractTemplateFromNode(
          workingBundle,
          sourcePath,
          step.templateId,
          workingMeta.canvasResolution,
        );
        if (!extracted.templateId) {
          throw new Error(
            `Failed to extract node '${sourcePath}' into template '${step.templateId}'`,
          );
        }
        workingBundle = extracted.bundle;
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `已将 '${sourcePath}' 抽取为组件母版 '${extracted.templateId}'`,
            `Extracted '${sourcePath}' into component template '${extracted.templateId}'`,
          ),
        );
        break;
      }

      case 'instantiate_template': {
        const draft = draftForPath(step.parentPath || `/${activeScreenId}`);
        if (!draft) {
          throw new Error(
            `Parent container '${step.parentPath || `/${activeScreenId}`}' not found`,
          );
        }
        let screenBundle = draft.bundle;
        const parentPath =
          step.parentPath ||
          resolveDefaultContainerPath(screenBundle, activeScreenId, selectedPaths);
        const parentNode = findNodeInBundle(screenBundle, parentPath);
        if (!parentNode) {
          throw new Error(`Parent container '${parentPath}' not found`);
        }
        const parentLayout = resolveParentLayout(parentNode);
        const inFlex = parentLayout?.type === 'flex';
        const inGrid = parentLayout?.type === 'grid';
        const requestedId =
          typeof step.id === 'string' && step.id.trim().length > 0
            ? normalizeNodeId(step.id, '')
            : undefined;
        if (requestedId === '') {
          throw new Error(`Invalid instantiate_template id '${step.id}'`);
        }
        const masterTpl = resolveTemplate(step.templateId);
        if (!masterTpl) {
          throw new Error(
            `Template '${step.templateId}' not found; define it via upsert_template first`,
          );
        }
        assertTemplateCoverage(
          workingBundle,
          { type: 'screen', id: draft.asset.id, asset: draft.authoredAsset },
          [{ type: 'templateRef', templateId: step.templateId }],
        );
        const created = instantiateTemplateInBundle(screenBundle, step.templateId, parentPath, {
          ...(requestedId ? { id: requestedId } : {}),
          inFlexParent: inFlex,
          inGridParent: inGrid,
          x: step.x,
          y: step.y,
          insertIndex: step.index,
          template: masterTpl,
        });
        if (!created.newPath) {
          throw new Error(
            `Template '${step.templateId}' not found; define it via upsert_template first`,
          );
        }
        screenBundle = created.bundle;
        if (step.overrides && Object.keys(step.overrides).length > 0) {
          for (const [subKey, rawPatch] of Object.entries(step.overrides)) {
            const subPatch = structuredClone(rawPatch);
            if (typeof subPatch.text === 'string') {
              const subNode = findTemplateSubNode(masterTpl.node, subKey);
              if (subNode && 'node' in subNode && subNode.node.type === 'textInput') {
                subPatch.textInputProps = {
                  ...(subPatch.textInputProps as Record<string, unknown> | undefined),
                  text: subPatch.text,
                };
              } else if (!subPatch.labelProps) {
                subPatch.labelProps = { text: subPatch.text };
              }
              delete subPatch.text;
            }
            if (subPatch.style && typeof subPatch.style === 'object') {
              subPatch.style = normalizeStyleObject(subPatch.style as Record<string, unknown>);
            }
            screenBundle = updateTemplateOverrideInBundle(
              screenBundle,
              created.newPath,
              subKey,
              subPatch,
            );
          }
        }
        // Guard horizontal Flex row stacking when instantiating a width:'match' template without flexGrow
        if (getFlexFlowAxis(parentLayout) === 'row') {
          const createdNode = findNodeInBundle(screenBundle, created.newPath);
          const instPlacement = (
            createdNode?.overrides?.['.'] as { placement?: JsonUiPlacement } | undefined
          )?.placement;
          const effW = instPlacement?.width ?? masterTpl.node.placement?.width;
          const effGrow = instPlacement?.flexGrow ?? masterTpl.node.placement?.flexGrow;
          if (effW === 'match' && !(typeof effGrow === 'number' && effGrow > 0)) {
            screenBundle = updateTemplateOverrideInBundle(screenBundle, created.newPath, '.', {
              placement: {
                ...(masterTpl.node.placement?.height
                  ? { height: masterTpl.node.placement.height }
                  : {}),
                ...instPlacement,
                mode: 'flow',
                width: '120dp',
                flexGrow: 1,
              },
            });
            autoAdjustments.push({
              kind: 'horizontal_flex_template_width_rewrite',
              path: created.newPath,
              templateId: step.templateId,
              before: { width: effW, flexGrow: effGrow ?? null },
              after: { mode: 'flow', width: '120dp', flexGrow: 1 },
              reason:
                'Template master uses width:"match" inside a horizontal Flex row, which causes sibling instances to stack/overlap in LVGL.',
              suggestion:
                'Instance override was updated while the template master still keeps width:"match". Update the template master via patch_template_master if all instances live in horizontal Flex rows.',
            });
            appliedNotes.push(
              localize(
                `横向 Flex 容器内实例化 '${created.newPath}' 继承了 width:'match'，已自动设为 width:'120dp' + flexGrow:1 以避免重叠（母版仍保持 width:'match'）`,
                `Instantiated '${created.newPath}' inside a horizontal Flex container inherited width:'match'; automatically set width:'120dp' + flexGrow:1 to prevent overlap (master keeps width:'match')`,
              ),
            );
          }
        }
        workingBundle = draft.commit(screenBundle);
        if (step.selectInserted !== false) {
          selectAndSyncScreen([created.newPath]);
        }
        appliedNotes.push(
          localize(
            `已实例化组件 '${step.templateId}' -> ${created.newPath}`,
            `Instantiated template '${step.templateId}' -> ${created.newPath}`,
          ),
        );
        break;
      }

      case 'upsert_screen': {
        if (typeof step.screenId !== 'string' || !/[a-zA-Z0-9_]/.test(step.screenId.trim())) {
          throw new Error('upsert_screen requires a non-empty valid screenId');
        }
        const rawScreenId = step.screenId.trim();
        const existingScreenIds = new Set(
          listAuthoredScreensInBundle(workingBundle).map((screen) => screen.id),
        );
        const screenId = resolveExplicitAssetId(rawScreenId, existingScreenIds, 'screen', 'Screen');
        const draft = createScreenDraft(screenId, true);
        if (!draft && existingScreenIds.has(screenId)) {
          throw new Error(
            `Screen '${screenId}' has no active definition at this canvas resolution.`,
          );
        }
        if (!draft || draft.needsRegistration) {
          assertGlobalTopLevelIdAvailable(workingBundle, screenId, workingMeta.canvasResolution);
        }
        let screenBundle = draft?.bundle ?? workingBundle;
        const filePath =
          draft?.filePath ??
          allocateAssetFilePath(
            workingBundle.files,
            'screens',
            sanitizeIdentifier(screenId, 'screen'),
          );
        const existingScreenRaw = draft?.asset;

        const prevScreen =
          existingScreenRaw && step.replaceExisting === false
            ? structuredClone(existingScreenRaw)
            : undefined;
        const prevNode = prevScreen?.node ?? prevScreen;

        // Free actions from the replaced screen (or replaced children subtree when replaceExisting: false)
        // so keeping existing button actions does not rename them to `_2` and break screenFlow transitions.
        if (existingScreenRaw && step.replaceExisting !== false) {
          delete screenBundle.files[filePath];
        } else if (
          existingScreenRaw &&
          step.replaceExisting === false &&
          Array.isArray(step.children)
        ) {
          const strippedScreen = structuredClone(existingScreenRaw);
          if (strippedScreen.node) {
            strippedScreen.node.children = [];
          } else {
            (strippedScreen as unknown as JsonUiNode).children = [];
          }
          screenBundle.files[filePath] = strippedScreen;
        }

        const usedActions = collectUsedActionsInBundle(screenBundle, undefined, draft);

        const mergedRawLayout =
          step.layout !== undefined && prevNode?.layout && typeof step.layout === 'object'
            ? mergeObjectPatch(
                prevNode.layout,
                normalizePartialLayoutPatch(step.layout as Record<string, unknown>) ?? {},
                'layout',
              )
            : step.layout;
        const screenLayout: JsonUiLayout | undefined =
          normalizeLayoutObject(mergedRawLayout as Record<string, unknown> | undefined) ??
          prevNode?.layout ??
          (prevScreen
            ? undefined
            : {
                type: 'flex',
                flexFlow: 'column',
                mainAlign: 'start',
                crossAlign: 'stretch',
                gap: '12dp',
              });

        const bgCanvasToken = '${constant.colors.bgCanvas}';
        const stylePatch = normalizeStyleObject(step.style as Record<string, unknown> | undefined);
        if (prevScreen && stylePatch) assertObjectPatchable(prevNode?.style, 'style');
        const screenStyle = prevScreen
          ? stylePatch
            ? { ...prevNode?.style, ...stylePatch }
            : prevNode?.style
          : {
              bgColor: listAssetLoadScopes(workingBundle, draft?.authoredAsset).every(
                ({ constants }) => Boolean(resolveStudioString(bgCanvasToken, constants)),
              )
                ? bgCanvasToken
                : '#0B1120',
              padding: '16dp',
              ...stylePatch,
            };

        const isStructured = screenLayout?.type === 'flex' || screenLayout?.type === 'grid';
        const childIds = new Set<string>();
        const collectedFormats: Record<string, { prefix?: string; suffix?: string } | null> = {};
        const ctx: NormalizeContext = {
          inStructuredParent: isStructured,
          parentFlexFlow: getFlexFlowAxis(screenLayout),
          siblingCount: Array.isArray(step.children) ? step.children.length : 0,
          parentPath: `/${screenId}`,
          styleLookup: { bundle: workingBundle, resolution: workingMeta.canvasResolution },
          resolveTemplate,
          collectedBindingFormats: collectedFormats,
          usedIdsInParent: childIds,
          usedActionsGlobal: usedActions,
          notes: appliedNotes,
          autoAdjustments,
          needsPlaceholderImage: false,
        };

        const children = Array.isArray(step.children)
          ? step.children.map((ch) => normalizeShorthandNode(ch, ctx))
          : (prevNode?.children ?? []);
        if (Array.isArray(step.children)) {
          assertTemplateCoverage(
            workingBundle,
            { type: 'screen', id: screenId, asset: draft?.authoredAsset },
            children,
          );
        }

        if (ctx.needsPlaceholderImage) {
          screenBundle = ensurePlaceholderImageInBundle(screenBundle);
        }

        let screenAsset: JsonUiScreenAsset;
        if (prevScreen) {
          if (step.mountMode !== undefined) {
            // Remove legacy snake_case `mount_mode` so C++ parser does not prioritize it over `mountMode`
            delete (prevScreen as JsonUiScreenAsset & { mount_mode?: string }).mount_mode;
            prevScreen.mountMode = step.mountMode;
          }
          const patch = {
            ...(step.style !== undefined ? { style: screenStyle } : {}),
            ...(step.layout !== undefined && screenLayout ? { layout: screenLayout } : {}),
            ...(Array.isArray(step.children) ? { children } : {}),
          };
          screenAsset = prevScreen.node
            ? { ...prevScreen, node: { ...prevScreen.node, ...patch } }
            : { ...prevScreen, ...patch };
        } else {
          screenAsset = {
            type: 'viewScreen',
            id: screenId,
            mountMode: step.mountMode ?? 'dynamic',
            style: screenStyle,
            layout: screenLayout,
            placement: {
              mode: 'absolute',
              x: 0,
              y: 0,
              width: 'match',
              height: 'match',
            },
            children,
          };
        }

        screenBundle.files[filePath] = screenAsset;
        workingBundle = draft ? draft.commit(screenBundle) : screenBundle;
        if (!draft || draft.needsRegistration) {
          registerAssetOrderedInRoot(workingBundle.files, filePath);
        }

        // Variant-only screens may be absent when a shared flow is loaded at another resolution.
        const resolution = workingMeta.canvasResolution;
        const existingOwnerFlow = listScreenFlowsInBundle(workingBundle, resolution).find(
          ({ flow }) => Array.isArray(flow.screens) && flow.screens.includes(screenId),
        );
        if (existingOwnerFlow) {
          if (step.setInitial || (!draft?.variantScoped && !existingOwnerFlow.flow.initial)) {
            workingBundle = updateScreenFlowInitial(
              workingBundle,
              existingOwnerFlow.flow.id,
              screenId,
              resolution,
            );
          }
        } else if (!draft?.variantScoped) {
          const ensuredFlow = ensureMainScreenFlow(workingBundle, screenId, resolution);
          workingBundle = ensuredFlow.bundle;
          const flow = listScreenFlowsInBundle(workingBundle, resolution).find(
            ({ flow }) => flow.id === ensuredFlow.flowId,
          )?.flow;
          if (flow && (step.setInitial || !flow.initial)) {
            workingBundle = updateScreenFlowInitial(workingBundle, flow.id, screenId, resolution);
          }
        } else if (step.setInitial) {
          throw new Error(
            `Cannot set variant screen '${screenId}' as initial without an existing screenFlow.`,
          );
        }

        if (step.activate !== false) {
          activeScreenId = screenId;
          selectedPaths = [`/${screenId}`];
        }
        // If this batch started with `reset_project` (default empty `home`) and now defines a real screen,
        // automatically remove the unused empty placeholder screen when it is not being kept active.
        if (
          resetPlaceholderScreenId &&
          resetPlaceholderScreenId !== screenId &&
          activeScreenId !== resetPlaceholderScreenId
        ) {
          const placeholderEntry = listScreensInBundle(workingBundle).find(
            (s) => s.screen.id === resetPlaceholderScreenId,
          );
          const placeholderRoot =
            placeholderEntry?.screen.node ??
            (placeholderEntry?.screen as unknown as JsonUiNode | undefined);
          const placeholderKids = Array.isArray(placeholderRoot?.children)
            ? placeholderRoot.children
            : [];
          if (placeholderEntry && placeholderKids.length === 0) {
            const cleaned = deleteScreenFromBundle(workingBundle, resetPlaceholderScreenId);
            if (!cleaned.error) {
              workingBundle = cleaned.bundle;
            }
          }
          resetPlaceholderScreenId = null;
        } else if (resetPlaceholderScreenId === screenId) {
          resetPlaceholderScreenId = null;
        }
        workingMeta = pruneStaleSidecarMetadata(workingBundle, workingMeta).meta;
        mergeCollectedBindingFormats(collectedFormats);
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `已构建页面 '${screenId}'（${children.length} 个顶层节点）`,
            `Built screen '${screenId}' (${children.length} top-level node(s))`,
          ),
        );
        break;
      }

      case 'delete_screen': {
        const res = deleteScreenFromBundle(
          workingBundle,
          step.screenId,
          workingMeta.canvasResolution,
        );
        if (res.error || !res.nextActiveScreenId) {
          throw new Error(
            res.error ||
              `Cannot delete screen '${step.screenId}' (not found or it is the last remaining screen)`,
          );
        }
        workingBundle = res.bundle;
        workingMeta = pruneStaleSidecarMetadata(workingBundle, workingMeta).meta;
        if (activeScreenId === step.screenId) {
          activeScreenId = res.nextActiveScreenId;
          selectedPaths = [`/${activeScreenId}`];
        }
        needsFullReload = true;
        appliedNotes.push(
          localize(`已删除页面 '${step.screenId}'`, `Deleted screen '${step.screenId}'`),
        );
        break;
      }

      case 'insert_nodes': {
        const draft = draftForPath(step.parentPath || `/${activeScreenId}`);
        if (!draft) {
          throw new Error(`Parent path '${step.parentPath || `/${activeScreenId}`}' not found`);
        }
        let screenBundle = draft.bundle;
        const parentPath =
          step.parentPath ||
          resolveDefaultContainerPath(screenBundle, activeScreenId, selectedPaths);
        const parentNode = findNodeInBundle(screenBundle, parentPath);
        if (!parentNode) {
          throw new Error(`Parent path '${parentPath}' not found`);
        }
        if (parentNode.type !== 'viewScreen' && parentNode.type !== 'container') {
          throw new Error(
            `Parent '${parentPath}' has type '${parentNode.type}' which cannot accept general children; target a 'container' or 'viewScreen'`,
          );
        }

        const parentLayout = resolveParentLayout(parentNode);
        const isStructured = parentLayout?.type === 'flex' || parentLayout?.type === 'grid';
        const existingIds = new Set<string>(
          (parentNode.children ?? []).map((c) => c.id).filter((x): x is string => Boolean(x)),
        );
        const usedActions = collectUsedActionsInBundle(screenBundle, undefined, draft);
        const collectedFormats: Record<string, { prefix?: string; suffix?: string } | null> = {};
        const ctx: NormalizeContext = {
          inStructuredParent: isStructured,
          parentFlexFlow: getFlexFlowAxis(parentLayout),
          siblingCount: (parentNode.children?.length ?? 0) + step.nodes.length,
          parentPath,
          styleLookup: { bundle: workingBundle, resolution: workingMeta.canvasResolution },
          resolveTemplate,
          collectedBindingFormats: collectedFormats,
          usedIdsInParent: existingIds,
          usedActionsGlobal: usedActions,
          notes: appliedNotes,
          autoAdjustments,
          needsPlaceholderImage: false,
        };

        const insertedPaths: string[] = [];
        let insertIdx = step.index;

        for (const rawNode of step.nodes) {
          const prepared = normalizeShorthandNode(rawNode, ctx);
          assertTemplateCoverage(
            workingBundle,
            { type: 'screen', id: draft.asset.id, asset: draft.authoredAsset },
            [prepared],
          );
          if (ctx.needsPlaceholderImage) {
            screenBundle = ensurePlaceholderImageInBundle(screenBundle);
            ctx.needsPlaceholderImage = false;
          }
          const desiredId = prepared.id;
          const res = insertNodeIntoBundle(
            screenBundle,
            parentPath,
            (autoId) => ({
              ...prepared,
              id:
                desiredId &&
                !(findNodeInBundle(screenBundle, parentPath)?.children ?? []).some(
                  (c) => c.id === desiredId,
                )
                  ? desiredId
                  : autoId,
            }),
            insertIdx,
          );
          screenBundle = res.bundle;
          // Resolve actual path from desiredId if preserved
          const actualParent = findNodeInBundle(screenBundle, parentPath);
          const actualChild = (actualParent?.children ?? []).find(
            (c) => c.id === desiredId || `${parentPath}/${c.id}` === res.newPath,
          );
          const actualPath = actualChild?.id ? `${parentPath}/${actualChild.id}` : res.newPath;
          if (actualPath) insertedPaths.push(actualPath);
          if (insertIdx !== undefined) insertIdx += 1;
        }

        workingBundle = draft.commit(screenBundle);
        mergeCollectedBindingFormats(collectedFormats);
        if (step.selectInserted !== false && insertedPaths.length > 0) {
          selectAndSyncScreen(insertedPaths);
        }
        appliedNotes.push(
          localize(
            `已在 '${parentPath}' 插入 ${insertedPaths.length} 个节点`,
            `Inserted ${insertedPaths.length} node(s) into '${parentPath}'`,
          ),
        );
        break;
      }

      case 'replace_node': {
        const targetPath = step.targetPath || selectedPaths[0];
        if (!targetPath || targetPath === `/${activeScreenId}`) {
          throw new Error(
            'replace_node requires a non-root targetPath (or an active non-root selection); use upsert_screen to replace an entire screen',
          );
        }
        const lastSlash = targetPath.lastIndexOf('/');
        const parentPath = targetPath.slice(0, lastSlash);
        const targetId = targetPath.slice(lastSlash + 1);
        const draft = draftForPath(parentPath);
        const parentNode = draft && findNodeInBundle(draft.bundle, parentPath);
        if (!draft || !parentNode || !Array.isArray(parentNode.children)) {
          throw new Error(`Parent of '${targetPath}' not found`);
        }
        const childIdx = parentNode.children.findIndex((c) => c.id === targetId);
        if (childIdx < 0) {
          throw new Error(`Target node '${targetPath}' not found in parent '${parentPath}'`);
        }

        // Remove old node first so its ID and actions can be cleanly reused by the replacement
        let screenBundle = deleteNodesFromBundle(draft.bundle, [targetPath]);

        const refreshedParent = findNodeInBundle(screenBundle, parentPath)!;
        const parentLayout = resolveParentLayout(refreshedParent);
        const isStructured = parentLayout?.type === 'flex' || parentLayout?.type === 'grid';
        const siblingIds = new Set<string>(
          (refreshedParent.children ?? []).map((c) => c.id).filter((x): x is string => Boolean(x)),
        );
        const collectedFormats: Record<string, { prefix?: string; suffix?: string } | null> = {};
        const ctx: NormalizeContext = {
          inStructuredParent: isStructured,
          parentFlexFlow: getFlexFlowAxis(parentLayout),
          siblingCount: (refreshedParent.children?.length ?? 0) + 1,
          parentPath,
          styleLookup: { bundle: workingBundle, resolution: workingMeta.canvasResolution },
          resolveTemplate,
          collectedBindingFormats: collectedFormats,
          usedIdsInParent: siblingIds,
          usedActionsGlobal: collectUsedActionsInBundle(screenBundle, undefined, draft),
          notes: appliedNotes,
          autoAdjustments,
          needsPlaceholderImage: false,
        };
        const explicitNewId = typeof step.node.id === 'string' ? step.node.id.trim() : '';
        const preserveOriginalId =
          step.preserveOriginalId === true || !explicitNewId || explicitNewId === targetId;
        const replacement = normalizeShorthandNode(
          { ...step.node, id: preserveOriginalId ? targetId : explicitNewId },
          ctx,
        );
        assertTemplateCoverage(
          workingBundle,
          { type: 'screen', id: draft.asset.id, asset: draft.authoredAsset },
          [replacement],
        );
        if (preserveOriginalId && targetId && replacement.id !== targetId) {
          const oldGeneratedPath = `${parentPath}/${replacement.id}`;
          const oldPrefix = `${oldGeneratedPath}/`;
          const keptPath = `${parentPath}/${targetId}`;
          replacement.id = targetId;
          for (const fmtPath of Object.keys(collectedFormats)) {
            if (fmtPath === oldGeneratedPath) {
              collectedFormats[keptPath] = collectedFormats[fmtPath];
              delete collectedFormats[fmtPath];
            } else if (fmtPath.startsWith(oldPrefix)) {
              const suffix = fmtPath.slice(oldGeneratedPath.length);
              collectedFormats[`${keptPath}${suffix}`] = collectedFormats[fmtPath];
              delete collectedFormats[fmtPath];
            }
          }
        }
        if (ctx.needsPlaceholderImage) {
          screenBundle = ensurePlaceholderImageInBundle(screenBundle);
        }

        screenBundle = updateNodeInBundle(screenBundle, parentPath, (p) => {
          const kids = Array.isArray(p.children) ? [...p.children] : [];
          kids.splice(Math.min(childIdx, kids.length), 0, replacement);
          return { ...p, children: kids };
        });
        const newPath = `${parentPath}/${replacement.id}`;
        const isTextInput = (node: JsonUiNode) =>
          node.type === 'textInput' ||
          (node.type === 'templateRef' &&
            node.templateId &&
            resolveTemplate(node.templateId)?.node.type === 'textInput');
        screenBundle = remapScreenNodeReferences(screenBundle, targetPath, newPath, {
          clearKeyboardTarget:
            Boolean(isTextInput(parentNode.children[childIdx])) && !isTextInput(replacement),
        });
        workingBundle = draft.commit(screenBundle);

        workingMeta = pruneStaleSidecarMetadata(workingBundle, workingMeta).meta;
        mergeCollectedBindingFormats(collectedFormats);
        // Full reload ensures replacing a node at the same path clears stale LVGL runtime
        // state (such as hidden flags or cached binding text) from the old node.
        needsFullReload = true;
        if (step.selectReplaced !== false) {
          selectAndSyncScreen([newPath]);
        }
        appliedNotes.push(
          localize(
            `已重构节点 '${targetPath}' -> '${newPath}'`,
            `Replaced node '${targetPath}' -> '${newPath}'`,
          ),
        );
        break;
      }

      case 'patch_nodes': {
        const editedFields = new Set(Object.keys(step));
        const targets =
          step.useSelection === true
            ? selectedPaths
            : Array.isArray(step.targets) && step.targets.length > 0
              ? step.targets
              : step.useSelection !== false
                ? selectedPaths
                : [];
        if (targets.length === 0) {
          throw new Error(
            'patch_nodes requires non-empty targets or an active selection on the canvas',
          );
        }

        const normStyle = normalizeStyleObject(step.style as Record<string, unknown> | undefined);
        const normEvents = normalizeEventsList(step.events);
        const eventEdits = new Map<
          string,
          { previous: JsonUiEventBinding[]; current: JsonUiEventBinding[] }
        >();
        const recordEventEdit = (
          path: string,
          previous: JsonUiEventBinding[],
          current: JsonUiEventBinding[],
        ) => {
          eventEdits.set(path, { previous: eventEdits.get(path)?.previous ?? previous, current });
        };

        for (const targetPath of targets) {
          const screenId = targetPath.split('/').filter(Boolean)[0];
          const resolution = workingMeta.canvasResolution;
          const screen = resolveStudioAsset(workingBundle, 'viewScreen', screenId, resolution);
          if (!screen) throw new Error(`Node '${targetPath}' not found in the active document`);
          let screenBundle: JsonUiPackageBundle = { files: { screen: screen.asset } };
          const node = findNodeInBundle(screenBundle, targetPath);
          if (!node) {
            throw new Error(`Node '${targetPath}' not found`);
          }
          const saveScreenPatch = () => {
            const updated = screenBundle.files.screen;
            if (updated !== screen.asset) {
              workingBundle = replaceResolvedStudioAsset(workingBundle, screen, updated);
            }
          };
          const template =
            node.type === 'templateRef' && node.templateId
              ? resolveTemplate(node.templateId)
              : undefined;

          if (step.bindingFormat !== undefined) {
            const normalizedFmt = normalizeBindingFormatInput(
              step.bindingFormat,
              `patch_nodes.bindingFormat on '${targetPath}'`,
            );
            let resolvedFormatPath = targetPath;
            if (node.type === 'templateRef' && step.overrideTarget && step.overrideTarget !== '.') {
              const resolvedSub = findTemplateSubNode(template?.node, step.overrideTarget);
              if (!resolvedSub) {
                throw new Error(
                  `Template sub-node '${step.overrideTarget}' not found in template '${node.templateId}'`,
                );
              }
              if ('ambiguous' in resolvedSub) {
                throw new Error(
                  `Template sub-node '${step.overrideTarget}' is ambiguous in template '${node.templateId}'; specify its full relative path.`,
                );
              }
              resolvedFormatPath =
                resolvedSub.relPath === '.' ? targetPath : `${targetPath}/${resolvedSub.relPath}`;
            }
            const nextFormats = { ...workingMeta.bindingFormats };
            if (normalizedFmt === null) {
              delete nextFormats[resolvedFormatPath];
              if (resolvedFormatPath !== targetPath) {
                const prefix = `${targetPath}/`;
                for (const path of Object.keys(nextFormats)) {
                  if (!path.startsWith(prefix)) continue;
                  const sub = findTemplateSubNode(template?.node, path.slice(prefix.length));
                  if (sub && 'relPath' in sub && `${prefix}${sub.relPath}` === resolvedFormatPath) {
                    delete nextFormats[path];
                  }
                }
              }
            } else {
              nextFormats[resolvedFormatPath] = normalizedFmt;
            }
            workingMeta = { ...workingMeta, bindingFormats: nextFormats };
            // Changing or clearing bindingFormat requires a clean WASM load so old formatted
            // text cached in the live LVGL runtime does not linger across updateBundle().
            needsFullReload = true;
          }

          // Updating commonProps (e.g. hidden) or bindings requires a full WASM reload so
          // stale runtime visibility/bound values preserved by updateBundle() are cleared cleanly.
          if (
            step.commonProps !== undefined ||
            step.bindings !== undefined ||
            step.interactionRefs !== undefined ||
            (step.overrides &&
              Object.values(step.overrides).some(
                (ov) =>
                  ov &&
                  typeof ov === 'object' &&
                  ((ov as Record<string, unknown>).commonProps !== undefined ||
                    (ov as Record<string, unknown>).bindings !== undefined ||
                    (ov as Record<string, unknown>).interactionRefs !== undefined ||
                    (ov as Record<string, unknown>).interaction_refs !== undefined),
              ))
          ) {
            needsFullReload = true;
          }

          if (node.type === 'templateRef') {
            const screenAsset = getStudioAssetAtLocation(workingBundle, screen.location);
            const templateId = node.templateId;
            const scopedMasters = templateId
              ? listAssetLoadScopes(workingBundle, screenAsset).flatMap((scope) =>
                  listScopedTemplateDefinitions(scope, templateId).map((definition) => ({
                    scope,
                    definition,
                  })),
                )
              : [];
            const writeOverride = (key: string, patch: Record<string, unknown>) => {
              if (Object.keys(patch).length === 0) return;
              const activeSub = findTemplateSubNode(template?.node, key);
              const activeType = activeSub && 'node' in activeSub ? activeSub.node.type : undefined;
              if (activeSub && 'node' in activeSub) {
                assertObjectPatchPreservesReferences(activeSub.node, patch);
              }
              for (const { scope, definition } of scopedMasters) {
                const master = getStudioAssetAtLocation(
                  workingBundle,
                  definition.location,
                ) as JsonUiTemplateAsset;
                const sub = findTemplateSubNode(master.node, key, scope.constants);
                if (sub && 'node' in sub) assertObjectPatchPreservesReferences(sub.node, patch);
                if (definition.asset.node !== template?.node) {
                  const target = `templateRef '${targetPath}' (sub-node '${key}') in ${scope.label}`;
                  if (!sub || !('node' in sub) || sub.relPath !== key) {
                    throw new Error(`Cannot patch ${target}: the template has no matching node.`);
                  }
                  const type = resolveStudioString(sub.node.type, scope.constants) ?? sub.node.type;
                  const incompatible =
                    type !== activeType && getIncompatibleOverrideField(patch, type);
                  if (incompatible) {
                    throw new Error(
                      `Cannot patch ${target}: ${type} does not support '${incompatible}'.`,
                    );
                  }
                }
                if (
                  patch.styleRefs !== undefined &&
                  sub &&
                  'node' in sub &&
                  'style_refs' in sub.node
                ) {
                  // The SDK merges master and override keys verbatim. Keep the inherited value
                  // under the canonical key so this instance can replace it.
                  const nextMaster = structuredClone(master);
                  const cloned = findTemplateSubNode(nextMaster.node, sub.relPath, scope.constants);
                  if (cloned && 'node' in cloned) {
                    cloned.node.styleRefs = cloned.node.style_refs as JsonUiNode['styleRefs'];
                    delete cloned.node.style_refs;
                    workingBundle = replaceResolvedStudioAsset(
                      workingBundle,
                      definition,
                      nextMaster,
                    );
                  }
                }
              }
              screenBundle = updateTemplateOverrideInBundle(screenBundle, targetPath, key, patch);
            };
            const recordOverrideEvents = (
              key: string,
              previous: JsonUiEventBinding[],
              current: JsonUiEventBinding[],
            ) =>
              recordEventEdit(
                !key || key === '.' ? targetPath : `${targetPath}/${key}`,
                previous,
                current,
              );
            let appliedTemplatePatch = step.bindingFormat !== undefined;
            if (step.overrides) {
              for (const [subKey, rawSubPatch] of Object.entries(step.overrides)) {
                const subPatch = structuredClone(rawSubPatch);
                const resolvedSub = findTemplateSubNode(template?.node, subKey);
                const subTarget = resolvedSub && 'node' in resolvedSub ? resolvedSub : undefined;
                const overrideKey = subTarget?.relPath ?? subKey;
                const baseSubNode = subTarget?.node;
                const subType = baseSubNode?.type;
                const curInst = findNodeInBundle(screenBundle, targetPath);
                const prevSubOv = curInst?.overrides?.[overrideKey] as
                  | { bindings?: Record<string, string>; events?: JsonUiEventBinding[] }
                  | undefined;
                if (typeof subPatch.text === 'string') {
                  if (subType === 'textInput') {
                    subPatch.textInputProps = mergeObjectPatch(
                      subPatch.textInputProps as Record<string, unknown> | undefined,
                      { text: subPatch.text },
                      'textInputProps',
                    );
                  } else if (!subPatch.labelProps) {
                    subPatch.labelProps = { text: subPatch.text };
                  }
                  delete subPatch.text;
                }
                if (subPatch.style && typeof subPatch.style === 'object') {
                  subPatch.style = normalizeStyleObject(subPatch.style as Record<string, unknown>);
                }
                if (subTarget?.node.type === 'button' && isJsonObject(subPatch.labelProps)) {
                  const { labelKey, patch } = getTemplateButtonLabelPatch(
                    screenBundle,
                    targetPath,
                    subTarget,
                    subPatch.labelProps,
                    isJsonObject(subPatch.style) ? subPatch.style.font : undefined,
                  );
                  writeOverride(labelKey, patch);
                  delete subPatch.labelProps;
                }
                if (subPatch.layout !== undefined) {
                  const normSubLayout = normalizePartialLayoutPatch(
                    subPatch.layout as Record<string, unknown> | string,
                  );
                  if (normSubLayout) subPatch.layout = normSubLayout;
                }
                if (subPatch.bindings && typeof subPatch.bindings === 'object') {
                  const prevOvBindings = prevSubOv?.bindings;
                  const mergedBindings = mergeObjectPatch(prevOvBindings, {}, 'bindings');
                  for (const [bk, bv] of Object.entries(
                    subPatch.bindings as Record<string, string | null>,
                  )) {
                    if (bv === null || bv === '') {
                      if (baseSubNode?.bindings?.[bk]) {
                        throw new Error(
                          `Cannot remove inherited template binding '${bk}' on templateRef '${targetPath}' (sub-node '${subKey}') because Brookesia templateRef.overrides merges with the template master. Edit the template via patch_template_master or replace the instance via replace_node.`,
                        );
                      }
                      delete mergedBindings[bk];
                    } else {
                      mergedBindings[bk] = bv;
                    }
                  }
                  subPatch.bindings = mergedBindings;
                }
                const prevSubEvents = Array.isArray(prevSubOv?.events)
                  ? prevSubOv.events
                  : Array.isArray(baseSubNode?.events)
                    ? baseSubNode.events
                    : [];
                let nextSubEvents: JsonUiEventBinding[] | undefined;
                if (Array.isArray(subPatch.events)) {
                  nextSubEvents = normalizeEventsList(subPatch.events);
                  subPatch.events = nextSubEvents;
                }
                writeOverride(overrideKey, subPatch);
                if (nextSubEvents !== undefined) {
                  recordOverrideEvents(overrideKey, prevSubEvents, nextSubEvents);
                }
                appliedTemplatePatch = true;
              }
            }
            const requestedSubKey = step.overrideTarget || '.';
            const resolvedSingle = findTemplateSubNode(template?.node, requestedSubKey);
            const singleTarget =
              resolvedSingle && 'node' in resolvedSingle ? resolvedSingle : undefined;
            const singleSubKey = singleTarget?.relPath ?? requestedSubKey;
            const baseSingleSubNode = singleTarget?.node;
            const singleSubType = baseSingleSubNode?.type;
            const rootPatch: Record<string, unknown> = {};
            if (normStyle) rootPatch.style = normStyle;
            if (step.layout !== undefined) {
              const normRootLayout = normalizePartialLayoutPatch(
                step.layout as Record<string, unknown> | string,
              );
              if (normRootLayout) rootPatch.layout = normRootLayout;
            }
            if (step.placement) rootPatch.placement = step.placement;
            const tplTextInputHandled = singleSubType === 'textInput' && step.text !== undefined;
            if (tplTextInputHandled) {
              rootPatch.textInputProps = mergeObjectPatch(
                step.textInputProps,
                { text: step.text },
                'textInputProps',
              );
              if (
                hasCjkGlyphs(step.text) &&
                shouldUpgradeToZhFont(
                  (rootPatch.style as Record<string, unknown> | undefined)?.font,
                  normStyle?.font,
                )
              ) {
                rootPatch.style = {
                  ...(rootPatch.style as Record<string, unknown> | undefined),
                  font: '${font.zh_CN}',
                };
              }
            }
            if (!tplTextInputHandled && (step.labelProps || step.text !== undefined)) {
              assertObjectPatchable(step.labelProps, 'labelProps');
              const labelProps = {
                ...step.labelProps,
                ...(step.text !== undefined ? { text: step.text } : {}),
              };
              if (singleTarget?.node.type === 'button') {
                const { labelKey, patch } = getTemplateButtonLabelPatch(
                  screenBundle,
                  targetPath,
                  singleTarget,
                  labelProps,
                  normStyle?.font,
                );
                writeOverride(labelKey, patch);
                appliedTemplatePatch = true;
              } else {
                rootPatch.labelProps = labelProps;
                if (
                  hasCjkGlyphs(labelProps.text) &&
                  shouldUpgradeToZhFont(
                    (rootPatch.style as Record<string, unknown> | undefined)?.font,
                    normStyle?.font,
                  )
                ) {
                  rootPatch.style = {
                    ...(rootPatch.style as Record<string, unknown> | undefined),
                    font: '${font.zh_CN}',
                  };
                }
              }
            }
            if (step.rangeProps) rootPatch.rangeProps = step.rangeProps;
            if (step.buttonProps) rootPatch.buttonProps = step.buttonProps;
            if (step.toggleProps) rootPatch.toggleProps = step.toggleProps;
            if (step.dropdownProps) rootPatch.dropdownProps = step.dropdownProps;
            if (step.textInputProps && !tplTextInputHandled) {
              rootPatch.textInputProps = step.textInputProps;
            }
            if (step.imageProps) rootPatch.imageProps = step.imageProps;
            if (step.commonProps) rootPatch.commonProps = step.commonProps;
            if (step.keyboardProps) rootPatch.keyboardProps = step.keyboardProps;
            if (step.styleRefs) rootPatch.styleRefs = [...step.styleRefs];
            if (step.interactionRefs) rootPatch.interactionRefs = [...step.interactionRefs];
            if (step.animations) rootPatch.animations = structuredClone(step.animations);
            const curInstForSingle = findNodeInBundle(screenBundle, targetPath);
            const prevSingleOv = curInstForSingle?.overrides?.[singleSubKey] as
              | { bindings?: Record<string, string>; events?: JsonUiEventBinding[] }
              | undefined;
            if (step.bindings) {
              const prevOvBindings = prevSingleOv?.bindings;
              const mergedBindings = mergeObjectPatch(prevOvBindings, {}, 'bindings');
              for (const [bk, bv] of Object.entries(step.bindings)) {
                if (bv === null || bv === '') {
                  if (baseSingleSubNode?.bindings?.[bk]) {
                    throw new Error(
                      `Cannot remove inherited template binding '${bk}' on templateRef '${targetPath}' (sub-node '${singleSubKey}') because Brookesia templateRef.overrides merges with the template master. Edit the template via patch_template_master or replace the instance via replace_node.`,
                    );
                  }
                  delete mergedBindings[bk];
                } else {
                  mergedBindings[bk] = bv;
                }
              }
              rootPatch.bindings = mergedBindings;
            }
            const prevSingleEvents = Array.isArray(prevSingleOv?.events)
              ? prevSingleOv.events
              : Array.isArray(baseSingleSubNode?.events)
                ? baseSingleSubNode.events
                : [];
            if (normEvents !== undefined) rootPatch.events = normEvents;
            if (Object.keys(rootPatch).length > 0) {
              writeOverride(singleSubKey, rootPatch);
              if (normEvents !== undefined) {
                recordOverrideEvents(singleSubKey, prevSingleEvents, normEvents);
              }
              appliedTemplatePatch = true;
            }
            if (!appliedTemplatePatch) {
              throw new Error(
                `patch_nodes on templateRef '${targetPath}' had no supported override fields to apply`,
              );
            }
            saveScreenPatch();
            continue;
          }

          // Convenience: `text` on a `button` patches its child label (or creates one if icon-only)!
          let buttonTextHandled = false;
          if (step.text !== undefined && node.type === 'button') {
            const editable = findEditableTextTargetPath(screenBundle, targetPath);
            if (editable && editable.path !== targetPath) {
              screenBundle = updateNodeInBundle(screenBundle, editable.path, (child) => {
                const lbl = canonicalizeNodePatchAliases(child, new Set(['labelProps']));
                return {
                  ...lbl,
                  labelProps: mergeObjectPatch(lbl.labelProps, { text: step.text! }, 'labelProps'),
                  ...(typeof lbl.style !== 'string' &&
                  hasCjkGlyphs(step.text) &&
                  shouldUpgradeToZhFont(lbl.style?.font, normStyle?.font)
                    ? { style: patchStyleObject(lbl.style, { font: '${font.zh_CN}' }) }
                    : {}),
                };
              });
              buttonTextHandled = true;
            } else {
              // Button has no child label yet (e.g. icon-only button): synthesize a child `label`
              // rather than writing invalid `labelProps` directly onto the `button` node.
              screenBundle = updateNodeInBundle(screenBundle, targetPath, (btn) => {
                const existingChildren = Array.isArray(btn.children) ? [...btn.children] : [];
                const usedIds = new Set(existingChildren.map((c) => c.id).filter(Boolean));
                let lblId = `${btn.id || 'button'}_lbl`;
                let suffix = 2;
                while (usedIds.has(lblId)) {
                  lblId = `${btn.id || 'button'}_lbl_${suffix++}`;
                }
                const styleRefs = btn.style_refs ?? btn.styleRefs;
                const hasBtnStyleRefs = Array.isArray(styleRefs) && styleRefs.length > 0;
                const textColor =
                  normStyle?.textColor ??
                  btn.style?.textColor ??
                  (hasBtnStyleRefs ? undefined : '#F8FAFC');
                const fontSize = normStyle?.fontSize ?? btn.style?.fontSize ?? 14;
                const inheritedFont = normStyle?.font ?? btn.style?.font;
                const font =
                  hasCjkGlyphs(step.text) && shouldUpgradeToZhFont(inheritedFont, undefined)
                    ? '${font.zh_CN}'
                    : (inheritedFont ?? '${font.default}');
                existingChildren.push({
                  type: 'label',
                  id: lblId,
                  labelProps: { text: step.text! },
                  style: {
                    font,
                    fontSize,
                    ...(textColor !== undefined ? { textColor } : {}),
                  },
                  placement: { mode: 'flow', width: 'wrap', height: 'wrap' },
                });
                return { ...btn, children: existingChildren };
              });
              buttonTextHandled = true;
              needsFullReload = true;
            }
          }

          const prevEventsForSync = Array.isArray(node.events) ? node.events : [];
          screenBundle = updateNodeInBundle(screenBundle, targetPath, (authored) => {
            const textProp = authored.type === 'textInput' ? 'textInputProps' : 'labelProps';
            const cur = canonicalizeNodePatchAliases(
              authored,
              step.text !== undefined && !buttonTextHandled
                ? new Set([...editedFields, textProp])
                : editedFields,
            );
            assertObjectPatchPreservesReferences(cur, step);
            const next: JsonUiNode = { ...cur };
            if (normStyle) {
              next.style = patchStyleObject(cur.style, normStyle);
            }
            if (step.layout) {
              next.layout = mergeObjectPatch(cur.layout, step.layout, 'layout');
            }
            if (step.placement) {
              next.placement = mergeObjectPatch(cur.placement, step.placement, 'placement');
            }
            const textInputTextHandled = cur.type === 'textInput' && step.text !== undefined;
            if (textInputTextHandled) {
              const props = mergeObjectPatch(
                cur.textInputProps,
                step.textInputProps ?? {},
                'textInputProps',
              );
              next.textInputProps = { ...props, text: step.text };
              if (
                typeof next.style !== 'string' &&
                hasCjkGlyphs(step.text) &&
                shouldUpgradeToZhFont(next.style?.font, normStyle?.font)
              ) {
                next.style = patchStyleObject(next.style, { font: '${font.zh_CN}' });
              }
            }
            if (
              !buttonTextHandled &&
              !textInputTextHandled &&
              (step.labelProps || step.text !== undefined)
            ) {
              const nextText = step.text ?? step.labelProps?.text ?? cur.labelProps?.text ?? '';
              const props = mergeObjectPatch(cur.labelProps, step.labelProps ?? {}, 'labelProps');
              next.labelProps = { ...props, text: nextText };
              if (
                typeof next.style !== 'string' &&
                hasCjkGlyphs(nextText) &&
                shouldUpgradeToZhFont(next.style?.font, normStyle?.font)
              ) {
                next.style = patchStyleObject(next.style, { font: '${font.zh_CN}' });
              }
            }
            if (step.rangeProps) {
              next.rangeProps = mergeObjectPatch(cur.rangeProps, step.rangeProps, 'rangeProps');
            }
            if (step.buttonProps) {
              next.buttonProps = mergeObjectPatch(cur.buttonProps, step.buttonProps, 'buttonProps');
            }
            if (step.toggleProps) {
              next.toggleProps = mergeObjectPatch(cur.toggleProps, step.toggleProps, 'toggleProps');
            }
            if (step.dropdownProps) {
              next.dropdownProps = mergeObjectPatch(
                cur.dropdownProps,
                step.dropdownProps,
                'dropdownProps',
              );
            }
            if (step.textInputProps && !textInputTextHandled) {
              next.textInputProps = mergeObjectPatch(
                cur.textInputProps,
                step.textInputProps,
                'textInputProps',
              );
              const tiText = step.textInputProps.text ?? step.textInputProps.placeholder;
              if (
                typeof next.style !== 'string' &&
                tiText &&
                hasCjkGlyphs(tiText) &&
                shouldUpgradeToZhFont(next.style?.font, normStyle?.font)
              ) {
                next.style = patchStyleObject(next.style, { font: '${font.zh_CN}' });
              }
            }
            if (step.imageProps) {
              next.imageProps = mergeObjectPatch(
                cur.imageProps ?? { src: '' },
                step.imageProps,
                'imageProps',
              );
            }
            if (step.commonProps) {
              next.commonProps = mergeObjectPatch(cur.commonProps, step.commonProps, 'commonProps');
            }
            if (step.keyboardProps) {
              next.keyboardProps = mergeObjectPatch(
                cur.keyboardProps,
                step.keyboardProps,
                'keyboardProps',
              );
            }
            if (step.styleRefs) {
              next.styleRefs = [...step.styleRefs];
            }
            if (step.interactionRefs) next.interactionRefs = [...step.interactionRefs];
            if (step.bindings) {
              const merged = mergeObjectPatch(cur.bindings, {}, 'bindings');
              assertObjectPatchable(step.bindings, 'bindings');
              for (const [bk, bv] of Object.entries(step.bindings)) {
                if (bv === null || bv === '') delete merged[bk];
                else merged[bk] = bv;
              }
              if (Object.keys(merged).length > 0) next.bindings = merged;
              else delete next.bindings;
            }
            if (normEvents !== undefined) {
              if (normEvents.length > 0) next.events = normEvents;
              else delete next.events;
            }
            if (step.animations) {
              next.animations = structuredClone(step.animations);
            }
            return next;
          });
          if (normEvents !== undefined) {
            recordEventEdit(targetPath, prevEventsForSync, normEvents);
          }
          saveScreenPatch();
        }
        const actionRenames = [...eventEdits].flatMap(([path, { previous, current }]) =>
          getRenamedEventActions(path, previous, current),
        );
        workingBundle = syncActionRenamesInFlows(
          workingBundle,
          actionRenames,
          workingMeta.canvasResolution,
        ).bundle;
        appliedNotes.push(
          localize(
            `已更新 ${targets.length} 个节点的属性`,
            `Updated properties on ${targets.length} node(s)`,
          ),
        );
        break;
      }

      case 'convert_layout': {
        const targetPath = step.path || selectedPaths[0] || `/${activeScreenId}`;
        const nextLayoutType: 'none' | 'flex' = step.mode === 'free' ? 'none' : 'flex';
        const draft = draftForPath(targetPath);
        const targetContainer = draft && findNodeInBundle(draft.bundle, targetPath);
        if (!draft || !targetContainer) {
          throw new Error(`convert_layout target '${targetPath}' not found`);
        }
        if (targetContainer.type === 'templateRef') {
          throw new Error(
            `Cannot run convert_layout directly on templateRef '${targetPath}'; use patch_template_master to change the template's layout or patch_nodes with a layout override on the instance.`,
          );
        }
        const targetChildren = targetContainer.children ?? [];
        const flowChildren = targetChildren.filter(
          (ch) => !ch.placement?.mode || ch.placement.mode === 'flow',
        );
        const absChildren = targetChildren.filter((ch) => ch.placement?.mode === 'absolute');
        const reliesOnMeasuredFrames =
          (nextLayoutType === 'none' && flowChildren.length > 0) ||
          (nextLayoutType === 'flex' && absChildren.length > 1);
        if (layoutFramesDirty && reliesOnMeasuredFrames) {
          throw new Error(
            `Cannot run convert_layout on '${targetPath}' in the same batch after prior layout/tree mutations because the pre-batch LVGL frame measurements are now stale. Split convert_layout into a follow-up studio_apply_ops batch so LVGL WASM measures the updated layout first.`,
          );
        }
        if (nextLayoutType === 'none') {
          if (flowChildren.length > 0) {
            const missingFrames = flowChildren.filter(
              (ch) => !initialFrameMap.has(`${targetPath}/${ch.id}`),
            );
            if (missingFrames.length > 0) {
              throw new Error(
                `Cannot convert '${targetPath}' to free layout without measured LVGL frames for its flow children (${missingFrames.map((c) => c.id).join(', ')}). Mount the screen first (or run convert_layout in a follow-up batch after layout measurement) so child coordinates are preserved.`,
              );
            }
          }
        }
        const nextFlow: JsonUiLayout['flexFlow'] | undefined =
          step.mode === 'flexRow' ? 'row' : step.mode === 'flexColumn' ? 'column' : undefined;
        let screenBundle = convertContainerLayoutMode(
          draft.bundle,
          targetPath,
          nextLayoutType,
          initialFrameMap,
          workingMeta.canvasResolution.density,
          nextFlow,
        );
        if (
          nextFlow !== undefined ||
          step.gap !== undefined ||
          step.mainAlign !== undefined ||
          step.crossAlign !== undefined ||
          step.padding !== undefined
        ) {
          screenBundle = updateNodeInBundle(screenBundle, targetPath, (cur) => ({
            ...cur,
            layout: mergeObjectPatch(
              cur.layout,
              {
                ...(nextFlow ? { type: 'flex', flexFlow: nextFlow } : {}),
                ...(step.gap !== undefined ? { gap: step.gap } : {}),
                ...(step.mainAlign ? { mainAlign: step.mainAlign } : {}),
                ...(step.crossAlign ? { crossAlign: step.crossAlign } : {}),
              },
              'layout',
            ),
            ...(step.padding !== undefined
              ? { style: patchStyleObject(cur.style, { padding: step.padding }) }
              : {}),
          }));
        }
        workingBundle = draft.commit(screenBundle);
        appliedNotes.push(
          localize(
            `已转换容器 '${targetPath}' 布局为 ${step.mode}`,
            `Converted container '${targetPath}' layout to ${step.mode}`,
          ),
        );
        break;
      }

      case 'move_node': {
        const draft = draftForPath(step.path);
        if (!draft) throw new Error(`Failed to move node '${step.path}': source screen not found.`);
        const pos = step.position ?? 'inside';
        const srcLastSlash = step.path.lastIndexOf('/');
        const sourceParentPath = srcLastSlash > 0 ? step.path.slice(0, srcLastSlash) : '';
        const dstLastSlash = step.targetPath.lastIndexOf('/');
        const destParentPath =
          pos === 'inside'
            ? step.targetPath
            : dstLastSlash > 0
              ? step.targetPath.slice(0, dstLastSlash)
              : '';
        const destParentNode = destParentPath
          ? findNodeInBundle(draft.bundle, destParentPath)
          : null;
        const resolvedDestLayout = destParentNode ? resolveParentLayout(destParentNode) : undefined;
        const destIsFreeLayout =
          Boolean(destParentNode) &&
          resolvedDestLayout?.type !== 'flex' &&
          resolvedDestLayout?.type !== 'grid';
        if (layoutFramesDirty && destIsFreeLayout && sourceParentPath !== destParentPath) {
          throw new Error(
            `Cannot run move_node from '${step.path}' into free-layout container '${destParentPath}' in the same batch after prior layout/coordinate mutations because pre-batch LVGL frame measurements are now stale. Split move_node into a follow-up studio_apply_ops batch so LVGL WASM measures the updated coordinates first.`,
          );
        }
        const moved = moveNodeInTree(
          draft.bundle,
          step.path,
          step.targetPath,
          pos,
          initialFrameMap,
          workingMeta.canvasResolution.density,
          getStudioConstants(workingBundle, workingMeta.canvasResolution),
        );
        if (!moved.newPath) {
          throw new Error(
            `Failed to move node '${step.path}' to '${step.targetPath}' (position '${step.position ?? 'inside'}'): source or target path is invalid or incompatible.`,
          );
        }
        workingBundle = draft.commit(moved.bundle);
        workingMeta = remapSidecarPathMetadata(
          workingBundle,
          workingMeta,
          step.path,
          moved.newPath,
        );
        selectAndSyncScreen([moved.newPath]);
        appliedNotes.push(
          localize(
            `已移动节点 '${step.path}' -> '${moved.newPath}'`,
            `Moved node '${step.path}' -> '${moved.newPath}'`,
          ),
        );
        break;
      }

      case 'delete_nodes': {
        const screenRoot = `/${activeScreenId}`;
        const beforeRemoval = workingBundle;
        const rawTargets =
          step.useSelection === true
            ? selectedPaths
            : Array.isArray(step.paths) && step.paths.length > 0
              ? step.paths
              : step.useSelection !== false
                ? selectedPaths
                : [];
        const deletable = rawTargets.filter((p) => p.split('/').filter(Boolean).length > 1);
        if (deletable.length === 0) {
          throw new Error('delete_nodes requires at least one non-root node path');
        }
        const byScreen = new Map<string, string[]>();
        for (const path of deletable) {
          const screenId = path.split('/').filter(Boolean)[0];
          const paths = byScreen.get(screenId);
          if (paths) paths.push(path);
          else byScreen.set(screenId, [path]);
        }
        for (const [screenId, paths] of byScreen) {
          const draft = createScreenDraft(screenId);
          const missingPaths = draft
            ? paths.filter((path) => !findNodeInBundle(draft.bundle, path))
            : paths;
          if (!draft || missingPaths.length > 0) {
            throw new Error(`delete_nodes target path(s) not found: ${missingPaths.join(', ')}`);
          }
          workingBundle = draft.commit(deleteNodesFromBundle(draft.bundle, paths));
        }
        workingBundle = cleanupOrphanedFlowTransitions(
          workingBundle,
          undefined,
          beforeRemoval,
        ).bundle;
        workingMeta = pruneStaleSidecarMetadata(workingBundle, workingMeta).meta;
        selectedPaths = [screenRoot];
        appliedNotes.push(
          localize(`已删除 ${deletable.length} 个节点`, `Deleted ${deletable.length} node(s)`),
        );
        break;
      }

      case 'batch_replace_color': {
        const fromLower = step.fromColor.trim().toLowerCase();
        const toValue = step.toColor.trim();
        let updatedCount = 0;
        const replaceInStyleObj = (s: unknown) => {
          if (!isJsonObject(s)) return;
          for (const [k, v] of Object.entries(s)) {
            if (typeof v === 'string' && v.trim().toLowerCase() === fromLower) {
              s[k] = toValue;
              updatedCount++;
            }
          }
        };
        const replaceStateStyles = (stateStyles: unknown) => {
          if (isJsonObject(stateStyles)) {
            for (const state of Object.values(stateStyles)) replaceInStyleObj(state);
          }
        };
        const replaceNodeStyles = (styled: Record<string, unknown>) => {
          replaceInStyleObj(styled.style);
          replaceStateStyles(styled.state_styles ?? styled.stateStyles);
          const partStyles = styled.part_styles ?? styled.partStyles;
          if (isJsonObject(partStyles)) {
            for (const part of Object.values(partStyles)) {
              if (!isJsonObject(part)) continue;
              replaceInStyleObj(part.style === undefined ? part : part.style);
              replaceStateStyles(part.state_styles ?? part.stateStyles);
            }
          }
        };
        const walkReplace = (node: JsonUiNode) => {
          replaceNodeStyles(node);
          if (node.overrides) {
            for (const ov of Object.values(node.overrides)) {
              if (isJsonObject(ov)) replaceNodeStyles(ov);
            }
          }
          if (Array.isArray(node.children)) node.children.forEach(walkReplace);
          for (const slot of Object.values(node.slots ?? {})) {
            if (Array.isArray(slot)) slot.forEach(walkReplace);
          }
        };

        if (step.scopeScreenId) {
          const draft = createScreenDraft(step.scopeScreenId);
          if (!draft)
            throw new Error(`Screen '${step.scopeScreenId}' not found at this canvas resolution.`);
          const screen = structuredClone(draft.asset);
          walkReplace(screen.node ?? screen);
          draft.bundle.files[draft.filePath] = screen;
          workingBundle = draft.commit(draft.bundle);
        } else {
          const walkConstants = (data: Record<string, unknown>) => {
            replaceInStyleObj(data);
            for (const value of Object.values(data)) {
              if (isJsonObject(value)) walkConstants(value);
            }
          };
          const replaceAssetColors = (raw: unknown): unknown => {
            if (!isJsonObject(raw)) return raw;
            if (raw.type === 'viewScreen' || raw.type === 'viewTemplate') {
              const asset = structuredClone(raw) as unknown as
                | JsonUiScreenAsset
                | JsonUiTemplateAsset;
              if (asset.type === 'viewScreen') walkReplace(asset.node ?? asset);
              else if (asset.node) walkReplace(asset.node);
              return asset;
            }
            if (raw.type === 'styleSet' && isJsonObject(raw.styles)) {
              const styles = structuredClone(raw.styles);
              for (const entry of Object.values(styles)) {
                if (!isJsonObject(entry)) continue;
                replaceInStyleObj(entry);
                replaceNodeStyles(entry);
              }
              return { ...raw, styles };
            }
            if (raw.type === 'constant' && isJsonObject(raw.data)) {
              const data = structuredClone(raw.data);
              walkConstants(data);
              return { ...raw, data };
            }
            return raw;
          };
          for (const [path, asset] of Object.entries(workingBundle.files)) {
            if (path !== 'root.json') workingBundle.files[path] = replaceAssetColors(asset);
          }
          const root = workingBundle.files['root.json'];
          if (isJsonObject(root)) {
            const replaceInlineColors = (scope: Record<string, unknown>) =>
              Array.isArray(scope.assets)
                ? { ...scope, assets: scope.assets.map(replaceAssetColors) }
                : scope;
            workingBundle.files['root.json'] = {
              ...replaceInlineColors(root),
              ...(Array.isArray(root.variants) && {
                variants: root.variants.map((variant) =>
                  isJsonObject(variant) ? replaceInlineColors(variant) : variant,
                ),
              }),
            };
          }
        }
        needsFullReload = true;
        appliedNotes.push(
          localize(
            `批量替换颜色 ${step.fromColor} -> ${step.toColor}（更新 ${updatedCount} 处）`,
            `Batch replaced color ${step.fromColor} -> ${step.toColor} (${updatedCount} updated)`,
          ),
        );
        break;
      }

      case 'wire_flow': {
        const sourcePath = step.sourcePath || selectedPaths[0];
        if (!sourcePath || sourcePath === `/${activeScreenId}`) {
          throw new Error('wire_flow requires a widget sourcePath (or active widget selection)');
        }
        const requestedAction = typeof step.action === 'string' ? step.action.trim() : undefined;
        const wired = wireWidgetNavigateToScreen(workingBundle, sourcePath, step.targetScreenId, {
          action: requestedAction,
          eventType: step.eventType,
          resolution: workingMeta.canvasResolution,
          disambiguateWidgetAction: !step.strictAction,
        });
        if (!wired.action) {
          throw new Error(
            `Failed to wire flow from '${sourcePath}' to '${step.targetScreenId}': source widget not found.`,
          );
        }
        workingBundle = wired.bundle;
        needsFullReload = true;
        appliedNotes.push(
          requestedAction && requestedAction !== wired.action
            ? localize(
                `已绑定交互跳转 '${sourcePath}' --(${wired.action}，原动作 '${requestedAction}' 已自动消歧避免全局冲突)--> '${step.targetScreenId}'`,
                `Wired flow transition '${sourcePath}' --(${wired.action}, disambiguated from '${requestedAction}' to avoid global conflicts)--> '${step.targetScreenId}'`,
              )
            : localize(
                `已绑定交互跳转 '${sourcePath}' --(${wired.action})--> '${step.targetScreenId}'`,
                `Wired flow transition '${sourcePath}' --(${wired.action})--> '${step.targetScreenId}'`,
              ),
        );
        break;
      }

      case 'apply_stagger_entrance': {
        const scrId = step.screenId || activeScreenId;
        const draft = createScreenDraft(scrId);
        if (!draft) throw new Error(`Screen '${scrId}' not found at this canvas resolution.`);
        const usableFrames =
          !layoutFramesDirty && scrId === initial.activeScreenId ? initialFrameMap : new Map();
        const res = applyStaggerEntranceToScreen(
          draft.bundle,
          scrId,
          step.preset ?? 'pop',
          usableFrames,
          step.stepDelayMs ?? 70,
        );
        workingBundle = draft.commit(res.bundle);
        appliedNotes.push(
          localize(
            `已为页面 '${scrId}' 添加交错入场动效（${res.animatedCount} 个卡片）`,
            `Added staggered entrance animations to screen '${scrId}' (${res.animatedCount} card(s))`,
          ),
        );
        break;
      }

      case 'auto_repair': {
        // Do NOT delete `orphan_flows` by default because app business code (e.g. `TriggerScreenFlow`)
        // can trigger screenFlow transitions without any static widget event in the JSON screens.
        const enabledFixes = new Set(
          step.fixes ?? ['zh_fonts', 'aot_binding_conflicts', 'incompatible_bindings'],
        );
        let fixedCount = 0;
        if (
          enabledFixes.has('zh_fonts') ||
          enabledFixes.has('aot_binding_conflicts') ||
          enabledFixes.has('incompatible_bindings')
        ) {
          const resolution = workingMeta.canvasResolution;
          const draft = createActiveScreensDraft(workingBundle, resolution);
          let screenBundle = draft.bundle;
          const diags = diagnoseBundleCompatibility(screenBundle, resolution);
          for (const d of diags) {
            if (!d.nodePath) continue;
            if (enabledFixes.has('zh_fonts') && d.fixKind === 'switch-to-zh-font') {
              screenBundle = repairNodeFontToZhInBundle(screenBundle, d.nodePath);
              fixedCount++;
            } else if (
              enabledFixes.has('aot_binding_conflicts') &&
              d.fixKind === 'split-aot-binding-key' &&
              d.fixToken
            ) {
              screenBundle = repairAotBindingTypeConflictInBundle(
                screenBundle,
                d.nodePath,
                d.fixToken,
                resolution,
              );
              fixedCount++;
            } else if (
              enabledFixes.has('incompatible_bindings') &&
              d.fixKind === 'fix-binding-field' &&
              d.fixToken
            ) {
              screenBundle = repairIncompatibleBindingFieldInBundle(
                screenBundle,
                d.nodePath,
                d.fixToken,
              );
              fixedCount++;
            }
          }
          workingBundle = draft.commit(screenBundle);
        }
        if (enabledFixes.has('orphan_flows')) {
          const cleaned = cleanupOrphanedFlowTransitions(
            workingBundle,
            workingMeta.canvasResolution,
          );
          if (cleaned.removedCount > 0) {
            workingBundle = cleaned.bundle;
            fixedCount += cleaned.removedCount;
            needsFullReload = true;
          }
        }
        appliedNotes.push(
          localize(
            `自动修复完成（共处理 ${fixedCount} 项规范诊断）`,
            `Auto-repair completed (${fixedCount} diagnostic item(s) fixed)`,
          ),
        );
        break;
      }

      default: {
        const exhaustive: never = step;
        throw new Error(`Unsupported StudioAgentOp: ${JSON.stringify(exhaustive)}`);
      }
    }
    if (LAYOUT_MUTATING_OPS.has(step.op)) {
      layoutFramesDirty = true;
    }
  }

  syncExistingFontSetIfPresent(workingBundle.files);

  const changed =
    !areBundlesEqual(workingBundle, initial.bundle) ||
    JSON.stringify(workingMeta) !== JSON.stringify(initial.meta) ||
    activeScreenId !== initial.activeScreenId;

  const rawSummary = request.summary?.trim();
  const commitLabel = rawSummary
    ? rawSummary.startsWith('🤖')
      ? rawSummary
      : `🤖 AI: ${rawSummary}`
    : `🤖 AI: ${appliedNotes[0] ?? localize('设计调整', 'Design Update')}`;

  return {
    bundle: workingBundle,
    meta: workingMeta,
    projectName: workingProjectName,
    activeScreenId,
    selectedPaths,
    resolutionChanged,
    needsFullReload,
    changed,
    commitLabel,
    appliedNotes,
    ...(autoAdjustments.length > 0 ? { autoAdjustments } : {}),
  };
}
