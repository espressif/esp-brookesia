import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CircleDot,
  Compass,
  Copy,
  Download,
  Eye,
  FolderDown,
  FolderUp,
  Globe,
  Grid,
  HelpCircle,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Maximize2,
  Moon,
  MousePointer2,
  Package,
  Palette,
  Play,
  Redo2,
  Ruler,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  ToggleLeft,
  Trash2,
  Type,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { remapSidecarPathMetadata } from './agent/studio-agent-engine.ts';
import {
  computeCanvasDrawBoxDp,
  computeDistanceMeasurements,
  computeFlexReorderTarget,
  computeResizedRect,
  type DistanceGuideLine,
  type FlexReorderCalculation,
  pickCanvasNodeWithScope,
  type RectBox,
  rectsIntersect,
  type ResizeHandle,
  type SnapGuideLine,
  snapMovingRect,
} from './canvas/snap-and-measure.ts';
import {
  chooseStudioScreenId,
  getStudioAssetAtLocation,
  listResolvedStudioAssets,
  replaceResolvedStudioAsset,
  resolveStudioAsset,
} from './agent/studio-asset-resolution.ts';
import {
  captureStudioWasmScreenshot,
  type StudioAgentHostAdapter,
  type StudioInteractRequest,
  type StudioInteractResult,
  useStudioAgentBridge,
} from './agent/useStudioAgentBridge.ts';
import { AgentBridgePopover } from './components/AgentBridgePopover.tsx';
import { CanvasRulers } from './components/CanvasRulers.tsx';
import { CreationSidebar, type LeftSidebarTab } from './components/CreationSidebar.tsx';
import { InteractionInspector } from './components/InteractionInspector.tsx';
import { QuickstartBanner } from './components/QuickstartBanner.tsx';
import {
  formatWorkspaceSavedAt,
  ProjectLocationDialog,
} from './components/ProjectLocationDialog.tsx';
import { RichInspector } from './components/RichInspector.tsx';
import { ScreenFlowPanel } from './components/ScreenFlowPanel.tsx';
import { ScreenOverviewGrid } from './components/ScreenOverviewGrid.tsx';
import {
  type NewProjectSaveLocation,
  StarterTemplatesModal,
} from './components/StarterTemplatesModal.tsx';
import { type ContextMenuState, StudioContextMenu } from './components/StudioContextMenu.tsx';
import {
  bi,
  biFrom,
  type LocalizedText,
  pickLocalized,
  tr,
  useI18n,
} from './i18n/index.ts';
import { createClimateHubBenchmarkBundle } from './ir/benchmark-climate-hub.ts';
import { STARTER_TEMPLATES, type StarterTemplatePreset } from './ir/starter-templates.ts';
import {
  applySemanticThemeToBundle,
  previewSemanticThemeImpact,
  SEMANTIC_THEME_PRESETS,
  type SemanticThemePreset,
} from './ir/theme-presets.ts';
import {
  discardLinkedWorkspaceSnapshot,
  type HydratedWorkspace,
  loadLinkedWorkspaceRecoveries,
  loadPreSwitchBackup,
  loadSavedWorkspace,
  savePreSwitchBackup,
  saveWorkspaceSnapshot,
} from './ir/workspace-storage.ts';
import {
  alignSelectedNodes2DInBundle,
  alignSelectedNodesInBundle,
  type AlignmentKind,
  allocateUniqueImageId,
  analyzeInteractionCompleteness,
  applyFreeMoveToBundle,
  applyResizeToBundle,
  applyStaggerEntranceToScreen,
  areBundlesEqual,
  assertTemplateCoverage,
  batchApplyStyleColorInBundle,
  buildLayerPathMap,
  buildScreenLayerTree,
  cleanupOrphanedFlowTransitions,
  collectOutOfBoundsFrames,
  collectUsedActionsInBundle,
  computeOverflowRepairOptions,
  convertContainerLayoutMode,
  countImageUsagesInBundle,
  countTemplateUsagesInBundle,
  createResolvedScreenDraft,
  createScreenFromSkeletonInBundle,
  deleteImageAssetFromBundle,
  deleteNodesFromBundle,
  deleteScreenFromBundle,
  deleteTemplateFromBundle,
  deriveCompanionTextBindingKey,
  detachTemplateWithPaths,
  diagnoseBundleCompatibility,
  resolveScreenFlowTransitionForSource,
  type ProjectBindingEntry,
  duplicateNodeInBundle,
  duplicateScreenInBundle,
  ensureMainScreenFlow,
  extractNumericLabelFormat,
  extractTemplateFromNode,
  findActionSourcesInBundle,
  findEditableTextTargetPath,
  findNodeInBundle,
  getDropdownDefaultSelectedIndex,
  getSimBindingPayloadConflicts,
  getSimBindingValueError,
  groupNodesIntoContainer,
  importJsonUiPayload,
  insertNodeIntoBundle,
  instantiateTemplateInBundle,
  isBooleanSimBindingField,
  isCompanionTextBindingKey,
  isIntegerSimBindingField,
  type LayerDropPosition,
  listActiveTemplatesInBundle,
  listAllBindingsInBundle,
  listColorTokenUsagesInBundle,
  listConstantsTokens,
  listImageAssetsInBundle,
  listScreenAnimationsInBundle,
  listScreenFlowsInBundle,
  listScreensInBundle,
  listStyleRefsInBundle,
  moveNodeInTree,
  normalizeSimBindingValue,
  type OverflowFrameInfo,
  type OverflowRepairOption,
  pasteNodesIntoBundle,
  patchTemplateMasterInBundle,
  pushInstanceOverridesToTemplateInBundle,
  registerImageAssetInBundle,
  removeScreenFlowTransition,
  renameNodeInBundle,
  renameScreenInBundle,
  reorderChildInBundle,
  reorderLayerZIndex,
  repairAotBindingTypeConflictInBundle,
  repairIncompatibleBindingFieldInBundle,
  repairMissingConstantRefInBundle,
  repairNodeFontToZhInBundle,
  replaceImageAssetInBundle,
  renameAnimationIdInBundle,
  resetTemplateOverrideInBundle,
  type ScreenSkeletonPreset,
  type ScreenStaggerPresetStyle,
  serializeBundleForExport,
  type StudioTreeItem,
  syncActionRenameInFlows,
  type TemplateMasterPatch,
  ungroupContainerNode,
  updateNodeInBundle,
  updateScreenFlowInitial,
  updateTemplateOverrideOnScreen,
  upsertScreenFlowTransition,
  wireWidgetNavigateToScreen,
  wrapLabelWithUnitSiblingInBundle,
} from './ir/bundle-ops.ts';
import {
  type ArchiveEntry,
  type ArchiveExportLayout,
  MAX_ARCHIVE_INPUT_BYTES,
  MAX_ZIP_ENTRY_COUNT,
  MAX_ZIP_SINGLE_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  archiveEntriesToBundle,
  buildExportArchiveFileName,
  buildZipArchive,
  bundleToArchiveEntries,
  decodeStudioSidecar,
  parseZipArchive,
} from './ir/package-archive.ts';
import {
  openLocalProjectViaServer,
  markRuntimeSourceViaServer,
  persistWorkspaceSelection,
  inspectLocalProjectForSave,
  rememberLocalWorkspaceViaServer,
  pickLocalDirectoryViaServer,
  prepareProjectDelta,
  probeLocalFsServer,
  resolveStartupWorkspacePath,
  saveLocalProjectViaServer,
  KEEPALIVE_SAFE_LIMIT_BYTES,
  isBackgroundSaveWorkerActive,
  measureProjectDeltaRequestBytes,
  sameLocalDirectory,
  startLocalSaveWorker,
  submitProjectDelta,
  type LinkedLocalDirectory,
  type LocalFsServerStatus,
  type ProjectDelta,
} from './ir/local-directory-workspace.ts';
import {
  DEFAULT_EXPORT_TARGET_BOARD,
  type ExportTargetBoardId,
  type JsonUiAnimation,
  type JsonUiNode,
  type JsonUiPackageBundle,
  type StudioSidecarMeta,
  type WasmResolvedFrame,
} from './ir/types.ts';
import {
  encodeRgbaToPng,
  getWidgetPreset,
  inspectPngHeader,
  type WidgetPresetId,
} from './ir/widget-catalog.ts';
import {
  createStudioWasmModule,
  type KernelTimingMetrics,
  StudioWasmBridge,
  waitForWasm,
  type WasmTriggeredEvent,
} from './wasm-bridge/studio-wasm-client.ts';

type EditorMode = 'design' | 'interactive';

const RESIZE_HANDLES: Array<{
  handle: ResizeHandle;
  cursor: string;
  getPos: (r: RectBox) => { x: number; y: number };
}> = [
  { handle: 'nw', cursor: 'nwse-resize', getPos: (r) => ({ x: r.x, y: r.y }) },
  { handle: 'n', cursor: 'ns-resize', getPos: (r) => ({ x: r.x + r.width / 2, y: r.y }) },
  { handle: 'ne', cursor: 'nesw-resize', getPos: (r) => ({ x: r.x + r.width, y: r.y }) },
  {
    handle: 'e',
    cursor: 'ew-resize',
    getPos: (r) => ({ x: r.x + r.width, y: r.y + r.height / 2 }),
  },
  { handle: 'se', cursor: 'nwse-resize', getPos: (r) => ({ x: r.x + r.width, y: r.y + r.height }) },
  {
    handle: 's',
    cursor: 'ns-resize',
    getPos: (r) => ({ x: r.x + r.width / 2, y: r.y + r.height }),
  },
  { handle: 'sw', cursor: 'nesw-resize', getPos: (r) => ({ x: r.x, y: r.y + r.height }) },
  { handle: 'w', cursor: 'ew-resize', getPos: (r) => ({ x: r.x, y: r.y + r.height / 2 }) },
];

const QUICK_CREATE_TOOLS: Array<{
  presetId: WidgetPresetId;
  readonly title: string;
  icon: typeof Square;
}> = [
  {
    presetId: 'container',
    get title() {
      return tr('容器 (F)', 'Container (F)');
    },
    icon: Square,
  },
  {
    presetId: 'label',
    get title() {
      return tr('文本 (T)', 'Label (T)');
    },
    icon: Type,
  },
  {
    presetId: 'button',
    get title() {
      return tr('按钮 (B)', 'Button (B)');
    },
    icon: MousePointer2,
  },
  {
    presetId: 'switch',
    get title() {
      return tr('开关', 'Switch');
    },
    icon: ToggleLeft,
  },
  {
    presetId: 'slider',
    get title() {
      return tr('滑条', 'Slider');
    },
    icon: SlidersHorizontal,
  },
  {
    presetId: 'arc',
    get title() {
      return tr('圆弧', 'Arc');
    },
    icon: CircleDot,
  },
  {
    presetId: 'image',
    get title() {
      return tr('图片 (I)', 'Image (I)');
    },
    icon: ImageIcon,
  },
];

type InteractionSession =
  | {
      kind: 'pan';
      startClientX: number;
      startClientY: number;
      startPanX: number;
      startPanY: number;
    }
  | {
      kind: 'draw';
      presetId: WidgetPresetId;
      startClientX: number;
      startClientY: number;
      startCanvasX: number;
      startCanvasY: number;
      currentCanvasX: number;
      currentCanvasY: number;
      active: boolean;
    }
  | {
      kind: 'marquee';
      startClientX: number;
      startClientY: number;
      startCanvasX: number;
      startCanvasY: number;
      currentCanvasX: number;
      currentCanvasY: number;
      additive: boolean;
      scopeParentPath: string;
      scopeSelectedWasContainer: boolean;
      active: boolean;
    }
  | {
      kind: 'move';
      startClientX: number;
      startClientY: number;
      active: boolean;
      primaryPath: string;
      parentPath: string;
      parentLayoutType: 'none' | 'flex' | 'grid';
      movingPaths: string[];
      startFrames: Map<string, WasmResolvedFrame>;
      lastDeltaX: number;
      lastDeltaY: number;
      previewBundle: JsonUiPackageBundle | null;
      flexReorder: FlexReorderCalculation | null;
    }
  | {
      kind: 'drag-guide';
      axis: 'x' | 'y';
      startClientX: number;
      startClientY: number;
      currentOffset: number;
      active: boolean;
    }
  | {
      kind: 'resize';
      handle: ResizeHandle;
      startClientX: number;
      startClientY: number;
      active: boolean;
      targetPath: string;
      parentPath: string;
      parentLayoutType: 'none' | 'flex' | 'grid';
      parentFlexFlow: 'row' | 'column' | 'rowWrap' | 'columnWrap';
      startFrame: WasmResolvedFrame;
      parentFrame: WasmResolvedFrame | null;
      previewRect: RectBox;
      previewBundle: JsonUiPackageBundle | null;
    };

const DEVICE_PRESETS: Array<{
  id: string;
  readonly label: string;
  width: number;
  height: number;
  shape: 'rect' | 'circle';
}> = [
  {
    id: '480x480',
    get label() {
      return tr('480×480 方屏', '480×480 Square');
    },
    width: 480,
    height: 480,
    shape: 'rect',
  },
  {
    id: '480x480-circle',
    get label() {
      return tr('480×480 圆屏', '480×480 Round');
    },
    width: 480,
    height: 480,
    shape: 'circle',
  },
  {
    id: '320x480',
    get label() {
      return tr('320×480 竖屏 (S31)', '320×480 Portrait (S31)');
    },
    width: 320,
    height: 480,
    shape: 'rect',
  },
  {
    id: '320x240',
    get label() {
      return tr('320×240 横屏', '320×240 Landscape');
    },
    width: 320,
    height: 240,
    shape: 'rect',
  },
  {
    id: '800x480',
    get label() {
      return tr('800×480 7寸屏', '800×480 7-inch');
    },
    width: 800,
    height: 480,
    shape: 'rect',
  },
  {
    id: '1024x600',
    get label() {
      return tr('1024×600 宽屏 (P4X)', '1024×600 Wide (P4X)');
    },
    width: 1024,
    height: 600,
    shape: 'rect',
  },
];

function isEditableFocusedElement(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    (el as HTMLElement).isContentEditable
  );
}

const MAX_HISTORY_STEPS = 50;

interface HistoryEntry {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
  activeScreenId: string;
  label: LocalizedText | string;
  timestamp: number;
  coalesceKey?: string;
  renamedProject?: boolean;
  projectNameBefore?: string;
  projectNameBeforeWasManual?: boolean;
  projectNameAfter?: string;
}

function parseHexColorRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function resolveColorFromBundle(bundle: JsonUiPackageBundle, raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  const tokenMatch = /^\$\{constant\.([^}]+)\}$/.exec(trimmed);
  if (!tokenMatch) return undefined;
  const parts = tokenMatch[1].split('.');
  for (const fileVal of Object.values(bundle.files)) {
    if (!fileVal || typeof fileVal !== 'object') continue;
    if ((fileVal as { type?: string }).type !== 'constant') continue;
    let cur: unknown = (fileVal as { data?: unknown }).data;
    for (const part of parts) {
      if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        cur = undefined;
        break;
      }
    }
    if (typeof cur === 'string' && /^#[0-9a-fA-F]{6}$/.test(cur.trim())) {
      return cur.trim();
    }
  }
  return undefined;
}

function computeInlineEditorAppearance(
  bundle: JsonUiPackageBundle,
  targetPath: string,
  zoom: number,
  resolution: StudioSidecarMeta['canvasResolution'],
): {
  fontSize: number;
  background: string;
  color: string;
  borderColor: string;
} {
  const safeZoom = Math.max(0.25, zoom || 1);
  const targetNode = findNodeInBundle(bundle, targetPath, resolution);
  const rawFs = targetNode?.style?.fontSize;
  let parsedFs = 14;
  if (typeof rawFs === 'number' && Number.isFinite(rawFs)) {
    parsedFs = rawFs;
  } else if (typeof rawFs === 'string') {
    const num = Number.parseFloat(rawFs);
    if (Number.isFinite(num) && num > 0) parsedFs = num;
  }

  // Walk from targetPath up to screen root to find effective background color
  let bgHex: string | undefined;
  const segments = targetPath.split('/').filter(Boolean);
  for (let i = segments.length; i >= 1; i--) {
    const p = `/${segments.slice(0, i).join('/')}`;
    const n = findNodeInBundle(bundle, p, resolution);
    const resolved = resolveColorFromBundle(bundle, n?.style?.bgColor);
    if (resolved) {
      bgHex = resolved;
      break;
    }
  }

  const rgb = parseHexColorRgb(bgHex ?? '#090E17') ?? [9, 14, 23];
  const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  const isLightSurface = luminance > 0.55;

  return {
    fontSize: Math.max(12 / safeZoom, parsedFs),
    background: isLightSurface ? 'rgba(255, 255, 255, 0.96)' : 'rgba(9, 14, 23, 0.94)',
    color: isLightSurface ? '#0F172A' : '#F8FAFC',
    borderColor: isLightSurface ? '#0284C7' : '#38BDF8',
  };
}

/**
 * Ensures uploaded images are compliant non-interlaced 8-bit PNGs.
 * Rasterizes non-PNG or non-compliant inputs via offscreen canvas, preferring
 * `canvas.toBlob('image/png')` for DEFLATE compression before falling back to
 * pure-TS `encodeRgbaToPng` when `toBlob` is unavailable or non-compliant.
 */
async function readLocalImageFile(file: File): Promise<{
  bytes: Uint8Array;
  fileName: string;
  width: number;
  height: number;
}> {
  const buf = await file.arrayBuffer();
  const origBytes = new Uint8Array(buf);
  const hdr = inspectPngHeader(origBytes);
  if (hdr.isPng && hdr.bitDepth === 8 && hdr.interlaceMethod === 0) {
    return {
      bytes: origBytes,
      fileName: file.name.toLowerCase().endsWith('.png') ? file.name : `${file.name}.png`,
      width: hdr.width || 64,
      height: hdr.height || 64,
    };
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(tr('无法解码图片文件', 'Unable to decode image file')));
      el.src = url;
    });
    const w = Math.max(1, img.naturalWidth || 64);
    const h = Math.max(1, img.naturalHeight || 64);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx)
      throw new Error(
        tr('无法创建离屏画布转码图片', 'Unable to create offscreen canvas to transcode image'),
      );
    ctx.drawImage(img, 0, 0, w, h);

    const normalizedName = `${file.name.replace(/\.[^.]+$/, '')}.png`;
    if (typeof canvas.toBlob === 'function') {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((result) => resolve(result), 'image/png'),
      );
      if (blob) {
        const blobBytes = new Uint8Array(await blob.arrayBuffer());
        const blobHdr = inspectPngHeader(blobBytes);
        if (blobHdr.isPng && blobHdr.bitDepth === 8 && blobHdr.interlaceMethod === 0) {
          return {
            bytes: blobBytes,
            fileName: normalizedName,
            width: blobHdr.width || w,
            height: blobHdr.height || h,
          };
        }
      }
    }

    const rgba = ctx.getImageData(0, 0, w, h).data;
    const pngBytes = encodeRgbaToPng(rgba, w, h);
    return { bytes: pngBytes, fileName: normalizedName, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function getKnownBindingDefault({ defaultValue }: ProjectBindingEntry): string | undefined {
  if (
    defaultValue === '(未设默认值)' ||
    defaultValue === '(No default)' ||
    defaultValue.includes('${')
  )
    return undefined;
  return defaultValue;
}

function getPreviewLabelDefaults(
  bindings: readonly ProjectBindingEntry[],
  formats: StudioSidecarMeta['bindingFormats'],
  seedPeerLabels = true,
): Map<string, string> {
  const rangeDefaults = new Map<string, string>();
  if (seedPeerLabels) {
    for (const binding of bindings) {
      const value = getKnownBindingDefault(binding);
      if (
        binding.fieldPath === 'rangeProps.value' &&
        value &&
        !value.startsWith('(') &&
        !rangeDefaults.has(binding.storeKey)
      ) {
        rangeDefaults.set(binding.storeKey, value);
      }
    }
  }
  const defaults = new Map<string, string>();
  const sharedWithOtherFields = new Set(
    bindings.filter(({ fieldPath }) => fieldPath !== 'labelProps.text').map(bindingWriteKey),
  );
  for (const binding of bindings) {
    if (binding.fieldPath !== 'labelProps.text') continue;
    // A preview label write also reaches the other fields subscribed to this node's key.
    // Leave their authored defaults in WASM instead of replacing them with a formatted label.
    if (sharedWithOtherFields.has(bindingWriteKey(binding))) continue;
    let value = rangeDefaults.get(binding.storeKey);
    if (value === undefined) {
      for (const [key, raw] of rangeDefaults) {
        if (isCompanionTextBindingKey(key, binding.storeKey)) {
          value = raw;
          break;
        }
      }
    }
    const format = formats?.[binding.nodePath];
    const authored = getKnownBindingDefault(binding);
    if (
      value === undefined &&
      (format?.prefix || format?.suffix) &&
      authored &&
      !authored.startsWith('(')
    ) {
      value = authored;
    }
    if (value !== undefined) defaults.set(binding.nodePath, value);
  }
  return defaults;
}

function getAppliedBindingValue(
  binding: ProjectBindingEntry,
  activeSims: Record<string, { value: string }>,
): string | undefined {
  const direct = activeSims[binding.storeKey];
  if (direct) return direct.value;
  if (binding.fieldPath !== 'labelProps.text') return undefined;
  return Object.entries(activeSims).find(([key]) =>
    isCompanionTextBindingKey(key, binding.storeKey),
  )?.[1].value;
}

function formatBindingValue(
  binding: Pick<ProjectBindingEntry, 'nodePath' | 'fieldPath'>,
  rawValue: string,
  meta: StudioSidecarMeta,
): string {
  if (binding.fieldPath !== 'labelProps.text')
    return normalizeSimBindingValue(binding.fieldPath, rawValue);
  const format = meta.bindingFormats?.[binding.nodePath];
  const prefix = format?.prefix ?? '';
  const suffix = format?.suffix ?? '';
  return `${rawValue.startsWith(prefix) ? '' : prefix}${rawValue}${rawValue.endsWith(suffix) ? '' : suffix}`;
}

function getDefaultBindingPayload(
  binding: ProjectBindingEntry,
  labelDefaults: ReadonlyMap<string, string>,
  meta: StudioSidecarMeta,
): string | undefined {
  const labelValue =
    binding.fieldPath === 'labelProps.text' ? labelDefaults.get(binding.nodePath) : undefined;
  if (labelValue !== undefined) return formatBindingValue(binding, labelValue, meta);
  const value = getKnownBindingDefault(binding);
  return value === undefined ? undefined : normalizeSimBindingValue(binding.fieldPath, value);
}

function bindingWriteKey(binding: Pick<ProjectBindingEntry, 'nodePath' | 'storeKey'>): string {
  return JSON.stringify([binding.nodePath, binding.storeKey]);
}

async function writePreviewBinding(
  bridge: StudioWasmBridge,
  binding: ProjectBindingEntry,
  payload: string,
  signal?: AbortSignal,
  isCancelled?: () => boolean,
) {
  try {
    return await bridge.setBinding(
      binding.nodePath,
      binding.storeKey,
      payload,
      binding.fieldPath,
      isCancelled,
    );
  } catch (error) {
    signal?.throwIfAborted();
    if (!isCancelled?.()) {
      console.warn(
        `Could not seed preview binding '${binding.storeKey}' on '${binding.nodePath}'`,
        error,
      );
    }
  }
}

const RECOVERY_EDIT_BLOCK_ZH = '请先恢复或丢弃待处理的浏览器备份，再继续编辑。';
const RECOVERY_EDIT_BLOCK_EN =
  'Please restore or discard the pending browser backup before editing.';
function getRecoveryEditBlock(): string {
  return tr(RECOVERY_EDIT_BLOCK_ZH, RECOVERY_EDIT_BLOCK_EN);
}
function isRecoveryEditBlockMessage(message: string): boolean {
  return message === RECOVERY_EDIT_BLOCK_ZH || message === RECOVERY_EDIT_BLOCK_EN;
}
type DiskAutoSaveResult = { ok: true } | { ok: false; error: string };
type DiskDraft = Pick<HydratedWorkspace, 'bundle' | 'meta' | 'projectName'> & {
  linked: LinkedLocalDirectory;
  generation: number;
  delta?: ProjectDelta;
  backedUp?: boolean;
};

type WorkspaceSwitchOptions = {
  requestSeq: number;
  nextProjectName?: string;
  preferredScreenId?: string;
  canCommit?: () => boolean;
  skipBackup?: boolean;
  beforeCommit?: () => Promise<void>;
  onCommit?: () => void | Promise<void>;
};

function computeAutoFitZoom(cw: number, ch: number, vp: HTMLElement | null): number {
  if (!vp || cw <= 0 || ch <= 0 || vp.clientWidth <= 0 || vp.clientHeight <= 0) return 1;
  const availW = Math.max(240, vp.clientWidth - 96);
  const availH = Math.max(240, vp.clientHeight - 116);
  if (cw <= availW && ch <= availH) return 1;
  const rawScale = Math.min(availW / cw, availH / ch);
  return Math.max(0.5, Math.min(1, Math.floor(rawScale * 20) / 20));
}

export function App() {
  const [status, setStatus] = useState<LocalFsServerStatus | null>(null);
  useEffect(() => {
    let active = true;
    void probeLocalFsServer().then((result) => {
      if (!active) return;
      if (result.available) void startLocalSaveWorker();
      setStatus(result);
    });
    return () => {
      active = false;
    };
  }, []);
  return status ? <WorkspaceApp localFsStatus={status} /> : null;
}

function WorkspaceApp({ localFsStatus }: { localFsStatus: LocalFsServerStatus }) {
  const { locale, pick, toggleLocale } = useI18n();
  const appProjectRoot = localFsStatus.appProjectRoot;
  const initialStartup = useMemo(() => {
    const saved = loadSavedWorkspace(appProjectRoot);
    if (saved) {
      return {
        projectName: saved.projectName,
        bundle: saved.bundle,
        meta: saved.meta,
        activeScreenId: saved.activeScreenId,
        savedAt: saved.savedAt,
        fromStorage: true,
        runtimeSource: saved.runtimeSource ?? null,
      };
    }
    const def = createClimateHubBenchmarkBundle();
    return {
      projectName: '智能温控中控',
      bundle: def.bundle,
      meta: { ...def.meta, projectName: '智能温控中控' },
      activeScreenId: 'climate_hub',
      savedAt: Date.now(),
      fromStorage: false,
      runtimeSource: null,
    };
  }, [appProjectRoot]);

  const [projectName, setProjectName] = useState<string>(initialStartup.projectName);
  const projectNameRef = useRef(projectName);
  const manualProjectNameRef = useRef<string | null>(null);
  projectNameRef.current = projectName;
  const [saveState, setSaveState] = useState<{
    status: 'saved' | 'saving' | 'error';
    savedAt: number;
  }>({ status: 'saved', savedAt: initialStartup.savedAt });
  const [lastBackup, setLastBackup] = useState<HydratedWorkspace | null>(() =>
    loadPreSwitchBackup(),
  );

  const [historyState, setHistoryState] = useState<{
    stack: HistoryEntry[];
    index: number;
  }>({
    stack: [
      {
        bundle: initialStartup.bundle,
        meta: initialStartup.meta,
        activeScreenId: initialStartup.activeScreenId,
        label: bi('初始状态', 'Initial state'),
        timestamp: Date.now(),
      },
    ],
    index: 0,
  });
  const historyRef = useRef(historyState);
  historyRef.current = historyState;

  const currentHistory = historyState.stack[historyState.index];
  const history = historyState.stack;
  const historyIndex = historyState.index;
  const bundle = currentHistory.bundle;
  const bundleRef = useRef(bundle);
  bundleRef.current = bundle;
  const sidecarMeta = currentHistory.meta;
  const sidecarMetaRef = useRef(sidecarMeta);
  sidecarMetaRef.current = sidecarMeta;

  const initialScreenId = useMemo(
    () =>
      chooseStudioScreenId(
        initialStartup.bundle,
        initialStartup.meta.canvasResolution,
        initialStartup.activeScreenId,
      ) ??
      listScreensInBundle(initialStartup.bundle)[0]?.screen.id ??
      'climate_hub',
    [initialStartup],
  );
  const [activeScreenId, setActiveScreenIdState] = useState(initialScreenId);
  const activeScreenIdRef = useRef(activeScreenId);
  const screenSwitchGenerationRef = useRef(0);
  const setActiveScreenId = useCallback((screenId: string) => {
    ++screenSwitchGenerationRef.current;
    activeScreenIdRef.current = screenId;
    setActiveScreenIdState(screenId);
  }, []);

  const [leftTab, setLeftTab] = useState<LeftSidebarTab>('layers');
  const [rightTab, setRightTab] = useState<'design' | 'interaction'>('design');
  const [activeDrawPreset, setActiveDrawPreset] = useState<WidgetPresetId | null>(null);
  const [liveEvents, setLiveEvents] = useState<WasmTriggeredEvent[]>([]);
  const [localLiveWriteback, setLocalLiveWriteback] = useState<boolean>(true);
  const localLiveWritebackRef = useRef(localLiveWriteback);
  localLiveWritebackRef.current = localLiveWriteback;
  const [activeFlowState, setActiveFlowState] = useState<string>('');
  const [simVariables, setSimVariables] = useState<Record<string, string>>({});
  const [simError, setSimError] = useState('');
  const manualSimPushIdRef = useRef(0);
  const simGenerationRef = useRef(0);
  const simResetGenerationRef = useRef<number | null>(null);
  const simPushQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [appliedSimVariables, setAppliedSimVariables] = useState<
    Record<string, { value: string; pushedAt: number }>
  >({});
  const appliedSimVariablesRef = useRef(appliedSimVariables);
  const clearSimVariablesState = useCallback(() => {
    ++simGenerationRef.current;
    ++manualSimPushIdRef.current;
    simPushQueueRef.current = Promise.resolve();
    appliedSimVariablesRef.current = {};
    setAppliedSimVariables(appliedSimVariablesRef.current);
    setSimVariables({});
    setSimError('');
  }, []);
  const animTimerRef = useRef<number | null>(null);

  const [selectedPaths, setSelectedPaths] = useState<string[]>(['/climate_hub/hero_climate_card']);
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const layerSelectionAnchorRef = useRef<string | null>('/climate_hub/hero_climate_card');
  const commitScreenSelection = useCallback(
    (screenId: string, paths = [`/${screenId}`]) => {
      setActiveScreenId(screenId);
      selectedPathsRef.current = paths;
      layerSelectionAnchorRef.current = paths[0] ?? null;
      setSelectedPaths(paths);
    },
    [setActiveScreenId],
  );
  const syncFlowScreenSelection = useCallback(
    (screenId: string) => {
      const rootPath = `/${screenId}`;
      const paths = selectedPathsRef.current;
      if (
        screenId !== activeScreenIdRef.current ||
        paths.length === 0 ||
        paths.some((path) => path !== rootPath && !path.startsWith(`${rootPath}/`))
      ) {
        commitScreenSelection(screenId);
      }
      setActiveFlowState(screenId);
    },
    [commitScreenSelection],
  );
  const wasmSyncGenRef = useRef(0);
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);
  const [hoverInsertTargetPath, setHoverInsertTargetPath] = useState<string | null>(null);
  const [layoutHighlight, setLayoutHighlight] = useState<'padding' | 'gap' | null>(null);
  const [frames, setFrames] = useState<WasmResolvedFrame[]>([]);
  const framesRef = useRef(frames);
  framesRef.current = frames;

  // Clipboard, inline editing, context menu, layer rename, custom guides
  const [clipboardNodes, setClipboardNodes] = useState<JsonUiNode[]>([]);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string>('');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineTextEdit, setInlineTextEdit] = useState<{
    targetPath: string;
    box: RectBox;
    text: string;
  } | null>(null);
  const inlineTextInputRef = useRef<HTMLInputElement | null>(null);
  const [previewGuide, setPreviewGuide] = useState<{ axis: 'x' | 'y'; offset: number } | null>(
    null,
  );
  const [showCustomResolutionModal, setShowCustomResolutionModal] = useState(false);
  const [customWidthDraft, setCustomWidthDraft] = useState('480');
  const [customHeightDraft, setCustomHeightDraft] = useState('480');

  const [viewport, setViewport] = useState<{ panX: number; panY: number; zoom: number }>({
    panX: 0,
    panY: 0,
    zoom: 1,
  });
  const [mode, setMode] = useState<EditorMode>('design');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const leaveLivePlayRef = useRef<(() => Promise<void>) | null>(null);
  const livePlayEnterPromiseRef = useRef<Promise<void> | null>(null);
  const agentInteractInFlightRef = useRef(false);
  // Clear canvas padding/gap highlight whenever selection or mode changes so overlays never stick
  useEffect(() => {
    setLayoutHighlight(null);
  }, [selectedPaths, mode]);
  const [lvglDebugOutline, setLvglDebugOutline] = useState<boolean>(false);
  const [measurePinned, setMeasurePinned] = useState<boolean>(false);

  const [altPressed, setAltPressed] = useState<boolean>(false);
  const [spacePressed, setSpacePressed] = useState<boolean>(false);

  const [transientBoxes, setTransientBoxes] = useState<Map<string, RectBox>>(new Map());
  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [flexReorder, setFlexReorder] = useState<FlexReorderCalculation | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<RectBox | null>(null);
  const [drawBox, setDrawBox] = useState<RectBox | null>(null);
  const [isPanning, setIsPanning] = useState<boolean>(false);

  const [kernelStatus, setKernelStatus] = useState<'booting' | 'ready' | 'error'>('booting');
  const kernelStatusRef = useRef(kernelStatus);
  kernelStatusRef.current = kernelStatus;
  const [kernelError, setKernelError] = useState<string>('');
  const [metrics, setMetrics] = useState<KernelTimingMetrics>({
    initMs: 0,
    lastLoadMs: 0,
    lastUpdateMs: 0,
    lastBindingMs: 0,
    lastFrameQueryMs: 0,
  });

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importMode, setImportMode] = useState<'directory' | 'zip' | 'json'>(
    localFsStatus.available ? 'directory' : 'zip',
  );
  const [projectLocationOpen, setProjectLocationOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [localFsProbeState, setLocalFsProbeState] = useState<
    'probing' | 'available' | 'unavailable'
  >('probing');
  // Start unbound until disk hydration succeeds so stale browser cache can NEVER overwrite a local project.
  const [linkedLocalDir, setLinkedLocalDir] = useState<LinkedLocalDirectory | null>(null);
  const boundWorkspaceRef = useRef<LinkedLocalDirectory | null>(null);
  const [importedRuntimeSourceDir, setImportedRuntimeSourceDir] = useState<string | null>(
    initialStartup.runtimeSource,
  );
  const importedRuntimeSourceDirRef = useRef<string | null>(null);
  importedRuntimeSourceDirRef.current = importedRuntimeSourceDir;
  const protectedRuntimeSourcesRef = useRef(new Set<string>());
  const [diskConflictNotice, setDiskConflictNotice] = useState<string | null>(null);
  const diskConflictRef = useRef(diskConflictNotice);
  diskConflictRef.current = diskConflictNotice;
  const [crashRecoveryBackup, setCrashRecoveryBackup] = useState<HydratedWorkspace | null>(null);
  const crashRecoveryBackupRef = useRef<HydratedWorkspace | null>(null);
  const diskSnapshotRef = useRef<Pick<HydratedWorkspace, 'bundle' | 'meta' | 'projectName'> | null>(
    null,
  );
  const recoveredFromDirRef = useRef<string | null>(null);
  const diskHydratedRef = useRef(false);
  const suppressNextDiskAutoSaveRef = useRef(false);
  const workspaceGenRef = useRef(0);
  const switchRequestSeq = useRef(0);
  const diskRevisionRef = useRef('');
  const diskSaveChainRef = useRef<Promise<DiskAutoSaveResult | void>>(Promise.resolve());
  const diskAutoSaveTimerRef = useRef<number | null>(null);
  const browserBackupTimerRef = useRef<number | null>(null);
  const localDirectoryOpenRef = useRef<number | null>(null);
  const workspaceImportInProgressRef = useRef(false);
  const workspaceLoadInProgress = useCallback(
    () =>
      workspaceImportInProgressRef.current ||
      localDirectoryOpenRef.current === switchRequestSeq.current,
    [],
  );
  const workspaceEditsBlocked = useCallback(
    () =>
      Boolean(
        importedRuntimeSourceDirRef.current ||
        workspaceLoadInProgress() ||
        crashRecoveryBackupRef.current,
      ),
    [workspaceLoadInProgress],
  );
  const setSidecarMeta = useCallback(
    (updater: StudioSidecarMeta | ((prev: StudioSidecarMeta) => StudioSidecarMeta)) => {
      if (workspaceEditsBlocked()) return;
      const prev = historyRef.current;
      const cur = prev.stack[prev.index];
      const nextMeta = typeof updater === 'function' ? updater(cur.meta) : updater;
      if (nextMeta === cur.meta) return;
      const nextStack = [...prev.stack];
      nextStack[prev.index] = { ...cur, meta: nextMeta };
      const nextState = { ...prev, stack: nextStack };
      historyRef.current = nextState;
      sidecarMetaRef.current = nextMeta;
      setHistoryState(nextState);
    },
    [workspaceEditsBlocked],
  );
  const [openDirPathInput, setOpenDirPathInput] = useState<string>('');
  const [saveFullDirInput, setSaveFullDirInput] = useState<string>('');
  const [runtimeExportDirInput, setRuntimeExportDirInput] = useState<string>('');
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportNotice, setExportNotice] = useState<{
    kind: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const exportTargetBoard: ExportTargetBoardId =
    sidecarMeta.targetBoard ?? DEFAULT_EXPORT_TARGET_BOARD;
  const [aotCopyStatus, setAotCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [starterModalOpen, setStarterModalOpen] = useState(false);
  const [starterModalIntent, setStarterModalIntent] = useState<'default' | 'guided' | 'blank'>(
    'default',
  );
  const [showQuickstart, setShowQuickstart] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('brookesia_ui_studio_quickstart_dismissed') !== '1';
    } catch {
      return true;
    }
  });
  const [studioAppearance, setStudioAppearance] = useState<'dark' | 'light'>(() => {
    try {
      return window.localStorage.getItem('brookesia_ui_studio_appearance') === 'light'
        ? 'light'
        : 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    document.documentElement.setAttribute('data-studio-theme', studioAppearance);
    try {
      window.localStorage.setItem('brookesia_ui_studio_appearance', studioAppearance);
    } catch {
      // Ignore storage errors
    }
  }, [studioAppearance]);
  const [showStartChooser, setShowStartChooser] = useState<boolean>(() => {
    try {
      return (
        !initialStartup.fromStorage &&
        window.localStorage.getItem('brookesia_ui_studio_start_chooser_dismissed') !== '1'
      );
    } catch {
      return false;
    }
  });
  const dismissStartChooser = useCallback(() => {
    setShowStartChooser(false);
    try {
      window.localStorage.setItem('brookesia_ui_studio_start_chooser_dismissed', '1');
    } catch {
      // Ignore storage errors
    }
  }, []);
  const [stepPlacedWidget, setStepPlacedWidget] = useState(false);
  const [stepPlacedReason, setStepPlacedReason] = useState<LocalizedText | string>('');
  const [stepEditedContent, setStepEditedContent] = useState(false);
  const [stepEditedReason, setStepEditedReason] = useState<LocalizedText | string>('');
  const [stepWiredInteraction, setStepWiredInteraction] = useState(false);
  const [stepWiredReason, setStepWiredReason] = useState<LocalizedText | string>('');
  const [testedInteractive, setTestedInteractive] = useState(false);
  const [openedExport, setOpenedExport] = useState(false);
  const [resolutionNotice, setResolutionNotice] = useState<string>('');
  const [viewMode, setViewMode] = useState<'editor' | 'overview'>('editor');
  const [showThemeBar, setShowThemeBar] = useState(false);
  const [showPreservedColorsDetail, setShowPreservedColorsDetail] = useState(false);
  const [themePopoverPos, setThemePopoverPos] = useState<{ top: number; left: number }>({
    top: 52,
    left: 260,
  });
  const [themeCandidateId, setThemeCandidateId] = useState<string>('light_clean');
  const themeBtnRef = useRef<HTMLButtonElement | null>(null);
  const themePopoverRef = useRef<HTMLDivElement | null>(null);
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [showShortcutsPopover, setShowShortcutsPopover] = useState(false);
  const [historyPopoverPos, setHistoryPopoverPos] = useState<{ top: number; left: number }>({
    top: 52,
    left: 820,
  });
  const historyBtnRef = useRef<HTMLButtonElement | null>(null);
  const historyPopoverRef = useRef<HTMLDivElement | null>(null);
  const [showAgentPopover, setShowAgentPopover] = useState(false);
  const [agentPopoverPos, setAgentPopoverPos] = useState<{ top: number; left: number }>({
    top: 52,
    left: 260,
  });
  const agentBtnRef = useRef<HTMLButtonElement | null>(null);
  const agentPopoverRef = useRef<HTMLDivElement | null>(null);
  const [repairPreviewBox, setRepairPreviewBox] = useState<RectBox | null>(null);
  const [screenThumbnails, setScreenThumbnails] = useState<Record<string, string>>({});
  const [capturingThumbs, setCapturingThumbs] = useState(false);
  const thumbnailCaptureInProgressRef = useRef(false);
  const [undoToast, setUndoToast] = useState<{
    message: string;
    mode?: 'undo' | 'redo';
    extraAction?: { label: string; testId?: string; onClick: () => void };
  } | null>(null);
  const undoToastTimerRef = useRef<number | null>(null);
  const [createdProjectNotice, setCreatedProjectNotice] = useState('');
  useEffect(() => {
    if (!createdProjectNotice) return;
    const timer = window.setTimeout(() => setCreatedProjectNotice(''), 7500);
    return () => window.clearTimeout(timer);
  }, [createdProjectNotice]);

  const showUndoFeedback = useCallback(
    (
      message: string,
      mode: 'undo' | 'redo' = 'undo',
      extraAction?: { label: string; testId?: string; onClick: () => void },
    ) => {
      setUndoToast({ message, mode, extraAction });
      if (undoToastTimerRef.current !== null) {
        window.clearTimeout(undoToastTimerRef.current);
      }
      undoToastTimerRef.current = window.setTimeout(() => {
        undoToastTimerRef.current = null;
        setUndoToast(null);
      }, 7500);
    },
    [],
  );

  const zipUploadRef = useRef<HTMLInputElement | null>(null);
  const dirUploadRef = useRef<HTMLInputElement | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const attachCanvasHost = useCallback((host: HTMLDivElement | null) => {
    canvasHostRef.current = host;
    if (!host) return;
    const canvas = canvasRef.current ?? document.createElement('canvas');
    canvas.id = 'canvas';
    canvas.className = 'wasm-canvas';
    host.replaceChildren(canvas);
    canvasRef.current = canvas;
  }, []);
  const viewportRef = useRef<HTMLElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const bridgeRef = useRef<StudioWasmBridge | null>(null);
  const bootedRef = useRef(false);
  const sessionRef = useRef<InteractionSession | null>(null);

  const liveSyncTimerRef = useRef<number | null>(null);
  const liveSyncPendingBundleRef = useRef<JsonUiPackageBundle | null>(null);
  const liveSyncInFlightRef = useRef<boolean>(false);

  const overflowFrames = useMemo(
    () =>
      collectOutOfBoundsFrames(
        frames,
        sidecarMeta.canvasResolution.width,
        sidecarMeta.canvasResolution.height,
      ),
    [frames, sidecarMeta.canvasResolution.width, sidecarMeta.canvasResolution.height],
  );
  const overflowRepairsByPath = useMemo(() => {
    void locale;
    const map = new Map<string, OverflowRepairOption[]>();
    for (const ov of overflowFrames) {
      map.set(
        ov.path,
        computeOverflowRepairOptions(
          bundle,
          ov,
          frames,
          sidecarMeta.canvasResolution.width,
          sidecarMeta.canvasResolution.height,
          sidecarMeta.canvasResolution.density,
          sidecarMeta.canvasResolution,
        ),
      );
    }
    return map;
  }, [bundle, frames, locale, overflowFrames, sidecarMeta.canvasResolution]);
  const selectedThemePreset = useMemo(
    () =>
      SEMANTIC_THEME_PRESETS.find((p) => p.id === themeCandidateId) ?? SEMANTIC_THEME_PRESETS[0],
    [themeCandidateId],
  );
  const activeThemeImpact = useMemo(() => {
    void locale;
    return previewSemanticThemeImpact(bundle, selectedThemePreset);
  }, [bundle, locale, selectedThemePreset]);
  const actionSources = useMemo(() => findActionSourcesInBundle(bundle), [bundle]);
  const templates = useMemo(
    () => listActiveTemplatesInBundle(bundle, sidecarMeta.canvasResolution),
    [bundle, sidecarMeta.canvasResolution],
  );
  const templateUsageCounts = useMemo(() => countTemplateUsagesInBundle(bundle), [bundle]);
  const images = useMemo(() => listImageAssetsInBundle(bundle), [bundle]);
  const imageUsageCounts = useMemo(() => countImageUsagesInBundle(bundle), [bundle]);
  const tokens = useMemo(() => listConstantsTokens(bundle), [bundle]);
  const colorTokens = useMemo(() => tokens.filter((t) => t.isColor), [tokens]);
  const colorTokenUsages = useMemo(() => listColorTokenUsagesInBundle(bundle), [bundle]);
  const styleRefs = useMemo(() => listStyleRefsInBundle(bundle), [bundle]);
  const screenFlows = useMemo(
    () => listScreenFlowsInBundle(bundle, sidecarMeta.canvasResolution),
    [bundle, sidecarMeta.canvasResolution],
  );
  const screenAnimations = useMemo(
    () => listScreenAnimationsInBundle(bundle, activeScreenId, sidecarMeta.canvasResolution),
    [bundle, activeScreenId, sidecarMeta.canvasResolution],
  );
  const bindingDocument = bridgeRef.current?.getBindingDocumentForBundle(
    bundle,
    sidecarMeta.canvasResolution,
  );
  const diagnostics = useMemo(() => {
    void locale;
    return diagnoseBundleCompatibility(bundle, sidecarMeta.canvasResolution, bindingDocument);
  }, [bundle, sidecarMeta.canvasResolution, bindingDocument, locale]);
  const loadedScreenIds = bindingDocument?.screenIds;
  const screens = useMemo(
    () =>
      listResolvedStudioAssets(bundle, 'viewScreen', sidecarMeta.canvasResolution, {
        loadedAssetIds: loadedScreenIds,
      }).map(({ asset, location }) => ({
        filePath: 'filePath' in location ? location.filePath : 'root.json',
        screen: asset,
      })),
    [bundle, sidecarMeta.canvasResolution, loadedScreenIds],
  );
  const allBindings = useMemo(() => {
    void locale;
    return listAllBindingsInBundle(bundle, sidecarMeta.canvasResolution, bindingDocument);
  }, [bundle, sidecarMeta.canvasResolution, bindingDocument, locale]);
  const completeness = useMemo(
    () => analyzeInteractionCompleteness(bundle, new Set(Object.keys(appliedSimVariables))),
    [bundle, appliedSimVariables],
  );

  const activeScreen = useMemo(
    () =>
      resolveStudioAsset(bundle, 'viewScreen', activeScreenId, sidecarMeta.canvasResolution, {
        omitAmbiguous: true,
        loadedAssetIds: loadedScreenIds,
      })?.asset,
    [bundle, activeScreenId, sidecarMeta.canvasResolution, loadedScreenIds],
  );

  const layerTree = useMemo(
    () => (activeScreen ? buildScreenLayerTree(activeScreen) : null),
    [activeScreen],
  );

  const layerMap = useMemo(() => buildLayerPathMap(layerTree), [layerTree]);

  const screenLabels = useMemo(() => {
    const out: Array<{ path: string; id: string; text: string; boundKey?: string }> = [];
    const walk = (item: StudioTreeItem | null) => {
      if (!item) return;
      if (item.node.type === 'label') {
        out.push({
          path: item.path,
          id: item.id,
          text: item.node.labelProps?.text ?? '',
          boundKey: item.node.bindings?.['labelProps.text'],
        });
      }
      for (const ch of item.children) walk(ch);
    };
    walk(layerTree);
    return out;
  }, [layerTree]);

  const visibleLayerPaths = useMemo(() => {
    const out: string[] = [];
    const walk = (item: StudioTreeItem | null) => {
      if (!item) return;
      out.push(item.path);
      if (!sidecarMeta.nodes[item.path]?.collapsed) {
        for (const ch of item.children) walk(ch);
      }
    };
    walk(layerTree);
    return out;
  }, [layerTree, sidecarMeta.nodes]);

  const primarySelectedPath = selectedPaths[0] ?? '';
  const selectedTreeItem = layerMap.get(primarySelectedPath) ?? null;
  const screenRootPath = `/${activeScreenId}`;

  const frameByPath = useMemo(() => {
    const map = new Map<string, WasmResolvedFrame>();
    for (const f of frames) {
      map.set(f.path, f);
    }
    return map;
  }, [frames]);

  const getVisualBox = useCallback(
    (path: string): RectBox | null => {
      const transient = transientBoxes.get(path);
      if (transient) return transient;
      const f = frameByPath.get(path);
      return f ? { x: f.x, y: f.y, width: f.width, height: f.height } : null;
    },
    [transientBoxes, frameByPath],
  );

  const primarySelectedFrame = frameByPath.get(primarySelectedPath) ?? null;
  const primarySelectedVisualBox = primarySelectedPath ? getVisualBox(primarySelectedPath) : null;
  const hoveredFrame = hoveredPath ? (frameByPath.get(hoveredPath) ?? null) : null;

  const selectedParentItem = useMemo(() => {
    if (!selectedTreeItem || !selectedTreeItem.parentPath) return null;
    return layerMap.get(selectedTreeItem.parentPath) ?? null;
  }, [selectedTreeItem, layerMap]);

  const selectedParentFrame = useMemo(() => {
    if (!selectedTreeItem?.parentPath) return null;
    return frameByPath.get(selectedTreeItem.parentPath) ?? null;
  }, [selectedTreeItem, frameByPath]);

  const distanceLines: DistanceGuideLine[] = useMemo(() => {
    if (mode !== 'design') return [];
    if (!altPressed && !measurePinned) return [];
    if (!primarySelectedVisualBox || primarySelectedPath === screenRootPath) return [];

    if (hoveredFrame && hoveredPath && hoveredPath !== primarySelectedPath) {
      return computeDistanceMeasurements(primarySelectedVisualBox, {
        x: hoveredFrame.x,
        y: hoveredFrame.y,
        width: hoveredFrame.width,
        height: hoveredFrame.height,
      });
    }

    if (selectedParentFrame) {
      return computeDistanceMeasurements(primarySelectedVisualBox, {
        x: selectedParentFrame.contentX,
        y: selectedParentFrame.contentY,
        width: selectedParentFrame.contentWidth,
        height: selectedParentFrame.contentHeight,
      });
    }

    return [];
  }, [
    mode,
    altPressed,
    measurePinned,
    primarySelectedVisualBox,
    primarySelectedPath,
    screenRootPath,
    hoveredFrame,
    hoveredPath,
    selectedParentFrame,
  ]);

  const createWasmAtResolution = useCallback(
    async (
      canvas: HTMLCanvasElement,
      widthPx: number,
      heightPx: number,
      density: number,
      targetBundle: JsonUiPackageBundle,
      targetScreenId: string,
      {
        metaOverride,
        fallbackToLoadedScreen = false,
        seedPreviewBindings = true,
        signal,
      }: {
        metaOverride?: StudioSidecarMeta;
        fallbackToLoadedScreen?: boolean;
        seedPreviewBindings?: boolean;
        signal?: AbortSignal;
      } = {},
    ) => {
      let candidateBridge: StudioWasmBridge | null = null;
      try {
        signal?.throwIfAborted();
        canvas.width = widthPx;
        canvas.height = heightPx;

        const rawBase = import.meta.env.BASE_URL || '/';
        const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
        const buildTag =
          typeof __STUDIO_BUILD_ID__ !== 'undefined' ? `?v=${__STUDIO_BUILD_ID__}` : '';
        const wasmEntryUrl = new URL(
          `${normalizedBase}wasm/brookesia_gui_wasm.mjs${buildTag}`,
          window.location.href,
        ).href;
        const wasmModule = await createStudioWasmModule(wasmEntryUrl, canvas, signal);
        const bridge = new StudioWasmBridge(wasmModule);
        candidateBridge = bridge;
        signal?.throwIfAborted();
        await bridge.init(widthPx, heightPx, density);
        signal?.throwIfAborted();
        let initialFrames = await bridge.loadBundle(targetBundle);
        signal?.throwIfAborted();
        const resolution = { width: widthPx, height: heightPx, density };
        const visualDocument = bridge.getBindingDocumentForBundle(targetBundle, resolution);
        const loadedIds = visualDocument?.screenIds ?? [];
        const screenId =
          fallbackToLoadedScreen && !loadedIds.includes(targetScreenId)
            ? loadedIds[0]
            : targetScreenId;
        if (fallbackToLoadedScreen && !screenId) {
          throw new Error('No mountable screen at the requested canvas resolution.');
        }
        if (screenId) {
          initialFrames = await bridge.mountScreen(screenId);
        }
        signal?.throwIfAborted();
        if (!seedPreviewBindings)
          return { bridge, frames: initialFrames, screenId, visualDocument };
        // Seed bound labels (peer range controls + standalone labels with saved bindingFormat) on boot
        const bootBindings = bridge.listBindingsForBundle(targetBundle, resolution);
        const bootMeta = metaOverride ?? sidecarMetaRef.current;
        const defaults = getPreviewLabelDefaults(bootBindings, bootMeta.bindingFormats);
        let seededAny = false;
        for (const b of bootBindings) {
          signal?.throwIfAborted();
          if (b.fieldPath !== 'labelProps.text') continue;
          const raw = defaults.get(b.nodePath);
          if (raw === undefined) continue;
          const bindingResult = await writePreviewBinding(
            bridge,
            b,
            formatBindingValue(b, raw, bootMeta),
            signal,
          );
          seededAny ||= bindingResult === 'applied';
        }
        if (seededAny) {
          initialFrames = await bridge.queryFrames();
        }
        signal?.throwIfAborted();
        return { bridge, frames: initialFrames, screenId, visualDocument };
      } catch (err) {
        await candidateBridge?.shutdown();
        throw err;
      }
    },
    [],
  );

  // Serialize changes to the displayed WASM instance during resolution changes.
  const wasmBootChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const bootWasmAtResolution = useCallback(
    (
      widthPx: number,
      heightPx: number,
      density: number,
      targetBundle: JsonUiPackageBundle,
      targetScreenId: string,
      opts?: { rethrow?: boolean; metaOverride?: StudioSidecarMeta },
    ): Promise<WasmResolvedFrame[]> => {
      const runBoot = async (): Promise<WasmResolvedFrame[]> => {
        const canvas = canvasRef.current;
        if (!canvas) {
          if (opts?.rethrow) throw new Error('Studio canvas is unavailable while booting WASM.');
          return [];
        }
        try {
          kernelStatusRef.current = 'booting';
          setKernelStatus('booting');
          if (bridgeRef.current) {
            await bridgeRef.current.shutdown();
            bridgeRef.current = null;
          }
          const { bridge, frames: initialFrames } = await createWasmAtResolution(
            canvas,
            widthPx,
            heightPx,
            density,
            targetBundle,
            targetScreenId,
            { metaOverride: opts?.metaOverride },
          );
          bridgeRef.current = bridge;
          framesRef.current = initialFrames;
          setFrames(initialFrames);
          setMetrics({ ...bridge.metrics });
          kernelStatusRef.current = 'ready';
          setKernelStatus('ready');
          setKernelError('');
          return initialFrames;
        } catch (err) {
          if (opts?.rethrow) {
            throw err;
          }
          console.error('Failed to boot Studio WASM Kernel:', err);
          setKernelError(err instanceof Error ? err.message : String(err));
          kernelStatusRef.current = 'error';
          setKernelStatus('error');
          return [];
        }
      };

      const next = wasmBootChainRef.current.catch(() => undefined).then(runBoot);
      wasmBootChainRef.current = next;
      return next;
    },
    [createWasmAtResolution],
  );

  // Boot WASM GUI Kernel once with restored or default workspace bundle
  useEffect(() => {
    if (bootedRef.current || !canvasRef.current) return;
    bootedRef.current = true;
    void bootWasmAtResolution(
      initialStartup.meta.canvasResolution.width,
      initialStartup.meta.canvasResolution.height,
      initialStartup.meta.canvasResolution.density,
      initialStartup.bundle,
      initialScreenId,
    );
  }, [bootWasmAtResolution, initialScreenId, initialStartup]);

  // Probe local Studio filesystem API and hydrate authoritative project from disk BEFORE enabling auto-save.
  // Browser localStorage is strictly crash-recovery backup and must never silently overwrite disk.
  const applyImportedBundleRef = useRef<
    | ((
        imported: JsonUiPackageBundle,
        importedMeta: StudioSidecarMeta | undefined,
        opts: WorkspaceSwitchOptions,
      ) => Promise<boolean>)
    | null
  >(null);

  useEffect(() => {
    let active = true;
    const bootGen = ++workspaceGenRef.current;
    const reqSeq = switchRequestSeq.current;
    const canCommit = () =>
      active && bootGen === workspaceGenRef.current && reqSeq === switchRequestSeq.current;
    void (async () => {
      const st = localFsStatus;
      if (!st.available) {
        diskHydratedRef.current = true;
        setLocalFsProbeState('unavailable');
        return;
      }
      if (st.defaultRootDir) setOpenDirPathInput(st.defaultRootDir);

      const startupTarget = resolveStartupWorkspacePath(st);

      try {
        if (!startupTarget) {
          if (st.appProjectRoot && !st.startupProjectDir) setStarterModalOpen(true);
          return;
        }
        const opened = await openLocalProjectViaServer(startupTarget);
        if (!canCommit()) return;
        const diskName = opened.meta?.projectName?.trim() || opened.dirName;
        await applyImportedBundleRef.current?.(opened.bundle, opened.meta, {
          requestSeq: reqSeq,
          nextProjectName: diskName,
          skipBackup: true,
          canCommit,
          onCommit: () => commitOpenedProject(opened, diskName, false),
        });
      } catch (err) {
        if (!canCommit()) return;
        const recoveryDir = (err as { dirPath?: string })?.dirPath || startupTarget;
        updateRecoveryBackup(loadLinkedWorkspaceRecoveries(recoveryDir)[0] ?? null);
        setDiskConflictNotice(
          tr(
            `启动加载本地工程失败：${err instanceof Error ? err.message : String(err)}`,
            `Failed to load local project on startup: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      } finally {
        if (active) {
          diskHydratedRef.current = true;
          setLocalFsProbeState('available');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  function cancelBrowserBackupTimer() {
    const timer = browserBackupTimerRef.current;
    if (timer !== null) window.clearTimeout(timer);
    browserBackupTimerRef.current = null;
  }

  // Keep the newest draft until this exact edit is acknowledged. The debounce and exit
  // events submit the same object, so repeated lifecycle events cannot replay a write.
  const pendingDiskDraftRef = useRef<DiskDraft | null>(null);
  const activeDiskSaveRef = useRef<{
    draft: DiskDraft;
    receipt?: MessagePort;
    depth: number;
    usedWorker: boolean;
    keepaliveEligible: boolean;
  } | null>(null);
  const foregroundWritesRef = useRef(0);

  useEffect(() => {
    if (!diskHydratedRef.current || workspaceLoadInProgress() || crashRecoveryBackup) return;
    const generation = workspaceGenRef.current;
    const timer = window.setTimeout(() => {
      if (browserBackupTimerRef.current === timer) browserBackupTimerRef.current = null;
      if (
        workspaceLoadInProgress() ||
        generation !== workspaceGenRef.current ||
        boundWorkspaceRef.current !== linkedLocalDir ||
        crashRecoveryBackupRef.current
      )
        return;
      const draft = pendingDiskDraftRef.current;
      const backupRes = saveWorkspaceSnapshot(projectName, bundle, sidecarMeta, activeScreenId, {
        appProjectRoot,
        linkedDirPath: linkedLocalDir?.dirPath,
        baseDiskRevision: diskRevisionRef.current,
        pendingDiskChanges: linkedLocalDir
          ? draft?.linked === linkedLocalDir ||
            workspaceDiffersFromSnapshot(diskSnapshotRef.current, projectName, bundle, sidecarMeta)
          : undefined,
        runtimeSource: importedRuntimeSourceDir,
      });
      if (draft && draft.linked === linkedLocalDir) draft.backedUp = backupRes.ok;
      if (!linkedLocalDir) {
        setSaveState({ status: backupRes.ok ? 'saved' : 'error', savedAt: backupRes.savedAt });
      }
    }, 300);
    browserBackupTimerRef.current = timer;
    return () => {
      if (browserBackupTimerRef.current === timer) cancelBrowserBackupTimer();
    };
  }, [
    projectName,
    appProjectRoot,
    bundle,
    sidecarMeta,
    activeScreenId,
    linkedLocalDir,
    importedRuntimeSourceDir,
    localFsProbeState,
    crashRecoveryBackup,
  ]);

  function startBoundWrite(draft: DiskDraft, previous?: MessagePort, chainDepth = 1) {
    const { linked, projectName, bundle, meta, delta } = draft;
    const write = delta
      ? submitProjectDelta(linked.dirPath, diskRevisionRef.current, delta, previous, chainDepth)
      : {
          saved: saveLocalProjectViaServer({
            dirPath: linked.dirPath,
            bundle,
            meta: { ...meta, projectName },
            createIfMissing: false,
            expectedRevision: diskRevisionRef.current,
          }),
          receipt: undefined,
          usedWorker: false,
          keepaliveEligible: false,
        };
    activeDiskSaveRef.current = {
      draft,
      receipt: write.receipt,
      depth: write.usedWorker ? chainDepth : 1,
      usedWorker: write.usedWorker,
      keepaliveEligible: write.keepaliveEligible,
    };
    return write.saved;
  }

  function finishBoundWrite(draft: DiskDraft) {
    if (activeDiskSaveRef.current?.draft !== draft) return;
    activeDiskSaveRef.current.receipt?.close();
    activeDiskSaveRef.current = null;
  }

  function queueDiskAutoSave(draft: DiskDraft) {
    const { linked, projectName, bundle, meta, generation } = draft;
    const beforeOpen = !draft.delta;
    const targetDirPath = linked.dirPath;
    const active = activeDiskSaveRef.current;
    const prior = diskSaveChainRef.current;
    if (active?.draft === draft) return prior;
    const run = async (previous?: MessagePort, chainDepth = 1): Promise<DiskAutoSaveResult> => {
      if (generation !== workspaceGenRef.current || boundWorkspaceRef.current !== linked)
        return {
          ok: false,
          error: tr('当前绑定的工程已切换。', 'The bound project has switched.'),
        };
      if (diskConflictRef.current) return { ok: false, error: diskConflictRef.current };
      if (crashRecoveryBackupRef.current) return { ok: false, error: getRecoveryEditBlock() };
      if (activeDiskSaveRef.current?.draft === draft) return { ok: true };
      if (!beforeOpen && pendingDiskDraftRef.current !== draft) return { ok: true };
      if (
        beforeOpen &&
        !workspaceDiffersFromSnapshot(diskSnapshotRef.current, projectName, bundle, meta)
      )
        return { ok: true };
      setSaveState((prev) => ({ ...prev, status: 'saving' }));
      try {
        // The worker serializes the actual writes. Apply their acknowledgements in order too.
        const [, saved] = await Promise.all([prior, startBoundWrite(draft, previous, chainDepth)]);
        if (boundWorkspaceRef.current === linked && generation === workspaceGenRef.current) {
          diskRevisionRef.current = saved.revision;
          diskSnapshotRef.current = { projectName, bundle, meta };
          if (pendingDiskDraftRef.current === draft || beforeOpen) pendingDiskDraftRef.current = null;
          saveBoundBrowserBackup(targetDirPath);
          if (activeDiskSaveRef.current?.draft === draft) {
            setSaveState({ status: 'saved', savedAt: saved.savedAt });
          }
        }
        return { ok: true };
      } catch (err) {
        if (boundWorkspaceRef.current === linked && generation === workspaceGenRef.current) {
          if (isDiskConflict(err)) {
            recordDiskConflict(targetDirPath, err);
          } else {
            // Keep recovery snapshot refresh eligible and retry on the next lifecycle flush.
            draft.backedUp = false;
          }
          setSaveState((prev) => ({ status: 'error', savedAt: prev.savedAt }));
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        finishBoundWrite(draft);
      }
    };
    // Submit before returning from pagehide, even if another worker job is still writing.
    // Explicit operations and browsers without a worker continue on the foreground chain.
    const canHandOff =
      !beforeOpen &&
      !foregroundWritesRef.current &&
      (!active || (active.draft.linked === linked && active.receipt));
    const nextDepth = canHandOff && active?.receipt ? active.depth + 1 : 1;
    const savedToDisk = canHandOff ? run(active?.receipt, nextDepth) : prior.then(() => run());
    diskSaveChainRef.current = savedToDisk;
    return savedToDisk;
  }

  function cancelDiskAutoSaveTimer() {
    const timer = diskAutoSaveTimerRef.current;
    if (timer !== null) window.clearTimeout(timer);
    diskAutoSaveTimerRef.current = null;
  }

  useEffect(() => {
    if (suppressNextDiskAutoSaveRef.current) {
      suppressNextDiskAutoSaveRef.current = false;
      pendingDiskDraftRef.current = null;
      return;
    }
    if (
      !diskHydratedRef.current ||
      !linkedLocalDir ||
      diskConflictNotice ||
      crashRecoveryBackup ||
      localDirectoryOpenRef.current === switchRequestSeq.current
    )
      return;
    const base = diskSnapshotRef.current;
    if (!base) return;
    // Project and compare archives during editing, never on the pagehide critical path.
    const snapshot = { projectName, bundle, meta: sidecarMeta };
    const active = activeDiskSaveRef.current?.draft;
    let delta: ProjectDelta;
    try {
      delta = prepareProjectDelta(
        base,
        snapshot,
        active?.linked === linkedLocalDir ? active.delta : undefined,
      );
    } catch (error) {
      pendingDiskDraftRef.current = null;
      console.warn('[UI Studio] Failed to prepare a local save:', error);
      setSaveState((prev) => ({ status: 'error', savedAt: prev.savedAt }));
      return;
    }
    if (!delta.upsertEntries.length && !delta.deletePaths.length) {
      pendingDiskDraftRef.current = null;
      return;
    }
    const draft = { ...snapshot, linked: linkedLocalDir, generation: workspaceGenRef.current, delta };
    pendingDiskDraftRef.current = draft;
    const timer = window.setTimeout(() => {
      diskAutoSaveTimerRef.current = null;
      void queueDiskAutoSave(draft);
    }, 350);
    diskAutoSaveTimerRef.current = timer;
    return () => {
      if (diskAutoSaveTimerRef.current === timer) cancelDiskAutoSaveTimer();
    };
  }, [
    projectName,
    bundle,
    sidecarMeta,
    linkedLocalDir,
    localFsProbeState,
    diskConflictNotice,
    crashRecoveryBackup,
  ]);

  const appProjectRootRef = useRef(appProjectRoot);
  appProjectRootRef.current = appProjectRoot;

  useEffect(() => {
    const flushPendingPersistence = (event?: Event) => {
      if (!diskHydratedRef.current || workspaceLoadInProgress() || crashRecoveryBackupRef.current) {
        return;
      }
      const curName = projectNameRef.current;
      const curBundle = bundleRef.current;
      const curMeta = sidecarMetaRef.current;
      const curScreen = activeScreenIdRef.current;
      const curLinked = boundWorkspaceRef.current;
      const curAppRoot = appProjectRootRef.current;
      const curRuntimeSource = importedRuntimeSourceDirRef.current;

      const draft = pendingDiskDraftRef.current;
      const workerActive = isBackgroundSaveWorkerActive();
      const oversizedWithoutWorker = Boolean(
        curLinked &&
          !workerActive &&
          draft?.linked === curLinked &&
          draft.delta &&
          measureProjectDeltaRequestBytes(curLinked.dirPath, diskRevisionRef.current, draft.delta) >
            KEEPALIVE_SAFE_LIMIT_BYTES,
      );
      if (draft && draft.linked === curLinked && !diskConflictRef.current) {
        cancelDiskAutoSaveTimer();
        void queueDiskAutoSave(draft);
      }
      const activeAfterFlush = activeDiskSaveRef.current;
      const unbackgroundedOversized =
        oversizedWithoutWorker ||
        Boolean(
          curLinked &&
            activeAfterFlush &&
            activeAfterFlush.draft.linked === curLinked &&
            !activeAfterFlush.usedWorker &&
            !activeAfterFlush.keepaliveEligible,
        );
      const foregroundWriteBlocked = Boolean(
        curLinked && foregroundWritesRef.current > 0 && draft?.linked === curLinked,
      );
      if (unbackgroundedOversized) {
        setSaveState((prev) => ({ status: 'error', savedAt: prev.savedAt }));
        setExportNotice({
          kind: 'error',
          message: tr(
            '后台保存服务不可用且本次增量超过 60 KiB：请等待前台保存完成，否则下次打开将从浏览器恢复快照校验。',
            'Background save worker is unavailable for this >60 KiB change: wait for foreground save to finish, or verify the recovery snapshot on next open.',
          ),
        });
      }
      if (event?.type === 'beforeunload' && (unbackgroundedOversized || foregroundWriteBlocked)) {
        event.preventDefault();
        (event as BeforeUnloadEvent).returnValue = '';
      }
      const hadPendingBackup = browserBackupTimerRef.current !== null;
      if (
        !hadPendingBackup &&
        !unbackgroundedOversized &&
        !foregroundWriteBlocked &&
        draft?.backedUp &&
        draft.linked === curLinked
      )
        return;
      const hasUnsavedDiskChanges = Boolean(
        curLinked &&
          (draft?.linked === curLinked ||
            unbackgroundedOversized ||
            workspaceDiffersFromSnapshot(diskSnapshotRef.current, curName, curBundle, curMeta)),
      );
      if (hadPendingBackup) {
        cancelBrowserBackupTimer();
      }
      if (hadPendingBackup || hasUnsavedDiskChanges) {
        const backupRes = saveWorkspaceSnapshot(curName, curBundle, curMeta, curScreen, {
          appProjectRoot: curAppRoot,
          linkedDirPath: curLinked?.dirPath,
          baseDiskRevision: diskRevisionRef.current,
          pendingDiskChanges: curLinked ? hasUnsavedDiskChanges : undefined,
          runtimeSource: curRuntimeSource,
        });
        if (draft && draft.linked === curLinked) draft.backedUp = backupRes.ok;
        if (!backupRes.ok) {
          console.warn('[UI Studio] Failed to flush browser recovery snapshot on exit.');
          setSaveState((prev) => ({ status: 'error', savedAt: prev.savedAt }));
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPendingPersistence();
    };
    const onPageHide = (event: PageTransitionEvent) => flushPendingPersistence(event);
    const onBeforeUnload = (event: BeforeUnloadEvent) => flushPendingPersistence(event);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const formatBindingValueForNode = useCallback(
    (
      nodePath: string,
      fieldPath: string,
      rawValue: string,
      metaOverride?: StudioSidecarMeta,
    ): string =>
      formatBindingValue({ nodePath, fieldPath }, rawValue, metaOverride ?? sidecarMetaRef.current),
    [],
  );

  const replaySimVariablesOnScreen = useCallback(
    async (
      bridge: StudioWasmBridge,
      targetBundle: JsonUiPackageBundle,
      screenId: string,
      seedPeerLabels = true,
      metaOverride?: StudioSidecarMeta,
      ignoreActiveSims = false,
      signal?: AbortSignal,
      isCancelled?: () => boolean,
      requireSuccessfulWrites = false,
    ) => {
      const activeSims = ignoreActiveSims ? {} : appliedSimVariablesRef.current;
      const meta = metaOverride ?? sidecarMetaRef.current;
      const all = bridge.listBindingsForBundle(targetBundle, meta.canvasResolution);
      if (all.length === 0) return;

      const labelDefaults = getPreviewLabelDefaults(all, meta.bindingFormats, seedPeerLabels);
      if (Object.keys(activeSims).length === 0 && labelDefaults.size === 0) return;

      // Replay the active screen first. Set dropdown options before their selection.
      const ordered = [...all].sort(
        (a, b) =>
          Number(b.screenId === screenId) - Number(a.screenId === screenId) ||
          Number(b.fieldPath === 'dropdownProps.options') -
            Number(a.fieldPath === 'dropdownProps.options'),
      );
      for (const b of ordered) {
        signal?.throwIfAborted();
        if (isCancelled?.()) return;
        const simulated = getAppliedBindingValue(b, activeSims);
        if (simulated === undefined) {
          const preview =
            b.fieldPath === 'labelProps.text' ? labelDefaults.get(b.nodePath) : undefined;
          if (preview !== undefined) {
            await writePreviewBinding(
              bridge,
              b,
              formatBindingValue(b, preview, meta),
              signal,
              isCancelled,
            );
          }
          continue;
        }
        try {
          const delivered = formatBindingValue(b, simulated, meta);
          await bridge.setBinding(b.nodePath, b.storeKey, delivered, b.fieldPath, isCancelled);
        } catch (error) {
          signal?.throwIfAborted();
          if (requireSuccessfulWrites && !isCancelled?.()) throw error;
          // Unmounted dynamic screen nodes will receive this value upon mount
        }
      }
    },
    [],
  );

  const leaveLivePlay = useCallback(
    async (bridge: StudioWasmBridge): Promise<void> => {
      const generation = ++wasmSyncGenRef.current;
      const activeScreenId = activeScreenIdRef.current;
      await bridge.stopScreenFlow();
      const isCurrent = () => generation === wasmSyncGenRef.current && bridge === bridgeRef.current;
      if (isCurrent()) {
        await bridge.mountScreen(activeScreenId);
        if (isCurrent()) {
          await replaySimVariablesOnScreen(bridge, bundleRef.current, activeScreenId);
          const restoredFrames = await bridge.queryFrames();
          if (isCurrent()) {
            framesRef.current = restoredFrames;
            setFrames(restoredFrames);
          }
        }
      }
    },
    [replaySimVariablesOnScreen],
  );

  const syncBundleToWasm = useCallback(
    async (nextBundle: JsonUiPackageBundle, targetScreenId?: string): Promise<boolean> => {
      const bridge = bridgeRef.current;
      if (!bridge) {
        setTransientBoxes(new Map());
        return true;
      }
      const gen = ++wasmSyncGenRef.current;
      try {
        let nextFrames: WasmResolvedFrame[];
        const resolvedScreenId = targetScreenId ?? activeScreenIdRef.current;
        if (targetScreenId) {
          // Reload package cleanly when screens/assets may have been added, deleted, or renamed
          await bridge.loadBundle(nextBundle);
          nextFrames = await bridge.mountScreen(targetScreenId);
        } else {
          nextFrames = await bridge.updateBundle(nextBundle);
        }
        await replaySimVariablesOnScreen(bridge, nextBundle, resolvedScreenId);
        nextFrames = await bridge.queryFrames();
        if (gen === wasmSyncGenRef.current) {
          setFrames(nextFrames);
          setMetrics({ ...bridge.metrics });
          setKernelError('');
        }
        return true;
      } catch (err) {
        if (gen === wasmSyncGenRef.current) {
          setKernelError(err instanceof Error ? err.message : String(err));
        }
        return false;
      } finally {
        if (!sessionRef.current) {
          setTransientBoxes(new Map());
        }
      }
    },
    [replaySimVariablesOnScreen],
  );

  const flushLiveSyncToWasm = useCallback(async () => {
    if (liveSyncInFlightRef.current) return;
    const pending = liveSyncPendingBundleRef.current;
    if (!pending) return;
    liveSyncPendingBundleRef.current = null;
    liveSyncInFlightRef.current = true;
    try {
      const bridge = bridgeRef.current;
      if (bridge) {
        const nextFrames = await bridge.updateBundle(pending);
        await replaySimVariablesOnScreen(bridge, pending, activeScreenIdRef.current);
        if (sessionRef.current) {
          setFrames(nextFrames);
          setMetrics({ ...bridge.metrics });
        }
      }
    } catch {
      // Transient preview update errors are resolved on final pointerup sync
    } finally {
      liveSyncInFlightRef.current = false;
      if (liveSyncPendingBundleRef.current && sessionRef.current) {
        void flushLiveSyncToWasm();
      }
    }
  }, [replaySimVariablesOnScreen]);

  const scheduleLiveWasmSync = useCallback(
    (candidateBundle: JsonUiPackageBundle) => {
      liveSyncPendingBundleRef.current = candidateBundle;
      if (liveSyncTimerRef.current !== null) return;
      liveSyncTimerRef.current = window.setTimeout(() => {
        liveSyncTimerRef.current = null;
        void flushLiveSyncToWasm();
      }, 40);
    },
    [flushLiveSyncToWasm],
  );

  const cancelPendingLiveWasmSync = useCallback(() => {
    if (liveSyncTimerRef.current !== null) {
      window.clearTimeout(liveSyncTimerRef.current);
      liveSyncTimerRef.current = null;
    }
    liveSyncPendingBundleRef.current = null;
  }, []);

  const commitBundleTransform = useCallback(
    (
      transform: (latestBundle: JsonUiPackageBundle) => JsonUiPackageBundle,
      targetScreenId?: string,
      metaUpdater?: (latestMeta: StudioSidecarMeta) => StudioSidecarMeta,
      options?: { label?: LocalizedText | string; coalesceKey?: string },
    ) => {
      if (workspaceLoadInProgress()) return;
      if (crashRecoveryBackupRef.current) {
        setKernelError(getRecoveryEditBlock());
        return;
      }
      if (importedRuntimeSourceDirRef.current) {
        setKernelError(
          tr(
            '当前工程来自只读 Runtime 目录（不可直接修改），请点击顶部「另存为本地完整工程目录」解锁编辑。',
            'This project is opened from a read-only Runtime directory. Click "Save As Full Local Project Directory" in the top banner to unlock editing.',
          ),
        );
        return;
      }
      const prev = historyRef.current;
      const latestEntry = prev.stack[prev.index];
      const nextBundle = transform(latestEntry.bundle);
      const nextMeta = metaUpdater ? metaUpdater(latestEntry.meta) : latestEntry.meta;
      const nextScreenId = targetScreenId ?? activeScreenIdRef.current;
      if (
        areBundlesEqual(nextBundle, latestEntry.bundle) &&
        nextMeta === latestEntry.meta &&
        nextScreenId === latestEntry.activeScreenId
      ) {
        return;
      }

      const now = Date.now();
      const canCoalesce =
        Boolean(options?.coalesceKey) &&
        prev.index > 0 &&
        prev.index === prev.stack.length - 1 &&
        latestEntry.coalesceKey === options?.coalesceKey &&
        now - latestEntry.timestamp < 600;

      const nextEntry: HistoryEntry = {
        bundle: nextBundle,
        meta: nextMeta,
        activeScreenId: nextScreenId,
        label: options?.label ?? latestEntry.label ?? bi('修改属性', 'Edit property'),
        timestamp: now,
        coalesceKey: options?.coalesceKey,
      };

      let nextState: { stack: HistoryEntry[]; index: number };
      if (canCoalesce) {
        const replaced = [...prev.stack];
        replaced[prev.index] = nextEntry;
        nextState = { stack: replaced, index: prev.index };
      } else {
        const sliced = prev.stack.slice(0, prev.index + 1);
        const appended = [...sliced, nextEntry];
        const capped =
          appended.length > MAX_HISTORY_STEPS
            ? appended.slice(appended.length - MAX_HISTORY_STEPS)
            : appended;
        nextState = { stack: capped, index: capped.length - 1 };
      }

      historyRef.current = nextState;
      bundleRef.current = nextBundle;
      sidecarMetaRef.current = nextMeta;
      setHistoryState(nextState);
      if (targetScreenId && targetScreenId !== activeScreenIdRef.current) {
        setActiveScreenId(targetScreenId);
      }
      void syncBundleToWasm(nextBundle, targetScreenId);
    },
    [setActiveScreenId, syncBundleToWasm, workspaceLoadInProgress],
  );

  const commitBundleChange = useCallback(
    (
      nextBundle: JsonUiPackageBundle,
      targetScreenId?: string,
      metaUpdater?: (latestMeta: StudioSidecarMeta) => StudioSidecarMeta,
      options?: { label?: LocalizedText | string; coalesceKey?: string },
    ) => {
      commitBundleTransform(() => nextBundle, targetScreenId, metaUpdater, options);
    },
    [commitBundleTransform],
  );

  const editScreen = useCallback(
    <Result extends { bundle: JsonUiPackageBundle }>(
      source: JsonUiPackageBundle,
      path: string,
      edit: (screenBundle: JsonUiPackageBundle) => Result,
      resolution = sidecarMetaRef.current.canvasResolution,
    ): Result | undefined => {
      const screenId = path.split('/').filter(Boolean)[0];
      try {
        const draft = createResolvedScreenDraft(source, screenId, resolution);
        if (!draft)
          throw new Error(
            `Screen '${screenId}' has no active definition at this canvas resolution.`,
          );
        const result = edit(draft.bundle);
        return { ...result, bundle: draft.commit(result.bundle) };
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
        return undefined;
      }
    },
    [],
  );

  const commitScreenTransform = useCallback(
    (
      path: string,
      transform: (screenBundle: JsonUiPackageBundle) => JsonUiPackageBundle,
      metaUpdater?: (latestMeta: StudioSidecarMeta) => StudioSidecarMeta,
      options?: { label?: LocalizedText | string; coalesceKey?: string },
    ) => {
      const resolution = sidecarMetaRef.current.canvasResolution;
      const key = options?.coalesceKey;
      let edited = false;
      commitBundleTransform(
        (latest) => {
          const result = editScreen(
            latest,
            path,
            (screenBundle) => ({ bundle: transform(screenBundle) }),
            resolution,
          );
          edited = Boolean(result);
          return result?.bundle ?? latest;
        },
        undefined,
        metaUpdater && ((meta) => (edited ? metaUpdater(meta) : meta)),
        key
          ? {
              ...options,
              coalesceKey: `${resolution.width}x${resolution.height}@${resolution.density}:${key}`,
            }
          : options,
      );
    },
    [commitBundleTransform, editScreen],
  );

  const replaceHistoryWithSnapshot = useCallback(
    (
      nextBundle: JsonUiPackageBundle,
      nextMeta: StudioSidecarMeta,
      nextScreenId: string,
      label: LocalizedText | string = bi('打开/重置工程', 'Open / Reset Project'),
    ) => {
      clearSimVariablesState();
      const nextState = {
        stack: [
          {
            bundle: nextBundle,
            meta: nextMeta,
            activeScreenId: nextScreenId,
            label,
            timestamp: Date.now(),
          },
        ],
        index: 0,
      };
      historyRef.current = nextState;
      bundleRef.current = nextBundle;
      sidecarMetaRef.current = nextMeta;
      setHistoryState(nextState);
      setActiveScreenId(nextScreenId);
    },
    [clearSimVariablesState, setActiveScreenId],
  );

  const stageWasmCanvas = useCallback(
    async (
      nextBundle: JsonUiPackageBundle,
      nextMeta: StudioSidecarMeta,
      preferredScreenId: string,
      {
        ignoreActiveSims = false,
        fallbackToLoadedScreen = false,
        authoredDefaultsOnly = false,
        signal,
      }: {
        ignoreActiveSims?: boolean;
        fallbackToLoadedScreen?: boolean;
        authoredDefaultsOnly?: boolean;
        signal?: AbortSignal;
      } = {},
    ) => {
      signal?.throwIfAborted();
      const surface = document.createElement('div');
      surface.style.cssText = 'position: fixed; top: 0; left: -10000px; visibility: hidden';
      const canvas = surface.appendChild(document.createElement('canvas'));
      document.body.append(surface);
      let stagedBridge: StudioWasmBridge | undefined;
      const prepared = (async () => {
        const { width, height, density } = nextMeta.canvasResolution;
        const { bridge, screenId, visualDocument } = await createWasmAtResolution(
          canvas,
          width,
          height,
          density,
          nextBundle,
          preferredScreenId,
          {
            metaOverride: nextMeta,
            fallbackToLoadedScreen,
            seedPreviewBindings: !authoredDefaultsOnly,
            signal,
          },
        );
        stagedBridge = bridge;
        signal?.throwIfAborted();
        if (!authoredDefaultsOnly) {
          await replaySimVariablesOnScreen(
            bridge,
            nextBundle,
            screenId ?? '',
            true,
            nextMeta,
            ignoreActiveSims,
            signal,
          );
        }
        signal?.throwIfAborted();
        return { bridge, screenId, visualDocument, frames: await bridge.queryFrames() };
      })();

      const discard = async () => {
        surface.remove();
        // Module initialization and Asyncify may finish after the RPC has cancelled.
        // Shut down in isolation after preparation settles, without holding the Agent queue.
        const shutdown = prepared.catch(() => undefined).then(() => stagedBridge?.shutdown());
        try {
          await waitForWasm(shutdown, signal);
        } catch (error) {
          if (!signal?.aborted) throw error;
        }
      };

      try {
        const { bridge, screenId, visualDocument, frames } = await waitForWasm(prepared, signal);
        return {
          frames,
          screenId,
          visualDocument,
          mountScreen: (id: string, operationSignal = signal) => {
            operationSignal?.throwIfAborted();
            return waitForWasm(bridge.mountScreen(id), operationSignal);
          },
          captureScreenshot: async (shape: 'rect' | 'circle', operationSignal = signal) =>
            (await captureStudioWasmScreenshot(bridge, shape, undefined, operationSignal))
              ?.screenshotPngBase64,
          discard,
          activate: (keepMode = false) => {
            signal?.throwIfAborted();
            const host = canvasHostRef.current;
            if (!host) throw new Error('Studio canvas is unavailable');
            const previousBridge = bridgeRef.current;
            canvas.className = 'wasm-canvas';
            host.replaceChildren(canvas);
            canvas.id = 'canvas';
            surface.remove();
            canvasRef.current = canvas;
            bridgeRef.current = bridge;
            ++wasmSyncGenRef.current;
            const leave = leaveLivePlayRef.current;
            leaveLivePlayRef.current = null;
            void leave?.();
            if (!keepMode) {
              modeRef.current = 'design';
              setMode('design');
            }
            void previousBridge?.shutdown();
          },
        };
      } catch (err) {
        await discard();
        throw err;
      }
    },
    [createWasmAtResolution, replaySimVariablesOnScreen],
  );

  const handleChangeResolution = useCallback(
    async (width: number, height: number, shape: 'rect' | 'circle') => {
      if (workspaceEditsBlocked()) return;
      const cleanW = Math.max(120, Math.min(2048, Math.round(width)));
      const cleanH = Math.max(120, Math.min(2048, Math.round(height)));
      const history = historyRef.current;
      const { bundle, meta } = history.stack[history.index];
      const nextMeta = {
        ...meta,
        canvasResolution: { width: cleanW, height: cleanH, density: meta.canvasResolution.density },
        screenShape: shape,
      };
      const generation = ++screenSwitchGenerationRef.current;
      const syncGeneration = wasmSyncGenRef.current;
      const isCurrent = () =>
        screenSwitchGenerationRef.current === generation &&
        wasmSyncGenRef.current === syncGeneration &&
        historyRef.current === history;
      let staged: Awaited<ReturnType<typeof stageWasmCanvas>> | undefined;
      try {
        staged = await stageWasmCanvas(bundle, nextMeta, activeScreenIdRef.current, {
          fallbackToLoadedScreen: true,
        });
        if (!isCurrent() || workspaceEditsBlocked()) return;
        const { screenId, frames: nextFrames } = staged;
        if (!screenId || !canvasHostRef.current) {
          throw new Error('No mountable screen or Studio canvas at the requested resolution.');
        }
        const screenPath = `/${screenId}`;
        const availablePaths = new Set(nextFrames.map(({ path }) => path));
        const selection = selectedPathsRef.current.filter(
          (path) =>
            (path === screenPath || path.startsWith(`${screenPath}/`)) && availablePaths.has(path),
        );
        commitScreenSelection(screenId, selection.length ? selection : [screenPath]);
        setSidecarMeta(nextMeta);
        staged.activate(true);
        staged = undefined;
        framesRef.current = nextFrames;
        setFrames(nextFrames);
        if (bridgeRef.current) setMetrics({ ...bridgeRef.current.metrics });
        kernelStatusRef.current = 'ready';
        setKernelStatus('ready');
        setKernelError('');
        setResolutionNotice(
          tr(
            `已切换为 ${cleanW}×${cleanH}${shape === 'circle' ? ' 圆屏' : ''}（全工程所有页面共用此尺寸）`,
            `Switched to ${cleanW}×${cleanH}${shape === 'circle' ? ' Round' : ''} (shared by all screens in this project)`,
          ),
        );
        setViewport({
          panX: 0,
          panY: 0,
          zoom: computeAutoFitZoom(cleanW, cleanH, viewportRef.current),
        });
      } catch (error) {
        if (isCurrent()) setKernelError(error instanceof Error ? error.message : String(error));
      } finally {
        await staged?.discard();
      }
    },
    [commitScreenSelection, setSidecarMeta, stageWasmCanvas, workspaceEditsBlocked],
  );

  const restoreHistoryEntry = useCallback(
    async (
      prevEntry: HistoryEntry,
      targetIdx: number,
      {
        isAgentRequest,
        isCancelled,
        signal,
        onCommit,
      }: {
        isAgentRequest: boolean;
        isCancelled: () => boolean;
        signal?: AbortSignal;
        onCommit?: (steps: number) => void;
      },
    ): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> => {
      const previousBridge = bridgeRef.current;
      const hadHealthyBridge = Boolean(previousBridge);
      const hadReadyBridge = hadHealthyBridge && kernelStatusRef.current === 'ready';
      if (isCancelled()) return { ok: false, cancelled: true };
      if (isAgentRequest && !hadReadyBridge) {
        return { ok: false, error: 'LVGL WASM kernel is unavailable while restoring history.' };
      }
      const prev = historyRef.current;
      const targetEntry = prev.stack[targetIdx];
      const resolvedScreenId =
        chooseStudioScreenId(
          targetEntry.bundle,
          targetEntry.meta.canvasResolution,
          targetEntry.activeScreenId,
        ) ?? activeScreenIdRef.current;

      // Only restore projectName when the traversed history range contains an explicit transactional rename;
      // manual top-bar renames update the current project name outside history steps and must not be clobbered.
      const rangeStart = Math.min(prev.index, targetIdx) + 1;
      const rangeEnd = Math.max(prev.index, targetIdx);
      const crossedRenameEntries: HistoryEntry[] = [];
      for (let i = rangeStart; i <= rangeEnd; i++) {
        if (prev.stack[i]?.renamedProject) {
          crossedRenameEntries.push(prev.stack[i]);
        }
      }
      const crossedRenameStep = crossedRenameEntries.length > 0;

      const prevProjectName = projectNameRef.current;
      const prevManualProjectName = manualProjectNameRef.current;
      const prevActiveScreenId = activeScreenIdRef.current;
      const prevSelectedPaths = selectedPathsRef.current;
      const prevSidecarMeta = sidecarMetaRef.current;
      const prevMode = modeRef.current;
      const prevSimVariables = appliedSimVariablesRef.current;

      const hasManualRenameOverride =
        (prevManualProjectName !== null && prevProjectName === prevManualProjectName) ||
        (Boolean(prevEntry.meta.projectName) && prevProjectName !== prevEntry.meta.projectName);
      // When jumping across Agent rename transactions, preserve manual top-bar renames that
      // occurred between history steps (including across multi-step undo/redo).
      let resolvedProjectName = prevProjectName;
      let nextManualProjectName = prevManualProjectName;
      if (crossedRenameStep) {
        if (targetIdx < prev.index) {
          if (!hasManualRenameOverride) {
            const manualBoundary = [...crossedRenameEntries]
              .reverse()
              .find((entry) => entry.projectNameBeforeWasManual && entry.projectNameBefore);
            if (manualBoundary?.projectNameBefore) {
              resolvedProjectName = manualBoundary.projectNameBefore;
              nextManualProjectName = manualBoundary.projectNameBefore;
            } else {
              const fallbackBefore =
                crossedRenameEntries[0]?.projectNameBefore || targetEntry.meta.projectName;
              if (fallbackBefore) resolvedProjectName = fallbackBefore;
            }
          }
        } else {
          let manualOverride = hasManualRenameOverride;
          for (const entry of crossedRenameEntries) {
            if (
              manualOverride &&
              (!entry.projectNameBeforeWasManual || entry.projectNameBefore !== resolvedProjectName)
            )
              continue;
            const nameAfter = entry.projectNameAfter || entry.meta.projectName;
            if (!nameAfter) continue;
            resolvedProjectName = nameAfter;
            if (manualOverride) {
              manualOverride = false;
              nextManualProjectName = null;
            }
          }
        }
      }
      const effectiveTargetMeta: StudioSidecarMeta =
        resolvedProjectName !== targetEntry.meta.projectName
          ? { ...targetEntry.meta, projectName: resolvedProjectName }
          : targetEntry.meta;
      const nextStack =
        effectiveTargetMeta !== targetEntry.meta
          ? prev.stack.map((entry, i) =>
              i === targetIdx ? { ...entry, meta: effectiveTargetMeta } : entry,
            )
          : prev.stack;

      const nextSelected = (() => {
        const screen = resolveStudioAsset(
          targetEntry.bundle,
          'viewScreen',
          resolvedScreenId,
          effectiveTargetMeta.canvasResolution,
          { omitAmbiguous: true },
        );
        const scopedBundle = screen ? { files: { screen: screen.asset } } : targetEntry.bundle;
        const valid = prevSelectedPaths.filter((p) => {
          const seg0 = p.split('/').filter(Boolean)[0];
          return seg0 === resolvedScreenId && Boolean(findNodeInBundle(scopedBundle, p));
        });
        return valid.length > 0 ? valid : [`/${resolvedScreenId}`];
      })();

      const nextState = { stack: nextStack, index: targetIdx };
      const commitHistory = () => {
        historyRef.current = nextState;
        bundleRef.current = targetEntry.bundle;
        sidecarMetaRef.current = effectiveTargetMeta;
        manualProjectNameRef.current = nextManualProjectName;
        onCommit?.(Math.abs(targetIdx - prev.index));
        setHistoryState(nextState);
        if (resolvedProjectName !== prevProjectName) {
          projectNameRef.current = resolvedProjectName;
          setProjectName(resolvedProjectName);
        }
        if (resolvedScreenId !== prevActiveScreenId) {
          setActiveScreenId(resolvedScreenId);
        }
        selectedPathsRef.current = nextSelected;
        layerSelectionAnchorRef.current = nextSelected[0] ?? null;
        setSelectedPaths(nextSelected);
      };

      const resChanged =
        prevEntry.meta.canvasResolution.width !== effectiveTargetMeta.canvasResolution.width ||
        prevEntry.meta.canvasResolution.height !== effectiveTargetMeta.canvasResolution.height ||
        prevEntry.meta.canvasResolution.density !== effectiveTargetMeta.canvasResolution.density;

      if (isAgentRequest || (resChanged && hadReadyBridge)) {
        // Keep the working runtime and history together during a potentially failing WASM boot.
        let staged: Awaited<ReturnType<typeof stageWasmCanvas>> | undefined;
        try {
          staged = await stageWasmCanvas(
            targetEntry.bundle,
            effectiveTargetMeta,
            resolvedScreenId,
            { signal },
          );
          if (isCancelled()) return { ok: false, cancelled: true };
          if (
            historyRef.current !== prev ||
            bridgeRef.current !== previousBridge ||
            kernelStatusRef.current !== 'ready' ||
            modeRef.current !== prevMode ||
            activeScreenIdRef.current !== prevActiveScreenId ||
            selectedPathsRef.current !== prevSelectedPaths ||
            projectNameRef.current !== prevProjectName ||
            appliedSimVariablesRef.current !== prevSimVariables ||
            sessionRef.current !== null
          ) {
            return {
              ok: false,
              error: 'The workspace changed while validating the history entry.',
            };
          }
          staged.activate(!isAgentRequest);
          const restoredFrames = staged.frames;
          staged = undefined;
          commitHistory();
          framesRef.current = restoredFrames;
          setFrames(restoredFrames);
          if (bridgeRef.current) setMetrics({ ...bridgeRef.current.metrics });
          setKernelError('');
          return { ok: true };
        } catch (err) {
          if (isCancelled()) return { ok: false, cancelled: true };
          const error = err instanceof Error ? err.message : String(err);
          if (!isAgentRequest && bridgeRef.current === previousBridge) setKernelError(error);
          return { ok: false, error };
        } finally {
          if (staged) await staged.discard();
        }
      }

      commitHistory();

      if (!hadReadyBridge && !resChanged) {
        framesRef.current = [];
        setFrames([]);
        if (kernelStatusRef.current === 'booting') {
          // The in-flight boot may still be loading the pre-undo snapshot.
          const pendingBoot = wasmBootChainRef.current;
          void pendingBoot.then(
            () => {
              if (wasmBootChainRef.current === pendingBoot && kernelStatusRef.current === 'ready') {
                const { stack, index } = historyRef.current;
                return syncBundleToWasm(stack[index].bundle, activeScreenIdRef.current);
              }
            },
            () => undefined,
          );
        }
        return { ok: true };
      }

      const rollbackUiState = () => {
        historyRef.current = prev;
        bundleRef.current = prevEntry.bundle;
        sidecarMetaRef.current = prevSidecarMeta;
        manualProjectNameRef.current = prevManualProjectName;
        setHistoryState(prev);
        if (projectNameRef.current !== prevProjectName) {
          projectNameRef.current = prevProjectName;
          setProjectName(prevProjectName);
        }
        if (activeScreenIdRef.current !== prevActiveScreenId) {
          setActiveScreenId(prevActiveScreenId);
        }
        selectedPathsRef.current = prevSelectedPaths;
        layerSelectionAnchorRef.current = prevSelectedPaths[0] ?? null;
        setSelectedPaths(prevSelectedPaths);
      };

      try {
        if (resChanged) {
          await bootWasmAtResolution(
            effectiveTargetMeta.canvasResolution.width,
            effectiveTargetMeta.canvasResolution.height,
            effectiveTargetMeta.canvasResolution.density,
            targetEntry.bundle,
            resolvedScreenId,
            { rethrow: true, metaOverride: effectiveTargetMeta },
          );
          // Reconcile if user committed edits (e.g. creating a screen) while WASM was asynchronously rebooting
          const latestHist = historyRef.current;
          const latestEntry = latestHist.stack[latestHist.index];
          const latestMeta = sidecarMetaRef.current;
          const latestScreenId = activeScreenIdRef.current;
          const activeBridge = bridgeRef.current;
          if (latestHist !== nextState && latestEntry) {
            const latestResChanged =
              latestMeta.canvasResolution.width !== effectiveTargetMeta.canvasResolution.width ||
              latestMeta.canvasResolution.height !== effectiveTargetMeta.canvasResolution.height ||
              latestMeta.canvasResolution.density !== effectiveTargetMeta.canvasResolution.density;
            if (latestResChanged) {
              await bootWasmAtResolution(
                latestMeta.canvasResolution.width,
                latestMeta.canvasResolution.height,
                latestMeta.canvasResolution.density,
                latestEntry.bundle,
                latestScreenId,
                { rethrow: true, metaOverride: latestMeta },
              );
            } else if (activeBridge) {
              await activeBridge.loadBundle(latestEntry.bundle);
              await activeBridge.mountScreen(latestScreenId);
            }
            const reconciledBridge = bridgeRef.current;
            if (reconciledBridge) {
              await replaySimVariablesOnScreen(
                reconciledBridge,
                latestEntry.bundle,
                latestScreenId,
                true,
                latestMeta,
              );
              const fresh = await reconciledBridge.queryFrames();
              framesRef.current = fresh;
              setFrames(fresh);
            }
          } else if (activeBridge) {
            await replaySimVariablesOnScreen(
              activeBridge,
              targetEntry.bundle,
              resolvedScreenId,
              true,
              effectiveTargetMeta,
            );
            const fresh = await activeBridge.queryFrames();
            framesRef.current = fresh;
            setFrames(fresh);
          }
        } else {
          // Full bundle load + mount on history restore ensures stale LVGL runtime states
          // (such as hidden flags or previously formatted binding text) never survive undo/redo.
          const activeBridge = bridgeRef.current;
          if (!activeBridge) {
            throw new Error('LVGL WASM kernel is unavailable while restoring history snapshot.');
          }
          let restoredFrames: WasmResolvedFrame[];
          if (modeRef.current === 'interactive') {
            const prevFlowId =
              listScreenFlowsInBundle(prevEntry.bundle, prevSidecarMeta.canvasResolution)[0]?.flow
                .id ?? '';
            const activeFlowId =
              listScreenFlowsInBundle(targetEntry.bundle, effectiveTargetMeta.canvasResolution)[0]
                ?.flow.id ?? '';
            const formatsChanged =
              JSON.stringify(prevSidecarMeta.bindingFormats ?? {}) !==
              JSON.stringify(effectiveTargetMeta.bindingFormats ?? {});
            const collectHiddenSig = (b: JsonUiPackageBundle) => {
              const out: string[] = [];
              const walk = (n: JsonUiNode | undefined, p: string) => {
                if (!n || typeof n !== 'object') return;
                if (n.commonProps?.hidden === true) out.push(p);
                if (n.overrides) {
                  for (const [k, ov] of Object.entries(n.overrides)) {
                    if (
                      ov &&
                      typeof ov === 'object' &&
                      (ov as { commonProps?: { hidden?: boolean } }).commonProps?.hidden === true
                    ) {
                      out.push(`${p}#${k}`);
                    }
                  }
                }
                for (const ch of n.children ?? []) {
                  if (ch?.id) walk(ch, `${p}/${ch.id}`);
                }
              };
              for (const { screen } of listScreensInBundle(b)) {
                walk((screen.node as JsonUiNode | undefined) ?? screen, `/${screen.id}`);
              }
              return out.sort().join('|');
            };
            const hiddenChanged =
              collectHiddenSig(prevEntry.bundle) !== collectHiddenSig(targetEntry.bundle);
            const canPreserveLiveFlowState =
              Boolean(activeFlowId) &&
              activeFlowId === prevFlowId &&
              resolvedScreenId === prevActiveScreenId &&
              !formatsChanged &&
              !hiddenChanged;

            if (canPreserveLiveFlowState) {
              // Preserve the active screenFlow and current Live Play screen (e.g. /scene_settings)
              await activeBridge.updateBundle(targetEntry.bundle);
              await replaySimVariablesOnScreen(
                activeBridge,
                targetEntry.bundle,
                resolvedScreenId,
                true,
                effectiveTargetMeta,
              );
              restoredFrames = await activeBridge.queryFrames();
            } else if (activeFlowId) {
              restoredFrames = await activeBridge.loadBundle(targetEntry.bundle);
              restoredFrames = await activeBridge.startScreenFlow(activeFlowId);
              const st = await activeBridge.pollRuntimeEvents();
              const flowScrId = st.activeScreen.replace(/^\//, '') || resolvedScreenId;
              if (flowScrId) {
                syncFlowScreenSelection(flowScrId);
              }
              await replaySimVariablesOnScreen(
                activeBridge,
                targetEntry.bundle,
                flowScrId || resolvedScreenId,
                true,
                effectiveTargetMeta,
              );
              restoredFrames = await activeBridge.queryFrames();
            } else {
              restoredFrames = await activeBridge.loadBundle(targetEntry.bundle);
              if (resolvedScreenId) {
                restoredFrames = await activeBridge.mountScreen(resolvedScreenId);
              }
              await replaySimVariablesOnScreen(
                activeBridge,
                targetEntry.bundle,
                resolvedScreenId,
                true,
                effectiveTargetMeta,
              );
              restoredFrames = await activeBridge.queryFrames();
            }
          } else {
            restoredFrames = await activeBridge.loadBundle(targetEntry.bundle);
            if (resolvedScreenId) {
              restoredFrames = await activeBridge.mountScreen(resolvedScreenId);
            }
            await replaySimVariablesOnScreen(
              activeBridge,
              targetEntry.bundle,
              resolvedScreenId,
              true,
              effectiveTargetMeta,
            );
            restoredFrames = await activeBridge.queryFrames();
          }
          framesRef.current = restoredFrames;
          setFrames(restoredFrames);
          setMetrics({ ...activeBridge.metrics });
          setKernelError('');
        }
        return { ok: true };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const shouldRollbackUi = historyRef.current === nextState;
        if (shouldRollbackUi) {
          rollbackUiState();
        }
        // If resolution reboot tore down the previous WASM kernel and then failed,
        // rebuild WASM to the restored/latest snapshot so the canvas never remains stuck in 'booting'.
        if (resChanged && hadHealthyBridge) {
          const recHist = historyRef.current;
          const recEntry = shouldRollbackUi ? prevEntry : recHist.stack[recHist.index];
          const recMeta = shouldRollbackUi ? prevSidecarMeta : sidecarMetaRef.current;
          const recScreenId = shouldRollbackUi ? prevActiveScreenId : activeScreenIdRef.current;
          try {
            await bootWasmAtResolution(
              recMeta.canvasResolution.width,
              recMeta.canvasResolution.height,
              recMeta.canvasResolution.density,
              recEntry.bundle,
              recScreenId,
              { rethrow: true, metaOverride: recMeta },
            );
            const recBridge = bridgeRef.current;
            if (recBridge) {
              await replaySimVariablesOnScreen(
                recBridge,
                recEntry.bundle,
                recScreenId,
                true,
                recMeta,
              );
              const fresh = await recBridge.queryFrames();
              framesRef.current = fresh;
              setFrames(fresh);
            }
            setKernelError(errMsg);
          } catch (recErr) {
            const recMsg = recErr instanceof Error ? recErr.message : String(recErr);
            kernelStatusRef.current = 'error';
            setKernelStatus('error');
            setKernelError(
  tr(`${errMsg} (内核恢复失败: ${recMsg})`, `${errMsg} (Kernel recovery failed: ${recMsg})`),
);
          }
        } else if (!resChanged && previousBridge && bridgeRef.current === previousBridge) {
          // A failed load/update has already replaced MEMFS and invalidated the loaded document.
          const recHist = historyRef.current;
          const { bundle: recBundle, meta: recMeta } = recHist.stack[recHist.index];
          const recMode = modeRef.current;
          const recGeneration = wasmSyncGenRef.current;
          const isCurrent = () =>
            historyRef.current === recHist &&
            bridgeRef.current === previousBridge &&
            modeRef.current === recMode &&
            wasmSyncGenRef.current === recGeneration;
          try {
            let recScreenId = activeScreenIdRef.current;
            await previousBridge.loadBundle(recBundle);
            if (isCurrent()) {
              const flowId =
                recMode === 'interactive'
                  ? listScreenFlowsInBundle(recBundle, recMeta.canvasResolution)[0]?.flow.id
                  : undefined;
              if (flowId) {
                await previousBridge.startScreenFlow(flowId);
                const { activeScreen } = await previousBridge.pollRuntimeEvents();
                recScreenId = activeScreen.replace(/^\//, '') || recScreenId;
                if (isCurrent()) syncFlowScreenSelection(recScreenId);
              } else if (recScreenId) {
                await previousBridge.mountScreen(recScreenId);
              }
            }
            if (isCurrent()) {
              await replaySimVariablesOnScreen(
                previousBridge,
                recBundle,
                recScreenId,
                true,
                recMeta,
              );
              const restoredFrames = await previousBridge.queryFrames();
              if (isCurrent()) {
                framesRef.current = restoredFrames;
                setFrames(restoredFrames);
                setMetrics({ ...previousBridge.metrics });
                setKernelError(errMsg);
              }
            }
          } catch (recErr) {
            if (isCurrent()) {
              const recMsg = recErr instanceof Error ? recErr.message : String(recErr);
              kernelStatusRef.current = 'error';
              setKernelStatus('error');
              setKernelError(
  tr(`${errMsg} (内核恢复失败: ${recMsg})`, `${errMsg} (Kernel recovery failed: ${recMsg})`),
);
            }
          }
        } else if (!hadHealthyBridge) {
          framesRef.current = [];
          setFrames([]);
          kernelStatusRef.current = 'error';
          setKernelStatus('error');
          setKernelError(errMsg);
        }
        return {
          ok: false,
          error: errMsg,
        };
      }
    },
    [
      bootWasmAtResolution,
      replaySimVariablesOnScreen,
      setActiveScreenId,
      stageWasmCanvas,
      syncBundleToWasm,
      syncFlowScreenSelection,
    ],
  );

  const leaveInteractiveForAgent = useCallback(async (): Promise<void> => {
    if (modeRef.current !== 'interactive') return;
    const bridge = bridgeRef.current;
    const leave = leaveLivePlayRef.current;
    leaveLivePlayRef.current = null;
    modeRef.current = 'design';
    setMode('design');
    await (leave?.() ?? (bridge ? leaveLivePlay(bridge) : undefined));
  }, [leaveLivePlay]);

  const historyRestoreQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueHistoryRestore = useCallback(
    (
      action: 'undo' | 'redo' | number,
      agentRequest?: {
        steps: number;
        isCancelled: () => boolean;
        signal?: AbortSignal;
        onCommit?: (steps: number) => void;
      },
    ): Promise<number> => {
      const run = async () => {
        const isCancelled = () => workspaceEditsBlocked() || Boolean(agentRequest?.isCancelled());
        if (isCancelled()) return 0;
        const { stack, index } = historyRef.current;
        const steps = agentRequest?.steps ?? 1;
        const targetIndex =
          action === 'undo'
            ? Math.max(0, index - steps)
            : action === 'redo'
              ? Math.min(stack.length - 1, index + steps)
              : action;
        if (targetIndex < 0 || targetIndex >= stack.length || targetIndex === index) return 0;
        const result = await restoreHistoryEntry(stack[index], targetIndex, {
          isAgentRequest: Boolean(agentRequest),
          isCancelled,
          signal: agentRequest?.signal,
          onCommit: agentRequest?.onCommit,
        });
        if (result.cancelled) return 0;
        if (!result.ok)
          throw new Error(result.error || 'Failed to restore history entry in LVGL WASM');
        if (action === 'undo') {
          const undoneLabel = pickLocalized(stack[index].label);
          showUndoFeedback(tr(`已撤销：${undoneLabel}`, `Undone: ${undoneLabel}`), 'redo');
        } else if (action === 'redo') {
          const redoneLabel = pickLocalized(stack[targetIndex].label);
          showUndoFeedback(tr(`已重做：${redoneLabel}`, `Redone: ${redoneLabel}`), 'undo');
        } else {
          const jumpedLabel = pickLocalized(stack[targetIndex].label);
          showUndoFeedback(
            tr(`已跳转到：${jumpedLabel}`, `Jumped to: ${jumpedLabel}`),
            targetIndex > 0 ? 'undo' : 'redo',
          );
        }
        return Math.abs(targetIndex - index);
      };
      const next = historyRestoreQueueRef.current.then(run, run);
      historyRestoreQueueRef.current = next;
      return waitForWasm(next, agentRequest?.signal);
    },
    [restoreHistoryEntry, showUndoFeedback, workspaceEditsBlocked],
  );

  const handleUndo = useCallback(() => {
    if (workspaceEditsBlocked()) return;
    void enqueueHistoryRestore('undo').catch(() => undefined);
  }, [enqueueHistoryRestore, workspaceEditsBlocked]);

  const handleRedo = useCallback(() => {
    if (workspaceEditsBlocked()) return;
    void enqueueHistoryRestore('redo').catch(() => undefined);
  }, [enqueueHistoryRestore, workspaceEditsBlocked]);

  const handleWireNavigateToScreen = useCallback(
    (widgetPath: string, targetId: string) => {
      try {
        const res = wireWidgetNavigateToScreen(bundleRef.current, widgetPath, targetId, {
          resolution: sidecarMetaRef.current.canvasResolution,
        });
        if (res.action) {
          setStepWiredInteraction(true);
          commitBundleChange(res.bundle, undefined, undefined, {
            label: bi(`绑定跳转至 /${targetId}`, `Bind navigation to /${targetId}`),
          });
        }
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
      }
    },
    [commitBundleChange],
  );

  const handleSetInitialScreen = useCallback(
    (screenId: string, flowId?: string) => {
      const resolution = sidecarMetaRef.current.canvasResolution;
      const bundle = bundleRef.current;
      try {
        const flow = flowId
          ? { bundle, flowId }
          : ensureMainScreenFlow(bundle, screenId, resolution);
        const updated = updateScreenFlowInitial(flow.bundle, flow.flowId, screenId, resolution);
        commitBundleChange(updated);
        showUndoFeedback(
          tr(`已将 /${screenId} 设为入口首屏`, `Set /${screenId} as initial entry screen`),
        );
      } catch (error) {
        setKernelError(
          tr(
            `无法设置入口页面。${error instanceof Error ? error.message : String(error)}`,
            `Unable to set entry screen. ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    },
    [commitBundleChange, showUndoFeedback],
  );

  const handleJumpToHistoryIndex = useCallback(
    (targetIdx: number) => {
      setShowHistoryPopover(false);
      void enqueueHistoryRestore(targetIdx).catch(() => undefined);
    },
    [enqueueHistoryRestore],
  );

  const agentSimExportRef = useRef<
    Pick<StudioAgentHostAdapter, 'pushSimVariable' | 'resetAllSimVariables' | 'interactWithCanvas'>
  >({});

  const backupCurrentWorkspace = useCallback(() => {
    const result = savePreSwitchBackup(
      projectNameRef.current,
      bundleRef.current,
      sidecarMetaRef.current,
      activeScreenIdRef.current,
      importedRuntimeSourceDirRef.current,
    );
    if (result.ok) setLastBackup(loadPreSwitchBackup());
    return result;
  }, []);

  const agentBridge = useStudioAgentBridge(
    {
      getSnapshot: () => {
        const hist = historyRef.current;
        const cur = hist.stack[hist.index];
        return {
          bundle: cur.bundle,
          meta: cur.meta,
          projectName: projectNameRef.current,
          activeScreenId: activeScreenIdRef.current,
          selectedPaths: selectedPathsRef.current,
          mode: modeRef.current,
          kernelStatus: kernelStatusRef.current,
          frames: framesRef.current,
          bindingDocument: bridgeRef.current?.getBindingDocumentForBundle(
            cur.bundle,
            cur.meta.canvasResolution,
          ),
          historyIndex: hist.index,
          historyTotal: hist.stack.length,
          historyLabel: pickLocalized(cur.label),
        };
      },
      getBridge: () => bridgeRef.current,
      ensureDesignMode: leaveInteractiveForAgent,
      stageWasmCanvas,
      mountScreenForInspect: async (
        screenId,
        isCancelled,
        signal,
        { resetSimVariables = false } = {},
      ) => {
        const bridge = bridgeRef.current;
        if (!bridge || kernelStatusRef.current !== 'ready') {
          throw new Error('LVGL WASM kernel is not ready; cannot mount screen.');
        }
        const history = historyRef.current;
        const { bundle, meta } = history.stack[history.index];
        const generation = ++screenSwitchGenerationRef.current;
        const syncGeneration = wasmSyncGenRef.current;
        const mode = modeRef.current;
        const simGeneration = simGenerationRef.current;
        let sims = appliedSimVariablesRef.current;
        const selection = selectedPathsRef.current;
        const action = resetSimVariables ? 'resetting simulated bindings' : 'switching screens';
        const checkCurrent = () => {
          if (isCancelled()) throw new Error(`RPC timed out or was cancelled while ${action}.`);
          if (
            screenSwitchGenerationRef.current !== generation ||
            wasmSyncGenRef.current !== syncGeneration ||
            historyRef.current !== history ||
            bridgeRef.current !== bridge ||
            kernelStatusRef.current !== 'ready' ||
            modeRef.current !== mode ||
            simGenerationRef.current !== simGeneration ||
            appliedSimVariablesRef.current !== sims ||
            selectedPathsRef.current !== selection ||
            sessionRef.current !== null
          ) {
            throw new Error(`The workspace changed while ${action}.`);
          }
        };
        checkCurrent();
        if (resetSimVariables) {
          if (simResetGenerationRef.current === simGeneration) {
            throw new Error('Simulated bindings are already being reset.');
          }
          simResetGenerationRef.current = simGeneration;
        }
        // Keep the current canvas mounted while the candidate loads and replays bindings.
        let staged: Awaited<ReturnType<typeof stageWasmCanvas>> | undefined;
        try {
          if (resetSimVariables) {
            await waitForWasm(simPushQueueRef.current, signal);
            sims = appliedSimVariablesRef.current;
            checkCurrent();
          }
          const visualDocument = await waitForWasm(
            bridge.queryVisualDocumentForBundle(bundle, meta.canvasResolution),
            signal,
          );
          checkCurrent();
          if (!visualDocument) {
            throw new Error('The workspace changed while validating the inspected screen.');
          }
          if (!visualDocument.screenIds.includes(screenId)) {
            throw new Error(`Screen '${screenId}' does not exist in the current LVGL environment.`);
          }
          staged = await stageWasmCanvas(bundle, meta, screenId, {
            ignoreActiveSims: resetSimVariables,
            signal,
          });
          checkCurrent();
          const fresh = staged.frames;
          staged.activate();
          staged = undefined;
          if (!resetSimVariables || screenId !== activeScreenIdRef.current) {
            commitScreenSelection(screenId);
          }
          if (resetSimVariables) clearSimVariablesState();
          framesRef.current = fresh;
          setFrames(fresh);
          if (bridgeRef.current) setMetrics({ ...bridgeRef.current.metrics });
          return fresh;
        } finally {
          if (resetSimVariables && simResetGenerationRef.current === simGeneration) {
            simResetGenerationRef.current = null;
          }
          await staged?.discard();
        }
      },
      bootAtResolution: (w, h, density, nextBundle, screenId, metaOverride) =>
        bootWasmAtResolution(w, h, density, nextBundle, screenId, {
          rethrow: true,
          metaOverride,
        }),
      replaySimVariables: (
        bridge,
        nextBundle,
        screenId,
        metaOverride,
        ignoreActiveSims,
        isCancelled,
      ) =>
        replaySimVariablesOnScreen(
          bridge,
          nextBundle,
          screenId,
          true,
          metaOverride,
          Boolean(ignoreActiveSims),
          undefined,
          isCancelled,
        ),
      clearSimVariablesStateOnly: clearSimVariablesState,
      backupWorkspaceBeforeReset: backupCurrentWorkspace,
      isUserGestureActive: () =>
        sessionRef.current !== null ||
        workspaceLoadInProgress() ||
        crashRecoveryBackupRef.current !== null,
      isReadOnlyWorkspace: () =>
        crashRecoveryBackupRef.current
          ? getRecoveryEditBlock()
          : importedRuntimeSourceDirRef.current
            ? `Workspace is currently opened read-only from Runtime directory '${importedRuntimeSourceDirRef.current}'. Save As a Full Studio local project directory before applying edits.`
            : null,
      setSelectedPathsFromAgent: (paths: string[]) => {
        selectedPathsRef.current = paths;
        layerSelectionAnchorRef.current = paths[0] ?? null;
        setSelectedPaths(paths);
      },
      updateFramesFromAgent: (nextFrames: WasmResolvedFrame[]) => {
        framesRef.current = nextFrames;
        setFrames(nextFrames);
      },
      commitValidatedBatch: ({
        bundle: nextBundle,
        meta: nextMeta,
        projectName: nextProjName,
        activeScreenId: nextScreenId,
        selectedPaths: nextSelected,
        frames: nextFrames,
        commitLabel,
        didResetProject,
        onCommit,
      }) => {
        if (didResetProject) {
          workspaceGenRef.current += 1;
          commitDetachedWorkspace(null);
        }
        const prev = historyRef.current;
        const currentProjName = projectNameRef.current;
        const renamedProject = nextProjName !== currentProjName;
        const beforeWasManual =
          renamedProject &&
          manualProjectNameRef.current !== null &&
          currentProjName === manualProjectNameRef.current;
        if (renamedProject) {
          manualProjectNameRef.current = null;
        }
        const sliced = prev.stack.slice(0, prev.index + 1);
        if (renamedProject && sliced.length > 0) {
          const lastIdx = sliced.length - 1;
          const lastEntry = sliced[lastIdx];
          if (lastEntry && lastEntry.meta.projectName !== currentProjName) {
            sliced[lastIdx] = {
              ...lastEntry,
              meta: { ...lastEntry.meta, projectName: currentProjName },
            };
          }
        }
        const appended: HistoryEntry[] = [
          ...sliced,
          {
            bundle: nextBundle,
            meta: nextMeta,
            activeScreenId: nextScreenId,
            label: commitLabel,
            timestamp: Date.now(),
            ...(renamedProject
              ? {
                  renamedProject: true,
                  projectNameBefore: currentProjName,
                  ...(beforeWasManual ? { projectNameBeforeWasManual: true } : {}),
                  projectNameAfter: nextProjName,
                }
              : {}),
          },
        ];
        const capped =
          appended.length > MAX_HISTORY_STEPS
            ? appended.slice(appended.length - MAX_HISTORY_STEPS)
            : appended;
        const nextHistState = { stack: capped, index: capped.length - 1 };

        historyRef.current = nextHistState;
        bundleRef.current = nextBundle;
        sidecarMetaRef.current = nextMeta;
        projectNameRef.current = nextProjName;
        framesRef.current = nextFrames;
        onCommit();

        setHistoryState(nextHistState);
        setProjectName(nextProjName);
        commitScreenSelection(nextScreenId, nextSelected);
        setFrames(nextFrames);
        if (bridgeRef.current) {
          setMetrics({ ...bridgeRef.current.metrics });
        }
        setKernelError('');
        showUndoFeedback(commitLabel, 'undo');
      },
      restoreHistory: (action, steps, isCancelled, signal, onCommit) =>
        enqueueHistoryRestore(action, { steps, isCancelled, signal, onCommit }),
      pushSimVariable: async (storeKey, value, screenIdOverride, isCancelled) => {
        if (agentSimExportRef.current.pushSimVariable) {
          return await agentSimExportRef.current.pushSimVariable(
            storeKey,
            value,
            screenIdOverride,
            isCancelled,
          );
        }
        return {
          matchedCount: 0,
          appliedCount: 0,
          deferredUnmountedCount: 0,
          errors: [{ nodePath: '', fieldPath: '', error: 'pushSimVariable handler unavailable' }],
        };
      },
      resetAllSimVariables: async () => {
        if (agentSimExportRef.current.resetAllSimVariables) {
          await agentSimExportRef.current.resetAllSimVariables();
        }
      },
      getAppliedSimVariables: () => appliedSimVariablesRef.current,
      interactWithCanvas: async (req, isCancelled) => {
        if (agentSimExportRef.current.interactWithCanvas) {
          return await agentSimExportRef.current.interactWithCanvas(req, isCancelled);
        }
        return {
          ok: false,
          error: 'interactWithCanvas handler unavailable',
          action: req.action,
          mode: modeRef.current,
          previousScreenId: activeScreenIdRef.current,
          activeScreenId: activeScreenIdRef.current,
          navigated: false,
          activeFlowId: '',
          events: [],
          writebackApplied: [],
          appliedSimVariables: {},
          frames: framesRef.current,
        };
      },
      triggerExportZip: (layout, fileName, zipBytes, fileCount) =>
        downloadProjectZip(layout, fileName, zipBytes, fileCount),
    },
    {
      projectName,
      activeScreenId,
      selectedPaths,
      kernelStatus,
    },
  );

  const handleDuplicateSelected = useCallback(() => {
    if (!primarySelectedPath || primarySelectedPath === screenRootPath) return;
    const parentLayout = selectedParentFrame?.layoutType ?? 'none';
    const dupRes = editScreen(bundle, primarySelectedPath, (screenBundle) =>
      duplicateNodeInBundle(
        screenBundle,
        primarySelectedPath,
        parentLayout,
        16,
        sidecarMeta.canvasResolution.density,
      ),
    );
    if (dupRes?.newPath) {
      const id = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      setSelectedPaths([dupRes.newPath]);
      commitBundleChange(dupRes.bundle, undefined, undefined, {
        label: bi(`复制 ${id}`, `Duplicate ${id}`),
      });
      if (dupRes.skippedFlowRoutes.length > 0) {
        const firstRoute = dupRes.skippedFlowRoutes[0];
        showUndoFeedback(
          tr(
            `已复制 ${id}（仅复制外观与独立动作标识，未复制跳转至 /${firstRoute.targetScreenId}）`,
            `Duplicated ${id} (appearance & unique action copied; navigation to /${firstRoute.targetScreenId} was not copied)`,
          ),
          'undo',
          {
            label: tr(
              `同时复制跳转 → /${firstRoute.targetScreenId}`,
              `Also copy navigation → /${firstRoute.targetScreenId}`,
            ),
            testId: 'btn-toast-copy-route',
            onClick: () => {
              try {
                commitBundleTransform(
                  (latest) => {
                    const resolution = sidecarMetaRef.current.canvasResolution;
                    const ensured = ensureMainScreenFlow(
                      latest,
                      firstRoute.sourceScreenId,
                      resolution,
                    );
                    let working = ensured.bundle;
                    for (const rt of dupRes.skippedFlowRoutes) {
                      working = upsertScreenFlowTransition(
                        working,
                        ensured.flowId,
                        { from: [rt.sourceScreenId], action: rt.newAction, to: rt.targetScreenId },
                        undefined,
                        resolution,
                      );
                    }
                    return working;
                  },
                  undefined,
                  undefined,
                  {
                    label: bi(
                      `为副本复制跳转至 /${firstRoute.targetScreenId}`,
                      `Copy navigation to /${firstRoute.targetScreenId} for duplicate`,
                    ),
                  },
                );
                showUndoFeedback(
                  tr(
                    `已为副本同步添加跳转至 /${firstRoute.targetScreenId}`,
                    `Added navigation to /${firstRoute.targetScreenId} for duplicate`,
                  ),
                );
              } catch (error) {
                setKernelError(error instanceof Error ? error.message : String(error));
              }
            },
          },
        );
      } else if (dupRes.dedupedActionsCount > 0) {
        showUndoFeedback(
          tr(
            `已复制 ${id}（已自动生成独立动作标识，未复制页面跳转）`,
            `Duplicated ${id} (generated unique action ID; screen transitions were not copied)`,
          ),
        );
      }
    }
  }, [
    bundle,
    commitBundleChange,
    commitBundleTransform,
    editScreen,
    primarySelectedPath,
    screenRootPath,
    selectedParentFrame,
    showUndoFeedback,
    sidecarMeta.canvasResolution.density,
  ]);

  const handleDeleteSelected = useCallback(() => {
    const deletable = selectedPaths.filter((p) => p !== screenRootPath);
    if (deletable.length === 0) return;
    const fallbackParent = selectedTreeItem?.parentPath || screenRootPath;
    const deleted = editScreen(bundle, screenRootPath, (screenBundle) => ({
      bundle: deleteNodesFromBundle(screenBundle, deletable),
    }));
    if (!deleted) return;
    const cleaned = cleanupOrphanedFlowTransitions(deleted.bundle, undefined, bundle);
    const label =
      deletable.length === 1
        ? tr(
            `删除 ${deletable[0].split('/').filter(Boolean).pop() ?? '控件'}`,
            `Delete ${deletable[0].split('/').filter(Boolean).pop() ?? 'Widget'}`,
          )
        : tr(`删除 ${deletable.length} 个控件`, `Delete ${deletable.length} widgets`);
    setSelectedPaths([fallbackParent]);
    commitBundleChange(
      cleaned.bundle,
      undefined,
      (prevMeta) => {
        if (!prevMeta.bindingFormats) return prevMeta;
        const kept: NonNullable<StudioSidecarMeta['bindingFormats']> = {};
        let changed = false;
        for (const [k, v] of Object.entries(prevMeta.bindingFormats)) {
          if (deletable.some((dp) => k === dp || k.startsWith(`${dp}/`))) {
            changed = true;
            continue;
          }
          kept[k] = v;
        }
        if (!changed) return prevMeta;
        return {
          ...prevMeta,
          bindingFormats: Object.keys(kept).length > 0 ? kept : undefined,
        };
      },
      { label },
    );
    if (cleaned.removedCount > 0) {
      showUndoFeedback(
        tr(
          `已${label}（同时清理了 ${cleaned.removedCount} 条失效的页面跳转）`,
          `${label} (also cleaned up ${cleaned.removedCount} orphaned screen transition(s))`,
        ),
      );
    }
  }, [
    bundle,
    commitBundleChange,
    editScreen,
    screenRootPath,
    selectedPaths,
    selectedTreeItem,
    showUndoFeedback,
  ]);

  // Resolve target container path when inserting from toolbar / palette
  const resolveInsertContainerPath = useCallback((): string => {
    if (
      selectedTreeItem &&
      (selectedTreeItem.type === 'container' || selectedTreeItem.type === 'viewScreen')
    ) {
      return selectedTreeItem.path;
    }
    if (selectedTreeItem?.parentPath) {
      return selectedTreeItem.parentPath;
    }
    return screenRootPath;
  }, [selectedTreeItem, screenRootPath]);

  // Quick insert from Palette / Sidebar
  const handleQuickInsertWidget = useCallback(
    (presetId: WidgetPresetId, explicitTargetContainer?: string) => {
      const preset = getWidgetPreset(presetId);
      const targetParentPath = explicitTargetContainer || resolveInsertContainerPath();
      const parentItem = layerMap.get(targetParentPath);
      const parentFrame = frameByPath.get(targetParentPath);
      const inFlexParent = parentFrame?.layoutType === 'flex' || parentFrame?.layoutType === 'grid';
      const childCount = parentItem?.children.length ?? 0;

      const offset = (childCount % 6) * 16;
      const result = editScreen(bundle, targetParentPath, (screenBundle) =>
        insertNodeIntoBundle(screenBundle, targetParentPath, (uniqueId) =>
          preset.buildNode(uniqueId, { inFlexParent, x: 24 + offset, y: 24 + offset }),
        ),
      );
      if (result?.newPath) {
        const { bundle: nextBundle, newPath } = result;
        setStepPlacedWidget(true);
        setStepPlacedReason(biFrom(() => tr(`放入 ${preset.label}`, `Placed ${preset.label}`)));
        setSelectedPaths([newPath]);
        layerSelectionAnchorRef.current = newPath;
        setActiveDrawPreset(null);
        commitBundleChange(nextBundle, undefined, undefined, {
          label: biFrom(() => tr(`插入 ${preset.label}`, `Insert ${preset.label}`)),
        });
        const parentName = targetParentPath.split('/').filter(Boolean).pop() ?? targetParentPath;
        showUndoFeedback(
          tr(
            `已将「${preset.label}」放入容器「${parentName}」`,
            `Placed "${preset.label}" into "${parentName}"`,
          ),
        );
      }
    },
    [
      bundle,
      commitBundleChange,
      editScreen,
      frameByPath,
      layerMap,
      resolveInsertContainerPath,
      showUndoFeedback,
    ],
  );

  // Place widget drawn or clicked directly on the canvas
  const createWidgetOnCanvasRect = useCallback(
    (presetId: WidgetPresetId, canvasBox: RectBox, wasDragged: boolean) => {
      const preset = getWidgetPreset(presetId);
      const cx = wasDragged ? canvasBox.x + canvasBox.width / 2 : canvasBox.x;
      const cy = wasDragged ? canvasBox.y + canvasBox.height / 2 : canvasBox.y;

      // Pick deepest container/viewScreen at placement center
      let containerPath = screenRootPath;
      for (const f of frames) {
        if (f.type !== 'container' && f.type !== 'viewScreen') continue;
        if (!layerMap.has(f.path)) continue;
        if (cx >= f.x && cx <= f.x + f.width && cy >= f.y && cy <= f.y + f.height) {
          containerPath = f.path;
        }
      }

      const parentFrame = frameByPath.get(containerPath);
      const inFlexParent = parentFrame?.layoutType === 'flex';
      const drawBox = computeCanvasDrawBoxDp({
        canvasBox,
        cx,
        cy,
        wasDragged,
        parentContentX: parentFrame?.contentX,
        parentContentY: parentFrame?.contentY,
        defaultWidth: preset.defaultWidth,
        defaultHeight: preset.defaultHeight,
        density: sidecarMeta.canvasResolution.density,
      });

      const result = editScreen(bundle, containerPath, (screenBundle) =>
        insertNodeIntoBundle(screenBundle, containerPath, (uniqueId) =>
          preset.buildNode(uniqueId, {
            inFlexParent,
            x: drawBox.x,
            y: drawBox.y,
            width: drawBox.width,
            height: drawBox.height,
          }),
        ),
      );

      if (result?.newPath) {
        const { bundle: nextBundle, newPath } = result;
        setStepPlacedWidget(true);
        setStepPlacedReason(biFrom(() => tr(`绘制 ${preset.label}`, `Drew ${preset.label}`)));
        setSelectedPaths([newPath]);
        setActiveDrawPreset(null);
        commitBundleChange(nextBundle, undefined, undefined, {
          label: biFrom(() => tr(`绘制 ${preset.label}`, `Draw ${preset.label}`)),
        });
      }
    },
    [
      bundle,
      commitBundleChange,
      editScreen,
      frameByPath,
      frames,
      layerMap,
      screenRootPath,
      sidecarMeta.canvasResolution.density,
    ],
  );

  // Create new Screen artboard (blank free/flex or pre-wired detail/cards skeleton)
  const handleCreateScreen = useCallback(
    (skeleton: ScreenSkeletonPreset) => {
      const { bundle: nextBundle, screenId } = createScreenFromSkeletonInBundle(
        bundle,
        skeleton,
        sidecarMetaRef.current.canvasResolution,
      );
      setSelectedPaths([`/${screenId}`]);
      commitBundleChange(nextBundle, screenId, undefined, {
        label: bi(`新建页面 /${screenId}`, `Create screen /${screenId}`),
      });
      if (skeleton === 'detail' || skeleton === 'cards') {
        showUndoFeedback(
          tr(
            `已按骨架新建页面 /${screenId}（已自动配好返回首页导航）`,
            `Created screen /${screenId} from template (back-to-home navigation wired)`,
          ),
        );
      }
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleDuplicateScreen = useCallback(
    (sourceScreenId: string) => {
      const res = duplicateScreenInBundle(
        bundle,
        sourceScreenId,
        sidecarMetaRef.current.canvasResolution,
      );
      if (!res.newScreenId) return;
      const newId = res.newScreenId;
      setSelectedPaths([`/${newId}`]);
      commitBundleChange(
        res.bundle,
        newId,
        (prevMeta) => {
          const oldDisplay = prevMeta.nodes[`/${sourceScreenId}`]?.displayName;
          if (!oldDisplay) return prevMeta;
          return {
            ...prevMeta,
            nodes: {
              ...prevMeta.nodes,
              [`/${newId}`]: { displayName: tr(`${oldDisplay} 副本`, `${oldDisplay} Copy`) },
            },
          };
        },
        {
          label: bi(
            `复制页面 /${sourceScreenId} → /${newId}`,
            `Duplicate screen /${sourceScreenId} → /${newId}`,
          ),
        },
      );
      showUndoFeedback(
        tr(
          `已复制页面 /${sourceScreenId} 为 /${newId}（动作 ID 已自动去重）`,
          `Duplicated screen /${sourceScreenId} to /${newId} (action IDs deduplicated)`,
        ),
      );
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleRenameScreenId = useCallback(
    (oldId: string, newId: string): { error?: string } => {
      const res = renameScreenInBundle(
        bundle,
        oldId,
        newId,
        sidecarMetaRef.current.canvasResolution,
      );
      if (res.error || !res.newScreenId) {
        return { error: res.error ?? tr('重命名页面失败', 'Failed to rename screen') };
      }
      const nextId = res.newScreenId;
      if (nextId === oldId) return {};

      const oldPrefix = `/${oldId}`;
      const remapPath = (p: string) =>
        p === oldPrefix
          ? `/${nextId}`
          : p.startsWith(`${oldPrefix}/`)
            ? `/${nextId}${p.slice(oldPrefix.length)}`
            : p;

      setSelectedPaths((prev) => prev.map(remapPath));
      setHoveredPath((prev) => (prev ? remapPath(prev) : prev));
      setRenamingPath((prev) => (prev ? remapPath(prev) : prev));

      const nextActive = activeScreenIdRef.current === oldId ? nextId : activeScreenIdRef.current;
      commitBundleChange(
        res.bundle,
        nextActive,
        (prevMeta) => {
          const nextNodes: StudioSidecarMeta['nodes'] = {};
          for (const [k, v] of Object.entries(prevMeta.nodes)) {
            nextNodes[remapPath(k)] = v;
          }
          let nextFormats: StudioSidecarMeta['bindingFormats'];
          if (prevMeta.bindingFormats) {
            const remapped: NonNullable<StudioSidecarMeta['bindingFormats']> = {};
            for (const [k, v] of Object.entries(prevMeta.bindingFormats)) {
              remapped[remapPath(k)] = v;
            }
            nextFormats = Object.keys(remapped).length > 0 ? remapped : undefined;
          }
          return { ...prevMeta, nodes: nextNodes, bindingFormats: nextFormats };
        },
        { label: bi(`重命名页面 /${oldId} → /${nextId}`, `Rename screen /${oldId} → /${nextId}`) },
      );
      showUndoFeedback(
        tr(`已将页面 /${oldId} 重命名为 /${nextId}`, `Renamed screen /${oldId} to /${nextId}`),
      );
      return {};
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleDeleteScreen = useCallback(
    (screenId: string) => {
      const res = deleteScreenFromBundle(bundle, screenId, sidecarMetaRef.current.canvasResolution);
      if (res.error || !res.nextActiveScreenId) {
        setKernelError(res.error ?? tr('无法删除页面', 'Unable to delete screen'));
        return;
      }
      const removedPrefix = `/${screenId}`;
      const nextActive =
        activeScreenIdRef.current === screenId ? res.nextActiveScreenId : activeScreenIdRef.current;
      setSelectedPaths((prev) => {
        const kept = prev.filter((p) => p !== removedPrefix && !p.startsWith(`${removedPrefix}/`));
        return kept.length > 0 ? kept : [`/${nextActive}`];
      });
      commitBundleChange(
        res.bundle,
        nextActive,
        (prevMeta) => {
          const nextNodes: StudioSidecarMeta['nodes'] = {};
          for (const [k, v] of Object.entries(prevMeta.nodes)) {
            if (k === removedPrefix || k.startsWith(`${removedPrefix}/`)) continue;
            nextNodes[k] = v;
          }
          let nextFormats: StudioSidecarMeta['bindingFormats'];
          if (prevMeta.bindingFormats) {
            const kept: NonNullable<StudioSidecarMeta['bindingFormats']> = {};
            for (const [k, v] of Object.entries(prevMeta.bindingFormats)) {
              if (k === removedPrefix || k.startsWith(`${removedPrefix}/`)) continue;
              kept[k] = v;
            }
            nextFormats = Object.keys(kept).length > 0 ? kept : undefined;
          }
          return { ...prevMeta, nodes: nextNodes, bindingFormats: nextFormats };
        },
        { label: bi(`删除页面 /${screenId}`, `Delete screen /${screenId}`) },
      );
      showUndoFeedback(
        res.removedTransitionsCount > 0
          ? tr(
              `已删除页面 /${screenId}（已同步清理 ${res.removedTransitionsCount} 条页面流转规则）`,
              `Deleted screen /${screenId} (cleaned up ${res.removedTransitionsCount} screen flow rule(s))`,
            )
          : tr(`已删除页面 /${screenId}`, `Deleted screen /${screenId}`),
      );
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleDeleteTemplate = useCallback(
    (templateId: string): { error?: string } => {
      const res = deleteTemplateFromBundle(
        bundle,
        templateId,
        sidecarMetaRef.current.canvasResolution,
      );
      if (res.error) return { error: res.error };
      commitBundleChange(res.bundle, activeScreenIdRef.current, undefined, {
        label: bi(`删除组件模板 ${templateId}`, `Delete component template ${templateId}`),
      });
      showUndoFeedback(
        tr(`已删除复用组件模板 ${templateId}`, `Deleted reusable component template ${templateId}`),
      );
      return {};
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleDeleteImageAsset = useCallback(
    (imageId: string): { error?: string } => {
      const res = deleteImageAssetFromBundle(bundle, imageId);
      if (res.error) return { error: res.error };
      commitBundleChange(res.bundle, activeScreenIdRef.current, undefined, {
        label: bi(`删除图片 ${imageId}`, `Delete image ${imageId}`),
      });
      showUndoFeedback(tr(`已删除图片资源 ${imageId}`, `Deleted image asset ${imageId}`));
      return {};
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  // Component template handlers (with static + WASM validation & full rollback safety)
  const handleExtractTemplate = useCallback(
    async (nodePath: string) => {
      const prevBundle = bundleRef.current;
      const curScreen = activeScreenIdRef.current;
      const beforeErrorCount = diagnoseBundleCompatibility(prevBundle).filter(
        (d) => d.severity === 'error',
      ).length;
      let extracted: ReturnType<typeof extractTemplateFromNode>;
      try {
        extracted = extractTemplateFromNode(
          prevBundle,
          nodePath,
          undefined,
          sidecarMetaRef.current.canvasResolution,
        );
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
        return;
      }
      const { bundle: nextBundle, templateId, liftedActionCount = 0 } = extracted;
      if (!templateId) return;
      const afterErrors = diagnoseBundleCompatibility(nextBundle).filter(
        (d) => d.severity === 'error',
      );
      if (afterErrors.length > beforeErrorCount) {
        setKernelError(
          tr(
            `抽离组件已自动回滚：${afterErrors[0]?.message ?? '检测到新结构错误'}`,
            `Component extraction rolled back: ${afterErrors[0]?.message ?? 'new structural error detected'}`,
          ),
        );
        return;
      }
      const bridge = bridgeRef.current;
      if (bridge) {
        try {
          await bridge.loadBundle(nextBundle);
          await bridge.mountScreen(curScreen);
        } catch (err) {
          // WASM rejected the extracted package: restore previous bundle cleanly without mutating history
          const reason = err instanceof Error ? err.message : String(err);
          try {
            await bridge.loadBundle(prevBundle);
            const restoredFrames = await bridge.mountScreen(curScreen);
            await replaySimVariablesOnScreen(bridge, prevBundle, curScreen);
            setFrames(restoredFrames);
          } catch {
            // Keep error banner visible if restore also fails
          }
          setKernelError(
            tr(
              `抽离组件已自动回滚（WASM 校验未通过）：${reason}`,
              `Component extraction rolled back (WASM validation failed): ${reason}`,
            ),
          );
          return;
        }
      }
      commitBundleChange(nextBundle, curScreen, undefined, {
        label: bi(`抽离组件 ${templateId}`, `Extract component ${templateId}`),
      });
      showUndoFeedback(
        liftedActionCount > 0
          ? tr(
              `已抽离为组件模板「${templateId}」（已将原有 ${liftedActionCount} 个动作保留在当前实例，避免动作重名）`,
              `Extracted component "${templateId}" (kept ${liftedActionCount} action(s) on this instance to avoid ID collisions)`,
            )
          : tr(
              `已抽离为可复用组件模板「${templateId}」`,
              `Extracted reusable component template "${templateId}"`,
            ),
      );
    },
    [commitBundleChange, replaySimVariablesOnScreen, showUndoFeedback],
  );

  const handleBatchApplyColor = useCallback(
    (prop: 'bgColor' | 'textColor' | 'borderColor', colorValue: string) => {
      if (!colorValue.trim()) return;
      const targets = selectedPaths.length > 0 ? selectedPaths : [primarySelectedPath];
      const validTargets = targets.filter(Boolean);
      if (validTargets.length === 0) return;
      let res: ReturnType<typeof batchApplyStyleColorInBundle>;
      try {
        res = batchApplyStyleColorInBundle(
          bundle, validTargets, prop, colorValue.trim(), sidecarMetaRef.current.canvasResolution,
        );
      } catch (error) {
        setKernelError(error instanceof Error ? error.message : String(error));
        return;
      }
      if (!res.updatedCount) return;
      const propLabel =
        prop === 'bgColor'
          ? tr('背景色', 'background color')
          : prop === 'textColor'
            ? tr('文字色', 'text color')
            : tr('边框色', 'border color');
      commitBundleChange(res.bundle, undefined, undefined, {
        label: bi(
          `批量设置 ${res.updatedCount} 个控件${propLabel}`,
          `Batch set ${propLabel} on ${res.updatedCount} widget(s)`,
        ),
      });
      showUndoFeedback(
        tr(
          `已将 ${res.updatedCount} 个控件的${propLabel}统一设为 ${colorValue.trim()}`,
          `Set ${propLabel} to ${colorValue.trim()} on ${res.updatedCount} widget(s)`,
        ),
      );
    },
    [bundle, commitBundleChange, primarySelectedPath, selectedPaths, showUndoFeedback],
  );

  const handleRepairNodeFontToZh = useCallback(
    (nodePath: string) => {
      const id = nodePath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitScreenTransform(
        nodePath,
        (latest) => repairNodeFontToZhInBundle(latest, nodePath),
        undefined,
        {
          label: bi(
            `将 ${id} 字体切换为中英混排 (Noto)`,
            `Switch ${id} font to CJK + Latin (Noto)`,
          ),
        },
      );
      showUndoFeedback(
        tr(
          `已将 ${id} 字体切换为中英混排 (\${font.zh_CN})`,
          `Switched ${id} font to Noto CJK (\${font.zh_CN})`,
        ),
      );
    },
    [commitScreenTransform, showUndoFeedback],
  );

  const handleRepairIncompatibleBindingField = useCallback(
    (nodePath: string, badFieldPath: string) => {
      const id = nodePath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitScreenTransform(
        nodePath,
        (latest) => repairIncompatibleBindingFieldInBundle(latest, nodePath, badFieldPath),
        undefined,
        { label: bi(`修正 ${id} 绑定字段`, `Fix binding field on ${id}`) },
      );
      showUndoFeedback(
        tr(
          `已将 ${id} 的不兼容绑定字段 ${badFieldPath} 修正为合法字段`,
          `Fixed incompatible binding field ${badFieldPath} on ${id}`,
        ),
      );
    },
    [commitScreenTransform, showUndoFeedback],
  );

  const handleRepairAotBindingTypeConflict = useCallback(
    (nodePath: string, fieldPath: string) => {
      const id = nodePath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      let repairedOk = false;
      commitScreenTransform(
        nodePath,
        (latest) => {
          const resolution = sidecarMetaRef.current.canvasResolution;
          const resolvedDocument = bridgeRef.current?.getBindingDocumentForBundle(
            bundleRef.current,
            resolution,
          );
          const next = repairAotBindingTypeConflictInBundle(
            latest,
            nodePath,
            fieldPath,
            resolution,
            resolvedDocument,
          );
          if (next === latest) return latest;
          const remaining = diagnoseBundleCompatibility(next, resolution).filter(
            (d) =>
              d.fixKind === 'split-aot-binding-key' &&
              d.nodePath === nodePath &&
              d.fixToken === fieldPath,
          );
          repairedOk = remaining.length === 0;
          return next;
        },
        undefined,
        { label: bi(`拆分 ${id} 的 AOT 文字绑定键`, `Split AOT text binding key for ${id}`) },
      );
      if (repairedOk) {
        showUndoFeedback(
          tr(
            `已为 ${id} 拆分为独立文字键（满足 AOT E031 约束，本地预览继续自动联动）`,
            `Split ${id} into a dedicated text key (satisfies AOT E031 while keeping live preview sync)`,
          ),
        );
      } else {
        setKernelError(
          tr(
            `无法自动拆分 ${id} 的绑定键，请手动在绑定面板修改文字键名`,
            `Unable to auto-split binding key on ${id}; please rename the text key manually in the Binding panel`,
          ),
        );
      }
    },
    [commitScreenTransform, showUndoFeedback],
  );

  const handleBindLabelToStoreKey = useCallback(
    (labelPath: string, storeKey: string) => {
      const id = labelPath.split('/').filter(Boolean).pop() ?? tr('文字', 'Label');
      const srcPath = primarySelectedPath;
      // Use a dedicated unique string subject key so AOT codegen (E031) never sees mixed
      // int/string types on the same storeKey while local Studio auto-links them.
      const existingKeys = new Set(
        listAllBindingsInBundle(bundleRef.current).map((b) => b.storeKey),
      );
      const textStoreKey = deriveCompanionTextBindingKey(storeKey, existingKeys);

      // Auto-preserve prefix/suffix from existing label text (e.g. "当前亮度 50%" -> "当前亮度 {值}%")
      const existingFmt = sidecarMetaRef.current.bindingFormats?.[labelPath];
      const existingLabelNode = layerMap.get(labelPath)?.node;
      const extractedFmt = existingFmt
        ? null
        : extractNumericLabelFormat(existingLabelNode?.labelProps?.text);
      const effectiveFmt = existingFmt ?? extractedFmt ?? undefined;

      commitScreenTransform(
        labelPath,
        (latest) => {
          const srcNodeBefore =
            srcPath && srcPath !== labelPath ? findNodeInBundle(latest, srcPath) : null;
          const initialRaw =
            appliedSimVariablesRef.current[storeKey]?.value ??
            (srcNodeBefore?.rangeProps?.value !== undefined
              ? String(srcNodeBefore.rangeProps.value)
              : undefined);
          const initialDisplay =
            initialRaw !== undefined
              ? effectiveFmt
                ? `${effectiveFmt.prefix ?? ''}${initialRaw}${effectiveFmt.suffix ?? ''}`
                : initialRaw
              : undefined;

          let next = updateNodeInBundle(latest, labelPath, (n) => ({
            ...n,
            ...(initialDisplay !== undefined
              ? { labelProps: { ...n.labelProps, text: initialDisplay } }
              : {}),
            bindings: { ...n.bindings, 'labelProps.text': textStoreKey },
          }));
          // Also ensure the source slider/arc/progressBar emits valueChanged so Live Play drags sync automatically
          if (srcPath && srcPath !== labelPath) {
            const srcNode = findNodeInBundle(next, srcPath);
            const isRangeWidget =
              srcNode &&
              (srcNode.type === 'slider' ||
                srcNode.type === 'arc' ||
                srcNode.type === 'progressBar');
            const hasValueChanged = Boolean(
              srcNode?.events?.some(
                (ev) => ev.type === 'valueChanged' && Boolean(ev.action?.trim()),
              ),
            );
            if (isRangeWidget && !hasValueChanged) {
              const used = collectUsedActionsInBundle(next);
              const base = `${srcNode.id || srcNode.type}_changed`;
              let act = base;
              let idx = 2;
              while (used.has(act)) {
                act = `${base}_${idx++}`;
              }
              next = updateNodeInBundle(next, srcPath, (n) => {
                const evs = [...(n.events ?? [])];
                const existingIdx = evs.findIndex(
                  (ev) => ev.type === 'valueChanged' && !ev.action?.trim(),
                );
                if (existingIdx >= 0) {
                  evs[existingIdx] = { ...evs[existingIdx], action: act };
                } else {
                  evs.push({ type: 'valueChanged', action: act });
                }
                return { ...n, events: evs };
              });
            }
          }
          return next;
        },
        extractedFmt
          ? (prevMeta) => ({
              ...prevMeta,
              bindingFormats: {
                ...prevMeta.bindingFormats,
                [labelPath]: {
                  ...(extractedFmt.prefix ? { prefix: extractedFmt.prefix } : {}),
                  ...(extractedFmt.suffix ? { suffix: extractedFmt.suffix } : {}),
                },
              },
            })
          : undefined,
        { label: bi(`将 ${id} 联动到 ${storeKey}`, `Link ${id} to ${storeKey}`) },
      );
      setStepWiredInteraction(true);
      setStepWiredReason(bi(`联动 ${storeKey}`, `Linked ${storeKey}`));
      showUndoFeedback(
        extractedFmt
          ? tr(
              `已将 ${id} 绑定为 ${textStoreKey} 并自动保留格式「${extractedFmt.prefix}{值}${extractedFmt.suffix}」（兼容 AOT 转 C，本地推送与拖动自动联动）`,
              `Bound ${id} to ${textStoreKey} keeping format "${extractedFmt.prefix}{value}${extractedFmt.suffix}" (AOT-safe with live sync)`,
            )
          : tr(
              `已将 ${id} 绑定为 ${textStoreKey}，并已同步当前数值与实测拖动联动（兼容 AOT 转 C）`,
              `Bound ${id} to ${textStoreKey} with synced value & live drag writeback (AOT-safe)`,
            ),
      );
    },
    [commitScreenTransform, layerMap, primarySelectedPath, showUndoFeedback],
  );

  const handleEnableLiveWriteback = useCallback(
    (nodePath: string) => {
      const nodeId = nodePath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitScreenTransform(
        nodePath,
        (latest) => {
          const target = findNodeInBundle(latest, nodePath);
          if (!target) return latest;
          if (
            target.events?.some((ev) => ev.type === 'valueChanged' && Boolean(ev.action?.trim()))
          ) {
            return latest;
          }
          const used = collectUsedActionsInBundle(latest);
          const base = `${target.id || target.type}_changed`;
          let act = base;
          let idx = 2;
          while (used.has(act)) {
            act = `${base}_${idx++}`;
          }
          return updateNodeInBundle(latest, nodePath, (n) => {
            const evs = [...(n.events ?? [])];
            const existingIdx = evs.findIndex(
              (ev) => ev.type === 'valueChanged' && !ev.action?.trim(),
            );
            if (existingIdx >= 0) {
              evs[existingIdx] = { ...evs[existingIdx], action: act };
            } else {
              evs.push({ type: 'valueChanged', action: act });
            }
            return { ...n, events: evs };
          });
        },
        undefined,
        { label: bi(`为 ${nodeId} 启用实测拖动回写`, `Enable live drag writeback for ${nodeId}`) },
      );
      setStepWiredInteraction(true);
      setStepWiredReason(bi(`启用 ${nodeId} 回写`, `Writeback on ${nodeId}`));
      showUndoFeedback(
        tr(
          `已为 ${nodeId} 启用实测交互回写动作`,
          `Enabled live interactive writeback action on ${nodeId}`,
        ),
      );
    },
    [commitScreenTransform, showUndoFeedback],
  );

  const handleInstantiateTemplate = useCallback(
    (
      templateId: string,
      explicitTargetContainer?: string,
      insertPosition: 'after-selected' | 'end' | 'start' = 'after-selected',
    ) => {
      const targetParentPath = explicitTargetContainer || resolveInsertContainerPath();
      const parentItem = layerMap.get(targetParentPath);
      const parentFrame = frameByPath.get(targetParentPath);
      const inFlexParent = parentFrame?.layoutType === 'flex';
      const inGridParent = parentFrame?.layoutType === 'grid';
      const offset = ((parentItem?.children.length ?? 0) % 6) * 16;

      let insertIndex: number | undefined;
      if (insertPosition === 'start') {
        insertIndex = 0;
      } else if (
        insertPosition === 'after-selected' &&
        selectedTreeItem &&
        selectedTreeItem.parentPath === targetParentPath &&
        parentItem
      ) {
        const siblingIdx = parentItem.children.findIndex((c) => c.path === selectedTreeItem.path);
        if (siblingIdx >= 0) {
          insertIndex = siblingIdx + 1;
        }
      }

      const resolution = sidecarMetaRef.current.canvasResolution;
      const result = editScreen(
        bundle,
        targetParentPath,
        (screenBundle) => {
          const screenId = targetParentPath.split('/').filter(Boolean)[0];
          const screen = resolveStudioAsset(bundle, 'viewScreen', screenId, resolution);
          const template = resolveStudioAsset(
            bundle,
            'viewTemplate',
            templateId,
            resolution,
          )?.asset;
          if (!template)
            throw new Error(`Template '${templateId}' is unavailable at this canvas resolution.`);
          const authored = screen && getStudioAssetAtLocation(bundle, screen.location);
          assertTemplateCoverage(bundle, { type: 'screen', id: screenId, asset: authored }, [
            { type: 'templateRef', templateId },
          ]);
          return instantiateTemplateInBundle(screenBundle, templateId, targetParentPath, {
            inFlexParent,
            inGridParent,
            x: 24 + offset,
            y: 24 + offset,
            insertIndex,
            template,
          });
        },
        resolution,
      );
      if (result?.newPath) {
        const { bundle: nextBundle, newPath } = result;
        setSelectedPaths([newPath]);
        layerSelectionAnchorRef.current = newPath;
        commitBundleChange(nextBundle, undefined, undefined, {
          label: bi(`插入组件 ${templateId}`, `Insert component ${templateId}`),
        });
        const parentName = targetParentPath.split('/').filter(Boolean).pop() ?? targetParentPath;
        showUndoFeedback(
          tr(
            `已在「${parentName}」中插入组件实例 ${templateId}`,
            `Inserted component instance ${templateId} into "${parentName}"`,
          ),
        );
      }
    },
    [
      bundle,
      commitBundleChange,
      editScreen,
      frameByPath,
      layerMap,
      resolveInsertContainerPath,
      selectedTreeItem,
      showUndoFeedback,
    ],
  );

  const handleUpdateTemplateMaster = useCallback(
    (templateId: string, relPath: string, patch: TemplateMasterPatch) => {
      let updatedInstances: number | undefined;
      const patchKeys = [
        ...Object.keys(patch.style ?? {}),
        ...Object.keys(patch.layout ?? {}),
        ...Object.keys(patch.placement ?? {}),
      ].join(',');
      commitBundleTransform(
        (latest) => {
          const template = resolveStudioAsset(
            latest,
            'viewTemplate',
            templateId,
            sidecarMetaRef.current.canvasResolution,
            { omitAmbiguous: true },
          );
          if (!template) {
            setKernelError(
              `Template '${templateId}' is unavailable or ambiguous at this canvas resolution.`,
            );
            return latest;
          }
          try {
            const res = patchTemplateMasterInBundle(latest, templateId, relPath, patch, template);
            updatedInstances = res.instanceCount;
            return res.bundle;
          } catch (error) {
            setKernelError(error instanceof Error ? error.message : String(error));
            return latest;
          }
        },
        undefined,
        undefined,
        {
          label: bi(`修改组件母版 ${templateId}`, `Edit component master ${templateId}`),
          coalesceKey: `tpl-master:${templateId}:${relPath}:${patchKeys}`,
        },
      );
      if (updatedInstances === undefined) return;
      showUndoFeedback(
        tr(
          `已更新组件母版「${templateId}」（全部 ${Math.max(1, updatedInstances)} 处实例同步生效）`,
          `Updated component master "${templateId}" (${Math.max(1, updatedInstances)} instance(s) updated)`,
        ),
      );
    },
    [commitBundleTransform, showUndoFeedback],
  );

  const handleSetBindingFormat = useCallback(
    (nodePath: string, fmt: { prefix?: string; suffix?: string } | null) => {
      const nextFormats = { ...sidecarMetaRef.current.bindingFormats };
      if (fmt && (fmt.prefix || fmt.suffix)) {
        nextFormats[nodePath] = {
          ...(fmt.prefix ? { prefix: fmt.prefix } : {}),
          ...(fmt.suffix ? { suffix: fmt.suffix } : {}),
        };
      } else {
        delete nextFormats[nodePath];
      }
      const nextMeta: StudioSidecarMeta = {
        ...sidecarMetaRef.current,
        bindingFormats: Object.keys(nextFormats).length > 0 ? nextFormats : undefined,
      };
      sidecarMetaRef.current = nextMeta;
      setSidecarMeta(nextMeta);

      // Immediately reflect updated format on the LVGL canvas using active sim value or peer range control's default
      const bridge = bridgeRef.current;
      if (bridge) {
        const allBinds = listAllBindingsInBundle(bundleRef.current, nextMeta.canvasResolution);
        const entry = allBinds.find(
          (b) => b.nodePath === nodePath && b.fieldPath === 'labelProps.text',
        );
        if (entry) {
          const sim = appliedSimVariablesRef.current[entry.storeKey];
          let companionSimVal: string | undefined;
          if (!sim) {
            for (const [k, s] of Object.entries(appliedSimVariablesRef.current)) {
              if (isCompanionTextBindingKey(k, entry.storeKey)) {
                companionSimVal = s.value;
                break;
              }
            }
          }
          const peerRange = allBinds.find(
            (b) =>
              (b.storeKey === entry.storeKey ||
                isCompanionTextBindingKey(b.storeKey, entry.storeKey)) &&
              b.fieldPath === 'rangeProps.value' &&
              b.defaultValue &&
              !b.defaultValue.startsWith('('),
          );
          const rawVal = sim?.value ?? companionSimVal ?? peerRange?.defaultValue;
          if (rawVal !== undefined) {
            const delivered = `${fmt?.prefix ?? ''}${rawVal}${fmt?.suffix ?? ''}`;
            void bridge
              .setBinding(nodePath, entry.storeKey, delivered)
              .then(() => bridge.queryFrames())
              .then((fr) => setFrames(fr))
              .catch(() => undefined);
          }
        }
      }
    },
    [],
  );

  const handleWrapLabelWithUnit = useCallback(
    (labelPath: string, unitText: string) => {
      const res = editScreen(bundleRef.current, labelPath, (screenBundle) =>
        wrapLabelWithUnitSiblingInBundle(screenBundle, labelPath, unitText),
      );
      if (!res?.groupPath || !res.valueLabelPath) return;
      const valuePath = res.valueLabelPath;
      commitBundleChange(
        res.bundle,
        undefined,
        (meta) => {
          const prevFmt = meta.bindingFormats?.[labelPath];
          const nextFormats = { ...meta.bindingFormats };
          delete nextFormats[labelPath];
          // Preserve any prefix (e.g. "当前亮度 ") on the inner value label while dropping the now-static suffix
          if (prevFmt?.prefix) {
            nextFormats[valuePath] = { prefix: prevFmt.prefix };
          }
          const nextNodes = { ...meta.nodes };
          if (nextNodes[labelPath]) {
            nextNodes[valuePath] = nextNodes[labelPath];
            delete nextNodes[labelPath];
          }
          return {
            ...meta,
            nodes: nextNodes,
            bindingFormats: Object.keys(nextFormats).length > 0 ? nextFormats : undefined,
          };
        },
        {
          label: bi(
            `将数值拆分为 数值+${unitText} 行`,
            `Split value into Value + ${unitText} row`,
          ),
        },
      );
      setSelectedPaths([res.groupPath]);
      layerSelectionAnchorRef.current = res.groupPath;
      showUndoFeedback(
        tr(
          `已拆分为横向行「动态数值 + ${unitText}」，真机零代码直接带单位显示`,
          `Split into horizontal row "Dynamic Value + ${unitText}" for zero-code unit display on hardware`,
        ),
      );
    },
    [commitBundleChange, editScreen, showUndoFeedback],
  );

  const handleUpdateTemplateOverride = useCallback(
    (
      instancePath: string,
      relPath: string,
      patch: Record<string, unknown>,
      actionLabel?: string,
      coalesceKey?: string,
    ) => {
      const id = instancePath.split('/').filter(Boolean).pop() ?? tr('组件实例', 'Instance');
      commitScreenTransform(
        instancePath,
        (latest) =>
          updateTemplateOverrideOnScreen(
            latest,
            instancePath,
            relPath,
            patch,
            sidecarMetaRef.current.canvasResolution,
          ),
        undefined,
        { label: actionLabel ?? bi(`修改组件实例 ${id}`, `Edit component instance ${id}`), coalesceKey },
      );
    },
    [commitScreenTransform],
  );

  const handleResetTemplateOverride = useCallback(
    (instancePath: string, relPath?: string) => {
      const id = instancePath.split('/').filter(Boolean).pop() ?? tr('组件实例', 'Instance');
      try {
        commitBundleTransform(
          (latest) => resetTemplateOverrideInBundle(
            latest, instancePath, relPath, sidecarMetaRef.current.canvasResolution,
          ),
          undefined,
          undefined,
          { label: bi(`重置组件实例 ${id}`, `Reset component instance ${id}`) },
        );
      } catch (error) {
        setKernelError(error instanceof Error ? error.message : String(error));
      }
    },
    [commitBundleTransform],
  );

  const handleDetachTemplate = useCallback(
    (instancePath: string, unbind?: { path: string; field: string }) => {
      const id = instancePath.split('/').filter(Boolean).pop() ?? tr('组件实例', 'Instance');
      const resolution = sidecarMetaRef.current.canvasResolution;
      const label = unbind
        ? bi(`拆离并解绑组件实例 ${id}`, `Detach & unbind component instance ${id}`)
        : bi(`脱离组件模板 ${id}`, `Detach component template ${id}`);
      try {
        let result: ReturnType<typeof detachTemplateWithPaths>;
        const warnings: string[] = [];
        commitBundleTransform(
          (latest) => {
            result = detachTemplateWithPaths(latest, instancePath, resolution, unbind);
            warnings.push(...result.warnings);
            return result.bundle;
          },
          undefined,
          (prevMeta) =>
            result.remappedPaths.reduce(
              (meta, { oldPath, newPath }) =>
                remapSidecarPathMetadata(result.bundle, meta, oldPath, newPath),
              prevMeta,
            ),
          { label },
        );
        if (warnings.length) showUndoFeedback(warnings.join(' '));
      } catch (error) {
        setKernelError(error instanceof Error ? error.message : String(error));
      }
    },
    [commitBundleTransform, showUndoFeedback],
  );

  const handleDetachTemplateAndUnbind = useCallback(
    (instancePath: string, path: string, field: string) =>
      handleDetachTemplate(instancePath, { path, field }),
    [handleDetachTemplate],
  );

  const handlePushOverridesToTemplate = useCallback(
    (instancePath: string) => {
      let res: ReturnType<typeof pushInstanceOverridesToTemplateInBundle>;
      try {
        res = pushInstanceOverridesToTemplateInBundle(
          bundle,
          instancePath,
          sidecarMetaRef.current.canvasResolution,
        );
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
        return;
      }
      if (res.templateId && res.instanceCount > 0) {
        commitBundleChange(res.bundle, activeScreenIdRef.current, undefined, {
          label: bi(`同步样式到模板 ${res.templateId}`, `Push style to template ${res.templateId}`),
        });
        showUndoFeedback(
          tr(
            `已同步到当前组件母版「${res.templateId}」`,
            `Synced overrides to component master "${res.templateId}"`,
          ),
        );
      }
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleUploadImageFile = useCallback(
    async (file: File, targetNodePath?: string) => {
      const gen = workspaceGenRef.current;
      const resolution = sidecarMetaRef.current.canvasResolution;
      const { bytes, fileName, width, height } = await readLocalImageFile(file);
      if (gen !== workspaceGenRef.current) return;
      const baseName = fileName.replace(/\.[^.]+$/, '');
      const cleanId = baseName.replace(/[^a-zA-Z0-9_]/g, '_') || `img_${Date.now()}`;
      let uploadedId = cleanId;
      commitBundleTransform(
        (latest) => {
          uploadedId = allocateUniqueImageId(latest, cleanId);
          const nextBundle = registerImageAssetInBundle(latest, {
            id: uploadedId,
            fileName,
            bytes,
            width,
            height,
          });
          if (!targetNodePath) return nextBundle;
          return (
            editScreen(
              nextBundle,
              targetNodePath,
              (screenBundle) => ({
                bundle: updateNodeInBundle(screenBundle, targetNodePath, (node) => ({
                  ...node,
                  imageProps: { ...node.imageProps, src: `\${image.${uploadedId}}` },
                })),
              }),
              resolution,
            )?.bundle ?? latest
          );
        },
        undefined,
        undefined,
        { label: bi(`上传图片 ${uploadedId}`, `Upload image ${uploadedId}`) },
      );
    },
    [commitBundleTransform, editScreen],
  );

  const handleReplaceImageAsset = useCallback(
    async (imageId: string, file: File) => {
      const gen = workspaceGenRef.current;
      const { bytes, fileName, width, height } = await readLocalImageFile(file);
      if (gen !== workspaceGenRef.current) return;
      let replaceError: string | undefined;
      let updatedRefs = 0;
      commitBundleTransform(
        (latest) => {
          const res = replaceImageAssetInBundle(latest, imageId, {
            fileName,
            bytes,
            width,
            height,
          });
          if (res.error) {
            replaceError = res.error;
            return latest;
          }
          updatedRefs = res.updatedRefs;
          return res.bundle;
        },
        undefined,
        undefined,
        { label: bi(`替换图片资源 ${imageId}`, `Replace image asset ${imageId}`) },
      );
      if (replaceError) {
        setKernelError(replaceError);
        return;
      }
      showUndoFeedback(
        tr(
          `已替换图片「${imageId}」(${width}×${height})，${updatedRefs} 处控件引用已同步更新`,
          `Replaced image "${imageId}" (${width}×${height}); ${updatedRefs} widget reference(s) updated`,
        ),
      );
    },
    [commitBundleTransform, showUndoFeedback],
  );

  const handleCopySelected = useCallback(() => {
    const valid = selectedPaths.filter((p) => p !== screenRootPath);
    if (valid.length === 0) return;
    const nodes = valid
      .map((p) => layerMap.get(p)?.node)
      .filter((n): n is JsonUiNode => Boolean(n))
      .map((n) => structuredClone(n));
    if (nodes.length > 0) {
      setClipboardNodes(nodes);
    }
  }, [layerMap, screenRootPath, selectedPaths]);

  const handlePasteNodes = useCallback(() => {
    if (clipboardNodes.length === 0) return;
    const targetParent = resolveInsertContainerPath();
    const result = editScreen(bundle, targetParent, (screenBundle) =>
      pasteNodesIntoBundle(
        screenBundle,
        clipboardNodes,
        targetParent,
        16,
        sidecarMeta.canvasResolution.density,
      ),
    );
    if (result?.pastedPaths.length) {
      const { bundle: nextBundle, pastedPaths } = result;
      setSelectedPaths(pastedPaths);
      commitBundleChange(nextBundle, undefined, undefined, {
        label: bi(`粘贴 ${pastedPaths.length} 个控件`, `Paste ${pastedPaths.length} widget(s)`),
      });
    }
  }, [
    bundle,
    clipboardNodes,
    commitBundleChange,
    editScreen,
    resolveInsertContainerPath,
    sidecarMeta.canvasResolution.density,
  ]);

  const handleGroupSelected = useCallback(() => {
    const valid = selectedPaths.filter((p) => p !== screenRootPath);
    if (valid.length === 0) return;
    const result = editScreen(bundle, valid[0], (screenBundle) =>
      groupNodesIntoContainer(
        screenBundle,
        valid,
        frameByPath,
        sidecarMeta.canvasResolution.density,
      ),
    );
    if (result?.groupPath) {
      const { bundle: nextBundle, groupPath, remappedPaths } = result;
      setSelectedPaths([groupPath]);
      commitBundleChange(
        nextBundle,
        undefined,
        (prevMeta) =>
          remappedPaths.reduce(
            (meta, { oldPath, newPath }) =>
              remapSidecarPathMetadata(nextBundle, meta, oldPath, newPath),
            prevMeta,
          ),
        {
          label: bi(
            `编组为 ${groupPath.split('/').pop() ?? 'group'}`,
            `Group as ${groupPath.split('/').pop() ?? 'group'}`,
          ),
        },
      );
    }
  }, [
    bundle,
    commitBundleChange,
    editScreen,
    frameByPath,
    screenRootPath,
    selectedPaths,
    sidecarMeta.canvasResolution.density,
  ]);

  const handleUngroupSelected = useCallback(() => {
    if (!primarySelectedPath || primarySelectedPath === screenRootPath) return;
    const result = editScreen(bundle, primarySelectedPath, (screenBundle) =>
      ungroupContainerNode(
        screenBundle,
        primarySelectedPath,
        frameByPath,
        sidecarMeta.canvasResolution.density,
      ),
    );
    if (result?.releasedPaths.length) {
      const { bundle: nextBundle, releasedPaths, remappedPaths } = result;
      setSelectedPaths(releasedPaths);
      commitBundleChange(
        nextBundle,
        undefined,
        (prevMeta) =>
          remappedPaths.reduce(
            (meta, { oldPath, newPath }) =>
              remapSidecarPathMetadata(nextBundle, meta, oldPath, newPath),
            prevMeta,
          ),
        {
          label: bi(
            `解组 ${primarySelectedPath.split('/').pop() ?? '容器'}`,
            `Ungroup ${primarySelectedPath.split('/').pop() ?? 'container'}`,
          ),
        },
      );
    }
  }, [
    bundle,
    commitBundleChange,
    editScreen,
    frameByPath,
    primarySelectedPath,
    screenRootPath,
    sidecarMeta.canvasResolution.density,
  ]);

  const handleCommitRename = useCallback(
    (targetPath: string, nextId: string) => {
      const res = editScreen(bundle, targetPath, (screenBundle) =>
        renameNodeInBundle(screenBundle, targetPath, nextId),
      );
      if (!res) return;
      if (res.error) {
        setRenameError(res.error);
        return;
      }
      setRenameError('');
      setRenamingPath(null);
      if (res.newPath && res.newPath !== targetPath) {
        const renamedTo = res.newPath;
        const remapPath = (p: string) =>
          p === targetPath
            ? renamedTo
            : p.startsWith(`${targetPath}/`)
              ? `${renamedTo}${p.slice(targetPath.length)}`
              : p;
        setSelectedPaths((prev) => prev.map(remapPath));
        commitBundleChange(
          res.bundle,
          undefined,
          (prevMeta) => {
            const nextNodes: StudioSidecarMeta['nodes'] = {};
            for (const [k, v] of Object.entries(prevMeta.nodes)) {
              nextNodes[remapPath(k)] = v;
            }
            let nextFormats: StudioSidecarMeta['bindingFormats'];
            if (prevMeta.bindingFormats) {
              const remapped: NonNullable<StudioSidecarMeta['bindingFormats']> = {};
              for (const [k, v] of Object.entries(prevMeta.bindingFormats)) {
                remapped[remapPath(k)] = v;
              }
              nextFormats = Object.keys(remapped).length > 0 ? remapped : undefined;
            }
            return { ...prevMeta, nodes: nextNodes, bindingFormats: nextFormats };
          },
          {
            label: bi(
              `重命名 ${targetPath.split('/').pop() ?? ''} → ${nextId}`,
              `Rename ${targetPath.split('/').pop() ?? ''} → ${nextId}`,
            ),
          },
        );
      }
    },
    [bundle, commitBundleChange, editScreen],
  );

  const handleToggleLock = useCallback((path: string) => {
    setSidecarMeta((prev) => {
      const cur = prev.nodes[path] ?? {};
      return {
        ...prev,
        nodes: {
          ...prev.nodes,
          [path]: { ...cur, locked: !cur.locked },
        },
      };
    });
  }, []);

  const handleToggleCollapse = useCallback((path: string) => {
    setSidecarMeta((prev) => {
      const cur = prev.nodes[path] ?? {};
      return {
        ...prev,
        nodes: {
          ...prev.nodes,
          [path]: { ...cur, collapsed: !cur.collapsed },
        },
      };
    });
  }, []);

  const handleToggleHidden = useCallback(
    (path: string) => {
      const id = path.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitScreenTransform(
        path,
        (latest) =>
          updateNodeInBundle(latest, path, (node) => ({
            ...node,
            commonProps: {
              ...node.commonProps,
              hidden: !node.commonProps?.hidden,
            },
          })),
        undefined,
        { label: bi(`切换 ${id} 显隐`, `Toggle visibility of ${id}`) },
      );
    },
    [commitScreenTransform],
  );

  const handleMoveNodeInTree = useCallback(
    (sourcePath: string, targetPath: string, position: LayerDropPosition) => {
      const res = editScreen(bundle, sourcePath, (screenBundle) =>
        moveNodeInTree(
          screenBundle,
          sourcePath,
          targetPath,
          position,
          frameByPath,
          sidecarMeta.canvasResolution.density,
        ),
      );
      if (res?.newPath) {
        const nextBundle = res.bundle;
        const nextPath = res.newPath;
        setSelectedPaths([nextPath]);
        commitBundleChange(
          nextBundle,
          undefined,
          (prevMeta) => remapSidecarPathMetadata(nextBundle, prevMeta, sourcePath, nextPath),
          {
            label: bi(
              `调整 ${sourcePath.split('/').pop() ?? '控件'} 层级`,
              `Move ${sourcePath.split('/').pop() ?? 'widget'} in tree`,
            ),
          },
        );
      }
    },
    [bundle, commitBundleChange, editScreen, frameByPath, sidecarMeta.canvasResolution.density],
  );

  const handleReorderZIndex = useCallback(
    (direction: 'front' | 'back' | 'forward' | 'backward') => {
      if (!primarySelectedPath || primarySelectedPath === screenRootPath) return;
      const id = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitScreenTransform(
        primarySelectedPath,
        (latest) => reorderLayerZIndex(latest, primarySelectedPath, direction),
        undefined,
        { label: bi(`调整 ${id} 叠放顺序`, `Reorder z-index of ${id}`) },
      );
    },
    [commitScreenTransform, primarySelectedPath, screenRootPath],
  );

  const handleCommitInlineText = useCallback(() => {
    if (!inlineTextEdit) return;
    const { targetPath, text } = inlineTextEdit;
    const id = targetPath.split('/').filter(Boolean).pop() ?? tr('文本', 'Label');
    setInlineTextEdit(null);
    setStepEditedContent(true);
    commitScreenTransform(
      targetPath,
      (latest) =>
        updateNodeInBundle(latest, targetPath, (node) => ({
          ...node,
          labelProps: { ...node.labelProps, text },
        })),
      undefined,
      { label: bi(`修改 ${id} 文字内容`, `Edit text of ${id}`) },
    );
  }, [commitScreenTransform, inlineTextEdit]);

  useEffect(() => {
    if (inlineTextEdit) {
      window.setTimeout(() => {
        inlineTextInputRef.current?.focus();
        inlineTextInputRef.current?.select();
      }, 0);
    }
  }, [inlineTextEdit]);

  const handleAlignSelected = useCallback(
    (kind: AlignmentKind) => {
      commitScreenTransform(
        screenRootPath,
        (latest) =>
          alignSelectedNodesInBundle(
            latest,
            selectedPaths.filter((p) => p !== screenRootPath),
            kind,
            frameByPath,
            selectedParentFrame,
            sidecarMeta.canvasResolution.density,
          ),
        undefined,
        { label: bi('对齐控件', 'Align widgets') },
      );
    },
    [
      commitScreenTransform,
      frameByPath,
      screenRootPath,
      selectedParentFrame,
      selectedPaths,
      sidecarMeta.canvasResolution.density,
    ],
  );

  const handleAlignGrid = useCallback(
    (h: 'left' | 'centerX' | 'right', v: 'top' | 'centerY' | 'bottom') => {
      const targets = selectedPaths.filter((p) => p !== screenRootPath);
      if (targets.length === 0) return;
      commitScreenTransform(
        screenRootPath,
        (latest) =>
          alignSelectedNodes2DInBundle(
            latest,
            targets,
            { horizontal: h, vertical: v },
            frameByPath,
            selectedParentFrame,
            sidecarMeta.canvasResolution.density,
          ),
        undefined,
        { label: bi('九宫格对齐控件', 'Grid-align widgets') },
      );
      showUndoFeedback(tr('已对齐控件位置', 'Aligned widget position'));
    },
    [
      commitScreenTransform,
      frameByPath,
      screenRootPath,
      selectedParentFrame,
      selectedPaths,
      showUndoFeedback,
      sidecarMeta.canvasResolution.density,
    ],
  );

  const handleApplySemanticTheme = useCallback(
    (preset: SemanticThemePreset) => {
      const res = applySemanticThemeToBundle(bundle, preset);
      commitBundleChange(res.bundle, undefined, undefined, {
        label: biFrom(() => tr(`切换主题：${preset.name}`, `Apply theme: ${preset.name}`)),
      });
      setShowThemeBar(false);
      showUndoFeedback(
        tr(
          `已应用「${preset.name}」语义主题（更新了 constants/default.json 与 ${res.updatedScreens} 个页面）`,
          `Applied "${preset.name}" semantic theme (updated constants/default.json and ${res.updatedScreens} screen(s))`,
        ),
      );
    },
    [bundle, commitBundleChange, showUndoFeedback],
  );

  const handleApplyOverflowRepair = useCallback(
    (ov: OverflowFrameInfo, option: OverflowRepairOption) => {
      setRepairPreviewBox(null);
      commitScreenTransform(ov.path, option.apply, undefined, {
        label: bi(`修复 ${ov.id} 越界：${option.label}`, `Fix overflow on ${ov.id}: ${option.label}`),
      });
      showUndoFeedback(
        tr(`已修复 ${ov.id} 越界：${option.label}`, `Fixed overflow on ${ov.id}: ${option.label}`),
      );
    },
    [commitScreenTransform, showUndoFeedback],
  );

  useEffect(() => {
    if (!showThemeBar && !showHistoryPopover && !showShortcutsPopover && !showAgentPopover) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        showThemeBar &&
        !themePopoverRef.current?.contains(target) &&
        !themeBtnRef.current?.contains(target)
      ) {
        setShowThemeBar(false);
      }
      if (
        showHistoryPopover &&
        !historyPopoverRef.current?.contains(target) &&
        !historyBtnRef.current?.contains(target)
      ) {
        setShowHistoryPopover(false);
      }
      if (
        showAgentPopover &&
        !agentPopoverRef.current?.contains(target) &&
        !agentBtnRef.current?.contains(target)
      ) {
        setShowAgentPopover(false);
      }
      if (showShortcutsPopover) {
        const el = target as HTMLElement | null;
        if (!el?.closest?.('.shortcuts-popover') && !el?.closest?.('.canvas-floating-dock')) {
          setShowShortcutsPopover(false);
        }
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowThemeBar(false);
        setShowHistoryPopover(false);
        setShowShortcutsPopover(false);
        setShowAgentPopover(false);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onDocKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onDocKey);
    };
  }, [showThemeBar, showHistoryPopover, showShortcutsPopover, showAgentPopover]);

  const captureAllScreenThumbnails = useCallback(async () => {
    if (kernelStatusRef.current !== 'ready' || thumbnailCaptureInProgressRef.current) return;
    thumbnailCaptureInProgressRef.current = true;
    setCapturingThumbs(true);
    const targetBundle = bundleRef.current;
    const meta = sidecarMetaRef.current;
    const { width, height, density } = meta.canvasResolution;
    const surface = document.createElement('div');
    surface.style.cssText = 'position: fixed; top: 0; left: -10000px; visibility: hidden';
    const renderCanvas = surface.appendChild(document.createElement('canvas'));
    document.body.append(surface);
    const nextThumbs: Record<string, string> = {};
    let bridge: StudioWasmBridge | undefined;
    try {
      // Overview mounts its screens in a separate runtime from the editor and Agent.
      ({ bridge } = await createWasmAtResolution(
        renderCanvas,
        width,
        height,
        density,
        targetBundle,
        activeScreenIdRef.current,
        { metaOverride: meta },
      ));
      const visualDocument = await bridge.queryVisualDocumentForBundle(
        targetBundle,
        meta.canvasResolution,
      );
      if (!visualDocument) return;
      const canvasEl = document.createElement('canvas');
      for (const screenId of visualDocument.screenIds) {
        await bridge.mountScreen(screenId);
        await replaySimVariablesOnScreen(bridge, targetBundle, screenId, true, meta);
        const snap = await bridge.captureRgbaSnapshot();
        if (snap) {
          canvasEl.width = snap.width;
          canvasEl.height = snap.height;
          const ctx = canvasEl.getContext('2d');
          if (ctx) {
            const imgData = new ImageData(
              new Uint8ClampedArray(snap.pixels),
              snap.width,
              snap.height,
            );
            ctx.putImageData(imgData, 0, 0);
            nextThumbs[screenId] = canvasEl.toDataURL('image/png');
          }
        }
      }
      if (targetBundle === bundleRef.current && meta === sidecarMetaRef.current) {
        setScreenThumbnails(nextThumbs);
      }
    } catch {
      // Ignore transient capture errors
    } finally {
      try {
        await bridge?.shutdown();
      } finally {
        surface.remove();
        thumbnailCaptureInProgressRef.current = false;
        setCapturingThumbs(false);
      }
    }
  }, [createWasmAtResolution, replaySimVariablesOnScreen]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltPressed(true);
      }
      const target = e.target as HTMLElement | null;
      if (
        isEditableFocusedElement() ||
        (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) ||
        target?.isContentEditable
      )
        return;

      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        handleCopySelected();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        handlePasteNodes();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) handleUngroupSelected();
        else handleGroupSelected();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        setViewport({ panX: 0, panY: 0, zoom: 1 });
        return;
      }

      if (e.key === 'F2' && primarySelectedPath && primarySelectedPath !== screenRootPath) {
        e.preventDefault();
        setLeftTab('layers');
        setRenameError('');
        setRenamingPath(primarySelectedPath);
        return;
      }

      // Single-key tool & layer-order shortcuts (when no modifier is held)
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') {
          setActiveDrawPreset(null);
          return;
        }
        if (k === 'f') {
          setActiveDrawPreset('container');
          return;
        }
        if (k === 't') {
          setActiveDrawPreset('label');
          return;
        }
        if (k === 'b') {
          setActiveDrawPreset('button');
          return;
        }
        if (k === 'i') {
          setActiveDrawPreset('image');
          return;
        }
        if (k === 'l') {
          setActiveDrawPreset('line');
          return;
        }
        if (e.key === ']') {
          handleReorderZIndex('front');
          return;
        }
        if (e.key === '[') {
          handleReorderZIndex('back');
          return;
        }
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        handleDeleteSelected();
        return;
      }

      if (e.key === 'Escape') {
        if (activeDrawPreset) {
          setActiveDrawPreset(null);
        } else if (selectedPaths.length > 1) {
          setSelectedPaths([primarySelectedPath]);
        } else if (selectedTreeItem?.parentPath) {
          setSelectedPaths([selectedTreeItem.parentPath]);
        }
        return;
      }

      if (
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown') &&
        primarySelectedPath &&
        primarySelectedPath !== screenRootPath
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const parentLayout = selectedParentFrame?.layoutType ?? 'none';

        if (parentLayout === 'flex' && selectedParentItem && selectedTreeItem) {
          const isRow =
            selectedParentFrame?.flexFlow === 'row' || selectedParentFrame?.flexFlow === 'rowWrap';
          const deltaIdx =
            (isRow && e.key === 'ArrowRight') || (!isRow && e.key === 'ArrowDown')
              ? 1
              : (isRow && e.key === 'ArrowLeft') || (!isRow && e.key === 'ArrowUp')
                ? -1
                : 0;
          if (deltaIdx !== 0) {
            const idx = selectedParentItem.children.findIndex((c) => c.id === selectedTreeItem.id);
            if (idx >= 0) {
              const insertAt = deltaIdx > 0 ? idx + 2 : idx - 1;
              if (insertAt >= 0 && insertAt <= selectedParentItem.children.length) {
                commitScreenTransform(selectedParentItem.path, (latest) =>
                  reorderChildInBundle(
                    latest,
                    selectedParentItem.path,
                    selectedTreeItem.id,
                    insertAt,
                  ),
                );
              }
            }
          }
          return;
        }

        if (parentLayout === 'none') {
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          const moves = selectedPaths
            .filter((p) => p !== screenRootPath)
            .map((p) => {
              const f = frameByPath.get(p);
              return {
                path: p,
                nextLocalX: (f?.localX ?? 0) + dx,
                nextLocalY: (f?.localY ?? 0) + dy,
                deltaX: dx,
                deltaY: dy,
              };
            });
          if (moves.length > 0) {
            commitScreenTransform(
              primarySelectedPath,
              (latest) =>
                applyFreeMoveToBundle(latest, moves, sidecarMeta.canvasResolution.density),
              undefined,
              {
                label: bi('微调控件位置', 'Nudge widgets'),
                coalesceKey: `nudge:${selectedPaths.join(',')}`,
              },
            );
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltPressed(false);
      if (e.code === 'Space') setSpacePressed(false);
    };

    const onBlur = () => {
      setAltPressed(false);
      setSpacePressed(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    activeDrawPreset,
    commitScreenTransform,
    frameByPath,
    handleCopySelected,
    handleDeleteSelected,
    handleDuplicateSelected,
    handleGroupSelected,
    handlePasteNodes,
    handleRedo,
    handleReorderZIndex,
    handleUndo,
    handleUngroupSelected,
    primarySelectedPath,
    screenRootPath,
    selectedParentFrame,
    selectedParentItem,
    selectedPaths,
    selectedTreeItem,
    sidecarMeta.canvasResolution.density,
  ]);

  const clientToCanvas = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const svgEl = svgRef.current;
      if (!svgEl) return { x: 0, y: 0 };
      const rect = svgEl.getBoundingClientRect();
      return {
        x: (clientX - rect.left) / viewport.zoom,
        y: (clientY - rect.top) / viewport.zoom,
      };
    },
    [viewport.zoom],
  );

  const handleViewportWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const vpEl = viewportRef.current;
      if (!vpEl) return;
      const rect = vpEl.getBoundingClientRect();
      const vpCenterX = rect.left + rect.width / 2;
      const vpCenterY = rect.top + rect.height / 2;
      const cursorOffsetX = e.clientX - vpCenterX;
      const cursorOffsetY = e.clientY - vpCenterY;

      setViewport((prev) => {
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextZoom = Math.min(4, Math.max(0.25, Number((prev.zoom * factor).toFixed(3))));
        const ratio = nextZoom / prev.zoom;
        return {
          zoom: nextZoom,
          panX: cursorOffsetX - (cursorOffsetX - prev.panX) * ratio,
          panY: cursorOffsetY - (cursorOffsetY - prev.panY) * ratio,
        };
      });
    } else {
      setViewport((prev) => ({
        ...prev,
        panX: prev.panX - (e.shiftKey ? e.deltaY : e.deltaX) * 0.65,
        panY: prev.panY - (e.shiftKey ? 0 : e.deltaY) * 0.65,
      }));
    }
  }, []);

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button === 1 || (e.button === 0 && spacePressed)) {
      e.preventDefault();
      sessionRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: viewport.panX,
        startPanY: viewport.panY,
      };
      setIsPanning(true);
      return;
    }

    if (e.button === 0 && mode === 'design' && e.target === viewportRef.current) {
      const pt = clientToCanvas(e.clientX, e.clientY);
      if (activeDrawPreset) {
        sessionRef.current = {
          kind: 'draw',
          presetId: activeDrawPreset,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCanvasX: pt.x,
          startCanvasY: pt.y,
          currentCanvasX: pt.x,
          currentCanvasY: pt.y,
          active: false,
        };
      } else {
        const marqueeScope =
          selectedTreeItem &&
          (selectedTreeItem.type === 'container' || selectedTreeItem.type === 'viewScreen')
            ? selectedTreeItem.path
            : (selectedTreeItem?.parentPath ?? screenRootPath);
        sessionRef.current = {
          kind: 'marquee',
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCanvasX: pt.x,
          startCanvasY: pt.y,
          currentCanvasX: pt.x,
          currentCanvasY: pt.y,
          additive: e.shiftKey,
          scopeParentPath: marqueeScope,
          scopeSelectedWasContainer:
            Boolean(selectedTreeItem) &&
            selectedTreeItem?.type === 'container' &&
            selectedTreeItem.path !== screenRootPath,
          active: false,
        };
      }
    }
  };

  const handleOverlayPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (mode !== 'design') return;
    if (e.button === 1 || (e.button === 0 && spacePressed)) {
      e.preventDefault();
      sessionRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: viewport.panX,
        startPanY: viewport.panY,
      };
      setIsPanning(true);
      return;
    }
    if (e.button !== 0) return;

    const pt = clientToCanvas(e.clientX, e.clientY);

    // Draw tool mode: start creating a widget box on canvas
    if (activeDrawPreset) {
      sessionRef.current = {
        kind: 'draw',
        presetId: activeDrawPreset,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCanvasX: pt.x,
        startCanvasY: pt.y,
        currentCanvasX: pt.x,
        currentCanvasY: pt.y,
        active: false,
      };
      return;
    }

    const hitPath = pickCanvasNodeWithScope({
      canvasX: pt.x,
      canvasY: pt.y,
      frames,
      layerMap,
      sidecarMeta,
      selectedPaths,
      screenRootPath,
      deepSelect: e.ctrlKey || e.metaKey,
      drillDown: false,
    });

    if (!hitPath || hitPath === screenRootPath) {
      const marqueeScope = e.shiftKey
        ? selectedTreeItem &&
          (selectedTreeItem.type === 'container' || selectedTreeItem.type === 'viewScreen')
          ? selectedTreeItem.path
          : (selectedTreeItem?.parentPath ?? screenRootPath)
        : screenRootPath;
      sessionRef.current = {
        kind: 'marquee',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCanvasX: pt.x,
        startCanvasY: pt.y,
        currentCanvasX: pt.x,
        currentCanvasY: pt.y,
        additive: e.shiftKey,
        scopeParentPath: marqueeScope,
        scopeSelectedWasContainer:
          e.shiftKey &&
          Boolean(selectedTreeItem) &&
          selectedTreeItem?.type === 'container' &&
          selectedTreeItem.path !== screenRootPath,
        active: false,
      };
      if (!e.shiftKey) {
        layerSelectionAnchorRef.current = screenRootPath;
        setSelectedPaths([screenRootPath]);
      }
      return;
    }

    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      layerSelectionAnchorRef.current = hitPath;
      setSelectedPaths((prev) => {
        const clean = prev.filter((p) => p !== screenRootPath);
        if (clean.includes(hitPath)) {
          const rest = clean.filter((p) => p !== hitPath);
          return rest.length > 0 ? rest : [screenRootPath];
        }
        return [hitPath, ...clean];
      });
      return;
    }

    layerSelectionAnchorRef.current = hitPath;

    const hitItem = layerMap.get(hitPath);
    const parentPath = hitItem?.parentPath ?? screenRootPath;
    const parentFrame = frameByPath.get(parentPath) ?? null;
    const parentLayoutType = parentFrame?.layoutType ?? 'none';

    const keepMulti =
      selectedPaths.length > 1 &&
      selectedPaths.includes(hitPath) &&
      selectedPaths.every((p) => layerMap.get(p)?.parentPath === parentPath);

    const activeMovingPaths = keepMulti ? selectedPaths : [hitPath];
    if (!keepMulti && (selectedPaths.length !== 1 || selectedPaths[0] !== hitPath)) {
      setSelectedPaths([hitPath]);
    }

    const startFrames = new Map<string, WasmResolvedFrame>();
    for (const p of activeMovingPaths) {
      const f = frameByPath.get(p);
      if (f) startFrames.set(p, f);
    }

    if (startFrames.size === 0) return;

    sessionRef.current = {
      kind: 'move',
      startClientX: e.clientX,
      startClientY: e.clientY,
      active: false,
      primaryPath: hitPath,
      parentPath,
      parentLayoutType,
      movingPaths: activeMovingPaths,
      startFrames,
      lastDeltaX: 0,
      lastDeltaY: 0,
      previewBundle: null,
      flexReorder: null,
    };
  };

  // Handle double-click via native dblclick rather than PointerEvent.detail because
  // Chromium PointerEvent.detail stays 0 on pointerdown.
  const handleOverlayDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (mode !== 'design' || activeDrawPreset || spacePressed) return;
    const pt = clientToCanvas(e.clientX, e.clientY);

    const deepHit = pickCanvasNodeWithScope({
      canvasX: pt.x,
      canvasY: pt.y,
      frames,
      layerMap,
      sidecarMeta,
      selectedPaths,
      screenRootPath,
      deepSelect: true,
    });

    // If hitting an already-selected text/button node or directly hitting a label, open inline edit
    const candidatePath =
      deepHit && (selectedPaths.includes(deepHit) || layerMap.get(deepHit)?.type === 'label')
        ? deepHit
        : selectedPaths[0];
    if (candidatePath && candidatePath !== screenRootPath) {
      const editable = findEditableTextTargetPath(
        bundle,
        candidatePath,
        sidecarMeta.canvasResolution,
      );
      const editFrame = frameByPath.get(editable?.path ?? '');
      if (editable && editFrame) {
        setSelectedPaths([candidatePath]);
        setInlineTextEdit({
          targetPath: editable.path,
          box: {
            x: editFrame.x,
            y: editFrame.y,
            width: Math.max(80, editFrame.width),
            height: Math.max(24, editFrame.height),
          },
          text: editable.currentText,
        });
        return;
      }
    }

    // Otherwise drill down one level into nested containers
    const drilled = pickCanvasNodeWithScope({
      canvasX: pt.x,
      canvasY: pt.y,
      frames,
      layerMap,
      sidecarMeta,
      selectedPaths,
      screenRootPath,
      drillDown: true,
    });
    if (drilled) {
      setSelectedPaths([drilled]);
    }
  };

  const handleResizeHandlePointerDown = (
    e: React.PointerEvent<SVGRectElement>,
    handle: ResizeHandle,
  ) => {
    if (mode !== 'design' || e.button !== 0 || spacePressed || activeDrawPreset) return;
    e.stopPropagation();
    if (!primarySelectedPath || primarySelectedPath === screenRootPath || !primarySelectedFrame) {
      return;
    }
    const parentPath = selectedTreeItem?.parentPath || screenRootPath;
    const parentFrame = frameByPath.get(parentPath) ?? null;

    sessionRef.current = {
      kind: 'resize',
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      active: false,
      targetPath: primarySelectedPath,
      parentPath,
      parentLayoutType: parentFrame?.layoutType ?? 'none',
      parentFlexFlow: parentFrame?.flexFlow ?? 'column',
      startFrame: primarySelectedFrame,
      parentFrame,
      previewRect: {
        x: primarySelectedFrame.x,
        y: primarySelectedFrame.y,
        width: primarySelectedFrame.width,
        height: primarySelectedFrame.height,
      },
      previewBundle: null,
    };
  };

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess) return;

      if (sess.kind === 'pan') {
        const dx = e.clientX - sess.startClientX;
        const dy = e.clientY - sess.startClientY;
        setViewport((prev) => ({
          ...prev,
          panX: sess.startPanX + dx,
          panY: sess.startPanY + dy,
        }));
        return;
      }

      if (sess.kind === 'drag-guide') {
        const pt = clientToCanvas(e.clientX, e.clientY);
        const offset = Math.round(sess.axis === 'x' ? pt.x : pt.y);
        sess.currentOffset = offset;
        sess.active = true;
        setPreviewGuide({ axis: sess.axis, offset });
        return;
      }

      const distScreen = Math.hypot(e.clientX - sess.startClientX, e.clientY - sess.startClientY);
      if (!sess.active && distScreen < (sess.kind === 'draw' ? 6 : 3)) {
        return;
      }
      sess.active = true;

      if (sess.kind === 'draw') {
        const pt = clientToCanvas(e.clientX, e.clientY);
        sess.currentCanvasX = pt.x;
        sess.currentCanvasY = pt.y;
        setDrawBox({
          x: Math.round(Math.min(sess.startCanvasX, pt.x)),
          y: Math.round(Math.min(sess.startCanvasY, pt.y)),
          width: Math.round(Math.abs(pt.x - sess.startCanvasX)),
          height: Math.round(Math.abs(pt.y - sess.startCanvasY)),
        });
        return;
      }

      if (sess.kind === 'marquee') {
        const pt = clientToCanvas(e.clientX, e.clientY);
        sess.currentCanvasX = pt.x;
        sess.currentCanvasY = pt.y;
        setMarqueeBox({
          x: Math.min(sess.startCanvasX, pt.x),
          y: Math.min(sess.startCanvasY, pt.y),
          width: Math.abs(pt.x - sess.startCanvasX),
          height: Math.abs(pt.y - sess.startCanvasY),
        });
        return;
      }

      if (sess.kind === 'move') {
        let dx = (e.clientX - sess.startClientX) / viewport.zoom;
        let dy = (e.clientY - sess.startClientY) / viewport.zoom;
        if (e.shiftKey) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
          else dx = 0;
        }

        const parentItem = layerMap.get(sess.parentPath) ?? null;
        const parentFrame = frameByPath.get(sess.parentPath) ?? null;

        if (sess.parentLayoutType === 'none') {
          const primaryStart = sess.startFrames.get(sess.primaryPath);
          if (!primaryStart) return;

          const siblingFrames: WasmResolvedFrame[] = [];
          if (parentItem) {
            for (const sib of parentItem.children) {
              if (sess.movingPaths.includes(sib.path)) continue;
              const sf = frameByPath.get(sib.path);
              if (sf) siblingFrames.push(sf);
            }
          }

          const proposedPrimary: RectBox = {
            x: primaryStart.x + dx,
            y: primaryStart.y + dy,
            width: primaryStart.width,
            height: primaryStart.height,
          };

          const snapped = e.ctrlKey
            ? {
                rect: {
                  x: Math.round(proposedPrimary.x),
                  y: Math.round(proposedPrimary.y),
                  width: proposedPrimary.width,
                  height: proposedPrimary.height,
                },
                deltaSnapX: 0,
                deltaSnapY: 0,
                guides: [],
              }
            : snapMovingRect(proposedPrimary, parentFrame, siblingFrames, 5, sidecarMeta.guides);

          const appliedDx = snapped.rect.x - primaryStart.x;
          const appliedDy = snapped.rect.y - primaryStart.y;
          sess.lastDeltaX = appliedDx;
          sess.lastDeltaY = appliedDy;

          const nextTransient = new Map<string, RectBox>();
          const moveSpecs: Array<{
            path: string;
            nextLocalX: number;
            nextLocalY: number;
            deltaX: number;
            deltaY: number;
          }> = [];

          for (const p of sess.movingPaths) {
            const sf = sess.startFrames.get(p);
            if (!sf) continue;
            nextTransient.set(p, {
              x: sf.x + appliedDx,
              y: sf.y + appliedDy,
              width: sf.width,
              height: sf.height,
            });
            moveSpecs.push({
              path: p,
              nextLocalX: sf.localX + appliedDx,
              nextLocalY: sf.localY + appliedDy,
              deltaX: appliedDx,
              deltaY: appliedDy,
            });
          }

          setTransientBoxes(nextTransient);
          setSnapGuides(snapped.guides);
          setFlexReorder(null);

          const candidateBundle = editScreen(bundle, sess.primaryPath, (screenBundle) => ({
            bundle: applyFreeMoveToBundle(
              screenBundle,
              moveSpecs,
              sidecarMeta.canvasResolution.density,
            ),
          }))?.bundle;
          if (!candidateBundle) return;
          sess.previewBundle = candidateBundle;
          scheduleLiveWasmSync(candidateBundle);
        } else if (sess.parentLayoutType === 'flex' && parentItem && parentFrame) {
          const primaryStart = sess.startFrames.get(sess.primaryPath);
          if (!primaryStart) return;

          const nextTransient = new Map<string, RectBox>();
          nextTransient.set(sess.primaryPath, {
            x: Math.round(primaryStart.x + dx),
            y: Math.round(primaryStart.y + dy),
            width: primaryStart.width,
            height: primaryStart.height,
          });
          setTransientBoxes(nextTransient);
          setSnapGuides([]);

          const pt = clientToCanvas(e.clientX, e.clientY);
          const reorderCalc = computeFlexReorderTarget({
            parentItem,
            parentFrame,
            draggedPath: sess.primaryPath,
            frameByPath,
            pointerX: pt.x,
            pointerY: pt.y,
          });
          sess.flexReorder = reorderCalc;
          setFlexReorder(reorderCalc);
        }
        return;
      }

      if (sess.kind === 'resize') {
        const dx = (e.clientX - sess.startClientX) / viewport.zoom;
        const dy = (e.clientY - sess.startClientY) / viewport.zoom;
        const parentItem = layerMap.get(sess.parentPath) ?? null;
        const siblingFrames: WasmResolvedFrame[] = [];
        if (parentItem) {
          for (const sib of parentItem.children) {
            if (sib.path === sess.targetPath) continue;
            const sf = frameByPath.get(sib.path);
            if (sf) siblingFrames.push(sf);
          }
        }

        const resized = computeResizedRect({
          startRect: {
            x: sess.startFrame.x,
            y: sess.startFrame.y,
            width: sess.startFrame.width,
            height: sess.startFrame.height,
          },
          handle: sess.handle,
          dx,
          dy,
          lockAspectRatio: e.shiftKey,
          fromCenter: e.altKey,
          parentFrame: sess.parentFrame,
          siblingFrames,
          customGuides: sidecarMeta.guides,
          snapThresholdPx: e.ctrlKey ? 0 : 5,
        });

        sess.previewRect = resized.rect;
        const nextTransient = new Map<string, RectBox>();
        nextTransient.set(sess.targetPath, resized.rect);
        setTransientBoxes(nextTransient);
        setSnapGuides(resized.guides);

        const deltaX = resized.rect.x - sess.startFrame.x;
        const deltaY = resized.rect.y - sess.startFrame.y;
        const startCenterX = sess.startFrame.x + sess.startFrame.width / 2;
        const startCenterY = sess.startFrame.y + sess.startFrame.height / 2;
        const nextCenterX = resized.rect.x + resized.rect.width / 2;
        const nextCenterY = resized.rect.y + resized.rect.height / 2;

        const candidateBundle = editScreen(bundle, sess.targetPath, (screenBundle) => ({
          bundle: applyResizeToBundle(screenBundle, {
            path: sess.targetPath,
            parentLayoutType: sess.parentLayoutType,
            parentFlexFlow: sess.parentFlexFlow,
            nextLocalX: sess.startFrame.localX + deltaX,
            nextLocalY: sess.startFrame.localY + deltaY,
            nextWidth: resized.rect.width,
            nextHeight: resized.rect.height,
            deltaCenterX: Math.round(nextCenterX - startCenterX),
            deltaCenterY: Math.round(nextCenterY - startCenterY),
            changeX: resized.changeX,
            changeY: resized.changeY,
            changeWidth: resized.changeWidth,
            changeHeight: resized.changeHeight,
            density: sidecarMeta.canvasResolution.density,
          }),
        }))?.bundle;
        if (!candidateBundle) return;
        sess.previewBundle = candidateBundle;
        scheduleLiveWasmSync(candidateBundle);
      }
    };

    const onPointerUp = () => {
      const sess = sessionRef.current;
      if (!sess) return;
      sessionRef.current = null;
      cancelPendingLiveWasmSync();

      if (sess.kind === 'pan') {
        setIsPanning(false);
        return;
      }

      if (sess.kind === 'drag-guide') {
        setPreviewGuide(null);
        if (sess.active) {
          const limit =
            sess.axis === 'x'
              ? sidecarMeta.canvasResolution.width
              : sidecarMeta.canvasResolution.height;
          if (sess.currentOffset >= 0 && sess.currentOffset <= limit) {
            setSidecarMeta((prev) => ({
              ...prev,
              guides: [...prev.guides, { axis: sess.axis, offset: sess.currentOffset }],
            }));
          }
        }
        return;
      }

      if (sess.kind === 'draw') {
        setDrawBox(null);
        const box: RectBox = sess.active
          ? {
              x: Math.min(sess.startCanvasX, sess.currentCanvasX),
              y: Math.min(sess.startCanvasY, sess.currentCanvasY),
              width: Math.abs(sess.currentCanvasX - sess.startCanvasX),
              height: Math.abs(sess.currentCanvasY - sess.startCanvasY),
            }
          : { x: sess.startCanvasX, y: sess.startCanvasY, width: 0, height: 0 };
        createWidgetOnCanvasRect(sess.presetId, box, sess.active);
        return;
      }

      if (sess.kind === 'marquee') {
        setMarqueeBox(null);
        if (sess.active) {
          const box: RectBox = {
            x: Math.min(sess.startCanvasX, sess.currentCanvasX),
            y: Math.min(sess.startCanvasY, sess.currentCanvasY),
            width: Math.abs(sess.currentCanvasX - sess.startCanvasX),
            height: Math.abs(sess.currentCanvasY - sess.startCanvasY),
          };
          let effectiveScope = sess.scopeParentPath || screenRootPath;
          if (sess.scopeSelectedWasContainer && effectiveScope !== screenRootPath) {
            const containerFrame = frameByPath.get(effectiveScope);
            const boxInsideContainer =
              containerFrame &&
              box.x >= containerFrame.x &&
              box.y >= containerFrame.y &&
              box.x + box.width <= containerFrame.x + containerFrame.width &&
              box.y + box.height <= containerFrame.y + containerFrame.height;
            if (!boxInsideContainer) {
              effectiveScope = layerMap.get(effectiveScope)?.parentPath ?? screenRootPath;
            }
          }
          const hits: string[] = [];
          for (const [path, item] of layerMap.entries()) {
            if (path === screenRootPath) continue;
            if (sidecarMeta.nodes[path]?.locked) continue;
            if (item.parentPath === effectiveScope) {
              const f = frameByPath.get(path);
              if (f && rectsIntersect(box, f)) {
                hits.push(path);
              }
            }
          }
          if (hits.length > 0) {
            if (sess.additive) {
              setSelectedPaths((prev) => {
                const merged = new Set(prev.filter((p) => p !== screenRootPath));
                for (const h of hits) merged.add(h);
                return Array.from(merged);
              });
            } else {
              setSelectedPaths(hits);
            }
          } else if (!sess.additive) {
            setSelectedPaths([screenRootPath]);
          }
        }
        return;
      }

      setSnapGuides([]);
      setFlexReorder(null);

      if (!sess.active) {
        setTransientBoxes(new Map());
        return;
      }

      if (sess.kind === 'move') {
        if (sess.parentLayoutType === 'none' && sess.previewBundle) {
          if (sess.lastDeltaX !== 0 || sess.lastDeltaY !== 0) {
            const id = sess.primaryPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
            commitBundleChange(sess.previewBundle, undefined, undefined, {
              label: bi(`移动 ${id}`, `Move ${id}`),
            });
          } else {
            setTransientBoxes(new Map());
          }
        } else if (
          sess.parentLayoutType === 'flex' &&
          sess.flexReorder &&
          !sess.flexReorder.isNoOp
        ) {
          const { parentPath, draggedId, insertIndex } = sess.flexReorder;
          commitScreenTransform(
            parentPath,
            (latest) => reorderChildInBundle(latest, parentPath, draggedId, insertIndex),
            undefined,
            { label: bi(`调整 ${draggedId} 顺序`, `Reorder ${draggedId}`) },
          );
        } else {
          setTransientBoxes(new Map());
        }
        return;
      }

      if (sess.kind === 'resize' && sess.previewBundle) {
        const id = sess.targetPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
        commitBundleChange(sess.previewBundle, undefined, undefined, {
          label: bi(`调整 ${id} 尺寸`, `Resize ${id}`),
        });
      } else {
        setTransientBoxes(new Map());
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [
    bundle,
    cancelPendingLiveWasmSync,
    clientToCanvas,
    commitBundleChange,
    commitScreenTransform,
    createWidgetOnCanvasRect,
    editScreen,
    frameByPath,
    layerMap,
    scheduleLiveWasmSync,
    screenRootPath,
    sidecarMeta,
    viewport.zoom,
  ]);

  const handleOverlayMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (sessionRef.current || activeDrawPreset) return;
    const pt = clientToCanvas(e.clientX, e.clientY);
    const hit = pickCanvasNodeWithScope({
      canvasX: pt.x,
      canvasY: pt.y,
      frames,
      layerMap,
      sidecarMeta,
      selectedPaths,
      screenRootPath,
      deepSelect: altPressed || e.ctrlKey || e.metaKey,
    });
    setHoveredPath(hit);
  };

  const handleSwitchScreen = async (screenId: string) => {
    commitScreenSelection(screenId);
    if (mode === 'interactive') {
      setActiveFlowState(screenId);
    }
    const bridge = bridgeRef.current;
    if (!bridge) return;
    const gen = ++wasmSyncGenRef.current;
    try {
      let nextFrames = await bridge.mountScreen(screenId);
      await replaySimVariablesOnScreen(bridge, bundleRef.current, screenId);
      nextFrames = await bridge.queryFrames();
      if (gen === wasmSyncGenRef.current && bridge === bridgeRef.current) {
        framesRef.current = nextFrames;
        setFrames(nextFrames);
        setMetrics({ ...bridge.metrics });
      }
    } catch (err) {
      if (gen === wasmSyncGenRef.current && bridge === bridgeRef.current) {
        setKernelError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const reloadSimBindingDefaults = useCallback(
    async (
      bridge: StudioWasmBridge,
      targetBundle: JsonUiPackageBundle,
      targetMeta: StudioSidecarMeta,
      isCurrent: () => boolean,
      ignoreActiveSims: boolean,
    ) => {
      const previous =
        modeRef.current === 'interactive' ? await bridge.pollRuntimeEvents() : undefined;
      if (!isCurrent()) return;
      let screenId = previous?.activeScreen.replace(/^\//, '') || activeScreenIdRef.current;
      const resolution = targetMeta.canvasResolution;
      const flows = previous ? listScreenFlowsInBundle(targetBundle, resolution) : [];
      const flow =
        flows.find(({ flow }) => flow.id === previous?.activeFlowId)?.flow ?? flows[0]?.flow;
      if (flow) {
        const authoredFlow =
          Array.isArray(flow.screens) &&
          flow.screens.includes(screenId) &&
          flow.initial !== screenId
            ? resolveStudioAsset(targetBundle, 'screenFlow', flow.id, resolution)
            : undefined;
        const resumeBundle =
          authoredFlow &&
          replaceResolvedStudioAsset(targetBundle, authoredFlow, {
            ...authoredFlow.asset,
            initial: screenId,
          });
        await bridge.reloadBundleWithScreenFlow(targetBundle, flow.id, resumeBundle);
        if (!isCurrent()) return;
        const { activeScreen } = await bridge.pollRuntimeEvents();
        if (!isCurrent()) return;
        if (activeScreen) {
          screenId = activeScreen.replace(/^\//, '');
          syncFlowScreenSelection(screenId);
        }
      } else {
        await bridge.loadBundle(targetBundle);
        if (isCurrent() && screenId) await bridge.mountScreen(screenId);
      }
      if (isCurrent()) {
        await replaySimVariablesOnScreen(
          bridge,
          targetBundle,
          screenId,
          true,
          targetMeta,
          ignoreActiveSims,
          undefined,
          () => !isCurrent(),
          true,
        );
      }
    },
    [replaySimVariablesOnScreen, syncFlowScreenSelection],
  );

  const handlePushSimVariable = useCallback<NonNullable<StudioAgentHostAdapter['pushSimVariable']>>(
    (storeKey, value, screenIdOverride, isCancelled) => {
      const targetScreenId = screenIdOverride || activeScreenIdRef.current;
      const targetBundle = bundleRef.current;
      const targetMeta = sidecarMetaRef.current;
      const resolution = targetMeta.canvasResolution;
      const bridge = bridgeRef.current;
      const generation = simGenerationRef.current;
      const isSameDocument = () =>
        generation === simGenerationRef.current &&
        targetBundle === bundleRef.current &&
        targetMeta === sidecarMetaRef.current &&
        bridge === bridgeRef.current;
      const isCurrent = () => isSameDocument() && targetScreenId === activeScreenIdRef.current;
      const cancelWrite = () => !isCurrent() || Boolean(isCancelled?.());
      const interrupted = (error: string, matchedCount = 0) => ({
        matchedCount,
        appliedCount: 0,
        deferredUnmountedCount: 0,
        errors: [{ nodePath: '', fieldPath: '', error }],
      });
      if (simResetGenerationRef.current === generation) {
        return Promise.resolve(
          interrupted('Simulated bindings are being reset. Retry when the reset completes.'),
        );
      }
      const run = async () => {
        const stale = 'The workspace changed while writing simulated bindings.';
        if (!isCurrent()) return interrupted(stale);
        if (isCancelled?.()) return interrupted('Simulated binding write was cancelled.');
        // Push to ALL screens referencing this storeKey (and companion `${storeKey}_text` labels)
        // so eager/persistent screens and AOT-separated companion labels stay in sync together.
        const bindingDocument = bridge?.getBindingDocumentForBundle(targetBundle, resolution);
        const bindings = listAllBindingsInBundle(targetBundle, resolution, bindingDocument);
        const allTargets = bindings.filter(
          (b) =>
            b.storeKey === storeKey ||
            (b.fieldPath === 'labelProps.text' && isCompanionTextBindingKey(storeKey, b.storeKey)),
        );
        if (allTargets.length === 0) {
          return {
            matchedCount: 0,
            appliedCount: 0,
            deferredUnmountedCount: 0,
            errors: [
              {
                nodePath: '',
                fieldPath: '',
                error: `storeKey '${storeKey}' is not bound to any widget in the project`,
              },
            ],
          };
        }

        // The SDK caches unmounted targets before checking their resource IDs.
        const validationErrors: Array<{ nodePath: string; fieldPath: string; error: string }> = [];
        for (const t of allTargets) {
          const error = getSimBindingValueError(storeKey, t, value, {
            bundle: targetBundle,
            resolution,
            bindings,
            getAppliedValue: (key) => appliedSimVariablesRef.current[key]?.value,
            registeredFontIds: bindingDocument?.fontIds,
          });
          if (error) {
            validationErrors.push({ nodePath: t.nodePath, fieldPath: t.fieldPath, error });
          }
        }
        if (validationErrors.length > 0) {
          return {
            matchedCount: allTargets.length,
            appliedCount: 0,
            deferredUnmountedCount: 0,
            errors: validationErrors,
          };
        }

        // Shared boolean/integer keys keep a value both fields can replay.
        const booleanTarget = allTargets.find((t) => isBooleanSimBindingField(t.fieldPath));
        const hasIntegerTarget = allTargets.some((t) => isIntegerSimBindingField(t.fieldPath));
        let storedValue = value;
        if (booleanTarget && !hasIntegerTarget) {
          storedValue = normalizeSimBindingValue(booleanTarget.fieldPath, value);
        } else if (!booleanTarget && allTargets.some((t) => t.fieldPath === 'rangeProps.value')) {
          storedValue = normalizeSimBindingValue('rangeProps.value', value);
        }

        const writes = allTargets.map((target) => ({
          ...target,
          payload: formatBindingValue(target, storedValue, targetMeta),
        }));
        const conflicts = getSimBindingPayloadConflicts(writes);
        if (conflicts.length) {
          return {
            matchedCount: allTargets.length,
            appliedCount: 0,
            deferredUnmountedCount: 0,
            errors: conflicts,
          };
        }

        if (!bridge) {
          return {
            matchedCount: allTargets.length,
            appliedCount: 0,
            deferredUnmountedCount: 0,
            errors: [{ nodePath: '', fieldPath: '', error: 'LVGL WASM bridge is unavailable' }],
          };
        }

        let appliedCount = 0;
        let deferredUnmountedCount = 0;
        const errors: Array<{ nodePath: string; fieldPath: string; error: string }> = [];
        const attempted = new Set<string>();
        for (const t of writes) {
          if (cancelWrite()) break;
          attempted.add(bindingWriteKey(t));
          try {
            const result = await bridge.setBinding(
              t.nodePath,
              t.storeKey,
              t.payload,
              t.fieldPath,
              cancelWrite,
            );
            if (cancelWrite()) break;
            if (result === 'applied') {
              appliedCount++;
            } else if (t.screenId !== targetScreenId) {
              deferredUnmountedCount++;
            } else {
              throw new Error(`Binding target '${t.nodePath}' is not mounted on the active screen`);
            }
          } catch (err) {
            if (cancelWrite()) break;
            errors.push({
              nodePath: t.nodePath,
              fieldPath: t.fieldPath,
              error: err instanceof Error ? err.message : String(err),
            });
            break;
          }
        }

        if (errors.length || cancelWrite()) {
          if (attempted.size && isSameDocument()) {
            // SDK writes update the cache before applying fields, including a write that reports an error.
            const labelDefaults = getPreviewLabelDefaults(bindings, targetMeta.bindingFormats);
            const priorSims = appliedSimVariablesRef.current;
            const rollback = writes
              .filter((t) => attempted.has(bindingWriteKey(t)))
              .map((t) => {
                const simulated = getAppliedBindingValue(t, priorSims);
                return {
                  ...t,
                  payload:
                    simulated === undefined
                      ? getDefaultBindingPayload(t, labelDefaults, targetMeta)
                      : formatBindingValue(t, simulated, targetMeta),
                };
              });
            const restorable = rollback.filter(
              (t): t is typeof t & { payload: string } => t.payload !== undefined,
            );
            let reload =
              restorable.length !== rollback.length ||
              getSimBindingPayloadConflicts(restorable).length > 0;
            if (!reload) {
              try {
                const restored = new Set<string>();
                for (const t of restorable) {
                  if (!isSameDocument()) break;
                  const key = bindingWriteKey(t);
                  if (restored.has(key)) continue;
                  await bridge.setBinding(
                    t.nodePath,
                    t.storeKey,
                    t.payload,
                    t.fieldPath,
                    () => !isSameDocument(),
                  );
                  restored.add(key);
                }
              } catch {
                reload = true;
              }
            }
            try {
              if (reload && isSameDocument()) {
                // A single string cannot restore different or unset defaults at the same path/key.
                await reloadSimBindingDefaults(
                  bridge,
                  targetBundle,
                  targetMeta,
                  isSameDocument,
                  false,
                );
              }
              if (isSameDocument()) {
                const restoredFrames = await bridge.queryFrames();
                if (isSameDocument()) {
                  framesRef.current = restoredFrames;
                  setFrames(restoredFrames);
                  setMetrics({ ...bridge.metrics });
                }
              }
            } catch (error) {
              if (isSameDocument()) {
                const message = `Failed to restore the canvas after a simulated binding write: ${error instanceof Error ? error.message : String(error)}`;
                setKernelError(message);
                errors.push({
                  nodePath: `/${activeScreenIdRef.current}`,
                  fieldPath: '',
                  error: message,
                });
              }
            }
          }
          if (!errors.length)
            return interrupted(
              !isCurrent() ? stale : 'Simulated binding write was cancelled.',
              allTargets.length,
            );
          return {
            matchedCount: allTargets.length,
            appliedCount: 0,
            deferredUnmountedCount: 0,
            errors,
          };
        }

        const result = {
          matchedCount: allTargets.length,
          appliedCount,
          deferredUnmountedCount,
          errors,
        };
        const nextApplied = {
          ...appliedSimVariablesRef.current,
          [storeKey]: { value: storedValue, pushedAt: Date.now() },
        };
        appliedSimVariablesRef.current = nextApplied;
        setAppliedSimVariables(nextApplied);
        setSimVariables((prev) => ({ ...prev, [storeKey]: storedValue }));
        setMetrics({ ...bridge.metrics });
        return result;
      };
      const next = simPushQueueRef.current.then(run, run);
      simPushQueueRef.current = next;
      return next;
    },
    [reloadSimBindingDefaults],
  );

  const pushManualSimVariable = (storeKey: string, value: string) => {
    const pushId = ++manualSimPushIdRef.current;
    void handlePushSimVariable(storeKey, value).then(({ errors }) => {
      if (pushId === manualSimPushIdRef.current) {
        setSimError([...new Set(errors.map(({ error }) => error))].join('\n'));
      }
    });
  };

  const handleResetSimVariable = useCallback(
    async (storeKey: string) => {
      const nextApplied = { ...appliedSimVariablesRef.current };
      delete nextApplied[storeKey];
      appliedSimVariablesRef.current = nextApplied;
      setAppliedSimVariables(nextApplied);
      const bridge = bridgeRef.current;
      if (!bridge) return;
      try {
        await bridge.updateBundle(bundleRef.current);
        await replaySimVariablesOnScreen(bridge, bundleRef.current, activeScreenIdRef.current);
        const nextFrames = await bridge.queryFrames();
        setFrames(nextFrames);
        setMetrics({ ...bridge.metrics });
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
      }
    },
    [replaySimVariablesOnScreen],
  );

  const handleResetAllSimVariables = useCallback(async () => {
    const bridge = bridgeRef.current;
    const generation = simGenerationRef.current;
    if (!bridge || simResetGenerationRef.current === generation) return;
    simResetGenerationRef.current = generation;
    const targetBundle = bundleRef.current;
    const targetMeta = sidecarMetaRef.current;
    const targetMode = modeRef.current;
    const failedKeys = new Set<string>();
    const failures: string[] = [];
    const resetMessage = tr(
      '已清除全部模拟变量，相关绑定已恢复 JSON 默认值',
      'Cleared all simulated variables; bindings restored to JSON defaults',
    );
    setUndoToast((toast) => (toast?.message === resetMessage ? null : toast));
    const isCurrent = () =>
      simGenerationRef.current === generation &&
      bridgeRef.current === bridge &&
      bundleRef.current === targetBundle &&
      sidecarMetaRef.current === targetMeta &&
      modeRef.current === targetMode;
    try {
      // Finish writes queued before reset so their keys are included in the reset.
      await simPushQueueRef.current;
      if (!isCurrent()) return;
      const appliedBeforeReset = appliedSimVariablesRef.current;
      const simulatedKeys = Object.keys(appliedBeforeReset);
      if (simulatedKeys.length === 0) return;
      const bindings = bridge.listBindingsForBundle(targetBundle, targetMeta.canvasResolution);
      const labelDefaults = getPreviewLabelDefaults(bindings, targetMeta.bindingFormats);
      const groups = new Map<string, ProjectBindingEntry[]>();
      for (const binding of bindings) {
        const id = bindingWriteKey(binding);
        const group = groups.get(id) ?? [];
        group.push(binding);
        groups.set(id, group);
      }
      const targets = [...groups.values()].flatMap((group) => {
        const [binding] = group;
        const hasLabel = group.some(({ fieldPath }) => fieldPath === 'labelProps.text');
        const keys = simulatedKeys.filter(
          (key) =>
            key === binding.storeKey ||
            (hasLabel && isCompanionTextBindingKey(key, binding.storeKey)),
        );
        if (!keys.length) return [];
        const defaults = new Set(
          group.map((b) => getDefaultBindingPayload(b, labelDefaults, targetMeta)),
        );
        return [
          {
            binding,
            keys,
            fields: new Set(group.map(({ fieldPath }) => fieldPath)),
            payload: defaults.size === 1 ? defaults.values().next().value : undefined,
          },
        ];
      });
      const resetsDropdownSelection = new Set(
        targets.flatMap(({ binding, fields }) =>
          fields.has('dropdownProps.selectedIndex') ? [binding.nodePath] : [],
        ),
      );
      const resolution = targetMeta.canvasResolution;
      const bindingDocument = bridge.getBindingDocumentForBundle(targetBundle, resolution);
      const reloadDefaults = targets.some(
        ({ binding, fields, payload }) =>
          payload === undefined ||
          (fields.has('dropdownProps.options') &&
            !resetsDropdownSelection.has(binding.nodePath) &&
            getDropdownDefaultSelectedIndex(
              targetBundle,
              binding.nodePath,
              resolution,
              bindingDocument,
            ) !== 0),
      );
      if (reloadDefaults) {
        // A single SDK write fans out to all fields at this path/key. Load the
        // authored document to clear that cached value and recover each field's default.
        await reloadSimBindingDefaults(bridge, targetBundle, targetMeta, isCurrent, true);
      } else {
        // Restore dropdown options before their selection.
        targets.sort(
          (a, b) =>
            Number(b.fields.has('dropdownProps.options')) -
            Number(a.fields.has('dropdownProps.options')),
        );
        for (const { binding: b, keys, payload } of targets) {
          if (!isCurrent()) return;
          if (payload === undefined) continue;
          try {
            await bridge.setBinding(
              b.nodePath,
              b.storeKey,
              payload,
              b.fieldPath,
              () => !isCurrent(),
            );
          } catch (error) {
            if (!isCurrent()) return;
            for (const key of keys) failedKeys.add(key);
            failures.push(
              `${b.nodePath} · ${b.fieldPath} · ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
      if (!isCurrent()) return;
      const nextFrames = await bridge.queryFrames();
      if (!isCurrent()) return;
      framesRef.current = nextFrames;
      setFrames(nextFrames);
      setMetrics({ ...bridge.metrics });
      const remainingApplied = Object.fromEntries(
        Object.entries(appliedSimVariablesRef.current).filter(
          ([key, sim]) => failedKeys.has(key) || sim !== appliedBeforeReset[key],
        ),
      );
      appliedSimVariablesRef.current = remainingApplied;
      setAppliedSimVariables(remainingApplied);
      setSimError(
        failures.length
          ? tr(
              `部分模拟值重置失败\n${failures.join('\n')}`,
              `Failed to reset some simulated values\n${failures.join('\n')}`,
            )
          : '',
      );
      if (!failures.length && Object.keys(remainingApplied).length === 0) {
        showUndoFeedback(resetMessage);
      }
    } catch (err) {
      if (isCurrent()) setKernelError(err instanceof Error ? err.message : String(err));
    } finally {
      if (simResetGenerationRef.current === generation) simResetGenerationRef.current = null;
    }
  }, [reloadSimBindingDefaults, showUndoFeedback]);

  const handleRefreshAllSimVariables = useCallback(async () => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    try {
      await replaySimVariablesOnScreen(bridge, bundleRef.current, activeScreenIdRef.current);
      const nextFrames = await bridge.queryFrames();
      setFrames(nextFrames);
      setMetrics({ ...bridge.metrics });
      showUndoFeedback(
        tr(
          '已重新向全工程画布同步所有模拟变量',
          'Re-synced all simulated variables across the canvas',
        ),
      );
    } catch (err) {
      setKernelError(err instanceof Error ? err.message : String(err));
    }
  }, [replaySimVariablesOnScreen, showUndoFeedback]);

  const handleRenameEventAction = useCallback(
    (eventIdx: number, oldAction: string, newAction: string) => {
      if (!primarySelectedPath) return;
      const trimmedNew = newAction.trim();
      const trimmedOld = oldAction.trim();
      if (trimmedNew && trimmedNew !== trimmedOld) {
        const used = collectUsedActionsInBundle(bundleRef.current);
        if (used.has(trimmedNew)) {
          setKernelError(
            tr(
              `动作标识 "${trimmedNew}" 已被其他控件使用，请换一个唯一名称`,
              `Action ID "${trimmedNew}" is already used by another widget; please choose a unique name`,
            ),
          );
          return;
        }
      }
      const nodeId = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      commitBundleTransform(
        (latest) => {
          const edited = editScreen(latest, primarySelectedPath, (screenBundle) => ({
            bundle: updateNodeInBundle(screenBundle, primarySelectedPath, (node) => {
              const nextEvents = [...(node.events ?? [])];
              if (!nextEvents[eventIdx]) return node;
              nextEvents[eventIdx] = { ...nextEvents[eventIdx], action: trimmedNew };
              return { ...node, events: nextEvents };
            }),
          }));
          if (!edited) return latest;
          if (trimmedOld && trimmedNew) {
            try {
              return syncActionRenameInFlows(
                edited.bundle,
                trimmedOld,
                trimmedNew,
                primarySelectedPath.split('/')[1],
                sidecarMetaRef.current.canvasResolution,
              ).bundle;
            } catch (error) {
              setKernelError(error instanceof Error ? error.message : String(error));
              return latest;
            }
          }
          return edited.bundle;
        },
        undefined,
        undefined,
        {
          label: bi(`修改 ${nodeId} 动作标识`, `Rename action ID on ${nodeId}`),
          coalesceKey: `rename-action:${primarySelectedPath}:${eventIdx}`,
        },
      );
    },
    [commitBundleTransform, editScreen, primarySelectedPath],
  );

  const handleRenameAnimationId = useCallback(
    (animIdx: number, oldId: string, newId: string): boolean => {
      if (!primarySelectedPath) return false;
      const trimmedNew = newId.trim();
      const trimmedOld = oldId.trim();
      if (!trimmedNew || trimmedNew === trimmedOld) return false;
      const nodeId = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      const resolution = sidecarMetaRef.current.canvasResolution;
      let renamed = false;
      commitBundleTransform(
        (latest) => {
          try {
            const res = renameAnimationIdInBundle(
              latest, primarySelectedPath, trimmedOld, trimmedNew, animIdx, resolution,
            );
            if (res.error) setKernelError(res.error);
            renamed = res.renamed;
            return res.bundle;
          } catch (error) {
            setKernelError(error instanceof Error ? error.message : String(error));
            return latest;
          }
        },
        undefined,
        undefined,
        {
          label: bi(`重命名 ${nodeId} 动画 ID`, `Rename animation ID on ${nodeId}`),
          coalesceKey: `rename-anim:${resolution.width}x${resolution.height}@${resolution.density}:${primarySelectedPath}:${animIdx}`,
        },
      );
      return renamed;
    },
    [commitBundleTransform, primarySelectedPath],
  );

  const handleRemoveEvent = useCallback(
    (eventIdx: number, removedAction?: string) => {
      if (!primarySelectedPath) return;
      const nodeId = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
      const edited = editScreen(bundle, primarySelectedPath, (screenBundle) => ({
        bundle: updateNodeInBundle(screenBundle, primarySelectedPath, (node) => ({
          ...node,
          events: (node.events ?? []).filter((_, i) => i !== eventIdx),
        })),
      }));
      if (!edited) return;
      const cleaned = cleanupOrphanedFlowTransitions(edited.bundle, undefined, bundle);
      commitBundleChange(cleaned.bundle, undefined, undefined, {
        label: bi(`移除 ${nodeId} 事件`, `Remove event on ${nodeId}`),
      });
      if (cleaned.removedCount > 0) {
        showUndoFeedback(
          tr(
            `已移除事件${removedAction ? ` (${removedAction})` : ''}，并同步清理 ${cleaned.removedCount} 条关联页面跳转`,
            `Removed event${removedAction ? ` (${removedAction})` : ''} and cleaned up ${cleaned.removedCount} linked screen transition(s)`,
          ),
        );
      }
    },
    [bundle, commitBundleChange, editScreen, primarySelectedPath, showUndoFeedback],
  );

  const handleCleanupOrphanedFlows = useCallback(() => {
    const cleaned = cleanupOrphanedFlowTransitions(bundle);
    if (cleaned.removedCount > 0) {
      commitBundleChange(cleaned.bundle, undefined, undefined, {
        label: bi(
          `清理 ${cleaned.removedCount} 条孤立页面流转`,
          `Clean up ${cleaned.removedCount} orphaned screen transition(s)`,
        ),
      });
      showUndoFeedback(
        tr(
          `已清理 ${cleaned.removedCount} 条无触发控件的孤立页面跳转规则`,
          `Cleaned up ${cleaned.removedCount} orphaned screen transition(s) with no trigger widget`,
        ),
      );
    }
  }, [bundle, commitBundleChange, showUndoFeedback]);

  const handleToggleLvglDebug = async () => {
    const next = !lvglDebugOutline;
    setLvglDebugOutline(next);
    await bridgeRef.current?.setDebugOutlines(next);
  };

  const mutateSelectedNode = (
    mutator: (node: JsonUiNode) => JsonUiNode,
    actionLabel?: string,
    coalesceKey?: string,
    markContentEdited = true,
  ) => {
    if (!primarySelectedPath) return;
    const nodeId = primarySelectedPath.split('/').filter(Boolean).pop() ?? tr('控件', 'Widget');
    if (markContentEdited) {
      setStepEditedContent(true);
      setStepEditedReason(
        actionLabel ? actionLabel.slice(0, 14) : bi(`修改 ${nodeId}`, `Edit ${nodeId}`),
      );
    }
    commitScreenTransform(
      primarySelectedPath,
      (latest) => updateNodeInBundle(latest, primarySelectedPath, mutator),
      undefined,
      { label: actionLabel ?? bi(`编辑 ${nodeId}`, `Edit ${nodeId}`), coalesceKey },
    );
  };

  const handleFitCanvasToViewport = useCallback(() => {
    const vp = viewportRef.current;
    const cw = sidecarMetaRef.current.canvasResolution.width;
    const ch = sidecarMetaRef.current.canvasResolution.height;
    if (!vp || cw <= 0 || ch <= 0) {
      setViewport({ panX: 0, panY: 0, zoom: 1 });
      return;
    }
    const availW = Math.max(240, vp.clientWidth - 96);
    const availH = Math.max(240, vp.clientHeight - 116);
    const rawScale = Math.min(availW / cw, availH / ch);
    const clamped = Math.max(0.5, Math.min(2, Math.floor(rawScale * 20) / 20));
    setViewport({ panX: 0, panY: 0, zoom: clamped });
  }, []);

  // Interactive Live Play Loop: start screenFlow on enter, pump LVGL & poll triggered actions/transitions
  const primaryFlowId = screenFlows[0]?.flow.id ?? '';
  const livePlayBridge = bridgeRef.current;
  useEffect(() => {
    const bridge = livePlayBridge;
    if (mode !== 'interactive' || !bridge || kernelStatus !== 'ready') {
      return;
    }

    let cancelled = false;
    let pumpInFlight = false;
    const enterGen = ++wasmSyncGenRef.current;

    const enterInteractive = async () => {
      try {
        if (primaryFlowId) {
          let flowFrames = await bridge.startScreenFlow(primaryFlowId);
          if (!cancelled && enterGen === wasmSyncGenRef.current) {
            const st = await bridge.pollRuntimeEvents();
            if (cancelled || enterGen !== wasmSyncGenRef.current) return;
            const scrId = st.activeScreen.replace(/^\//, '') || activeScreenIdRef.current;
            if (scrId) {
              syncFlowScreenSelection(scrId);
              await replaySimVariablesOnScreen(bridge, bundleRef.current, scrId);
              flowFrames = await bridge.queryFrames();
            }
            if (!cancelled && enterGen === wasmSyncGenRef.current) {
              setFrames(flowFrames);
            }
          }
        } else {
          await replaySimVariablesOnScreen(bridge, bundleRef.current, activeScreenIdRef.current);
          const nextFrames = await bridge.queryFrames();
          if (!cancelled && enterGen === wasmSyncGenRef.current) {
            setFrames(nextFrames);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setKernelError(err instanceof Error ? err.message : String(err));
        }
      }
    };

    const enterPromise = enterInteractive();
    livePlayEnterPromiseRef.current = enterPromise;

    const pumpTimer = window.setInterval(() => {
      const generation = simGenerationRef.current;
      const targetBundle = bundleRef.current;
      const isCurrent = () =>
        !cancelled &&
        bridgeRef.current === bridge &&
        simGenerationRef.current === generation &&
        simResetGenerationRef.current !== generation &&
        bundleRef.current === targetBundle;
      if (pumpInFlight || agentInteractInFlightRef.current || !isCurrent()) return;
      pumpInFlight = true;
      void bridge
        .pumpFrames(1)
        .then(async () => {
          if (!isCurrent()) return;
          const st = await bridge.pollRuntimeEvents();
          if (!isCurrent()) return;
          if (st.events.length > 0) {
            setLiveEvents((prev) => [...[...st.events].reverse(), ...prev].slice(0, 12));

            // Local Live-Play bidirectional writeback: when an interactive widget (slider/switch/dropdown/textInput)
            // emits valueChanged with a payload and has a binding, write its live value back into the
            // Studio sim store and mirror it to all peer widgets bound to the same storeKey.
            if (localLiveWritebackRef.current) {
              const allBinds = bridge.listBindingsForBundle(
                bundleRef.current,
                sidecarMetaRef.current.canvasResolution,
              );
              let anyWritten = false;
              const nextApplied = { ...appliedSimVariablesRef.current };
              const nextDrafts: Record<string, string> = {};
              const pendingSyncs: Array<{ nodePath: string; storeKey: string; value: string }> = [];

              for (const ev of st.events) {
                if (!ev.path || !ev.payload) continue;
                const matched = allBinds.filter((b) => b.nodePath === ev.path);
                for (const b of matched) {
                  let liveVal: string | null = null;
                  if (b.fieldPath === 'rangeProps.value' && ev.payload.value !== undefined) {
                    liveVal = String(ev.payload.value);
                  } else if (
                    b.fieldPath === 'toggleProps.checked' &&
                    ev.payload.checked !== undefined
                  ) {
                    const sharedWithInteger = allBinds.some(
                      (peer) =>
                        peer.storeKey === b.storeKey && isIntegerSimBindingField(peer.fieldPath),
                    );
                    const checked = Boolean(ev.payload.checked);
                    liveVal = sharedWithInteger ? (checked ? '1' : '0') : String(checked);
                  } else if (
                    b.fieldPath === 'dropdownProps.selectedIndex' &&
                    ev.payload.selectedIndex !== undefined
                  ) {
                    liveVal = String(ev.payload.selectedIndex);
                  } else if (
                    b.fieldPath === 'textInputProps.text' &&
                    ev.payload.text !== undefined
                  ) {
                    liveVal = String(ev.payload.text);
                  }
                  if (liveVal === null) continue;
                  nextApplied[b.storeKey] = { value: liveVal, pushedAt: Date.now() };
                  nextDrafts[b.storeKey] = liveVal;
                  anyWritten = true;
                  for (const peer of allBinds) {
                    const isSameKey = peer.storeKey === b.storeKey;
                    const isCompanionLabel =
                      peer.fieldPath === 'labelProps.text' &&
                      isCompanionTextBindingKey(b.storeKey, peer.storeKey);
                    if ((isSameKey || isCompanionLabel) && peer.nodePath !== ev.path) {
                      pendingSyncs.push({
                        nodePath: peer.nodePath,
                        storeKey: peer.storeKey,
                        value: formatBindingValueForNode(peer.nodePath, peer.fieldPath, liveVal),
                      });
                    }
                  }
                }
              }

              if (anyWritten) {
                appliedSimVariablesRef.current = nextApplied;
                setAppliedSimVariables(nextApplied);
                setSimVariables((prev) => ({ ...prev, ...nextDrafts }));
                for (const sync of pendingSyncs) {
                  if (!isCurrent()) return;
                  try {
                    await bridge.setBinding(
                      sync.nodePath,
                      sync.storeKey,
                      sync.value,
                      undefined,
                      () => !isCurrent(),
                    );
                  } catch {
                    // Dynamic screens not currently mounted will receive the updated value upon mount
                  }
                }
              }
            }

            if (!isCurrent()) return;
            const scrId = st.activeScreen.replace(/^\//, '');
            if (scrId && scrId !== activeScreenIdRef.current) {
              syncFlowScreenSelection(scrId);
              await replaySimVariablesOnScreen(bridge, bundleRef.current, scrId);
              const nextFrames = await bridge.queryFrames();
              if (!cancelled && enterGen === wasmSyncGenRef.current) {
                setFrames(nextFrames);
              }
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          pumpInFlight = false;
        });
    }, 60);

    let exitPromise: Promise<void> | undefined;
    const exit = () => {
      if (!exitPromise) {
        cancelled = true;
        window.clearInterval(pumpTimer);
        exitPromise = bridge === bridgeRef.current ? leaveLivePlay(bridge) : Promise.resolve();
      }
      return exitPromise;
    };
    leaveLivePlayRef.current = exit;
    return () => {
      if (leaveLivePlayRef.current === exit) leaveLivePlayRef.current = null;
      if (livePlayEnterPromiseRef.current === enterPromise) {
        livePlayEnterPromiseRef.current = null;
      }
      void exit().catch(() => undefined);
    };
  }, [
    mode,
    kernelStatus,
    primaryFlowId,
    livePlayBridge,
    leaveLivePlay,
    replaySimVariablesOnScreen,
    syncFlowScreenSelection,
  ]);

  const handlePlayAnimationPreview = useCallback(
    async (targetPath: string, anim: JsonUiAnimation) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;
      if (animTimerRef.current !== null) {
        window.clearInterval(animTimerRef.current);
        animTimerRef.current = null;
      }
      try {
        await bridge.playAnimation(targetPath, anim);
        const dur = Math.max(40, anim.duration ?? 250);
        const delay = Math.max(0, anim.delay ?? 0);
        const isPlayback = Boolean(anim.playback);
        const cycles = Math.max(1, (anim.repeat ?? 0) + 1);
        const totalDuration = Math.min(6000, delay + dur * (isPlayback ? 2 : 1) * cycles + 220);
        const startedAt = performance.now();
        animTimerRef.current = window.setInterval(() => {
          const elapsed = performance.now() - startedAt;
          void bridge.pumpFrames(1);
          if (elapsed > totalDuration) {
            if (animTimerRef.current !== null) {
              window.clearInterval(animTimerRef.current);
              animTimerRef.current = null;
            }
            void bridge.queryFrames().then((nextFrames) => setFrames(nextFrames));
          }
        }, 20);
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  const handlePlayScreenEntrance = useCallback(async () => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    if (animTimerRef.current !== null) {
      window.clearInterval(animTimerRef.current);
      animTimerRef.current = null;
    }
    const sid = activeScreenIdRef.current;
    const anims = listScreenAnimationsInBundle(
      bundleRef.current,
      sid,
      sidecarMetaRef.current.canvasResolution,
    ).filter((entry) => (entry.animation.trigger ?? 'mount') === 'mount');
    const maxEndMs = Math.max(
      450,
      ...anims.map(
        (entry) =>
          (entry.animation.delay ?? 0) +
          (entry.animation.duration ?? 300) *
            (entry.animation.playback ? 2 : 1) *
            Math.max(1, (entry.animation.repeat ?? 0) + 1),
      ),
    );
    try {
      const nextFrames = await bridge.mountScreen(sid);
      setFrames(nextFrames);
      const startedAt = performance.now();
      const clampedDuration = Math.min(4500, maxEndMs + 220);
      animTimerRef.current = window.setInterval(() => {
        void bridge.pumpFrames(1);
        if (performance.now() - startedAt > clampedDuration) {
          if (animTimerRef.current !== null) {
            window.clearInterval(animTimerRef.current);
            animTimerRef.current = null;
          }
          void bridge.queryFrames().then((fr) => setFrames(fr));
        }
      }, 20);
    } catch (err) {
      setKernelError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleApplyScreenStagger = useCallback(
    (style: ScreenStaggerPresetStyle) => {
      const sid = activeScreenIdRef.current;
      const res = editScreen(bundle, sid, (screenBundle) =>
        applyStaggerEntranceToScreen(screenBundle, sid, style, frameByPath, 70),
      );
      if (!res) return;
      if (res.animatedCount === 0) {
        showUndoFeedback(
          tr(
            '当前页面没有可添加入场动画的独立子控件',
            'No standalone child widgets on this screen can receive entrance animations',
          ),
        );
        return;
      }
      const styleNameBi =
        style === 'fade'
          ? bi('顺次淡入', 'Stagger Fade')
          : style === 'pop'
            ? bi('顺次弹出', 'Stagger Pop')
            : bi('顺次上滑', 'Stagger Slide');
      const styleName = pick(styleNameBi);
      setStepWiredInteraction(true);
      commitBundleChange(res.bundle, sid, undefined, {
        label: bi(
          `整页${styleNameBi.zh} (${res.animatedCount} 个控件)`,
          `Whole-screen ${styleNameBi.en} (${res.animatedCount} widget(s))`,
        ),
      });
      showUndoFeedback(
        tr(
          `已为 ${res.animatedCount} 个控件编排「${styleName}」入场动画`,
          `Scheduled "${styleName}" entrance animation for ${res.animatedCount} widget(s)`,
        ),
      );
      // Play entrance right after the queued WASM load/mount finishes (no racy fixed timeout)
      const bridge = bridgeRef.current;
      if (bridge) {
        void bridge.queryFrames().then(() => handlePlayScreenEntrance());
      }
    },
    [
      bundle,
      commitBundleChange,
      editScreen,
      frameByPath,
      handlePlayScreenEntrance,
      showUndoFeedback,
    ],
  );

  const handleTestTriggerFlow = useCallback(
    async (flowId: string, action: string) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;
      try {
        await bridge.startScreenFlow(flowId);
        const nextFrames = await bridge.triggerScreenFlow(flowId, action);
        const st = await bridge.pollRuntimeEvents();
        const scrId = st.activeScreen.replace(/^\//, '');
        if (scrId) {
          commitScreenSelection(scrId);
          setActiveFlowState(scrId);
          await replaySimVariablesOnScreen(bridge, bundleRef.current, scrId);
        }
        setFrames(nextFrames);
        setLiveEvents((prev) =>
          [{ action, path: '/screenFlow', nodeId: flowId, flowTo: scrId }, ...prev].slice(0, 12),
        );
      } catch (err) {
        setKernelError(err instanceof Error ? err.message : String(err));
      }
    },
    [commitScreenSelection, replaySimVariablesOnScreen],
  );

  const applyImportedBundle = async (
    imported: JsonUiPackageBundle,
    importedMeta: StudioSidecarMeta | undefined,
    options: WorkspaceSwitchOptions,
  ): Promise<boolean> => {
    const generation = workspaceGenRef.current;
    const canCommit = () =>
      options.requestSeq === switchRequestSeq.current &&
      generation === workspaceGenRef.current &&
      options.canCommit?.() !== false;
    const previousResolution = sidecarMetaRef.current.canvasResolution;
    const resolution = importedMeta?.canvasResolution ?? previousResolution;
    const firstId =
      chooseStudioScreenId(imported, resolution, options.preferredScreenId ?? '') ??
      listScreensInBundle(imported)[0]?.screen.id;
    if (!firstId)
      throw new Error(tr('工程中没有可加载的页面。', 'No loadable screens found in project.'));
    const resolvedProjectName =
      options.nextProjectName ?? importedMeta?.projectName ?? tr('导入工程', 'Imported Project');
    const resolvedMeta: StudioSidecarMeta = importedMeta
      ? { ...importedMeta, projectName: resolvedProjectName }
      : {
          schemaVersion: '0.1.0',
          projectName: resolvedProjectName,
          canvasResolution: resolution,
          viewport: { panX: 0, panY: 0, zoom: 1 },
          guides: [],
          nodes: {},
        };

    let committed = false;
    const load = async () => {
      if (!canCommit()) return;
      workspaceImportInProgressRef.current = true;
      let staged: Awaited<ReturnType<typeof stageWasmCanvas>> | undefined;
      try {
        staged = await stageWasmCanvas(imported, resolvedMeta, firstId, {
          authoredDefaultsOnly: true,
        });
        if (!canCommit()) return;
        if (!options.skipBackup) {
          const backup = backupCurrentWorkspace();
          if (!backup.ok) {
            const saved = boundWorkspaceRef.current
              ? diskSnapshotRef.current
              : loadSavedWorkspace(appProjectRoot);
            if (
              diskConflictRef.current ||
              workspaceDiffersFromSnapshot(
                saved,
                projectNameRef.current,
                bundleRef.current,
                sidecarMetaRef.current,
              )
            ) {
              throw new Error(
                tr(
                  `切换工程前备份失败：${backup.error || '无法写入浏览器存储。'}`,
                  `Backup failed before switching project: ${backup.error || 'unable to write to browser storage.'}`,
                ),
              );
            }
          }
        }
        if (options.beforeCommit) await options.beforeCommit();
        if (!canCommit()) return;
        cancelPendingLiveWasmSync();
        const candidateFrames = staged.frames;
        staged.activate();
        staged = undefined;
        manualProjectNameRef.current = null;
        projectNameRef.current = resolvedProjectName;
        setProjectName(resolvedProjectName);
        replaceHistoryWithSnapshot(imported, resolvedMeta, firstId);
        setSelectedPaths([`/${firstId}`]);
        framesRef.current = candidateFrames;
        setFrames(candidateFrames);
        if (bridgeRef.current) setMetrics({ ...bridgeRef.current.metrics });
        kernelStatusRef.current = 'ready';
        setKernelStatus('ready');
        setKernelError('');
        setImportError('');
        setImportModalOpen(false);
        const autoZoom = computeAutoFitZoom(
          resolvedMeta.canvasResolution.width,
          resolvedMeta.canvasResolution.height,
          viewportRef.current,
        );
        setViewport({ panX: 0, panY: 0, zoom: autoZoom });
        setAotCopyStatus('idle');
        const afterActivation = options.onCommit?.();
        if (!boundWorkspaceRef.current) {
          saveWorkspaceSnapshot(resolvedProjectName, imported, resolvedMeta, firstId, {
            appProjectRoot,
            runtimeSource: importedRuntimeSourceDirRef.current,
          });
        }
        if (afterActivation) await afterActivation;
        committed = true;
      } finally {
        try {
          await staged?.discard();
        } finally {
          workspaceImportInProgressRef.current = false;
        }
      }
    };
    const pending = wasmBootChainRef.current.catch(() => undefined).then(load);
    wasmBootChainRef.current = pending;
    await pending;
    return committed;
  };
  applyImportedBundleRef.current = applyImportedBundle;

  const resetOnboardingProgress = useCallback(() => {
    setStepPlacedWidget(false);
    setStepPlacedReason('');
    setStepEditedContent(false);
    setStepEditedReason('');
    setStepWiredInteraction(false);
    setStepWiredReason('');
    setTestedInteractive(false);
    setOpenedExport(false);
  }, []);

  const handlePickLocalDirectory = async (
    title: string,
    opts?: { defaultPath?: string; canCommit?: () => boolean },
  ): Promise<string | null> => {
    if (!localFsStatus.available) return null;
    const generation = workspaceGenRef.current;
    const request = switchRequestSeq.current;
    const canCommit = () =>
      generation === workspaceGenRef.current &&
      request === switchRequestSeq.current &&
      (opts?.canCommit?.() ?? true);
    if (!canCommit()) return null;
    const picked = await pickLocalDirectoryViaServer({
      title,
      defaultPath: opts?.defaultPath || linkedLocalDir?.dirPath || localFsStatus.defaultRootDir,
    });
    if (!canCommit()) return null;
    if (!picked.ok) {
      setImportError(picked.error);
      setExportNotice({
        kind: 'info',
        message: tr(
          `系统目录选择器暂不可用，可直接在路径框输入目录：${picked.error}`,
          `Native directory picker is unavailable; enter the path directly: ${picked.error}`,
        ),
      });
      return null;
    }
    if (picked.cancelled || !picked.path) return null;
    return picked.path;
  };

  function rememberWorkspaceSelection(selectedPath: string) {
    const updatedAt = persistWorkspaceSelection(localFsStatus, selectedPath);
    if (localFsStatus.available) {
      void rememberLocalWorkspaceViaServer(selectedPath, updatedAt).catch((err: unknown) => {
        console.warn('Could not remember the local workspace across launcher ports:', err);
      });
    }
  }

  function updateRecoveryBackup(backup: HydratedWorkspace | null) {
    if (crashRecoveryBackupRef.current && !backup) {
      setKernelError((message) => (isRecoveryEditBlockMessage(message) ? '' : message));
    }
    crashRecoveryBackupRef.current = backup;
    setCrashRecoveryBackup(backup);
  }

  function workspaceDiffersFromSnapshot(
    saved: typeof diskSnapshotRef.current,
    name: string,
    current: JsonUiPackageBundle,
    meta: StudioSidecarMeta,
  ) {
    return (
      !saved ||
      name !== saved.projectName ||
      (current !== saved.bundle && !areBundlesEqual(current, saved.bundle)) ||
      (meta !== saved.meta &&
        JSON.stringify({ ...meta, projectName: name }) !==
          JSON.stringify({ ...saved.meta, projectName: name }))
    );
  }

  function saveBoundBrowserBackup(dirPath: string) {
    return saveWorkspaceSnapshot(
      projectNameRef.current,
      bundleRef.current,
      sidecarMetaRef.current,
      activeScreenIdRef.current,
      {
        linkedDirPath: dirPath,
        baseDiskRevision: diskRevisionRef.current,
        pendingDiskChanges: workspaceDiffersFromSnapshot(
          diskSnapshotRef.current,
          projectNameRef.current,
          bundleRef.current,
          sidecarMetaRef.current,
        ),
      },
    );
  }

  function recordDiskConflict(dirPath: string, error: unknown) {
    const backup = saveBoundBrowserBackup(dirPath);
    const notice = error instanceof Error ? error.message : String(error);
    diskConflictRef.current = backup.ok
      ? notice
      : notice +
        tr(
          ' 浏览器备份保存失败，请在关闭页面前另存。',
          ' Failed to save browser backup; please save elsewhere before closing.',
        );
    setDiskConflictNotice(diskConflictRef.current);
  }

  function isDiskConflict(error: unknown) {
    const code = (error as { code?: string })?.code;
    return (
      code !== undefined &&
      [
        'DISK_CONFLICT',
        'PROJECT_LOCK_LOST',
        'PROJECT_DIR_MISSING',
        'DIRECTORY_CHANGED',
        'PROJECT_RECOVERY_REQUIRED',
        'PROJECT_RECOVERY_CONFLICT',
      ].includes(code)
    );
  }

  function inspectDiskBackup(
    opened: Awaited<ReturnType<typeof openLocalProjectViaServer>>,
    name: string,
  ) {
    if (opened.detectedLayout !== 'full-studio') {
      updateRecoveryBackup(null);
      return;
    }
    const meta = { ...opened.meta, projectName: name } as StudioSidecarMeta;
    diskSnapshotRef.current = { bundle: opened.bundle, meta, projectName: name };
    inspectLinkedBackup(opened.dirPath);
  }

  function inspectLinkedBackup(dirPath: string) {
    updateRecoveryBackup(
      loadLinkedWorkspaceRecoveries(dirPath).find((cached) =>
        workspaceDiffersFromSnapshot(
          diskSnapshotRef.current,
          cached.projectName,
          cached.bundle,
          cached.meta,
        ),
      ) ?? null,
    );
  }

  function commitDiskWorkspace(
    opened: {
      dirPath: string;
      dirName: string;
      detectedLayout: ArchiveExportLayout;
      revision: string;
      latestMtimeMs: number;
    },
    remember = true,
  ) {
    updateRecoveryBackup(null);
    const full = opened.detectedLayout === 'full-studio';
    const linked: LinkedLocalDirectory | null = full
      ? {
          dirPath: opened.dirPath,
          dirName: opened.dirName,
          layout: 'full-studio',
          savedAt: opened.latestMtimeMs,
        }
      : null;
    suppressNextDiskAutoSaveRef.current = true;
    boundWorkspaceRef.current = linked;
    setLinkedLocalDir(linked);
    diskRevisionRef.current = full ? opened.revision : '';
    importedRuntimeSourceDirRef.current = full ? null : opened.dirPath;
    recoveredFromDirRef.current = null;
    setImportedRuntimeSourceDir(importedRuntimeSourceDirRef.current);
    setOpenDirPathInput(opened.dirPath);
    setSaveFullDirInput(full ? opened.dirPath : '');
    diskConflictRef.current = null;
    setDiskConflictNotice(null);
    if (remember) rememberWorkspaceSelection(opened.dirPath);
    if (linked) setSaveState({ status: 'saved', savedAt: linked.savedAt });
  }

  function commitDetachedWorkspace(runtimeSource: string | null) {
    suppressNextDiskAutoSaveRef.current = true;
    diskSnapshotRef.current = null;
    diskRevisionRef.current = '';
    boundWorkspaceRef.current = null;
    setLinkedLocalDir(null);
    setSaveState({ status: 'saving', savedAt: 0 });
    setSaveFullDirInput('');
    importedRuntimeSourceDirRef.current = runtimeSource;
    if (runtimeSource) protectedRuntimeSourcesRef.current.add(runtimeSource);
    recoveredFromDirRef.current = null;
    setImportedRuntimeSourceDir(runtimeSource);
    diskConflictRef.current = null;
    setDiskConflictNotice(null);
    updateRecoveryBackup(null);
    rememberWorkspaceSelection('');
  }

  async function commitOpenedProject(
    opened: Awaited<ReturnType<typeof openLocalProjectViaServer>>,
    name: string,
    remember = true,
  ) {
    const committedGeneration = ++workspaceGenRef.current;
    commitDiskWorkspace(opened, remember);
    inspectDiskBackup(opened, name);
    if (!opened.runtimeDerivativeExport) {
      if (opened.detectedLayout === 'runtime-only') {
        protectedRuntimeSourcesRef.current.add(opened.dirPath);
      }
      return;
    }
    try {
      await markRuntimeSourceViaServer(opened.dirPath, opened.revision);
      protectedRuntimeSourcesRef.current.add(opened.dirPath);
    } catch (err) {
      if (committedGeneration !== workspaceGenRef.current) return;
      setDiskConflictNotice(
        tr(
          `已将 Runtime 加载到只读画布。磁盘目录登记转换失败：${err instanceof Error ? err.message : String(err)}`,
          `Loaded Runtime into read-only canvas. Failed to register directory protection: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  const handleOpenLocalDirectory = async (
    explicitDirPath?: string,
    options?: { skipBackup?: boolean },
  ) => {
    if (localFsProbeState === 'probing') return;
    if (!localFsStatus.available) {
      dirUploadRef.current?.click();
      return;
    }
    const request = ++switchRequestSeq.current;
    const generation = workspaceGenRef.current;
    const canCommit = () =>
      request === switchRequestSeq.current && generation === workspaceGenRef.current;
    try {
      setImportError('');
      const chosenPath =
        explicitDirPath?.trim() ||
        (await handlePickLocalDirectory(
          tr(
            '打开已有工程或 Figma / AI Brookesia JSON 目录',
            'Open existing project or Figma / AI Brookesia JSON directory',
          ),
          {
          defaultPath: openDirPathInput || localFsStatus.defaultRootDir,
        }));
      if (!chosenPath || !canCommit()) return;
      localDirectoryOpenRef.current = request;
      cancelDiskAutoSaveTimer();
      const bound = boundWorkspaceRef.current;
      const flush =
        bound && !options?.skipBackup
          ? queueDiskAutoSave({
              linked: bound,
              generation,
              projectName: projectNameRef.current,
              bundle: bundleRef.current,
              meta: sidecarMetaRef.current,
            })
          : undefined;
      const saved = await (flush ?? diskSaveChainRef.current);
      if (!canCommit()) return;
      const checkReopen = (dirPath: string) => {
        if (
          flush &&
          saved?.ok === false &&
          bound &&
          boundWorkspaceRef.current === bound &&
          sameLocalDirectory(dirPath, bound.dirPath, localFsStatus.platform)
        ) {
          // The explicit reopen reported a failure. Preserve recovery and the unmodified
          // on-disk version for the user's choice instead of retrying that action on reload.
          pendingDiskDraftRef.current = null;
          const backup = saveBoundBrowserBackup(bound.dirPath);
          throw new Error(
            tr(
              `重新打开前自动保存失败：${saved.error}${backup.ok ? '' : ' 浏览器备份保存失败，请在关闭页面前另存。'}`,
              `Auto-save failed before reopening: ${saved.error}${backup.ok ? '' : ' Failed to save browser backup; please save elsewhere before closing.'}`,
            ),
          );
        }
      };
      checkReopen(chosenPath);
      const opened = await openLocalProjectViaServer(chosenPath);
      if (!canCommit()) return;
      checkReopen(opened.dirPath);
      const name = opened.meta?.projectName?.trim() || opened.dirName;
      await applyImportedBundle(opened.bundle, opened.meta, {
        requestSeq: request,
        nextProjectName: name,
        skipBackup: options?.skipBackup,
        canCommit,
        onCommit: () => commitOpenedProject(opened, name),
      });
    } catch (err) {
      if (!canCommit()) return;
      setImportError(err instanceof Error ? err.message : String(err));
      setImportMode('directory');
      setImportModalOpen(true);
    } finally {
      if (localDirectoryOpenRef.current === request) localDirectoryOpenRef.current = null;
    }
  };

  const handleSaveToLocalDirectory = async (
    layout: ArchiveExportLayout,
    explicitDirPath?: string,
  ) => {
    if (localFsProbeState === 'probing') return;
    if (!localFsStatus.available) {
      await handleExportToLocalDirectory(layout);
      return;
    }
    const isFull = layout === 'full-studio';
    const request = ++switchRequestSeq.current;
    const generation = workspaceGenRef.current;
    const isCurrent = () =>
      request === switchRequestSeq.current && generation === workspaceGenRef.current;
    const matches = (left: string, right: string) =>
      sameLocalDirectory(left, right, localFsStatus.platform);
    setExportNotice(null);
    try {
      const chosenPath =
        explicitDirPath?.trim() ||
        (await handlePickLocalDirectory(
          isFull
            ? tr('选择完整工程保存目录', 'Choose Full Project Save Directory')
            : tr('选择独立的 Runtime 导出目录', 'Choose Separate Runtime Export Directory'),
          {
            defaultPath:
              (isFull ? saveFullDirInput : runtimeExportDirInput) || localFsStatus.defaultRootDir,
          },
        ));
      if (!chosenPath || !isCurrent()) return;
      foregroundWritesRef.current++;
      let foreground = true;
      const pending = diskSaveChainRef.current.then(async () => {
        if (!isCurrent()) return;
        if (crashRecoveryBackupRef.current) throw new Error(getRecoveryEditBlock());
        const bound = boundWorkspaceRef.current;
        const recoverySource = recoveredFromDirRef.current;
        const protectRuntime = (source: string) => matches(chosenPath, source);
        if (
          !isFull &&
          ((importedRuntimeSourceDirRef.current &&
            protectRuntime(importedRuntimeSourceDirRef.current)) ||
            [...protectedRuntimeSourcesRef.current].some(protectRuntime))
        ) {
          throw new Error(
            tr(
              '请选择独立的 Runtime 导出目录。当前目录曾作为只读源打开。',
              'Choose a separate Runtime export directory. This folder was opened as a read-only source.',
            ),
          );
        }
        let expectedRevision: string | undefined;
        const { existing, dirPath: resolvedPath } = await inspectLocalProjectForSave(chosenPath);
        if (!isCurrent()) return;
        if (isFull && existing?.detectedLayout === 'runtime-only') {
          throw new Error(
            tr(
              '请选择独立的完整工程目录，Runtime 源目录受到保护。',
              'Choose a separate full project directory; the Runtime source directory is protected.',
            ),
          );
        }
        if (!isFull && existing?.detectedLayout === 'full-studio') {
          throw new Error(
            tr(
              '请选择独立的 Runtime 导出目录，完整工程目录受到保护。',
              'Choose a separate Runtime export directory; the full project directory is protected.',
            ),
          );
        }
        const sameBound = Boolean(isFull && bound && matches(resolvedPath, bound.dirPath));
        if (recoverySource && matches(existing?.dirPath ?? resolvedPath, recoverySource)) {
          throw new Error(
            tr(
              '请选择新目录保存恢复的备份。',
              'Choose a new directory to save the recovered backup.',
            ),
          );
        }
        if (sameBound) {
          expectedRevision = diskRevisionRef.current;
        } else if (existing) {
          const label = isFull
            ? tr('完整工程', 'full project')
            : tr('Runtime 导出', 'Runtime export');
          if (
            !window.confirm(
              tr(
                `确认覆盖已有${label} "${existing.dirPath}" 吗？`,
                `Overwrite existing ${label} at "${existing.dirPath}"?`,
              ),
            )
          )
            return;
          expectedRevision = existing.revision;
        }

        const snapshot = historyRef.current.stack[historyRef.current.index];
        const snapshotName = projectNameRef.current;
        let saved: Awaited<ReturnType<typeof saveLocalProjectViaServer>>;
        let boundDraft: DiskDraft | undefined;
        try {
          if (sameBound && bound && diskSnapshotRef.current) {
            // A manual save to the bound folder participates in the same revision chain.
            // New edits can be handed off behind it even if the tab closes mid-write.
            const current = {
              bundle: snapshot.bundle,
              meta: snapshot.meta,
              projectName: snapshotName,
            };
            const draft = pendingDiskDraftRef.current;
            if (
              draft?.linked === bound &&
              draft.generation === generation &&
              draft.bundle === current.bundle &&
              draft.meta === current.meta &&
              draft.projectName === snapshotName
            ) {
              boundDraft = draft;
              cancelDiskAutoSaveTimer();
            } else {
              boundDraft = {
                ...current,
                linked: bound,
                generation,
                delta: prepareProjectDelta(diskSnapshotRef.current, current),
              };
            }
            const write = startBoundWrite(boundDraft);
            foreground = false;
            foregroundWritesRef.current--;
            saved = await write;
          } else {
            saved = await saveLocalProjectViaServer({
              dirPath: chosenPath,
              layout,
              bundle: snapshot.bundle,
              meta: { ...snapshot.meta, projectName: snapshotName },
              createIfMissing: !isFull || (!sameBound && !existing),
              expectedRevision,
            });
          }
        } catch (error) {
          if (bound && sameBound && boundWorkspaceRef.current === bound) {
            if (isDiskConflict(error)) {
              recordDiskConflict(bound.dirPath, error);
            } else if (boundDraft && generation === workspaceGenRef.current) {
              boundDraft.backedUp = false;
              if (!pendingDiskDraftRef.current) pendingDiskDraftRef.current = boundDraft;
            }
          }
          throw error;
        } finally {
          if (boundDraft) finishBoundWrite(boundDraft);
        }

        const sameActiveBinding = sameBound && boundWorkspaceRef.current === bound;
        if (isFull && (sameActiveBinding || isCurrent())) {
          diskSnapshotRef.current = {
            bundle: snapshot.bundle,
            meta: snapshot.meta,
            projectName: snapshotName,
          };
          if (sameActiveBinding) {
            diskRevisionRef.current = saved.revision;
            if (pendingDiskDraftRef.current === boundDraft) pendingDiskDraftRef.current = null;
            diskConflictRef.current = null;
            setDiskConflictNotice(null);
            if (!activeDiskSaveRef.current) setSaveState({ status: 'saved', savedAt: saved.savedAt });
          } else {
            workspaceGenRef.current += 1;
            commitDiskWorkspace({ ...saved, detectedLayout: saved.layout });
            inspectLinkedBackup(saved.dirPath);
            const current = historyRef.current.stack[historyRef.current.index];
            if (
              snapshot.bundle !== current.bundle ||
              snapshot.meta !== current.meta ||
              projectNameRef.current !== snapshotName
            )
              suppressNextDiskAutoSaveRef.current = false;
          }
          if (!crashRecoveryBackupRef.current) saveBoundBrowserBackup(saved.dirPath);
        }
        if (isCurrent() || (isFull && boundWorkspaceRef.current?.dirPath === saved.dirPath)) {
          const auxiliaryNote = saved.auxiliaryFiles.length
            ? tr(
                ` 另写入 ${saved.auxiliaryFiles.length} 个目录管理文件（${saved.auxiliaryFiles.join('、')}）。`,
                ` Also wrote ${saved.auxiliaryFiles.length} directory manifest file(s) (${saved.auxiliaryFiles.join(', ')}).`,
              )
            : '';
          setExportNotice({
            kind: 'success',
            message: tr(
              `已写入 "${saved.dirPath}"（本次 ${saved.fileCount} 个${isFull ? '工程' : '资源'}文件）。${auxiliaryNote}`,
              `Wrote to "${saved.dirPath}" (${saved.fileCount} ${isFull ? 'project' : 'asset'} file(s)).${auxiliaryNote}`,
            ),
          });
        }
      });
      diskSaveChainRef.current = pending.catch(() => undefined).finally(() => {
        if (foreground) foregroundWritesRef.current--;
      });
      await pending;
    } catch (err) {
      if (isCurrent()) {
        setExportNotice({
          kind: 'error',
          message:
            tr('目录写入失败：', 'Failed to write directory: ') +
            (err instanceof Error ? err.message : String(err)),
        });
      }
    }
  };

  async function restoreDirectoryBackup(backup: HydratedWorkspace, saveAs = false) {
    const request = ++switchRequestSeq.current;
    const generation = workspaceGenRef.current;
    const canCommit = () =>
      request === switchRequestSeq.current && generation === workspaceGenRef.current;
    try {
      await diskSaveChainRef.current;
      if (!canCommit()) return;
      await applyImportedBundle(backup.bundle, backup.meta, {
        requestSeq: request,
        nextProjectName: backup.projectName,
        preferredScreenId: backup.activeScreenId,
        skipBackup: true,
        canCommit,
        onCommit: () => {
          workspaceGenRef.current += 1;
          commitDetachedWorkspace(null);
          recoveredFromDirRef.current = backup.linkedDirPath ?? null;
          const detached = saveWorkspaceSnapshot(
            backup.projectName,
            backup.bundle,
            backup.meta,
            backup.activeScreenId,
            { appProjectRoot },
          );
          if (detached.ok) discardLinkedWorkspaceSnapshot(backup);
          if (saveAs || !detached.ok) {
            setExportNotice(
              detached.ok
                ? null
                : {
                    kind: 'error',
                    message: tr(
                      '浏览器无法保存独立副本，请另存到本地目录。',
                      'Browser could not save a standalone copy; please save to a local directory.',
                    ),
                  },
            );
            setExportModalOpen(true);
          }
        },
      });
    } catch (err) {
      if (canCommit())
        setDiskConflictNotice(
          tr('恢复备份失败：', 'Failed to restore backup: ') +
            (err instanceof Error ? err.message : String(err)),
        );
    }
  }

  function currentDirectoryBackup(dirPath: string): HydratedWorkspace {
    const saved = saveBoundBrowserBackup(dirPath);
    return {
      linkedDirPath: dirPath,
      baseDiskRevision: diskRevisionRef.current,
      savedAt: saved.savedAt,
      recoveryKey: saved.recoveryKey,
      projectName: projectNameRef.current,
      bundle: bundleRef.current,
      meta: sidecarMetaRef.current,
      activeScreenId: activeScreenIdRef.current,
    };
  }

  function discardDirectoryBackup(backup: HydratedWorkspace, reload: boolean) {
    switchRequestSeq.current += 1;
    cancelBrowserBackupTimer();
    try {
      discardLinkedWorkspaceSnapshot(backup);
      const dirPath = backup.linkedDirPath;
      if (dirPath) inspectLinkedBackup(dirPath);
      else updateRecoveryBackup(null);
      if (reload && dirPath) void handleOpenLocalDirectory(dirPath, { skipBackup: true });
      else {
        diskConflictRef.current = null;
        setDiskConflictNotice(null);
      }
    } catch (error) {
      setDiskConflictNotice(
        tr('无法丢弃浏览器备份：', 'Unable to discard browser backup: ') +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  async function applyNewProject(
    bundle: JsonUiPackageBundle,
    meta: StudioSidecarMeta,
    name: string,
    saveLocation?: NewProjectSaveLocation,
  ) {
    const reqSeq = ++switchRequestSeq.current;
    let createdDisk: Awaited<ReturnType<typeof saveLocalProjectViaServer>> | undefined;
    const committed = await applyImportedBundle(bundle, meta, {
      requestSeq: reqSeq,
      nextProjectName: name,
      beforeCommit: saveLocation
        ? async () => {
            createdDisk = await saveLocalProjectViaServer({
              dirPath: saveLocation.parentDir,
              subfolderName: saveLocation.folderName,
              layout: 'full-studio',
              bundle,
              meta,
              createIfMissing: true,
              exclusiveCreate: true,
            });
          }
        : undefined,
      onCommit: () => {
        workspaceGenRef.current += 1;
        if (createdDisk) {
          diskSnapshotRef.current = { bundle, meta, projectName: name };
          commitDiskWorkspace({ ...createdDisk, detectedLayout: createdDisk.layout });
        } else commitDetachedWorkspace(null);
      },
    });
    if (!committed && createdDisk && reqSeq !== switchRequestSeq.current) {
      setCreatedProjectNotice(
        tr(
          `工程已创建在「${createdDisk.dirPath}」。随后发起的请求优先使用画布。`,
          `Project created at "${createdDisk.dirPath}". A newer request took over the canvas.`,
        ),
      );
    }
    return committed && reqSeq === switchRequestSeq.current;
  }

  const handleSelectStarterTemplate = async (
    preset: StarterTemplatePreset,
    saveLocation?: NewProjectSaveLocation,
    options?: { guided?: boolean },
  ) => {
    if (localFsProbeState === 'probing') {
      showUndoFeedback(
        tr(
          '正在连接本地文件服务，请稍候片刻再新建工程',
          'Connecting to local file service; please wait a moment before creating a project',
        ),
      );
      return;
    }
    if (localFsStatus.available && !saveLocation) {
      setStarterModalIntent(options?.guided ? 'guided' : 'blank');
      setStarterModalOpen(true);
      return;
    }
    const { bundle: nextBundle, meta: nextMeta } = preset.create();
    const displayName = saveLocation?.projectName?.trim() || preset.name;
    const fullMeta: StudioSidecarMeta = {
      ...nextMeta,
      projectName: displayName,
      ...(preset.defaultTargetBoard ? { targetBoard: preset.defaultTargetBoard } : {}),
    };

    try {
      if (
        !(await applyNewProject(
          nextBundle,
          fullMeta,
          displayName,
          localFsStatus.available ? saveLocation : undefined,
        ))
      )
        return;
    } catch (err) {
      showUndoFeedback(
        tr(
          `无法加载新工程：${err instanceof Error ? err.message : String(err)}`,
          `Unable to load new project: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      return;
    }
    dismissStartChooser();
    resetOnboardingProgress();
    setMode('design');
    setAotCopyStatus('idle');
    const initialZoom = computeAutoFitZoom(
      nextMeta.canvasResolution.width,
      nextMeta.canvasResolution.height,
      viewportRef.current,
    );
    setViewport({ panX: 0, panY: 0, zoom: initialZoom });
    if (options?.guided) {
      setSelectedPaths(['/home/welcome_card']);
      layerSelectionAnchorRef.current = '/home/welcome_card';
      setLeftTab('widgets');
      setShowQuickstart(true);
      showUndoFeedback(
        tr(
          '已选中「欢迎卡片」，点左侧任意「+ 插入」即可把第一个控件放入卡片中',
          'Selected "welcome_card". Click any "+ Insert" on the left to add your first widget',
        ),
      );
    }
  };

  const handleStartGuidedFirstUi = async () => {
    if (localFsProbeState === 'probing') {
      showUndoFeedback(
        tr('正在连接本地文件服务，请稍候片刻', 'Connecting to local file service, please wait'),
      );
      return;
    }
    if (localFsStatus.available) {
      setStarterModalIntent('guided');
      setStarterModalOpen(true);
      return;
    }
    const blankPreset = STARTER_TEMPLATES.find((t) => t.id === 'blank_starter');
    if (blankPreset) {
      await handleSelectStarterTemplate(blankPreset, undefined, { guided: true });
    } else {
      dismissStartChooser();
      setLeftTab('widgets');
    }
  };

  const handleCreateCustomBlankProject = async (
    width: number,
    height: number,
    shape: 'rect' | 'circle',
    saveLocation?: NewProjectSaveLocation,
  ) => {
    if (localFsProbeState === 'probing') return;
    if (localFsStatus.available && !saveLocation) {
      setStarterModalIntent('blank');
      setStarterModalOpen(true);
      return;
    }
    const nextName =
      saveLocation?.projectName?.trim() ||
      tr(`空白界面 (${width}×${height})`, `Blank UI (${width}×${height})`);
    const nextBundle: JsonUiPackageBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['constants/default.json', 'screens/home.json', 'flows/main.json'],
        },
        'constants/default.json': {
          type: 'constant',
          data: {
            colors: {
              bgCanvas: '#090E17',
              surfaceCard: '#121B2B',
              borderSubtle: '#263654',
              accentCyan: '#38BDF8',
              textPrimary: '#F8FAFC',
              textSecondary: '#94A3B8',
            },
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          style: { bgColor: '${constant.colors.bgCanvas}', padding: '16dp' },
          layout: { type: 'none' },
          placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
          children: [],
        },
        'flows/main.json': {
          type: 'screenFlow',
          id: 'main',
          screens: ['home'],
          initial: 'home',
          transitions: [],
        },
      },
    };
    const nextMeta: StudioSidecarMeta = {
      schemaVersion: '0.1.0',
      projectName: nextName,
      canvasResolution: { width, height, density: 1 },
      screenShape: shape,
      viewport: { panX: 0, panY: 0, zoom: 1 },
      guides: [],
      nodes: {},
    };
    try {
      if (
        !(await applyNewProject(
          nextBundle,
          nextMeta,
          nextName,
          localFsStatus.available ? saveLocation : undefined,
        ))
      )
        return;
    } catch (err) {
      showUndoFeedback(
        tr(
          `无法加载空白工程：${err instanceof Error ? err.message : String(err)}`,
          `Unable to load blank project: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      return;
    }
    setMode('design');
    setViewport({ panX: 0, panY: 0, zoom: 1 });
  };

  const handleRestoreLastBackup = async () => {
    const backup = loadPreSwitchBackup();
    if (!backup) return;
    const reqSeq = ++switchRequestSeq.current;
    const prevLinked = linkedLocalDir;
    try {
      if (
        !(await applyImportedBundle(backup.bundle, backup.meta, {
          requestSeq: reqSeq,
          nextProjectName: backup.projectName,
          preferredScreenId: backup.activeScreenId,
          onCommit: () => {
            workspaceGenRef.current += 1;
            commitDetachedWorkspace(backup.runtimeSource ?? null);
          },
        }))
      )
        return;
    } catch (err) {
      if (reqSeq === switchRequestSeq.current)
        showUndoFeedback(
          tr(
            `恢复备份失败：${err instanceof Error ? err.message : String(err)}`,
            `Failed to restore backup: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      return;
    }
    if (prevLinked && reqSeq === switchRequestSeq.current) {
      showUndoFeedback(
        tr(
          `已恢复浏览器备份「${backup.projectName}」到画布；为保护原目录「${prevLinked.dirName}」不被覆盖，已自动解绑本地目录`,
          `Restored browser backup "${backup.projectName}" to canvas; unbound "${prevLinked.dirName}" to protect the original directory`,
        ),
      );
    }
  };

  const downloadProjectZip = (
    layout: ArchiveExportLayout,
    fileName: string,
    zipBytes: Uint8Array,
    fileCount: number,
  ) => {
    const blobBytes = new Uint8Array(zipBytes.byteLength);
    blobBytes.set(zipBytes);
    const blob = new Blob([blobBytes.buffer], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setExportNotice({
      kind: 'success',
      message:
        layout === 'runtime-only'
          ? tr(
              `已导出 Runtime ZIP（共 ${fileCount} 个文件，不含编辑元数据）。`,
              `Exported Runtime ZIP (${fileCount} file(s), without editor metadata).`,
            )
          : tr(
              `已导出完整工程 ZIP（runtime/ + studio.meta.json，共 ${fileCount} 个文件）。`,
              `Exported Full Project ZIP (runtime/ + studio.meta.json, ${fileCount} file(s)).`,
            ),
    });
  };

  const handleExportZip = (layout: ArchiveExportLayout) => {
    try {
      const metaForExport: StudioSidecarMeta = { ...sidecarMeta, projectName };
      const entries = bundleToArchiveEntries(bundle, metaForExport, layout);
      const fileName = buildExportArchiveFileName(layout, projectName, activeScreenId);
      downloadProjectZip(layout, fileName, buildZipArchive(entries), entries.length);
    } catch (error) {
      setExportNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleAgentInteract = async (
    req: StudioInteractRequest,
    isCancelled: () => boolean,
  ): Promise<StudioInteractResult> => {
    const bridge = bridgeRef.current;
    const prevScreenId = activeScreenIdRef.current;
    const currentSimMap = () =>
      Object.fromEntries(
        Object.entries(appliedSimVariablesRef.current).map(([k, entry]) => [k, entry.value]),
      );
    const makeError = (error: string): StudioInteractResult => ({
      ok: false,
      error,
      action: req.action,
      mode: modeRef.current,
      previousScreenId: prevScreenId,
      activeScreenId: activeScreenIdRef.current,
      navigated: activeScreenIdRef.current !== prevScreenId,
      activeFlowId: '',
      events: [],
      writebackApplied: [],
      appliedSimVariables: currentSimMap(),
      frames: framesRef.current,
    });

    if (!bridge || kernelStatusRef.current !== 'ready') {
      return makeError('LVGL WASM kernel is not ready yet.');
    }

    // Unthrottled wall-clock wait: Chrome throttles window.setTimeout to >=1000ms (up to 60s)
    // in background or occluded tabs, which previously caused multi-step drag RPCs to hit the 25s
    // timeout. MessageChannel macrotasks are never timer-throttled and still yield for cancel/WS.
    const waitWallMs = (ms = 16): Promise<void> => {
      if (ms <= 0 || isCancelled()) return Promise.resolve();
      const deadline = performance.now() + ms;
      if (typeof MessageChannel === 'undefined') {
        return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
      }
      return new Promise<void>((resolve) => {
        let done = false;
        const channel = new MessageChannel();
        const cleanup = () => {
          if (done) return;
          done = true;
          channel.port1.onmessage = null;
          try {
            channel.port1.close();
            channel.port2.close();
          } catch {
            // ignore
          }
          window.clearTimeout(fallbackTimer);
          resolve();
        };
        const fallbackTimer = window.setTimeout(cleanup, Math.max(ms + 120, 250));
        channel.port1.onmessage = () => {
          if (done) return;
          if (isCancelled() || performance.now() >= deadline) {
            cleanup();
            return;
          }
          channel.port2.postMessage(null);
        };
        channel.port2.postMessage(null);
      });
    };

    const ensureInteractiveMode = async () => {
      if (req.enableWriteback !== undefined) {
        localLiveWritebackRef.current = req.enableWriteback;
        setLocalLiveWriteback(req.enableWriteback);
      }
      if (modeRef.current !== 'interactive') {
        modeRef.current = 'interactive';
        setMode('interactive');
        setRightTab('design');
        // Wait for React effect to mount enterInteractive() and populate livePlayEnterPromiseRef
        const waitDeadline = Date.now() + 800;
        while (!livePlayEnterPromiseRef.current && !isCancelled() && Date.now() < waitDeadline) {
          await waitWallMs(12);
        }
      }
      if (livePlayEnterPromiseRef.current) {
        await livePlayEnterPromiseRef.current;
      }
    };

    if (req.action === 'exit_live_play') {
      if (modeRef.current === 'interactive') {
        const leave = leaveLivePlayRef.current;
        leaveLivePlayRef.current = null;
        modeRef.current = 'design';
        setMode('design');
        if (leave) await leave();
      }
      const nextFrames = await bridge.queryFrames();
      framesRef.current = nextFrames;
      setFrames(nextFrames);
      return {
        ok: true,
        action: req.action,
        mode: 'design',
        previousScreenId: prevScreenId,
        activeScreenId: activeScreenIdRef.current,
        navigated: false,
        activeFlowId: '',
        events: [],
        writebackApplied: [],
        appliedSimVariables: currentSimMap(),
        frames: nextFrames,
      };
    }

    agentInteractInFlightRef.current = true;
    try {
      await ensureInteractiveMode();
      if (isCancelled()) return makeError('Interaction cancelled.');

      const resolution = sidecarMetaRef.current.canvasResolution;
      const availableFlows = listScreenFlowsInBundle(bundleRef.current, resolution);
      const targetFlowEntry = req.flowId
        ? availableFlows.find((f) => f.flow.id === req.flowId)
        : availableFlows[0];
      const targetFlowId = req.flowId || targetFlowEntry?.flow.id || '';
      let pointerMeta: StudioInteractResult['pointer'];

      if (req.action === 'enter_live_play') {
        let st = await bridge.pollRuntimeEvents();
        if (targetFlowId && !st.activeFlowId) {
          await bridge.startScreenFlow(targetFlowId);
          st = await bridge.pollRuntimeEvents();
          const flowScreen = st.activeScreen.replace(/^\//, '');
          if (flowScreen && flowScreen !== activeScreenIdRef.current) {
            syncFlowScreenSelection(flowScreen);
            await replaySimVariablesOnScreen(bridge, bundleRef.current, flowScreen);
          }
        }
        const nextFrames = await bridge.queryFrames();
        framesRef.current = nextFrames;
        setFrames(nextFrames);
        return {
          ok: true,
          action: req.action,
          mode: 'interactive',
          previousScreenId: prevScreenId,
          activeScreenId: activeScreenIdRef.current,
          navigated: activeScreenIdRef.current !== prevScreenId,
          activeFlowId: st.activeFlowId || targetFlowId,
          events: st.events ?? [],
          writebackApplied: [],
          appliedSimVariables: currentSimMap(),
          frames: nextFrames,
        };
      }

      if (req.action === 'restart_flow') {
        if (!targetFlowId) {
          return makeError('No screenFlow is defined in the current project to restart.');
        }
        await bridge.startScreenFlow(targetFlowId);
      } else if (req.action === 'trigger_action') {
        if (!targetFlowId) {
          return makeError('No screenFlow is defined in the current project.');
        }
        if (!req.flowAction) {
          return makeError('trigger_action requires a non-empty flowAction.');
        }
        await bridge.triggerScreenFlow(targetFlowId, req.flowAction);
      } else if (req.action === 'click' || req.action === 'drag') {
        const canvas = canvasRef.current;
        if (!canvas) {
          return makeError('LVGL canvas element is not mounted.');
        }
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return makeError('LVGL canvas has zero viewport dimensions.');
        }
        const toClient = (px: number, py: number) => ({
          clientX: rect.left + (px / resolution.width) * rect.width,
          clientY: rect.top + (py / resolution.height) * rect.height,
        });
        const emitMouse = (
          type: 'mousemove' | 'mousedown' | 'mouseup',
          px: number,
          py: number,
          pressed: boolean,
        ) => {
          const { clientX, clientY } = toClient(px, py);
          canvas.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              view: window,
              clientX,
              clientY,
              button: 0,
              buttons: pressed ? 1 : 0,
            }),
          );
        };
        // studio_wasm_pump() runs process_backend() (lv_timer_handler, 30ms indev period) BEFORE
        // DisplayWasmDevice::poll_events(). Therefore every pointer phase MUST:
        //   1) emit DOM MouseEvent into Emscripten SDL2 queue
        //   2) pumpFrames(1) so poll_events() moves the SDL event into LVGL's indev driver state
        //   3) wait > 30ms real wall-clock (unthrottled) so LVGL's 30ms indev timer becomes due
        //   4) pumpFrames(1) so lv_timer_handler() reads the updated pointer state & fires events
        const deliverPointerEvent = async (
          type: 'mousemove' | 'mousedown' | 'mouseup',
          px: number,
          py: number,
          pressed: boolean,
        ) => {
          if (isCancelled()) return;
          emitMouse(type, px, py, pressed);
          await bridge.pumpFrames(1);
          await waitWallMs(38);
          if (isCancelled()) return;
          await bridge.pumpFrames(1);
        };

        // Drain any stale pre-interaction events and ensure active screenFlow is bound if it starts on this screen.
        const preState = await bridge.pollRuntimeEvents();
        if (
          targetFlowId &&
          !preState.activeFlowId &&
          targetFlowEntry?.flow.initial === activeScreenIdRef.current
        ) {
          await bridge.startScreenFlow(targetFlowId);
          await replaySimVariablesOnScreen(bridge, bundleRef.current, activeScreenIdRef.current);
          await bridge.pollRuntimeEvents();
        }

        const curFrames = await bridge.queryFrames();

        if (req.action === 'click') {
          let px = req.x;
          let py = req.y;
          if (req.targetPath) {
            const targetFrame = curFrames.find((f) => f.path === req.targetPath);
            if (!targetFrame) {
              return makeError(
                `Target widget '${req.targetPath}' is not mounted on current screen '/${activeScreenIdRef.current}'.`,
              );
            }
            px = targetFrame.x + targetFrame.width / 2;
            py = targetFrame.y + targetFrame.height / 2;
          }
          if (px === undefined || py === undefined) {
            return makeError('click requires either targetPath or both numeric x and y.');
          }
          if (px < 0 || py < 0 || px > resolution.width || py > resolution.height) {
            return makeError(
              `Click coordinate (${Math.round(px)}, ${Math.round(py)}) is outside canvas ${resolution.width}x${resolution.height}.`,
            );
          }
          pointerMeta = { x: Math.round(px), y: Math.round(py) };
          await deliverPointerEvent('mousemove', px, py, false);
          await deliverPointerEvent('mousedown', px, py, true);
          await deliverPointerEvent('mouseup', px, py, false);
          await waitWallMs(20);
          await bridge.pumpFrames(2);
        } else {
          let fromX = req.fromX;
          let fromY = req.fromY;
          let toX = req.toX;
          let toY = req.toY;
          if (req.targetPath) {
            const targetFrame = curFrames.find((f) => f.path === req.targetPath);
            if (!targetFrame) {
              return makeError(
                `Target widget '${req.targetPath}' is not mounted on current screen '/${activeScreenIdRef.current}'.`,
              );
            }
            const r0 = Math.min(1, Math.max(0, req.fromRatio ?? 0.25));
            const r1 = Math.min(1, Math.max(0, req.toRatio ?? 0.85));
            const inset = Math.min(6, Math.min(targetFrame.width, targetFrame.height) / 4);
            if (targetFrame.width >= targetFrame.height) {
              const span = Math.max(1, targetFrame.width - inset * 2);
              fromX = targetFrame.x + inset + span * r0;
              toX = targetFrame.x + inset + span * r1;
              fromY = targetFrame.y + targetFrame.height / 2;
              toY = fromY;
            } else {
              const span = Math.max(1, targetFrame.height - inset * 2);
              fromX = targetFrame.x + targetFrame.width / 2;
              toX = fromX;
              fromY = targetFrame.y + inset + span * r0;
              toY = targetFrame.y + inset + span * r1;
            }
          }
          if (
            fromX === undefined ||
            fromY === undefined ||
            toX === undefined ||
            toY === undefined
          ) {
            return makeError(
              'drag requires either targetPath or all four coordinates (fromX, fromY, toX, toY).',
            );
          }
          pointerMeta = {
            fromX: Math.round(fromX),
            fromY: Math.round(fromY),
            toX: Math.round(toX),
            toY: Math.round(toY),
          };
          const steps = Math.max(2, Math.min(24, Math.round(req.steps ?? 5)));
          await deliverPointerEvent('mousemove', fromX, fromY, false);
          await deliverPointerEvent('mousedown', fromX, fromY, true);
          for (let i = 1; i <= steps; i++) {
            if (isCancelled()) return makeError('Interaction cancelled.');
            const t = i / steps;
            await deliverPointerEvent(
              'mousemove',
              fromX + (toX - fromX) * t,
              fromY + (toY - fromY) * t,
              true,
            );
          }
          await deliverPointerEvent('mouseup', toX, toY, false);
          await waitWallMs(20);
          await bridge.pumpFrames(2);
        }
      }

      const st = await bridge.pollRuntimeEvents();
      const events = st.events ?? [];
      if (events.length > 0) {
        setLiveEvents((prev) => [...[...events].reverse(), ...prev].slice(0, 12));
      }

      const writebackApplied: Array<{ storeKey: string; value: string; syncedTargets: string[] }> =
        [];
      if (req.enableWriteback !== false && events.length > 0) {
        const allBinds = bridge.listBindingsForBundle(
          bundleRef.current,
          sidecarMetaRef.current.canvasResolution,
        );
        let anyWritten = false;
        const nextApplied = { ...appliedSimVariablesRef.current };
        const nextDrafts: Record<string, string> = {};
        const pendingSyncs: Array<{ nodePath: string; storeKey: string; value: string }> = [];

        for (const ev of events) {
          if (!ev.path || !ev.payload) continue;
          const matched = allBinds.filter((b) => b.nodePath === ev.path);
          for (const b of matched) {
            let liveVal: string | null = null;
            if (b.fieldPath === 'rangeProps.value' && ev.payload.value !== undefined) {
              liveVal = String(ev.payload.value);
            } else if (b.fieldPath === 'toggleProps.checked' && ev.payload.checked !== undefined) {
              const sharedWithInteger = allBinds.some(
                (peer) => peer.storeKey === b.storeKey && isIntegerSimBindingField(peer.fieldPath),
              );
              const checked = Boolean(ev.payload.checked);
              liveVal = sharedWithInteger ? (checked ? '1' : '0') : String(checked);
            } else if (
              b.fieldPath === 'dropdownProps.selectedIndex' &&
              ev.payload.selectedIndex !== undefined
            ) {
              liveVal = String(ev.payload.selectedIndex);
            } else if (b.fieldPath === 'textInputProps.text' && ev.payload.text !== undefined) {
              liveVal = String(ev.payload.text);
            }
            if (liveVal === null) continue;
            nextApplied[b.storeKey] = { value: liveVal, pushedAt: Date.now() };
            nextDrafts[b.storeKey] = liveVal;
            anyWritten = true;
            const syncedTargets: string[] = [];
            for (const peer of allBinds) {
              const isSameKey = peer.storeKey === b.storeKey;
              const isCompanionLabel =
                peer.fieldPath === 'labelProps.text' &&
                isCompanionTextBindingKey(b.storeKey, peer.storeKey);
              if ((isSameKey || isCompanionLabel) && peer.nodePath !== ev.path) {
                syncedTargets.push(peer.nodePath);
                pendingSyncs.push({
                  nodePath: peer.nodePath,
                  storeKey: peer.storeKey,
                  value: formatBindingValueForNode(peer.nodePath, peer.fieldPath, liveVal),
                });
              }
            }
            writebackApplied.push({ storeKey: b.storeKey, value: liveVal, syncedTargets });
          }
        }

        if (anyWritten) {
          appliedSimVariablesRef.current = nextApplied;
          setAppliedSimVariables(nextApplied);
          setSimVariables((prev) => ({ ...prev, ...nextDrafts }));
          for (const sync of pendingSyncs) {
            if (isCancelled()) break;
            try {
              await bridge.setBinding(
                sync.nodePath,
                sync.storeKey,
                sync.value,
                undefined,
                isCancelled,
              );
            } catch {
              // Unmounted dynamic screens receive synced values on mount
            }
          }
        }
      }

      let interactHint: string | undefined;
      if (
        (req.action === 'click' || req.action === 'drag') &&
        req.targetPath &&
        events.length === 0
      ) {
        const allBinds = bridge.listBindingsForBundle(
          bundleRef.current,
          sidecarMetaRef.current.canvasResolution,
        );
        const targetInteractiveBind = allBinds.find(
          (b) =>
            b.nodePath === req.targetPath &&
            (b.fieldPath === 'toggleProps.checked' ||
              b.fieldPath === 'rangeProps.value' ||
              b.fieldPath === 'dropdownProps.selectedIndex' ||
              b.fieldPath === 'textInputProps.text'),
        );
        if (targetInteractiveBind) {
          interactHint = `Target '${req.targetPath}' has binding '${targetInteractiveBind.fieldPath} -> ${targetInteractiveBind.storeKey}' but emitted no LVGL runtime event. In Brookesia JSON UI runtime, local Live Play writeback requires a 'valueChanged' event on the widget (for example events: [{ type: 'valueChanged', action: '${req.targetPath.split('/').pop() ?? 'control'}_changed' }]).`;
        }
      }

      let nextScreenId = st.activeScreen.replace(/^\//, '') || activeScreenIdRef.current;
      // If active_flow_id was cleared (for example after an explicit mountScreen/apply_ops on a
      // non-initial screen), still honor matching screenFlow transitions emitted by real LVGL clicks.
      if (
        nextScreenId === activeScreenIdRef.current &&
        !st.activeFlowId &&
        availableFlows.length > 0 &&
        events.length > 0
      ) {
        for (const ev of events) {
          const matchedTr = resolveScreenFlowTransitionForSource(
            availableFlows,
            activeScreenIdRef.current,
            ev.action,
          );
          if (matchedTr && matchedTr.to) {
            await bridge.mountScreen(matchedTr.to);
            nextScreenId = matchedTr.to;
            ev.flowTo = matchedTr.to;
            break;
          }
        }
      }
      if (nextScreenId && nextScreenId !== activeScreenIdRef.current) {
        syncFlowScreenSelection(nextScreenId);
        await replaySimVariablesOnScreen(bridge, bundleRef.current, nextScreenId);
      }

      await bridge.pumpFrames(2);
      const nextFrames = await bridge.queryFrames();
      framesRef.current = nextFrames;
      setFrames(nextFrames);
      setMetrics({ ...bridge.metrics });

      return {
        ok: true,
        action: req.action,
        mode: modeRef.current,
        previousScreenId: prevScreenId,
        activeScreenId: activeScreenIdRef.current,
        navigated: activeScreenIdRef.current !== prevScreenId,
        activeFlowId: st.activeFlowId || targetFlowId,
        ...(pointerMeta ? { pointer: pointerMeta } : {}),
        events,
        writebackApplied,
        appliedSimVariables: currentSimMap(),
        ...(interactHint ? { hint: interactHint } : {}),
        frames: nextFrames,
      };
    } catch (err) {
      return makeError(err instanceof Error ? err.message : String(err));
    } finally {
      agentInteractInFlightRef.current = false;
    }
  };

  agentSimExportRef.current = {
    pushSimVariable: handlePushSimVariable,
    resetAllSimVariables: handleResetAllSimVariables,
    interactWithCanvas: handleAgentInteract,
  };

  const handleExportToLocalDirectory = async (layout: ArchiveExportLayout) => {
    if (layout === 'runtime-only') {
      // Browser directory handles cannot establish whether a folder is inside a Full Studio runtime tree.
      handleExportZip(layout);
      return;
    }
    const exportGen = ++workspaceGenRef.current;
    const runtimeSource = importedRuntimeSourceDirRef.current;
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: {
          mode?: 'read' | 'readwrite';
        }) => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (!picker) {
      setExportNotice({
        kind: 'info',
        message: tr(
          '当前浏览器不支持直接写入本地目录，请使用上方的标准 ZIP 导出。',
          'This browser does not support writing local directories directly; please use the ZIP export above.',
        ),
      });
      return;
    }
    try {
      const rootHandle = await picker({ mode: 'readwrite' });
      const directory = rootHandle as FileSystemDirectoryHandle & {
        keys(): AsyncIterableIterator<string>;
      };
      if (!(await directory.keys().next()).done) {
        throw new Error(
          tr(
            '请选择空目录来保存完整工程。',
            'Please choose an empty directory to save the full project.',
          ),
        );
      }
      if (exportGen !== workspaceGenRef.current) return;
      const metaForExport: StudioSidecarMeta = { ...sidecarMeta, projectName };
      const entries = bundleToArchiveEntries(bundle, metaForExport, layout);
      for (const entry of entries) {
        const parts = entry.path.split('/').filter(Boolean);
        let dir = rootHandle;
        for (let i = 0; i < parts.length - 1; i++) {
          dir = await dir.getDirectoryHandle(parts[i], { create: true });
        }
        const fileHandle = await dir.getFileHandle(parts[parts.length - 1], { create: true });
        const writable = await fileHandle.createWritable();
        const writeBytes = new Uint8Array(entry.data.byteLength);
        writeBytes.set(entry.data);
        await writable.write(writeBytes);
        await writable.close();
      }
      if (runtimeSource && exportGen === workspaceGenRef.current) commitDetachedWorkspace(null);
      setExportNotice({
        kind: 'success',
        message: tr(
          `已成功写入本地文件夹 "${rootHandle.name}"（共 ${entries.length} 个文件）。`,
          `Successfully wrote to local folder "${rootHandle.name}" (${entries.length} file(s)).`,
        ),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setExportNotice({
        kind: 'error',
        message: tr(
          `目录写入失败：${err instanceof Error ? err.message : String(err)}`,
          `Failed to write directory: ${err instanceof Error ? err.message : String(err)}`,
        ),
      });
    }
  };

  const handleExportBundleJson = () => {
    const metaForExport: StudioSidecarMeta = { ...sidecarMeta, projectName };
    const payload = serializeBundleForExport(bundle, metaForExport);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `brookesia-ui-studio-${activeScreenId}.bundle.json`;
    a.click();
    URL.revokeObjectURL(url);
    setExportNotice({
      kind: 'success',
      message: tr('已下载单文件 .bundle.json。', 'Downloaded single-file .bundle.json.'),
    });
  };

  const handleConfirmImport = async () => {
    const reqSeq = ++switchRequestSeq.current;
    try {
      const imported = importJsonUiPayload(importText);
      const parsed: { studioMeta?: unknown } = JSON.parse(importText);
      const importedMeta =
        parsed.studioMeta === undefined ? undefined : decodeStudioSidecar(parsed.studioMeta);
      const prevLinked = linkedLocalDir;
      if (
        !(await applyImportedBundle(imported, importedMeta, {
          requestSeq: reqSeq,
          onCommit: () => {
            workspaceGenRef.current += 1;
            commitDetachedWorkspace(importedMeta ? null : 'JSON');
          },
        }))
      )
        return;
      if (reqSeq !== switchRequestSeq.current) return;
      if (prevLinked) {
        showUndoFeedback(
          tr(
            `已载入导入文本；为保护原目录「${prevLinked.dirName}」不被覆盖，已自动解绑本地目录`,
            `Loaded imported JSON; unbound "${prevLinked.dirName}" to protect the original directory`,
          ),
        );
      }
    } catch (err) {
      if (reqSeq === switchRequestSeq.current)
        setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportZipFile = async (file: File) => {
    const reqSeq = ++switchRequestSeq.current;
    try {
      if (file.size > MAX_ARCHIVE_INPUT_BYTES) {
        throw new Error(
          tr(
            `ZIP 文件体积 (${file.size} 字节) 超过上限 (${MAX_ARCHIVE_INPUT_BYTES} 字节)`,
            `ZIP file size (${file.size} bytes) exceeds limit (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
          ),
        );
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      const entries = await parseZipArchive(buf);
      const { bundle: imported, studioMeta: importedMeta } = archiveEntriesToBundle(entries);
      if (reqSeq !== switchRequestSeq.current) return;
      const prevLinked = linkedLocalDir;
      if (
        !(await applyImportedBundle(imported, importedMeta, {
          requestSeq: reqSeq,
          onCommit: () => {
            workspaceGenRef.current += 1;
            commitDetachedWorkspace(importedMeta ? null : file.name);
          },
        }))
      )
        return;
      if (reqSeq !== switchRequestSeq.current) return;
      if (prevLinked) {
        showUndoFeedback(
          tr(
            `已导入 ZIP；为保护原目录「${prevLinked.dirName}」不被覆盖，已自动解绑本地目录`,
            `Imported ZIP; unbound "${prevLinked.dirName}" to protect the original directory`,
          ),
        );
      }
    } catch (err) {
      if (reqSeq === switchRequestSeq.current)
        setImportError(
          tr(
            `ZIP 导入失败：${err instanceof Error ? err.message : String(err)}`,
            `ZIP import failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
    }
  };

  const handleImportDirectoryFiles = async (fileList: FileList) => {
    const reqSeq = ++switchRequestSeq.current;
    try {
      const files = Array.from(fileList);
      if (files.length > MAX_ZIP_ENTRY_COUNT) {
        throw new Error(
          tr(
            `目录文件数量 (${files.length}) 超过上限 (${MAX_ZIP_ENTRY_COUNT})`,
            `Directory file count (${files.length}) exceeds limit (${MAX_ZIP_ENTRY_COUNT}).`,
          ),
        );
      }
      let totalSize = 0;
      for (const file of files) {
        if (file.size > MAX_ZIP_SINGLE_ENTRY_BYTES) {
          throw new Error(
            tr(
              `单文件体积超过上限 (${MAX_ZIP_SINGLE_ENTRY_BYTES} 字节): ${file.name}`,
              `Single file exceeds size limit (${MAX_ZIP_SINGLE_ENTRY_BYTES} bytes): ${file.name}`,
            ),
          );
        }
        totalSize += file.size;
        if (totalSize > MAX_ZIP_TOTAL_BYTES) {
          throw new Error(
            tr(
              `目录总大小超过上限 (${MAX_ZIP_TOTAL_BYTES} 字节)`,
              `Directory total size exceeds limit (${MAX_ZIP_TOTAL_BYTES} bytes).`,
            ),
          );
        }
      }
      const entries: ArchiveEntry[] = [];
      for (const file of files) {
        const rel =
          (file as unknown as { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const data = new Uint8Array(await file.arrayBuffer());
        entries.push({ path: rel, data });
      }
      const { bundle: imported, studioMeta: importedMeta } = archiveEntriesToBundle(entries);
      if (reqSeq !== switchRequestSeq.current) return;
      const prevLinked = linkedLocalDir;
      if (
        !(await applyImportedBundle(imported, importedMeta, {
          requestSeq: reqSeq,
          onCommit: () => {
            workspaceGenRef.current += 1;
            commitDetachedWorkspace(importedMeta ? null : 'Runtime directory');
          },
        }))
      )
        return;
      if (reqSeq !== switchRequestSeq.current) return;
      if (prevLinked) {
        showUndoFeedback(
          tr(
            `已导入本地目录副本；为保护原目录「${prevLinked.dirName}」不被覆盖，已自动解绑本地目录`,
            `Imported local directory copy; unbound "${prevLinked.dirName}" to protect the original directory`,
          ),
        );
      }
    } catch (err) {
      if (reqSeq === switchRequestSeq.current)
        setImportError(
          tr(
            `目录导入失败：${err instanceof Error ? err.message : String(err)}`,
            `Directory import failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
    }
  };

  const isRootScreenSelected = primarySelectedPath === screenRootPath;
  const isSelectedTemplateRef = selectedTreeItem?.type === 'templateRef';
  const selectionStroke = isSelectedTemplateRef ? '#a855f7' : '#38bdf8';
  const selectionHandleStroke = isSelectedTemplateRef ? '#7e22ce' : '#0284c7';

  const currentPresetValue = (() => {
    const w = sidecarMeta.canvasResolution.width;
    const h = sidecarMeta.canvasResolution.height;
    const sh = sidecarMeta.screenShape ?? 'rect';
    const match = DEVICE_PRESETS.find((p) => p.width === w && p.height === h && p.shape === sh);
    return match ? match.id : 'custom';
  })();

  const ctxTargetPath = contextMenu?.targetPath ?? primarySelectedPath;
  const ctxIsRoot = !ctxTargetPath || ctxTargetPath === screenRootPath;
  const ctxNode = ctxTargetPath ? (layerMap.get(ctxTargetPath)?.node ?? null) : null;
  const ctxCanUngroup =
    !ctxIsRoot &&
    ctxNode?.type === 'container' &&
    Array.isArray(ctxNode.children) &&
    ctxNode.children.length > 0;
  const ctxCanExtractTemplate =
    !ctxIsRoot && ctxNode !== null && ctxNode.type !== 'templateRef' && ctxNode.type !== 'slot';
  const ctxIsLocked = Boolean(ctxTargetPath && sidecarMeta.nodes[ctxTargetPath]?.locked);
  const ctxIsHidden = Boolean(ctxNode?.commonProps?.hidden);

  const activeScreenChildrenCount = (activeScreen?.node?.children ?? activeScreen?.children ?? [])
    .length;

  const interactiveHintIds = useMemo(() => {
    if (!activeScreen) return [];
    const found: string[] = [];
    const walk = (node: JsonUiNode) => {
      if (
        (Array.isArray(node.events) && node.events.length > 0) ||
        node.type === 'button' ||
        node.type === 'switch' ||
        node.type === 'slider' ||
        node.type === 'arc'
      ) {
        if (node.id) found.push(node.id);
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) walk(ch);
      }
    };
    const rootKids = activeScreen.node?.children ?? activeScreen.children ?? [];
    for (const ch of rootKids) walk(ch);
    return found.slice(0, 3);
  }, [activeScreen]);

  const dismissQuickstart = () => {
    setShowQuickstart(false);
    try {
      window.localStorage.setItem('brookesia_ui_studio_quickstart_dismissed', '1');
    } catch {
      // Ignore storage failures in restricted contexts
    }
  };

  const renderedWorkspaceGeneration = workspaceGenRef.current;
  const renderedWorkspaceRequest = switchRequestSeq.current;
  return (
    <div className='studio-shell' data-studio-theme={studioAppearance}>
      {/* Top Toolbar: Symmetrical 3-Zone Studio Chrome (Project / Mode / History & Delivery) */}
      <header className='studio-topbar'>
        <div className='brand-group'>
          <span className='brand-mark' title='Brookesia UI Studio'>
            <Layers size={13} color='#38bdf8' />
          </span>
          <input
            data-testid='project-name-input'
            className='project-name-input'
            aria-label={tr('工程名称', 'Project name')}
            readOnly={Boolean(importedRuntimeSourceDir || crashRecoveryBackup)}
            title={
              crashRecoveryBackup
                ? getRecoveryEditBlock()
                : importedRuntimeSourceDir
                  ? tr(
                      '当前为只读 Runtime 源目录模式，请先另存为本地完整工程后再编辑',
                      'Opened as a read-only Runtime source directory. Save as a full local project before editing.',
                    )
                  : tr(
                      '点击修改当前工程名称（完整工程自动落盘，浏览器缓存仅作意外备份）',
                      'Click to rename this project (full projects auto-save to disk; browser storage is kept as crash backup)',
                    )
            }
            value={projectName}
            onChange={(e) => {
              if (workspaceEditsBlocked()) return;
              const nextName = e.target.value;
              manualProjectNameRef.current = nextName;
              projectNameRef.current = nextName;
              setProjectName(nextName);
              setSidecarMeta((prev) => ({ ...prev, projectName: nextName }));
            }}
          />
          <button
            type='button'
            data-testid='project-save-status'
            className={`save-status-pill ${saveState.status === 'saving' ? 'saving' : saveState.status === 'error' ? 'error' : !linkedLocalDir ? 'temporary' : ''}`}
            style={{ cursor: 'pointer', border: 'none' }}
            onClick={() => {
              setExportNotice(null);
              setProjectLocationOpen(true);
            }}
            title={
              linkedLocalDir
                ? tr(
                    `工程已绑定本地目录：${linkedLocalDir.dirPath}（最后保存：${formatWorkspaceSavedAt(saveState.savedAt)}）；点击查看保存位置和工程文件`,
                    `Bound to local directory: ${linkedLocalDir.dirPath} (last saved: ${formatWorkspaceSavedAt(saveState.savedAt)}); click to inspect save location and files`,
                  )
                : saveState.status === 'error'
                  ? tr(
                      '保存异常，请点击绑定本地工程目录或导出完整工程 ZIP',
                      'Save error; click to bind a local project directory or export a Full Project ZIP',
                    )
                  : tr(
                      `当前仅存浏览器临时备份 (${formatWorkspaceSavedAt(saveState.savedAt)})，点此选择本地保存位置`,
                      `Stored only in browser temporary backup (${formatWorkspaceSavedAt(saveState.savedAt)}); click to choose a local save location`,
                    )
            }
          >
            {saveState.status === 'saving'
              ? tr('保存中…', 'Saving…')
              : saveState.status === 'error'
                ? tr('需保存备份', 'Backup Needed')
                : linkedLocalDir
                  ? tr(`● 目录: ${linkedLocalDir.dirName}`, `● Folder: ${linkedLocalDir.dirName}`)
                  : tr('● 临时备份', '● Temp Backup')}
          </button>

          <div className='toolbar-divider' />

          <button
            type='button'
            data-testid='btn-open-starter-templates'
            className='studio-btn ghost'
            onClick={() => setStarterModalOpen(true)}
            title={tr(
              '切换内置行业模板或新建空白画布',
              'Switch starter templates or create a blank canvas',
            )}
          >
            <Sparkles size={12} color='#a855f7' /> {tr('模板', 'Templates')}
          </button>
          <button
            ref={themeBtnRef}
            type='button'
            data-testid='btn-toggle-theme-bar'
            className={`studio-btn ghost ${showThemeBar ? 'active' : ''}`}
            onClick={() => {
              if (!showThemeBar && themeBtnRef.current) {
                const rect = themeBtnRef.current.getBoundingClientRect();
                setThemePopoverPos({
                  top: Math.round(rect.bottom + 8),
                  left: Math.max(8, Math.min(window.innerWidth - 432, Math.round(rect.left))),
                });
              }
              setShowThemeBar((v) => !v);
            }}
            title={tr(
              '按需切换语义主题，应用前可对比覆盖范围',
              'Switch semantic themes with a before/after preview',
            )}
          >
            <Palette size={12} color='#38bdf8' /> {tr('主题', 'Theme')}
          </button>
          <button
            type='button'
            data-testid='btn-toggle-overview'
            className={`studio-btn ghost ${viewMode === 'overview' ? 'active' : ''}`}
            onClick={() => {
              if (viewMode === 'editor') {
                setViewMode('overview');
                void captureAllScreenThumbnails();
              } else {
                setViewMode('editor');
              }
            }}
            title={tr(
              '并排查看所有页面的缩略图与视觉一致性',
              'Inspect thumbnails of all screens side by side',
            )}
          >
            <LayoutGrid size={12} /> {tr('总览', 'Overview')}
          </button>
          <button
            type='button'
            data-testid='btn-toggle-quickstart'
            className={`studio-btn ghost ${showQuickstart ? 'active' : ''}`}
            onClick={() => setShowQuickstart((v) => !v)}
            title={tr('显示/收起新手快速上手向导', 'Show/hide quickstart guide')}
          >
            <Compass size={12} /> {tr('向导', 'Guide')}
          </button>
        </div>

        {/* Center Zone: Hardware Resolution + Design/Live-Play Segmented Switch */}
        <div className='topbar-center-group'>
          <select
            data-testid='device-resolution-select'
            aria-label={tr('屏幕分辨率与形状', 'Screen resolution and shape')}
            title={tr(
              '全工程所有页面共用此设备分辨率；切换后固定宽高的控件不会自动缩放',
              'All screens in this project share this device resolution; fixed-size widgets do not auto-scale',
            )}
            className='resolution-select'
            value={currentPresetValue}
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'custom') {
                setCustomWidthDraft(String(sidecarMeta.canvasResolution.width));
                setCustomHeightDraft(String(sidecarMeta.canvasResolution.height));
                setShowCustomResolutionModal(true);
                return;
              }
              const preset = DEVICE_PRESETS.find((p) => p.id === val);
              if (preset) {
                void handleChangeResolution(preset.width, preset.height, preset.shape);
              }
            }}
          >
            {DEVICE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
            <option value='custom'>
              {tr('自定义', 'Custom')} ({sidecarMeta.canvasResolution.width}×
              {sidecarMeta.canvasResolution.height})...
            </option>
          </select>

          <div className='segmented-pill-track topbar-mode-switch'>
            <button
              type='button'
              data-testid='btn-mode-design'
              className={`segmented-pill-item ${mode === 'design' ? 'active' : ''}`}
              onClick={() => setMode('design')}
              title={tr('设计态：编辑控件布局与样式', 'Design mode: edit widget layout and styles')}
            >
              <Eye size={12} /> {tr('设计', 'Design')}
            </button>
            <button
              type='button'
              data-testid='btn-mode-interactive'
              className={`segmented-pill-item ${mode === 'interactive' ? 'active is-play' : ''}`}
              disabled={mode === 'design' && Boolean(agentBridge.agentBusyLabel)}
              onClick={() => {
                setActiveDrawPreset(null);
                setTestedInteractive(true);
                setRightTab('design');
                setMode('interactive');
              }}
              title={tr(
                '交互实测：真实点击控件并测试页面跳转',
                'Live Play: click widgets and test screen transitions live',
              )}
            >
              <Play size={12} /> {tr('实测', 'Live Play')}
            </button>
          </div>
        </div>

        {/* Right Zone: Agent Bridge, History, Edit Actions, Zoom Capsule & Export */}
        <div className='toolbar-actions'>
          <button
            ref={agentBtnRef}
            type='button'
            data-testid='btn-agent-popover'
            className={`studio-btn ghost ${showAgentPopover ? 'active' : ''}`}
            onClick={() => {
              if (!showAgentPopover && agentBtnRef.current) {
                const rect = agentBtnRef.current.getBoundingClientRect();
                setAgentPopoverPos({
                  top: Math.round(rect.bottom + 8),
                  left: Math.max(
                    8,
                    Math.min(window.innerWidth - 432, Math.round(rect.right - 220)),
                  ),
                });
              }
              setShowAgentPopover((v) => !v);
            }}
            title={
              agentBridge.agentBusyLabel
                ? tr(
                    `Agent 正在执行：${agentBridge.agentBusyLabel}`,
                    `Agent running: ${agentBridge.agentBusyLabel}`,
                  )
                : agentBridge.connectionStatus === 'ready'
                  ? tr(
                      'Agent 实时桥已连接（点击查看共享焦点、AI 记录与 MCP 配置）',
                      'Agent live bridge connected (click to view shared focus, activity log & MCP config)',
                    )
                  : tr('查看 Agent 实时协作 (MCP) 配置', 'View Agent live collaboration (MCP) config')
            }
          >
            <Bot
              size={13}
              color={
                agentBridge.agentBusyLabel
                  ? '#38bdf8'
                  : agentBridge.connectionStatus === 'ready'
                    ? '#34d399'
                    : '#94a3b8'
              }
            />
            <span>{agentBridge.agentBusyLabel ? tr('AI 编辑中…', 'AI Editing…') : 'Agent'}</span>
            {agentBridge.connectionStatus === 'ready' && !agentBridge.agentBusyLabel && (
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#34d399',
                  display: 'inline-block',
                }}
              />
            )}
          </button>

          <div className='toolbar-divider' />

          <button
            type='button'
            data-testid='btn-undo'
            className='studio-btn ghost icon-only'
            disabled={historyIndex <= 0}
            onClick={handleUndo}
            title={
              historyIndex > 0
                ? tr(
                    `撤销：${pick(history[historyIndex].label)} (Ctrl+Z)`,
                    `Undo: ${pick(history[historyIndex].label)} (Ctrl+Z)`,
                  )
                : tr('暂无可撤销操作 (Ctrl+Z)', 'Nothing to undo (Ctrl+Z)')
            }
          >
            <Undo2 size={13} />
          </button>
          <button
            type='button'
            data-testid='btn-redo'
            className='studio-btn ghost icon-only'
            disabled={historyIndex >= history.length - 1}
            onClick={handleRedo}
            title={
              historyIndex < history.length - 1
                ? tr(
                    `重做：${pick(history[historyIndex + 1].label)} (Ctrl+Y)`,
                    `Redo: ${pick(history[historyIndex + 1].label)} (Ctrl+Y)`,
                  )
                : tr('暂无可重做操作 (Ctrl+Y)', 'Nothing to redo (Ctrl+Y)')
            }
          >
            <Redo2 size={13} />
          </button>
          <button
            ref={historyBtnRef}
            type='button'
            data-testid='btn-history-popover'
            className={`studio-btn ghost ${showHistoryPopover ? 'active' : ''}`}
            onClick={() => {
              if (!showHistoryPopover && historyBtnRef.current) {
                const rect = historyBtnRef.current.getBoundingClientRect();
                setHistoryPopoverPos({
                  top: Math.round(rect.bottom + 8),
                  left: Math.max(8, Math.min(window.innerWidth - 310, Math.round(rect.left - 120))),
                });
              }
              setShowHistoryPopover((v) => !v);
            }}
            title={
              historyIndex > 0
                ? tr(
                    `最近操作：${pick(history[historyIndex].label)}（点击查看历史列表）`,
                    `Latest action: ${pick(history[historyIndex].label)} (click to view history)`,
                  )
                : tr('查看操作历史列表', 'View edit history')
            }
          >
            <History size={12} />
            <span className='tabular-num' style={{ fontSize: 10.5 }}>
              {historyIndex}/{history.length - 1}
            </span>
          </button>

          <div className='toolbar-divider' />

          <button
            type='button'
            className='studio-btn ghost icon-only'
            disabled={isRootScreenSelected || !selectedTreeItem}
            onClick={handleDuplicateSelected}
            title={tr('复制节点 (Ctrl+D)', 'Duplicate node (Ctrl+D)')}
          >
            <Copy size={13} />
          </button>
          <button
            type='button'
            className='studio-btn ghost icon-only'
            disabled={isRootScreenSelected || !selectedTreeItem}
            onClick={handleDeleteSelected}
            title={tr('删除节点 (Delete)', 'Delete node (Delete)')}
          >
            <Trash2 size={13} />
          </button>

          <div className='toolbar-divider' />

          <div className='zoom-capsule'>
            <button
              type='button'
              className='studio-btn ghost icon-only'
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.max(0.25, Number((v.zoom - 0.25).toFixed(2))),
                }))
              }
              title={tr('缩小画布', 'Zoom out')}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type='button'
              className='studio-btn ghost tabular-num'
              style={{ minWidth: 40, justifyContent: 'center', padding: '0 4px' }}
              onClick={() => setViewport({ panX: 0, panY: 0, zoom: 1 })}
              title={tr('点击复位视图为 100% (Ctrl+0)', 'Click to reset zoom to 100% (Ctrl+0)')}
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type='button'
              className='studio-btn ghost icon-only'
              onClick={() =>
                setViewport((v) => ({
                  ...v,
                  zoom: Math.min(4, Number((v.zoom + 0.25).toFixed(2))),
                }))
              }
              title={tr('放大画布', 'Zoom in')}
            >
              <ZoomIn size={12} />
            </button>
            <button
              type='button'
              data-testid='btn-zoom-fit'
              className='studio-btn ghost icon-only'
              onClick={handleFitCanvasToViewport}
              title={tr('自动缩放画布以铺满中央编辑区', 'Fit canvas to viewport')}
            >
              <Maximize2 size={12} />
            </button>
          </div>

          <div className='toolbar-divider' />

          <button
            type='button'
            data-testid='btn-studio-locale'
            className='studio-btn ghost'
            style={{ padding: '0 7px', fontSize: 11, fontWeight: 600 }}
            onClick={toggleLocale}
            title={tr('Switch interface language to English', '将界面语言切换为简体中文')}
            aria-label={tr('切换界面语言', 'Switch interface language')}
          >
            <Globe size={12} /> {locale === 'zh-CN' ? 'EN' : '中文'}
          </button>

          <button
            type='button'
            data-testid='btn-studio-appearance'
            className='studio-btn ghost icon-only'
            onClick={() => setStudioAppearance((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={
              studioAppearance === 'dark'
                ? tr(
                    '切换工作室外观为浅色（不影响设备工程配色）',
                    'Switch Studio UI to Light Mode (does not affect device theme)',
                  )
                : tr(
                    '切换工作室外观为深色（不影响设备工程配色）',
                    'Switch Studio UI to Dark Mode (does not affect device theme)',
                  )
            }
            aria-label={tr('切换工作室深浅色外观', 'Toggle Studio light/dark appearance')}
          >
            {studioAppearance === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          <button
            type='button'
            data-testid='btn-open-import'
            className='studio-btn ghost'
            onClick={() => {
              setImportText('');
              setImportMode(localFsStatus.available ? 'directory' : 'zip');
              setImportError('');
              setImportModalOpen(true);
            }}
            title={tr(
              '导入工程 ZIP / 目录 / JSON，或备份完整工程',
              'Import project ZIP / directory / JSON, or back up current project',
            )}
          >
            <Upload size={13} /> {tr('导入', 'Import')}
          </button>
          <button
            type='button'
            data-testid='btn-open-export'
            className='studio-btn primary-cta'
            onClick={() => {
              setExportNotice(null);
              setOpenedExport(true);
              setExportModalOpen(true);
            }}
            title={tr(
              '导出完整工程 ZIP 或设备代码生成器所需的 Runtime 包',
              'Export Full Project ZIP or Runtime package for firmware / codegen',
            )}
          >
            <Download size={13} /> {tr('导出', 'Export')}
          </button>
        </div>
      </header>

      {localFsStatus.available &&
        diskHydratedRef.current &&
        !linkedLocalDir &&
        !importedRuntimeSourceDir &&
        !crashRecoveryBackup &&
        !showStartChooser && (
          <div
            className='workspace-unlinked-notice'
            data-testid='workspace-unlinked-notice'
            role={saveState.status === 'error' ? 'alert' : 'status'}
          >
            <span>
              {saveState.status === 'error'
                ? tr(
                    '当前工程未关联本地目录，浏览器备份保存失败。请立即保存到本地或导出备份。',
                    'This project is not linked to a local folder and browser backup failed. Save locally or export a backup now.',
                  )
                : tr(
                    '当前工程未关联本地目录，后续修改仅保存在浏览器中。',
                    'This project is not linked to a local folder; edits are saved only in browser storage.',
                  )}
            </span>
            <button
              type='button'
              className='mini-pill-btn active'
              onClick={() => {
                setExportNotice(null);
                setProjectLocationOpen(true);
              }}
            >
              {tr('选择保存位置', 'Choose Save Location')}
            </button>
          </div>
        )}

      {(diskConflictNotice || crashRecoveryBackup || importedRuntimeSourceDir) && (
        <div
          data-testid='workspace-disk-notice-bar'
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '6px 14px',
            background: diskConflictNotice
              ? 'rgba(239, 68, 68, 0.16)'
              : crashRecoveryBackup
                ? 'rgba(245, 158, 11, 0.14)'
                : 'rgba(56, 189, 248, 0.12)',
            borderBottom: diskConflictNotice
              ? '1px solid rgba(239, 68, 68, 0.45)'
              : crashRecoveryBackup
                ? '1px solid rgba(245, 158, 11, 0.35)'
                : '1px solid rgba(56, 189, 248, 0.3)',
            fontSize: 12,
            color: 'var(--text-primary)',
          }}
        >
          {crashRecoveryBackup || (diskConflictNotice && linkedLocalDir) ? (
            <>
              <span>
                {diskConflictNotice ??
                  tr('检测到可恢复的浏览器备份。', 'Recoverable browser backup detected.')}
                {crashRecoveryBackup &&
                  ' ' +
                    getRecoveryEditBlock() +
                    tr(' 备份时间 ', ' Saved at ') +
                    new Date(crashRecoveryBackup.savedAt).toLocaleTimeString() +
                    tr('。', '.')}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type='button'
                  className='mini-pill-btn active'
                  onClick={() => {
                    const backup =
                      crashRecoveryBackup ??
                      (linkedLocalDir && currentDirectoryBackup(linkedLocalDir.dirPath));
                    if (backup) void restoreDirectoryBackup(backup);
                  }}
                >
                  {tr('恢复到独立工作区', 'Restore to Standalone Workspace')}
                </button>
                <button
                  type='button'
                  className='mini-pill-btn'
                  onClick={() => {
                    const backup =
                      crashRecoveryBackup ??
                      (linkedLocalDir && currentDirectoryBackup(linkedLocalDir.dirPath));
                    if (backup) void restoreDirectoryBackup(backup, true);
                  }}
                >
                  {tr('将备份另存为新目录', 'Save Backup to New Folder')}
                </button>
                <button
                  type='button'
                  className='mini-pill-btn'
                  onClick={() => {
                    if (
                      !window.confirm(
                        tr('确认丢弃这份浏览器备份吗？', 'Discard this browser backup?'),
                      )
                    )
                      return;
                    const backup =
                      crashRecoveryBackup ??
                      (linkedLocalDir && currentDirectoryBackup(linkedLocalDir.dirPath));
                    if (backup) discardDirectoryBackup(backup, !crashRecoveryBackup);
                  }}
                >
                  {crashRecoveryBackup
                    ? tr('忽略并丢弃备份', 'Ignore & Discard Backup')
                    : tr('丢弃备份并从磁盘重新加载', 'Discard Backup & Reload from Disk')}
                </button>
              </div>
            </>
          ) : diskConflictNotice ? (
            <span>{diskConflictNotice}</span>
          ) : (
            <>
              <span>
                {tr(
                  '当前内容来自只读 Runtime / Figma JSON 目录（',
                  'Opened from read-only Runtime / Figma JSON directory (',
                )}
                <code>{importedRuntimeSourceDir}</code>
                {tr(
                  '），已锁定写保护（不会自动回写覆盖源目录）。',
                  '); write-protected so the source directory is never overwritten.',
                )}
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type='button'
                  className='mini-pill-btn active'
                  onClick={() => {
                    setExportNotice(null);
                    setExportModalOpen(true);
                  }}
                >
                  {tr(
                    '另存为本地完整工程目录（解锁编辑）',
                    'Save As Full Local Project Directory (Unlock Editing)',
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {showThemeBar && (
        <div
          ref={themePopoverRef}
          className='theme-popover-card'
          style={{ top: themePopoverPos.top, left: themePopoverPos.left }}
          data-testid='semantic-theme-bar'
          role='dialog'
          aria-label={tr('语义主题对比与应用', 'Semantic theme diff and apply')}
        >
          <div className='theme-popover-head'>
            <span>{tr('语义主题 · 应用前对比', 'Semantic Theme · Pre-Apply Diff')}</span>
            <button
              type='button'
              className='layer-icon-btn'
              onClick={() => setShowThemeBar(false)}
              title={tr('关闭', 'Close')}
            >
              ×
            </button>
          </div>

          <div className='theme-chip-grid'>
            {SEMANTIC_THEME_PRESETS.map((preset) => {
              const isSelected = preset.id === selectedThemePreset.id;
              return (
                <button
                  key={preset.id}
                  type='button'
                  data-testid={`theme-preset-${preset.id}`}
                  className={`theme-chip-btn ${isSelected ? 'active' : ''}`}
                  onClick={() => setThemeCandidateId(preset.id)}
                >
                  <span className='theme-swatch-pair'>
                    <span style={{ background: preset.colors.bgCanvas }} />
                    <span style={{ background: preset.colors.surfaceCard }} />
                    <span style={{ background: preset.colors.accentCyan }} />
                  </span>
                  <span>{preset.name}</span>
                </button>
              );
            })}
          </div>

          <div className='theme-diff-box' data-testid='theme-diff-preview'>
            <div className='theme-rule-banner'>
              {tr('规则：将更新所有主题引用色（', 'Rule: updates all theme token colors (')}
              <code>{'${constant.colors.*}'}</code>
              {tr(
                '）与默认模板色，保留您手动设置的固定色值。',
                ') and default template colors while preserving manual fixed colors.',
              )}
            </div>
            <div className='theme-diff-section'>
              <div className='theme-diff-title'>
                {tr(
                  `① 将更新主题引用色（constants/default.json · ${activeThemeImpact.followingRefCount} 处引用${activeThemeImpact.migratedStarterColorCount > 0 ? ` + ${activeThemeImpact.migratedStarterColorCount} 处默认底色` : ''}）`,
                  `① Theme token colors to update (constants/default.json · ${activeThemeImpact.followingRefCount} ref(s)${activeThemeImpact.migratedStarterColorCount > 0 ? ` + ${activeThemeImpact.migratedStarterColorCount} default surface(s)` : ''})`,
                )}
              </div>
              <div className='theme-token-diff-grid'>
                {activeThemeImpact.tokenDiffs.slice(0, 6).map((td) => (
                  <div key={td.key} className='theme-token-diff-item'>
                    <span style={{ color: '#94a3b8' }}>{td.label}</span>
                    <span className='theme-before-after'>
                      <span
                        className='theme-dot'
                        style={{ background: td.before ?? 'transparent' }}
                        title={td.before ?? tr('未定义', 'Undefined')}
                      />
                      <span style={{ color: '#64748b' }}>→</span>
                      <span
                        className='theme-dot'
                        style={{ background: td.after }}
                        title={td.after}
                      />
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className='theme-diff-section'>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div className='theme-diff-title'>
                  {tr(
                    `② 保留手动色值与自定义样式（共 ${activeThemeImpact.preservedCustomColors.length} 处例外）`,
                    `② Preserved manual colors & custom styles (${activeThemeImpact.preservedCustomColors.length} exception(s))`,
                  )}
                </div>
                {activeThemeImpact.preservedCustomColors.length > 0 && (
                  <button
                    type='button'
                    data-testid='btn-toggle-preserved-details'
                    className='mini-pill-btn'
                    onClick={() => setShowPreservedColorsDetail((v) => !v)}
                  >
                    {showPreservedColorsDetail
                      ? tr('收起例外', 'Hide Exceptions')
                      : tr('查看例外控件', 'View Exceptions')}
                  </button>
                )}
              </div>
              {activeThemeImpact.preservedCustomColors.length > 0 ? (
                <>
                  <div className='theme-preserved-list'>
                    {activeThemeImpact.preservedCustomColors.slice(0, 6).map((pc, i) => (
                      <span
                        key={`${pc.location}-${pc.prop}-${i}`}
                        className='theme-preserved-chip'
                        title={`${pc.location} (${pc.prop})`}
                      >
                        {pc.color.startsWith('#') && (
                          <span className='theme-dot' style={{ background: pc.color }} />
                        )}
                        <span>{pc.color}</span>
                      </span>
                    ))}
                    {activeThemeImpact.preservedCustomColors.length > 6 && (
                      <span style={{ fontSize: 10, color: '#94a3b8' }}>
                        {tr(
                          `+${activeThemeImpact.preservedCustomColors.length - 6} 处`,
                          `+${activeThemeImpact.preservedCustomColors.length - 6} more`,
                        )}
                      </span>
                    )}
                  </div>
                  {showPreservedColorsDetail && (
                    <div
                      className='theme-preserved-detail-list'
                      data-testid='theme-preserved-details'
                    >
                      {activeThemeImpact.preservedCustomColors.map((pc, i) => {
                        const screenId = pc.location.startsWith('/')
                          ? pc.location.slice(1).split('/')[0]
                          : null;
                        return (
                          <div
                            key={`detail-${pc.location}-${pc.prop}-${i}`}
                            className='theme-preserved-detail-row'
                          >
                            {pc.color.startsWith('#') && (
                              <span className='theme-dot' style={{ background: pc.color }} />
                            )}
                            <span
                              style={{
                                flex: 1,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={`${pc.location} · ${pc.prop}`}
                            >
                              {pc.location} <span style={{ color: '#64748b' }}>({pc.prop})</span>
                            </span>
                            <code style={{ color: 'var(--text-primary)' }}>{pc.color}</code>
                            {screenId && (
                              <button
                                type='button'
                                className='mini-pill-btn'
                                onClick={() => {
                                  setShowThemeBar(false);
                                  if (screenId !== activeScreenId) {
                                    void handleSwitchScreen(screenId).then(() =>
                                      setSelectedPaths([pc.location]),
                                    );
                                  } else {
                                    setSelectedPaths([pc.location]);
                                  }
                                }}
                              >
                                {tr('定位', 'Locate')}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div style={{ fontSize: 10.5, color: '#64748b' }}>
                  {tr(
                    '当前工程未检测到额外手写固定色值，全部配色将跟随所选主题更新。',
                    'No manual fixed colors detected; all colors will follow the selected theme.',
                  )}
                </div>
              )}
            </div>
          </div>

          <div className='theme-popover-foot'>
            <button type='button' className='mini-pill-btn' onClick={() => setShowThemeBar(false)}>
              {tr('取消', 'Cancel')}
            </button>
            <button
              type='button'
              data-testid='btn-apply-theme-confirm'
              className='mini-pill-btn active'
              onClick={() => handleApplySemanticTheme(selectedThemePreset)}
            >
              {tr(
                `确认应用「${selectedThemePreset.name}」（可撤销）`,
                `Apply "${selectedThemePreset.name}" (Undoable)`,
              )}
            </button>
          </div>
        </div>
      )}

      <QuickstartBanner
        visible={showQuickstart}
        progress={{
          placedWidget: stepPlacedWidget,
          placedWidgetReason: stepPlacedReason,
          styledOrTextEdited: stepEditedContent,
          styledOrTextEditedReason: stepEditedReason,
          wiredInteraction: stepWiredInteraction,
          wiredInteractionReason: stepWiredReason,
          testedAndExported: (testedInteractive && liveEvents.length > 0) || openedExport,
          testedAndExportedReason: openedExport
            ? tr('已检查导出', 'Checked export')
            : testedInteractive && liveEvents.length > 0
              ? tr('已实测交互', 'Tested live')
              : '',
        }}
        onDismiss={dismissQuickstart}
        onOpenTemplates={() => setStarterModalOpen(true)}
        onOpenWidgets={() => setLeftTab('widgets')}
        onOpenInteractionTab={() => setRightTab('interaction')}
        onEnterInteractive={() => {
          if (modeRef.current === 'design' && agentBridge.agentBusyLabel) return;
          setActiveDrawPreset(null);
          setTestedInteractive(true);
          setViewMode('editor');
          setRightTab('design');
          setMode('interactive');
        }}
        onOpenExport={() => {
          setExportNotice(null);
          setOpenedExport(true);
          setExportModalOpen(true);
        }}
      />

      {viewMode === 'overview' && (
        <ScreenOverviewGrid
          screens={screens}
          flows={screenFlows}
          activeScreenId={activeScreenId}
          sidecarMeta={sidecarMeta}
          thumbnails={screenThumbnails}
          capturing={capturingThumbs}
          onRefreshThumbnails={() => void captureAllScreenThumbnails()}
          onEnterEditScreen={(sid) => {
            setViewMode('editor');
            void handleSwitchScreen(sid);
          }}
          onDuplicateScreen={(sid) => {
            handleDuplicateScreen(sid);
            setViewMode('editor');
          }}
          onSetInitialScreen={handleSetInitialScreen}
          onRenameScreenDisplayName={(sid, displayName) => {
            setSidecarMeta((prev) => ({
              ...prev,
              nodes: {
                ...prev.nodes,
                [`/${sid}`]: { ...prev.nodes[`/${sid}`], displayName },
              },
            }));
          }}
          onCreateScreen={(layout) => {
            handleCreateScreen(layout);
            setViewMode('editor');
          }}
        />
      )}

      {showAgentPopover && (
        <div ref={agentPopoverRef}>
          <AgentBridgePopover
            top={agentPopoverPos.top}
            left={agentPopoverPos.left}
            connectionStatus={agentBridge.connectionStatus}
            sessionId={agentBridge.sessionId}
            pairingCode={agentBridge.pairingCode}
            mcpUrl={agentBridge.mcpUrl}
            mcpUrlWithCode={agentBridge.mcpUrlWithCode}
            requirePairingCode={agentBridge.requirePairingCode}
            autoExitIdleMs={agentBridge.autoExitIdleMs}
            onRotatePairingCode={agentBridge.rotatePairingCode}
            agentBusyLabel={agentBridge.agentBusyLabel}
            activeScreenId={activeScreenId}
            selectedPaths={selectedPaths}
            activityLog={agentBridge.activityLog}
            canUndo={historyIndex > 0}
            onUndo={handleUndo}
            onClose={() => setShowAgentPopover(false)}
          />
        </div>
      )}

      {/* Main 3-Column Studio Workspace (kept mounted via display:none in Overview so gui-wasm context persists) */}
      <main
        className='studio-workspace'
        style={viewMode === 'overview' ? { display: 'none' } : undefined}
      >
        <CreationSidebar
          activeTab={leftTab}
          onChangeTab={setLeftTab}
          screens={screens}
          activeScreenId={activeScreenId}
          isInteractiveMode={mode === 'interactive'}
          liveScreenId={activeFlowState || activeScreenId}
          onSelectScreen={handleSwitchScreen}
          onCreateScreen={handleCreateScreen}
          onDuplicateScreen={handleDuplicateScreen}
          onRenameScreenId={handleRenameScreenId}
          onDeleteScreen={handleDeleteScreen}
          layerTree={layerTree}
          selectedPaths={selectedPaths}
          sidecarMeta={sidecarMeta}
          totalFrameCount={frames.length}
          renamingPath={renamingPath}
          renameError={renameError}
          onStartRename={(p) => {
            setRenameError('');
            setRenamingPath(p);
          }}
          onCommitRename={handleCommitRename}
          onToggleCollapse={handleToggleCollapse}
          onToggleLock={handleToggleLock}
          onToggleHidden={handleToggleHidden}
          onMoveNodeInTree={handleMoveNodeInTree}
          onOpenContextMenu={(x, y, path) => setContextMenu({ x, y, targetPath: path })}
          onSelectLayerPath={(path, selectMode) => {
            if (selectMode === 'range') {
              const rawAnchor = layerSelectionAnchorRef.current;
              const anchor =
                rawAnchor && visibleLayerPaths.includes(rawAnchor)
                  ? rawAnchor
                  : primarySelectedPath;
              const startIdx = visibleLayerPaths.indexOf(anchor);
              const endIdx = visibleLayerPaths.indexOf(path);
              if (startIdx >= 0 && endIdx >= 0) {
                const lo = Math.min(startIdx, endIdx);
                const hi = Math.max(startIdx, endIdx);
                const rangePaths = visibleLayerPaths
                  .slice(lo, hi + 1)
                  .filter((p) => p !== screenRootPath);
                // If anchor and target share the same parent container, prefer sibling-only range
                // so Shift+Click from first to last sibling cleanly selects the whole sibling group.
                const anchorParent = anchor.split('/').slice(0, -1).join('/');
                const targetParent = path.split('/').slice(0, -1).join('/');
                const scopedRange =
                  anchorParent && anchorParent === targetParent
                    ? rangePaths.filter((p) => p.split('/').slice(0, -1).join('/') === anchorParent)
                    : rangePaths;
                if (scopedRange.length > 0) {
                  setSelectedPaths(scopedRange);
                  return;
                }
              }
            }
            if (selectMode === 'toggle') {
              layerSelectionAnchorRef.current = path;
              if (path === screenRootPath) {
                setSelectedPaths([screenRootPath]);
                return;
              }
              setSelectedPaths((prev) => {
                const clean = prev.filter((p) => p !== screenRootPath);
                if (clean.includes(path)) {
                  const rest = clean.filter((p) => p !== path);
                  return rest.length > 0 ? rest : [screenRootPath];
                }
                return [path, ...clean];
              });
              return;
            }
            layerSelectionAnchorRef.current = path;
            setSelectedPaths([path]);
          }}
          onHoverLayerPath={setHoveredPath}
          activeDrawPreset={activeDrawPreset}
          onActivateDrawTool={setActiveDrawPreset}
          defaultInsertContainerPath={resolveInsertContainerPath()}
          onHoverInsertTarget={setHoverInsertTargetPath}
          onQuickInsertWidget={handleQuickInsertWidget}
          templates={templates}
          templateUsageCounts={templateUsageCounts}
          onInstantiateTemplate={handleInstantiateTemplate}
          onUpdateTemplateMaster={handleUpdateTemplateMaster}
          onDeleteTemplate={handleDeleteTemplate}
          images={images}
          imageUsageCounts={imageUsageCounts}
          onUploadImageFile={(f) => void handleUploadImageFile(f)}
          onReplaceImageAsset={(imgId, f) => void handleReplaceImageAsset(imgId, f)}
          onDeleteImageAsset={handleDeleteImageAsset}
          tokens={tokens}
          colorTokenUsages={colorTokenUsages}
          onBatchApplyColorToken={handleBatchApplyColor}
          onLocateNode={(screenId, nodePath) => {
            if (screenId && screenId !== activeScreenId) {
              void handleSwitchScreen(screenId).then(() => setSelectedPaths([nodePath]));
            } else {
              setSelectedPaths([nodePath]);
            }
            setLeftTab('layers');
          }}
          styleRefs={styleRefs}
          flowsPanel={
            <ScreenFlowPanel
              screens={screens}
              flows={screenFlows}
              activeScreenId={activeScreenId}
              sidecarMeta={sidecarMeta}
              actionSources={actionSources}
              onSelectScreen={handleSwitchScreen}
              onNavigateToSourceNode={(screenId, nodePath) => {
                if (screenId && screenId !== activeScreenId) {
                  void handleSwitchScreen(screenId).then(() => setSelectedPaths([nodePath]));
                } else {
                  setSelectedPaths([nodePath]);
                }
                setLeftTab('layers');
              }}
              onEnsureMainFlow={() => {
                try {
                  const res = ensureMainScreenFlow(
                    bundle,
                    activeScreenId,
                    sidecarMeta.canvasResolution,
                  );
                  commitBundleChange(res.bundle);
                } catch (error) {
                  setKernelError(error instanceof Error ? error.message : String(error));
                }
              }}
              onUpdateInitial={(flowId, initId) => handleSetInitialScreen(initId, flowId)}
              onAddTransition={(flowId, tr) => {
                try {
                  commitBundleChange(
                    upsertScreenFlowTransition(
                      bundle,
                      flowId,
                      tr,
                      undefined,
                      sidecarMeta.canvasResolution,
                    ),
                  );
                } catch (error) {
                  setKernelError(error instanceof Error ? error.message : String(error));
                }
              }}
              onRemoveTransition={(flowId, idx) => {
                try {
                  commitBundleChange(
                    removeScreenFlowTransition(bundle, flowId, idx, sidecarMeta.canvasResolution),
                  );
                } catch (error) {
                  setKernelError(error instanceof Error ? error.message : String(error));
                }
              }}
              onTestTriggerFlow={(flowId, action) => void handleTestTriggerFlow(flowId, action)}
            />
          }
        />

        {/* Center: Hybrid Canvas (WASM LVGL Pixel Surface + 60fps SVG Vector Overlay) */}
        <section
          ref={viewportRef}
          className={`canvas-viewport ${isPanning ? 'is-panning' : spacePressed ? 'space-ready' : ''} ${activeDrawPreset ? 'draw-tool-ready' : ''}`}
          onWheel={handleViewportWheel}
          onPointerDown={handleViewportPointerDown}
        >
          {(overflowFrames.length > 0 || resolutionNotice) && (
            <div className='overflow-banner' data-testid='canvas-resolution-notice'>
              <span>
                {resolutionNotice ? `${resolutionNotice}` : ''}
                {resolutionNotice && overflowFrames.length > 0 ? ' · ' : ''}
                {overflowFrames.length > 0
                  ? tr(
                      `检测到 ${overflowFrames.length} 个控件超出当前画布边界被裁切`,
                      `${overflowFrames.length} widget(s) overflow the current canvas bounds`,
                    )
                  : ''}
              </span>
              {overflowFrames.length > 0 && (
                <>
                  <button
                    type='button'
                    className='mini-pill-btn active'
                    onClick={() => setSelectedPaths([overflowFrames[0].path])}
                  >
                    {tr('定位首个越界控件', 'Locate First Overflow')}
                  </button>
                  {(overflowRepairsByPath.get(overflowFrames[0].path) ?? []).map((opt) => (
                    <button
                      key={opt.id}
                      type='button'
                      data-testid={`banner-repair-${opt.id}`}
                      className='mini-pill-btn'
                      title={tr(
                        `预览：${opt.detail}（点击应用，可撤销）`,
                        `Preview: ${opt.detail} (click to apply, undoable)`,
                      )}
                      onMouseEnter={() => setRepairPreviewBox(opt.previewBox)}
                      onMouseLeave={() => setRepairPreviewBox(null)}
                      onClick={() => handleApplyOverflowRepair(overflowFrames[0], opt)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </>
              )}
              {resolutionNotice && (
                <button
                  type='button'
                  className='mini-pill-btn'
                  onClick={() => setResolutionNotice('')}
                >
                  {tr('知道了', 'Got it')}
                </button>
              )}
            </div>
          )}
          <CanvasRulers
            artboardWidth={sidecarMeta.canvasResolution.width}
            artboardHeight={sidecarMeta.canvasResolution.height}
            panX={viewport.panX}
            panY={viewport.panY}
            zoom={viewport.zoom}
            guideCount={sidecarMeta.guides.length}
            onStartDragGuide={(axis, clientX, clientY) => {
              const pt = clientToCanvas(clientX, clientY);
              const offset = Math.round(axis === 'x' ? pt.x : pt.y);
              sessionRef.current = {
                kind: 'drag-guide',
                axis,
                startClientX: clientX,
                startClientY: clientY,
                currentOffset: offset,
                active: false,
              };
              setPreviewGuide({ axis, offset });
            }}
            onClearGuides={() => setSidecarMeta((prev) => ({ ...prev, guides: [] }))}
          />

          <div
            className={`artboard-stage ${mode === 'interactive' ? 'is-interactive' : ''} ${sidecarMeta.screenShape === 'circle' ? 'is-circle' : ''}`}
            style={{
              width: sidecarMeta.canvasResolution.width,
              height: sidecarMeta.canvasResolution.height,
              borderRadius: sidecarMeta.screenShape === 'circle' ? '50%' : undefined,
              transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.zoom})`,
            }}
          >
            <div className='artboard-header-tag'>
              {mode === 'interactive' ? (
                <>
                  <span
                    data-testid='artboard-live-badge'
                    style={{
                      color: '#34d399',
                      fontWeight: 700,
                      background: 'rgba(16, 185, 129, 0.14)',
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      borderRadius: 5,
                      padding: '1px 6px',
                    }}
                  >
                    {tr('⚡ 实测运行页: ', '⚡ Live Screen: ')}/{activeFlowState || activeScreenId}
                  </span>
                  {activeFlowState && activeFlowState !== activeScreenId && (
                    <span
                      data-testid='live-screen-mismatch-banner'
                      style={{
                        color: '#fbbf24',
                        fontWeight: 600,
                        background: 'rgba(245, 158, 11, 0.16)',
                        border: '1px solid rgba(245, 158, 11, 0.45)',
                        borderRadius: 5,
                        padding: '1px 6px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {tr(
                        `⚠ 视图 /${activeScreenId} 与运行页 /${activeFlowState} 不一致`,
                        `⚠ Editor view /${activeScreenId} differs from live screen /${activeFlowState}`,
                      )}
                      <button
                        type='button'
                        data-testid='btn-sync-live-screen'
                        className='mini-pill-btn active'
                        onClick={() => void handleSwitchScreen(activeFlowState)}
                      >
                        {tr(`同步到 /${activeFlowState}`, `Sync to /${activeFlowState}`)}
                      </button>
                    </span>
                  )}
                  <button
                    type='button'
                    data-testid='btn-canvas-exit-interactive'
                    className='mini-pill-btn'
                    style={{ marginLeft: 'auto' }}
                    onClick={() => setMode('design')}
                  >
                    {tr('← 返回设计编辑', '← Back to Design')}
                  </button>
                </>
              ) : (
                <>
                  <strong>/{activeScreenId}</strong>
                  <span>
                    {sidecarMeta.canvasResolution.width}×{sidecarMeta.canvasResolution.height}px
                    {sidecarMeta.screenShape === 'circle' ? tr(' (圆屏)', ' (Round)') : ''} ·{' '}
                    {frameByPath.get(screenRootPath)?.layoutType === 'flex'
                      ? tr('弹性自动排版', 'Flex Auto Layout')
                      : frameByPath.get(screenRootPath)?.layoutType === 'grid'
                        ? tr('网格排版', 'Grid Layout')
                        : tr('自由绝对定位', 'Free Absolute Layout')}
                  </span>
                  {activeDrawPreset && (
                    <span style={{ color: '#6ee7b7', fontWeight: 600 }}>
                      {tr(
                        `· 绘制模式: ${getWidgetPreset(activeDrawPreset).label}（点击或拖拽画框放置）`,
                        `· Draw mode: ${getWidgetPreset(activeDrawPreset).label} (click or drag to place)`,
                      )}
                    </span>
                  )}
                </>
              )}
            </div>

            <div
              ref={attachCanvasHost}
              className='wasm-canvas-host'
              onContextMenu={(e) => e.preventDefault()}
            />

            {mode === 'design' && !activeDrawPreset && activeScreenChildrenCount === 0 && (
              <div className='empty-canvas-guide' data-testid='empty-canvas-guide'>
                <div className='empty-canvas-card'>
                  <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                    {tr('当前页面还没有控件', 'No widgets on this screen yet')}
                  </strong>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                    {tr(
                      '从上方工具栏选控件直接在画布拉框，或点击下方快速添加示例：',
                      'Pick a tool from the canvas dock to draw, or quickly insert a starter widget:',
                    )}
                  </span>
                  <div
                    style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}
                  >
                    <button
                      type='button'
                      className='mini-pill-btn active'
                      onClick={() => handleQuickInsertWidget('container')}
                    >
                      {tr('+ 卡片容器', '+ Card Container')}
                    </button>
                    <button
                      type='button'
                      className='mini-pill-btn'
                      onClick={() => handleQuickInsertWidget('label')}
                    >
                      {tr('+ 文字标题', '+ Text Heading')}
                    </button>
                    <button
                      type='button'
                      className='mini-pill-btn'
                      onClick={() => handleQuickInsertWidget('button')}
                    >
                      {tr('+ 操作按钮', '+ Action Button')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {mode === 'design' && (
              <svg
                ref={svgRef}
                data-testid='canvas-overlay'
                className='overlay-svg'
                viewBox={`0 0 ${sidecarMeta.canvasResolution.width} ${sidecarMeta.canvasResolution.height}`}
                onMouseMove={handleOverlayMouseMove}
                onMouseLeave={() => setHoveredPath(null)}
                onPointerDown={handleOverlayPointerDown}
                onDoubleClick={handleOverlayDoubleClick}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const pt = clientToCanvas(e.clientX, e.clientY);
                  const hit = pickCanvasNodeWithScope({
                    canvasX: pt.x,
                    canvasY: pt.y,
                    frames,
                    layerMap,
                    sidecarMeta,
                    selectedPaths,
                    screenRootPath,
                  });
                  const target = hit || screenRootPath;
                  if (!selectedPaths.includes(target)) {
                    setSelectedPaths([target]);
                  }
                  setContextMenu({ x: e.clientX, y: e.clientY, targetPath: target });
                }}
              >
                {sidecarMeta.screenShape === 'circle' && (
                  <circle
                    data-testid='circle-bezel-outline'
                    cx={sidecarMeta.canvasResolution.width / 2}
                    cy={sidecarMeta.canvasResolution.height / 2}
                    r={
                      Math.min(
                        sidecarMeta.canvasResolution.width,
                        sidecarMeta.canvasResolution.height,
                      ) /
                        2 -
                      1
                    }
                    fill='none'
                    stroke='rgba(56, 189, 248, 0.45)'
                    strokeDasharray='4 3'
                    strokeWidth={1.5 / viewport.zoom}
                    pointerEvents='none'
                  />
                )}

                {/* Custom Rulers Guides */}
                {sidecarMeta.guides.map((g, gi) =>
                  g.axis === 'x' ? (
                    <line
                      key={`cg-x-${gi}`}
                      data-testid='custom-guide-x'
                      x1={g.offset}
                      y1={0}
                      x2={g.offset}
                      y2={sidecarMeta.canvasResolution.height}
                      stroke='#22d3ee'
                      strokeDasharray='4 2'
                      strokeWidth={1 / viewport.zoom}
                      pointerEvents='none'
                    />
                  ) : (
                    <line
                      key={`cg-y-${gi}`}
                      data-testid='custom-guide-y'
                      x1={0}
                      y1={g.offset}
                      x2={sidecarMeta.canvasResolution.width}
                      y2={g.offset}
                      stroke='#22d3ee'
                      strokeDasharray='4 2'
                      strokeWidth={1 / viewport.zoom}
                      pointerEvents='none'
                    />
                  ),
                )}

                {/* Out-of-bounds overflow warnings */}
                {overflowFrames.map((ov) => (
                  <rect
                    key={`ov-box-${ov.path}`}
                    data-testid='overflow-warning-box'
                    x={ov.x}
                    y={ov.y}
                    width={ov.width}
                    height={ov.height}
                    fill='none'
                    stroke='#f59e0b'
                    strokeDasharray='5 3'
                    strokeWidth={1.5 / viewport.zoom}
                    pointerEvents='none'
                  />
                ))}

                {/* Hover preview for non-destructive overflow repair options */}
                {repairPreviewBox && (
                  <g pointerEvents='none' data-testid='overflow-repair-preview-box'>
                    <rect
                      x={repairPreviewBox.x}
                      y={repairPreviewBox.y}
                      width={repairPreviewBox.width}
                      height={repairPreviewBox.height}
                      fill='rgba(16, 185, 129, 0.14)'
                      stroke='#10b981'
                      strokeDasharray='4 2'
                      strokeWidth={1.5 / viewport.zoom}
                    />
                  </g>
                )}

                {previewGuide &&
                  (previewGuide.axis === 'x' ? (
                    <line
                      x1={previewGuide.offset}
                      y1={0}
                      x2={previewGuide.offset}
                      y2={sidecarMeta.canvasResolution.height}
                      stroke='#22d3ee'
                      strokeWidth={1.25 / viewport.zoom}
                      pointerEvents='none'
                    />
                  ) : (
                    <line
                      x1={0}
                      y1={previewGuide.offset}
                      x2={sidecarMeta.canvasResolution.width}
                      y2={previewGuide.offset}
                      stroke='#22d3ee'
                      strokeWidth={1.25 / viewport.zoom}
                      pointerEvents='none'
                    />
                  ))}
                {/* Hover dashed bounding box */}
                {hoveredFrame && !selectedPaths.includes(hoveredFrame.path) && (
                  <rect
                    x={hoveredFrame.x + 0.5}
                    y={hoveredFrame.y + 0.5}
                    width={Math.max(0, hoveredFrame.width - 1)}
                    height={Math.max(0, hoveredFrame.height - 1)}
                    fill='none'
                    stroke={altPressed || measurePinned ? '#f43f5e' : '#38bdf8'}
                    strokeDasharray='3 2'
                    strokeWidth={1 / viewport.zoom}
                    pointerEvents='none'
                  />
                )}

                {/* Target Container Highlight when hovering widget "+ 插入" */}
                {hoverInsertTargetPath &&
                  (() => {
                    const targetFrame = frameByPath.get(hoverInsertTargetPath);
                    if (!targetFrame) return null;
                    const displayName =
                      sidecarMeta.nodes[hoverInsertTargetPath]?.displayName || targetFrame.id;
                    return (
                      <g data-testid='canvas-insert-target-highlight' pointerEvents='none'>
                        <rect
                          x={targetFrame.x + 1}
                          y={targetFrame.y + 1}
                          width={Math.max(0, targetFrame.width - 2)}
                          height={Math.max(0, targetFrame.height - 2)}
                          fill='rgba(16, 185, 129, 0.14)'
                          stroke='#10b981'
                          strokeDasharray='5 3'
                          strokeWidth={2 / viewport.zoom}
                        />
                        <rect
                          x={targetFrame.x}
                          y={Math.max(2, targetFrame.y - 20)}
                          width={186}
                          height={17}
                          rx={4}
                          fill='#059669'
                        />
                        <text
                          x={targetFrame.x + 93}
                          y={Math.max(2, targetFrame.y - 20) + 12}
                          fill='#ffffff'
                          fontSize={10}
                          fontFamily='Consolas, monospace'
                          textAnchor='middle'
                        >
                          {tr(`新控件将放入: ${displayName}`, `Insert into: ${displayName}`)}
                        </text>
                      </g>
                    );
                  })()}

                {/* Layout Padding / Gap Scope Highlight Overlay */}
                {layoutHighlight &&
                  primarySelectedFrame &&
                  (() => {
                    const f = primarySelectedFrame;
                    if (layoutHighlight === 'padding') {
                      const padTop = Math.max(0, f.contentY - f.y);
                      const padLeft = Math.max(0, f.contentX - f.x);
                      const padRight = Math.max(0, f.x + f.width - (f.contentX + f.contentWidth));
                      const padBottom = Math.max(
                        0,
                        f.y + f.height - (f.contentY + f.contentHeight),
                      );
                      return (
                        <g data-testid='canvas-layout-highlight-padding' pointerEvents='none'>
                          {padTop > 0 && (
                            <rect
                              x={f.x}
                              y={f.y}
                              width={f.width}
                              height={padTop}
                              fill='rgba(16, 185, 129, 0.28)'
                            />
                          )}
                          {padBottom > 0 && (
                            <rect
                              x={f.x}
                              y={f.contentY + f.contentHeight}
                              width={f.width}
                              height={padBottom}
                              fill='rgba(16, 185, 129, 0.28)'
                            />
                          )}
                          {padLeft > 0 && (
                            <rect
                              x={f.x}
                              y={f.contentY}
                              width={padLeft}
                              height={f.contentHeight}
                              fill='rgba(16, 185, 129, 0.28)'
                            />
                          )}
                          {padRight > 0 && (
                            <rect
                              x={f.contentX + f.contentWidth}
                              y={f.contentY}
                              width={padRight}
                              height={f.contentHeight}
                              fill='rgba(16, 185, 129, 0.28)'
                            />
                          )}
                          <rect
                            x={f.contentX}
                            y={f.contentY}
                            width={f.contentWidth}
                            height={f.contentHeight}
                            fill='none'
                            stroke='#10b981'
                            strokeDasharray='3 2'
                            strokeWidth={1 / viewport.zoom}
                          />
                          <rect
                            x={f.x}
                            y={Math.max(2, f.y - 19)}
                            width={158}
                            height={16}
                            rx={4}
                            fill='#059669'
                          />
                          <text
                            x={f.x + 79}
                            y={Math.max(2, f.y - 19) + 11.5}
                            fill='#ffffff'
                            fontSize={10}
                            fontFamily='Consolas, monospace'
                            textAnchor='middle'
                          >
                            {tr(`内边距作用: ${f.id}`, `Padding: ${f.id}`)}
                          </text>
                        </g>
                      );
                    }
                    // Highlight inter-child gaps inside the selected Flex or Grid container
                    const directChildFrames = frames.filter(
                      (cf) => cf.parentPath === f.path && cf.path !== f.path,
                    );
                    const gapRects: Array<{ x: number; y: number; w: number; h: number }> = [];
                    if (f.layoutType === 'grid') {
                      // Compute 2D horizontal & vertical track gaps across distinct grid columns/rows
                      const rowBands: Array<{ minY: number; maxY: number }> = [];
                      for (const cf of [...directChildFrames].sort((a, b) => a.y - b.y)) {
                        const last = rowBands[rowBands.length - 1];
                        if (!last || cf.y >= last.maxY - 1) {
                          rowBands.push({ minY: cf.y, maxY: cf.y + cf.height });
                        } else {
                          last.maxY = Math.max(last.maxY, cf.y + cf.height);
                        }
                      }
                      for (let i = 0; i < rowBands.length - 1; i++) {
                        const gy = rowBands[i].maxY;
                        const gh = rowBands[i + 1].minY - gy;
                        if (gh > 0.5) {
                          gapRects.push({ x: f.contentX, y: gy, w: f.contentWidth, h: gh });
                        }
                      }
                      const colBands: Array<{ minX: number; maxX: number }> = [];
                      for (const cf of [...directChildFrames].sort((a, b) => a.x - b.x)) {
                        const last = colBands[colBands.length - 1];
                        if (!last || cf.x >= last.maxX - 1) {
                          colBands.push({ minX: cf.x, maxX: cf.x + cf.width });
                        } else {
                          last.maxX = Math.max(last.maxX, cf.x + cf.width);
                        }
                      }
                      for (let i = 0; i < colBands.length - 1; i++) {
                        const gx = colBands[i].maxX;
                        const gw = colBands[i + 1].minX - gx;
                        if (gw > 0.5) {
                          gapRects.push({ x: gx, y: f.contentY, w: gw, h: f.contentHeight });
                        }
                      }
                    } else {
                      const isRow = f.flexFlow === 'row';
                      const sorted = [...directChildFrames].sort((a, b) =>
                        isRow ? a.x - b.x : a.y - b.y,
                      );
                      for (let i = 0; i < sorted.length - 1; i++) {
                        const cur = sorted[i];
                        const next = sorted[i + 1];
                        if (isRow) {
                          const gx = cur.x + cur.width;
                          const gw = next.x - gx;
                          if (gw > 0.5) {
                            gapRects.push({ x: gx, y: f.contentY, w: gw, h: f.contentHeight });
                          }
                        } else {
                          const gy = cur.y + cur.height;
                          const gh = next.y - gy;
                          if (gh > 0.5) {
                            gapRects.push({ x: f.contentX, y: gy, w: f.contentWidth, h: gh });
                          }
                        }
                      }
                    }
                    return (
                      <g data-testid='canvas-layout-highlight-gap' pointerEvents='none'>
                        {gapRects.map((gr, idx) => (
                          <rect
                            key={`gap-${idx}`}
                            x={gr.x}
                            y={gr.y}
                            width={gr.w}
                            height={gr.h}
                            fill='rgba(168, 85, 247, 0.34)'
                            stroke='rgba(192, 132, 252, 0.8)'
                            strokeWidth={0.8 / viewport.zoom}
                          />
                        ))}
                        <rect
                          x={f.x}
                          y={Math.max(2, f.y - 19)}
                          width={176}
                          height={16}
                          rx={4}
                          fill='#7e22ce'
                        />
                        <text
                          x={f.x + 88}
                          y={Math.max(2, f.y - 19) + 11.5}
                          fill='#ffffff'
                          fontSize={10}
                          fontFamily='Consolas, monospace'
                          textAnchor='middle'
                        >
                          {tr(
                            `间距作用: ${f.id} (${directChildFrames.length} 子项)`,
                            `Gap: ${f.id} (${directChildFrames.length} children)`,
                          )}
                        </text>
                      </g>
                    );
                  })()}

                {/* Selection outlines (purple for templateRef instances, cyan for ordinary nodes) */}
                {selectedPaths.map((selPath) => {
                  const box = getVisualBox(selPath);
                  if (!box) return null;
                  const isPrimary = selPath === primarySelectedPath;
                  const isTpl = layerMap.get(selPath)?.type === 'templateRef';
                  const color = isTpl ? '#a855f7' : '#38bdf8';
                  return (
                    <rect
                      key={selPath}
                      data-testid={isPrimary ? 'selection-box-primary' : undefined}
                      x={box.x}
                      y={box.y}
                      width={box.width}
                      height={box.height}
                      fill={
                        flexReorder
                          ? 'rgba(56, 189, 248, 0.14)'
                          : isTpl
                            ? 'rgba(168, 85, 247, 0.07)'
                            : 'rgba(56, 189, 248, 0.05)'
                      }
                      stroke={color}
                      strokeDasharray={flexReorder ? '4 2' : undefined}
                      strokeWidth={(isPrimary ? 1.5 : 1) / viewport.zoom}
                      pointerEvents='none'
                    />
                  );
                })}

                {/* 8-way resize handles */}
                {selectedPaths.length === 1 &&
                  !isRootScreenSelected &&
                  primarySelectedVisualBox &&
                  !flexReorder &&
                  !activeDrawPreset && (
                    <g>
                      {RESIZE_HANDLES.map(({ handle, cursor, getPos }) => {
                        const pos = getPos(primarySelectedVisualBox);
                        const handleSize = 7 / viewport.zoom;
                        const hitSize = 13 / viewport.zoom;
                        return (
                          <g key={handle}>
                            <rect
                              x={pos.x - handleSize / 2}
                              y={pos.y - handleSize / 2}
                              width={handleSize}
                              height={handleSize}
                              fill='#ffffff'
                              stroke={selectionHandleStroke}
                              strokeWidth={1.5 / viewport.zoom}
                              pointerEvents='none'
                            />
                            <rect
                              data-testid={`resize-handle-${handle}`}
                              x={pos.x - hitSize / 2}
                              y={pos.y - hitSize / 2}
                              width={hitSize}
                              height={hitSize}
                              fill='transparent'
                              style={{ cursor }}
                              onPointerDown={(e) => handleResizeHandlePointerDown(e, handle)}
                            />
                          </g>
                        );
                      })}

                      <g pointerEvents='none'>
                        <rect
                          x={primarySelectedVisualBox.x}
                          y={Math.min(
                            sidecarMeta.canvasResolution.height - 18,
                            primarySelectedVisualBox.y + primarySelectedVisualBox.height + 5,
                          )}
                          width={88}
                          height={16}
                          rx={4}
                          fill={selectionStroke === '#a855f7' ? '#7e22ce' : '#0284c7'}
                        />
                        <text
                          x={primarySelectedVisualBox.x + 44}
                          y={
                            Math.min(
                              sidecarMeta.canvasResolution.height - 18,
                              primarySelectedVisualBox.y + primarySelectedVisualBox.height + 5,
                            ) + 11.5
                          }
                          fill='#ffffff'
                          fontSize={10}
                          fontFamily='Consolas, monospace'
                          textAnchor='middle'
                        >
                          {primarySelectedVisualBox.width} × {primarySelectedVisualBox.height}
                        </text>
                      </g>
                    </g>
                  )}

                {/* Smart Alignment Snap Guides */}
                {snapGuides.map((guide, i) =>
                  guide.orientation === 'vertical' ? (
                    <g key={`sg-v-${i}`} data-testid='snap-guide-vertical' pointerEvents='none'>
                      <line
                        x1={guide.position}
                        y1={guide.start}
                        x2={guide.position}
                        y2={guide.end}
                        stroke='#f43f5e'
                        strokeWidth={1 / viewport.zoom}
                      />
                    </g>
                  ) : (
                    <g key={`sg-h-${i}`} data-testid='snap-guide-horizontal' pointerEvents='none'>
                      <line
                        x1={guide.start}
                        y1={guide.position}
                        x2={guide.end}
                        y2={guide.position}
                        stroke='#f43f5e'
                        strokeWidth={1 / viewport.zoom}
                      />
                    </g>
                  ),
                )}

                {/* Flex Drag Reordering Insertion Indicator */}
                {flexReorder && (
                  <g data-testid='flex-insertion-indicator' pointerEvents='none'>
                    <line
                      x1={flexReorder.indicatorLine.x1}
                      y1={flexReorder.indicatorLine.y1}
                      x2={flexReorder.indicatorLine.x2}
                      y2={flexReorder.indicatorLine.y2}
                      stroke={flexReorder.isNoOp ? '#64748b' : '#38bdf8'}
                      strokeWidth={3 / viewport.zoom}
                      strokeLinecap='round'
                    />
                    <circle
                      cx={flexReorder.indicatorLine.x1}
                      cy={flexReorder.indicatorLine.y1}
                      r={3.5 / viewport.zoom}
                      fill={flexReorder.isNoOp ? '#64748b' : '#38bdf8'}
                    />
                    <circle
                      cx={flexReorder.indicatorLine.x2}
                      cy={flexReorder.indicatorLine.y2}
                      r={3.5 / viewport.zoom}
                      fill={flexReorder.isNoOp ? '#64748b' : '#38bdf8'}
                    />
                  </g>
                )}

                {/* Alt Red-Line Distance Measurements */}
                {distanceLines.map((dl, idx) => {
                  const midX = (dl.x1 + dl.x2) / 2;
                  const midY = (dl.y1 + dl.y2) / 2;
                  return (
                    <g key={`dist-${idx}`} data-testid='distance-measure-line' pointerEvents='none'>
                      {dl.projections?.map((proj, pIdx) => (
                        <line
                          key={pIdx}
                          x1={proj.x1}
                          y1={proj.y1}
                          x2={proj.x2}
                          y2={proj.y2}
                          stroke='#f43f5e'
                          strokeDasharray='2 2'
                          strokeWidth={1 / viewport.zoom}
                        />
                      ))}
                      <line
                        x1={dl.x1}
                        y1={dl.y1}
                        x2={dl.x2}
                        y2={dl.y2}
                        stroke='#f43f5e'
                        strokeWidth={1.25 / viewport.zoom}
                      />
                      <rect
                        x={midX - 13}
                        y={midY - 8}
                        width={26}
                        height={16}
                        rx={3}
                        fill='#f43f5e'
                      />
                      <text
                        x={midX}
                        y={midY + 3.5}
                        fill='#ffffff'
                        fontSize={10}
                        fontFamily='Consolas, monospace'
                        textAnchor='middle'
                      >
                        {dl.distance}
                      </text>
                    </g>
                  );
                })}

                {/* Draw tool preview box */}
                {drawBox && (
                  <g data-testid='draw-preview-box' pointerEvents='none'>
                    <rect
                      x={drawBox.x}
                      y={drawBox.y}
                      width={drawBox.width}
                      height={drawBox.height}
                      fill='rgba(16, 185, 129, 0.16)'
                      stroke='#10b981'
                      strokeDasharray='4 2'
                      strokeWidth={1.5 / viewport.zoom}
                    />
                    <rect
                      x={drawBox.x}
                      y={Math.max(0, drawBox.y - 18)}
                      width={76}
                      height={15}
                      rx={3}
                      fill='#059669'
                    />
                    <text
                      x={drawBox.x + 38}
                      y={Math.max(0, drawBox.y - 18) + 11}
                      fill='#ffffff'
                      fontSize={10}
                      fontFamily='Consolas, monospace'
                      textAnchor='middle'
                    >
                      {drawBox.width} × {drawBox.height}
                    </text>
                  </g>
                )}

                {/* Marquee selection box */}
                {marqueeBox && (
                  <rect
                    data-testid='marquee-box'
                    x={marqueeBox.x}
                    y={marqueeBox.y}
                    width={marqueeBox.width}
                    height={marqueeBox.height}
                    fill='rgba(56, 189, 248, 0.14)'
                    stroke='#38bdf8'
                    strokeWidth={1 / viewport.zoom}
                    pointerEvents='none'
                  />
                )}
              </svg>
            )}

            {/* Canvas Inline Text Editor */}
            {inlineTextEdit &&
              (() => {
                const editorStyle = computeInlineEditorAppearance(
                  bundle,
                  inlineTextEdit.targetPath,
                  viewport.zoom,
                  sidecarMeta.canvasResolution,
                );
                const z = Math.max(0.25, viewport.zoom || 1);
                return (
                  <input
                    ref={inlineTextInputRef}
                    data-testid='canvas-inline-text-input'
                    className='canvas-inline-editor'
                    style={{
                      left: inlineTextEdit.box.x,
                      top: inlineTextEdit.box.y,
                      minWidth: Math.max(96 / z, inlineTextEdit.box.width),
                      height: Math.max(24 / z, inlineTextEdit.box.height),
                      fontSize: editorStyle.fontSize,
                      background: editorStyle.background,
                      color: editorStyle.color,
                      borderColor: editorStyle.borderColor,
                      borderWidth: `${1.5 / z}px`,
                      padding: `${2 / z}px ${5 / z}px`,
                    }}
                    value={inlineTextEdit.text}
                    onChange={(e) =>
                      setInlineTextEdit((prev) => (prev ? { ...prev, text: e.target.value } : null))
                    }
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleCommitInlineText();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setInlineTextEdit(null);
                      }
                    }}
                    onBlur={handleCommitInlineText}
                  />
                );
              })()}
          </div>

          {showStartChooser && mode === 'design' && (
            <div
              data-testid='first-run-chooser'
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                top: 30,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 25,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '7px 12px',
                borderRadius: 10,
                background: 'var(--bg-panel-elevated)',
                border: '1px solid rgba(56, 189, 248, 0.42)',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
                fontSize: 11.5,
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                {tr('首次使用？选一种方式开始：', 'New here? Pick how to start:')}
              </span>
              <button
                type='button'
                data-testid='btn-start-guided'
                className='mini-pill-btn active'
                onClick={() => void handleStartGuidedFirstUi()}
              >
                {tr('跟着做第一个界面', 'Build Your First UI')}
              </button>
              <button
                type='button'
                data-testid='btn-start-blank'
                className='mini-pill-btn'
                onClick={() => {
                  if (localFsProbeState === 'probing') {
                    showUndoFeedback(
                      tr(
                        '正在连接本地文件服务，请稍候片刻',
                        'Connecting to local file service, please wait',
                      ),
                    );
                    return;
                  }
                  if (localFsStatus.available) {
                    setStarterModalIntent('blank');
                    setStarterModalOpen(true);
                    return;
                  }
                  const blank = STARTER_TEMPLATES.find((t) => t.id === 'blank_starter');
                  if (blank) void handleSelectStarterTemplate(blank);
                  else dismissStartChooser();
                }}
              >
                {tr('从空白开始', 'Start Blank')}
              </button>
              <button
                type='button'
                data-testid='btn-start-explore'
                className='mini-pill-btn'
                onClick={dismissStartChooser}
              >
                {tr('浏览当前温控示例', 'Explore Climate Hub Sample')}
              </button>
              <button
                type='button'
                data-testid='btn-dismiss-start-chooser'
                className='layer-icon-btn'
                title={tr('关闭起步选择', 'Dismiss starter chooser')}
                onClick={dismissStartChooser}
              >
                ×
              </button>
            </div>
          )}

          {mode === 'interactive' && (
            <div className='live-events-bar' data-testid='live-events-bar'>
              <span>{tr('⚡ 交互实测中', '⚡ Live Play Active')}</span>
              <span>·</span>
              <span>
                {tr('当前页面: ', 'Active screen: ')}
                <strong>/{activeFlowState || activeScreenId}</strong>
              </span>
              {liveEvents[0] ? (
                <>
                  <span>·</span>
                  <span>
                    {tr('最近触发: ', 'Last event: ')}
                    <code>{liveEvents[0].action}</code>
                    {liveEvents[0].flowTo ? ` → /${liveEvents[0].flowTo}` : ''}
                    {liveEvents[0].payload?.checked !== undefined
                      ? ` (${liveEvents[0].payload.checked ? tr('已开启', 'On') : tr('已关闭', 'Off')})`
                      : liveEvents[0].payload?.value !== undefined
                        ? ` (${tr('当前值', 'Value')}: ${String(liveEvents[0].payload.value)})`
                        : ''}
                  </span>
                </>
              ) : (
                <>
                  {interactiveHintIds.length > 0 && (
                    <>
                      <span>·</span>
                      <span style={{ color: '#bae6fd' }}>
                        {tr('可点击/拖动: ', 'Interactive: ')}
                        {interactiveHintIds.join(' / ')}
                      </span>
                    </>
                  )}
                  <span>·</span>
                  <span style={{ color: '#94a3b8' }}>
                    {tr(
                      '开关与滑条可直接改变自身状态',
                      'Switches and sliders update their state directly',
                    )}
                  </span>
                </>
              )}
              <button
                type='button'
                data-testid='btn-toggle-live-writeback'
                className={`mini-pill-btn ${localLiveWriteback ? 'active' : ''}`}
                title={tr(
                  '开启后，实测中拖动滑条或拨动开关会自动把实时值写回本地模拟变量，联动同变量文字与跨页控件（仅编辑器本地预览辅助）',
                  'When enabled, dragging sliders or toggling switches writes live values back to local simulated variables to sync peer labels and screens (preview helper only)',
                )}
                onClick={() => setLocalLiveWriteback((v) => !v)}
              >
                {tr('本地变量回写: ', 'Local Writeback: ')}
                {localLiveWriteback ? tr('开', 'On') : tr('关', 'Off')}
              </button>
              {screenFlows[0]?.flow && (
                <button
                  type='button'
                  className='mini-pill-btn active'
                  onClick={() => {
                    const f = screenFlows[0].flow;
                    const bridge = bridgeRef.current;
                    if (!bridge) return;
                    void bridge.startScreenFlow(f.id).then(async (fr) => {
                      syncFlowScreenSelection(f.initial);
                      await replaySimVariablesOnScreen(bridge, bundleRef.current, f.initial);
                      setFrames(fr);
                    });
                  }}
                >
                  {tr('重启流程', 'Restart Flow')}
                </button>
              )}
            </div>
          )}

          {showHistoryPopover && (
            <div
              ref={historyPopoverRef}
              className='history-popover-card'
              style={{ top: historyPopoverPos.top, left: historyPopoverPos.left }}
              data-testid='history-popover'
              role='dialog'
              aria-label={tr('操作历史栈', 'Edit history')}
            >
              <div className='theme-popover-head'>
                <span>
                  {tr(
                    `操作历史（当前 ${historyIndex + 1}/${history.length} 步）`,
                    `Edit History (Step ${historyIndex + 1}/${history.length})`,
                  )}
                </span>
                <button
                  type='button'
                  className='layer-icon-btn'
                  onClick={() => setShowHistoryPopover(false)}
                  title={tr('关闭', 'Close')}
                >
                  ×
                </button>
              </div>
              <div className='history-list-scroll'>
                {history
                  .map((entry, idx) => ({ entry, idx }))
                  .reverse()
                  .map(({ entry, idx }) => {
                    const isCurrent = idx === historyIndex;
                    const isFuture = idx > historyIndex;
                    return (
                      <button
                        key={`hist-${idx}-${entry.timestamp}`}
                        type='button'
                        data-testid={`history-step-${idx}`}
                        className={`history-step-row ${isCurrent ? 'is-current' : ''} ${isFuture ? 'is-future' : ''}`}
                        onClick={() => handleJumpToHistoryIndex(idx)}
                      >
                        <span className='history-step-idx'>#{idx}</span>
                        <span className='history-step-label'>{pick(entry.label)}</span>
                        <span className='history-step-tag'>
                          {isCurrent
                            ? tr('当前', 'Current')
                            : isFuture
                              ? tr('可重做', 'Redoable')
                              : ''}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}

          {undoToast && mode === 'design' && (
            <div className='undo-toast' data-testid='undo-feedback-toast'>
              <span>✓ {undoToast.message}</span>
              {undoToast.extraAction && (
                <button
                  type='button'
                  data-testid={undoToast.extraAction.testId}
                  className='mini-pill-btn'
                  onClick={undoToast.extraAction.onClick}
                >
                  {undoToast.extraAction.label}
                </button>
              )}
              {undoToast.mode === 'redo' ? (
                <button
                  type='button'
                  data-testid='btn-toast-redo'
                  className='mini-pill-btn active'
                  disabled={historyIndex >= history.length - 1}
                  onClick={() => {
                    handleRedo();
                  }}
                >
                  {tr('↪ 重做', '↪ Redo')}
                </button>
              ) : (
                <button
                  type='button'
                  data-testid='btn-toast-undo'
                  className='mini-pill-btn active'
                  disabled={historyIndex <= 0}
                  onClick={() => {
                    handleUndo();
                  }}
                >
                  {tr('↩ 撤销', '↩ Undo')}
                </button>
              )}
              <button type='button' className='layer-icon-btn' onClick={() => setUndoToast(null)}>
                ×
              </button>
            </div>
          )}

          {mode === 'design' && (
            <>
              {showShortcutsPopover && (
                <div
                  className='shortcuts-popover'
                  data-testid='shortcuts-popover'
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className='shortcuts-row'>
                    <span>
                      {tr(
                        '选择 / 容器 / 文本 / 按钮 / 图片',
                        'Select / Container / Label / Button / Image',
                      )}
                    </span>
                    <kbd>V · F · T · B · I</kbd>
                  </div>
                  <div className='shortcuts-row'>
                    <span>
                      {tr('撤销 / 重做 / 复制 / 编组', 'Undo / Redo / Duplicate / Group')}
                    </span>
                    <kbd>Ctrl+Z · Y · D · G</kbd>
                  </div>
                  <div className='shortcuts-row'>
                    <span>
                      {tr(
                        '双击改字或深选 · 标尺拖参考线',
                        'Double-click text / deep select · Drag ruler guides',
                      )}
                    </span>
                    <kbd>DblClick</kbd>
                  </div>
                  <div className='shortcuts-row'>
                    <span>{tr('测距 / 平移画布 / 缩放', 'Measure / Pan / Zoom')}</span>
                    <kbd>Alt · Space · Ctrl+Wheel</kbd>
                  </div>
                </div>
              )}

              <div
                className='canvas-floating-dock'
                data-testid='canvas-floating-dock'
                onPointerDown={(e) => e.stopPropagation()}
              >
                <button
                  type='button'
                  data-testid='tool-select'
                  className={`dock-tool-btn ${activeDrawPreset === null ? 'active' : ''}`}
                  onClick={() => setActiveDrawPreset(null)}
                  title={tr('选择与拖拽工具 (V)', 'Select & move tool (V)')}
                >
                  <MousePointer2 size={15} />
                </button>

                {QUICK_CREATE_TOOLS.map(({ presetId, title, icon: Icon }) => {
                  const active = activeDrawPreset === presetId;
                  return (
                    <button
                      key={presetId}
                      type='button'
                      data-testid={`tool-draw-${presetId}`}
                      className={`dock-tool-btn ${active ? 'tool-active' : ''}`}
                      onClick={() => setActiveDrawPreset(active ? null : presetId)}
                      title={title}
                    >
                      <Icon size={15} />
                    </button>
                  );
                })}

                <div className='dock-divider' />

                <button
                  type='button'
                  className={`dock-tool-btn ${measurePinned || altPressed ? 'measure-active' : ''}`}
                  onClick={() => setMeasurePinned((v) => !v)}
                  title={tr('红线测距（也可按住 Alt 键）', 'Distance guides (or hold Alt)')}
                >
                  <Ruler size={14} />
                </button>
                <button
                  type='button'
                  className={`dock-tool-btn ${lvglDebugOutline ? 'active' : ''}`}
                  onClick={handleToggleLvglDebug}
                  title={tr('切换底层 LVGL 原生框线调试', 'Toggle LVGL native debug outlines')}
                >
                  <Grid size={14} />
                </button>
                <button
                  type='button'
                  className={`dock-tool-btn ${showShortcutsPopover ? 'active' : ''}`}
                  onClick={() => setShowShortcutsPopover((v) => !v)}
                  title={tr('画布快捷键速查', 'Canvas keyboard shortcuts')}
                >
                  <HelpCircle size={14} />
                </button>
              </div>
            </>
          )}
        </section>

        {mode === 'interactive' && rightTab === 'design' ? (
          <aside
            className='studio-panel right-panel interactive-guard-panel'
            data-testid='interactive-inspector-guard'
          >
            <div className='panel-tabs'>
              <button
                type='button'
                data-testid='right-tab-design'
                className='panel-tab active'
                onClick={() => setRightTab('design')}
              >
                {tr('⚡ 实测控制台', '⚡ Live Console')}
              </button>
              <button
                type='button'
                data-testid='right-tab-interaction'
                className='panel-tab'
                onClick={() => setRightTab('interaction')}
              >
                {tr('模拟变量 · 绑定', 'Sim Vars · Bindings')}
              </button>
            </div>
            <div className='panel-section-header'>
              <span style={{ color: 'var(--accent-emerald)', fontWeight: 700 }}>
                {tr('⚡ 交互实测控制台', '⚡ Interactive Test Console')}
              </span>
              <button
                type='button'
                data-testid='btn-exit-interactive-from-panel'
                className='mini-pill-btn active'
                onClick={() => setMode('design')}
              >
                {tr('← 返回设计编辑', '← Back to Design')}
              </button>
            </div>
            <div
              className='inspector-scroll'
              style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12 }}
            >
              <div
                style={{
                  padding: '9px 10px',
                  borderRadius: 8,
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.32)',
                  fontSize: 11.5,
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--accent-emerald)', marginBottom: 4 }}>
                  {tr(
                    '设计编辑已锁定 · 画布处于真实操作态',
                    'Design Editing Locked · Live Canvas Active',
                  )}
                </div>
                <div style={{ color: 'var(--text-secondary)' }}>
                  {tr(
                    '现在点击按钮、拨动开关、拖动滑条都会直接驱动 LVGL 模拟器与页面跳转，不会误选中图层或误改位置。',
                    'Clicking buttons, toggling switches, and dragging sliders now drive the LVGL simulator and screen transitions directly without accidental edits.',
                  )}
                </div>
              </div>

              <div className='inspector-group' style={{ margin: 0 }}>
                <div className='inspector-group-title'>
                  <span>
                    {tr('① 操作画布（验证触摸与跳转）', '① Interact with Canvas (Touch & Flows)')}
                  </span>
                  <span
                    style={{ fontFamily: 'Consolas, monospace', color: 'var(--accent-emerald)' }}
                  >
                    /{activeFlowState || activeScreenId}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type='button'
                      className={`mini-pill-btn ${localLiveWriteback ? 'active' : ''}`}
                      onClick={() => setLocalLiveWriteback((v) => !v)}
                    >
                      {tr('本地变量回写: ', 'Local Writeback: ')}
                      {localLiveWriteback ? tr('开', 'On') : tr('关', 'Off')}
                    </button>
                    <button
                      type='button'
                      data-testid='btn-interactive-open-sim-vars'
                      className='mini-pill-btn'
                      onClick={() => setRightTab('interaction')}
                    >
                      {tr('③ 切到配置区（改绑定/事件）→', '③ Open Config (Bindings/Events) →')}
                    </button>
                  </div>
                  {screenFlows[0]?.flow && (
                    <button
                      type='button'
                      className='studio-btn'
                      onClick={() => {
                        const f = screenFlows[0].flow;
                        const bridge = bridgeRef.current;
                        if (!bridge) return;
                        const gen = ++wasmSyncGenRef.current;
                        void bridge.startScreenFlow(f.id).then(async () => {
                          if (gen !== wasmSyncGenRef.current) return;
                          syncFlowScreenSelection(f.initial);
                          await replaySimVariablesOnScreen(bridge, bundleRef.current, f.initial);
                          if (gen !== wasmSyncGenRef.current) return;
                          const nextFrames = await bridge.queryFrames();
                          if (gen === wasmSyncGenRef.current) {
                            setFrames(nextFrames);
                          }
                        });
                      }}
                    >
                      {tr(
                        `回到流程起始页 (/${screenFlows[0].flow.initial})`,
                        `Back to Initial Screen (/${screenFlows[0].flow.initial})`,
                      )}
                    </button>
                  )}
                </div>
              </div>

              {allBindings.length > 0 &&
                (() => {
                  const grouped = new Map<
                    string,
                    { isBool: boolean; hasInteger: boolean; count: number }
                  >();
                  for (const b of allBindings) {
                    const prev = grouped.get(b.storeKey) ?? {
                      isBool: false,
                      hasInteger: false,
                      count: 0,
                    };
                    prev.count += 1;
                    if (isBooleanSimBindingField(b.fieldPath)) prev.isBool = true;
                    if (isIntegerSimBindingField(b.fieldPath)) prev.hasInteger = true;
                    grouped.set(b.storeKey, prev);
                  }
                  return (
                    <div
                      className='inspector-group'
                      data-testid='live-console-sim-push-panel'
                      style={{ margin: 0 }}
                    >
                      <div className='inspector-group-title'>
                        <span>
                          {tr(
                            '② 推送模拟值（仅测试，不改工程）',
                            '② Push Simulated Values (Preview Only)',
                          )}
                        </span>
                        {Object.keys(appliedSimVariables).length > 0 && (
                          <button
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => void handleResetAllSimVariables()}
                          >
                            {tr('重置模拟', 'Reset Sim')}
                          </button>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {Array.from(grouped.entries()).map(([storeKey, info]) => {
                          const curApplied = appliedSimVariables[storeKey]?.value;
                          const draft = simVariables[storeKey] ?? curApplied ?? '';
                          return (
                            <div key={storeKey} className='sim-var-row'>
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  fontSize: 10.5,
                                }}
                              >
                                <code style={{ color: 'var(--accent-primary)' }}>{storeKey}</code>
                                <span style={{ color: 'var(--text-muted)' }}>
                                  {curApplied !== undefined
                                    ? tr(`当前: ${curApplied}`, `Current: ${curApplied}`)
                                    : tr('未推送', 'Not pushed')}{' '}
                                  · {tr(`${info.count} 处`, `${info.count} ref(s)`)}
                                </span>
                              </div>
                              {info.isBool && !info.hasInteger ? (
                                <div className='mini-pill-group'>
                                  <button
                                    type='button'
                                    className={`mini-pill-btn ${curApplied === 'true' ? 'active' : ''}`}
                                    style={{ flex: 1 }}
                                    onClick={() => pushManualSimVariable(storeKey, 'true')}
                                  >
                                    {tr('推送 true (开)', 'Push true (On)')}
                                  </button>
                                  <button
                                    type='button'
                                    className={`mini-pill-btn ${curApplied === 'false' ? 'active' : ''}`}
                                    style={{ flex: 1 }}
                                    onClick={() => pushManualSimVariable(storeKey, 'false')}
                                  >
                                    {tr('推送 false (关)', 'Push false (Off)')}
                                  </button>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: 4 }}>
                                  <input
                                    className='prop-input'
                                    placeholder={tr('输入模拟值...', 'Enter simulated value...')}
                                    value={draft}
                                    onChange={(e) =>
                                      setSimVariables((prev) => ({
                                        ...prev,
                                        [storeKey]: e.target.value,
                                      }))
                                    }
                                  />
                                  <button
                                    type='button'
                                    className='mini-pill-btn active'
                                    onClick={() => pushManualSimVariable(storeKey, draft)}
                                  >
                                    {tr('推送', 'Push')}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

              <div className='inspector-group' style={{ margin: 0 }}>
                <div className='inspector-group-title'>
                  <span>
                    {tr(
                      `最近触发事件 (${liveEvents.length})`,
                      `Recent Events (${liveEvents.length})`,
                    )}
                  </span>
                </div>
                {liveEvents.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {tr(
                      '在左侧画布上点击按钮、拨动开关或拖动滑条即可看到实时事件与数值。',
                      'Click buttons, toggle switches, or drag sliders on the canvas to inspect live events and values.',
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {liveEvents.slice(0, 8).map((ev, i) => (
                      <div
                        key={`${ev.action}-${i}`}
                        style={{
                          fontSize: 10.5,
                          padding: '4px 6px',
                          borderRadius: 5,
                          background: 'var(--bg-elevated)',
                          border: '1px solid var(--border-subtle)',
                          fontFamily: 'Consolas, monospace',
                        }}
                      >
                        <strong style={{ color: 'var(--accent-primary)' }}>{ev.action}</strong>
                        {ev.flowTo ? ` → /${ev.flowTo}` : ''}
                        {ev.payload?.value !== undefined
                          ? ` (value=${String(ev.payload.value)})`
                          : ''}
                        {ev.payload?.checked !== undefined
                          ? ` (checked=${String(ev.payload.checked)})`
                          : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </aside>
        ) : (
          <RichInspector
            selectedPaths={selectedPaths}
            primarySelectedPath={primarySelectedPath}
            screenRootPath={screenRootPath}
            selectedTreeItem={selectedTreeItem}
            primarySelectedFrame={primarySelectedFrame}
            selectedParentFrame={selectedParentFrame}
            templates={templates}
            templateUsageCounts={templateUsageCounts}
            images={images}
            colorTokens={colorTokens}
            styleRefs={styleRefs}
            diagnostics={diagnostics}
            completeness={completeness}
            onCleanupOrphanedFlows={handleCleanupOrphanedFlows}
            kernelError={kernelError}
            overflowFrames={overflowFrames}
            overflowRepairsByPath={overflowRepairsByPath}
            onPreviewRepairBox={setRepairPreviewBox}
            onApplyOverflowRepair={handleApplyOverflowRepair}
            canvasResolution={sidecarMeta.canvasResolution}
            screens={screens}
            sidecarMeta={sidecarMeta}
            onWireNavigateToScreen={handleWireNavigateToScreen}
            onAlignGrid={handleAlignGrid}
            onApplyPresetFeedback={showUndoFeedback}
            onSelectNodeLocation={(screenId, nodePath) => {
              if (screenId && screenId !== activeScreenId) {
                void handleSwitchScreen(screenId).then(() => setSelectedPaths([nodePath]));
              } else {
                setSelectedPaths([nodePath]);
              }
            }}
            onRepairMissingConstant={(nodePath, badToken) => {
              commitScreenTransform(nodePath, (latest) =>
                repairMissingConstantRefInBundle(latest, nodePath, badToken, '#090E17'),
              );
              showUndoFeedback(
                tr(
                  `已将缺失常量 ${badToken} 替换为 #090E17`,
                  `Replaced missing constant ${badToken} with #090E17`,
                ),
              );
            }}
            onRepairNodeFontToZh={handleRepairNodeFontToZh}
            onRepairIncompatibleBindingField={handleRepairIncompatibleBindingField}
            onRepairAotBindingTypeConflict={handleRepairAotBindingTypeConflict}
            onBatchApplyColor={handleBatchApplyColor}
            onGroupSelected={handleGroupSelected}
            onHighlightLayoutRegion={setLayoutHighlight}
            onMutateSelectedNode={mutateSelectedNode}
            onFastSetBinding={(_path, key, val) => pushManualSimVariable(key, val)}
            onConvertLayoutMode={(targetPath, nextType, postMutator, customLabel) => {
              const modeLabel =
                nextType === 'flex'
                  ? tr('自动排队', 'Auto Flex')
                  : nextType === 'grid'
                    ? tr('网格排版', 'Grid Layout')
                    : tr('自由定位', 'Free Position');
              commitScreenTransform(
                targetPath,
                (latest) => {
                  const converted = convertContainerLayoutMode(
                    latest,
                    targetPath,
                    nextType,
                    frameByPath,
                    sidecarMeta.canvasResolution.density,
                  );
                  return postMutator
                    ? updateNodeInBundle(converted, targetPath, postMutator)
                    : converted;
                },
                undefined,
                {
                  label:
                    customLabel ??
                    tr(`切换排版为${modeLabel}`, `Switch layout to ${modeLabel}`),
                },
              );
              if (!customLabel) {
                showUndoFeedback(
                  tr(`已将容器切换为「${modeLabel}」`, `Switched container to "${modeLabel}"`),
                );
              }
            }}
            onAlignSelected={handleAlignSelected}
            onExtractTemplate={(p) => void handleExtractTemplate(p)}
            onUpdateTemplateOverride={handleUpdateTemplateOverride}
            onInspectorEditError={setKernelError}
            onResetTemplateOverride={handleResetTemplateOverride}
            onPushOverridesToTemplate={handlePushOverridesToTemplate}
            onUpdateTemplateMaster={handleUpdateTemplateMaster}
            onDetachTemplate={handleDetachTemplate}
            onDetachTemplateAndUnbind={handleDetachTemplateAndUnbind}
            onUploadImageAndBind={(f, targetPath) => void handleUploadImageFile(f, targetPath)}
            onResetToBenchmark={() => {
              if (workspaceEditsBlocked()) return;
              const reqSeq = ++switchRequestSeq.current;
              const fresh = createClimateHubBenchmarkBundle();
              void applyImportedBundle(fresh.bundle, fresh.meta, {
                requestSeq: reqSeq,
                nextProjectName: '智能温控中控',
                preferredScreenId: 'climate_hub',
                onCommit: () => {
                  workspaceGenRef.current += 1;
                  commitDetachedWorkspace(null);
                  setSelectedPaths(['/climate_hub/hero_climate_card']);
                },
              }).catch((err: unknown) =>
                setKernelError(err instanceof Error ? err.message : String(err)),
              );
            }}
            rightTab={rightTab}
            onChangeRightTab={setRightTab}
            interactionPanel={
              <InteractionInspector
                selectedPath={primarySelectedPath}
                screenRootPath={screenRootPath}
                selectedNode={selectedTreeItem?.node ?? null}
                selectedFrame={primarySelectedFrame}
                selectedParentLayout={selectedParentFrame?.layoutType ?? 'none'}
                screens={screens}
                flows={screenFlows}
                screenAnimations={screenAnimations}
                allBindings={allBindings}
                simVariables={simVariables}
                appliedSimVariables={appliedSimVariables}
                onDraftSimVariable={(k, v) => setSimVariables((prev) => ({ ...prev, [k]: v }))}
                onPushSimVariable={pushManualSimVariable}
                onResetSimVariable={(k) => void handleResetSimVariable(k)}
                onResetAllSimVariables={() => void handleResetAllSimVariables()}
                onRefreshAllSimVariables={() => void handleRefreshAllSimVariables()}
                screenLabels={screenLabels}
                onBindLabelToStoreKey={handleBindLabelToStoreKey}
                sidecarMeta={sidecarMeta}
                onSelectScreen={(sid) => void handleSwitchScreen(sid)}
                onSelectNodePath={(nodePath) => setSelectedPaths([nodePath])}
                onOpenFlowPanel={() => setLeftTab('flows')}
                onDetachTemplate={handleDetachTemplate}
                onMutateSelectedNode={(mut, label) => {
                  setStepWiredInteraction(true);
                  setStepWiredReason(label ? label.slice(0, 14) : bi('配置交互', 'Edit interaction'));
                  mutateSelectedNode(mut, label, undefined, false);
                }}
                onRenameEventAction={handleRenameEventAction}
                onRenameAnimationId={handleRenameAnimationId}
                usedActions={collectUsedActionsInBundle(bundle, sidecarMeta.canvasResolution)}
                onRemoveEvent={handleRemoveEvent}
                onWireNavigateToScreen={handleWireNavigateToScreen}
                onPlayAnimationPreview={(path, anim) => void handlePlayAnimationPreview(path, anim)}
                onPlayScreenEntrance={() => void handlePlayScreenEntrance()}
                onApplyScreenStagger={handleApplyScreenStagger}
                onFastSetBinding={(_path, key, val) => pushManualSimVariable(key, val)}
                onSetBindingFormat={handleSetBindingFormat}
                onWrapLabelWithUnit={handleWrapLabelWithUnit}
                onEnableLiveWriteback={handleEnableLiveWriteback}
                isInteractiveMode={mode === 'interactive'}
                onReturnToLiveConsole={() => setRightTab('design')}
              />
            }
          />
        )}
      </main>

      {simError && (
        <div className='sim-error metric-err'>
          <span role='alert' data-testid='sim-push-error'>
            {simError}
          </span>
          <button type='button' className='mini-pill-btn' onClick={() => setSimError('')}>
            {tr('关闭', 'Close')}
          </button>
        </div>
      )}

      {/* Bottom Telemetry & Kernel Status Bar */}
      <footer
        className='studio-statusbar'
        data-testid='studio-statusbar'
        data-kernel-state={kernelStatus}
      >
        <div>
          {kernelStatus === 'ready' && (
            <span className='metric-ok'>
              {tr('● LVGL 9.5 内核就绪 (FreeType)', '● LVGL 9.5 Kernel Ready (FreeType)')}
            </span>
          )}
          {kernelStatus === 'booting' && (
            <span className='metric-warn'>
              {tr('◌ 正在加载 LVGL WASM 内核…', '◌ Loading LVGL WASM kernel…')}
            </span>
          )}
          {kernelStatus === 'error' && (
            <span className='metric-err'>
              {tr('✕ 内核错误: ', '✕ Kernel Error: ')}
              {kernelError}
            </span>
          )}
          {kernelError && kernelStatus === 'ready' && (
            <span className='metric-warn' style={{ marginLeft: 12 }}>
              ⚠ {kernelError}
            </span>
          )}
          {createdProjectNotice && (
            <span role='status' style={{ marginLeft: 12 }}>
              {createdProjectNotice}
            </span>
          )}
        </div>

        <div className='metric-pills'>
          {historyIndex > 0 && (
            <span
              data-testid='statusbar-undo-hint'
              style={{
                color: 'var(--accent-primary)',
                maxWidth: 260,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={tr(
                `按 Ctrl+Z 将撤销：${pick(history[historyIndex].label)}`,
                `Press Ctrl+Z to undo: ${pick(history[historyIndex].label)}`,
              )}
            >
              {tr('可撤销: ', 'Undo: ')}
              {pick(history[historyIndex].label)}
            </span>
          )}
          <span>
            {tr('缩放', 'Zoom')}: {Math.round(viewport.zoom * 100)}%
          </span>
          <span>
            {tr('初始化', 'Init')}: {metrics.initMs}ms
          </span>
          <span>
            {tr('加载', 'Load')}: {metrics.lastLoadMs}ms
          </span>
          <span>
            {tr('更新', 'Update')}: {metrics.lastUpdateMs}ms
          </span>
          <span>
            {tr('布局', 'Frames')}: {metrics.lastFrameQueryMs}ms
          </span>
        </div>
      </footer>

      {/* Lossless JSON UI Import Modal (ZIP / Directory / JSON) */}
      {importModalOpen && (
        <div className='modal-backdrop' onClick={() => setImportModalOpen(false)}>
          <div className='modal-card' onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{tr('打开已有工程', 'Open Existing Project')}</strong>
              <span style={{ fontSize: 11, color: '#94a3b8' }}>
                {tr(
                  '选择目录、ZIP 或 JSON，切换前会备份当前工程。',
                  'Pick a directory, ZIP, or JSON. Current project is backed up before switching.',
                )}
              </span>
            </div>

            <div
              role='tablist'
              aria-label={tr('导入方式', 'Import method')}
              className='project-location-actions'
            >
              {(['directory', 'zip', 'json'] as const).map((mode) => (
                <button
                  key={mode}
                  type='button'
                  role='tab'
                  aria-selected={importMode === mode}
                  aria-controls={`import-panel-${mode}`}
                  data-testid={`import-tab-${mode}`}
                  className={`studio-btn ${importMode === mode ? 'active' : ''}`}
                  onClick={() => {
                    setImportMode(mode);
                    setImportError('');
                  }}
                >
                  {mode === 'directory'
                    ? tr('打开目录', 'Open Directory')
                    : mode === 'zip'
                      ? tr('导入 ZIP', 'Import ZIP')
                      : tr('粘贴 JSON', 'Paste JSON')}
                </button>
              ))}
            </div>
            <div id='import-panel-directory' role='tabpanel' hidden={importMode !== 'directory'}>
              <p style={{ fontSize: 12 }}>
                {tr(
                  '打开完整工程目录后，修改会自动保存到该目录。Runtime 资源会以只读方式打开。',
                  'Opening a full project directory enables auto-save to disk. Runtime assets open read-only.',
                )}
              </p>
              {localFsStatus.available && (
                <div
                  style={{
                    display: 'flex',
                    gap: 6,
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    padding: '8px 10px',
                    borderRadius: 7,
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    background: 'rgba(56, 189, 248, 0.06)',
                  }}
                >
                  <input
                    type='text'
                    data-testid='input-open-local-dir'
                    className='prop-input'
                    style={{
                      flex: 1,
                      minWidth: 220,
                      fontFamily: 'Consolas, monospace',
                      fontSize: 11,
                    }}
                    placeholder={tr(
                      '输入本地工程目录路径，或点右侧选择文件夹',
                      'Enter a local project folder path, or pick one on the right',
                    )}
                    value={openDirPathInput}
                    onChange={(e) => setOpenDirPathInput(e.target.value)}
                  />
                  <button
                    type='button'
                    data-testid='btn-pick-open-local-dir'
                    className='studio-btn'
                    onClick={() => void handleOpenLocalDirectory()}
                  >
                    <FolderUp size={13} /> {tr('选择目录并打开', 'Pick Folder & Open')}
                  </button>
                  <button
                    type='button'
                    data-testid='btn-confirm-open-local-dir'
                    className='studio-btn active'
                    disabled={!openDirPathInput.trim()}
                    onClick={() => void handleOpenLocalDirectory(openDirPathInput)}
                  >
                    {tr('打开路径', 'Open Path')}
                  </button>
                </div>
              )}
              {!localFsStatus.available && (
                <button
                  type='button'
                  data-testid='btn-import-dir'
                  className='studio-btn'
                  onClick={() => dirUploadRef.current?.click()}
                >
                  <FolderUp size={13} /> {tr('导入本地目录副本', 'Import Local Directory Copy')}
                </button>
              )}
            </div>
            <div id='import-panel-zip' role='tabpanel' hidden={importMode !== 'zip'}>
              <p style={{ fontSize: 12 }}>
                {tr(
                  'ZIP 会导入为独立副本，不会自动写回之前的工程目录。导入后请选择保存位置。',
                  'ZIP imports as a detached copy and will not overwrite your previous directory. Pick a save location afterward.',
                )}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type='button'
                  data-testid='btn-import-zip'
                  className='studio-btn active'
                  onClick={() => zipUploadRef.current?.click()}
                >
                  <Package size={13} /> {tr('导入 .zip 工程/资源包', 'Import .zip Project / Bundle')}
                </button>
                <button
                  type='button'
                  className='studio-btn'
                  onClick={() => handleExportZip('full-studio')}
                  title={tr(
                    '下载包含编辑元数据、画布分辨率和参考线的完整工程存档',
                    'Download a full project archive including editor metadata, resolution, and guides',
                  )}
                >
                  <FolderDown size={13} />{' '}
                  {tr('导入前备份当前工程 (.zip)', 'Backup Current Project (.zip)')}
                </button>
                <input
                  ref={zipUploadRef}
                  data-testid='input-import-zip'
                  type='file'
                  accept='.zip,application/zip'
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleImportZipFile(file);
                    e.currentTarget.value = '';
                  }}
                />
                <input
                  ref={dirUploadRef}
                  type='file'
                  webkitdirectory=''
                  multiple
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      void handleImportDirectoryFiles(e.target.files);
                    }
                    e.currentTarget.value = '';
                  }}
                />
              </div>
            </div>
            <div id='import-panel-json' role='tabpanel' hidden={importMode !== 'json'}>
              <p style={{ fontSize: 12 }}>
                {tr(
                  '粘贴 Figma、AI 或其他工具导出的 Brookesia JSON。',
                  'Paste Brookesia JSON exported from Figma, AI, or other tools.',
                )}
              </p>
              <textarea
                className='json-textarea'
                data-testid='input-import-json'
                placeholder={tr('在此粘贴要导入的 JSON', 'Paste JSON to import here')}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
              />
            </div>
            {importError && (
              <div className='metric-err' style={{ fontSize: 12 }}>
                {importError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {lastBackup && (
                <button
                  type='button'
                  className='studio-btn'
                  style={{ marginRight: 'auto' }}
                  onClick={() => void handleRestoreLastBackup()}
                >
                  {tr(
                    `↩ 恢复上次备份 (${lastBackup.projectName})`,
                    `↩ Restore Last Backup (${lastBackup.projectName})`,
                  )}
                </button>
              )}
              <button
                type='button'
                className='studio-btn'
                onClick={() => setImportModalOpen(false)}
              >
                {tr('取消', 'Cancel')}
              </button>
              {importMode === 'json' && (
                <button
                  type='button'
                  className='studio-btn active'
                  disabled={!importText.trim()}
                  onClick={handleConfirmImport}
                >
                  {tr('解析文本并载入画布', 'Parse & Load onto Canvas')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Standard Directory / ZIP Export Modal (V1 0.1.1 Contract Boundary) */}
      <ProjectLocationDialog
        open={projectLocationOpen}
        projectName={projectName}
        workspaceGeneration={renderedWorkspaceGeneration}
        dirPath={linkedLocalDir?.dirPath}
        runtimeSource={importedRuntimeSourceDir}
        savedAt={saveState.savedAt}
        saveStatus={saveState.status}
        localFsAvailable={localFsStatus.available}
        savePath={saveFullDirInput}
        notice={exportNotice}
        onSavePathChange={setSaveFullDirInput}
        onPickDirectory={(isCurrent) =>
          handlePickLocalDirectory(tr('选择工程保存目录', 'Choose Project Save Directory'), {
            canCommit: () =>
              isCurrent() &&
              renderedWorkspaceGeneration === workspaceGenRef.current &&
              renderedWorkspaceRequest === switchRequestSeq.current,
          })
        }
        onSave={() => handleSaveToLocalDirectory('full-studio', saveFullDirInput)}
        onExportBackup={() => {
          setProjectLocationOpen(false);
          setExportNotice(null);
          setExportModalOpen(true);
        }}
        onClose={() => setProjectLocationOpen(false)}
      />
      {exportModalOpen && (
        <div className='modal-backdrop' onClick={() => setExportModalOpen(false)}>
          <div className='modal-card' onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{tr('导出 JSON UI 0.1.1 资源包', 'Export JSON UI 0.1.1 Bundle')}</strong>
              {(() => {
                const blockerDiags = diagnostics.filter((d) => d.severity === 'error');
                const compatWarnings = diagnostics.filter((d) => d.severity === 'warning');
                const blockerCount = blockerDiags.length + (kernelError ? 1 : 0);
                const totalIssues = blockerCount + compatWarnings.length + overflowFrames.length;
                const parts: string[] = [];
                if (blockerCount > 0)
                  parts.push(tr(`${blockerCount} 结构错误`, `${blockerCount} structural error(s)`));
                if (compatWarnings.length > 0)
                  parts.push(
                    tr(
                      `${compatWarnings.length} 兼容性警告`,
                      `${compatWarnings.length} compatibility warning(s)`,
                    ),
                  );
                if (overflowFrames.length > 0)
                  parts.push(
                    tr(
                      `${overflowFrames.length} 画布越界/裁切`,
                      `${overflowFrames.length} overflow / clipping`,
                    ),
                  );
                return (
                  <span
                    data-testid='export-diagnostics-summary'
                    style={{
                      fontSize: 11,
                      color: blockerCount > 0 ? '#f87171' : totalIssues > 0 ? '#fbbf24' : '#34d399',
                    }}
                  >
                    {tr('交付检查：', 'Delivery check: ')}
                    {totalIssues === 0
                      ? tr(
                          '0 错误 · 0 警告（结构、兼容与画布边界均通过）',
                          '0 errors · 0 warnings (structure, compatibility & bounds passed)',
                        )
                      : parts.join(' · ')}
                  </span>
                );
              })()}
            </div>

            {(() => {
              const blockerDiags = diagnostics.filter((d) => d.severity === 'error');
              const compatWarnings = diagnostics.filter((d) => d.severity === 'warning');
              const hasAny =
                blockerDiags.length > 0 ||
                Boolean(kernelError) ||
                compatWarnings.length > 0 ||
                overflowFrames.length > 0;
              if (!hasAny) return null;
              return (
                <div className='export-warning-list' data-testid='export-warning-list'>
                  <div
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      marginBottom: 6,
                      lineHeight: 1.45,
                    }}
                  >
                    {tr('说明：', 'Legend: ')}
                    <strong>{tr('[结构错误]', '[Structural Error]')}</strong>{' '}
                    {tr('会阻止固件解析；', 'blocks firmware parsing; ')}
                    <strong>{tr('[兼容性]', '[Compatibility]')}</strong>{' '}
                    {tr(
                      '指缺字、无效绑定字段或固件限制等配置风险；',
                      'flags missing glyphs, invalid binding fields, or firmware limits; ',
                    )}
                    <strong>{tr('[越界/裁切]', '[Overflow]')}</strong>{' '}
                    {tr(
                      '指控件超出父容器或屏幕边界。',
                      'flags widgets extending past parent or screen bounds.',
                    )}
                  </div>
                  {kernelError && (
                    <div className='export-warning-item is-error'>
                      <span className='export-warn-tag is-error'>
                        {tr('结构错误', 'Structural Error')}
                      </span>
                      <span style={{ flex: 1 }}>{kernelError}</span>
                    </div>
                  )}
                  {[...blockerDiags, ...compatWarnings].map((d, idx) => {
                    const isErr = d.severity === 'error';
                    const targetScreen =
                      d.screenId ?? d.nodePath?.split('/').filter(Boolean)[0] ?? '';
                    return (
                      <div
                        key={`exp-diag-${idx}`}
                        data-testid={`export-warning-item-${idx}`}
                        className={`export-warning-item ${isErr ? 'is-error' : 'is-warn'}`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            width: '100%',
                          }}
                        >
                          <div
                            style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                          >
                            <span className={`export-warn-tag ${isErr ? 'is-error' : 'is-warn'}`}>
                              {isErr
                                ? tr('结构错误', 'Structural Error')
                                : tr('兼容性', 'Compatibility')}
                            </span>
                            <code
                              style={{
                                fontSize: 10.5,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {d.nodePath || d.path}
                            </code>
                          </div>
                          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                            {d.fixKind === 'switch-to-zh-font' && d.nodePath && (
                              <button
                                type='button'
                                className='mini-pill-btn active'
                                onClick={() => handleRepairNodeFontToZh(d.nodePath!)}
                              >
                                {tr('一键切 Noto', 'Switch to Noto')}
                              </button>
                            )}
                            {d.fixKind === 'fix-binding-field' && d.nodePath && d.fixToken && (
                              <button
                                type='button'
                                className='mini-pill-btn active'
                                onClick={() =>
                                  handleRepairIncompatibleBindingField(d.nodePath!, d.fixToken!)
                                }
                              >
                                {tr('一键修绑定', 'Fix Binding')}
                              </button>
                            )}
                            {d.fixKind === 'split-aot-binding-key' && d.nodePath && d.fixToken && (
                              <button
                                type='button'
                                data-testid={`btn-export-fix-aot-key-${idx}`}
                                className='mini-pill-btn active'
                                onClick={() =>
                                  handleRepairAotBindingTypeConflict(d.nodePath!, d.fixToken!)
                                }
                              >
                                {tr('拆分为文字键 (AOT)', 'Split Text Key (AOT)')}
                              </button>
                            )}
                            {d.nodePath && (
                              <button
                                type='button'
                                data-testid={`btn-export-locate-${idx}`}
                                className='mini-pill-btn'
                                onClick={() => {
                                  setExportModalOpen(false);
                                  setMode('design');
                                  if (targetScreen && targetScreen !== activeScreenId) {
                                    void handleSwitchScreen(targetScreen).then(() =>
                                      setSelectedPaths([d.nodePath!]),
                                    );
                                  } else {
                                    setSelectedPaths([d.nodePath!]);
                                  }
                                }}
                              >
                                {tr('定位节点', 'Locate')}
                              </button>
                            )}
                          </div>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                          {d.message}
                        </div>
                      </div>
                    );
                  })}
                  {overflowFrames.map((ov, idx) => {
                    const ovScreen = ov.path.split('/').filter(Boolean)[0] ?? '';
                    const dirParts: string[] = [];
                    if (ov.overflowRight > 0)
                      dirParts.push(tr(`右超 ${ov.overflowRight}px`, `right +${ov.overflowRight}px`));
                    if (ov.overflowBottom > 0)
                      dirParts.push(
                        tr(`下超 ${ov.overflowBottom}px`, `bottom +${ov.overflowBottom}px`),
                      );
                    if (ov.overflowLeft > 0)
                      dirParts.push(tr(`左超 ${ov.overflowLeft}px`, `left +${ov.overflowLeft}px`));
                    if (ov.overflowTop > 0)
                      dirParts.push(tr(`上超 ${ov.overflowTop}px`, `top +${ov.overflowTop}px`));
                    return (
                      <div
                        key={`exp-ov-${idx}`}
                        className='export-warning-item is-warn'
                        data-testid={`export-overflow-item-${idx}`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            width: '100%',
                          }}
                        >
                          <div
                            style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                          >
                            <span className='export-warn-tag is-overflow'>
                              {tr('越界/裁切', 'Overflow')}
                            </span>
                            <code style={{ fontSize: 10.5 }}>{ov.path}</code>
                          </div>
                          <button
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => {
                              setExportModalOpen(false);
                              setMode('design');
                              if (ovScreen && ovScreen !== activeScreenId) {
                                void handleSwitchScreen(ovScreen).then(() =>
                                  setSelectedPaths([ov.path]),
                                );
                              } else {
                                setSelectedPaths([ov.path]);
                              }
                            }}
                          >
                            {tr('定位节点', 'Locate')}
                          </button>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                          {tr(
                            `控件超出边界（${dirParts.join('，')}），设备端可能被裁切`,
                            `Widget overflows bounds (${dirParts.join(', ')}) and may be clipped on device`,
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
            {sidecarMeta.bindingFormats && Object.keys(sidecarMeta.bindingFormats).length > 0 && (
              <div
                style={{
                  fontSize: 10.5,
                  color: 'var(--text-muted)',
                  background: 'var(--bg-elevated)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                  padding: '6px 8px',
                  lineHeight: 1.45,
                }}
              >
                {tr(
                  `提示：当前工程有 ${Object.keys(sidecarMeta.bindingFormats).length} 处单位前后缀格式（如 % / °C），保存在完整工程 ZIP 的 `,
                  `Note: This project has ${Object.keys(sidecarMeta.bindingFormats).length} prefix/suffix unit format(s) (e.g. % / °C) stored in `,
                )}
                <code>studio.meta.json</code>{' '}
                {tr(
                  '中供本地预览；Runtime ZIP 仅导出标准 0.1.1 JSON（真机如需零代码带单位，请在绑定卡点「拆成 数值+单位 行」）。',
                  'for local preview; Runtime ZIP exports standard 0.1.1 JSON only (use "Split into Value + Unit Row" in the binding card for zero-code units on device).',
                )}
              </div>
            )}

            {localFsStatus.available && (
              <div
                style={{
                  display: 'flex',
                  gap: 6,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 7,
                  border: '1px solid rgba(52, 211, 153, 0.25)',
                  background: 'rgba(16, 185, 129, 0.06)',
                  fontSize: 11.5,
                }}
              >
                <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  {tr('本地工程目录：', 'Local Project Folder:')}
                </span>
                <input
                  type='text'
                  data-testid='input-save-local-dir'
                  className='prop-input'
                  style={{
                    flex: 1,
                    minWidth: 200,
                    fontFamily: 'Consolas, monospace',
                    fontSize: 11,
                  }}
                  placeholder={
                    localFsStatus.defaultRootDir
                      ? tr(
                          `例如 ${localFsStatus.defaultRootDir}`,
                          `e.g. ${localFsStatus.defaultRootDir}`,
                        )
                      : tr('输入或选择工程保存目录', 'Enter or pick a project save folder')
                  }
                  value={saveFullDirInput}
                  onChange={(e) => setSaveFullDirInput(e.target.value)}
                />
                <button
                  type='button'
                  data-testid='btn-pick-save-local-dir'
                  className='studio-btn'
                  onClick={() => {
                    void handlePickLocalDirectory(
                      tr('选择完整工程本地保存目录', 'Choose Full Project Save Directory'),
                      {
                        defaultPath: saveFullDirInput || localFsStatus.defaultRootDir,
                      },
                    ).then((picked) => {
                      if (picked) {
                        setSaveFullDirInput(picked);
                        void handleSaveToLocalDirectory('full-studio', picked);
                      }
                    });
                  }}
                >
                  {tr('选择目录', 'Pick Folder')}
                </button>
                <button
                  type='button'
                  data-testid='btn-save-dir-full'
                  className='studio-btn active'
                  disabled={!saveFullDirInput.trim()}
                  onClick={() => void handleSaveToLocalDirectory('full-studio', saveFullDirInput)}
                >
                  {tr('保存完整工程到此目录', 'Save Full Project Here')}
                </button>
              </div>
            )}

            {localFsStatus.available && (
              <div
                style={{
                  display: 'flex',
                  gap: 6,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 7,
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  background: 'rgba(56, 189, 248, 0.06)',
                  fontSize: 11.5,
                }}
              >
                <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  {tr('Runtime 衍生产物目录：', 'Runtime Output Folder:')}
                </span>
                <input
                  type='text'
                  data-testid='input-export-runtime-dir'
                  className='prop-input'
                  style={{
                    flex: 1,
                    minWidth: 200,
                    fontFamily: 'Consolas, monospace',
                    fontSize: 11,
                  }}
                  placeholder={tr(
                    '输入独立的 Runtime 输出目录（不可与完整工程根目录相同）',
                    'Enter a separate Runtime output folder (must differ from project root)',
                  )}
                  value={runtimeExportDirInput}
                  onChange={(e) => setRuntimeExportDirInput(e.target.value)}
                />
                <button
                  type='button'
                  data-testid='btn-pick-export-runtime-dir'
                  className='studio-btn'
                  onClick={() => {
                    void handlePickLocalDirectory(
                      tr(
                        '另选一个独立的 Runtime 衍生产物输出目录（不可为当前完整工程根目录）',
                        'Choose a separate Runtime output directory (must not be the project root)',
                      ),
                      { defaultPath: runtimeExportDirInput || localFsStatus.defaultRootDir },
                    ).then((picked) => {
                      if (picked) {
                        setRuntimeExportDirInput(picked);
                        void handleSaveToLocalDirectory('runtime-only', picked);
                      }
                    });
                  }}
                >
                  {tr('选择目录', 'Pick Folder')}
                </button>
                <button
                  type='button'
                  data-testid='btn-confirm-export-runtime-dir'
                  className='studio-btn active'
                  disabled={!runtimeExportDirInput.trim()}
                  onClick={() =>
                    void handleSaveToLocalDirectory('runtime-only', runtimeExportDirInput)
                  }
                >
                  {tr('导出 Runtime 到此目录', 'Export Runtime Here')}
                </button>
                <span style={{ flexBasis: '100%', color: 'var(--text-secondary)' }}>
                  {tr('目录管理清单 ', 'Directory manifest ')}
                  <code>.brookesia-studio-files.json</code>{' '}
                  {tr(
                    '用于后续更新和过期资源清理，写入结果会单独列出该文件。',
                    'tracks managed files for future updates and cleanup; it is listed separately in write results.',
                  )}
                </span>
              </div>
            )}

            <div className='export-option-grid'>
              <button
                type='button'
                data-testid='btn-export-full-zip'
                className='export-option-card'
                onClick={() => handleExportZip('full-studio')}
              >
                <strong>
                  <Package size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {tr('完整工程 ZIP（默认保存与交接物）', 'Full Project ZIP (Default Backup & Handoff)')}
                </strong>
                <span>
                  {tr(
                    '包含 runtime/ 与 studio.meta.json（画布分辨率、参考线、单位格式与编辑器状态），适合团队交接、归档与继续编辑。',
                    'Includes runtime/ and studio.meta.json (canvas resolution, guides, unit formats, and editor state) for archiving and collaboration.',
                  )}
                </span>
              </button>

              <button
                type='button'
                data-testid='btn-export-runtime-zip'
                className='export-option-card'
                onClick={() => handleExportZip('runtime-only')}
              >
                <strong>
                  <Package size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {tr(
                    'Runtime ZIP（固件 / 代码生成器衍生产物）',
                    'Runtime ZIP (Firmware / Codegen Deliverable)',
                  )}
                </strong>
                <span>
                  {tr('仅作交付给 esp-brookesia 固件或 ', 'For esp-brookesia firmware or ')}
                  <code>jsonui_codegen</code>
                  {tr(
                    ' 自动转 LVGL C & CMake 的衍生产物（根目录平铺 root.json，不含编辑元数据）。',
                    ' to generate LVGL C & CMake (flat root.json at archive root, without editor metadata).',
                  )}
                </span>
              </button>

              <button
                type='button'
                data-testid='btn-export-dir-runtime'
                className='export-option-card'
                onClick={() =>
                  localFsStatus.available
                    ? void handleSaveToLocalDirectory(
                        'runtime-only',
                        runtimeExportDirInput.trim() || undefined,
                      )
                    : void handleExportToLocalDirectory('runtime-only')
                }
              >
                <strong>
                  <FolderDown size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {tr('另选目录导出 Runtime 衍生产物', 'Export Runtime to Separate Folder')}
                </strong>
                <span>
                  {tr(
                    '另选一个独立目录输出 root.json 与各子目录（不含 studio.meta.json，不会写入当前完整工程根目录）。',
                    'Writes root.json and assets to a separate directory (omits studio.meta.json and never writes to the full project root).',
                  )}
                </span>
              </button>

              <button
                type='button'
                data-testid='btn-export-bundle-json'
                className='export-option-card'
                onClick={handleExportBundleJson}
              >
                <strong>
                  <Download size={13} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {tr('单文件 JSON Bundle（.bundle.json）', 'Single-File JSON Bundle (.bundle.json)')}
                </strong>
                <span>
                  {tr(
                    '导出兼容单文件 JSON（内含 base64 二进制资源与 studioMeta）。',
                    'Exports a compatible single-file JSON containing base64 binary assets and studioMeta.',
                  )}
                </span>
              </button>
            </div>

            {(() => {
              const sanitizeSlug = (raw: string) =>
                raw
                  .toLowerCase()
                  .replace(/[^a-z0-9_]+/g, '_')
                  .replace(/^_+|_+$/g, '');
              const appSlug =
                sanitizeSlug(projectName) || sanitizeSlug(activeScreenId) || 'my_ui_app';
              const rawRes = sidecarMeta.canvasResolution;
              const safeW =
                typeof rawRes.width === 'number' &&
                Number.isFinite(rawRes.width) &&
                rawRes.width > 0
                  ? Math.round(rawRes.width)
                  : 480;
              const safeH =
                typeof rawRes.height === 'number' &&
                Number.isFinite(rawRes.height) &&
                rawRes.height > 0
                  ? Math.round(rawRes.height)
                  : 480;
              const safeD =
                typeof rawRes.density === 'number' &&
                Number.isFinite(rawRes.density) &&
                rawRes.density > 0
                  ? String(rawRes.density)
                  : '1.0';
              const aotCmd = `PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen export --doc './runtime/root.json' --out 'build/export/${appSlug}' --name '${appSlug}' --board '${exportTargetBoard}' --env 'width=${safeW},height=${safeH},density=${safeD},font_scale=1.0,language=zh_CN,theme=default'`;
              return (
                <div
                  data-testid='export-aot-command-box'
                  style={{
                    padding: '9px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-app)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    fontSize: 11,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {tr(
                        '下一步：交给 esp-brookesia 转 C 并生成 CMake',
                        'Next: Generate LVGL C & CMake with esp-brookesia',
                      )}
                    </strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <select
                        data-testid='select-export-target-board'
                        className='prop-select'
                        value={exportTargetBoard}
                        onChange={(e) => {
                          const nextBoard = e.target.value as ExportTargetBoardId;
                          setSidecarMeta((prev) => ({ ...prev, targetBoard: nextBoard }));
                          setAotCopyStatus('idle');
                        }}
                      >
                        <option value='esp32_p4x_function_ev'>ESP32-P4X Function EV</option>
                        <option value='esp32_s31_korvo1'>ESP32-S31 Korvo1</option>
                        <option value='esp32_s3_korvo2_v3'>ESP32-S3 Korvo2 v3</option>
                      </select>
                      <button
                        type='button'
                        data-testid='btn-copy-aot-command'
                        className='mini-pill-btn active'
                        onClick={() => {
                          const cb = navigator.clipboard;
                          if (!cb?.writeText) {
                            setAotCopyStatus('failed');
                            return;
                          }
                          void cb
                            .writeText(aotCmd)
                            .then(() => {
                              setAotCopyStatus('copied');
                              window.setTimeout(() => setAotCopyStatus('idle'), 2200);
                            })
                            .catch(() => {
                              setAotCopyStatus('failed');
                            });
                        }}
                      >
                        {aotCopyStatus === 'copied'
                          ? tr('✓ 已复制命令', '✓ Command Copied')
                          : aotCopyStatus === 'failed'
                            ? tr('复制失败，请手动复制', 'Copy failed, copy manually')
                            : tr('复制转 C 命令', 'Copy Codegen Command')}
                      </button>
                    </div>
                  </div>
                  <pre
                    data-testid='export-aot-command-preview'
                    style={{
                      margin: 0,
                      padding: '7px 8px',
                      borderRadius: 6,
                      background: 'var(--bg-panel-elevated)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 10.5,
                      fontFamily: 'Consolas, monospace',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    {aotCmd}
                  </pre>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                    {tr('下载上方 Runtime ZIP 并解压后，将 ', 'Download and extract Runtime ZIP above, replace ')}
                    <code>./runtime/root.json</code>{' '}
                    {tr('替换为实际解压路径，在 ', 'with the extracted path, and run this command at the root of ')}
                    <code>esp-brookesia</code>{' '}
                    {tr(
                      '仓库根目录执行该命令即可自动生成原生 LVGL C 代码、',
                      'to generate native LVGL C code, ',
                    )}
                    <code>file_list_gen.cmake</code>{' '}
                    {tr(
                      '与 ESP-IDF 工程；业务逻辑请写在生成的 ',
                      'and an ESP-IDF project. Put custom business logic in ',
                    )}
                    <code>user/app_hooks.cpp</code>{' '}
                    {tr('中，后续重导 UI（', '; subsequent UI re-exports (')}
                    <code>--force</code>
                    {tr('）不会覆盖业务代码。', ') will not overwrite it.')}
                  </div>
                </div>
              );
            })()}

            {exportNotice && (
              <div
                data-testid='export-notice'
                role={exportNotice.kind === 'error' ? 'alert' : 'status'}
                className={
                  exportNotice.kind === 'error'
                    ? 'metric-err'
                    : exportNotice.kind === 'success'
                      ? 'metric-ok'
                      : undefined
                }
                style={{ fontSize: 12, padding: '4px 2px' }}
              >
                {exportNotice.kind === 'success' ? '✓ ' : ''}
                {exportNotice.message}
              </div>
            )}

            <div className='export-howto-box'>
              <strong>{tr('导出后如何使用？', 'How to use exported files')}</strong>
              <div>
                {tr(
                  '1. 直接运行或生成 C 代码：选择「Runtime ZIP」或「写入本地目录」，以里面的 ',
                  '1. Firmware / C codegen: pick "Runtime ZIP" or "Export Runtime to Separate Folder" and pass ',
                )}
                <code>root.json</code>{' '}
                {tr('作为入口交给代码生成器或模拟器。', 'to jsonui_codegen or the simulator.')}
              </div>
              <div>
                {tr(
                  '2. 团队协作与继续编辑：选择「完整工程 ZIP」，下次点顶部「导入 → 选择 .zip」即可还原画布、分辨率和参考线。',
                  '2. Collaboration & archiving: pick "Full Project ZIP" and reopen via top-bar Import → Import ZIP to restore canvas, resolution, and guides.',
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type='button'
                className='studio-btn'
                onClick={() => setExportModalOpen(false)}
              >
                {tr('关闭', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Resolution Dialog */}
      {showCustomResolutionModal && (
        <div className='modal-backdrop' onClick={() => setShowCustomResolutionModal(false)}>
          <div className='modal-card' style={{ width: 360 }} onClick={(e) => e.stopPropagation()}>
            <strong>{tr('自定义设备屏幕分辨率', 'Custom Device Screen Resolution')}</strong>
            <div style={{ fontSize: 11.5, color: '#94a3b8', lineHeight: 1.45 }}>
              {tr(
                '整个工程的所有页面共用同一个屏幕分辨率；切换尺寸后，固定宽高的控件不会自动缩放，越界控件会在画布和检查面板中提示。',
                'All screens in this project share one screen resolution. Fixed-size widgets do not auto-scale; overflowing widgets are highlighted on canvas and in diagnostics.',
              )}
            </div>
            <div className='prop-grid'>
              <span className='prop-label'>{tr('宽度 (px)', 'Width (px)')}</span>
              <input
                type='number'
                min={120}
                max={2048}
                className='prop-input'
                value={customWidthDraft}
                onChange={(e) => setCustomWidthDraft(e.target.value)}
              />
              <span className='prop-label'>{tr('高度 (px)', 'Height (px)')}</span>
              <input
                type='number'
                min={120}
                max={2048}
                className='prop-input'
                value={customHeightDraft}
                onChange={(e) => setCustomHeightDraft(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type='button'
                className='studio-btn'
                onClick={() => setShowCustomResolutionModal(false)}
              >
                {tr('取消', 'Cancel')}
              </button>
              <button
                type='button'
                className='studio-btn active'
                onClick={() => {
                  const w = Number(customWidthDraft) || 480;
                  const h = Number(customHeightDraft) || 480;
                  setShowCustomResolutionModal(false);
                  void handleChangeResolution(w, h, sidecarMeta.screenShape ?? 'rect');
                }}
              >
                {tr('应用分辨率', 'Apply Resolution')}
              </button>
            </div>
          </div>
        </div>
      )}

      <StarterTemplatesModal
        open={starterModalOpen}
        initialIntent={starterModalIntent}
        onClose={() => {
          setStarterModalOpen(false);
          setStarterModalIntent('default');
        }}
        onSelectTemplate={(preset, dir, options) =>
          void handleSelectStarterTemplate(preset, dir, options)
        }
        onCreateBlankCustom={(w, h, shape, dir) =>
          void handleCreateCustomBlankProject(w, h, shape, dir)
        }
        hasBackup={Boolean(lastBackup)}
        backupProjectName={lastBackup?.projectName}
        onRestoreBackup={() => void handleRestoreLastBackup()}
        localFsAvailable={localFsStatus.available}
        defaultRootDir={localFsStatus.defaultRootDir}
        onPickDirectory={handlePickLocalDirectory}
        onOpenExistingDirectory={() => {
          setImportError('');
          if (localFsStatus.available) {
            void handleOpenLocalDirectory();
          } else {
            setImportMode('directory');
            setImportModalOpen(true);
          }
        }}
        onOpenExistingZip={() => {
          setImportText('');
          setImportMode('zip');
          setImportError('');
          setImportModalOpen(true);
        }}
      />

      <StudioContextMenu
        menu={contextMenu}
        isRootScreen={ctxIsRoot}
        canUngroup={ctxCanUngroup}
        canExtractTemplate={ctxCanExtractTemplate}
        hasClipboard={clipboardNodes.length > 0}
        isLocked={ctxIsLocked}
        isHidden={ctxIsHidden}
        onClose={() => setContextMenu(null)}
        onGroup={handleGroupSelected}
        onUngroup={handleUngroupSelected}
        onCopy={handleCopySelected}
        onPaste={handlePasteNodes}
        onDuplicate={handleDuplicateSelected}
        onStartRename={() => {
          if (ctxTargetPath && !ctxIsRoot) {
            setLeftTab('layers');
            setRenameError('');
            setRenamingPath(ctxTargetPath);
          }
        }}
        onToggleLock={() => {
          if (ctxTargetPath && !ctxIsRoot) handleToggleLock(ctxTargetPath);
        }}
        onToggleHidden={() => {
          if (ctxTargetPath && !ctxIsRoot) void handleToggleHidden(ctxTargetPath);
        }}
        onBringToFront={() => handleReorderZIndex('front')}
        onSendToBack={() => handleReorderZIndex('back')}
        onExtractTemplate={() => {
          if (ctxTargetPath && !ctxIsRoot) void handleExtractTemplate(ctxTargetPath);
        }}
        onDelete={handleDeleteSelected}
      />
    </div>
  );
}
