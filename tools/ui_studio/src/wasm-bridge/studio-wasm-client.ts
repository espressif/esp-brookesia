import {
  buildAutoFontSetForBundle,
  listAllBindingsInBundle,
  mergeMissingBuiltinFonts,
} from '../ir/bundle-ops.ts';
import { checkedBundleEntries, serializePackageJson } from '../ir/package-archive.ts';
import type {
  JsonUiAnimation,
  JsonUiPackageBundle,
  StudioSidecarMeta,
  StudioVisualDocument,
  WasmResolvedFrame,
} from '../ir/types.ts';
import requiredFunctions from './studio-wasm-exports.json';

export interface WasmTriggeredEvent {
  action: string;
  path: string;
  nodeId: string;
  flowTo: string;
  payload?: Record<string, unknown>;
}

export interface WasmRuntimeEventsState {
  activeScreen: string;
  activeFlowId: string;
  events: WasmTriggeredEvent[];
}

export interface BrookesiaGuiWasmModule {
  FS: {
    mkdirTree: (path: string) => void;
    writeFile: (path: string, data: string | Uint8Array) => void;
    readFile: (path: string, opts?: { encoding?: 'utf8' }) => string | Uint8Array;
    unlink: (path: string) => void;
    readdir: (path: string) => string[];
    stat: (path: string) => { mode: number };
    isDir: (mode: number) => boolean;
  };
  HEAPU8: Uint8Array;
  UTF8ToString: (ptr: number) => string;
  stringToUTF8: (str: string, outPtr: number, maxBytesToWrite: number) => void;
  lengthBytesUTF8: (str: string) => number;
  // Without async: true, ccall only returns a Promise on an actual Asyncify unwind.
  ccall: <T = number | string>(
    ident: string,
    returnType: 'number' | 'string' | null,
    argTypes: Array<'number' | 'string'>,
    args: Array<number | string>,
    opts?: { async?: boolean },
  ) => T | Promise<T>;
  _malloc: (size: number) => number;
  _free: (ptr: number) => void;
  _studio_wasm_last_error: () => number;
  _studio_wasm_capture_rgba: (destination: number, size: number) => number;
  _studio_wasm_query_frames_json: () => number;
  _brookesia_wasm_display_snapshot_width: () => number;
  _brookesia_wasm_display_snapshot_height: () => number;
}

/** Stop waiting without interrupting an in-flight Asyncify call on the instance. */
export async function waitForWasm<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([cancelled, operation]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// Promise continuations alone don't let a WebSocket cancellation or deadline run.
function screenshotCheckpoint(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 0);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, { once: true });
  });
}

type WasmBuildAssets = { wasm: ArrayBuffer; data: ArrayBuffer };
type WasmBuildLoad = {
  controller: AbortController;
  consumers: number;
  ready: boolean;
  assets: Promise<WasmBuildAssets>;
};

const wasmBuildLoads = new Map<string, WasmBuildLoad>();

async function fetchWasmAsset(url: string, label: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Studio WASM ${label} download failed (HTTP ${response.status}).`);
  }
  return response.arrayBuffer();
}

function startWasmBuildLoad(entryUrl: string, locateFile: (file: string) => string): WasmBuildLoad {
  const controller = new AbortController();
  const { signal } = controller;
  const build: WasmBuildLoad = {
    controller,
    consumers: 0,
    ready: false,
    assets: Promise.all([
      fetchWasmAsset(locateFile('brookesia_gui_wasm.wasm'), 'binary', signal),
      fetchWasmAsset(locateFile('brookesia_gui_wasm.data'), 'data', signal),
    ])
      .then(([wasm, data]) => {
        signal.throwIfAborted();
        build.ready = true;
        return { wasm, data };
      })
      .catch((error) => {
        if (wasmBuildLoads.get(entryUrl) === build) wasmBuildLoads.delete(entryUrl);
        controller.abort();
        throw error;
      }),
  };
  wasmBuildLoads.set(entryUrl, build);
  return build;
}

export async function createStudioWasmModule(
  entryUrl: string,
  canvas: HTMLCanvasElement,
  signal?: AbortSignal,
): Promise<BrookesiaGuiWasmModule> {
  signal?.throwIfAborted();
  const entry = new URL(entryUrl);
  const locateFile = (file: string) => {
    const url = new URL(file, entry);
    url.search = entry.search;
    return url.href;
  };
  const modFactory = (await import(/* @vite-ignore */ entryUrl)).default as (
    options: Record<string, unknown>,
  ) => Promise<BrookesiaGuiWasmModule>;
  signal?.throwIfAborted();

  const build = wasmBuildLoads.get(entryUrl) ?? startWasmBuildLoad(entryUrl, locateFile);
  build.consumers++;
  let assets: WasmBuildAssets;
  try {
    assets = await waitForWasm(build.assets, signal);
  } finally {
    build.consumers--;
    if (!build.ready && build.consumers === 0 && wasmBuildLoads.get(entryUrl) === build) {
      wasmBuildLoads.delete(entryUrl);
      build.controller.abort();
    }
  }

  signal?.throwIfAborted();
  // Each Emscripten runtime owns its binary inputs and mounts its own MEMFS.
  const data = assets.data.slice(0);
  try {
    const module = await modFactory({
      canvas,
      locateFile,
      wasmBinary: assets.wasm.slice(0),
      getPreloadedPackage: (_name: string, expectedSize: number) => {
        if (data.byteLength !== expectedSize) {
          throw new Error('Studio WASM data size does not match its module.');
        }
        return data;
      },
      print: (msg: string) => console.debug('[gui-wasm]', msg),
      printErr: (msg: string) => console.warn('[gui-wasm]', msg),
    });
    const missing = requiredFunctions.filter(
      (name) => typeof module[`_${name}` as keyof BrookesiaGuiWasmModule] !== 'function',
    );
    if (missing.length) {
      throw new Error(
        `Incompatible Studio WASM kernel. Missing exports: ${missing.join(', ')}. ` +
          'Run `pnpm run build:wasm` inside `tools/ui_studio`, rebuild the frontend, and reload Studio.',
      );
    }
    return module;
  } catch (error) {
    // Retry the download if the served bytes could not instantiate this build.
    if (wasmBuildLoads.get(entryUrl) === build) wasmBuildLoads.delete(entryUrl);
    throw error;
  }
}

export interface KernelTimingMetrics {
  initMs: number;
  lastLoadMs: number;
  lastUpdateMs: number;
  lastBindingMs: number;
  lastFrameQueryMs: number;
}

const PROJECT_FS_ROOT = '/brookesia/fs/littlefs/studio/project';

function prepareMemfsFiles(bundle: JsonUiPackageBundle): [string, string | Uint8Array][] {
  const { files, binaryAssets } = checkedBundleEntries(bundle);
  const prepared: [string, string | Uint8Array][] = [...binaryAssets];
  const serializedFiles: [string, string][] = [];
  for (const [path, content] of files) {
    serializedFiles.push([path, serializePackageJson(path, content)]);
  }
  const autoFontSet = buildAutoFontSetForBundle(bundle);
  const emitFontSet = autoFontSet && !Object.hasOwn(bundle.files, 'fontSet.json');
  if (emitFontSet) {
    checkedBundleEntries(bundle, ['fontSet.json']);
  }
  for (const [path, serialized] of serializedFiles) {
    if (path === 'fontSet.json' && autoFontSet) {
      const merged = mergeMissingBuiltinFonts(bundle.files[path], autoFontSet);
      prepared.push([path, serializePackageJson(path, merged)]);
    } else {
      prepared.push([path, serialized]);
    }
  }
  if (emitFontSet) {
    prepared.push(['fontSet.json', `${JSON.stringify(autoFontSet, null, 2)}\n`]);
  }
  return prepared;
}

/**
 * Emscripten ASYNCIFY requires serialized async calls (only one C++ stack unwind
 * may be in flight at any moment). `enqueue` guarantees strict sequential execution.
 */
export class StudioWasmBridge {
  private mod: BrookesiaGuiWasmModule;
  private queue: Promise<unknown> = Promise.resolve();
  private loadedBundle: JsonUiPackageBundle | null = null;
  private bindingDocument: StudioVisualDocument | undefined;
  private resolution: StudioSidecarMeta['canvasResolution'] | null = null;

  public metrics: KernelTimingMetrics = {
    initMs: 0,
    lastLoadMs: 0,
    lastUpdateMs: 0,
    lastBindingMs: 0,
    lastFrameQueryMs: 0,
  };

  constructor(mod: BrookesiaGuiWasmModule) {
    this.mod = mod;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  public getLastError(): string {
    const ptr = this.mod._studio_wasm_last_error();
    return ptr ? this.mod.UTF8ToString(ptr) : '';
  }

  public init(widthPx: number, heightPx: number, density = 1.0): Promise<void> {
    return this.enqueue(async () => {
      this.loadedBundle = null;
      this.bindingDocument = undefined;
      this.resolution = null;
      const t0 = performance.now();
      const ok = await this.mod.ccall<number>(
        'studio_wasm_init',
        'number',
        ['number', 'number', 'number'],
        [widthPx, heightPx, density],
        { async: true },
      );
      this.metrics.initMs = Number((performance.now() - t0).toFixed(2));
      if (!ok) {
        throw new Error(`studio_wasm_init failed: ${this.getLastError()}`);
      }
      this.resolution = { width: widthPx, height: heightPx, density };
    });
  }

  private clearDirRecursive(dirPath: string): void {
    try {
      const entries = this.mod.FS.readdir(dirPath);
      for (const name of entries) {
        if (name === '.' || name === '..') continue;
        const full = `${dirPath}/${name}`;
        const stat = this.mod.FS.stat(full);
        if (this.mod.FS.isDir(stat.mode)) {
          this.clearDirRecursive(full);
          (this.mod.FS as unknown as { rmdir?: (p: string) => void }).rmdir?.(full);
        } else {
          this.mod.FS.unlink(full);
        }
      }
    } catch {
      // Directory may not exist on first load
    }
  }

  public writeBundleToMemfs(bundle: JsonUiPackageBundle, baseDir = PROJECT_FS_ROOT): string {
    return this.writePreparedFiles(prepareMemfsFiles(bundle), baseDir);
  }

  private writePreparedFiles(entries: ReturnType<typeof prepareMemfsFiles>, baseDir: string): string {
    // Preflight failures leave the active files and their binding document intact.
    if (baseDir === PROJECT_FS_ROOT) {
      this.loadedBundle = null;
      this.bindingDocument = undefined;
    }
    this.clearDirRecursive(baseDir);
    this.mod.FS.mkdirTree(baseDir);

    for (const [path, content] of entries) {
      const fullPath = `${baseDir}/${path}`;
      const lastSlash = fullPath.lastIndexOf('/');
      if (lastSlash > 0) {
        this.mod.FS.mkdirTree(fullPath.slice(0, lastSlash));
      }
      this.mod.FS.writeFile(fullPath, content);
    }
    return `${baseDir}/root.json`;
  }

  private async queryFramesInternal(signal?: AbortSignal): Promise<WasmResolvedFrame[]> {
    const t0 = performance.now();
    let raw: string;
    if (signal) {
      const ptr = this.mod._studio_wasm_query_frames_json();
      signal.throwIfAborted();
      raw = ptr ? this.mod.UTF8ToString(ptr) : '';
    } else {
      raw = await this.mod.ccall<string>('studio_wasm_query_frames_json', 'string', [], [], {
        async: true,
      });
    }
    this.metrics.lastFrameQueryMs = Number((performance.now() - t0).toFixed(2));
    return JSON.parse(raw || '[]') as WasmResolvedFrame[];
  }

  public loadBundle(bundle: JsonUiPackageBundle): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      await this.applyBundleInternal(bundle, 'load');
      return this.queryFramesInternal();
    });
  }

  public reloadBundleWithScreenFlow(
    bundle: JsonUiPackageBundle,
    flowId: string,
    resumeBundle = bundle,
  ): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      // Validate the final document before installing the temporary startup document.
      const finalFiles = resumeBundle === bundle ? undefined : prepareMemfsFiles(bundle);
      await this.applyBundleInternal(resumeBundle, 'load');
      try {
        await this.startScreenFlowInternal(flowId);
      } finally {
        // Runtime::update preserves the running state's screen and restores the authored initial.
        // Keep the temporary startup document inside one queue operation.
        if (finalFiles) await this.applyBundleInternal(bundle, 'update', finalFiles);
      }
      return this.queryFramesInternal();
    });
  }

  public updateBundle(bundle: JsonUiPackageBundle): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      await this.applyBundleInternal(bundle, 'update');
      return this.queryFramesInternal();
    });
  }

  private async applyBundleInternal(
    bundle: JsonUiPackageBundle,
    operation: 'load' | 'update',
    prepared?: ReturnType<typeof prepareMemfsFiles>,
  ) {
    const t0 = performance.now();
    const rootPath = this.writePreparedFiles(prepared ?? prepareMemfsFiles(bundle), PROJECT_FS_ROOT);
    const ok =
      operation === 'load'
        ? await this.mod.ccall<number>(
            'studio_wasm_load_package_file',
            'number',
            ['string'],
            [rootPath],
            { async: true },
          )
        : await this.mod.ccall<number>('studio_wasm_update_package', 'number', [], [], {
            async: true,
          });
    const metric = operation === 'load' ? 'lastLoadMs' : 'lastUpdateMs';
    this.metrics[metric] = Number((performance.now() - t0).toFixed(2));
    if (!ok) {
      throw new Error(this.getLastError() || `Failed to ${operation} JSON UI package`);
    }
    this.bindingDocument = await this.readVisualDocumentInternal();
    this.loadedBundle = bundle;
  }

  public mountScreen(screenIdOrPath: string): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      const path = screenIdOrPath.startsWith('/') ? screenIdOrPath : `/${screenIdOrPath}`;
      const ok = await this.mod.ccall<number>(
        'studio_wasm_mount_screen',
        'number',
        ['string'],
        [path],
        { async: true },
      );
      if (!ok) {
        throw new Error(this.getLastError() || `Failed to mount screen ${path}`);
      }
      return this.queryFramesInternal();
    });
  }

  public setBinding(
    absolutePath: string,
    key: string,
    value: string,
    fieldPath?: string,
    isCancelled?: () => boolean,
  ): Promise<'applied' | 'deferred'> {
    return this.enqueue(async () => {
      if (isCancelled) {
        // Synchronous WASM writes can otherwise starve the WebSocket's cancel message.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (isCancelled()) throw new Error('Simulated binding write was cancelled.');
      }
      const t0 = performance.now();
      const ok = await this.mod.ccall<number>(
        'studio_wasm_set_binding',
        'number',
        ['string', 'string', 'string', 'string'],
        [absolutePath, key, value, fieldPath ?? ''],
        { async: true },
      );
      this.metrics.lastBindingMs = Number((performance.now() - t0).toFixed(2));
      if (!ok) {
        throw new Error(this.getLastError() || 'Failed to update binding');
      }
      return ok === 2 ? 'deferred' : 'applied';
    });
  }

  public setDebugOutlines(enabled: boolean): Promise<void> {
    return this.enqueue(async () => {
      await this.mod.ccall('studio_wasm_set_debug_outlines', null, ['number'], [enabled ? 1 : 0], {
        async: true,
      });
    });
  }

  public shutdown(): Promise<void> {
    return this.enqueue(async () => {
      this.loadedBundle = null;
      this.bindingDocument = undefined;
      this.resolution = null;
      try {
        await this.mod.ccall('studio_wasm_shutdown', null, [], [], { async: true });
      } catch {
        // Ignore shutdown errors when switching instances
      }
    });
  }

  public startScreenFlow(flowId: string): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      await this.startScreenFlowInternal(flowId);
      return this.queryFramesInternal();
    });
  }

  private async startScreenFlowInternal(flowId: string): Promise<void> {
    const ok = await this.mod.ccall<number>(
      'studio_wasm_start_screen_flow',
      'number',
      ['string'],
      [flowId],
      { async: true },
    );
    if (!ok) {
      throw new Error(this.getLastError() || `Failed to start screenFlow '${flowId}'`);
    }
  }

  public triggerScreenFlow(flowId: string, action: string): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      const ok = await this.mod.ccall<number>(
        'studio_wasm_trigger_screen_flow',
        'number',
        ['string', 'string'],
        [flowId, action],
        { async: true },
      );
      if (!ok) {
        throw new Error(
          this.getLastError() || `Failed to trigger screenFlow '${flowId}' with '${action}'`,
        );
      }
      return this.queryFramesInternal();
    });
  }

  public stopScreenFlow(): Promise<WasmResolvedFrame[]> {
    return this.enqueue(async () => {
      await this.mod.ccall('studio_wasm_stop_screen_flow', null, [], [], { async: true });
      return this.queryFramesInternal();
    });
  }

  public playAnimation(absolutePath: string, anim: JsonUiAnimation): Promise<void> {
    return this.enqueue(async () => {
      const ok = await this.mod.ccall<number>(
        'studio_wasm_play_animation',
        'number',
        [
          'string',
          'string',
          'string',
          'number',
          'string',
          'number',
          'number',
          'number',
          'string',
          'number',
          'number',
        ],
        [
          absolutePath,
          anim.property ?? 'opacity',
          anim.fromMode ?? 'absolute',
          Math.round(anim.from ?? 0),
          anim.toMode ?? 'absolute',
          Math.round(anim.to ?? 255),
          Math.max(0, Math.round(anim.duration ?? 250)),
          Math.max(0, Math.round(anim.delay ?? 0)),
          anim.easing ?? 'easeOut',
          Math.max(0, Math.round(anim.repeat ?? 0)),
          anim.playback ? 1 : 0,
        ],
        { async: true },
      );
      if (!ok) {
        throw new Error(this.getLastError() || 'Failed to play animation preview');
      }
    });
  }

  public pumpFrames(count = 1): Promise<void> {
    return this.enqueue(async () => {
      await this.mod.ccall('studio_wasm_pump', null, ['number'], [count], { async: true });
    });
  }

  public pollRuntimeEvents(): Promise<WasmRuntimeEventsState> {
    return this.enqueue(async () => {
      const raw = await this.mod.ccall<string>(
        'studio_wasm_poll_runtime_events_json',
        'string',
        [],
        [],
        { async: true },
      );
      try {
        return JSON.parse(raw || '{}') as WasmRuntimeEventsState;
      } catch {
        return { activeScreen: '', activeFlowId: '', events: [] };
      }
    });
  }

  public queryFrames(): Promise<WasmResolvedFrame[]> {
    return this.enqueue(() => this.queryFramesInternal());
  }

  /**
   * Keep the live pixels and geometry in one queue slot. Both native reads are
   * synchronous: Studio disables SDL's Asyncify yield during LVGL refresh and the
   * WASM port drives timers outside the frame query. Don't start an async ccall
   * that could outlive the request and pin the queue (or its destination buffer).
   */
  private async enqueueScreenshot<T>(signal: AbortSignal | undefined, read: () => Promise<T>) {
    if (!signal) return this.enqueue(read);
    signal.throwIfAborted();
    const operation = this.enqueue(async () => {
      await screenshotCheckpoint(signal);
      return read();
    });
    const result = await waitForWasm(operation, signal);
    // Let cancellation during synchronous drawing skip PNG encoding, off the queue.
    await screenshotCheckpoint(signal);
    signal.throwIfAborted();
    return result;
  }

  public captureRgbaSnapshotWithFrames(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
    signal?: AbortSignal,
  ) {
    return this.enqueueScreenshot(signal, async () => {
      signal?.throwIfAborted();
      if (!this.matchesLoadedBundle(bundle, resolution)) return null;
      const snapshot = await this.captureRgbaSnapshotInternal(signal);
      signal?.throwIfAborted();
      const frames = await this.queryFramesInternal(signal);
      return { frames, snapshot };
    });
  }

  public queryFramesForBundle(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
  ): Promise<WasmResolvedFrame[] | null> {
    return this.enqueue(() => {
      if (!this.matchesLoadedBundle(bundle, resolution)) {
        return Promise.resolve(null);
      }
      return this.queryFramesInternal();
    });
  }

  public queryVisualDocumentForBundle(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
  ): Promise<StudioVisualDocument | null> {
    return this.enqueue(async () => {
      if (!this.matchesLoadedBundle(bundle, resolution)) return null;
      return this.readVisualDocumentInternal();
    });
  }

  public getBindingDocumentForBundle(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
  ): StudioVisualDocument | undefined {
    return this.matchesLoadedBundle(bundle, resolution) ? this.bindingDocument : undefined;
  }

  public listBindingsForBundle(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
  ) {
    return listAllBindingsInBundle(
      bundle,
      resolution,
      this.getBindingDocumentForBundle(bundle, resolution),
    );
  }

  private async readVisualDocumentInternal(): Promise<StudioVisualDocument> {
    const raw = await this.mod.ccall<string>('studio_wasm_visual_document_json', 'string', [], [], {
      async: true,
    });
    if (!raw) throw new Error(this.getLastError() || 'Unable to resolve the active document');
    return JSON.parse(raw) as StudioVisualDocument;
  }

  private matchesLoadedBundle(
    bundle: JsonUiPackageBundle,
    resolution: StudioSidecarMeta['canvasResolution'],
  ): boolean {
    return (
      this.loadedBundle === bundle &&
      this.resolution?.width === resolution.width &&
      this.resolution.height === resolution.height &&
      this.resolution.density === resolution.density
    );
  }

  public captureRgbaSnapshot(signal?: AbortSignal) {
    return this.enqueueScreenshot(signal, () => this.captureRgbaSnapshotInternal(signal));
  }

  private async captureRgbaSnapshotInternal(signal?: AbortSignal): Promise<{
    width: number;
    height: number;
    pixels: Uint8ClampedArray;
  } | null> {
    signal?.throwIfAborted();
    const width = this.mod._brookesia_wasm_display_snapshot_width();
    const height = this.mod._brookesia_wasm_display_snapshot_height();
    const byteLength = width * height * 4;
    if (width <= 0 || height <= 0 || byteLength <= 0) {
      return null;
    }
    const ptr = this.mod._malloc(byteLength);
    if (!ptr) return null;
    try {
      const copied = signal
        ? this.mod._studio_wasm_capture_rgba(ptr, byteLength)
        : await this.mod.ccall<number>(
            'studio_wasm_capture_rgba',
            'number',
            ['number', 'number'],
            [ptr, byteLength],
            { async: true },
          );
      signal?.throwIfAborted();
      if (copied !== byteLength) return null;
      const pixels = new Uint8ClampedArray(this.mod.HEAPU8.subarray(ptr, ptr + byteLength));
      return { width, height, pixels };
    } finally {
      this.mod._free(ptr);
    }
  }
}
