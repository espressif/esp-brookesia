import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { captureStudioWasmScreenshot } from '../src/agent/useStudioAgentBridge.ts';
import { detachTemplateAndUnbindInBundle, updateTemplateOverrideInBundle } from '../src/ir/bundle-ops.ts';
import {
  type BrookesiaGuiWasmModule,
  StudioWasmBridge,
} from '../src/wasm-bridge/studio-wasm-client.ts';

const bundle = { files: { 'root.json': {} } };
const meta = {
  schemaVersion: '0.1.0' as const,
  canvasResolution: { width: 1, height: 1, density: 1 },
  viewport: { panX: 0, panY: 0, zoom: 1 },
  guides: [],
  nodes: {},
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('validates all package paths before clearing or writing any MEMFS files', () => {
  const FS = { readdir: vi.fn(() => []), mkdirTree: vi.fn(), writeFile: vi.fn() };
  const bridge = new StudioWasmBridge({ FS } as unknown as BrookesiaGuiWasmModule);
  const files = { 'root.json': {} };
  for (const invalid of [
    { files: { ...files, 'a/../root.json': {} } },
    { files, binaryAssets: { 'images\\..\\file.bin': new Uint8Array() } },
    { files, binaryAssets: { 'ROOT.json': new Uint8Array() } },
    { files: { ...files, 'images/icon.json': {} }, binaryAssets: { images: Uint8Array.of(1) } },
    { files: { ...files, 'a.json': {} }, binaryAssets: { 'A.JSON\\x\\y.png': Uint8Array.of(1) } },
    { files, binaryAssets: { 'shared/a.png': Uint8Array.of(1), shared: Uint8Array.of(2) } },
    { files, binaryAssets: { 'a\ud800.bin': Uint8Array.of(1) } },
    { files, binaryAssets: { 'assets/CONIN$.png': Uint8Array.of(1) } },
    { files: { ...files, 'café.json': {} }, binaryAssets: { 'cafe\u0301.json': Uint8Array.of(1) } },
  ]) {
    expect(() => bridge.writeBundleToMemfs(invalid)).toThrow(/path|路径/i);
  }
  expect(FS.readdir).not.toHaveBeenCalled();
  expect(FS.mkdirTree).not.toHaveBeenCalled();
  expect(FS.writeFile).not.toHaveBeenCalled();
  const bytes = Uint8Array.of(1);
  bridge.writeBundleToMemfs({
    files: { ...files, 'images/index.json': {} }, binaryAssets: { 'images\\a.png': bytes },
  }, '/project');
  expect(FS.writeFile).toHaveBeenCalledWith('/project/images/a.png', bytes);
  expect(FS.writeFile).toHaveBeenCalledWith('/project/images/index.json', '{}');
});

it('prepares every binary and JSON payload before any MEMFS calls', () => {
  const FS = { readdir: vi.fn(() => []), mkdirTree: vi.fn(), writeFile: vi.fn() };
  const bridge = new StudioWasmBridge({ FS } as unknown as BrookesiaGuiWasmModule);
  const files = { 'root.json': {} };
  const binaryAssets = { 'a.bin': 'data:application/octet-stream;base64,AQID' };
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  expect(() => bridge.writeBundleToMemfs({ files, binaryAssets: { ...binaryAssets, 'b.bin': '!!!' } }))
    .toThrow(/b\.bin/);
  for (const invalid of [cycle, BigInt(2), undefined]) {
    expect(() => bridge.writeBundleToMemfs({ files: { ...files, 'bad.json': invalid }, binaryAssets }))
      .toThrow(/bad\.json/);
  }
  expect(FS.readdir).not.toHaveBeenCalled();
  expect(FS.mkdirTree).not.toHaveBeenCalled();
  expect(FS.writeFile).not.toHaveBeenCalled();
  bridge.writeBundleToMemfs({ files, binaryAssets }, '/project');
  expect(FS.writeFile).toHaveBeenCalledWith('/project/a.bin', Uint8Array.of(1, 2, 3));
});

it('rejects malformed data without native atob and keeps valid unpadded Base64 readable', () => {
  vi.stubGlobal('atob', undefined);
  const FS = { readdir: vi.fn(() => []), mkdirTree: vi.fn(), writeFile: vi.fn() };
  const bridge = new StudioWasmBridge({ FS } as unknown as BrookesiaGuiWasmModule);
  const write = (value: string) => bridge.writeBundleToMemfs({
    files: { 'root.json': {} }, binaryAssets: { 'image.bin': value },
  }, '/project');
  for (const value of ['!', 'abcde', 'AB=', 'AB=C', 'x===', '***=']) {
    expect(() => write(value)).toThrow(/image\.bin/);
  }
  expect(FS.readdir).not.toHaveBeenCalled();
  write('AQI');
  expect(FS.writeFile).toHaveBeenCalledWith('/project/image.bin', Uint8Array.of(1, 2));
});

async function loadedBridge() {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  let suspended = '';
  let busy = false;
  // Both APIs observe the same entry. An asynchronous call stays suspended until
  // released by the test; a direct export completes in the calling JS turn.
  const runNative = (name: string, result: number) => {
    if (busy) throw new Error('Native entry while Asyncify is suspended');
    calls.push(name);
    if (name === suspended) started.resolve();
    return result;
  };
  const mod = {
    FS: { readdir: () => [], mkdirTree() {}, writeFile() {} },
    _brookesia_wasm_display_snapshot_width: () => 1,
    _brookesia_wasm_display_snapshot_height: () => 1,
    _studio_wasm_capture_rgba: vi.fn((_ptr: number, _size: number) =>
      runNative('studio_wasm_capture_rgba', 4),
    ),
    _studio_wasm_query_frames_json: vi.fn(() => runNative('studio_wasm_query_frames_json', 12)),
    UTF8ToString: vi.fn((_ptr: number) => '[{"path":"/home"}]'),
    HEAPU8: Uint8Array.of(0, 12, 34, 56, 255),
    _malloc: vi.fn((_size: number) => 1),
    _free: vi.fn((_ptr: number) => {
      if (busy) throw new Error('Freed the destination while Asyncify was suspended');
    }),
    async ccall(name: string) {
      if (busy) throw new Error('Concurrent Asyncify calls on one module');
      busy = true;
      calls.push(name);
      try {
        if (name === suspended) {
          suspended = '';
          started.resolve();
          await release.promise;
        }
        if (name === 'studio_wasm_capture_rgba') return 4;
        if (name === 'studio_wasm_query_frames_json') return '[{"path":"/home"}]';
        if (name === 'studio_wasm_visual_document_json') return '{}';
        return 1;
      } finally {
        busy = false;
      }
    },
  };
  const bridge = new StudioWasmBridge(mod as unknown as BrookesiaGuiWasmModule);
  await bridge.init(1, 1);
  await bridge.loadBundle(bundle);
  calls.length = 0;
  return {
    mod,
    bridge,
    calls,
    suspend(name: string) {
      suspended = name;
      return started.promise;
    },
    release: release.resolve,
  };
}

it.each([
  ['workspace', 'studio_wasm_capture_rgba'],
  ['live', 'studio_wasm_capture_rgba'],
  ['workspace', 'studio_wasm_query_frames_json'],
])('unblocks the next operation when %s capture is cancelled at %s', async (scope, name) => {
  const { bridge, mod, suspend, calls, release } = await loadedBridge();
  const started = suspend(name);
  const controller = new AbortController();
  const capture = captureStudioWasmScreenshot(
    bridge,
    'rect',
    scope === 'workspace' ? { bundle, meta } : undefined,
    controller.signal,
  );
  await started;
  const next = bridge.pumpFrames();
  try {
    controller.abort(new Error('RPC cancelled'));
    await expect(capture).rejects.toBe(controller.signal.reason);
    await setImmediate();
    expect(calls).toContain('studio_wasm_pump');
  } finally {
    release();
    await next;
  }
  expect(mod._free).toHaveBeenCalledExactlyOnceWith(1);
  if (name === 'studio_wasm_capture_rgba') {
    expect(calls).not.toContain('studio_wasm_query_frames_json');
  }
});

it('does not re-enter an earlier Asyncify operation when a queued capture is cancelled', async () => {
  const { bridge, mod, suspend, release, calls } = await loadedBridge();
  const started = suspend('studio_wasm_pump');
  const pump = bridge.pumpFrames();
  await started;
  const controller = new AbortController();
  const capture = bridge.captureRgbaSnapshotWithFrames(
    bundle,
    meta.canvasResolution,
    controller.signal,
  );
  const next = bridge.queryFrames();
  try {
    controller.abort();
    await expect(capture).rejects.toBe(controller.signal.reason);
    expect(calls).toEqual(['studio_wasm_pump']);
  } finally {
    release();
    await pump;
    await next;
  }
  expect(mod._malloc).not.toHaveBeenCalled();
  expect(calls).toEqual(['studio_wasm_pump', 'studio_wasm_query_frames_json']);
});

it('cancels the pending capture turn without waiting for its timer or retaining the queue', async () => {
  vi.useFakeTimers();
  const { bridge, mod, calls } = await loadedBridge();
  for (let n = 0; n < 5; n++) {
    const controller = new AbortController();
    const capture = bridge.captureRgbaSnapshot(controller.signal);
    await setImmediate();
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(capture).rejects.toBe(controller.signal.reason);
    await bridge.pumpFrames();
    expect(vi.getTimerCount()).toBe(0);
  }
  expect(mod._malloc).not.toHaveBeenCalled();
  expect(calls).toEqual(Array(5).fill('studio_wasm_pump'));
});

it('frees exactly once after native return and skips heap and frame work on cancellation', async () => {
  const { bridge, mod } = await loadedBridge();
  const controller = new AbortController();
  const readPixels = vi.spyOn(mod.HEAPU8, 'subarray');
  const reason = new Error('Cancelled during native refresh');
  let freedDuringRefresh = false;
  mod._studio_wasm_capture_rgba.mockImplementationOnce(() => {
    controller.abort(reason);
    freedDuringRefresh = mod._free.mock.calls.length > 0;
    return 4;
  });
  const capture = bridge.captureRgbaSnapshotWithFrames(
    bundle,
    meta.canvasResolution,
    controller.signal,
  );
  await expect(capture).rejects.toBe(reason);
  await bridge.pumpFrames();
  expect(freedDuringRefresh).toBe(false);
  expect(mod._free).toHaveBeenCalledExactlyOnceWith(1);
  expect(readPixels).not.toHaveBeenCalled();
  expect(mod._studio_wasm_query_frames_json).not.toHaveBeenCalled();
});

it('does not decode or publish timing for a cancelled frame query', async () => {
  const { bridge, mod } = await loadedBridge();
  const controller = new AbortController();
  const reason = new Error('Cancelled during frame query');
  bridge.metrics.lastFrameQueryMs = 123;
  mod._studio_wasm_query_frames_json.mockImplementationOnce(() => {
    controller.abort(reason);
    return 12;
  });
  const capture = bridge.captureRgbaSnapshotWithFrames(
    bundle,
    meta.canvasResolution,
    controller.signal,
  );
  await expect(capture).rejects.toBe(reason);
  await bridge.pumpFrames();
  expect(mod.UTF8ToString).not.toHaveBeenCalled();
  expect(bridge.metrics.lastFrameQueryMs).toBe(123);
});

it('releases the queue before the post-draw cancellation checkpoint', async () => {
  vi.useFakeTimers();
  const { bridge, mod, calls } = await loadedBridge();
  const controller = new AbortController();
  const capture = captureStudioWasmScreenshot(bridge, 'rect', { bundle, meta }, controller.signal);
  const next = bridge.pumpFrames();
  await setImmediate();
  await vi.advanceTimersToNextTimerAsync();
  await next;
  expect(calls).toEqual([
    'studio_wasm_capture_rgba',
    'studio_wasm_query_frames_json',
    'studio_wasm_pump',
  ]);
  expect(mod._free).toHaveBeenCalledExactlyOnceWith(1);
  controller.abort();
  await expect(capture).rejects.toBe(controller.signal.reason);
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the current canvas, copied pixels and frame metadata, and rejects a stale bundle', async () => {
  const { bridge, mod, calls } = await loadedBridge();
  const { signal } = new AbortController();
  const resolution = meta.canvasResolution;
  const document = bridge.getBindingDocumentForBundle(bundle, resolution);
  expect(await bridge.captureRgbaSnapshotWithFrames({ ...bundle }, resolution, signal)).toBeNull();
  expect(mod._malloc).not.toHaveBeenCalled();
  mod.HEAPU8.set([47, 96, 15, 255], 1);
  const result = await bridge.captureRgbaSnapshotWithFrames(bundle, resolution, signal);
  mod.HEAPU8.fill(0);
  expect(result).toEqual({
    snapshot: { width: 1, height: 1, pixels: Uint8ClampedArray.of(47, 96, 15, 255) },
    frames: [{ path: '/home' }],
  });
  expect(calls).toEqual(['studio_wasm_capture_rgba', 'studio_wasm_query_frames_json']);
  expect(mod._studio_wasm_capture_rgba).toHaveBeenCalledExactlyOnceWith(1, 4);
  expect(mod.UTF8ToString).toHaveBeenCalledExactlyOnceWith(12);
  expect(bridge.getBindingDocumentForBundle(bundle, resolution)).toBe(document);
});

// The kernel is a separately built asset. When present, exercise the actual LVGL
// refresh/geometry code in Node, with only the SDL display surface stubbed.
const wasmDir = resolve(import.meta.dirname, '../public/wasm');
const wasmEntry = resolve(wasmDir, 'brookesia_gui_wasm.mjs');
it.runIf(existsSync(wasmEntry))(
  'keeps the native screenshot ABI synchronous and pixel-identical',
  async () => {
    const create = createRequire(import.meta.url)(wasmEntry).default;
    const width = 120;
    const height = 120;
    const target = {
      addEventListener() {},
      removeEventListener() {},
      style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    };
    const context = {
      putImageData() {},
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    };
    const canvas = {
      ...target,
      width,
      height,
      getContext: (kind: string) => (kind === '2d' ? context : null),
    };
    const mod: BrookesiaGuiWasmModule = await create({
      canvas,
      locateFile: (name: string) => resolve(wasmDir, name),
      print() {},
    });
    vi.stubGlobal('window', target);
    vi.stubGlobal('document', {
      ...target,
      body: target,
      documentElement: target,
      createElement: () => canvas,
      querySelector: () => canvas,
      getElementById: () => canvas,
    });
    vi.stubGlobal('screen', { width, height });
    vi.stubGlobal('WebGLRenderingContext', class {});
    vi.stubGlobal('WebGL2RenderingContext', class {});
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const bridge = new StudioWasmBridge(mod);
    try {
      const resolution = { width, height, density: 1 };
      const home = { type: 'viewScreen', id: 'home', style: { bgColor: '#CC0000' }, children: [] };
      const project = { files: { 'root.json': { version: '0.1.1', assets: [home] } } };
      await bridge.init(width, height);
      await bridge.loadBundle(project);
      // Rejected paths must not discard the last successfully loaded document.
      const rootPath = '/brookesia/fs/littlefs/studio/project/root.json';
      const previous = mod.FS.readFile(rootPath, { encoding: 'utf8' });
      const bindings = bridge.getBindingDocumentForBundle(project, resolution);
      expect(bindings).toBeDefined();
      const conflicting = {
        files: { 'root.json': {}, 'images/icon.json': {} },
        binaryAssets: { images: Uint8Array.of(1) },
      };
      for (const method of ['loadBundle', 'updateBundle'] as const) {
        await expect(bridge[method](conflicting)).rejects.toThrow(/conflict|冲突/i);
        expect(mod.FS.readFile(rootPath, { encoding: 'utf8' })).toEqual(previous);
        expect(bridge.getBindingDocumentForBundle(project, resolution)).toBe(bindings);
      }
      const invalidBinary = { files: { 'root.json': {} }, binaryAssets: { 'bad.bin': '**' } };
      const invalidJson = { files: { 'root.json': {}, 'bad.json': BigInt(1) } };
      for (const bad of [invalidBinary, invalidJson]) {
        for (const method of ['loadBundle', 'updateBundle'] as const) {
          await expect(bridge[method](bad)).rejects.toThrow(/bad\.(bin|json)/);
          expect(mod.FS.readFile(rootPath, { encoding: 'utf8' })).toEqual(previous);
          expect(bridge.getBindingDocumentForBundle(project, resolution)).toBe(bindings);
        }
        await expect(bridge.reloadBundleWithScreenFlow(bad, 'unused', structuredClone(project)))
          .rejects.toThrow(/bad\.(bin|json)/);
        expect(bridge.getBindingDocumentForBundle(project, resolution)).toBe(bindings);
        expect(mod.FS.readFile(rootPath, { encoding: 'utf8' })).toEqual(previous);
      }
      // Even without async:true Emscripten returns a Promise on an actual Asyncify unwind.
      const bytes = width * height * 4;
      const ptr = mod._malloc(bytes);
      try {
        const copy = mod.ccall(
          'studio_wasm_capture_rgba',
          'number',
          ['number', 'number'],
          [ptr, bytes],
        );
        expect(await copy).toBe(bytes);
        expect(typeof copy).toBe('number');
        const frames = mod.ccall('studio_wasm_query_frames_json', 'string', [], []);
        expect(await frames).toContain('/home');
        expect(typeof frames).toBe('string');
      } finally {
        mod._free(ptr);
      }
      const baseline = await bridge.captureRgbaSnapshotWithFrames(project, resolution);
      const actual = await bridge.captureRgbaSnapshotWithFrames(
        project,
        resolution,
        new AbortController().signal,
      );
      expect(actual?.snapshot?.pixels).toHaveLength(bytes);
      expect(actual).toEqual(baseline);

      // Verify C++ brookesia_gui_interface rejects empty/null binding sentinels in template overrides,
      // while detachTemplateAndUnbindInBundle produces a valid JSON UI 0.1.1 bundle accepted by WASM.
      const makeOverrideBundle = (overrideVal: unknown) => ({
        files: {
          'root.json': { version: '0.1.1', assets: ['tpl.json', 'screen.json'] },
          'tpl.json': {
            type: 'viewTemplate',
            id: 'card',
            node: {
              type: 'container',
              children: [
                {
                  type: 'label',
                  id: 'val',
                  labelProps: { text: '0' },
                  bindings: { 'labelProps.text': 'temp_val' },
                },
              ],
            },
          },
          'screen.json': {
            type: 'viewScreen',
            id: 'home',
            children: [
              {
                type: 'templateRef',
                id: 'c1',
                templateId: 'card',
                ...(overrideVal !== undefined
                  ? { overrides: { val: { bindings: { 'labelProps.text': overrideVal } } } }
                  : {}),
              },
              { type: 'templateRef', id: 'c2', templateId: 'card' },
            ],
          },
        },
      });
      await expect(bridge.loadBundle(makeOverrideBundle(''))).rejects.toThrow(
        /Binding store key must not be empty/i,
      );
      await expect(bridge.loadBundle(makeOverrideBundle(null))).rejects.toThrow(
        /Binding expressions must be strings/i,
      );
      const detached = detachTemplateAndUnbindInBundle(
        makeOverrideBundle(undefined),
        '/home/c1',
        'val',
        'labelProps.text',
        resolution,
      );
      const detachedFrames = await bridge.loadBundle(detached);
      expect(detachedFrames.map((f) => f.path)).toEqual([
        '/home',
        '/home/c1',
        '/home/c1/val',
        '/home/c2',
        '/home/c2/val',
      ]);

      // Native overrides are looked up after replacing slots, but before
      // resolving nested templateRefs. Only the canonical path survives.
      const slotted = makeOverrideBundle(undefined);
      const card = slotted.files['tpl.json'].node;
      const [value] = card.children;
      Object.assign(card, { children: [{ type: 'slot', id: 'body', children: [value] }] });
      const edited = updateTemplateOverrideInBundle(slotted, '/home/c1', 'body/val', {
        labelProps: { text: 'Edited' },
      }, resolution);
      const frames = await bridge.loadBundle(edited);
      expect(frames.map((frame) => frame.path)).toEqual(detachedFrames.map((frame) => frame.path));
      const invalid = makeOverrideBundle(undefined);
      Object.assign(invalid.files['screen.json'].children[0], {
        overrides: { val: { mountMode: 'dynamic' } },
      });
      await expect(bridge.loadBundle(invalid)).rejects.toThrow(/mount_mode.*screen/i);

      // The parser loads base template definitions even with no mounted instance.
      const scopedInteraction = (when: string) => ({
        files: { 'root.json': {
          version: '0.1.1',
          assets: [home, { type: 'viewTemplate', id: 'card', node: { type: 'button', interactionRefs: ['tap'] } }],
          variants: [{ when, assets: [{ type: 'interactionTemplate', id: 'tap', commonProps: { clickable: true } }] }],
        } },
      });
      await bridge.loadBundle(scopedInteraction('${expr(${env.widthPx} < 400)}'));
      await expect(bridge.loadBundle(scopedInteraction('${expr(${env.widthPx} >= 400)}')))
        .rejects.toThrow(/missing interactionTemplate: tap/);
    } finally {
      await bridge.shutdown();
    }
  },
);
