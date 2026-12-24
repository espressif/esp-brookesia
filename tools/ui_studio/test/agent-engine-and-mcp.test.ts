import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import { createStudioMcpRuntime } from '../bin/brookesia-ui-studio-mcp.mjs';
import { REQUIRED_STUDIO_ASSETS, startStudioStaticServer } from '../bin/brookesia-ui-studio.mjs';
import { createStudioAgentHub } from '../bin/studio-agent-hub.mjs';
import {
  formatMcpToolResult,
  mapStudioToolToRpc,
  STUDIO_MCP_TOOLS,
} from '../bin/studio-mcp-schema.mjs';
import {
  analyzeDeliveryVisualPreflight,
  analyzeScreenGeometryHealth,
  applyStudioOpsBatch,
  buildStudioDesignContext,
  doesMetaNodePathExistInBundle,
  encodeStudioAgentScreenshotPng,
  inspectStudioScreenTree,
  type StudioAgentOp,
} from '../src/agent/studio-agent-engine.ts';
import {
  getStudioBindingOptionCount,
  getStudioConstants,
  listManifestValidationScopes,
  listResolvedStudioAssets,
  resolveStudioAsset,
  resolveStudioString,
} from '../src/agent/studio-asset-resolution.ts';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  analyzeInteractionCompleteness,
  cleanupOrphanedFlowTransitions,
  countTemplateUsagesInBundle,
  createScreenFromSkeletonInBundle,
  deleteNodesFromBundle,
  deleteScreenFromBundle,
  diagnoseBundleCompatibility,
  ensureMainScreenFlow,
  findActionSourcesInBundle,
  findNodeInBundle,
  getSimBindingValueError,
  isBindingFieldCompatible,
  listAllBindingsInBundle,
  listScreenFlowsInBundle,
  normalizeSimBindingValue,
  pushInstanceOverridesToTemplateInBundle,
  repairIncompatibleBindingFieldInBundle,
  renameScreenInBundle,
  updateScreenFlowInitial,
  wireWidgetNavigateToScreen,
} from '../src/ir/bundle-ops.ts';
import {
  archiveEntriesToBundle,
  buildZipArchive,
  bundleToArchiveEntries,
  parseZipArchive,
} from '../src/ir/package-archive.ts';
import type {
  JsonUiNode,
  JsonUiEventType,
  JsonUiPackageBundle,
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  StudioSidecarMeta,
  WasmResolvedFrame,
} from '../src/ir/types.ts';
import { getBuiltInPlaceholderPng, inspectPngHeader } from '../src/ir/widget-catalog.ts';
import { savePreSwitchBackup } from '../src/ir/workspace-storage.ts';

function encodeMaskedClientWsText(text: string): Buffer {
  return encodeMaskedClientWsFrame(0x01, Buffer.from(text, 'utf8'));
}

function encodeMaskedClientWsFrame(opcode: number, payload: Buffer): Buffer {
  const mask = crypto.randomBytes(4);
  const maskedPayload = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    maskedPayload[i] = payload[i] ^ mask[i & 3];
  }

  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, mask, maskedPayload]);
}

function connectRawWsClient(
  port: number,
  origin = `http://127.0.0.1:${port}`,
  requestPath = '/__studio_agent/ws',
  respondToHeartbeat?: 'pong' | 'state_sync',
  headers?: http.OutgoingHttpHeaders,
): Promise<{
  socket: net.Socket;
  messages: Array<Record<string, unknown>>;
  waitForMessage: (
    pred: (m: Record<string, unknown>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  sendJson: (obj: unknown) => void;
}> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: requestPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        Origin: origin,
        ...headers,
      },
    });

    req.on('response', (res) => {
      reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
    });
    req.on('error', reject);

    req.on('upgrade', (_res, socket, head) => {
      const messages: Array<Record<string, unknown>> = [];
      const waiters: Array<{
        pred: (m: Record<string, unknown>) => boolean;
        resolve: (m: Record<string, unknown>) => void;
        reject: (error: Error) => void;
      }> = [];
      let buf = Buffer.alloc(0);
      let socketError: Error | undefined;

      const onChunk = (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            off = 10;
          }
          if (buf.length < off + len) return;
          const body = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (opcode === 0x09 && respondToHeartbeat === 'pong') {
            socket.write(encodeMaskedClientWsFrame(0x0a, body));
          } else if (opcode === 0x09 && respondToHeartbeat === 'state_sync') {
            socket.write(
              encodeMaskedClientWsText(
                JSON.stringify({ type: 'state_sync', kernelStatus: 'ready' }),
              ),
            );
          }
          if (opcode === 0x01) {
            const parsed = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
            messages.push(parsed);
            for (let i = waiters.length - 1; i >= 0; i--) {
              if (waiters[i].pred(parsed)) {
                const w = waiters.splice(i, 1)[0];
                w.resolve(parsed);
              }
            }
          }
        }
      };

      socket.on('data', onChunk);
      socket.on('error', (error) => {
        socketError = error;
        for (const waiter of waiters.splice(0)) waiter.reject(error);
      });
      if (head && head.length > 0) onChunk(head);

      resolve({
        socket,
        messages,
        sendJson: (obj) => {
          if (socketError) throw socketError;
          socket.write(encodeMaskedClientWsText(JSON.stringify(obj)));
        },
        waitForMessage: (pred, timeoutMs = 4000) => {
          const hit = messages.find(pred);
          if (hit) return Promise.resolve(hit);
          if (socketError) return Promise.reject(socketError);
          return new Promise((resMsg, rejMsg) => {
            const timer = setTimeout(
              () => rejMsg(new Error('Timed out waiting for WS message')),
              timeoutMs,
            );
            waiters.push({
              pred,
              resolve: (m) => {
                clearTimeout(timer);
                resMsg(m);
              },
              reject: (error) => {
                clearTimeout(timer);
                rejMsg(error);
              },
            });
          });
        },
      });
    });

    req.end();
  });
}

const activeCleanups: Array<() => Promise<void>> = [];
type TestManifest = {
  assets: unknown[];
  variants: Array<{ id?: string; when: string; assets: unknown[] }>;
};
afterEach(async () => {
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()!;
    await fn();
  }
});

describe('Studio Agent Collaboration Engine (0->1 Generation & Selection Micro-Editing)', () => {
  it('executes a 0->1 round-screen generation batch with ordered root assets, template deduplication, and 0 diagnostics', () => {
    const starter = createClimateHubBenchmarkBundle();
    const res = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: '默认工程',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        summary: '生成 360x360 圆屏咖啡机主页',
        ops: [
          {
            op: 'set_canvas_spec',
            width: 360,
            height: 360,
            screenShape: 'circle',
            projectName: '智能咖啡旋钮',
          },
          {
            op: 'upsert_tokens',
            constants: {
              'colors.bgBrew': '#0C1017',
              'colors.cardBrew': '#182030',
              'colors.amberAccent': '#F59E0B',
            },
            styles: {
              'hub.brewPill': {
                bgColor: '${constant.colors.cardBrew}',
                radius: '16dp',
                padding: '10dp',
              },
            },
          },
          {
            op: 'upsert_template',
            templateId: 'recipe_chip',
            node: {
              type: 'column',
              id: 'chip_root',
              placement: { width: '92dp', height: '64dp' },
              style: { bgColor: '${constant.colors.cardBrew}', radius: '14dp', padding: '8dp' },
              // Even if LLM mistakenly puts a static action on template master, engine strips it safely
              events: [{ type: 'Clicked' as unknown as 'clicked', action: 'master_tap' }],
              children: [
                { type: 'label', id: 'name_lbl', text: '浓缩' },
                { type: 'label', id: 'temp_lbl', text: '92°C', style: { fontSize: 12 } },
              ],
            },
          },
          {
            op: 'upsert_screen',
            screenId: 'coffee_main',
            setInitial: true,
            style: {
              bg_color: '${constant.colors.bgBrew}',
              padding: '36dp',
            } as unknown as Record<string, string>,
            layout: {
              type: 'flex',
              flexFlow: 'column',
              mainAlign: 'spaceBetween',
              crossAlign: 'center',
              gap: '10dp',
            },
            children: [
              { type: 'label', id: 'header_lbl', text: '意式萃取中控' },
              {
                type: 'row',
                id: 'recipe_row',
                layout: { gap: '8dp', mainAlign: 'center' },
                children: [
                  {
                    type: 'templateRef',
                    id: 'chip_espresso',
                    templateId: 'recipe_chip',
                    overrides: {
                      name_lbl: { text: '意式浓缩' },
                      temp_lbl: { text: '93°C' },
                    },
                  },
                  {
                    type: 'templateRef',
                    id: 'chip_latte',
                    templateId: 'recipe_chip',
                    // Misplaced top-level style on templateRef is lifted into overrides['.'] automatically
                    style: { borderColor: '${constant.colors.amberAccent}', borderWidth: '1dp' },
                    overrides: {
                      name_lbl: { text: '丝滑拿铁' },
                      temp_lbl: { text: '88°C' },
                    },
                  },
                ],
              },
              {
                type: 'button',
                id: 'start_brew_btn',
                text: '立即萃取',
                placement: { width: '148dp', height: '42dp' },
                style: { bgColor: '${constant.colors.amberAccent}' },
              },
            ],
          },
        ],
      },
    );

    expect(res.changed).toBe(true);
    expect(res.resolutionChanged).toBe(true);
    expect(res.activeScreenId).toBe('coffee_main');
    expect(res.projectName).toBe('智能咖啡旋钮');
    expect(res.meta.canvasResolution).toEqual({ width: 360, height: 360, density: 1 });
    expect(res.meta.screenShape).toBe('circle');
    expect(res.commitLabel).toBe('🤖 AI: 生成 360x360 圆屏咖啡机主页');

    // Verify canonical dependency ordering in root.json (constants & templates BEFORE screens, flows AFTER screens)
    const rootAssets = (res.bundle.files['root.json'] as { assets: string[] }).assets;
    const constIdx = rootAssets.indexOf('constants/default.json');
    const tplIdx = rootAssets.indexOf('templates/recipe_chip.json');
    const scrIdx = rootAssets.indexOf('screens/coffee_main.json');
    const flowIdx = rootAssets.indexOf('flows/main.json');
    expect(constIdx).toBeGreaterThanOrEqual(0);
    expect(tplIdx).toBeGreaterThan(constIdx);
    expect(scrIdx).toBeGreaterThan(tplIdx);
    expect(flowIdx).toBeGreaterThan(scrIdx);

    // Verify button shorthand created a proper child label with CJK font
    const brewBtn = findNodeInBundle(res.bundle, '/coffee_main/start_brew_btn');
    expect(brewBtn?.type).toBe('button');
    expect(brewBtn?.children?.[0]?.type).toBe('label');
    expect(brewBtn?.children?.[0]?.labelProps?.text).toBe('立即萃取');
    expect(brewBtn?.children?.[0]?.style?.font).toBe('${font.zh_CN}');

    // Verify row shorthand + partial layout keeps flexFlow === 'row'
    const recipeRow = findNodeInBundle(res.bundle, '/coffee_main/recipe_row');
    expect(recipeRow?.layout?.type).toBe('flex');
    expect(recipeRow?.layout?.flexFlow).toBe('row');

    // Verify templateRef root purity (no top-level style/placement outside overrides)
    const latteRef = findNodeInBundle(res.bundle, '/coffee_main/recipe_row/chip_latte');
    expect(latteRef?.style).toBeUndefined();
    expect(latteRef?.placement).toBeUndefined();
    expect(
      (latteRef?.overrides?.['.'] as { style?: { borderWidth?: string } })?.style?.borderWidth,
    ).toBe('1dp');

    // Verify zero compatibility errors (no action collision across template instances!)
    const errors = diagnoseBundleCompatibility(res.bundle).filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);
  });

  it('supports selection-scoped micro-editing (patch_nodes, replace_node, extract_selection_to_template, auto_repair)', () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. Patch currently selected hero card + format metadata without polluting runtime/
    const patched = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: '温控中控',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/hero_climate_card'],
      },
      {
        summary: '加深选中主卡背景圆角',
        ops: [
          {
            op: 'patch_nodes',
            useSelection: true,
            style: { bgColor: '#102038', radius: '24dp' },
          },
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub/hero_climate_card',
            nodes: [
              {
                type: 'button',
                id: 'boost_btn',
                text: '强力速冷',
                placement: { x: '20dp', y: '160dp', width: '116dp', height: '40dp' },
              },
            ],
          },
          {
            op: 'patch_nodes',
            targets: ['/climate_hub/hero_climate_card/boost_btn'],
            text: '一键速冷',
          },
        ],
      },
    );

    const card = findNodeInBundle(patched.bundle, '/climate_hub/hero_climate_card');
    expect(card?.style?.bgColor).toBe('#102038');
    expect(card?.style?.radius).toBe('24dp');

    const boostBtn = findNodeInBundle(patched.bundle, '/climate_hub/hero_climate_card/boost_btn');
    expect(boostBtn?.children?.[0]?.labelProps?.text).toBe('一键速冷');

    // 2. Extract button into reusable template
    const extracted = applyStudioOpsBatch(
      {
        bundle: patched.bundle,
        meta: patched.meta,
        projectName: patched.projectName,
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/hero_climate_card/boost_btn'],
      },
      {
        ops: [{ op: 'extract_selection_to_template', templateId: 'action_pill' }],
      },
    );
    expect(extracted.bundle.files['templates/action_pill.json']).toBeDefined();
    expect(
      findNodeInBundle(extracted.bundle, '/climate_hub/hero_climate_card/boost_btn')?.type,
    ).toBe('templateRef');
  });

  it('detects parent clipping, canvas overflow, and circular bezel corner clipping + renders round bezel PNG', () => {
    const frames: WasmResolvedFrame[] = [
      {
        path: '/dial',
        parentPath: '',
        id: 'dial',
        type: 'viewScreen',
        localX: 0,
        localY: 0,
        x: 0,
        y: 0,
        width: 360,
        height: 360,
        contentX: 0,
        contentY: 0,
        contentWidth: 360,
        contentHeight: 360,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
      {
        // Corner badge at (8, 8, 90x36) -> top-left corner distance from (180,180) is ~243px > R=180px!
        path: '/dial/corner_badge',
        parentPath: '/dial',
        id: 'corner_badge',
        type: 'container',
        localX: 8,
        localY: 8,
        x: 8,
        y: 8,
        width: 90,
        height: 36,
        contentX: 12,
        contentY: 12,
        contentWidth: 82,
        contentHeight: 28,
        layoutType: 'none',
        flexFlow: 'row',
        placementMode: 'absolute',
      },
      {
        // Label overflowing its parent card horizontally (x=12, width=110 > contentWidth 82)
        path: '/dial/corner_badge/long_lbl',
        parentPath: '/dial/corner_badge',
        id: 'long_lbl',
        type: 'label',
        localX: 4,
        localY: 4,
        x: 12,
        y: 12,
        width: 110,
        height: 22,
        contentX: 12,
        contentY: 12,
        contentWidth: 110,
        contentHeight: 22,
        layoutType: 'none',
        flexFlow: 'row',
        placementMode: 'flow',
      },
    ];

    const health = analyzeScreenGeometryHealth(frames, 360, 360, 'circle');
    expect(health.circleBezelClipped.length).toBeGreaterThanOrEqual(1);
    expect(health.circleBezelClipped[0].path).toBe('/dial/corner_badge');
    expect(health.circleBezelClipped[0].worstCorner).toBe('topLeft');
    expect(health.circleBezelClipped[0].intrusionPx).toBeGreaterThan(50);

    expect(health.parentClipped).toHaveLength(1);
    expect(health.parentClipped[0].path).toBe('/dial/corner_badge/long_lbl');
    expect(health.parentClipped[0].overflowRight).toBe(28);

    // Verify circle-masked PNG encoding
    const dummyRgba = new Uint8Array(64 * 64 * 4).fill(200);
    const pngBytes = encodeStudioAgentScreenshotPng(dummyRgba, 64, 64, 'circle');
    const hdr = inspectPngHeader(pngBytes);
    expect(hdr).toEqual({
      isPng: true,
      width: 64,
      height: 64,
      bitDepth: 8,
      interlaceMethod: 0,
    });
  });

  it('bridges MCP tools over HTTP + RFC6455 WebSocket (including >70KB PNG screenshots and cross-origin CSRF protection)', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: false });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    const rawSockets = new Set<net.Socket>();
    srv.on('connection', (sock) => {
      rawSockets.add(sock);
      sock.on('close', () => rawSockets.delete(sock));
    });
    hub.attachServer(srv);
    activeCleanups.push(async () => {
      hub.closeAll();
      for (const sock of rawSockets) sock.destroy();
      await new Promise<void>((r) => srv.close(() => r()));
    });

    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        resolve((srv.address() as net.AddressInfo).port);
      });
    });

    // 1. Cross-origin CSRF attempt must be rejected with 403
    const csrfRes = await fetch(`http://127.0.0.1:${port}/__studio_agent/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://malicious.example.com',
      },
      body: JSON.stringify({ method: 'get_context' }),
    });
    expect(csrfRes.status).toBe(403);

    // 2. Connect simulated browser UI Studio tab via RFC 6455 WebSocket
    const starter = createClimateHubBenchmarkBundle();
    const wsClient = await connectRawWsClient(port);
    const welcome = await wsClient.waitForMessage((m) => m.type === 'welcome');
    expect(typeof welcome.sessionId).toBe('string');

    wsClient.sendJson({
      type: 'hello',
      projectName: '智能温控中控',
      activeScreenId: 'climate_hub',
      selectedPaths: ['/climate_hub/hero_climate_card'],
      kernelStatus: 'ready',
      focused: true,
    });

    // Large >70KB base64 payload to exercise 64-bit masked WebSocket frame decoding
    const largeBase64Png = Buffer.alloc(72_000, 0x42).toString('base64');

    wsClient.socket.on('data', () => {
      while (wsClient.messages.length > 0) {
        const msg = wsClient.messages.shift()!;
        if (msg.type === 'rpc_request') {
          if (msg.method === 'get_context') {
            const ctx = buildStudioDesignContext({
              bundle: starter.bundle,
              meta: starter.meta,
              projectName: '智能温控中控',
              activeScreenId: 'climate_hub',
              selectedPaths: ['/climate_hub/hero_climate_card'],
              mode: 'design',
              kernelStatus: 'ready',
              frames: [],
              historyIndex: 0,
              historyTotal: 1,
              historyLabel: '初始状态',
            });
            wsClient.sendJson({
              type: 'rpc_result',
              requestId: msg.requestId,
              ok: true,
              result: { ok: true, ...ctx, screenshotPngBase64: largeBase64Png },
            });
          }
        }
      }
    });

    // 3. Drive MCP runtime against the live hub
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mcp-test-'));
    try {
      const mcp = createStudioMcpRuntime({
        host: '127.0.0.1',
        port,
        dir: tmpDist,
        autoOpen: false,
      });

      const initReply = await mcp.handleRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      });
      expect(initReply?.result?.serverInfo?.name).toBe('brookesia-ui-studio');
      expect(initReply?.result?.instructions).toContain('studio_get_context');

      const toolsReply = await mcp.handleRpcMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      const toolsList = (toolsReply?.result?.tools ?? []) as Array<{ name: string }>;
      const toolNames = toolsList.map((t) => t.name);
      expect(toolNames).toEqual([
        'studio_get_context',
        'studio_inspect_screen',
        'studio_apply_ops',
        'studio_get_screenshot',
        'studio_undo_redo',
        'studio_simulate_bindings',
        'studio_interact',
        'studio_export_project',
      ]);

      const skillReply = await mcp.handleRpcMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'brookesia-studio://skills/design-workflow' },
      });
      expect(skillReply?.result?.contents?.[0]?.text).toContain('Workflow A: 0 → 1');

      const ctxCallReply = await mcp.handleRpcMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'studio_get_context',
          arguments: { includeScreenshot: true },
        },
      });
      const content = ctxCallReply?.result?.content as Array<{
        type: string;
        text?: string;
        data?: string;
        mimeType?: string;
      }>;
      expect(content).toHaveLength(2);
      expect(content[0].type).toBe('text');
      const parsedCtx = JSON.parse(content[0].text!);
      expect(parsedCtx.selectedPaths).toEqual(['/climate_hub/hero_climate_card']);
      expect(parsedCtx.selectedNodes[0].path).toBe('/climate_hub/hero_climate_card');
      expect(content[1]).toEqual({
        type: 'image',
        data: largeBase64Png,
        mimeType: 'image/png',
      });

      await mcp.shutdown();
    } finally {
      wsClient.socket.destroy();
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('serves standard Streamable HTTP MCP (/mcp) with loopback zero-code UX and remote 6-char pairing code isolation', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: false });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    const rawSockets = new Set<net.Socket>();
    srv.on('connection', (sock) => {
      rawSockets.add(sock);
      sock.on('close', () => rawSockets.delete(sock));
    });
    hub.attachServer(srv);
    activeCleanups.push(async () => {
      hub.closeAll();
      for (const sock of rawSockets) sock.destroy();
      await new Promise<void>((r) => srv.close(() => r()));
    });

    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        resolve((srv.address() as net.AddressInfo).port);
      });
    });

    const wsClient = await connectRawWsClient(port);
    const welcome = await wsClient.waitForMessage((m) => m.type === 'welcome');
    const initialCode = String(welcome.pairingCode ?? '');
    expect(initialCode).toMatch(/^[A-Z0-9]{6}$/);

    const tinyPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
    wsClient.sendJson({
      type: 'hello',
      projectName: '圆屏咖啡机',
      activeScreenId: 'coffee_main',
      selectedPaths: ['/coffee_main/brew_btn'],
      kernelStatus: 'ready',
      focused: true,
    });
    wsClient.socket.on('data', () => {
      while (wsClient.messages.length > 0) {
        const msg = wsClient.messages.shift()!;
        if (msg.type === 'rpc_request') {
          wsClient.sendJson({
            type: 'rpc_result',
            requestId: msg.requestId,
            ok: true,
            result: {
              ok: true,
              activeScreenId: 'coffee_main',
              screenshotPngBase64: tinyPng,
            },
          });
        }
      }
    });

    try {
      // 1. Standard Streamable HTTP MCP initialize (loopback, zero pairing code required)
      const initRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26' },
        }),
      });
      expect(initRes.status).toBe(200);
      const sessionHeader = initRes.headers.get('mcp-session-id');
      expect(sessionHeader).toBeTruthy();
      const initJson = (await initRes.json()) as {
        result: { serverInfo: { name: string } };
      };
      expect(initJson.result.serverInfo.name).toBe('brookesia-ui-studio');

      // 2. Notification returns 202 Accepted
      const notifRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': sessionHeader!,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }),
      });
      expect(notifRes.status).toBe(202);

      // 3. Loopback tools/call succeeds without pairing code and emits image content block
      const localCallRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'studio_get_screenshot', arguments: {} },
        }),
      });
      expect(localCallRes.status).toBe(200);
      const localCallJson = (await localCallRes.json()) as {
        result: { content: Array<{ type: string; data?: string; mimeType?: string }> };
      };
      expect(localCallJson.result.content[1]).toEqual({
        type: 'image',
        data: tinyPng,
        mimeType: 'image/png',
      });

      // 4. Remote/hosted proxy request WITHOUT pairing code must fail with 401
      const remoteNoCode = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.42',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'studio_get_screenshot', arguments: {} },
        }),
      });
      expect(remoteNoCode.status).toBe(401);

      // 5. Remote/hosted proxy request WITH ?code=<pairingCode> succeeds!
      const remoteWithCode = await fetch(
        `http://127.0.0.1:${port}/mcp?code=${encodeURIComponent(initialCode)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.42',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'studio_get_screenshot', arguments: {} },
          }),
        },
      );
      expect(remoteWithCode.status).toBe(200);
      const remoteOkJson = (await remoteWithCode.json()) as {
        result: { isError?: boolean; content: Array<{ type: string }> };
      };
      expect(remoteOkJson.result.isError).toBeFalsy();
      expect(remoteOkJson.result.content[1]?.type).toBe('image');

      // 6. Rotating pairing code invalidates the old code immediately
      wsClient.sendJson({ type: 'rotate_pairing_code' });
      const rotated = await wsClient.waitForMessage((m) => m.type === 'pairing_code_updated');
      const nextCode = String(rotated.pairingCode ?? '');
      expect(nextCode).toMatch(/^[A-Z0-9]{6}$/);
      expect(nextCode).not.toBe(initialCode);

      const oldCodeRejected = await fetch(
        `http://127.0.0.1:${port}/mcp?code=${encodeURIComponent(initialCode)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.42',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'studio_get_screenshot', arguments: {} },
          }),
        },
      );
      expect(oldCodeRejected.status).toBe(401);

      const newCodeAccepted = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.42',
          Authorization: `Bearer ${nextCode}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'studio_get_screenshot', arguments: {} },
        }),
      });
      expect(newCodeAccepted.status).toBe(200);
    } finally {
      wsClient.socket.destroy();
    }
  });

  it('enforces pairing code on loopback when requirePairingCode is explicitly enabled', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: true });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    hub.attachServer(srv);
    activeCleanups.push(async () => {
      hub.closeAll();
      await new Promise<void>((r) => {
        srv.close(() => r());
        srv.closeAllConnections?.();
      });
    });

    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () => resolve((srv.address() as net.AddressInfo).port));
    });

    const wsClient = await connectRawWsClient(port);
    const welcome = await wsClient.waitForMessage((m) => m.type === 'welcome');
    const code = String(welcome.pairingCode ?? '');
    wsClient.sendJson({ type: 'hello', kernelStatus: 'ready', focused: true });
    wsClient.socket.on('data', () => {
      while (wsClient.messages.length > 0) {
        const msg = wsClient.messages.shift()!;
        if (msg.type === 'rpc_request') {
          wsClient.sendJson({
            type: 'rpc_result',
            requestId: msg.requestId,
            ok: true,
            result: { ok: true },
          });
        }
      }
    });

    try {
      // Even plain localhost without X-Forwarded-For must fail 401 when forced
      const denied = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(denied.status).toBe(401);

      const endpoint = `http://127.0.0.1:${port}/mcp`;
      const pairedEndpoint = `${endpoint}?code=${encodeURIComponent(code)}`;
      const initialize = await fetch(pairedEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }),
      });
      const sessionId = initialize.headers.get('mcp-session-id');
      expect(initialize.status).toBe(200);
      expect(sessionId).toBeTruthy();

      const callContext = (id: number, url: string, headers = {}, args = {}) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': sessionId!, ...headers },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name: 'studio_get_context', arguments: args },
          }),
        });
      expect((await callContext(3, endpoint)).status).toBe(401);
      expect((await callContext(4, pairedEndpoint)).status).toBe(200);
      expect((await callContext(5, endpoint, { 'X-Studio-Pairing-Code': code })).status).toBe(200);
      expect((await callContext(6, endpoint, {}, { sessionCode: code })).status).toBe(200);
      expect((await callContext(7, endpoint)).status).toBe(401);
    } finally {
      wsClient.socket.destroy();
    }
  });

  it('hardens applyStudioOpsBatch against path traversal, prototype pollution, stale selection, custom fontSet/flow loss, nested placeholder images, delete errors, and layout conversion frames', () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. Path traversal in constantFile/styleFile rejected
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'upsert_tokens', constantFile: '../escape.json', constants: { a: '#fff' } }],
        },
      ),
    ).toThrow(/Invalid constants file path/);

    // 2. Prototype pollution in dot path rejected
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'upsert_tokens', constants: { '__proto__.polluted': 'yes' } }],
        },
      ),
    ).toThrow(/Forbidden token key segment/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // 3. Explicit activeScreenId resets stale selectedPaths so insert_nodes targets the new screen
    const crossScreen = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/hero_climate_card'],
      },
      {
        activeScreenId: 'scene_settings',
        ops: [
          {
            op: 'insert_nodes',
            nodes: [
              {
                type: 'container',
                id: 'nested_img_box',
                children: [{ type: 'image', id: 'avatar_img' }],
              },
            ],
          },
        ],
      },
    );
    expect(findNodeInBundle(crossScreen.bundle, '/scene_settings/nested_img_box')).toBeTruthy();
    expect(
      findNodeInBundle(crossScreen.bundle, '/climate_hub/hero_climate_card/nested_img_box'),
    ).toBeNull();
    // 4. Nested placeholder image propagated to bundle imageSet
    const imgIndex = crossScreen.bundle.files['images/index.json'] as {
      images?: Array<{ id: string }>;
    };
    expect(imgIndex?.images?.some((i) => i.id === 'studio_placeholder')).toBe(true);

    // 5. Existing custom fontSet entries and custom flow paths are preserved
    const customBundle = {
      files: structuredClone(starter.bundle.files),
      ...(starter.bundle.binaryAssets ? { binaryAssets: { ...starter.bundle.binaryAssets } } : {}),
    };
    customBundle.files['fontSet.json'] = {
      type: 'fontSet',
      fonts: [{ id: 'brand_display', kind: 'file', src: 'BrandDisplay.ttf', languages: ['en'] }],
    };
    const origFlow = customBundle.files['flows/main.json'];
    delete customBundle.files['flows/main.json'];
    customBundle.files['flows/custom_nav.json'] = {
      ...(origFlow as Record<string, unknown>),
      id: 'custom_nav',
    };
    const rootDoc = customBundle.files['root.json'] as { assets: string[] };
    rootDoc.assets = rootDoc.assets.map((a) =>
      a === 'flows/main.json' ? 'flows/custom_nav.json' : a,
    );

    const preserved = applyStudioOpsBatch(
      {
        bundle: customBundle,
        meta: starter.meta,
        projectName: 'Custom',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/hero_climate_card'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'brand_page',
            setInitial: true,
            children: [{ type: 'button', id: 'go_back', text: '返回' }],
          },
          {
            op: 'wire_flow',
            sourcePath: '/brand_page/go_back',
            targetScreenId: 'climate_hub',
          },
        ],
      },
    );
    const fontSetAfter = preserved.bundle.files['fontSet.json'] as {
      fonts: Array<{ id: string }>;
    };
    expect(fontSetAfter.fonts.some((f) => f.id === 'brand_display')).toBe(true);
    expect(fontSetAfter.fonts.some((f) => f.id === 'zh_CN')).toBe(true);
    const rootAfter = preserved.bundle.files['root.json'] as { assets: string[] };
    expect(rootAfter.assets).toContain('flows/custom_nav.json');
    expect(rootAfter.assets).not.toContain('flows/main.json');
    expect((preserved.bundle.files['flows/custom_nav.json'] as { initial?: string }).initial).toBe(
      'brand_page',
    );

    // 6. delete_screen failure aborts the entire transaction
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'delete_screen', screenId: 'nonexistent_screen' }],
        },
      ),
    ).toThrow();

    // 7. convert_layout to 'free' refuses without frames, and preserves positions with frames
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub/top_bar'],
          frames: [],
        },
        {
          ops: [{ op: 'convert_layout', path: '/climate_hub/top_bar', mode: 'free' }],
        },
      ),
    ).toThrow(/measured LVGL frames/);

    const topBar = findNodeInBundle(starter.bundle, '/climate_hub/top_bar');
    const topBarChildren = topBar?.children ?? [];
    const synthFrames: WasmResolvedFrame[] = [
      {
        path: '/climate_hub/top_bar',
        parentPath: '/climate_hub',
        id: 'top_bar',
        type: 'container',
        localX: 0,
        localY: 0,
        x: 0,
        y: 0,
        width: 448,
        height: 44,
        contentX: 0,
        contentY: 0,
        contentWidth: 448,
        contentHeight: 44,
        layoutType: 'flex',
        flexFlow: 'row',
        placementMode: 'flow',
      },
      ...topBarChildren.map((ch, idx) => ({
        path: `/climate_hub/top_bar/${ch.id}`,
        parentPath: '/climate_hub/top_bar',
        id: ch.id,
        type: ch.type,
        localX: idx * 200,
        localY: 6,
        x: idx * 200,
        y: 6,
        width: 140,
        height: 32,
        contentX: idx * 200,
        contentY: 6,
        contentWidth: 140,
        contentHeight: 32,
        layoutType: 'none' as const,
        flexFlow: 'column' as const,
        placementMode: 'flow' as const,
      })),
    ];
    const freed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/top_bar'],
        frames: synthFrames,
      },
      {
        ops: [{ op: 'convert_layout', path: '/climate_hub/top_bar', mode: 'free' }],
      },
    );
    const freedBar = findNodeInBundle(freed.bundle, '/climate_hub/top_bar');
    expect(freedBar?.children?.[1]?.placement?.mode).toBe('absolute');
    expect(freedBar?.children?.[1]?.placement?.x).toBe(200);
    expect(freedBar?.children?.[1]?.placement?.y).toBe(6);
  });

  it('enforces explicit sessionId isolation, same-origin CORS, expired Mcp-Session-Id 404, pairing rate-limit 429, TTL 401, and rpc_cancel on timeout', async () => {
    const hub = createStudioAgentHub({
      requirePairingCode: false,
      maxPairingFailures: 2,
      pairingRateWindowMs: 60000,
    });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    hub.attachServer(srv);
    activeCleanups.push(async () => {
      hub.closeAll();
      await new Promise<void>((r) => {
        srv.close(() => r());
        srv.closeAllConnections?.();
      });
    });

    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () => resolve((srv.address() as net.AddressInfo).port));
    });

    const ws1 = await connectRawWsClient(port);
    const w1 = await ws1.waitForMessage((m) => m.type === 'welcome');
    const sid1 = String(w1.sessionId);
    ws1.sendJson({ type: 'hello', kernelStatus: 'ready', focused: true, projectName: 'ProjA' });

    const ws2 = await connectRawWsClient(port);
    const w2 = await ws2.waitForMessage((m) => m.type === 'welcome');
    ws2.sendJson({ type: 'hello', kernelStatus: 'ready', focused: true, projectName: 'ProjB' });

    let ws2ReceivedRpc = false;
    const cancelMessages: Array<Record<string, unknown>> = [];
    ws2.socket.on('data', () => {
      while (ws2.messages.length > 0) {
        const msg = ws2.messages.shift()!;
        if (msg.type === 'rpc_request') {
          ws2ReceivedRpc = true;
          // Intentionally do not respond when method === 'slow_timeout_test'
          if (msg.method !== 'slow_timeout_test') {
            ws2.sendJson({
              type: 'rpc_result',
              requestId: msg.requestId,
              ok: true,
              result: { ok: true },
            });
          }
        } else if (msg.type === 'rpc_cancel') {
          cancelMessages.push(msg);
        }
      }
    });

    try {
      // 1. Different-port localhost Origin must be rejected (403)
      const crossPortRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:9999',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(crossPortRes.status).toBe(403);

      // 2. Expired/unknown Mcp-Session-Id must return HTTP 404
      const staleSessionRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': '00000000-0000-4000-8000-000000000000',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      });
      expect(staleSessionRes.status).toBe(404);

      // 3. Disconnect tab 1 and call RPC with explicit sessionId = sid1 -> MUST fail, NOT route to tab 2
      ws1.socket.destroy();
      const disconnectDeadline = Date.now() + 3000;
      while (hub.listPublicSessions().some((s) => s.sessionId === sid1)) {
        if (Date.now() > disconnectDeadline) {
          throw new Error(`Timed out waiting for disconnected session '${sid1}' to be removed`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }

      const missingTabRes = await fetch(`http://127.0.0.1:${port}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'apply_ops', sessionId: sid1, params: { ops: [] } }),
      });
      const missingTabJson = (await missingTabRes.json()) as { ok: boolean; error?: string };
      expect(missingTabJson.ok).toBe(false);
      expect(missingTabJson.error).toMatch(/No active UI Studio browser tab matches sessionId/);
      expect(ws2ReceivedRpc).toBe(false);

      // 4. Timeout sends rpc_cancel to browser tab
      const timeoutRes = await fetch(`http://127.0.0.1:${port}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'slow_timeout_test',
          sessionId: String(w2.sessionId),
          timeoutMs: 1000,
        }),
      });
      const timeoutJson = (await timeoutRes.json()) as { ok: boolean; error?: string };
      expect(timeoutJson.ok).toBe(false);
      expect(timeoutJson.error).toMatch(/timed out/);
      await new Promise((r) => setTimeout(r, 50));
      expect(cancelMessages.length).toBe(1);
      expect(cancelMessages[0].reason).toBe('timeout');

      // 5. Remote rate limit (maxPairingFailures: 2) triggers 429 on 3rd invalid attempt
      const badHeaders = {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.77',
      };
      const fail1 = await fetch(`http://127.0.0.1:${port}/mcp?code=WRONG1`, {
        method: 'POST',
        headers: badHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(fail1.status).toBe(401);
      const fail2 = await fetch(`http://127.0.0.1:${port}/mcp?code=WRONG2`, {
        method: 'POST',
        headers: badHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(fail2.status).toBe(401);
      const rateLimited = await fetch(`http://127.0.0.1:${port}/mcp?code=WRONG3`, {
        method: 'POST',
        headers: badHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 12,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(rateLimited.status).toBe(429);
      expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    } finally {
      ws1.socket.destroy();
      ws2.socket.destroy();
    }
  });

  it('rejects reusing an insecure Studio server when stdio MCP has requirePairingCode enabled', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: false });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    hub.attachServer(srv);
    activeCleanups.push(async () => {
      hub.closeAll();
      await new Promise<void>((r) => {
        srv.close(() => r());
        srv.closeAllConnections?.();
      });
    });
    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () => resolve((srv.address() as net.AddressInfo).port));
    });

    const runtime = createStudioMcpRuntime({
      studioUrl: `http://127.0.0.1:${port}`,
      requirePairingCode: true,
      autoOpen: false,
    });
    await expect(runtime.ensureConnectedStudioReady('AB12CD', 500)).rejects.toThrow(
      /does not enforce --require-pairing-code/,
    );
  });

  it('enforces Round-2 Agent Engine invariants (qualified styles, non-primary flow, replaceExisting:false root preservation, asset-by-ID lookup, templateRef binding merge, relative x/y, flexRow sort order, events:[] clear, move_node abort, wire_flow explicit action)', () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. Unqualified style name rejected, qualified accepted
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        { ops: [{ op: 'upsert_tokens', styles: { card: { bgColor: '#111111' } } }] },
      ),
    ).toThrow(/dot-qualified style name/);

    const withStyle = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      { ops: [{ op: 'upsert_tokens', styles: { 'hub.card': { bgColor: '#111111' } } }] },
    );
    expect(
      (withStyle.bundle.files['styles/hub.json'] as { styles: Record<string, unknown> }).styles[
        'hub.card'
      ],
    ).toBeTruthy();

    // 2. Imported screen/template whose filename != ID + non-primary screenFlow + replaceExisting:false root props
    const importedBundle = {
      files: structuredClone(starter.bundle.files),
      ...(starter.bundle.binaryAssets ? { binaryAssets: { ...starter.bundle.binaryAssets } } : {}),
    };
    const renamedScreen = structuredClone(
      importedBundle.files['screens/scene_settings.json'],
    ) as Record<string, unknown>;
    renamedScreen.commonProps = { scrollable: true };
    delete importedBundle.files['screens/scene_settings.json'];
    importedBundle.files['screens/imported_alias_page.json'] = renamedScreen;
    importedBundle.files['flows/secondary.json'] = {
      type: 'screenFlow',
      id: 'secondary',
      initial: 'scene_settings',
      screens: ['scene_settings'],
      transitions: [],
    };
    const primaryFlow = importedBundle.files['flows/main.json'] as { screens: string[] };
    primaryFlow.screens = primaryFlow.screens.filter((s) => s !== 'scene_settings');
    const rootDoc = importedBundle.files['root.json'] as { assets: string[] };
    rootDoc.assets = rootDoc.assets.map((a) =>
      a === 'screens/scene_settings.json' ? 'screens/imported_alias_page.json' : a,
    );
    rootDoc.assets.push('flows/secondary.json');

    const updatedImported = applyStudioOpsBatch(
      {
        bundle: importedBundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'scene_settings',
            replaceExisting: false,
            style: { bgColor: '#121826' },
          },
        ],
      },
    );
    // Updated in place without creating duplicate screens/scene_settings.json
    expect(updatedImported.bundle.files['screens/scene_settings.json']).toBeUndefined();
    const afterScreen = updatedImported.bundle.files['screens/imported_alias_page.json'] as {
      commonProps?: { scrollable?: boolean };
      style?: { bgColor?: string };
    };
    expect(afterScreen.commonProps?.scrollable).toBe(true);
    expect(afterScreen.style?.bgColor).toBe('#121826');
    // Still owned ONLY by secondary flow, NOT duplicated into main flow
    expect(
      (updatedImported.bundle.files['flows/main.json'] as { screens: string[] }).screens,
    ).not.toContain('scene_settings');

    // 3. templateRef patch_nodes merges bindings instead of wiping existing bindings
    const tplBatch = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_template',
            templateId: 'badge_tpl',
            node: {
              type: 'container',
              children: [{ type: 'label', id: 'txt', text: 'Hi' }],
            },
          },
          {
            op: 'instantiate_template',
            templateId: 'badge_tpl',
            parentPath: '/climate_hub',
            overrides: {
              txt: {
                bindings: { 'labelProps.text': 'statusText', 'commonProps.hidden': 'isHidden' },
              },
            },
          },
          {
            op: 'patch_nodes',
            useSelection: true,
            overrideTarget: 'txt',
            bindings: { 'labelProps.text': 'newStatusText' },
          },
        ],
      },
    );
    const badgePath = tplBatch.selectedPaths[0];
    const badgeNode = findNodeInBundle(tplBatch.bundle, badgePath);
    const txtOv = badgeNode?.overrides?.txt as { bindings?: Record<string, string> } | undefined;
    expect(txtOv?.bindings?.['labelProps.text']).toBe('newStatusText');
    expect(txtOv?.bindings?.['commonProps.hidden']).toBe('isHidden');

    // 4. placement.mode === 'relative' preserves x/y offsets + events: [] clears events + wire_flow honors action
    const relBatch = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub',
            nodes: [
              {
                type: 'button',
                id: 'rel_btn',
                text: 'Go',
                placement: { mode: 'relative', align: 'bottomRight', x: '-12dp', y: '-8dp' },
                events: [{ type: 'clicked', action: 'temp_click_action' }],
              },
            ],
          },
          {
            op: 'patch_nodes',
            paths: ['/climate_hub/rel_btn'],
            events: [],
          },
        ],
      },
    );
    const relBtn = findNodeInBundle(relBatch.bundle, '/climate_hub/rel_btn');
    expect(relBtn?.placement?.x).toBe('-12dp');
    expect(relBtn?.placement?.y).toBe('-8dp');
    expect(relBtn?.events).toBeUndefined();

    // wire_flow explicit action
    const wiredBatch = applyStudioOpsBatch(
      {
        bundle: relBatch.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/rel_btn'],
      },
      {
        ops: [
          {
            op: 'wire_flow',
            sourcePath: '/climate_hub/rel_btn',
            targetScreenId: 'scene_settings',
            action: 'open_custom_scenes',
          },
        ],
      },
    );
    const wiredBtn = findNodeInBundle(wiredBatch.bundle, '/climate_hub/rel_btn');
    expect(wiredBtn?.events?.[0]?.action).toBe('open_custom_scenes');

    // 5. convert_layout free -> flexRow sorts by X even if right child has smaller Y
    const freeToRowSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub',
            nodes: [
              {
                type: 'container',
                id: 'free_box',
                layout: { type: 'none' },
                children: [
                  {
                    type: 'button',
                    id: 'right_btn',
                    text: 'R',
                    placement: { mode: 'absolute', x: '200dp', y: '4dp' },
                  },
                  {
                    type: 'button',
                    id: 'left_btn',
                    text: 'L',
                    placement: { mode: 'absolute', x: '20dp', y: '18dp' },
                  },
                ],
              },
            ],
          },
        ],
      },
    );
    const freeFrames: WasmResolvedFrame[] = [
      {
        path: '/climate_hub/free_box/right_btn',
        parentPath: '/climate_hub/free_box',
        id: 'right_btn',
        type: 'button',
        localX: 200,
        localY: 4,
        x: 200,
        y: 4,
        width: 80,
        height: 40,
        contentX: 200,
        contentY: 4,
        contentWidth: 80,
        contentHeight: 40,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
      {
        path: '/climate_hub/free_box/left_btn',
        parentPath: '/climate_hub/free_box',
        id: 'left_btn',
        type: 'button',
        localX: 20,
        localY: 18,
        x: 20,
        y: 18,
        width: 80,
        height: 40,
        contentX: 20,
        contentY: 18,
        contentWidth: 80,
        contentHeight: 40,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
    ];
    const rowConverted = applyStudioOpsBatch(
      {
        bundle: freeToRowSeed.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/free_box'],
        frames: freeFrames,
      },
      {
        ops: [{ op: 'convert_layout', path: '/climate_hub/free_box', mode: 'flexRow' }],
      },
    );
    const freeBoxAfter = findNodeInBundle(rowConverted.bundle, '/climate_hub/free_box');
    expect(freeBoxAfter?.children?.map((c) => c.id)).toEqual(['left_btn', 'right_btn']);

    // 6. move_node failure aborts batch
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'move_node', path: '/climate_hub/nonexistent', targetPath: '/climate_hub' }],
        },
      ),
    ).toThrow(/Failed to move node/);
  });

  it('hardens proxy detection, rate-limit spoofing, CORS, multi-tab sticky writes, and MCP notifications/cancelled', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: true });
    const server = http.createServer(async (req, res) => {
      if (await hub.handleHttpRequest(req, res)) return;
      res.statusCode = 404;
      res.end('not found');
    });
    hub.attachServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Schema annotations: only studio_get_context should carry readOnlyHint: true
      const readOnlyNames = STUDIO_MCP_TOOLS.filter(
        (t) => (t as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint,
      ).map((t) => t.name);
      expect(readOnlyNames).toEqual(['studio_get_context']);

      // 2. CORS preflight on /mcp advertises MCP-Protocol-Version
      const preflight = await fetch(`${baseUrl}/mcp`, {
        method: 'OPTIONS',
        headers: { Origin: baseUrl },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-headers')).toContain(
        'MCP-Protocol-Version',
      );

      // Connect two browser tabs and capture their server-assigned sessionIds & pairing codes
      const ws1 = await connectRawWsClient(addr.port);
      const ws1Welcome = await ws1.waitForMessage((m) => m.type === 'welcome');
      const ws1Code = String(ws1Welcome.pairingCode || '');
      expect(ws1Code).toBeTruthy();
      const ws2 = await connectRawWsClient(addr.port);
      await ws2.waitForMessage((m) => m.type === 'welcome');

      try {
        // 3. RFC 7239 Forwarded / X-Forwarded-Host / True-Client-IP treated as non-loopback -> status redacted & RPC 401 without code
        for (const extraHeaders of [
          { Forwarded: 'for=203.0.113.9' },
          { 'X-Forwarded-Host': 'studio.example.com' },
          { 'True-Client-IP': '198.51.100.7' },
        ]) {
          const statusResp = await fetch(`${baseUrl}/__studio_agent/status`, {
            headers: extraHeaders,
          });
          expect(statusResp.status).toBe(200);
          const statusBody = (await statusResp.json()) as {
            requirePairingCode?: boolean;
            sessions?: unknown[];
          };
          expect(statusBody.requirePairingCode).toBe(true);
          expect(statusBody.sessions).toEqual([]);

          const rpcResp = await fetch(`${baseUrl}/__studio_agent/rpc`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...extraHeaders },
            body: JSON.stringify({ method: 'get_context', params: {} }),
          });
          expect(rpcResp.status).toBe(401);
        }

        // 4. Forged X-Forwarded-For does NOT bypass rate limit AND a valid code does NOT reset failures
        for (let i = 0; i < 6; i++) {
          const bad = await fetch(`${baseUrl}/__studio_agent/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': `198.51.100.${i + 1}`,
            },
            body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '999-999' }),
          });
          expect(bad.status).toBe(401);
        }
        // Valid code for ws1 must match, but MUST NOT clear the failure bucket
        const validProbe = await fetch(
          `${baseUrl}/__studio_agent/status?code=${encodeURIComponent(ws1Code)}`,
          {
            headers: { 'X-Forwarded-For': '203.0.113.55' },
          },
        );
        expect(validProbe.status).toBe(200);
        expect(((await validProbe.json()) as { matched?: boolean }).matched).toBe(true);
        // 4 more bad attempts with spoofed X-Forwarded-For should hit 429 (6 + 4 = 10 -> blocked on next)
        let saw429 = false;
        for (let i = 0; i < 8; i++) {
          const bad = await fetch(`${baseUrl}/__studio_agent/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Forwarded-For': `198.51.100.${100 + i}`,
            },
            body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '888-888' }),
          });
          if (bad.status === 429) {
            saw429 = true;
            break;
          }
        }
        expect(saw429).toBe(true);

        // 5. Streamable HTTP MCP sticky binding, multi-tab write isolation (409), + notifications/cancelled forwarding
        const hub2 = createStudioAgentHub({ requirePairingCode: false });
        const srv2 = http.createServer(async (req, res) => {
          if (await hub2.handleHttpRequest(req, res)) return;
          res.statusCode = 404;
          res.end('not found');
        });
        hub2.attachServer(srv2);
        await new Promise<void>((resolve) => srv2.listen(0, '127.0.0.1', () => resolve()));
        const port2 = (srv2.address() as net.AddressInfo).port;
        const url2 = `http://127.0.0.1:${port2}`;
        const tabA = await connectRawWsClient(port2);
        const tabAWelcome = await tabA.waitForMessage((m) => m.type === 'welcome');
        const tabASid = String(tabAWelcome.sessionId || '');
        const tabB = await connectRawWsClient(port2);
        await tabB.waitForMessage((m) => m.type === 'welcome');

        try {
          // Multi-tab write isolation: direct mutating RPC without sessionId/code/boundSessionId fails loudly (409)
          const ambiguousWrite = await fetch(`${url2}/__studio_agent/rpc`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ method: 'apply_ops', params: { ops: [] } }),
          });
          expect(ambiguousWrite.status).toBe(409);
          const ambiguousBody = (await ambiguousWrite.json()) as { error?: string };
          expect(ambiguousBody.error).toMatch(/Multiple UI Studio browser tabs/i);
          const initRes = await fetch(`${url2}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
          });
          expect(initRes.status).toBe(200);
          const mcpSid = initRes.headers.get('mcp-session-id')!;
          expect(mcpSid).toBeTruthy();

          const exportCall = (id: number, triggerBrowserDownload: boolean) =>
            fetch(`${url2}/mcp`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                'Mcp-Session-Id': mcpSid,
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id,
                method: 'tools/call',
                params: { name: 'studio_export_project', arguments: { triggerBrowserDownload } },
              }),
            });
          const ambiguousDownload = await exportCall(5, true);
          expect(await ambiguousDownload.json()).toMatchObject({
            result: {
              isError: true,
              content: [{ text: expect.stringMatching(/Multiple UI Studio browser tabs/i) }],
            },
          });
          expect(
            [...tabA.messages, ...tabB.messages].some((m) => m.method === 'export_project'),
          ).toBe(false);

          const status = await fetch(`${url2}/__studio_agent/status`).then((response) =>
            response.json(),
          );
          const focusedTab = status.activeSessionId === tabASid ? tabA : tabB;
          const previewExport = fetch(`${url2}/__studio_agent/rpc`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              method: 'export_project',
              params: { triggerBrowserDownload: false },
            }),
          });
          const previewRpc = await focusedTab.waitForMessage((m) => m.method === 'export_project');
          focusedTab.sendJson({
            type: 'rpc_result',
            requestId: previewRpc.requestId,
            ok: true,
            result: { ok: true },
          });
          expect((await previewExport).status).toBe(200);

          // First tool call explicitly targets tabA -> pins tabA on this MCP session
          const ctxPromise = fetch(`${url2}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
              'Mcp-Session-Id': mcpSid,
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name: 'studio_get_context', arguments: { sessionId: tabASid } },
            }),
          });
          const ctxRpc = await tabA.waitForMessage(
            (m) => m.type === 'rpc_request' && m.method === 'get_context',
          );
          tabA.sendJson({
            type: 'rpc_result',
            requestId: ctxRpc.requestId,
            ok: true,
            result: { tab: 'A' },
          });
          const ctxRes = await ctxPromise;
          expect(ctxRes.status).toBe(200);
          const ctxPayload = (await ctxRes.json()) as {
            result?: { content?: Array<{ text?: string }> };
          };
          expect(JSON.parse(ctxPayload.result?.content?.[0]?.text || '{}')).toEqual({ tab: 'A' });

          const targetedDownload = exportCall(6, true);
          const downloadRpc = await tabA.waitForMessage(
            (m) =>
              m.method === 'export_project' &&
              (m.params as { triggerBrowserDownload?: boolean })?.triggerBrowserDownload === true,
          );
          tabA.sendJson({
            type: 'rpc_result',
            requestId: downloadRpc.requestId,
            ok: true,
            result: { ok: true },
          });
          expect(await (await targetedDownload).json()).toMatchObject({
            result: { content: [{ text: expect.stringMatching(/"ok": true/) }] },
          });

          // Start an in-flight apply_ops call and send notifications/cancelled for id 3
          const inflightPromise = fetch(`${url2}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
              'Mcp-Session-Id': mcpSid,
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: { name: 'studio_apply_ops', arguments: { ops: [] } },
            }),
          });
          const applyRpc = await tabA.waitForMessage(
            (m) => m.type === 'rpc_request' && m.method === 'apply_ops',
          );
          const cancelRes = await fetch(`${url2}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
              'Mcp-Session-Id': mcpSid,
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/cancelled',
              params: { requestId: 3, reason: 'client_cancelled' },
            }),
          });
          expect(cancelRes.status).toBe(202);
          const cancelMsg = await tabA.waitForMessage(
            (m) => m.type === 'rpc_cancel' && m.requestId === applyRpc.requestId,
          );
          expect(cancelMsg.requestId).toBe(applyRpc.requestId);
          tabA.sendJson({
            type: 'rpc_result',
            requestId: applyRpc.requestId,
            ok: false,
            alreadyCommitted: false,
            error: 'Edit cancelled before commit',
          });
          const inflightResp = await inflightPromise;
          const inflightJson = (await inflightResp.json()) as {
            result?: { isError?: boolean; content?: Array<{ text?: string }> };
          };
          expect(inflightJson.result?.isError).toBe(true);
          expect(inflightJson.result?.content?.[0]?.text).toMatch(/cancelled/i);
          expect(JSON.parse(inflightJson.result!.content![0].text!)).toMatchObject({
            alreadyCommitted: false,
            commitStatus: 'not_committed',
          });

          // Disconnect sticky-a -> next call MUST fail loudly instead of silently migrating to sticky-b
          tabA.socket.destroy();
          await new Promise((r) => setTimeout(r, 40));
          const afterDisconnect = await fetch(`${url2}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
              'Mcp-Session-Id': mcpSid,
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 4,
              method: 'tools/call',
              params: { name: 'studio_get_context', arguments: {} },
            }),
          });
          const afterJson = (await afterDisconnect.json()) as {
            result?: { isError?: boolean; content?: Array<{ text?: string }> };
          };
          expect(afterJson.result?.isError).toBe(true);
          expect(afterJson.result?.content?.[0]?.text).toMatch(/disconnected/i);
        } finally {
          tabA.socket.destroy();
          tabB.socket.destroy();
          hub2.closeAll();
          await new Promise<void>((resolve) => srv2.close(() => resolve()));
        }
      } finally {
        ws1.socket.destroy();
        ws2.socket.destroy();
      }
    } finally {
      hub.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('fails fast on stdio pairing mismatch and refuses HTTP redirects without leaking sessionCode', async () => {
    let statusHitCount = 0;
    const redirectServer = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/redirect-me')) {
        res.statusCode = 307;
        res.setHeader('Location', 'http://127.0.0.1:9/stolen');
        res.end();
        return;
      }
      statusHitCount++;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          connected: true,
          sessionCount: 1,
          requirePairingCode: true,
          matched: false,
        }),
      );
    });
    await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (redirectServer.address() as net.AddressInfo).port;
    try {
      const runtime = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${port}`,
        sessionCode: '000-000',
        autoOpen: false,
      });
      const res = await runtime.handleRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_get_context', arguments: {} },
      });
      expect((res as { result?: { isError?: boolean } }).result?.isError).toBe(true);
      expect(statusHitCount).toBe(1);

      const redirRuntime = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${port}/redirect-me`,
        sessionCode: '123-456',
        autoOpen: false,
      });
      const redirRes = await redirRuntime.handleRpcMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'studio_get_context', arguments: {} },
      });
      expect((redirRes as { result?: { isError?: boolean } }).result?.isError).toBe(true);
      expect(JSON.stringify(redirRes)).toMatch(/redirect/i);
    } finally {
      await new Promise<void>((resolve) => redirectServer.close(() => resolve()));
    }
  });

  it('fixes templateRef overrides/wire_flow, textInput text, styleSet color replace, strict upsert/delete, and full inspect_screen', () => {
    const starter = createClimateHubBenchmarkBundle();
    // 1. Seed a template + instance + textInput + styleSet + extra screen
    const seeded = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'detail_page',
            children: [
              {
                type: 'textInput',
                id: 'wifi_input',
                textInputProps: { placeholder: 'SSID' },
              },
            ],
          },
          {
            op: 'upsert_template',
            templateId: 'ctrl_card',
            node: {
              type: 'slider',
              id: 'root',
              rangeProps: { min: 0, max: 100, value: 25 },
              events: [{ type: 'clicked', action: 'inherited_click' }],
            },
          },
          {
            op: 'upsert_tokens',
            styles: {
              'hub.accent_box': { bgColor: '#123456', borderColor: '#123456' },
            },
          },
          {
            op: 'instantiate_template',
            templateId: 'ctrl_card',
            parentPath: '/climate_hub',
          },
        ],
      },
    );
    const instPath = seeded.selectedPaths[0];
    expect(instPath).toMatch(/^\/climate_hub\//);

    // 2. wire_flow on templateRef writes overrides['.'].events, NOT top-level node.events
    const wired = applyStudioOpsBatch(
      {
        bundle: seeded.bundle,
        meta: seeded.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'wire_flow',
            sourcePath: instPath,
            targetScreenId: 'detail_page',
            action: 'open_detail_from_card',
          },
        ],
      },
    );
    const wiredInst = findNodeInBundle(wired.bundle, instPath);
    expect(wiredInst?.events).toBeUndefined();
    expect(
      (wiredInst?.overrides?.['.'] as { events?: Array<{ action?: string }> } | undefined)?.events,
    ).toEqual([{ type: 'clicked', action: 'open_detail_from_card' }]);

    // 3. patch_nodes on templateRef supports rangeProps/layout/events:[] and preserves explicit events: []
    const patchedTpl = applyStudioOpsBatch(
      {
        bundle: wired.bundle,
        meta: wired.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targets: [instPath],
            rangeProps: { value: 80 },
            layout: { type: 'flex', flexFlow: 'row', gap: '8dp' },
            events: [],
          },
        ],
      },
    );
    const patchedInst = findNodeInBundle(patchedTpl.bundle, instPath);
    const rootOv = patchedInst?.overrides?.['.'] as Record<string, unknown> | undefined;
    expect(rootOv?.rangeProps).toEqual({ value: 80 });
    expect(rootOv?.layout).toMatchObject({ type: 'flex', flexFlow: 'row' });
    expect(rootOv?.events).toEqual([]);

    // Empty patch on templateRef throws instead of silently returning ok
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: patchedTpl.bundle,
          meta: patchedTpl.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'patch_nodes', targets: [instPath] }],
        },
      ),
    ).toThrow(/no supported override fields/i);

    // 4. patch_nodes `text` on textInput writes textInputProps.text, NOT labelProps
    const patchedInput = applyStudioOpsBatch(
      {
        bundle: patchedTpl.bundle,
        meta: patchedTpl.meta,
        projectName: 'Test',
        activeScreenId: 'detail_page',
        selectedPaths: ['/detail_page'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targets: ['/detail_page/wifi_input'],
            text: '我的WiFi',
            animations: [{ id: 'fade_in', property: 'opacity', from: 0, to: 1, durationMs: 200 }],
          },
        ],
      },
    );
    const inputNode = findNodeInBundle(patchedInput.bundle, '/detail_page/wifi_input');
    expect(inputNode?.textInputProps?.text).toBe('我的WiFi');
    expect(inputNode?.labelProps).toBeUndefined();
    expect(inputNode?.style?.font).toBe('${font.zh_CN}');

    // 5. inspectStudioScreenTree preserves textInputProps & animations
    const inspected = inspectStudioScreenTree(
      {
        bundle: patchedInput.bundle,
        meta: patchedInput.meta,
        projectName: 'Test',
        activeScreenId: 'detail_page',
        selectedPaths: ['/detail_page'],
        frames: [],
      },
      { screenId: 'detail_page', targetPath: '/detail_page/wifi_input' },
    );
    const tree = inspected.tree as Record<string, unknown>;
    expect(tree.textInputProps).toMatchObject({ placeholder: 'SSID', text: '我的WiFi' });
    expect(Array.isArray(tree.animations)).toBe(true);

    // 6. Project-wide batch_replace_color updates styleSet files; screen-scoped does NOT
    const scopedColor = applyStudioOpsBatch(
      {
        bundle: patchedInput.bundle,
        meta: patchedInput.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'batch_replace_color',
            fromColor: '#123456',
            toColor: '#ABCDEF',
            scopeScreenId: 'climate_hub',
          },
        ],
      },
    );
    const styleFileScoped = Object.values(scopedColor.bundle.files).find(
      (f) => f && typeof f === 'object' && (f as { type?: string }).type === 'styleSet',
    ) as { styles?: Record<string, Record<string, unknown>> } | undefined;
    expect(styleFileScoped?.styles?.['hub.accent_box']?.bgColor).toBe('#123456');

    const globalColor = applyStudioOpsBatch(
      {
        bundle: patchedInput.bundle,
        meta: patchedInput.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [{ op: 'batch_replace_color', fromColor: '#123456', toColor: '#ABCDEF' }],
      },
    );
    const styleFileGlobal = Object.values(globalColor.bundle.files).find(
      (f) => f && typeof f === 'object' && (f as { type?: string }).type === 'styleSet',
    ) as { styles?: Record<string, Record<string, unknown>> } | undefined;
    expect(styleFileGlobal?.styles?.['hub.accent_box']?.bgColor).toBe('#ABCDEF');

    // 7. upsert_screen rejects missing/blank screenId
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'upsert_screen', screenId: '   ' }],
        },
      ),
    ).toThrow(/valid screenId/i);

    // 8. delete_nodes rejects nonexistent paths
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: starter.bundle,
          meta: starter.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [{ op: 'delete_nodes', paths: ['/climate_hub/does_not_exist'] }],
        },
      ),
    ).toThrow(/not found/i);
  });

  it('enforces Round 4 hub/stdio/engine invariants: non-colliding asset paths, stale convert_layout guard, move_node meta remap, templateRef inherited events/layout/id, trusted proxy rate-limit isolation, scoped MCP cancel, and stdio pre-ready cancel', async () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. upsert_screen & upsert_template NEVER overwrite an occupied file with a different asset ID
    const occupiedBundle = structuredClone(starter.bundle);
    occupiedBundle.files['screens/details.json'] = {
      type: 'viewScreen',
      id: 'custom_existing',
      node: { type: 'container', id: 'custom_existing', children: [] },
    };
    occupiedBundle.files['templates/badge.json'] = {
      type: 'viewTemplate',
      id: 'custom_tpl',
      node: { type: 'container', children: [] },
    };
    const nonOverwriting = applyStudioOpsBatch(
      {
        bundle: occupiedBundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'details',
            children: [{ type: 'label', id: 't', text: 'New' }],
          },
          { op: 'upsert_template', templateId: 'badge', node: { type: 'label', text: 'B' } },
        ],
      },
    );
    expect((nonOverwriting.bundle.files['screens/details.json'] as { id?: string })?.id).toBe(
      'custom_existing',
    );
    expect((nonOverwriting.bundle.files['screens/details_2.json'] as { id?: string })?.id).toBe(
      'details',
    );
    expect((nonOverwriting.bundle.files['templates/badge.json'] as { id?: string })?.id).toBe(
      'custom_tpl',
    );
    expect((nonOverwriting.bundle.files['templates/badge_2.json'] as { id?: string })?.id).toBe(
      'badge',
    );

    // 2. wire_flow on templateRef preserves inherited master template events; insert_nodes templateRef keeps layout; instantiate_template honors id
    const tplSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'target_pg',
            children: [],
          },
          {
            op: 'upsert_template',
            templateId: 'hero_tile',
            node: {
              type: 'container',
              layout: { type: 'flex', flexFlow: 'row', gap: '8dp' },
              events: [
                {
                  type: 'valueChanged',
                  effects: [{ type: 'setVar', key: 'tileVal', value: '1' }],
                },
              ],
            },
          },
          {
            op: 'instantiate_template',
            templateId: 'hero_tile',
            parentPath: '/climate_hub',
            id: 'stats_card',
          },
          {
            op: 'wire_flow',
            sourcePath: '/climate_hub/stats_card',
            targetScreenId: 'target_pg',
            action: 'open_target_from_stats',
          },
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub',
            nodes: [
              {
                type: 'templateRef',
                id: 'col_tile',
                templateId: 'hero_tile',
                layout: 'column',
              },
            ],
          },
        ],
      },
    );
    const statsCard = findNodeInBundle(tplSeed.bundle, '/climate_hub/stats_card');
    expect(statsCard?.type).toBe('templateRef');
    const statsEvents = (
      statsCard?.overrides?.['.'] as { events?: Array<{ type?: string; action?: string }> }
    )?.events;
    expect(statsEvents?.some((e) => e.type === 'valueChanged')).toBe(true);
    expect(
      statsEvents?.some((e) => e.type === 'clicked' && e.action === 'open_target_from_stats'),
    ).toBe(true);
    const colTile = findNodeInBundle(tplSeed.bundle, '/climate_hub/col_tile');
    expect((colTile?.overrides?.['.'] as { layout?: { flexFlow?: string } })?.layout).toMatchObject(
      {
        type: 'flex',
        flexFlow: 'column',
      },
    );

    // Duplicate explicit id in instantiate_template throws
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: tplSeed.bundle,
          meta: tplSeed.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub'],
        },
        {
          ops: [
            {
              op: 'instantiate_template',
              templateId: 'hero_tile',
              parentPath: '/climate_hub',
              id: 'stats_card',
            },
          ],
        },
      ),
    ).toThrow(/already exists/i);

    // 3. convert_layout in the same batch after patch_nodes throws stale-frame error
    const boxSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub',
            nodes: [
              {
                type: 'container',
                id: 'flex_box',
                layout: 'row',
                children: [
                  { type: 'label', id: 'lbl_a', text: 'A' },
                  { type: 'label', id: 'lbl_b', text: 'B' },
                ],
              },
              {
                type: 'container',
                id: 'dest_box',
                layout: 'column',
              },
            ],
          },
        ],
      },
    );
    const boxFrames: WasmResolvedFrame[] = [
      {
        path: '/climate_hub/flex_box/lbl_a',
        parentPath: '/climate_hub/flex_box',
        id: 'lbl_a',
        type: 'label',
        localX: 0,
        localY: 0,
        x: 0,
        y: 0,
        width: 40,
        height: 20,
        contentX: 0,
        contentY: 0,
        contentWidth: 40,
        contentHeight: 20,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'flow',
      },
      {
        path: '/climate_hub/flex_box/lbl_b',
        parentPath: '/climate_hub/flex_box',
        id: 'lbl_b',
        type: 'label',
        localX: 48,
        localY: 0,
        x: 48,
        y: 0,
        width: 40,
        height: 20,
        contentX: 48,
        contentY: 0,
        contentWidth: 40,
        contentHeight: 20,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'flow',
      },
    ];
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: boxSeed.bundle,
          meta: boxSeed.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub/flex_box'],
          frames: boxFrames,
        },
        {
          ops: [
            { op: 'patch_nodes', targets: ['/climate_hub/flex_box'], layout: { gap: '24dp' } },
            { op: 'convert_layout', path: '/climate_hub/flex_box', mode: 'free' },
          ],
        },
      ),
    ).toThrow(/stale/i);

    // 4. move_node remaps meta.bindingFormats and meta.nodes for the moved subtree
    const metaWithNodeInfo = {
      ...boxSeed.meta,
      bindingFormats: {
        ...boxSeed.meta.bindingFormats,
        '/climate_hub/flex_box/lbl_a': { suffix: '%' },
      },
      nodes: {
        ...boxSeed.meta.nodes,
        '/climate_hub/flex_box': { locked: true },
        '/climate_hub/flex_box/lbl_a': { locked: true },
      },
    };
    const movedSubtree = applyStudioOpsBatch(
      {
        bundle: boxSeed.bundle,
        meta: metaWithNodeInfo,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub/flex_box'],
        frames: boxFrames,
      },
      {
        ops: [
          {
            op: 'move_node',
            path: '/climate_hub/flex_box',
            targetPath: '/climate_hub/dest_box',
            position: 'inside',
          },
        ],
      },
    );
    expect(movedSubtree.meta.bindingFormats?.['/climate_hub/dest_box/flex_box/lbl_a']).toEqual({
      suffix: '%',
    });
    expect(movedSubtree.meta.bindingFormats?.['/climate_hub/flex_box/lbl_a']).toBeUndefined();
    expect(movedSubtree.meta.nodes?.['/climate_hub/dest_box/flex_box']?.locked).toBe(true);
    expect(movedSubtree.meta.nodes?.['/climate_hub/dest_box/flex_box/lbl_a']?.locked).toBe(true);
    expect(movedSubtree.meta.nodes?.['/climate_hub/flex_box']).toBeUndefined();

    // 5. Trusted proxy mode isolates per-client rate limiting by the rightmost XFF entry.
    const proxyHub = createStudioAgentHub({
      requirePairingCode: true,
      trustProxy: true,
      maxPairingFailures: 2,
    });
    const proxySrv = http.createServer(async (req, res) => {
      if (await proxyHub.handleHttpRequest(req, res)) return;
      res.statusCode = 404;
      res.end();
    });
    proxyHub.attachServer(proxySrv);
    await new Promise<void>((resolve) => proxySrv.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (proxySrv.address() as net.AddressInfo).port;
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    const wsTab = await connectRawWsClient(proxyPort);
    const welcome = await wsTab.waitForMessage((m) => m.type === 'welcome');
    const validCode = String(welcome.pairingCode || '');

    try {
      // Attacker IP (203.0.113.10) spoofing left XFF hops still hits 429 on 3rd bad attempt
      for (let i = 0; i < 2; i++) {
        const bad = await fetch(`${proxyUrl}/__studio_agent/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${i + 1}, 203.0.113.10`,
          },
          body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '000-000' }),
        });
        expect(bad.status).toBe(401);
      }
      const blocked = await fetch(`${proxyUrl}/__studio_agent/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.99, 203.0.113.10',
        },
        body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '000-000' }),
      });
      expect(blocked.status).toBe(429);

      // Different real client IP (203.0.113.20) behind the SAME reverse proxy is NOT blocked!
      const otherClientStatus = await fetch(
        `${proxyUrl}/__studio_agent/status?code=${encodeURIComponent(validCode)}`,
        {
          headers: { 'X-Forwarded-For': '203.0.113.20' },
        },
      );
      expect(otherClientStatus.status).toBe(200);
      expect(((await otherClientStatus.json()) as { matched?: boolean }).matched).toBe(true);

      // Scoped HTTP MCP cancellation: anonymous cancel without Mcp-Session-Id or matching code CANNOT cancel another client's RPC
      const mcpReqPromise = fetch(`${proxyUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'X-Studio-Pairing-Code': validCode,
          'X-Forwarded-For': '203.0.113.20',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 77,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      const rpcReq = await wsTab.waitForMessage(
        (m) => m.type === 'rpc_request' && m.method === 'get_context',
      );
      // Unauthenticated cancel with same requestId=77 must NOT cancel the valid client's RPC
      const rogueCancel = await fetch(`${proxyUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'X-Forwarded-For': '203.0.113.30',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: 77 },
        }),
      });
      expect(rogueCancel.status).toBe(202);
      await new Promise((r) => setTimeout(r, 30));
      // Now reply from browser tab -> original client still succeeds cleanly!
      wsTab.sendJson({
        type: 'rpc_result',
        requestId: rpcReq.requestId,
        ok: true,
        result: { survivedRogueCancel: true },
      });
      const mcpResp = await mcpReqPromise;
      expect(mcpResp.status).toBe(200);
      expect(await mcpResp.text()).toContain('survivedRogueCancel');
    } finally {
      wsTab.socket.destroy();
      proxyHub.closeAll();
      await new Promise<void>((resolve) => proxySrv.close(() => resolve()));
    }

    // 6. Stdio MCP request cancelled during ensureConnectedStudioReady wait MUST NOT send POST /__studio_agent/rpc
    let rpcSentCount = 0;
    let statusProbeCount = 0;
    const bootingSrv = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/__studio_agent/status')) {
        statusProbeCount++;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            connected: true,
            requirePairingCode: false,
            sessions: [{ sessionId: 's1', kernelStatus: 'booting' }],
          }),
        );
        return;
      }
      if ((req.url || '').startsWith('/__studio_agent/rpc')) {
        rpcSentCount++;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, result: {} }));
    });
    await new Promise<void>((resolve) => bootingSrv.listen(0, '127.0.0.1', () => resolve()));
    const bootingPort = (bootingSrv.address() as net.AddressInfo).port;
    try {
      const stdioRuntime = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${bootingPort}`,
        autoOpen: false,
      });
      const pendingCall = stdioRuntime.handleRpcMessage({
        jsonrpc: '2.0',
        id: 88,
        method: 'tools/call',
        params: { name: 'studio_apply_ops', arguments: { ops: [{ op: 'auto_repair' }] } },
      });
      // Wait until at least one status probe happened while kernelStatus === 'booting'
      const waitStart = Date.now();
      while (statusProbeCount === 0 && Date.now() - waitStart < 2000) {
        await new Promise((r) => setTimeout(r, 20));
      }
      await stdioRuntime.handleRpcMessage({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 88 },
      });
      const callResult = (await pendingCall) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      expect(callResult.result?.isError).toBe(true);
      expect(callResult.result?.content?.[0]?.text).toMatch(/cancelled/i);
      expect(rpcSentCount).toBe(0);
    } finally {
      await new Promise<void>((resolve) => bootingSrv.close(() => resolve()));
    }
  });

  it('enforces Round 5 invariants: replaceExisting:false action preservation, cross-screen insert selection sync, move_node stale-frame guard, templateRef convert_layout rejection & partial layout patch, strict proxy header, unknown WS upgrade rejection, redirect code redaction, and explicit missing dir error', async () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. upsert_screen(replaceExisting: false) with children preserves existing button action IDs
    const screenSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'nav_page',
            children: [
              {
                type: 'button',
                id: 'go_home',
                text: 'Home',
                events: [{ type: 'clicked', action: 'go_home_act' }],
              },
            ],
          },
        ],
      },
    );
    const screenUpdated = applyStudioOpsBatch(
      {
        bundle: screenSeed.bundle,
        meta: screenSeed.meta,
        projectName: 'Test',
        activeScreenId: 'nav_page',
        selectedPaths: ['/nav_page'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'nav_page',
            replaceExisting: false,
            children: [
              {
                type: 'button',
                id: 'go_home',
                text: 'Home v2',
                events: [{ type: 'clicked', action: 'go_home_act' }],
              },
            ],
          },
        ],
      },
    );
    const keptBtn = findNodeInBundle(screenUpdated.bundle, '/nav_page/go_home');
    expect(keptBtn?.events?.[0]?.action).toBe('go_home_act');

    // 2. insert_nodes into a non-active screen switches activeScreenId when selecting inserted nodes
    const crossInsert = applyStudioOpsBatch(
      {
        bundle: screenUpdated.bundle,
        meta: screenUpdated.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'insert_nodes',
            parentPath: '/nav_page',
            nodes: [{ type: 'label', id: 'cross_lbl', text: 'Hi' }],
          },
        ],
      },
    );
    expect(crossInsert.activeScreenId).toBe('nav_page');
    expect(crossInsert.selectedPaths).toEqual(['/nav_page/cross_lbl']);

    // 3. templateRef: convert_layout rejects, and patch_nodes partial layout { gap } does NOT inject flexFlow:'column'
    const tplBatch = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_template',
            templateId: 'row_card',
            node: {
              type: 'container',
              layout: { type: 'flex', flexFlow: 'row', gap: '8dp' },
            },
          },
          {
            op: 'instantiate_template',
            templateId: 'row_card',
            parentPath: '/climate_hub',
            id: 'row_inst',
          },
          {
            op: 'patch_nodes',
            targets: ['/climate_hub/row_inst'],
            layout: { gap: '20dp' },
          },
        ],
      },
    );
    const rowInst = findNodeInBundle(tplBatch.bundle, '/climate_hub/row_inst');
    const rowOvLayout = (rowInst?.overrides?.['.'] as { layout?: Record<string, unknown> })?.layout;
    expect(rowOvLayout).toEqual({ gap: '20dp' });
    expect(rowOvLayout?.flexFlow).toBeUndefined();

    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: tplBatch.bundle,
          meta: tplBatch.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub/row_inst'],
        },
        {
          ops: [{ op: 'convert_layout', path: '/climate_hub/row_inst', mode: 'flexColumn' }],
        },
      ),
    ).toThrow(/templateRef/i);

    // 4. move_node into free-layout container after prior mutation in same batch throws stale-frame error
    const freeSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'insert_nodes',
            parentPath: '/climate_hub',
            nodes: [
              {
                type: 'container',
                id: 'src_free',
                layout: 'free',
                children: [
                  {
                    type: 'label',
                    id: 'mover',
                    text: 'M',
                    placement: { mode: 'absolute', x: '10dp', y: '10dp' },
                  },
                ],
              },
              { type: 'container', id: 'dst_free', layout: 'free' },
            ],
          },
        ],
      },
    );
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: freeSeed.bundle,
          meta: freeSeed.meta,
          projectName: 'Test',
          activeScreenId: 'climate_hub',
          selectedPaths: ['/climate_hub/src_free/mover'],
        },
        {
          ops: [
            {
              op: 'patch_nodes',
              targets: ['/climate_hub/src_free/mover'],
              placement: { x: '80dp', y: '40dp' },
            },
            {
              op: 'move_node',
              path: '/climate_hub/src_free/mover',
              targetPath: '/climate_hub/dst_free',
              position: 'inside',
            },
          ],
        },
      ),
    ).toThrow(/stale/i);

    // 5. An explicitly trusted X-Real-IP ignores CF-Connecting-IP. Unknown upgrades return 404.
    const strictProxyHub = createStudioAgentHub({
      requirePairingCode: true,
      trustProxy: 'x-real-ip',
      maxPairingFailures: 2,
    });
    const strictProxySrv = http.createServer(async (req, res) => {
      if (await strictProxyHub.handleHttpRequest(req, res)) return;
      res.statusCode = 404;
      res.end();
    });
    strictProxyHub.attachServer(strictProxySrv, { rejectUnknownUpgrades: true });
    await new Promise<void>((resolve) => strictProxySrv.listen(0, '127.0.0.1', () => resolve()));
    const strictPort = (strictProxySrv.address() as net.AddressInfo).port;
    const strictUrl = `http://127.0.0.1:${strictPort}`;
    try {
      for (let i = 0; i < 2; i++) {
        const res = await fetch(`${strictUrl}/__studio_agent/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Real-IP': '198.51.100.77',
            'CF-Connecting-IP': `203.0.113.${i + 1}`,
          },
          body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '000-000' }),
        });
        expect(res.status).toBe(401);
      }
      const blocked = await fetch(`${strictUrl}/__studio_agent/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': '198.51.100.77',
          'CF-Connecting-IP': '203.0.113.99',
        },
        body: JSON.stringify({ method: 'get_context', params: {}, sessionCode: '000-000' }),
      });
      expect(blocked.status).toBe(429);

      // Unknown WS upgrade path is rejected with 404 cleanly instead of hanging open
      const upgradeStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: strictPort,
          path: '/not-agent-ws',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          },
        });
        req.on('response', (r) => resolve(r.statusCode || 0));
        req.on('error', reject);
        req.end();
      });
      expect(upgradeStatus).toBe(404);
    } finally {
      strictProxyHub.closeAll();
      await new Promise<void>((resolve) => strictProxySrv.close(() => resolve()));
    }

    // 6. Stdio redirect error redacts `?code=` AND missing explicit dir fails loudly instead of falling back
    const redirSrv = http.createServer((_req, res) => {
      res.writeHead(307, { Location: 'https://studio.example.com/?code=SECRET1' });
      res.end();
    });
    await new Promise<void>((resolve) => redirSrv.listen(0, '127.0.0.1', () => resolve()));
    const redirPort = (redirSrv.address() as net.AddressInfo).port;
    try {
      const rt = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${redirPort}`,
        sessionCode: 'SECRET1',
        autoOpen: false,
      });
      const res = (await rt.handleRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_get_context', arguments: {} },
      })) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
      expect(res.result?.isError).toBe(true);
      const errText = res.result?.content?.[0]?.text || '';
      expect(errText).toMatch(/redirect/i);
      expect(errText).not.toContain('SECRET1');
    } finally {
      await new Promise<void>((resolve) => redirSrv.close(() => resolve()));
    }

    const freePortSrv = http.createServer();
    await new Promise<void>((resolve) => freePortSrv.listen(0, '127.0.0.1', () => resolve()));
    const unusedPort = (freePortSrv.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => freePortSrv.close(() => resolve()));
    const badDirRt = createStudioMcpRuntime({
      host: '127.0.0.1',
      port: unusedPort,
      dir: path.join(os.tmpdir(), 'definitely-missing-ui-studio-dist-dir'),
      autoOpen: false,
    });
    const badDirRes = (await badDirRt.handleRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'studio_get_context', arguments: {} },
    })) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    expect(badDirRes.result?.isError).toBe(true);
    expect(badDirRes.result?.content?.[0]?.text).toMatch(/index\.html/i);
  });

  it('enforces Round 6 invariants: WS empty-fragment cap, unpaired MCP init cannot evict paired session, useSelection priority, raw hyphenated ID match, cross-screen instantiate/replace sync, templateRef textInput text, CJK ${font.default} upgrade, and slide stagger frames', async () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. Raw hyphenated ID match in upsert_screen & upsert_template
    const hyphenBundle = structuredClone(starter.bundle);
    hyphenBundle.files['screens/saved-screen.json'] = {
      type: 'viewScreen',
      id: 'saved-screen',
      node: {
        type: 'container',
        id: 'saved-screen',
        children: [
          {
            type: 'label',
            id: 'en_lbl',
            style: { font: '${font.default}' },
            labelProps: { text: 'Hello' },
          },
          {
            type: 'label',
            id: 'other_lbl',
            labelProps: { text: 'Other' },
          },
        ],
      },
    };
    hyphenBundle.files['templates/saved-tpl.json'] = {
      type: 'viewTemplate',
      id: 'saved-tpl',
      node: { type: 'textInput', textInputProps: { placeholder: 'Name' } },
    };

    const rawUpdated = applyStudioOpsBatch(
      {
        bundle: hyphenBundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'saved-screen',
        selectedPaths: ['/saved-screen/en_lbl'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'saved-screen',
            replaceExisting: false,
            style: { bgColor: '#101010' },
          },
          {
            op: 'upsert_template',
            templateId: 'saved-tpl',
            node: { type: 'textInput', textInputProps: { placeholder: 'Updated' } },
          },
        ],
      },
    );
    expect((rawUpdated.bundle.files['screens/saved-screen.json'] as { id?: string })?.id).toBe(
      'saved-screen',
    );
    expect(rawUpdated.bundle.files['screens/saved_screen.json']).toBeUndefined();
    expect((rawUpdated.bundle.files['templates/saved-tpl.json'] as { id?: string })?.id).toBe(
      'saved-tpl',
    );
    expect(rawUpdated.bundle.files['templates/saved_tpl.json']).toBeUndefined();

    // 2. patch_nodes with useSelection: true prioritizes selectedPaths over targets, AND upgrades ${font.default} to ${font.zh_CN}
    const selPatched = applyStudioOpsBatch(
      {
        bundle: rawUpdated.bundle,
        meta: rawUpdated.meta,
        projectName: 'Test',
        activeScreenId: 'saved-screen',
        selectedPaths: ['/saved-screen/en_lbl'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            useSelection: true,
            targets: ['/saved-screen/other_lbl'],
            text: '中文标题',
          },
        ],
      },
    );
    const enLbl = findNodeInBundle(selPatched.bundle, '/saved-screen/en_lbl');
    const otherLbl = findNodeInBundle(selPatched.bundle, '/saved-screen/other_lbl');
    expect(enLbl?.labelProps?.text).toBe('中文标题');
    expect(enLbl?.style?.font).toBe('${font.zh_CN}');
    expect(otherLbl?.labelProps?.text).toBe('Other');

    // 3. Cross-screen instantiate_template syncs activeScreenId + templateRef textInput text writes textInputProps.text
    const crossTpl = applyStudioOpsBatch(
      {
        bundle: selPatched.bundle,
        meta: selPatched.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'instantiate_template',
            templateId: 'saved-tpl',
            parentPath: '/saved-screen',
            id: 'input_inst',
          },
          {
            op: 'patch_nodes',
            targets: ['/saved-screen/input_inst'],
            text: '输入内容',
          },
        ],
      },
    );
    expect(crossTpl.activeScreenId).toBe('saved-screen');
    expect(crossTpl.selectedPaths).toEqual(['/saved-screen/input_inst']);
    const inputInst = findNodeInBundle(crossTpl.bundle, '/saved-screen/input_inst');
    const inputOv = inputInst?.overrides?.['.'] as {
      textInputProps?: { text?: string };
      labelProps?: unknown;
    };
    expect(inputOv?.textInputProps?.text).toBe('输入内容');
    expect(inputOv?.labelProps).toBeUndefined();

    // 4. apply_stagger_entrance(preset: 'slide') uses fresh initialFrameMap to generate slide animations
    const slideSeed = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'slide_pg',
            layout: 'free',
            children: [
              {
                type: 'container',
                id: 'card_1',
                placement: {
                  mode: 'absolute',
                  x: '20dp',
                  y: '40dp',
                  width: '120dp',
                  height: '60dp',
                },
              },
            ],
          },
        ],
      },
    );
    const slideFrames: WasmResolvedFrame[] = [
      {
        path: '/slide_pg/card_1',
        parentPath: '/slide_pg',
        id: 'card_1',
        type: 'container',
        localX: 20,
        localY: 40,
        x: 20,
        y: 40,
        width: 120,
        height: 60,
        contentX: 20,
        contentY: 40,
        contentWidth: 120,
        contentHeight: 60,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
    ];
    const slided = applyStudioOpsBatch(
      {
        bundle: slideSeed.bundle,
        meta: slideSeed.meta,
        projectName: 'Test',
        activeScreenId: 'slide_pg',
        selectedPaths: ['/slide_pg'],
        frames: slideFrames,
      },
      {
        ops: [{ op: 'apply_stagger_entrance', screenId: 'slide_pg', preset: 'slide' }],
      },
    );
    const slidedCard = findNodeInBundle(slided.bundle, '/slide_pg/card_1');
    const animProps = (slidedCard?.animations ?? []).map((a) => a.property);
    expect(animProps.some((p) => p === 'y' || p === 'x' || p === 'translateY')).toBe(true);

    // 5. Hub WS empty-fragment flood is closed cleanly AND unauthenticated initialize spam cannot evict paired MCP session
    const hub = createStudioAgentHub({ requirePairingCode: true });
    const srv = http.createServer(async (req, res) => {
      if (await hub.handleHttpRequest(req, res)) return;
      res.statusCode = 404;
      res.end();
    });
    hub.attachServer(srv, { rejectUnknownUpgrades: true });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as net.AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;
    const validWs = await connectRawWsClient(port);
    const welcome = await validWs.waitForMessage((m) => m.type === 'welcome');
    const validCode = String(welcome.pairingCode || '');

    try {
      // Paired MCP session
      const pairedInit = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'X-Studio-Pairing-Code': validCode,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      expect(pairedInit.status).toBe(200);
      const pairedSid = pairedInit.headers.get('mcp-session-id')!;

      // Flood 60 unauthenticated initialize calls -> MUST NOT evict pairedSid
      for (let i = 0; i < 60; i++) {
        const r = await fetch(`${url}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 100 + i, method: 'initialize', params: {} }),
        });
        expect([401, 429]).toContain(r.status);
        expect(r.headers.get('mcp-session-id')).toBeNull();
      }

      // Paired session is STILL alive (tools/list returns 200, NOT 404)
      const stillAlive = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': pairedSid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      expect(stillAlive.status).toBe(200);

      // WS empty-fragment flood (>256 empty continuation frames) triggers server close
      const floodWs = await connectRawWsClient(port);
      await floodWs.waitForMessage((m) => m.type === 'welcome');
      const closedPromise = new Promise<boolean>((resolve) => {
        floodWs.socket.once('close', () => resolve(true));
        setTimeout(() => resolve(false), 2000);
      });
      // Initial non-FIN text frame (opcode 0x01, FIN=0, MASK=1, len=0) + 270 empty continuation frames (opcode 0x00)
      const mask = Buffer.from([1, 2, 3, 4]);
      const firstFrag = Buffer.concat([Buffer.from([0x01, 0x80]), mask]);
      const contFrag = Buffer.concat([Buffer.from([0x00, 0x80]), mask]);
      const frames: Buffer[] = [firstFrag];
      for (let i = 0; i < 270; i++) frames.push(contFrag);
      floodWs.socket.write(Buffer.concat(frames));
      expect(await closedPromise).toBe(true);
    } finally {
      validWs.socket.destroy();
      hub.closeAll();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('fixes field-evaluation findings: reset_project, siblingOverlaps, row-Flex templateRef guard, canonical styleSet, styleRefs precedence, switch partial partStyles, bindingFormat on creation + validation, multi-trigger wire_flow, delete_template/prune_unused_assets, and delivery MCP tools', async () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. reset_project clears legacy screens/templates/styles/tokens/stale meta, and auto-prunes unused 'home' placeholder
    const built = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Legacy Climate Hub',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        summary: '从零生成意式咖啡机',
        ops: [
          {
            op: 'reset_project',
            projectName: '意式咖啡机',
            width: 800,
            height: 480,
            screenShape: 'rect',
          },
          {
            op: 'upsert_tokens',
            constants: {
              'colors.bgCanvas': '#14110E',
              'colors.accentCopper': '#D4784A',
              'colors.surfaceCard': '#201B16',
              'colors.unusedToken': '#999999',
            },
            styles: {
              'cafe.primaryBtn': {
                bgColor: '${constant.colors.accentCopper}',
                radius: '14dp',
              },
              'cafe.unusedStyle': {
                bgColor: '#222222',
              },
            },
          },
          {
            op: 'upsert_template',
            templateId: 'drink_card',
            node: {
              type: 'container',
              placement: { mode: 'flow', width: 'match', height: '180dp' },
              layout: { type: 'flex', flexFlow: 'column', gap: '6dp' },
              children: [{ type: 'label', id: 'title', text: '饮品' }],
            },
          },
          {
            op: 'upsert_template',
            templateId: 'unused_tpl',
            node: { type: 'container', children: [] },
          },
          {
            op: 'upsert_screen',
            screenId: 'brew_home',
            setInitial: true,
            children: [
              {
                type: 'container',
                id: 'preset_row',
                layout: { type: 'flex', flexFlow: 'row', mainAlign: 'spaceBetween', gap: '10dp' },
                placement: { mode: 'flow', width: 'match', height: '180dp' },
                children: [
                  {
                    type: 'templateRef',
                    id: 'card_espresso',
                    templateId: 'drink_card',
                    overrides: { title: { text: '浓缩' } },
                  },
                  {
                    type: 'templateRef',
                    id: 'card_latte',
                    templateId: 'drink_card',
                    overrides: { title: { text: '拿铁' } },
                  },
                ],
              },
              {
                type: 'label',
                id: 'boiler_temp',
                text: '92',
                bindings: { 'labelProps.text': 'boilerTemp_text' },
                bindingFormat: '{value}°C',
              },
              {
                type: 'label',
                id: 'volume_lbl',
                text: '25',
                bindings: { 'labelProps.text': 'brewVol_text' },
                bindingFormat: { suffix: 'ml' },
              },
              {
                type: 'button',
                id: 'start_btn',
                text: '开始制作',
                styleRefs: ['cafe.primaryBtn'],
              },
              {
                type: 'switch',
                id: 'steam_sw',
                checked: true,
                partStyles: {
                  indicator: {
                    stateStyles: { checked: { bgColor: '#D4784A' } },
                  },
                },
              },
            ],
          },
          {
            op: 'upsert_screen',
            screenId: 'brew_params',
            activate: false,
            children: [{ type: 'button', id: 'back_btn', text: '返回' }],
          },
          // Multi-trigger wire_flow with SAME action name 'open_params' must auto-disambiguate!
          {
            op: 'wire_flow',
            sourcePath: '/brew_home/start_btn',
            action: 'open_params',
            targetScreenId: 'brew_params',
          },
          {
            op: 'wire_flow',
            sourcePath: '/brew_home/preset_row/card_espresso',
            action: 'open_params',
            targetScreenId: 'brew_params',
          },
          {
            op: 'wire_flow',
            sourcePath: '/brew_home/preset_row/card_latte',
            action: 'open_params',
            targetScreenId: 'brew_params',
          },
        ],
      },
    );

    // Legacy screens, templates, styles, and meta nodes are GONE; placeholder 'home' auto-pruned
    expect(Object.keys(built.bundle.files)).not.toContain('screens/climate_hub.json');
    expect(Object.keys(built.bundle.files)).not.toContain('screens/home.json');
    expect(Object.keys(built.bundle.files)).not.toContain('templates/metric_tile.json');
    expect(Object.keys(built.meta.nodes)).toHaveLength(0);
    // CRITICAL: root.json.assets must NEVER contain 'fontSet.json' (C++ rejects Document asset type 'fontSet')
    const resetRoot = built.bundle.files['root.json'] as { assets: string[] };
    expect(resetRoot.assets).not.toContain('fontSet.json');
    expect(diagnoseBundleCompatibility(built.bundle).filter((d) => d.severity === 'error')).toEqual(
      [],
    );

    // Brookesia C++ flat StyleSet entry puts base style fields directly at top level (NOT nested under `style`)
    const styleDoc = built.bundle.files['styles/cafe.json'] as {
      styles: Record<string, Record<string, unknown>>;
    };
    expect(styleDoc.styles['cafe.primaryBtn']?.bgColor).toBe('${constant.colors.accentCopper}');
    expect(styleDoc.styles['cafe.primaryBtn']?.radius).toBe('14dp');
    expect(styleDoc.styles['cafe.primaryBtn']?.style).toBeUndefined();

    // Button with styleRefs does NOT get default inline #0284C7 bgColor
    const startBtn = findNodeInBundle(built.bundle, '/brew_home/start_btn');
    expect(startBtn?.styleRefs).toEqual(['cafe.primaryBtn']);
    expect(startBtn?.style?.bgColor).toBeUndefined();

    // Switch with partial partStyles preserves indicator radius & knob defaults
    const steamSw = findNodeInBundle(built.bundle, '/brew_home/steam_sw');
    expect(steamSw?.partStyles?.indicator?.style?.radius).toBe('14dp');
    expect(steamSw?.partStyles?.indicator?.stateStyles?.checked?.bgColor).toBe('#D4784A');
    expect(steamSw?.partStyles?.indicator?.stateStyles?.checked?.radius).toBe('14dp');
    expect(steamSw?.partStyles?.knob?.style?.bgColor).toBe('#F8FAFC');

    // Horizontal Flex row templateRef inheriting width:'match' auto-receives width:'120dp' + flexGrow:1
    const cardEspresso = findNodeInBundle(built.bundle, '/brew_home/preset_row/card_espresso');
    const cardPl = (cardEspresso?.overrides?.['.'] as { placement?: Record<string, unknown> })
      ?.placement;
    expect(cardPl?.width).toBe('120dp');
    expect(cardPl?.flexGrow).toBe(1);

    // bindingFormat applied during upsert_screen (both "{value}°C" shorthand and { suffix: "ml" })
    expect(built.meta.bindingFormats?.['/brew_home/boiler_temp']).toEqual({ suffix: '°C' });
    expect(built.meta.bindingFormats?.['/brew_home/volume_lbl']).toEqual({ suffix: 'ml' });

    // Multi-trigger wire_flow succeeded and disambiguated actions cleanly
    const flowDoc = built.bundle.files['flows/main.json'] as {
      transitions: Array<{ action: string; to: string }>;
    };
    const toParams = flowDoc.transitions.filter((t) => t.to === 'brew_params');
    expect(toParams).toHaveLength(3);
    expect(new Set(toParams.map((t) => t.action)).size).toBe(3);

    // 2. Invalid bindingFormat throws explicitly (never silently dropped)
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: built.bundle,
          meta: built.meta,
          projectName: built.projectName,
          activeScreenId: 'brew_home',
          selectedPaths: ['/brew_home/boiler_temp'],
        },
        {
          ops: [
            {
              op: 'patch_nodes',
              targets: ['/brew_home/boiler_temp'],
              bindingFormat: '°C' as unknown as { suffix: string },
            },
          ],
        },
      ),
    ).toThrow(/Invalid .*bindingFormat/);

    // 3. strictAction: true on wire_flow still throws on duplicate action
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: built.bundle,
          meta: built.meta,
          projectName: built.projectName,
          activeScreenId: 'brew_params',
          selectedPaths: ['/brew_params'],
        },
        {
          ops: [
            {
              op: 'wire_flow',
              sourcePath: '/brew_params/back_btn',
              action: 'open_params',
              strictAction: true,
              targetScreenId: 'brew_home',
            },
          ],
        },
      ),
    ).toThrow(/already bound/);

    // 4. delete_template refuses in-use template; prune_unused_assets cleans unused template/style/constant
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: built.bundle,
          meta: built.meta,
          projectName: built.projectName,
          activeScreenId: 'brew_home',
          selectedPaths: ['/brew_home'],
        },
        { ops: [{ op: 'delete_template', templateId: 'drink_card' }] },
      ),
    ).toThrow(/still reference it/);

    const safePruned = applyStudioOpsBatch(
      {
        bundle: built.bundle,
        meta: built.meta,
        projectName: built.projectName,
        activeScreenId: 'brew_home',
        selectedPaths: ['/brew_home'],
      },
      { ops: [{ op: 'prune_unused_assets' }] },
    );
    // Default prune_unused_assets preserves templates & constants (may be used dynamically via CreateView/GetConstant)
    expect(Object.keys(safePruned.bundle.files)).toContain('templates/unused_tpl.json');
    expect(
      (
        safePruned.bundle.files['constants/default.json'] as {
          data: { colors: Record<string, unknown> };
        }
      ).data.colors.unusedToken,
    ).toBe('#999999');
    const safePrunedStyles = safePruned.bundle.files['styles/cafe.json'] as {
      styles: Record<string, unknown>;
    };
    expect(safePrunedStyles.styles['cafe.unusedStyle']).toBeUndefined();
    expect(safePrunedStyles.styles['cafe.primaryBtn']).toBeTruthy();

    const pruned = applyStudioOpsBatch(
      {
        bundle: built.bundle,
        meta: built.meta,
        projectName: built.projectName,
        activeScreenId: 'brew_home',
        selectedPaths: ['/brew_home'],
      },
      {
        ops: [{ op: 'prune_unused_assets', targets: ['templates', 'styles', 'constants', 'meta'] }],
      },
    );
    expect(Object.keys(pruned.bundle.files)).not.toContain('templates/unused_tpl.json');
    const prunedStyles = pruned.bundle.files['styles/cafe.json'] as {
      styles: Record<string, unknown>;
    };
    expect(prunedStyles.styles['cafe.unusedStyle']).toBeUndefined();
    expect(prunedStyles.styles['cafe.primaryBtn']).toBeTruthy();
    const prunedConsts = pruned.bundle.files['constants/default.json'] as {
      data: { colors: Record<string, unknown> };
    };
    expect(prunedConsts.data.colors.unusedToken).toBeUndefined();
    expect(prunedConsts.data.colors.accentCopper).toBe('#D4784A');

    // 5. delete_screen prunes sidecar metadata for deleted screen
    const afterDelete = applyStudioOpsBatch(
      {
        bundle: pruned.bundle,
        meta: pruned.meta,
        projectName: pruned.projectName,
        activeScreenId: 'brew_home',
        selectedPaths: ['/brew_home'],
      },
      { ops: [{ op: 'delete_screen', screenId: 'brew_home' }] },
    );
    expect(afterDelete.meta.bindingFormats?.['/brew_home/boiler_temp']).toBeUndefined();

    // 6. analyzeScreenGeometryHealth catches siblingOverlaps in horizontal Flex (and ignores intentional non-identical freeform overlays)
    const health = analyzeScreenGeometryHealth(
      [
        {
          path: '/brew_home',
          parentPath: '',
          id: 'brew_home',
          type: 'viewScreen',
          x: 0,
          y: 0,
          width: 800,
          height: 480,
          contentX: 16,
          contentY: 16,
          contentWidth: 768,
          contentHeight: 448,
        },
        {
          path: '/brew_home/preset_row',
          parentPath: '/brew_home',
          id: 'preset_row',
          type: 'container',
          x: 16,
          y: 194,
          width: 768,
          height: 180,
          contentX: 16,
          contentY: 194,
          contentWidth: 768,
          contentHeight: 180,
        },
        {
          path: '/brew_home/preset_row/card_espresso',
          parentPath: '/brew_home/preset_row',
          id: 'card_espresso',
          type: 'templateRef',
          x: 16,
          y: 194,
          width: 768,
          height: 180,
          contentX: 16,
          contentY: 194,
          contentWidth: 768,
          contentHeight: 180,
        },
        {
          path: '/brew_home/preset_row/card_latte',
          parentPath: '/brew_home/preset_row',
          id: 'card_latte',
          type: 'templateRef',
          x: 16,
          y: 194,
          width: 768,
          height: 180,
          contentX: 16,
          contentY: 194,
          contentWidth: 768,
          contentHeight: 180,
        },
      ],
      800,
      480,
      'rect',
      built.bundle,
    );
    expect(health.siblingOverlaps).toHaveLength(1);
    expect(health.siblingOverlaps[0]?.idA).toBe('card_espresso');
    expect(health.siblingOverlaps[0]?.idB).toBe('card_latte');
    expect(health.siblingOverlaps[0]?.hint).toMatch(/Horizontal Flex/);

    // 7. MCP Hub exposes studio_simulate_bindings and studio_export_project
    const hub = createStudioAgentHub();
    const srv = http.createServer(async (req, res) => {
      if (await hub.handleHttpRequest(req, res)) return;
      res.writeHead(404);
      res.end();
    });
    hub.attachServer(srv, { rejectUnknownUpgrades: true });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      const tab = await connectRawWsClient(port);
      const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
      const initRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'X-Studio-Pairing-Code': String(welcome.pairingCode),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      const sid = initRes.headers.get('mcp-session-id')!;
      expect(initRes.status).toBe(200);
      expect(sid).toBeTruthy();
      const listRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': sid,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      const listJson = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      const names = listJson.result.tools.map((t) => t.name);
      expect(names).toContain('studio_simulate_bindings');
      expect(names).toContain('studio_export_project');
    } finally {
      hub.closeAll();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('catches Round-2 blockers: reset_project without fontSet in root.json, freeform partial siblingOverlaps (exempting arc readout), flat styleSet unwrapping, and honest delivery visual preflight', () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. reset_project alone produces a C++-valid root.json with ZERO fontSet.json in assets
    const resetOnly = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'Old',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'reset_project',
            projectName: 'Espresso 800',
            width: 800,
            height: 480,
            initialScreenId: 'brew_home',
            bgColor: '#120E0B',
          },
          // Also verify legacy nested `{ style: { ... } }` input is flattened to Brookesia C++ top-level StyleSet
          {
            op: 'upsert_tokens',
            constants: { 'colors.copper': '#D4784A' },
            styles: {
              'cafe.legacyWrappedBtn': {
                style: { bgColor: '${constant.colors.copper}', radius: '12dp' },
                stateStyles: { pressed: { bgColor: '#A95832' } },
              },
            },
          },
        ],
      },
    );
    const rootJson = resetOnly.bundle.files['root.json'] as { assets: string[] };
    expect(rootJson.assets).not.toContain('fontSet.json');
    expect(diagnoseBundleCompatibility(resetOnly.bundle)).toEqual([]);
    const styleSetDoc = resetOnly.bundle.files['styles/cafe.json'] as {
      styles: Record<string, Record<string, unknown>>;
    };
    expect(styleSetDoc.styles['cafe.legacyWrappedBtn']?.bgColor).toBe('${constant.colors.copper}');
    expect(styleSetDoc.styles['cafe.legacyWrappedBtn']?.radius).toBe('12dp');
    expect(styleSetDoc.styles['cafe.legacyWrappedBtn']?.style).toBeUndefined();
    expect(
      (
        styleSetDoc.styles['cafe.legacyWrappedBtn']?.stateStyles as Record<
          string,
          { bgColor?: string }
        >
      )?.pressed?.bgColor,
    ).toBe('#A95832');

    // 2. diagnoseBundleCompatibility explicitly errors on fontSet in root.json.assets AND nested styleSet.style
    const brokenBundle = structuredClone(resetOnly.bundle);
    (brokenBundle.files['root.json'] as { assets: string[] }).assets.unshift('fontSet.json');
    brokenBundle.files['fontSet.json'] = { type: 'fontSet', fonts: [] };
    (
      brokenBundle.files['styles/cafe.json'] as { styles: Record<string, Record<string, unknown>> }
    ).styles['cafe.broken'] = { style: { bgColor: '#FF0000' } };
    const brokenDiags = diagnoseBundleCompatibility(brokenBundle);
    expect(brokenDiags.some((d) => d.severity === 'error' && d.message.includes('fontSet'))).toBe(
      true,
    );
    expect(
      brokenDiags.some((d) => d.severity === 'error' && d.path === 'styles.cafe.broken.style'),
    ).toBe(true);

    // 3. siblingOverlaps catches two partially intersecting colored boxes in a freeform container
    //    while exempting an intentional arc gauge + smaller centered readout overlay
    const freeformBuilt = applyStudioOpsBatch(
      {
        bundle: resetOnly.bundle,
        meta: resetOnly.meta,
        projectName: resetOnly.projectName,
        activeScreenId: 'brew_home',
        selectedPaths: ['/brew_home'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'free_test',
            layout: { type: 'none' },
            children: [
              {
                type: 'container',
                id: 'box_a',
                style: { bgColor: '#D4784A' },
                placement: {
                  mode: 'absolute',
                  x: '20dp',
                  y: '20dp',
                  width: '160dp',
                  height: '100dp',
                },
              },
              {
                type: 'container',
                id: 'box_b',
                style: { bgColor: '#2563EB' },
                placement: {
                  mode: 'absolute',
                  x: '100dp',
                  y: '60dp',
                  width: '160dp',
                  height: '100dp',
                },
              },
              {
                type: 'container',
                id: 'dial_wrap',
                layout: { type: 'none' },
                placement: {
                  mode: 'absolute',
                  x: '400dp',
                  y: '20dp',
                  width: '160dp',
                  height: '160dp',
                },
                children: [
                  {
                    type: 'arc',
                    id: 'temp_arc',
                    placement: {
                      mode: 'relative',
                      align: 'center',
                      width: '150dp',
                      height: '150dp',
                    },
                  },
                  {
                    type: 'label',
                    id: 'temp_readout',
                    text: '93',
                    bindings: { 'labelProps.text': 'boilerTemp' },
                    bindingFormat: '{value}°C',
                    placement: { mode: 'relative', align: 'center', width: '60dp', height: '32dp' },
                  },
                ],
              },
              {
                type: 'button',
                id: 'transparent_btn',
                text: 'No Chrome',
                style: { bgColor: '' },
                placement: {
                  mode: 'absolute',
                  x: '400dp',
                  y: '220dp',
                  width: '140dp',
                  height: '44dp',
                },
              },
              {
                type: 'button',
                id: 'styled_btn',
                text: 'Copper Ref',
                styleRefs: ['cafe.legacyWrappedBtn'],
                placement: {
                  mode: 'absolute',
                  x: '560dp',
                  y: '220dp',
                  width: '140dp',
                  height: '44dp',
                },
              },
            ],
          },
        ],
      },
    );

    const freeFrames: WasmResolvedFrame[] = [
      {
        path: '/free_test',
        parentPath: '',
        id: 'free_test',
        type: 'viewScreen',
        x: 0,
        y: 0,
        width: 800,
        height: 480,
        contentX: 0,
        contentY: 0,
        contentWidth: 800,
        contentHeight: 480,
      },
      {
        path: '/free_test/box_a',
        parentPath: '/free_test',
        id: 'box_a',
        type: 'container',
        x: 20,
        y: 20,
        width: 160,
        height: 100,
        contentX: 20,
        contentY: 20,
        contentWidth: 160,
        contentHeight: 100,
      },
      {
        path: '/free_test/box_b',
        parentPath: '/free_test',
        id: 'box_b',
        type: 'container',
        x: 100,
        y: 60,
        width: 160,
        height: 100,
        contentX: 100,
        contentY: 60,
        contentWidth: 160,
        contentHeight: 100,
      },
      {
        path: '/free_test/dial_wrap',
        parentPath: '/free_test',
        id: 'dial_wrap',
        type: 'container',
        x: 400,
        y: 20,
        width: 160,
        height: 160,
        contentX: 400,
        contentY: 20,
        contentWidth: 160,
        contentHeight: 160,
      },
      {
        path: '/free_test/dial_wrap/temp_arc',
        parentPath: '/free_test/dial_wrap',
        id: 'temp_arc',
        type: 'arc',
        x: 405,
        y: 25,
        width: 150,
        height: 150,
        contentX: 405,
        contentY: 25,
        contentWidth: 150,
        contentHeight: 150,
      },
      {
        path: '/free_test/dial_wrap/temp_readout',
        parentPath: '/free_test/dial_wrap',
        id: 'temp_readout',
        type: 'label',
        x: 450,
        y: 84,
        width: 60,
        height: 32,
        contentX: 450,
        contentY: 84,
        contentWidth: 60,
        contentHeight: 32,
      },
    ];
    const freeHealth = analyzeScreenGeometryHealth(
      freeFrames,
      800,
      480,
      'rect',
      freeformBuilt.bundle,
    );
    expect(freeHealth.siblingOverlaps).toHaveLength(1);
    expect(freeHealth.siblingOverlaps[0]?.idA).toBe('box_a');
    expect(freeHealth.siblingOverlaps[0]?.idB).toBe('box_b');
    expect(freeHealth.siblingOverlaps[0]?.overlapWidth).toBe(80);
    expect(freeHealth.siblingOverlaps[0]?.overlapHeight).toBe(60);

    // 4. Honest delivery visual preflight flags transparent button (no fill/border) and notes bindingFormat,
    //    while passing button styled via flat styleRefs!
    // Force transparent_btn to have empty style (no bgColor/borderWidth)
    const transBtn = findNodeInBundle(freeformBuilt.bundle, '/free_test/transparent_btn');
    if (transBtn) transBtn.style = {};
    const preflight = analyzeDeliveryVisualPreflight(freeformBuilt.bundle, freeformBuilt.meta);
    expect(
      preflight.visualWarnings.some(
        (w) => w.code === 'button_no_visible_chrome' && w.nodePath === '/free_test/transparent_btn',
      ),
    ).toBe(true);
    expect(preflight.visualWarnings.some((w) => w.nodePath === '/free_test/styled_btn')).toBe(
      false,
    );
    expect(
      preflight.bindingFormatNotes.some(
        (n) => n.nodePath === '/free_test/dial_wrap/temp_readout' && n.formattedPreview === '93°C',
      ),
    ).toBe(true);
  });

  it('fixes Codex Round-2 findings: upsert_screen layout merge, templateRef raw ID & textInput text & overrideTarget bindingFormat, transitive constant/slot/keyStyleRefs pruning, ./ asset removal, placeholder screen safety, and label styleRefs font preservation', () => {
    const starter = createClimateHubBenchmarkBundle();

    // 1. upsert_screen(replaceExisting: false, layout: { gap: '20dp' }) preserves flexFlow: 'row' & mainAlign
    const rowBuilt = applyStudioOpsBatch(
      {
        bundle: starter.bundle,
        meta: starter.meta,
        projectName: 'CodexChecks',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'reset_project',
            projectName: 'CodexChecks',
            width: 800,
            height: 480,
          },
          // Create non-home screen with activate: false -> placeholder 'home' stays alive as activeScreenId!
          {
            op: 'upsert_screen',
            screenId: 'secondary',
            activate: false,
            layout: { type: 'flex', flexFlow: 'row', mainAlign: 'spaceBetween', gap: '8dp' },
            children: [],
          },
        ],
      },
    );
    expect(rowBuilt.activeScreenId).toBe('home');
    expect(rowBuilt.bundle.files['screens/home.json']).toBeDefined();

    const layoutMerged = applyStudioOpsBatch(
      {
        bundle: rowBuilt.bundle,
        meta: rowBuilt.meta,
        projectName: rowBuilt.projectName,
        activeScreenId: rowBuilt.activeScreenId,
        selectedPaths: rowBuilt.selectedPaths,
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'secondary',
            replaceExisting: false,
            layout: { gap: '20dp' },
          },
        ],
      },
    );
    const secScreen = layoutMerged.bundle.files['screens/secondary.json'] as {
      layout?: { type?: string; flexFlow?: string; mainAlign?: string; gap?: string };
    };
    expect(secScreen.layout?.flexFlow).toBe('row');
    expect(secScreen.layout?.mainAlign).toBe('spaceBetween');
    expect(secScreen.layout?.gap).toBe('20dp');

    // 2. Imported hyphenated template ID ('metric-card') + textInput override shorthand + overrideTarget bindingFormat
    const tplBundle = structuredClone(layoutMerged.bundle);
    tplBundle.files['templates/metric-card.json'] = {
      type: 'viewTemplate',
      id: 'metric-card',
      node: {
        type: 'container',
        children: [
          { type: 'textInput', id: 'name_input', textInputProps: { text: '' } },
          {
            type: 'label',
            id: 'val_lbl',
            labelProps: { text: '42' },
            bindings: { 'labelProps.text': 'valKey' },
          },
        ],
      },
    };
    tplBundle.files['templates/slot-badge.json'] = {
      type: 'viewTemplate',
      id: 'slot_badge',
      node: { type: 'label', id: 'badge', labelProps: { text: 'OK' } },
    };
    (tplBundle.files['root.json'] as { assets: string[] }).assets.unshift(
      './templates/metric-card.json',
      './templates/slot-badge.json',
    );

    const tplOps = applyStudioOpsBatch(
      {
        bundle: tplBundle,
        meta: layoutMerged.meta,
        projectName: layoutMerged.projectName,
        activeScreenId: 'secondary',
        selectedPaths: ['/secondary'],
      },
      {
        ops: [
          {
            op: 'upsert_tokens',
            constants: {
              'colors.baseAccent': '#D4784A',
              'colors.derivedAccent': '${constant.colors.baseAccent}',
              'colors.unusedColor': '#112233',
            },
            styles: {
              'kbd.key': { bgColor: '${constant.colors.derivedAccent}', radius: '6dp' },
              'eng.label': { font: '${font.default}', textColor: '#FFFFFF' },
              'unused.style': { bgColor: '#999999' },
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/secondary',
            nodes: [
              {
                type: 'templateRef',
                id: 'card_1',
                templateId: 'metric-card',
                overrides: {
                  name_input: { text: 'Espresso' },
                },
                slots: {
                  footer: [{ type: 'templateRef', id: 's1', templateId: 'slot_badge' }],
                },
              } as unknown as Record<string, unknown>,
              {
                type: 'label',
                id: 'en_lbl',
                text: 'Brew',
                styleRefs: ['eng.label'],
              },
              {
                type: 'keyboard',
                id: 'kb1',
                keyboardProps: { keyStyleRefs: { normal: 'kbd.key' } },
              } as unknown as Record<string, unknown>,
            ],
          },
          {
            op: 'patch_nodes',
            targets: ['/secondary/card_1'],
            overrideTarget: 'val_lbl',
            bindingFormat: '{value}°C',
          },
          {
            op: 'prune_unused_assets',
            targets: ['templates', 'styles', 'constants', 'meta'],
          },
        ],
      },
    );

    const card1 = findNodeInBundle(tplOps.bundle, '/secondary/card_1');
    expect(card1?.templateId).toBe('metric-card');
    expect(
      (card1?.overrides?.name_input as { textInputProps?: { text?: string }; labelProps?: unknown })
        ?.textInputProps?.text,
    ).toBe('Espresso');
    expect((card1?.overrides?.name_input as { labelProps?: unknown })?.labelProps).toBeUndefined();

    expect(tplOps.meta.bindingFormats?.['/secondary/card_1/val_lbl']).toEqual({ suffix: '°C' });
    expect(tplOps.meta.bindingFormats?.['/secondary/card_1']).toBeUndefined();

    const enLbl = findNodeInBundle(tplOps.bundle, '/secondary/en_lbl');
    expect(enLbl?.style?.font).toBeUndefined();

    expect(tplOps.bundle.files['templates/slot-badge.json']).toBeDefined();
    const stylesAfterPrune = (
      tplOps.bundle.files['styles/theme.json'] as { styles: Record<string, unknown> }
    ).styles;
    expect(stylesAfterPrune['kbd.key']).toBeDefined();
    expect(stylesAfterPrune['eng.label']).toBeDefined();
    expect(stylesAfterPrune['unused.style']).toBeUndefined();
    const constsAfterPrune = (
      tplOps.bundle.files['constants/default.json'] as {
        data: { colors: Record<string, unknown> };
      }
    ).data.colors;
    expect(constsAfterPrune.baseAccent).toBe('#D4784A');
    expect(constsAfterPrune.derivedAccent).toBe('${constant.colors.baseAccent}');
    expect(constsAfterPrune.unusedColor).toBeUndefined();

    const delSlotTpl = applyStudioOpsBatch(
      {
        bundle: tplOps.bundle,
        meta: tplOps.meta,
        projectName: tplOps.projectName,
        activeScreenId: 'secondary',
        selectedPaths: ['/secondary'],
      },
      {
        ops: [
          { op: 'delete_nodes', paths: ['/secondary/card_1'] },
          { op: 'delete_template', templateId: 'metric-card' },
        ],
      },
    );
    const rootAssetsAfterDel = (delSlotTpl.bundle.files['root.json'] as { assets: string[] })
      .assets;
    expect(rootAssetsAfterDel.some((a) => a.includes('metric-card.json'))).toBe(false);

    // 3. Variant inline screen styleRefs preserved during prune_unused_assets, patch_nodes action rename
    //    syncs screenFlow.transitions, replace_node preserves hyphenated IDs, and nested templateRef preflight works
    const variantBundle = structuredClone(delSlotTpl.bundle);
    (
      variantBundle.files['root.json'] as {
        assets: string[];
        variants?: Array<{ when: string; assets: unknown[] }>;
      }
    ).variants = [
      {
        when: 'width >= 800',
        assets: [
          {
            type: 'viewScreen',
            id: 'wide_var',
            children: [{ type: 'container', id: 'v_card', styleRefs: ['variant.card'] }],
          },
        ],
      },
    ];
    const r2Checks = applyStudioOpsBatch(
      {
        bundle: variantBundle,
        meta: delSlotTpl.meta,
        projectName: delSlotTpl.projectName,
        activeScreenId: 'secondary',
        selectedPaths: ['/secondary'],
      },
      {
        ops: [
          {
            op: 'upsert_tokens',
            styles: { 'variant.card': { bgColor: '#223344', radius: '8dp' } },
          },
          {
            op: 'upsert_template',
            templateId: 'inner_btn_tpl',
            node: {
              type: 'button',
              id: 'bare_inner_btn',
              text: 'Plain',
              styleRefs: ['eng.label'],
            },
          },
          {
            op: 'upsert_template',
            templateId: 'outer_wrap_tpl',
            node: {
              type: 'container',
              id: 'outer_box',
              children: [{ type: 'templateRef', id: 'nested_ref', templateId: 'inner_btn_tpl' }],
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/secondary',
            nodes: [
              { type: 'button', id: 'nav_btn', text: 'Go' },
              { type: 'templateRef', id: 'outer_inst', templateId: 'outer_wrap_tpl' },
            ],
          },
          {
            op: 'wire_flow',
            sourcePath: '/secondary/nav_btn',
            action: 'old_nav',
            targetScreenId: 'home',
          },
          {
            op: 'patch_nodes',
            targets: ['/secondary/nav_btn'],
            events: [{ type: 'clicked', action: 'new_nav' }],
          },
          { op: 'prune_unused_assets' },
        ],
      },
    );
    // Variant style survived pruning
    const stylesAfterVariantPrune = (
      r2Checks.bundle.files['styles/variant.json'] as { styles: Record<string, unknown> }
    ).styles;
    expect(stylesAfterVariantPrune['variant.card']).toBeDefined();
    // Renamed button action synced into screenFlow.transitions
    const flowAfterRename = r2Checks.bundle.files['flows/main.json'] as {
      transitions: Array<{ action: string; to: string }>;
    };
    expect(flowAfterRename.transitions.some((t) => t.action === 'new_nav' && t.to === 'home')).toBe(
      true,
    );
    expect(flowAfterRename.transitions.some((t) => t.action === 'old_nav')).toBe(false);
    // Nested templateRef button without bgColor/borderWidth caught by analyzeDeliveryVisualPreflight
    const nestedPreflight = analyzeDeliveryVisualPreflight(r2Checks.bundle, r2Checks.meta);
    expect(
      nestedPreflight.visualWarnings.some(
        (w) =>
          w.code === 'button_no_visible_chrome' &&
          w.nodePath === '/secondary/outer_inst/nested_ref',
      ),
    ).toBe(true);

    // replace_node preserves hyphenated ID when caller omits node.id
    const hyphenBundle = structuredClone(r2Checks.bundle);
    const secDoc = hyphenBundle.files['screens/secondary.json'] as { children: JsonUiNode[] };
    secDoc.children.push({ type: 'label', id: 'temp-value', labelProps: { text: '10' } });
    const replacedHyphen = applyStudioOpsBatch(
      {
        bundle: hyphenBundle,
        meta: r2Checks.meta,
        projectName: r2Checks.projectName,
        activeScreenId: 'secondary',
        selectedPaths: ['/secondary/temp-value'],
      },
      {
        ops: [
          {
            op: 'replace_node',
            targetPath: '/secondary/temp-value',
            node: { type: 'label', text: '20' },
          },
        ],
      },
    );
    expect(findNodeInBundle(replacedHyphen.bundle, '/secondary/temp-value')?.labelProps?.text).toBe(
      '20',
    );
  });

  it('enforces Codex Round-3 invariants: fail-closed default hub, variant asset delete/preserve, hyphen actions, templateRef flow sync & inherited binding guard, and scrollable parentClipped', async () => {
    // 1. Default createStudioAgentHub() fails closed even on loopback without X-Forwarded-* headers
    const hostedHub = createStudioAgentHub();
    const hostedSrv = http.createServer((req, res) => {
      if (!hostedHub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    hostedHub.attachServer(hostedSrv);
    await new Promise<void>((resolve) => hostedSrv.listen(0, '127.0.0.1', () => resolve()));
    const hostedPort = (hostedSrv.address() as net.AddressInfo).port;
    try {
      const cfg = (await (
        await fetch(`http://127.0.0.1:${hostedPort}/__studio_agent/config`)
      ).json()) as { requirePairingCode: boolean };
      expect(cfg.requirePairingCode).toBe(true);

      const status = (await (
        await fetch(`http://127.0.0.1:${hostedPort}/__studio_agent/status`)
      ).json()) as { requirePairingCode: boolean; matched?: boolean; sessions?: unknown[] };
      expect(status.requirePairingCode).toBe(true);
      expect(status.matched).toBe(false);
      expect(status.sessions).toEqual([]);

      const unauthCall = await fetch(`http://127.0.0.1:${hostedPort}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(unauthCall.status).toBe(401);
    } finally {
      hostedHub.closeAll();
      await new Promise<void>((resolve) => hostedSrv.close(() => resolve()));
    }

    // 2. Variant-scoped assets stay variant-scoped on update and are pruned from root.json.variants[] on delete
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();
    const variantBundle = structuredClone(baseBundle);
    variantBundle.files['templates/var_card.json'] = {
      type: 'viewTemplate',
      id: 'var_card',
      node: {
        type: 'container',
        children: [{ type: 'label', id: 'lbl', labelProps: { text: 'Hi' } }],
      },
    };
    variantBundle.files['styles/var_theme.json'] = {
      type: 'styleSet',
      styles: { 'var.unused_style': { bgColor: '#112233' } },
    };
    const rootDoc = variantBundle.files['root.json'] as {
      version: string;
      assets: string[];
      variants?: Array<{ id: string; assets: string[] }>;
    };
    rootDoc.variants = [
      { id: 'dark', assets: ['templates/var_card.json', 'styles/var_theme.json'] },
    ];

    // Re-updating styles/var_theme.json must NOT promote it into top-level root.json.assets
    const updatedVarStyle = applyStudioOpsBatch(
      {
        bundle: variantBundle,
        meta: baseMeta,
        projectName: 'Variant Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'upsert_tokens',
            styleFile: 'styles/var_theme.json',
            styles: { 'var.unused_style': { bgColor: '#223344' } },
          },
        ],
      },
    );
    const updatedRoot = updatedVarStyle.bundle.files['root.json'] as {
      assets: string[];
      variants: Array<{ assets: string[] }>;
    };
    expect(updatedRoot.assets).not.toContain('styles/var_theme.json');
    expect(updatedRoot.variants[0]?.assets).toContain('styles/var_theme.json');

    // delete_template & prune_unused_assets must clean root.json.variants[].assets too
    const cleanedVariants = applyStudioOpsBatch(
      {
        bundle: updatedVarStyle.bundle,
        meta: updatedVarStyle.meta,
        projectName: 'Variant Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'delete_template', templateId: 'var_card' },
          { op: 'prune_unused_assets', targets: ['styles'] },
        ],
      },
    );
    const cleanedRoot = cleanedVariants.bundle.files['root.json'] as {
      assets: string[];
      variants: Array<{ assets: string[] }>;
    };
    expect(cleanedRoot.variants[0]?.assets).not.toContain('templates/var_card.json');
    expect(cleanedRoot.variants[0]?.assets).not.toContain('styles/var_theme.json');

    // 3. Preserve non-conflicting hyphenated action names + templateRef flow rename sync + inherited binding removal guard
    const flowTplState = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'Flow Tpl Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'reset_project',
            projectName: 'Flow Tpl Test',
            initialScreenId: 'home',
            width: 480,
            height: 480,
          },
          { op: 'upsert_screen', screenId: 'detail', layout: { type: 'flex', flow: 'column' } },
          {
            op: 'upsert_template',
            templateId: 'action_tile',
            node: {
              type: 'container',
              children: [
                {
                  type: 'label',
                  id: 'val',
                  text: '10',
                  bindings: { 'labelProps.text': 'sensor.val' },
                },
                { type: 'button', id: 'go_btn', text: 'Open' },
              ],
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'button',
                id: 'direct_btn',
                text: 'Direct',
                events: [{ type: 'click', action: 'open-other' }],
              },
              {
                type: 'templateRef',
                id: 'tile_1',
                templateId: 'action_tile',
              },
            ],
          },
          {
            op: 'wire_flow',
            sourcePath: '/home/tile_1',
            targetScreenId: 'detail',
            action: 'open-detail',
          },
        ],
      },
    );
    expect(findNodeInBundle(flowTplState.bundle, '/home/direct_btn')?.events?.[0]?.action).toBe(
      'open-other',
    );

    // Renaming event action on templateRef override updates screenFlow transitions
    const renamedTplFlow = applyStudioOpsBatch(
      {
        bundle: flowTplState.bundle,
        meta: flowTplState.meta,
        projectName: flowTplState.projectName,
        activeScreenId: 'home',
        selectedPaths: ['/home/tile_1'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targetPath: '/home/tile_1',
            overrides: {
              '.': { events: [{ type: 'click', action: 'open-detail-v2' }] },
            },
          },
        ],
      },
    );
    const flowAsset = Object.values(renamedTplFlow.bundle.files).find(
      (f) => f && typeof f === 'object' && (f as { type?: string }).type === 'screenFlow',
    ) as { transitions?: Array<{ action?: string }> } | undefined;
    const allTriggers = (flowAsset?.transitions ?? []).map((t) => t.action);
    expect(allTriggers).toContain('open-detail-v2');
    expect(allTriggers).not.toContain('open-detail');

    // Attempting to clear an inherited master binding via templateRef override throws explicitly
    const bundleWithMasterBinding = structuredClone(renamedTplFlow.bundle);
    const tplFile = bundleWithMasterBinding.files['templates/action_tile.json'] as {
      node: { children?: Array<{ id?: string; bindings?: Record<string, string> }> };
    };
    const masterValNode = tplFile.node.children?.find((c) => c.id === 'val');
    if (masterValNode) {
      masterValNode.bindings = { 'labelProps.text': 'sensor.val' };
    }
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: bundleWithMasterBinding,
          meta: renamedTplFlow.meta,
          projectName: renamedTplFlow.projectName,
          activeScreenId: 'home',
          selectedPaths: ['/home/tile_1'],
        },
        {
          ops: [
            {
              op: 'patch_nodes',
              targetPath: '/home/tile_1',
              overrides: {
                val: { bindings: { 'labelProps.text': '' } },
              },
            },
          ],
        },
      ),
    ).toThrow(/inherited template binding/i);

    // 4. Scrollable containers allow overflow along scroll axis without false-positive parentClipped
    const scrollBundle = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'Scroll Test',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'scroll_page', width: 480, height: 480 },
          {
            op: 'insert_nodes',
            parentPath: '/scroll_page',
            nodes: [
              {
                type: 'container',
                id: 'v_list',
                layout: { type: 'flex', flexFlow: 'column' },
                commonProps: { scrollable: true },
                children: [
                  { type: 'container', id: 'row_ok' },
                  { type: 'container', id: 'row_wide' },
                ],
              },
              {
                type: 'container',
                id: 'h_list',
                layout: { type: 'flex', flexFlow: 'row' },
                commonProps: { scrollable: true },
                children: [
                  { type: 'container', id: 'col_ok' },
                  { type: 'container', id: 'col_tall' },
                ],
              },
              {
                type: 'container',
                id: 'non_scroll',
                layout: { type: 'flex', flexFlow: 'column' },
                children: [{ type: 'container', id: 'clipped_child' }],
              },
            ],
          },
        ],
      },
    ).bundle;

    const scrollFrames: WasmResolvedFrame[] = [
      {
        path: '/scroll_page',
        parentPath: '',
        id: 'scroll_page',
        type: 'viewScreen',
        x: 0,
        y: 0,
        width: 480,
        height: 480,
        contentX: 0,
        contentY: 0,
        contentWidth: 480,
        contentHeight: 480,
      },
      {
        path: '/scroll_page/v_list',
        parentPath: '/scroll_page',
        id: 'v_list',
        type: 'container',
        x: 0,
        y: 0,
        width: 240,
        height: 200,
        contentX: 0,
        contentY: 0,
        contentWidth: 240,
        contentHeight: 200,
      },
      {
        // Vertically overflows scrollable column -> ALLOWED (not parentClipped)
        path: '/scroll_page/v_list/row_ok',
        parentPath: '/scroll_page/v_list',
        id: 'row_ok',
        type: 'container',
        x: 0,
        y: 180,
        width: 220,
        height: 80,
        contentX: 0,
        contentY: 180,
        contentWidth: 220,
        contentHeight: 80,
      },
      {
        // Horizontally overflows column scrollable container -> FLAGGED
        path: '/scroll_page/v_list/row_wide',
        parentPath: '/scroll_page/v_list',
        id: 'row_wide',
        type: 'container',
        x: 0,
        y: 10,
        width: 290,
        height: 40,
        contentX: 0,
        contentY: 10,
        contentWidth: 290,
        contentHeight: 40,
      },
      {
        path: '/scroll_page/h_list',
        parentPath: '/scroll_page',
        id: 'h_list',
        type: 'container',
        x: 0,
        y: 220,
        width: 240,
        height: 120,
        contentX: 0,
        contentY: 220,
        contentWidth: 240,
        contentHeight: 120,
      },
      {
        // Horizontally overflows scrollable row -> ALLOWED (not parentClipped)
        path: '/scroll_page/h_list/col_ok',
        parentPath: '/scroll_page/h_list',
        id: 'col_ok',
        type: 'container',
        x: 200,
        y: 220,
        width: 100,
        height: 100,
        contentX: 200,
        contentY: 220,
        contentWidth: 100,
        contentHeight: 100,
      },
      {
        // Vertically overflows scrollable row -> FLAGGED
        path: '/scroll_page/h_list/col_tall',
        parentPath: '/scroll_page/h_list',
        id: 'col_tall',
        type: 'container',
        x: 10,
        y: 220,
        width: 80,
        height: 170,
        contentX: 10,
        contentY: 220,
        contentWidth: 80,
        contentHeight: 170,
      },
      {
        path: '/scroll_page/non_scroll',
        parentPath: '/scroll_page',
        id: 'non_scroll',
        type: 'container',
        x: 250,
        y: 0,
        width: 200,
        height: 200,
        contentX: 250,
        contentY: 0,
        contentWidth: 200,
        contentHeight: 200,
      },
      {
        // Vertically overflows NON-scrollable container -> FLAGGED
        path: '/scroll_page/non_scroll/clipped_child',
        parentPath: '/scroll_page/non_scroll',
        id: 'clipped_child',
        type: 'container',
        x: 250,
        y: 180,
        width: 180,
        height: 60,
        contentX: 250,
        contentY: 180,
        contentWidth: 180,
        contentHeight: 60,
      },
    ];
    const scrollHealth = analyzeScreenGeometryHealth(scrollFrames, 480, 480, 'rect', scrollBundle);
    expect(scrollHealth.parentClipped.some((c) => c.id === 'row_ok')).toBe(false);
    expect(
      scrollHealth.parentClipped.some((c) => c.id === 'row_wide' && c.overflowRight === 50),
    ).toBe(true);
    expect(scrollHealth.parentClipped.some((c) => c.id === 'col_ok')).toBe(false);
    expect(
      scrollHealth.parentClipped.some((c) => c.id === 'col_tall' && c.overflowBottom === 50),
    ).toBe(true);
    expect(
      scrollHealth.parentClipped.some((c) => c.id === 'clipped_child' && c.overflowBottom === 40),
    ).toBe(true);
  });

  it('enforces Codex Round-4 invariants: variant screen delete, whole constant object retention, unknown widget & template bindingFormat rejection, full-reload on hidden/format, and header-based stdio pairing probe', async () => {
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();

    // 1. delete_screen removes screen path from root.json.variants[].assets (including ./ prefix)
    const varScrBundle = structuredClone(baseBundle);
    varScrBundle.files['screens/small_only.json'] = {
      type: 'viewScreen',
      id: 'small_only',
      children: [],
    };
    const rootWithVar = varScrBundle.files['root.json'] as {
      assets: string[];
      variants?: Array<{ id: string; assets: string[] }>;
    };
    rootWithVar.variants = [{ id: 'compact', assets: ['./screens/small_only.json'] }];
    const afterDelScr = applyStudioOpsBatch(
      {
        bundle: varScrBundle,
        meta: baseMeta,
        projectName: 'R4',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      { ops: [{ op: 'delete_screen', screenId: 'small_only' }] },
    );
    const cleanedVarRoot = afterDelScr.bundle.files['root.json'] as {
      variants: Array<{ assets: string[] }>;
    };
    expect(cleanedVarRoot.variants[0]?.assets).toEqual([]);

    // 2. prune_unused_assets preserves whole referenced constant objects (and transitive deps)
    const objConstBundle = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R4 Const',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'home', width: 480, height: 480 },
          {
            op: 'upsert_tokens',
            constants: {
              basePad: '12dp',
              padding: { left: '${constant.basePad}', right: '12dp', top: '8dp', bottom: '8dp' },
              deadLeaf: '#000000',
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [{ type: 'container', id: 'box' }],
          },
        ],
      },
    );
    // Simulate a JSON UI node referencing an entire constant object as its style
    const objConstTarget = structuredClone(objConstBundle.bundle);
    const homeScr = objConstTarget.files['screens/home.json'] as {
      children: Array<{ id?: string; style?: unknown }>;
    };
    const boxNode = homeScr.children.find((c) => c.id === 'box');
    if (boxNode) boxNode.style = '${constant.padding}';
    const prunedConst = applyStudioOpsBatch(
      {
        bundle: objConstTarget,
        meta: objConstBundle.meta,
        projectName: 'R4 Const',
        activeScreenId: 'home',
        selectedPaths: ['/home'],
      },
      { ops: [{ op: 'prune_unused_assets', targets: ['constants'] }] },
    );
    const constDoc = Object.values(prunedConst.bundle.files).find(
      (f) => f && typeof f === 'object' && (f as { type?: string }).type === 'constant',
    ) as { data: Record<string, unknown> };
    expect(constDoc.data.padding).toEqual({
      left: '${constant.basePad}',
      right: '12dp',
      top: '8dp',
      bottom: '8dp',
    });
    expect(constDoc.data.basePad).toBe('12dp');
    expect(constDoc.data.deadLeaf).toBeUndefined();

    // 3. Reject unknown widget types instead of silently turning them into container
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: prunedConst.bundle,
          meta: prunedConst.meta,
          projectName: 'R4',
          activeScreenId: 'home',
          selectedPaths: ['/home'],
        },
        {
          ops: [
            {
              op: 'insert_nodes',
              parentPath: '/home',
              nodes: [{ type: 'not_a_real_widget' as unknown as 'container', id: 'bad' }],
            },
          ],
        },
      ),
    ).toThrow(/Unsupported widget type/i);

    // 4. Reject bindingFormat on upsert_template instead of silently dropping it
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: prunedConst.bundle,
          meta: prunedConst.meta,
          projectName: 'R4',
          activeScreenId: 'home',
          selectedPaths: ['/home'],
        },
        {
          ops: [
            {
              op: 'upsert_template',
              templateId: 'temp_card',
              node: {
                type: 'label',
                id: 'val',
                text: '93',
                bindingFormat: '{value}°C',
              },
            },
          ],
        },
      ),
    ).toThrow(/bindingFormat cannot be set on template master/i);

    // 5. patch_nodes on commonProps.hidden or bindingFormat triggers needsFullReload so WASM clears stale runtime state
    const patchedHidden = applyStudioOpsBatch(
      {
        bundle: prunedConst.bundle,
        meta: prunedConst.meta,
        projectName: 'R4',
        activeScreenId: 'home',
        selectedPaths: ['/home/box'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targetPath: '/home/box',
            commonProps: { hidden: true },
          },
        ],
      },
    );
    expect(patchedHidden.needsFullReload).toBe(true);

    const patchedClearFmt = applyStudioOpsBatch(
      {
        bundle: patchedHidden.bundle,
        meta: { ...patchedHidden.meta, bindingFormats: { '/home/box': { suffix: '°C' } } },
        projectName: 'R4',
        activeScreenId: 'home',
        selectedPaths: ['/home/box'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targetPath: '/home/box',
            bindingFormat: null,
          },
        ],
      },
    );
    expect(patchedClearFmt.needsFullReload).toBe(true);

    // 6. stdio MCP client probes /__studio_agent/status via X-Studio-Pairing-Code header (not URL query) and never echoes the code in errors
    const seenUrls: string[] = [];
    const seenHeaders: Array<string | undefined> = [];
    const fakeSrv = http.createServer((req, res) => {
      seenUrls.push(req.url || '');
      seenHeaders.push(
        typeof req.headers['x-studio-pairing-code'] === 'string'
          ? req.headers['x-studio-pairing-code']
          : undefined,
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          requirePairingCode: true,
          matched: false,
          sessions: [],
        }),
      );
    });
    await new Promise<void>((resolve) => fakeSrv.listen(0, '127.0.0.1', () => resolve()));
    const fakePort = (fakeSrv.address() as net.AddressInfo).port;
    const mcpRuntime = createStudioMcpRuntime({
      studioUrl: `http://127.0.0.1:${fakePort}`,
      autoOpen: false,
      defaultSessionCode: 'SECRET99',
    });
    try {
      await expect(mcpRuntime.ensureConnectedStudioReady('SECRET99', 500)).rejects.toThrow(
        /did not match any active browser tab/i,
      );
      try {
        await mcpRuntime.ensureConnectedStudioReady('SECRET99', 500);
      } catch (err) {
        expect(String(err)).not.toContain('SECRET99');
      }
      expect(seenUrls.every((u) => !u.includes('SECRET99') && !u.includes('code='))).toBe(true);
      expect(seenHeaders).toContain('SECRET99');
    } finally {
      await mcpRuntime.shutdown();
      await new Promise<void>((resolve) => fakeSrv.close(() => resolve()));
    }
  });

  it('enforces Codex Round-5 invariants: template bindings retention, replace_node full-reload & descendant bindingFormat remap, templateRef hyphen actions, patch_template_master validation, hidden/scrollable geometry, redacted MCP URLs, and WS keepalive ping', async () => {
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();

    // 1. upsert_template preserves explicit bindings on template master nodes
    const tplState = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R5',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'home', width: 480, height: 480 },
          {
            op: 'upsert_template',
            templateId: 'metric_tile',
            node: {
              type: 'container',
              children: [
                {
                  type: 'label',
                  id: 'val',
                  text: '25',
                  bindings: { 'labelProps.text': 'sensor.temp' },
                },
                { type: 'button', id: 'go_btn', text: 'Go' },
              ],
            },
          },
          // 2. upsert_screen preserves hyphenated action on templateRef overrides
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: true,
            children: [
              {
                type: 'templateRef',
                id: 'tile_1',
                templateId: 'metric_tile',
                overrides: {
                  go_btn: { events: [{ type: 'click', action: 'open-detail' }] },
                },
              },
            ],
          },
        ],
      },
    );
    const tplJson = tplState.bundle.files['templates/metric_tile.json'] as {
      node: { children: Array<{ id: string; bindings?: Record<string, string> }> };
    };
    expect(tplJson.node.children.find((c) => c.id === 'val')?.bindings).toEqual({
      'labelProps.text': 'sensor.temp',
    });
    const instNode = findNodeInBundle(tplState.bundle, '/home/tile_1');
    const ovEvents = (
      instNode?.overrides?.go_btn as { events?: Array<{ action?: string }> } | undefined
    )?.events;
    expect(ovEvents?.[0]?.action).toBe('open-detail');

    // 3. patch_template_master rejects missing templateId or missing relPath
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: tplState.bundle,
          meta: tplState.meta,
          projectName: 'R5',
          activeScreenId: 'home',
          selectedPaths: ['/home'],
        },
        {
          ops: [
            { op: 'patch_template_master', templateId: 'missing_tpl', style: { radius: '8dp' } },
          ],
        },
      ),
    ).toThrow(/Template 'missing_tpl' not found/);
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: tplState.bundle,
          meta: tplState.meta,
          projectName: 'R5',
          activeScreenId: 'home',
          selectedPaths: ['/home'],
        },
        {
          ops: [
            {
              op: 'patch_template_master',
              templateId: 'metric_tile',
              relPath: 'missing_child',
              style: { radius: '8dp' },
            },
          ],
        },
      ),
    ).toThrow(/Sub-node 'missing_child' not found/);

    // 4. replace_node sets needsFullReload and remaps ALL descendant bindingFormat paths on hyphenated root ID
    const hyphenBundle = structuredClone(tplState.bundle);
    const homeDoc = hyphenBundle.files['screens/home.json'] as { children: JsonUiNode[] };
    homeDoc.children.push({
      type: 'container',
      id: 'hyphen-root',
      commonProps: { hidden: true },
      children: [],
    });
    const replaced = applyStudioOpsBatch(
      {
        bundle: hyphenBundle,
        meta: tplState.meta,
        projectName: 'R5',
        activeScreenId: 'home',
        selectedPaths: ['/home/hyphen-root'],
      },
      {
        ops: [
          {
            op: 'replace_node',
            targetPath: '/home/hyphen-root',
            node: {
              type: 'container',
              children: [
                {
                  type: 'label',
                  id: 'temp_lbl',
                  text: '93',
                  bindingFormat: '{value}°C',
                },
              ],
            },
          },
        ],
      },
    );
    expect(replaced.needsFullReload).toBe(true);
    expect(replaced.meta.bindingFormats?.['/home/hyphen-root/temp_lbl']).toEqual({ suffix: '°C' });
    expect(replaced.meta.bindingFormats?.['/home/hyphen_root/temp_lbl']).toBeUndefined();

    // 5. Hidden nodes excluded from siblingOverlaps & scrollable overflow excluded from canvasOutOfBounds
    const geoRes = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R5 Geo',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'geo', width: 480, height: 480 },
          {
            op: 'insert_nodes',
            parentPath: '/geo',
            nodes: [
              {
                type: 'container',
                id: 'v_scroll',
                layout: { type: 'flex', flexFlow: 'column' },
                commonProps: { scrollable: true },
                children: [{ type: 'button', id: 'offscreen_btn', text: 'More' }],
              },
              { type: 'container', id: 'vis_box' },
              { type: 'container', id: 'hid_box', commonProps: { hidden: true } },
            ],
          },
        ],
      },
    );
    const geoFrames: WasmResolvedFrame[] = [
      {
        path: '/geo',
        parentPath: '',
        id: 'geo',
        type: 'viewScreen',
        x: 0,
        y: 0,
        width: 480,
        height: 480,
        contentX: 0,
        contentY: 0,
        contentWidth: 480,
        contentHeight: 480,
      },
      {
        path: '/geo/v_scroll',
        parentPath: '/geo',
        id: 'v_scroll',
        type: 'container',
        x: 0,
        y: 0,
        width: 240,
        height: 480,
        contentX: 0,
        contentY: 0,
        contentWidth: 240,
        contentHeight: 480,
      },
      {
        // Below canvas bottom inside vertical scrollable container -> reachable via scroll!
        path: '/geo/v_scroll/offscreen_btn',
        parentPath: '/geo/v_scroll',
        id: 'offscreen_btn',
        type: 'button',
        x: 10,
        y: 520,
        width: 200,
        height: 48,
        contentX: 10,
        contentY: 520,
        contentWidth: 200,
        contentHeight: 48,
      },
      {
        path: '/geo/vis_box',
        parentPath: '/geo',
        id: 'vis_box',
        type: 'container',
        x: 260,
        y: 20,
        width: 120,
        height: 80,
        contentX: 260,
        contentY: 20,
        contentWidth: 120,
        contentHeight: 80,
      },
      {
        // Overlaps vis_box exactly, but hidden: true -> NOT a sibling overlap!
        path: '/geo/hid_box',
        parentPath: '/geo',
        id: 'hid_box',
        type: 'container',
        x: 260,
        y: 20,
        width: 120,
        height: 80,
        contentX: 260,
        contentY: 20,
        contentWidth: 120,
        contentHeight: 80,
      },
    ];
    const geoHealth = analyzeScreenGeometryHealth(geoFrames, 480, 480, 'rect', geoRes.bundle);
    expect(geoHealth.canvasOutOfBounds).toHaveLength(0);
    expect(geoHealth.parentClipped).toHaveLength(0);
    expect(geoHealth.siblingOverlaps).toHaveLength(0);

    // 6. Redacted Studio URL in connection errors when URL contains credentials / ?code=
    const deadRuntime = createStudioMcpRuntime({
      studioUrl: 'http://user:topsecret@127.0.0.1:1/mcp?code=CODE77',
      autoOpen: false,
    });
    try {
      await deadRuntime.ensureConnectedStudioReady('CODE77', 300);
      expect.unreachable('should fail to connect');
    } catch (err) {
      const msg = String(err);
      expect(msg).not.toContain('topsecret');
      expect(msg).not.toContain('CODE77');
    } finally {
      await deadRuntime.shutdown();
    }

    // 7. Hub sends RFC 6455 WS ping frames (0x89 0x00) to keep idle hosted connections alive
    const pingHub = createStudioAgentHub({ requirePairingCode: true, wsHeartbeatIntervalMs: 60 });
    const pingSrv = http.createServer((req, res) => {
      if (!pingHub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    pingHub.attachServer(pingSrv);
    await new Promise<void>((resolve) => pingSrv.listen(0, '127.0.0.1', () => resolve()));
    const pingPort = (pingSrv.address() as net.AddressInfo).port;
    const rawSock = net.createConnection({ host: '127.0.0.1', port: pingPort });
    try {
      let sawPingFrame = false;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Did not observe WS ping frame')), 1500);
        rawSock.on('connect', () => {
          rawSock.write(
            [
              `GET /__studio_agent/ws HTTP/1.1`,
              `Host: 127.0.0.1:${pingPort}`,
              `Upgrade: websocket`,
              `Connection: Upgrade`,
              `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==`,
              `Sec-WebSocket-Version: 13`,
              ``,
              ``,
            ].join('\r\n'),
          );
        });
        rawSock.on('data', (chunk: Buffer) => {
          for (let i = 0; i < chunk.length - 1; i++) {
            if (chunk[i] === 0x89 && chunk[i + 1] === 0x00) {
              sawPingFrame = true;
              clearTimeout(timer);
              resolve();
              return;
            }
          }
        });
        rawSock.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      expect(sawPingFrame).toBe(true);
    } finally {
      rawSock.destroy();
      pingHub.closeAll();
      await new Promise<void>((resolve) => pingSrv.close(() => resolve()));
    }
  });

  it('enforces Codex Round-6 invariants: failed MCP call keeps boundSessionId, explicit screen/template ID collision guard, nested template bindingFormat path, partStyles deep merge, button label styleRefs inheritance, wrapped viewScreen geometry, and circular scroll bezel clipping', async () => {
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();

    // 1. upsert_screen preserves 'home-page' instead of overwriting 'home_page' & rejects illegal-char normalization collision
    const idRes = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R6',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'home_page', width: 480, height: 480 },
          {
            op: 'insert_nodes',
            parentPath: '/home_page',
            nodes: [{ type: 'label', id: 'keep_me', text: 'Original' }],
          },
          { op: 'upsert_screen', screenId: 'home-page' },
        ],
      },
    );
    expect(findNodeInBundle(idRes.bundle, '/home_page/keep_me')?.labelProps?.text).toBe('Original');
    expect(findNodeInBundle(idRes.bundle, '/home-page')).toBeTruthy();

    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: idRes.bundle,
          meta: idRes.meta,
          projectName: 'R6',
          activeScreenId: 'home_page',
          selectedPaths: ['/home_page'],
        },
        { ops: [{ op: 'upsert_screen', screenId: 'home page' }] },
      ),
    ).toThrow(/normalizes to existing ID 'home_page'/);

    // 2. partStyles deep merge preserves existing indicator bgColor & stateStyles.checked when patching radius
    const styleState1 = applyStudioOpsBatch(
      {
        bundle: idRes.bundle,
        meta: idRes.meta,
        projectName: 'R6',
        activeScreenId: 'home_page',
        selectedPaths: ['/home_page'],
      },
      {
        ops: [
          {
            op: 'upsert_tokens',
            styleFile: 'styles/r6.json',
            styles: {
              'r6.sw': {
                partStyles: {
                  indicator: {
                    style: { bgColor: '#334155', radius: '12dp' },
                    stateStyles: { checked: { bgColor: '#C46F44' } },
                  },
                },
              },
              'r6.light_btn': {
                bgColor: '#F8FAFC',
                textColor: '#111827',
                fontSize: 16,
              },
            },
          },
        ],
      },
    );
    const styleState2 = applyStudioOpsBatch(
      {
        bundle: styleState1.bundle,
        meta: styleState1.meta,
        projectName: 'R6',
        activeScreenId: 'home_page',
        selectedPaths: ['/home_page'],
      },
      {
        ops: [
          {
            op: 'upsert_tokens',
            styleFile: 'styles/r6.json',
            styles: {
              'r6.sw': {
                partStyles: {
                  indicator: {
                    style: { radius: '16dp' },
                  },
                },
              },
            },
          },
          // 3. Auto-synthesized button child label inherits dark textColor from named styleRef
          {
            op: 'insert_nodes',
            parentPath: '/home_page',
            nodes: [
              {
                type: 'button',
                id: 'light_cta',
                text: 'Light',
                styleRefs: ['r6.light_btn'],
              },
            ],
          },
        ],
      },
    );
    const r6Styles = (
      styleState2.bundle.files['styles/r6.json'] as {
        styles: Record<
          string,
          {
            partStyles?: {
              indicator?: {
                style?: Record<string, unknown>;
                stateStyles?: { checked?: Record<string, unknown> };
              };
            };
          }
        >;
      }
    ).styles;
    expect(r6Styles['r6.sw']?.partStyles?.indicator?.style?.bgColor).toBe('#334155');
    expect(r6Styles['r6.sw']?.partStyles?.indicator?.style?.radius).toBe('16dp');
    expect(r6Styles['r6.sw']?.partStyles?.indicator?.stateStyles?.checked?.bgColor).toBe('#C46F44');

    const btnLbl = findNodeInBundle(styleState2.bundle, '/home_page/light_cta/light_cta_lbl');
    expect(btnLbl?.style?.textColor).toBe('#111827');
    expect(btnLbl?.style?.fontSize).toBe(16);

    // 4. Nested template overrideTarget resolves canonical path for bindingFormat and rejects typos
    const nestedTpl = applyStudioOpsBatch(
      {
        bundle: styleState2.bundle,
        meta: styleState2.meta,
        projectName: 'R6',
        activeScreenId: 'home_page',
        selectedPaths: ['/home_page'],
      },
      {
        ops: [
          {
            op: 'upsert_template',
            templateId: 'nested_gauge',
            node: {
              type: 'container',
              children: [
                {
                  type: 'container',
                  id: 'row',
                  children: [{ type: 'label', id: 'reading', text: '93' }],
                },
              ],
            },
          },
          {
            op: 'instantiate_template',
            templateId: 'nested_gauge',
            parentPath: '/home_page',
            id: 'gauge_1',
          },
          {
            op: 'patch_nodes',
            targetPath: '/home_page/gauge_1',
            overrideTarget: 'reading',
            bindingFormat: '{value}°C',
          },
        ],
      },
    );
    expect(nestedTpl.meta.bindingFormats?.['/home_page/gauge_1/row/reading']).toEqual({
      suffix: '°C',
    });
    expect(nestedTpl.meta.bindingFormats?.['/home_page/gauge_1/reading']).toBeUndefined();
    expect(() =>
      applyStudioOpsBatch(
        {
          bundle: nestedTpl.bundle,
          meta: nestedTpl.meta,
          projectName: 'R6',
          activeScreenId: 'home_page',
          selectedPaths: ['/home_page/gauge_1'],
        },
        {
          ops: [
            {
              op: 'patch_nodes',
              targetPath: '/home_page/gauge_1',
              overrideTarget: 'typo_child',
              bindingFormat: '{value}°C',
            },
          ],
        },
      ),
    ).toThrow(/not found in template 'nested_gauge'/);

    // 5. Wrapped viewScreen.node geometry + circular screen scrollable bezel viewport clipping
    const wrappedBundle: JsonUiPackageBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['screens/circ.json'] },
        'screens/circ.json': {
          type: 'viewScreen',
          id: 'circ',
          node: {
            type: 'container',
            layout: { type: 'flex', flexFlow: 'column' },
            children: [
              {
                type: 'container',
                id: 'scroll_box',
                layout: { type: 'flex', flexFlow: 'column' },
                commonProps: { scrollable: true },
                children: [{ type: 'button', id: 'below_fold', text: 'Next' }],
              },
            ],
          },
        },
      },
    };
    const circFrames: WasmResolvedFrame[] = [
      {
        path: '/circ',
        parentPath: '',
        id: 'circ',
        type: 'viewScreen',
        x: 0,
        y: 0,
        width: 466,
        height: 466,
        contentX: 0,
        contentY: 0,
        contentWidth: 466,
        contentHeight: 466,
      },
      {
        // Viewport strictly inscribed inside the 466px circle (radius=233, center=(233,233), box 120..346 -> corner dist ~160 < 233)
        path: '/circ/scroll_box',
        parentPath: '/circ',
        id: 'scroll_box',
        type: 'container',
        x: 120,
        y: 120,
        width: 226,
        height: 226,
        contentX: 120,
        contentY: 120,
        contentWidth: 226,
        contentHeight: 226,
      },
      {
        // Scrolled completely below scroll_box viewport (y=380..440) -> clipped by scroll_box, NOT bezel-clipped or parent-clipped!
        path: '/circ/scroll_box/below_fold',
        parentPath: '/circ/scroll_box',
        id: 'below_fold',
        type: 'button',
        x: 120,
        y: 380,
        width: 226,
        height: 60,
        contentX: 120,
        contentY: 380,
        contentWidth: 226,
        contentHeight: 60,
      },
    ];
    const circHealth = analyzeScreenGeometryHealth(circFrames, 466, 466, 'circle', wrappedBundle);
    expect(circHealth.parentClipped).toHaveLength(0);
    expect(circHealth.circleBezelClipped).toHaveLength(0);

    // 6. HTTP MCP boundSessionId is NOT switched when an explicit-session tool call returns ok: false
    const mcpHub = createStudioAgentHub({ requirePairingCode: false, wsHeartbeatIntervalMs: 0 });
    const mcpSrv = http.createServer((req, res) => {
      if (!mcpHub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    mcpHub.attachServer(mcpSrv);
    await new Promise<void>((resolve) => mcpSrv.listen(0, '127.0.0.1', () => resolve()));
    const mcpPort = (mcpSrv.address() as net.AddressInfo).port;
    const tabCalls: Array<{ tab: string; method: string }> = [];
    const connectFakeTab = (tabName: string, failInspect: boolean) =>
      new Promise<{ sock: net.Socket; sessionId: string }>((resolve, reject) => {
        const sock = net.createConnection({ host: '127.0.0.1', port: mcpPort });
        let buf = Buffer.alloc(0);
        let upgraded = false;
        let resolved = false;
        sock.on('connect', () => {
          sock.write(
            [
              `GET /__studio_agent/ws HTTP/1.1`,
              `Host: 127.0.0.1:${mcpPort}`,
              `Upgrade: websocket`,
              `Connection: Upgrade`,
              `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==`,
              `Sec-WebSocket-Version: 13`,
              ``,
              ``,
            ].join('\r\n'),
          );
        });
        sock.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (!upgraded) {
            const idx = buf.indexOf('\r\n\r\n');
            if (idx === -1) return;
            upgraded = true;
            buf = buf.subarray(idx + 4);
          }
          while (buf.length >= 2) {
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) {
              if (buf.length < 4) return;
              len = buf.readUInt16BE(2);
              off = 4;
            }
            if (buf.length < off + len) return;
            const text = buf.subarray(off, off + len).toString('utf8');
            buf = buf.subarray(off + len);
            const msg = JSON.parse(text) as {
              type?: string;
              sessionId?: string;
              requestId?: string;
              method?: string;
            };
            if (msg.type === 'welcome' && msg.sessionId && !resolved) {
              resolved = true;
              sock.write(
                encodeMaskedClientWsText(
                  JSON.stringify({
                    type: 'hello',
                    projectName: tabName,
                    activeScreenId: 'home',
                    selectedPaths: ['/home'],
                    kernelStatus: 'ready',
                  }),
                ),
              );
              resolve({ sock, sessionId: msg.sessionId });
            } else if (msg.type === 'rpc_request' && msg.requestId) {
              tabCalls.push({ tab: tabName, method: msg.method || '' });
              const result =
                failInspect && msg.method === 'inspect_screen'
                  ? { ok: false, error: 'Node not found on B' }
                  : { ok: true, projectName: tabName };
              sock.write(
                encodeMaskedClientWsText(
                  JSON.stringify({
                    type: 'rpc_result',
                    requestId: msg.requestId,
                    ok: true,
                    result,
                  }),
                ),
              );
            }
          }
        });
        sock.on('error', reject);
      });

    const tabA = await connectFakeTab('TabA', false);
    const tabB = await connectFakeTab('TabB', true);
    try {
      const initR = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      });
      const mcpSid = initR.headers.get('mcp-session-id')!;
      // Step 1: Succeed on Tab A -> binds to Tab A
      await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': mcpSid,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: { sessionId: tabA.sessionId } },
        }),
      });
      // Step 2: Explicit call on Tab B returns ok: false -> MUST NOT rebind session to Tab B
      await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': mcpSid,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'studio_inspect_screen',
            arguments: { sessionId: tabB.sessionId, path: '/missing' },
          },
        }),
      });
      // Step 3: Next call omitting sessionId MUST still route to Tab A!
      await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': mcpSid,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        }),
      });
      expect(tabCalls.map((c) => `${c.tab}:${c.method}`)).toEqual([
        'TabA:get_context',
        'TabB:inspect_screen',
        'TabA:get_context',
      ]);
    } finally {
      tabA.sock.destroy();
      tabB.sock.destroy();
      mcpHub.closeAll();
      await new Promise<void>((resolve) => mcpSrv.close(() => resolve()));
    }
  });

  it('enforces Codex Round-7 invariants: constant-indirect styleRef retention, icon-button text child synthesis, wire_flow action rename transition update, mount_mode cleanup, and stdio boundSessionId guard', async () => {
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();

    // 1. prune_unused_assets preserves named style referenced via ${constant.styles.myButton}
    const constStyleState = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R7',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          { op: 'reset_project', initialScreenId: 'home', width: 480, height: 480 },
          {
            op: 'upsert_tokens',
            constants: { styles: { myButton: 'r7.copper_btn' } },
            styleFile: 'styles/r7.json',
            styles: {
              'r7.copper_btn': { bgColor: '#C46F44', radius: '12dp' },
              'r7.dead_style': { bgColor: '#000000' },
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'button',
                id: 'icon_btn',
                styleRefs: ['${constant.styles.myButton}'],
              },
            ],
          },
        ],
      },
    );
    const afterPrune = applyStudioOpsBatch(
      {
        bundle: constStyleState.bundle,
        meta: constStyleState.meta,
        projectName: 'R7',
        activeScreenId: 'home',
        selectedPaths: ['/home/icon_btn'],
      },
      { ops: [{ op: 'prune_unused_assets', targets: ['styles'] }] },
    );
    const r7Styles = (
      afterPrune.bundle.files['styles/r7.json'] as { styles: Record<string, unknown> }
    ).styles;
    expect(r7Styles['r7.copper_btn']).toBeTruthy();
    expect(r7Styles['r7.dead_style']).toBeUndefined();

    // 2. patch_nodes with `text` on an icon-only button synthesizes a child `label` instead of writing `labelProps` onto the button
    const patchedBtn = applyStudioOpsBatch(
      {
        bundle: afterPrune.bundle,
        meta: afterPrune.meta,
        projectName: 'R7',
        activeScreenId: 'home',
        selectedPaths: ['/home/icon_btn'],
      },
      {
        ops: [{ op: 'patch_nodes', targetPath: '/home/icon_btn', text: 'Brew' }],
      },
    );
    const btnNode = findNodeInBundle(patchedBtn.bundle, '/home/icon_btn');
    expect(btnNode?.labelProps).toBeUndefined();
    expect(btnNode?.children?.[0]?.type).toBe('label');
    expect(btnNode?.children?.[0]?.labelProps?.text).toBe('Brew');

    // 3. wire_flow renaming an already-wired widget's action updates the transition without leaving an orphan
    const renamedWire = applyStudioOpsBatch(
      {
        bundle: patchedBtn.bundle,
        meta: patchedBtn.meta,
        projectName: 'R7',
        activeScreenId: 'home',
        selectedPaths: ['/home/icon_btn'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'settings',
            tree: { id: 'settings', type: 'container', children: [] },
          },
          {
            op: 'wire_flow',
            sourcePath: '/home/icon_btn',
            targetScreenId: 'settings',
            action: 'open_settings_v1',
          },
          {
            op: 'wire_flow',
            sourcePath: '/home/icon_btn',
            targetScreenId: 'settings',
            action: 'open_settings_v2',
          },
        ],
      },
    );
    const flowDoc = Object.values(renamedWire.bundle.files).find(
      (f) => f && typeof f === 'object' && (f as { type?: string }).type === 'screenFlow',
    ) as { transitions: Array<{ action: string }> };
    const actions = flowDoc.transitions.map((t) => t.action);
    expect(actions).toContain('open_settings_v2');
    expect(actions).not.toContain('open_settings_v1');

    // 4. upsert_screen replaceExisting:false clears legacy snake_case `mount_mode` when updating `mountMode`
    const snakeBundle = structuredClone(patchedBtn.bundle);
    const homeScr = snakeBundle.files['screens/home.json'] as Record<string, unknown>;
    homeScr.mount_mode = 'eager';
    delete homeScr.mountMode;
    const cleanedMount = applyStudioOpsBatch(
      {
        bundle: snakeBundle,
        meta: patchedBtn.meta,
        projectName: 'R7',
        activeScreenId: 'home',
        selectedPaths: ['/home'],
      },
      {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: false,
            mountMode: 'dynamic',
          },
        ],
      },
    );
    const updatedHomeScr = cleanedMount.bundle.files['screens/home.json'] as Record<
      string,
      unknown
    >;
    expect(updatedHomeScr.mountMode).toBe('dynamic');
    expect(updatedHomeScr.mount_mode).toBeUndefined();

    // 5. Stdio MCP client does not switch boundSessionId when a tool call returns inner ok: false
    const seenSessionIds: Array<string | undefined> = [];
    const mockSrv = http.createServer((req, res) => {
      if (req.url === '/__studio_agent/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            requirePairingCode: false,
            sessions: [
              { sessionId: 'sess-A', kernelStatus: 'ready' },
              { sessionId: 'sess-B', kernelStatus: 'ready' },
            ],
          }),
        );
        return;
      }
      if (req.url === '/__studio_agent/rpc') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            sessionId?: string;
            boundSessionId?: string;
            method?: string;
          };
          const chosen = body.sessionId || body.boundSessionId || 'sess-A';
          seenSessionIds.push(chosen);
          const innerResult =
            body.method === 'inspect_screen' && chosen === 'sess-B'
              ? { ok: false, error: 'Not found on B' }
              : { ok: true, session: chosen };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, sessionId: chosen, result: innerResult }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockSrv.listen(0, '127.0.0.1', () => resolve()));
    const mockPort = (mockSrv.address() as net.AddressInfo).port;
    const stdioRt = createStudioMcpRuntime({
      studioUrl: `http://127.0.0.1:${mockPort}`,
      autoOpen: false,
    });
    try {
      await stdioRt.handleToolCall('studio_get_context', { sessionId: 'sess-A' });
      await stdioRt.handleToolCall('studio_inspect_screen', {
        sessionId: 'sess-B',
        path: '/missing',
      });
      await stdioRt.handleToolCall('studio_get_context', {});
      expect(seenSessionIds).toEqual(['sess-A', 'sess-B', 'sess-A']);
    } finally {
      await stdioRt.shutdown();
      await new Promise<void>((resolve) => mockSrv.close(() => resolve()));
    }
  });

  it('enforces Codex Round-8 invariants: safe defaults for prune_unused_assets/auto_repair, variant constant styleRefs in prune & visual preflight, hyphenated node IDs, nested patch_template_master short ID, and multi-tab guard on screen-switching reads', async () => {
    const { bundle: baseBundle, meta: baseMeta } = createClimateHubBenchmarkBundle();

    // 1. Default auto_repair preserves app-code-triggered screenFlow transitions (e.g. TriggerScreenFlow)
    const flowSeed = applyStudioOpsBatch(
      {
        bundle: baseBundle,
        meta: baseMeta,
        projectName: 'R8',
        activeScreenId: 'climate_hub',
        selectedPaths: ['/climate_hub'],
      },
      {
        ops: [
          {
            op: 'reset_project',
            projectName: 'R8',
            width: 480,
            height: 320,
            initialScreenId: 'home',
          },
          {
            op: 'upsert_screen',
            screenId: 'settings',
            tree: { id: 'settings', type: 'container', children: [] },
          },
          {
            op: 'upsert_template',
            templateId: 'dynamic_row',
            node: {
              id: 'root',
              type: 'container',
              children: [
                {
                  id: 'wrapper',
                  type: 'container',
                  children: [{ id: 'title', type: 'label', text: 'Row' }],
                },
              ],
            },
          },
          {
            op: 'upsert_tokens',
            constants: { 'btn.style': 'r8.narrow_btn', 'app.i18nTitle': 'Clock' },
            styles: {
              'r8.narrow_btn': { bgColor: '#B87333', radius: '12dp' },
              'r8.wide_btn': { bgColor: '#D97706', radius: '16dp' },
              'r8.dead_style': { bgColor: '#111111' },
            },
          },
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: true,
            children: [
              { id: 'test-anchor', type: 'container', style: { bgColor: '#1E293B' } },
              {
                id: 'btn_card',
                type: 'button',
                text: 'Go',
                styleRefs: ['${constant.btn.style}'],
                placement: { x: '${view.test-anchor}', y: '80dp' },
              },
            ],
          },
        ],
      },
    );

    // Add a variant constant file mapping `btn.style` to `r8.wide_btn` + a code-triggered screenFlow
    const withVariantAndFlow = structuredClone(flowSeed.bundle);
    withVariantAndFlow.files['constants/wide.json'] = {
      type: 'constant',
      data: { btn: { style: 'r8.wide_btn' } },
    };
    withVariantAndFlow.files['flows/main.json'] = {
      type: 'screenFlow',
      id: 'main_flow',
      initial: 'home',
      screens: ['home', 'settings'],
      transitions: [{ from: 'home', action: 'app.code.open_settings', to: 'settings' }],
    };

    // Hyphenated node ID `test-anchor` preserved verbatim (not mangled to `test_anchor`)
    expect(findNodeInBundle(withVariantAndFlow, '/home/test-anchor')).toBeTruthy();

    // 2. analyzeDeliveryVisualPreflight resolves `${constant.btn.style}` and does NOT raise button_no_visible_chrome
    const preflight = analyzeDeliveryVisualPreflight(withVariantAndFlow, flowSeed.meta);
    expect(
      preflight.visualWarnings.some(
        (w) => w.code === 'button_no_visible_chrome' && w.nodePath === '/home/btn_card',
      ),
    ).toBe(false);

    // 3. Default auto_repair keeps code-triggered transition; default prune_unused_assets keeps dynamic template,
    //    app constant, AND both narrow + wide variant styles while pruning dead style
    const repairedAndPruned = applyStudioOpsBatch(
      {
        bundle: withVariantAndFlow,
        meta: flowSeed.meta,
        projectName: 'R8',
        activeScreenId: 'home',
        selectedPaths: ['/home'],
      },
      {
        ops: [
          { op: 'auto_repair' },
          { op: 'prune_unused_assets' },
          // 4. patch_template_master with unique nested child short ID (`title` -> `wrapper/title`) mutates the nested child
          {
            op: 'patch_template_master',
            templateId: 'dynamic_row',
            relPath: 'title',
            style: { textColor: '#F59E0B' },
          },
        ],
      },
    );
    const flowAfterRepair = repairedAndPruned.bundle.files['flows/main.json'] as {
      transitions: Array<{ action: string }>;
    };
    expect(flowAfterRepair.transitions.some((t) => t.action === 'app.code.open_settings')).toBe(
      true,
    );
    expect(repairedAndPruned.bundle.files['templates/dynamic_row.json']).toBeTruthy();
    const stylesAfterPrune = (
      repairedAndPruned.bundle.files['styles/r8.json'] as { styles: Record<string, unknown> }
    ).styles;
    expect(stylesAfterPrune['r8.narrow_btn']).toBeTruthy();
    expect(stylesAfterPrune['r8.wide_btn']).toBeTruthy();
    expect(stylesAfterPrune['r8.dead_style']).toBeUndefined();
    const tplRoot = (
      repairedAndPruned.bundle.files['templates/dynamic_row.json'] as {
        node: { children: Array<{ children: Array<{ style?: { textColor?: string } }> }> };
      }
    ).node;
    expect(tplRoot.children[0].children[0].style?.textColor).toBe('#F59E0B');

    // 5. Hub rejects ambiguous screen-switching read calls (`get_screenshot` with `screenId`, `inspect_screen` with `switchScreen: true`) when multiple tabs are open
    const hub = createStudioAgentHub({ requirePairingCode: false, wsHeartbeatIntervalMs: 0 });
    const hubSrv = http.createServer((req, res) => {
      if (hub.handleHttpRequest(req, res)) return;
      res.writeHead(404);
      res.end();
    });
    hub.attachServer(hubSrv);
    await new Promise<void>((resolve) => hubSrv.listen(0, '127.0.0.1', () => resolve()));
    const hubPort = (hubSrv.address() as net.AddressInfo).port;
    const connectSimpleTab = (tabName: string) =>
      new Promise<net.Socket>((resolve, reject) => {
        const sock = net.connect(hubPort, '127.0.0.1', () => {
          sock.write(
            [
              `GET /__studio_agent/ws HTTP/1.1`,
              `Host: 127.0.0.1:${hubPort}`,
              `Upgrade: websocket`,
              `Connection: Upgrade`,
              `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==`,
              `Sec-WebSocket-Version: 13`,
              ``,
              ``,
            ].join('\r\n'),
          );
        });
        let upgraded = false;
        let buf = Buffer.alloc(0);
        let done = false;
        sock.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (!upgraded) {
            const idx = buf.indexOf('\r\n\r\n');
            if (idx === -1) return;
            upgraded = true;
            buf = buf.subarray(idx + 4);
          }
          if (!done && buf.length >= 2) {
            done = true;
            sock.write(
              encodeMaskedClientWsText(
                JSON.stringify({
                  type: 'hello',
                  projectName: tabName,
                  activeScreenId: 'home',
                  selectedPaths: ['/home'],
                  kernelStatus: 'ready',
                }),
              ),
            );
            resolve(sock);
          }
        });
        sock.on('error', reject);
      });
    const ws1 = await connectSimpleTab('Tab 1');
    const ws2 = await connectSimpleTab('Tab 2');
    try {
      await new Promise((r) => setTimeout(r, 60));

      const shotRes = await fetch(`http://127.0.0.1:${hubPort}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'get_screenshot',
          params: { screenId: 'settings' },
        }),
      });
      expect(shotRes.status).toBe(409);

      const inspectRes = await fetch(`http://127.0.0.1:${hubPort}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'inspect_screen',
          params: { screenId: 'settings', switchScreen: true },
        }),
      });
      expect(inspectRes.status).toBe(409);

      const interactRes = await fetch(`http://127.0.0.1:${hubPort}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'interact',
          params: { steps: [{ kind: 'click', targetPath: '/home/btn' }] },
        }),
      });
      expect(interactRes.status).toBe(409);
    } finally {
      ws1.destroy();
      ws2.destroy();
      hub.closeAll();
      await new Promise<void>((resolve) => hubSrv.close(() => resolve()));
    }
  });
});

describe('Studio Agent editing and delivery regressions', () => {
  it('caps every geometry diagnostic array and counts all violations', () => {
    const root: WasmResolvedFrame = {
      path: '/home',
      parentPath: '',
      id: 'home',
      type: 'viewScreen',
      x: 0,
      y: 0,
      localX: 0,
      localY: 0,
      width: 480,
      height: 480,
      contentX: 0,
      contentY: 0,
      contentWidth: 480,
      contentHeight: 480,
      layoutType: 'none',
      flexFlow: 'column',
      placementMode: 'absolute',
    };
    const children = Array.from(
      { length: 100 },
      (_, index): WasmResolvedFrame => ({
        ...root,
        path: `/home/tile_${index}`,
        parentPath: '/home',
        id: `tile_${index}`,
        type: 'container',
        x: 450,
        y: 450,
        localX: 450,
        localY: 450,
        width: 60,
        height: 60,
        contentX: 450,
        contentY: 450,
        contentWidth: 60,
        contentHeight: 60,
      }),
    );
    const health = analyzeScreenGeometryHealth([root, ...children], 480, 480, 'circle');
    expect(health).toMatchObject({
      canvasOutOfBoundsTotalCount: 100,
      canvasOutOfBoundsTruncated: true,
      parentClippedTotalCount: 100,
      parentClippedTruncated: true,
      circleBezelClippedTotalCount: 100,
      circleBezelClippedTruncated: true,
      siblingOverlapTotalCount: 4950,
      siblingOverlapsTruncated: true,
    });
    for (const samples of [
      health.canvasOutOfBounds,
      health.parentClipped,
      health.circleBezelClipped,
      health.siblingOverlaps,
    ]) {
      expect(samples).toHaveLength(50);
    }
    expect(health.siblingOverlaps[0]).toMatchObject({
      pathA: '/home/tile_0',
      pathB: '/home/tile_1',
    });
    expect(
      analyzeScreenGeometryHealth([root, ...children.slice(0, 2)], 480, 480, 'circle'),
    ).toMatchObject({
      canvasOutOfBoundsTotalCount: 2,
      canvasOutOfBoundsTruncated: false,
      parentClippedTotalCount: 2,
      parentClippedTruncated: false,
      circleBezelClippedTotalCount: 2,
      circleBezelClippedTruncated: false,
      siblingOverlapTotalCount: 1,
      siblingOverlapsTruncated: false,
    });
  });

  function seedHome(ops: StudioAgentOp[] = []) {
    const { bundle, meta } = createClimateHubBenchmarkBundle();
    return applyStudioOpsBatch(
      {
        bundle,
        meta,
        projectName: 'Agent Regression',
        activeScreenId: 'climate_hub',
        selectedPaths: [],
      },
      { ops: [{ op: 'reset_project', initialScreenId: 'home', width: 480, height: 480 }, ...ops] },
    );
  }

  it('checks constants in every loaded asset and only offers repairs for authored node colors', () => {
    const { bundle, meta } = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      {
        op: 'insert_nodes',
        nodes: [
          { type: 'label', id: 'caption', text: '${constant.copy}' },
          { type: 'label', id: 'literal', text: 'Literal ${constant.notAReference}' },
        ],
      },
    ]);
    const manifest = bundle.files['root.json'] as TestManifest;
    const sharedStyle = 'styles/shared.json';
    manifest.assets.push(sharedStyle, 'templates/sized.json');
    bundle.files[sharedStyle] = {
      type: 'styleSet',
      styles: { 'shared.caption': { bgColor: '${constant.tint}' } },
    };
    bundle.files['templates/sized.json'] = {
      type: 'viewTemplate',
      id: 'sized',
      node: { type: 'label', style: { fontSize: '${expr(${constant.size} + 1)}' } },
    };
    const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
    flow.screens = ['home', 'detail'];
    flow.transitions = [{ from: ['home'], action: '${constant.route}', to: 'detail' }];
    const scopedValues = { copy: 'Wide caption', tint: '#245980', size: 14, route: 'open_detail' };
    manifest.variants = [
      {
        id: 'wide',
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          { type: 'constant', data: scopedValues },
          { type: 'styleSet', styles: { 'wide.caption': { bgColor: '${constant.tint}' } } },
        ],
      },
      {
        id: 'tall',
        when: '${expr(${env.heightPx} >= 500)}',
        assets: [{ type: 'styleSet', styles: { 'tall.caption': { bgColor: '${constant.tint}' } } }],
      },
    ];
    const referenceErrors = () =>
      diagnoseBundleCompatibility(bundle, meta.canvasResolution).filter(
        ({ severity, fixToken }) => severity === 'error' && fixToken?.startsWith('${constant.'),
      );
    expect(referenceErrors()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: 'screens/home.json',
          nodePath: '/home/caption',
          fixToken: '${constant.copy}',
          message: expect.stringMatching(/base assets.*tall/),
        }),
        expect.objectContaining({ file: sharedStyle, fixToken: '${constant.tint}' }),
        expect.objectContaining({ file: 'templates/sized.json', fixToken: '${constant.size}' }),
        expect.objectContaining({ file: 'flows/main.json', fixToken: '${constant.route}' }),
        expect.objectContaining({
          file: 'root.json',
          path: 'variants[1].assets[0].styles.tall.caption.bgColor',
          fixToken: '${constant.tint}',
          message: expect.stringContaining('variant tall'),
        }),
      ]),
    );
    expect(referenceErrors()).toHaveLength(5);
    expect(referenceErrors().every(({ fixKind }) => fixKind === undefined)).toBe(true);

    manifest.assets.unshift({ type: 'constant', data: scopedValues });
    expect(referenceErrors()).toEqual([]);
  });

  it('detects a constant asset alias before the referenced asset is loaded', () => {
    const { bundle } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.unshift(
      { type: 'constant', data: { alias: '${constant.laterValue}' } },
      { type: 'constant', data: { laterValue: '${expr(${env.widthPx} + 1)}' } },
    );
    const errors = () =>
      diagnoseBundleCompatibility(bundle).filter(
        ({ fixToken }) => fixToken === '${constant.laterValue}',
      );
    expect(errors()).toMatchObject([
      { severity: 'error', file: 'root.json', path: 'assets[0].data.alias' },
    ]);
    [root.assets[0], root.assets[1]] = [root.assets[1], root.assets[0]];
    expect(errors()).toEqual([]);
  });

  it('reserves actions in overlapping variants of a variant-owned source screen', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Open' }] },
    ]);
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter(
      (entry) => entry !== 'screens/home.json' && entry !== 'flows/main.json',
    );
    manifest.variants = [
      { when: '${expr(${env.widthPx} >= 300)}', assets: ['screens/home.json', 'flows/main.json'] },
      {
        when: '${expr(${env.heightPx} >= 600)}',
        assets: [
          { type: 'constant', data: { otherAction: 'nav_home_to_detail' } },
          {
            type: 'interactionTemplate',
            id: 'wide_navigation',
            events: [{ type: 'clicked', action: '${constant.otherAction}' }],
          },
          {
            type: 'viewScreen',
            id: 'wide_tools',
            children: [{ type: 'button', id: 'owner', interaction_refs: ['wide_navigation'] }],
          },
        ],
      },
    ];
    const wire: StudioAgentOp = {
      op: 'wire_flow',
      sourcePath: '/home/open',
      targetScreenId: 'detail',
    };
    const action = () =>
      findNodeInBundle(applyStudioOpsBatch(seed, { ops: [wire] }).bundle, '/home/open')?.events?.[0]
        .action;
    expect(action()).toBe('nav_home_to_detail_2');
    expect(() =>
      applyStudioOpsBatch(seed, {
        ops: [{ ...wire, action: 'nav_home_to_detail', strictAction: true }],
      }),
    ).toThrow(/already bound to another widget/);
    manifest.variants[1].when = '${expr(${env.widthPx} < 300)}';
    expect(action()).toBe('nav_home_to_detail');
  });

  it('preserves an explicit star route in the authored bundle when overriding the widget destination for one screen', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'first', activate: false },
      { op: 'upsert_screen', screenId: 'second', activate: false },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [{ type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] }],
      },
    ]);
    const original = { action: 'go', from: ['*'], to: 'first' };
    Object.assign(seed.bundle.files['flows/main.json'] as JsonUiScreenFlow, {
      screens: ['home', 'first', 'second'],
      transitions: [original],
    });
    const wire: StudioAgentOp = {
      op: 'wire_flow',
      sourcePath: '/home/open',
      targetScreenId: 'second',
    };
    // Explicit `from: ['home']` cleanly overrides wildcard `from: ['*']` in the same flow (no E060)
    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [{ ...wire, action: 'go', strictAction: true }],
    });
    expect(bundle.files['flows/main.json']).toMatchObject({
      transitions: [original, { action: 'go', from: ['home'], to: 'second' }],
    });
    expect(findNodeInBundle(bundle, '/home/open')?.events).toMatchObject([{ action: 'go' }]);
    expect(
      diagnoseBundleCompatibility(bundle).filter(({ message }) => message.includes('E060')),
    ).toEqual([]);
  });

  it('protects the base screen when coupled dp and density samples miss an uncovered canvas', () => {
    const { bundle, meta } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.variants = [
      {
        when: '${expr(${env.widthDp} < 424.99dp || ${env.widthDp} > 425.01dp)}',
        assets: [{ type: 'viewScreen', id: 'width_fallback' }],
      },
      {
        when: '${expr(${env.heightDp} < 249.99dp || ${env.heightDp} > 250.01dp)}',
        assets: [{ type: 'viewScreen', id: 'height_fallback' }],
      },
      {
        when: '${expr(${env.density} < 1.1199 || ${env.density} > 1.1201)}',
        assets: [{ type: 'viewScreen', id: 'density_fallback' }],
      },
    ];
    const validation = listManifestValidationScopes(bundle);
    expect(validation).toMatchObject({ truncated: false, exact: false });
    expect(validation.scopes.length).toBeGreaterThan(0);
    expect(validation.scopes.every(({ variantIndices }) => variantIndices.length > 0)).toBe(true);
    expect(
      listResolvedStudioAssets(bundle, 'viewScreen', {
        width: 476,
        height: 280,
        density: 1.12,
      }).map(({ asset }) => asset.id),
    ).toEqual(['home']);
    const rejected = deleteScreenFromBundle(bundle, 'home', meta.canvasResolution);
    expect(rejected).toMatchObject({
      error: expect.stringContaining('variant coverage could not be verified'),
      nextActiveScreenId: 'home',
    });
    expect(rejected.bundle).toBe(bundle);

    root.assets.push({ type: 'viewScreen', id: 'always_available', children: [] });
    const removed = deleteScreenFromBundle(bundle, 'home', meta.canvasResolution);
    expect(removed.error).toBeUndefined();
    expect(
      listResolvedStudioAssets(removed.bundle, 'viewScreen', {
        width: 476,
        height: 280,
        density: 1.12,
      }).map(({ asset }) => asset.id),
    ).toEqual(['always_available']);
  });

  it('allows deletion when the remaining page is registered beside the target in a coupled variant', () => {
    const { bundle, meta } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.assets = root.assets.filter(
      (asset) => asset !== 'screens/home.json' && asset !== 'flows/main.json',
    );
    delete bundle.files['flows/main.json'];
    root.variants = [
      {
        when: '${expr(${env.widthDp} >= 400dp)}',
        assets: ['screens/home.json', { type: 'viewScreen', id: 'wide' }],
      },
      { when: '${expr(${env.widthDp} < 400dp)}', assets: [{ type: 'viewScreen', id: 'narrow' }] },
    ];
    const removed = deleteScreenFromBundle(bundle, 'home', meta.canvasResolution);
    expect(removed.error).toBeUndefined();
    expect(removed.nextActiveScreenId).toBe('wide');
  });

  it('uses SDK widget targets and style selectors for binding compatibility', () => {
    const supported = {
      textInput: [
        'textInputProps.text',
        'textInputProps.placeholder',
        'textInputProps.password',
        'textInputProps.multiline',
        'textInputProps.maxLength',
      ],
      dropdown: ['dropdownProps.options', 'dropdownProps.selectedIndex'],
      image: [
        'imageProps.src',
        'imageProps.recolor',
        'imageProps.recolorOpacity',
        'imageProps.offsetX',
        'imageProps.pivotY',
      ],
      slider: ['rangeProps.min', 'rangeProps.max', 'rangeProps.step', 'commonProps.scrollable'],
      label: [
        'labelProps.text',
        'style.opacity',
        'style.imageRecolor',
        'placement.flexGrow',
        'layout.gap',
        'stateStyles.focusKey.bgColor',
        'partStyles.indicator.style.shadowColor',
        'partStyles.knob.stateStyles.pressed.radius',
      ],
      checkbox: ['labelProps.text', 'toggleProps.checked'],
      frameView: ['frameViewProps.outputName', 'frameViewProps.colorFormat'],
      table: ['tableProps.cells'],
      line: ['lineProps.points'],
      keyboard: ['keyboardProps.allowedModes', 'keyboardProps.iconSize'],
      canvas: ['canvasProps.commands'],
      templateRef: ['textInputProps.placeholder', 'imageProps.recolor'],
    };
    for (const [widget, paths] of Object.entries(supported)) {
      for (const path of paths)
        expect(isBindingFieldCompatible(widget, path), `${widget}: ${path}`).toBe(true);
    }
    for (const field of [
      'textInputProps.placeholder',
      'rangeProps.min',
      'style.unknown',
      'stateStyles.custom.bgColor',
      'stateStyles.pressed.fontSize',
      'partStyles.knob.style.font',
      'partStyles.unknown.bgColor',
      'common_props.hidden',
    ]) {
      expect(isBindingFieldCompatible('label', field), field).toBe(false);
    }
    const { bundle } = seedHome([
      {
        op: 'insert_nodes',
        nodes: [
          {
            type: 'textInput',
            id: 'input',
            bindings: { 'textInputProps.text': 'value', 'textInputProps.placeholder': 'hint' },
          },
        ],
      },
    ]);
    const unchanged = repairIncompatibleBindingFieldInBundle(
      bundle,
      '/home/input',
      'textInputProps.placeholder',
    );
    expect(unchanged).toEqual(bundle);
  });

  it('uses strict literals for image recoloring and SDK color syntax for each style binding', () => {
    const validate = (fieldPath: string, value: string) =>
      getSimBindingValueError('color', { nodePath: '/lazy/picture', fieldPath }, value);
    const styleFields = [
      'bgColor',
      'bgGradientColor',
      'textColor',
      'borderColor',
      'lineColor',
      'arcColor',
      'arcGradientColor',
      'shadowColor',
      'imageRecolor',
    ];
    const fields = [
      'imageProps.recolor',
      ...styleFields.map((field) => `style.${field}`),
      'stateStyles.checked.borderColor',
      'partStyles.indicator.style.bgColor',
      'partStyles.knob.stateStyles.pressed.shadowColor',
    ];
    for (const field of fields) {
      for (const value of ['red', '#abc', '#123456\n', ' #123456', '${color.}']) {
        expect(validate(field, value), `${field}: ${value}`).toContain('#RRGGBB');
      }
      for (const value of ['', '#a1B2c3'])
        expect(validate(field, value), `${field}: ${value}`).toBeUndefined();
    }
    expect(validate('imageProps.recolor', '${color.accent}')).toContain('#RRGGBB');
    expect(validate('stateStyles.checked.bgColor', '${color.accent}')).toBeUndefined();
  });

  it('clears only a template child binding format and aliases that resolve to that child', () => {
    const instance = '/home/card';
    const rootFormat = { suffix: ' root' };
    const childFormat = { suffix: '%' };
    const siblingFormat = { prefix: '$' };
    const seed = seedHome([
      {
        op: 'upsert_template',
        templateId: 'card_template',
        node: {
          type: 'container',
          children: [
            {
              type: 'container',
              id: 'footer',
              children: [
                { type: 'label', id: 'reading', bindings: { 'labelProps.text': 'reading' } },
                { type: 'label', id: 'cost', bindings: { 'labelProps.text': 'cost' } },
              ],
            },
          ],
        },
      },
      { op: 'instantiate_template', templateId: 'card_template', parentPath: '/home', id: 'card' },
      { op: 'patch_nodes', targets: [instance], bindingFormat: rootFormat },
      {
        op: 'patch_nodes',
        targets: [instance],
        overrideTarget: 'footer/reading',
        bindingFormat: childFormat,
      },
      {
        op: 'patch_nodes',
        targets: [instance],
        overrideTarget: 'footer/cost',
        bindingFormat: siblingFormat,
      },
    ]);
    seed.meta.bindingFormats![`${instance}/reading`] = childFormat;
    const result = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'patch_nodes',
          targets: [instance],
          overrideTarget: '/footer/reading/',
          bindingFormat: null,
        },
      ],
    });
    expect(result.meta.bindingFormats).toEqual({
      [instance]: rootFormat,
      [`${instance}/footer/cost`]: siblingFormat,
    });
    expect(result.needsFullReload).toBe(true);
  });

  it('allows duplicate asset IDs in exclusive variants and deduplicates repeated file registrations', () => {
    const { bundle } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.push('./screens/home.json');
    const alternatives = () => [
      { type: 'viewScreen', id: 'variant_page', children: [] },
      { type: 'viewTemplate', id: 'variant_card', node: { type: 'container' } },
    ];
    root.variants = [
      { when: '${expr(${env.widthPx} < 700)}', assets: alternatives() },
      { when: '${expr(${env.widthPx} >= 700)}', assets: alternatives() },
    ];
    expect(
      diagnoseBundleCompatibility(bundle).filter(({ severity }) => severity === 'error'),
    ).toEqual([]);

    root.variants[0].when = '${expr(${env.widthDp} == 480dp)}';
    root.variants[1].when = '${expr(${env.heightDp} == 500.25dp)}';
    // Both cuts hold at a 1920 × 2001 canvas with density 4.
    expect(diagnoseBundleCompatibility(bundle).map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/重复的顶层节点 ID "variant_page"/),
        expect.stringMatching(/重复的顶层节点 ID "variant_card"/),
      ]),
    );
  });

  it.each(['width', 'height'])(
    'checks binding and flow conflicts only at realizable %s thresholds',
    (axis) => {
      const { bundle } = seedHome();
      const root = bundle.files['root.json'] as TestManifest;
      root.assets = root.assets.filter((entry) => entry !== 'flows/main.json');
      delete bundle.files['flows/main.json'];
      const px = `\${env.${axis}Px}`;
      const dp = `\${env.${axis}Dp}`;
      root.variants = [
        {
          id: 'physical',
          when: `\${expr(${px} >= 480 && \${env.density} == 1)}`,
          assets: [
            {
              type: 'viewScreen',
              id: 'px_panel',
              children: [
                {
                  id: 'knob',
                  type: 'slider',
                  bindings: { 'rangeProps.value': 'reading' },
                  events: [{ type: 'clicked', action: 'open' }],
                },
              ],
            },
            {
              type: 'screenFlow',
              id: 'px_flow',
              screens: ['home', 'px_panel'],
              initial: 'home',
              transitions: [{ from: ['home'], action: 'open', to: 'px_panel' }],
            },
          ],
        },
        {
          id: 'logical',
          when: `\${expr(${dp} < 480dp)}`,
          assets: [
            {
              type: 'viewScreen',
              id: 'dp_panel',
              children: [
                {
                  id: 'label',
                  type: 'label',
                  bindings: { 'labelProps.text': 'reading' },
                  events: [{ type: 'clicked', action: 'open' }],
                },
              ],
            },
            {
              type: 'screenFlow',
              id: 'dp_flow',
              screens: ['home', 'dp_panel'],
              initial: 'home',
              transitions: [{ from: ['home'], action: 'open', to: 'dp_panel' }],
            },
          ],
        },
      ];
      const conflicts = () =>
        diagnoseBundleCompatibility(bundle, { width: 480, height: 480, density: 1 })
          .map(({ message }) => message)
          .filter((message) => /E031|E060|同时被多个 screenFlow|静态 action/.test(message));
      expect(conflicts()).toEqual([]);

      const expected = [
        expect.stringMatching(/E031.*variant physical \+ variant logical/),
        expect.stringMatching(/E060.*"open"/),
        expect.stringMatching(/"home".*同时被多个 screenFlow/),
        expect.stringMatching(/静态 action "open"/),
      ];
      // At 1.25x, the rounded logical boundary occurs at 600 px, outside the current canvas.
      root.variants[0].when = `\${expr(${px} >= 600 && \${env.density} == 1.25)}`;
      root.variants[1].when = `\${expr(${dp} <= 480dp)}`;
      expect(conflicts()).toEqual(expect.arrayContaining(expected));

      // With no explicit density cut, the px and dp bounds still imply a nearby density sample.
      root.variants[0].when = `\${expr(${px} == 701)}`;
      root.variants[1].when = `\${expr(${dp} == 400dp)}`;
      expect(conflicts()).toEqual(expect.arrayContaining(expected));
    },
  );

  it('validates expanded constant nodes using the constants that load with each asset', () => {
    const { bundle } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.assets = root.assets.map((entry) =>
      entry === 'screens/home.json'
        ? { type: 'viewScreen', id: 'home', children: ['${constant.heading}'] }
        : entry,
    );
    delete bundle.files['screens/home.json'];
    root.assets.unshift({
      type: 'constant',
      data: { heading: { type: 'label', id: 'heading' }, master: { type: 'container' } },
    });
    root.assets.push('templates/card.json');
    bundle.files['templates/card.json'] = {
      type: 'viewTemplate',
      id: 'card',
      node: '${constant.master}',
    };
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 800)}',
        assets: [
          {
            type: 'constant',
            data: {
              heading: { type: 'unsupported_widget' },
              master: {
                children: [
                  {
                    id: 'button',
                    type: 'button',
                    labelProps: { text: 'Invalid shorthand in runtime JSON' },
                  },
                ],
              },
            },
          },
        ],
      },
    ];
    const errors = () =>
      diagnoseBundleCompatibility(bundle, { width: 480, height: 480, density: 1 }).filter(
        ({ severity }) => severity === 'error',
      );
    expect(errors()).toEqual([
      expect.objectContaining({
        file: 'root.json',
        path: '/home/heading',
        message: expect.stringContaining('unsupported_widget'),
      }),
      expect.objectContaining({
        file: 'templates/card.json',
        path: '/card/button',
        message: expect.stringContaining('labelProps'),
      }),
    ]);
    root.variants = [];
    expect(errors()).toEqual([]);
  });

  it('keeps nested object aliases and their dependencies when pruning constants', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    files['constants/colors.json'] = {
      type: 'constant',
      data: {
        colors: { bg: '#123456', border: '#654321' },
        direct: { text: 'Keep this', unused: 'Drop this' },
        unused: '#000000',
      },
    };
    files['constants/palette.json'] = {
      type: 'constant',
      data: { palette: { nested: { shades: '${constant.colors}' } } },
    };
    files['constants/surface.json'] = {
      type: 'constant',
      data: { surface: '${constant.palette}' },
    };
    files['constants/chrome.json'] = {
      type: 'constant',
      data: {
        chrome: { cards: { skin: '${constant.surface.nested}', unused: true }, unused: true },
      },
    };
    manifest.assets.unshift(
      'constants/colors.json',
      'constants/palette.json',
      'constants/surface.json',
      'constants/chrome.json',
    );
    const bgColor = '${constant.surface.nested.shades.bg}';
    const borderColor = '${constant.chrome.cards.skin.shades.border}';
    const home = files['screens/home.json'] as JsonUiScreenAsset;
    home.children = [
      {
        id: 'caption',
        type: 'label',
        style: { bgColor, borderColor },
        labelProps: { text: '${constant.direct.text}' },
      },
    ];

    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [{ op: 'prune_unused_assets', targets: ['constants'] }],
    });

    expect(bundle.files['constants/colors.json']).toEqual({
      type: 'constant',
      data: { colors: { bg: '#123456', border: '#654321' }, direct: { text: 'Keep this' } },
    });
    expect(bundle.files['constants/chrome.json']).toEqual({
      type: 'constant',
      data: { chrome: { cards: { skin: '${constant.surface.nested}' } } },
    });
    const constants = getStudioConstants(bundle, seed.meta.canvasResolution);
    expect(resolveStudioString(bgColor, constants)).toBe('#123456');
    expect(resolveStudioString(borderColor, constants)).toBe('#654321');
    expect(diagnoseBundleCompatibility(bundle)).not.toContainEqual(
      expect.objectContaining({ fixKind: 'replace-missing-constant' }),
    );
    const missing = '${constant.chrome.cards.skin.shades.absent}';
    (bundle.files['screens/home.json'] as JsonUiScreenAsset).children![0].style!.borderColor =
      missing;
    expect(diagnoseBundleCompatibility(bundle)).toContainEqual(
      expect.objectContaining({ fixKind: 'replace-missing-constant', fixToken: missing }),
    );
  });

  it.each([
    ['go_help', 'literal'],
    ['go_next', 'literal'],
    ['go_next', 'constant-backed'],
  ])(
    'patches chained or swapped event actions with their original route targets (%s, %s widget ID)',
    (longPressedAction, idKind) => {
      const seed = seedHome([
        { op: 'upsert_screen', screenId: 'next', activate: false },
        { op: 'upsert_screen', screenId: 'info', activate: false },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              id: 'open',
              type: 'button',
              events: [
                { type: 'clicked', action: 'go_next' },
                { type: 'longPressed', action: 'go_info' },
              ],
            },
          ],
        },
      ]);
      const flow = seed.bundle.files['flows/main.json'] as JsonUiScreenFlow;
      const clickRoute = { from: ['home'], action: 'go_next', to: 'next', duration: 150 };
      const longPressRoute = { from: ['home'], action: 'go_info', to: 'info' };
      const unrelated = { from: ['next'], action: 'back', to: 'home' };
      flow.screens = ['home', 'next', 'info'];
      flow.transitions = [clickRoute, longPressRoute, unrelated];
      let widgetId = 'open';
      if (idKind === 'constant-backed') {
        const { files } = seed.bundle;
        (files['root.json'] as TestManifest).assets.unshift({
          type: 'constant',
          data: { widgetId },
        });
        widgetId = '${constant.widgetId}';
        (files['screens/home.json'] as JsonUiScreenAsset).children![0].id = widgetId;
      }

      const { bundle } = applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'patch_nodes',
            targets: [`/home/${widgetId}`],
            events: [
              { type: 'clicked', action: 'go_info' },
              { type: 'longPressed', action: longPressedAction },
            ],
          },
        ],
      });

      expect((bundle.files['flows/main.json'] as JsonUiScreenFlow).transitions).toEqual([
        { ...clickRoute, action: 'go_info' },
        { ...longPressRoute, action: longPressedAction },
        unrelated,
      ]);
      expect(flow.transitions).toEqual([clickRoute, longPressRoute, unrelated]);
      expect(
        diagnoseBundleCompatibility(bundle).filter(({ path }) => path.startsWith('screenFlow.')),
      ).toEqual([]);
    },
  );

  it.each([
    {
      path: 'styles/hub.json',
      asset: { type: 'viewTemplate', id: 'imported_badge', node: { type: 'label' } },
      tokens: { styles: { 'hub.card': { bgColor: '#224466' } } },
      alternate: { styleFile: 'styles/tokens.json' },
    },
    {
      path: 'constants/default.json',
      asset: { type: 'viewScreen', id: 'imported_settings', children: [] },
      tokens: { constants: { accent: '#224466' } },
      alternate: { constantFile: 'constants/tokens.json' },
    },
  ])(
    'rejects upsert_tokens when $path is occupied by $asset.type',
    ({ path, asset, tokens, alternate }) => {
      const seed = seedHome();
      seed.bundle.files[path] = asset;
      const root = seed.bundle.files['root.json'] as TestManifest;
      if (!root.assets.includes(path)) root.assets.push(path);
      const before = structuredClone(seed.bundle);

      expect(() =>
        applyStudioOpsBatch(seed, { ops: [{ op: 'upsert_tokens', ...tokens }] }),
      ).toThrow(
        expect.objectContaining({
          message: expect.stringContaining(`'${path}' is already occupied`),
        }),
      );
      expect(seed.bundle).toEqual(before);

      const { bundle } = applyStudioOpsBatch(seed, {
        ops: [{ op: 'upsert_tokens', ...tokens, ...alternate }],
      });
      expect(bundle.files[path]).toEqual(asset);
      expect(bundle.files[Object.values(alternate)[0]!]).toMatchObject(
        tokens.styles
          ? { type: 'styleSet', ...tokens }
          : { type: 'constant', data: tokens.constants },
      );
    },
  );

  it('detects imported path aliases before allocating a token file', () => {
    const seed = seedHome();
    delete seed.bundle.files['styles/hub.json'];
    seed.bundle.files['styles/./hub.json'] = {
      type: 'viewTemplate',
      id: 'badge',
      node: { type: 'label' },
    };
    const root = seed.bundle.files['root.json'] as TestManifest;
    if (!root.assets.includes('styles/hub.json')) root.assets.push('styles/hub.json');
    expect(() =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'upsert_tokens', styles: { 'hub.card': {} } }] }),
    ).toThrow(/'styles\/\.\/hub\.json' is already occupied/);
  });

  it.each([{ styles: null }, { styles: [] }, { styles: '${constant.appearance}' }])(
    'rejects incremental edits to a non-object named style table (%j)',
    ({ styles }) => {
      const seed = seedHome();
      const styleFile = 'styles/hub.json';
      seed.bundle.files[styleFile] = { type: 'styleSet', styles };
      const before = structuredClone(seed.bundle);
      expect(() =>
        applyStudioOpsBatch(seed, {
          ops: [
            { op: 'upsert_tokens', constants: { accent: '#224466' }, styles: { 'hub.new': {} } },
          ],
        }),
      ).toThrow(/cannot incrementally edit 'styles\/hub\.json'/i);
      expect(seed.bundle).toEqual(before);
      expect(
        applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets', targets: ['styles'] }] })
          .bundle.files[styleFile],
      ).toEqual(before.files[styleFile]);
    },
  );

  it('reserves actions from overlapping variants even if only one loads at the edit resolution', () => {
    const seed = seedHome();
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    const button: JsonUiNode = {
      type: 'button',
      id: 'next',
      events: [{ type: 'clicked', action: 'next_page' }],
    };
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} <= 400)}',
        assets: [{ type: 'viewScreen', id: 'compact', children: [button] }],
      },
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'viewScreen', id: 'wide', children: [] }],
      },
    ];
    // Only wide loads at 480px. Both registrations load at the 400px boundary.
    const { bundle, meta } = applyStudioOpsBatch(seed, {
      ops: [{ op: 'upsert_screen', screenId: 'wide', children: [button] }],
    });
    expect(
      resolveStudioAsset(bundle, 'viewScreen', 'wide', meta.canvasResolution)?.asset,
    ).toMatchObject({
      children: [{ events: [{ action: 'next_page_2' }] }],
    });
  });

  it('remaps keyboard targets when replacing a text input and clears incompatible targets', () => {
    const seed = seedHome([
      {
        op: 'insert_nodes',
        nodes: [
          {
            id: 'form',
            type: 'container',
            children: [
              { id: 'entry', type: 'textInput' },
              { id: 'alternate', type: 'textInput' },
            ],
          },
          {
            id: 'absolute',
            type: 'keyboard',
            keyboardProps: { targetTextInput: '/home/form/entry' },
          },
          { id: 'relative', type: 'keyboard', keyboardProps: { targetTextInput: 'form.entry' } },
          {
            id: 'view',
            type: 'keyboard',
            keyboardProps: { targetTextInput: '${view.form.entry}' },
          },
          { id: 'other', type: 'keyboard', keyboardProps: { targetTextInput: 'form.alternate' } },
        ],
      },
    ]);
    const target = (bundle: JsonUiPackageBundle, id: string) =>
      findNodeInBundle(bundle, `/home/${id}`)?.keyboardProps?.targetTextInput;
    const renamed = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'replace_node',
          targetPath: '/home/form/entry',
          node: { id: 'new_entry', type: 'textInput' },
        },
      ],
    });
    expect(findNodeInBundle(renamed.bundle, '/home/form/new_entry')?.type).toBe('textInput');
    expect(findNodeInBundle(renamed.bundle, '/home/form/entry')).toBeNull();
    expect(target(renamed.bundle, 'absolute')).toBe('/home/form/new_entry');
    expect(target(renamed.bundle, 'relative')).toBe('form.new_entry');
    expect(target(renamed.bundle, 'view')).toBe('${view.form.new_entry}');

    const replaced = applyStudioOpsBatch(renamed, {
      ops: [
        {
          op: 'replace_node',
          targetPath: '/home/form/new_entry',
          node: { type: 'label', text: 'Read only' },
        },
      ],
    });
    expect(findNodeInBundle(replaced.bundle, '/home/form/new_entry')?.type).toBe('label');
    for (const id of ['absolute', 'relative', 'view']) {
      expect(target(replaced.bundle, id)).toBeUndefined();
    }
    expect(target(replaced.bundle, 'other')).toBe('form.alternate');
  });

  it('retargets keyboard and event references when move_node reparents a text input', () => {
    const oldPath = '/home/form/entry';
    const newPath = '/home/destination/entry_2';
    const seed = seedHome([
      {
        op: 'insert_nodes',
        nodes: [
          { type: 'container', id: 'form', children: [{ type: 'textInput', id: 'entry' }] },
          {
            type: 'container',
            id: 'destination',
            layout: { type: 'flex', flexFlow: 'row' },
            children: [{ type: 'textInput', id: 'entry' }],
          },
          { type: 'keyboard', id: 'keys', keyboardProps: { targetTextInput: oldPath } },
          {
            type: 'keyboard',
            id: 'relative',
            keyboardProps: { targetTextInput: '${view.form.entry}' },
          },
          {
            type: 'button',
            id: 'clear',
            events: [
              {
                type: 'clicked',
                effects: [
                  { type: 'setProperty', target: oldPath, field: 'textInputProps.text', value: '' },
                  {
                    type: 'setProperties',
                    updates: [{ target: oldPath, field: 'commonProps.disabled', value: false }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const moved = applyStudioOpsBatch(seed, {
      ops: [{ op: 'move_node', path: oldPath, targetPath: '/home/destination' }],
    });
    expect(moved.selectedPaths).toEqual([newPath]);
    expect(findNodeInBundle(moved.bundle, oldPath)).toBeNull();
    expect(findNodeInBundle(moved.bundle, '/home/keys')?.keyboardProps?.targetTextInput).toBe(
      newPath,
    );
    expect(findNodeInBundle(moved.bundle, '/home/relative')?.keyboardProps?.targetTextInput).toBe(
      '${view.destination.entry_2}',
    );
    expect(findNodeInBundle(moved.bundle, '/home/clear')?.events?.[0].effects).toMatchObject([
      { target: newPath },
      { updates: [{ target: newPath }] },
    ]);
  });

  it('guards global screen and template registration against resolved IDs in inactive variants', () => {
    const seed = seedHome();
    const { bundle } = seed;
    const root = bundle.files['root.json'] as TestManifest;
    bundle.files['screens/wide-settings.json'] = { type: 'viewScreen', id: '${constant.widePage}' };
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 600)}',
        assets: [
          { type: 'constant', data: { widePage: 'settings', wideTemplate: 'status_tile' } },
          './screens/wide-settings.json',
          { type: 'viewTemplate', id: '${constant.wideTemplate}', node: { type: 'container' } },
        ],
      },
    ];
    const screen = (screenId: string): StudioAgentOp => ({
      op: 'upsert_screen',
      screenId,
      activate: false,
    });
    const template = (templateId: string): StudioAgentOp => ({
      op: 'upsert_template',
      templateId,
      node: { type: 'container' },
    });
    for (const operation of [
      screen('settings'),
      screen('status_tile'),
      template('status_tile'),
      template('settings'),
    ]) {
      expect(() => applyStudioOpsBatch(seed, { ops: [operation] })).toThrow(
        /same top-level ID in variant 1/,
      );
    }
    // Adopting an existing file also makes it global.
    bundle.files['screens/unregistered.json'] = { type: 'viewScreen', id: 'settings' };
    expect(() => applyStudioOpsBatch(seed, { ops: [screen('settings')] })).toThrow(
      /same top-level ID/,
    );

    const wide = { ...seed.meta.canvasResolution, width: 720 };
    const edited = applyStudioOpsBatch(
      { ...seed, meta: { ...seed.meta, canvasResolution: wide } },
      {
        ops: [screen('settings'), template('status_tile'), screen('about')],
      },
    );
    expect(edited.bundle.files['screens/wide-settings.json']).toMatchObject({
      id: '${constant.widePage}',
    });
    expect((edited.bundle.files['root.json'] as TestManifest).variants[0].assets).toContainEqual(
      expect.objectContaining({ id: '${constant.wideTemplate}' }),
    );
    expect(
      resolveStudioAsset(edited.bundle, 'viewScreen', 'about', seed.meta.canvasResolution),
    ).toBeDefined();
  });

  it('renames shared widget routes in both variants and preserves each destination', () => {
    const seed = seedHome([
      {
        op: 'insert_nodes',
        nodes: [{ type: 'button', id: 'go', events: [{ type: 'clicked', action: 'go' }] }],
      },
    ]);
    const { bundle } = seed;
    const root = bundle.files['root.json'] as TestManifest;
    root.assets = root.assets.filter((entry) => entry !== 'flows/main.json');
    root.variants = ['narrow', 'wide'].map((id) => {
      const to = `${id}_destination`;
      return {
        when: id === 'narrow' ? '${expr(${env.widthPx} < 600)}' : '${expr(${env.widthPx} >= 600)}',
        assets: [
          { type: 'viewScreen', id: to },
          {
            type: 'screenFlow',
            id,
            initial: 'home',
            screens: ['home', to],
            transitions: [{ from: ['home'], action: 'go', to }],
          },
        ],
      };
    });
    const narrow = seed.meta.canvasResolution;
    const wide = { ...narrow, width: 720 };
    const rewire = () =>
      applyStudioOpsBatch(
        { ...seed, meta: { ...seed.meta, canvasResolution: wide } },
        {
          ops: [
            {
              op: 'wire_flow',
              sourcePath: '/home/go',
              action: 'go_new',
              targetScreenId: 'wide_destination',
            },
          ],
        },
      ).bundle;
    const updated = rewire();
    expect(findNodeInBundle(updated, '/home/go')?.events).toEqual([
      { type: 'clicked', action: 'go_new' },
    ]);
    expect(listScreenFlowsInBundle(updated, narrow)[0].flow.transitions).toEqual([
      { from: ['home'], action: 'go_new', to: 'narrow_destination' },
    ]);
    expect(listScreenFlowsInBundle(updated, wide)[0].flow.transitions).toEqual([
      { from: ['home'], action: 'go_new', to: 'wide_destination' },
    ]);
    const sibling = root.variants[0].assets[1] as JsonUiScreenFlow;
    sibling.transitions!.push({ from: ['home'], action: 'go_new', to: 'home' });
    expect(rewire).toThrow(/Cannot rename.*safely in screenFlow 'narrow'/);
    expect(findNodeInBundle(bundle, '/home/go')?.events).toEqual([
      { type: 'clicked', action: 'go' },
    ]);
  });

  it.each(['detail', 'cards'] as const)(
    'wires the %s skeleton to the active variant home',
    (skeleton) => {
      const { bundle, meta } = seedHome();
      const root = bundle.files['root.json'] as TestManifest;
      root.assets = root.assets.filter(
        (entry) => entry !== 'screens/home.json' && entry !== 'flows/main.json',
      );
      root.variants = [
        {
          when: '${expr(false)}',
          assets: [
            { type: 'viewScreen', id: 'other' },
            { type: 'screenFlow', id: 'other_flow', screens: ['other'], initial: 'other' },
          ],
        },
        {
          when: '${expr(true)}',
          assets: [
            { type: 'constant', data: { homePage: 'home' } },
            {
              ...(bundle.files['screens/home.json'] as JsonUiScreenAsset),
              id: '${constant.homePage}',
            },
            {
              ...(bundle.files['flows/main.json'] as JsonUiScreenFlow),
              initial: '${constant.homePage}',
            },
          ],
        },
      ];
      const created = createScreenFromSkeletonInBundle(bundle, skeleton, meta.canvasResolution);
      const button = findNodeInBundle(
        created.bundle,
        `/${created.screenId}/page_header/back_home_btn`,
      );
      const action = button?.events?.[0]?.action;
      expect(action).toBeTruthy();
      expect(
        listScreenFlowsInBundle(created.bundle, meta.canvasResolution)[0].flow.transitions,
      ).toContainEqual({
        from: [created.screenId],
        action,
        to: 'home',
      });
    },
  );

  it('merges imported named style aliases using SDK precedence and retains unpatched fields', () => {
    const seed = seedHome();
    const styleFile = 'styles/imported.json';
    seed.bundle.files[styleFile] = {
      type: 'styleSet',
      styles: {
        'fixture.control': {
          bgColor: '#334455',
          stateStyles: { pressed: { padding: 2 } },
          state_styles: { pressed: { bgColor: '#222222', radius: 6 }, focused: { borderWidth: 1 } },
          partStyles: { knob: { bgColor: '#999999' } },
          part_styles: {
            indicator: {
              bgColor: '#333333',
              state_styles: { checked: { bgColor: '#444444', radius: 3 } },
            },
            knob: { style: { radius: 7 }, state_styles: { pressed: { bgColor: '#555555' } } },
          },
        },
      },
    };
    const result = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'upsert_tokens',
          styleFile,
          styles: {
            'fixture.control': {
              stateStyles: { pressed: { bgColor: '#AA0000' } },
              partStyles: { indicator: { stateStyles: { checked: { bgColor: '#00AA00' } } } },
            },
          },
        },
      ],
    });
    expect(result.bundle.files[styleFile]).toEqual({
      type: 'styleSet',
      styles: {
        'fixture.control': {
          bgColor: '#334455',
          stateStyles: { pressed: { bgColor: '#AA0000', radius: 6 }, focused: { borderWidth: 1 } },
          partStyles: {
            indicator: {
              style: { bgColor: '#333333' },
              stateStyles: { checked: { bgColor: '#00AA00', radius: 3 } },
            },
            knob: { style: { radius: 7 }, stateStyles: { pressed: { bgColor: '#555555' } } },
          },
        },
      },
    });
  });

  it('cleans stale sizes only where the constant-ID master is the same registered definition', () => {
    const seed = seedHome();
    const { bundle } = seed;
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.unshift({ type: 'constant', data: { templateName: 'tile' } });
    const instance = (id: string, width: number, templateId = 'tile'): JsonUiNode => ({
      id,
      type: 'templateRef',
      templateId,
      overrides: { '.': { placement: { mode: 'absolute', x: 10, width } } },
    });
    const screen = (id: string, children: JsonUiNode[]): JsonUiScreenAsset => ({
      type: 'viewScreen',
      id,
      children,
    });
    const master = (width: number) => ({
      type: 'viewTemplate',
      id: '${constant.templateName}',
      node: { type: 'container', placement: { mode: 'flow', width, height: 32 } },
    });
    bundle.files['templates/wide.json'] = master(60);
    bundle.files['screens/home.json'] = screen('home', [instance('shared', 60)]);
    root.variants = [
      {
        when: '${expr(${env.widthPx} < 600)}',
        assets: [master(80), screen('narrow', [instance('kept', 60)])],
      },
      {
        when: '${expr(${env.widthPx} >= 600)}',
        assets: [
          './templates/wide.json',
          screen('wide', [
            instance('stale', 60, '${constant.templateName}'),
            instance('custom', 90),
          ]),
        ],
      },
    ];
    const wide = { ...seed.meta.canvasResolution, width: 720 };
    const result = applyStudioOpsBatch(
      { ...seed, meta: { ...seed.meta, canvasResolution: wide } },
      {
        ops: [{ op: 'patch_template_master', templateId: 'tile', placement: { width: 100 } }],
      },
    );
    expect(result.bundle.files['templates/wide.json']).toMatchObject({
      id: '${constant.templateName}',
      node: { placement: { width: 100 } },
    });
    const children = resolveStudioAsset(result.bundle, 'viewScreen', 'wide', wide)?.asset.children;
    expect(children?.[0].overrides?.['.']?.placement).toEqual({ mode: 'absolute', x: 10 });
    expect(children?.[1].overrides?.['.']?.placement).toMatchObject({ width: 90 });
    expect(result.bundle.files['screens/home.json']).toEqual(bundle.files['screens/home.json']);
    expect((result.bundle.files['root.json'] as TestManifest).variants[0]).toEqual(
      root.variants[0],
    );
  });

  it('reads constant-backed inline flow arrays and tolerates unsupported values', () => {
    const { bundle, meta } = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
    ]);
    const root = bundle.files['root.json'] as TestManifest;
    const routes = [{ from: ['home'], action: 'open', to: 'detail' }];
    const data: Record<string, unknown> = { screens: ['home', 'detail'], routes };
    const flow = {
      type: 'screenFlow',
      id: 'main',
      initial: 'home',
      screens: '${constant.screens}',
      transitions: '${constant.routes}',
    };
    root.assets = [
      { type: 'constant', data },
      ...root.assets.map((entry) => (entry === 'flows/main.json' ? flow : entry)),
    ];
    delete bundle.files['flows/main.json'];

    expect(listScreenFlowsInBundle(bundle, meta.canvasResolution)[0].flow).toMatchObject({
      screens: ['home', 'detail'],
      transitions: routes,
    });
    expect(analyzeInteractionCompleteness(bundle).unreachableScreens).toEqual([]);
    expect(diagnoseBundleCompatibility(bundle)).toEqual([]);
    const updated = updateScreenFlowInitial(bundle, 'main', 'detail', meta.canvasResolution);
    expect((updated.files['root.json'] as TestManifest).assets).toContainEqual({
      ...flow,
      initial: 'detail',
    });

    for (const invalid of [undefined, null, { unexpected: true }, '${constant.missing}', [null]]) {
      data.screens = data.routes = invalid;
      expect(analyzeInteractionCompleteness(bundle).orphanedTransitions).toEqual([]);
      expect(() => diagnoseBundleCompatibility(bundle)).not.toThrow();
      expect(cleanupOrphanedFlowTransitions(bundle).bundle).toBe(bundle);
    }
  });

  it('keeps unresolved triggers and resolved shared actions when pruning after node deletion', () => {
    const { bundle } = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
    const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
    home.children = [
      { type: 'button', id: 'gone', events: [{ type: 'clicked', action: 'go' }] },
      {
        type: 'button',
        id: 'keep',
        events: [{ type: 'clicked', action: '${constant.actions.go}' }],
      },
    ];
    const detail = bundle.files['screens/detail.json'] as JsonUiScreenAsset;
    detail.children = [
      {
        type: 'button',
        id: 'unknown',
        events: [{ type: 'clicked', action: '${constant.actions.missing}' }],
      },
    ];
    const root = bundle.files['root.json'] as TestManifest;
    const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
    flow.transitions = [
      { from: ['home'], action: 'go', to: 'detail' },
      { from: ['home'], action: 'app_code', to: 'detail' },
      { from: ['detail'], action: '${constant.actions.missing}', to: 'home' },
      { from: ['detail'], action: 'unresolved_source', to: 'home' },
    ];
    root.assets = [
      { type: 'constant', data: { actions: { go: 'go' } } },
      ...root.assets.map((entry) => (entry === 'flows/main.json' ? flow : entry)),
    ];
    delete bundle.files['flows/main.json'];

    const deleted = deleteNodesFromBundle(bundle, ['/home/gone']);
    expect(cleanupOrphanedFlowTransitions(deleted, undefined, bundle).bundle).toBe(deleted);
    const cleaned = cleanupOrphanedFlowTransitions(deleted);
    expect(cleaned.removedCount).toBe(1);
    expect(listScreenFlowsInBundle(cleaned.bundle)[0].flow.transitions).toEqual(
      flow.transitions.filter(({ action }) => action !== 'app_code'),
    );

    detail.children.push({
      type: 'button',
      id: 'shared',
      events: [{ type: 'clicked', action: '${constant.actions.go}' }],
    });
    const withoutHomeEmitters = deleteNodesFromBundle(bundle, ['/home/gone', '/home/keep']);
    expect(cleanupOrphanedFlowTransitions(withoutHomeEmitters, undefined, bundle).bundle).toBe(
      withoutHomeEmitters,
    );
  });

  it.each(['file', 'inline', 'variant'])(
    'keeps navigation emitted by a %s interactionTemplate during orphan cleanup',
    (registration) => {
      const seed = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const constants = {
        type: 'constant',
        data: { interaction: 'open_detail', refs: ['open_detail'], action: 'open' },
      };
      const interaction = {
        type: 'interactionTemplate',
        id: '${constant.interaction}',
        events: [{ type: 'clicked', action: '${constant.action}' }],
      };
      const home = files['screens/home.json'] as JsonUiScreenAsset;
      home.children = [
        {
          type: 'button',
          id: 'open',
          interactionRefs:
            registration === 'inline' ? '${constant.refs}' : ['${constant.interaction}'],
        },
      ];
      if (registration === 'file') {
        files['interactions/open.json'] = interaction;
        manifest.assets.push(constants, 'interactions/open.json');
      } else if (registration === 'inline') {
        manifest.assets.push(constants, interaction);
      } else {
        manifest.variants = [
          { when: '${expr(${env.widthPx} >= 400)}', assets: [constants, interaction] },
        ];
        const homeIndex = manifest.assets.indexOf('screens/home.json');
        manifest.variants[0].assets.push(...manifest.assets.splice(homeIndex, 1));
      }
      const flow = files['flows/main.json'] as JsonUiScreenFlow;
      flow.transitions = [
        { from: ['home'], action: 'open', to: 'detail' },
        { from: ['home'], action: 'orphan', to: 'detail' },
      ];
      if (registration === 'variant') {
        manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
        manifest.variants[0].assets.push('flows/main.json');
      }

      const repaired = applyStudioOpsBatch(seed, {
        ops: [{ op: 'auto_repair', fixes: ['orphan_flows'] }],
      });
      expect(repaired.bundle.files['flows/main.json']).toMatchObject({
        transitions: [flow.transitions[0]],
      });
    },
  );

  it('keeps transitions from a screen whose interaction template reference is unresolved', () => {
    const { bundle } = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
    const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
    const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
    flow.transitions = [
      { from: ['home'], action: 'may_open', to: 'detail' },
      { from: ['detail'], action: 'orphan', to: 'home' },
    ];
    for (const interactionRefs of ['${constant.refs}', ['${constant.missing}'], ['missing']]) {
      home.children = [{ type: 'button', id: 'open', interactionRefs }];
      const cleaned = cleanupOrphanedFlowTransitions(bundle);
      expect(cleaned.removedCount).toBe(1);
      expect(cleaned.bundle.files['flows/main.json']).toMatchObject({
        transitions: [flow.transitions[0]],
      });
    }
  });

  it.each([
    { target: 'node', field: 'interaction_refs' },
    { target: 'root override', field: 'interaction_refs' },
    { target: 'descendant override', field: 'interaction_refs' },
    { target: 'descendant override', field: 'interactionRefs' },
  ])('keeps interactionTemplate routes through $field on a $target', ({ target, field }) => {
    const seed = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    // An exact key keeps precedence over a stale alias on an imported override.
    const refs = {
      ...(field === 'interactionRefs' ? { interaction_refs: ['obsolete_template'] } : {}),
      [field]: '${constant.refs}',
    };
    const opener = { type: 'button', id: 'open' } as const;
    manifest.assets.unshift(
      { type: 'constant', data: { refs: ['navigate'] } },
      { type: 'interactionTemplate', id: 'navigate', events: [{ type: 'clicked', action: 'go' }] },
      { type: 'viewTemplate', id: 'opener', node: { type: 'button' } },
      { type: 'viewTemplate', id: 'card', node: { type: 'container', children: [opener] } },
    );
    (files['screens/home.json'] as JsonUiScreenAsset).children = [
      target === 'node'
        ? { ...opener, ...refs }
        : {
            type: 'templateRef',
            id: 'instance',
            templateId: target === 'root override' ? 'opener' : 'card',
            overrides: { [target === 'root override' ? '.' : 'open']: refs },
          },
    ];
    const go = { from: ['home'], action: 'go', to: 'detail' };
    const flow = files['flows/main.json'] as JsonUiScreenFlow;
    flow.transitions = [go, { ...go, action: 'orphan' }];
    const result = applyStudioOpsBatch(seed, {
      ops: [{ op: 'auto_repair', fixes: ['orphan_flows'] }],
    });
    expect((result.bundle.files['flows/main.json'] as JsonUiScreenFlow).transitions).toEqual([go]);
  });

  it('checks resolved template IDs in every scope that loads the screen', () => {
    const seed = seedHome([
      { op: 'upsert_template', templateId: 'card', node: { type: 'container' } },
    ]);
    const root = seed.bundle.files['root.json'] as TestManifest;
    const template = seed.bundle.files['templates/card.json'] as { id: string };
    template.id = '${constant.ids.template}';
    const ids = (id: string) => ({ type: 'constant', data: { ids: { template: id } } });
    root.assets.unshift(ids('card'));
    expect(
      listResolvedStudioAssets(seed.bundle, 'viewTemplate', seed.meta.canvasResolution)[0].asset.id,
    ).toBe('card');
    const instantiate = () =>
      applyStudioOpsBatch(seed, {
        ops: [{ op: 'instantiate_template', templateId: 'card', parentPath: '/home', id: 'card' }],
      });

    expect(findNodeInBundle(instantiate().bundle, '/home/card')).toMatchObject({
      type: 'templateRef',
      templateId: 'card',
    });
    root.variants = [{ when: '${expr(${env.widthPx} < 400)}', assets: [ids('compact_card')] }];
    expect(instantiate).toThrow(/Template 'card' is unavailable in variant 1/);
  });

  it('replaces colors in template instance slots with both screen and project scope', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      {
        op: 'upsert_template',
        templateId: 'card',
        node: { type: 'container', children: [{ type: 'slot', id: 'content' }] },
      },
    ]);
    const fromColor = '#112233';
    const toColor = '#445566';
    const instance: JsonUiNode = {
      type: 'templateRef',
      id: 'card',
      templateId: 'card',
      slots: {
        content: [
          {
            type: 'container',
            id: 'body',
            children: [{ type: 'label', id: 'title', style: { textColor: fromColor } }],
          },
        ],
      },
    };
    for (const screenId of ['home', 'detail']) {
      const screen = seed.bundle.files[`screens/${screenId}.json`] as JsonUiScreenAsset;
      screen.children = [structuredClone(instance)];
    }
    const color = (bundle: JsonUiPackageBundle, screenId: string) =>
      findNodeInBundle(bundle, `/${screenId}/card`)?.slots?.content[0].children?.[0].style
        ?.textColor;
    const scoped = applyStudioOpsBatch(seed, {
      ops: [{ op: 'batch_replace_color', fromColor, toColor, scopeScreenId: 'home' }],
    });
    expect(color(scoped.bundle, 'home')).toBe(toColor);
    expect(color(scoped.bundle, 'detail')).toBe(fromColor);

    const global = applyStudioOpsBatch(seed, {
      ops: [{ op: 'batch_replace_color', fromColor, toColor }],
    });
    expect(color(global.bundle, 'home')).toBe(toColor);
    expect(color(global.bundle, 'detail')).toBe(toColor);
  });

  it('keeps each omitted canvas dimension when renaming or resizing a non-square project', () => {
    const seed = seedHome([{ op: 'set_canvas_spec', width: 320, height: 460, density: 2 }]);
    const edit = (op: StudioAgentOp) => applyStudioOpsBatch(seed, { ops: [op] });
    expect(edit({ op: 'set_canvas_spec', projectName: 'Renamed' })).toMatchObject({
      projectName: 'Renamed',
      resolutionChanged: false,
      activeScreenId: 'home',
      meta: { canvasResolution: { width: 320, height: 460, density: 2 } },
    });
    expect(edit({ op: 'set_canvas_spec', width: 360 }).meta.canvasResolution).toEqual({
      width: 360,
      height: 460,
      density: 2,
    });
    expect(edit({ op: 'set_canvas_spec', height: 420 }).meta.canvasResolution).toEqual({
      width: 320,
      height: 420,
      density: 2,
    });
    for (const dimension of ['width', 'height'] as const) {
      for (const invalid of [0, -1, 320.1, 2049, NaN, Infinity, null, '320']) {
        expect(() => edit({ op: 'set_canvas_spec', [dimension]: invalid })).toThrow(
          new RegExp(`${dimension} must be an integer`),
        );
      }
    }
  });

  it('checks every registration of a constant-ID screenFlow before wiring or setting its initial screen', () => {
    const { bundle, meta } = seedHome([
      { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open' }] },
    ]);
    const manifest = bundle.files['root.json'] as TestManifest;
    const flowPath = 'flows/main.json';
    const flow = bundle.files[flowPath] as JsonUiScreenFlow;
    flow.id = '${constant.ids.flow}';
    manifest.assets.unshift({ type: 'constant', data: { ids: { flow: 'main' } } });
    manifest.assets = manifest.assets.filter((path) => path !== flowPath);
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [flowPath, { type: 'viewScreen', id: 'narrow', children: [] }],
      },
      { when: '${expr(${env.widthPx} >= 400)}', assets: ['./flows/main.json'] },
    ];
    const narrow = { ...meta.canvasResolution, width: 320 };
    const wire = () =>
      wireWidgetNavigateToScreen(bundle, '/home/open', 'narrow', { resolution: narrow });
    const setInitial = () => updateScreenFlowInitial(bundle, 'main', 'narrow', narrow);
    const before = structuredClone(bundle);
    expect(wire).toThrow(/no screenFlow scope/);
    expect(setInitial).toThrow(/narrow.*not registered in variant 2/);
    expect(bundle).toEqual(before);

    manifest.variants[1].assets = [];
    expect(wire().bundle.files[flowPath]).toMatchObject({
      id: '${constant.ids.flow}',
      screens: ['home', 'narrow'],
      transitions: [{ from: ['home'], to: 'narrow' }],
    });
    expect(setInitial().files[flowPath]).toMatchObject({
      id: '${constant.ids.flow}',
      initial: 'narrow',
      screens: ['home', 'narrow'],
    });
    manifest.variants[0].assets.shift();
    expect(() => updateScreenFlowInitial(bundle, flow.id, 'home')).toThrow(/no registered scope/);
  });

  it.each(['initial', 'screens', 'from', 'to'] as const)(
    'blocks a screen rename or delete when a variant flow uses a constant-backed %s reference',
    (field) => {
      const { bundle, meta } = seedHome([
        { op: 'upsert_screen', screenId: 'spare', activate: false },
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const screen = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
      const homeRef = '${constant.ids.home}';
      const alias = '${constant.ids.alias}';
      screen.id = homeRef;
      manifest.assets.unshift({ type: 'constant', data: { ids: { home: 'home' } } });
      manifest.assets = manifest.assets.filter((path) => path !== 'flows/main.json');
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [{ type: 'constant', data: { ids: { alias: homeRef } } }, './flows/main.json'],
        },
      ];
      flow.initial = field === 'initial' ? alias : 'home';
      flow.screens = [field === 'screens' ? alias : 'home', 'spare'];
      flow.transitions = [
        {
          from: [field === 'from' ? alias : 'home'],
          action: 'go',
          to: field === 'to' ? alias : 'home',
        },
      ];
      const before = structuredClone(bundle);
      expect(renameScreenInBundle(bundle, 'home', 'renamed', meta.canvasResolution)).toMatchObject({
        bundle: before,
        error: expect.stringMatching(/screenFlow 'main'.*constant.ids.alias/),
      });
      expect(deleteScreenFromBundle(bundle, 'home', meta.canvasResolution)).toMatchObject({
        bundle: before,
        removedTransitionsCount: 0,
        error: expect.stringMatching(/screenFlow 'main'.*constant.ids.alias/),
      });
      expect(bundle).toEqual(before);

      flow.initial = 'home';
      flow.screens = ['home', 'spare'];
      flow.transitions = [{ from: ['home', 'spare'], action: 'go', to: 'home' }];
      expect(
        renameScreenInBundle(bundle, 'home', 'renamed', meta.canvasResolution).bundle.files[
          'flows/main.json'
        ],
      ).toMatchObject({
        initial: 'renamed',
        screens: ['renamed', 'spare'],
        transitions: [{ from: ['renamed', 'spare'], to: 'renamed' }],
      });
      expect(deleteScreenFromBundle(bundle, 'home', meta.canvasResolution)).toMatchObject({
        bundle: {
          files: { 'flows/main.json': { initial: 'spare', screens: ['spare'], transitions: [] } },
        },
        removedTransitionsCount: 1,
      });
    },
  );

  it.each(['screen member', 'transition entry', 'transition array'] as const)(
    'blocks page edits when a constant-backed %s reaches the page only in overlapping variants',
    (field) => {
      const { bundle, meta } = seedHome([
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        { op: 'upsert_screen', screenId: 'spare', activate: false },
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const flowPath = 'flows/main.json';
      const route = { from: ['spare'], action: 'go', to: 'detail' };
      const overlappingRoute = { ...route, to: 'home' };
      manifest.assets = manifest.assets.filter((entry) => entry !== flowPath);
      manifest.assets.unshift({
        type: 'constant',
        data: { member: 'detail', route, routes: [route] },
      });
      manifest.variants = [
        { id: 'flow', when: '${expr(${env.widthPx} >= 600)}', assets: [flowPath] },
        {
          id: 'override',
          when: '${expr(${env.heightPx} >= 600)}',
          assets: [
            {
              type: 'constant',
              data: { member: 'home', route: overlappingRoute, routes: [overlappingRoute] },
            },
          ],
        },
      ];
      bundle.files[flowPath] = {
        type: 'screenFlow',
        id: 'main',
        initial: 'spare',
        screens:
          field === 'screen member' ? ['spare', '${constant.member}'] : ['spare', 'detail', 'home'],
        transitions:
          field === 'transition array'
            ? '${constant.routes}'
            : field === 'transition entry'
              ? ['${constant.route}']
              : [],
      };
      const overlap = listScreenFlowsInBundle(bundle, { width: 640, height: 640, density: 1 })[0]
        .flow;
      if (field === 'screen member') expect(overlap.screens).toContain('home');
      else expect(overlap.transitions).toMatchObject([{ to: 'home' }]);
      const rename = () => renameScreenInBundle(bundle, 'home', 'new_home', meta.canvasResolution);
      const remove = () => deleteScreenFromBundle(bundle, 'home', meta.canvasResolution);
      const before = structuredClone(bundle);
      for (const result of [rename(), remove()]) {
        expect(result).toMatchObject({
          error: expect.stringMatching(/screenFlow 'main'.*variant flow \+ variant override/),
          bundle: before,
        });
      }
      expect(bundle).toEqual(before);
      manifest.variants[1].when = '${expr(${env.widthPx} < 600)}';
      expect(rename()).toMatchObject({ newScreenId: 'new_home' });
      expect(remove().error).toBeUndefined();
    },
  );

  it.each([
    [
      'commonProps',
      'common_props',
      'container',
      { hidden: false, angle: 27 },
      { hidden: true },
      { hidden: true, angle: 27 },
    ],
    [
      'labelProps',
      'label_props',
      'label',
      { text: 'legacy', extra: 17 },
      { text: 'updated' },
      { text: 'updated', extra: 17 },
    ],
    [
      'buttonProps',
      'button_props',
      'button',
      { mode: 'legacy', extra: true },
      { mode: 'new' },
      { mode: 'new', extra: true },
    ],
    [
      'imageProps',
      'image_props',
      'image',
      { src: '${image.logo}', innerAlign: 'topLeft' },
      { recolorOpacity: 30 },
      { src: '${image.logo}', innerAlign: 'topLeft', recolorOpacity: 30 },
    ],
    [
      'rangeProps',
      'range_props',
      'slider',
      { min: 1, max: 80, value: 20 },
      { value: 40 },
      { min: 1, max: 80, value: 40 },
    ],
    [
      'toggleProps',
      'toggle_props',
      'switch',
      { checked: false, extra: 18 },
      { checked: true },
      { checked: true, extra: 18 },
    ],
    [
      'dropdownProps',
      'dropdown_props',
      'dropdown',
      { options: ['a', 'b'], selected_index: 0, selectedIndex: 1 },
      { selectedIndex: 1 },
      { options: ['a', 'b'], selectedIndex: 1 },
    ],
    [
      'textInputProps',
      'text_input_props',
      'textInput',
      { placeholder: 'legacy', max_length: 25 },
      { maxLength: 10 },
      { placeholder: 'legacy', maxLength: 10 },
    ],
    [
      'keyboardProps',
      'keyboard_props',
      'keyboard',
      { mode: 'number', popovers: false },
      { popovers: true },
      { mode: 'number', popovers: true },
    ],
    ['styleRefs', 'style_refs', 'container', ['local.old'], ['local.new'], ['local.new']],
    ['interactionRefs', 'interaction_refs', 'container', ['old'], ['new'], ['new']],
  ] as const)(
    'merges patch_nodes %s with the active alias and writes one canonical spelling',
    (field, alias, type, authored, patch, expected) => {
      const seed = seedHome();
      const screen = seed.bundle.files['screens/home.json'] as JsonUiScreenAsset;
      (screen.node ?? screen).children = [
        { type, id: 'widget', [field]: { shadowed: true }, [alias]: authored },
      ];
      const updated = applyStudioOpsBatch(seed, {
        ops: [{ op: 'patch_nodes', targets: ['/home/widget'], [field]: patch } as StudioAgentOp],
      });
      const node = findNodeInBundle(updated.bundle, '/home/widget')!;
      expect(node[field]).toEqual(expected);
      expect(Object.hasOwn(node, alias)).toBe(false);
    },
  );

  it('retains effective flat properties when partially editing a wrapped legacy style', () => {
    const seed = seedHome();
    const styleFile = 'styles/legacy.json';
    seed.bundle.files[styleFile] = {
      type: 'styleSet',
      styles: {
        'fixture.card': {
          bgColor: '#174873',
          padding: 19,
          style: { bg_color: '#FF0000', padding: 2, borderWidth: 3 },
        },
      },
    };
    (seed.bundle.files['root.json'] as TestManifest).assets.push(styleFile);
    const updated = applyStudioOpsBatch(seed, {
      ops: [{ op: 'upsert_tokens', styleFile, styles: { 'fixture.card': { radius: 12 } } }],
    });
    expect(updated.bundle.files[styleFile]).toEqual({
      type: 'styleSet',
      styles: { 'fixture.card': { bgColor: '#174873', padding: 19, borderWidth: 3, radius: 12 } },
    });
  });

  it('compares variant strings in SDK order and uses WASM IDs for unresolved screen conditions', () => {
    const seed = seedHome();
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    manifest.variants = [
      ['greater', '"界" > "a"'],
      ['prefix', '"界" < "界a"'],
      ['equal', '"界" <= "界"'],
      ['astral', '"𐀀" >= "\ue000"'],
      ['inactive', '"\ue000" > "𐀀"'],
      ['runtime', '${env.widthPx} >= ${constant.breakpoint}'],
      ['missing', '${env.widthPx} < ${constant.breakpoint}'],
    ].map(([id, condition]) => ({
      when: `\${expr(${condition})}`,
      assets: [
        {
          type: 'viewScreen',
          id,
          children: [{ type: 'label', id: 'title', labelProps: { text: id } }],
        },
      ],
    }));
    const { bundle, meta } = seed;
    const staticIds = ['home', 'greater', 'prefix', 'equal', 'astral'];
    const screenIds = [...staticIds, 'runtime'];
    const listScreens = (loadedAssetIds?: string[]) =>
      listResolvedStudioAssets(bundle, 'viewScreen', meta.canvasResolution, { loadedAssetIds }).map(
        ({ asset }) => asset.id,
      );
    expect(listScreens()).toEqual(staticIds);
    expect(listScreens(screenIds)).toEqual(screenIds);
    const snapshot = {
      ...seed,
      mode: 'design' as const,
      kernelStatus: 'ready',
      frames: [],
      activeScreenId: 'runtime',
      historyIndex: 0,
      historyTotal: 1,
      historyLabel: 'Fixture',
      bindingDocument: { screenIds, styles: {}, nodes: [] },
    };
    expect(
      inspectStudioScreenTree(snapshot, { targetPath: '/runtime/title' }).tree.labelProps,
    ).toEqual({ text: 'runtime' });
    expect(() => inspectStudioScreenTree(snapshot, { screenId: 'missing' })).toThrow(/not found/);
  });

  it.each(['instantiate_template', 'insert_nodes', 'upsert_screen', 'replace_node'] as const)(
    'requires template coverage in every scope before %s',
    (op) => {
      const seed = seedHome([{ op: 'insert_nodes', nodes: [{ type: 'container', id: 'target' }] }]);
      const manifest = seed.bundle.files['root.json'] as TestManifest;
      const template = {
        type: 'viewTemplate',
        id: 'wide_badge',
        node: { type: 'label', labelProps: { text: 'Wide badge' } },
      };
      manifest.variants = [
        { when: '${expr(${env.widthPx} >= 400)}', assets: [template, './screens/home.json'] },
        { when: '${expr(${env.widthPx} < 400)}', assets: ['screens/home.json'] },
      ];
      manifest.assets = manifest.assets.filter((asset) => asset !== 'screens/home.json');
      const ref = { type: 'templateRef', id: 'badge', templateId: 'wide_badge' };
      const nested = { type: 'container', id: 'wrapper', children: [ref] };
      const operations: Record<typeof op, StudioAgentOp> = {
        instantiate_template: {
          op: 'instantiate_template',
          parentPath: '/home',
          id: 'badge',
          templateId: 'wide_badge',
        },
        insert_nodes: { op: 'insert_nodes', parentPath: '/home', nodes: [nested] },
        upsert_screen: { op: 'upsert_screen', screenId: 'home', children: [nested] },
        replace_node: { op: 'replace_node', targetPath: '/home/target', node: nested },
      };
      const before = structuredClone(seed.bundle);
      expect(() => applyStudioOpsBatch(seed, { ops: [operations[op]] })).toThrow(
        /Template 'wide_badge' is unavailable in variant 2 where screen 'home' loads/,
      );
      expect(seed.bundle).toEqual(before);

      manifest.assets.push('screens/home.json');
      const narrow = manifest.variants.pop()!;
      expect(() => applyStudioOpsBatch(seed, { ops: [operations[op]] })).toThrow(
        /Template 'wide_badge' is unavailable in base assets where screen 'home' loads/,
      );
      manifest.variants.push(narrow);
      manifest.assets.pop();
      manifest.variants[1].assets.unshift(structuredClone(template));
      const result = applyStudioOpsBatch(seed, { ops: [operations[op]] });
      const path = op === 'instantiate_template' ? '/home/badge' : '/home/wrapper/badge';
      expect(findNodeInBundle(result.bundle, path)?.templateId).toBe('wide_badge');
    },
  );

  it('rejects deleting the last screen in another variant even with an active fallback', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    const root = files['root.json'] as TestManifest;
    const homePath = 'screens/home.json';
    const wideScreen = { type: 'viewScreen', id: 'wide_only', children: [] };
    root.variants = [
      { when: '${expr(${env.widthPx} >= 400)}', assets: [wideScreen] },
      { when: '${expr(${env.widthPx} < 400)}', assets: [] },
    ];
    const removeHome = () =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'delete_screen', screenId: 'home' }] });
    const before = structuredClone(seed.bundle);
    expect(removeHome).toThrow(/base assets must keep at least one top-level screen/);
    expect(seed.bundle).toEqual(before);

    root.assets = root.assets.filter((asset) => asset !== homePath);
    root.variants[0].assets.push(homePath);
    root.variants[1].assets.push(`./${homePath}`);
    expect(removeHome).toThrow(/variant 2 must keep at least one top-level screen/);

    root.variants[1].assets.push({ ...wideScreen, id: 'narrow_only' });
    const removed = removeHome();
    expect(removed.activeScreenId).toBe('wide_only');
    expect(
      (removed.bundle.files['root.json'] as TestManifest).variants.map(({ assets }) => assets),
    ).toEqual([[wideScreen], [{ ...wideScreen, id: 'narrow_only' }]]);
  });

  it.each([
    [320, 'narrow'],
    [480, 'wide'],
  ])(
    'deletes the base screen when complementary variants cover the canvas at %s px',
    (width, expected) => {
      const seed = seedHome();
      const manifest = seed.bundle.files['root.json'] as TestManifest;
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [{ type: 'viewScreen', id: 'narrow', children: [] }],
        },
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [{ type: 'viewScreen', id: 'wide', children: [] }],
        },
      ];
      seed.meta.canvasResolution.width = width;
      const updated = applyStudioOpsBatch(seed, {
        ops: [{ op: 'delete_screen', screenId: 'home' }],
      });
      expect(updated.activeScreenId).toBe(expected);
      expect(updated.bundle.files).not.toHaveProperty('screens/home.json');
      expect(
        listResolvedStudioAssets(updated.bundle, 'viewScreen', updated.meta.canvasResolution),
      ).toMatchObject([{ asset: { id: expected } }]);
      expect(listScreenFlowsInBundle(updated.bundle)).toEqual([]);
    },
  );

  it('protects referenced layout, placement and widget property objects across partial edits', () => {
    const seed = seedHome([
      {
        op: 'upsert_tokens',
        constants: {
          cardLayout: { type: 'flex', flexFlow: 'row', gap: 6 },
          cardPlacement: { mode: 'absolute', x: 20, y: 30, width: 110 },
          cardProps: { hidden: false, clickable: true },
        },
      },
      { op: 'insert_nodes', nodes: [{ type: 'container', id: 'panel' }] },
      { op: 'upsert_template', templateId: 'panel_template', node: { type: 'container' } },
      {
        op: 'instantiate_template',
        templateId: 'panel_template',
        parentPath: '/home',
        id: 'instance',
      },
    ]);
    const layout = '${constant.cardLayout}';
    const placement = '${constant.cardPlacement}';
    const home = findNodeInBundle(seed.bundle, '/home')!;
    const panel = findNodeInBundle(seed.bundle, '/home/panel')!;
    const instance = findNodeInBundle(seed.bundle, '/home/instance')!;
    const master = seed.bundle.files['templates/panel_template.json'] as { node: JsonUiNode };
    Object.assign(home, { layout });
    Object.assign(panel, { layout, placement, common_props: '${constant.cardProps}' });
    Object.assign(master.node, { layout, placement });
    instance.overrides = { '.': { layout, placement } };
    const original = structuredClone(seed.bundle);
    const tests: Array<[StudioAgentOp, string]> = [
      [{ op: 'patch_nodes', targets: ['/home/panel'], layout: { gap: 12 } }, 'layout'],
      [{ op: 'patch_nodes', targets: ['/home/panel'], placement: { x: 40 } }, 'placement'],
      [
        { op: 'patch_nodes', targets: ['/home/panel'], commonProps: { hidden: true } },
        'commonProps',
      ],
      [
        { op: 'upsert_screen', screenId: 'home', replaceExisting: false, layout: { gap: 12 } },
        'layout',
      ],
      [
        { op: 'patch_template_master', templateId: 'panel_template', layout: { gap: 12 } },
        'layout',
      ],
      [
        { op: 'patch_template_master', templateId: 'panel_template', placement: { x: 40 } },
        'placement',
      ],
      [
        {
          op: 'patch_nodes',
          targets: ['/home/instance'],
          overrides: { '.': { layout: { gap: 12 } } },
        },
        'layout',
      ],
      [{ op: 'patch_nodes', targets: ['/home/instance'], placement: { x: 40 } }, 'placement'],
      [{ op: 'convert_layout', path: '/home/panel', mode: 'flexColumn' }, 'layout'],
    ];
    for (const [op, field] of tests) {
      expect(() => applyStudioOpsBatch(seed, { ops: [op] }), `${op.op} ${field}`).toThrow(
        new RegExp(`Cannot partially edit '${field}'.*upsert_tokens`),
      );
      expect(seed.bundle).toEqual(original);
    }
    const replaced = applyStudioOpsBatch(seed, {
      ops: [{ op: 'upsert_screen', screenId: 'home', replaceExisting: false, layout: 'none' }],
    });
    expect(findNodeInBundle(replaced.bundle, '/home')?.layout).toEqual({ type: 'none' });
    expect(findNodeInBundle(replaced.bundle, '/home/panel')).toMatchObject({ layout, placement });
  });

  it.each(['base', 'variant'] as const)(
    'preserves navigation actions when replacing %s inline content',
    (scope) => {
      const open = {
        type: 'button',
        id: 'open',
        events: [{ type: 'clicked', action: 'open_details' }],
      } satisfies JsonUiNode;
      const seed = seedHome([
        { op: 'insert_nodes', nodes: [open] },
        { op: 'upsert_screen', screenId: 'details', activate: false },
      ]);
      const { files } = seed.bundle;
      const root = files['root.json'] as TestManifest;
      const home = files['screens/home.json'];
      delete files['screens/home.json'];
      root.assets = root.assets.filter((asset) => asset !== 'screens/home.json');
      if (scope === 'base') root.assets.push(home);
      else {
        root.variants = [
          { when: '${expr(${env.widthPx} < 400)}', assets: [structuredClone(home)] },
          { when: '${expr(${env.widthPx} >= 400)}', assets: [home] },
        ];
      }
      const flow = files['flows/main.json'] as JsonUiScreenFlow;
      flow.transitions = [{ from: ['home'], action: 'open_details', to: 'details' }];

      const replacements: StudioAgentOp[] = [
        { op: 'upsert_screen', screenId: 'home', children: [open] },
        { op: 'upsert_screen', screenId: 'home', replaceExisting: false, children: [open] },
        { op: 'replace_node', targetPath: '/home/open', node: open },
      ];
      for (const replacement of replacements) {
        const result = applyStudioOpsBatch(seed, { ops: [replacement] });
        const updated = findNodeInBundle(result.bundle, '/home/open', seed.meta.canvasResolution);
        expect(updated?.events).toEqual(open.events);
        expect(result.bundle.files['flows/main.json']).toEqual(flow);
      }
    },
  );

  it('replaces colors in standalone files and inline base and inactive variant assets', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    const root = files['root.json'] as TestManifest;
    const oldColor = '#254360';
    const color = '#43BFA8';
    const inlineScreen = { type: 'viewScreen', id: 'inline', style: { bgColor: oldColor } };
    const variantStyle = {
      type: 'styleSet',
      styles: { 'fixture.card': { borderColor: oldColor } },
    };
    const variantTemplate = {
      type: 'viewTemplate',
      id: 'wide_card',
      node: { type: 'container', style: { bgColor: oldColor } },
    };
    const constant = { type: 'constant', data: { colors: { accent: oldColor } } };
    (files['screens/home.json'] as JsonUiScreenAsset).style = { bgColor: oldColor };
    root.assets.unshift(constant, inlineScreen);
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 800)}',
        assets: [variantStyle, variantTemplate, './screens/home.json'],
      },
    ];

    const result = applyStudioOpsBatch(seed, {
      ops: [{ op: 'batch_replace_color', fromColor: oldColor, toColor: color }],
    });
    const next = result.bundle.files['root.json'] as TestManifest;
    expect(next.assets.slice(0, 2)).toEqual([
      { ...constant, data: { colors: { accent: color } } },
      { ...inlineScreen, style: { bgColor: color } },
    ]);
    expect(next.variants[0].assets).toEqual([
      { ...variantStyle, styles: { 'fixture.card': { borderColor: color } } },
      { ...variantTemplate, node: { ...variantTemplate.node, style: { bgColor: color } } },
      './screens/home.json',
    ]);
    expect(result.bundle.files['screens/home.json']).toMatchObject({ style: { bgColor: color } });
    expect(result.appliedNotes).toEqual([expect.stringContaining('更新 5 处')]);
  });

  it('reports backup write errors and permits an empty workspace or absent storage', () => {
    const { bundle, meta } = seedHome();
    const save = (project = bundle) => savePreSwitchBackup('Fixture', project, meta, 'home');
    vi.stubGlobal('window', {});
    try {
      expect(save()).toEqual({ ok: true });
      const setItem = vi.fn(() => {
        throw new Error('Storage write denied');
      });
      vi.stubGlobal('window', { localStorage: { setItem } });
      expect(save({ files: {} })).toEqual({ ok: true });
      expect(setItem).not.toHaveBeenCalled();
      expect(save()).toEqual({ ok: false, error: 'Storage write denied' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('evaluates arithmetic, boolean operators and quoted strings in variant conditions', () => {
    const seed = seedHome();
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    const condition =
      '${expr((${env.widthDp} - 4dp) * 2 / 4 >= 100dp && !false && -5 % 3 == -2 && (true == true || false) && ${env.language} != "en||US")}';
    manifest.variants = [
      {
        when: condition,
        assets: [
          {
            type: 'viewScreen',
            id: 'arithmetic',
            children: [
              { type: 'label', id: 'reading', bindings: { 'labelProps.text': 'reading' } },
            ],
          },
        ],
      },
    ];
    const { canvasResolution } = seed.meta;
    expect(listAllBindingsInBundle(seed.bundle, canvasResolution)).toMatchObject([
      { screenId: 'arithmetic', storeKey: 'reading' },
    ]);
    expect(listAllBindingsInBundle(seed.bundle, { ...canvasResolution, width: 120 })).toEqual([]);
    manifest.variants[0].when = '${expr(${env.widthPx} >= ${constant.breakpoint})}';
    expect(listAllBindingsInBundle(seed.bundle, canvasResolution)).toMatchObject([
      { screenId: 'arithmetic', storeKey: 'reading' },
    ]);
  });

  it('resolves variant constant IDs and confines unresolved or duplicate IDs to their targets', () => {
    const seed = seedHome();
    const { bundle, meta } = seed;
    const resolution = meta.canvasResolution;
    const root = bundle.files['root.json'] as TestManifest;
    const screen = { type: 'viewScreen', id: '${constant.ids.screen}', children: [] };
    const template = {
      type: 'viewTemplate',
      id: '${constant.ids.template}',
      node: { type: 'label', labelProps: { text: 'Master' } },
    };
    root.assets.push(
      { type: 'constant', data: { ids: { screen: 'detail', template: 'badge' } } },
      screen,
      template,
      { type: 'viewScreen', id: '${env.language}', children: [] },
    );
    root.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [{ type: 'constant', data: { ids: { screen: 'compact', template: 'tag' } } }],
      },
    ];
    const narrow = { ...resolution, width: 320 };
    const screenIds = (size: typeof resolution) =>
      listResolvedStudioAssets(bundle, 'viewScreen', size).map(({ asset }) => asset.id);
    expect(screenIds(resolution)).toEqual(['home', 'detail']);
    expect(screenIds(narrow)).toEqual(['home', 'compact']);
    expect(resolveStudioAsset(bundle, 'viewTemplate', 'badge', resolution)?.asset.id).toBe('badge');
    expect(resolveStudioAsset(bundle, 'viewTemplate', 'tag', narrow)?.asset.id).toBe('tag');
    expect(() => resolveStudioAsset(bundle, 'viewScreen', '${env.language}', resolution)).toThrow(
      /unambiguously/,
    );

    const patched = applyStudioOpsBatch(seed, {
      ops: [{ op: 'patch_nodes', targets: ['/home', '/detail'], style: { bgColor: '#123456' } }],
    });
    expect(findNodeInBundle(patched.bundle, '/home', resolution)?.style?.bgColor).toBe('#123456');
    expect(findNodeInBundle(patched.bundle, '/detail', resolution)?.style?.bgColor).toBe('#123456');
    expect((patched.bundle.files['root.json'] as TestManifest).assets).toContainEqual({
      ...screen,
      style: { bgColor: '#123456' },
    });

    root.assets.push({ type: 'viewScreen', id: 'detail', children: [] });
    expect(screenIds(resolution)).toEqual(['home']);
    expect(() => resolveStudioAsset(bundle, 'viewScreen', 'detail', resolution)).toThrow(
      /unambiguously/,
    );
  });

  it.each(['base', 'variant'])(
    'updates the %s inline flow in place throughout screen edits',
    (scope) => {
      const seed = seedHome([{ op: 'insert_nodes', nodes: [{ type: 'button', id: 'open' }] }]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const flowPath = 'flows/main.json';
      const mainFlow = files[flowPath] as JsonUiScreenFlow;
      mainFlow.transitions = [{ from: ['home'], action: 'unused', to: 'home' }];
      delete files[flowPath];
      manifest.assets = manifest.assets.filter((entry) => entry !== flowPath);
      if (scope === 'base') {
        manifest.assets.push(mainFlow);
      } else {
        manifest.variants = [{ when: '${expr(${env.widthPx} >= 400)}', assets: [mainFlow] }];
      }
      const updated = applyStudioOpsBatch(seed, {
        ops: [
          { op: 'upsert_screen', screenId: 'details', setInitial: true },
          { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'details', action: 'open' },
          { op: 'auto_repair', fixes: ['orphan_flows'] },
        ],
      });
      expect(updated.bundle.files).not.toHaveProperty([flowPath]);
      expect(listScreenFlowsInBundle(updated.bundle)).toMatchObject([
        {
          filePath: 'root.json',
          flow: {
            id: 'main',
            initial: 'details',
            screens: ['home', 'details'],
            transitions: [{ from: ['home'], action: 'open', to: 'details' }],
          },
        },
      ]);
      const root = updated.bundle.files['root.json'] as TestManifest;
      const entries = scope === 'base' ? root.assets : root.variants[0].assets;
      expect(
        entries.filter((entry) => (entry as JsonUiScreenFlow)?.type === 'screenFlow'),
      ).toHaveLength(1);
      expect(
        diagnoseBundleCompatibility(updated.bundle).filter((item) => item.severity === 'error'),
      ).toEqual([]);

      const deleted = applyStudioOpsBatch(updated, {
        ops: [{ op: 'delete_screen', screenId: 'details' }],
      });
      expect(listScreenFlowsInBundle(deleted.bundle)).toMatchObject([
        { flow: { id: 'main', screens: ['home'], initial: 'home', transitions: [] } },
      ]);
    },
  );

  it.each(['dedicated', 'shared flow', 'shared screen'])(
    'syncs an action rename across variants with a %s',
    (scope) => {
      const seed = seedHome([
        {
          op: 'insert_nodes',
          nodes: [{ type: 'button', id: 'launch', events: [{ type: 'clicked', action: 'open' }] }],
        },
        { op: 'upsert_screen', screenId: 'details', activate: false },
        { op: 'wire_flow', sourcePath: '/home/launch', targetScreenId: 'details' },
      ]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const homePath = 'screens/home.json';
      const flowPath = 'flows/main.json';
      manifest.assets = manifest.assets.filter(
        (entry) => entry !== homePath && (scope === 'shared flow' || entry !== flowPath),
      );
      const narrow = structuredClone(files[homePath]);
      const narrowFlow = structuredClone(files[flowPath]);
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets:
            scope === 'shared flow'
              ? [narrow]
              : [scope === 'shared screen' ? `./${homePath}` : narrow, narrowFlow],
        },
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: scope === 'shared flow' ? [homePath] : [homePath, flowPath],
        },
      ];
      const updated = applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'patch_nodes',
            targets: ['/home/launch'],
            events: [{ type: 'clicked', action: 'renamed' }],
          },
        ],
      });
      if (scope !== 'shared screen') {
        expect((updated.bundle.files['root.json'] as TestManifest).variants[0]).toEqual(
          manifest.variants[0],
        );
      }
      const resolution = updated.meta.canvasResolution;
      const wideRoutes = listScreenFlowsInBundle(updated.bundle, resolution)[0].flow.transitions;
      expect(wideRoutes).toEqual(
        (scope === 'shared flow' ? ['open', 'renamed'] : ['renamed']).map((action) => ({
          action,
          from: ['home'],
          to: 'details',
        })),
      );
      const narrowRoutes = listScreenFlowsInBundle(updated.bundle, { ...resolution, width: 320 })[0]
        .flow.transitions;
      expect(narrowRoutes).toContainEqual({
        action: scope === 'shared screen' ? 'renamed' : 'open',
        from: ['home'],
        to: 'details',
      });
      if (scope === 'shared screen') expect(narrowRoutes).toHaveLength(1);
    },
  );

  it.each([false, true])(
    'renames a constant-backed transition when another screen still emits the old action: %s',
    (sharedAction) => {
      const seed = seedHome([
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        {
          op: 'insert_nodes',
          nodes: [{ type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] }],
        },
      ]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const flow = files['flows/main.json'] as JsonUiScreenFlow;
      const original = { from: ['home', 'detail'], action: '${constant.action}', to: 'detail' };
      flow.screens = ['home', 'detail'];
      flow.transitions = [original];
      manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [{ type: 'constant', data: { action: 'go' } }, flow],
        },
      ];
      delete files['flows/main.json'];
      if (sharedAction) {
        const detail = files['screens/detail.json'] as JsonUiScreenAsset;
        detail.children = [
          { type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] },
        ];
      }

      const { bundle } = applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'patch_nodes',
            targets: ['/home/open'],
            events: [{ type: 'clicked', action: 'open_detail' }],
          },
        ],
      });
      const updated = (bundle.files['root.json'] as TestManifest).variants[0].assets[1];
      const renamed = { ...original, action: 'open_detail' };
      expect(updated).toMatchObject({
        transitions: sharedAction ? [original, { ...renamed, from: ['home'] }] : [renamed],
      });
    },
  );

  it.each(['whole array', 'single row', 'co-loaded variants'] as const)(
    'rejects action renames that would strand a referenced transition (%s)',
    (kind) => {
      const seed = seedHome([
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        {
          op: 'insert_nodes',
          nodes: [{ type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] }],
        },
      ]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const route = { from: ['home'], action: 'go', to: 'detail' };
      const flow = files['flows/main.json'] as JsonUiScreenFlow;
      flow.screens = ['home', 'detail'];
      Object.assign(flow, {
        transitions: kind === 'whole array' ? '${constant.routes}' : ['${constant.route}'],
      });
      if (kind === 'co-loaded variants') {
        manifest.assets.unshift({
          type: 'constant',
          data: { route: { ...route, action: 'other' } },
        });
        manifest.variants = [
          {
            when: '${expr(${env.widthPx} >= 600)}',
            assets: [{ type: 'constant', data: { action: 'go' } }],
          },
          {
            when: '${expr(${env.heightPx} >= 600)}',
            assets: [
              { type: 'constant', data: { route: { ...route, action: '${constant.action}' } } },
            ],
          },
        ];
        // The height-only scope also expands successfully and uses a different trigger.
        manifest.assets.unshift({ type: 'constant', data: { action: 'other' } });
      } else {
        manifest.assets.unshift({ type: 'constant', data: { route, routes: [route] } });
      }
      const original = structuredClone(seed.bundle);
      expect(() =>
        applyStudioOpsBatch(seed, {
          ops: [
            {
              op: 'patch_nodes',
              targets: ['/home/open'],
              events: [{ type: 'clicked', action: 'open_detail' }],
            },
          ],
        }),
      ).toThrow(
        /Cannot rename 'go' to 'open_detail'.*screenFlow 'main'.*constant-backed transition/,
      );
      expect(seed.bundle).toEqual(original);
    },
  );

  it('renames an explicit route and preserves referenced routes for other source screens', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      {
        op: 'insert_nodes',
        nodes: [{ type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] }],
      },
    ]);
    const { files } = seed.bundle;
    (files['root.json'] as TestManifest).assets.unshift({
      type: 'constant',
      data: {
        route: { from: ['detail'], action: 'go', to: 'home' },
      },
    });
    const flow = files['flows/main.json'] as JsonUiScreenFlow;
    flow.screens = ['home', 'detail'];
    Object.assign(flow, {
      transitions: ['${constant.route}', { from: ['home'], action: 'go', to: 'detail' }],
    });
    const updated = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'patch_nodes',
          targets: ['/home/open'],
          events: [{ type: 'clicked', action: 'open_detail' }],
        },
      ],
    });
    expect(updated.bundle.files['flows/main.json']).toMatchObject({
      transitions: ['${constant.route}', { from: ['home'], action: 'open_detail', to: 'detail' }],
    });
  });

  it('matches aliased manifest paths when updating and pruning a variant style set', () => {
    const seed = seedHome();
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    const stylePath = 'styles/wide.json';
    const manifestPath = './styles//sub/.././wide.json';
    seed.bundle.files[stylePath] = {
      type: 'styleSet',
      styles: { 'fixture.wide': { bgColor: '${constant.wideColor}' } },
    };
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'constant', data: { wideColor: '#005599' } }, manifestPath],
      },
    ];

    const updated = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'upsert_tokens',
          styleFile: stylePath,
          styles: { 'fixture.wide': { radius: '8dp' } },
        },
      ],
    });
    expect(updated.bundle.files['root.json']).toEqual(manifest);
    expect(updated.bundle.files[stylePath]).toMatchObject({
      styles: { 'fixture.wide': { bgColor: '${constant.wideColor}', radius: '8dp' } },
    });

    const pruned = applyStudioOpsBatch(updated, {
      ops: [{ op: 'prune_unused_assets', targets: ['styles'] }],
    });
    expect(pruned.bundle.files).not.toHaveProperty([stylePath]);
    expect((pruned.bundle.files['root.json'] as TestManifest).variants[0].assets).toEqual([
      manifest.variants[0].assets[0],
    ]);
  });

  it.each([false, true])(
    'preserves omitted SDK screen defaults in a partial update (wrapped: %s)',
    (wrapped) => {
      const seed = seedHome();
      const file = 'screens/home.json';
      const children = [{ type: 'label', id: 'label', labelProps: { text: 'Retained' } }];
      const screen = { type: 'viewScreen', id: 'home' };
      seed.bundle.files[file] = wrapped
        ? { ...screen, node: { type: 'container', children } }
        : { ...screen, children };
      const patch = { style: { bgColor: '#134567' } };
      const updated = applyStudioOpsBatch(seed, {
        ops: [{ op: 'upsert_screen', screenId: 'home', replaceExisting: false, ...patch }],
      });
      expect(updated.bundle.files[file]).toEqual(
        wrapped
          ? { ...screen, node: { type: 'container', children, ...patch } }
          : { ...screen, children, ...patch },
      );
      const explicit = applyStudioOpsBatch(updated, {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: false,
            layout: { type: 'flex', flexFlow: 'row' },
            mountMode: 'dynamic',
          },
        ],
      });
      expect(explicit.bundle.files[file]).toMatchObject({
        mountMode: 'dynamic',
        ...(wrapped
          ? { node: { layout: { type: 'flex', flexFlow: 'row' } } }
          : { layout: { type: 'flex', flexFlow: 'row' } }),
      });
    },
  );

  it.each(['file', 'inline'])(
    'edits only the active %s screen definition and rejects uncertain alternatives',
    (storage) => {
      const seed = seedHome([
        {
          op: 'upsert_screen',
          screenId: 'home',
          children: [
            {
              type: 'container',
              id: 'source',
              children: [
                { type: 'label', id: 'title', text: 'Original title' },
                { type: 'label', id: 'removable', text: 'Delete me' },
                { type: 'label', id: 'movable', text: 'Move me' },
              ],
            },
            { type: 'container', id: 'target' },
          ],
        },
      ]);
      const wide = seed.bundle.files['screens/home.json'];
      const narrow = structuredClone(wide);
      seed.meta.bindingFormats = { '/home/source/movable': { suffix: '%' } };
      const narrowFile = 'screens/home.json';
      const wideFile = 'screens/wide.json';
      seed.bundle.files[narrowFile] = narrow;
      if (storage === 'file') seed.bundle.files[wideFile] = wide;
      const manifest = seed.bundle.files['root.json'] as {
        assets: unknown[];
        variants: Array<{ assets: unknown[]; when: string }>;
      };
      manifest.assets = manifest.assets.filter((asset) => asset !== narrowFile);
      manifest.variants = [
        { when: '${expr(${env.widthPx} < 400)}', assets: [narrowFile] },
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [storage === 'file' ? wideFile : wide],
        },
      ];
      const ops: StudioAgentOp[] = [
        {
          op: 'upsert_screen',
          screenId: 'home',
          replaceExisting: false,
          style: { bgColor: '#123456' },
        },
        {
          op: 'insert_nodes',
          parentPath: '/home/source',
          nodes: [{ type: 'label', id: 'new_label', text: 'Added' }],
        },
        {
          op: 'replace_node',
          targetPath: '/home/source/title',
          node: { type: 'label', text: 'New title' },
        },
        { op: 'convert_layout', path: '/home/target', mode: 'flexRow', gap: '4dp' },
        { op: 'move_node', path: '/home/source/movable', targetPath: '/home/target' },
        { op: 'delete_nodes', paths: ['/home/source/removable'] },
      ];
      const result = applyStudioOpsBatch(seed, { ops });
      const nextManifest = result.bundle.files['root.json'] as typeof manifest;
      const edited =
        storage === 'file' ? result.bundle.files[wideFile] : nextManifest.variants[1].assets[0];
      const node = (path: string) => findNodeInBundle({ files: { edited } }, path);
      expect(result.bundle.files[narrowFile]).toEqual(narrow);
      expect(nextManifest.assets).toEqual(manifest.assets);
      expect(nextManifest.variants[0]).toEqual(manifest.variants[0]);
      expect(node('/home')?.style?.bgColor).toBe('#123456');
      expect(node('/home/source/title')?.labelProps?.text).toBe('New title');
      expect(node('/home/source/removable')).toBeNull();
      expect(node('/home/source/new_label')?.labelProps?.text).toBe('Added');
      expect(node('/home/source/movable')).toBeNull();
      expect(node('/home/target/movable')?.labelProps?.text).toBe('Move me');
      expect(node('/home/target')?.layout).toMatchObject({ flexFlow: 'row', gap: '4dp' });
      expect(result.meta.bindingFormats).toEqual({
        '/home/source/movable': { suffix: '%' },
        '/home/target/movable': { suffix: '%' },
      });
      expect(Object.keys(result.bundle.files).some((file) => file.includes('screen-draft'))).toBe(
        false,
      );

      manifest.variants[0].when = '${expr(${env.widthPx} < ${constant.breakpoint})}';
      for (const op of ops) {
        expect(() => applyStudioOpsBatch(seed, { ops: [op] }), op.op).toThrow(
          /cannot resolve viewScreen 'home' unambiguously/i,
        );
      }
    },
  );

  it('checks navigation scopes across every registration of a flow', () => {
    const seed = seedHome([{ op: 'insert_nodes', nodes: [{ type: 'button', id: 'open' }] }]);
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    const wideFile = 'screens/wide.json';
    const flowFile = 'flows/main.json';
    files[wideFile] = { type: 'viewScreen', id: 'wide', children: [] };
    manifest.variants = [
      { when: '${expr(${env.widthPx} >= 400)}', assets: [wideFile] },
      { when: '${expr(${env.widthPx} < 400)}', assets: [] },
    ];
    const apply = () =>
      applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'wire_flow',
            sourcePath: '/home/open',
            targetScreenId: 'wide',
            action: 'open_wide',
          },
        ],
      });
    const original = structuredClone(seed.bundle);
    expect(apply).toThrow(/no screenFlow scope/);
    expect(seed.bundle).toEqual(original);

    const sharedEdit = applyStudioOpsBatch(seed, {
      ops: [
        { op: 'upsert_screen', screenId: 'shared', activate: false },
        { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'shared' },
      ],
    });
    expect(sharedEdit.bundle.files[flowFile]).toMatchObject({ screens: ['home', 'shared'] });

    manifest.assets = manifest.assets.filter((asset) => asset !== flowFile);
    manifest.variants[0].assets.push(flowFile);
    manifest.variants[1].assets.push('./flows/main.json');
    expect(apply).toThrow(/no screenFlow scope/);
    manifest.variants[1].assets.pop();

    const { bundle } = apply();
    expect(bundle.files[flowFile]).toMatchObject({
      screens: ['home', 'wide'],
      transitions: [{ from: ['home'], action: 'open_wide', to: 'wide' }],
    });
    const updatedManifest = bundle.files['root.json'] as TestManifest;
    expect(updatedManifest.assets).toEqual(manifest.assets);
    expect(updatedManifest.variants).toEqual(manifest.variants);

    delete files[flowFile];
    manifest.assets = manifest.assets.filter((asset) => asset !== 'screens/home.json');
    manifest.variants[0].assets = [wideFile, 'screens/home.json'];
    const created = ensureMainScreenFlow(seed.bundle, 'wide');
    expect(created.bundle.files[flowFile]).toMatchObject({
      initial: 'wide',
      screens: ['wide', 'home'],
    });
    const createdManifest = created.bundle.files['root.json'] as TestManifest;
    expect(createdManifest.assets).not.toContain(flowFile);
    expect(createdManifest.variants[0].assets).toContain(flowFile);
  });

  it.each(['file', 'inline'] as const)(
    'patches and upserts the active %s master with the same lookup for instance edits and extraction',
    (storage) => {
      const seed = seedHome();
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const narrow = {
        type: 'viewTemplate',
        id: 'badge',
        node: { type: 'container', children: [{ type: 'label', id: 'content' }] },
      };
      const wide = {
        type: 'viewTemplate',
        id: 'badge',
        node: {
          type: 'container',
          placement: { mode: 'flow', width: '80dp' },
          children: [{ type: 'textInput', id: 'content' }],
        },
      };
      const narrowPath = 'templates/badge-narrow.json';
      const widePath = 'templates/badge-wide.json';
      files[narrowPath] = narrow;
      if (storage === 'file') files[widePath] = wide;
      const homePath = 'screens/home.json';
      const home = files[homePath] as JsonUiScreenAsset;
      home.children = [
        {
          type: 'templateRef',
          id: 'instance',
          templateId: 'badge',
          overrides: { '.': { placement: { mode: 'flow', width: '80dp' } } },
        },
        { type: 'label', id: 'extract', labelProps: { text: 'Copy' } },
      ];
      manifest.assets = manifest.assets.filter((asset) => asset !== homePath);
      manifest.variants = [
        { when: '${expr(${env.widthPx} < 400)}', assets: [narrowPath] },
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [storage === 'file' ? widePath : wide, homePath],
        },
        { when: '${expr(${env.widthPx} < 400)}', assets: [structuredClone(home)] },
      ];
      const masterOf = (bundle: JsonUiPackageBundle) =>
        storage === 'file'
          ? bundle.files[widePath]
          : (bundle.files['root.json'] as TestManifest).variants[1].assets[0];
      const patchMaster: StudioAgentOp = {
        op: 'patch_template_master',
        templateId: 'badge',
        style: { bgColor: '#A73080' },
        placement: { width: '120dp' },
      };
      const patchInstance: StudioAgentOp = {
        op: 'patch_nodes',
        targets: ['/home/instance'],
        overrideTarget: 'content',
        text: 'Wide input',
      };
      const extract: StudioAgentOp = {
        op: 'extract_selection_to_template',
        path: '/home/extract',
        templateId: 'badge',
      };
      const upsert: StudioAgentOp = {
        op: 'upsert_template',
        templateId: 'badge',
        node: { type: 'button', text: 'New master' },
      };

      const edited = applyStudioOpsBatch(seed, { ops: [patchMaster, patchInstance, extract] });
      expect(masterOf(edited.bundle)).toMatchObject({
        node: { style: { bgColor: '#A73080' }, placement: { width: '120dp' } },
      });
      expect(edited.bundle.files[narrowPath]).toEqual(narrow);
      expect(findNodeInBundle(edited.bundle, '/home/instance')?.overrides).toMatchObject({
        '.': { placement: { mode: 'flow' } },
        content: { textInputProps: { text: 'Wide input' } },
      });
      expect((edited.bundle.files['root.json'] as TestManifest).variants[2].assets[0]).toEqual(
        home,
      );
      expect(findNodeInBundle(edited.bundle, '/home/extract')?.templateId).toBe('badge_2');
      expect(edited.bundle.files['templates/badge_2.json']).toMatchObject({ id: 'badge_2' });

      const upserted = applyStudioOpsBatch(edited, { ops: [upsert] });
      expect(masterOf(upserted.bundle)).toMatchObject({ node: { type: 'button' } });
      expect(upserted.bundle.files[narrowPath]).toEqual(narrow);
      expect((upserted.bundle.files['root.json'] as TestManifest).assets).not.toContain(widePath);

      manifest.variants[0].when = '${expr(${env.widthPx} > ${constant.breakpoint})}';
      for (const op of [patchMaster, patchInstance, extract, upsert]) {
        expect(() => applyStudioOpsBatch(seed, { ops: [op] }), op.op).toThrow(
          /cannot resolve viewTemplate 'badge' unambiguously/i,
        );
      }
    },
  );

  it('pairs selected node JSON and parent layout with frames from the active variant', () => {
    const seed = seedHome([
      {
        op: 'insert_nodes',
        nodes: [{ type: 'container', id: 'panel', children: [{ type: 'label', id: 'title' }] }],
      },
    ]);
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    const narrowPath = 'screens/home.json';
    const widePath = 'screens/home-wide.json';
    files[widePath] = structuredClone(files[narrowPath]);
    manifest.assets = manifest.assets.filter((asset) => asset !== narrowPath);
    manifest.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [narrowPath] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [widePath] },
    ];
    const targetPath = '/home/panel/title';
    for (const [file, text, flexFlow] of [
      [narrowPath, 'Narrow', 'column'],
      [widePath, 'Wide', 'row'],
    ] as const) {
      const scoped = { files: { screen: files[file] } };
      findNodeInBundle(scoped, '/home/panel')!.layout = { type: 'flex', flexFlow };
      findNodeInBundle(scoped, targetPath)!.labelProps = { text };
    }
    const frame = { path: targetPath, x: 140, y: 12, width: 80, height: 20 } as WasmResolvedFrame;
    const snapshot = {
      ...seed,
      selectedPaths: [targetPath],
      frames: [frame],
      mode: 'design' as const,
      kernelStatus: 'ready',
      historyIndex: 0,
      historyTotal: 1,
      historyLabel: 'Variant fixture',
    };
    const context = buildStudioDesignContext(snapshot);
    const inspected = inspectStudioScreenTree(snapshot, { targetPath });
    expect(context.selectedNodes).toMatchObject([
      {
        path: targetPath,
        parentPath: '/home/panel',
        parentLayout: { flexFlow: 'row' },
        node: { labelProps: { text: 'Wide' } },
        frame,
      },
    ]);
    expect(context.selectedNodes[0].node.labelProps).toEqual(inspected.tree.labelProps);
  });

  it('removes flows that lose their last screen from files and every manifest scope', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    const removedPath = 'flows/retired.json';
    const emptyFlow: JsonUiScreenFlow = {
      type: 'screenFlow',
      id: 'retired',
      initial: 'retire',
      screens: ['retire'],
      transitions: [],
    };
    files[removedPath] = emptyFlow;
    manifest.assets.push({ type: 'viewScreen', id: 'retire', children: [] }, removedPath);
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: ['./flows/retired.json', { ...emptyFlow, id: 'inline_wide' }],
      },
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [{ ...emptyFlow, id: 'inline_narrow' }],
      },
    ];
    const main = files['flows/main.json'] as JsonUiScreenFlow;
    main.screens.push('retire');
    main.initial = 'retire';
    main.transitions = [{ from: ['home'], action: 'open', to: 'retire' }];

    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [{ op: 'delete_screen', screenId: 'retire' }],
    });
    expect(bundle.files[removedPath]).toBeUndefined();
    expect(bundle.files['flows/main.json']).toMatchObject({
      initial: 'home',
      screens: ['home'],
      transitions: [],
    });
    const updatedManifest = bundle.files['root.json'] as TestManifest;
    expect(updatedManifest.assets).toEqual(
      manifest.assets.filter((asset) => typeof asset === 'string' && asset !== removedPath),
    );
    expect(updatedManifest.variants.map((variant) => variant.assets)).toEqual([[], []]);
  });

  it('keeps the inline screen location when an edit registers an asset before it', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'other', activate: false },
      { op: 'insert_nodes', parentPath: '/home', nodes: [{ type: 'label', id: 'content' }] },
    ]);
    const root = seed.bundle.files['root.json'] as { assets: unknown[] };
    const inline = seed.bundle.files['screens/home.json'];
    root.assets = root.assets.filter((asset) => asset !== 'screens/home.json');
    root.assets.push(inline);
    delete seed.bundle.files['screens/home.json'];

    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [{ op: 'extract_selection_to_template', path: '/home/content', templateId: 'card' }],
    });
    const nextRoot = bundle.files['root.json'] as typeof root;
    expect(nextRoot.assets.filter((asset) => typeof asset === 'object')).toEqual([
      expect.objectContaining({
        id: 'home',
        children: [expect.objectContaining({ type: 'templateRef', templateId: 'card' })],
      }),
    ]);
    expect(nextRoot.assets).toContain('templates/card.json');
    expect(nextRoot.assets).toContain('screens/other.json');
  });

  it('protects template IDs referenced through constant aliases in any variant', () => {
    const seed = seedHome(
      ['wide_card', 'narrow_card', 'spare'].map((templateId) => ({
        op: 'upsert_template',
        templateId,
        node: { type: 'container' },
      })),
    );
    const root = seed.bundle.files['root.json'] as {
      assets: unknown[];
      variants: Array<{ when: string; assets: unknown[] }>;
    };
    seed.bundle.files['constants/components.json'] = {
      type: 'constant',
      data: { components: { chosen: 'wide_card' } },
    };
    root.assets.unshift('constants/components.json');
    const ref = { type: 'templateRef', id: 'card', templateId: '${constant.components.alias}' };
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          { type: 'constant', data: { components: { alias: '${constant.components.chosen}' } } },
        ],
      },
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [
          { type: 'constant', data: { components: { alias: 'narrow_card' } } },
          { type: 'viewScreen', id: 'compact', children: [ref] },
        ],
      },
    ];
    const counts = countTemplateUsagesInBundle(seed.bundle);
    expect(counts.get('wide_card')).toBe(1);
    expect(counts.get('narrow_card')).toBe(1);
    for (const templateId of ['wide_card', 'narrow_card']) {
      expect(() =>
        applyStudioOpsBatch(seed, { ops: [{ op: 'delete_template', templateId }] }),
      ).toThrow(/still reference it/);
    }
    const prune = () =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets', targets: ['templates'] }] });
    expect(prune().bundle.files).toMatchObject({
      'templates/wide_card.json': expect.anything(),
      'templates/narrow_card.json': expect.anything(),
    });
    expect(prune().bundle.files['templates/spare.json']).toBeUndefined();

    ref.templateId = '${constant.components.missing}';
    expect(() =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'delete_template', templateId: 'spare' }] }),
    ).toThrow(/cannot be statically resolved/);
    const protectedBundle = prune();
    expect(protectedBundle.bundle.files).toEqual(seed.bundle.files);
    expect(protectedBundle.appliedNotes.join(' ')).toMatch(/保留所有模板/);
  });

  it('retains sidecar paths from base and inactive inline screens during default pruning', () => {
    const seed = seedHome([
      { op: 'insert_nodes', parentPath: '/home', nodes: [{ type: 'label', id: 'base_text' }] },
    ]);
    const root = seed.bundle.files['root.json'] as { assets: unknown[]; variants: unknown[] };
    root.assets = root.assets.map((asset) =>
      asset === 'screens/home.json' ? seed.bundle.files['screens/home.json'] : asset,
    );
    delete seed.bundle.files['screens/home.json'];
    root.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [{ type: 'viewScreen', id: 'compact', children: [] }],
      },
      {
        when: '${expr(${env.widthPx} >= 800)}',
        assets: [
          {
            type: 'viewScreen',
            id: 'compact',
            node: { type: 'container', children: [{ type: 'label', id: 'variant_text' }] },
          },
        ],
      },
    ];
    seed.meta.bindingFormats = {
      '/home/base_text': { suffix: '%' },
      '/compact/variant_text': { suffix: '°C' },
      '/home/deleted': { suffix: 'px' },
    };
    seed.meta.nodes = {
      '/compact/variant_text': { displayName: 'Compact temperature' },
      '/compact/removed': { displayName: 'Stale' },
    };

    const { meta } = applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets' }] });
    expect(meta.bindingFormats).toEqual({
      '/home/base_text': { suffix: '%' },
      '/compact/variant_text': { suffix: '°C' },
    });
    expect(meta.nodes).toEqual({ '/compact/variant_text': { displayName: 'Compact temperature' } });
  });

  it('preserves nested template metadata in base and inactive variants and stops at cycles', () => {
    const seed = seedHome();
    const root = seed.bundle.files['root.json'] as TestManifest;
    const reading = (id: string, child: string) => ({
      type: 'viewTemplate',
      id,
      node: {
        type: 'container',
        children: [{ type: 'label', id: child, bindings: { 'labelProps.text': child } }],
      },
    });
    root.assets.unshift(
      { type: 'constant', data: { readout: 'wide_reading' } },
      {
        type: 'viewTemplate',
        id: 'meter',
        node: {
          type: 'container',
          children: [{ type: 'templateRef', id: 'nested', templateId: '${constant.readout}' }],
        },
      },
      reading('wide_reading', 'reading'),
    );
    root.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [
          { type: 'constant', data: { readout: 'narrow_reading' } },
          reading('narrow_reading', 'compact_reading'),
        ],
      },
    ];
    findNodeInBundle(seed.bundle, '/home')!.children = [
      { type: 'templateRef', id: 'meter', templateId: 'meter' },
    ];
    const valid = {
      '/home/meter/nested/reading': { suffix: '°C' },
      '/home/meter/nested/compact_reading': { suffix: '°F' },
    };
    const deletedPath = '/home/meter/nested/deleted';
    seed.meta.bindingFormats = { ...valid, [deletedPath]: { suffix: '%' } };
    const { meta } = applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets' }] });
    expect(meta.bindingFormats).toEqual(valid);

    root.variants = [];
    (root.assets[0] as { data: { readout: string } }).data.readout = 'meter';
    expect(doesMetaNodePathExistInBundle(seed.bundle, '/home/meter/nested/nested/reading')).toBe(
      false,
    );
  });

  it('protects token-backed template declarations that are used under another ID', () => {
    const seed = seedHome(
      ['card', 'unused', 'unresolved'].map((templateId) => ({
        op: 'upsert_template',
        templateId,
        node: { type: 'container' },
      })),
    );
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    manifest.assets.unshift({
      type: 'constant',
      data: { ids: { card: 'wide_card', unused: 'wide_unused' } },
    });
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [
          { type: 'constant', data: { ids: { card: 'narrow_card', unused: 'narrow_unused' } } },
          {
            type: 'viewScreen',
            id: 'narrow',
            children: [{ type: 'templateRef', id: 'tile', templateId: 'narrow_card' }],
          },
        ],
      },
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'constant', data: { ids: { unresolved: 'wide_unresolved' } } }],
      },
    ];
    for (const id of ['card', 'unused', 'unresolved']) {
      (files[`templates/${id}.json`] as { id: string }).id = `\${constant.ids.${id}}`;
    }

    const remove = (templateId: string) =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'delete_template', templateId }] });
    expect(() => remove('wide_card')).toThrow(/still reference it/);
    expect(() => remove('wide_unresolved')).toThrow(/authored ID cannot be statically resolved/);
    expect(remove('wide_unused').bundle.files['templates/unused.json']).toBeUndefined();

    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [{ op: 'prune_unused_assets', targets: ['templates'] }],
    });
    expect(bundle.files['templates/card.json']).toEqual(files['templates/card.json']);
    expect(bundle.files['templates/unresolved.json']).toEqual(files['templates/unresolved.json']);
    expect(bundle.files['templates/unused.json']).toBeUndefined();
    expect((bundle.files['root.json'] as TestManifest).assets).not.toContain(
      'templates/unused.json',
    );
  });

  it('prunes metadata against the resolved screen IDs in base and inactive variants', () => {
    const seed = seedHome([{ op: 'insert_nodes', nodes: [{ type: 'label', id: 'temperature' }] }]);
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    (files['screens/home.json'] as JsonUiScreenAsset).id = '${constant.ids.home}';
    const flow = files['flows/main.json'] as JsonUiScreenFlow;
    flow.initial = '${constant.ids.home}';
    flow.screens = [flow.initial];
    manifest.assets.unshift({ type: 'constant', data: { ids: { home: 'home' } } });
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: [
          { type: 'constant', data: { ids: { home: 'compact_home', detail: 'compact' } } },
          {
            type: 'viewScreen',
            id: '${constant.ids.detail}',
            children: [{ type: 'label', id: 'humidity' }],
          },
        ],
      },
    ];
    const validFormats = {
      '/home/temperature': { suffix: '°C' },
      '/compact_home/temperature': { suffix: '°F' },
      '/compact/humidity': { suffix: '%' },
    };
    const validNodes = { '/compact/humidity': { displayName: 'Humidity' } };
    seed.meta.bindingFormats = { ...validFormats, '/home/deleted': { suffix: 'px' } };
    seed.meta.nodes = { ...validNodes, '/compact/deleted': { displayName: 'Stale' } };

    const { meta } = applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets' }] });
    expect(meta.bindingFormats).toEqual(validFormats);
    expect(meta.nodes).toEqual(validNodes);
  });

  it('requires nested templates to be available wherever their parent is registered', () => {
    const seed = seedHome(
      ['wide_badge', 'wide_wrapper', 'shared'].map((templateId) => ({
        op: 'upsert_template',
        templateId,
        node: { type: 'container' },
      })),
    );
    const manifest = seed.bundle.files['root.json'] as TestManifest;
    const wideAssets = ['templates/wide_badge.json', 'templates/wide_wrapper.json'];
    manifest.assets = manifest.assets.filter((entry) => !wideAssets.includes(String(entry)));
    manifest.variants = [{ when: '${expr(${env.widthPx} >= 400)}', assets: wideAssets }];
    const node = {
      type: 'container',
      children: [
        {
          type: 'container',
          id: 'nested',
          children: [{ type: 'templateRef', id: 'badge', templateId: 'wide_badge' }],
        },
      ],
    };
    const upsert = (templateId: string) =>
      applyStudioOpsBatch(seed, { ops: [{ op: 'upsert_template', templateId, node }] });
    for (const id of ['new_template', 'shared']) {
      expect(() => upsert(id)).toThrow(
        `Template 'wide_badge' is unavailable in base assets where template '${id}' loads`,
      );
    }
    expect(upsert('wide_wrapper').bundle.files['templates/wide_wrapper.json']).toMatchObject({
      node: { children: [{ children: [{ templateId: 'wide_badge' }] }] },
    });
  });

  it('checks duplicate screen flow ownership only among co-loaded registrations', () => {
    const { bundle } = seedHome();
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
    delete bundle.files['flows/main.json'];
    const flow = (id: string) => ({
      type: 'screenFlow',
      id,
      initial: 'home',
      screens: ['home'],
      transitions: [],
    });
    bundle.files['flows/compact.json'] = flow('compact');
    manifest.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: ['flows/compact.json'] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [flow('wide')] },
    ];
    const conflicts = () =>
      diagnoseBundleCompatibility(bundle)
        .filter(({ message }) => message.includes('同时被多个 screenFlow'))
        .map(({ path }) => path);
    expect(conflicts()).toEqual([]);

    manifest.variants[1].assets.unshift('flows/compact.json');
    expect(conflicts()).toEqual(['screenFlow.wide.screens']);
    manifest.variants[1].assets.shift();
    manifest.assets.push(flow('base'));
    expect(conflicts()).toEqual(['screenFlow.compact.screens', 'screenFlow.wide.screens']);
  });

  it('reports E060 only when the resolved routes can load together', () => {
    const { bundle } = seedHome([
      { op: 'upsert_screen', screenId: 'compact', activate: false },
      { op: 'upsert_screen', screenId: 'wide', activate: false },
    ]);
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
    delete bundle.files['flows/main.json'];
    const flow = (id: string) => ({
      type: 'screenFlow',
      id,
      initial: 'home',
      screens: ['home', id],
      transitions: [{ from: ['home'], action: '${constant.action}', to: id }],
    });
    const compact = flow('compact');
    bundle.files['flows/wide.json'] = flow('wide');
    manifest.assets.unshift({ type: 'constant', data: { action: 'go' } });
    manifest.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [compact] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: ['flows/wide.json'] },
    ];
    const conflicts = () =>
      diagnoseBundleCompatibility(bundle).filter(({ message }) => message.includes('E060'));
    expect(conflicts()).toEqual([]);

    manifest.variants[1].assets.unshift(compact);
    expect(conflicts()).toMatchObject([
      {
        path: 'screenFlow.wide.transitions',
        message: expect.stringMatching(/"go".*\/compact.*\/wide/),
      },
    ]);
  });

  it('checks screen ownership and duplicate flow IDs in variants outside the current canvas', () => {
    const { bundle, meta } = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
    ]);
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
    delete bundle.files['flows/main.json'];
    const flow = (id: string, screen: string): JsonUiScreenFlow => ({
      type: 'screenFlow',
      id,
      initial: screen,
      screens: [screen],
      transitions: [],
    });
    bundle.files['flows/wide.json'] = {
      ...flow('${constant.flowName}', 'home'),
      screens: '${constant.flowScreens}',
    };
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 600)}',
        assets: [
          'flows/wide.json',
          { type: 'constant', data: { flowName: 'wide', flowScreens: ['home'] } },
        ],
      },
      { when: '${expr(${env.heightPx} >= 600)}', assets: [flow('tall', 'home')] },
    ];
    const errors = () =>
      diagnoseBundleCompatibility(bundle, meta.canvasResolution).filter(
        ({ severity, path }) => severity === 'error' && path.startsWith('screenFlow.'),
      );
    expect(errors()).toMatchObject([
      {
        path: 'screenFlow.tall.screens',
        message: expect.stringContaining('同时被多个 screenFlow'),
      },
    ]);

    manifest.variants[1].assets = [flow('${expr("wide")}', 'detail')];
    expect(errors()).toMatchObject([
      { path: 'screenFlow.wide.id', message: expect.stringContaining('重复的 screenFlow id') },
    ]);
    manifest.variants[1].when = '${expr(${env.widthPx} >= 600 && ${env.heightPx} >= 600)}';
    manifest.variants[1].assets.push('flows/wide.json');
    expect(errors()).toHaveLength(1);
    manifest.variants[1].assets = [flow('wide', 'home')];
    manifest.variants[1].when = '${expr(${env.widthPx} < 600)}';
    expect(errors()).toEqual([]);

    manifest.variants[0].when = '${expr(${env.theme} == "default")}';
    manifest.variants[1].when = '${expr(${env.theme} == "dark")}';
    expect(errors()).toEqual([]);
  });

  it('keeps expression IDs linked to their authored screen, template, and flow definitions', () => {
    const seed = seedHome();
    const { bundle, meta } = seed;
    const resolution = meta.canvasResolution;
    const root = bundle.files['root.json'] as TestManifest;
    const screenId = '${expr("translated")}';
    const templateId = '${expr(${constant.templateName})}';
    const flowId = '${constant.flowName}';
    const localeId = '${expr(${env.language})}';
    (bundle.files['screens/home.json'] as JsonUiScreenAsset).id = screenId;
    bundle.files['flows/main.json'] = {
      type: 'screenFlow',
      id: flowId,
      initial: 'translated',
      screens: [screenId, localeId],
      transitions: [],
    };
    const templateIndex = root.assets.length + 1;
    root.assets.push(
      {
        type: 'constant',
        data: { templateName: '${expr("badge")}', flowName: '${expr("routing")}' },
      },
      { type: 'viewTemplate', id: templateId, node: { type: 'label' } },
      { type: 'viewScreen', id: localeId, children: [] },
    );
    const screen = resolveStudioAsset(bundle, 'viewScreen', 'translated', resolution, {
      loadedAssetIds: ['translated'],
    });
    expect(screen).toMatchObject({
      asset: { id: 'translated' },
      location: { filePath: 'screens/home.json', authoredId: screenId },
    });
    expect(resolveStudioAsset(bundle, 'viewTemplate', 'badge', resolution)).toMatchObject({
      asset: { id: 'badge' },
      location: { assetIndex: templateIndex, authoredId: templateId },
    });
    expect(resolveStudioAsset(bundle, 'viewScreen', 'zh_CN', resolution)).toMatchObject({
      asset: { id: 'zh_CN' },
      location: { authoredId: localeId },
    });
    expect(listScreenFlowsInBundle(bundle, resolution)[0]).toMatchObject({
      flow: { id: 'routing', initial: 'translated', screens: ['translated', 'zh_CN'] },
      location: { filePath: 'flows/main.json', authoredId: flowId },
    });

    const updated = applyStudioOpsBatch(
      { ...seed, activeScreenId: 'translated', selectedPaths: [] },
      {
        ops: [{ op: 'patch_nodes', targets: ['/translated'], style: { bgColor: '#123456' } }],
      },
    );
    expect(updated.bundle.files['screens/home.json']).toMatchObject({
      id: screenId,
      style: { bgColor: '#123456' },
    });
  });

  it('checks static actions and AOT conflicts against co-loadable assets', () => {
    const { bundle } = seedHome([{ op: 'upsert_screen', screenId: 'compact', activate: false }]);
    const { files } = bundle;
    const manifest = files['root.json'] as TestManifest;
    const wide = 'screens/home.json';
    const compact = 'screens/compact.json';
    const actionNode: JsonUiNode = {
      id: 'open',
      type: 'button',
      events: [{ type: 'clicked', action: 'open' }],
    };
    (files[wide] as JsonUiScreenAsset).children = [
      actionNode,
      { id: 'number', type: 'slider', bindings: { 'rangeProps.value': 'shared_value' } },
    ];
    (files[compact] as JsonUiScreenAsset).children = [
      actionNode,
      { id: 'text', type: 'label', bindings: { 'labelProps.text': 'shared_value' } },
    ];
    files['screens/unregistered.json'] = {
      type: 'viewScreen',
      id: 'unregistered',
      children: [actionNode],
    };
    const flow = (id: string): JsonUiScreenFlow => ({
      type: 'screenFlow',
      id,
      initial: 'home',
      screens: id === 'home' ? ['home'] : ['home', id],
      transitions: [{ from: ['home'], action: 'open', to: id }],
    });
    const variantOnly = [wide, compact, 'flows/main.json'];
    manifest.assets = manifest.assets.filter((entry) => !variantOnly.includes(String(entry)));
    delete files['flows/main.json'];
    manifest.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [compact, flow('compact')] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [wide, flow('home')] },
    ];
    const conflicts = (width: number) =>
      diagnoseBundleCompatibility(bundle, { width, height: 480, density: 1 }).filter(
        ({ message }) => /静态 action|E031|E060/.test(message),
      );
    expect(conflicts(320)).toEqual([]);
    expect(conflicts(480)).toEqual([]);

    manifest.variants[0].when = '${expr(${env.widthPx} <= 480)}';
    expect(conflicts(480).map(({ message }) => message)).toEqual([
      expect.stringContaining('静态 action "open"'),
      expect.stringContaining('E060'),
      expect.stringContaining('E031'),
    ]);
    expect(conflicts(640)).toEqual([
      expect.objectContaining({ message: expect.stringContaining('静态 action "open"') }),
      expect.objectContaining({ message: expect.stringContaining('E060') }),
      expect.objectContaining({ message: expect.stringContaining('E031') }),
    ]);

    manifest.variants[0].when = '${expr(${env.widthPx} < 400)}';
    manifest.assets.push({
      type: 'viewTemplate',
      id: 'global_button',
      node: { type: 'button', events: actionNode.events },
    });
    expect(conflicts(640)).toMatchObject([
      { file: 'root.json', path: 'templates/global_button.events' },
    ]);
  });

  it.each(['widget', 'template root', 'template override'])(
    'preserves constant-backed %s events and refuses variant-dependent expansion',
    (owner) => {
      const seed = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
      const { files } = seed.bundle;
      const manifest = files['root.json'] as TestManifest;
      const constantEvents = '${constant.widgetEvents}';
      const pressed = {
        type: 'pressed',
        action: 'press',
        effects: [
          { type: 'setProperty', field: 'labelProps.text', value: 'Display ${value} here' },
        ],
      };
      const released = { type: 'released', action: 'release' };
      manifest.assets.unshift(
        { type: 'constant', data: { pressed, released } },
        {
          type: 'constant',
          data: { widgetEvents: ['${constant.pressed}', '${constant.released}'] },
        },
      );
      if (owner !== 'widget') {
        manifest.assets.push({
          type: 'viewTemplate',
          id: 'caption',
          node: { type: 'label', ...(owner === 'template root' && { events: constantEvents }) },
        });
      }
      const widget =
        owner === 'widget'
          ? { type: 'label', id: 'open', events: constantEvents }
          : {
              type: 'templateRef',
              id: 'open',
              templateId: 'caption',
              ...(owner === 'template override' && {
                overrides: { '.': { events: constantEvents } },
              }),
            };
      files['screens/home.json'] = {
        ...(files['screens/home.json'] as JsonUiScreenAsset),
        children: [widget],
      };

      const wire = () =>
        applyStudioOpsBatch(seed, {
          ops: [
            { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'detail', action: 'go' },
          ],
        }).bundle;
      const result = wire();
      const edited = findNodeInBundle(result, '/home/open');
      const events = owner === 'widget' ? edited.events : edited.overrides?.['.']?.events;
      expect(events).toEqual([pressed, released, { type: 'clicked', action: 'go' }]);
      expect(result.files['flows/main.json']).toMatchObject({
        transitions: [{ from: ['home'], action: 'go', to: 'detail' }],
      });

      manifest.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [{ type: 'constant', data: { widgetEvents: [released] } }],
        },
      ];
      const beforeWiring = structuredClone(seed.bundle);
      expect(wire).toThrow(/events resolve differently across manifest variants/i);
      expect(seed.bundle).toEqual(beforeWiring);
    },
  );

  it('refuses to inline events for a variant-owned screen when another variant can override them', () => {
    const seed = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
    const { files } = seed.bundle;
    const manifest = files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
    delete files['flows/main.json'];
    const pressed = { type: 'pressed', action: 'press' };
    const released = { type: 'released', action: 'release' };
    manifest.assets.unshift({ type: 'constant', data: { widgetEvents: [pressed, released] } });
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          {
            type: 'viewScreen',
            id: 'wide',
            children: [{ type: 'button', id: 'open', events: '${constant.widgetEvents}' }],
          },
        ],
      },
      {
        when: '${expr(${env.widthPx} <= 400)}',
        assets: [{ type: 'constant', data: { widgetEvents: [released] } }],
      },
    ];
    const wire = () =>
      applyStudioOpsBatch(seed, {
        ops: [{ op: 'wire_flow', sourcePath: '/wide/open', targetScreenId: 'detail' }],
      });
    // The edit runs at 480px, but both variants load at 400px.
    expect(wire).toThrow(/events resolve differently across manifest variants/i);

    manifest.variants[1].when = '${expr(${env.widthPx} < 400)}';
    const { bundle, meta } = wire();
    const wide = resolveStudioAsset(bundle, 'viewScreen', 'wide', meta.canvasResolution)?.asset;
    expect(wide?.children?.[0].events).toEqual([
      pressed,
      released,
      { type: 'clicked', action: 'nav_wide_to_detail' },
    ]);
  });

  it.each(['list', 'constant'])(
    'rewires a shared constant-backed route with a %s source expression using a distinct action',
    (sourceFormat) => {
      const seed = seedHome([
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        { op: 'upsert_screen', screenId: 'settings', activate: false },
        {
          op: 'insert_nodes',
          nodes: [{ type: 'button', id: 'open', events: [{ type: 'clicked', action: 'go' }] }],
        },
      ]);
      const { files } = seed.bundle;
      (files['root.json'] as TestManifest).assets.unshift({
        type: 'constant',
        data: {
          source: 'home',
          other: 'detail',
          sources: ['home', 'detail'],
          action: 'go',
          target: 'detail',
        },
      });
      const flow = files['flows/main.json'] as JsonUiScreenFlow;
      flow.screens = ['home', 'detail', 'settings'];
      const original = {
        from:
          sourceFormat === 'list'
            ? ['${constant.source}', '${constant.other}']
            : '${constant.sources}',
        action: '${constant.action}',
        to: '${constant.target}',
      };
      files['flows/main.json'] = { ...flow, transitions: [original] };
      const rewire = (targetScreenId: string) =>
        applyStudioOpsBatch(seed, {
          ops: [{ op: 'wire_flow', sourcePath: '/home/open', targetScreenId }],
        }).bundle;
      expect(rewire('detail').files['flows/main.json']).toMatchObject({ transitions: [original] });
      const updated = rewire('settings');
      const expectedRemainingFrom = sourceFormat === 'list' ? ['${constant.other}'] : ['detail'];
      expect(updated.files['flows/main.json']).toMatchObject({
        transitions: [
          { from: expectedRemainingFrom, action: '${constant.action}', to: '${constant.target}' },
          { from: ['home'], action: 'go', to: 'settings' },
        ],
      });
      expect(
        diagnoseBundleCompatibility(updated).filter(
          ({ severity, message }) => severity === 'error' || message.includes('E060'),
        ),
      ).toEqual([]);
    },
  );

  it('adds shorthand button text beside an icon and honors an authored label', () => {
    const icon = { type: 'image', id: 'icon' };
    const result = seedHome([
      {
        op: 'upsert_screen',
        screenId: 'home',
        children: [{ type: 'button', id: 'save', text: 'Save', children: [icon] }],
      },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          {
            type: 'button',
            id: 'submit',
            text: 'Fallback',
            children: [icon, { type: 'Label', id: 'caption', text: 'Submit' }],
          },
          { type: 'button', id: 'only_icon', children: [icon] },
        ],
      },
    ]);
    const children = (id: string) => findNodeInBundle(result.bundle, `/home/${id}`)?.children;
    expect(children('save')).toEqual([
      expect.objectContaining({ type: 'image', id: 'icon' }),
      expect.objectContaining({ type: 'label', labelProps: { text: 'Save' } }),
    ]);
    expect(children('submit')?.filter((child) => child.type === 'label')).toEqual([
      expect.objectContaining({ id: 'caption', labelProps: { text: 'Submit' } }),
    ]);
    expect(children('only_icon')).toEqual([expect.objectContaining({ type: 'image' })]);
  });

  it('resolves option counts through active variant overrides and leaves unknown counts open', () => {
    const project = seedHome();
    const resolution = project.meta.canvasResolution;
    const root = project.bundle.files['root.json'] as { assets: unknown[]; variants: unknown[] };
    root.assets.unshift({ type: 'constant', data: { options: ['One'] } });
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          { type: 'constant', data: { options: 'One\nTwo\nThree' } },
          { type: 'constant', data: { alias: '${constant.options}' } },
        ],
      },
    ];
    expect(getStudioBindingOptionCount(project.bundle, resolution, '${constant.alias}')).toBe(3);
    expect(
      getStudioBindingOptionCount(
        project.bundle,
        { ...resolution, width: 320 },
        '${constant.options}',
      ),
    ).toBe(1);
    expect(
      getStudioBindingOptionCount(project.bundle, resolution, '${constant.missing}'),
    ).toBeUndefined();
    const target = { nodePath: '/home/roller', fieldPath: 'rollerProps.selectedIndex' };
    expect(getSimBindingValueError('choice', target, '2')).toBeUndefined();
    expect(getSimBindingValueError('choice', target, '-1')).toMatch(/non-negative integer/);
  });

  it('validates only registered fonts and the image IDs loaded at the simulated resolution', () => {
    const { bundle, meta } = seedHome();
    const manifest = bundle.files['root.json'] as TestManifest;
    bundle.files['fontSet.json'] = {
      type: 'fontSet',
      fonts: [{ id: 'brand', kind: 'file', src: 'brand.ttf' }],
    };
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          { type: 'constant', data: { banner: 'wide_banner' } },
          {
            type: 'imageSet',
            images: [{ id: '${constant.banner}', src: 'banner.png', width: 72, height: 32 }],
          },
        ],
      },
    ];
    const validate = (
      fieldPath: string,
      value: string,
      width = meta.canvasResolution.width,
      registeredFontIds?: string[],
    ) =>
      getSimBindingValueError('resource', { fieldPath, nodePath: '/home/widget' }, value, {
        bundle,
        resolution: { ...meta.canvasResolution, width },
        registeredFontIds,
      });
    for (const font of ['default', 'zh_CN']) {
      expect(validate('style.font', font)).toBeUndefined();
    }
    expect(validate('style.font', 'brand')).toMatch(/unknown font resource id 'brand'/);
    expect(validate('style.font', 'undeclared')).toMatch(/unknown font resource id 'undeclared'/);
    expect(validate('style.font', 'runtime_font', 480, ['runtime_font'])).toBeUndefined();
    expect(validate('style.font', 'default', 480, [])).toMatch(
      /unknown font resource id 'default'/,
    );
    expect(validate('stateStyles.pressed.font', 'default')).toMatch(
      /stateStyles and partStyles do not support font/,
    );
    expect(validate('imageProps.src', 'wide_banner')).toBeUndefined();
    expect(validate('imageProps.src', '')).toBeUndefined();
    expect(validate('imageProps.src', 'wide_banner', 320)).toMatch(
      /unknown image resource id 'wide_banner'/,
    );
  });

  it('lists nested authored bindings and validates the effective roller options', () => {
    const { bundle, meta } = seedHome();
    const screen = bundle.files['screens/home.json'] as JsonUiScreenAsset;
    screen.children = [{ type: 'templateRef', id: 'outer', templateId: 'controls' }];
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.push(
      {
        type: 'viewTemplate',
        id: 'roller',
        node: {
          type: 'roller',
          rollerProps: { options: ['One', 'Two', 'Three'], selectedIndex: 1 },
          bindings: { 'rollerProps.selectedIndex': 'masterKey' },
        },
      },
      {
        type: 'viewTemplate',
        id: 'controls',
        node: {
          type: 'container',
          children: [
            {
              type: 'templateRef',
              id: 'choice',
              templateId: 'roller',
              overrides: {
                '.': {
                  rollerProps: { options: ['One', 'Two'] },
                  bindings: { 'rollerProps.selectedIndex': 'choiceKey' },
                },
              },
            },
          ],
        },
      },
    );
    const resolution = meta.canvasResolution;
    const entries = listAllBindingsInBundle(bundle, resolution);
    expect(entries).toEqual([
      {
        screenId: 'home',
        nodePath: '/home/outer/choice',
        nodeId: 'choice',
        nodeType: 'roller',
        fieldPath: 'rollerProps.selectedIndex',
        storeKey: 'choiceKey',
        defaultValue: '1',
      },
    ]);
    expect(
      getSimBindingValueError('choiceKey', entries[0], '1', { bundle, resolution }),
    ).toBeUndefined();
    expect(getSimBindingValueError('choiceKey', entries[0], '2', { bundle, resolution })).toMatch(
      /out of range \(0\.\.1\)/,
    );
  });

  it.each([{ children: ['${constant.goButton}'] }, { children: '${constant.children}' }])(
    'prunes only unused styles when a constant supplies child content ($children)',
    ({ children }) => {
      const seed = seedHome([
        {
          op: 'upsert_tokens',
          constants: {
            goButton: { type: 'button', id: 'go', styleRefs: ['fixture.go'] },
            children: ['${constant.goButton}'],
          },
          styles: {
            'fixture.go': { bgColor: '#C46F44' },
            'fixture.unused': { bgColor: '#000000' },
          },
        },
      ]);
      const home = seed.bundle.files['screens/home.json'] as JsonUiNode;
      seed.bundle.files['screens/home.json'] = { ...home, children };

      const result = applyStudioOpsBatch(seed, { ops: [{ op: 'prune_unused_assets' }] });

      expect(result.bundle.files['styles/fixture.json']).toEqual({
        type: 'styleSet',
        styles: { 'fixture.go': { bgColor: '#C46F44' } },
      });
      expect(result.bundle.files['screens/home.json']).toMatchObject({ children });
    },
  );

  it('preserves other sources of an existing navigation action when rewiring one widget', () => {
    const seed = seedHome([
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          { type: 'button', id: 'go', text: 'Go', events: [{ type: 'clicked', action: 'go' }] },
        ],
      },
      { op: 'upsert_screen', screenId: 'settings', activate: false },
      { op: 'upsert_screen', screenId: 'details', activate: false },
    ]);
    const flow = seed.bundle.files['flows/main.json'] as JsonUiScreenFlow;
    flow.transitions = [
      { from: ['home', 'settings'], action: 'go', to: 'details' },
      { from: [], action: 'open_settings', to: 'settings' },
    ];

    const result = applyStudioOpsBatch(seed, {
      ops: [
        { op: 'wire_flow', sourcePath: '/home/go', targetScreenId: 'settings', action: 'new_go' },
      ],
    });
    expect(findNodeInBundle(result.bundle, '/home/go')?.events).toEqual([
      { type: 'clicked', action: 'new_go' },
    ]);
    expect(result.bundle.files['flows/main.json']).toMatchObject({
      transitions: [
        { from: ['settings'], action: 'go', to: 'details' },
        { from: [], action: 'open_settings', to: 'settings' },
        { from: ['home'], action: 'new_go', to: 'settings' },
      ],
    });
  });

  it.each([
    ['Clicked', 'clicked'],
    ['value_changed', 'valueChanged'],
  ] as const)(
    'rewires the imported runtime enum %s as %s without appending a competing navigation action',
    (importedType, eventType) => {
      const seed = seedHome([
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [{ type: 'button', id: 'go', text: 'Go' }],
        },
        { op: 'upsert_screen', screenId: 'old_screen', activate: false },
        { op: 'upsert_screen', screenId: 'new_screen', activate: false },
      ]);
      const node = findNodeInBundle(seed.bundle, '/home/go')!;
      node.events = [{ type: importedType as JsonUiEventType, action: 'previous' }];
      const flow = seed.bundle.files['flows/main.json'] as JsonUiScreenFlow;
      flow.transitions = [{ from: ['home'], action: 'previous', to: 'old_screen' }];

      const result = applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'wire_flow',
            sourcePath: '/home/go',
            targetScreenId: 'new_screen',
            eventType,
            action: 'next',
          },
        ],
      });
      expect(findNodeInBundle(result.bundle, '/home/go')?.events).toEqual([
        { type: importedType, action: 'next' },
      ]);
      expect(result.bundle.files['flows/main.json']).toMatchObject({
        transitions: [{ from: ['home'], action: 'next', to: 'new_screen' }],
      });
    },
  );

  it('removes only navigation routes newly orphaned by delete_nodes', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      {
        op: 'insert_nodes',
        nodes: [
          { type: 'button', id: 'remove_me', events: [{ type: 'clicked', action: 'open' }] },
          { type: 'button', id: 'stay', events: [{ type: 'clicked', action: 'options' }] },
        ],
      },
    ]);
    const flow = seed.bundle.files['flows/main.json'] as JsonUiScreenFlow;
    const routes = [
      { from: ['home'], action: 'open', to: 'detail' },
      { from: ['home'], action: 'options', to: 'detail' },
      { from: ['home'], action: 'backend_event', to: 'detail' },
    ];
    flow.transitions = routes;
    const result = applyStudioOpsBatch(seed, {
      ops: [{ op: 'delete_nodes', paths: ['/home/remove_me'] }],
    });
    expect(findNodeInBundle(result.bundle, '/home/remove_me')).toBeNull();
    expect(result.bundle.files['flows/main.json']).toMatchObject({ transitions: routes.slice(1) });
    expect(flow.transitions).toEqual(routes);
  });

  it('limits delete_nodes to the current selection when paths are also supplied', () => {
    const seed = seedHome([
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          { type: 'label', id: 'selected' },
          { type: 'label', id: 'other' },
        ],
      },
    ]);
    const ops: StudioAgentOp[] = [
      { op: 'delete_nodes', useSelection: true, paths: ['/home/other'] },
    ];
    const result = applyStudioOpsBatch({ ...seed, selectedPaths: ['/home/selected'] }, { ops });
    expect(findNodeInBundle(result.bundle, '/home/selected')).toBeFalsy();
    expect(findNodeInBundle(result.bundle, '/home/other')).toBeTruthy();
    expect(() => applyStudioOpsBatch({ ...seed, selectedPaths: ['/home'] }, { ops })).toThrow(
      /requires at least one non-root node path/,
    );
  });

  it('merges flat and wrapped part style fields while preserving existing state styles', () => {
    const seed = seedHome();
    seed.bundle.files['styles/hub.json'] = {
      type: 'styleSet',
      styles: {
        'fixture.slider': {
          partStyles: {
            indicator: {
              bgColor: '#334155',
              stateStyles: { pressed: { bgColor: '#F59E0B', borderWidth: '1dp' } },
            },
          },
        },
      },
    };
    const result = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'upsert_tokens',
          styles: { 'fixture.slider': { partStyles: { indicator: { style: { radius: '8dp' } } } } },
        },
        {
          op: 'upsert_tokens',
          styles: { 'fixture.slider': { partStyles: { indicator: { bgOpacity: 180 } } } },
        },
      ],
    });

    const styleSet = result.bundle.files['styles/hub.json'] as { styles: Record<string, unknown> };
    expect(styleSet.styles['fixture.slider']).toEqual({
      partStyles: {
        indicator: {
          style: { bgColor: '#334155', radius: '8dp', bgOpacity: 180 },
          stateStyles: { pressed: { bgColor: '#F59E0B', borderWidth: '1dp' } },
        },
      },
    });
  });

  it('merges nested token updates at the same depth as dot paths', () => {
    const seed = seedHome([
      {
        op: 'upsert_tokens',
        constants: { layout: { card: { padding: 8, gap: 4, stops: [1, 2] }, pageGap: 12 } },
      },
    ]);
    const nested = applyStudioOpsBatch(seed, {
      ops: [{ op: 'upsert_tokens', constants: { layout: { card: { radius: 16, stops: [3] } } } }],
    });
    const dotted = applyStudioOpsBatch(seed, {
      ops: [
        { op: 'upsert_tokens', constants: { 'layout.card.radius': 16, 'layout.card.stops': [3] } },
      ],
    });

    expect(nested.bundle.files['constants/default.json']).toEqual(
      dotted.bundle.files['constants/default.json'],
    );
    expect(nested.bundle.files['constants/default.json']).toMatchObject({
      data: { layout: { card: { padding: 8, gap: 4, radius: 16, stops: [3] }, pageGap: 12 } },
    });
    expect(() =>
      applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'upsert_tokens',
            constants: { layout: { card: JSON.parse('{"__proto__":{"layout":4}}') } },
          },
        ],
      }),
    ).toThrow(/Forbidden token key segment/);
  });

  it('replaces instance override colors in every style layer within the requested screen', () => {
    const oldColor = '#223344';
    const newColor = '#AA44CC';
    const overrides = {
      '.': {
        style: { bgColor: oldColor },
        stateStyles: { checked: { bgColor: oldColor } },
        partStyles: {
          indicator: {
            style: { bgColor: oldColor },
            stateStyles: { checked: { bgColor: oldColor } },
          },
        },
      },
    };
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'settings', activate: false },
      {
        op: 'upsert_template',
        templateId: 'toggle',
        node: { type: 'switch', style: { bgColor: oldColor } },
      },
      {
        op: 'instantiate_template',
        templateId: 'toggle',
        parentPath: '/home',
        id: 'toggle',
        overrides,
      },
      {
        op: 'instantiate_template',
        templateId: 'toggle',
        parentPath: '/settings',
        id: 'toggle',
        overrides,
      },
    ]);
    const result = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'batch_replace_color',
          fromColor: oldColor,
          toColor: newColor,
          scopeScreenId: 'home',
        },
      ],
    });

    expect(findNodeInBundle(result.bundle, '/home/toggle')?.overrides).toMatchObject({
      '.': {
        style: { bgColor: newColor },
        stateStyles: { checked: { bgColor: newColor } },
        partStyles: {
          indicator: {
            style: { bgColor: newColor },
            stateStyles: { checked: { bgColor: newColor } },
          },
        },
      },
    });
    expect(findNodeInBundle(result.bundle, '/settings/toggle')?.overrides).toMatchObject(overrides);
    expect(result.bundle.files['templates/toggle.json']).toEqual(
      seed.bundle.files['templates/toggle.json'],
    );
  });

  it('patches the child label of a template button and keeps instance-local styling', () => {
    const seed = seedHome([
      {
        op: 'upsert_template',
        templateId: 'scene_button',
        node: {
          type: 'button',
          children: [
            { type: 'label', id: 'caption', text: 'Scene', style: { font: '${font.default}' } },
          ],
        },
      },
      {
        op: 'instantiate_template',
        templateId: 'scene_button',
        parentPath: '/home',
        id: 'scene',
        overrides: { caption: { style: { textColor: '#445566' } } },
      },
    ]);
    const result = applyStudioOpsBatch(seed, {
      ops: [
        { op: 'patch_nodes', targets: ['/home/scene'], text: '场景', style: { radius: '12dp' } },
      ],
    });

    const overrides = findNodeInBundle(result.bundle, '/home/scene')?.overrides;
    expect(overrides?.caption).toEqual({
      labelProps: { text: '场景' },
      style: { font: '${font.zh_CN}', textColor: '#445566' },
    });
    expect(overrides?.['.']).toMatchObject({ style: { radius: '12dp' } });
    expect(overrides?.['.']).not.toHaveProperty('labelProps');
    expect(result.bundle.files['templates/scene_button.json']).toEqual(
      seed.bundle.files['templates/scene_button.json'],
    );
  });

  it('rejects widget-specific overrides that would break a shared screen in another variant', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    (files['screens/home.json'] as JsonUiScreenAsset).children = [
      { type: 'templateRef', id: 'instance', templateId: '${constant.master}' },
    ];
    const scopedMaster = (id: string, field: JsonUiNode) => [
      { type: 'constant', data: { master: id } },
      { type: 'viewTemplate', id, node: { type: 'container', children: [field] } },
    ];
    (files['root.json'] as TestManifest).variants = [
      {
        when: '${expr(${env.widthPx} < 400)}',
        assets: scopedMaster('narrow_field', {
          type: 'label',
          id: 'field',
          labelProps: { text: 'Narrow' },
        }),
      },
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: scopedMaster('wide_field', {
          type: 'textInput',
          id: 'field',
          textInputProps: { text: 'Wide' },
        }),
      },
    ];

    const patch = (fields: Partial<Extract<StudioAgentOp, { op: 'patch_nodes' }>>) =>
      applyStudioOpsBatch(seed, {
        ops: [{ op: 'patch_nodes', targets: ['/home/instance'], ...fields }],
      });
    for (const fields of [
      { overrideTarget: 'field', text: 'New text' },
      { overrideTarget: 'field', textInputProps: { placeholder: 'New placeholder' } },
      { overrides: { field: { text: 'New text' } } },
    ]) {
      expect(() => patch(fields)).toThrow(
        /sub-node 'field'.*variant 1.*label does not support 'textInputProps'/,
      );
    }
    expect(findNodeInBundle(seed.bundle, '/home/instance')?.overrides).toBeUndefined();

    const edited = patch({ overrideTarget: 'field', style: { bgColor: '#123456' } });
    expect(findNodeInBundle(edited.bundle, '/home/instance')?.overrides).toEqual({
      field: { style: { bgColor: '#123456' } },
    });
  });

  it.each([true, false])(
    'syncs the active master and retains style overrides when variants use different masters: %s',
    (differentMasters) => {
      const { bundle, meta } = seedHome();
      const manifest = bundle.files['root.json'] as TestManifest;
      const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      const overrides = { '.': { style: { bgColor: '#B02020' }, placement: { width: '80dp' } } };
      home.children = [{ type: 'templateRef', id: 'instance', templateId: 'tile', overrides }];
      manifest.assets = manifest.assets.map((entry) =>
        entry === 'screens/home.json' ? home : entry,
      );
      delete bundle.files['screens/home.json'];

      const master = (bgColor: string) => ({
        type: 'viewTemplate',
        id: 'tile',
        node: { type: 'container', style: { bgColor } },
      });
      const wideMaster = master('#222222');
      const narrowMaster = master('#203080');
      bundle.files['templates/tile.json'] = wideMaster;
      if (differentMasters) {
        manifest.variants = [
          { when: '${expr(${env.widthPx} < 400)}', assets: [narrowMaster] },
          { when: '${expr(${env.widthPx} >= 400)}', assets: ['./templates/tile.json'] },
        ];
      } else {
        manifest.assets.unshift('templates/tile.json');
      }

      const resolution = meta.canvasResolution;
      const updated = pushInstanceOverridesToTemplateInBundle(
        bundle,
        '/home/instance',
        resolution,
      ).bundle;
      const narrow = { ...resolution, width: 320 };
      expect(
        resolveStudioAsset(updated, 'viewTemplate', 'tile', resolution)?.asset.node.style?.bgColor,
      ).toBe('#B02020');
      expect(
        resolveStudioAsset(updated, 'viewTemplate', 'tile', narrow)?.asset.node.style?.bgColor,
      ).toBe(differentMasters ? '#203080' : '#B02020');
      expect(
        resolveStudioAsset(updated, 'viewScreen', 'home', narrow)?.asset.children?.[0].overrides,
      ).toEqual(differentMasters ? overrides : { '.': { placement: { width: '80dp' } } });
      expect(wideMaster.node.style.bgColor).toBe('#222222');
    },
  );

  it('checks E031 in overlapping shipped variants outside the current canvas', () => {
    const { bundle } = seedHome();
    const root = bundle.files['root.json'] as TestManifest;
    root.variants = [
      {
        id: 'readout',
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [
          { type: 'constant', data: { key: 'readout_only' } },
          {
            type: 'viewTemplate',
            id: 'reading',
            node: { type: 'label', labelProps: { text: '0' } },
          },
          {
            type: 'viewScreen',
            id: 'meters',
            children: [
              {
                type: 'templateRef',
                id: 'display',
                templateId: 'reading',
                overrides: { '.': { bindings: { 'labelProps.text': '${constant.key}' } } },
              },
            ],
          },
        ],
      },
      {
        id: 'slider',
        when: '${expr(${env.widthPx} >= 500)}',
        assets: ['screens/controls.json', { type: 'constant', data: { key: 'reading' } }],
      },
      {
        id: 'tall',
        when: '${expr(${env.heightPx} > 400)}',
        assets: [{ type: 'styleSet', styles: { tall: { radius: 4 } } }],
      },
    ];
    bundle.files['screens/controls.json'] = {
      type: 'viewScreen',
      id: 'controls',
      children: [{ type: 'slider', id: 'knob', bindings: { 'rangeProps.value': 'reading' } }],
    };
    const conflicts = (width: number) =>
      diagnoseBundleCompatibility(bundle, { width, height: 480, density: 1 }).filter(
        ({ message }) => message.includes('E031'),
      );
    expect(conflicts(480)).toMatchObject([
      { nodePath: '/meters/display', message: expect.stringMatching(/E031.*"reading"/) },
    ]);
    expect(conflicts(480)[0]).not.toHaveProperty('fixKind');
    expect(conflicts(640)).toMatchObject([
      { nodePath: '/meters/display', fixKind: 'split-aot-binding-key' },
    ]);

    // The two binding assets and the key override can come from three registrations.
    root.variants[1].assets.pop();
    root.variants[2].assets.push({ type: 'constant', data: { key: 'reading' } });
    expect(conflicts(480)).toMatchObject([{ nodePath: '/meters/display' }]);
    root.variants.push({
      when: '${expr(${env.widthPx} >= 500 && ${env.heightPx} > 400)}',
      assets: [{ type: 'constant', data: { key: 'readout_only' } }],
    });
    expect(conflicts(480)).toEqual([]);
    root.variants.pop();

    root.variants[1].when = '${expr(${env.widthPx} < 400)}';
    expect(conflicts(480)).toEqual([]);
    expect(conflicts(320)).toEqual([]);

    root.variants[0].assets.push({ type: 'constant', data: { key: 'reading' } });
    root.variants[0].when = '${expr(${env.widthPx} < 400 || ${env.widthPx} > 500)}';
    root.variants[1].when = '${expr(400 <= ${env.widthPx} && ${env.widthPx} <= 500)}';
    expect(conflicts(480)).toEqual([]);
  });

  it('checks E031, E060, and flow ownership after three mixed-dimension variants load', () => {
    const { bundle } = seedHome();
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = [
      ...manifest.assets.filter((entry) => entry !== 'flows/main.json'),
      { type: 'constant', data: { textKey: 'display', action: 'other', member: 'extra' } },
      ...['wide_detail', 'tall_detail', 'extra'].map((id) => ({
        type: 'viewScreen',
        id,
        children: [],
      })),
    ];
    delete bundle.files['flows/main.json'];
    manifest.variants = [
      {
        id: 'wide',
        when: '${expr(${env.widthPx} >= 600)}',
        assets: [
          {
            type: 'viewScreen',
            id: 'wide',
            children: [{ type: 'slider', id: 'knob', bindings: { 'rangeProps.value': 'level' } }],
          },
          {
            type: 'screenFlow',
            id: 'wide_flow',
            screens: ['wide', 'wide_detail'],
            initial: 'wide',
            transitions: [{ from: ['wide'], action: 'open', to: 'wide_detail' }],
          },
        ],
      },
      {
        id: 'tall',
        when: '${expr(700 <= ${env.heightPx})}',
        assets: [
          {
            type: 'viewScreen',
            id: 'tall',
            children: [
              {
                type: 'label',
                id: 'readout',
                bindings: { 'labelProps.text': '${constant.textKey}' },
              },
            ],
          },
          {
            type: 'screenFlow',
            id: 'tall_flow',
            screens: ['tall', 'tall_detail', '${constant.member}'],
            initial: 'tall',
            transitions: [{ from: ['wide'], action: '${constant.action}', to: 'tall_detail' }],
          },
        ],
      },
      {
        id: 'dense',
        when: '${expr(${env.density} == 1.5)}',
        assets: [
          { type: 'constant', data: { textKey: 'level', action: 'open', member: 'wide_detail' } },
        ],
      },
    ];
    const conflicts = () =>
      diagnoseBundleCompatibility(bundle, { width: 480, height: 480, density: 1 })
        .map(({ message }) => message)
        .filter((message) => /E031|E060|同时被多个 screenFlow/.test(message));
    const expected = [
      expect.stringMatching(/E031.*variant wide \+ variant tall \+ variant dense.*"level"/),
      expect.stringMatching(/E060.*"open".*wide_detail.*tall_detail/),
      expect.stringMatching(/"wide_detail".*同时被多个 screenFlow/),
    ];
    expect(conflicts()).toEqual(expect.arrayContaining(expected));
    manifest.variants.push({
      when: '${expr(${env.widthPx} >= 600 && ${env.heightPx} >= 700 && ${env.density} == 1.5)}',
      assets: [
        { type: 'constant', data: { textKey: 'display', action: 'other', member: 'extra' } },
      ],
    });
    expect(conflicts()).toEqual([]);
    manifest.variants.pop();

    // The conservative search still checks triples when a predicate depends on derived dp metrics.
    manifest.variants[2].when = '${expr(${env.widthDp} >= 320dp && ${env.density} == 1.5)}';
    expect(conflicts()).toEqual(expect.arrayContaining(expected));
    manifest.variants[1].when = '${expr(${env.widthPx} < 600 && 700 <= ${env.heightPx})}';
    expect(conflicts()).toEqual([]);
  });

  it('reports unverified combinations when the manifest preflight reaches its limit', () => {
    const { bundle } = seedHome();
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.variants = ['widthPx', 'heightPx'].flatMap((axis) =>
      Array.from({ length: 24 }, (_, i) => ({
        when: `\${expr(\${env.${axis}} == ${i + 300})}`,
        assets: [{ type: 'constant', data: { [axis]: i } }],
      })),
    );
    expect(diagnoseBundleCompatibility(bundle)).toContainEqual({
      severity: 'error',
      category: 'compatibility',
      file: 'root.json',
      path: 'variants',
      message: expect.stringMatching(/E031、E060.*未验证/),
    });
  });

  it('resolves manifest template references only in scopes that load the standalone screen', () => {
    const { bundle } = seedHome();
    const manifest = bundle.files['root.json'] as TestManifest;
    const screenPath = 'screens/home.json';
    const home = bundle.files[screenPath] as JsonUiScreenAsset;
    (home.node ?? home).children = [
      { type: 'templateRef', id: 'tile', templateId: '${constant.templateId}' },
    ];
    const templateAssets: unknown[] = [
      { type: 'constant', data: { templateId: 'inline_tile' } },
      { type: 'viewTemplate', id: 'inline_tile', node: { type: 'container' } },
    ];
    const errors = (width: number) =>
      diagnoseBundleCompatibility(bundle, { width, height: 480, density: 1 }).filter(
        ({ path, severity }) => path === '/home/tile' && severity === 'error',
      );
    manifest.assets.push(...templateAssets);
    expect(errors(480)).toEqual([]);

    manifest.assets = manifest.assets.filter((asset) => !templateAssets.includes(asset));
    manifest.variants = [{ when: '${expr(${env.widthPx} >= 600)}', assets: templateAssets }];
    expect(errors(640)).toMatchObject([
      { category: 'reference', file: screenPath, message: expect.stringContaining('base assets') },
    ]);
    expect(errors(480)).toMatchObject([{ category: 'reference', file: screenPath }]);

    manifest.assets = manifest.assets.filter((asset) => asset !== screenPath);
    manifest.variants.push({
      when: '${expr(${env.widthPx} < 600)}',
      assets: [screenPath],
    });
    expect(errors(480)).toMatchObject([{ category: 'reference', file: screenPath }]);
  });

  it.each(['base', 'variant'])(
    'checks every loaded screenFlow member in its %s registration',
    (registration) => {
      const { bundle, meta } = seedHome([
        { op: 'upsert_screen', screenId: 'detail', activate: false },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const flowPath = 'flows/main.json';
      const detailPath = 'screens/detail.json';
      root.assets = root.assets.filter(
        (asset) => asset !== detailPath && (registration === 'base' || asset !== flowPath),
      );
      root.assets.unshift({
        type: 'constant',
        data: {
          members: ['home', 'detail'],
          detail: 'detail',
          route: { from: ['detail'], action: 'return', to: 'detail' },
        },
      });
      bundle.files[flowPath] = {
        type: 'screenFlow',
        id: 'main',
        screens: '${constant.members}',
        initial: '${constant.detail}',
        transitions: ['${constant.route}'],
      };
      root.variants = [
        { id: 'wide', when: '${expr(${env.widthPx} >= 450)}', assets: [detailPath] },
      ];
      if (registration === 'variant') {
        root.variants.push({
          id: 'routing',
          when: '${expr(${env.widthPx} >= 300)}',
          assets: [flowPath],
        });
      }
      const missing = () =>
        diagnoseBundleCompatibility(bundle, meta.canvasResolution).filter(
          ({ severity, message }) =>
            severity === 'error' && message.includes('不存在的屏幕 "detail"'),
        );
      expect(missing().map(({ path }) => path)).toEqual([
        'screenFlow.main.screens',
        'screenFlow.main.initial',
        'screenFlow.main.transitions[0].to',
        'screenFlow.main.transitions[0].from',
      ]);
      expect(missing()[0].message).toContain(
        registration === 'base' ? 'base assets' : 'variant routing',
      );
      if (registration === 'base') root.assets.push(detailPath);
      else root.variants[1].when = '${expr(${env.widthPx} >= 480)}';
      expect(missing()).toEqual([]);
    },
  );

  it.each([
    {
      templateWhen: '${expr(${env.widthPx} >= 300)}',
      screenWhen: '${expr(${env.widthPx} >= 400)}',
    },
    {
      templateWhen: '${expr(${env.widthDp} >= 300dp)}',
      screenWhen: '${expr(${env.widthDp} >= 400dp)}',
    },
    {
      templateWhen: '${expr(${env.widthPx} >= 300 || ${env.heightPx} >= 280)}',
      screenWhen: '${expr(${env.widthPx} >= 400 && ${env.heightPx} >= 200)}',
    },
  ])(
    'allows template instantiation when the screen condition implies $templateWhen',
    ({ templateWhen, screenWhen }) => {
      const seed = seedHome();
      const root = seed.bundle.files['root.json'] as TestManifest;
      const screenPath = 'screens/home.json';
      root.assets = root.assets.filter((asset) => asset !== screenPath);
      root.variants = [
        {
          id: 'widget',
          when: templateWhen,
          assets: [
            {
              type: 'viewTemplate',
              id: 'badge',
              node: { type: 'label', labelProps: { text: 'Badge' } },
            },
          ],
        },
        { id: 'screen', when: screenWhen, assets: [screenPath] },
      ];
      const instantiate = () =>
        applyStudioOpsBatch(seed, {
          ops: [
            {
              op: 'instantiate_template',
              templateId: 'badge',
              parentPath: '/home',
              id: 'badge_instance',
            },
          ],
        });
      expect(findNodeInBundle(instantiate().bundle, '/home/badge_instance')?.templateId).toBe(
        'badge',
      );
      // Both registrations still load at the preview width, but some screen sizes now lack the template.
      root.variants[0].when = templateWhen.replace('300', '450');
      if (templateWhen.includes('||')) root.variants[0].when = '${expr(${env.widthPx} >= 450)}';
      expect(instantiate).toThrow(/Template 'badge' is unavailable in variant screen/);
    },
  );

  it('allows complementary template registrations that cover every screen environment', () => {
    const seed = seedHome();
    const root = seed.bundle.files['root.json'] as TestManifest;
    const template = { type: 'viewTemplate', id: 'badge', node: { type: 'label' } };
    root.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [template] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [structuredClone(template)] },
    ];
    const patched = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'instantiate_template',
          templateId: 'badge',
          parentPath: '/home',
          id: 'badge_instance',
        },
      ],
    });
    expect(findNodeInBundle(patched.bundle, '/home/badge_instance')?.templateId).toBe('badge');
    expect(
      diagnoseBundleCompatibility(patched.bundle).filter(({ severity }) => severity === 'error'),
    ).toEqual([]);
  });

  it.each([
    { field: 'style', before: { style: '${constant.look}' }, patch: { style: { radius: 12 } } },
    {
      field: 'stateStyles.pressed',
      before: { state_styles: { pressed: '${constant.look}' } },
      patch: { stateStyles: { pressed: { radius: 12 } } },
    },
    {
      field: 'partStyles.knob',
      before: { partStyles: { knob: '${constant.knob}' } },
      patch: { partStyles: { knob: { style: { radius: 12 } } } },
    },
    {
      field: 'partStyles.knob.style',
      before: { partStyles: { knob: { style: '${constant.look}' } } },
      patch: { partStyles: { knob: { style: { radius: 12 } } } },
    },
  ])(
    'rejects a partial template override edit to a referenced $field',
    ({ field, before, patch }) => {
      const seed = seedHome([
        {
          op: 'upsert_tokens',
          constants: {
            look: { bgColor: '#164078', padding: 8 },
            knob: { style: { bgColor: '#459124' } },
          },
        },
        { op: 'upsert_template', templateId: 'tile', node: { type: 'slider' } },
        { op: 'instantiate_template', templateId: 'tile', parentPath: '/home', id: 'instance' },
      ]);
      findNodeInBundle(seed.bundle, '/home/instance')!.overrides = { '.': before };
      const original = structuredClone(seed.bundle);
      expect(() =>
        applyStudioOpsBatch(seed, {
          ops: [{ op: 'patch_nodes', targets: ['/home/instance'], overrides: { '.': patch } }],
        }),
      ).toThrow(
        expect.objectContaining({
          message: expect.stringContaining(`Cannot partially edit '${field}'`),
        }),
      );
      expect(seed.bundle).toEqual(original);
    },
  );

  it('rejects a style patch when only another loaded template definition uses an object reference', () => {
    const seed = seedHome([
      { op: 'upsert_tokens', constants: { look: { bgColor: '#164078', padding: 8 } } },
      { op: 'upsert_template', templateId: 'tile', node: { type: 'container' } },
      { op: 'instantiate_template', templateId: 'tile', parentPath: '/home', id: 'instance' },
    ]);
    const root = seed.bundle.files['root.json'] as TestManifest;
    const file = 'templates/tile.json';
    const narrow = structuredClone(seed.bundle.files[file]) as { node: JsonUiNode };
    Object.assign(narrow.node, { style: '${constant.look}' });
    root.assets = root.assets.filter((asset) => asset !== file);
    root.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [narrow] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [file] },
    ];
    expect(() =>
      applyStudioOpsBatch(seed, {
        ops: [{ op: 'patch_nodes', targets: ['/home/instance'], style: { radius: 12 } }],
      }),
    ).toThrow(/Cannot partially edit 'style'.*upsert_tokens/);
  });

  it('refuses partial template master and named part-style edits over object references', () => {
    const seed = seedHome([
      { op: 'upsert_tokens', constants: { look: { bgColor: '#164078', padding: 8 } } },
      { op: 'upsert_template', templateId: 'tile', node: { type: 'container' } },
    ]);
    const master = seed.bundle.files['templates/tile.json'] as { node: JsonUiNode };
    Object.assign(master.node, { style: '${constant.look}' });
    const styleFile = 'styles/object-backed.json';
    seed.bundle.files[styleFile] = {
      type: 'styleSet',
      styles: { 'hub.slider': { partStyles: { knob: { style: '${constant.look}' } } } },
    };
    const original = structuredClone(seed.bundle);
    expect(() =>
      applyStudioOpsBatch(seed, {
        ops: [{ op: 'patch_template_master', templateId: 'tile', style: { radius: 12 } }],
      }),
    ).toThrow(/Cannot partially edit 'style'.*upsert_tokens/);
    expect(() =>
      applyStudioOpsBatch(seed, {
        ops: [
          {
            op: 'upsert_tokens',
            styleFile,
            styles: { 'hub.slider': { partStyles: { knob: { radius: 12 } } } },
          },
        ],
      }),
    ).toThrow(/Cannot partially edit 'partStyles.knob.style'.*upsert_tokens/);
    expect(seed.bundle).toEqual(original);
    const edited = applyStudioOpsBatch(seed, {
      ops: [{ op: 'upsert_tokens', constants: { 'look.radius': 12 } }],
    });
    expect((edited.bundle.files['templates/tile.json'] as { node: JsonUiNode }).node.style).toBe(
      '${constant.look}',
    );
    expect(getStudioConstants(edited.bundle, seed.meta.canvasResolution).look).toMatchObject({
      bgColor: '#164078',
      padding: 8,
      radius: 12,
    });
  });

  it('prunes inline styleSets in place in base and variant assets and removes empty sets', () => {
    const seed = seedHome([
      { op: 'upsert_tokens', constants: { wideStyle: 'card.wide' } },
      { op: 'insert_nodes', nodes: [{ type: 'container', id: 'card', styleRefs: ['card.base'] }] },
    ]);
    const root = seed.bundle.files['root.json'] as TestManifest;
    const styleSet = (styles: Record<string, unknown>) => ({ type: 'styleSet', styles });
    const base = { bgColor: '#112233' };
    const wide = { bgColor: '#557788' };
    const baseAssets = root.assets.slice();
    root.assets.unshift(
      styleSet({ 'card.base': base, 'card.dead': {} }),
      styleSet({ 'card.empty': {} }),
    );
    const screen = {
      type: 'viewScreen',
      id: 'wide',
      children: [{ type: 'container', id: 'card', styleRefs: ['${constant.wideStyle}'] }],
    };
    const when = '${expr(${env.widthPx} >= 600)}';
    root.variants = [
      {
        id: 'wide',
        when,
        assets: [
          styleSet({ 'card.wide': wide, 'card.narrow_unused': {} }),
          screen,
          styleSet({ 'card.dead_variant': {} }),
        ],
      },
    ];
    const pruned = applyStudioOpsBatch(seed, {
      ops: [{ op: 'prune_unused_assets', targets: ['styles'] }],
    });
    expect(pruned.needsFullReload).toBe(true);
    expect(pruned.bundle.files['root.json']).toMatchObject({
      assets: [styleSet({ 'card.base': base }), ...baseAssets],
      variants: [{ id: 'wide', when, assets: [styleSet({ 'card.wide': wide }), screen] }],
    });
    expect(
      applyStudioOpsBatch(pruned, { ops: [{ op: 'prune_unused_assets', targets: ['styles'] }] })
        .changed,
    ).toBe(false);
  });

  it('resolves binding constants in offline E031 diagnostics and the companion-key repair', () => {
    const seed = seedHome([
      { op: 'upsert_tokens', constants: { readingKey: 'reading' } },
      {
        op: 'insert_nodes',
        nodes: [
          { type: 'slider', id: 'slider', bindings: { 'rangeProps.value': 'reading' } },
          {
            type: 'label',
            id: 'readout',
            bindings: { 'labelProps.text': '${constant.readingKey}' },
          },
        ],
      },
    ]);
    const e031 = (diagnostics: ReturnType<typeof diagnoseBundleCompatibility>) =>
      diagnostics.filter(({ message }) => message.includes('E031'));
    for (const diagnostics of [
      diagnoseBundleCompatibility(seed.bundle),
      diagnoseBundleCompatibility(seed.bundle, seed.meta.canvasResolution),
    ]) {
      expect(e031(diagnostics)).toMatchObject([
        { nodePath: '/home/readout', message: expect.stringContaining('"reading"') },
      ]);
    }
    const repaired = applyStudioOpsBatch(seed, {
      ops: [{ op: 'auto_repair', fixes: ['aot_binding_conflicts'] }],
    });
    expect(findNodeInBundle(repaired.bundle, '/home/readout')?.bindings).toEqual({
      'labelProps.text': 'reading_text',
    });
    expect(e031(diagnoseBundleCompatibility(repaired.bundle))).toEqual([]);
  });

  it('validates SDK scalar binding values before the runtime can defer them', () => {
    for (const fieldPath of [
      'commonProps.hidden',
      'commonProps.disabled',
      'commonProps.clickable',
      'commonProps.scrollable',
      'commonProps.pressLock',
      'commonProps.checkable',
      'commonProps.checked',
      'toggleProps.checked',
      'checkboxProps.checked',
      'frameViewProps.autoRegisterOutput',
      'textInputProps.password',
      'textInputProps.multiline',
      'keyboardProps.popovers',
      'style.arcRounded',
      'stateStyles.pressed.arcRounded',
      'partStyles.indicator.stateStyles.checked.arcRounded',
    ]) {
      const target = { fieldPath, nodePath: '/later/widget' };
      expect(getSimBindingValueError('key', target, 'maybe'), fieldPath).toMatch(/boolean/);
      expect(getSimBindingValueError('key', target, ' 1 '), fieldPath).toBeUndefined();
      expect(normalizeSimBindingValue(fieldPath, ' 1 '), fieldPath).toBe('true');
    }

    const cases = [
      ['rangeProps.min', '2.5', '-10'],
      ['commonProps.angle', '2147483648', '180'],
      ['imageProps.recolorOpacity', '256', '255'],
      ['dropdownProps.selectedIndex', '2147483648', '0'],
      ['placement.flexGrow', '-1', '1'],
      ['placement.gridRowSpan', 'two', '2'],
      ['partStyles.indicator.arcOpacity', '0.5', '128'],
      ['stateStyles.pressed.radius', '8sp', '8.5dp'],
      ['style.padding', '0x.p3dp', '0x1.2p3dp'],
      ['style.fontSize', '12px', '12sp'],
      ['imageProps.pivotX', '50dp', '-25.5%'],
      ['keyboardProps.iconSize', 'wrap', '16dp'],
      ['placement.width', '-50%', 'match'],
      ['placement.y', 'wrap', '12.5%'],
      ['placement.aspectRatio', '16:0', '16:9'],
      ['layout.gridTemplateColumns', '[1.5, null]', '[12, "50%", "wrap", "2.5dp"]'],
      ['layout.gridTemplateRows', '[2.0]', '[2]'],
    ];
    for (const [fieldPath, invalid, valid] of cases) {
      const target = { fieldPath, nodePath: '/later/widget' };
      expect(getSimBindingValueError('key', target, invalid), fieldPath).toBeDefined();
      expect(getSimBindingValueError('key', target, valid), fieldPath).toBeUndefined();
    }
  });

  it('accepts a hyphenated instance ID as a wire_flow target in the same batch', () => {
    const result = seedHome([
      { op: 'upsert_screen', screenId: 'settings', activate: false },
      { op: 'upsert_template', templateId: 'tile', node: { type: 'button', text: 'Settings' } },
      { op: 'instantiate_template', templateId: 'tile', parentPath: '/home', id: 'scene-tile-2' },
      {
        op: 'wire_flow',
        sourcePath: '/home/scene-tile-2',
        targetScreenId: 'settings',
        action: 'open',
      },
    ]);

    expect(findNodeInBundle(result.bundle, '/home/scene-tile-2')?.overrides?.['.']?.events).toEqual(
      [{ type: 'clicked', action: 'open' }],
    );
  });

  it('preserves inherited events when wire_flow targets a constant-backed templateRef', () => {
    const seed = seedHome([{ op: 'upsert_screen', screenId: 'detail', activate: false }]);
    const { files } = seed.bundle;
    const effects = [
      { type: 'setProperty', target: '/home/caption', field: 'labelProps.text', value: 'Opened' },
    ];
    const events = [
      { type: 'clicked', effects },
      { type: 'pressed', effects },
    ];
    const manifest = files['root.json'] as TestManifest;
    manifest.assets.unshift(
      { type: 'constant', data: { buttonTemplate: 'button_tile' } },
      { type: 'viewTemplate', id: 'button_tile', node: { type: 'button', events } },
    );
    (files['screens/home.json'] as JsonUiScreenAsset).children = [
      { type: 'templateRef', id: 'tile', templateId: '${constant.buttonTemplate}' },
      { type: 'label', id: 'caption', labelProps: { text: 'Ready' } },
    ];

    const { bundle } = applyStudioOpsBatch(seed, {
      ops: [
        {
          op: 'wire_flow',
          sourcePath: '/home/tile',
          targetScreenId: 'detail',
          action: 'open_detail',
        },
      ],
    });
    expect(findNodeInBundle(bundle, '/home/tile')?.overrides?.['.']?.events).toEqual([
      { ...events[0], action: 'open_detail' },
      events[1],
    ]);
    expect(listScreenFlowsInBundle(bundle)[0].flow.transitions).toContainEqual({
      action: 'open_detail',
      from: ['home'],
      to: 'detail',
    });
  });

  it('wires template children, preserves their events, and reuses only the actions they own', () => {
    const seed = seedHome([
      { op: 'upsert_screen', screenId: 'params', activate: false },
      { op: 'upsert_screen', screenId: 'help', activate: false },
    ]);
    const { files } = seed.bundle;
    const instancePath = '/home/drink_card_1';
    const effects = [
      { type: 'setProperty', target: '/home/caption', field: 'labelProps.text', value: 'Opened' },
    ];
    const masterEvents = [
      { type: 'clicked', effects },
      { type: 'released', effects },
    ];
    const originalMasterEvents = structuredClone(masterEvents);
    const instanceEvents = [{ type: 'pressed', effects }];
    const template = {
      type: 'viewTemplate',
      id: 'drink_card',
      node: {
        type: 'container',
        children: [
          { type: 'button', id: 'select_btn', events: masterEvents },
          {
            type: 'container',
            id: 'footer',
            children: [{ type: 'button', id: 'info_btn', events: masterEvents }],
          },
        ],
      },
    };
    (files['root.json'] as TestManifest).assets.unshift(
      { type: 'constant', data: { cardTemplate: 'drink_card' } },
      template,
    );
    (files['screens/home.json'] as JsonUiScreenAsset).children = [
      {
        type: 'templateRef',
        id: 'drink_card_1',
        templateId: '${constant.cardTemplate}',
        overrides: {
          '.': { events: [{ type: 'clicked', action: 'root_action' }] },
          'footer/info_btn': { events: instanceEvents, style: { bgColor: '#123456' } },
        },
      },
      { type: 'label', id: 'caption', labelProps: { text: 'Ready' } },
    ];
    const selectRoute = {
      op: 'wire_flow',
      sourcePath: `${instancePath}/select_btn`,
      targetScreenId: 'params',
      action: 'select_drink',
    } as const;
    const infoRoute = { ...selectRoute, sourcePath: `${instancePath}/footer/info_btn` };
    const wired = applyStudioOpsBatch(seed, { ops: [selectRoute, infoRoute] });
    const rewired = applyStudioOpsBatch(wired, {
      ops: [{ ...selectRoute, targetScreenId: 'help' }],
    });
    expect(findNodeInBundle(rewired.bundle, instancePath)?.overrides).toEqual({
      '.': { events: [{ type: 'clicked', action: 'root_action' }] },
      select_btn: { events: [{ ...masterEvents[0], action: 'select_drink' }, masterEvents[1]] },
      'footer/info_btn': {
        events: [...instanceEvents, { type: 'clicked', action: 'select_drink_info_btn' }],
        style: { bgColor: '#123456' },
      },
    });
    const sources = findActionSourcesInBundle(rewired.bundle, seed.meta.canvasResolution);
    expect(sources.get('root_action')).toMatchObject([
      { nodePath: instancePath, nodeId: 'drink_card_1' },
    ]);
    expect(sources.get('select_drink')).toMatchObject([
      { nodePath: selectRoute.sourcePath, nodeId: 'select_btn' },
    ]);
    expect(sources.get('select_drink_info_btn')).toMatchObject([
      { nodePath: infoRoute.sourcePath, nodeId: 'info_btn' },
    ]);
    expect(listScreenFlowsInBundle(rewired.bundle)[0].flow.transitions).toEqual([
      { action: 'select_drink', from: ['home'], to: 'help' },
      { action: 'select_drink_info_btn', from: ['home'], to: 'params' },
    ]);
    expect(() =>
      applyStudioOpsBatch(rewired, { ops: [{ ...infoRoute, strictAction: true }] }),
    ).toThrow(/Action 'select_drink' is already bound to another widget/);
    expect(
      wireWidgetNavigateToScreen(rewired.bundle, `${instancePath}/footer/missing`, 'params', {
        resolution: seed.meta.canvasResolution,
      }),
    ).toEqual({ bundle: rewired.bundle, action: null });
    expect(template.node.children[0].events).toEqual(originalMasterEvents);
  });

  it.each([
    { missing: false, expected: /events resolve differently across manifest variants/ },
    { missing: true, expected: /the template override target is missing in variant 1/ },
  ])(
    'validates a template navigation target in other manifest scopes (missing=$missing)',
    ({ missing, expected }) => {
      const seed = seedHome([{ op: 'upsert_screen', screenId: 'params', activate: false }]);
      const { files } = seed.bundle;
      const card = (id: string, eventType: string, includeButton: boolean) => ({
        type: 'viewTemplate',
        id,
        node: {
          type: 'container',
          children: includeButton
            ? [{ type: 'button', id: 'select_btn', events: [{ type: eventType }] }]
            : [],
        },
      });
      const root = files['root.json'] as TestManifest;
      root.assets.unshift(
        { type: 'constant', data: { cardTemplate: 'wide_card' } },
        card('wide_card', 'released', true),
      );
      root.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [
            { type: 'constant', data: { cardTemplate: 'narrow_card' } },
            card('narrow_card', 'pressed', !missing),
          ],
        },
      ];
      (files['screens/home.json'] as JsonUiScreenAsset).children = [
        {
          type: 'templateRef',
          id: 'card',
          templateId: '${constant.cardTemplate}',
          ...(missing
            ? { overrides: { select_btn: { events: [{ type: 'clicked', action: 'open' }] } } }
            : {}),
        },
      ];
      const original = structuredClone(seed.bundle);
      expect(() =>
        applyStudioOpsBatch(seed, {
          ops: [{ op: 'wire_flow', sourcePath: '/home/card/select_btn', targetScreenId: 'params' }],
        }),
      ).toThrow(expected);
      expect(seed.bundle).toEqual(original);
    },
  );

  it('reports formats on selected labels and templates and filters formats by the inspected subtree', () => {
    const seed = seedHome([
      {
        op: 'upsert_template',
        templateId: 'volume_card',
        node: {
          type: 'container',
          children: [
            {
              type: 'container',
              id: 'footer',
              children: [
                {
                  type: 'label',
                  id: 'volume',
                  text: '36',
                  bindings: { 'labelProps.text': 'volume' },
                },
              ],
            },
          ],
        },
      },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          {
            type: 'label',
            id: 'temp',
            text: '93',
            bindings: { 'labelProps.text': 'temperature' },
            bindingFormat: '{value}°C',
          },
          { type: 'label', id: 'count', text: '1', bindings: { 'labelProps.text': 'count' } },
          { type: 'templateRef', id: 'card', templateId: 'volume_card' },
          { type: 'templateRef', id: 'card_2', templateId: 'volume_card' },
        ],
      },
      {
        op: 'patch_nodes',
        targets: ['/home/card', '/home/card_2'],
        overrideTarget: 'footer/volume',
        bindingFormat: '{value} ml',
      },
    ]);
    const snapshot = {
      ...seed,
      selectedPaths: ['/home/temp', '/home/card'],
      frames: [],
      mode: 'design' as const,
      kernelStatus: 'ready',
      historyIndex: 0,
      historyTotal: 1,
      historyLabel: 'Binding format fixture',
    };
    const childFormat = { suffix: ' ml' };
    const formats = {
      '/home/temp': { suffix: '°C' },
      '/home/card/footer/volume': childFormat,
      '/home/card_2/footer/volume': childFormat,
    };
    const context = buildStudioDesignContext(snapshot);
    expect(context.bindingFormats).toEqual(formats);
    expect(context.selectedNodes).toMatchObject([
      { path: '/home/temp', bindingFormat: { suffix: '°C' } },
      {
        path: '/home/card',
        bindingFormat: null,
        subBindingFormats: { 'footer/volume': childFormat },
      },
    ]);
    expect(
      Object.fromEntries(
        context.bindings.map(({ nodePath, bindingFormat }) => [nodePath, bindingFormat]),
      ),
    ).toEqual({
      ...formats,
      '/home/count': null,
    });
    expect(inspectStudioScreenTree(snapshot).tree).toMatchObject({
      children: expect.arrayContaining([
        expect.objectContaining({ path: '/home/temp', bindingFormat: { suffix: '°C' } }),
        expect.objectContaining({ path: '/home/count', bindingFormat: null }),
      ]),
    });
    expect(inspectStudioScreenTree(snapshot, { targetPath: '/home/card' })).toMatchObject({
      tree: { subBindingFormats: { 'footer/volume': childFormat } },
      bindings: [{ nodePath: '/home/card/footer/volume', bindingFormat: childFormat }],
    });
    expect(inspectStudioScreenTree(snapshot, { targetPath: '/home/card' }).bindingFormats).toEqual({
      '/home/card/footer/volume': childFormat,
    });
  });

  it('chooses the CJK font for synthesized button labels with a Latin named style font', () => {
    const result = seedHome([
      {
        op: 'upsert_tokens',
        styles: {
          'fixture.button': { font: '${font.default}', bgColor: '#334455', textColor: '#EEEEEE' },
        },
      },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          { type: 'button', id: 'chinese', text: '打开场景', styleRefs: ['fixture.button'] },
          { type: 'button', id: 'english', text: 'Open scene', styleRefs: ['fixture.button'] },
        ],
      },
    ]);

    expect(findNodeInBundle(result.bundle, '/home/chinese/chinese_lbl')?.style).toMatchObject({
      font: '${font.zh_CN}',
      textColor: '#EEEEEE',
    });
    expect(findNodeInBundle(result.bundle, '/home/english/english_lbl')?.style?.font).toBe(
      '${font.default}',
    );
  });

  it('takes button shorthand typography from the styles loaded at the current canvas resolution', () => {
    const seed = seedHome();
    const { files } = seed.bundle;
    const styles = (bgColor: string, textColor: string, fontSize: number) => ({
      type: 'styleSet',
      styles: { 'fixture.button': { bgColor, textColor, fontSize } },
    });
    files['styles/wide.json'] = styles('#EEEEEE', '#112233', 18);
    files['styles/narrow.json'] = styles('#111111', '#F3F4F5', 12);
    (files['root.json'] as TestManifest).variants = [
      { when: '${expr(${env.widthPx} >= 400)}', assets: ['styles/wide.json'] },
      { when: '${expr(${env.widthPx} < 400)}', assets: ['styles/narrow.json'] },
    ];
    const generate = (width: number) =>
      applyStudioOpsBatch(seed, {
        ops: [
          { op: 'set_canvas_spec', width },
          {
            op: 'insert_nodes',
            nodes: [{ type: 'button', id: 'open', text: 'Open', styleRefs: ['fixture.button'] }],
          },
        ],
      }).bundle;
    expect(findNodeInBundle(generate(480), '/home/open/open_lbl')?.style).toMatchObject({
      textColor: '#112233',
      fontSize: 18,
    });
    expect(findNodeInBundle(generate(320), '/home/open/open_lbl')?.style).toMatchObject({
      textColor: '#F3F4F5',
      fontSize: 12,
    });
  });

  it('leaves unspecified switch part styles to the named style when a partial override is supplied', () => {
    const partStyles = { indicator: { stateStyles: { checked: { bgColor: '#667788' } } } };
    const { bundle } = seedHome([
      {
        op: 'upsert_tokens',
        styles: {
          'fixture.switch': {
            bgColor: '#223344',
            partStyles: { knob: { bgColor: '#334455', radius: '5dp' } },
          },
        },
      },
      {
        op: 'insert_nodes',
        nodes: [{ type: 'switch', id: 'power', styleRefs: ['fixture.switch'], partStyles }],
      },
    ]);
    const node = findNodeInBundle(bundle, '/home/power');
    expect(node?.styleRefs).toEqual(['fixture.switch']);
    expect(node?.style).toBeUndefined();
    expect(node?.partStyles).toEqual(partStyles);
  });

  it('requires pairing on a loopback listener when the configured custom forwarding header is present', async () => {
    vi.stubEnv('BROOKESIA_STUDIO_TRUST_PROXY', 'X-Studio-Client-Address');
    const hub = createStudioAgentHub({ requirePairingCode: false, wsHeartbeatIntervalMs: 0 });
    vi.unstubAllEnvs();
    const server = http.createServer((req, res) => hub.handleHttpRequest(req, res));
    hub.attachServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    activeCleanups.push(async () => {
      hub.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const port = (server.address() as net.AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;
    const tab = await connectRawWsClient(port);
    const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
    const proxyHeaders = { 'X-Studio-Client-Address': '192.0.2.17' };

    const localStatus = await fetch(`${url}/__studio_agent/status`);
    expect(await localStatus.json()).toMatchObject({
      requirePairingCode: false,
      sessions: [{ sessionId: welcome.sessionId }],
    });
    const remoteStatus = await fetch(`${url}/__studio_agent/status`, { headers: proxyHeaders });
    expect(await remoteStatus.json()).toMatchObject({
      requirePairingCode: true,
      activeSessionId: null,
      sessions: [],
    });

    const callRpc = (headers: Record<string, string>) =>
      fetch(`${url}/__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ method: 'get_context' }),
      });
    expect((await callRpc(proxyHeaders)).status).toBe(401);
    const mcp = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...proxyHeaders },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_get_context', arguments: {} },
      }),
    });
    expect(mcp.status).toBe(401);
    expect(tab.messages.some((message) => message.type === 'rpc_request')).toBe(false);

    const authorized = callRpc({
      ...proxyHeaders,
      'X-Studio-Pairing-Code': String(welcome.pairingCode),
    });
    const rpc = await tab.waitForMessage((message) => message.type === 'rpc_request');
    tab.sendJson({ type: 'rpc_result', requestId: rpc.requestId, ok: true, result: { ok: true } });
    expect((await authorized).status).toBe(200);
  });
});

it('updates an inline screen variant and rejects unresolved alternatives for the same screen', () => {
  const { bundle, meta } = createClimateHubBenchmarkBundle();
  const activeScreenId = 'climate_hub';
  const targetPath = `/${activeScreenId}`;
  const screen = bundle.files['screens/climate_hub.json'];
  const manifest = bundle.files['root.json'] as {
    assets: unknown[];
    variants?: Array<{ when: string; assets: unknown[] }>;
  };
  manifest.assets = manifest.assets.filter((path) => path !== 'screens/climate_hub.json');
  manifest.variants = [
    { when: '${expr(true)}', assets: [structuredClone(screen)] },
    { when: '${expr(false)}', assets: ['screens/climate_hub.json'] },
  ];
  const snapshot = {
    bundle,
    meta,
    projectName: meta.projectName,
    activeScreenId,
    selectedPaths: [targetPath],
    mode: 'design' as const,
    kernelStatus: 'ready',
    frames: [],
    historyIndex: 0,
    historyTotal: 1,
    historyLabel: 'Fixture',
  };
  const patch = () =>
    applyStudioOpsBatch(snapshot, {
      ops: [{ op: 'patch_nodes', targets: [targetPath], style: { bgColor: '#7A2587' } }],
    });
  const patched = patch();
  expect(patched.bundle.files['screens/climate_hub.json']).toEqual(screen);
  expect(inspectStudioScreenTree({ ...snapshot, bundle: patched.bundle }).tree.style).toMatchObject(
    {
      bgColor: '#7A2587',
    },
  );

  manifest.variants[1].when = '${expr(${env.widthPx} > ${constant.breakpoint})}';
  expect(() => patch()).toThrow(/unambiguously.*root\.json/);
  expect(() => inspectStudioScreenTree(snapshot)).toThrow(/unambiguously.*root\.json/);
});

describe('Studio Agent Hub regressions', () => {
  it('defaults to export screenshots and renders them as labeled MCP image blocks', () => {
    const schema = STUDIO_MCP_TOOLS.find(({ name }) => name === 'studio_export_project');
    expect(schema?.inputSchema.properties.includeScreenshots).toMatchObject({
      type: 'boolean',
      default: true,
    });
    expect(mapStudioToolToRpc('studio_export_project')).toMatchObject({
      method: 'export_project',
      params: { includeScreenshots: true },
    });
    expect(
      mapStudioToolToRpc('studio_export_project', { includeScreenshots: false }),
    ).toMatchObject({
      params: { includeScreenshots: false },
    });
    const png = Buffer.from(getBuiltInPlaceholderPng()).toString('base64');
    const formatted = formatMcpToolResult({
      ok: true,
      capturedScreenshotScreenIds: ['home', 'params'],
      screenshotsOmittedReason: 'Export screenshots are limited to 8 screens.',
      screenScreenshots: ['home', 'params'].map((screenId) => ({ screenId, pngBase64: png })),
    });
    expect(JSON.parse(formatted.content[0].text)).toEqual({
      ok: true,
      capturedScreenshotScreenIds: ['home', 'params'],
      screenshotsOmittedReason: 'Export screenshots are limited to 8 screens.',
    });
    expect(formatted.content.slice(1)).toEqual([
      { type: 'text', text: 'Screenshot: /home (exported default state)' },
      { type: 'image', data: png, mimeType: 'image/png' },
      { type: 'text', text: 'Screenshot: /params (exported default state)' },
      { type: 'image', data: png, mimeType: 'image/png' },
    ]);
    expect(formatMcpToolResult({ ok: true, screenScreenshots: [] }).content).toHaveLength(1);
  });

  it.each(['/', '/studio/'])(
    'serves Vite Agent HTTP and WebSocket routes under base %s',
    async (base) => {
      const root = path.resolve(import.meta.dirname, '..');
      const vite = await createViteServer({
        root,
        configFile: path.join(root, 'vite.config.ts'),
        base,
        server: { port: 0, hmr: false, watch: null },
      });
      try {
        await vite.listen();
        const { address, port } = vite.httpServer!.address() as net.AddressInfo;
        expect(address).toBe('127.0.0.1');
        const origin = `http://127.0.0.1:${port}`;
        const config = await fetch(`${origin}${base}__studio_agent/config`);
        expect(config.headers.get('content-type')).toContain('application/json');
        expect(await config.json()).toMatchObject({
          ok: true,
          wsPath: '/__studio_agent/ws',
          mcpPath: '/mcp',
        });
        const mcp = await fetch(`${origin}${base}mcp`, { method: 'OPTIONS' });
        expect(mcp.status).toBe(204);
        if (base !== '/') {
          const wrongPrefix = await fetch(
            `${origin}${base.slice(0, -1)}-other/__studio_agent/config`,
          );
          expect(wrongPrefix.headers.get('content-type')).not.toContain('application/json');
        }
        const client = await connectRawWsClient(port, origin, `${base}__studio_agent/ws?test=1`);
        try {
          expect(
            await client.waitForMessage((message) => message.type === 'welcome'),
          ).toMatchObject({
            sessionId: expect.any(String),
          });
        } finally {
          client.socket.destroy();
        }
      } finally {
        await vite.close();
      }
    },
  );

  async function openHub(options: Parameters<typeof createStudioAgentHub>[0] = {}) {
    const hub = createStudioAgentHub({
      requirePairingCode: true,
      wsHeartbeatIntervalMs: 0,
      ...options,
    });
    const server = http.createServer((req, res) => hub.handleHttpRequest(req, res));
    hub.attachServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    activeCleanups.push(async () => {
      hub.closeAll();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    });
    const port = (server.address() as net.AddressInfo).port;
    return { hub, port, url: `http://127.0.0.1:${port}` };
  }

  async function publishedStudio(host: string, proxyHeader: string, origins = '') {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-published-'));
    activeCleanups.push(() => fs.promises.rm(distDir, { recursive: true, force: true }));
    for (const asset of REQUIRED_STUDIO_ASSETS) {
      fs.mkdirSync(path.dirname(path.join(distDir, asset)), { recursive: true });
      fs.writeFileSync(path.join(distDir, asset), asset === 'index.html' ? '<head></head>' : '');
    }
    vi.stubEnv('BROOKESIA_STUDIO_TRUST_PROXY', proxyHeader);
    vi.stubEnv('BROOKESIA_STUDIO_ACCESS_TOKEN', '');
    vi.stubEnv('BROOKESIA_STUDIO_ALLOWED_ORIGINS', origins);
    try {
      const studio = await startStudioStaticServer({ distDir, host, port: 0 });
      activeCleanups.push(async () => {
        studio.agentHub.closeAll();
        await new Promise<void>((resolve) => studio.server.close(() => resolve()));
      });
      return studio;
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it.each([
    ['127.0.0.1', 'x-forwarded-for'],
    ['0.0.0.0', ''],
  ])(
    'requires startup authorization for pages and local WS on a published listener (%s)',
    async (host, proxyHeader) => {
      const studio = await publishedStudio(host, proxyHeader);
      const base = `http://127.0.0.1:${studio.port}`;
      const headers: Record<string, string> = proxyHeader ? { [proxyHeader]: '192.0.2.8' } : {};
      const anonymous = await fetch(base, { headers });
      expect(await anonymous.text()).not.toContain('studio-ws-bootstrap');
      expect(Boolean(studio.remoteAccessToken)).toBe(true);
      expect((await fetch(`${base}/__studio_fs/status`)).status).toBe(403);
      await expect(connectRawWsClient(studio.port)).rejects.toThrow(/403/);
      const start = new URL(base);
      start.searchParams.set('accessToken', studio.remoteAccessToken);
      const authorized = await fetch(start, { headers });
      expect(await authorized.text()).toContain('studio-ws-bootstrap');
      const cookie = authorized.headers.get('set-cookie')!.split(';')[0];
      const reload = await fetch(base, { headers: { ...headers, Cookie: cookie } });
      const ticket = /name="studio-ws-bootstrap" content="([^"]+)"/.exec(await reload.text())?.[1];
      expect(Boolean(ticket)).toBe(true);
      const tab = await connectRawWsClient(studio.port, base, undefined, undefined, {
        ...headers,
        'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${ticket}`,
      });
      await tab.waitForMessage((message) => message.type === 'welcome');
    },
  );

  it('serves the launch page for unlisted hosts and connects listed IPv4 and IPv6 hosts', async () => {
    const { port, remoteAccessToken } = await publishedStudio(
      '127.0.0.1',
      'x-forwarded-for',
      'https://192.0.2.1,https://[2001:db8::10]:8443',
    );
    function launch(host: string) {
      return new Promise<{ status?: number; ticket?: string }>((resolve, reject) => {
        const path = '/?accessToken=' + encodeURIComponent(remoteAccessToken);
        http.get({ host: '127.0.0.1', port, path, headers: { Host: host } }, (response) => {
          let html = '';
          response.setEncoding('utf8').on('data', (chunk) => (html += chunk));
          response.on('end', () => resolve({
            status: response.statusCode,
            ticket: /name="studio-ws-bootstrap" content="([^"]+)"/.exec(html)?.[1],
          }));
        }).on('error', reject);
      });
    }
    for (const host of ['192.0.2.1:443', '[2001:db8::10]:8443', '[2001:0db8::10]:8443']) {
      const { status, ticket } = await launch(host);
      expect(status).toBe(200);
      expect(Boolean(ticket)).toBe(true);
      const tab = await connectRawWsClient(port, `https://${host}`, undefined, undefined, {
        Host: host,
        'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${ticket}`,
      });
      await tab.waitForMessage((message) => message.type === 'welcome');
    }
    expect(await launch('[2001:db8::11]:8443')).toEqual({ status: 200, ticket: undefined });
  });

  it('reserves bootstrap space per source, rotates per-client tickets, and rejects wildcard issuances', async () => {
    const { hub, port } = await openHub({ requireWsBootstrap: true });
    const reqFor = (source: string) => ({
      headers: { host: `127.0.0.1:${port}` },
      socket: { remoteAddress: source },
    });
    const issue = (source: string) => hub.issueWsBootstrapToken(reqFor(source));
    // Missing request/client context must never issue a wildcard ticket.
    expect(hub.issueWsBootstrapToken()).toBeNull();
    expect(hub.issueWsBootstrapToken({ headers: {} })).toBeNull();

    for (let i = 0; i < 600; i++) expect(Boolean(issue(`source-${i}`))).toBe(true);
    // Repeated failed handshakes rotate the client's own oldest unused ticket instead of self-locking for TTL.
    const tickets: string[] = [];
    for (let i = 0; i < 9; i++) {
      const tok = issue('127.0.0.1');
      expect(Boolean(tok)).toBe(true);
      tickets.push(tok!);
    }
    // Ticket #0 was rotated out while #8 remains usable and other sources stay unaffected.
    await expect(
      connectRawWsClient(port, undefined, undefined, undefined, {
        'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${tickets[0]}`,
      }),
    ).rejects.toThrow(/403/);
    const tab = await connectRawWsClient(port, undefined, undefined, undefined, {
      'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${tickets[8]}`,
    });
    await tab.waitForMessage((m) => m.type === 'welcome');
    expect(Boolean(issue('source-0'))).toBe(true);
  });

  it('charges only successful issuances to the per-client minute window and reclaims consumed partition slots', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const { hub, port } = await openHub({ requireWsBootstrap: true });
    try {
      const issue = (source = '127.0.0.1') =>
        hub.issueWsBootstrapToken({
          socket: { remoteAddress: source },
          headers: { host: `127.0.0.1:${port}` },
        });
      // Exhaust the 20/min issuance budget; rejected 21st+ calls must not extend or recharge the window.
      for (let i = 0; i < 20; i++) expect(Boolean(issue())).toBe(true);
      for (let i = 0; i < 25; i++) expect(issue()).toBeNull();
      clock.mockReturnValue(70_001);
      const fresh = issue();
      expect(Boolean(fresh)).toBe(true);
      const tab = await connectRawWsClient(port, undefined, undefined, undefined, {
        'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${fresh}`,
      });
      await tab.waitForMessage((m) => m.type === 'welcome');
      tab.socket.destroy();

      // Now hold one unconsumed ticket for '127.0.0.1', fill the table until a new source in
      // '127.0.0.1''s partition is rejected, then consume '127.0.0.1''s ticket and confirm that
      // the same rejected source can immediately reclaim the consumed slot.
      const held = issue('127.0.0.1');
      expect(Boolean(held)).toBe(true);
      const rejectedSources: string[] = [];
      for (let i = 0; i < 4000; i++) {
        const src = `client-${i}`;
        if (!issue(src)) {
          rejectedSources.push(src);
        }
      }
      expect(rejectedSources.length).toBeGreaterThan(0);
      const tab2 = await connectRawWsClient(port, undefined, undefined, undefined, {
        'Sec-WebSocket-Protocol': `brookesia-studio, ws-token.${held}`,
      });
      await tab2.waitForMessage((m) => m.type === 'welcome');
      tab2.socket.destroy();
      expect(rejectedSources.some((src) => Boolean(issue(src)))).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps active pairing limits until their own time window expires', async () => {
    const hub = createStudioAgentHub({ maxPairingFailures: 1, pairingRateWindowMs: 1000 });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const status = (clientKey: string) =>
      hub.invokeSessionRpc('get_context', {}, { clientKey }).catch((error) => error.httpStatus);
    try {
      expect(await status('first')).toBe(401);
      for (let i = 0; i < 2000; i++) await status(`source-${i}`);
      expect(await status('first')).toBe(429);
      expect(await status('new')).toBe(429);
      clock.mockReturnValue(2001);
      expect(await status('new')).toBe(401);
      expect(await status('first')).toBe(401);
    } finally {
      clock.mockRestore();
      hub.closeAll();
    }
  });

  it('preserves alreadyCommitted:false on inner ok:false apply_ops results over RPC and HTTP MCP', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((m) => m.type === 'welcome');

    const rpcReq = fetch(`${url}/__studio_agent/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'apply_ops', params: { ops: [] } }),
    }).then((r) => r.json());
    const req1 = await tab.waitForMessage((m) => m.type === 'rpc_request');
    tab.sendJson({
      type: 'rpc_result',
      requestId: req1.requestId,
      ok: true,
      alreadyCommitted: false,
      result: { ok: false, stage: 'validation', error: 'Invalid op' },
    });
    expect(await rpcReq).toMatchObject({
      ok: true,
      result: {
        ok: false,
        alreadyCommitted: false,
        commitStatus: 'not_committed',
      },
    });

    const mcpReq = fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_apply_ops', arguments: { ops: [] } },
      }),
    }).then((r) => r.json());
    const req2 = await tab.waitForMessage(
      (m) => m.type === 'rpc_request' && m.requestId !== req1.requestId,
    );
    tab.sendJson({
      type: 'rpc_result',
      requestId: req2.requestId,
      ok: true,
      alreadyCommitted: false,
      result: { ok: false, stage: 'validation', error: 'Invalid op' },
    });
    const mcpBody = await mcpReq;
    expect(JSON.parse(mcpBody.result.content[0].text)).toMatchObject({
      ok: false,
      alreadyCommitted: false,
      commitStatus: 'not_committed',
    });
  });

  it('retains the commit result when cancellation arrives during timeout grace', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((m) => m.type === 'welcome');
    const post = (path: string, body: object) =>
      fetch(`${url}/__studio_agent/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json());
    const cancelKey = 'finished-edit';
    const pending = post('rpc', { method: 'apply_ops', cancelKey, timeoutMs: 1000 });
    const request = await tab.waitForMessage((m) => m.type === 'rpc_request');
    await tab.waitForMessage((m) => m.type === 'rpc_cancel' && m.requestId === request.requestId);
    expect(await post('cancel', { cancelKey })).toMatchObject({ cancelled: 1 });
    tab.sendJson({
      type: 'rpc_result',
      requestId: request.requestId,
      ok: true,
      alreadyCommitted: true,
      result: { ok: true, changed: true },
    });
    expect(await pending).toMatchObject({ ok: true, result: { changed: true } });
    expect(tab.messages.filter((m) => m.type === 'rpc_cancel')).toHaveLength(1);
  });

  it.each(['committed', 'not_committed', 'unknown'])(
    'preserves %s through stdio after cancelling an in-flight edit',
    async (commitStatus) => {
      const { port, url } = await openHub({ requirePairingCode: false, lateCommitGraceMs: 300 });
      const tab = await connectRawWsClient(port);
      await tab.waitForMessage((m) => m.type === 'welcome');
      tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', focused: true });
      const stdio = createStudioMcpRuntime({ studioUrl: url, autoOpen: false });
      activeCleanups.push(() => stdio.shutdown());
      const pending = stdio.handleRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'studio_undo_redo', arguments: { action: 'undo' } },
      });
      const request = await tab.waitForMessage((m) => m.type === 'rpc_request');
      await stdio.handleRpcMessage({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 1 },
      });
      await tab.waitForMessage((m) => m.type === 'rpc_cancel');
      const alreadyCommitted = commitStatus === 'committed';
      const partialResult = { ok: false, completedSteps: alreadyCommitted ? 1 : 0 };
      if (commitStatus !== 'unknown') {
        tab.sendJson({
          type: 'rpc_result',
          requestId: request.requestId,
          ok: false,
          error: 'Operation cancelled',
          alreadyCommitted,
          result: partialResult,
        });
      }
      const reply = await pending;
      expect(reply.result.isError).toBe(true);
      const payload = JSON.parse(reply.result.content[0].text);
      expect(payload.commitStatus).toBe(commitStatus);
      if (commitStatus === 'unknown') expect(payload).not.toHaveProperty('alreadyCommitted');
      else expect(payload).toMatchObject({ alreadyCommitted, partialResult });
    },
  );

  it.each(['immediate result', 'late result', 'no result', 'disconnect'])(
    'preserves the Hub commit outcome over stdio: %s',
    async (outcome) => {
      const { port, url } = await openHub({ requirePairingCode: false });
      const tab = await connectRawWsClient(port);
      await tab.waitForMessage((message) => message.type === 'welcome');
      tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', focused: true });
      const stdio = createStudioMcpRuntime({ studioUrl: url, autoOpen: false });
      activeCleanups.push(() => stdio.shutdown());
      await stdio.ensureConnectedStudioReady();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const pending = stdio.handleRpcMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_undo_redo', arguments: { action: 'undo', steps: 2 } },
        });
        const request = await tab.waitForMessage((message) => message.type === 'rpc_request');
        expect(request.timeoutMs).toBe(25_000);
        if (outcome !== 'immediate result') {
          await vi.advanceTimersByTimeAsync(25_000);
          await tab.waitForMessage((message) => message.type === 'rpc_cancel');
          await vi.advanceTimersByTimeAsync(3000);
        }
        const received = outcome === 'immediate result' || outcome === 'late result';
        if (received) {
          tab.sendJson({
            type: 'rpc_result',
            requestId: request.requestId,
            ok: false,
            alreadyCommitted: true,
            error: 'One step was committed',
            result: { completedSteps: 1 },
          });
        } else if (outcome === 'disconnect') {
          tab.socket.destroy();
        } else {
          await vi.advanceTimersByTimeAsync(2000);
        }
        const reply = await pending;
        expect(reply.result.isError).toBe(true);
        const body = JSON.parse(reply.result.content[0].text);
        if (received) {
          expect(body).toMatchObject({
            commitStatus: 'committed',
            alreadyCommitted: true,
            partialResult: { completedSteps: 1 },
          });
        } else {
          expect(body.commitStatus).toBe('unknown');
          expect(body).not.toHaveProperty('alreadyCommitted');
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('expires silent browser sessions and retains tabs that answer with Pong or state', async () => {
    const { port, url } = await openHub({ wsHeartbeatIntervalMs: 200 });
    const connect = async (response?: 'pong' | 'state_sync') => {
      const tab = await connectRawWsClient(port, url, '/__studio_agent/ws', response);
      const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
      return { tab, welcome, code: String(welcome.pairingCode) };
    };
    const [pong, state] = await Promise.all([connect('pong'), connect('state_sync')]);
    const silent = await connect();
    const headers = (code: string) => ({ 'X-Studio-Pairing-Code': code });
    const pending = fetch(`${url}/__studio_agent/rpc`, {
      method: 'POST',
      headers: { ...headers(silent.code), 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'get_context' }),
      signal: AbortSignal.timeout(5000),
    }).then((response) => response.json());
    await silent.tab.waitForMessage((message) => message.type === 'rpc_request');
    expect(await pending).toMatchObject({
      ok: false,
      error: 'UI Studio browser tab disconnected during RPC',
    });

    const status = (code: string) =>
      fetch(`${url}/__studio_agent/status`, { headers: headers(code) }).then((response) =>
        response.json(),
      );
    expect(await status(silent.code)).toMatchObject({ matched: false, sessions: [] });
    expect(await status(pong.code)).toMatchObject({
      matched: true,
      activeSessionId: pong.welcome.sessionId,
    });
    expect(await status(state.code)).toMatchObject({
      matched: true,
      activeSessionId: state.welcome.sessionId,
      sessions: [{ kernelStatus: 'ready' }],
    });
  });

  it('rejects unpaired initialization and evicts the least recently used paired session at capacity', async () => {
    const { port, url } = await openHub();
    const tab = await connectRawWsClient(port);
    const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
    const pairingCode = String(welcome.pairingCode);
    let messageId = 0;
    const post = (method: string, options: { sid?: string; code?: string; params?: object } = {}) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.sid ? { 'Mcp-Session-Id': options.sid } : {}),
          ...(options.code ? { 'X-Studio-Pairing-Code': options.code } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++messageId,
          method,
          params: options.params ?? {},
        }),
        signal: AbortSignal.timeout(5000),
      });
    const initialize = async (code?: string) => {
      const result = await post('initialize', { code });
      const sid = result.headers.get('mcp-session-id');
      expect(result.status).toBe(200);
      expect(sid).toBeTruthy();
      await result.json();
      return sid!;
    };
    const status = async (sid: string) => {
      const response = await post('ping', { sid });
      await response.json();
      return response.status;
    };

    const oldest = await initialize(pairingCode);
    const nextOldest = await initialize(pairingCode);
    for (let i = 2; i < 200; i++) await initialize(pairingCode);
    const rejected = await post('initialize');
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('mcp-session-id')).toBeNull();
    expect(await status(oldest)).toBe(200);
    // Keep the first session recently used so eviction follows the last-use order.
    const toPromote = await initialize(pairingCode);
    const pairing = post('tools/call', {
      sid: toPromote,
      code: pairingCode,
      params: { name: 'studio_get_context', arguments: {} },
    });
    const rpc = await tab.waitForMessage((message) => message.type === 'rpc_request');
    tab.sendJson({ type: 'rpc_result', requestId: rpc.requestId, ok: true, result: { ok: true } });
    expect(await (await pairing).json()).toMatchObject({ result: { content: expect.any(Array) } });
    expect(await status(nextOldest)).toBe(404);
    expect(await status(oldest)).toBe(200);
    expect(await status(toPromote)).toBe(200);
  });

  it('contains invalid browser RPC error values to their individual hosted requests', async () => {
    const { port, url } = await openHub();
    const tab = await connectRawWsClient(port);
    const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
    const call = (marker: string) =>
      fetch(`${url}/__studio_agent/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Studio-Pairing-Code': String(welcome.pairingCode),
        },
        body: JSON.stringify({ method: 'get_context', params: { marker } }),
        signal: AbortSignal.timeout(5000),
      }).then((response) => response.json());
    const requestFor = (marker: string) =>
      tab.waitForMessage(
        (message) =>
          message.type === 'rpc_request' &&
          (message.params as { marker?: string }).marker === marker,
      );
    const healthyCall = call('concurrent');
    const healthy = await requestFor('concurrent');
    for (const [index, error] of [
      { toString: null },
      { message: 'structured' },
      null,
      '   ',
      42,
    ].entries()) {
      const marker = `invalid-${index}`;
      const pending = call(marker);
      const req = await requestFor(marker);
      tab.sendJson({ type: 'rpc_result', requestId: req.requestId, ok: false, error });
      expect(await pending).toMatchObject({ ok: false, error: 'Studio browser execution failed' });
    }
    tab.sendJson({
      type: 'rpc_result',
      requestId: healthy.requestId,
      ok: true,
      result: { running: true },
    });
    expect(await healthyCall).toMatchObject({ ok: true, result: { running: true } });
    const normalError = call('ordinary error');
    const normal = await requestFor('ordinary error');
    tab.sendJson({
      type: 'rpc_result',
      requestId: normal.requestId,
      ok: false,
      error: 'Canvas rejected the operation',
    });
    expect(await normalError).toMatchObject({ ok: false, error: 'Canvas rejected the operation' });
  });

  it.each(['HTTP', 'stdio'])(
    'keeps the newer explicit %s binding when the older tab replies last',
    async (transport) => {
      const { port, url } = await openHub({ requirePairingCode: false });
      const tabs = await Promise.all([connectRawWsClient(port), connectRawWsClient(port)]);
      const ids = await Promise.all(
        tabs.map(async (tab) => {
          const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
          tab.sendJson({ type: 'state_sync', kernelStatus: 'ready' });
          return String(welcome.sessionId);
        }),
      );
      const post = (message: object, sessionId?: string) =>
        fetch(`${url}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', ...message }),
          signal: AbortSignal.timeout(5000),
        });
      const stdio = createStudioMcpRuntime({ studioUrl: url, autoOpen: false });
      const mcpSessionId =
        transport === 'HTTP'
          ? (await post({ id: 0, method: 'initialize', params: {} })).headers.get('mcp-session-id')!
          : undefined;
      const call = async (id: number, name: string, args: object) => {
        if (transport === 'stdio') return stdio.handleToolCall(name, args);
        const response = await post(
          { id, method: 'tools/call', params: { name, arguments: args } },
          mcpSessionId,
        );
        return (await response.json()).result;
      };
      const requestOn = (tab: (typeof tabs)[number], method: string) =>
        tab.waitForMessage(
          (message) => message.type === 'rpc_request' && message.method === method,
        );
      const reply = (tab: (typeof tabs)[number], request: Record<string, unknown>) =>
        tab.sendJson({
          type: 'rpc_result',
          requestId: request.requestId,
          ok: true,
          result: { ok: true },
        });

      const olderCall = call(1, 'studio_get_context', { sessionId: ids[0] });
      const olderRequest = await requestOn(tabs[0], 'get_context');
      const latestCall = call(2, 'studio_get_context', { sessionId: ids[1] });
      reply(tabs[1], await requestOn(tabs[1], 'get_context'));
      expect((await latestCall).isError).toBeUndefined();
      reply(tabs[0], olderRequest);
      expect((await olderCall).isError).toBeUndefined();

      const edit = call(3, 'studio_apply_ops', { ops: [{ op: 'auto_repair' }] });
      const winner = await Promise.race(
        tabs.map(async (tab) => ({ tab, request: await requestOn(tab, 'apply_ops') })),
      );
      reply(winner.tab, winner.request);
      expect((await edit).isError).toBeUndefined();
      expect(winner.tab).toBe(tabs[1]);
    },
  );

  it('cancels only the matching JSON-RPC ID type within one MCP session', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((message) => message.type === 'welcome');
    tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', focused: true });
    const post = (body: object, sessionId?: string) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...body }),
        signal: AbortSignal.timeout(5000),
      });
    const initialize = await post({ id: 0, method: 'initialize', params: {} });
    const sessionId = initialize.headers.get('mcp-session-id')!;
    expect(sessionId).toBeTruthy();
    const call = (id: string | number, includeTree: boolean) =>
      post(
        {
          id,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: { includeTree } },
        },
        sessionId,
      ).then((response) => response.json());
    const pending = Promise.all([call(1, false), call('1', true)]);
    const waitForRpc = (includeTree: boolean) =>
      tab.waitForMessage(
        (m) =>
          m.type === 'rpc_request' &&
          (m.params as { includeTree: boolean }).includeTree === includeTree,
      );
    const [numRpc, strRpc] = await Promise.all([waitForRpc(false), waitForRpc(true)]);

    expect(
      (
        await post(
          {
            method: 'notifications/cancelled',
            params: { requestId: '1' },
          },
          sessionId,
        )
      ).status,
    ).toBe(202);
    expect(await tab.waitForMessage((m) => m.type === 'rpc_cancel')).toMatchObject({
      requestId: strRpc.requestId,
    });
    tab.sendJson({
      type: 'rpc_result',
      requestId: numRpc.requestId,
      ok: true,
      result: { ok: true, keptRunning: true },
    });
    const [num, str] = await pending;
    expect(num).toMatchObject({
      id: 1,
      result: { content: [{ text: expect.stringContaining('keptRunning') }] },
    });
    expect(num.result.isError).toBeUndefined();
    expect(str).toMatchObject({
      id: '1',
      result: { isError: true, content: [{ text: expect.stringMatching(/cancelled/i) }] },
    });
  });

  it('consumes unmatched MCP cancellations before dispatch with session isolation and bounded retention', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((message) => message.type === 'welcome');
    tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', focused: true });
    const post = (body: object, sessionId?: string) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    const initialize = async () => {
      const response = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
      return response.headers.get('mcp-session-id')!;
    };
    const [session, otherSession] = await Promise.all([initialize(), initialize()]);
    const cancellation = (requestId: string | number) => ({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId },
    });
    const call = (id: string | number, projectName: string, sessionId: string) =>
      post(
        {
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: {
            name: 'studio_apply_ops',
            arguments: { ops: [{ op: 'set_canvas_spec', projectName }] },
          },
        },
        sessionId,
      ).then((response) => response.json());
    const matchesProjectName = (m: Record<string, unknown>, projectName: string) =>
      m.type === 'rpc_request' &&
      (m.params as { ops?: Array<{ projectName?: string }> }).ops?.[0]?.projectName === projectName;
    const expectForwarded = async (
      id: string | number,
      projectName: string,
      sessionId = session,
    ) => {
      const pending = call(id, projectName, sessionId);
      const rpc = await tab.waitForMessage((m) => matchesProjectName(m, projectName));
      tab.sendJson({
        type: 'rpc_result',
        requestId: rpc.requestId,
        ok: true,
        result: { ok: true },
      });
      expect((await pending).result.isError).toBeUndefined();
    };

    expect((await post(cancellation(7), session)).status).toBe(202);
    await expectForwarded(7, 'Other MCP session', otherSession);
    await expectForwarded('7', 'String ID');
    expect(await call(7, 'Cancelled edit', session)).toMatchObject({
      id: 7,
      result: { isError: true, content: [{ text: expect.stringMatching(/cancelled/i) }] },
    });
    expect(tab.messages.some((m) => matchesProjectName(m, 'Cancelled edit'))).toBe(false);
    await expectForwarded(7, 'Consumed cancellation');

    expect((await post(cancellation(8), session)).status).toBe(202);
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    try {
      await expectForwarded(8, 'Expired cancellation');
    } finally {
      dateNow.mockRestore();
    }
    expect(
      (
        await post(
          Array.from({ length: 257 }, (_, i) => cancellation(i + 100)),
          session,
        )
      ).status,
    ).toBe(202);
    await expectForwarded(100, 'Oldest cancellation evicted');
    expect((await call(356, 'Recent cancellation', session)).result.isError).toBe(true);
    expect(tab.messages.some((m) => matchesProjectName(m, 'Recent cancellation'))).toBe(false);
  });

  it('consumes a Studio HTTP cancellation before a buffered RPC can dispatch', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((message) => message.type === 'welcome');
    tab.sendJson({ type: 'state_sync', kernelStatus: 'ready' });
    const post = (endpoint: string, body: unknown) =>
      fetch(`${url}/__studio_agent/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      }).then((response) => response.json());
    const cancelKey = 'stdio-client:number:7';
    const method = 'apply_ops';
    const matches = (message: Record<string, unknown>) =>
      message.type === 'rpc_request' && message.method === method;
    const body = JSON.stringify({ cancelKey, method, params: { ops: [{ op: 'auto_repair' }] } });
    const request = http.request(`${url}/__studio_agent/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(5000),
    });
    const bufferedResponse = new Promise<unknown>((resolve, reject) => {
      request.once('error', reject);
      request.once('response', async (response) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.flushHeaders();
    try {
      expect(await post('cancel', { cancelKey })).toEqual({ ok: true, cancelled: 0 });
    } finally {
      request.end(body);
    }
    expect(await bufferedResponse).toMatchObject({
      ok: false,
      error: expect.stringMatching(/cancelled by MCP/),
    });
    expect(tab.messages.some(matches)).toBe(false);

    const retry = post('rpc', { cancelKey, method });
    const dispatched = await tab.waitForMessage(matches);
    tab.sendJson({
      type: 'rpc_result',
      requestId: dispatched.requestId,
      ok: true,
      result: { ok: true },
    });
    expect(await retry).toMatchObject({ ok: true, result: { ok: true } });
  });

  it('pins stdio to the discovered IPv6 Studio and fails closed if it disconnects', async (ctx) => {
    const endpoints: string[] = [];
    const bindings: unknown[] = [];
    const studio = http.createServer(async (req, res) => {
      endpoints.push(req.url!);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/__studio_agent/status') {
        res.end(JSON.stringify({ ok: true, sessions: [{ kernelStatus: 'ready' }] }));
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        bindings.push(JSON.parse(Buffer.concat(chunks).toString()).boundSessionId);
        res.end(
          JSON.stringify({
            ok: true,
            sessionId: 'ipv6-tab',
            result: { receivedOn: req.socket.localAddress },
          }),
        );
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        studio.once('error', reject);
        studio.listen(0, '::1', resolve);
      });
    } catch (error) {
      if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes((error as NodeJS.ErrnoException).code!)) {
        return ctx.skip();
      }
      throw error;
    }
    const close = (server: http.Server) =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    activeCleanups.push(() => close(studio));
    const { port } = studio.address() as net.AddressInfo;
    const runtime = createStudioMcpRuntime({
      host: '127.0.0.1',
      port,
      autoOpen: false,
      dir: path.join(import.meta.dirname, 'no-studio-dist'),
    });
    activeCleanups.push(() => runtime.shutdown());
    expect(await runtime.handleToolCall('studio_get_context')).toMatchObject({
      content: [{ text: expect.stringMatching(/"receivedOn":\s*"::1"/) }],
    });
    expect(endpoints).toEqual(['/__studio_agent/status', '/__studio_agent/rpc']);

    const pinned = createStudioMcpRuntime({
      studioUrl: `http://127.0.0.1:${port}`,
      autoOpen: false,
    });
    await expect(pinned.ensureConnectedStudioReady()).rejects.toThrow(/not reachable/);
    expect(endpoints).toHaveLength(2);

    const otherRequests: string[] = [];
    const other = http.createServer((req, res) => {
      otherRequests.push(req.url!);
      req.resume();
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          ok: true,
          sessions: [{ kernelStatus: 'ready' }],
          sessionId: 'other-tab',
          result: { receivedOn: req.socket.localAddress },
        }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      other.once('error', reject);
      other.listen(port, '127.0.0.1', resolve);
    });
    activeCleanups.push(() => close(other));
    const edit = () => runtime.handleToolCall('studio_apply_ops', { ops: [{ op: 'auto_repair' }] });
    expect(await edit()).toMatchObject({
      content: [{ text: expect.stringMatching(/"receivedOn":\s*"::1"/) }],
    });
    expect(bindings).toEqual([undefined, 'ipv6-tab']);
    await close(studio);
    await expect(edit()).rejects.toThrow(/bound.*unreachable.*intended Studio URL/i);
    expect(otherRequests).toEqual([]);
  });

  it('keeps numeric and string JSON-RPC cancellation separate in standalone stdio', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const tab = await connectRawWsClient(port);
    await tab.waitForMessage((message) => message.type === 'welcome');
    tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', focused: true });
    const stdio = createStudioMcpRuntime({ studioUrl: url, autoOpen: false });
    const call = (id: number | string, includeTree: boolean) =>
      stdio.handleRpcMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'studio_get_context', arguments: { includeTree } },
      });
    const pending = Promise.all([call(1, false), call('1', true)]);
    const waitForRpc = (includeTree: boolean) =>
      tab.waitForMessage(
        (m) =>
          m.type === 'rpc_request' &&
          (m.params as { includeTree: boolean }).includeTree === includeTree,
      );
    const [numeric, string] = await Promise.all([waitForRpc(false), waitForRpc(true)]);

    await stdio.handleRpcMessage({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1 },
    });
    expect(await tab.waitForMessage((m) => m.type === 'rpc_cancel')).toMatchObject({
      requestId: numeric.requestId,
    });
    tab.sendJson({
      type: 'rpc_result',
      requestId: string.requestId,
      ok: true,
      result: { ok: true, keptRunning: true },
    });
    const [cancelled, kept] = await pending;
    expect(cancelled).toMatchObject({
      id: 1,
      result: { isError: true, content: [{ text: expect.stringMatching(/cancelled/i) }] },
    });
    expect(kept).toMatchObject({
      id: '1',
      result: { content: [{ text: expect.stringContaining('keptRunning') }] },
    });
    expect(kept.result.isError).toBeUndefined();
  });

  it('requires a target for parallel unbound local MCP reads with two connected tabs', async () => {
    const { port, url } = await openHub({ requirePairingCode: false });
    const first = await connectRawWsClient(port);
    const second = await connectRawWsClient(port);
    const firstWelcome = await first.waitForMessage((message) => message.type === 'welcome');
    const secondWelcome = await second.waitForMessage((message) => message.type === 'welcome');
    for (const [tab, name] of [
      [first, 'First'],
      [second, 'Second'],
    ] as const) {
      tab.sendJson({ type: 'state_sync', kernelStatus: 'ready', projectName: name, focused: true });
    }

    const post = (message: object, sessionId?: string) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', ...message }),
        signal: AbortSignal.timeout(5000),
      });
    const init = await post({ id: 1, method: 'initialize', params: {} });
    const mcpSessionId = init.headers.get('mcp-session-id')!;
    expect(mcpSessionId).toBeTruthy();
    const call = async (id: number, name: string, args: object = {}) => {
      const response = await post(
        { id, method: 'tools/call', params: { name, arguments: args } },
        mcpSessionId,
      );
      return response.json();
    };
    const pending = await Promise.all([
      call(2, 'studio_get_context'),
      call(3, 'studio_get_screenshot'),
    ]);
    for (const reply of pending) {
      expect(reply).toMatchObject({
        result: {
          isError: true,
          content: [{ text: expect.stringMatching(/Multiple UI Studio.*sessionCode\/sessionId/i) }],
        },
      });
    }
    const stdio = createStudioMcpRuntime({ studioUrl: url, autoOpen: false });
    await expect(stdio.handleToolCall('studio_get_context')).rejects.toThrow(/Multiple UI Studio/);
    expect(
      [...first.messages, ...second.messages].filter((message) => message.type === 'rpc_request'),
    ).toEqual([]);

    const respond = async (tab: typeof first, method: string, result: object) => {
      const request = await tab.waitForMessage(
        (message) => message.method === method && message.type === 'rpc_request',
      );
      tab.messages.splice(tab.messages.indexOf(request), 1);
      tab.sendJson({ type: 'rpc_result', requestId: request.requestId, ok: true, result });
    };
    const explicit = call(4, 'studio_get_context', { sessionId: firstWelcome.sessionId });
    await respond(first, 'get_context', { tab: 'First' });
    await explicit;
    const failedRebind = call(5, 'studio_get_context', { sessionId: secondWelcome.sessionId });
    await respond(second, 'get_context', { ok: false, error: 'fixture failure' });
    expect((await failedRebind).result.isError).toBe(true);

    const edit = call(6, 'studio_apply_ops', { ops: [{ op: 'auto_repair' }] });
    await respond(first, 'apply_ops', { tab: 'First' });
    expect((await edit).result.content[0].text).toContain('First');
    expect(second.messages.some((message) => message.method === 'apply_ops')).toBe(false);
  });

  it('shares the hosted pairing rate limit across initialize, status, and tool calls', async () => {
    const { port, url } = await openHub({ maxPairingFailures: 3 });
    const tab = await connectRawWsClient(port);
    const welcome = await tab.waitForMessage((message) => message.type === 'welcome');
    const validCode = String(welcome.pairingCode);
    const invalidCode = '000000';
    const mcp = (method: string, code: string, params = {}) =>
      fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Pairing-Code': code },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
    const status = (code: string) =>
      fetch(`${url}/__studio_agent/status`, { headers: { 'X-Studio-Pairing-Code': code } });
    const callContext = (code: string) => mcp('tools/call', code, { name: 'studio_get_context' });

    expect((await mcp('initialize', validCode)).headers.get('mcp-session-id')).toBeTruthy();
    const rejected = await mcp('initialize', invalidCode);
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('mcp-session-id')).toBeNull();
    expect(await (await status(invalidCode)).json()).toMatchObject({ matched: false });
    expect((await callContext(invalidCode)).status).toBe(401);

    const blocked = await mcp('initialize', validCode);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(blocked.headers.has('mcp-session-id')).toBe(false);
    expect(await blocked.json()).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: { message: expect.stringMatching(/too many invalid pairing code attempts/i) },
    });
    expect((await status(validCode)).status).toBe(429);
    expect((await callContext(validCode)).status).toBe(429);
  });

  it.each([
    ['1', 'x-forwarded-for'],
    ['true', 'x-forwarded-for'],
    ['x-forwarded-for', 'x-forwarded-for'],
    ['x-real-ip', 'x-real-ip'],
    ['cf-connecting-ip', 'cf-connecting-ip'],
  ])(
    'uses only the configured proxy address header for TRUST_PROXY=%s',
    async (config, selectedHeader) => {
      vi.stubEnv('BROOKESIA_STUDIO_TRUST_PROXY', config);
      let url: string;
      try {
        ({ url } = await openHub({ maxPairingFailures: 1 }));
      } finally {
        vi.unstubAllEnvs();
      }
      const status = (client: string | undefined, other: string) => {
        const headers: Record<string, string> = {
          'X-Studio-Pairing-Code': '000000',
          'x-forwarded-for': other,
          'x-real-ip': other,
          'cf-connecting-ip': other,
        };
        if (client) {
          headers[selectedHeader] =
            selectedHeader === 'x-forwarded-for' ? `${other}, ${client}` : client;
        } else {
          delete headers[selectedHeader];
        }
        return fetch(`${url}/__studio_agent/status`, { headers });
      };

      expect((await status('203.0.113.10', '198.51.100.11')).status).toBe(200);
      expect((await status('203.0.113.10', '198.51.100.12')).status).toBe(429);
      expect((await status('203.0.113.20', '198.51.100.11')).status).toBe(200);
      expect((await status(undefined, '198.51.100.13')).status).toBe(200);
      expect((await status(undefined, '198.51.100.14')).status).toBe(429);
    },
  );

  it('assembles a chunked large WebSocket frame once and drains the next frame in the same chunk', () => {
    const hub = createStudioAgentHub({ wsHeartbeatIntervalMs: 0 });
    const server = http.createServer();
    hub.attachServer(server);
    // Deliver data events directly so the test controls the split header, mask and frame boundaries.
    const socket = Object.assign(new EventEmitter(), {
      write: vi.fn(),
      setNoDelay: vi.fn(),
      destroy: vi.fn(),
    });
    server.emit(
      'upgrade',
      {
        url: '/__studio_agent/ws',
        headers: { 'sec-websocket-key': crypto.randomBytes(16).toString('base64') },
      },
      socket,
      Buffer.alloc(0),
    );
    const projectName = 'x'.repeat(1024 * 1024);
    const frame = encodeMaskedClientWsText(JSON.stringify({ type: 'state_sync', projectName }));
    const activeScreenId = 'next'.repeat(40);
    const next = encodeMaskedClientWsText(JSON.stringify({ type: 'state_sync', activeScreenId }));
    const tail = Buffer.concat([frame.subarray(-1), next]);

    const concat = vi.spyOn(Buffer, 'concat');
    try {
      for (let i = 0; i < 14; i++) socket.emit('data', frame.subarray(i, i + 1));
      for (let i = 14; i < frame.length - 1; i += 4096) {
        socket.emit('data', frame.subarray(i, Math.min(i + 4096, frame.length - 1)));
      }
      expect(concat).toHaveBeenCalledTimes(0);
      expect(hub.listPublicSessions()[0].projectName).toBe('Brookesia UI');
      socket.emit('data', tail);
      expect(concat).toHaveBeenCalledTimes(1);
      expect(hub.listPublicSessions()[0]).toMatchObject({ projectName, activeScreenId });
    } finally {
      concat.mockRestore();
      hub.closeAll();
    }
  });

  it('rejects DNS-rebound non-loopback WS upgrades, preserves pairing rate-limit on rotate, and never leaks pairing codes in status or multi-tab errors', async () => {
    const hub = createStudioAgentHub({
      wsHeartbeatIntervalMs: 0,
      requirePairingCode: false,
      logger: { info() {}, warn() {}, error() {} },
    });
    const server = http.createServer();
    hub.attachServer(server);
    const reqHeaders = {
      'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
      host: '127.0.0.1:5178',
    };
    const makeFakeSocket = (remoteAddress = '127.0.0.1') => {
      const sock = new EventEmitter() as EventEmitter & {
        destroyed: boolean;
        remoteAddress: string;
        written: string[];
        write: (chunk: string | Buffer) => boolean;
        end: () => void;
        destroy: () => void;
        setNoDelay: () => void;
      };
      sock.destroyed = false;
      sock.remoteAddress = remoteAddress;
      sock.written = [];
      sock.write = (chunk) => {
        sock.written.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        return true;
      };
      sock.end = () => {
        sock.destroyed = true;
      };
      sock.destroy = () => {
        sock.destroyed = true;
      };
      sock.setNoDelay = () => {};
      return sock;
    };

    try {
      // #13: Non-loopback Host/Origin WS upgrade without a valid pairing code must be rejected with 403
      const evilSocket = makeFakeSocket('127.0.0.1');
      server.emit(
        'upgrade',
        {
          url: '/__studio_agent/ws',
          headers: {
            'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
            host: 'evil.example:5178',
            origin: 'http://evil.example:5178',
          },
          socket: { remoteAddress: '127.0.0.1' },
        },
        evilSocket,
        Buffer.alloc(0),
      );
      expect(evilSocket.written.join('')).toContain('403 Forbidden');
      expect(evilSocket.destroyed).toBe(true);
      expect(hub.listPublicSessions()).toHaveLength(0);

      // Connect two legitimate loopback studio sessions
      const s1 = makeFakeSocket('127.0.0.1');
      const s2 = makeFakeSocket('127.0.0.1');
      server.emit(
        'upgrade',
        { url: '/__studio_agent/ws', headers: reqHeaders, socket: { remoteAddress: '127.0.0.1' } },
        s1,
        Buffer.alloc(0),
      );
      server.emit(
        'upgrade',
        { url: '/__studio_agent/ws', headers: reqHeaders, socket: { remoteAddress: '127.0.0.1' } },
        s2,
        Buffer.alloc(0),
      );
      const pubSessions = hub.listPublicSessions();
      expect(pubSessions).toHaveLength(2);
      // #14a: listPublicSessions defaults to redacting pairingCode
      for (const s of pubSessions) {
        expect(s.pairingCode).toBeUndefined();
      }
      const withCodes = hub.listPublicSessions(true);
      const code1 = String(withCodes[0].pairingCode);
      const code2 = String(withCodes[1].pairingCode);
      expect(code1).toHaveLength(6);
      expect(code2).toHaveLength(6);

      // #14b: Multi-tab error must not leak any session's pairingCode
      await expect(
        hub.invokeSessionRpc('get_project_summary', {}, {
          requirePairingCode: false,
          requireExplicitMultiTabTarget: true,
          clientKey: '127.0.0.1',
        }),
      ).rejects.toThrow(/Multiple UI Studio browser tabs are connected/i);
      try {
        await hub.invokeSessionRpc('get_project_summary', {}, {
          requirePairingCode: false,
          requireExplicitMultiTabTarget: true,
          clientKey: '127.0.0.1',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        expect(msg).not.toContain(code1);
        expect(msg).not.toContain(code2);
      }

      // #14c: Loopback /__studio_agent/status must not leak pairingCode
      let statusBody = '';
      const statusRes = {
        writeHead: () => {},
        end: (chunk?: string | Buffer) => {
          statusBody += chunk ? chunk.toString() : '';
        },
        setHeader: () => {},
      };
      await hub.handleHttpRequest(
        {
          method: 'GET',
          url: '/__studio_agent/status',
          headers: { host: '127.0.0.1:5178' },
          socket: { remoteAddress: '127.0.0.1' },
        },
        statusRes,
      );
      expect(statusBody).not.toContain(code1);
      expect(statusBody).not.toContain(code2);

      // #12: Exhaust rate limit for clientKey, then rotate_pairing_code on WS; client must STILL be rate-limited (429)
      for (let i = 0; i < 20; i++) {
        await expect(
          hub.invokeSessionRpc('get_project_summary', {}, {
            sessionCode: 'BAD000',
            requirePairingCode: true,
            clientKey: '10.0.0.99',
          }),
        ).rejects.toThrow();
      }
      // Send rotate_pairing_code from tab 1
      s1.emit(
        'data',
        encodeMaskedClientWsText(JSON.stringify({ type: 'rotate_pairing_code' })),
      );
      // Same IP must STILL hit 429 Too Many Requests after rotation
      await expect(
        hub.invokeSessionRpc('get_project_summary', {}, {
          sessionCode: 'BAD001',
          requirePairingCode: true,
          clientKey: '10.0.0.99',
        }),
      ).rejects.toMatchObject({ httpStatus: 429 });
    } finally {
      hub.closeAll();
    }
  });

  it('enforces strict non-loopback WS bootstrap tokens, blocks spoofed Origin/missing proxy headers, rate-limits uncoded probes, allows resumable reconnects, and handles JSON-RPC batch/malformed frames', async () => {
    const hub = createStudioAgentHub({
      wsHeartbeatIntervalMs: 0,
      requirePairingCode: true,
      allowedOrigins: ['https://allowed.example'],
      trustProxyHeader: 'x-forwarded-for',
      logger: { info() {}, warn() {}, error() {} },
    });
    const server = http.createServer();
    hub.attachServer(server);
    const makeSock = (remoteAddress = '127.0.0.1') => {
      const sock = new EventEmitter() as EventEmitter & {
        destroyed: boolean;
        remoteAddress: string;
        written: string[];
        write: (chunk: string | Buffer) => boolean;
        end: () => void;
        destroy: () => void;
        setNoDelay: () => void;
      };
      sock.destroyed = false;
      sock.remoteAddress = remoteAddress;
      sock.written = [];
      sock.write = (chunk) => {
        sock.written.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        return true;
      };
      sock.end = () => {
        sock.destroyed = true;
      };
      sock.destroy = () => {
        sock.destroyed = true;
      };
      sock.setNoDelay = () => {};
      return sock;
    };

    try {
      // 1. Direct remote attacker spoofing an allowed Origin without a bootstrap token/code is rejected (403)
      const spoofedOriginSock = makeSock('203.0.113.10');
      server.emit(
        'upgrade',
        {
          url: '/__studio_agent/ws',
          headers: {
            'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
            host: 'allowed.example',
            origin: 'https://allowed.example',
          },
          socket: { remoteAddress: '203.0.113.10' },
        },
        spoofedOriginSock,
        Buffer.alloc(0),
      );
      expect(spoofedOriginSock.written.join('')).toContain('403 Forbidden');

      // 2. Direct remote client WITH bootstrap token but bypassing trusted proxy (non-loopback socket) is rejected (403)
      const directBypassToken = hub.issueWsBootstrapToken({
        headers: {
          host: 'allowed.example',
          'x-forwarded-for': '203.0.113.11',
        },
        socket: { remoteAddress: '127.0.0.1' },
      });
      expect(Boolean(directBypassToken)).toBe(true);
      const bypassSock = makeSock('203.0.113.11');
      server.emit(
        'upgrade',
        {
          url: `/__studio_agent/ws?wsToken=${encodeURIComponent(directBypassToken!)}`,
          headers: {
            'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
            host: 'allowed.example',
            origin: 'https://allowed.example',
            'x-forwarded-for': '203.0.113.11',
          },
          socket: { remoteAddress: '203.0.113.11' },
        },
        bypassSock,
        Buffer.alloc(0),
      );
      expect(bypassSock.written.join('')).toContain('403 Forbidden');

      // 3. Legitimate first tab arriving via local trusted proxy with single-use wsToken succeeds (101), replay fails (403)
      const legitToken = hub.issueWsBootstrapToken({
        headers: {
          host: 'allowed.example',
          'x-forwarded-for': '198.51.100.7',
        },
        socket: { remoteAddress: '127.0.0.1' },
      });
      expect(Boolean(legitToken)).toBe(true);
      const legitSock = makeSock('127.0.0.1');
      server.emit(
        'upgrade',
        {
          url: `/__studio_agent/ws?wsToken=${encodeURIComponent(legitToken!)}`,
          headers: {
            'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
            host: 'allowed.example',
            origin: 'https://allowed.example',
            'x-forwarded-for': '198.51.100.7',
          },
          socket: { remoteAddress: '127.0.0.1' },
        },
        legitSock,
        Buffer.alloc(0),
      );
      expect(legitSock.written.join('')).toContain('101 Switching Protocols');
      // Replay of single-use wsToken must be rejected
      const replaySock = makeSock('127.0.0.1');
      server.emit(
        'upgrade',
        {
          url: `/__studio_agent/ws?wsToken=${encodeURIComponent(legitToken!)}`,
          headers: {
            'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
            host: 'allowed.example',
            origin: 'https://allowed.example',
            'x-forwarded-for': '198.51.100.7',
          },
          socket: { remoteAddress: '127.0.0.1' },
        },
        replaySock,
        Buffer.alloc(0),
      );
      expect(replaySock.written.join('')).toContain('403 Forbidden');

      // 4. Repeated uncoded WS probes hit 429 Too Many Requests
      let saw429 = false;
      for (let i = 0; i < 20; i++) {
        const probeSock = makeSock('203.0.113.55');
        server.emit(
          'upgrade',
          {
            url: '/__studio_agent/ws',
            headers: {
              'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
              host: 'allowed.example',
              origin: 'https://allowed.example',
            },
            socket: { remoteAddress: '203.0.113.55' },
          },
          probeSock,
          Buffer.alloc(0),
        );
        if (probeSock.written.join('').includes('429 Too Many Requests')) {
          saw429 = true;
          break;
        }
      }
      expect(saw429).toBe(true);

      // 5. MCP JSON-RPC batch arrays & non-object frames return proper responses instead of hanging
      const mcp = createStudioMcpRuntime({ autoOpen: false });
      const batchReply = await mcp.handleRpcMessage([
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { jsonrpc: '2.0', id: 2, method: 'ping' },
      ]);
      expect(batchReply).toEqual([
        { jsonrpc: '2.0', id: 1, result: {} },
        { jsonrpc: '2.0', id: 2, result: {} },
      ]);
      expect(await mcp.handleRpcMessage([])).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600 },
      });
      expect(await mcp.handleRpcMessage('not-an-object')).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600 },
      });
      expect(await mcp.handleRpcMessage(42)).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600 },
      });
      expect(await mcp.handleRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
      await mcp.shutdown();

      // 6. Malformed upgrade missing Sec-WebSocket-Key returns 400 WITHOUT burning wsToken; Sec-WebSocket-Protocol token works
      const containerHub = createStudioAgentHub({
        wsHeartbeatIntervalMs: 0,
        requirePairingCode: true,
        allowedOrigins: ['https://allowed.example'],
        trustProxyHeader: 'x-forwarded-for',
        trustedProxyPeers: ['172.17.0.0/16'],
        logger: { info() {}, warn() {}, error() {} },
      });
      const containerSrv = http.createServer();
      containerHub.attachServer(containerSrv);
      try {
        const containerReqMeta = {
          headers: { host: 'allowed.example', 'x-forwarded-for': '198.51.100.42' },
          socket: { remoteAddress: '172.17.0.2' },
        };
        const tok = containerHub.issueWsBootstrapToken(containerReqMeta);
        expect(tok).toBeTruthy();

        // Missing Sec-WebSocket-Key -> 400, token NOT consumed
        const badKeySock = makeSock('172.17.0.2');
        containerSrv.emit(
          'upgrade',
          {
            url: '/__studio_agent/ws',
            headers: {
              host: 'allowed.example',
              origin: 'https://allowed.example',
              'x-forwarded-for': '198.51.100.42',
              'sec-websocket-protocol': `brookesia-studio, ws-token.${tok}`,
            },
            socket: { remoteAddress: '172.17.0.2' },
          },
          badKeySock,
          Buffer.alloc(0),
        );
        expect(badKeySock.written.join('')).toContain('400 Bad Request');

        // Same token now succeeds with valid Sec-WebSocket-Key from trusted 172.17.0.0/16 container proxy
        const goodContainerSock = makeSock('172.17.0.2');
        containerSrv.emit(
          'upgrade',
          {
            url: '/__studio_agent/ws',
            headers: {
              'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
              host: 'allowed.example',
              origin: 'https://allowed.example',
              'x-forwarded-for': '198.51.100.42',
              'sec-websocket-protocol': `brookesia-studio, ws-token.${tok}`,
            },
            socket: { remoteAddress: '172.17.0.2' },
          },
          goodContainerSock,
          Buffer.alloc(0),
        );
        const goodResp = goodContainerSock.written.join('');
        expect(goodResp).toContain('101 Switching Protocols');
        expect(goodResp).toContain('Sec-WebSocket-Protocol: brookesia-studio');

        // Per-IP issuance rate limit stops flood after 20 tokens and returns null
        const floodReq = {
          headers: { host: 'allowed.example:8443', 'x-forwarded-for': '198.51.100.99' },
          socket: { remoteAddress: '172.17.0.2' },
        };
        // Explicit port on Host matches hostname in allowedOrigins cleanly on BOTH issue AND consume!
        const portIssueTok = containerHub.issueWsBootstrapToken(floodReq);
        expect(portIssueTok).toBeTruthy();
        const portConsumeSock = makeSock('172.17.0.2');
        containerSrv.emit(
          'upgrade',
          {
            url: '/__studio_agent/ws',
            headers: {
              'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
              host: 'allowed.example',
              origin: 'https://allowed.example',
              'x-forwarded-for': '198.51.100.99',
              'sec-websocket-protocol': `brookesia-studio, ws-token.${portIssueTok}`,
            },
            socket: { remoteAddress: '172.17.0.2' },
          },
          portConsumeSock,
          Buffer.alloc(0),
        );
        expect(portConsumeSock.written.join('')).toContain('101 Switching Protocols');

        // Distributed flood from 550 distinct IPs must NOT evict an earlier legitimate client's token
        const victimReq = {
          headers: { host: 'allowed.example', 'x-forwarded-for': '198.51.100.200' },
          socket: { remoteAddress: '172.17.0.2' },
        };
        const victimTok = containerHub.issueWsBootstrapToken(victimReq);
        expect(victimTok).toBeTruthy();
        for (let i = 0; i < 550; i++) {
          containerHub.issueWsBootstrapToken({
            headers: {
              host: 'allowed.example',
              'x-forwarded-for': `10.${(i >> 8) & 255}.${i & 255}.1`,
            },
            socket: { remoteAddress: '172.17.0.2' },
          });
        }
        const victimSock = makeSock('172.17.0.2');
        containerSrv.emit(
          'upgrade',
          {
            url: '/__studio_agent/ws',
            headers: {
              'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
              host: 'allowed.example',
              origin: 'https://allowed.example',
              'x-forwarded-for': '198.51.100.200',
              'sec-websocket-protocol': `brookesia-studio, ws-token.${victimTok}`,
            },
            socket: { remoteAddress: '172.17.0.2' },
          },
          victimSock,
          Buffer.alloc(0),
        );
        expect(victimSock.written.join('')).toContain('101 Switching Protocols');

        let nullSeen = false;
        for (let i = 0; i < 25; i++) {
          if (containerHub.issueWsBootstrapToken(floodReq) === null) {
            nullSeen = true;
            break;
          }
        }
        expect(nullSeen).toBe(true);

        // 7. Hub commit-grace window resolves a late alreadyCommitted:true result after timeoutMs instead of rejecting
        const graceHub = createStudioAgentHub({
          wsHeartbeatIntervalMs: 0,
          requirePairingCode: false,
          logger: { info() {}, warn() {}, error() {} },
        });
        const graceSrv = http.createServer();
        graceHub.attachServer(graceSrv);
        const graceSock = makeSock('127.0.0.1');
        let capturedReqId = '';
        const origWrite = graceSock.write.bind(graceSock);
        graceSock.write = (chunk: string | Buffer) => {
          const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          const m = /"type":"rpc_request","requestId":"([^"]+)"/.exec(text);
          if (m) capturedReqId = m[1];
          return origWrite(chunk);
        };
        try {
          graceSrv.emit(
            'upgrade',
            {
              url: '/__studio_agent/ws',
              headers: {
                'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
                host: '127.0.0.1:5178',
              },
              socket: { remoteAddress: '127.0.0.1' },
            },
            graceSock,
            Buffer.alloc(0),
          );
          const rpcPromise = graceHub.invokeSessionRpc(
            'apply_ops',
            { ops: [] },
            { timeoutMs: 1000, requirePairingCode: false },
          );
          // Reply after timeout but before the commit-grace deadline.
          await new Promise((r) => setTimeout(r, 1150));
          expect(capturedReqId).toBeTruthy();
          graceSock.emit(
            'data',
            encodeMaskedClientWsText(
              JSON.stringify({
                type: 'rpc_result',
                requestId: capturedReqId,
                ok: true,
                alreadyCommitted: true,
                result: { ok: true, applied: 1 },
              }),
            ),
          );
          await expect(rpcPromise).resolves.toEqual({ ok: true, applied: 1 });

          // 8. Partial undo_redo error with alreadyCommitted:true propagates structured flags through HTTP /__studio_agent/rpc
          capturedReqId = '';
          let rpcHttpStatus = 0;
          let rpcHttpBody = '';
          const rpcReq = new EventEmitter() as EventEmitter & {
            method: string;
            url: string;
            headers: Record<string, string>;
            socket: { remoteAddress: string };
          };
          rpcReq.method = 'POST';
          rpcReq.url = '/__studio_agent/rpc';
          rpcReq.headers = { host: '127.0.0.1:5178', 'content-type': 'application/json' };
          rpcReq.socket = { remoteAddress: '127.0.0.1' };
          let resolveHttpDone!: () => void;
          const httpDone = new Promise<void>((r) => {
            resolveHttpDone = r;
          });
          const rpcRes = {
            writeHead: (code: number) => {
              rpcHttpStatus = code;
            },
            setHeader: () => {},
            end: (chunk?: string | Buffer) => {
              rpcHttpBody += chunk ? chunk.toString() : '';
              resolveHttpDone();
            },
          };
          graceHub.handleHttpRequest(rpcReq, rpcRes);
          rpcReq.emit(
            'data',
            Buffer.from(JSON.stringify({ method: 'undo_redo', params: { action: 'undo', steps: 2 } })),
          );
          rpcReq.emit('end');
          await new Promise((r) => setTimeout(r, 30));
          expect(capturedReqId).toBeTruthy();
          graceSock.emit(
            'data',
            encodeMaskedClientWsText(
              JSON.stringify({
                type: 'rpc_result',
                requestId: capturedReqId,
                ok: false,
                alreadyCommitted: true,
                error: 'Partial undo failed on step 2',
                result: { ok: false, completedSteps: 1 },
              }),
            ),
          );
          await httpDone;
          expect(rpcHttpStatus).toBe(200);
          const parsedErrBody = JSON.parse(rpcHttpBody);
          expect(parsedErrBody).toMatchObject({
            ok: false,
            alreadyCommitted: true,
            commitStatus: 'committed',
            partialResult: { ok: false, completedSteps: 1 },
          });
        } finally {
          graceHub.closeAll();
        }
      } finally {
        containerHub.closeAll();
      }
    } finally {
      hub.closeAll();
    }
  });
});

describe('Studio Agent browser regressions', () => {
  const distDir = path.resolve(import.meta.dirname, '../dist');
  let playwrightEntry = '';
  try {
    playwrightEntry = createRequire(import.meta.url).resolve('playwright');
  } catch {
    playwrightEntry = '';
  }
  const browserTest = it.skipIf(
    !playwrightEntry ||
      !fs.existsSync(playwrightEntry) ||
      !fs.existsSync(path.join(distDir, 'wasm', 'brookesia_gui_wasm.wasm')),
  );

  async function openStudio({
    blockWasm = false,
    mountPath = '/',
    requirePairingCode = false,
    accessToken,
    waitForKernel = true,
    beforeOpen,
  }: {
    blockWasm?: boolean;
    mountPath?: string;
    requirePairingCode?: boolean;
    accessToken?: string;
    waitForKernel?: boolean;
    beforeOpen?: (page: Page) => Promise<void>;
  } = {}) {
    const { chromium } = createRequire(import.meta.url)('playwright') as typeof import('playwright');
    const executablePath = [
      chromium.executablePath(),
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ].find((candidate) => fs.existsSync(candidate));
    if (!executablePath) return null;

    const browser = await chromium.launch({ headless: true, executablePath });
    activeCleanups.push(() => browser.close());
    const started = await startStudioStaticServer({ distDir, port: 0, requirePairingCode, accessToken });
    activeCleanups.push(async () => {
      started.agentHub.closeAll();
      await new Promise<void>((resolve) => {
        started.server.close(() => resolve());
        started.server.closeAllConnections();
      });
    });
    const mountedRequests: string[] = [];
    if (mountPath !== '/') {
      const rewritePath = (req: http.IncomingMessage) => {
        const requestPath = req.url ?? '/';
        if (requestPath.startsWith(mountPath)) {
          mountedRequests.push(requestPath);
          req.url = requestPath.slice(mountPath.length - 1);
        } else if (requestPath.startsWith('/__studio_agent/') || requestPath.startsWith('/mcp')) {
          req.url = '/wrong-mount-not-found.json';
        }
      };
      started.server.prependListener('request', rewritePath);
      started.server.prependListener('upgrade', rewritePath);
    }
    const url = new URL(mountPath, started.url);
    const page: Page = await browser.newPage({
      viewport: { width: 1520, height: 920 },
      locale: 'zh-CN',
    });
    if (blockWasm) {
      await page.route('**/wasm/brookesia_gui_wasm.wasm*', (route) => route.abort('failed'));
    }
    await beforeOpen?.(page);
    const launchUrl = new URL(mountPath === '/' ? './' : 'index.html', url);
    if (started.remoteAccessToken) launchUrl.searchParams.set('accessToken', started.remoteAccessToken);
    await page.goto(launchUrl.href, { waitUntil: 'domcontentloaded' });
    if (waitForKernel) {
      await page
        .getByTestId('studio-statusbar')
        .filter({ hasText: blockWasm ? /Kernel Error|内核错误/ : /Kernel Ready|内核就绪/ })
        .waitFor();
    }
    await page.locator('[data-testid="btn-agent-popover"][title*="Agent 实时桥已连接"]').waitFor();

    const post = async (endpoint: string, body: unknown) => {
      const response = await fetch(new URL(endpoint.slice(1), url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return response.json();
    };
    const rpc = async (method: string, params: object = {}) => {
      const body = await post('/__studio_agent/rpc', { method, params });
      if (!body.ok) throw new Error(body.error);
      return body.result;
    };
    const apply = (ops: StudioAgentOp[]) => rpc('apply_ops', { ops, includeScreenshot: false });
    const waitForLiveScreen = (screenId: string) =>
      page
        .getByTestId('artboard-live-badge')
        .filter({ hasText: `/${screenId}` })
        .waitFor();
    const clickWidget = async (targetPath: string) => {
      const { tree } = await rpc('inspect_screen', { targetPath });
      const { project } = await rpc('get_context');
      const canvas = (await page.locator('#canvas').boundingBox())!;
      const frame = tree.lvglBox;
      expect(frame).toBeTruthy();
      await page.mouse.click(
        canvas.x + ((frame.x + frame.width / 2) * canvas.width) / project.resolution.width,
        canvas.y + ((frame.y + frame.height / 2) * canvas.height) / project.resolution.height,
        { delay: 100 },
      );
    };
    return { page, post, rpc, apply, waitForLiveScreen, clickWidget, url, mountedRequests };
  }

  browserTest('reconnects on refresh after removing the private launch parameter', async (ctx) => {
    const studio = await openStudio({ requirePairingCode: true, accessToken: crypto.randomUUID() });
    if (!studio) return ctx.skip();
    const { page } = studio;
    expect(new URL(page.url()).searchParams.has('accessToken')).toBe(false);
    await page.reload();
    await page.locator('[data-testid="btn-agent-popover"][title*="Agent 实时桥已连接"]').waitFor();
    expect(new URL(page.url()).searchParams.has('accessToken')).toBe(false);
  });

  async function decorateWasmModule(page: Page, code: string) {
    await page.route('**/wasm/brookesia_gui_wasm.mjs*', (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has('originalWasmModule')) return route.continue();
      url.searchParams.set('originalWasmModule', '1');
      return route.fulfill({
        contentType: 'text/javascript',
        body: `import factory from ${JSON.stringify(url.href)};
          export default async (options) => {
            const module = await factory(options);
            ${code}
            return module;
          };`,
      });
    });
  }

  async function interceptNextWasmBoot(page: Page, intercept: () => Promise<void> | void) {
    const binding = `interceptWasmBoot_${crypto.randomBytes(8).toString('hex')}`;
    await page.exposeFunction(binding, intercept);
    await page.evaluate((name) => {
      const instantiate = WebAssembly.instantiate;
      WebAssembly.instantiate = (async (...args: Parameters<typeof instantiate>) => {
        WebAssembly.instantiate = instantiate;
        await (window as unknown as Record<string, () => Promise<void>>)[name]();
        return instantiate(...args);
      }) as typeof instantiate;
    }, binding);
  }

  async function pauseNextWasmBoot(page: Page) {
    const requested = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    await interceptNextWasmBoot(page, () => {
      requested.resolve();
      return resume.promise;
    });
    activeCleanups.push(async () => resume.resolve());
    return { requested: requested.promise, resume: resume.resolve };
  }

  async function failNextWasmBoot(page: Page) {
    await interceptNextWasmBoot(page, () => {
      throw new Error('WASM instantiation failed in test');
    });
  }

  async function pauseWasmAsset(page: Page, asset: 'wasm' | 'data') {
    const requested = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    await page.route(
      `**/wasm/brookesia_gui_wasm.${asset}*`,
      async (route) => {
        requested.resolve();
        await resume.promise;
        await route.continue().catch(() => undefined);
      },
      { times: 1 },
    );
    activeCleanups.push(async () => resume.resolve());
    return { requested: requested.promise, resume: resume.resolve };
  }

  type BrowserStudio = NonNullable<Awaited<ReturnType<typeof openStudio>>>;
  const blankHome: StudioAgentOp = {
    op: 'reset_project',
    initialScreenId: 'home',
    width: 480,
    height: 480,
  };

  function createFixture(ops: StudioAgentOp[]) {
    const starter = createClimateHubBenchmarkBundle();
    return applyStudioOpsBatch(
      { ...starter, projectName: 'Fixture', activeScreenId: 'climate_hub', selectedPaths: [] },
      { ops },
    );
  }

  async function importFixture(page: Page, bundle: JsonUiPackageBundle, meta: StudioSidecarMeta) {
    await importFixtureZip(
      page,
      buildZipArchive(bundleToArchiveEntries(bundle, meta, 'full-studio')),
    );
  }

  async function importFixtureZip(page: Page, zip: Uint8Array) {
    await page.getByTestId('btn-open-import').click();
    await page.getByTestId('input-import-zip').setInputFiles({
      name: 'agent-regression.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zip),
    });
    try {
      await page.getByTestId('input-import-zip').waitFor({ state: 'detached', timeout: 8000 });
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
    } catch (error) {
      const importError = (await page.locator('.metric-err').allTextContents()).join('\n');
      throw new Error(importError || 'Studio fixture import did not complete', { cause: error });
    }
  }

  browserTest(
    'blocks wide-canvas export when a base screen constant is absent in the narrow variant',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const token = '${constant.caption}';
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'insert_nodes', nodes: [{ type: 'label', id: 'caption', text: token }] },
      ]);
      (bundle.files['root.json'] as TestManifest).variants = [
        {
          id: 'wide',
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [{ type: 'constant', data: { caption: 'Wide caption' } }],
        },
      ];
      await importFixture(page, bundle, meta);
      const delivery = () =>
        rpc('export_project', { includeZipBase64: false, includeScreenshots: false });
      expect(await delivery()).toMatchObject({
        resolution: { width: 480 },
        geometryCheckCompleted: true,
        readyForDelivery: false,
        deliveryCheck: {
          errorCount: 1,
          diagnostics: [
            expect.objectContaining({
              severity: 'error',
              fixToken: token,
              nodePath: '/home/caption',
              message: expect.stringContaining('base assets'),
            }),
          ],
        },
      });
      expect(await apply([{ op: 'set_canvas_spec', width: 320 }])).toMatchObject({
        ok: false,
        rolledBack: true,
      });
      expect(
        await apply([
          { op: 'upsert_tokens', constants: { caption: 'Base caption' } },
          { op: 'set_canvas_spec', width: 320 },
        ]),
      ).toMatchObject({ ok: true });
      expect(await delivery()).toMatchObject({
        resolution: { width: 320 },
        readyForDelivery: true,
        deliveryCheck: { errorCount: 0 },
      });
    },
  );

  browserTest(
    'keeps a narrow-canvas navigation edit valid when switching to a wide-only action scope',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        { ...blankHome, width: 320 },
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            { type: 'button', id: 'open', text: 'Detail', placement: { x: 24, y: 32 } },
            { type: 'button', id: 'extra', text: 'More', placement: { x: 24, y: 130 } },
          ],
        },
      ]);
      (bundle.files['root.json'] as TestManifest).variants = [
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [
            {
              type: 'viewScreen',
              id: 'wide_tools',
              children: [
                {
                  type: 'button',
                  id: 'unique',
                  events: [{ type: 'clicked', action: 'nav_home_to_detail' }],
                },
                {
                  type: 'button',
                  id: 'reserved',
                  events: [{ type: 'clicked', action: 'wide_open' }],
                  placement: { mode: 'absolute', x: 100, y: 50 },
                },
              ],
            },
          ],
        },
      ];
      await importFixture(page, bundle, meta);
      const wire: StudioAgentOp = {
        op: 'wire_flow',
        sourcePath: '/home/open',
        targetScreenId: 'detail',
      };
      expect(await apply([wire])).toMatchObject({ ok: true });
      expect((await rpc('inspect_screen', { targetPath: '/home/open' })).tree.events).toMatchObject(
        [{ action: 'nav_home_to_detail_2' }],
      );
      const explicit: StudioAgentOp = { ...wire, sourcePath: '/home/extra', action: 'wide_open' };
      expect(await apply([{ ...explicit, strictAction: true }])).toMatchObject({
        ok: false,
        error: expect.stringMatching(/wide_open.*already bound/),
      });
      expect(await apply([explicit])).toMatchObject({ ok: true });
      expect(
        (await rpc('inspect_screen', { targetPath: '/home/extra' })).tree.events,
      ).toMatchObject([{ action: 'wide_open_extra' }]);

      expect(await apply([{ op: 'set_canvas_spec', width: 480 }])).toMatchObject({ ok: true });
      expect((await rpc('get_context')).screens.map(({ id }: { id: string }) => id)).toContain(
        'wide_tools',
      );
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('detail');
    },
  );

  browserTest.for(['missing from', 'empty from'] as const)(
    'keeps the %s route and navigates with a new action when rewiring to another page',
    async (format, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'first', activate: false },
        { op: 'upsert_screen', screenId: 'second', activate: false },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'button',
              id: 'open',
              text: 'Open',
              events: [{ type: 'clicked', action: 'go' }],
            },
          ],
        },
      ]);
      const original = {
        action: 'go',
        to: 'first',
        ...(format === 'empty from' && { from: [] }),
      };
      Object.assign(bundle.files['flows/main.json'] as JsonUiScreenFlow, {
        screens: ['home', 'first', 'second'],
        transitions: [original],
      });
      await importFixture(page, bundle, meta);
      const wire: StudioAgentOp = {
        op: 'wire_flow',
        sourcePath: '/home/open',
        targetScreenId: 'second',
      };
      // Explicit `from: ['home']` overrides the wildcard route in the same flow without E060
      expect(await apply([{ ...wire, action: 'go' }])).toMatchObject({ ok: true });
      expect((await rpc('get_context')).flows[0].transitions).toEqual([
        original,
        { action: 'go', from: ['home'], to: 'second' },
      ]);
      expect((await rpc('inspect_screen', { targetPath: '/home/open' })).tree.events).toMatchObject(
        [{ action: 'go' }],
      );
      expect(
        await rpc('export_project', { includeZipBase64: false, includeScreenshots: false }),
      ).toMatchObject({ readyForDelivery: true, deliveryCheck: { aotBlockerCount: 0 } });

      // Interaction inspector must display the overriding explicit destination `/second` and jump to it
      await page.getByTestId('layer-row-/home/open').click();
      await page.getByTestId('right-tab-interaction').click();
      const inspector = page.getByTestId('interaction-inspector');
      const hintBox = inspector.locator('.inspector-hint-box', { hasText: '点击 open' });
      await hintBox.waitFor();
      expect(await hintBox.innerText()).toContain('/second');
      expect(await hintBox.innerText()).not.toContain('/first');
      await inspector.getByText('已关联页面跳转 → /second').waitFor();
      await hintBox.getByRole('button', { name: '去目标页' }).click();
      await page.getByTestId('layer-row-/second').waitFor();

      // Duplicating `home` must produce a single non-conflicting transition `home_2/go_2 -> second` that loads cleanly in WASM
      await page.getByTestId('screen-tab-home').click();
      await page.getByTestId('btn-duplicate-screen-home').click();
      await page.getByTestId('layer-row-/home_2').waitFor();
      await page
        .getByTestId('studio-statusbar')
        .filter({ hasText: /Kernel Ready|内核就绪/ })
        .waitFor();
      const afterDup = await rpc('get_context');
      expect(afterDup.project.kernelStatus).toBe('ready');
      expect(
        afterDup.flows[0].transitions.filter(
          (tr: { from?: string[] }) => Array.isArray(tr.from) && tr.from.includes('home_2'),
        ),
      ).toEqual([{ action: 'go_2', from: ['home_2'], to: 'second' }]);

      await page.getByTestId('screen-tab-home').click();
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('second');
    },
  );

  browserTest(
    'instantiates two matching-width templates inside a constant-backed row without clipping',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'home', layout: 'none', style: { padding: 0 } },
        {
          op: 'upsert_template',
          templateId: 'card',
          node: { type: 'container', placement: { mode: 'flow', width: 'match', height: '48dp' } },
        },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'container',
              id: 'row',
              placement: { mode: 'absolute', x: 0, y: 20, width: 480, height: 90 },
            },
          ],
        },
      ]);
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'constant',
        data: { layouts: { row: { type: 'flex', flex_flow: 'row' } } },
      });
      Object.assign(findNodeInBundle(bundle, '/home/row')!, { layout: '${constant.layouts.row}' });
      await importFixture(page, bundle, meta);
      expect(
        await apply(
          ['one', 'two'].map(
            (id): StudioAgentOp => ({
              op: 'instantiate_template',
              templateId: 'card',
              id,
              parentPath: '/home/row',
            }),
          ),
        ),
      ).toMatchObject({ ok: true });
      const inspect = async (id: string) =>
        (await rpc('inspect_screen', { targetPath: `/home/row/${id}` })).tree;
      const first = await inspect('one');
      const second = await inspect('two');
      for (const instance of [first, second]) {
        expect(instance.overrides['.'].placement).toMatchObject({
          mode: 'flow',
          width: '120dp',
          flexGrow: 1,
        });
        expect(instance.lvglBox.width).toBeGreaterThan(0);
      }
      expect(second.lvglBox.y).toBe(first.lvglBox.y);
      expect(second.lvglBox.x).toBeGreaterThanOrEqual(first.lvglBox.x + first.lvglBox.width);
      expect(second.lvglBox.x + second.lvglBox.width).toBeLessThanOrEqual(480);
      expect((await rpc('inspect_screen', { targetPath: '/home/row' })).tree.layout).toBe(
        '${constant.layouts.row}',
      );
    },
  );

  browserTest.for(['unbound selection', 'selection bound but not simulated'] as const)(
    'restores a dropdown third option after resetting only its options with %s',
    async (format, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, waitForLiveScreen } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [
            {
              type: 'dropdown',
              id: 'choice',
              placement: { x: 25, y: 46, width: 190, height: 42 },
              dropdownProps: { options: ['First', 'Second', 'Third'], selectedIndex: 2 },
              bindings: {
                'dropdownProps.options': 'menu',
                ...(format === 'selection bound but not simulated' && {
                  'dropdownProps.selectedIndex': 'selected',
                }),
              },
            },
          ],
        },
      ]);
      const node = findNodeInBundle(bundle, '/home/choice')!;
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets.unshift({
        type: 'constant',
        data: { menuDefaults: { options: ['First', 'Second', 'Third'], selected_index: 2 } },
      });
      node.dropdown_props = '${constant.menuDefaults}';
      delete node.dropdownProps;
      await importFixture(page, bundle, meta);
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const screenshot = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const authored = await screenshot();
      const panel = page.getByTestId('live-console-sim-push-panel');
      const row = panel
        .locator('.sim-var-row')
        .filter({ has: page.getByText('menu', { exact: true }) });
      const simulated = '["Temporary one","Temporary two","Temporary three"]';
      await row.getByPlaceholder('输入模拟值...').fill(simulated);
      await row.getByRole('button', { name: '推送', exact: true }).click();
      await row.getByText(`当前: ${simulated}`, { exact: false }).waitFor({ timeout: 5000 });
      expect(await screenshot()).not.toBe(authored);
      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      await waitForLiveScreen('home');
      expect(await screenshot()).toBe(authored);
    },
  );

  browserTest.for(['file', 'inline constant-backed'] as const)(
    'restores implicit binding defaults in place and continues the %s Live Play flow',
    async (format, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'details',
          activate: false,
          mountMode: 'dynamic',
          layout: 'none',
          children: [
            { type: 'button', id: 'back', text: 'Back', placement: { x: 30, y: 30 } },
            {
              type: 'button',
              id: 'bound',
              text: 'Bound',
              placement: { x: 30, y: 110 },
              stateStyles: { disabled: { bgColor: '#9D1725' } },
              bindings: { 'commonProps.disabled': 'details_disabled' },
            },
          ],
        },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [{ type: 'button', id: 'open', text: 'Open' }],
        },
        {
          op: 'wire_flow',
          sourcePath: '/home/open',
          targetScreenId: 'details',
          action: 'open_details',
        },
        {
          op: 'wire_flow',
          sourcePath: '/details/back',
          targetScreenId: 'home',
          action: 'return_home',
        },
      ]);
      if (format === 'inline constant-backed') {
        const root = bundle.files['root.json'] as TestManifest;
        const authored = bundle.files['flows/main.json'] as JsonUiScreenFlow;
        root.assets = root.assets.map((entry) =>
          entry === 'flows/main.json'
            ? {
                ...authored,
                initial: '${constant.flowInitial}',
                screens: '${constant.flowMembers}',
              }
            : entry,
        );
        root.assets.unshift({
          type: 'constant',
          data: { flowInitial: 'home', flowMembers: ['home', 'details'] },
        });
        delete bundle.files['flows/main.json'];
      }
      await importFixture(page, bundle, meta);
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('details');
      const authored = await rpc('get_screenshot');
      const panel = page.getByTestId('live-console-sim-push-panel');
      const row = panel
        .locator('.sim-var-row')
        .filter({ has: page.getByText('details_disabled', { exact: true }) });
      await row.getByRole('button', { name: '推送 true (开)', exact: true }).click();
      await row.getByText('当前: true', { exact: false }).waitFor({ timeout: 5000 });
      expect((await rpc('get_screenshot')).screenshotPngBase64).not.toBe(
        authored.screenshotPngBase64,
      );
      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      await waitForLiveScreen('details');
      expect(await rpc('get_screenshot')).toMatchObject({
        screenId: 'details',
        screenshotPngBase64: authored.screenshotPngBase64,
      });
      expect((await rpc('get_context')).flows[0].initial).toBe('home');
      await clickWidget('/details/back');
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('details');
      await page.getByRole('button', { name: '回到流程起始页 (/home)', exact: true }).click();
      await waitForLiveScreen('home');
    },
  );

  async function reopenSavedFixture(page: Page, formattedNodePath: string) {
    await page.waitForFunction((nodePath) => {
      const saved = localStorage.getItem('brookesia_ui_studio_workspace_v1');
      return !!(saved && JSON.parse(saved).meta.bindingFormats?.[nodePath]);
    }, formattedNodePath);
    await page.reload();
    await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
    await page.locator('[data-testid="btn-agent-popover"][title*="Agent 实时桥已连接"]').waitFor();
  }

  browserTest(
    'reopens shared label and numeric bindings with their authored defaults intact',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'label',
              id: 'reading',
              text: '65',
              style: { opacity: 155 },
              placement: { x: 25, y: 30, width: 110, height: 32 },
              bindings: { 'labelProps.text': 'shared', 'style.opacity': 'shared' },
              bindingFormat: { suffix: '%' },
            },
          ],
        },
      ]);
      await importFixture(page, bundle, meta);
      const { screenScreenshots } = await rpc('export_project', { includeZipBase64: false });
      expect(screenScreenshots).toMatchObject([
        { screenId: 'home', pngBase64: expect.any(String) },
      ]);

      await reopenSavedFixture(page, '/home/reading');
      expect(await rpc('get_context')).toMatchObject({
        project: { kernelStatus: 'ready' },
        bindingFormats: { '/home/reading': { suffix: '%' } },
      });
      expect(await rpc('get_screenshot')).toMatchObject({
        screenId: 'home',
        screenshotPngBase64: screenScreenshots[0].pngBase64,
      });
    },
  );

  browserTest(
    'continues booting and seeding other labels after a preview write is rejected',
    async (ctx) => {
      const studio = await openStudio({
        beforeOpen: (page) =>
          decorateWasmModule(
            page,
            `
      const ccall = module.ccall;
      module.ccall = (name, returnType, argTypes, args, options) => {
        const attempts = globalThis.recordPreviewAttempts;
        if (attempts && name === 'studio_wasm_set_binding') {
          attempts.push({ key: args[1], payload: args[2] });
          if (args[1] === 'first') throw new Error('Rejected preview write in test');
        }
        return ccall(name, returnType, argTypes, args, options);
      };
    `,
          ),
      });
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'label',
              id: 'primary',
              text: '65',
              bindings: { 'labelProps.text': 'first' },
              bindingFormat: { suffix: '%' },
            },
            {
              type: 'label',
              id: 'secondary',
              text: '70',
              placement: { y: 80 },
              bindings: { 'labelProps.text': 'second' },
              bindingFormat: { suffix: '%' },
            },
          ],
        },
      ]);
      await importFixture(page, bundle, meta);
      const warnings: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
      });
      await page.addInitScript(() => Reflect.set(globalThis, 'recordPreviewAttempts', []));
      await reopenSavedFixture(page, '/home/primary');
      expect(await page.evaluate(() => Reflect.get(globalThis, 'recordPreviewAttempts'))).toEqual(
        expect.arrayContaining([
          { key: 'first', payload: '65%' },
          { key: 'second', payload: '70%' },
        ]),
      );
      expect(warnings).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/Could not seed preview binding 'first' on '\/home\/primary'/),
        ]),
      );
      expect(await rpc('get_screenshot')).toMatchObject({
        screenId: 'home',
        screenshotPngBase64: expect.any(String),
      });
    },
  );

  browserTest(
    'exports and auto-repairs a project without rewriting valid SDK bindings',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const inputBindings = {
        'textInputProps.text': 'entry',
        'textInputProps.placeholder': 'hint',
        'style.opacity': 'alpha',
      };
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'textInput',
              id: 'input',
              textInputProps: { text: '', placeholder: 'Original hint' },
              placement: { x: 24, y: 28, width: 170, height: 48 },
              bindings: inputBindings,
            },
            {
              type: 'slider',
              id: 'slider',
              placement: { x: 24, y: 115, width: 150, height: 22 },
              rangeProps: { step: 1, value: 5 },
              bindings: { 'rangeProps.step': 'step' },
            },
          ],
        },
      ]);
      await importFixture(page, bundle, meta);
      const preflight = await rpc('export_project', {
        includeZipBase64: false,
        includeScreenshots: false,
      });
      // Runtime-only bindings (style.opacity, rangeProps.step) remain valid at runtime,
      // but AOT preflight flags them as E030 blockers and sets readyForDelivery: false.
      expect(preflight).toMatchObject({
        readyForDelivery: false,
        deliveryCheck: {
          aotBlockerCount: 2,
          aotBlockers: expect.arrayContaining([
            expect.objectContaining({
              path: '/home/input.bindings.style.opacity',
              message: expect.stringContaining('E030'),
            }),
            expect.objectContaining({
              path: '/home/slider.bindings.rangeProps.step',
              message: expect.stringContaining('E030'),
            }),
          ]),
        },
      });
      expect(await apply([{ op: 'auto_repair', fixes: ['incompatible_bindings'] }])).toMatchObject({
        ok: true,
        changed: false,
      });
      expect((await rpc('inspect_screen', { targetPath: '/home/input' })).tree.bindings).toEqual(
        inputBindings,
      );
      expect((await rpc('inspect_screen', { targetPath: '/home/slider' })).tree.bindings).toEqual({
        'rangeProps.step': 'step',
      });

      const before = await rpc('get_screenshot');
      expect(
        await rpc('simulate_bindings', {
          values: { hint: 'Updated placeholder' },
          includeScreenshot: false,
        }),
      ).toMatchObject({ ok: true, pushedKeys: ['hint'] });
      expect((await rpc('get_screenshot')).screenshotPngBase64).not.toBe(
        before.screenshotPngBase64,
      );
    },
  );

  browserTest(
    'validates color binding values before deferring writes to an unmounted page',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'later',
            activate: false,
            mountMode: 'dynamic',
            children: [
              { type: 'image', id: 'picture', bindings: { 'imageProps.recolor': 'tint' } },
              {
                type: 'container',
                id: 'panel',
                placement: { x: 190, y: 65 },
                bindings: {
                  'style.bgGradientColor': 'gradient',
                  'partStyles.indicator.stateStyles.pressed.shadowColor': 'shadow',
                },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const push = (values: Record<string, string>) =>
        rpc('simulate_bindings', { values, includeScreenshot: false });
      const badValues = { tint: '${color.accent}', gradient: 'red', shadow: '#ab0' };
      const rejected = {
        ok: false,
        pushedKeys: [],
        failedBindings: [
          {
            nodePath: '/later/picture',
            storeKey: 'tint',
            fieldPath: 'imageProps.recolor',
            error: expect.stringContaining('#RRGGBB'),
          },
          { nodePath: '/later/panel', storeKey: 'gradient', fieldPath: 'style.bgGradientColor' },
          {
            nodePath: '/later/panel',
            storeKey: 'shadow',
            fieldPath: 'partStyles.indicator.stateStyles.pressed.shadowColor',
          },
        ],
      };
      const deferredRejection = await push(badValues);
      expect(deferredRejection).toMatchObject({ ...rejected, appliedSimVariables: {} });
      expect(deferredRejection).not.toHaveProperty('deferredUnmountedKeys');

      const unresolvedTheme = await push({ gradient: '${color.missing}' });
      expect(unresolvedTheme).toMatchObject({
        ok: false,
        pushedKeys: [],
        appliedSimVariables: {},
        failedBindings: [
          { fieldPath: 'style.bgGradientColor', error: expect.stringContaining('cannot resolve') },
        ],
      });
      expect(unresolvedTheme).not.toHaveProperty('deferredUnmountedKeys');

      const validValues = { tint: '', gradient: '#aB1234', shadow: '#112233' };
      expect(await push(validValues)).toMatchObject({
        ok: true,
        pushedKeys: [],
        deferredUnmountedKeys: ['tint', 'gradient', 'shadow'],
        appliedSimVariables: validValues,
      });
      expect(await rpc('get_screenshot', { screenId: 'later' })).toMatchObject({
        screenId: 'later',
        screenshotPngBase64: expect.any(String),
      });
      expect(await push(badValues)).toMatchObject({
        ...rejected,
        appliedSimVariables: validValues,
      });
      expect(await push({ tint: '#123AbC' })).toMatchObject({ ok: true, pushedKeys: ['tint'] });
    },
  );

  browserTest(
    'blocks export for duplicate screens and templates in co-loaded inactive variants',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      root.assets.unshift({
        type: 'constant',
        data: { detailId: 'shared_detail', cardId: 'shared_card' },
      });
      bundle.files['screens/wide-detail.json'] = {
        type: 'viewScreen',
        id: '${constant.detailId}',
        children: [],
      };
      bundle.files['templates/wide-card.json'] = {
        type: 'viewTemplate',
        id: '${constant.cardId}',
        node: { type: 'container' },
      };
      root.variants = [
        {
          id: 'wide',
          when: '${expr(${env.widthPx} >= 700)}',
          assets: [
            'screens/wide-detail.json',
            'templates/wide-card.json',
            { type: 'viewScreen', id: 'shared_namespace', children: [] },
          ],
        },
        {
          id: 'tall',
          when: '${expr(${env.heightPx} >= 700)}',
          assets: [
            { type: 'viewScreen', id: 'shared_detail', children: [] },
            { type: 'viewTemplate', id: 'shared_card', node: { type: 'container' } },
            { type: 'viewTemplate', id: 'shared_namespace', node: { type: 'container' } },
          ],
        },
      ];
      await importFixture(page, bundle, meta);

      const result = await rpc('export_project', {
        includeZipBase64: false,
        includeScreenshots: false,
      });
      expect(result).toMatchObject({
        ok: true,
        resolution: { width: 480, height: 480 },
        geometryCheckCompleted: true,
        structuralChecksPassed: false,
        readyForDelivery: false,
        deliveryCheck: {
          errorCount: 3,
          checkedScreenIds: ['home'],
          diagnostics: expect.arrayContaining(
            ['shared_detail', 'shared_card', 'shared_namespace'].map((id, index) =>
              expect.objectContaining({
                severity: 'error',
                file: 'root.json',
                path: `variants[1].assets[${index}].id`,
                message: expect.stringMatching(new RegExp(`重复的顶层节点 ID "${id}".*wide.*tall`)),
              }),
            ),
          ),
        },
      });
    },
  );

  browserTest(
    'exports custom font mappings and appends only missing built-in fonts in both ZIP layouts',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [
            { type: 'label', id: 'title', text: 'Hello', style: { font: '${font.default}' } },
            {
              type: 'label',
              id: 'caption',
              text: '说明',
              style: { font: '${font.zh_CN}' },
              placement: { x: 20, y: 66 },
            },
          ],
        },
      ]);
      const customFontSet = {
        type: 'fontSet',
        source: { family: 'Brand' },
        fonts: [
          {
            id: 'brand_display',
            kind: 'file',
            src: 'fonts/BrandDisplay.ttf',
            languages: ['en'],
            fallbacks: ['default'],
          },
          { id: 'default', kind: 'file', src: 'fonts/CustomLatin.ttf', languages: ['de', 'en'] },
          {
            id: 'brand_symbols',
            kind: 'file',
            src: 'fonts/BrandSymbols.ttf',
            languages: [],
            label: 'Symbols',
          },
        ],
      };
      const sourceEntries = bundleToArchiveEntries(bundle, meta, 'full-studio').filter(
        ({ path }) => path !== 'runtime/fontSet.json',
      );
      sourceEntries.push({
        path: 'runtime/fontSet.json',
        data: new TextEncoder().encode(JSON.stringify(customFontSet)),
      });
      await importFixtureZip(page, buildZipArchive(sourceEntries));

      for (const layout of ['full-studio', 'runtime-only']) {
        const { archive } = await rpc('export_project', { layout, includeScreenshots: false });
        expect(archive.layout).toBe(layout);
        const entries = await parseZipArchive(Buffer.from(archive.zipBase64, 'base64'));
        const fontPath = layout === 'runtime-only' ? 'fontSet.json' : 'runtime/fontSet.json';
        expect(entries.filter(({ path }) => path === fontPath)).toHaveLength(1);
        const { bundle: exported } = archiveEntriesToBundle(entries);
        expect(exported.files['fontSet.json']).toEqual({
          ...customFontSet,
          fonts: [
            ...customFontSet.fonts,
            {
              id: 'zh_CN',
              kind: 'file',
              src: 'NotoSansSC-Regular.subset.ttf',
              languages: ['en', 'zh_CN'],
            },
          ],
        });
        expect((exported.files['root.json'] as TestManifest).assets).not.toContain('fontSet.json');
      }
    },
  );

  browserTest('exports an inline screen whose constant children render in WASM', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.unshift(
      {
        type: 'constant',
        data: {
          heading: {
            type: 'label',
            id: 'heading',
            labelProps: { text: 'Constant title' },
            placement: { mode: 'absolute', x: 28, y: 40, width: 170, height: 26 },
          },
        },
      },
      {
        type: 'constant',
        data: { master: { type: 'container', children: ['${constant.heading}'] } },
      },
    );
    root.assets = root.assets.map((entry) =>
      entry === 'screens/home.json'
        ? { type: 'viewScreen', id: 'home', children: ['${constant.heading}'] }
        : entry,
    );
    delete bundle.files['screens/home.json'];
    root.assets.push({ type: 'viewTemplate', id: 'card', node: '${constant.master}' });
    await importFixture(page, bundle, meta);

    const result = await rpc('export_project', { includeZipBase64: false });
    expect(result).toMatchObject({
      readyForDelivery: true,
      structuralChecksPassed: true,
      deliveryCheck: { diagnostics: [], checkedScreenIds: ['home'], styleResolutionVerified: true },
      screenScreenshots: [{ screenId: 'home', pngBase64: expect.any(String) }],
    });
  });

  browserTest(
    'renames the wide-screen animation and its effects without touching the narrow file', async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const makeHome = () => ({
        type: 'viewScreen', id: 'home', children: [
          {
            type: 'button', id: 'card', animations: [{
              id: 'pulse', trigger: 'manual', property: 'opacity', fromMode: 'absolute',
              from: 100, toMode: 'absolute', to: 255, duration: 240,
            }],
            events: [{ type: 'clicked', effects: [
              { type: 'startAnimation', target: 'self', animationId: 'pulse' },
            ] }],
          },
          { type: 'button', id: 'stop', events: [{ type: 'clicked', effects: [
            { type: 'stopAnimation', target: '/home/card', animationId: 'pulse' },
          ] }] },
        ],
      });
      delete bundle.files['screens/home.json'];
      bundle.files['narrow.json'] = makeHome();
      bundle.files['wide.json'] = makeHome();
      bundle.files['root.json'] = {
        version: '0.1.1', assets: [], variants: [
          { when: '${expr(${env.widthPx} < 400)}', assets: ['narrow.json'] },
          { when: '${expr(${env.widthPx} >= 400)}', assets: ['wide.json'] },
        ],
      };
      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-layers').click();
      await page.getByTestId('layer-row-/home/card').click();
      await page.getByTestId('right-tab-interaction').click();
      await page.getByTestId('anim-card-0').locator('details summary').click({ timeout: 5000 });
      const input = page.getByTestId('anim-id-0');
      await input.fill('steady');
      await input.press('Enter');
      const saved = async () => {
        const { archive } = await rpc('export_project', { includeScreenshots: false });
        const entries = await parseZipArchive(Buffer.from(archive.zipBase64, 'base64'));
        return archiveEntriesToBundle(entries).bundle.files;
      };
      const files = await saved();
      expect(files['narrow.json']).toEqual(makeHome());
      const expected = makeHome();
      expected.children[0].animations![0].id = 'steady';
      for (const node of expected.children) node.events[0].effects[0].animationId = 'steady';
      expect(files['wide.json']).toEqual(expected);
      await rpc('undo_redo', { action: 'undo', includeScreenshot: false });
      expect((await saved())['wide.json']).toEqual(makeHome());
    },
  );

  browserTest(
    'applies one batch color to inline instances with variant and constant template IDs', async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      const card = (id: string, templateId: string, x: number) => ({
        type: 'templateRef' as const, id, templateId,
        overrides: { '.': { placement: { mode: 'absolute', width: 80, height: 80, x, y: 20 } } },
      });
      home.children = [card('first', 'tile', 20), card('second', '${constant.tpl}', 140)];
      root.assets = [{ type: 'constant', data: { tpl: 'tile' } }, home];
      delete bundle.files['screens/home.json'];
      const tile = (color: string) => ({
        type: 'viewTemplate', id: 'tile', node: { type: 'container', style: { bgColor: color } },
      });
      root.variants = [
        { when: '${expr(${env.widthPx} < 400)}', assets: [tile('#AA0000')] },
        { when: '${expr(${env.widthPx} >= 400)}', assets: [tile('#00AA00')] },
      ];
      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-layers').click();
      await page.getByTestId('layer-row-/home/first').click();
      await page.getByTestId('layer-row-/home/second').click({ modifiers: ['Control'] });
      await page.getByTestId('batch-color-token-input').fill('#123456');
      await page.getByTestId('batch-color-token-input').press('Enter');
      await page.getByTestId('btn-batch-apply-bg').click();
      const saved = async () => {
        const { archive } = await rpc('export_project', { includeScreenshots: false });
        const entries = await parseZipArchive(Buffer.from(archive.zipBase64, 'base64'));
        return archiveEntriesToBundle(entries).bundle.files['root.json'] as TestManifest;
      };
      const updated = await saved();
      expect(updated.variants).toEqual(root.variants);
      expect((updated.assets[1] as JsonUiScreenAsset).children).toEqual(
        home.children.map((item) => ({
          ...item, overrides: { '.': { ...item.overrides!['.'], style: { bgColor: '#123456' } } },
        })),
      );
      await rpc('undo_redo', { action: 'undo', includeScreenshot: false });
      expect((await saved()).assets).toEqual(root.assets);
    },
  );

  browserTest(
    'warns about a retired legacy slot override on detach and restores it on undo',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'viewTemplate', id: 'card',
        node: { type: 'container', children: [{ type: 'slot', id: 'body', children: [] }] },
      });
      const value = { type: 'label' as const, id: 'reading', labelProps: { text: 'Current' } };
      const item = {
        type: 'templateRef' as const, id: 'item', templateId: 'card',
        templateRef: {
          slots: { body: [{ ...value, id: 'old_value' }] },
          overrides: { old_value: { labelProps: { text: 'Old' } } },
        },
        slots: { body: [value] },
      };
      (bundle.files['screens/home.json'] as JsonUiScreenAsset).children = [item];
      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-layers').click();
      await page.getByTestId('layer-row-/home/item').click();
      await page.getByTestId('btn-detach-template').click();
      await page.getByTestId('undo-feedback-toast').filter({ hasText: 'old_value' }).waitFor();
      await page.getByTestId('template-overrides-panel').waitFor({ state: 'detached' });
      await page.getByTestId('btn-toast-undo').click();
      await page.getByTestId('template-overrides-panel').waitFor();
      const { archive } = await studio.rpc('export_project', { includeScreenshots: false });
      const saved = archiveEntriesToBundle(await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')));
      expect(findNodeInBundle(saved.bundle, '/home/item')).toEqual(item);
    },
  );

  browserTest(
    'detaches and unbinds the supplied slot target from the inspector in one undo step',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const value = {
        type: 'label', id: 'reading', labelProps: { text: 'Current' },
        bindings: { 'labelProps.text': 'measurement', 'commonProps.hidden': 'hide_reading' },
      };
      root.assets.unshift('templates/card.json', 'templates/metric.json');
      bundle.files['templates/card.json'] = {
        type: 'viewTemplate', id: 'card',
        node: {
          type: 'container',
          bindings: { 'commonProps.hidden': 'hide_card' },
          children: [{ type: 'slot', id: 'body', children: [{ ...value, id: 'unused' }] }],
        },
      };
      bundle.files['templates/metric.json'] = {
        type: 'viewTemplate', id: 'metric',
        node: { type: 'container', children: [value] },
      };
      const item = {
        type: 'templateRef' as const, id: 'item', templateId: 'card',
        slots: { body: [{ type: 'templateRef' as const, id: 'nested', templateId: 'metric' }] },
      };
      const sibling = { type: 'templateRef' as const, id: 'other', templateId: 'card' };
      (bundle.files['screens/home.json'] as JsonUiScreenAsset).children = [item, sibling];
      await importFixture(page, bundle, meta);
      const savedBundle = async () => {
        const { archive } = await rpc('export_project', { includeScreenshots: false });
        return archiveEntriesToBundle(await parseZipArchive(Buffer.from(archive.zipBase64, 'base64'))).bundle;
      };

      await page.getByTestId('left-tab-layers').click();
      await page.getByTestId('layer-row-/home/item').click();
      await page.getByTestId('template-overrides-panel').waitFor();
      const unbind = (path: string) => page.getByTestId(`override-binding-detach-unbind-${path}`);
      expect(await unbind('unused').count()).toBe(0);
      expect(await unbind('.').count()).toBe(1);
      expect(await unbind('nested/reading').count()).toBe(1);
      await unbind('nested/reading').click();
      await page.getByTestId('template-overrides-panel').waitFor({ state: 'detached' });
      const detached = await savedBundle();
      expect(findNodeInBundle(detached, '/home/item/nested/reading')?.bindings).toEqual({
        'commonProps.hidden': 'hide_reading',
      });
      expect(findNodeInBundle(detached, '/home/item')?.bindings).toEqual({ 'commonProps.hidden': 'hide_card' });
      expect(findNodeInBundle(detached, '/home/other')).toEqual(sibling);
      expect(await rpc('undo_redo', { action: 'undo', includeScreenshot: false })).toMatchObject({ ok: true });
      expect(findNodeInBundle(await savedBundle(), '/home/item')).toEqual(item);
    },
  );

  browserTest(
    'keeps interaction template references through widget creation, replacement, and instance overrides',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      root.assets.unshift(
        { type: 'interactionTemplate', id: 'clickable', commonProps: { clickable: true } },
        { type: 'interactionTemplate', id: 'show', commonProps: { hidden: false } },
        {
          type: 'interactionTemplate',
          id: 'navigate',
          events: [{ type: 'clicked', action: 'go_detail' }],
        },
      );
      Object.assign(bundle.files['flows/main.json'] as JsonUiScreenFlow, {
        screens: ['home', 'detail'],
        transitions: [{ from: ['home'], action: 'go_detail', to: 'detail' }],
      });
      await importFixture(page, bundle, meta);
      expect(
        await apply([
          {
            op: 'upsert_template',
            templateId: 'card',
            node: {
              type: 'container',
              interaction_refs: ['show'],
              layout: 'none',
              children: [
                {
                  type: 'button',
                  id: 'select',
                  text: 'Open',
                  events: [{ type: 'clicked', action: 'unsafe_master_action' }],
                },
              ],
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'button',
                id: 'inserted',
                text: 'Insert',
                interaction_refs: ['clickable'],
                placement: { x: 20, y: 210 },
              },
              { type: 'button', id: 'replace_me', text: 'Original', placement: { x: 180, y: 210 } },
              {
                type: 'templateRef',
                id: 'tile',
                templateId: 'card',
                interaction_refs: ['show'],
                placement: { x: 30, y: 40, width: 190, height: 130 },
                overrides: {
                  '.': { interactionRefs: ['clickable'] },
                  select: { interaction_refs: ['navigate'] },
                },
              },
            ],
          },
          {
            op: 'replace_node',
            targetPath: '/home/replace_me',
            node: {
              type: 'button',
              text: 'Replaced',
              interactionRefs: ['show'],
              placement: { x: 180, y: 210 },
            },
          },
          {
            op: 'upsert_screen',
            screenId: 'detail',
            activate: false,
            children: [
              {
                type: 'button',
                id: 'details',
                text: 'Details',
                interactionRefs: ['clickable'],
                interaction_refs: ['unknown_alias'],
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      const { archive } = await rpc('export_project', { includeScreenshots: false });
      const { bundle: authored } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')),
      );
      expect(findNodeInBundle(authored, '/home/inserted')).toMatchObject({
        interactionRefs: ['clickable'],
      });
      expect(findNodeInBundle(authored, '/home/replace_me')).toMatchObject({
        interactionRefs: ['show'],
      });
      expect(findNodeInBundle(authored, '/detail/details')).toMatchObject({
        interactionRefs: ['clickable'],
      });
      const tile = findNodeInBundle(authored, '/home/tile')!;
      expect(tile.overrides).toMatchObject({
        '.': { interactionRefs: ['show'] },
        select: { interactionRefs: ['navigate'] },
      });
      expect(tile.overrides?.select).not.toHaveProperty('interaction_refs');
      expect(authored.files['templates/card.json']).toMatchObject({
        node: { interactionRefs: ['show'] },
      });
      expect(JSON.stringify(authored.files['templates/card.json'])).not.toContain(
        'unsafe_master_action',
      );

      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/tile/select');
      await waitForLiveScreen('detail');
    },
  );

  browserTest(
    'uses the active constant-backed flex axis for inserted nodes in WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'container',
              id: 'panel',
              placement: { mode: 'absolute', x: 20, y: 24, width: 320, height: 110 },
            },
          ],
        },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      root.assets.unshift({
        type: 'constant',
        data: { panelLayout: { type: 'flex', flexFlow: 'column' } },
      });
      root.variants = [
        {
          when: '${expr(${env.widthPx} >= 600)}',
          assets: [{ type: 'constant', data: { panelLayout: { flex_flow: 'row' } } }],
        },
      ];
      Object.assign(findNodeInBundle(bundle, '/home/panel')!, {
        layout: '${constant.panelLayout}',
      });
      await importFixture(page, bundle, meta);
      const newTile = (id: string) => ({
        type: 'container',
        id,
        children: [{ type: 'label', id: 'text', text: id }],
      });
      expect(
        await apply([
          { op: 'set_canvas_spec', width: 640 },
          {
            op: 'insert_nodes',
            parentPath: '/home/panel',
            nodes: [newTile('first'), newTile('second')],
          },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      const inspect = async (name: string) =>
        (await rpc('inspect_screen', { targetPath: `/home/panel/${name}` })).tree;
      const first = await inspect('first');
      const second = await inspect('second');
      const expected = { mode: 'flow', width: '120dp', height: 'wrap', flexGrow: 1 };
      expect(first.placement).toEqual(expected);
      expect(second.placement).toEqual(expected);
      expect(first.lvglBox.y).toBe(second.lvglBox.y);
      expect(second.lvglBox.x).toBeGreaterThanOrEqual(first.lvglBox.x + first.lvglBox.width);
    },
  );

  browserTest(
    'copies hosted MCP JSON with header auth and an explicit URL-only fallback',
    async (ctx) => {
      const studio = await openStudio({ mountPath: '/studio/', requirePairingCode: true });
      if (!studio) return ctx.skip();
      const { page, url } = studio;
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByTestId('btn-agent-popover').click();
      const code = page.getByTestId('agent-pairing-code-value');
      await code.waitFor();
      const pairingCode = await code.innerText();
      const copy = async (button: string) => {
        await page.getByTestId(button).click();
        await page.getByTestId(button).filter({ hasText: '已复制' }).waitFor();
        return page.evaluate(() => navigator.clipboard.readText());
      };
      const config = JSON.parse(await copy('btn-copy-mcp-config')).mcpServers[
        'brookesia-ui-studio'
      ];
      expect(config).toEqual({
        url: new URL('mcp', url).href,
        headers: { 'X-Studio-Pairing-Code': pairingCode },
      });
      const mcpPost = (body: object, extraHeaders: object = {}) =>
        fetch(config.url, {
          method: 'POST',
          headers: { ...config.headers, ...extraHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', ...body }),
        });
      const initialized = await mcpPost({
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      });
      expect(initialized.status).toBe(200);
      const sessionId = initialized.headers.get('mcp-session-id');
      expect(sessionId).toBeTruthy();
      const result = await mcpPost(
        { id: 2, method: 'tools/call', params: { name: 'studio_get_context', arguments: {} } },
        { 'Mcp-Session-Id': sessionId },
      );
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ result: { content: [{ type: 'text' }] } });

      expect(await page.getByText('链接查询串含配对码', { exact: false }).isVisible()).toBe(true);
      const compatibilityUrl = new URL(await copy('btn-copy-mcp-url'));
      expect(compatibilityUrl.searchParams.get('code')).toBe(pairingCode);
      compatibilityUrl.search = '';
      expect(compatibilityUrl.href).toBe(config.url);
    },
  );

  browserTest(
    'fails export preflight for unsupported document assets in reachable inactive variants',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const nestedWidth = `${'('.repeat(140)}\${env.widthPx}${')'.repeat(140)}`;
      root.variants = [
        {
          when: '${expr(${env.widthPx} >= 800)}',
          assets: ['./fonts/wide.json', { type: 'fontSet', fonts: [] }],
        },
        { when: '${expr(${env.widthPx} >= 1024)}', assets: [{ type: 'font', id: 'unsupported' }] },
        {
          when: '${expr(${env.widthPx} >= 800 && ${env.widthPx} < 700)}',
          assets: [{ type: 'fontSet', fonts: [] }],
        },
        {
          when: `\${expr(${nestedWidth} >= 1200)}`,
          assets: [{ type: 'image', id: 'legacy_image' }],
        },
      ];
      bundle.files['fonts/wide.json'] = { type: 'fontSet', fonts: [] };
      bundle.files['fontSet.json'] = { type: 'fontSet', fonts: [] };
      await importFixture(page, bundle, meta);

      const result = await rpc('export_project', {
        includeZipBase64: false,
        includeScreenshots: false,
      });
      expect(result).toMatchObject({
        ok: true,
        resolution: { width: 480 },
        geometryCheckCompleted: true,
        structuralChecksPassed: false,
        readyForDelivery: false,
        deliveryCheck: { checkedScreenIds: ['home'], styleResolutionVerified: true },
      });
      expect(
        result.deliveryCheck.diagnostics.filter(
          ({ severity }: { severity: string }) => severity === 'error',
        ),
      ).toMatchObject([
        {
          file: 'root.json',
          path: 'variants[0].assets[0]',
          message: expect.stringMatching(/fontSet.*fonts\/wide\.json/),
        },
        {
          file: 'root.json',
          path: 'variants[0].assets[1]',
          message: expect.stringContaining('fontSet'),
        },
        {
          file: 'root.json',
          path: 'variants[1].assets[0]',
          message: expect.stringContaining('"font"'),
        },
        {
          file: 'root.json',
          path: 'variants[3].assets[0]',
          message: expect.stringContaining('"image"'),
        },
      ]);
    },
  );

  for (const resolutionMethod of [
    'resolved expression',
    'runtime constant',
    'WASM reload',
  ] as const) {
    browserTest(
      `restores an expression-backed slider default using ${resolutionMethod}`,
      async (ctx) => {
        const studio = await openStudio({
          beforeOpen: (page) =>
            decorateWasmModule(
              page,
              `
          const ccall = module.ccall;
          module.ccall = (name, returnType, argTypes, args, options) => {
            const reset = globalThis.expressionResetCalls;
            if (reset && name === 'studio_wasm_load_package_file') reset.loads++;
            if (reset && name === 'studio_wasm_set_binding' && args[1] === 'level') {
              reset.levelWrites.push(args[2]);
            }
            return ccall(name, returnType, argTypes, args, options);
          };
        `,
            ),
        });
        if (!studio) return ctx.skip();
        const { page, rpc, waitForLiveScreen } = studio;
        const { bundle, meta } = createFixture([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'slider',
                id: 'level',
                placement: { mode: 'absolute', x: 40, y: 70, width: 210, height: 24 },
                rangeProps: { min: 0, max: 100, value: 0 },
                bindings: { 'rangeProps.value': 'level' },
              },
            ],
          },
        ]);
        const shouldReload = resolutionMethod === 'WASM reload';
        const arithmetic = shouldReload ? `${'('.repeat(140)}10 + 15${')'.repeat(140)}` : '10 + 15';
        let value = `\${expr(${arithmetic})}`;
        if (resolutionMethod === 'runtime constant') {
          (bundle.files['root.json'] as TestManifest).assets.unshift({
            type: 'constant',
            data: { initialLevel: value },
          });
          value = '${constant.initialLevel}';
        }
        Object.assign(findNodeInBundle(bundle, '/home/level')!.rangeProps!, { value });
        await importFixture(page, bundle, meta);
        await page.getByTestId('btn-mode-interactive').click();
        await waitForLiveScreen('home');
        const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
        const authored = await capture();
        const panel = page.getByTestId('live-console-sim-push-panel');
        await panel.getByPlaceholder('输入模拟值...').fill('73');
        await panel.getByRole('button', { name: '推送', exact: true }).click();
        await panel.getByText('当前: 73').waitFor();
        expect(await capture()).not.toBe(authored);

        await page.evaluate(() =>
          Reflect.set(globalThis, 'expressionResetCalls', { loads: 0, levelWrites: [] }),
        );
        const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
        await reset.click();
        await expect
          .poll(async () => {
            const error = page.getByTestId('sim-push-error');
            return (await error.isVisible()) ? await error.innerText() : await reset.isVisible();
          })
          .toBe(false);
        await waitForLiveScreen('home');
        expect(await capture()).toBe(authored);
        expect(await page.evaluate(() => Reflect.get(globalThis, 'expressionResetCalls'))).toEqual({
          loads: shouldReload ? 1 : 0,
          levelWrites: shouldReload ? [] : ['25'],
        });
      },
    );
  }

  for (const registration of ['file', 'inline'] as const) {
    browserTest(
      `preserves firmware-triggered navigation when a widget event is deleted from a ${registration} flow`,
      async (ctx) => {
        const studio = await openStudio();
        if (!studio) return ctx.skip();
        const { page, rpc } = studio;
        const { bundle, meta } = createFixture([
          blankHome,
          { op: 'upsert_screen', screenId: 'detail', activate: false },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'button',
                id: 'open',
                text: 'Open',
                events: [
                  { type: 'pressed', action: 'log_only' },
                  { type: 'clicked', action: 'open_detail' },
                ],
              },
            ],
          },
        ]);
        const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
        const widgetRoute = { from: ['home'], action: 'open_detail', to: 'detail' };
        const firmwareRoute = { from: ['home'], action: 'firmware_open', to: 'detail' };
        Object.assign(flow, {
          screens: ['home', 'detail'],
          initial: 'home',
          transitions: [widgetRoute, firmwareRoute],
        });
        if (registration === 'inline') {
          const root = bundle.files['root.json'] as TestManifest;
          root.assets = root.assets.map((entry) => (entry === 'flows/main.json' ? flow : entry));
          delete bundle.files['flows/main.json'];
        }
        await importFixture(page, bundle, meta);
        await page.getByTestId('left-tab-layers').click();
        await page.getByTestId('layer-row-/home/open').click();
        await page.getByTestId('right-tab-interaction').click();
        const events = async () =>
          (await rpc('inspect_screen', { targetPath: '/home/open' })).tree.events;
        const routes = async () => (await rpc('get_context')).flows[0].transitions;
        expect(await routes()).toEqual([widgetRoute, firmwareRoute]);

        await page.getByTitle('删除事件', { exact: true }).click();
        await expect.poll(events).toMatchObject([{ type: 'clicked', action: 'open_detail' }]);
        expect(await routes()).toEqual([widgetRoute, firmwareRoute]);

        await page.getByTitle('删除事件（将同步清理关联的页面流转规则）', { exact: true }).click();
        await expect.poll(routes).toEqual([firmwareRoute]);
        expect(await events()).toEqual([]);
      },
    );
  }

  browserTest(
    'returns bounded overlap details over RPC and fails export for a dense screen',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const count = 480;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          children: Array.from({ length: count }, (_, index) => ({
            type: 'container',
            id: `overlapping_fixture_${index}`,
            placement: { mode: 'absolute', x: 90, y: 90, width: 40, height: 40 },
          })),
        },
      ]);
      await importFixture(page, bundle, meta);
      const health = {
        siblingOverlapTotalCount: (count * (count - 1)) / 2,
        siblingOverlapsTruncated: true,
        canvasOutOfBoundsTotalCount: 0,
        parentClippedTotalCount: 0,
      };
      const screenshot = await rpc('get_screenshot');
      expect(screenshot.geometryHealth).toMatchObject(health);
      expect(screenshot.geometryHealth.siblingOverlaps).toHaveLength(50);

      const result = await rpc('export_project', {
        includeZipBase64: false,
        includeScreenshots: false,
      });
      expect(result).toMatchObject({
        ok: true,
        geometryCheckCompleted: true,
        structuralChecksPassed: false,
        readyForDelivery: false,
        deliveryCheck: { errorCount: 0, screenGeometryByScreen: { home: health } },
      });
      expect(result.deliveryCheck.screenGeometryByScreen.home.siblingOverlaps).toHaveLength(50);
      expect((await rpc('get_context')).activeScreenId).toBe('home');
    },
  );

  browserTest(
    'captures the first fresh LVGL frame after update, same-screen import and mount with timers stopped',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const color = (screenId: string, bgColor: string, activate: boolean): StudioAgentOp => ({
        op: 'upsert_screen',
        screenId,
        activate,
        style: { bgColor },
      });
      expect(
        await apply([{ ...blankHome, screenShape: 'rect' }, color('home', '#FF0000', true)]),
      ).toMatchObject({ ok: true });
      const assertFirstPixel = async (screenId: string, expected: number[]) => {
        const screenshot = await rpc('get_screenshot', { screenId });
        expect(screenshot).toMatchObject({
          ok: true,
          screenId,
          screenshotPngBase64: expect.any(String),
        });
        const pixel = await page.evaluate(async (base64) => {
          const bitmap = await createImageBitmap(
            await (await fetch(`data:image/png;base64,${base64}`)).blob(),
          );
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d')!;
          context.drawImage(bitmap, bitmap.width / 2, bitmap.height / 2, 1, 1, 0, 0, 1, 1);
          bitmap.close();
          return Array.from(context.getImageData(0, 0, 1, 1).data);
        }, screenshot.screenshotPngBase64);
        // HAL brightness can modulate channel intensity while preserving the primary color.
        expect(pixel.slice(0, 3).map((channel) => (channel > 200 ? 255 : channel))).toEqual(
          expected,
        );
        expect(pixel[3]).toBe(255);
      };
      await assertFirstPixel('home', [255, 0, 0]);
      const imported = createFixture([
        { ...blankHome, screenShape: 'rect' },
        color('home', '#0000FF', true),
        color('detail', '#000000', false),
      ]);

      await page.evaluate(() => {
        const now = performance.now();
        Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
      });
      try {
        expect(
          await apply([
            {
              op: 'upsert_screen',
              screenId: 'home',
              replaceExisting: false,
              style: { bgColor: '#00FF00' },
            },
          ]),
        ).toMatchObject({ ok: true });
        await assertFirstPixel('home', [0, 255, 0]);
        await importFixture(page, imported.bundle, imported.meta);
        await assertFirstPixel('home', [0, 0, 255]);
        await assertFirstPixel('detail', [0, 0, 0]);
        await assertFirstPixel('home', [0, 0, 255]);
      } finally {
        await page.evaluate(() => Reflect.deleteProperty(performance, 'now'));
      }
    },
  );

  browserTest(
    'uses the runtime scroll flag to clip the visible viewport on a circle',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;
      const panel = '/home/panel';
      const child = `${panel}/child`;
      expect(
        await apply([
          { ...blankHome, screenShape: 'circle' },
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: false,
            layout: 'none',
            style: { padding: 0 },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'container',
                id: 'panel',
                layout: 'none',
                style: { padding: 0 },
                commonProps: { scrollable: false },
                bindings: { 'commonProps.scrollable': 'scroll' },
                placement: { mode: 'absolute', x: 130, y: 130, width: 220, height: 200 },
                children: [
                  {
                    type: 'container',
                    id: 'child',
                    placement: { mode: 'absolute', x: 0, y: 300, width: 80, height: 80 },
                  },
                ],
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const clipped = {
        canvasOutOfBounds: [expect.objectContaining({ path: child })],
        parentClipped: [expect.objectContaining({ path: child })],
        circleBezelClipped: [expect.objectContaining({ path: child })],
      };
      expect(await rpc('get_screenshot')).toMatchObject({ geometryHealth: clipped });
      expect(
        await rpc('simulate_bindings', { values: { scroll: true }, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        geometryHealth: { canvasOutOfBounds: [], parentClipped: [], circleBezelClipped: [] },
      });
      expect(
        await rpc('simulate_bindings', { values: { scroll: false }, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        geometryHealth: clipped,
      });
    },
  );

  browserTest(
    'updates the actual LVGL state after patching imported snake_case widget props',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([
        { ...blankHome, screenShape: 'rect' },
        {
          op: 'upsert_screen',
          screenId: 'home',
          replaceExisting: false,
          layout: 'none',
          style: { padding: 0 },
        },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'container',
              id: 'panel',
              placement: { mode: 'absolute', x: 410, y: 20, width: 120, height: 60 },
            },
          ],
        },
      ]);
      const path = '/home/panel';
      Object.assign(findNodeInBundle(bundle, path)!, {
        common_props: { hidden: false, clickable: false, scrollable: false },
        commonProps: { hidden: true, disabled: true },
      });
      await importFixture(page, bundle, meta);
      expect(await rpc('get_screenshot')).toMatchObject({
        geometryHealth: {
          canvasOutOfBounds: [expect.objectContaining({ path })],
        },
      });
      expect(
        await apply([{ op: 'patch_nodes', targets: [path], commonProps: { hidden: true } }]),
      ).toMatchObject({ ok: true });
      expect(await rpc('get_screenshot')).toMatchObject({
        geometryHealth: { canvasOutOfBounds: [] },
      });
      const inspected = await rpc('inspect_screen', { targetPath: path });
      expect(inspected.tree.commonProps).toEqual({
        hidden: true,
        clickable: false,
        scrollable: false,
      });
      expect(inspected.tree).not.toHaveProperty('common_props');
    },
  );

  browserTest(
    'keeps an inline constant-backed child rendered through theme preview and apply',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const screenPath = 'screens/home.json';
      const child = '${constant.heading}';
      const inline = {
        ...(bundle.files[screenPath] as JsonUiScreenAsset),
        node: undefined,
        style: { bgColor: '#090E17' },
        children: [child],
      };
      root.assets = root.assets.map((asset) => (asset === screenPath ? inline : asset));
      root.assets.unshift({
        type: 'constant',
        data: {
          heading: {
            type: 'label',
            id: 'heading',
            labelProps: { text: 'Heading from token' },
            placement: { mode: 'absolute', x: 24, y: 36, width: 160, height: 32 },
          },
        },
      });
      delete bundle.files[screenPath];
      await importFixture(page, bundle, meta);
      const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const before = await capture();
      await page.getByTestId('btn-toggle-theme-bar').click();
      await page.getByTestId('theme-preset-light_clean').click();
      await page.getByTestId('theme-diff-preview').waitFor();
      await page.getByTestId('btn-apply-theme-confirm').click();
      await expect.poll(capture).not.toBe(before);
      expect(await rpc('inspect_screen', { targetPath: '/home/heading' })).toMatchObject({
        ok: true,
        tree: { labelProps: { text: 'Heading from token' }, lvglBox: { width: 160, height: 32 } },
      });
      const { archive } = await rpc('export_project', { includeScreenshots: false });
      const exported = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')),
      ).bundle;
      const exportedRoot = exported.files['root.json'] as TestManifest;
      expect(exportedRoot.assets).toContainEqual(
        expect.objectContaining({ type: 'viewScreen', id: 'home', children: [child] }),
      );
    },
  );

  browserTest(
    'export blocks variant-dependent template and flow references even on a working wide canvas',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const detail = 'screens/detail.json';
      const badge = {
        type: 'viewTemplate',
        id: 'badge',
        node: { type: 'label', labelProps: { text: 'Wide badge' } },
      };
      (bundle.files['screens/home.json'] as JsonUiScreenAsset).children = [
        {
          type: 'templateRef',
          id: 'badge',
          templateId: 'badge',
          overrides: {
            '.': { placement: { mode: 'absolute', x: 20, y: 30, width: 120, height: 24 } },
          },
        },
      ];
      const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
      flow.screens = ['home', 'detail'];
      flow.transitions = [{ action: 'open_detail', from: ['home'], to: 'detail' }];
      root.assets = root.assets.filter((asset) => asset !== detail);
      root.variants = [
        { id: 'wide', when: '${expr(${env.widthPx} >= 400)}', assets: [badge, detail] },
      ];
      await importFixture(page, bundle, meta);
      const exportReport = () =>
        rpc('export_project', { includeZipBase64: false, includeScreenshots: false });
      expect(await exportReport()).toMatchObject({
        ok: true,
        geometryCheckCompleted: true,
        structuralChecksPassed: false,
        readyForDelivery: false,
        deliveryCheck: {
          diagnostics: expect.arrayContaining([
            expect.objectContaining({
              severity: 'error',
              path: '/home/badge',
              message: expect.stringContaining('base assets'),
            }),
            expect.objectContaining({
              severity: 'error',
              path: 'screenFlow.main.screens',
              message: expect.stringContaining('"detail"'),
            }),
            expect.objectContaining({
              severity: 'error',
              path: 'screenFlow.main.transitions[0].to',
              message: expect.stringContaining('"detail"'),
            }),
          ]),
        },
      });
      root.assets.push(badge, detail);
      root.variants = [];
      await importFixture(page, bundle, meta);
      expect(await exportReport()).toMatchObject({ ok: true, readyForDelivery: true });
    },
  );

  browserTest(
    'rejects a partial edit to an imported style constant and keeps its fill and padding',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_tokens',
          constants: {
            cardStyle: { bgColor: '#164078', borderWidth: 2, borderColor: '#CCDDEF', padding: 8 },
          },
        },
        {
          op: 'insert_nodes',
          nodes: [
            {
              id: 'panel',
              type: 'container',
              placement: { mode: 'absolute', x: 20, y: 30, width: 160, height: 75 },
            },
          ],
        },
      ]);
      const path = '/home/panel';
      Object.assign(findNodeInBundle(bundle, path)!, { style: '${constant.cardStyle}' });
      await importFixture(page, bundle, meta);
      const capture = () => rpc('get_screenshot');
      const before = await capture();
      const { history } = await rpc('get_context');
      expect(
        await apply([{ op: 'patch_nodes', targets: [path], style: { radius: 22 } }]),
      ).toMatchObject({
        ok: false,
        rolledBack: true,
        stage: 'transform',
        error: expect.stringMatching(/cardStyle.*upsert_tokens/),
      });
      expect((await rpc('get_context')).history).toEqual(history);
      expect((await capture()).screenshotPngBase64).toBe(before.screenshotPngBase64);
      expect(
        await apply([{ op: 'upsert_tokens', constants: { 'cardStyle.radius': 22 } }]),
      ).toMatchObject({ ok: true });
      const { archive } = await rpc('export_project', { includeScreenshots: false });
      const exported = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')),
      ).bundle;
      expect(findNodeInBundle(exported, path)?.style).toBe('${constant.cardStyle}');
      expect(getStudioConstants(exported, meta.canvasResolution).cardStyle).toEqual({
        bgColor: '#164078',
        borderWidth: 2,
        borderColor: '#CCDDEF',
        padding: 8,
        radius: 22,
      });
    },
  );

  browserTest(
    'inspects a nested template instance and its resolved descendant on an inactive screen',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        { op: 'upsert_tokens', constants: { innerTemplate: 'footer' } },
        {
          op: 'upsert_template',
          templateId: 'footer',
          node: {
            type: 'container',
            layout: 'none',
            children: [
              {
                type: 'label',
                id: 'title',
                text: '18',
                bindings: { 'labelProps.text': 'volume' },
                placement: { mode: 'absolute', x: 4, y: 6, width: 110, height: 26 },
              },
            ],
          },
        },
        {
          op: 'upsert_template',
          templateId: 'card',
          node: {
            type: 'container',
            layout: 'none',
            children: [
              {
                type: 'templateRef',
                id: 'nested',
                templateId: '${constant.innerTemplate}',
                overrides: {
                  title: { labelProps: { text: '36' }, style: { textColor: '#FAD12B' } },
                },
              },
            ],
          },
        },
        {
          op: 'instantiate_template',
          parentPath: '/detail',
          templateId: 'card',
          id: 'example',
          x: 20,
          y: 30,
        },
      ]);
      const target = '/detail/example/nested';
      const title = `${target}/title`;
      const format = { suffix: ' ml' };
      meta.bindingFormats = { [title]: format };
      await importFixture(page, bundle, meta);
      await rpc('inspect_screen', { screenId: 'home', switchScreen: true });
      const titleTree = {
        path: title,
        id: 'title',
        type: 'label',
        labelProps: { text: '36' },
        style: { textColor: '#FAD12B' },
        bindingFormat: format,
      };
      const inspected = await rpc('inspect_screen', { targetPath: target });
      expect(inspected).toMatchObject({
        lvglFramesAvailable: false,
        tree: {
          path: target,
          type: 'container',
          subBindingFormats: { title: format },
          children: [titleTree],
        },
        bindings: [
          { nodePath: title, storeKey: 'volume', defaultValue: '36', bindingFormat: format },
        ],
        bindingFormats: { [title]: format },
      });
      expect(inspected.tree.children[0].lvglBox).toBeUndefined();
      expect((await rpc('inspect_screen', { targetPath: target, maxDepth: 0 })).tree).toMatchObject(
        { truncatedChildCount: 1 },
      );
      const mounted = await rpc('inspect_screen', { targetPath: title, switchScreen: true });
      expect(mounted).toMatchObject({
        screenId: 'detail',
        lvglFramesAvailable: true,
        tree: {
          ...titleTree,
          lvglBox: { x: expect.any(Number), y: expect.any(Number), width: 110, height: 26 },
        },
      });
    },
  );

  browserTest(
    'keeps the non-initial canvas and its simulated values when a reset is cancelled during load',
    async (ctx) => {
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const studio = await openStudio({
        beforeOpen: async (page) => {
          await page.exposeFunction('pauseSimResetAfterLoad', () => {
            paused.resolve();
            return resume.promise;
          });
          await decorateWasmModule(
            page,
            `
          const ccall = module.ccall;
          module.ccall = async (name, ...args) => {
            const result = await ccall(name, ...args);
            if (name === 'studio_wasm_load_package_file' && globalThis.holdSimResetLoad) {
              globalThis.holdSimResetLoad = false;
              await globalThis.pauseSimResetAfterLoad();
            }
            return result;
          };
        `,
          );
        },
      });
      if (!studio) return ctx.skip();
      const { page, apply, rpc, post } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'detail',
            activate: false,
            style: { bgColor: '#142643' },
            children: [
              {
                id: 'reading',
                type: 'label',
                text: '21',
                bindingFormat: '{value}°C',
                bindings: { 'labelProps.text': 'reading' },
              },
            ],
          },
          { op: 'upsert_screen', screenId: 'home', style: { bgColor: '#4E2135' } },
        ]),
      ).toMatchObject({ ok: true });
      const defaults = await rpc('get_screenshot', { screenId: 'detail' });
      expect(
        await rpc('simulate_bindings', { values: { reading: '48' }, includeScreenshot: false }),
      ).toMatchObject({
        screenId: 'detail',
        appliedSimVariables: { reading: '48' },
      });
      const simulated = await rpc('get_screenshot');
      expect(simulated.screenshotPngBase64).not.toBe(defaults.screenshotPngBase64);
      const ownedCanvas = (await page.locator('#canvas').elementHandle())!;
      await page.evaluate(() => Reflect.set(globalThis, 'holdSimResetLoad', true));
      const cancelKey = 'cancel-simulation-reset-during-load';
      const pending = post('/__studio_agent/rpc', {
        method: 'simulate_bindings',
        params: { reset: true, includeScreenshot: false },
        cancelKey,
      });
      try {
        await Promise.race([
          paused.promise,
          pending.then((response) => {
            throw new Error(JSON.stringify(response));
          }),
        ]);
        expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
          ok: true,
          cancelled: 1,
        });
        expect(await pending).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
        await page
          .locator('div[style*="-10000px"] > canvas')
          .waitFor({ state: 'detached', timeout: 5000 });
        expect(
          await ownedCanvas.evaluate((canvas) => canvas === document.getElementById('canvas')),
        ).toBe(true);
        expect(await rpc('get_context')).toMatchObject({ activeScreenId: 'detail' });
        expect(await rpc('get_screenshot')).toMatchObject({
          ok: true,
          screenId: 'detail',
          screenshotPngBase64: simulated.screenshotPngBase64,
        });
        expect(await rpc('simulate_bindings', { includeScreenshot: false })).toMatchObject({
          ok: true,
          appliedSimVariables: { reading: '48' },
        });
      } finally {
        resume.resolve();
      }
      expect(await rpc('simulate_bindings', { reset: true })).toMatchObject({
        ok: true,
        screenId: 'detail',
        appliedSimVariables: {},
        screenshotPngBase64: defaults.screenshotPngBase64,
      });
    },
  );

  browserTest(
    'export preflight rejects fills that the LVGL color parser cannot render',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const missingColor = '${color.not_in_this_theme}';
      const invalidColor = '${color.missing_named_fill}';
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'styleSet',
        styles: { 'test.invalid': { bgColor: invalidColor, borderWidth: 0 } },
      });
      const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      home.children = [
        { type: 'button', id: 'missing_theme', style: { bgColor: missingColor, borderWidth: 0 } },
        { type: 'button', id: 'invalid_style_ref', styleRefs: ['test.invalid'] },
        {
          type: 'button',
          id: 'valid_override',
          styleRefs: ['test.invalid'],
          style: { bgColor: '#053BA7' },
        },
      ].map((node, index) => ({
        ...node,
        type: 'button',
        placement: { mode: 'absolute', width: 80, height: 42, x: 16 + 100 * index, y: 20 },
      }));
      await importFixture(page, bundle, meta);
      const exported = await rpc('export_project', { includeZipBase64: false });
      expect(exported).toMatchObject({
        ok: true,
        geometryCheckCompleted: true,
        structuralChecksPassed: true,
        readyForDelivery: false,
        deliveryCheck: { styleResolutionVerified: false, errorCount: 0 },
      });
      expect(exported.deliveryCheck.visualWarnings).toEqual([
        expect.objectContaining({
          nodePath: '/home/missing_theme',
          code: 'button_no_visible_chrome',
          message: expect.stringContaining(missingColor),
        }),
        expect.objectContaining({
          nodePath: '/home/invalid_style_ref',
          code: 'button_no_visible_chrome',
          message: expect.stringContaining(invalidColor),
        }),
      ]);
    },
  );

  browserTest.for([true, false])(
    'restores the canvas and its binding cache after a real partial WASM write (authored color: %s)',
    async (authoredColor, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const shared = 'shared';
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          children: [
            {
              type: 'label',
              id: 'text',
              text: 'Authored text',
              bindings: { 'labelProps.text': shared },
              placement: { mode: 'absolute', x: 20, y: 20, width: 160, height: 24 },
            },
            {
              type: 'container',
              id: 'color',
              style: { bgColor: '#B25037' },
              bindings: { 'style.bgColor': shared },
              placement: { mode: 'absolute', x: 20, y: 60, width: 90, height: 35 },
            },
          ],
        },
        {
          op: 'upsert_screen',
          screenId: 'detail',
          activate: false,
          layout: 'none',
          children: [
            {
              type: 'label',
              id: 'other',
              text: 'Other screen',
              bindings: { 'labelProps.text': shared },
            },
          ],
        },
      ]);
      if (!authoredColor) delete findNodeInBundle(bundle, '/home/color')!.style!.bgColor;
      await importFixture(page, bundle, meta);
      const capture = async (screenId: string) =>
        (await rpc('get_screenshot', { screenId })).screenshotPngBase64;
      const push = (value: string) =>
        rpc('simulate_bindings', { values: { [shared]: value }, includeScreenshot: false });
      const detailDefault = await capture('detail');
      const homeDefault = await capture('home');
      const badWrite = {
        ok: false,
        pushedKeys: [],
        failedBindings: [
          expect.objectContaining({
            storeKey: shared,
            nodePath: '/home/color',
            fieldPath: 'style.bgColor',
          }),
        ],
      };
      expect(await push('${color.missing_for_first_write}')).toMatchObject({
        ...badWrite,
        appliedSimVariables: {},
      });
      expect(await capture('home')).toBe(homeDefault);
      expect(await capture('detail')).toBe(detailDefault);

      await capture('home');
      expect(await push('#004ACA')).toMatchObject({
        ok: true,
        pushedKeys: [shared],
        appliedSimVariables: { [shared]: '#004ACA' },
      });
      const homeSim = await capture('home');
      expect(homeSim).not.toBe(homeDefault);
      const detailSim = await capture('detail');
      expect(detailSim).not.toBe(detailDefault);
      await capture('home');
      expect(await push('${color.missing_for_retry}')).toMatchObject({
        ...badWrite,
        appliedSimVariables: { [shared]: '#004ACA' },
      });
      expect(await capture('home')).toBe(homeSim);
      expect(await capture('detail')).toBe(detailSim);
      expect(await rpc('simulate_bindings', { reset: true })).toMatchObject({
        ok: true,
        appliedSimVariables: {},
        screenshotPngBase64: detailDefault,
      });
      expect(await capture('home')).toBe(homeDefault);
    },
  );

  browserTest(
    'normalizes template slot replacements and strips static actions before two instances mount',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      const effects = [
        {
          type: 'setProperty',
          target: '/home/status',
          field: 'labelProps.text',
          value: 'Selected',
        },
      ] as const;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_template',
            templateId: 'shell',
            node: { type: 'container', layout: 'none', children: [{ type: 'slot', id: 'footer' }] },
          },
          { op: 'upsert_template', templateId: 'badge', node: { type: 'button' } },
          {
            op: 'upsert_template',
            templateId: 'outer',
            node: {
              type: 'container',
              layout: 'none',
              children: [
                {
                  type: 'templateRef',
                  id: 'shell',
                  templateId: 'shell',
                  slots: {
                    footer: [
                      {
                        type: 'container',
                        id: 'actions',
                        children: [
                          {
                            type: 'button',
                            id: 'pick',
                            events: [
                              { type: 'clicked', action: 'static_pick', effects: [...effects] },
                            ],
                          },
                          {
                            type: 'button',
                            id: 'info',
                            events: [{ type: 'clicked', action: 'static_info' }],
                          },
                          {
                            type: 'templateRef',
                            id: 'badge',
                            templateId: 'badge',
                            overrides: {
                              '.': {
                                events: [
                                  {
                                    type: 'Clicked',
                                    action: 'static_badge',
                                    effects: [...effects],
                                  },
                                ],
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [{ type: 'label', id: 'status', text: 'Ready' }],
          },
          {
            op: 'instantiate_template',
            parentPath: '/home',
            id: 'one',
            templateId: 'outer',
            x: 20,
            y: 65,
          },
          {
            op: 'instantiate_template',
            parentPath: '/home',
            id: 'two',
            templateId: 'outer',
            x: 260,
            y: 65,
          },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      const { archive } = await rpc('export_project', { includeScreenshots: false });
      const { bundle } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')),
      );
      const outer = bundle.files['templates/outer.json'] as { node: JsonUiNode };
      const actions = outer.node.children?.[0].slots?.footer[0].children;
      expect(actions?.[0].events).toEqual([{ type: 'clicked', effects }]);
      expect(actions?.[1].events).toBeUndefined();
      expect(actions?.[2].overrides?.['.'].events).toEqual([{ type: 'clicked', effects }]);
      expect(await rpc('get_context')).toMatchObject({ project: { kernelStatus: 'ready' } });
    },
  );

  browserTest(
    'manual simulation reset restores formatted standalone and peer-backed labels',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: 'none',
            children: [
              {
                type: 'label',
                id: 'standalone',
                text: '93',
                bindingFormat: '{value}°C',
                bindings: { 'labelProps.text': 'temp' },
                placement: { mode: 'absolute', x: 20, y: 20, width: 160, height: 28 },
              },
              {
                type: 'slider',
                id: 'range',
                rangeProps: { min: 0, max: 100, value: 65 },
                bindings: { 'rangeProps.value': 'level' },
                placement: { mode: 'absolute', x: 20, y: 70, width: 160, height: 30 },
              },
              {
                type: 'label',
                id: 'peer',
                text: '0',
                bindingFormat: '{value}%',
                bindings: { 'labelProps.text': 'level_text' },
                placement: { mode: 'absolute', x: 210, y: 70, width: 120, height: 26 },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const initial = await capture();
      const panel = page.getByTestId('live-console-sim-push-panel');
      for (const [key, value] of [
        ['temp', '12'],
        ['level', '20'],
      ]) {
        const row = panel
          .locator('.sim-var-row')
          .filter({ has: page.getByText(key, { exact: true }) });
        await row.getByPlaceholder('输入模拟值...').fill(value);
        await row.getByRole('button', { name: '推送', exact: true }).click();
        await row.getByText(`当前: ${value}`).waitFor();
      }
      expect(await capture()).not.toBe(initial);
      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      expect(await capture()).toBe(initial);
      expect(await rpc('simulate_bindings', { reset: true })).toMatchObject({
        ok: true,
        appliedSimVariables: {},
        screenshotPngBase64: initial,
      });
    },
  );

  browserTest(
    'commits a template-child wire_flow and navigates on its LVGL click in Live Play',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen } = studio;
      const instancePath = '/home/drink_card_1';
      const button = { mode: 'absolute' as const, x: 20, y: 30, width: 120, height: 48 };
      const wireSelection = {
        op: 'wire_flow',
        sourcePath: `${instancePath}/select_btn`,
        targetScreenId: 'params',
        action: 'select_drink',
      } as const;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_template',
            templateId: 'drink_card',
            node: {
              type: 'container',
              layout: 'none',
              style: { padding: 0 },
              placement: { mode: 'absolute', width: 200, height: 120 },
              children: [{ type: 'button', id: 'select_btn', text: 'Select', placement: button }],
            },
          },
          { op: 'upsert_screen', screenId: 'params', activate: false },
          {
            op: 'instantiate_template',
            templateId: 'drink_card',
            parentPath: '/home',
            id: 'drink_card_1',
            x: 35,
            y: 60,
          },
          wireSelection,
        ]),
      ).toMatchObject({ ok: true, changed: true });
      expect(await apply([wireSelection])).toMatchObject({ ok: true });
      const { tree } = await rpc('inspect_screen', { targetPath: instancePath });
      expect(tree.overrides.select_btn.events).toEqual([
        { type: 'clicked', action: 'select_drink' },
      ]);
      expect(tree.overrides['.']?.events).toBeUndefined();
      const context = await rpc('get_context');
      expect(context).toMatchObject({
        project: { kernelStatus: 'ready' },
        flows: [{ transitions: [{ action: 'select_drink', from: ['home'], to: 'params' }] }],
      });

      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const canvas = (await page.locator('#canvas').boundingBox())!;
      const { width, height } = context.project.resolution;
      const { lvglBox } = tree;
      await page.mouse.click(
        canvas.x + ((lvglBox.x + button.x + button.width / 2) * canvas.width) / width,
        canvas.y + ((lvglBox.y + button.y + button.height / 2) * canvas.height) / height,
        { delay: 100 },
      );
      await waitForLiveScreen('params');
    },
  );

  browserTest(
    'reports formats and checks every exported screen for overlap, transparent styleRefs, and missing units',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      const tempPath = '/home/temp';
      const cardPath = '/home/drink_card_1';
      const volumePath = `${cardPath}/volume`;
      const tempFormat = { suffix: '°C' };
      const volumeFormat = { suffix: ' ml' };
      expect(
        await apply([
          { ...blankHome, screenShape: 'rect' },
          {
            op: 'upsert_tokens',
            styles: { 'glass.clear': { bgColor: '#345678', opacity: 0, borderWidth: 0 } },
          },
          {
            op: 'upsert_template',
            templateId: 'volume_card',
            node: {
              type: 'container',
              layout: 'none',
              placement: { mode: 'absolute', width: 100, height: 70 },
              children: [
                {
                  type: 'label',
                  id: 'volume',
                  text: '36',
                  bindings: { 'labelProps.text': 'volume' },
                },
              ],
            },
          },
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: 'none',
            style: { bgColor: '#142030', padding: 0 },
            children: [
              {
                type: 'label',
                id: 'temp',
                text: '93',
                bindingFormat: tempFormat,
                bindings: { 'labelProps.text': 'temperature' },
                placement: { mode: 'absolute', x: 16, y: 16, width: 100, height: 26 },
              },
            ],
          },
          {
            op: 'instantiate_template',
            templateId: 'volume_card',
            parentPath: '/home',
            id: 'drink_card_1',
            x: 16,
            y: 72,
            selectInserted: true,
          },
          {
            op: 'patch_nodes',
            targets: [cardPath],
            overrideTarget: 'volume',
            bindingFormat: volumeFormat,
          },
          {
            op: 'upsert_screen',
            screenId: 'params',
            activate: false,
            layout: 'none',
            style: { bgColor: '#522443', padding: 0 },
            children: [
              {
                type: 'container',
                id: 'box_a',
                placement: { mode: 'absolute', x: 20, y: 20, width: 100, height: 55 },
              },
              {
                type: 'container',
                id: 'box_b',
                placement: { mode: 'absolute', x: 60, y: 35, width: 100, height: 55 },
              },
              {
                type: 'button',
                id: 'confirm',
                text: 'Confirm',
                styleRefs: ['glass.clear'],
                placement: { mode: 'absolute', x: 20, y: 120, width: 120, height: 48 },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });

      const bindingFormats = { [tempPath]: tempFormat, [volumePath]: volumeFormat };
      const tempBinding = {
        nodePath: tempPath,
        storeKey: 'temperature',
        defaultValue: '93',
        bindingFormat: tempFormat,
      };
      const volumeBinding = {
        nodePath: volumePath,
        storeKey: 'volume',
        defaultValue: '36',
        bindingFormat: volumeFormat,
      };
      expect(await rpc('get_context', { includeTree: true })).toMatchObject({
        activeScreenId: 'home',
        bindingFormats,
        bindings: expect.arrayContaining([
          expect.objectContaining(tempBinding),
          expect.objectContaining(volumeBinding),
        ]),
        activeScreenTree: {
          children: expect.arrayContaining([
            expect.objectContaining({ path: tempPath, bindingFormat: tempFormat }),
            expect.objectContaining({
              path: cardPath,
              subBindingFormats: { volume: volumeFormat },
            }),
          ]),
        },
      });
      expect(await rpc('inspect_screen', { targetPath: tempPath })).toMatchObject({
        tree: { bindingFormat: tempFormat, lvglBox: expect.anything() },
        bindings: [tempBinding],
        bindingFormats: { [tempPath]: tempFormat },
      });
      const instance = await rpc('inspect_screen', { targetPath: cardPath });
      expect(instance).toMatchObject({
        tree: { subBindingFormats: { volume: volumeFormat } },
        bindings: [volumeBinding],
      });
      expect(instance.bindingFormats).toEqual({ [volumePath]: volumeFormat });

      const liveScreenshot = await rpc('get_screenshot');
      const exported = await rpc('export_project', { includeZipBase64: false });
      const safeGeometry = { canvasOutOfBounds: [], parentClipped: [], siblingOverlaps: [] };
      expect(exported).toMatchObject({
        ok: true,
        activeScreenId: 'home',
        geometryCheckCompleted: true,
        structuralChecksPassed: false,
        readyForDelivery: false,
        visualReviewRequired: true,
        deliveryCheck: {
          errorCount: 0,
          aotBlockerCount: 0,
          styleResolutionVerified: true,
          checkedScreenId: 'home',
          uncheckedScreenIds: [],
          geometryHealth: safeGeometry,
          screenGeometryByScreen: {
            home: safeGeometry,
            params: { siblingOverlaps: [{ pathA: '/params/box_a', pathB: '/params/box_b' }] },
          },
          visualWarnings: [
            expect.objectContaining({
              code: 'button_no_visible_chrome',
              nodePath: '/params/confirm',
            }),
          ],
          bindingFormatNotes: expect.arrayContaining([
            expect.objectContaining({
              nodePath: tempPath,
              staticText: '93',
              formattedPreview: '93°C',
            }),
            expect.objectContaining({
              nodePath: volumePath,
              staticText: '36',
              formattedPreview: '36 ml',
            }),
          ]),
        },
      });
      expect(exported.deliveryCheck.checkedScreenIds.sort()).toEqual(['home', 'params']);
      expect(exported.capturedScreenshotScreenIds.sort()).toEqual(['home', 'params']);
      expect(exported.screenshotsOmittedReason).toBeUndefined();
      expect(exported.screenScreenshots).toHaveLength(2);
      const shots = Object.fromEntries(
        exported.screenScreenshots.map(
          ({ screenId, pngBase64 }: { screenId: string; pngBase64: string }) => [
            screenId,
            pngBase64,
          ],
        ),
      );
      for (const png of Object.values(shots)) {
        expect(inspectPngHeader(Buffer.from(png, 'base64'))).toMatchObject({
          isPng: true,
          width: 480,
          height: 480,
        });
      }
      expect(shots.home).not.toBe(shots.params);
      expect(shots.home).not.toBe(liveScreenshot.screenshotPngBase64);
      expect((await rpc('get_screenshot')).screenshotPngBase64).toBe(
        liveScreenshot.screenshotPngBase64,
      );

      expect(
        await apply([{ op: 'patch_nodes', targets: ['/params/box_b'], placement: { x: 160 } }]),
      ).toMatchObject({ ok: true });
      const report = () =>
        rpc('export_project', { includeZipBase64: false, includeScreenshots: false });
      expect(await report()).toMatchObject({
        structuralChecksPassed: true,
        readyForDelivery: false,
        screenScreenshots: [],
        capturedScreenshotScreenIds: [],
        deliveryCheck: {
          uncheckedScreenIds: [],
          screenGeometryByScreen: { params: safeGeometry },
          visualWarnings: [expect.objectContaining({ nodePath: '/params/confirm' })],
        },
      });
      expect(
        await apply([{ op: 'upsert_tokens', styles: { 'glass.clear': { opacity: 255 } } }]),
      ).toMatchObject({ ok: true });
      expect(await report()).toMatchObject({
        structuralChecksPassed: true,
        readyForDelivery: true,
        visualReviewRequired: true,
        deliveryCheck: {
          visualWarnings: [],
          bindingFormatNotes: expect.arrayContaining([
            expect.objectContaining({ formattedPreview: '93°C' }),
          ]),
        },
      });
    },
  );

  browserTest.for([
    { screenCount: 9, encodedBytesPerShot: 0, capturedCount: 8, limit: /8 screens/ },
    { screenCount: 3, encodedBytesPerShot: 2 * 1024 * 1024, capturedCount: 2, limit: /4 MiB/ },
  ])(
    'caps export screenshots without skipping geometry ($screenCount screens)',
    async ({ screenCount, encodedBytesPerShot, capturedCount, limit }, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          ...Array.from(
            { length: screenCount - 1 },
            (_, i): StudioAgentOp => ({
              op: 'upsert_screen',
              screenId: `page_${i + 1}`,
              activate: false,
            }),
          ),
        ]),
      ).toMatchObject({ ok: true });
      if (encodedBytesPerShot) {
        // Simulate the encoder's size to hit the transport boundary with small LVGL canvases.
        await page.evaluate((bytes) => {
          const largeResult = `data:image/png;base64,${'A'.repeat(bytes)}`;
          HTMLCanvasElement.prototype.toDataURL = () => largeResult;
        }, encodedBytesPerShot);
      }
      const exported = await rpc('export_project', { includeZipBase64: false });
      expect(exported).toMatchObject({
        ok: true,
        structuralChecksPassed: true,
        geometryCheckCompleted: true,
        screenshotsOmittedReason: expect.stringMatching(limit),
        deliveryCheck: { uncheckedScreenIds: [] },
      });
      expect(exported.deliveryCheck.checkedScreenIds).toHaveLength(screenCount);
      expect(Object.keys(exported.deliveryCheck.screenGeometryByScreen)).toHaveLength(screenCount);
      const shots: Array<{ screenId: string; pngBase64: string }> = exported.screenScreenshots;
      expect(shots).toHaveLength(capturedCount);
      expect(exported.capturedScreenshotScreenIds).toEqual(shots.map(({ screenId }) => screenId));
      const size = shots.reduce((total, shot) => total + shot.pngBase64.length, 0);
      expect(size).toBeLessThanOrEqual(4 * 1024 * 1024);
      if (encodedBytesPerShot) expect(size).toBe(4 * 1024 * 1024);
    },
  );

  browserTest(
    'continues after a failed export mount and cancels a stalled mount in isolation',
    async (ctx) => {
      const mounts: string[] = [];
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const stopped = Promise.withResolvers<void>();
      let observe = false;
      let failure: string | undefined = '/home';
      let pauseSecondMount = false;
      let initCount = 0;
      const studio = await openStudio({
        beforeOpen: async (page) => {
          await page.exposeFunction(
            'probeExportWasmCall',
            async (name: string, screenPath: string) => {
              if (!observe) return;
              if (name === 'studio_wasm_init') initCount++;
              if (name === 'studio_wasm_shutdown' && pauseSecondMount) stopped.resolve();
              if (name !== 'studio_wasm_mount_screen') return;
              mounts.push(screenPath);
              if (screenPath === failure) throw new Error('Test mount failure');
              if (pauseSecondMount && mounts.length === 2) {
                paused.resolve();
                await resume.promise;
              }
            },
          );
          await decorateWasmModule(
            page,
            `
          const ccall = module.ccall;
          module.ccall = async (name, returnType, argTypes, args, options) => {
            if (['studio_wasm_init', 'studio_wasm_mount_screen', 'studio_wasm_shutdown'].includes(name)) {
              await globalThis.probeExportWasmCall(name, args[0] ?? '');
            }
            return ccall(name, returnType, argTypes, args, options);
          };
        `,
          );
        },
      });
      if (!studio) return ctx.skip();
      const { page, post, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'detail', activate: false },
          { op: 'upsert_screen', screenId: 'finish', activate: false },
        ]),
      ).toMatchObject({ ok: true });
      observe = true;
      const partial = await rpc('export_project', { includeZipBase64: false });
      expect(partial).toMatchObject({
        geometryCheckCompleted: false,
        structuralChecksPassed: false,
        deliveryCheck: {
          checkedScreenId: null,
          uncheckedScreenIds: ['home'],
          geometryCheckNote: expect.stringMatching(/Test mount failure/),
        },
      });
      expect(initCount).toBe(1);
      expect(mounts.slice().sort()).toEqual(['/detail', '/finish', '/home']);
      expect(partial.deliveryCheck.checkedScreenIds.sort()).toEqual(['detail', 'finish']);
      expect(partial.capturedScreenshotScreenIds.sort()).toEqual(['detail', 'finish']);

      mounts.length = 0;
      failure = undefined;
      pauseSecondMount = true;
      const downloads: string[] = [];
      page.on('download', (download) => downloads.push(download.suggestedFilename()));
      const cancelKey = 'cancel-export-screen-mount';
      const pending = post('/__studio_agent/rpc', {
        method: 'export_project',
        params: { includeZipBase64: false, triggerBrowserDownload: true },
        cancelKey,
      });
      try {
        await paused.promise;
        expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
          ok: true,
          cancelled: 1,
        });
        expect(await pending).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
        await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'detached' });
        expect(await rpc('get_context')).toMatchObject({
          activeScreenId: 'home',
          project: { kernelStatus: 'ready' },
        });
      } finally {
        resume.resolve();
      }
      await stopped.promise;
      expect(mounts).toHaveLength(2);
      expect(downloads).toEqual([]);
    },
  );

  browserTest(
    'shows a rebuild command when the WASM module lacks a required export',
    async (ctx) => {
      const studio = await openStudio({
        waitForKernel: false,
        beforeOpen: (page) =>
          decorateWasmModule(page, 'delete module._studio_wasm_visual_document_json;'),
      });
      if (!studio) return ctx.skip();
      await studio.page
        .getByTestId('studio-statusbar')
        .filter({
          hasText:
            /(?:Kernel Error|内核错误).*Missing exports: studio_wasm_visual_document_json.*run build:wasm/,
        })
        .waitFor();
    },
  );

  browserTest.for([
    { reason: 'cancelled', targetCount: 210, pauseAt: 5 },
    { reason: 'timed out', targetCount: 210, pauseAt: 5 },
    { reason: 'timed out', targetCount: 6, pauseAt: 6 },
  ])(
    'stops a bulk binding $reason at write $pauseAt of $targetCount before publishing its value',
    async ({ reason, targetCount, pauseAt }, ctx) => {
      const cancellationReceived = Promise.withResolvers<void>();
      const studio = await openStudio({
        beforeOpen: async (page) => {
          page.on('websocket', (ws) => {
            ws.on('framereceived', ({ payload }) => {
              if (String(payload).includes('"type":"rpc_cancel"')) cancellationReceived.resolve();
            });
          });
          await page.route('**/wasm/brookesia_gui_wasm.mjs*', async (route) => {
            if (new URL(route.request().url()).searchParams.has('unmodified')) {
              await route.continue();
              return;
            }
            await route.fulfill({
              contentType: 'text/javascript',
              body: `
                import createKernel from './brookesia_gui_wasm.mjs?unmodified';
                export default async function boot(options) {
                  const kernel = await createKernel(options);
                  const ccall = kernel.ccall.bind(kernel);
                  kernel.ccall = async (name, ...args) => {
                    const result = await ccall(name, ...args);
                    if (name === 'studio_wasm_set_binding' && args[2]?.[1] === 'bulk_reading') {
                      if (args[2]?.[2] === '50') {
                        globalThis.bulkBindingWrites = (globalThis.bulkBindingWrites ?? 0) + 1;
                        if (globalThis.bulkBindingWrites === ${pauseAt}) {
                          await globalThis.pauseBulkBindingWrite();
                        }
                      } else {
                        (globalThis.bulkBindingRestores ??= []).push(args[2]?.[2]);
                      }
                    }
                    return result;
                  };
                  return kernel;
                }
              `,
            });
          });
        },
      });
      if (!studio) return ctx.skip();
      const { page, post, rpc } = studio;
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      activeCleanups.push(async () => resume.resolve());
      await page.exposeFunction('pauseBulkBindingWrite', () => {
        paused.resolve();
        return resume.promise;
      });
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          children: Array.from({ length: targetCount }, (_, index) => ({
            type: 'label',
            id: `label_${index}`,
            text: '0',
            bindings: { 'labelProps.text': 'bulk_reading' },
            placement: {
              mode: 'absolute',
              x: 4 + (index % 10) * 45,
              y: 4 + Math.floor(index / 10) * 20,
              width: 42,
              height: 18,
            },
          })),
        },
      ]);
      await importFixture(page, bundle, meta);
      const captureDigest = async () =>
        crypto
          .createHash('sha256')
          .update((await rpc('get_screenshot')).screenshotPngBase64)
          .digest('hex');
      let authoredScreenshot = await captureDigest();
      await expect
        .poll(async () => {
          const prior = authoredScreenshot;
          authoredScreenshot = await captureDigest();
          return prior === authoredScreenshot;
        })
        .toBe(true);
      const explicit = reason === 'cancelled';
      const cancelKey = 'bulk-simulation';
      const pending = post('/__studio_agent/rpc', {
        method: 'simulate_bindings',
        params: { values: { bulk_reading: '50' }, includeScreenshot: false },
        timeoutMs: explicit ? 10000 : 1200,
        cancelKey,
      });
      try {
        await Promise.race([
          paused.promise,
          pending.then((result) => {
            throw new Error(`RPC finished before the test write: ${JSON.stringify(result)}`);
          }),
        ]);
        if (explicit) {
          expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
            ok: true,
            cancelled: 1,
          });
        }
        expect(await pending).toMatchObject({
          ok: false,
          error: expect.stringMatching(explicit ? /cancel/i : /timed out/i),
        });
        await cancellationReceived.promise;
      } finally {
        resume.resolve();
      }
      expect(await rpc('simulate_bindings', { includeScreenshot: false })).toMatchObject({
        ok: true,
        appliedSimVariables: {},
      });
      expect(await page.evaluate(() => Reflect.get(window, 'bulkBindingWrites'))).toBe(pauseAt);
      expect(await page.evaluate(() => Reflect.get(window, 'bulkBindingRestores'))).toEqual(
        Array(pauseAt).fill('0'),
      );
      await expect.poll(captureDigest).toBe(authoredScreenshot);
    },
  );

  browserTest.for([
    { asset: 'wasm', explicitCancel: true },
    { asset: 'data', explicitCancel: false },
  ] as const)(
    'aborts a stalled $asset download and releases the RPC queue for get_context',
    async ({ asset, explicitCancel }, ctx) => {
      const studio = await openStudio({ blockWasm: true });
      if (!studio) return ctx.skip();
      const { page, post, rpc } = studio;
      // Leave the cache cold after the initial boot failure so the candidate needs both binaries.
      await page.unroute('**/wasm/brookesia_gui_wasm.wasm*');
      const stalled = await pauseWasmAsset(page, asset);
      const failedRequest = page.waitForEvent('requestfailed', {
        predicate: (request) => new URL(request.url()).pathname.endsWith(`.${asset}`),
        timeout: 5000,
      });
      const cancelKey = 'stall-candidate-export';
      const pending = post('/__studio_agent/rpc', {
        method: 'export_project',
        params: { includeZipBase64: false },
        timeoutMs: explicitCancel ? 10000 : 1000,
        cancelKey,
      });
      await stalled.requested;
      try {
        if (explicitCancel) {
          expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
            ok: true,
            cancelled: 1,
          });
        }
        expect(await pending).toMatchObject({
          ok: false,
          error: expect.stringMatching(explicitCancel ? /cancel/i : /timed out/i),
        });
        const context = await post('/__studio_agent/rpc', {
          method: 'get_context',
          timeoutMs: 3000,
        });
        expect(context).toMatchObject({ ok: true, result: { activeScreenId: 'climate_hub' } });
        expect((await failedRequest).failure()?.errorText).toContain('ERR_ABORTED');
        await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'detached' });
        if (asset === 'data') {
          await page.route(
            '**/wasm/brookesia_gui_wasm.data*',
            (route) => route.fulfill({ status: 503 }),
            { times: 1 },
          );
          expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
            readyForDelivery: false,
            geometryCheckCompleted: false,
            deliveryCheck: {
              geometryCheckNote: expect.stringMatching(/WASM data download failed.*503/),
            },
          });
        }
        expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
          ok: true,
          deliveryCheck: { styleResolutionVerified: true },
        });
      } finally {
        stalled.resume();
      }
    },
  );

  browserTest(
    'shares build downloads across live and candidate canvases with separate runtimes',
    async (ctx) => {
      const downloads: string[] = [];
      let stalled: Awaited<ReturnType<typeof pauseWasmAsset>> | undefined;
      const studio = await openStudio({
        waitForKernel: false,
        beforeOpen: async (page) => {
          page.on('request', (request) => {
            const name = new URL(request.url()).pathname.split('/').pop();
            if (name === 'brookesia_gui_wasm.wasm' || name === 'brookesia_gui_wasm.data') {
              downloads.push(name);
            }
          });
          stalled = await pauseWasmAsset(page, 'data');
        },
      });
      if (!studio) return ctx.skip();
      const { page, post, apply, rpc } = studio;
      const exportParams = { includeZipBase64: false };
      await stalled!.requested;
      try {
        const pending = post('/__studio_agent/rpc', {
          method: 'export_project',
          params: exportParams,
          cancelKey: 'cancel-shared-build-consumer',
        });
        await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'attached' });
        expect(
          await post('/__studio_agent/cancel', { cancelKey: 'cancel-shared-build-consumer' }),
        ).toMatchObject({
          ok: true,
          cancelled: 1,
        });
        expect(await pending).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
        await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'detached' });
      } finally {
        stalled!.resume();
      }
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'home', style: { bgColor: '#123456' } },
          {
            op: 'upsert_screen',
            screenId: 'detail',
            activate: false,
            style: { bgColor: '#654321' },
          },
        ]),
      ).toMatchObject({ ok: true });
      const home = await rpc('get_screenshot');
      const canvas = await page.locator('#canvas').elementHandle();
      expect(await rpc('export_project', exportParams)).toMatchObject({ ok: true });
      expect(
        await canvas!.evaluate((element) => element === document.getElementById('canvas')),
      ).toBe(true);
      expect((await rpc('get_screenshot')).screenshotPngBase64).toBe(home.screenshotPngBase64);

      const detail = await rpc('get_screenshot', { screenId: 'detail' });
      expect(detail).toMatchObject({ ok: true, screenId: 'detail' });
      expect(detail.screenshotPngBase64).not.toBe(home.screenshotPngBase64);
      expect(await apply([{ op: 'set_canvas_spec', width: 432 }])).toMatchObject({ ok: true });
      expect(await rpc('export_project', exportParams)).toMatchObject({ ok: true });
      expect(downloads.sort()).toEqual(['brookesia_gui_wasm.data', 'brookesia_gui_wasm.wasm']);
    },
  );

  browserTest(
    'preserves a constant-backed named style table through edits and pruning',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_tokens', constants: { accent: '#0066CC' } },
        {
          op: 'insert_nodes',
          nodes: [{ type: 'button', id: 'kept', styleRefs: ['hub.keep'] }],
        },
      ]);
      const styleFile = 'styles/hub.json';
      const appearanceFile = 'constants/appearance.json';
      bundle.files[appearanceFile] = {
        type: 'constant',
        data: { appearance: { 'hub.keep': { bgColor: '${constant.accent}' } } },
      };
      bundle.files[styleFile] = { type: 'styleSet', styles: '${constant.appearance}' };
      const root = bundle.files['root.json'] as TestManifest;
      root.assets.splice(1, 0, appearanceFile, styleFile);
      root.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [
            { type: 'constant', data: { appearance: { 'hub.keep': { bgColor: '#008855' } } } },
          ],
        },
      ];
      await importFixture(page, bundle, meta);
      const preflight = () => rpc('export_project');
      expect(await preflight()).toMatchObject({ readyForDelivery: true });

      expect(
        await apply([{ op: 'upsert_tokens', styles: { 'hub.added': { bgColor: '#224466' } } }]),
      ).toMatchObject({
        ok: false,
        rolledBack: true,
        stage: 'transform',
        error: expect.stringContaining(styleFile),
      });
      expect(
        await apply([
          {
            op: 'upsert_tokens',
            styleFile: 'styles/extra.json',
            styles: { 'hub.unused': { bgColor: '#224466' } },
          },
        ]),
      ).toMatchObject({ ok: true });
      expect(
        await apply([{ op: 'prune_unused_assets', targets: ['styles', 'constants'] }]),
      ).toMatchObject({
        ok: true,
        changed: true,
      });

      const exported = await preflight();
      expect(exported).toMatchObject({ readyForDelivery: true });
      const archived = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(exported.archive.zipBase64, 'base64')),
      ).bundle;
      expect(archived.files[styleFile]).toEqual(bundle.files[styleFile]);
      expect(archived.files['constants/default.json']).toEqual(
        bundle.files['constants/default.json'],
      );
      expect(archived.files[appearanceFile]).toEqual(bundle.files[appearanceFile]);
      expect((archived.files['root.json'] as TestManifest).variants).toEqual(root.variants);
      expect(archived.files['styles/extra.json']).toBeUndefined();

      expect(await apply([{ op: 'set_canvas_spec', width: 320 }])).toMatchObject({ ok: true });
      expect(await preflight()).toMatchObject({ readyForDelivery: true });
    },
  );

  browserTest(
    'keeps same-named actions working in distinct mutually exclusive screen variants',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'destination', activate: false },
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
      delete bundle.files['flows/main.json'];
      const button: JsonUiNode = {
        type: 'button',
        id: 'next',
        placement: { mode: 'absolute', x: 20, y: 20, width: 120, height: 44 },
        events: [{ type: 'clicked', action: 'next_page' }],
      };
      manifest.variants = [
        ['${expr(${env.widthPx} + 1 < 401 && ${env.heightPx} > 300)}', 'compact'],
        ['${expr(${env.widthPx} + 1 >= 401 && ${env.heightPx} > 300)}', 'wide'],
      ].map(([when, id]) => ({
        when,
        assets: [
          { type: 'viewScreen', id, children: [button] },
          {
            type: 'screenFlow',
            id: `flow_${id}`,
            initial: id,
            screens: [id, 'destination'],
            transitions: [{ from: [id], action: 'next_page', to: 'destination' }],
          },
        ],
      }));
      await importFixture(page, bundle, meta);
      expect(
        await apply([
          { op: 'upsert_screen', screenId: 'wide', layout: 'none', children: [button] },
        ]),
      ).toMatchObject({
        ok: true,
        activeScreenId: 'wide',
      });
      expect((await rpc('inspect_screen', { targetPath: '/wide/next' })).tree.events).toEqual(
        button.events,
      );
      expect((await rpc('get_context')).flows[0].transitions).toEqual([
        { from: ['wide'], action: 'next_page', to: 'destination' },
      ]);
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('wide');
      await clickWidget('/wide/next');
      await waitForLiveScreen('destination');
    },
  );

  browserTest(
    'keeps the design canvas when an Agent resize fails to instantiate WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(await apply([blankHome])).toMatchObject({ ok: true });
      const before = await rpc('get_context');
      const screenshot = await rpc('get_screenshot');
      const canvas = await page.locator('#canvas').elementHandle();
      await failNextWasmBoot(page);
      expect(await apply([{ op: 'set_canvas_spec', width: 432 }])).toMatchObject({
        ok: false,
        rolledBack: true,
        stage: 'lvgl_wasm_validation',
        error: expect.stringMatching(/WASM instantiation failed in test/),
      });
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
      expect(await rpc('get_context')).toMatchObject({
        project: { mode: 'design', resolution: before.project.resolution },
        history: before.history,
      });
      expect(
        await canvas!.evaluate((element) => element === document.getElementById('canvas')),
      ).toBe(true);
      expect(await rpc('get_screenshot')).toMatchObject({
        ok: true,
        screenshotPngBase64: screenshot.screenshotPngBase64,
      });
      expect(await apply([{ op: 'set_canvas_spec', width: 432 }])).toMatchObject({
        ok: true,
        resolution: { width: 432 },
      });
    },
  );

  browserTest(
    'restores the WASM document after jumping to an invalid same-size history entry',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'detail', activate: false },
          { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Open' }] },
          {
            op: 'wire_flow',
            sourcePath: '/home/open',
            action: 'open_detail',
            targetScreenId: 'detail',
          },
        ]),
      ).toMatchObject({ ok: true });

      await page.getByTestId('left-tab-flows').click();
      await page.getByTestId('flow-new-from').selectOption('home');
      await page.getByTestId('flow-new-action').fill('open_detail');
      await page.getByTestId('flow-new-to').selectOption('detail');
      await page.getByTestId('btn-add-flow-transition').click();
      const status = page.getByTestId('studio-statusbar');
      const loadError = status.filter({ hasText: /duplicate transition for source\/action/i });
      await loadError.waitFor();
      const invalid = (await rpc('get_context')).history.index;
      await page.getByTestId('flow-transition-1').getByTitle('删除规则').click();
      await loadError.waitFor({ state: 'hidden' });

      const before = await rpc('get_context');
      const screenshot = await rpc('get_screenshot');
      expect(screenshot).toMatchObject({ ok: true, screenshotPngBase64: expect.any(String) });
      await page.getByTestId('btn-history-popover').click();
      await page.getByTestId(`history-step-${invalid}`).click();
      await loadError.waitFor();
      expect(await rpc('get_context')).toMatchObject({
        history: before.history,
        activeScreenId: 'home',
      });
      expect(await rpc('get_screenshot')).toMatchObject({
        ok: true,
        screenId: 'home',
        screenshotPngBase64: screenshot.screenshotPngBase64,
      });
    },
  );

  browserTest(
    'checks dropdown indices against applied and same-call simulated options',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            nodes: [
              {
                type: 'dropdown',
                id: 'choice',
                dropdownProps: { options: ['One', 'Two'], selectedIndex: 0 },
                bindings: {
                  'dropdownProps.selectedIndex': 'selected',
                  'dropdownProps.options': 'choices',
                },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const push = (values: Record<string, unknown>, reset = false) =>
        rpc('simulate_bindings', { values, reset, includeScreenshot: false });

      expect(await push({ choices: '["One","Two","Three"]' })).toMatchObject({
        ok: true,
        pushedKeys: ['choices'],
      });
      expect(await push({ selected: 2 })).toMatchObject({ ok: true, pushedKeys: ['selected'] });
      expect(await push({ selected: 1, choices: ['Only'] })).toMatchObject({
        ok: false,
        pushedKeys: ['choices'],
        failedBindings: [
          { storeKey: 'selected', error: expect.stringContaining('out of range (0..0)') },
        ],
      });
      expect(await push({ selected: 1 })).toMatchObject({ ok: false, pushedKeys: [] });
      expect(await push({ selected: 2, choices: ['One', 'Two', 'Three'] })).toMatchObject({
        ok: true,
        pushedKeys: ['choices', 'selected'],
        appliedSimVariables: { choices: '["One","Two","Three"]', selected: '2' },
      });
      expect(await push({ selected: 2, choices: 'invalid' })).toMatchObject({
        ok: false,
        pushedKeys: ['selected'],
        failedBindings: [
          { storeKey: 'choices', error: expect.stringContaining('JSON array of strings') },
        ],
      });
      expect(await push({ selected: 2 }, true)).toMatchObject({
        ok: false,
        appliedSimVariables: {},
        failedBindings: [{ error: expect.stringContaining('out of range (0..1)') }],
      });
    },
  );

  browserTest(
    'lets WASM select a mountable screen on Agent resize without an explicit screen',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter(
        (entry) => entry !== 'screens/home.json' && entry !== 'flows/main.json',
      );
      delete bundle.files['flows/main.json'];
      const nestedWidth = '('.repeat(140) + '${env.widthPx}' + ')'.repeat(140);
      manifest.variants = [
        { when: '${expr(${env.widthPx} >= 400)}', assets: ['screens/home.json'] },
        {
          when: `\${expr(${nestedWidth} < 400)}`,
          assets: [{ type: 'viewScreen', id: 'narrow', children: [] }],
        },
      ];
      const resize: StudioAgentOp = { op: 'set_canvas_spec', width: 320 };
      const offline = applyStudioOpsBatch(
        { bundle, meta, activeScreenId: 'home', projectName: 'Fixture', selectedPaths: ['/home'] },
        { ops: [resize] },
      );
      expect(offline.activeScreenId).toBe('home');
      await importFixture(page, bundle, meta);
      expect(
        await rpc('apply_ops', { activeScreenId: 'home', ops: [resize], includeScreenshot: false }),
      ).toMatchObject({
        ok: false,
        stage: 'lvgl_wasm_validation',
        rolledBack: true,
      });
      expect(await apply([resize])).toMatchObject({
        ok: true,
        activeScreenId: 'narrow',
        selectedPaths: ['/narrow'],
        resolution: { width: 320 },
      });
      await page.getByTestId('screen-tab-narrow').waitFor();
      expect(await rpc('get_context')).toMatchObject({
        activeScreenId: 'narrow',
        selectedPaths: ['/narrow'],
        screens: [{ id: 'narrow' }],
      });
      expect(await rpc('get_screenshot')).toMatchObject({ ok: true, screenId: 'narrow' });
    },
  );

  browserTest('keeps interactionTemplate navigation working after orphan cleanup', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
    const { bundle, meta } = createFixture([
      blankHome,
      { op: 'upsert_screen', screenId: 'detail', activate: false },
      { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Open' }] },
      { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'detail', action: 'go' },
    ]);
    const button = findNodeInBundle(bundle, '/home/open')!;
    delete button.events;
    button.interactionRefs = ['${constant.interaction}'];
    (bundle.files['root.json'] as TestManifest).assets.unshift(
      { type: 'constant', data: { interaction: 'navigate' } },
      { type: 'interactionTemplate', id: 'navigate', events: [{ type: 'clicked', action: 'go' }] },
    );
    const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
    flow.transitions!.push({ from: ['home'], action: 'orphan', to: 'detail' });
    await importFixture(page, bundle, meta);
    expect(await apply([{ op: 'auto_repair', fixes: ['orphan_flows'] }])).toMatchObject({
      ok: true,
      changed: true,
    });
    expect((await rpc('get_context')).flows[0].transitions).toEqual([
      { from: ['home'], action: 'go', to: 'detail' },
    ]);
    await page.getByTestId('btn-mode-interactive').click();
    await waitForLiveScreen('home');
    await clickWidget('/home/open');
    await waitForLiveScreen('detail');
  });

  browserTest(
    'imports constant-backed inline flow arrays and displays their routes',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const routes = [{ from: ['home'], action: 'open', to: 'detail' }];
      root.assets.unshift({ type: 'constant', data: { screens: ['home', 'detail'], routes } });
      root.assets = root.assets.map((entry) =>
        entry === 'flows/main.json'
          ? {
              type: 'screenFlow',
              id: 'main',
              initial: 'home',
              screens: '${constant.screens}',
              transitions: '${constant.routes}',
            }
          : entry,
      );
      delete bundle.files['flows/main.json'];

      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-flows').click();
      expect(await page.getByTestId('flow-transition-0').innerText()).toContain('open');
      expect((await rpc('get_context')).flows).toMatchObject([
        { screens: ['home', 'detail'], transitions: routes },
      ]);
    },
  );

  browserTest(
    'reports the currently loaded token catalog when the canvas crosses a breakpoint',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const inlineImage = (id: string, src: string) => ({
        type: 'imageSet',
        images: [{ id, src, width: 64, height: 64 }],
      });
      root.assets.unshift(
        { type: 'constant', data: { viewport: '${expr(${env.widthPx})}', tone: 'base' } },
        { type: 'styleSet', styles: { 'fixture.base': { radius: 4 } } },
        inlineImage('base_logo', 'images/base.png'),
      );
      root.variants = [
        {
          when: '${expr(${env.widthPx} < 500)}',
          assets: [
            { type: 'constant', data: { narrowOnly: 1, tone: 'narrow' } },
            { type: 'styleSet', styles: { 'fixture.narrow': { radius: 6 } } },
            inlineImage('narrow_logo', 'images/narrow.png'),
          ],
        },
        {
          when: '${expr(${env.widthPx} >= 500)}',
          assets: ['constants/wide.json', 'styles/wide.json', 'images/wide.json'],
        },
      ];
      bundle.files['constants/wide.json'] = {
        type: 'constant',
        data: { wideOnly: 1, tone: 'wide' },
      };
      bundle.files['styles/wide.json'] = {
        type: 'styleSet',
        styles: { 'fixture.wide': { radius: 8 } },
      };
      bundle.files['images/wide.json'] = inlineImage('wide_logo', 'wide.png');
      bundle.files['fontSet.json'] = {
        type: 'fontSet',
        fonts: [{ id: 'brand', kind: 'file', src: 'brand.ttf' }],
      };
      bundle.files['fonts/unregistered.json'] = {
        type: 'fontSet',
        fonts: [{ id: 'unused', kind: 'file', src: 'unused.ttf' }],
      };
      const png = getBuiltInPlaceholderPng();
      bundle.binaryAssets = {
        'images/base.png': png,
        'images/narrow.png': png,
        'images/wide.png': png,
      };
      await importFixture(page, bundle, meta);

      const expectCatalog = async (variant: 'narrow' | 'wide', width: number) => {
        const { tokens } = await rpc('get_context');
        const constants = tokens.constants as Array<{ keyPath: string; value: unknown }>;
        expect(constants.filter(({ keyPath }) => keyPath === 'tone')).toMatchObject([
          { value: variant },
        ]);
        expect(constants).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ keyPath: 'viewport', value: width }),
            expect.objectContaining({ keyPath: `${variant}Only`, value: 1 }),
          ]),
        );
        const inactive = variant === 'narrow' ? 'wide' : 'narrow';
        expect(constants.some(({ keyPath }) => keyPath === `${inactive}Only`)).toBe(false);
        expect(tokens.styleRefs).toEqual(['fixture.base', `fixture.${variant}`]);
        expect(tokens.images).toMatchObject([
          { id: 'base_logo', ref: '${image.base_logo}', src: 'images/base.png' },
          { id: `${variant}_logo`, ref: `\${image.${variant}_logo}`, src: `images/${variant}.png` },
        ]);
        expect(tokens.fonts).toEqual([
          { id: 'default', ref: '${font.default}' },
          { id: 'zh_CN', ref: '${font.zh_CN}' },
          { id: 'brand', ref: '${font.brand}' },
        ]);
      };
      await expectCatalog('narrow', 480);
      expect(await apply([{ op: 'set_canvas_spec', width: 640 }])).toMatchObject({ ok: true });
      await expectCatalog('wide', 640);
    },
  );

  browserTest('accepts inline base and variant constants in export preflight', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc, apply } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    const root = bundle.files['root.json'] as TestManifest;
    root.assets.unshift({
      type: 'constant',
      data: { colors: { tile: '#112233', text: '#D0D2D4' } },
    });
    root.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'constant', data: { colors: { text: '#EEF0F2' } } }],
      },
    ];
    const screen = bundle.files['screens/home.json'] as JsonUiScreenAsset;
    screen.children = [
      {
        type: 'label',
        id: 'title',
        labelProps: { text: 'Inline palette' },
        placement: { mode: 'absolute', x: 20, y: 20, width: 160, height: 32 },
        style: { bgColor: '${constant.colors.tile}', textColor: '${constant.colors.text}' },
      },
    ];

    await importFixture(page, bundle, meta);
    const exported = await rpc('export_project', { includeZipBase64: false });
    expect(exported).toMatchObject({
      ok: true,
      readyForDelivery: true,
      deliveryCheck: { errorCount: 0, styleResolutionVerified: true },
    });
    expect(await apply([{ op: 'set_canvas_spec', width: 320 }])).toMatchObject({ ok: true });
    expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
      resolution: { width: 320 },
      readyForDelivery: true,
      deliveryCheck: { errorCount: 0 },
    });
    screen.children[0].style!.textColor = '${constant.colors.absent}';
    expect(diagnoseBundleCompatibility(bundle)).toContainEqual(
      expect.objectContaining({ fixToken: '${constant.colors.absent}' }),
    );
  });

  browserTest(
    'uses a resolvable default background for a new screen in every resolution',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [{ type: 'constant', data: { colors: { bgCanvas: '#224466' } } }],
        },
      ];
      await importFixture(page, bundle, meta);

      expect(await apply([{ op: 'upsert_screen', screenId: 'detail' }])).toMatchObject({
        ok: true,
      });
      expect((await rpc('get_context')).screens).toContainEqual(
        expect.objectContaining({ id: 'detail', bgColor: '#0B1120' }),
      );
      expect(await apply([{ op: 'set_canvas_spec', width: 360 }])).toMatchObject({ ok: true });
      expect(await rpc('get_context')).toMatchObject({
        project: { kernelStatus: 'ready', resolution: { width: 360 } },
        activeScreenId: 'detail',
      });

      expect(
        await apply([
          { op: 'upsert_tokens', constants: { 'colors.bgCanvas': '#112233' } },
          { op: 'upsert_screen', screenId: 'themed' },
        ]),
      ).toMatchObject({ ok: true });
      expect((await rpc('get_context')).screens).toContainEqual(
        expect.objectContaining({ id: 'themed', bgColor: '${constant.colors.bgCanvas}' }),
      );
    },
  );

  browserTest('exports both resolutions when alternate flows own the same screen', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, apply, rpc } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
    manifest.variants = [
      { when: '${expr(${env.widthPx} < 400)}', assets: [{ ...flow, id: 'compact' }] },
      { when: '${expr(${env.widthPx} >= 400)}', assets: [{ ...flow, id: 'wide' }] },
    ];
    delete bundle.files['flows/main.json'];
    await importFixture(page, bundle, meta);

    const exportProject = () => rpc('export_project', { includeZipBase64: false });
    expect(await exportProject()).toMatchObject({ ok: true, readyForDelivery: true });
    expect(await apply([{ op: 'set_canvas_spec', width: 360 }])).toMatchObject({ ok: true });
    expect((await rpc('get_context')).flows).toMatchObject([{ id: 'compact', screens: ['home'] }]);
    expect(await exportProject()).toMatchObject({ ok: true, readyForDelivery: true });
  });

  browserTest(
    'blocks delivery when co-loadable flows conflict outside the preview resolution',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
      manifest.variants = [
        { when: '${expr(${env.widthPx} >= 600)}', assets: [{ ...flow, id: 'wide' }] },
        { when: '${expr(${env.heightPx} >= 600)}', assets: [{ ...flow, id: 'tall' }] },
      ];
      delete bundle.files['flows/main.json'];
      await importFixture(page, bundle, meta);

      expect(await rpc('get_context')).toMatchObject({
        project: { kernelStatus: 'ready', resolution: { width: 480, height: 480 } },
        flows: [],
      });
      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        readyForDelivery: false,
        structuralChecksPassed: false,
        geometryCheckCompleted: true,
        deliveryCheck: {
          diagnostics: expect.arrayContaining([
            expect.objectContaining({ severity: 'error', path: 'screenFlow.tall.screens' }),
          ]),
        },
      });
    },
  );

  browserTest('exports mutually exclusive screen files that reuse an action', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, apply, rpc } = studio;
    const { bundle, meta } = createFixture([
      blankHome,
      { op: 'upsert_screen', screenId: 'compact', activate: false },
    ]);
    const manifest = bundle.files['root.json'] as TestManifest;
    const paths = ['screens/home.json', 'screens/compact.json', 'flows/main.json'];
    manifest.assets = manifest.assets.filter((entry) => !paths.includes(String(entry)));
    delete bundle.files['flows/main.json'];
    manifest.variants = ['home', 'compact'].map((id) => {
      const path = `screens/${id}.json`;
      const screen = bundle.files[path] as JsonUiScreenAsset;
      screen.children = [
        {
          type: 'button',
          id: `open_${id}`,
          placement: { mode: 'absolute', x: 20, y: 20, width: 120, height: 48 },
          style: { bgColor: '#175C9B' },
          events: [{ type: 'clicked', action: 'open' }],
        },
      ];
      return {
        when: id === 'home' ? '${expr(${env.widthPx} >= 400)}' : '${expr(${env.widthPx} < 400)}',
        assets: [path],
      };
    });

    await importFixture(page, bundle, meta);
    const exportProject = () => rpc('export_project', { includeZipBase64: false });
    expect(await exportProject()).toMatchObject({
      activeScreenId: 'home',
      readyForDelivery: true,
      capturedScreenshotScreenIds: ['home'],
      deliveryCheck: { checkedScreenIds: ['home'], uncheckedScreenIds: [] },
    });
    expect(await apply([{ op: 'set_canvas_spec', width: 360 }])).toMatchObject({ ok: true });
    expect(await exportProject()).toMatchObject({
      activeScreenId: 'compact',
      readyForDelivery: true,
      capturedScreenshotScreenIds: ['compact'],
      deliveryCheck: { checkedScreenIds: ['compact'], uncheckedScreenIds: [] },
    });
  });

  browserTest(
    'deleting selected nodes prunes only flows that lost their widget trigger',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            { type: 'label', id: 'decoration', text: 'Decoration' },
            { type: 'button', id: 'keep', text: 'Keep' },
            { type: 'button', id: 'remove', text: 'Remove' },
          ],
        },
      ]);
      findNodeInBundle(bundle, '/home/keep')!.events = [
        { type: 'clicked', action: '${constant.actions.keep}' },
      ];
      findNodeInBundle(bundle, '/home/remove')!.events = [
        { type: 'clicked', action: '${constant.actions.remove}' },
      ];
      const root = bundle.files['root.json'] as TestManifest;
      const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
      flow.transitions = ['keep_route', 'remove_route', 'app_code'].map((action) => ({
        from: ['home'],
        action,
        to: 'detail',
      }));
      root.assets = [
        { type: 'constant', data: { actions: { keep: 'keep_route', remove: 'remove_route' } } },
        ...root.assets.map((entry) => (entry === 'flows/main.json' ? flow : entry)),
      ];
      delete bundle.files['flows/main.json'];

      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-layers').click();
      const deleteLayer = async (id: string) => {
        const row = page.getByTestId(`layer-row-/home/${id}`);
        await row.click();
        await page.getByTitle('删除节点 (Delete)', { exact: true }).click();
        await row.waitFor({ state: 'detached' });
      };
      const actions = async () =>
        (await rpc('get_context')).flows[0].transitions.map(
          ({ action }: { action: string }) => action,
        );
      await deleteLayer('decoration');
      expect(await actions()).toEqual(['keep_route', 'remove_route', 'app_code']);
      await deleteLayer('remove');
      expect(await actions()).toEqual(['keep_route', 'app_code']);
    },
  );

  browserTest(
    'manual resolution switches mount a screen loaded by the target variant',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter(
        (asset) => asset !== 'screens/home.json' && asset !== 'flows/main.json',
      );
      delete bundle.files['flows/main.json'];
      const nestedWidth = '('.repeat(140) + '${env.widthPx} + 0' + ')'.repeat(140);
      manifest.variants = [
        { when: '${expr("界" > "a" && ${env.widthPx} >= 400)}', assets: ['screens/home.json'] },
        {
          when: `\${expr(${nestedWidth} < 400 && \${env.density} == 2)}`,
          assets: [{ type: 'viewScreen', id: 'narrow', children: [] }],
        },
      ];
      meta.canvasResolution.density = 2;
      await importFixture(page, bundle, meta);

      const resolution = page.getByTestId('device-resolution-select');
      const assertScreen = async (
        preset: string,
        screenId: string,
        width: number,
        height: number,
      ) => {
        await resolution.selectOption(preset);
        await expect
          .poll(() => rpc('get_context'))
          .toMatchObject({
            project: { kernelStatus: 'ready', resolution: { width, height, density: 2 } },
            activeScreenId: screenId,
            selectedPaths: [`/${screenId}`],
            screens: [{ id: screenId }],
          });
        await page.getByTestId(`screen-tab-${screenId}`).waitFor();
        expect(await rpc('inspect_screen', { screenId })).toMatchObject({
          tree: { path: `/${screenId}`, lvglBox: { width, height } },
        });
      };
      await assertScreen('320x480', 'narrow', 320, 480);
      await assertScreen('320x240', 'narrow', 320, 240);
      await assertScreen('480x480-circle', 'home', 480, 480);
      expect((await rpc('get_context')).project.screenShape).toBe('circle');
    },
  );

  browserTest(
    'overview rejects a variant-only screen as the entry point of a shared flow',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [{ type: 'viewScreen', id: 'narrow', children: [] }],
        },
      ];
      meta.canvasResolution.width = 320;
      await importFixture(page, bundle, meta);
      const before = await rpc('get_context');
      await page.getByTestId('btn-toggle-overview').click();
      await page
        .getByTestId('overview-card-narrow')
        .getByRole('button', { name: '设为入口' })
        .click();
      await page
        .getByTestId('studio-statusbar')
        .filter({ hasText: /无法设置入口页面.*narrow.*base assets/ })
        .waitFor();
      expect(await rpc('get_context')).toMatchObject({
        history: before.history,
        flows: before.flows,
      });

      await page.getByTestId('device-resolution-select').selectOption('480x480');
      await expect
        .poll(() => rpc('get_context'))
        .toMatchObject({
          activeScreenId: 'home',
          project: { kernelStatus: 'ready', resolution: { width: 480 } },
          flows: [{ initial: 'home', screens: ['home'] }],
        });
      expect(await rpc('get_screenshot')).toMatchObject({ ok: true, screenId: 'home' });
    },
  );

  browserTest(
    'manual template deletion removes inline and variant file registrations from the export',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const template = (id: string) => ({
        type: 'viewTemplate',
        id,
        node: { type: 'label', labelProps: { text: id } },
      });
      const file = 'templates/narrow_badge.json';
      bundle.files[file] = template('narrow_badge');
      const inline = template('inline_badge');
      manifest.assets.unshift(inline);
      manifest.variants = [
        { when: '${expr(${env.widthPx} < 400)}', assets: [`./${file}`] },
        { when: '${expr(${env.widthPx} >= 400)}', assets: [file, template('wide_badge')] },
      ];
      meta.canvasResolution.width = 320;
      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-assets').click();
      for (const id of ['inline_badge', 'narrow_badge']) {
        await page.getByTestId(`btn-delete-template-${id}`).click();
        await page.getByTestId(`template-card-${id}`).waitFor({ state: 'detached' });
      }
      const exported = await rpc('export_project');
      expect(exported).toMatchObject({ ok: true, geometryCheckCompleted: true });
      const { bundle: saved } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(exported.archive.zipBase64, 'base64')),
      );
      const savedManifest = saved.files['root.json'] as TestManifest;
      expect(savedManifest.assets).not.toContainEqual(inline);
      expect(savedManifest.variants.map(({ assets }) => assets)).toEqual([
        [],
        [template('wide_badge')],
      ]);
      expect(saved.files[file]).toBeUndefined();

      await page.getByTestId('device-resolution-select').selectOption('480x480');
      await page.getByTestId('template-card-wide_badge').waitFor();
      expect(await rpc('get_screenshot')).toMatchObject({ ok: true, screenId: 'home' });
    },
  );

  browserTest(
    'writes manual Inspector, canvas and Layers edits to the displayed screen variant',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          children: [
            {
              type: 'label',
              id: 'title',
              text: 'Wide label',
              placement: { mode: 'absolute', x: 32, y: 40, width: 130, height: 30 },
            },
          ],
        },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const wide = structuredClone(bundle.files['screens/home.json']);
      findNodeInBundle(bundle, '/home/title')!.labelProps!.text = 'Narrow label';
      root.assets = root.assets.filter((asset) => asset !== 'screens/home.json');
      root.variants = [
        { when: '${expr(${env.widthPx} < 400)}', assets: ['screens/home.json'] },
        { when: '${expr(${env.widthPx} >= 400)}', assets: [wide] },
      ];
      await importFixture(page, bundle, meta);
      await page.getByTestId('left-tab-layers').click();
      const row = page.getByTestId('layer-row-/home/title');
      await row.click();
      const editor = page.getByTestId('inspector-input-label-text');
      const inspect = async () => (await rpc('inspect_screen', { targetPath: '/home/title' })).tree;
      expect(await editor.inputValue()).toBe('Wide label');
      await editor.fill('Wide manual edit');
      await editor.press('Enter');
      await expect.poll(async () => (await inspect()).labelProps.text).toBe('Wide manual edit');

      await row.click();
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await inspect()).placement.x).toBe(33);
      await row.getByTitle('隐藏节点').click();
      await expect.poll(async () => (await inspect()).commonProps.hidden).toBe(true);

      const resize = (width: number) => apply([{ op: 'set_canvas_spec', width, height: 480 }]);
      expect(await resize(320)).toMatchObject({ ok: true });
      expect(await inspect()).toMatchObject({
        labelProps: { text: 'Narrow label' },
        placement: { x: 32 },
      });
      expect((await inspect()).commonProps?.hidden).not.toBe(true);
      expect(await resize(480)).toMatchObject({ ok: true });
      expect(await inspect()).toMatchObject({
        labelProps: { text: 'Wide manual edit' },
        commonProps: { hidden: true },
      });
    },
  );

  browserTest(
    'blocks export when WASM resolves string and numeric bindings to the same store key',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [
            { type: 'slider', id: 'reading', bindings: { 'rangeProps.value': 'reading' } },
            {
              type: 'label',
              id: 'readout',
              bindings: { 'labelProps.text': '${constant.readingKey}' },
            },
            { type: 'slider', id: 'language', bindings: { 'rangeProps.value': 'zh_CN' } },
            {
              type: 'label',
              id: 'language_readout',
              bindings: { 'labelProps.text': '${env.language}' },
            },
          ],
        },
      ]);
      const constants = bundle.files['constants/default.json'] as { data: Record<string, unknown> };
      constants.data.readingKey = 'reading';
      await importFixture(page, bundle, meta);

      expect((await rpc('get_context')).bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodePath: '/home/readout', storeKey: 'reading' }),
          expect.objectContaining({ nodePath: '/home/language_readout', storeKey: 'zh_CN' }),
        ]),
      );
      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        ok: true,
        readyForDelivery: false,
        deliveryCheck: {
          aotBlockerCount: 2,
          aotBlockers: expect.arrayContaining([
            expect.objectContaining({
              nodePath: '/home/readout',
              message: expect.stringMatching(/E031.*"reading"/),
            }),
            expect.objectContaining({
              nodePath: '/home/language_readout',
              message: expect.stringMatching(/E031.*"zh_CN"/),
            }),
          ]),
        },
      });

      await page.getByTestId('btn-open-export').click();
      const languageWarning = page
        .getByTestId('export-warning-list')
        .locator('[data-testid^="export-warning-item-"]')
        .filter({ hasText: '变量 "zh_CN"' });
      await languageWarning.getByRole('button', { name: '拆分为文字键 (AOT)' }).click();
      await expect
        .poll(async () => (await rpc('get_context')).bindings)
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({ nodePath: '/home/language_readout', storeKey: 'zh_CN_text' }),
          ]),
        );
    },
  );

  browserTest(
    'blocks wide-canvas export for an E031 conflict in the shipped narrow variant',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [{ type: 'label', id: 'readout', bindings: { 'labelProps.text': 'wide_value' } }],
        },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const wideScreenPath = 'screens/home.json';
      root.assets = root.assets.filter((entry) => entry !== wideScreenPath);
      root.variants = [
        {
          when: '${expr(${env.widthPx} < 400)}',
          assets: [
            { type: 'constant', data: { compactKey: 'compact_value' } },
            {
              type: 'viewScreen',
              id: 'home',
              children: [
                { type: 'slider', id: 'input', bindings: { 'rangeProps.value': 'compact_value' } },
                {
                  type: 'label',
                  id: 'readout',
                  labelProps: { text: '0' },
                  bindings: { 'labelProps.text': '${constant.compactKey}' },
                },
              ],
            },
          ],
        },
        { when: '${expr(${env.widthPx} >= 400)}', assets: [wideScreenPath] },
      ];
      await importFixture(page, bundle, meta);

      const context = () => rpc('get_context');
      const wideBinding = { nodePath: '/home/readout', storeKey: 'wide_value' };
      expect(await context()).toMatchObject({
        project: { resolution: { width: 480 } },
        bindings: [wideBinding],
      });
      const exported = await rpc('export_project', { includeZipBase64: false });
      expect(exported).toMatchObject({
        ok: true,
        readyForDelivery: false,
        deliveryCheck: {
          aotBlockerCount: 1,
          aotBlockers: [
            {
              nodePath: '/home/readout',
              message: expect.stringMatching(/E031.*variant 1.*"compact_value"/),
            },
          ],
        },
      });
      expect(exported.deliveryCheck.aotBlockers[0]).not.toHaveProperty('fixKind');
      expect(await apply([{ op: 'auto_repair', fixes: ['aot_binding_conflicts'] }])).toMatchObject({
        ok: true,
        changed: false,
      });
      expect(await context()).toMatchObject({ bindings: [wideBinding] });
    },
  );

  browserTest.for(['inline', 'constant'])(
    'allows cross-source same-action routes in distinct variants and blocks same-source E060 %s routes',
    async (routeFormat, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        ...['wide_detail', 'tall_home', 'tall_detail'].map(
          (screenId): StudioAgentOp => ({
            op: 'upsert_screen',
            screenId,
            activate: false,
          }),
        ),
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
      delete bundle.files['flows/main.json'];
      if (routeFormat === 'constant') {
        manifest.assets.unshift(
          {
            type: 'constant',
            data: { action: 'open', destinations: { wide: 'wide_detail', tall: 'tall_detail' } },
          },
          {
            type: 'constant',
            data: {
              wideRoute: {
                action: '${constant.action}',
                from: ['home'],
                to: '${constant.destinations.wide}',
              },
              tallRoute: {
                action: '${constant.action}',
                from: ['tall_home'],
                to: '${constant.destinations.tall}',
              },
              conflictRoute: {
                action: '${constant.action}',
                from: ['home'],
                to: '${constant.destinations.tall}',
              },
            },
          },
        );
      }
      const flow = (id: 'wide' | 'tall', from: string, to: string) => ({
        type: 'screenFlow',
        id,
        initial: from,
        screens: [from, to],
        transitions:
          routeFormat === 'constant'
            ? [`\${constant.${id}Route}`]
            : [{ action: 'open', from: [from], to }],
      });
      manifest.variants = [
        { when: '${expr(${env.widthPx} >= 400)}', assets: [flow('wide', 'home', 'wide_detail')] },
        {
          when: '${expr(${env.heightPx} >= 400)}',
          assets: [flow('tall', 'tall_home', 'tall_detail')],
        },
      ];
      await importFixture(page, bundle, meta);
      const exportProject = () => rpc('export_project', { includeZipBase64: false });
      expect((await rpc('get_context')).flows.map(({ id }: JsonUiScreenFlow) => id)).toEqual([
        'wide',
        'tall',
      ]);
      // Cross-source same-action routes (`home` vs `tall_home`) are valid in emit_flow.py (no E060)
      expect(await exportProject()).toMatchObject({
        readyForDelivery: true,
        deliveryCheck: { aotBlockerCount: 0, aotBlockers: [] },
      });

      // Same-source (`home`) same-action (`open`) across two co-loadable variants (at widthPx >= 600)
      // imports cleanly at 480x480 and blocks export with E060
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [flow('wide', 'home', 'wide_detail')],
        },
        {
          when: '${expr(${env.widthPx} >= 600)}',
          assets: [
            {
              type: 'screenFlow',
              id: 'tall',
              initial: 'home',
              screens: ['home', 'tall_detail'],
              transitions:
                routeFormat === 'constant'
                  ? ['${constant.conflictRoute}']
                  : [{ action: 'open', from: ['home'], to: 'tall_detail' }],
            },
          ],
        },
      ];
      await importFixture(page, bundle, meta);
      expect(await exportProject()).toMatchObject({
        readyForDelivery: false,
        deliveryCheck: {
          aotBlockerCount: 1,
          aotBlockers: [
            { message: expect.stringMatching(/E060.*"open".*\/wide_detail.*\/tall_detail/) },
          ],
        },
      });
    },
  );

  browserTest.for(['get_context', 'inspect_screen'])(
    'omits the screenshot from %s when the screen switches during capture',
    async (method, ctx) => {
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const studio = await openStudio({
        beforeOpen: async (page) => {
          await page.exposeFunction('pauseWorkspaceCapture', () => {
            paused.resolve();
            return resume.promise;
          });
          await decorateWasmModule(
            page,
            `
            // The native pixel copy is synchronous. Pause the following cancellable
            // checkpoint, after the pixels were read but before the RPC reports them.
            const capture = module._studio_wasm_capture_rgba;
            module._studio_wasm_capture_rgba = (...args) => {
              const copied = capture(...args);
              if (globalThis.pauseNextWorkspaceCapture) {
                globalThis.pauseNextWorkspaceCapture = false;
                const schedule = window.setTimeout;
                window.setTimeout = (callback, delay, ...rest) => {
                  if (delay !== 0) return schedule(callback, delay, ...rest);
                  window.setTimeout = schedule;
                  return schedule(async () => {
                    await globalThis.pauseWorkspaceCapture();
                    callback(...rest);
                  }, 0);
                };
              }
              return copied;
            };
          `,
          );
        },
      });
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'home', style: { bgColor: '#9A2424' } },
          {
            op: 'upsert_screen',
            screenId: 'detail',
            style: { bgColor: '#243B9A' },
            activate: false,
          },
        ]),
      ).toMatchObject({ ok: true });

      const screenKey = method === 'get_context' ? 'activeScreenId' : 'screenId';
      const readWithScreenshot = () => rpc(method, { includeScreenshot: true });
      const before = await readWithScreenshot();
      expect(before).toMatchObject({
        [screenKey]: 'home',
        screenshotPngBase64: expect.any(String),
      });
      await page.evaluate(() => Reflect.set(globalThis, 'pauseNextWorkspaceCapture', true));
      const pending = readWithScreenshot();
      try {
        await Promise.race([
          paused.promise,
          pending.then(() => {
            throw new Error('Capture finished before the test pause');
          }),
        ]);
        await page.getByTestId('screen-tab-detail').click();
      } finally {
        resume.resolve();
      }
      const switched = await pending;
      expect(switched).toMatchObject({
        ok: true,
        [screenKey]: 'home',
        screenshotSkippedReason: expect.stringMatching(/workspace changed/i),
      });
      expect(switched).not.toHaveProperty('screenshotPngBase64');
      await expect.poll(readWithScreenshot).toMatchObject({
        [screenKey]: 'detail',
        screenshotPngBase64: expect.any(String),
      });
      expect((await readWithScreenshot()).screenshotPngBase64).not.toBe(before.screenshotPngBase64);
    },
  );

  browserTest(
    'uses the WASM-resolved store key when the manifest is statically resolvable',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [
            {
              type: 'label',
              id: 'temperature',
              text: '21',
              bindings: { 'labelProps.text': '${constant.bindingKey}' },
            },
          ],
        },
      ]);
      const constants = bundle.files['constants/default.json'] as { data: Record<string, unknown> };
      constants.data.bindingKey = 'temperature';
      await importFixture(page, bundle, meta);
      expect((await rpc('get_context')).bindings).toMatchObject([
        { nodePath: '/home/temperature', storeKey: 'temperature', defaultValue: '21' },
      ]);
      expect(
        await rpc('simulate_bindings', { values: { temperature: '25' }, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        pushedKeys: ['temperature'],
        appliedSimVariables: { temperature: '25' },
      });
    },
  );

  browserTest('edits a literal screen beside IDs resolved by constants and WASM', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc, apply } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    const root = bundle.files['root.json'] as TestManifest;
    const constants = bundle.files['constants/default.json'] as { data: Record<string, unknown> };
    constants.data.settingsId = 'settings';
    root.assets.push(
      { type: 'viewScreen', id: '${constant.settingsId}', children: [] },
      { type: 'viewScreen', id: '${env.language}', children: [] },
    );
    await importFixture(page, bundle, meta);
    expect((await rpc('get_context')).screens.map((screen: { id: string }) => screen.id)).toEqual([
      'home',
      'settings',
    ]);
    expect(
      await apply([{ op: 'patch_nodes', targets: ['/home'], style: { bgColor: '#7A2587' } }]),
    ).toMatchObject({ ok: true });
    expect((await rpc('inspect_screen', { targetPath: '/home' })).tree.style.bgColor).toBe(
      '#7A2587',
    );
    expect(await rpc('get_screenshot', { screenId: 'settings' })).toMatchObject({
      ok: true,
      screenId: 'settings',
    });
  });

  browserTest(
    'lists, inspects, and edits screens whose IDs were evaluated by WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'insert_nodes', nodes: [{ type: 'label', id: 'title', text: 'Original' }] },
      ]);
      const root = bundle.files['root.json'] as TestManifest;
      const screenId = '${expr("translated")}';
      const inlineId = '${constant.inlineId}';
      (bundle.files['screens/home.json'] as JsonUiScreenAsset).id = screenId;
      Object.assign(bundle.files['flows/main.json'] as JsonUiScreenFlow, {
        id: '${expr("main")}',
        initial: screenId,
        screens: [screenId, inlineId],
      });
      root.assets.push(
        { type: 'constant', data: { inlineId: '${expr("secondary")}' } },
        { type: 'viewScreen', id: inlineId, children: [] },
        { type: 'viewTemplate', id: '${expr("badge")}', node: { type: 'label' } },
      );
      await importFixture(page, bundle, meta);

      const context = await rpc('get_context');
      expect(context.screens).toMatchObject([
        { id: 'translated', filePath: 'screens/home.json' },
        { id: 'secondary', filePath: 'root.json' },
      ]);
      expect(context.templates).toMatchObject([{ id: 'badge' }]);
      expect(context.flows).toMatchObject([
        { id: 'main', initial: 'translated', screens: ['translated', 'secondary'] },
      ]);
      expect(
        (await rpc('inspect_screen', { screenId: 'translated', targetPath: '/translated/title' }))
          .tree,
      ).toMatchObject({
        id: 'title',
        labelProps: { text: 'Original' },
      });
      expect(
        await apply([
          { op: 'patch_nodes', targets: ['/translated/title'], text: 'Edited' },
          { op: 'patch_nodes', targets: ['/secondary'], style: { bgColor: '#123456' } },
        ]),
      ).toMatchObject({ ok: true });
      expect(
        (await rpc('inspect_screen', { screenId: 'translated', targetPath: '/translated/title' }))
          .tree.labelProps.text,
      ).toBe('Edited');
      expect((await rpc('inspect_screen', { screenId: 'secondary' })).tree.style.bgColor).toBe(
        '#123456',
      );
    },
  );

  browserTest(
    'lists WASM-expanded nested bindings and checks each dropdown instance range',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const constants = bundle.files['constants/default.json'] as { data: Record<string, unknown> };
      constants.data.extra = {
        type: 'label',
        id: 'runtime_label',
        bindings: { 'labelProps.text': 'nativeLabel' },
      };
      constants.data.options = ['One', 'Two', 'Three'];
      constants.data.dropdownDefaults = { options: ['One', 'Two'], selectedIndex: 0 };
      root.assets.push(
        {
          type: 'viewTemplate',
          id: 'dropdown',
          node: {
            type: 'dropdown',
            dropdownProps: '${constant.dropdownDefaults}',
          },
        },
        {
          type: 'viewTemplate',
          id: 'form',
          node: {
            type: 'container',
            layout: { type: 'none' },
            placement: { mode: 'absolute', x: 12, y: 12, width: 250, height: 190 },
            children: [
              {
                type: 'templateRef',
                id: 'custom',
                templateId: 'dropdown',
                overrides: {
                  '.': {
                    placement: { mode: 'absolute', x: 12, y: 65, width: 120, height: 32 },
                    dropdownProps: { options: '${constant.options}' },
                    bindings: { 'dropdownProps.selectedIndex': 'customIndex' },
                  },
                },
              },
              '${constant.extra}',
            ],
          },
        },
      );
      const home = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      home.layout = { type: 'none' };
      home.children = [
        { type: 'templateRef', id: 'form', templateId: 'form' },
        {
          type: 'templateRef',
          id: 'default',
          templateId: 'dropdown',
          overrides: {
            '.': {
              placement: { mode: 'absolute', x: 12, y: 235, width: 120, height: 32 },
              bindings: { 'dropdownProps.selectedIndex': 'defaultIndex' },
            },
          },
        },
      ];
      await importFixture(page, bundle, meta);
      const { bindings } = await rpc('get_context');
      expect(bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodePath: '/home/form/custom',
            storeKey: 'customIndex',
            defaultValue: '0',
          }),
          expect.objectContaining({
            nodePath: '/home/form/runtime_label',
            storeKey: 'nativeLabel',
          }),
        ]),
      );
      const push = (values: Record<string, string | number>) =>
        rpc('simulate_bindings', { values, includeScreenshot: false });
      expect(await push({ defaultIndex: 2, customIndex: 3 })).toMatchObject({
        ok: false,
        pushedKeys: [],
        appliedSimVariables: {},
        failedBindings: [
          { nodePath: '/home/default', error: expect.stringContaining('0..1') },
          { nodePath: '/home/form/custom', error: expect.stringContaining('0..2') },
        ],
      });
      expect(await push({ defaultIndex: 1, customIndex: 2, nativeLabel: 'Loaded' })).toMatchObject({
        ok: true,
        pushedKeys: ['defaultIndex', 'customIndex', 'nativeLabel'],
        appliedSimVariables: { defaultIndex: '1', customIndex: '2', nativeLabel: 'Loaded' },
      });
    },
  );

  browserTest(
    'returns native binding parse failures and accepts a subsequent valid push',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            nodes: [
              {
                type: 'slider',
                id: 'level',
                bindings: {
                  'rangeProps.min': 'min',
                  'rangeProps.max': 'max',
                  'style.bgGradientDirection': 'direction',
                  'style.bgColor': 'color',
                  'commonProps.clickable': 'clickable',
                },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const push = (values: Record<string, string | boolean>) =>
        rpc('simulate_bindings', { values, includeScreenshot: false });
      const invalid = await push({
        min: '2.5',
        max: 'lots',
        direction: 'diagonal',
        color: '${color.}',
        clickable: 'maybe',
      });
      expect(invalid).toMatchObject({ ok: false, pushedKeys: [], appliedSimVariables: {} });
      expect(invalid.failedBindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            storeKey: 'min',
            error: expect.stringContaining('expected integer'),
          }),
          expect.objectContaining({
            storeKey: 'max',
            error: expect.stringContaining('expected integer'),
          }),
          expect.objectContaining({
            storeKey: 'direction',
            error: expect.stringContaining('invalid style.bgGradientDirection'),
          }),
          expect.objectContaining({
            storeKey: 'color',
            error: expect.stringContaining('Invalid color reference'),
          }),
          expect.objectContaining({
            storeKey: 'clickable',
            error: expect.stringContaining("expected 'true' or 'false'"),
          }),
        ]),
      );
      expect(
        await push({
          min: '2',
          max: '50',
          direction: 'horizontal',
          color: '#117799',
          clickable: true,
        }),
      ).toMatchObject({
        ok: true,
        pushedKeys: ['min', 'max', 'direction', 'color', 'clickable'],
      });
    },
  );

  browserTest(
    'rejects shared integer and boolean payloads before any simulated writes',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            nodes: [
              { type: 'switch', id: 'peer', bindings: { 'toggleProps.checked': 'level' } },
              {
                type: 'slider',
                id: 'level',
                rangeProps: { min: 0, max: 100, value: 70 },
                bindings: {
                  'rangeProps.value': 'level',
                  'commonProps.disabled': 'level',
                  'rangeProps.min': 'baseline',
                  'commonProps.clickable': 'baseline',
                },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const before = await rpc('get_screenshot');
      const result = await rpc('simulate_bindings', { values: { level: 1, baseline: 1 } });
      expect(result).toMatchObject({
        ok: false,
        pushedKeys: [],
        appliedSimVariables: {},
        screenshotPngBase64: before.screenshotPngBase64,
        failedBindings: [
          {
            storeKey: 'level',
            nodePath: '/home/level',
            error: expect.stringMatching(/incompatible string payloads/),
          },
          {
            storeKey: 'baseline',
            nodePath: '/home/level',
            error: expect.stringMatching(/incompatible string payloads/),
          },
        ],
      });

      expect(
        await apply([
          {
            op: 'patch_nodes',
            targets: ['/home/level'],
            bindings: { 'commonProps.disabled': 'disabled' },
          },
        ]),
      ).toMatchObject({ ok: true });
      expect(
        await rpc('simulate_bindings', { values: { level: 1 }, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        pushedKeys: ['level'],
        appliedSimVariables: { level: '1' },
      });
    },
  );

  browserTest(
    'preflights initial button states on the active and unmounted screens',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const button = (id: string, x: number) => ({
        type: 'button',
        id,
        style: { bgColor: '#0DA68D' },
        placement: { mode: 'absolute' as const, x, y: 20, width: 70, height: 28 },
      });
      const transparent = { disabled: { opacity: 0 } };
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_tokens',
          styles: { 'fixture.disable': { stateStyles: transparent } },
        },
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          children: [
            {
              ...button('named_disabled', 20),
              commonProps: { disabled: true },
              styleRefs: ['fixture.disable'],
            },
            {
              ...button('enabled', 110),
              styleRefs: ['fixture.disable'],
              stateStyles: { pressed: { opacity: 0 } },
            },
            {
              ...button('override', 200),
              commonProps: { disabled: true },
              styleRefs: ['fixture.disable'],
              stateStyles: { disabled: { opacity: 255 } },
            },
          ],
        },
        {
          op: 'upsert_screen',
          screenId: 'other',
          activate: false,
          mountMode: 'dynamic',
          layout: 'none',
          children: [
            {
              ...button('inline_disabled', 20),
              commonProps: { disabled: true },
              stateStyles: transparent,
            },
          ],
        },
      ]);
      await importFixture(page, bundle, meta);
      const result = await rpc('export_project', { includeZipBase64: false });
      expect(result).toMatchObject({
        readyForDelivery: false,
        deliveryCheck: { styleResolutionVerified: true },
      });
      expect(
        result.deliveryCheck.visualWarnings
          .filter(({ code }: { code: string }) => code === 'button_no_visible_chrome')
          .map(({ nodePath }: { nodePath: string }) => nodePath)
          .sort(),
      ).toEqual(['/home/named_disabled', '/other/inline_disabled']);
    },
  );

  browserTest('checks button visibility using the WASM parser style properties', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc } = studio;
    const button = (id: string, x: number, style: JsonUiNode['style']) => ({
      type: 'button',
      id,
      style,
      styleRefs: ['fixture.button'],
      placement: { mode: 'absolute' as const, x, y: 20, width: 70, height: 28 },
    });
    const { bundle, meta } = createFixture([
      blankHome,
      {
        op: 'upsert_screen',
        screenId: 'home',
        layout: 'none',
        children: [
          button('overall', 16, { opacity: 0, borderWidth: 2 }),
          button('fill', 100, { bgOpa: 0 }),
          {
            ...button('border', 184, { borderWidth: 2, borderOpa: 0 }),
            styleRefs: ['fixture.stroke'],
          },
          { ...button('empty', 268, {}), styleRefs: ['fixture.empty'] },
          button('gradient_without_fill', 352, {
            bgColor: '',
            bgGradientColor: '#007799',
            bgGradientDirection: 'vertical',
            borderWidth: 0,
          }),
          {
            ...button('gradient_with_border', 16, {
              bgColor: '',
              bgGradientColor: '#007799',
              borderWidth: 2,
            }),
            placement: { mode: 'absolute', x: 16, y: 64, width: 70, height: 28 },
          },
        ],
      },
    ]);
    (bundle.files['root.json'] as TestManifest).assets.unshift({
      type: 'styleSet',
      styles: {
        'fixture.button': { bgColor: '#0DA68D', bgOpa: 0 },
        'fixture.stroke': { borderWidth: 2, borderColor: '#FFFFFF', borderOpa: 0 },
        'fixture.empty': { radius: 4 },
      },
    });
    await importFixture(page, bundle, meta);
    const result = await rpc('export_project', { includeZipBase64: false });
    expect(result).toMatchObject({
      readyForDelivery: false,
      deliveryCheck: { styleResolutionVerified: true },
    });
    expect(
      result.deliveryCheck.visualWarnings.map(
        ({ nodePath, code }: { nodePath: string; code: string }) => [nodePath, code],
      ),
    ).toEqual([
      ['/home/overall', 'button_no_visible_chrome'],
      ['/home/empty', 'button_no_visible_chrome'],
      ['/home/gradient_without_fill', 'button_no_visible_chrome'],
    ]);
  });

  browserTest(
    'matches WASM pixels and blocks delivery for a gradient with no base fill',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          style: { bgColor: '#1A2530', padding: 0 },
          children: [
            {
              type: 'button',
              id: 'gradient_only',
              styleRefs: ['fixture.gradient'],
              placement: { mode: 'absolute', x: 20, y: 20, width: 100, height: 60 },
            },
            {
              type: 'button',
              id: 'filled_gradient',
              styleRefs: ['fixture.base', 'fixture.gradient'],
              placement: { mode: 'absolute', x: 160, y: 20, width: 100, height: 60 },
            },
          ],
        },
      ]);
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'styleSet',
        styles: {
          'fixture.gradient': { bgGradientColor: '#00BBAA', bgGradientDirection: 'vertical' },
          'fixture.base': { bgColor: '#CC8844' },
        },
      });
      await importFixture(page, bundle, meta);
      await expect
        .poll(
          async () => {
            const { screenshotPngBase64 } = await rpc('get_screenshot');
            return page.evaluate(async (png: string) => {
              const image = new Image();
              image.src = `data:image/png;base64,${png}`;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              const ctx = canvas.getContext('2d')!;
              ctx.drawImage(image, 0, 0);
              const [inside, background, filled] = [70, 140, 210].map((x) =>
                ctx.getImageData(x, 50, 1, 1).data.toString(),
              );
              return {
                gradientOnlyIsTransparent: inside === background,
                baseColorIsVisible: filled !== background,
              };
            }, screenshotPngBase64);
          },
          { timeout: 8000 },
        )
        .toEqual({ gradientOnlyIsTransparent: true, baseColorIsVisible: true });

      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        readyForDelivery: false,
        deliveryCheck: {
          styleResolutionVerified: true,
          visualWarnings: [{ code: 'button_no_visible_chrome', nodePath: '/home/gradient_only' }],
        },
      });
    },
  );

  browserTest(
    'uses active inline screen and template geometry for inspection, screenshots and export',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const homeFile = 'screens/home.json';
      const list = (scrollable: boolean) => ({
        type: 'viewTemplate',
        id: 'list',
        node: {
          type: 'container',
          commonProps: { scrollable },
          layout: { type: 'none' },
          placement: { mode: 'absolute', x: 10, y: 10, width: 160, height: 65 },
          children: [
            {
              type: 'label',
              id: 'last',
              placement: { mode: 'absolute', x: 5, y: 90, width: 90, height: 25 },
              labelProps: { text: 'Last row' },
            },
          ],
        },
      });
      root.assets = root.assets.map((asset) =>
        asset === homeFile
          ? {
              type: 'viewScreen',
              id: 'home',
              layout: { type: 'none' },
              children: [{ type: 'templateRef', templateId: 'list', id: 'list' }],
            }
          : asset,
      );
      delete bundle.files[homeFile];
      root.variants = [
        { when: '${expr(${env.widthPx} >= 400)}', assets: [list(true)] },
        { when: '${expr(${env.widthPx} < 400)}', assets: [list(false)] },
      ];
      await importFixture(page, bundle, meta);
      const readGeometry = async () => {
        const inspection = await rpc('inspect_screen');
        const screenshot = await rpc('get_screenshot');
        const exported = await rpc('export_project', { includeZipBase64: false });
        expect(screenshot.geometryHealth).toEqual(inspection.geometryHealth);
        expect(exported.deliveryCheck.geometryHealth).toEqual(inspection.geometryHealth);
        return exported;
      };
      const wide = await readGeometry();
      expect(wide).toMatchObject({
        readyForDelivery: true,
        deliveryCheck: { geometryHealth: { parentClipped: [] } },
      });
      expect(await apply([{ op: 'set_canvas_spec', width: 320, height: 480 }])).toMatchObject({
        ok: true,
      });
      expect(await readGeometry()).toMatchObject({
        readyForDelivery: false,
        deliveryCheck: {
          geometryHealth: { parentClipped: [expect.objectContaining({ path: '/home/list/last' })] },
        },
      });
    },
  );

  browserTest(
    'rolls an Agent reset back to the saved workspace on a backup quota error',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      expect(
        await apply([
          { ...blankHome, projectName: 'Keep this project' },
          { op: 'insert_nodes', nodes: [{ type: 'label', id: 'keep', text: 'Keep me' }] },
        ]),
      ).toMatchObject({ ok: true });
      const before = await rpc('get_context');
      const savedWorkspace = () =>
        page.evaluate(() => localStorage.getItem('brookesia_ui_studio_workspace_v1'));
      await expect.poll(savedWorkspace).toContain('Keep me');
      const saved = await savedWorkspace();
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === 'brookesia_ui_studio_backup_v1') {
            throw new DOMException('Backup storage quota exceeded', 'QuotaExceededError');
          }
          write.call(this, key, value);
        };
      });

      expect(
        await apply([
          { ...blankHome, width: 320, initialScreenId: 'replacement', projectName: 'Replacement' },
        ]),
      ).toMatchObject({
        ok: false,
        rolledBack: true,
        stage: 'backup_failed',
        error: expect.stringContaining('Backup storage quota exceeded'),
        hint: expect.stringMatching(/export a ZIP backup/i),
      });
      expect(await rpc('get_context')).toMatchObject({
        project: before.project,
        activeScreenId: 'home',
        selectedPaths: before.selectedPaths,
        history: before.history,
      });
      expect(await rpc('inspect_screen', { targetPath: '/home/keep' })).toMatchObject({
        tree: { labelProps: { text: 'Keep me' }, lvglBox: { width: expect.any(Number) } },
      });
      expect(await savedWorkspace()).toBe(saved);
    },
  );

  browserTest(
    'uses the loaded screen and template bindings when a condition needs WASM evaluation',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const assets = (key: string) => [
        {
          type: 'viewTemplate',
          id: 'status_label',
          node: { type: 'label', labelProps: { text: key }, bindings: { 'labelProps.text': key } },
        },
        {
          type: 'viewScreen',
          id: 'status',
          children: [
            { type: 'templateRef', id: 'readout', templateId: 'status_label' },
            { type: 'label', id: 'direct', bindings: { 'labelProps.text': `${key}_direct` } },
          ],
        },
      ];
      manifest.variants = [
        { when: '${expr(${env.widthPx} < 400 && "界" > "a")}', assets: assets('compact') },
        { when: '${expr(${env.widthPx} >= 400 && "界" > "a")}', assets: assets('wide') },
      ];
      await importFixture(page, bundle, meta);

      expect((await rpc('get_context')).bindings).toMatchObject([
        { nodePath: '/status/readout', storeKey: 'wide', defaultValue: 'wide' },
        { nodePath: '/status/direct', storeKey: 'wide_direct' },
      ]);
      expect(
        await rpc('simulate_bindings', {
          screenId: 'status',
          values: { wide: '37', wide_direct: '38' },
        }),
      ).toMatchObject({
        ok: true,
        pushedKeys: ['wide', 'wide_direct'],
      });
      expect(await rpc('simulate_bindings', { values: { compact: '17' } })).toMatchObject({
        ok: false,
        failedBindings: [{ storeKey: 'compact', error: expect.stringMatching(/not bound/) }],
      });
    },
  );

  browserTest(
    'mounts a new variant screen after a canvas resize without an explicit target',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter(
        (entry) => entry !== 'screens/home.json' && entry !== 'flows/main.json',
      );
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} + 1 >= 400)}',
          assets: ['screens/home.json', 'flows/main.json'],
        },
        {
          when: '${expr(${env.widthPx} + 1 < 400)}',
          assets: [{ type: 'viewScreen', id: 'narrow', children: [] }],
        },
      ];
      await importFixture(page, bundle, meta);
      expect((await rpc('get_context')).activeScreenId).toBe('home');
      const resize: StudioAgentOp = { op: 'set_canvas_spec', width: 320, height: 480, density: 2 };
      expect(
        await rpc('apply_ops', { activeScreenId: 'home', ops: [resize], includeScreenshot: false }),
      ).toMatchObject({
        ok: false,
        stage: 'lvgl_wasm_validation',
        rolledBack: true,
      });
      expect(await apply([resize])).toMatchObject({
        ok: true,
        activeScreenId: 'narrow',
        selectedPaths: ['/narrow'],
      });
      expect(await rpc('get_context')).toMatchObject({
        project: { kernelStatus: 'ready', resolution: { width: 320, density: 2 } },
        activeScreenId: 'narrow',
        selectedPaths: ['/narrow'],
      });
      expect(await rpc('inspect_screen', { targetPath: '/narrow' })).toMatchObject({
        tree: { lvglBox: { width: 320 } },
      });
      await page.getByTestId('layer-row-/narrow').waitFor();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const saved = localStorage.getItem('brookesia_ui_studio_workspace_v1');
            return saved && JSON.parse(saved).activeScreenId;
          }),
        )
        .toBe('narrow');
      await page.reload();
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
      await page.getByTestId('layer-row-/narrow').waitFor();
      expect(
        await page.locator('#canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).width),
      ).toBe(320);
    },
  );

  browserTest(
    'reports live overflow, clipping and overlap while export checks authored defaults',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: { type: 'none' },
            style: { padding: 0 },
            children: [
              {
                type: 'container',
                id: 'peer',
                placement: { mode: 'absolute', x: 450, y: 20, width: 24, height: 40 },
              },
              {
                type: 'container',
                id: 'revealed',
                commonProps: { hidden: true },
                bindings: { 'commonProps.hidden': 'hide_panel' },
                placement: { mode: 'absolute', x: 450, y: 20, width: 80, height: 40 },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const report = () => rpc('export_project', { includeZipBase64: false });
      const clearGeometry = { canvasOutOfBounds: [], parentClipped: [], siblingOverlaps: [] };
      const defaultDelivery = {
        geometryCheckCompleted: true,
        readyForDelivery: true,
        deliveryCheck: { geometryHealth: clearGeometry },
      };
      expect(await report()).toMatchObject(defaultDelivery);

      expect(
        await rpc('simulate_bindings', { values: { hide_panel: false }, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        pushedKeys: ['hide_panel'],
      });
      expect(await rpc('get_screenshot')).toMatchObject({
        geometryHealth: {
          canvasOutOfBounds: [expect.objectContaining({ path: '/home/revealed' })],
          parentClipped: [expect.objectContaining({ path: '/home/revealed', overflowRight: 50 })],
          siblingOverlaps: [
            expect.objectContaining({ pathA: '/home/peer', pathB: '/home/revealed' }),
          ],
        },
      });
      expect(await report()).toMatchObject(defaultDelivery);
      await rpc('simulate_bindings', { values: { hide_panel: true }, includeScreenshot: false });
      expect(await rpc('get_screenshot')).toMatchObject({ geometryHealth: clearGeometry });
      expect(await report()).toMatchObject(defaultDelivery);
    },
  );

  browserTest('reports clipping when a simulated binding disables live scrolling', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { rpc, apply } = studio;
    const child = '/home/viewport/overflow';
    expect(
      await apply([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'home',
          layout: 'none',
          style: { padding: 0 },
          children: [
            {
              type: 'container',
              id: 'viewport',
              commonProps: { scrollable: true },
              bindings: { 'commonProps.scrollable': 'can_scroll' },
              placement: { mode: 'absolute', x: 30, y: 30, width: 100, height: 80 },
              style: { padding: 0 },
              children: [
                {
                  type: 'container',
                  id: 'overflow',
                  placement: { mode: 'absolute', x: 0, y: 60, width: 90, height: 60 },
                },
              ],
            },
          ],
        },
      ]),
    ).toMatchObject({ ok: true });
    const push = (value: boolean) =>
      rpc('simulate_bindings', {
        values: { can_scroll: value },
        includeScreenshot: false,
      });
    const reachable = { geometryHealth: { parentClipped: [] } };
    expect(await rpc('get_screenshot')).toMatchObject(reachable);
    expect(await push(false)).toMatchObject({
      ok: true,
      pushedKeys: ['can_scroll'],
      geometryHealth: { parentClipped: [{ path: child, overflowBottom: 40 }] },
    });
    expect(await push(true)).toMatchObject({ ok: true, ...reachable });
    expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
      deliveryCheck: reachable,
    });
  });

  browserTest('uses the Studio mount path for the Hub and the copied MCP URL', async (ctx) => {
    const studio = await openStudio({ mountPath: '/studio/' });
    if (!studio) return ctx.skip();
    const { page, rpc, url, mountedRequests } = studio;
    expect((await fetch(new URL('/__studio_agent/config', url))).status).toBe(404);
    expect(mountedRequests).toEqual(
      expect.arrayContaining(['/studio/__studio_agent/config', '/studio/__studio_agent/ws']),
    );
    expect(await rpc('get_context')).toMatchObject({ ok: true });

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByTestId('btn-agent-popover').click();
    await page.getByTestId('btn-copy-mcp-url').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    const copiedUrl = new URL(copied);
    expect(copiedUrl.origin).toBe(url.origin);
    expect(copiedUrl.pathname).toBe('/studio/mcp');
    expect(copiedUrl.searchParams.get('code')).toMatch(/^[A-Z0-9]{6}$/);
  });

  browserTest('reports completed undo when its optional PNG encoding throws', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, apply, rpc, post } = studio;
    expect(await apply([{ op: 'set_canvas_spec', projectName: 'Name before undo' }])).toMatchObject({
      ok: true, changed: true,
    });
    const before = await rpc('get_context');
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toDataURL = () => {
        throw new Error('PNG encoding unavailable');
      };
    });
    const reply = await post('/__studio_agent/rpc', {
      method: 'undo_redo',
      params: { action: 'undo', includeScreenshot: true },
    });
    expect((await rpc('get_context')).history.index).toBe(before.history.index - 1);
    expect(reply).toMatchObject({
      ok: true,
      result: { ok: true, completedSteps: 1, screenshotWarning: expect.stringMatching(/PNG/) },
    });
  });

  browserTest('keeps cancelled multi-step undo and redo atomic during a WASM boot', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, post, rpc, apply } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    await importFixture(page, bundle, meta);
    expect(await apply([{ op: 'set_canvas_spec', width: 320, height: 480 }])).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(
      await apply([{ op: 'patch_nodes', targets: ['/home'], style: { bgColor: '#563788' } }]),
    ).toMatchObject({ ok: true, changed: true });

    for (const [action, index, width] of [
      ['undo', 2, 320],
      ['redo', 0, 480],
    ] as const) {
      const before = await rpc('get_context');
      expect(before).toMatchObject({
        history: { index },
        project: { resolution: { width } },
      });
      const canvas = await page.locator('#canvas').elementHandle();
      const boot = await pauseNextWasmBoot(page);
      const cancelKey = `paused-history-${action}`;
      const pending = post('/__studio_agent/rpc', {
        method: 'undo_redo',
        params: { action, steps: 2, includeScreenshot: false },
        cancelKey,
      });
      await boot.requested;
      try {
        expect(await canvas!.evaluate((element) => (element as HTMLCanvasElement).width)).toBe(
          width,
        );
        expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
          ok: true,
          cancelled: 1,
        });
      } finally {
        boot.resume();
      }
      expect(await pending).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
      const after = await rpc('get_context');
      expect(after.history).toEqual(before.history);
      expect(after.project).toEqual(before.project);
      expect(after.selectedPaths).toEqual(before.selectedPaths);
      expect(
        await canvas!.evaluate((element) => element === document.getElementById('canvas')),
      ).toBe(true);
      expect(await rpc('undo_redo', { action, steps: 2, includeScreenshot: false })).toMatchObject({
        ok: true,
        completedSteps: 2,
      });
    }
  });

  browserTest(
    'uses the same inline binding catalog for context, inspection and simulation',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const boundScreen = (id: string, storeKey: string, text: string): JsonUiScreenAsset => ({
        type: 'viewScreen',
        id,
        children: [
          {
            type: 'label',
            id: 'reading',
            labelProps: { text },
            bindings: { 'labelProps.text': storeKey },
          },
        ],
      });
      manifest.assets.push(boundScreen('weather', 'temperature', '21'));
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} + 1 >= 401)}',
          assets: [boundScreen('detail', 'wide_reading', '480')],
        },
        {
          when: '${expr(${env.widthPx} + 1 < 401)}',
          assets: [boundScreen('detail', 'narrow_reading', '320')],
        },
      ];
      await importFixture(page, bundle, meta);

      const assertBindings = async (detailKey: string, inactiveKey: string) => {
        const weather = await rpc('inspect_screen', { screenId: 'weather' });
        const detail = await rpc('inspect_screen', { screenId: 'detail' });
        const context = await rpc('get_context');
        expect(weather.bindings.map((entry: { storeKey: string }) => entry.storeKey)).toEqual([
          'temperature',
        ]);
        expect(detail.bindings.map((entry: { storeKey: string }) => entry.storeKey)).toEqual([
          detailKey,
        ]);
        expect(context.bindings).toEqual([...weather.bindings, ...detail.bindings]);
        expect(
          await rpc('simulate_bindings', { screenId: 'weather', values: { temperature: '26' } }),
        ).toMatchObject({ ok: true, pushedKeys: ['temperature'] });
        expect(
          await rpc('simulate_bindings', { screenId: 'detail', values: { [detailKey]: '32' } }),
        ).toMatchObject({ ok: true, pushedKeys: [detailKey] });
        expect(await rpc('simulate_bindings', { values: { [inactiveKey]: '0' } })).toMatchObject({
          ok: false,
          pushedKeys: [],
          failedBindings: [{ storeKey: inactiveKey, error: expect.stringMatching(/not bound/) }],
        });
      };
      await assertBindings('wide_reading', 'narrow_reading');
      expect(await apply([{ op: 'set_canvas_spec', width: 320, height: 480 }])).toMatchObject({
        ok: true,
        changed: true,
      });
      await assertBindings('narrow_reading', 'wide_reading');
    },
  );

  browserTest(
    'validates updating an inline flow, wiring to an inline screen and deleting a solo flow in WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Next' }] },
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const mainPath = 'flows/main.json';
      manifest.assets = manifest.assets.map((entry) =>
        entry === mainPath ? bundle.files[mainPath] : entry,
      );
      delete bundle.files[mainPath];
      const retiredPath = 'screens/retired.json';
      const retiredFlowPath = 'flows/retired.json';
      bundle.files[retiredPath] = { type: 'viewScreen', id: 'retired', children: [] };
      bundle.files[retiredFlowPath] = {
        type: 'screenFlow',
        id: 'retired',
        initial: 'retired',
        screens: ['retired'],
        transitions: [],
      };
      manifest.assets.push(
        { type: 'viewScreen', id: 'inline_target', children: [] },
        retiredPath,
        retiredFlowPath,
      );
      await importFixture(page, bundle, meta);
      expect(
        await apply([
          { op: 'upsert_screen', screenId: 'new_screen', activate: false },
          { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'inline_target' },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      expect((await rpc('get_context')).flows[0]).toMatchObject({
        screens: ['home', 'inline_target', 'new_screen'],
        transitions: [{ from: ['home'], to: 'inline_target' }],
      });
      expect(await apply([{ op: 'delete_screen', screenId: 'retired' }])).toMatchObject({
        ok: true,
        changed: true,
      });
      expect((await rpc('get_context')).flows.map((flow: JsonUiScreenFlow) => flow.id)).toEqual([
        'main',
      ]);
    },
  );

  browserTest('loads the other resolution after wiring a variant-only target', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc, apply } = studio;
    const { bundle, meta } = createFixture([
      blankHome,
      { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Next' }] },
    ]);
    const flowPath = 'flows/main.json';
    const narrowPath = 'flows/narrow.json';
    bundle.files[narrowPath] = structuredClone(bundle.files[flowPath]);
    const manifest = bundle.files['root.json'] as TestManifest;
    manifest.assets = manifest.assets.filter((asset) => asset !== flowPath);
    manifest.variants = [
      {
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'viewScreen', id: 'wide_target', children: [] }, flowPath],
      },
      { when: '${expr(${env.widthPx} < 400)}', assets: [narrowPath] },
    ];
    await importFixture(page, bundle, meta);

    expect(
      await apply([{ op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'wide_target' }]),
    ).toMatchObject({ ok: true, changed: true });
    expect((await rpc('get_context')).flows[0]).toMatchObject({
      screens: ['home', 'wide_target'],
      transitions: [{ from: ['home'], to: 'wide_target' }],
    });
    expect(await apply([{ op: 'set_canvas_spec', width: 320, height: 480 }])).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await rpc('get_context')).toMatchObject({
      project: { kernelStatus: 'ready', resolution: { width: 320 } },
      flows: [{ id: 'main', screens: ['home'], transitions: [] }],
    });
  });

  for (const sharedScreen of [false, true]) {
    browserTest(
      `keeps both variant flows working after an action rename (shared screen: ${sharedScreen})`,
      async (ctx) => {
        const studio = await openStudio();
        if (!studio) return ctx.skip();
        const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
        const { bundle, meta } = createFixture([
          blankHome,
          { op: 'upsert_screen', screenId: 'details', activate: false },
          { op: 'insert_nodes', nodes: [{ type: 'button', id: 'launch', text: 'Open' }] },
          {
            op: 'wire_flow',
            sourcePath: '/home/launch',
            targetScreenId: 'details',
            action: 'open',
          },
        ]);
        const manifest = bundle.files['root.json'] as TestManifest;
        const flowFile = 'flows/main.json';
        const homeFile = 'screens/home.json';
        manifest.assets = manifest.assets.filter(
          (asset) => asset !== flowFile && (sharedScreen || asset !== homeFile),
        );
        manifest.variants = [
          {
            when: '${expr(${env.widthPx} >= 400)}',
            assets: sharedScreen ? [flowFile] : [homeFile, flowFile],
          },
          {
            when: '${expr(${env.widthPx} < 400)}',
            assets: sharedScreen
              ? [structuredClone(bundle.files[flowFile])]
              : [structuredClone(bundle.files[homeFile]), structuredClone(bundle.files[flowFile])],
          },
        ];
        await importFixture(page, bundle, meta);
        expect(
          await apply([
            {
              op: 'patch_nodes',
              targets: ['/home/launch'],
              events: [{ type: 'clicked', action: 'renamed' }],
            },
          ]),
        ).toMatchObject({ ok: true });

        const checkNavigation = async (action: string) => {
          expect((await rpc('get_context')).flows).toMatchObject([
            { transitions: [{ from: ['home'], action, to: 'details' }] },
          ]);
          await page.getByTestId('btn-mode-interactive').click();
          await waitForLiveScreen('home');
          await clickWidget('/home/launch');
          await waitForLiveScreen('details');
        };
        await checkNavigation('renamed');
        await page.getByTestId('btn-mode-design').click();
        expect(await apply([{ op: 'set_canvas_spec', width: 320, height: 480 }])).toMatchObject({
          ok: true,
        });
        await checkNavigation(sharedScreen ? 'renamed' : 'open');
      },
    );
  }

  browserTest('restores manual undo and redo when the WASM download fails', async (ctx) => {
    const studio = await openStudio({ blockWasm: true });
    if (!studio) return ctx.skip();
    const { page, rpc } = studio;
    const before = await rpc('get_context');
    const targetPath = `/${before.activeScreenId}`;
    const inspect = async () => (await rpc('inspect_screen', { targetPath })).tree.style.bgColor;
    const originalColor = await inspect();
    await page.getByTestId(`layer-row-${targetPath}`).click();
    await page.getByTestId('inspector-mode-pro').click();
    const color = page.getByTestId('inspector-style-bgColor');
    await color.fill('#284675');
    await color.press('Tab');
    await expect.poll(inspect).toBe('#284675');

    const agentUndo = await rpc('undo_redo', { action: 'undo', includeScreenshot: false });
    expect(agentUndo).toMatchObject({
      ok: false,
      error: expect.stringMatching(/WASM kernel is not ready/),
    });
    expect(await inspect()).toBe('#284675');
    await page.getByTestId('btn-undo').click();
    await expect.poll(inspect).toBe(originalColor);
    expect((await rpc('get_context')).history.index).toBe(before.history.index);
    await page.getByTestId('btn-redo').click();
    await expect.poll(inspect).toBe('#284675');
    expect((await rpc('get_context')).history.index).toBe(before.history.index + 1);
  });

  browserTest(
    'recovers the working kernel and history when undoing a resize fails to boot',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      expect(await apply([{ ...blankHome, projectName: 'Before resize' }])).toMatchObject({
        ok: true,
      });
      expect(
        await apply([
          {
            op: 'upsert_screen',
            screenId: 'working',
            children: [{ type: 'label', id: 'title', text: 'Working' }],
          },
          {
            op: 'set_canvas_spec',
            width: 432,
            height: 460,
            density: 1.5,
            projectName: 'Working size',
          },
          { op: 'patch_nodes', targets: ['/working/title'], text: 'Select me' },
        ]),
      ).toMatchObject({ ok: true });
      const working = await rpc('get_context');
      const originalCanvas = await page.locator('#canvas').elementHandle();
      await failNextWasmBoot(page);
      await page.getByTestId('btn-undo').click();
      await page
        .getByTestId('studio-statusbar')
        .locator('.metric-warn')
        .filter({ hasText: /wasm|fetch/i })
        .waitFor();

      await expect
        .poll(() => rpc('get_context'), { timeout: 10000 })
        .toMatchObject({
          project: {
            projectName: 'Working size',
            kernelStatus: 'ready',
            resolution: { width: 432, height: 460, density: 1.5 },
          },
          activeScreenId: 'working',
          selectedPaths: working.selectedPaths,
          history: working.history,
        });
      expect(
        await page.locator('#canvas').evaluate((canvas) => (canvas as HTMLCanvasElement).width),
      ).toBe(432);
      expect(
        await originalCanvas.evaluate((canvas) => canvas === document.getElementById('canvas')),
      ).toBe(true);
      expect(await rpc('inspect_screen', { targetPath: '/working/title' })).toMatchObject({
        tree: { labelProps: { text: 'Select me' }, lvglBox: { width: expect.any(Number) } },
      });
      expect(await page.getByTestId('btn-redo').isEnabled()).toBe(false);

      await page.getByTestId('btn-undo').click();
      await expect
        .poll(() => rpc('get_context'), { timeout: 10000 })
        .toMatchObject({
          project: {
            projectName: 'Before resize',
            kernelStatus: 'ready',
            resolution: { width: 480 },
          },
          activeScreenId: 'home',
          history: { index: working.history.index - 1, canRedo: true },
        });
    },
  );

  browserTest(
    'captures the Agent screen while Overview generates thumbnails in another runtime',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(
        await apply([
          { ...blankHome, screenShape: 'rect' },
          { op: 'upsert_screen', screenId: 'home', style: { bgColor: '#481A20' } },
          {
            op: 'upsert_screen',
            screenId: 'detail',
            style: { bgColor: '#1A2448' },
            activate: false,
          },
        ]),
      ).toMatchObject({ ok: true });
      const screenshot = (screenId: string) => rpc('get_screenshot', { screenId });
      const detail = await screenshot('detail');
      const home = await screenshot('home');
      expect(home.screenshotPngBase64).not.toBe(detail.screenshotPngBase64);

      const boot = await pauseNextWasmBoot(page);
      let requested = false;
      void boot.requested.then(() => {
        requested = true;
      });
      await page.getByTestId('btn-toggle-overview').click();
      try {
        await expect.poll(() => requested).toBe(true);
        const shot = await screenshot('home');
        expect(shot).toMatchObject({
          screenId: 'home',
          screenshotPngBase64: home.screenshotPngBase64,
        });
        const inspect = await rpc('inspect_screen', { screenId: 'home', includeScreenshot: true });
        expect(inspect.screenshotPngBase64).toBe(home.screenshotPngBase64);
      } finally {
        boot.resume();
      }

      const detailDuringCapture = await screenshot('detail');
      expect(detailDuringCapture).toMatchObject({
        screenId: 'detail',
        screenshotPngBase64: detail.screenshotPngBase64,
      });
      const homeThumb = page.getByRole('img', { name: 'home', exact: true });
      const detailThumb = page.getByRole('img', { name: 'detail', exact: true });
      await homeThumb.waitFor();
      await detailThumb.waitFor();
      const centerPixel = (src: string) =>
        page.evaluate(async (src) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d')!;
          context.drawImage(image, image.width / 2, image.height / 2, 1, 1, 0, 0, 1, 1);
          return Array.from(context.getImageData(0, 0, 1, 1).data);
        }, src);
      const homePixel = await centerPixel(`data:image/png;base64,${home.screenshotPngBase64}`);
      const detailPixel = await centerPixel(`data:image/png;base64,${detail.screenshotPngBase64}`);
      expect(homePixel).not.toEqual(detailPixel);
      expect(await centerPixel((await homeThumb.getAttribute('src'))!)).toEqual(homePixel);
      expect(await centerPixel((await detailThumb.getAttribute('src'))!)).toEqual(detailPixel);
      expect((await rpc('get_context')).activeScreenId).toBe('detail');
    },
  );

  browserTest('opens the top-bar Agent connection controls in Overview', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page } = studio;
    await page.getByTestId('btn-toggle-overview').click();
    await page.getByTestId('screen-overview-grid').waitFor();
    expect(await page.locator('main.studio-workspace').isVisible()).toBe(false);
    await page.getByTestId('btn-agent-popover').click();
    await page.getByTestId('agent-bridge-popover').waitFor({ state: 'visible', timeout: 5000 });
    expect(await page.getByTestId('agent-mcp-url-value').textContent()).toContain('/mcp');
    expect(await page.getByTestId('btn-copy-mcp-url').isVisible()).toBe(true);
  });

  browserTest(
    'validates simulation against expanded dropdown choices without guessing dynamic bounds',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_tokens', constants: { options: ['One', 'Two'] } },
        {
          op: 'upsert_tokens',
          constantFile: 'constants/aliases.json',
          constants: { choices: '${constant.options}' },
        },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            {
              type: 'dropdown',
              id: 'choice',
              dropdownProps: { options: '${constant.choices}', selectedIndex: 0 },
              bindings: { 'dropdownProps.selectedIndex': 'selected' },
            },
          ],
        },
      ]);
      await importFixture(page, bundle, meta);
      const push = (value: number) =>
        rpc('simulate_bindings', { values: { selected: value }, includeScreenshot: false });
      expect(await push(1)).toMatchObject({ ok: true, pushedKeys: ['selected'] });
      expect(await push(2)).toMatchObject({
        ok: false,
        failedBindings: [{ error: expect.stringMatching(/out of range \(0\.\.1\)/) }],
      });

      const root = bundle.files['root.json'] as { variants?: unknown[] };
      root.variants = [
        {
          when: '${expr(${env.widthPx} + 1 > 400)}',
          assets: [{ type: 'constant', data: { choices: ['One', 'Two', 'Three'] } }],
        },
      ];
      await importFixture(page, bundle, meta);
      expect(await push(2)).toMatchObject({ ok: true, pushedKeys: ['selected'] });
      expect(await push(-1)).toMatchObject({
        ok: false,
        failedBindings: [{ error: expect.stringMatching(/non-negative integer index/) }],
      });
    },
  );

  browserTest(
    'shows manual sim validation errors in the inspector and Live Play console',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [{ type: 'slider', id: 'slider', bindings: { 'rangeProps.value': 'level' } }],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('right-tab-interaction').click();
      const error = page.getByTestId('sim-push-error');
      await page.getByTestId('binding-sim-input-level').fill('2.5');
      await page.getByTestId('binding-sim-push-level').click();
      await error.filter({ hasText: /int32 integer value.*2\.5/ }).waitFor();
      await page.getByTestId('binding-sim-input-level').fill('25');
      await page.getByTestId('binding-sim-push-level').click();
      await error.waitFor({ state: 'hidden' });

      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const panel = page.getByTestId('live-console-sim-push-panel');
      await panel.getByPlaceholder('输入模拟值...').fill('3.5');
      await panel.getByRole('button', { name: '推送', exact: true }).click();
      await error.filter({ hasText: /int32 integer value.*3\.5/ }).waitFor();
    },
  );

  browserTest(
    'rejects an in-flight simulated write and its remaining keys when another project is imported',
    async (ctx) => {
      const writing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const observed: string[] = [];
      const studio = await openStudio({
        beforeOpen: async (page) => {
          await page.exposeFunction('pauseRound29SimWrite', async (key: string) => {
            observed.push(key);
            if (key === 'first') {
              writing.resolve();
              await release.promise;
            }
          });
          await decorateWasmModule(
            page,
            `
            const ccall = module.ccall;
            module.ccall = (name, returnType, argTypes, args, options) => {
              const result = ccall(name, returnType, argTypes, args, options);
              if (name === 'studio_wasm_set_binding' && args[2] === 'Old project value') {
                return Promise.resolve(result).then(async (status) => {
                  await globalThis.pauseRound29SimWrite(args[1]);
                  return status;
                });
              }
              return result;
            };
          `,
          );
        },
      });
      if (!studio) return ctx.skip();
      activeCleanups.push(async () => release.resolve());
      const { page, rpc } = studio;
      const fixture = (projectName: string) => {
        const { bundle, meta } = createFixture([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: ['first', 'second'].map((id) => ({
              type: 'label',
              id,
              labelProps: { text: projectName },
              bindings: { 'labelProps.text': id },
            })),
          },
        ]);
        return { bundle, meta: { ...meta, projectName } };
      };
      const before = fixture('Original project');
      const after = fixture('Replacement project');
      await importFixture(page, before.bundle, before.meta);
      const inFlight = rpc('simulate_bindings', {
        values: { first: 'Old project value', second: 'Old project value' },
        includeScreenshot: false,
      });
      await writing.promise;
      const importing = importFixture(page, after.bundle, after.meta);
      try {
        await expect
          .poll(() => page.getByTestId('project-name-input').inputValue())
          .toBe('Replacement project');
      } finally {
        release.resolve();
      }
      expect(await inFlight).toMatchObject({ ok: false, error: /workspace changed/i });
      await importing;
      expect(observed).toEqual(['first']);
      expect(await rpc('simulate_bindings', { includeScreenshot: false })).toMatchObject({
        ok: true,
        appliedSimVariables: {},
      });
      expect(await rpc('inspect_screen', { targetPath: '/home/first' })).toMatchObject({
        tree: { labelProps: { text: 'Replacement project' } },
      });
    },
  );

  browserTest.for(['base', 'variant'] as const)(
    'passes delivery preflight when a standalone screen uses a manifest inline template (%s)',
    async (scope, ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const screen = bundle.files['screens/home.json'] as JsonUiScreenAsset;
      (screen.node ?? screen).children = [{ type: 'templateRef', id: 'tile', templateId: 'tile' }];
      const template = {
        type: 'viewTemplate',
        id: 'tile',
        node: {
          type: 'label',
          labelProps: { text: 'Ready' },
          placement: { mode: 'absolute', x: '20dp', y: '20dp', width: '60dp', height: '28dp' },
        },
      };
      const manifest = bundle.files['root.json'] as TestManifest;
      if (scope === 'base') {
        manifest.assets.push(template);
      } else {
        const screenPath = 'screens/home.json';
        const flowPath = 'flows/main.json';
        manifest.assets = manifest.assets.filter(
          (asset) => asset !== screenPath && asset !== flowPath,
        );
        manifest.assets.push({ type: 'viewScreen', id: 'fallback', children: [] });
        manifest.variants = [
          { when: '${expr(${env.widthPx} >= 300)}', assets: [template] },
          { when: '${expr(${env.widthPx} >= 400)}', assets: [screenPath, flowPath] },
        ];
      }
      await importFixture(page, bundle, meta);
      expect(
        await rpc('inspect_screen', { targetPath: '/home/tile', switchScreen: true }),
      ).toMatchObject({
        ok: true,
        tree: { path: '/home/tile', lvglBox: expect.anything() },
      });
      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        ok: true,
        readyForDelivery: true,
        deliveryCheck: { errorCount: 0, aotBlockerCount: 0 },
      });
    },
  );

  browserTest(
    'replaces a non-input anchor and remaps both relative placement and absolute event targets',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { apply, rpc } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'container',
                id: 'old_anchor',
                placement: { mode: 'absolute', x: 20, y: 20, width: 60, height: 32 },
              },
              {
                type: 'label',
                id: 'dependent',
                text: 'Relative',
                placement: {
                  mode: 'relative',
                  relativeTo: '${view.old_anchor}',
                  align: 'outBottomMid',
                  y: 8,
                  width: 60,
                  height: 24,
                },
                events: [
                  {
                    type: 'clicked',
                    effects: [
                      {
                        type: 'setProperties',
                        updates: [
                          { target: '/home/old_anchor', field: 'commonProps.hidden', value: true },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      expect(
        await apply([
          {
            op: 'replace_node',
            targetPath: '/home/old_anchor',
            preserveOriginalId: false,
            node: {
              type: 'label',
              id: 'new_anchor',
              text: 'Anchor',
              placement: { mode: 'absolute', x: 20, y: 36, width: 60, height: 32 },
            },
          },
        ]),
      ).toMatchObject({ ok: true, selectedPaths: ['/home/new_anchor'] });
      const exported = await rpc('export_project');
      const { bundle } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(exported.archive.zipBase64, 'base64')),
      );
      expect(findNodeInBundle(bundle, '/home/dependent')).toMatchObject({
        placement: { relativeTo: '${view.new_anchor}' },
        events: [{ effects: [{ updates: [{ target: '/home/new_anchor' }] }] }],
      });
    },
  );

  browserTest(
    'resets only simulated keys and preserves an unrelated Live Play binding value',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply, clickWidget, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'label',
                id: 'simulated',
                text: 'Authored',
                placement: { mode: 'absolute', x: 20, y: 20, width: 180, height: 30 },
                bindings: { 'labelProps.text': 'sim' },
              },
              {
                type: 'label',
                id: 'unrelated',
                text: 'Untouched default',
                placement: { mode: 'absolute', x: 20, y: 60, width: 180, height: 30 },
                bindings: { 'labelProps.text': 'other' },
              },
              {
                type: 'button',
                id: 'change',
                placement: { mode: 'absolute', x: 20, y: 100, width: 100, height: 40 },
                style: { bgColor: '#126FA0' },
                events: [
                  {
                    type: 'clicked',
                    effects: [
                      {
                        type: 'setProperty',
                        target: '/home/unrelated',
                        field: 'labelProps.text',
                        value: 'Live action value',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const authored = await capture();
      await clickWidget('/home/change');
      await expect.poll(capture).not.toBe(authored);
      const unrelatedLive = await capture();
      const panel = page.getByTestId('live-console-sim-push-panel');
      const sim = panel
        .locator('.sim-var-row')
        .filter({ has: page.getByText('sim', { exact: true }) });
      await sim.getByPlaceholder('输入模拟值...').fill('Temporary');
      await sim.getByRole('button', { name: '推送', exact: true }).click();
      await panel.getByText('当前: Temporary').waitFor();
      expect(await capture()).not.toBe(unrelatedLive);

      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      expect(await capture()).toBe(unrelatedLive);
    },
  );

  browserTest(
    'restores distinct authored defaults for fields sharing one simulated node key',
    async (ctx) => {
      const writes: string[] = [];
      const studio = await openStudio({
        beforeOpen: async (page) => {
          await page.exposeFunction('recordRound29ResetWrite', (key: string) => writes.push(key));
          await decorateWasmModule(
            page,
            `
            const ccall = module.ccall;
            module.ccall = (name, returnType, argTypes, args, options) => {
              if (globalThis.recordResetWrites && name === 'studio_wasm_set_binding') {
                void globalThis.recordRound29ResetWrite(args[1]);
              }
              return ccall(name, returnType, argTypes, args, options);
            };
          `,
          );
        },
      });
      if (!studio) return ctx.skip();
      const { page, rpc, apply, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            parentPath: '/home',
            nodes: [
              {
                type: 'container',
                id: 'tile',
                placement: { mode: 'absolute', x: 20, y: 20, width: 120, height: 90 },
                style: { bgColor: '#AE1515', borderColor: '#249038', borderWidth: 10 },
                bindings: { 'style.bgColor': 'color', 'style.borderColor': 'color' },
              },
              {
                type: 'label',
                id: 'other',
                text: 'Untouched',
                placement: { mode: 'absolute', x: 20, y: 135, width: 120, height: 30 },
                bindings: { 'labelProps.text': 'other' },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const authored = await capture();
      const panel = page.getByTestId('live-console-sim-push-panel');
      const color = panel
        .locator('.sim-var-row')
        .filter({ has: page.getByText('color', { exact: true }) });
      await color.getByPlaceholder('输入模拟值...').fill('#0045F0');
      await color.getByRole('button', { name: '推送', exact: true }).click();
      await panel.getByText('当前: #0045F0').waitFor();
      expect(await capture()).not.toBe(authored);

      await page.evaluate(() => Reflect.set(globalThis, 'recordResetWrites', true));
      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      expect(await capture()).toBe(authored);
      expect(writes).toEqual([]);
    },
  );

  browserTest(
    'restores authored dropdown options in Live Play and reports a failed reset',
    async (ctx) => {
      const studio = await openStudio({
        beforeOpen: (page) =>
          decorateWasmModule(
            page,
            `
        const ccall = module.ccall;
        module.ccall = (name, returnType, argTypes, args, options) => {
          if (globalThis.rejectStudioDropdownReset && name === 'studio_wasm_set_binding' && args[1] === 'choices') {
            globalThis.rejectStudioDropdownReset = false;
            throw new Error('Simulated WASM rejection of dropdown reset');
          }
          return ccall(name, returnType, argTypes, args, options);
        };`,
          ),
      });
      if (!studio) return ctx.skip();
      const { page, rpc, apply, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'insert_nodes',
            nodes: [
              {
                type: 'dropdown',
                id: 'choice',
                dropdownProps: { options: ['A, B', '"C"'], selectedIndex: 0 },
                bindings: { 'dropdownProps.options': 'choices' },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const snapshot = async () => {
        const result = await rpc('get_screenshot');
        expect(result).toMatchObject({ ok: true, screenshotPngBase64: expect.any(String) });
        return result.screenshotPngBase64;
      };
      const defaults = await snapshot();
      const panel = page.getByTestId('live-console-sim-push-panel');
      const simulated = '["Simulated","Temporary"]';
      await panel.getByPlaceholder('输入模拟值...').fill(simulated);
      await panel.getByRole('button', { name: '推送', exact: true }).click();
      await panel.getByText(`当前: ${simulated}`, { exact: false }).waitFor();
      expect(await snapshot()).not.toBe(defaults);

      await page.evaluate(() => Reflect.set(globalThis, 'rejectStudioDropdownReset', true));
      const reset = panel.getByRole('button', { name: '重置模拟', exact: true });
      const error = page.getByTestId('sim-push-error');
      const success = page
        .getByTestId('undo-feedback-toast')
        .filter({ hasText: '已清除全部模拟变量' });
      await reset.click();
      await error
        .filter({ hasText: /dropdownProps\.options.*Simulated WASM rejection of dropdown reset/ })
        .waitFor();
      expect(await success.count()).toBe(0);
      expect(await reset.isVisible()).toBe(true);

      await reset.click();
      await reset.waitFor({ state: 'hidden' });
      await error.waitFor({ state: 'hidden' });
      await waitForLiveScreen('home');
      expect(await snapshot()).toBe(defaults);
    },
  );

  browserTest(
    'inspects and patches the screen variant rendered at each canvas resolution',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([
        { ...blankHome, width: 800 },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [{ type: 'label', id: 'title', text: 'Wide version' }],
        },
      ]);
      const root = bundle.files['root.json'] as { assets: string[]; variants?: unknown[] };
      const wide = bundle.files['screens/home.json'];
      const narrow = structuredClone(wide);
      findNodeInBundle({ files: { screen: narrow } }, '/home/title')!.labelProps!.text =
        'Narrow version';
      delete bundle.files['screens/home.json'];
      bundle.files['screens/a-narrow.json'] = narrow;
      bundle.files['screens/z-wide.json'] = wide;
      root.assets = root.assets.filter((path) => path !== 'screens/home.json');
      root.variants = [
        { when: '${expr(${env.widthDp} < 600dp)}', assets: ['./screens/a-narrow.json'] },
        {
          when: '${expr(${env.widthDp} >= 600dp && ${env.theme} == "default")}',
          assets: ['screens/z-wide.json'],
        },
      ];
      await importFixture(page, bundle, meta);
      const inspect = () => rpc('inspect_screen', { targetPath: '/home/title' });
      const screenshot = () => rpc('get_screenshot');
      const patchText = (text: string) =>
        apply([{ op: 'patch_nodes', targets: ['/home/title'], text }]);

      expect((await inspect()).tree.labelProps.text).toBe('Wide version');
      const before = (await screenshot()).screenshotPngBase64;
      expect(await patchText('Wide edited')).toMatchObject({ ok: true, changed: true });
      expect((await inspect()).tree.labelProps.text).toBe('Wide edited');
      expect((await screenshot()).screenshotPngBase64).not.toBe(before);

      const setDensity = (density: number) =>
        apply([{ op: 'set_canvas_spec', width: 800, height: 480, density }]);
      expect(await setDensity(2)).toMatchObject({ ok: true });
      expect((await inspect()).tree.labelProps.text).toBe('Narrow version');
      expect(await patchText('Narrow edited')).toMatchObject({ ok: true, changed: true });
      expect((await inspect()).tree.labelProps.text).toBe('Narrow edited');
      expect(await setDensity(1)).toMatchObject({ ok: true });
      expect((await inspect()).tree.labelProps.text).toBe('Wide edited');
      expect(
        await apply([
          {
            op: 'upsert_screen',
            screenId: 'home',
            replaceExisting: false,
            style: { bgColor: '#2C4A59' },
          },
          { op: 'delete_nodes', paths: ['/home/title'] },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      expect((await rpc('inspect_screen')).tree.style.bgColor).toBe('#2C4A59');
      await expect(inspect()).rejects.toThrow(/not found/);
      expect(await setDensity(2)).toMatchObject({ ok: true });
      expect((await inspect()).tree.labelProps.text).toBe('Narrow edited');
    },
  );

  browserTest(
    'keeps screenFlow navigation when patching an imported Clicked action',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', mountMode: 'dynamic', activate: false },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [{ type: 'button', id: 'open', text: 'Open detail' }],
        },
        { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'detail', action: 'old_open' },
      ]);
      findNodeInBundle(bundle, '/home/open')!.events![0].type = 'Clicked' as JsonUiEventType;
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'constant',
        data: { openAction: 'old_open' },
      });
      (bundle.files['flows/main.json'] as JsonUiScreenFlow).transitions![0].action =
        '${constant.openAction}';
      await importFixture(page, bundle, meta);
      const openDetail = async () => {
        await page.getByTestId('btn-mode-interactive').click();
        await waitForLiveScreen('home');
        await clickWidget('/home/open');
        await waitForLiveScreen('detail');
      };

      await openDetail();
      await page.getByTestId('btn-mode-design').click();
      expect(
        await apply([
          {
            op: 'patch_nodes',
            targets: ['/home/open'],
            events: [{ type: 'clicked', action: 'new_open' }],
          },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      expect((await rpc('get_context')).flows[0].transitions).toEqual([
        expect.objectContaining({ action: 'new_open', from: ['home'], to: 'detail' }),
      ]);
      await openDetail();
    },
  );

  browserTest('loads a token alias after its dot-prefixed manifest dependency', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, apply } = studio;
    const { bundle, meta } = createFixture([blankHome]);
    const root = bundle.files['root.json'] as { assets: string[] };
    bundle.files['constants/base.json'] = { type: 'constant', data: { base: '#114488' } };
    root.assets.unshift('./constants/base.json');
    await importFixture(page, bundle, meta);

    expect(
      await apply([
        {
          op: 'upsert_tokens',
          constantFile: 'constants/aliases.json',
          constants: { alias: '${constant.base}' },
        },
      ]),
    ).toMatchObject({ ok: true, changed: true });
  });

  browserTest(
    'registers new constants after inline and nonstandard-path constant dependencies',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const base = bundle.files['constants/default.json'] as { data: Record<string, unknown> };
      base.data.baseColor = '#114488';
      bundle.files['defs/base.json'] = base;
      delete bundle.files['constants/default.json'];
      const inline = { type: 'constant', data: { inlineColor: '${constant.baseColor}' } };
      root.assets = root.assets.flatMap((entry) =>
        entry === 'constants/default.json' ? ['./defs/base.json', inline] : [entry],
      );
      await importFixture(page, bundle, meta);

      expect(
        await apply([{ op: 'upsert_tokens', constants: { alias: '${constant.inlineColor}' } }]),
      ).toMatchObject({ ok: true, changed: true });
      const { archive } = await rpc('export_project');
      const { bundle: saved } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(archive.zipBase64, 'base64')),
      );
      const { assets } = saved.files['root.json'] as TestManifest;
      const dependencyIndex = assets.indexOf('./defs/base.json');
      expect(dependencyIndex).toBeGreaterThanOrEqual(0);
      expect(assets.slice(dependencyIndex, dependencyIndex + 3)).toEqual([
        './defs/base.json',
        inline,
        'constants/default.json',
      ]);
    },
  );

  browserTest(
    'replaces legacy style_refs on imported nodes and template instance overrides',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const root = bundle.files['root.json'] as TestManifest;
      const legacyRefs = { style_refs: ['fixture.red'] };
      root.assets.unshift(
        {
          type: 'styleSet',
          styles: {
            'fixture.red': { bgColor: '#FF0000' },
            'fixture.green': { bgColor: '#00FF00' },
          },
        },
        { type: 'viewTemplate', id: 'tile', node: { type: 'button', ...legacyRefs } },
      );
      const box = (x: number) => ({ mode: 'absolute' as const, x, y: 20, width: 64, height: 56 });
      const home = findNodeInBundle(bundle, '/home')!;
      home.layout = { type: 'none' };
      delete home.style;
      home.style_refs = legacyRefs.style_refs;
      home.children = [
        { type: 'button', id: 'direct', placement: box(20), ...legacyRefs },
        {
          type: 'templateRef',
          id: 'instance',
          templateId: 'tile',
          overrides: { '': legacyRefs, '.': { placement: box(120), ...legacyRefs } },
        },
        {
          type: 'templateRef',
          id: 'sibling',
          templateId: 'tile',
          overrides: { '.': { placement: box(220) } },
        },
      ];
      await importFixture(page, bundle, meta);
      const colors = async () => {
        const { screenshotPngBase64 } = await rpc('get_screenshot');
        return page.evaluate(async (png: string) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          return [48, 148, 400, 248].map((x) => {
            const [r, g, b] = ctx.getImageData(x, 48, 1, 1).data;
            if (r > 200 && g === 0 && b === 0) return 'red';
            if (g > 200 && r === 0 && b === 0) return 'green';
            return [r, g, b];
          });
        }, screenshotPngBase64);
      };
      await expect.poll(colors).toEqual(['red', 'red', 'red', 'red']);

      expect(
        await apply([
          { op: 'patch_nodes', targets: ['/home/direct', '/home'], styleRefs: ['fixture.green'] },
          {
            op: 'patch_nodes',
            targets: ['/home/instance'],
            overrides: { '.': { styleRefs: ['fixture.green'] } },
          },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      await expect.poll(colors).toEqual(['green', 'green', 'green', 'red']);
      const screen = await rpc('inspect_screen', { targetPath: '/home' });
      const direct = await rpc('inspect_screen', { targetPath: '/home/direct' });
      const instance = await rpc('inspect_screen', { targetPath: '/home/instance' });
      for (const entry of [screen.tree, direct.tree, instance.tree.overrides['.']]) {
        expect(entry.styleRefs).toEqual(['fixture.green']);
        expect(entry).not.toHaveProperty('style_refs');
      }
      expect(Object.hasOwn(instance.tree.overrides, '')).toBe(false);
    },
  );

  browserTest(
    'keeps a style update in its wide-screen scope when its registered path is aliased',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([blankHome]);
      const manifest = bundle.files['root.json'] as TestManifest;
      const styleFile = 'styles/wide.json';
      bundle.files[styleFile] = {
        type: 'styleSet',
        styles: { 'fixture.wide': { bgColor: '${constant.wideColor}' } },
      };
      manifest.variants = [
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [{ type: 'constant', data: { wideColor: '#005599' } }, 'styles/sub/../wide.json'],
        },
      ];
      await importFixture(page, bundle, meta);
      expect(
        await apply([
          { op: 'upsert_tokens', styleFile, styles: { 'fixture.wide': { radius: '8dp' } } },
        ]),
      ).toMatchObject({ ok: true, changed: true });
      expect(await apply([{ op: 'set_canvas_spec', width: 320 }])).toMatchObject({
        ok: true,
        changed: true,
      });
      expect(await rpc('get_context')).toMatchObject({
        project: { kernelStatus: 'ready', resolution: { width: 320 } },
      });
    },
  );

  browserTest(
    'rewires a constant-backed source/action pair without duplicating it in WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        { op: 'upsert_screen', screenId: 'detail', activate: false },
        { op: 'upsert_screen', screenId: 'settings', activate: false },
        { op: 'insert_nodes', nodes: [{ type: 'button', id: 'open', text: 'Open' }] },
        { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'detail', action: 'go' },
      ]);
      (bundle.files['root.json'] as TestManifest).assets.unshift({
        type: 'constant',
        data: { open: { sources: ['home'], action: 'go' } },
      });
      const flow = bundle.files['flows/main.json'] as JsonUiScreenFlow;
      bundle.files['flows/main.json'] = {
        ...flow,
        transitions: [
          { from: '${constant.open.sources}', action: '${constant.open.action}', to: 'detail' },
        ],
      };
      await importFixture(page, bundle, meta);
      expect(
        await apply([{ op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'settings' }]),
      ).toMatchObject({ ok: true, changed: true });
      expect((await rpc('get_context')).flows[0].transitions).toEqual([
        { from: ['home'], action: 'go', to: 'settings' },
      ]);
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('settings');
    },
  );

  browserTest(
    'exports two mutually exclusive variants that route the same action to different screens',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'insert_nodes',
          nodes: [
            {
              type: 'button',
              id: 'open',
              text: 'Open',
              events: [{ type: 'clicked', action: 'go' }],
            },
          ],
        },
      ]);
      const manifest = bundle.files['root.json'] as TestManifest;
      manifest.assets = manifest.assets.filter((entry) => entry !== 'flows/main.json');
      delete bundle.files['flows/main.json'];
      manifest.variants = [
        ['${expr(${env.widthPx} < 400)}', 'compact'],
        ['${expr(${env.widthPx} >= 400)}', 'wide'],
      ].map(([when, id]) => ({
        when,
        assets: [
          { type: 'viewScreen', id, children: [] },
          {
            type: 'screenFlow',
            id: `flow_${id}`,
            screens: ['home', id],
            initial: 'home',
            transitions: [{ from: ['home'], action: 'go', to: id }],
          },
        ],
      }));
      await importFixture(page, bundle, meta);
      const verifyDelivery = async (target: string) => {
        expect((await rpc('get_context')).flows[0].transitions).toEqual([
          { from: ['home'], action: 'go', to: target },
        ]);
        expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
          readyForDelivery: true,
        });
      };
      await verifyDelivery('wide');
      expect(await apply([{ op: 'set_canvas_spec', width: 320 }])).toMatchObject({ ok: true });
      await verifyDelivery('compact');
    },
  );

  browserTest('keeps Live Play running when undo and redo have no steps', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc, waitForLiveScreen } = studio;
    const before = await rpc('get_context');
    expect(before.history).toMatchObject({ index: 0, total: 1 });
    await page.getByTestId('btn-mode-interactive').click();
    await waitForLiveScreen(before.activeScreenId);

    for (const action of ['undo', 'redo']) {
      expect(await rpc('undo_redo', { action, steps: 2, includeScreenshot: false })).toMatchObject({
        ok: true,
        completedSteps: 0,
      });
      expect((await rpc('get_context')).project.mode).toBe('interactive');
      await waitForLiveScreen(before.activeScreenId);
    }
  });

  browserTest(
    'retargets selection on Live Play entry before an Agent selection edit',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'detail', style: { bgColor: '#334455' } },
        ]),
      ).toMatchObject({ ok: true });
      expect(await rpc('get_context')).toMatchObject({
        activeScreenId: 'detail',
        selectedPaths: ['/detail'],
      });

      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      expect(await rpc('get_context')).toMatchObject({
        activeScreenId: 'home',
        selectedPaths: ['/home'],
        selectedNodes: [{ path: '/home' }],
      });
      expect(
        await apply([{ op: 'patch_nodes', useSelection: true, style: { bgColor: '#116688' } }]),
      ).toMatchObject({ ok: true, changed: true });
      expect((await rpc('get_context')).screens).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'home', bgColor: '#116688' }),
          expect.objectContaining({ id: 'detail', bgColor: '#334455' }),
        ]),
      );
    },
  );

  browserTest(
    'restores the same project name by jumping history and replaying each redo',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const { bundle, meta } = createFixture([{ ...blankHome, projectName: 'A' }]);
      await importFixture(page, bundle, meta);
      const name = page.getByTestId('project-name-input');
      const jumpTo = async (index: number) => {
        await page.getByTestId('btn-history-popover').click();
        await page.getByTestId(`history-step-${index}`).click();
        await expect.poll(async () => (await rpc('get_context')).history.index).toBe(index);
      };
      const rename = (projectName: string) => apply([{ op: 'set_canvas_spec', projectName }]);

      expect(await name.inputValue()).toBe('A');
      expect(await rename('B')).toMatchObject({ ok: true, changed: true });
      await name.fill('C');
      expect(await rename('D')).toMatchObject({ ok: true, changed: true });
      await jumpTo(0);
      expect(await name.inputValue()).toBe('C');
      await jumpTo(2);
      const jumpedName = await name.inputValue();

      await jumpTo(0);
      expect(
        await rpc('undo_redo', { action: 'redo', steps: 2, includeScreenshot: false }),
      ).toMatchObject({
        ok: true,
        completedSteps: 2,
      });
      expect(await name.inputValue()).toBe('D');
      expect(jumpedName).toBe('D');
    },
  );

  const panel = {
    id: 'panel',
    type: 'container',
    placement: { mode: 'absolute', x: 20, y: 85, width: 80, height: 55 },
    style: { bgColor: '#E34848' },
  };

  browserTest(
    'preserves the project and canvas when a same-screen import fails to load in WASM',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'insert_nodes', nodes: [{ type: 'label', id: 'original', text: 'Original' }] },
        ]),
      ).toMatchObject({ ok: true });
      const before = await rpc('get_context');
      const screenshot = await rpc('get_screenshot');
      expect(screenshot).toMatchObject({
        ok: true,
        screenId: 'home',
        screenshotPngBase64: expect.any(String),
      });

      const { bundle, meta } = createFixture([{ ...blankHome, projectName: 'Rejected import' }]);
      (bundle.files['root.json'] as TestManifest).assets.push({
        type: 'unsupported_fixture_asset',
      });
      const buffer = Buffer.from(
        buildZipArchive(bundleToArchiveEntries(bundle, meta, 'full-studio')),
      );
      await page.getByTestId('btn-open-import').click();
      await page
        .getByTestId('input-import-zip')
        .setInputFiles({ name: 'rejected-import.zip', mimeType: 'application/zip', buffer });
      await page.getByText(/ZIP 导入失败/).waitFor();
      expect(await rpc('get_context')).toMatchObject({
        activeScreenId: 'home',
        project: { projectName: before.project.projectName },
        history: before.history,
      });
      expect(await rpc('get_screenshot')).toMatchObject({
        ok: true,
        screenId: 'home',
        screenshotPngBase64: screenshot.screenshotPngBase64,
      });
    },
  );

  browserTest(
    'export measures the authored label before its peer slider seeds the live preview',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;
      const text = 'This authored default runs beyond the right edge of the canvas';
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: 'none',
            children: [
              {
                type: 'label',
                id: 'readout',
                text,
                placement: { mode: 'absolute', x: 430, y: 30, width: 'wrap', height: 'wrap' },
                bindings: { 'labelProps.text': 'level_text' },
              },
              {
                type: 'slider',
                id: 'level',
                placement: { mode: 'absolute', x: 20, y: 110, width: 130, height: 22 },
                rangeProps: { min: 0, max: 100, value: 4 },
                bindings: { 'rangeProps.value': 'level' },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const live = await rpc('get_screenshot');
      expect(live.geometryHealth.canvasOutOfBounds).toEqual([]);

      const exported = await rpc('export_project');
      expect(exported).toMatchObject({
        ok: true,
        readyForDelivery: false,
        geometryCheckCompleted: true,
        deliveryCheck: {
          errorCount: 0,
          geometryHealth: { canvasOutOfBounds: [{ path: '/home/readout' }] },
        },
      });
      const { bundle } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(exported.archive.zipBase64, 'base64')),
      );
      expect(findNodeInBundle(bundle, '/home/readout')?.labelProps?.text).toBe(text);
      expect((await rpc('get_screenshot')).screenshotPngBase64).toBe(live.screenshotPngBase64);
    },
  );

  browserTest(
    'export measures authored geometry after a simulated binding hides an overflowing node',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: 'none',
            children: [
              {
                ...panel,
                placement: { ...panel.placement, x: 435 },
                commonProps: { hidden: false },
                bindings: { 'commonProps.hidden': 'hide' },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      expect((await rpc('get_screenshot')).geometryHealth.canvasOutOfBounds).toMatchObject([
        { path: '/home/panel' },
      ]);
      expect(await rpc('simulate_bindings', { values: { hide: true } })).toMatchObject({
        ok: true,
        appliedSimVariables: { hide: 'true' },
      });
      const live = await rpc('get_screenshot');
      expect(live.geometryHealth.canvasOutOfBounds).toEqual([]);
      const exported = await rpc('export_project');
      expect(exported).toMatchObject({
        ok: true,
        readyForDelivery: false,
        geometryCheckCompleted: true,
        deliveryCheck: { geometryHealth: { canvasOutOfBounds: [{ path: '/home/panel' }] } },
      });
      const { bundle } = archiveEntriesToBundle(
        await parseZipArchive(Buffer.from(exported.archive.zipBase64, 'base64')),
      );
      expect(findNodeInBundle(bundle, '/home/panel')?.commonProps?.hidden).toBe(false);

      await failNextWasmBoot(page);
      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        ok: true,
        readyForDelivery: false,
        geometryCheckCompleted: false,
        deliveryCheck: {
          checkedScreenId: null,
          geometryCheckNote: expect.stringMatching(/exported defaults/),
        },
      });
      expect((await rpc('get_screenshot')).screenshotPngBase64).toBe(live.screenshotPngBase64);
    },
  );

  browserTest(
    'cancelled and superseded Agent mounts leave the latest screen and canvas committed',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, post, rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          { op: 'upsert_screen', screenId: 'detail', activate: false },
          { op: 'upsert_screen', screenId: 'latest', activate: false },
        ]),
      ).toMatchObject({ ok: true });
      const assertMounted = async (screenId: string) => {
        expect(await rpc('get_context')).toMatchObject({
          activeScreenId: screenId,
          selectedPaths: [`/${screenId}`],
        });
        expect(await rpc('get_screenshot')).toMatchObject({ ok: true, screenId });
      };
      const cancelledBoot = await pauseNextWasmBoot(page);
      const cancelKey = 'cancel-pending-inspection';
      const cancelled = post('/__studio_agent/rpc', {
        method: 'inspect_screen',
        params: { screenId: 'detail', switchScreen: true },
        cancelKey,
      });
      await cancelledBoot.requested;
      try {
        expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
          ok: true,
          cancelled: 1,
        });
      } finally {
        cancelledBoot.resume();
      }
      expect(await cancelled).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
      await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'detached' });
      await assertMounted('home');

      const supersededBoot = await pauseNextWasmBoot(page);
      const superseded = post('/__studio_agent/rpc', {
        method: 'get_screenshot',
        params: { screenId: 'detail' },
      });
      await supersededBoot.requested;
      try {
        for (const screen of ['latest', 'home', 'latest']) {
          const tab = page.getByTestId(`screen-tab-${screen}`);
          await tab.click();
          await tab.and(page.locator('.active')).waitFor();
        }
      } finally {
        supersededBoot.resume();
      }
      expect(await superseded).toMatchObject({
        ok: false,
        error: expect.stringMatching(/workspace changed/i),
      });
      await assertMounted('latest');

      expect(await rpc('inspect_screen', { screenId: 'detail', switchScreen: true })).toMatchObject(
        {
          ok: true,
          tree: { path: '/detail', lvglBox: expect.anything() },
        },
      );
      await assertMounted('detail');
    },
  );

  async function enterDetail(studio: BrowserStudio) {
    const setup = await studio.apply([
      blankHome,
      { op: 'upsert_screen', screenId: 'detail', mountMode: 'dynamic', activate: false },
      {
        op: 'insert_nodes',
        parentPath: '/detail',
        nodes: [
          panel,
          {
            type: 'button',
            id: 'hide',
            placement: { mode: 'absolute', x: 20, y: 20, width: 80, height: 40 },
            style: { bgColor: '#00AACC' },
            events: [
              {
                type: 'clicked',
                effects: [
                  {
                    type: 'setProperty',
                    target: '/detail/panel',
                    field: 'commonProps.hidden',
                    value: true,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          {
            type: 'button',
            id: 'open',
            placement: { mode: 'absolute', x: 20, y: 20, width: 80, height: 40 },
            style: { bgColor: '#00AACC' },
          },
        ],
      },
      { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'detail' },
    ]);
    expect(setup.ok).toBe(true);
    await studio.page.getByTestId('btn-mode-interactive').click();
    await studio.waitForLiveScreen('home');
    await studio.clickWidget('/home/open');
    await studio.waitForLiveScreen('detail');
  }

  browserTest(
    'measures the current screenshot after a Live Play effect hides an overflowing panel',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, apply, rpc, waitForLiveScreen, clickWidget } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'home',
            layout: 'none',
            children: [
              { ...panel, placement: { ...panel.placement, x: 435 } },
              {
                type: 'button',
                id: 'hide',
                placement: { mode: 'absolute', x: 20, y: 20, width: 80, height: 40 },
                style: { bgColor: '#00AACC' },
                events: [
                  {
                    type: 'clicked',
                    action: 'hide_panel',
                    effects: [
                      {
                        type: 'setProperty',
                        target: '/home/panel',
                        field: 'commonProps.hidden',
                        value: true,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      const selected = (await rpc('get_context')).selectedPaths;
      const before = await rpc('get_screenshot');
      expect(before.geometryHealth.canvasOutOfBounds).toEqual([
        expect.objectContaining({ path: '/home/panel' }),
      ]);

      await clickWidget('/home/hide');
      // Native touch polling can complete after Chromium delivers mouseup.
      await page.getByTestId('live-events-bar').getByText('hide_panel', { exact: true }).waitFor();
      const after = await rpc('get_screenshot');
      expect(after.screenshotPngBase64).not.toBe(before.screenshotPngBase64);
      expect(after.geometryHealth.canvasOutOfBounds).toEqual([]);
      expect(await rpc('export_project', { includeZipBase64: false })).toMatchObject({
        readyForDelivery: false,
        geometryCheckCompleted: true,
        deliveryCheck: { geometryHealth: { canvasOutOfBounds: [{ path: '/home/panel' }] } },
      });
      expect(await rpc('get_context')).toMatchObject({
        activeScreenId: 'home',
        project: { mode: 'interactive' },
        selectedPaths: selected,
        activeScreenGeometryHealth: { canvasOutOfBounds: [] },
      });
    },
  );

  browserTest('restores both rapid undo steps while the first step restarts WASM', async (ctx) => {
    const studio = await openStudio();
    if (!studio) return ctx.skip();
    const { page, rpc, apply } = studio;
    expect((await apply([blankHome])).ok).toBe(true);
    const before = await rpc('get_context');
    expect((await apply([{ op: 'insert_nodes', parentPath: '/home', nodes: [panel] }])).ok).toBe(
      true,
    );
    expect((await apply([{ op: 'set_canvas_spec', width: 432, height: 480 }])).ok).toBe(true);

    const boot = await pauseNextWasmBoot(page);
    await page.getByTestId('btn-undo').click();
    await boot.requested;
    try {
      await page.getByTestId('btn-undo').click();
    } finally {
      boot.resume();
    }
    await expect
      .poll(async () => (await rpc('get_context')).history.index, { timeout: 10000 })
      .toBe(before.history.index);
    await expect(rpc('inspect_screen', { targetPath: '/home/panel' })).rejects.toThrow(/not found/);
    expect((await rpc('get_context')).project.resolution).toEqual(before.project.resolution);
    await expect
      .poll(
        async () => {
          const exported = await rpc('export_project', { includeZipBase64: false });
          return exported.deliveryCheck.checkedScreenId;
        },
        { timeout: 10000 },
      )
      .toBe('home');
  });

  browserTest(
    'preserves the canvas instance, flow screen, and transient state on rejected, cancelled, or conflicted batches',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, post, rpc, apply, clickWidget, waitForLiveScreen } = studio;
      await enterDetail(studio);
      const capture = async () => (await rpc('get_screenshot')).screenshotPngBase64;
      const visible = await capture();
      await clickWidget('/detail/hide');
      await expect.poll(capture).not.toBe(visible);
      const hidden = await capture();
      const liveCanvas = await page.locator('#canvas').elementHandle();
      const before = await rpc('get_context');
      const assertPreserved = async () => {
        const current = await rpc('get_context');
        expect(current.project.mode).toBe('interactive');
        expect(current.history).toEqual(before.history);
        expect(current.activeScreenId).toBe('detail');
        expect(
          await liveCanvas!.evaluate((canvas) => canvas === document.getElementById('canvas')),
        ).toBe(true);
        expect(await capture()).toBe(hidden);
      };
      const resize: StudioAgentOp = { op: 'set_canvas_spec', width: 432, height: 480 };
      expect(
        await apply([
          resize,
          { op: 'patch_nodes', targets: ['/detail/hide'], placement: { width: 'invalid-width' } },
        ]),
      ).toMatchObject({ ok: false, rolledBack: true, stage: 'lvgl_wasm_validation' });
      await assertPreserved();

      const cancelledBoot = await pauseNextWasmBoot(page);
      const cancelKey = 'test-live-play-cancel';
      const pending = post('/__studio_agent/rpc', {
        method: 'apply_ops',
        params: { ops: [resize], includeScreenshot: false },
        cancelKey,
      });
      await cancelledBoot.requested;
      try {
        expect(await post('/__studio_agent/cancel', { cancelKey })).toMatchObject({
          ok: true,
          cancelled: 1,
        });
        expect(await pending).toMatchObject({ ok: false, error: expect.stringMatching(/cancel/i) });
        await page.locator('div[style*="-10000px"] > canvas').waitFor({ state: 'detached' });
        await assertPreserved();
      } finally {
        cancelledBoot.resume();
      }
      await assertPreserved();

      const conflictingBoot = await pauseNextWasmBoot(page);
      const conflicting = apply([resize]);
      await conflictingBoot.requested;
      try {
        await page.getByTestId('project-name-input').fill('Edited during validation');
      } finally {
        conflictingBoot.resume();
      }
      expect(await conflicting).toMatchObject({ ok: false, conflict: true, rolledBack: true });
      await assertPreserved();

      expect((await apply([resize])).ok).toBe(true);
      expect((await rpc('get_context')).project).toMatchObject({
        mode: 'design',
        resolution: { width: 432 },
      });
      await page.getByTestId('btn-mode-interactive').click();
      await waitForLiveScreen('home');
      await clickWidget('/home/open');
      await waitForLiveScreen('detail');
    },
  );

  browserTest(
    'keeps Live Play running when a screenshot or switching inspection has an invalid target',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, waitForLiveScreen } = studio;
      await enterDetail(studio);
      await expect(rpc('get_screenshot', { screenId: 'typo' })).rejects.toThrow(/does not exist/);
      await expect(rpc('inspect_screen', { screenId: 'typo', switchScreen: true })).rejects.toThrow(
        /not found/,
      );
      await expect(
        rpc('inspect_screen', { targetPath: '/home/missing', switchScreen: true }),
      ).rejects.toThrow(/not found/);
      await waitForLiveScreen('detail');
      expect((await rpc('get_context')).project.mode).toBe('interactive');

      expect((await rpc('get_screenshot', { screenId: 'home' })).screenId).toBe('home');
      expect((await rpc('get_context')).project.mode).toBe('design');
    },
  );

  browserTest(
    'rejects invalid hidden/disabled bindings before push and reports deferred WASM targets',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;
      const setup = await apply([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'later',
          activate: false,
          mountMode: 'dynamic',
          children: [{ ...panel, bindings: { 'commonProps.hidden': 'lazyHidden' } }],
        },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            { ...panel, bindings: { 'commonProps.hidden': 'hide' } },
            {
              id: 'action',
              type: 'button',
              placement: { mode: 'absolute', x: 20, y: 20, width: 80, height: 40 },
              style: { bgColor: '#00AACC' },
              bindings: { 'commonProps.disabled': 'disable' },
            },
          ],
        },
      ]);
      expect(setup.ok).toBe(true);
      const initial = await rpc('get_screenshot');
      const valid = await rpc('simulate_bindings', {
        values: { hide: '1', disable: true, lazyHidden: 'TRUE' },
      });
      expect(valid).toMatchObject({
        ok: true,
        pushedKeys: ['hide', 'disable'],
        deferredUnmountedKeys: ['lazyHidden'],
        appliedSimVariables: { hide: 'true', disable: 'true', lazyHidden: 'true' },
      });
      expect(valid.screenshotPngBase64).not.toBe(initial.screenshotPngBase64);
      const invalid = await rpc('simulate_bindings', {
        values: { hide: 'maybe', disable: 'off', lazyHidden: 'enabled' },
      });
      expect(invalid).toMatchObject({
        ok: false,
        pushedKeys: [],
        failedBindings: [
          {
            storeKey: 'hide',
            fieldPath: 'commonProps.hidden',
            error: expect.stringMatching(/requires a boolean/),
          },
          {
            storeKey: 'disable',
            fieldPath: 'commonProps.disabled',
            error: expect.stringMatching(/requires a boolean/),
          },
          {
            storeKey: 'lazyHidden',
            fieldPath: 'commonProps.hidden',
            error: expect.stringMatching(/requires a boolean/),
          },
        ],
        appliedSimVariables: valid.appliedSimVariables,
        screenshotPngBase64: valid.screenshotPngBase64,
      });
    },
  );

  browserTest(
    'validates boolean, numeric and enum bindings before deferring an unmounted dynamic screen',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;
      expect(
        await apply([
          blankHome,
          {
            op: 'upsert_screen',
            screenId: 'later',
            activate: false,
            mountMode: 'dynamic',
            children: [
              {
                ...panel,
                bindings: {
                  'commonProps.scrollable': 'scroll',
                  'commonProps.angle': 'angle',
                  'style.radius': 'radius',
                  'style.bgGradientDirection': 'gradient',
                  'layout.flexFlow': 'flow',
                },
              },
            ],
          },
        ]),
      ).toMatchObject({ ok: true });
      const push = (values: Record<string, string>) =>
        rpc('simulate_bindings', { values, includeScreenshot: false });
      const invalid = () =>
        push({
          scroll: 'not-a-boolean',
          angle: '12.5',
          radius: 'large',
          gradient: 'diagonal',
          flow: 'sidebar',
        });
      const rejected = {
        ok: false,
        pushedKeys: [],
        failedBindings: [
          { storeKey: 'scroll', fieldPath: 'commonProps.scrollable' },
          { storeKey: 'angle', fieldPath: 'commonProps.angle' },
          { storeKey: 'radius', fieldPath: 'style.radius' },
          { storeKey: 'gradient', fieldPath: 'style.bgGradientDirection' },
          { storeKey: 'flow', fieldPath: 'layout.flexFlow' },
        ],
      };
      const whileUnmounted = await invalid();
      expect(whileUnmounted).toMatchObject({ ...rejected, appliedSimVariables: {} });
      expect(whileUnmounted).not.toHaveProperty('deferredUnmountedKeys');

      const values = {
        scroll: '0',
        angle: '0',
        radius: '8.5dp',
        gradient: 'vertical',
        flow: 'rowWrap',
      };
      const applied = { ...values, scroll: 'false' };
      expect(await push(values)).toMatchObject({
        ok: true,
        pushedKeys: [],
        deferredUnmountedKeys: ['scroll', 'angle', 'radius', 'gradient', 'flow'],
        appliedSimVariables: applied,
      });

      expect(await rpc('get_screenshot', { screenId: 'later' })).toMatchObject({
        screenId: 'later',
      });
      expect(await invalid()).toMatchObject({ ...rejected, appliedSimVariables: applied });
      const mounted = await push(values);
      expect(mounted).toMatchObject({
        ok: true,
        pushedKeys: ['scroll', 'angle', 'radius', 'gradient', 'flow'],
      });
      expect(mounted).not.toHaveProperty('deferredUnmountedKeys');
    },
  );

  browserTest(
    'rejects unregistered project fonts and unknown images before deferring dynamic screen writes',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;
      const { bundle, meta } = createFixture([
        blankHome,
        {
          op: 'upsert_screen',
          screenId: 'later',
          activate: false,
          mountMode: 'dynamic',
          children: [
            { type: 'label', id: 'caption', text: 'Caption', bindings: { 'style.font': 'font' } },
            { type: 'image', id: 'picture', bindings: { 'imageProps.src': 'image' } },
          ],
        },
      ]);
      delete findNodeInBundle(bundle, '/later/caption')!.style?.font;
      bundle.files['fontSet.json'] = {
        type: 'fontSet',
        fonts: [{ id: 'brand', kind: 'file', src: 'brand.ttf' }],
      };
      await importFixture(page, bundle, meta);
      expect((await rpc('get_context')).tokens.fonts).toContainEqual({
        id: 'brand',
        ref: '${font.brand}',
      });
      const push = (values: Record<string, string>) =>
        rpc('simulate_bindings', { values, includeScreenshot: false });
      const badValues = { font: 'brand', image: 'missing_image' };
      const rejection = {
        ok: false,
        pushedKeys: [],
        failedBindings: [
          {
            nodePath: '/later/caption',
            storeKey: 'font',
            fieldPath: 'style.font',
            error: expect.stringMatching(/unknown font resource id 'brand'/i),
          },
          {
            nodePath: '/later/picture',
            storeKey: 'image',
            fieldPath: 'imageProps.src',
            error: expect.stringMatching(/unknown image resource id 'missing_image'/i),
          },
        ],
      };
      const rejected = await push(badValues);
      expect(rejected).toMatchObject({ ...rejection, appliedSimVariables: {} });
      expect(rejected).not.toHaveProperty('deferredUnmountedKeys');

      const validValues = { font: 'zh_CN', image: 'studio_placeholder' };
      expect(await push(validValues)).toMatchObject({
        ok: true,
        deferredUnmountedKeys: ['font', 'image'],
        appliedSimVariables: validValues,
      });
      expect(await push(badValues)).toMatchObject({
        ...rejection,
        appliedSimVariables: validValues,
      });
      expect(await rpc('get_screenshot', { screenId: 'later' })).toMatchObject({
        ok: true,
        screenId: 'later',
      });
      expect(await push(validValues)).toMatchObject({ ok: true, pushedKeys: ['font', 'image'] });
    },
  );

  browserTest(
    'checks delivery chrome in the active root variant and respects manifest registration order',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc, apply } = studio;
      const starter = createClimateHubBenchmarkBundle();
      const { bundle, meta } = applyStudioOpsBatch(
        {
          ...starter,
          projectName: 'Variant Review',
          activeScreenId: 'climate_hub',
          selectedPaths: [],
        },
        {
          ops: [
            { ...blankHome, projectName: 'Variant Review' },
            {
              op: 'insert_nodes',
              parentPath: '/home',
              nodes: [
                {
                  type: 'button',
                  id: 'action',
                  placement: { mode: 'absolute', x: 10, y: 10, width: 64, height: 28 },
                  styleRefs: ['fixture.action'],
                },
              ],
            },
          ],
        },
      );
      const root = bundle.files['root.json'] as { assets: unknown[]; variants?: unknown[] };
      bundle.files['styles/base-late.json'] = {
        type: 'styleSet',
        styles: { 'fixture.action': { borderWidth: 0 } },
      };
      bundle.files['styles/base-early.json'] = {
        type: 'styleSet',
        styles: { 'fixture.action': { bgColor: '#009900' } },
      };
      bundle.files['styles/narrow.json'] = {
        type: 'styleSet',
        styles: { 'fixture.action': { bgColor: '#0066CC' } },
      };
      root.assets.push('styles/base-early.json', 'styles/base-late.json');
      root.variants = [
        {
          when: '${expr(${env.widthPx} == 120)}',
          assets: ['styles/narrow.json'],
        },
      ];
      expect(analyzeDeliveryVisualPreflight(bundle, meta).styleResolutionVerified).toBe(false);

      const zip = buildZipArchive(bundleToArchiveEntries(bundle, meta, 'full-studio'));
      await page.getByTestId('btn-open-import').click();
      await page.getByTestId('input-import-zip').setInputFiles({
        name: 'variant-review.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(zip),
      });
      try {
        await page.getByTestId('input-import-zip').waitFor({ state: 'detached', timeout: 8000 });
      } catch (error) {
        const importError = (await page.locator('.metric-err').allTextContents()).join('\n');
        throw new Error(importError || 'Variant fixture import did not complete', { cause: error });
      }
      expect((await rpc('get_context')).project.projectName).toBe('Variant Review');
      const exportPreflight = () => rpc('export_project', { includeZipBase64: false });
      const wide = await exportPreflight();
      expect(
        wide.deliveryCheck.styleResolutionVerified,
        wide.deliveryCheck.styleResolutionNote,
      ).toBe(true);
      expect(wide).toMatchObject({
        ok: true,
        readyForDelivery: false,
        deliveryCheck: {
          styleResolutionVerified: true,
          visualWarnings: expect.arrayContaining([
            expect.objectContaining({ code: 'button_no_visible_chrome', nodePath: '/home/action' }),
          ]),
        },
      });

      expect((await apply([{ op: 'set_canvas_spec', width: 120, height: 120 }])).ok).toBe(true);
      const narrow = await exportPreflight();
      expect(narrow).toMatchObject({
        ok: true,
        readyForDelivery: true,
        deliveryCheck: { styleResolutionVerified: true, visualWarnings: [] },
      });
    },
  );

  it('aborts pending stdio MCP readiness polling on shutdown without sending mutations', async () => {
    let kernelStatus = 'booting';
    const rpcCalls: Array<{ method?: string }> = [];
    const mockServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/__studio_agent/status')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            requirePairingCode: false,
            sessions: [{ sessionId: 'tab-1', kernelStatus, projectName: 'Test' }],
          }),
        );
        return;
      }
      if (req.url?.startsWith('/__studio_agent/rpc')) {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          rpcCalls.push(JSON.parse(body || '{}'));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result: { ok: true } }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as net.AddressInfo;
    try {
      const runtime = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${addr.port}`,
        autoOpen: false,
      });
      const callPromise = runtime.handleToolCall(
        'studio_apply_ops',
        { ops: [{ op: 'set_canvas_spec', projectName: 'Should Not Send' }] },
        { jsonRpcRequestId: 99 },
      );
      await new Promise((r) => setTimeout(r, 80));
      await runtime.shutdown();
      kernelStatus = 'ready';
      await expect(callPromise).rejects.toThrow(/cancelled/i);
      await new Promise((r) => setTimeout(r, 320));
      expect(rpcCalls).toHaveLength(0);
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('catches non-exhaustive coupled widthDp/heightDp static action conflicts, replaces snake_case style aliases, honors common_props.scrollable, and resolves constant Flex layout in move_node', () => {
    // 1. Coupled widthDp / heightDp static action conflict (493x367 @ density 1.37)
    const coupled = createFixture([blankHome]);
    const root = coupled.bundle.files['root.json'] as {
      assets: unknown[];
      variants?: Array<{ id?: string; when: string; assets: unknown[] }>;
    };
    root.variants = [
      {
        id: 'w_dp',
        when: '${expr(${env.widthDp} == 359.854dp)}',
        assets: [
          {
            type: 'viewScreen',
            id: 'dp_a',
            children: [
              { id: 'btn_a', type: 'button', events: [{ type: 'clicked', action: 'dup_act' }] },
            ],
          },
        ],
      },
      {
        id: 'h_dp',
        when: '${expr(${env.heightDp} == 267.883dp)}',
        assets: [
          {
            type: 'viewScreen',
            id: 'dp_b',
            children: [
              { id: 'btn_b', type: 'button', events: [{ type: 'clicked', action: 'dup_act' }] },
            ],
          },
        ],
      },
    ];
    const conflictMessages = diagnoseBundleCompatibility(coupled.bundle, {
      width: 480,
      height: 480,
      density: 1,
    }).map((d) => d.message);
    expect(conflictMessages.some((m) => m.includes('静态 action "dup_act"'))).toBe(true);

    // 2. patch_nodes replaces edited snake_case style alias while preserving untouched snake_case fields
    const snakeSeed = createFixture([
      blankHome,
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [{ type: 'container', id: 'box' }],
      },
    ]);
    const homeDoc = snakeSeed.bundle.files['screens/home.json'] as JsonUiScreenAsset;
    (homeDoc.children![0] as unknown as { style: Record<string, unknown> }).style = {
      bg_color: '#112233',
      border_width: '2dp',
      border_color: '#445566',
    };
    const patched = applyStudioOpsBatch(
      {
        bundle: snakeSeed.bundle,
        meta: snakeSeed.meta,
        projectName: snakeSeed.projectName,
        activeScreenId: 'home',
        selectedPaths: ['/home/box'],
      },
      {
        ops: [
          {
            op: 'patch_nodes',
            targets: ['/home/box'],
            style: { bgColor: '#AABBCC' },
          },
        ],
      },
    );
    const patchedBox = findNodeInBundle(patched.bundle, '/home/box') as unknown as {
      style: Record<string, unknown>;
    };
    expect(patchedBox.style.bgColor).toBe('#AABBCC');
    expect(patchedBox.style.bg_color).toBeUndefined();
    expect(patchedBox.style.border_width).toBe('2dp');
    expect(patchedBox.style.border_color).toBe('#445566');

    // 3. common_props.scrollable is recognized as intentional scroll in analyzeScreenGeometryHealth
    const scrollSeed = createFixture([
      blankHome,
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          {
            type: 'container',
            id: 'scroller',
            layout: { type: 'flex', flexFlow: 'column', gap: '8dp' },
            placement: { mode: 'absolute', x: '0dp', y: '0dp', width: '480dp', height: '200dp' },
            children: [{ type: 'label', id: 'below', text: 'Below' }],
          },
        ],
      },
    ]);
    const scrollHome = scrollSeed.bundle.files['screens/home.json'] as JsonUiScreenAsset;
    (scrollHome.children![0] as unknown as Record<string, unknown>).common_props = {
      scrollable: true,
    };
    const scrollHealth = analyzeScreenGeometryHealth(
      [
        { path: '/home', id: 'home', type: 'viewScreen', x: 0, y: 0, width: 480, height: 480 },
        {
          path: '/home/scroller',
          parentPath: '/home',
          id: 'scroller',
          type: 'container',
          x: 0,
          y: 0,
          width: 480,
          height: 200,
          scrollable: true,
          layoutType: 'flex',
          flexFlow: 'column',
        },
        {
          path: '/home/scroller/below',
          parentPath: '/home/scroller',
          id: 'below',
          type: 'label',
          x: 8,
          y: 260,
          width: 120,
          height: 30,
        },
      ],
      480,
      480,
      'rect',
      scrollSeed.bundle,
      1,
    );
    expect(scrollHealth.parentClipped).toEqual([]);

    // 4. move_node after patch_nodes into a constant-backed Flex container succeeds with mode='flow'
    const moveSeed = createFixture([
      blankHome,
      {
        op: 'upsert_tokens',
        constants: { 'layouts.row': { type: 'flex', flexFlow: 'row', gap: '8dp' } },
      },
      {
        op: 'insert_nodes',
        parentPath: '/home',
        nodes: [
          { type: 'container', id: 'row_box' },
          { type: 'label', id: 'item', text: 'Before' },
        ],
      },
    ]);
    const moveHome = moveSeed.bundle.files['screens/home.json'] as JsonUiScreenAsset;
    (moveHome.children![0] as unknown as { layout: unknown }).layout = '${constant.layouts.row}';
    const moved = applyStudioOpsBatch(
      {
        bundle: moveSeed.bundle,
        meta: moveSeed.meta,
        projectName: moveSeed.projectName,
        activeScreenId: 'home',
        selectedPaths: ['/home/item'],
      },
      {
        ops: [
          { op: 'patch_nodes', targets: ['/home/item'], text: 'After' },
          { op: 'move_node', path: '/home/item', targetPath: '/home/row_box', position: 'inside' },
        ],
      },
    );
    const movedItem = findNodeInBundle(moved.bundle, '/home/row_box/item');
    expect(movedItem?.labelProps?.text).toBe('After');
    expect(movedItem?.placement?.mode).toBe('flow');
  });

  it('expands templateRef children in inspect_screen and selectedNodes, warns on Flex+absolute full-span, emits autoAdjustments, and cleans archive metadata', () => {
    const built = createFixture([
      {
        op: 'reset_project',
        projectName: 'Smart Cafe Pro',
        width: 480,
        height: 480,
        initialScreenId: 'home',
      },
      {
        op: 'upsert_tokens',
        styles: { 'cafe.card': { bgColor: '#1E293B', radius: '12dp' } },
      },
      {
        op: 'upsert_template',
        templateId: 'drink_card',
        node: {
          type: 'container',
          layout: { type: 'flex', flexFlow: 'column', gap: '6dp' },
          placement: { mode: 'flow', width: 'match', height: '140dp' },
          styleRefs: ['cafe.card'],
          children: [
            { type: 'label', id: 'temp_lbl', text: '93', bindings: { 'labelProps.text': 'temp' } },
            { type: 'button', id: 'select_btn', text: 'Select' },
          ],
        },
      },
      {
        op: 'upsert_screen',
        screenId: 'home',
        replaceExisting: true,
        layout: { type: 'flex', flexFlow: 'column', gap: '12dp' },
        children: [
          {
            type: 'container',
            id: 'row',
            layout: { type: 'flex', flexFlow: 'row', gap: '8dp' },
            placement: { mode: 'flow', width: 'match', height: '160dp' },
            children: [
              { type: 'templateRef', id: 'card_1', templateId: 'drink_card' },
              { type: 'templateRef', id: 'card_2', templateId: 'drink_card' },
            ],
          },
          {
            type: 'container',
            id: 'bad_flex',
            layout: { type: 'flex', flexFlow: 'column', gap: '8dp' },
            placement: { mode: 'flow', width: 'match', height: '100dp' },
            children: [
              {
                type: 'container',
                id: 'overlay_bg',
                placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
              },
              { type: 'label', id: 'pushed_lbl', text: 'Pushed' },
            ],
          },
        ],
      },
      {
        op: 'patch_nodes',
        targets: ['/home/row/card_1'],
        overrideTarget: 'temp_lbl',
        bindingFormat: '{value}°C',
      },
    ]);

    // 1. Style file named from prefix (`styles/cafe.json`, not `styles/hub.json`)
    expect(built.bundle.files['styles/cafe.json']).toBeDefined();
    expect(built.bundle.files['styles/hub.json']).toBeUndefined();

    // 2. Horizontal Flex width:'match' rewrite surfaced via structured autoAdjustments
    expect(built.autoAdjustments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'horizontal_flex_template_width_rewrite',
          templateId: 'drink_card',
          after: { mode: 'flow', width: '120dp', flexGrow: 1 },
        }),
      ]),
    );

    // 3. Flex + full-span absolute child produces explicit compatibility warning
    expect(
      diagnoseBundleCompatibility(built.bundle).some(
        (d) =>
          d.severity === 'warning' &&
          d.nodePath === '/home/bad_flex/overlay_bg' &&
          d.message.includes('绝对定位且铺满尺寸'),
      ),
    ).toBe(true);

    // 4. inspectStudioScreenTree on '/home' auto-expands templateRef children with overrideTarget & bindingFormat
    const snapshot = {
      bundle: built.bundle,
      meta: built.meta,
      projectName: built.projectName,
      activeScreenId: 'home',
      selectedPaths: ['/home/row/card_1/select_btn'],
      frames: [
        {
          path: '/home/row/card_1/select_btn',
          id: 'select_btn',
          type: 'button',
          x: 10,
          y: 80,
          width: 100,
          height: 40,
        },
      ],
      mode: 'design' as const,
      kernelStatus: 'ready' as const,
      historyIndex: 0,
      historyTotal: 1,
      historyLabel: 'init',
    };
    const inspected = inspectStudioScreenTree(snapshot, { screenId: 'home' });
    const rowTree = (inspected.tree.children as Array<Record<string, unknown>>).find(
      (c) => c.id === 'row',
    );
    const card1Tree = (
      (rowTree?.children as Array<Record<string, unknown>> | undefined) ?? []
    ).find((c) => c.id === 'card_1');
    expect(card1Tree?.templateId).toBe('drink_card');
    expect(card1Tree?.children).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/home/row/card_1/temp_lbl',
          isTemplateInstanceChild: true,
          templateInstancePath: '/home/row/card_1',
          overrideTarget: 'temp_lbl',
          bindingFormat: { suffix: '°C' },
        }),
        expect.objectContaining({
          path: '/home/row/card_1/select_btn',
          isTemplateInstanceChild: true,
          templateInstancePath: '/home/row/card_1',
          overrideTarget: 'select_btn',
          lvglBox: { x: 10, y: 80, width: 100, height: 40 },
        }),
      ]),
    );

    // 5. buildStudioDesignContext expands selected template child in selectedNodes
    const ctx = buildStudioDesignContext(snapshot);
    expect(ctx.selectedNodes).toEqual([
      expect.objectContaining({
        path: '/home/row/card_1/select_btn',
        isTemplateInstanceChild: true,
        templateInstancePath: '/home/row/card_1',
        overrideTarget: 'select_btn',
      }),
    ]);

    // 6. Exported studio.meta.json omits empty nodes object
    const fullEntries = bundleToArchiveEntries(built.bundle, built.meta, 'full-studio');
    const metaEntry = fullEntries.find((e) => e.path === 'studio.meta.json');
    expect(metaEntry).toBeDefined();
    const parsedMeta = JSON.parse(new TextDecoder().decode(metaEntry!.data)) as Record<
      string,
      unknown
    >;
    expect(parsedMeta.nodes).toBeUndefined();
  });

  it('resumes pairingCode across browser tab refresh with matching resumeToken and blocks hijacking', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: true, wsHeartbeatIntervalMs: 0 });
    const srv = http.createServer((req, res) => {
      if (!hub.handleHttpRequest(req, res)) {
        res.writeHead(404);
        res.end();
      }
    });
    hub.attachServer(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const port = (srv.address() as net.AddressInfo).port;

    const openWs = () =>
      new Promise<{
        socket: net.Socket;
        messages: Array<Record<string, unknown>>;
        send: (obj: Record<string, unknown>) => void;
        waitFor: (
          pred: (m: Record<string, unknown>) => boolean,
        ) => Promise<Record<string, unknown>>;
        close: () => Promise<void>;
      }>((resolve, reject) => {
        const key = crypto.randomBytes(16).toString('base64');
        const socket = net.connect(port, '127.0.0.1');
        const messages: Array<Record<string, unknown>> = [];
        const waiters: Array<(m: Record<string, unknown>) => void> = [];
        let upgraded = false;
        let buf = Buffer.alloc(0);

        const pushMsg = (m: Record<string, unknown>) => {
          messages.push(m);
          const snapshotWaiters = waiters.slice();
          for (const w of snapshotWaiters) w(m);
        };

        const send = (obj: Record<string, unknown>) => {
          const payload = Buffer.from(JSON.stringify(obj), 'utf8');
          const mask = crypto.randomBytes(4);
          const header =
            payload.length < 126
              ? Buffer.from([0x81, 0x80 | payload.length])
              : Buffer.from([
                  0x81,
                  0x80 | 126,
                  (payload.length >> 8) & 0xff,
                  payload.length & 0xff,
                ]);
          const masked = Buffer.alloc(payload.length);
          for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
          socket.write(Buffer.concat([header, mask, masked]));
        };

        socket.on('connect', () => {
          socket.write(
            [
              'GET /__studio_agent/ws HTTP/1.1',
              `Host: 127.0.0.1:${port}`,
              'Upgrade: websocket',
              'Connection: Upgrade',
              `Sec-WebSocket-Key: ${key}`,
              'Sec-WebSocket-Version: 13',
              '',
              '',
            ].join('\r\n'),
          );
        });
        socket.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          if (!upgraded) {
            const idx = buf.indexOf('\r\n\r\n');
            if (idx < 0) return;
            upgraded = true;
            buf = buf.subarray(idx + 4);
            resolve({
              socket,
              messages,
              send,
              waitFor: (pred) =>
                new Promise((res, rej) => {
                  const found = messages.find(pred);
                  if (found) return res(found);
                  const timer = setTimeout(() => rej(new Error('WS waitFor timeout')), 3000);
                  const fn = (m: Record<string, unknown>) => {
                    if (pred(m)) {
                      clearTimeout(timer);
                      const i = waiters.indexOf(fn);
                      if (i >= 0) waiters.splice(i, 1);
                      res(m);
                    }
                  };
                  waiters.push(fn);
                }),
              close: () =>
                new Promise((res) => {
                  socket.once('close', () => res());
                  socket.destroy();
                }),
            });
          }
          while (buf.length >= 2) {
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) {
              if (buf.length < 4) break;
              len = buf.readUInt16BE(2);
              off = 4;
            }
            if (buf.length < off + len) break;
            const payload = buf.subarray(off, off + len);
            buf = buf.subarray(off + len);
            try {
              pushMsg(JSON.parse(payload.toString('utf8')));
            } catch {
              // ignore
            }
          }
        });
        socket.on('error', reject);
      });

    // 1. Initial tab connects and receives pairingCode + resumeToken
    const tab1 = await openWs();
    const welcome1 = await tab1.waitFor((m) => m.type === 'welcome');
    const originalCode = String(welcome1.pairingCode);
    const originalToken = String(welcome1.resumeToken);
    expect(originalCode).toHaveLength(6);
    expect(originalToken.length).toBeGreaterThanOrEqual(16);
    await tab1.close();
    await new Promise((r) => setTimeout(r, 40));

    // 2. Attacker with wrong resumeToken cannot hijack originalCode
    const attacker = await openWs();
    const attackerWelcome = await attacker.waitFor((m) => m.type === 'welcome');
    attacker.send({
      type: 'hello',
      resumePairingCode: originalCode,
      resumeToken: '00000000000000000000000000000000',
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(attackerWelcome.pairingCode).not.toBe(originalCode);
    expect(attacker.messages.some((m) => m.type === 'pairing_code_updated')).toBe(false);
    await attacker.close();

    // 3. Refreshed tab with valid resumeToken reclaims originalCode AND an in-flight
    //    MCP status probe during the brief refresh window waits seamlessly without 401!
    const statusDuringRefresh = fetch(
      `http://127.0.0.1:${port}/__studio_agent/status?code=${originalCode}`,
    ).then((r) => r.json() as Promise<{ ok: boolean; matched?: boolean }>);
    await new Promise((r) => setTimeout(r, 120));
    const refreshed = await openWs();
    await refreshed.waitFor((m) => m.type === 'welcome');
    refreshed.send({
      type: 'hello',
      resumePairingCode: originalCode,
      resumeToken: originalToken,
    });
    const resumedMsg = await refreshed.waitFor((m) => m.type === 'pairing_code_updated');
    expect(resumedMsg.pairingCode).toBe(originalCode);
    expect(resumedMsg.resumed).toBe(true);
    expect(resumedMsg.resumeToken).not.toBe(originalToken);
    expect(await statusDuringRefresh).toMatchObject({ ok: true, matched: true });

    // 4. Explicit rotation invalidates originalCode immediately WITHOUT triggering a 429 lockout
    //    against the freshly rotated code even when stale clients poll the rotated code repeatedly.
    refreshed.send({ type: 'rotate_pairing_code' });
    const rotated = await refreshed.waitFor(
      (m) => m.type === 'pairing_code_updated' && m.pairingCode !== originalCode,
    );
    const nextCode = String(rotated.pairingCode);
    expect(nextCode).not.toBe(originalCode);
    for (let i = 0; i < 12; i++) {
      const oldRpc = await fetch(`http://127.0.0.1:${port}/__studio_agent/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Studio-Pairing-Code': originalCode,
        },
        body: JSON.stringify({ method: 'get_context', params: {} }),
      });
      expect(oldRpc.status).toBe(401);
    }
    const newStatus = await fetch(`http://127.0.0.1:${port}/__studio_agent/status`, {
      headers: { 'X-Studio-Pairing-Code': nextCode },
    });
    expect(newStatus.status).toBe(200);
    expect(await newStatus.json()).toMatchObject({ ok: true, matched: true });

    await refreshed.close();
    hub.closeAll();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });

  it(
    'runs studio_interact in real LVGL 9.5 Live Play (template button click navigation, slider drag writeback, and export archive hygiene)',
    { timeout: 60000 },
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { rpc, apply } = studio;

      const built = await apply([
        {
          op: 'reset_project',
          projectName: 'Smart Cafe Demo',
          width: 480,
          height: 480,
          initialScreenId: 'home',
        },
        {
          op: 'upsert_tokens',
          styles: {
            'cafe.btn': { bgColor: '#C26D3D', radius: '12dp', textColor: '#FFFFFF' },
          },
        },
        {
          op: 'upsert_template',
          templateId: 'drink_card',
          node: {
            type: 'container',
            layout: {
              type: 'flex',
              flexFlow: 'column',
              gap: '8dp',
              mainAlign: 'center',
              crossAlign: 'center',
            },
            placement: { mode: 'absolute', x: '40dp', y: '80dp', width: '400dp', height: '160dp' },
            style: { bgColor: '#1E293B', radius: '16dp', padding: '16dp' },
            children: [
              {
                type: 'button',
                id: 'select_btn',
                text: 'Brew Now',
                styleRefs: ['cafe.btn'],
                placement: { mode: 'flow', width: '240dp', height: '56dp' },
              },
            ],
          },
        },
        {
          op: 'upsert_screen',
          screenId: 'home',
          replaceExisting: true,
          setInitial: true,
          activate: true,
          layout: { type: 'none' },
          children: [{ type: 'templateRef', id: 'card_1', templateId: 'drink_card' }],
        },
        {
          op: 'upsert_screen',
          screenId: 'brew',
          replaceExisting: true,
          activate: false,
          layout: {
            type: 'flex',
            flexFlow: 'column',
            gap: '18dp',
            mainAlign: 'center',
            crossAlign: 'center',
          },
          style: { bgColor: '#0F172A', padding: '24dp' },
          children: [
            {
              type: 'label',
              id: 'temp_val',
              text: '90',
              bindings: { 'labelProps.text': 'brew_temp_text' },
              bindingFormat: '{value}°C',
              style: { textColor: '#F8FAFC', fontSize: 28 },
            },
            {
              type: 'slider',
              id: 'temp_slider',
              rangeProps: { min: 80, max: 100, value: 90, step: 1 },
              bindings: { 'rangeProps.value': 'brew_temp' },
              events: [{ type: 'valueChanged', action: 'set_brew_temp' }],
              placement: { mode: 'flow', width: '320dp', height: '24dp' },
            },
            {
              type: 'label',
              id: 'pre_infuse_lbl',
              text: 'false',
              bindings: { 'labelProps.text': 'pre_infuse' },
              style: { textColor: '#94A3B8', fontSize: 16 },
            },
            {
              type: 'switch',
              id: 'pre_infuse_sw',
              toggleProps: { checked: false },
              bindings: { 'toggleProps.checked': 'pre_infuse' },
              events: [{ type: 'valueChanged', action: 'toggle_pre_infuse' }],
              placement: { mode: 'flow', width: '64dp', height: '34dp' },
            },
            {
              type: 'button',
              id: 'back_btn',
              text: 'Back',
              styleRefs: ['cafe.btn'],
              placement: { mode: 'flow', width: '160dp', height: '48dp' },
            },
          ],
        },
        { op: 'wire_flow', sourcePath: '/home/card_1/select_btn', targetScreenId: 'brew' },
        { op: 'wire_flow', sourcePath: '/brew/back_btn', targetScreenId: 'home' },
      ]);
      expect(built.ok).toBe(true);

      // 1. Export project verifies layout alignment, projectName ZIP slug, and fontSet notes
      const exported = await rpc('export_project', {
        layout: 'full-project',
        includeZipBase64: true,
        includeScreenshots: true,
      });
      expect(exported.ok).toBe(true);
      expect(exported.archive.layout).toBe('full-project');
      expect(exported.archive.fileName).toBe('brookesia-studio-project-smart-cafe-demo.zip');
      expect(exported.archive.files).toContain('runtime/styles/cafe.json');
      expect(exported.archive.files).not.toContain('runtime/styles/hub.json');
      expect(exported.deliveryCheck.bindingFormatNotes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodePath: '/brew/temp_val',
            formattedPreview: '90°C',
          }),
        ]),
      );

      // 2. studio_interact click on templateRef child navigates /home -> /brew in real LVGL Live Play
      const clicked = await rpc('interact', {
        action: 'click',
        targetPath: '/home/card_1/select_btn',
        includeScreenshot: true,
      });
      expect(clicked.ok).toBe(true);
      expect(clicked.mode).toBe('interactive');
      expect(clicked.activeScreenId).toBe('brew');
      expect(clicked.navigated).toBe(true);
      expect(clicked.screenshotPngBase64?.length).toBeGreaterThan(100);

      // 3. studio_interact click on switch toggles & writes back pre_infuse to peer label
      const toggled = await rpc('interact', {
        action: 'click',
        targetPath: '/brew/pre_infuse_sw',
        includeScreenshot: false,
      });
      expect(toggled.ok).toBe(true);
      expect(toggled.writebackApplied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            storeKey: 'pre_infuse',
            value: 'true',
            syncedTargets: expect.arrayContaining(['/brew/pre_infuse_lbl']),
          }),
        ]),
      );

      // 4. studio_interact drag on slider completes swiftly & writes back brew_temp
      const dragT0 = Date.now();
      const dragged = await rpc('interact', {
        action: 'drag',
        targetPath: '/brew/temp_slider',
        fromRatio: 0.5,
        toRatio: 0.9,
        includeScreenshot: true,
      });
      expect(Date.now() - dragT0).toBeLessThan(6000);
      expect(dragged.ok).toBe(true);
      expect(dragged.activeScreenId).toBe('brew');
      expect(dragged.writebackApplied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            storeKey: 'brew_temp',
            syncedTargets: expect.arrayContaining(['/brew/temp_val']),
          }),
        ]),
      );
      expect(Number(dragged.appliedSimVariables.brew_temp)).toBeGreaterThan(90);

      // 5. studio_interact click on /brew/back_btn navigates back to /home
      const backClick = await rpc('interact', {
        action: 'click',
        targetPath: '/brew/back_btn',
        includeScreenshot: false,
      });
      expect(backClick.ok).toBe(true);
      expect(backClick.activeScreenId).toBe('home');
      expect(backClick.navigated).toBe(true);

      // 6. studio_interact exit_live_play cleanly returns Studio to Design mode
      const exited = await rpc('interact', {
        action: 'exit_live_play',
        includeScreenshot: false,
      });
      expect(exited.ok).toBe(true);
      expect(exited.mode).toBe('design');

      // 7. Negative delivery preflight catches bound numeric label without unit/bindingFormat,
      //    and Chinese projectName is preserved in the export ZIP filename instead of activeScreenId.
      const cnProject = await apply([
        {
          op: 'reset_project',
          projectName: '意式咖啡机面板',
          width: 480,
          height: 480,
          initialScreenId: 'params',
        },
        {
          op: 'upsert_screen',
          screenId: 'params',
          replaceExisting: true,
          activate: true,
          layout: { type: 'flex', flexFlow: 'column', gap: '12dp' },
          style: { bgColor: '#0F172A', padding: '20dp' },
          children: [
            {
              type: 'label',
              id: 'pressure_val',
              text: '9',
              bindings: { 'labelProps.text': 'brew_pressure' },
              style: { textColor: '#F8FAFC', fontSize: 24 },
            },
          ],
        },
      ]);
      expect(cnProject.ok).toBe(true);
      const cnExport = await rpc('export_project', {
        layout: 'runtime-only',
        includeZipBase64: false,
        includeScreenshots: false,
      });
      expect(cnExport.ok).toBe(true);
      expect(cnExport.archive.fileName).toBe('brookesia-json-ui-v011-意式咖啡机面板.zip');
      expect(cnExport.readyForDelivery).toBe(false);
      expect(cnExport.deliveryCheck.visualWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'bound_numeric_label_missing_unit',
            nodePath: '/params/pressure_val',
          }),
        ]),
      );
    },
  );

  it('connects stdio MCP when BROOKESIA_STUDIO_URL contains userinfo including valid @ in path/query/fragment', async () => {
    const authHeaders: string[] = [];
    const pairingHeaders: string[] = [];
    const seenPaths: string[] = [];
    const srv = http.createServer((req, res) => {
      authHeaders.push(String(req.headers.authorization || ''));
      seenPaths.push(String(req.url || ''));
      if (req.url?.includes('/__studio_agent/status')) {
        pairingHeaders.push(String(req.headers['x-studio-pairing-code'] || ''));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            requirePairingCode: false,
            sessions: [{ sessionId: 'sess-auth', kernelStatus: 'ready' }],
          }),
        );
        return;
      }
      if (req.url?.includes('/__studio_agent/rpc')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, sessionId: 'sess-auth', result: { ok: true, hello: 'userinfo' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as net.AddressInfo).port;
    const validUrls = [
      `http://alice:s3cr%3At@127.0.0.1:${port}/@me?email=a@b.com#section@1`,
      `http://alice:s3cr%3At@127.0.0.1:${port}?email=a@b.com`,
      `http://alice:s3cr%3At@127.0.0.1:${port}/mcp?code=CODE77&email=a%40b.com`,
      `http://alice:s3cr%3At@127.0.0.1:${port}?email=studio.team%2Bui%40test.example.org`,
      `http://alice:s3cr%3At@127.0.0.1:${port}?a@b.com`,
      `http://alice:s3cr%3At@127.0.0.1:${port}/@me?@handle#section@1.5`,
      `http://alice:s3cr%3At@127.0.0.1:${port}/#section@1.5`,
      `http://alice:s3cr%3At@127.0.0.1:${port}#section@1.5`,
      `http://alice:s3cr%3At@127.0.0.1:${port}?handle@x`,
      `http://alice:s3cr%3At@127.0.0.1:${port}/?@handle`,
    ];
    try {
      const expectedAuth = `Basic ${Buffer.from('alice:s3cr:t', 'utf8').toString('base64')}`;
      for (const studioUrl of validUrls) {
        const runtime = createStudioMcpRuntime({ studioUrl, autoOpen: false });
        try {
          const resp = await runtime.handleRpcMessage({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'studio_get_context', arguments: {} },
          });
          const parsed = JSON.parse(resp.result.content[0].text);
          expect(parsed).toMatchObject({ ok: true, hello: 'userinfo' });
        } finally {
          await runtime.shutdown();
        }
      }
      expect(authHeaders.length).toBeGreaterThanOrEqual(2 * validUrls.length);
      expect(authHeaders.every((h) => h === expectedAuth)).toBe(true);
      expect(pairingHeaders).toContain('CODE77');
      expect(seenPaths.some((p) => p.startsWith('/@me/__studio_agent/status'))).toBe(true);
      expect(seenPaths.every((p) => /^\/(?:@me\/)?__studio_agent\//.test(p))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('rejects ambiguous BROOKESIA_STUDIO_URL before any request, regardless of suffix syntax', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    try {
      const suffixes = [
        '?x=1@127.0.0.1:5178!foo', '?x=1@localhost.', '?x=1@name-', '?x=1@name%09',
        '?x=1@name%21foo', '#x=1@a_b', '?x=1@[::ffff:127.0.0.1]', '?x=1@1.2.3.4.5',
        '?x=1@name.123', '/part@name/', '/part%40name/../', '/part@name/../',
        '?x=1@name:5178%zz', '?x=%zz%40name:5178%2f', '/%zz%2540name/',
        `?x=1%${'25'.repeat(12)}40name`, '#x=1%25%34%30name', '?email=a@b.com&x=1@name',
        '?email=a@b.123', '?email=a@b_.com', '?email=a@b.com:5178',
      ];
      for (const suffix of suffixes) {
        const rt = createStudioMcpRuntime({
          studioUrl: `https://example:sample@studio.invalid${suffix}`,
          autoOpen: false,
        });
        try {
          await expect(rt.ensureConnectedStudioReady(), suffix).rejects.toThrow(
            /Invalid BROOKESIA_STUDIO_URL/,
          );
        } finally {
          await rt.shutdown();
        }
      }
      expect(request.mock.calls.length).toBe(0);
    } finally {
      request.mockRestore();
    }
  });

  it('keeps the configured destination out of stdio transport errors and stderr', async () => {
    const host = 'studio.invalid';
    const logs: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((message) => {
      logs.push(String(message));
      return true;
    });
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error(host));
    const rt = createStudioMcpRuntime({
      studioUrl: `https://example:p%40ss@${host}/mcp?code=CODE77`,
      autoOpen: false,
      project: 'existing',
    });
    try {
      const ready = () => Response.json({ ok: true, sessions: [{ kernelStatus: 'ready' }] });
      const limited = () =>
        Response.json({ error: host }, { status: 429, headers: { 'Retry-After': host } });
      request
        .mockResolvedValueOnce(limited())
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: host } }))
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce(limited())
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce(new Response(null, { status: 502 }))
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce(Response.json({ ok: true, result: { ok: true }, sessionId: 'tab' }));
      const call = () => rt.handleToolCall('studio_get_context');
      for (const expected of [/Retry after/, /HTTP 307/, /rate limited/, /HTTP 502/]) {
        const error = await call().catch((err: Error) => err.message);
        expect(error).toMatch(expected);
        expect(error).not.toContain(host);
      }
      await call();
      const boundError = await call().catch((err: Error) => err.message);
      expect(boundError).toMatch(/bound.*unreachable/);
      expect(boundError).not.toContain(host);
      expect(logs.join('')).toContain('--project');
      expect(logs.join('')).not.toContain(host);
      const auth = `Basic ${Buffer.from('example:p@ss').toString('base64')}`;
      for (const [, init] of request.mock.calls) {
        expect(init?.redirect).toBe('manual');
        expect(new Headers(init?.headers).get('Authorization') === auth).toBe(true);
      }
    } finally {
      await rt.shutdown();
      request.mockRestore();
      stderr.mockRestore();
    }
  });

  it('fails fast with redacted error on unparsable BROOKESIA_STUDIO_URL, split-credential hosts, double-encoded paths, and secret redirects', async () => {
    const cases = [
      { url: 'http://alice:TopSecretPass99@127.0.0.1:99999', secrets: ['TopSecretPass99'] },
      { url: 'http://alice:p@ssw0rd?x=1@127.0.0.1:99999', secrets: ['ssw0rd'] },
      { url: 'http://alice:p@ss.local?x=1@127.0.0.1', secrets: ['ss.local'] },
      { url: 'http://alice:p@ss.local#x=1@127.0.0.1', secrets: ['ss.local'] },
      { url: 'http://alice:p@ss.local?x=1@127.0.0.1%2F', secrets: ['ss.local'] },
      { url: 'http://alice:p@127.0.0.1:5178?x=1@evil.com', secrets: ['evil.com'] },
      { url: 'alice:BareSecret42@127.0.0.1:99999', secrets: ['BareSecret42'] },
      { url: 'http:alice:SchemeLessSlashSecret@127.0.0.1:5178/', secrets: ['SchemeLessSlashSecret'] },
      { url: 'http://alice:bad%zzPass@127.0.0.1:5178', secrets: ['bad%zzPass'] },
      {
        url: 'http://127.0.0.1:99999/?jwt=JwtSec1&bearer=BearSec2&x=1;access_token=SemiSec3&next=http://bob:NestSec4@evil/#password=HashSec5',
        secrets: ['JwtSec1', 'BearSec2', 'SemiSec3', 'NestSec4', 'HashSec5'],
      },
    ];
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    try {
      for (const c of cases) {
        const rt = createStudioMcpRuntime({ studioUrl: c.url, autoOpen: false });
        try {
          const res = await rt.handleRpcMessage({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'studio_get_context', arguments: {} },
          });
          const text = res.result.content[0].text;
          expect(text).toMatch(/Invalid BROOKESIA_STUDIO_URL/);
          for (const s of c.secrets) expect(text).not.toContain(s);
        } finally {
          await rt.shutdown();
        }
      }
      expect(request.mock.calls.length).toBe(0);
    } finally {
      request.mockRestore();
    }

    // Encoded / double-encoded / slash-separated credential paths on unreachable host must NEVER echo path segments.
    const tmpSrv = http.createServer();
    await new Promise<void>((resolve) => tmpSrv.listen(0, '127.0.0.1', resolve));
    const closedPort = (tmpSrv.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => tmpSrv.close(() => resolve()));
    for (const [pathSuffix, secret] of [
      ['/alice%3ASecretPath99%40host/', 'SecretPath99'],
      ['/alice%253ADoubleEncSec%2540host/', 'DoubleEncSec'],
      ['/alice:SlashSec/sub%40host/', 'SlashSec'],
    ] as const) {
      const encPathRt = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${closedPort}${pathSuffix}`,
        autoOpen: false,
      });
      try {
        const res = await encPathRt.handleRpcMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        });
        const text = res.result.content[0].text;
        expect(text).toContain('not reachable');
        expect(text).not.toContain(secret);
        expect(text).not.toContain('127.0.0.1');
      } finally {
        await encPathRt.shutdown();
      }
    }

    // Redirect Locations (no-port promoted password, double-encoded path, scheme-less, sensitive query/hash) must never echo secrets.
    const redirectCases = [
      { loc: 'https://destination.invalid/', secrets: ['destination.invalid'] },
      { loc: 'http://user:dirSecret99@127.0.0.1:99999/?password=redirPw88', secrets: ['dirSecret99', 'redirPw88'] },
      { loc: 'http://alice:p@segSecret123.local?x=1@127.0.0.1', secrets: ['segSecret123'] },
      { loc: 'http://127.0.0.1:5178/alice%253ADoubleRedirSec%2540host/', secrets: ['DoubleRedirSec'] },
      { loc: 'http:alice:ColonSecret77@host/', secrets: ['ColonSecret77'] },
      {
        loc: 'https://other.example/cb?jwt=Jwt1&bearer=Bear2&x=1;access_token=Tok3&next=http://bob:Nest4@evil/#password=Hash5',
        secrets: ['Jwt1', 'Bear2', 'Tok3', 'Nest4', 'Hash5'],
      },
    ];
    for (const rc of redirectCases) {
      const redirSrv = http.createServer((_req, res) => {
        res.writeHead(302, { Location: rc.loc });
        res.end();
      });
      await new Promise<void>((resolve) => redirSrv.listen(0, '127.0.0.1', resolve));
      const redirPort = (redirSrv.address() as net.AddressInfo).port;
      const redirRt = createStudioMcpRuntime({
        studioUrl: `http://127.0.0.1:${redirPort}`,
        autoOpen: false,
      });
      try {
        const res = await redirRt.handleRpcMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'studio_get_context', arguments: {} },
        });
        const text = res.result.content[0].text;
        expect(text).toMatch(/Refusing to follow HTTP 302 redirect/);
        expect(text).not.toContain('127.0.0.1');
        for (const s of rc.secrets) {
          expect(text).not.toContain(s);
        }
      } finally {
        await redirRt.shutdown();
        await new Promise<void>((resolve) => redirSrv.close(() => resolve()));
      }
    }
  });

  browserTest(
    'cancels buffered inspector inputs on Escape, allows typing commas in dropdown options, and keeps event/animation IDs unique',
    async (ctx) => {
      const studio = await openStudio();
      if (!studio) return ctx.skip();
      const { page, rpc } = studio;

      // Seed a screen with a label and a dropdown.
      const seeded = await rpc('apply_ops', {
        ops: [
          {
            op: 'upsert_screen',
            screenId: 'ux_check',
            replaceExisting: true,
            activate: true,
            layout: { type: 'flex', flexFlow: 'column', gap: '8dp' },
            children: [
              { type: 'label', id: 'lbl_esc', text: 'OriginalText' },
              {
                type: 'dropdown',
                id: 'dd_opts',
                dropdownProps: { options: ['Apple'], selectedIndex: 0 },
              },
            ],
          },
        ],
      });
      expect(seeded.ok).toBe(true);

      // 1. Escape on BufferedInput must NOT commit the typed value.
      await page.getByTestId('left-tab-layers').click();
      await page.getByTestId('layer-row-/ux_check/lbl_esc').click();
      const textInput = page.getByTestId('inspector-input-label-text');
      await textInput.waitFor();
      await textInput.click();
      await textInput.fill('ShouldBeCancelled');
      await textInput.press('Escape');
      const afterEsc = await rpc('inspect_screen', { screenId: 'ux_check', includeScreenshot: false });
      expect(JSON.stringify(afterEsc)).toContain('OriginalText');
      expect(JSON.stringify(afterEsc)).not.toContain('ShouldBeCancelled');

      // 2. Dropdown options input preserves typed commas and commits on Enter.
      await page.getByTestId('layer-row-/ux_check/dd_opts').click();
      const ddInput = page.getByTestId('dropdown-options-input');
      await ddInput.waitFor();
      await ddInput.click();
      await ddInput.fill('');
      await ddInput.type('Apple, Banana, Cherry');
      expect(await ddInput.inputValue()).toBe('Apple, Banana, Cherry');
      await ddInput.press('Enter');
      await expect.poll(async () => {
        const snap = await rpc('inspect_screen', { screenId: 'ux_check', includeScreenshot: false });
        return JSON.stringify(snap);
      }).toContain('Cherry');

      // 3. Event action names stay unique after deleting index 0 and re-adding, and Escape cancels BufferedActionInput.
      await page.getByTestId('right-tab-interaction').click();
      await page.getByTestId('btn-add-event').click();
      await page.getByTestId('btn-add-event').click();
      await expect.poll(() => page.getByTestId('event-action-0').inputValue()).toBe('dd_opts_action_1');
      await expect.poll(() => page.getByTestId('event-action-1').inputValue()).toBe('dd_opts_action_2');
      const act0 = page.getByTestId('event-action-0');
      await act0.click();
      await act0.fill('renamed_cancelled');
      await act0.press('Escape');
      await expect.poll(() => act0.inputValue()).toBe('dd_opts_action_1');
      await page.locator('[title="删除事件"], [title="Delete event"]').first().click();
      await page.getByTestId('btn-add-event').click();
      await expect.poll(async () => {
        const a0 = await page.getByTestId('event-action-0').inputValue();
        const a1 = await page.getByTestId('event-action-1').inputValue();
        return Boolean(a0 && a1 && a0 !== a1);
      }).toBe(true);
    },
  );
});
