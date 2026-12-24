import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import * as os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createStudioAgentHub } from '../bin/studio-agent-hub.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const distDir = path.join(pkgRoot, 'dist');
const require = createRequire(import.meta.url);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.data': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function startStaticServer(rootDir, hub) {
  const server = http.createServer((req, res) => {
    if (hub?.handleHttpRequest(req, res)) return;
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/') relPath = '/index.html';
    const fullPath = path.resolve(rootDir, `.${relPath}`);
    if (
      !fullPath.startsWith(rootDir) ||
      !fs.existsSync(fullPath) ||
      fs.statSync(fullPath).isDirectory()
    ) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  });
  hub?.attachServer(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

function findChromeExecutable() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

async function verifyAgentRegressions(browser) {
  const hub = createStudioAgentHub({ requirePairingCode: false, wsHeartbeatIntervalMs: 0 });
  const { server, url } = await startStaticServer(distDir, hub);
  const page = await browser.newPage({ viewport: { width: 1520, height: 920 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  const flowMessages = [];
  page.on('console', (msg) => {
    if (/\[studio_wasm\]|Screen flow transition:/.test(msg.text())) flowMessages.push(msg.text());
  });
  try {
    const rpc = async (method, params = {}) => {
      const response = await page.request.post(`${url}__studio_agent/rpc`, {
        data: { method, params },
        timeout: 20000,
      });
      const body = await response.json();
      assert.equal(response.status(), 200, JSON.stringify(body));
      return body.result;
    };
    const waitForLiveScreen = async (screenId) => {
      try {
        await page
          .getByTestId('artboard-live-badge')
          .filter({ hasText: `/${screenId}` })
          .waitFor({ timeout: 10000 });
      } catch (err) {
        throw new Error(`Live Play did not reach /${screenId}: ${flowMessages.join('\n')}`, {
          cause: err,
        });
      }
    };
    const inspectBox = async (targetPath) => {
      const { tree } = await rpc('inspect_screen', { targetPath });
      assert.ok(tree.lvglBox, `Missing LVGL frame for ${targetPath}`);
      return tree.lvglBox;
    };
    const clickWidget = async (targetPath) => {
      const frame = await inspectBox(targetPath);
      const canvas = await page.locator('#canvas').boundingBox();
      const { project } = await rpc('get_context');
      assert.ok(canvas);
      await page.mouse.click(
        canvas.x + ((frame.x + frame.width / 2) * canvas.width) / project.resolution.width,
        canvas.y + ((frame.y + frame.height / 2) * canvas.height) / project.resolution.height,
        { delay: 100 },
      );
    };

    await page.goto(url, { waitUntil: 'networkidle' });
    await page
      .getByTestId('studio-statusbar')
      .filter({ hasText: /Kernel Ready|内核就绪/ })
      .waitFor({ timeout: 15000 });
    await page
      .locator('[data-testid="btn-agent-popover"][title*="Agent 实时桥已连接"]')
      .waitFor({ timeout: 15000 });
    const setup = await rpc('apply_ops', {
      includeScreenshot: false,
      ops: [
        { op: 'reset_project', initialScreenId: 'home', width: 480, height: 480 },
        {
          op: 'upsert_screen',
          screenId: 'scene_settings',
          activate: false,
          mountMode: 'dynamic',
        },
        {
          op: 'upsert_template',
          templateId: 'back_button',
          node: {
            type: 'button',
            style: { bgColor: '#334455' },
            children: [
              { type: 'label', id: 'caption', text: 'Back', style: { font: '${font.default}' } },
            ],
          },
        },
        {
          op: 'instantiate_template',
          parentPath: '/scene_settings',
          templateId: 'back_button',
          id: 'back',
        },
        { op: 'patch_nodes', targets: ['/scene_settings/back'], text: '返回' },
        {
          op: 'insert_nodes',
          parentPath: '/home',
          nodes: [
            { type: 'button', id: 'open', text: 'Scene', style: { bgColor: '#334455' } },
            {
              type: 'slider',
              id: 'slider',
              placement: { mode: 'flow', width: '120dp', height: '20dp' },
              rangeProps: { min: 0, max: 1, value: 0 },
              bindings: { 'rangeProps.value': 'shared' },
              partStyles: { indicator: { style: { bgColor: '#00FF00' } } },
            },
            {
              type: 'switch',
              id: 'toggle',
              placement: { mode: 'flow', width: '80dp', height: '32dp' },
              checked: false,
              bindings: { 'toggleProps.checked': 'shared' },
              partStyles: { indicator: { stateStyles: { checked: { bgColor: '#FF0033' } } } },
            },
          ],
        },
        { op: 'wire_flow', sourcePath: '/home/open', targetScreenId: 'scene_settings' },
        { op: 'wire_flow', sourcePath: '/scene_settings/back', targetScreenId: 'home' },
      ],
    });
    assert.equal(setup.ok, true, JSON.stringify(setup));
    assert.equal(setup.activeScreenId, 'home');

    const exportParams = { includeZipBase64: false };
    const validExport = await rpc('export_project', exportParams);
    assert.equal(validExport.geometryCheckCompleted, true);
    assert.equal(validExport.readyForDelivery, true, JSON.stringify(validExport.deliveryCheck));
    const [download, exportWithDownload] = await Promise.all([
      page.waitForEvent('download'),
      rpc('export_project', { triggerBrowserDownload: true }),
    ]);
    assert.equal(download.suggestedFilename(), exportWithDownload.archive.fileName);
    assert.deepEqual(
      fs.readFileSync(await download.path()),
      Buffer.from(exportWithDownload.archive.zipBase64, 'base64'),
    );

    const slider = await inspectBox('/home/slider');
    const toggle = await inspectBox('/home/toggle');
    const bindingPixels = (screenshotPngBase64) =>
      page.evaluate(
        async ({ png, slider, toggle }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(image, 0, 0);
          const countColor = (box, rgb) => {
            const { data } = ctx.getImageData(box.x, box.y, box.width, box.height);
            let count = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (rgb.every((channel, j) => Math.abs(channel - data[i + j]) < 32)) count++;
            }
            return count;
          };
          return {
            slider: countColor(slider, [0, 255, 0]),
            toggle: countColor(toggle, [255, 0, 51]),
          };
        },
        { png: screenshotPngBase64, slider, toggle },
      );

    const beforePush = await rpc('get_screenshot');
    assert.deepEqual(await bindingPixels(beforePush.screenshotPngBase64), { slider: 0, toggle: 0 });
    const pushed = await rpc('simulate_bindings', {
      values: { shared: 1 },
      includeScreenshot: true,
    });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.equal(pushed.appliedSimVariables.shared, '1');
    const afterPush = await bindingPixels(pushed.screenshotPngBase64);
    assert.ok(afterPush.slider > 50 && afterPush.toggle > 50, JSON.stringify(afterPush));

    const verifyRollback = async (screenId, targetPath, resize) => {
      const before = await rpc('get_context');
      assert.equal(before.activeScreenId, screenId);
      assert.equal(before.project.mode, 'interactive');
      const rejected = await rpc('apply_ops', {
        includeScreenshot: false,
        ops: [
          ...(resize ? [{ op: 'set_canvas_spec', width: 432, height: 480 }] : []),
          {
            op: 'patch_nodes',
            targets: [targetPath],
            placement: { width: 'invalid-width' },
          },
        ],
      });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.stage, 'lvgl_wasm_validation');
      assert.equal(rejected.rolledBack, true, JSON.stringify(rejected));
      const after = await rpc('get_context');
      assert.equal(after.project.mode, 'interactive');
      assert.equal(after.activeScreenId, screenId);
      assert.deepEqual(after.project.resolution, before.project.resolution);
      assert.deepEqual(after.selectedPaths, before.selectedPaths);
      assert.deepEqual(after.history, before.history);
    };
    await page.getByTestId('btn-mode-interactive').click();
    await waitForLiveScreen('home');
    await verifyRollback('home', '/home/open', false);
    for (const resize of [false, true]) {
      await clickWidget('/home/open');
      await waitForLiveScreen('scene_settings');
      await verifyRollback('scene_settings', '/scene_settings/back', resize);
      await clickWidget('/scene_settings/back');
      await waitForLiveScreen('home');
    }
    const afterReturn = await rpc('get_screenshot');
    const replayed = await bindingPixels(afterReturn.screenshotPngBase64);
    assert.ok(replayed.slider > 50 && replayed.toggle > 50, JSON.stringify(replayed));

    await page.getByTestId('btn-mode-design').click();
    await page.getByTestId('btn-open-import').click();
    await page.getByTestId('import-tab-json').click();
    const importText = page.locator('textarea.json-textarea');
    const loadText = page.getByRole('button', { name: '解析文本并载入画布' });
    const sameScreenBundle = (width) => ({
      files: {
        'root.json': { version: '0.1.1', assets: ['screens/home.json'] },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          placement: { mode: 'absolute', width, height: 'match' },
        },
      },
    });
    const beforeInvalidImport = await rpc('get_context');
    const exportBeforeInvalidImport = await rpc('export_project', exportParams);
    await importText.fill(JSON.stringify(sameScreenBundle('invalid-width')));
    await loadText.click();
    await page.getByText(/Parse error:/).waitFor();
    const invalidExport = await rpc('export_project', exportParams);
    assert.equal(invalidExport.activeScreenId, exportBeforeInvalidImport.activeScreenId);
    assert.deepEqual(invalidExport.deliveryCheck, exportBeforeInvalidImport.deliveryCheck);
    assert.deepEqual((await rpc('get_context')).history, beforeInvalidImport.history);

    await importText.fill(JSON.stringify(sameScreenBundle('match')));
    await loadText.click();
    await importText.waitFor({ state: 'hidden' });
    const recoveredExport = await rpc('export_project', exportParams);
    assert.equal(recoveredExport.geometryCheckCompleted, true);
    assert.equal(
      recoveredExport.readyForDelivery,
      true,
      JSON.stringify(recoveredExport.deliveryCheck),
    );
    const blocked = await rpc('apply_ops', {
      ops: [{ op: 'set_project_name', name: 'Unexpected edit' }],
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /read-only/);
    await page.reload();
    await page.getByText(/当前内容来自只读 Runtime/).waitFor();
  } finally {
    await page.close();
    hub.closeAll();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function run() {
  if (!fs.existsSync(distDir)) {
    throw new Error(`dist/ not found at ${distDir}. Run build first.`);
  }
  const { chromium } = require('playwright');
  const { server, url } = await startStaticServer(distDir);
  const consoleErrors = [];

  const executablePath = findChromeExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  try {
    await verifyAgentRegressions(browser);
    const page = await browser.newPage({ viewport: { width: 1520, height: 920 }, locale: 'zh-CN' });
    page.setDefaultTimeout(15000);
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(url, { waitUntil: 'networkidle' });

    // Wait for gui-wasm kernel readiness
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="studio-statusbar"]');
        const state = el?.getAttribute('data-kernel-state');
        return state === 'ready' || state === 'error';
      },
      null,
      { timeout: 15000 },
    );

    const bootState = await page
      .locator('[data-testid="studio-statusbar"]')
      .getAttribute('data-kernel-state');
    const bootStatus = await page.locator('[data-testid="studio-statusbar"]').innerText();
    if (bootState !== 'ready') {
      throw new Error(`WASM kernel failed to boot: ${bootStatus}`);
    }

    // 0. Verify Quickstart banner & Starter Templates Library (switch to Smart Watch circle template and verify)
    const quickstartVisible = await page.locator('[data-testid="quickstart-banner"]').isVisible();
    await page.locator('[data-testid="btn-open-starter-templates"]').click();
    await page.locator('[data-testid="starter-card-smart_watch"]').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready' &&
        Boolean(document.querySelector('[data-testid="circle-bezel-outline"]')),
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(220);
    const watchStatus = await page.locator('[data-testid="studio-statusbar"]').innerText();
    if (watchStatus.includes('⚠') || watchStatus.includes('Parse error')) {
      throw new Error(`Smart Watch starter template failed: ${watchStatus}`);
    }
    const watchScreenshotPath = path.join(os.tmpdir(), 'studio-smart-watch-starter.png');
    await page.screenshot({ path: watchScreenshotPath });

    // Also verify Desktop Hub (800x480), Blank Starter, and back to Climate Hub
    for (const tplId of ['desktop_hub', 'blank_starter', 'climate_hub']) {
      await page.locator('[data-testid="btn-open-starter-templates"]').click();
      await page.locator(`[data-testid="starter-card-${tplId}"]`).click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="studio-statusbar"]')
            ?.getAttribute('data-kernel-state') === 'ready',
        null,
        { timeout: 15000 },
      );
      await page.waitForTimeout(180);
      const tplStatus = await page.locator('[data-testid="studio-statusbar"]').innerText();
      if (tplStatus.includes('⚠') || tplStatus.includes('Parse error')) {
        throw new Error(`Starter template ${tplId} failed: ${tplStatus}`);
      }
    }

    // 1. Create a fresh Free screen artboard via "+ 新建" and verify empty-canvas guide appears
    const basicModeHiddenPath = await page.locator('[data-testid="inspector-path"]').count();
    if (basicModeHiddenPath !== 0) {
      throw new Error('Expected inspector-path to be hidden in Basic mode by default');
    }
    await page.locator('[data-testid="inspector-mode-pro"]').click();
    await page.locator('[data-testid="btn-create-screen"]').click();
    await page.waitForTimeout(250);
    const emptyGuideVisible = await page.locator('[data-testid="empty-canvas-guide"]').isVisible();

    // 2. Draw Container card on /free_screen using top quick draw tool
    await page.locator('[data-testid="tool-draw-container"]').click();
    const svgBox = await page.locator('[data-testid="canvas-overlay"]').boundingBox();
    if (!svgBox) throw new Error('canvas-overlay bounding box missing');

    await page.mouse.move(svgBox.x + 24, svgBox.y + 24);
    await page.mouse.down();
    await page.mouse.move(svgBox.x + 216, svgBox.y + 190, { steps: 6 });
    const drawPreview = await page.locator('[data-testid="draw-preview-box"] text').textContent();
    await page.mouse.up();
    await page.waitForTimeout(200);

    // Style container_1 with vertical gradient, sky border, and 18dp radius
    await page.locator('[data-testid="inspector-style-bgColor"]').fill('#132138');
    await page.locator('[data-testid="inspector-style-bgGradientColor"]').fill('#1E3A5F');
    await page
      .locator('[data-testid="inspector-style-bgGradientDirection"]')
      .selectOption('vertical');
    await page.locator('[data-testid="inspector-style-borderColor"]').fill('#38BDF8');
    await page.locator('[data-testid="inspector-style-radius"]').fill('18dp');
    await page.waitForTimeout(180);

    // 3. Insert Image (built-in placeholder PNG -> MEMFS -> LVGL LodePNG) and Label inside container_1
    await page.locator('[data-testid="left-tab-widgets"]').click();
    await page.locator('[data-testid="widget-insert-image"]').click();
    await page.waitForTimeout(200);

    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="layer-row-/free_screen/container_1"]').click();
    await page.locator('[data-testid="left-tab-widgets"]').click();
    await page.locator('[data-testid="widget-insert-label"]').click();
    await page.waitForTimeout(180);

    await page.locator('[data-testid="inspector-input-x"]').fill('12dp');
    await page.locator('[data-testid="inspector-input-y"]').fill('104dp');
    await page.locator('[data-testid="inspector-input-label-text"]').fill('主卧传感器 · 在线');
    await page.waitForTimeout(200);

    // 4. Extract container_1 into a reusable viewTemplate
    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="layer-row-/free_screen/container_1"]').click();
    await page.locator('[data-testid="btn-extract-template"]').click();
    await page.waitForTimeout(220);

    // 5. Instantiate a second copy on /free_screen and apply per-instance overrides
    await page.locator('[data-testid="layer-row-/free_screen"]').click();
    await page.locator('[data-testid="left-tab-assets"]').click();
    await page.locator('[data-testid="instantiate-template-container_1_tpl"]').click();
    await page.waitForTimeout(240);

    await page.locator('[data-testid="inspector-input-x"]').fill('236dp');
    await page.locator('[data-testid="inspector-input-y"]').fill('8dp');
    await page.locator('[data-testid="override-text-label_1"]').fill('客厅网关 · 已连接');
    await page.locator('[data-testid="inspector-style-borderColor"]').fill('#34D399');
    await page.waitForTimeout(220);

    // 6. Draw a purple-pink gradient pill button below the cards
    await page.locator('[data-testid="tool-draw-button"]').click();
    await page.mouse.move(svgBox.x + 24, svgBox.y + 236);
    await page.mouse.down();
    await page.mouse.move(svgBox.x + 196, svgBox.y + 286, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(200);

    await page.locator('[data-testid="inspector-style-bgColor"]').fill('#7C3AED');
    await page.locator('[data-testid="inspector-style-bgGradientColor"]').fill('#EC4899');
    await page
      .locator('[data-testid="inspector-style-bgGradientDirection"]')
      .selectOption('horizontal');
    await page.locator('[data-testid="inspector-style-radius"]').fill('24dp');
    await page.locator('[data-testid="inspector-button-label-text"]').fill('立即开启');
    await page.waitForTimeout(220);

    // 7. Re-select the templateRef instance so purple selection box + overrides panel are visible
    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="layer-row-/free_screen/container_1_tpl_1"]').click();
    await page.waitForTimeout(220);

    const summary = {
      drawPreview,
      selectedPath: await page.locator('[data-testid="inspector-path"]').innerText(),
      frame: await page.locator('[data-testid="inspector-frame"]').innerText(),
      hasOverridesPanel: await page.locator('[data-testid="template-overrides-panel"]').isVisible(),
      statusBar: (await page.locator('[data-testid="studio-statusbar"]').innerText())
        .replace(/\s+/g, ' ')
        .trim(),
      diagnostics: await page.evaluate(() =>
        document.querySelector('.inspector-scroll')?.lastElementChild?.textContent?.trim(),
      ),
      consoleErrors,
    };

    const screenshotPath = path.join(os.tmpdir(), 'studio-widgets-components-e2e.png');
    await page.screenshot({ path: screenshotPath });

    // 8. Verify Standard ZIP Export & Golden Runtime ZIP Import round-trip in live gui-wasm
    await page.locator('[data-testid="btn-open-export"]').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-testid="btn-export-runtime-zip"]').click(),
    ]);
    const suggestedZipName = download.suggestedFilename();
    await page.locator('button:has-text("关闭")').click();

    const goldenZipPath = path.join(pkgRoot, 'handoff', 'golden-climate-hub-runtime.zip');
    await page.locator('[data-testid="btn-open-import"]').click();
    await page.locator('[data-testid="import-tab-zip"]').click();
    await page.locator('[data-testid="input-import-zip"]').setInputFiles(goldenZipPath);
    await page.waitForTimeout(300);

    // Switch to freeform_canvas inside imported Golden ZIP and check PNG image node frame
    await page.locator('[data-testid="screen-tab-freeform_canvas"]').click();
    await page.waitForTimeout(250);
    await page.locator('[data-testid="layer-row-/freeform_canvas/status_pill/image_1"]').click();
    const goldenImageFrame = await page.locator('[data-testid="inspector-frame"]').innerText();

    // Continue the editing scenarios on a Full Studio copy of the read-only Runtime archive.
    const runtimeNotice = page.getByText(/当前内容来自只读 Runtime/);
    await runtimeNotice.waitFor();
    await page.getByTestId('btn-open-export').click();
    const [fullGolden] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-full-zip').click(),
    ]);
    await page.locator('button:has-text("关闭")').click();
    await page.getByTestId('btn-open-import').click();
    await page.getByTestId('import-tab-zip').click();
    await page.getByTestId('input-import-zip').setInputFiles({
      name: 'golden-editing.full.zip',
      mimeType: 'application/zip',
      buffer: fs.readFileSync(await fullGolden.path()),
    });
    await runtimeNotice.waitFor({ state: 'hidden' });
    await page.getByTestId('screen-tab-freeform_canvas').click();

    // 9. Verify Device Resolution Switch (320x480 overflow warning & 480x480 Circle) + Custom Guide + Inline Text Edit + Group
    await page.locator('[data-testid="device-resolution-select"]').selectOption('320x480');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready',
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(180);
    const overflowNoticeText = await page
      .locator('[data-testid="canvas-resolution-notice"]')
      .innerText();
    const overflowBoxes = await page.locator('[data-testid="overflow-warning-box"]').count();
    if (!overflowNoticeText.includes('共用此尺寸') || overflowBoxes < 1) {
      throw new Error(
        `Expected shared-resolution notice and overflow warning box on 320x480, got notice="${overflowNoticeText}", boxes=${overflowBoxes}`,
      );
    }

    // Hover a non-destructive overflow repair button -> verify canvas preview rect appears without mutating
    const repairHoverBtn = page.locator('[data-testid^="banner-repair-"]').first();
    await repairHoverBtn.hover();
    const repairPreviewVisible = await page
      .locator('[data-testid="overflow-repair-preview-box"]')
      .isVisible();
    if (!repairPreviewVisible) {
      throw new Error('Expected overflow-repair-preview-box when hovering repair suggestion');
    }

    await page.locator('[data-testid="device-resolution-select"]').selectOption('480x480-circle');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready' &&
        Boolean(document.querySelector('[data-testid="circle-bezel-outline"]')),
      null,
      { timeout: 15000 },
    );

    // Drag a custom vertical guide from left ruler into canvas (x=120)
    const vRuler = await page.locator('[data-testid="ruler-vertical"]').boundingBox();
    const artSvg = await page.locator('[data-testid="canvas-overlay"]').boundingBox();
    if (!vRuler || !artSvg) throw new Error('Ruler or SVG overlay missing');
    await page.mouse.move(vRuler.x + 10, artSvg.y + 120);
    await page.mouse.down();
    await page.mouse.move(artSvg.x + 120, artSvg.y + 120, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const customGuidesCount = await page.locator('[data-testid="custom-guide-x"]').count();

    // Click thermo_big in tree so it's scrolled/focused, then double-click it on canvas -> inline text edit -> Enter
    await page
      .locator('[data-testid="layer-row-/freeform_canvas/thermo_widget/thermo_big"]')
      .click();
    await page.waitForTimeout(80);
    const bigBoxText = await page.locator('[data-testid="inspector-frame"]').innerText();
    const frameMatch = bigBoxText?.match(/x:(\d+)\s+y:(\d+)\s+w:(\d+)\s+h:(\d+)/);
    if (!frameMatch) throw new Error(`Unexpected thermo_big frame: ${bigBoxText}`);
    const clickX = artSvg.x + Number(frameMatch[1]) + Number(frameMatch[3]) / 2;
    const clickY = artSvg.y + Number(frameMatch[2]) + Number(frameMatch[4]) / 2;
    await page.mouse.dblclick(clickX, clickY);
    await page.locator('[data-testid="canvas-inline-text-input"]').fill('26.8°C');
    await page.locator('[data-testid="canvas-inline-text-input"]').press('Enter');
    await page.waitForTimeout(220);

    // Group thermo_widget via Ctrl+G and inspect
    await page.locator('[data-testid="layer-row-/freeform_canvas/thermo_widget"]').click();
    await page.keyboard.press('Control+g');
    await page.waitForTimeout(220);
    const groupedPath = await page.locator('[data-testid="inspector-path"]').innerText();

    // Also test right-click context menu on canvas
    await page.mouse.click(artSvg.x + 120, artSvg.y + 160, { button: 'right' });
    const contextMenuVisible = await page
      .locator('[data-testid="studio-context-menu"]')
      .isVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);

    const goldenScreenshotPath = path.join(os.tmpdir(), 'studio-golden-zip-imported.png');
    await page.screenshot({ path: goldenScreenshotPath });

    // 10. Switch back to 480x480 rect & climate_hub -> test Interaction, Animation Preview, Binding Sim, ScreenFlow & Live Click Navigation
    await page.locator('[data-testid="device-resolution-select"]').selectOption('480x480');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready',
      null,
      { timeout: 15000 },
    );
    await page.locator('[data-testid="screen-tab-climate_hub"]').click();
    await page.waitForTimeout(250);

    // Open right Interaction tab on hero_climate_card, add an animation, and click Preview
    await page.locator('[data-testid="layer-row-/climate_hub/hero_climate_card"]').click();
    await page.locator('[data-testid="right-tab-interaction"]').click();
    await page.locator('[data-testid="btn-add-animation"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="btn-play-anim-0"]').click();
    await page.waitForTimeout(450);

    // Test live binding simulation on room_name
    await page
      .locator('[data-testid="layer-row-/climate_hub/top_bar/room_title_group/room_name"]')
      .click();
    await page.waitForTimeout(100);
    await page.locator('[data-testid="binding-sim-input-roomTitle"]').fill('主卧 · 交互测试中');
    await page.locator('[data-testid="binding-sim-push-roomTitle"]').click();
    await page.waitForTimeout(200);

    // Inspect left ScreenFlow panel & locate scene_nav_btn coords before entering interactive mode
    await page.locator('[data-testid="left-tab-flows"]').click();
    await page.waitForTimeout(150);
    const flowPanelVisible = await page.locator('[data-testid="screenflow-panel"]').isVisible();
    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="right-tab-design"]').click();
    await page.locator('[data-testid="layer-row-/climate_hub/top_bar/scene_nav_btn"]').click();
    await page.waitForTimeout(100);
    const navBtnFrameText = await page.locator('[data-testid="inspector-frame"]').innerText();
    const navMatch = navBtnFrameText.match(/x:(\d+)\s+y:(\d+)\s+w:(\d+)\s+h:(\d+)/);
    if (!navMatch) throw new Error(`Missing scene_nav_btn frame: ${navBtnFrameText}`);
    const canvasRect = await page.locator('#canvas').boundingBox();
    if (!canvasRect) throw new Error('Canvas bounding box missing');
    const navClickX = canvasRect.x + Number(navMatch[1]) + Number(navMatch[3]) / 2;
    const navClickY = canvasRect.y + Number(navMatch[2]) + Number(navMatch[4]) / 2;

    // Enter Interactive Mode -> touch-click "场景设置" button directly on LVGL canvas!
    await page.locator('[data-testid="btn-mode-interactive"]').click();
    await page.waitForTimeout(300);
    await page.mouse.move(navClickX, navClickY);
    await page.mouse.down();
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForTimeout(450);

    // Switch left tab to Flows and right tab to Interaction so all new panels are visible together
    await page.locator('[data-testid="left-tab-flows"]').click();
    await page.locator('[data-testid="right-tab-interaction"]').click();
    await page.waitForTimeout(150);

    const liveEventsBarText = (await page.locator('[data-testid="live-events-bar"]').innerText())
      .replace(/\s+/g, ' ')
      .trim();
    const flowScreenshotPath = path.join(os.tmpdir(), 'studio-interaction-flow-e2e.png');
    await page.screenshot({ path: flowScreenshotPath });

    // 11. Regression test for Interactive -> Design switch blank-canvas bug!
    await page.locator('[data-testid="btn-mode-design"]').click();
    await page.waitForTimeout(450);
    const canvasPng = await page.locator('#canvas').screenshot();
    const canvasBase64 = canvasPng.toString('base64');
    const designCanvasStats = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await new Promise((res, rej) => {
        img.onload = res;
        img.onerror = rej;
      });
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let darkCount = 0;
      let lightGrayCount = 0;
      const colors = new Set();
      for (let i = 0; i < data.length; i += 64) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r < 40 && g < 40 && b < 50) darkCount++;
        if (r > 220 && g > 220 && b > 220) lightGrayCount++;
        colors.add((r >> 4) * 256 + (g >> 4) * 16 + (b >> 4));
      }
      return {
        pngBytes: b64.length,
        darkCount,
        lightGrayCount,
        distinctColors: colors.size,
      };
    }, canvasBase64);
    const backToDesignShot = path.join(os.tmpdir(), 'studio-back-to-design-e2e.png');
    await page.screenshot({ path: backToDesignShot });
    if (
      !designCanvasStats ||
      designCanvasStats.distinctColors < 2 ||
      designCanvasStats.darkCount === 0 ||
      designCanvasStats.lightGrayCount > designCanvasStats.darkCount
    ) {
      throw new Error(
        `Design canvas rendered blank/washed-out after exiting Interactive mode: ${JSON.stringify(designCanvasStats)}`,
      );
    }

    // 12. Verify projectName edit + localStorage auto-save across page.reload()
    await page.locator('[data-testid="project-name-input"]').fill('测试温控面板');
    await page.waitForTimeout(550);
    const savePillText = await page.locator('[data-testid="project-save-status"]').innerText();
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready',
      null,
      { timeout: 15000 },
    );
    const restoredProjectName = await page
      .locator('[data-testid="project-name-input"]')
      .inputValue();
    if (restoredProjectName !== '测试温控面板') {
      throw new Error(`Expected localStorage to restore projectName, got: ${restoredProjectName}`);
    }

    // 13. Verify Semantic Theme Popover (Pre-apply diff comparison + exception list -> Confirm -> Undo Toast -> Overview Grid)
    await page.locator('[data-testid="btn-toggle-theme-bar"]').click();
    await page.locator('[data-testid="theme-preset-light_clean"]').click();
    await page.waitForTimeout(150);
    const diffPreviewText = await page.locator('[data-testid="theme-diff-preview"]').innerText();
    if (
      !diffPreviewText.includes('将更新主题引用色') ||
      !diffPreviewText.includes('保留手动色值')
    ) {
      throw new Error(`Expected pre-apply theme diff preview, got: ${diffPreviewText}`);
    }
    const detailsToggle = page.locator('[data-testid="btn-toggle-preserved-details"]');
    if ((await detailsToggle.count()) > 0) {
      await detailsToggle.click();
      await page.waitForSelector('[data-testid="theme-preserved-details"]');
    }
    await page.locator('[data-testid="btn-apply-theme-confirm"]').click();
    await page.waitForTimeout(250);
    const undoToastVisible = await page.locator('[data-testid="undo-feedback-toast"]').isVisible();
    if (!undoToastVisible) {
      throw new Error('Expected undo-feedback-toast after applying semantic theme');
    }
    const lightThemeShot = path.join(os.tmpdir(), 'studio-light-theme-and-toast.png');
    await page.screenshot({ path: lightThemeShot });
    await page.locator('[data-testid="btn-toast-undo"]').click();
    await page.waitForTimeout(200);

    await page.locator('[data-testid="btn-toggle-overview"]').click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="screen-overview-grid"] img').length >= 3,
      null,
      { timeout: 10000 },
    );
    const overviewShot = path.join(os.tmpdir(), 'studio-screen-overview.png');
    await page.screenshot({ path: overviewShot });
    await page.locator('[data-testid="overview-edit-climate_hub"]').click();
    await page.waitForTimeout(200);

    // 14. Verify Task-Oriented Basic Mode + 3x3 Grid Alignment (in Pro/expanded mode) applies BOTH X and Y in one click
    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="right-tab-design"]').click();
    await page.locator('[data-testid="screen-tab-freeform_canvas"]').click();
    await page.waitForTimeout(250);
    await page.locator('[data-testid="layer-row-/freeform_canvas/energy_widget"]').click();
    await page.waitForTimeout(150);
    const scopeSummaryText = await page.locator('[data-testid="diag-scope-summary"]').innerText();
    if (!scopeSummaryText.includes('结构合法') || !scopeSummaryText.includes('设备端未验证')) {
      throw new Error(`Expected explicit local pre-check scope badges, got: ${scopeSummaryText}`);
    }
    const hasBasicTaskActions = await page
      .locator('[data-testid="basic-task-actions"]')
      .isVisible();
    if (!hasBasicTaskActions) {
      throw new Error('Expected task-oriented quick actions in Basic mode');
    }
    await page.locator('[data-testid="btn-toggle-underlying-params"]').click();
    await page.waitForTimeout(120);
    const beforeAlignBox = await page
      .locator('[data-testid="selection-box-primary"]')
      .boundingBox();
    await page.locator('[data-testid="align-grid-bottom-left"]').click();
    await page.waitForTimeout(250);
    const afterAlignBox = await page.locator('[data-testid="selection-box-primary"]').boundingBox();
    if (
      !beforeAlignBox ||
      !afterAlignBox ||
      beforeAlignBox.x - afterAlignBox.x <= 50 ||
      afterAlignBox.y - beforeAlignBox.y <= 50
    ) {
      throw new Error(
        `Expected 3x3 bottom-left grid align to move both X and Y, got before=${JSON.stringify(beforeAlignBox)} after=${JSON.stringify(afterAlignBox)}`,
      );
    }

    // 15. Verify Create Screen -> mountMode toggle -> Rename Screen ID -> Undo/Redo -> Delete Screen
    await page.locator('[data-testid="btn-create-screen"]').click();
    await page.waitForTimeout(250);
    await page.locator('[data-testid="btn-mountmode-eager"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="btn-rename-screen-free_screen"]').click();
    await page.locator('[data-testid="screen-rename-input-free_screen"]').fill('renamed_e2e');
    await page.locator('[data-testid="screen-rename-input-free_screen"]').press('Enter');
    await page.waitForTimeout(300);
    const renamedTabExists = await page
      .locator('[data-testid="screen-tab-renamed_e2e"]')
      .isVisible();
    if (!renamedTabExists) {
      throw new Error('Expected screen tab to rename to renamed_e2e');
    }
    // Undo rename restores free_screen and activeScreenId without dangling state
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(250);
    if (!(await page.locator('[data-testid="screen-tab-free_screen"]').isVisible())) {
      throw new Error('Expected Ctrl+Z to restore free_screen tab');
    }
    // Redo rename brings back renamed_e2e
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(250);
    if (!(await page.locator('[data-testid="screen-tab-renamed_e2e"]').isVisible())) {
      throw new Error('Expected Ctrl+Y to restore renamed_e2e tab');
    }
    // Delete renamed_e2e screen
    await page.locator('[data-testid="btn-delete-screen-renamed_e2e"]').click();
    await page.waitForTimeout(300);
    const deletedTabCount = await page.locator('[data-testid="screen-tab-renamed_e2e"]').count();
    if (deletedTabCount !== 0) {
      throw new Error('Expected renamed_e2e screen tab to be deleted');
    }

    // 16. Fresh Custom Blank Project Undo/Redo Regression Suite:
    //     Color (verifying BOTH input value AND actual LVGL canvas pixels #FF4400 -> #3366FF),
    //     Color Theme Source Tag + Reset-to-Theme, Task Action ("铺满这一行"), Text, Size, Theme, Delete
    await page.locator('[data-testid="btn-open-starter-templates"]').click();
    await page.locator('[data-testid="btn-create-custom-blank"]').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready',
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(220);

    // Insert a container in the fresh blank project
    await page.locator('[data-testid="tool-draw-container"]').click();
    const blankSvgBox = await page.locator('[data-testid="canvas-overlay"]').boundingBox();
    if (!blankSvgBox) throw new Error('Blank project canvas-overlay missing');
    await page.mouse.move(blankSvgBox.x + 80, blankSvgBox.y + 80);
    await page.mouse.down();
    await page.mouse.move(blankSvgBox.x + 260, blankSvgBox.y + 220, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(220);

    const sampleContainerCanvasRgb = async () => {
      const pngBuf = await page.locator('#canvas').screenshot();
      const b64 = `data:image/png;base64,${pngBuf.toString('base64')}`;
      return page.evaluate(async (url) => {
        const img = new Image();
        img.src = url;
        await new Promise((r) => {
          img.onload = r;
        });
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(
          Math.round(img.width * 0.4),
          Math.round(img.height * 0.4),
          1,
          1,
        ).data;
        return { r: px[0], g: px[1], b: px[2] };
      }, b64);
    };

    // 16a. Color edit: #3366FF -> blur -> #FF4400 -> blur -> single Undo -> verify blue pixels & #3366FF!
    const bgInput = page.locator('[data-testid="inspector-style-bgColor"]');
    await bgInput.click();
    await bgInput.fill('#3366FF');
    await bgInput.press('Tab');
    await page.waitForTimeout(280);
    const bluePixel = await sampleContainerCanvasRgb();
    if (!(bluePixel.b > 200 && bluePixel.r < 100)) {
      throw new Error(`Expected blue canvas pixel after #3366FF, got ${JSON.stringify(bluePixel)}`);
    }

    await bgInput.click();
    await bgInput.fill('#FF4400');
    await bgInput.press('Tab');
    await page.waitForTimeout(280);
    const orangePixel = await sampleContainerCanvasRgb();
    if (!(orangePixel.r > 200 && orangePixel.b < 60)) {
      throw new Error(
        `Expected orange canvas pixel after #FF4400, got ${JSON.stringify(orangePixel)}`,
      );
    }

    const undoHintText = await page.locator('[data-testid="statusbar-undo-hint"]').innerText();
    if (!undoHintText.includes('背景色')) {
      throw new Error(`Expected statusbar undo hint to mention 背景色, got: ${undoHintText}`);
    }
    const bgSourceText = await page
      .locator('[data-testid="inspector-style-bgColor-source"]')
      .innerText();
    if (!bgSourceText.includes('手动覆盖')) {
      throw new Error(`Expected 手动覆盖 source badge on fixed hex color, got: ${bgSourceText}`);
    }

    // Single Undo MUST revert BOTH field AND LVGL canvas back to blue #3366FF!
    await page.locator('[data-testid="btn-undo"]').click();
    await page.waitForTimeout(280);
    const afterUndoVal = await bgInput.inputValue();
    const afterUndoPixel = await sampleContainerCanvasRgb();
    if (afterUndoVal !== '#3366FF' || !(afterUndoPixel.b > 200 && afterUndoPixel.r < 100)) {
      throw new Error(
        `Expected single Undo in blank project to restore #3366FF & blue pixels, got val=${afterUndoVal} px=${JSON.stringify(afterUndoPixel)}`,
      );
    }

    // Single Redo restores orange #FF4400
    await page.locator('[data-testid="btn-redo"]').click();
    await page.waitForTimeout(280);
    const afterRedoVal = await bgInput.inputValue();
    const afterRedoPixel = await sampleContainerCanvasRgb();
    if (afterRedoVal !== '#FF4400' || !(afterRedoPixel.r > 200 && afterRedoPixel.b < 60)) {
      throw new Error(
        `Expected single Redo in blank project to restore #FF4400 & orange pixels, got val=${afterRedoVal} px=${JSON.stringify(afterRedoPixel)}`,
      );
    }

    // 16b. Click "恢复跟随主题" -> verifies source badge switches to "跟随主题"
    await page.locator('[data-testid="inspector-style-bgColor-follow-theme"]').click();
    await page.waitForTimeout(220);
    const followSourceText = await page
      .locator('[data-testid="inspector-style-bgColor-source"]')
      .innerText();
    if (!followSourceText.includes('跟随主题')) {
      throw new Error(`Expected 跟随主题 badge after reset, got: ${followSourceText}`);
    }

    // 16c. Task button "铺满这一行" + Size Undo + Text Undo + Delete Undo in blank project
    await page.locator('[data-testid="task-fill-row"]').click();
    await page.waitForTimeout(220);
    await page.locator('[data-testid="btn-undo"]').click();
    await page.waitForTimeout(200);

    await page.locator('[data-testid="left-tab-widgets"]').click();
    await page.locator('[data-testid="widget-insert-label"]').click();
    await page.waitForTimeout(200);
    const lblInput = page.locator('[data-testid="inspector-input-label-text"]');
    await lblInput.click();
    await lblInput.fill('文案A');
    await lblInput.press('Tab');
    await page.waitForTimeout(220);
    await lblInput.click();
    await lblInput.fill('文案B');
    await lblInput.press('Tab');
    await page.waitForTimeout(220);
    await page.locator('[data-testid="btn-undo"]').click();
    await page.waitForTimeout(200);
    if ((await lblInput.inputValue()) !== '文案A') {
      throw new Error(
        `Expected single Undo on label text to revert to 文案A, got ${await lblInput.inputValue()}`,
      );
    }

    // Delete label -> Undo restores it
    await page.keyboard.press('Delete');
    await page.waitForTimeout(220);
    await page.locator('[data-testid="btn-undo"]').click();
    await page.waitForTimeout(220);
    await page.locator('[data-testid="left-tab-layers"]').click();
    if ((await page.locator('[data-testid="layer-row-/home/container_1/label_1"]').count()) !== 1) {
      throw new Error('Expected Undo after Delete to restore /home/container_1/label_1');
    }

    await page.locator('[data-testid="btn-history-popover"]').click();
    const histPopoverText = await page.locator('[data-testid="history-popover"]').innerText();
    if (!histPopoverText.includes('背景色')) {
      throw new Error(
        `Expected history popover to list color edit action, got: ${histPopoverText}`,
      );
    }
    await page.keyboard.press('Escape');

    // 17. Verify Studio Light Mode appearance toggle + persistence + visual capture on Smart Watch
    await page.locator('[data-testid="btn-open-starter-templates"]').click();
    await page.locator('[data-testid="starter-card-smart_watch"]').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="studio-statusbar"]')
          ?.getAttribute('data-kernel-state') === 'ready',
      null,
      { timeout: 15000 },
    );
    await page.locator('[data-testid="btn-studio-appearance"]').click();
    await page.waitForTimeout(200);
    const appliedTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-studio-theme'),
    );
    if (appliedTheme !== 'light') {
      throw new Error(`Expected data-studio-theme="light", got ${appliedTheme}`);
    }
    const studioLightUiShot = path.join(os.tmpdir(), 'studio-light-mode-ui.png');
    await page.screenshot({ path: studioLightUiShot });

    // 18. Verify Friendly Animation Studio: Whole-Page Stagger + Mini Visual Timeline + Auto-Wired Tap Bounce
    await page.locator('[data-testid="right-tab-interaction"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="btn-stagger-pop"]').click();
    await page.waitForTimeout(450);
    const timelineVisible = await page.locator('[data-testid="screen-anim-timeline"]').isVisible();
    if (!timelineVisible) {
      throw new Error('Expected screen-anim-timeline after applying whole-page stagger');
    }
    await page.locator('[data-testid="layer-row-/watch_face/quick_ctrl_btn"]').click();
    await page.waitForTimeout(150);
    await page.locator('[data-testid="anim-recipe-tap_bounce"]').click();
    await page.waitForTimeout(350);
    await page.locator('[data-testid="btn-play-screen-entrance"]').click();
    await page.waitForTimeout(450);
    await page.locator('[data-testid="screen-anim-timeline"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    const animStudioShot = path.join(os.tmpdir(), 'studio-animation-ux.png');
    await page.screenshot({ path: animStudioShot });

    // 19. Verify Complex-Project Maintainability:
    //     - ProjectName survives Full Project ZIP export -> re-import round-trip
    //     - Duplicate screen preserves valid flows without action collisions
    //     - Layer-2 Completeness panel flags unreachable duplicated screen
    //     - Shared simulated variable syncs cleanly across screens
    await page.locator('[data-testid="project-name-input"]').fill('Home Control UX Trial');
    await page.waitForTimeout(120);
    await page.locator('[data-testid="btn-open-export"]').click();
    const [fullDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-testid="btn-export-full-zip"]').click(),
    ]);
    const exportedFullZipPath = path.join(os.tmpdir(), 'studio-e2e-full-roundtrip.zip');
    await fullDownload.saveAs(exportedFullZipPath);
    await page.locator('button:has-text("关闭")').click();

    await page.locator('[data-testid="btn-open-import"]').click();
    await page.locator('[data-testid="import-tab-zip"]').click();
    await page.locator('[data-testid="input-import-zip"]').setInputFiles(exportedFullZipPath);
    await page.waitForTimeout(300);
    const roundTrippedProjectName = await page
      .locator('[data-testid="project-name-input"]')
      .inputValue();
    if (roundTrippedProjectName !== 'Home Control UX Trial') {
      throw new Error(
        `Expected Full ZIP re-import to preserve projectName="Home Control UX Trial", got "${roundTrippedProjectName}"`,
      );
    }

    // Duplicate watch_controls screen -> verify Layer-2 Completeness flags unreachable screen
    await page.locator('[data-testid="left-tab-layers"]').click();
    await page.locator('[data-testid="right-tab-design"]').click();
    await page.locator('[data-testid="btn-duplicate-screen-watch_controls"]').click();
    await page.waitForTimeout(300);
    const completenessText = await page
      .locator('[data-testid="diag-completeness-summary"]')
      .innerText();
    if (!completenessText.includes('不可达页')) {
      throw new Error(
        `Expected Layer-2 completeness to flag newly duplicated unreachable screen, got: ${completenessText}`,
      );
    }

    // Toggle back to dark cleanly
    await page.locator('[data-testid="btn-studio-appearance"]').click();
    await page.waitForTimeout(100);

    if (consoleErrors.length > 0) {
      throw new Error(`Unexpected runtime/page errors: ${consoleErrors.join('; ')}`);
    }
    if (summary.statusBar.includes('⚠') || summary.statusBar.includes('Parse error')) {
      throw new Error(`Unexpected status bar error: ${summary.statusBar}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          quickstartVisible,
          emptyGuideVisible,
          watchScreenshotPath,
          screenshotPath,
          goldenScreenshotPath,
          flowScreenshotPath,
          backToDesignShot,
          lightThemeShot,
          overviewShot,
          designCanvasStats,
          savePillText,
          restoredProjectName,
          suggestedZipName,
          goldenImageFrame,
          customGuidesCount,
          groupedPath,
          contextMenuVisible,
          flowPanelVisible,
          liveEventsBarText,
          summary,
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.race([
      browser.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    server.closeAllConnections?.();
    await Promise.race([
      new Promise((resolve) => server.close(() => resolve())),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
}

const E2E_TIMEOUT_MS = Math.max(10_000, Number(process.env.E2E_TIMEOUT_MS) || 180_000);
const watchdog = setTimeout(() => {
  console.error(`[verify-e2e] Timed out after ${E2E_TIMEOUT_MS}ms`);
  process.exit(1);
}, E2E_TIMEOUT_MS);
watchdog.unref?.();

run()
  .then(() => {
    clearTimeout(watchdog);
    process.exit(0);
  })
  .catch((err) => {
    clearTimeout(watchdog);
    console.error(err);
    process.exit(1);
  });
