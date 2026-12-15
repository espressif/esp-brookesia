import { tr } from '../i18n/index.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeDeliveryVisualPreflight,
  analyzeScreenGeometryHealth,
  applyStudioOpsBatch,
  buildStudioDesignContext,
  doesMetaNodePathExistInBundle,
  encodeStudioAgentScreenshotPng,
  inspectStudioScreenTree,
  type StudioAgentBatchRequest,
  type StudioRuntimeSnapshot,
} from './studio-agent-engine.ts';
import {
  analyzeTemplateUsagesInBundle,
  diagnoseBundleCompatibility,
  getSimBindingPayloadConflicts,
  getSimBindingValueError,
  listAllBindingsInBundle,
  listScreenFlowsInBundle,
  listScreensInBundle,
  listTemplatesInBundle,
  normalizeSimBindingValue,
  uint8ArrayToBase64,
} from '../ir/bundle-ops.ts';
import {
  buildExportArchiveFileName,
  buildZipArchive,
  bundleToArchiveEntries,
  type ArchiveExportLayout,
} from '../ir/package-archive.ts';
import type {
  JsonUiPackageBundle,
  StudioSidecarMeta,
  StudioVisualDocument,
  WasmResolvedFrame,
} from '../ir/types.ts';
import {
  type StudioWasmBridge,
  type WasmTriggeredEvent,
  waitForWasm,
} from '../wasm-bridge/studio-wasm-client.ts';

const PAIRING_RESUME_STORAGE_KEY = 'brookesia.ui_studio.pairing_resume.v1';

interface StoredPairingResume {
  pairingCode: string;
  resumeToken: string;
}

function readStoredPairingResume(): StoredPairingResume | null {
  if (typeof window === 'undefined') return null;
  for (const getStore of [() => window.sessionStorage, () => window.localStorage]) {
    try {
      const raw = getStore().getItem(PAIRING_RESUME_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<StoredPairingResume>;
      if (
        typeof parsed?.pairingCode === 'string' &&
        parsed.pairingCode.trim() &&
        typeof parsed?.resumeToken === 'string' &&
        parsed.resumeToken.trim()
      ) {
        return {
          pairingCode: parsed.pairingCode.trim(),
          resumeToken: parsed.resumeToken.trim(),
        };
      }
    } catch {
      // ignore storage restrictions
    }
  }
  return null;
}

function writeStoredPairingResume(pairingCode: string, resumeToken: string): void {
  if (typeof window === 'undefined' || !pairingCode || !resumeToken) return;
  const serialized = JSON.stringify({ pairingCode, resumeToken });
  try {
    window.sessionStorage.setItem(PAIRING_RESUME_STORAGE_KEY, serialized);
  } catch {
    // ignore storage restrictions
  }
  try {
    window.localStorage.setItem(PAIRING_RESUME_STORAGE_KEY, serialized);
  } catch {
    // ignore storage restrictions
  }
}

export type AgentBridgeConnectionStatus =
  | 'probing'
  | 'unavailable'
  | 'connecting'
  | 'ready'
  | 'disconnected';

export interface AgentActivityLogItem {
  id: string;
  timestamp: number;
  summary: string;
  notes: string[];
  status: 'applied' | 'rolled_back';
  error?: string;
}

type StagedWasmCanvas = {
  frames: WasmResolvedFrame[];
  screenId: string;
  visualDocument?: StudioVisualDocument;
  mountScreen: (screenId: string, signal?: AbortSignal) => Promise<WasmResolvedFrame[]>;
  captureScreenshot: (
    screenShape: 'rect' | 'circle',
    signal?: AbortSignal,
  ) => Promise<string | undefined>;
  activate: () => void;
  discard: () => Promise<void>;
};

export interface StudioInteractRequest {
  action:
    | 'enter_live_play'
    | 'click'
    | 'drag'
    | 'trigger_action'
    | 'restart_flow'
    | 'exit_live_play';
  targetPath?: string;
  x?: number;
  y?: number;
  fromX?: number;
  fromY?: number;
  toX?: number;
  toY?: number;
  fromRatio?: number;
  toRatio?: number;
  steps?: number;
  flowId?: string;
  flowAction?: string;
  enableWriteback?: boolean;
}

export interface StudioInteractResult {
  ok: boolean;
  error?: string;
  action: StudioInteractRequest['action'];
  mode: 'design' | 'interactive';
  previousScreenId: string;
  activeScreenId: string;
  navigated: boolean;
  activeFlowId: string;
  pointer?: { x: number; y: number } | { fromX: number; fromY: number; toX: number; toY: number };
  events: WasmTriggeredEvent[];
  writebackApplied: Array<{ storeKey: string; value: string; syncedTargets: string[] }>;
  appliedSimVariables: Record<string, string>;
  hint?: string;
  frames: WasmResolvedFrame[];
}

export interface StudioAgentHostAdapter {
  getSnapshot: () => StudioRuntimeSnapshot;
  getBridge: () => StudioWasmBridge | null;
  ensureDesignMode: () => Promise<void>;
  stageWasmCanvas: (
    bundle: JsonUiPackageBundle,
    meta: StudioSidecarMeta,
    screenId: string,
    options: {
      ignoreActiveSims?: boolean;
      fallbackToLoadedScreen?: boolean;
      authoredDefaultsOnly?: boolean;
      signal?: AbortSignal;
    },
  ) => Promise<StagedWasmCanvas>;
  mountScreenForInspect: (
    screenId: string,
    isCancelled: () => boolean,
    signal?: AbortSignal,
    options?: { resetSimVariables?: boolean },
  ) => Promise<WasmResolvedFrame[]>;
  bootAtResolution: (
    width: number,
    height: number,
    density: number,
    bundle: JsonUiPackageBundle,
    screenId: string,
    metaOverride?: StudioSidecarMeta,
  ) => Promise<WasmResolvedFrame[]>;
  replaySimVariables: (
    bridge: StudioWasmBridge,
    bundle: JsonUiPackageBundle,
    screenId: string,
    metaOverride?: StudioSidecarMeta,
    ignoreActiveSims?: boolean,
    isCancelled?: () => boolean,
  ) => Promise<void>;
  clearSimVariablesStateOnly?: () => void;
  backupWorkspaceBeforeReset: () => { ok: boolean; error?: string };
  isUserGestureActive?: () => boolean;
  setSelectedPathsFromAgent?: (paths: string[]) => void;
  updateFramesFromAgent?: (frames: WasmResolvedFrame[]) => void;
  isReadOnlyWorkspace?: () => string | null;
  commitValidatedBatch: (payload: {
    bundle: JsonUiPackageBundle;
    meta: StudioSidecarMeta;
    projectName: string;
    activeScreenId: string;
    selectedPaths: string[];
    frames: WasmResolvedFrame[];
    commitLabel: string;
    didResetProject?: boolean;
  }) => void;
  restoreHistory: (
    action: 'undo' | 'redo',
    steps: number,
    isCancelled: () => boolean,
    signal?: AbortSignal,
  ) => Promise<number>;
  pushSimVariable?: (
    storeKey: string,
    value: string,
    screenIdOverride?: string,
    isCancelled?: () => boolean,
  ) => Promise<{
    matchedCount: number;
    appliedCount: number;
    deferredUnmountedCount: number;
    errors: Array<{ nodePath: string; fieldPath: string; error: string }>;
  }>;
  resetAllSimVariables?: () => Promise<void>;
  getAppliedSimVariables?: () => Record<string, { value: string; pushedAt: number }>;
  interactWithCanvas?: (
    req: StudioInteractRequest,
    isCancelled: () => boolean,
  ) => Promise<StudioInteractResult>;
  triggerExportZip?: (
    layout: ArchiveExportLayout,
    fileName: string,
    zipBytes: Uint8Array,
    fileCount: number,
  ) => void;
}

function renderSnapshotToBase64Png(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  screenShape: 'rect' | 'circle',
): string {
  // Apply circular bezel dim + cyan guide ring on round screens so Vision Agents perceive corner cutoff
  let rgbaToDraw = pixels;
  if (screenShape === 'circle') {
    const copy = new Uint8ClampedArray(pixels.length);
    copy.set(pixels);
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) / 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const idx = (y * width + x) * 4;
        if (d > radius) {
          copy[idx] = Math.round(copy[idx] * 0.18 + 6);
          copy[idx + 1] = Math.round(copy[idx + 1] * 0.18 + 9);
          copy[idx + 2] = Math.round(copy[idx + 2] * 0.18 + 15);
          copy[idx + 3] = 255;
        } else if (Math.abs(d - (radius - 1)) <= 0.9) {
          copy[idx] = 56;
          copy[idx + 1] = 189;
          copy[idx + 2] = 248;
          copy[idx + 3] = 255;
        }
      }
    }
    rgbaToDraw = copy;
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const imgData = new ImageData(new Uint8ClampedArray(rgbaToDraw), width, height);
      ctx.putImageData(imgData, 0, 0);
      const dataUrl = canvas.toDataURL('image/png');
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx >= 0) {
        return dataUrl.slice(commaIdx + 1);
      }
    }
  }

  return uint8ArrayToBase64(encodeStudioAgentScreenshotPng(pixels, width, height, screenShape));
}

export async function captureStudioWasmScreenshot(
  bridge: StudioWasmBridge,
  screenShape: 'rect' | 'circle',
  expected?: Pick<StudioRuntimeSnapshot, 'bundle' | 'meta'>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const capture = expected
    ? await waitForWasm(
        bridge.captureRgbaSnapshotWithFrames(
          expected.bundle,
          expected.meta.canvasResolution,
          signal,
        ),
        signal,
      )
    : {
        snapshot: await waitForWasm(bridge.captureRgbaSnapshot(signal), signal),
        frames: undefined,
      };
  signal?.throwIfAborted();
  const snap = capture?.snapshot;
  if (!snap) return undefined;
  return {
    screenshotPngBase64: renderSnapshotToBase64Png(
      snap.pixels,
      snap.width,
      snap.height,
      screenShape,
    ),
    frames: capture.frames,
  };
}

function getStudioAppBase(): URL {
  const page = new URL(window.location.href);
  const documentBase = new URL(document.baseURI);
  const locationBase = documentBase.origin === page.origin ? documentBase : page;
  if (!locationBase.pathname.endsWith('/') && !/\/[^/]+\.[^/]+$/.test(locationBase.pathname)) {
    locationBase.pathname += '/';
  }
  const fallback = new URL('./', locationBase);
  const configured = import.meta.env.BASE_URL;
  if (!configured || configured === '/') return fallback;
  const base = new URL(configured.endsWith('/') ? configured : `${configured}/`, fallback);
  return base.origin === page.origin ? base : fallback;
}

function resolveStudioAgentEndpoint(base: URL, path: string): URL | undefined {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return undefined;
  const url = new URL(path.slice(1), base);
  if (url.origin === base.origin && url.pathname.startsWith(base.pathname)) return url;
}

export function useStudioAgentBridge(
  host: StudioAgentHostAdapter,
  syncDeps: {
    projectName: string;
    activeScreenId: string;
    selectedPaths: string[];
    kernelStatus: string;
  },
) {
  const hostRef = useRef(host);
  hostRef.current = host;

  const [connectionStatus, setConnectionStatus] = useState<AgentBridgeConnectionStatus>('probing');
  const [sessionId, setSessionId] = useState<string>('');
  const [pairingCode, setPairingCode] = useState<string>('');
  const [mcpEndpointPath, setMcpEndpointPath] = useState<string>('/mcp');
  const appBase = useMemo(() => (typeof window === 'undefined' ? null : getStudioAppBase()), []);
  const [requirePairingCode, setRequirePairingCode] = useState<boolean>(false);
  const [autoExitIdleMs, setAutoExitIdleMs] = useState<number>(0);
  const [agentBusyLabel, setAgentBusyLabel] = useState<string>('');
  const [activityLog, setActivityLog] = useState<AgentActivityLogItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const rpcChainRef = useRef<Promise<void>>(Promise.resolve());

  const rotatePairingCode = useCallback(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'rotate_pairing_code' }));
    }
  }, []);

  const pushActivity = useCallback((entry: Omit<AgentActivityLogItem, 'id' | 'timestamp'>) => {
    setActivityLog((prev) =>
      [
        {
          ...entry,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: Date.now(),
        },
        ...prev,
      ].slice(0, 20),
    );
  }, []);

  const captureScreenshotBase64 = useCallback(
    async (screenShape: 'rect' | 'circle', signal?: AbortSignal) => {
      const bridge = hostRef.current.getBridge();
      return bridge
        ? (await captureStudioWasmScreenshot(bridge, screenShape, undefined, signal))
            ?.screenshotPngBase64
        : undefined;
    },
    [],
  );

  const captureWorkspaceScreenshot = useCallback(
    async (
      snap: StudioRuntimeSnapshot,
      shape = snap.meta.screenShape ?? 'rect',
      signal?: AbortSignal,
    ) => {
      const bridge = hostRef.current.getBridge();
      const resolution = snap.meta.canvasResolution;
      if (!bridge?.getBindingDocumentForBundle(snap.bundle, resolution)) {
        return { error: 'The current document and canvas resolution are not loaded in LVGL WASM.' };
      }
      const capture = await captureStudioWasmScreenshot(bridge, shape, snap, signal);
      const current = hostRef.current.getSnapshot();
      if (
        hostRef.current.getBridge() !== bridge ||
        !bridge.getBindingDocumentForBundle(snap.bundle, resolution) ||
        current.bundle !== snap.bundle ||
        current.meta !== snap.meta ||
        current.mode !== snap.mode ||
        current.activeScreenId !== snap.activeScreenId ||
        (capture?.frames && !capture.frames.some(({ path }) => path === `/${snap.activeScreenId}`))
      ) {
        return {
          error:
            'The workspace changed while capturing the screenshot. Retry on the current screen.',
        };
      }
      if (!capture?.frames) {
        return {
          error:
            'LVGL WASM canvas is not ready or failed to capture a PNG screenshot. Retry once the Studio canvas finishes booting.',
        };
      }
      return { screenshotPngBase64: capture.screenshotPngBase64, frames: capture.frames };
    },
    [],
  );

  const executeRpcMethod = useCallback(
    async (
      method: string,
      params: Record<string, unknown> = {},
      execCtx: { isCancelled?: () => boolean; deadlineAt?: number; signal?: AbortSignal } = {},
    ): Promise<unknown> => {
      const adapter = hostRef.current;
      const { signal, deadlineAt = 0 } = execCtx;
      const isCancelled = () =>
        signal?.aborted ||
        Boolean(execCtx.isCancelled?.()) ||
        (deadlineAt > 0 && Date.now() >= deadlineAt);

      if (method === 'get_context') {
        const snap = adapter.getSnapshot();
        const fullContext = buildStudioDesignContext(snap);
        const includeDiagnostics = params.includeDiagnostics !== false;
        const contextPayload: Record<string, unknown> = includeDiagnostics
          ? { ...fullContext }
          : (() => {
              const { diagnostics: _diag, activeScreenGeometryHealth: _geo, ...rest } = fullContext;
              return rest;
            })();
        const activeScreenTree =
          params.includeTree === true
            ? inspectStudioScreenTree(snap, { screenId: snap.activeScreenId }).tree
            : undefined;
        const capture = params.includeScreenshot
          ? await captureWorkspaceScreenshot(snap, undefined, signal)
          : undefined;
        return {
          ok: true,
          ...contextPayload,
          ...(activeScreenTree ? { activeScreenTree } : {}),
          ...(capture?.screenshotPngBase64
            ? { screenshotPngBase64: capture.screenshotPngBase64 }
            : {}),
          ...(capture?.error ? { screenshotSkippedReason: capture.error } : {}),
        };
      }

      if (method === 'inspect_screen') {
        let snap = adapter.getSnapshot();
        const targetPath =
          typeof params.targetPath === 'string' && params.targetPath.trim()
            ? params.targetPath.trim()
            : undefined;
        const pathScreenId = targetPath ? targetPath.replace(/^\/+/, '').split('/')[0] || '' : '';
        const explicitScreenId =
          typeof params.screenId === 'string' && params.screenId.trim()
            ? params.screenId.trim()
            : '';
        if (explicitScreenId && pathScreenId && explicitScreenId !== pathScreenId) {
          throw new Error(
            `Conflicting screenId '${explicitScreenId}' and targetPath '${targetPath}' (belongs to screen '${pathScreenId}').`,
          );
        }
        const reqScreenId = explicitScreenId || pathScreenId || snap.activeScreenId;
        const inspectOptions = {
          screenId: reqScreenId,
          targetPath,
          maxDepth: typeof params.maxDepth === 'number' ? params.maxDepth : undefined,
        };
        let inspected = inspectStudioScreenTree(snap, inspectOptions);
        if (params.switchScreen && reqScreenId !== snap.activeScreenId) {
          if (isCancelled()) {
            return {
              ok: false,
              cancelled: true,
              error: 'RPC timed out or was cancelled before switching screens.',
            };
          }
          const mountedFrames = await adapter.mountScreenForInspect(
            reqScreenId,
            isCancelled,
            signal,
          );
          snap = {
            ...adapter.getSnapshot(),
            activeScreenId: reqScreenId,
            frames: mountedFrames,
          };
          inspected = inspectStudioScreenTree(snap, inspectOptions);
        }
        const targetScreenIsMounted = reqScreenId === snap.activeScreenId;
        const capture =
          params.includeScreenshot && targetScreenIsMounted
            ? await captureWorkspaceScreenshot(snap, undefined, signal)
            : undefined;
        const screenshotSkippedReason =
          params.includeScreenshot && !targetScreenIsMounted
            ? `Screen '${reqScreenId}' is not currently mounted (active screen is '${snap.activeScreenId}'). Pass switchScreen: true to switch and capture its screenshot.`
            : capture?.error;
        return {
          ok: true,
          ...inspected,
          ...(capture?.screenshotPngBase64
            ? { screenshotPngBase64: capture.screenshotPngBase64 }
            : {}),
          ...(screenshotSkippedReason ? { screenshotSkippedReason } : {}),
        };
      }

      if (method === 'get_screenshot') {
        let snap = adapter.getSnapshot();
        const reqScreenId =
          typeof params.screenId === 'string' && params.screenId.trim()
            ? params.screenId.trim()
            : snap.activeScreenId;
        if (reqScreenId !== snap.activeScreenId) {
          if (isCancelled()) {
            return {
              ok: false,
              cancelled: true,
              error: 'RPC timed out or was cancelled before switching screens.',
            };
          }
          const mountedFrames = await adapter.mountScreenForInspect(
            reqScreenId,
            isCancelled,
            signal,
          );
          snap = { ...adapter.getSnapshot(), activeScreenId: reqScreenId, frames: mountedFrames };
        }
        const actualShape = snap.meta.screenShape ?? 'rect';
        const screenshotShape = params.includeCircleMask === false ? 'rect' : actualShape;
        const capture = await captureWorkspaceScreenshot(snap, screenshotShape, signal);
        if (capture.error !== undefined) {
          return { ok: false, error: capture.error };
        }
        if (snap.mode === 'interactive' && !isCancelled() && !adapter.isUserGestureActive?.()) {
          adapter.updateFramesFromAgent?.(capture.frames);
        }
        const geometryHealth = analyzeScreenGeometryHealth(
          capture.frames,
          snap.meta.canvasResolution.width,
          snap.meta.canvasResolution.height,
          actualShape,
          snap.bundle,
          snap.meta.canvasResolution.density,
        );
        return {
          ok: true,
          screenId: reqScreenId,
          resolution: snap.meta.canvasResolution,
          screenShape: actualShape,
          circleMaskApplied: screenshotShape === 'circle',
          geometryHealth,
          screenshotPngBase64: capture.screenshotPngBase64,
        };
      }

      if (method === 'undo_redo') {
        const action = params.action;
        if (action !== 'undo' && action !== 'redo') {
          return {
            ok: false,
            error: `Invalid undo_redo action '${String(action ?? '')}'; expected 'undo' or 'redo'.`,
          };
        }
        if (!adapter.getBridge() || adapter.getSnapshot().kernelStatus !== 'ready') {
          return {
            ok: false,
            error: 'LVGL WASM kernel is not ready; wait for UI Studio to boot and retry.',
          };
        }
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled before undo/redo.',
          };
        }
        const rawSteps = params.steps === undefined ? 1 : Number(params.steps);
        const steps = Number.isInteger(rawSteps) && rawSteps >= 1 ? Math.min(rawSteps, 50) : 1;
        let completedSteps = 0;
        try {
          completedSteps = await adapter.restoreHistory(action, steps, isCancelled, signal);
        } catch (histErr) {
          return {
            ok: false,
            completedSteps,
            error:
              histErr instanceof Error
                ? histErr.message
                : `Failed to ${action} history entry in LVGL WASM`,
          };
        }
        if (completedSteps === 0 && isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            completedSteps,
            error: 'RPC timed out or was cancelled during undo/redo.',
          };
        }
        const snap = adapter.getSnapshot();
        const screenshotPngBase64 =
          params.includeScreenshot !== false && !isCancelled()
            ? await captureScreenshotBase64(snap.meta.screenShape ?? 'rect', signal)
            : undefined;
        return {
          ok: true,
          action,
          requestedSteps: steps,
          steps: completedSteps,
          completedSteps,
          activeScreenId: snap.activeScreenId,
          selectedPaths: snap.selectedPaths,
          history: {
            index: snap.historyIndex,
            total: snap.historyTotal,
            currentLabel: snap.historyLabel,
          },
          ...(screenshotPngBase64 ? { screenshotPngBase64 } : {}),
        };
      }

      if (method === 'apply_ops') {
        const readOnlyReason = adapter.isReadOnlyWorkspace?.();
        if (readOnlyReason) {
          return { ok: false, error: readOnlyReason };
        }
        const batchReq: StudioAgentBatchRequest = {
          summary: typeof params.summary === 'string' ? params.summary : undefined,
          activeScreenId:
            typeof params.activeScreenId === 'string' ? params.activeScreenId : undefined,
          ops: Array.isArray(params.ops) ? (params.ops as StudioAgentBatchRequest['ops']) : [],
        };

        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            rolledBack: true,
            stage: 'cancelled_or_timeout',
            error: 'RPC timed out or was cancelled before execution.',
          };
        }

        if (adapter.isUserGestureActive?.()) {
          return {
            ok: false,
            conflict: true,
            rolledBack: true,
            stage: 'user_gesture_in_progress',
            error:
              'User is currently dragging/resizing on the canvas; retry after the pointer gesture finishes so manual edits are not overwritten.',
          };
        }

        setAgentBusyLabel(batchReq.summary || tr('AI 正在修改界面…', 'AI is updating the UI...'));
        let staged: StagedWasmCanvas | undefined;
        try {
          if (isCancelled()) {
            return {
              ok: false,
              cancelled: true,
              rolledBack: true,
              stage: 'cancelled_or_timeout',
              error: 'RPC timed out or was cancelled before validation.',
            };
          }

          const prevSnap = adapter.getSnapshot();
          const previousSims = adapter.getAppliedSimVariables?.();
          const bridge = adapter.getBridge();
          if (!bridge || prevSnap.kernelStatus !== 'ready') {
            const errMsg =
              'LVGL WASM kernel is not ready yet; refusing to commit unvalidated canvas edits. Wait for UI Studio to finish booting and retry.';
            pushActivity({
              summary: batchReq.summary || tr('WASM 内核未就绪', 'WASM kernel not ready'),
              notes: [],
              status: 'rolled_back',
              error: errMsg,
            });
            return {
              ok: false,
              rolledBack: true,
              stage: 'wasm_not_ready',
              error: errMsg,
            };
          }

          // Validate & transform purely in memory BEFORE exiting Live Play so rejected batches
          // or no-ops never interrupt an active interactive session.
          let transformed;
          try {
            transformed = applyStudioOpsBatch(
              {
                bundle: prevSnap.bundle,
                meta: prevSnap.meta,
                projectName: prevSnap.projectName,
                activeScreenId: prevSnap.activeScreenId,
                selectedPaths: prevSnap.selectedPaths,
                frames: prevSnap.frames,
              },
              batchReq,
            );
          } catch (transformErr) {
            const msg = transformErr instanceof Error ? transformErr.message : String(transformErr);
            pushActivity({
              summary: batchReq.summary || tr('AI 操作校验未通过', 'AI operation validation failed'),
              notes: [],
              status: 'rolled_back',
              error: msg,
            });
            return {
              ok: false,
              rolledBack: true,
              stage: 'transform',
              error: msg,
            };
          }

          const restoreWasmToSnapshot = async (
            targetSnap: StudioRuntimeSnapshot,
            needResolutionReboot: boolean,
          ): Promise<{ rolledBack: boolean; rollbackError?: string }> => {
            try {
              let currentSnap = targetSnap;
              let rebootNeeded = needResolutionReboot;
              for (let pass = 0; pass < 3; pass++) {
                if (rebootNeeded) {
                  await adapter.bootAtResolution(
                    currentSnap.meta.canvasResolution.width,
                    currentSnap.meta.canvasResolution.height,
                    currentSnap.meta.canvasResolution.density,
                    currentSnap.bundle,
                    currentSnap.activeScreenId,
                    currentSnap.meta,
                  );
                } else {
                  const activeBridge = adapter.getBridge() ?? bridge;
                  await activeBridge.loadBundle(currentSnap.bundle);
                  await activeBridge.mountScreen(currentSnap.activeScreenId);
                }
                const restoredBridge = adapter.getBridge();
                if (!restoredBridge) {
                  throw new Error('WASM bridge unavailable after rollback');
                }
                await adapter.replaySimVariables(
                  restoredBridge,
                  currentSnap.bundle,
                  currentSnap.activeScreenId,
                  currentSnap.meta,
                );
                const restoredFrames = await restoredBridge.queryFrames();
                // Reconcile if the user committed newer edits (e.g. creating a screen) while WASM was rebooting
                const newestSnap = adapter.getSnapshot();
                const changedDuringRestore =
                  newestSnap.bundle !== currentSnap.bundle ||
                  newestSnap.meta !== currentSnap.meta ||
                  newestSnap.activeScreenId !== currentSnap.activeScreenId ||
                  newestSnap.historyIndex !== currentSnap.historyIndex;
                if (!changedDuringRestore) {
                  adapter.updateFramesFromAgent?.(restoredFrames);
                  return { rolledBack: true };
                }
                rebootNeeded =
                  newestSnap.meta.canvasResolution.width !==
                    currentSnap.meta.canvasResolution.width ||
                  newestSnap.meta.canvasResolution.height !==
                    currentSnap.meta.canvasResolution.height ||
                  newestSnap.meta.canvasResolution.density !==
                    currentSnap.meta.canvasResolution.density;
                currentSnap = newestSnap;
              }
              throw new Error(
                'Workspace kept changing while restoring the last committed snapshot',
              );
            } catch (rbErr) {
              return {
                rolledBack: false,
                rollbackError: rbErr instanceof Error ? rbErr.message : String(rbErr),
              };
            }
          };

          const validateInIsolation =
            prevSnap.mode === 'interactive' || transformed.resolutionChanged;
          const rollbackValidation = (targetSnap: StudioRuntimeSnapshot) =>
            validateInIsolation
              ? { rolledBack: true, rollbackError: undefined }
              : restoreWasmToSnapshot(
                  targetSnap,
                  targetSnap.meta.canvasResolution.width !==
                    transformed.meta.canvasResolution.width ||
                    targetSnap.meta.canvasResolution.height !==
                      transformed.meta.canvasResolution.height ||
                    targetSnap.meta.canvasResolution.density !==
                      transformed.meta.canvasResolution.density,
                );

          const hasResetProject =
            Array.isArray(batchReq.ops) &&
            batchReq.ops.some((item) => item?.op === 'reset_project');
          const fallbackToLoadedScreen =
            transformed.resolutionChanged &&
            !batchReq.activeScreenId &&
            batchReq.ops.every(({ op }) => op === 'set_canvas_spec');
          let nextScreenId = transformed.activeScreenId;
          let nextSelectedPaths = transformed.selectedPaths;
          let nextFrames = prevSnap.frames;

          if (transformed.changed) {
            if (isCancelled()) {
              return {
                ok: false,
                cancelled: true,
                rolledBack: true,
                stage: 'cancelled_or_timeout',
                error: 'RPC timed out or was cancelled before WASM validation.',
              };
            }
            try {
              if (validateInIsolation) {
                staged = await adapter.stageWasmCanvas(
                  transformed.bundle,
                  transformed.meta,
                  fallbackToLoadedScreen ? prevSnap.activeScreenId : nextScreenId,
                  { ignoreActiveSims: hasResetProject, fallbackToLoadedScreen, signal },
                );
                nextFrames = staged.frames;
                if (fallbackToLoadedScreen) {
                  nextScreenId = staged.screenId;
                  const root = `/${nextScreenId}`;
                  const available = new Set(nextFrames.map(({ path }) => path));
                  const selection = prevSnap.selectedPaths.filter(
                    (path) => (path === root || path.startsWith(`${root}/`)) && available.has(path),
                  );
                  nextSelectedPaths = selection.length ? selection : [root];
                }
              } else {
                if (transformed.needsFullReload) {
                  await bridge.loadBundle(transformed.bundle);
                  await bridge.mountScreen(nextScreenId);
                } else {
                  await bridge.updateBundle(transformed.bundle);
                }
                const activeBridge = adapter.getBridge();
                if (!activeBridge) {
                  throw new Error('WASM bridge became unavailable during batch validation');
                }
                await adapter.replaySimVariables(
                  activeBridge,
                  transformed.bundle,
                  nextScreenId,
                  transformed.meta,
                  hasResetProject,
                );
                nextFrames = await activeBridge.queryFrames();
              }
            } catch (wasmErr) {
              const errMsg = wasmErr instanceof Error ? wasmErr.message : String(wasmErr);
              const cancelled = isCancelled();
              const rb = await rollbackValidation(adapter.getSnapshot());
              const diagnostics = diagnoseBundleCompatibility(
                transformed.bundle,
                transformed.meta.canvasResolution,
              );
              pushActivity({
                summary: transformed.commitLabel,
                notes: transformed.appliedNotes,
                status: 'rolled_back',
                error: rb.rollbackError
                  ? tr(
                      `${errMsg} (回滚恢复失败: ${rb.rollbackError})`,
                      `${errMsg} (rollback recovery failed: ${rb.rollbackError})`,
                    )
                  : errMsg,
              });
              return {
                ok: false,
                ...(cancelled ? { cancelled: true } : {}),
                rolledBack: rb.rolledBack,
                ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
                stage: cancelled ? 'cancelled_or_timeout' : 'lvgl_wasm_validation',
                error: errMsg,
                diagnostics,
                hint: validateInIsolation
                  ? 'WASM could not validate the staged canvas. Address the reported error and retry.'
                  : rb.rolledBack
                    ? 'C++ LVGL validator rejected the mutation; workspace was rolled back to the latest committed snapshot. Fix the reported issue in your ops and retry.'
                    : 'C++ LVGL validator rejected the mutation AND automatic WASM recovery failed. Refresh the UI Studio tab before retrying.',
              };
            }

            // Abort commit if RPC timed out or was cancelled while validating
            if (isCancelled()) {
              const rb = await rollbackValidation(adapter.getSnapshot());
              const cancelErr =
                'RPC timed out or was cancelled before commit; staged WASM changes were rolled back.';
              pushActivity({
                summary: transformed.commitLabel,
                notes: transformed.appliedNotes,
                status: 'rolled_back',
                error: cancelErr,
              });
              return {
                ok: false,
                cancelled: true,
                rolledBack: rb.rolledBack,
                ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
                stage: 'cancelled_or_timeout',
                error: cancelErr,
              };
            }

            // Detect concurrent manual user edits OR active drag/resize gesture while async WASM validation was in flight
            const latestSnap = adapter.getSnapshot();
            const gestureActive = Boolean(adapter.isUserGestureActive?.());
            const workspaceDiverged =
              gestureActive ||
              latestSnap.bundle !== prevSnap.bundle ||
              latestSnap.meta !== prevSnap.meta ||
              latestSnap.projectName !== prevSnap.projectName ||
              latestSnap.historyIndex !== prevSnap.historyIndex ||
              latestSnap.activeScreenId !== prevSnap.activeScreenId ||
              latestSnap.mode !== prevSnap.mode ||
              (validateInIsolation &&
                (adapter.getBridge() !== bridge ||
                  adapter.getAppliedSimVariables?.() !== previousSims));

            if (workspaceDiverged) {
              const rb = await rollbackValidation(latestSnap);
              const conflictErr = gestureActive
                ? 'User started dragging/resizing on the canvas while validating this Agent batch; commit aborted so pointer gesture edits are preserved. Retry after the gesture completes.'
                : 'Workspace was modified manually while validating this Agent batch; commit aborted to preserve user edits. Re-read studio_get_context and retry.';
              pushActivity({
                summary: transformed.commitLabel,
                notes: transformed.appliedNotes,
                status: 'rolled_back',
                error: conflictErr,
              });
              return {
                ok: false,
                conflict: true,
                rolledBack: rb.rolledBack,
                ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
                stage: gestureActive ? 'user_gesture_in_progress' : 'concurrent_edit_conflict',
                error: conflictErr,
              };
            }

            const backup = hasResetProject ? adapter.backupWorkspaceBeforeReset() : undefined;
            if (backup && !backup.ok) {
              const rb = await rollbackValidation(latestSnap);
              const error = backup.error
                ? `Could not back up the current workspace: ${backup.error}`
                : 'Could not back up the current workspace.';
              pushActivity({
                summary: transformed.commitLabel,
                notes: transformed.appliedNotes,
                status: 'rolled_back',
                error: rb.rollbackError
                  ? tr(
                      `${error} (回滚恢复失败: ${rb.rollbackError})`,
                      `${error} (rollback recovery failed: ${rb.rollbackError})`,
                    )
                  : error,
              });
              return {
                ok: false,
                rolledBack: rb.rolledBack,
                ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
                stage: 'backup_failed',
                error,
                hint: 'Export a ZIP backup of the current workspace first, then retry the reset.',
              };
            }
            staged?.activate();
            staged = undefined;
            adapter.commitValidatedBatch({
              bundle: transformed.bundle,
              meta: transformed.meta,
              projectName: transformed.projectName,
              activeScreenId: nextScreenId,
              selectedPaths: nextSelectedPaths,
              frames: nextFrames,
              commitLabel: transformed.commitLabel,
              didResetProject: hasResetProject,
            });
            if (hasResetProject) {
              adapter.clearSimVariablesStateOnly?.();
            }
            pushActivity({
              summary: transformed.commitLabel,
              notes: transformed.appliedNotes,
              status: 'applied',
            });
          } else if (transformed.selectedPaths.length > 0) {
            // Even when bundle/meta did not change (e.g. idempotent replace_node), apply the
            // requested selection to the live workspace so returned selectedPaths matches studio_get_context.
            adapter.setSelectedPathsFromAgent?.(transformed.selectedPaths);
          }

          const committedSnap = adapter.getSnapshot();
          const diagnostics = diagnoseBundleCompatibility(
            transformed.bundle,
            transformed.meta.canvasResolution,
            committedSnap.bindingDocument,
          );
          const geometryHealth = analyzeScreenGeometryHealth(
            nextFrames,
            transformed.meta.canvasResolution.width,
            transformed.meta.canvasResolution.height,
            transformed.meta.screenShape ?? 'rect',
            transformed.bundle,
            transformed.meta.canvasResolution.density,
          );
          let screenshotPngBase64: string | undefined;
          let screenshotWarning: string | undefined;
          if (params.includeScreenshot !== false) {
            const remainingMs =
              typeof execCtx.deadlineAt === 'number' && execCtx.deadlineAt > 0
                ? execCtx.deadlineAt - Date.now()
                : 30000;
            if (isCancelled() || remainingMs < 1500) {
              screenshotWarning =
                'Batch was committed successfully, but post-commit PNG screenshot capture was skipped to stay within the RPC timeout budget. Call studio_get_screenshot to inspect.';
            } else {
              const shotBudgetMs = Math.min(3500, Math.max(400, remainingMs - 1200));
              try {
                screenshotPngBase64 = await Promise.race<string | undefined>([
                  captureScreenshotBase64(transformed.meta.screenShape ?? 'rect', signal),
                  new Promise<undefined>((resolve) =>
                    window.setTimeout(() => resolve(undefined), shotBudgetMs),
                  ),
                ]);
                if (!screenshotPngBase64) {
                  screenshotWarning =
                    'Batch was committed successfully, but post-commit PNG screenshot capture timed out or was unavailable. Call studio_get_screenshot to inspect.';
                }
              } catch (shotErr) {
                screenshotWarning = `Batch was committed successfully, but post-commit PNG screenshot failed: ${shotErr instanceof Error ? shotErr.message : String(shotErr)}`;
              }
            }
          }

          return {
            ok: true,
            changed: transformed.changed,
            commitLabel: transformed.commitLabel,
            ...(screenshotWarning ? { screenshotWarning } : {}),
            appliedNotes: transformed.appliedNotes,
            ...(transformed.autoAdjustments?.length
              ? { autoAdjustments: transformed.autoAdjustments }
              : {}),
            activeScreenId: committedSnap.activeScreenId,
            selectedPaths: committedSnap.selectedPaths,
            resolution: transformed.meta.canvasResolution,
            screenShape: transformed.meta.screenShape ?? 'rect',
            diagnostics,
            geometryHealth,
            ...(screenshotPngBase64 ? { screenshotPngBase64 } : {}),
          };
        } finally {
          await staged?.discard();
          setAgentBusyLabel('');
        }
      }

      if (method === 'simulate_bindings') {
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled before simulating bindings.',
          };
        }
        const snap = adapter.getSnapshot();
        if (!adapter.getBridge() || snap.kernelStatus !== 'ready') {
          return {
            ok: false,
            error: 'LVGL WASM kernel is not ready; wait for UI Studio to boot and retry.',
          };
        }
        const reqScreenId =
          typeof params.screenId === 'string' && params.screenId.trim()
            ? params.screenId.trim()
            : snap.activeScreenId;
        if (params.reset === true) {
          await adapter.mountScreenForInspect(reqScreenId, isCancelled, signal, {
            resetSimVariables: true,
          });
        } else if (reqScreenId !== snap.activeScreenId) {
          await adapter.mountScreenForInspect(reqScreenId, isCancelled, signal);
        } else {
          await adapter.ensureDesignMode();
        }
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled before simulating bindings.',
          };
        }
        const bridge = adapter.getBridge();
        const current = adapter.getSnapshot();
        if (
          !bridge ||
          current.kernelStatus !== 'ready' ||
          current.activeScreenId !== reqScreenId ||
          current.bundle !== snap.bundle ||
          current.meta !== snap.meta
        ) {
          throw new Error('The workspace changed before simulating bindings.');
        }
        const isCurrent = () => {
          const latest = adapter.getSnapshot();
          return (
            adapter.getBridge() === bridge &&
            latest.bundle === snap.bundle &&
            latest.meta === snap.meta &&
            latest.activeScreenId === reqScreenId &&
            latest.kernelStatus === 'ready'
          );
        };
        const cancelWrite = () => isCancelled() || !isCurrent();
        const workspaceChanged = () => ({
          ok: false,
          error: 'The workspace changed while simulating bindings. Retry in the current project.',
        });
        const rawValues =
          params.values && typeof params.values === 'object' && !Array.isArray(params.values)
            ? (params.values as Record<string, unknown>)
            : {};
        const bindings = listAllBindingsInBundle(
          snap.bundle,
          snap.meta.canvasResolution,
          current.bindingDocument,
        );
        const optionKeys = new Set(
          bindings
            .filter(({ fieldPath }) => fieldPath === 'dropdownProps.options')
            .map(({ storeKey }) => storeKey),
        );
        // Apply options first so index checks see the successful writes from this call.
        const values = Object.entries(rawValues).sort(
          ([a], [b]) => Number(optionKeys.has(b)) - Number(optionKeys.has(a)),
        );
        const appliedValues = new Map<string, string>();
        const pushedKeys: string[] = [];
        const deferredUnmountedKeys: string[] = [];
        const failedBindings: Array<{
          storeKey: string;
          nodePath: string;
          fieldPath: string;
          error: string;
        }> = [];
        const cancelledResult = () => ({
          ok: false,
          cancelled: true,
          pushedKeys,
          deferredUnmountedKeys,
          failedBindings,
          error: 'RPC timed out or was cancelled while pushing simulated bindings.',
        });
        for (const [k, v] of values) {
          if (isCancelled()) return cancelledResult();
          if (!isCurrent()) return workspaceChanged();
          const strVal =
            optionKeys.has(k) && Array.isArray(v) ? JSON.stringify(v) : String(v ?? '');
          if (adapter.pushSimVariable) {
            const res = await adapter.pushSimVariable(k, strVal, reqScreenId, cancelWrite);
            if (isCancelled()) return cancelledResult();
            if (!isCurrent()) return workspaceChanged();
            if (res.errors.length > 0) {
              for (const e of res.errors) {
                failedBindings.push({ storeKey: k, ...e });
              }
            } else if (res.appliedCount > 0) {
              appliedValues.set(k, strVal);
              pushedKeys.push(k);
            } else if (res.deferredUnmountedCount > 0) {
              deferredUnmountedKeys.push(k);
            }
          } else {
            const targets = bindings.filter((b) => b.storeKey === k);
            if (targets.length === 0) {
              failedBindings.push({
                storeKey: k,
                nodePath: '',
                fieldPath: '',
                error: `storeKey '${k}' is not bound to any widget in the project`,
              });
              continue;
            }
            const invalidTargets = targets.flatMap((target) => {
              const error = getSimBindingValueError(k, target, strVal, {
                bundle: snap.bundle,
                resolution: snap.meta.canvasResolution,
                bindings,
                registeredFontIds: current.bindingDocument?.fontIds,
                getAppliedValue: (key) =>
                  appliedValues.get(key) ??
                  (params.reset === true
                    ? undefined
                    : adapter.getAppliedSimVariables?.()[key]?.value),
              });
              return error
                ? [{ storeKey: k, nodePath: target.nodePath, fieldPath: target.fieldPath, error }]
                : [];
            });
            if (invalidTargets.length > 0) {
              failedBindings.push(...invalidTargets);
              continue;
            }
            const writes = targets.map((target) => ({
              ...target,
              payload: normalizeSimBindingValue(target.fieldPath, strVal),
            }));
            const conflicts = getSimBindingPayloadConflicts(writes);
            if (conflicts.length) {
              failedBindings.push(...conflicts.map((error) => ({ storeKey: k, ...error })));
              continue;
            }
            let appliedHere = 0;
            let deferredHere = 0;
            let keyFailed = false;
            for (const t of writes) {
              if (isCancelled()) return cancelledResult();
              if (!isCurrent()) return workspaceChanged();
              try {
                const result = await bridge.setBinding(
                  t.nodePath,
                  t.storeKey,
                  t.payload,
                  t.fieldPath,
                  cancelWrite,
                );
                if (isCancelled()) return cancelledResult();
                if (!isCurrent()) return workspaceChanged();
                if (result === 'applied') {
                  appliedHere++;
                } else if (t.screenId !== reqScreenId) {
                  deferredHere++;
                } else {
                  throw new Error(
                    `Binding target '${t.nodePath}' is not mounted on the active screen`,
                  );
                }
              } catch (err) {
                if (isCancelled()) return cancelledResult();
                if (!isCurrent()) return workspaceChanged();
                failedBindings.push({
                  storeKey: k,
                  nodePath: t.nodePath,
                  fieldPath: t.fieldPath,
                  error: err instanceof Error ? err.message : String(err),
                });
                keyFailed = true;
              }
            }
            if (isCancelled()) return cancelledResult();
            if (!keyFailed) {
              if (appliedHere > 0 || deferredHere > 0) appliedValues.set(k, strVal);
              if (appliedHere > 0) {
                pushedKeys.push(k);
              } else if (deferredHere > 0) deferredUnmountedKeys.push(k);
            }
          }
        }
        if (isCancelled()) return cancelledResult();
        if (!isCurrent()) return workspaceChanged();
        const freshFrames = await bridge.queryFrames();
        if (isCancelled()) return cancelledResult();
        if (!isCurrent()) return workspaceChanged();
        if (!adapter.isUserGestureActive?.()) {
          adapter.updateFramesFromAgent?.(freshFrames);
        }
        const freshSnap = { ...adapter.getSnapshot(), frames: freshFrames };
        const actualShape = freshSnap.meta.screenShape ?? 'rect';
        const geometryHealth = analyzeScreenGeometryHealth(
          freshFrames,
          freshSnap.meta.canvasResolution.width,
          freshSnap.meta.canvasResolution.height,
          actualShape,
          freshSnap.bundle,
          freshSnap.meta.canvasResolution.density,
        );
        const screenshotPngBase64 =
          params.includeScreenshot !== false
            ? await captureScreenshotBase64(actualShape, signal)
            : undefined;
        if (isCancelled()) return cancelledResult();
        if (!isCurrent()) return workspaceChanged();
        const appliedSim = adapter.getAppliedSimVariables
          ? Object.fromEntries(
              Object.entries(adapter.getAppliedSimVariables()).map(([k, entry]) => [
                k,
                entry.value,
              ]),
            )
          : Object.fromEntries(pushedKeys.map((key) => [key, appliedValues.get(key)]));

        if (failedBindings.length > 0) {
          return {
            ok: false,
            error: `One or more simulated bindings failed validation or WASM update: ${failedBindings.map((f) => f.error).join('; ')}`,
            screenId: reqScreenId,
            reset: Boolean(params.reset),
            pushedKeys,
            ...(deferredUnmountedKeys.length > 0 ? { deferredUnmountedKeys } : {}),
            failedBindings,
            appliedSimVariables: appliedSim,
            bindingFormats: freshSnap.meta.bindingFormats ?? {},
            geometryHealth,
            ...(screenshotPngBase64 ? { screenshotPngBase64 } : {}),
          };
        }

        return {
          ok: true,
          screenId: reqScreenId,
          reset: Boolean(params.reset),
          pushedKeys,
          ...(deferredUnmountedKeys.length > 0 ? { deferredUnmountedKeys } : {}),
          appliedSimVariables: appliedSim,
          bindingFormats: freshSnap.meta.bindingFormats ?? {},
          geometryHealth,
          ...(screenshotPngBase64 ? { screenshotPngBase64 } : {}),
        };
      }

      if (method === 'interact') {
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled before running interaction.',
          };
        }
        if (!adapter.interactWithCanvas) {
          return {
            ok: false,
            error: 'Live Play interaction handler is unavailable in this Studio host.',
          };
        }
        const validActions = new Set([
          'enter_live_play',
          'click',
          'drag',
          'trigger_action',
          'restart_flow',
          'exit_live_play',
        ]);
        const rawAction = typeof params.action === 'string' ? params.action.trim() : '';
        if (!validActions.has(rawAction)) {
          return {
            ok: false,
            error: `Unsupported studio_interact action '${rawAction}'. Expected one of: enter_live_play, click, drag, trigger_action, restart_flow, exit_live_play.`,
          };
        }
        const req: StudioInteractRequest = {
          action: rawAction as StudioInteractRequest['action'],
          ...(typeof params.targetPath === 'string' && params.targetPath.trim()
            ? { targetPath: params.targetPath.trim() }
            : {}),
          ...(typeof params.x === 'number' && Number.isFinite(params.x) ? { x: params.x } : {}),
          ...(typeof params.y === 'number' && Number.isFinite(params.y) ? { y: params.y } : {}),
          ...(typeof params.fromX === 'number' && Number.isFinite(params.fromX)
            ? { fromX: params.fromX }
            : {}),
          ...(typeof params.fromY === 'number' && Number.isFinite(params.fromY)
            ? { fromY: params.fromY }
            : {}),
          ...(typeof params.toX === 'number' && Number.isFinite(params.toX)
            ? { toX: params.toX }
            : {}),
          ...(typeof params.toY === 'number' && Number.isFinite(params.toY)
            ? { toY: params.toY }
            : {}),
          ...(typeof params.fromRatio === 'number' && Number.isFinite(params.fromRatio)
            ? { fromRatio: params.fromRatio }
            : {}),
          ...(typeof params.toRatio === 'number' && Number.isFinite(params.toRatio)
            ? { toRatio: params.toRatio }
            : {}),
          ...(typeof params.steps === 'number' && Number.isFinite(params.steps)
            ? { steps: params.steps }
            : {}),
          ...(typeof params.flowId === 'string' && params.flowId.trim()
            ? { flowId: params.flowId.trim() }
            : {}),
          ...(typeof params.flowAction === 'string' && params.flowAction.trim()
            ? { flowAction: params.flowAction.trim() }
            : {}),
          enableWriteback: params.enableWriteback !== false,
        };
        const interactResult = await adapter.interactWithCanvas(req, isCancelled);
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled during interaction.',
          };
        }
        const freshSnap = adapter.getSnapshot();
        const actualShape = freshSnap.meta.screenShape ?? 'rect';
        const geometryHealth = analyzeScreenGeometryHealth(
          interactResult.frames,
          freshSnap.meta.canvasResolution.width,
          freshSnap.meta.canvasResolution.height,
          actualShape,
          freshSnap.bundle,
          freshSnap.meta.canvasResolution.density,
        );
        const screenshotPngBase64 =
          params.includeScreenshot !== false
            ? await captureScreenshotBase64(actualShape, signal)
            : undefined;
        const { frames: _frames, ...rest } = interactResult;
        return {
          ...rest,
          bindingFormats: freshSnap.meta.bindingFormats ?? {},
          geometryHealth,
          ...(screenshotPngBase64 ? { screenshotPngBase64 } : {}),
        };
      }

      if (method === 'export_project') {
        const snap = adapter.getSnapshot();
        const requestedLayout: 'runtime-only' | 'full-project' | 'full-studio' =
          params.layout === 'full-project'
            ? 'full-project'
            : params.layout === 'full-studio'
              ? 'full-studio'
              : 'runtime-only';
        const layout: ArchiveExportLayout =
          requestedLayout === 'runtime-only' ? 'runtime-only' : 'full-studio';
        const includeZipBase64 = params.includeZipBase64 !== false;
        const includeScreenshots = params.includeScreenshots !== false;
        const triggerDownload = params.triggerBrowserDownload === true;
        const { width, height, density } = snap.meta.canvasResolution;
        const actualShape = snap.meta.screenShape ?? 'rect';
        const measureGeometry = (frames: WasmResolvedFrame[]) =>
          analyzeScreenGeometryHealth(frames, width, height, actualShape, snap.bundle, density);
        const screenGeometry = new Map<string, ReturnType<typeof measureGeometry>>();
        const geometryFailures: string[] = [];
        // Base64 is ASCII and shares the 24 MiB frame budget with the ZIP and diagnostics.
        const maxScreenshotScreens = 8;
        const maxScreenshotBase64Bytes = 4 * 1024 * 1024;
        const screenScreenshots: Array<{ screenId: string; pngBase64: string }> = [];
        const screenshotFailures: string[] = [];
        let screenshotBase64Bytes = 0;
        let screenshotLimit: string | undefined;
        let allScreenIds = listScreensInBundle(snap.bundle).map((s) => s.screen.id);
        let staged: StagedWasmCanvas | undefined;
        let preflightError: string | undefined;
        try {
          if (!isCancelled()) {
            // Export stores the authored bundle. Preview bindings and Live Play can change geometry.
            // Load first so a failed mount on one screen cannot block checks on the others.
            staged = await adapter.stageWasmCanvas(snap.bundle, snap.meta, '', {
              authoredDefaultsOnly: true,
              signal,
            });
            allScreenIds = staged.visualDocument?.screenIds ?? allScreenIds;
            for (const screenId of allScreenIds) {
              if (isCancelled()) break;
              const prefix = `/${screenId}`;
              try {
                const frames = (await staged.mountScreen(screenId, signal)).filter(
                  ({ path }) => path === prefix || path.startsWith(`${prefix}/`),
                );
                if (isCancelled()) break;
                if (!frames.some(({ path }) => path === prefix)) {
                  throw new Error('The isolated WASM canvas produced no screen frame.');
                }
                screenGeometry.set(screenId, measureGeometry(frames));
              } catch (error) {
                if (isCancelled()) break;
                geometryFailures.push(
                  `${prefix}: ${error instanceof Error ? error.message : String(error)}`,
                );
                continue;
              }

              if (!includeScreenshots || screenshotLimit) continue;
              if (screenScreenshots.length >= maxScreenshotScreens) {
                screenshotLimit = `Export screenshots are limited to ${maxScreenshotScreens} screens.`;
                continue;
              }
              try {
                const pngBase64 = await staged.captureScreenshot(actualShape, signal);
                if (isCancelled()) break;
                if (!pngBase64)
                  throw new Error('The isolated WASM canvas produced no framebuffer.');
                if (screenshotBase64Bytes + pngBase64.length > maxScreenshotBase64Bytes) {
                  screenshotLimit =
                    'Export screenshots are limited to 4 MiB of base64 data in total.';
                  continue;
                }
                screenScreenshots.push({ screenId, pngBase64 });
                screenshotBase64Bytes += pngBase64.length;
              } catch (error) {
                if (isCancelled()) break;
                screenshotFailures.push(
                  `${prefix}: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
          }
        } catch (error) {
          preflightError = error instanceof Error ? error.message : String(error);
        } finally {
          await staged?.discard();
        }
        const resolvedVisualDocument = staged?.visualDocument;
        if (isCancelled()) {
          return {
            ok: false,
            cancelled: true,
            error: 'RPC timed out or was cancelled during export preflight.',
          };
        }
        const checkedScreenIds = [...screenGeometry.keys()];
        const uncheckedScreenIds = allScreenIds.filter((id) => !screenGeometry.has(id));
        const geometryCheckCompleted = allScreenIds.length > 0 && uncheckedScreenIds.length === 0;
        const geometryCheckNote = geometryCheckCompleted
          ? undefined
          : `LVGL geometry could not be verified for all exported defaults. ${preflightError ?? (geometryFailures.join(' ') || 'The isolated WASM canvas produced no screen frame.')}`;
        const geometryHealth = screenGeometry.get(snap.activeScreenId) ?? measureGeometry([]);
        const screenshotsOmittedReason =
          [
            screenshotLimit,
            ...(screenshotFailures.length
              ? [`Screenshot capture failed. ${screenshotFailures.join(' ')}`]
              : []),
          ]
            .filter(Boolean)
            .join(' ') || undefined;

        const diagnostics = diagnoseBundleCompatibility(
          snap.bundle,
          snap.meta.canvasResolution,
          resolvedVisualDocument,
        );
        const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
        const aotBlockers = diagnostics.filter(
          (d) =>
            d.severity === 'warning' &&
            (d.fixKind === 'split-aot-binding-key' ||
              d.fixKind === 'fix-binding-field' ||
              /\bE030\b|\bE031\b|\bE060\b/.test(d.message)),
        );
        const diagnosticWarningCount = diagnostics.filter((d) => d.severity === 'warning').length;
        const {
          visualWarnings,
          bindingFormatNotes,
          styleResolutionVerified: allStylesResolved,
        } = analyzeDeliveryVisualPreflight(snap.bundle, snap.meta, resolvedVisualDocument);
        const styleResolutionVerified = Boolean(resolvedVisualDocument && allStylesResolved);
        const styleResolutionNote = styleResolutionVerified
          ? undefined
          : (preflightError ??
            'Style resolution could not be verified for the current LVGL environment.');
        const warningCount = diagnosticWarningCount + visualWarnings.length;

        const { counts, hasUnresolvedTemplateRef } = analyzeTemplateUsagesInBundle(snap.bundle);
        const unusedTemplates = hasUnresolvedTemplateRef
          ? []
          : listTemplatesInBundle(snap.bundle)
              .filter((t) => !counts.has(t.id))
              .map((t) => t.id);

        const staleMetaPaths: string[] = [];
        for (const p of Object.keys(snap.meta.nodes ?? {})) {
          if (!doesMetaNodePathExistInBundle(snap.bundle, p)) staleMetaPaths.push(p);
        }
        for (const p of Object.keys(snap.meta.bindingFormats ?? {})) {
          if (!doesMetaNodePathExistInBundle(snap.bundle, p) && !staleMetaPaths.includes(p)) {
            staleMetaPaths.push(p);
          }
        }

        const metaForExport: StudioSidecarMeta = {
          ...snap.meta,
          projectName: snap.projectName,
        };
        const entries = bundleToArchiveEntries(snap.bundle, metaForExport, layout);
        const zipBytes = buildZipArchive(entries);
        const fileName = buildExportArchiveFileName(layout, snap.projectName, snap.activeScreenId);
        const archiveNotes: string[] = [];
        const hasAutoSiblingFontSet =
          entries.some((e) => e.path === 'fontSet.json' || e.path === 'runtime/fontSet.json') &&
          !Object.hasOwn(snap.bundle.files, 'fontSet.json');
        if (hasAutoSiblingFontSet) {
          archiveNotes.push(
            'fontSet.json is an auto-generated sibling manifest for esp-brookesia jsonui_codegen built-in font discovery (${font.default}/${font.zh_CN}); root.json intentionally omits it because those built-in TTFs are supplied by the firmware/simulator runtime rather than this ZIP.',
          );
        }

        if (triggerDownload) adapter.triggerExportZip?.(layout, fileName, zipBytes, entries.length);

        // Hub enforces a 24 MiB WebSocket frame limit; keep inline base64 safely below it so
        // exporting image-heavy projects never disconnects the Studio browser tab.
        const MAX_INLINE_ZIP_BYTES = 12 * 1024 * 1024;
        const zipTooLargeForInline = includeZipBase64 && zipBytes.byteLength > MAX_INLINE_ZIP_BYTES;
        const zipOmittedReason = zipTooLargeForInline
          ? `Archive size (${(zipBytes.byteLength / (1024 * 1024)).toFixed(2)} MiB) exceeds inline MCP transport cap (${MAX_INLINE_ZIP_BYTES / (1024 * 1024)} MiB). Re-call studio_export_project with triggerBrowserDownload: true and includeZipBase64: false to download the ZIP directly in the browser without disconnecting the Studio session.`
          : undefined;

        const structuralChecksPassed =
          geometryCheckCompleted &&
          errorCount === 0 &&
          aotBlockers.length === 0 &&
          [...screenGeometry.values()].every(
            (health) =>
              health.canvasOutOfBoundsTotalCount === 0 &&
              health.parentClippedTotalCount === 0 &&
              health.siblingOverlapTotalCount === 0 &&
              (actualShape !== 'circle' || health.circleBezelClippedTotalCount === 0),
          );

        const readyForDelivery =
          structuralChecksPassed && styleResolutionVerified && visualWarnings.length === 0;

        const screenshotRenderNote =
          bindingFormatNotes.length > 0
            ? `Export screenshots render the exported runtime JSON defaults (without Studio-only studio.meta.json bindingFormat overlays) so you see the exact hardware frame-1 appearance before firmware pushes bindings. ${bindingFormatNotes.length} bound label(s) still have static text without units (see deliveryCheck.bindingFormatNotes); write the formatted default directly in labelProps.text (e.g. '93°C') if hardware frame 1 and export screenshots should display units—Studio bindingFormat is idempotent and will not duplicate the unit.`
            : undefined;

        return {
          ok: true,
          readyForDelivery,
          structuralChecksPassed,
          geometryCheckCompleted,
          visualReviewRequired: true,
          screenshotRenderMode: 'exported-runtime-defaults' as const,
          ...(screenshotRenderNote ? { screenshotRenderNote } : {}),
          preflightScope:
            'Automated preflight checks JSON UI 0.1.1 structure/references, E031/E060 and screen flow conflicts across shipped variant combinations, styleSet resolution, button background/border presence, and bound bare-numeric labels missing units. LVGL geometry checks cover all screens at the current resolution in their exported default state. Export screenshots are enabled by default for all measured screens, up to 8 screens and 4 MiB of base64 data. Review every screen visually before sign-off.',
          projectName: snap.projectName,
          activeScreenId: snap.activeScreenId,
          resolution: snap.meta.canvasResolution,
          screenShape: actualShape,
          screenScreenshots,
          capturedScreenshotScreenIds: screenScreenshots.map(({ screenId }) => screenId),
          ...(screenshotsOmittedReason ? { screenshotsOmittedReason } : {}),
          deliveryCheck: {
            errorCount,
            aotBlockerCount: aotBlockers.length,
            warningCount,
            diagnostics,
            aotBlockers,
            visualWarnings,
            bindingFormatNotes,
            styleResolutionVerified,
            ...(styleResolutionNote ? { styleResolutionNote } : {}),
            geometryCheckCompleted,
            ...(geometryCheckNote ? { geometryCheckNote } : {}),
            checkedScreenId: screenGeometry.has(snap.activeScreenId) ? snap.activeScreenId : null,
            checkedScreenIds,
            uncheckedScreenIds,
            geometryHealth,
            screenGeometryByScreen: Object.fromEntries(screenGeometry),
            unusedTemplates,
            staleMetaPaths,
            bindingFormatCount: Object.keys(snap.meta.bindingFormats ?? {}).length,
            screens: allScreenIds,
            flows: listScreenFlowsInBundle(snap.bundle).map((f) => ({
              id: f.flow.id,
              initial: f.flow.initial,
              screenCount: Array.isArray(f.flow.screens) ? f.flow.screens.length : 0,
              transitionCount: Array.isArray(f.flow.transitions) ? f.flow.transitions.length : 0,
            })),
          },
          archive: {
            layout: requestedLayout,
            fileName,
            fileCount: entries.length,
            byteLength: zipBytes.byteLength,
            files: entries.map((e) => e.path),
            ...(archiveNotes.length > 0 ? { notes: archiveNotes } : {}),
            ...(includeZipBase64 && !zipTooLargeForInline
              ? { zipBase64: uint8ArrayToBase64(zipBytes) }
              : {}),
            ...(zipOmittedReason ? { zipOmittedReason } : {}),
          },
        };
      }

      throw new Error(`Unsupported browser RPC method: ${method}`);
    },
    [captureScreenshotBase64, captureWorkspaceScreenshot, pushActivity],
  );

  // Connect to local Studio Agent Hub if hosted by `brookesia studio`, `brookesia-ui-studio`, or `vite dev`
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let hasEverFoundHub = false;
    let retryAttempt = 0;
    const pendingRpcControllers = new Map<string, AbortController>();
    const abortPendingRpcs = () => {
      for (const controller of pendingRpcControllers.values()) {
        controller.abort(new Error('Studio Agent Hub connection closed during RPC.'));
      }
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delayMs = Math.min(15000, Math.round(1500 * 1.5 ** Math.min(retryAttempt, 6)));
      retryAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delayMs);
    };

    const resolveWsUrl = async (): Promise<{ href: string; bootstrapToken: string } | null> => {
      if (!appBase) return null;

      // Always connect strictly to the same-origin Studio Agent Hub; never trust URL query overrides.
      try {
        const res = await fetch(new URL('__studio_agent/config', appBase), {
          cache: 'no-store',
          mode: 'same-origin',
        });
        if (!res.ok) return null;
        const cfg = (await res.json()) as {
          ok?: boolean;
          wsPath?: string;
          mcpPath?: string;
          requirePairingCode?: boolean;
          autoExitIdleMs?: number;
        };
        if (!cfg?.ok || typeof cfg.wsPath !== 'string') return null;
        const wsUrl = resolveStudioAgentEndpoint(appBase, cfg.wsPath);
        if (!wsUrl) return null;
        hasEverFoundHub = true;
        if (typeof cfg.mcpPath === 'string' && resolveStudioAgentEndpoint(appBase, cfg.mcpPath)) {
          setMcpEndpointPath(cfg.mcpPath);
        }
        setRequirePairingCode(Boolean(cfg.requirePairingCode));
        setAutoExitIdleMs(
          typeof cfg.autoExitIdleMs === 'number' && cfg.autoExitIdleMs > 0 ? cfg.autoExitIdleMs : 0,
        );
        wsUrl.protocol = appBase.protocol === 'https:' ? 'wss:' : 'ws:';
        const metaEl =
          typeof document !== 'undefined'
            ? document.querySelector('meta[name="studio-ws-bootstrap"]')
            : null;
        let bootstrapToken = metaEl?.getAttribute('content')?.trim() || '';
        if (bootstrapToken) {
          metaEl?.removeAttribute('content');
        }
        const storedResume = readStoredPairingResume();
        if (storedResume?.pairingCode && storedResume?.resumeToken) {
          wsUrl.searchParams.set('code', storedResume.pairingCode);
          wsUrl.searchParams.set('resumeToken', storedResume.resumeToken);
        }
        // If reconnecting in remote/hosted mode after a pre-welcome drop or Hub restart, refresh the
        // single-use bootstrap token from the current page path (or index.html fallback for subpaths).
        if (!bootstrapToken && cfg.requirePairingCode && typeof window !== 'undefined') {
          const candidates = [
            new URL(window.location.pathname || './', appBase),
            new URL('index.html', appBase),
          ];
          for (const candidateUrl of candidates) {
            try {
              const pageRes = await fetch(candidateUrl, {
                cache: 'no-store',
                mode: 'same-origin',
                credentials: 'same-origin',
              });
              if (!pageRes.ok) continue;
              const html = await pageRes.text();
              const match = /<meta\s+name="studio-ws-bootstrap"\s+content="([^"]+)"/i.exec(html);
              if (match?.[1]) {
                bootstrapToken = match[1].trim();
                break;
              }
            } catch {
              // try next candidate
            }
          }
        }
        return { href: wsUrl.href, bootstrapToken };
      } catch {
        return null;
      }
    };

    const connect = async () => {
      if (disposed) return;
      const wsTarget = await resolveWsUrl();
      if (disposed) return;
      if (!wsTarget) {
        if (hasEverFoundHub) {
          // Previously connected Hub is temporarily offline (e.g. restarting > 2.5s); keep retrying with backoff
          setConnectionStatus('disconnected');
          scheduleReconnect();
        } else {
          setConnectionStatus('unavailable');
        }
        return;
      }

      setConnectionStatus('connecting');
      const ws = wsTarget.bootstrapToken
        ? new WebSocket(wsTarget.href, ['brookesia-studio', `ws-token.${wsTarget.bootstrapToken}`])
        : new WebSocket(wsTarget.href);
      let wsClosed = false;
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        hasEverFoundHub = true;
        retryAttempt = 0;
        setConnectionStatus('ready');
        const snap = hostRef.current.getSnapshot();
        const storedResume = readStoredPairingResume();
        ws.send(
          JSON.stringify({
            type: 'hello',
            projectName: snap.projectName,
            activeScreenId: snap.activeScreenId,
            selectedPaths: snap.selectedPaths,
            kernelStatus: snap.kernelStatus,
            focused: typeof document !== 'undefined' ? document.hasFocus() : true,
            ...(storedResume
              ? {
                  resumePairingCode: storedResume.pairingCode,
                  resumeToken: storedResume.resumeToken,
                }
              : {}),
          }),
        );
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.type === 'welcome' && typeof msg.sessionId === 'string') {
          setSessionId(msg.sessionId);
          if (typeof msg.pairingCode === 'string') {
            setPairingCode(msg.pairingCode);
            if (typeof msg.resumeToken === 'string') {
              writeStoredPairingResume(msg.pairingCode, msg.resumeToken);
            }
          }
          return;
        }

        if (msg.type === 'pairing_code_updated' && typeof msg.pairingCode === 'string') {
          setPairingCode(msg.pairingCode);
          if (typeof msg.resumeToken === 'string') {
            writeStoredPairingResume(msg.pairingCode, msg.resumeToken);
          }
          return;
        }

        if (msg.type === 'rpc_cancel' && typeof msg.requestId === 'string') {
          pendingRpcControllers
            .get(msg.requestId)
            ?.abort(
              new Error(
                msg.reason === 'timeout' ? 'RPC timed out.' : 'RPC was cancelled by the Agent Hub.',
              ),
            );
          return;
        }

        if (msg.type === 'rpc_request' && typeof msg.requestId === 'string') {
          const requestId = msg.requestId;
          const method = String(msg.method || '');
          const rpcParams =
            msg.params && typeof msg.params === 'object'
              ? (msg.params as Record<string, unknown>)
              : {};
          // Always measure deadline using the browser's own clock to avoid cross-host clock skew
          const timeoutMs =
            typeof msg.timeoutMs === 'number' && Number.isFinite(msg.timeoutMs) && msg.timeoutMs > 0
              ? msg.timeoutMs
              : 0;
          const localDeadlineAt = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
          const controller = new AbortController();
          pendingRpcControllers.set(requestId, controller);
          const expire = () => controller.abort(new Error(`RPC timed out after ${timeoutMs}ms.`));
          const timer = timeoutMs > 0 ? window.setTimeout(expire, timeoutMs) : undefined;
          const isCancelledOrExpired = () => {
            if (localDeadlineAt > 0 && Date.now() >= localDeadlineAt) expire();
            return (
              controller.signal.aborted || disposed || wsClosed || ws.readyState !== WebSocket.OPEN
            );
          };

          rpcChainRef.current = rpcChainRef.current
            .then(async () => {
              if (isCancelledOrExpired()) {
                if (!disposed && !wsClosed && ws.readyState === WebSocket.OPEN) {
                  const reason = controller.signal.reason;
                  ws.send(
                    JSON.stringify({
                      type: 'rpc_result',
                      requestId,
                      ok: false,
                      error:
                        reason instanceof Error
                          ? reason.message
                          : 'RPC timed out or was cancelled while waiting in queue.',
                    }),
                  );
                }
                return;
              }
              try {
                const result = await executeRpcMethod(method, rpcParams, {
                  isCancelled: isCancelledOrExpired,
                  deadlineAt: localDeadlineAt,
                  signal: controller.signal,
                });
                const reply = result as
                  | { ok?: boolean; completedSteps?: number; error?: string }
                  | undefined;
                const alreadyCommitted =
                  (method === 'apply_ops' && reply?.ok === true) ||
                  (method === 'undo_redo' && (reply?.completedSteps ?? 0) > 0);
                if (!disposed && !wsClosed && ws.readyState === WebSocket.OPEN) {
                  if (!isCancelledOrExpired()) {
                    ws.send(
                      JSON.stringify({
                        type: 'rpc_result',
                        requestId,
                        ok: true,
                        alreadyCommitted,
                        result,
                      }),
                    );
                  } else if (alreadyCommitted) {
                    // Preserve committed/partially-committed structured result even when local deadline expired.
                    if (reply?.ok === false) {
                      ws.send(
                        JSON.stringify({
                          type: 'rpc_result',
                          requestId,
                          ok: false,
                          alreadyCommitted: true,
                          error:
                            reply.error ||
                            'RPC timed out after partially committing workspace changes.',
                          result,
                        }),
                      );
                    } else {
                      ws.send(
                        JSON.stringify({
                          type: 'rpc_result',
                          requestId,
                          ok: true,
                          alreadyCommitted: true,
                          result,
                        }),
                      );
                    }
                  } else {
                    const reason = controller.signal.reason;
                    ws.send(
                      JSON.stringify({
                        type: 'rpc_result',
                        requestId,
                        ok: false,
                        alreadyCommitted: false,
                        error:
                          reason instanceof Error
                            ? reason.message
                            : 'RPC timed out or was cancelled during execution.',
                      }),
                    );
                  }
                }
              } catch (err) {
                if (!disposed && !wsClosed && ws.readyState === WebSocket.OPEN) {
                  const errCommitted = Boolean(
                    err && typeof err === 'object' && (err as { alreadyCommitted?: boolean }).alreadyCommitted,
                  );
                  ws.send(
                    JSON.stringify({
                      type: 'rpc_result',
                      requestId,
                      ok: false,
                      alreadyCommitted: errCommitted,
                      error: err instanceof Error ? err.message : String(err),
                    }),
                  );
                }
              }
            })
            .catch(() => undefined)
            .finally(() => {
              window.clearTimeout(timer);
              pendingRpcControllers.delete(requestId);
            });
        }
      };

      ws.onclose = () => {
        wsClosed = true;
        abortPendingRpcs();
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        setConnectionStatus('disconnected');
        scheduleReconnect();
      };

      ws.onerror = () => {
        // Handled cleanly in onclose
      };
    };

    // Slight defer after initial paint so static-server E2E `networkidle` settles immediately
    const bootTimer = window.setTimeout(() => {
      void connect();
    }, 180);

    const onWindowFocus = () => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const snap = hostRef.current.getSnapshot();
        ws.send(
          JSON.stringify({
            type: 'state_sync',
            projectName: snap.projectName,
            activeScreenId: snap.activeScreenId,
            selectedPaths: snap.selectedPaths,
            kernelStatus: snap.kernelStatus,
            focused: true,
          }),
        );
      }
    };
    window.addEventListener('focus', onWindowFocus);

    return () => {
      disposed = true;
      abortPendingRpcs();
      window.clearTimeout(bootTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      window.removeEventListener('focus', onWindowFocus);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [appBase, executeRpcMethod]);

  // Broadcast live selection / screen / kernel changes to the local Agent Hub
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'state_sync',
        projectName: syncDeps.projectName,
        activeScreenId: syncDeps.activeScreenId,
        selectedPaths: syncDeps.selectedPaths,
        kernelStatus: syncDeps.kernelStatus,
      }),
    );
  }, [
    syncDeps.projectName,
    syncDeps.activeScreenId,
    syncDeps.selectedPaths,
    syncDeps.kernelStatus,
  ]);

  const mcpEndpoint = appBase && resolveStudioAgentEndpoint(appBase, mcpEndpointPath);
  const mcpUrlWithoutCode = mcpEndpoint?.href ?? '';
  if (pairingCode) mcpEndpoint?.searchParams.set('code', pairingCode);
  const mcpUrlWithCode = mcpEndpoint?.href ?? '';

  return {
    connectionStatus,
    sessionId,
    pairingCode,
    mcpUrl: mcpUrlWithoutCode,
    mcpUrlWithCode,
    requirePairingCode,
    autoExitIdleMs,
    rotatePairingCode,
    agentBusyLabel,
    activityLog,
    executeRpcMethod,
  };
}
