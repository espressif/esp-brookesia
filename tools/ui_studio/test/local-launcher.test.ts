import { spawn, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareProjectDelta } from '../src/ir/local-directory-workspace.ts';
import { bundleToArchiveEntries } from '../src/ir/package-archive.ts';
import { createStudioAgentHub } from '../bin/studio-agent-hub.mjs';
import {
  formatHttpUrl,
  parseStudioCliArgs,
  resolveSafeStaticFile,
  resolveStudioDistDir,
  startStudioStaticServer,
} from '../bin/brookesia-ui-studio.mjs';
import {
  createStudioWorkspaceFsHandler,
  detectAppProjectContext,
  getLocalProjectInfo,
  openLocalProjectDirectory,
  saveDeltaLocalProjectDirectory,
  saveLocalProjectDirectory,
  startProjectFolderOpener,
} from '../bin/studio-workspace-fs.mjs';
import {
  buildOfflineReleaseBundle,
  listLocalStudioAssets,
  matchesRuntimePlatform,
  parsePackageOfflineArgs,
  smokeTestBundledNode,
} from '../scripts/package-offline.mjs';
import {
  inspectLocalProjectForSave,
  persistWorkspaceSelection,
  prepareProjectDelta,
  resolveStartupWorkspacePath,
} from '../src/ir/local-directory-workspace.ts';
import {
  buildZipArchive,
  bundleToArchiveEntries,
  parseZipArchive,
} from '../src/ir/package-archive.ts';
import { STARTER_TEMPLATES } from '../src/ir/starter-templates.ts';
import type { StudioSidecarMeta } from '../src/ir/types.ts';

const tempDirs: string[] = [];
const studioDist = path.join(import.meta.dirname, '../dist');
let chromium: typeof import('playwright').chromium | undefined;
try {
  chromium = createRequire(import.meta.url)('playwright').chromium;
} catch {
  chromium = undefined;
}
const hasBrowserStudio = Boolean(
  chromium &&
  fs.existsSync(chromium.executablePath()) &&
  fs.existsSync(path.join(studioDist, 'index.html')),
);

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function browserScreen(id: string) {
  return {
    type: 'viewScreen',
    id,
    placement: { mode: 'absolute', x: 0, y: 0, width: 'match', height: 'match' },
    children: [],
  };
}

function makeFakeStudioDist(): string {
  const dir = makeTempDir('brookesia-studio-launcher-');
  fs.mkdirSync(path.join(dir, 'wasm'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html><html><head>
      <script type="module" src="/assets/entry.js?build=1"></script>
      <link href='./assets/entry.css#theme' rel="alternate stylesheet">
    </head><body>Studio</body></html>`,
  );
  fs.writeFileSync(path.join(dir, 'assets', 'entry.js'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'studio-save-worker.js'), '// background save worker');
  fs.writeFileSync(path.join(dir, 'assets', 'entry.css'), ':root { color: black; }');
  fs.writeFileSync(
    path.join(dir, 'wasm', 'brookesia_gui_wasm.wasm'),
    new Uint8Array([0, 97, 115, 109]),
  );
  fs.writeFileSync(path.join(dir, 'wasm', 'brookesia_gui_wasm.mjs'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'wasm', 'brookesia_gui_wasm.data'), new Uint8Array([1, 2, 3]));
  return dir;
}

function projectEntries(name: string, extraPath?: string) {
  const entry = (path: string, data: object) => ({
    path,
    base64: Buffer.from(JSON.stringify(data)).toString('base64'),
  });
  return [
    entry('studio.meta.json', { canvasResolution: { width: 480, height: 320, density: 1 } }),
    entry('runtime/root.json', { version: '0.1.1', assets: [], name }),
    ...(extraPath ? [entry(extraPath, { name })] : []),
  ];
}

function saveBrowserProject(dirPath: string, id: string) {
  return saveLocalProjectDirectory({
    dirPath,
    entries: [
      projectEntries(id)[0],
      ...[
        ['root.json', { version: '0.1.1', assets: ['home.json'] }],
        ['home.json', browserScreen(id)],
      ].map(([file, contents]) => ({
        path: 'runtime/' + file,
        base64: Buffer.from(JSON.stringify(contents)).toString('base64'),
      })),
    ],
  });
}

function zipBrowserProject(dirPath: string) {
  return Buffer.from(
    buildZipArchive(
      openLocalProjectDirectory(dirPath).entries.map(
        ({ path, base64 }: { path: string; base64: string }) => ({
          path,
          data: Buffer.from(base64, 'base64'),
        }),
      ),
    ),
  );
}

function nodeLicenseFixture() {
  const mitTerms = [
    'Permission is hereby granted, free of charge, to any person obtaining a copy',
    'of this software and associated documentation files (the "Software"), to',
    'deal in the Software without restriction, including without limitation the',
    'rights to use, copy, modify, merge, publish, distribute, sublicense, and/or',
    'sell copies of the Software, and to permit persons to whom the Software is',
    'furnished to do so, subject to the following conditions:',
    'The above copyright notice and this permission notice shall be included in',
    'all copies or substantial portions of the Software.',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING',
    'FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS',
    'IN THE SOFTWARE.',
  ];
  // Synthetic notices exercise the distribution format without fetching files during tests.
  const libraries = (
    'acorn ada amaro brotli cares cjs-module-lexer corepack googletest histogram icu ' +
    'llhttp minimatch nbytes ncrypto nghttp2 ngtcp2 nghttp3 npm openssl postject ' +
    'simdjson simdutf sqlite undici uv uvwasi v8 zlib zstd v8/third_party/abseil-cpp'
  ).split(' ');
  return [
    'Node.js is licensed for use as follows:',
    '',
    '"""',
    'Copyright Node.js contributors. All rights reserved.',
    ...mitTerms,
    '"""',
    '',
    'The externally maintained libraries used by Node.js are:',
    '',
    ...libraries.flatMap((name) => [
      `- ${name}, located at deps/${name}, is licensed as follows:`,
      '  """',
      `    Copyright ${name} fixture contributors.`,
      ...mitTerms.map((line) => '    ' + line),
      '  """',
      '',
    ]),
  ].join('\n');
}

const workspaceFsUrl = pathToFileURL(
  path.join(import.meta.dirname, '../bin/studio-workspace-fs.mjs'),
).href;

function startProjectWriter(
  options: Parameters<typeof saveLocalProjectDirectory>[0],
  fault?:
    | {
        paused: string;
        resume: string;
        phase?: 'recase' | 'journal' | 'create' | 'install' | 'link' | 'final-scan';
        failAfterInstall?: boolean;
        noHardlinks?: boolean;
      }
    | { outside: string }
    | { failBeforeJournal: true },
) {
  return startWorkspaceProcess(
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'const [options, fault] = JSON.parse(process.argv[1]);',
      'function pause() {',
      '  fs.writeFileSync(fault.paused, "paused");',
      '  const sleeper = new Int32Array(new SharedArrayBuffer(4));',
      '  while (!fs.existsSync(fault.resume)) Atomics.wait(sleeper, 0, 0, 10);',
      '}',
      "const isInstall = (from) => path.basename(from).startsWith('new-');",
      "const installsRoot = (from, to) => isInstall(from) && path.basename(to) === 'root.json';",
      'function beforeInstall(from, to) {',
      "  if (fault?.failAfterInstall && isInstall(from) && path.basename(to) === 'later.json') {",
      "    throw new Error('Injected failure after installing root.json');",
      '  }',
      '}',
      'const link = fs.linkSync;',
      'const unlink = fs.unlinkSync;',
      'let linkedRoot;',
      'fs.linkSync = function (from, to) {',
      '  beforeInstall(from, to);',
      "  if (fault?.noHardlinks) throw Object.assign(new Error('No hardlinks'), { code: 'ENOTSUP' });",
      "  if (fault?.phase === 'link' && installsRoot(from, to)) pause();",
      '  link(from, to);',
      '  if (installsRoot(from, to)) linkedRoot = from;',
      '};',
      'fs.unlinkSync = function (file) {',
      '  unlink(file);',
      "  if (fault?.phase === 'install' && file === linkedRoot) pause();",
      '};',
      'const rename = fs.renameSync;',
      'fs.renameSync = function (from, to) {',
      "  if (path.basename(to) === '.studio-tx.json' && fault?.failBeforeJournal) {",
      "    throw new Error('Injected journal publication failure');",
      '  }',
      '  beforeInstall(from, to);',
      '  rename(from, to);',
      "  if (path.basename(to) === '.studio-tx.json' && fault?.outside) {",
      "    const runtime = path.join(options.dirPath, 'runtime');",
      "    rename(runtime, path.join(options.dirPath, 'runtime-original'));",
      "    fs.symlinkSync(fault.outside, runtime, 'junction');",
      '  }',
      '  const pauseAt = {',
      "    recase: path.basename(to).startsWith('case-'),",
      "    journal: path.basename(to) === '.studio-tx.json',",
      "    create: path.basename(from).startsWith('.studio-create-') && path.basename(to) === options.subfolderName,",
      '    install: installsRoot(from, to),',
      "    backup: path.basename(from) === 'root.json' && path.basename(to).startsWith('old-'),",
      "  }[fault?.phase ?? 'backup'];",
      '  if (pauseAt && fault?.paused) pause();',
      '};',
      'const open = fs.openSync;',
      'fs.openSync = function (file, ...args) {',
      "  if (fault?.phase === 'final-scan' && typeof file === 'string' && path.basename(file) === '.brookesia-studio-files.json' &&",
      "      fs.existsSync(path.join(options.dirPath, '.studio-tx.json')) && !fs.existsSync(fault.paused)) pause();",
      '  return open(file, ...args);',
      '};',
      'syncBuiltinESMExports();',
      'const { saveLocalProjectDirectory } = await import(' + JSON.stringify(workspaceFsUrl) + ');',
      'try { console.log(JSON.stringify(saveLocalProjectDirectory(options))); }',
      'catch (error) { console.log(JSON.stringify({ code: error.code, statusCode: error.statusCode, error: error.message })); }',
    ].join('\n'),
    JSON.stringify([options, fault]),
  );
}

function startWorkspaceProcess(script: string, arg: string) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script, arg], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on('data', (data: Buffer) => output.push(data));
  child.stderr.on('data', (data: Buffer) => errors.push(data));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    },
  );
  return {
    child,
    exited,
    async result() {
      const { code } = await exited;
      if (code !== 0) throw new Error(Buffer.concat(errors).toString('utf8'));
      return JSON.parse(Buffer.concat(output).toString('utf8'));
    },
  };
}

function stubBrowserStorage(quota = Infinity) {
  const values = new Map<string, string>();
  const localStorage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      let used = key.length + value.length;
      for (const [existingKey, existingValue] of values) {
        if (existingKey !== key) used += existingKey.length + existingValue.length;
      }
      if (used > quota) throw new DOMException('Storage full', 'QuotaExceededError');
      values.set(key, value);
    },
    removeItem: (key: string) => values.delete(key),
  };
  vi.stubGlobal('window', { localStorage });
  return localStorage;
}
function connectRawWs(port: number): Promise<{ close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect(port, '127.0.0.1');
    socket.once('error', reject);
    socket.on('connect', () => {
      socket.write(
        [
          'GET /__studio_agent/ws HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ].join('\r\n'),
      );
    });
    socket.once('data', () => {
      resolve({
        close: () =>
          new Promise<void>((res) => {
            socket.once('close', () => res());
            socket.destroy();
          }),
      });
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

async function withBrowserStudio(
  run: (page: import('playwright').Page, url: string) => Promise<void>,
) {
  const srv = await startStudioStaticServer({
    distDir: studioDist,
    host: '127.0.0.1',
    port: 0,
    projectContext: { defaultRootDir: makeTempDir('studio-browser-root-') },
  });
  try {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1520, height: 920 }, locale: 'zh-CN' });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.route('**/__studio_fs/workspace-selection', (route) =>
        route.fulfill({ json: { ok: true } }),
      );
      await page.addInitScript(() => {
        localStorage.setItem('brookesia_ui_studio_quickstart_dismissed', '1');
        localStorage.setItem('brookesia_ui_studio_start_chooser_dismissed', '1');
      });
      await run(page, srv.url);
    } finally {
      await browser.close();
    }
  } finally {
    srv.agentHub.closeAll();
    await new Promise<void>((resolve) => srv.server.close(() => resolve()));
  }
}

describe('UI Studio local launcher (Node static server & CLI args)', () => {
  it('releases the folder action while the file manager process is still running', async () => {
    const directory = makeTempDir('studio-opener-lifetime-');
    const release = path.join(directory, 'release');
    const exited = path.join(directory, 'exited');
    const fallbackRelease = setTimeout(() => fs.writeFileSync(release, ''), 2000);
    try {
      await startProjectFolderOpener(process.execPath, [
        '-e',
        "const fs=require('node:fs'); const [release,exited]=process.argv.slice(1); const poll=setInterval(()=>{if(fs.existsSync(release)){fs.writeFileSync(exited,'');clearInterval(poll)}},20);",
        release,
        exited,
      ], { windowsHide: true });
      expect(fs.existsSync(release)).toBe(false);
      expect(fs.existsSync(exited)).toBe(false);
    } finally {
      clearTimeout(fallbackRelease);
      fs.writeFileSync(release, '');
      await expect.poll(() => fs.existsSync(exited)).toBe(true);
    }
  });

  it('reports missing and immediately failing folder launchers', async () => {
    const directory = makeTempDir('studio-opener-failure-');
    await expect(
      startProjectFolderOpener(path.join(directory, 'missing-opener'), [], { windowsHide: true }),
    ).rejects.toThrow(/ENOENT/);
    await expect(
      startProjectFolderOpener(process.execPath, ['-e', 'process.exit(23)'], { windowsHide: true }),
    ).rejects.toThrow(/code 23/);
  });

  it('can reveal an existing directory with broken project metadata while retaining path checks', () => {
    const parent = makeTempDir('studio-reveal-broken-project-');
    const project = saveBrowserProject(path.join(parent, 'project'), 'home');
    const metadata = path.join(project.dirPath, 'studio.meta.json');
    fs.writeFileSync(metadata, '{broken');
    expect(() => getLocalProjectInfo(project.dirPath)).toThrow(/studio.meta.json/);
    const plainFile = path.join(parent, 'file.txt');
    fs.writeFileSync(plainFile, 'not a directory');
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        [
          "import cp from 'node:child_process';",
          "import {syncBuiltinESMExports} from 'node:module';",
          'const launches=[];const original=cp.spawn;',
          "cp.spawn=(command,args,options)=>{launches.push({command,args,windowsHide:options?.windowsHide});return original(process.execPath,['-e',''],{...options,windowsHide:true})};",
          'syncBuiltinESMExports();',
          `const {revealLocalProjectDirectory}=await import(${JSON.stringify(workspaceFsUrl)});`,
          'const [directory,file,missing]=process.argv.slice(1);',
          'const result=await revealLocalProjectDirectory(directory);',
          'const errors=[];for(const target of [file,missing]){try{await revealLocalProjectDirectory(target)}catch(error){errors.push({status:error.statusCode,code:error.code})}}',
          'console.log(JSON.stringify({result,launches,errors}));',
        ].join('\n'),
        project.dirPath,
        plainFile,
        path.join(parent, 'missing'),
      ],
      { encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    const result = JSON.parse(probe.stdout.trim());
    expect(result).toMatchObject({
      result: { ok: true },
      errors: [
        { status: 400, code: 'NOT_A_DIRECTORY' },
        { status: 404, code: 'DIR_NOT_FOUND' },
      ],
    });
    expect(result.launches).toHaveLength(1);
    expect(result.launches[0].args).toEqual([project.dirPath]);
    expect(result.launches[0].windowsHide).toBe(false);
    expect(fs.readFileSync(metadata, 'utf8')).toBe('{broken');
  });

  it('keeps per-tab pending edits separate from clean and legacy workspace snapshots', async () => {
    const storage = stubBrowserStorage();
    const dir = '/workspace/demo';
    const meta = {
      canvasResolution: { width: 480, height: 320, density: 1 },
    } as StudioSidecarMeta;
    const bundle = { files: { 'root.json': { version: '0.1.1' } } };
    const legacyKey = 'brookesia_ui_studio_disk_snapshot_v1:' + dir;
    storage.setItem(
      legacyKey,
      JSON.stringify({
        version: 1,
        linkedDirPath: dir,
        projectName: 'Legacy',
        files: bundle.files,
        meta,
      }),
    );
    const firstTab = await import('../src/ir/workspace-storage.ts');
    vi.resetModules();
    const secondTab = await import('../src/ir/workspace-storage.ts');
    const pending = { linkedDirPath: dir, baseDiskRevision: 'older', pendingDiskChanges: true };
    const clean = { ...pending, baseDiskRevision: 'newer', pendingDiskChanges: false };
    expect(secondTab.saveWorkspaceSnapshot('Tab B edits', bundle, meta, 'home', pending).ok).toBe(
      true,
    );
    expect(firstTab.saveWorkspaceSnapshot('Tab A edits', bundle, meta, 'home', pending).ok).toBe(
      true,
    );
    expect(
      firstTab
        .loadLinkedWorkspaceRecoveries(dir)
        .map((snap) => snap.projectName)
        .sort(),
    ).toEqual(['Legacy', 'Tab A edits', 'Tab B edits']);
    expect(firstTab.saveWorkspaceSnapshot('Tab A clean', bundle, meta, 'settings', clean).ok).toBe(
      true,
    );
    vi.resetModules();
    const reopened = await import('../src/ir/workspace-storage.ts');
    const backups = reopened.loadLinkedWorkspaceRecoveries(dir);
    expect(backups.map((snap) => snap.projectName).sort()).toEqual(['Legacy', 'Tab B edits']);
    const secondBackup = backups.find((snap) => snap.projectName === 'Tab B edits')!;
    expect(secondBackup).toMatchObject({ baseDiskRevision: 'older', activeScreenId: 'home' });
    reopened.discardLinkedWorkspaceSnapshot(secondBackup);
    expect(reopened.loadLinkedWorkspaceRecoveries(dir).map((snap) => snap.projectName)).toEqual([
      'Legacy',
    ]);
  });

  it('reclaims obsolete disk copies before storing a large pending recovery', async () => {
    const storage = stubBrowserStorage(5 * 1024 * 1024);
    const dirPath = '/workspace/large';
    const obsolete = 'brookesia_ui_studio_disk_snapshot_v2:';
    const bytes = new Uint8Array(2_500_000);
    const bundle = {
      files: { 'root.json': { version: '0.1.1' } },
      binaryAssets: { 'large.bin': bytes },
    };
    const meta = { canvasResolution: { width: 480, height: 320, density: 1 } } as StudioSidecarMeta;
    const { saveWorkspaceSnapshot, loadSavedWorkspace, loadLinkedWorkspaceRecoveries } =
      await import('../src/ir/workspace-storage.ts');
    storage.setItem(obsolete + '/workspace/other', Buffer.from(bytes).toString('base64'));
    loadSavedWorkspace();
    expect(storage.getItem(obsolete + '/workspace/other')).toBeNull();
    const clean = { linkedDirPath: dirPath, pendingDiskChanges: false };
    expect(saveWorkspaceSnapshot('On disk', bundle, meta, 'home', clean).ok).toBe(true);
    expect(storage.length).toBe(0);
    storage.setItem(obsolete + dirPath, Buffer.from(bytes).toString('base64'));
    expect(
      saveWorkspaceSnapshot('Draft', bundle, meta, 'home', { ...clean, pendingDiskChanges: true })
        .ok,
    ).toBe(true);
    expect(storage.getItem(obsolete + dirPath)).toBeNull();
    expect(
      loadLinkedWorkspaceRecoveries(dirPath)[0]?.bundle.binaryAssets?.['large.bin'],
    ).toHaveLength(bytes.length);
  });

  it('starts an app without a Studio workspace unbound even if the origin remembers another app', () => {
    const storage = stubBrowserStorage();
    const appA = makeTempDir('studio-scope-A-');
    const appB = makeTempDir('studio-scope-B-');
    fs.writeFileSync(path.join(appB, 'brookesia.json'), '{}');
    const aWorkspace = path.join(appA, 'design');
    storage.setItem('brookesia_ui_studio_linked_dir_v1', JSON.stringify({ dirPath: aWorkspace }));
    storage.setItem('brookesia_ui_studio_cli_startup_applied_v1', '');
    storage.setItem('brookesia_ui_studio_workspace_selection_v1', aWorkspace);
    const statusA = { available: true, appProjectRoot: appA };
    persistWorkspaceSelection(statusA, aWorkspace);
    const statusB = { available: true, ...detectAppProjectContext(appA, appB) };
    expect(statusB).toMatchObject({
      appProjectRoot: appB,
      defaultRootDir: appB,
      startupProjectDir: '',
    });
    expect(resolveStartupWorkspacePath(statusB)).toBe('');
    expect(resolveStartupWorkspacePath(statusA)).toBe(aWorkspace);
    const bWorkspace = path.join(appB, 'design');
    expect(resolveStartupWorkspacePath({ ...statusB, selectedWorkspacePath: bWorkspace })).toBe(
      bWorkspace,
    );
    expect(resolveStartupWorkspacePath({ ...statusB, startupProjectDir: bWorkspace })).toBe(
      bWorkspace,
    );
    expect(resolveStartupWorkspacePath({ available: true })).toBe(aWorkspace);
  });

  it('keeps a newer unsynced browser selection, including an empty standalone path', () => {
    const storage = stubBrowserStorage();
    const status = {
      available: true,
      appProjectRoot: '/workspace/app',
      selectedWorkspacePath: '/workspace/app/runtime',
      selectedWorkspaceUpdatedAt: Date.now(),
    };
    const updatedAt = persistWorkspaceSelection(status, '');
    expect(updatedAt).toBeGreaterThan(status.selectedWorkspaceUpdatedAt);
    expect(JSON.parse(storage.getItem(storage.key(0)!)!)).toEqual({ dirPath: '', updatedAt });
    expect(resolveStartupWorkspacePath(status)).toBe('');
    expect(
      resolveStartupWorkspacePath({ ...status, selectedWorkspaceUpdatedAt: updatedAt + 1 }),
    ).toBe(status.selectedWorkspacePath);
    storage.setItem(storage.key(0)!, '/workspace/legacy');
    expect(
      resolveStartupWorkspacePath({ available: true, appProjectRoot: status.appProjectRoot }),
    ).toBe('/workspace/legacy');
    expect(resolveStartupWorkspacePath(status)).toBe(status.selectedWorkspacePath);
  });

  it.skipIf(!hasBrowserStudio)(
    'loads a clean editable canvas for app B after opening app A Runtime',
    async () => {
      const appA = makeTempDir('studio-browser-app-a-');
      const appB = makeTempDir('studio-browser-app-b-');
      const runtime = path.join(appA, 'demo-runtime');
      fs.mkdirSync(runtime);
      fs.writeFileSync(
        path.join(runtime, 'root.json'),
        JSON.stringify({ version: '0.1.1', assets: ['home.json'] }),
      );
      fs.writeFileSync(
        path.join(runtime, 'home.json'),
        JSON.stringify(browserScreen('app_a_home')),
      );
      await withBrowserStudio(async (page, url) => {
        let status: { appProjectRoot?: string; startupProjectDir: string } = {
          startupProjectDir: runtime,
        };
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({ json: { ok: true, available: true, ...status } }),
        );
        const name = page.getByTestId('project-name-input');
        await page.goto(url);
        await expect.poll(() => name.inputValue()).toBe('demo-runtime');
        expect(await name.getAttribute('readonly')).not.toBeNull();
        await page.getByTestId('screen-tab-app_a_home').waitFor();
        expect(
          await page.evaluate(() =>
            JSON.parse(localStorage.getItem('brookesia_ui_studio_workspace_v1') || '{}'),
          ),
        ).toMatchObject({
          projectName: 'demo-runtime',
          runtimeSource: fs.realpathSync.native(runtime),
        });
        status = { appProjectRoot: appB, startupProjectDir: '' };
        await page.reload();
        await page
          .getByTestId('starter-templates-modal')
          .getByRole('button', { name: '关闭' })
          .click();
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        expect(await name.inputValue()).toBe('智能温控中控');
        expect(await name.getAttribute('readonly')).toBeNull();
        expect(await page.getByTestId('screen-tab-app_a_home').count()).toBe(0);
        await page.getByTestId('screen-tab-climate_hub').waitFor();
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'restores the standalone draft after the newer workspace selection fails to sync',
    async () => {
      const appProjectRoot = makeTempDir('studio-browser-selection-');
      const runtime = path.join(appProjectRoot, 'previous-runtime');
      fs.mkdirSync(runtime);
      fs.writeFileSync(
        path.join(runtime, 'root.json'),
        JSON.stringify({ version: '0.1.1', assets: ['home.json'] }),
      );
      fs.writeFileSync(
        path.join(runtime, 'home.json'),
        JSON.stringify(browserScreen('previous_home')),
      );
      const selectedWorkspaceUpdatedAt = Date.now();
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: {
              ok: true,
              available: true,
              appProjectRoot,
              startupProjectDir: runtime,
              selectedWorkspacePath: runtime,
              selectedWorkspaceUpdatedAt,
            },
          }),
        );
        await page.route('**/__studio_fs/workspace-selection', (route) =>
          route.fulfill({ status: 500 }),
        );
        await page.addInitScript(() => {
          const schedule = window.setTimeout.bind(window);
          const backup = { replay: undefined as (() => void) | undefined };
          Object.assign(window, { previousWorkspaceBackup: backup });
          window.setTimeout = (handler, delay, ...args) => {
            if (delay === 300 && typeof handler === 'function') {
              backup.replay ??= () => handler(...args);
            }
            return schedule(handler, delay, ...args);
          };
        });
        await page.goto(url);
        await page.getByTestId('screen-tab-previous_home').waitFor();
        await page.waitForFunction(
          () => typeof Reflect.get(window, 'previousWorkspaceBackup').replay === 'function',
        );
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('import-tab-json').click();
        await page.locator('.json-textarea').fill(JSON.stringify(browserScreen('standalone_home')));
        const failedSync = page.waitForResponse('**/__studio_fs/workspace-selection');
        await page.getByRole('button', { name: '解析文本并载入画布' }).click();
        const response = await failedSync;
        expect(response.status()).toBe(500);
        expect(response.request().postDataJSON()).toMatchObject({ dirPath: '' });
        expect(response.request().postDataJSON().updatedAt).toBeGreaterThan(
          selectedWorkspaceUpdatedAt,
        );
        await page.getByTestId('screen-tab-standalone_home').waitFor();
        await page.evaluate(() => Reflect.get(window, 'previousWorkspaceBackup').replay());
        const stored = await page.evaluate(
          ({ appProjectRoot, runtime }) => ({
            selection: JSON.parse(
              localStorage.getItem(
                'brookesia_ui_studio_workspace_selection_v2:' +
                  JSON.stringify([appProjectRoot, runtime]),
              ) ?? 'null',
            ),
            snapshot: JSON.parse(
              localStorage.getItem('brookesia_ui_studio_workspace_v1:' + appProjectRoot) ?? 'null',
            ),
          }),
          { appProjectRoot, runtime },
        );
        expect(stored.selection).toEqual(response.request().postDataJSON());
        expect(stored.snapshot).toMatchObject({ activeScreenId: 'standalone_home' });
        await page.reload();
        await page.getByTestId('screen-tab-standalone_home').waitFor();
        expect(await page.getByTestId('screen-tab-previous_home').count()).toBe(0);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'keeps the active canvas and binding when conflicted edits cannot be backed up',
    async () => {
      const parent = makeTempDir('studio-browser-backup-projects-');
      const createProject = (id: string) => {
        const dirPath = path.join(parent, id);
        const encode = (path: string, contents: object) => ({
          path,
          base64: Buffer.from(JSON.stringify(contents)).toString('base64'),
        });
        return saveLocalProjectDirectory({
          dirPath,
          entries: [
            projectEntries(id)[0],
            encode('runtime/root.json', { version: '0.1.1', assets: ['home.json'] }),
            encode('runtime/home.json', browserScreen(id)),
          ],
        });
      };
      const original = createProject('before');
      const next = createProject('after');
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: {
              ok: true,
              available: true,
              startupProjectDir: original.dirPath,
            },
          }),
        );
        await page.addInitScript(() => {
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === 'brookesia_ui_studio_backup_v1') {
              throw new DOMException('Backup quota exceeded', 'QuotaExceededError');
            }
            setItem.call(this, key, value);
          };
        });
        await page.goto(url);
        await page.getByTestId('screen-tab-before').waitFor();
        const root = path.join(original.dirPath, 'runtime', 'root.json');
        fs.appendFileSync(root, '\n');
        const name = page.getByTestId('project-name-input');
        const saving = page.context().waitForEvent('response', (response) =>
          response.url().endsWith('/__studio_fs/save-delta'),
        );
        await name.fill('Unsaved edit');
        const response = await saving;
        expect(response.status()).toBe(409);
        const conflict = await response.json();
        expect(conflict).toMatchObject({ code: 'DISK_CONFLICT', error: expect.any(String) });
        await page.getByText(conflict.error, { exact: false }).waitFor();
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-open-local-dir').fill(next.dirPath);
        await page.getByTestId('btn-confirm-open-local-dir').click();
        await page.getByText(/切换工程前备份失败.*Backup quota exceeded/).waitFor();
        expect(await name.inputValue()).toBe('Unsaved edit');
        expect(await page.getByTestId('screen-tab-before').count()).toBe(1);
        expect(await page.getByTestId('screen-tab-after').count()).toBe(0);
        expect(await page.getByTestId('project-save-status').getAttribute('title')).toContain(
          original.dirPath,
        );
        await page.getByRole('button', { name: '取消', exact: true }).click();
        page.once('dialog', (dialog) => void dialog.accept());
        const reload = page.waitForResponse('**/__studio_fs/open');
        await page.getByRole('button', { name: '丢弃备份并从磁盘重新加载' }).click();
        expect((await reload).ok()).toBe(true);
        await expect.poll(() => name.inputValue()).toBe('before');
        expect(await page.getByText(/切换工程前备份失败/).count()).toBe(0);
        expect(openLocalProjectDirectory(original.dirPath).entries).toContainEqual({
          path: 'runtime/root.json',
          base64: fs.readFileSync(root).toString('base64'),
        });
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'reads the old restore target before backing up the dirty workspace and stops on quota errors',
    async () => {
      await withBrowserStudio(async (page, url) => {
        await page.addInitScript((screen) => {
          localStorage.setItem(
            'brookesia_ui_studio_backup_v1',
            JSON.stringify({
              version: 1,
              projectName: 'Older backup',
              activeScreenId: screen.id,
              savedAt: Date.now(),
              files: {
                'root.json': { version: '0.1.1', assets: ['home.json'] },
                'home.json': screen,
              },
              meta: {
                schemaVersion: '0.1.0',
                canvasResolution: { width: 480, height: 320, density: 1 },
                viewport: { panX: 0, panY: 0, zoom: 1 },
                guides: [],
                nodes: {},
              },
            }),
          );
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (
              sessionStorage.getItem('workspace-restore-quota') &&
              /^brookesia_ui_studio_(?:workspace|backup)_v1$/.test(key)
            ) {
              throw new DOMException('Backup quota exceeded', 'QuotaExceededError');
            }
            setItem.call(this, key, value);
          };
        }, browserScreen('older_backup'));
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.evaluate(() => sessionStorage.setItem('workspace-restore-quota', '1'));
        const name = page.getByTestId('project-name-input');
        await name.fill('Current unsaved workspace');
        await page.getByTestId('btn-open-import').click();
        const restore = page.getByRole('button', { name: /恢复上次备份.*Older backup/ });
        await restore.click();
        await page.getByText(/恢复备份失败.*Backup quota exceeded/).waitFor();
        expect(await name.inputValue()).toBe('Current unsaved workspace');
        expect(await page.getByTestId('screen-tab-older_backup').count()).toBe(0);
        await page.evaluate(() => sessionStorage.removeItem('workspace-restore-quota'));
        await restore.click();
        await page.getByTestId('screen-tab-older_backup').waitFor();
        expect(await name.inputValue()).toBe('Older backup');
        expect(
          await page.evaluate(
            () => JSON.parse(localStorage.getItem('brookesia_ui_studio_backup_v1')!).projectName,
          ),
        ).toBe('Current unsaved workspace');
      });
    },
  );

  it.skipIf(!hasBrowserStudio).each([
    ['starter template', 'starter-card-blank_starter'],
    ['custom blank', 'btn-create-custom-blank'],
  ])('checks the backup before exclusively creating a %s', async (_kind, action) => {
    const parent = makeTempDir('studio-browser-exclusive-backup-');
    const newDir = path.join(parent, 'retryable-project');
    await withBrowserStudio(async (page, url) => {
      page.on('dialog', (dialog) => void dialog.accept());
      await page.addInitScript(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (
            sessionStorage.getItem('workspace-create-quota') &&
            /^brookesia_ui_studio_(?:workspace|backup)_v1$/.test(key)
          ) {
            throw new DOMException('Backup quota exceeded', 'QuotaExceededError');
          }
          setItem.call(this, key, value);
        };
      });
      await page.goto(url);
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
      await page.evaluate(() => sessionStorage.setItem('workspace-create-quota', '1'));
      const name = page.getByTestId('project-name-input');
      await name.fill('Unsaved before creation');
      const create = async () => {
        await page.getByTestId('btn-open-starter-templates').click();
        await page.getByTestId('input-new-project-name').fill(path.basename(newDir));
        await page.getByTestId('input-new-project-dir').fill(parent);
        await page.getByTestId(action).click();
      };
      await create();
      await page.getByText(/切换工程前备份失败.*Backup quota exceeded/).waitFor();
      expect(fs.existsSync(newDir)).toBe(false);
      expect(await name.inputValue()).toBe('Unsaved before creation');

      await page.evaluate(() => sessionStorage.removeItem('workspace-create-quota'));
      let finishSave!: () => void;
      const allowSave = new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      await page.route('**/__studio_fs/save', async (route) => {
        await allowSave;
        await route.continue();
      });
      const request = page.waitForRequest('**/__studio_fs/save');
      try {
        await create();
        expect((await request).postDataJSON()).toMatchObject({ exclusiveCreate: true });
        await name.fill('Edit while the disk creation is pending');
        expect(await name.inputValue()).toBe('Unsaved before creation');
      } finally {
        finishSave();
      }
      await expect.poll(() => name.inputValue()).toBe(path.basename(newDir));
      expect(openLocalProjectDirectory(newDir).detectedLayout).toBe('full-studio');
    });
  });

  it('rejects malformed delta entries before applying any of the other changes', () => {
    const dirPath = makeTempDir('studio-invalid-delta-');
    const { revision } = saveBrowserProject(dirPath, 'home');
    const draft = { dirPath, expectedRevision: revision };
    for (const bad of [
      { upsertEntries: {} },
      { upsertEntries: [null] },
      { upsertEntries: [{ path: 'runtime/a.bin', base64: 12 }] },
      { upsertEntries: [{ path: 'runtime/a.bin', base64: '!!' }] },
      { upsertEntries: [{ path: 'runtime/CONOUT$.json', base64: 'e30=' }] },
      { upsertEntries: [{ path: 'runtime/images/CONIN$.bin', base64: 'YQ==' }] },
      { upsertEntries: [{ path: 'runtime/clock$.txt', base64: 'YQ==' }] },
      { upsertEntries: [{ path: 'runtime/a\ud800.bin', base64: 'YQ==' }] },
      { upsertEntries: [
        { path: 'runtime/café.bin', base64: 'YQ==' },
        { path: 'runtime/cafe\u0301.bin', base64: 'Yg==' },
      ] },
      { upsertEntries: [{ path: 'runtime/a.bin', base64: 'YQ==' }, { path: 'runtime/b.bin' }] },
      {
        upsertEntries: [{ path: 'runtime/a.bin', base64: 'YQ==' }],
        deletePaths: ['runtime/A.bin'],
      },
      { deletePaths: 'runtime/home.json' },
      { deletePaths: [null] },
      { deletePaths: ['/runtime/home.json'] },
    ]) {
      expect(() => saveDeltaLocalProjectDirectory({ ...draft, ...bad })).toThrow(
        expect.objectContaining({ statusCode: 400 }),
      );
    }
    expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
  });

  it('includes reversions of in-flight edits, additions and deletions in the next delta', () => {
    const files = { 'root.json': { version: '0.1.1', assets: [] } };
    const media = new Uint8Array(150 * 1024);
    const base = {
      meta: { projectName: 'Original' } as StudioSidecarMeta,
      bundle: { files, binaryAssets: { 'media.bin': media, 'old.bin': Uint8Array.of(1) } },
    };
    const first = prepareProjectDelta(base, {
      meta: { ...base.meta, projectName: 'Temporary' },
      bundle: { files, binaryAssets: { 'media.bin': media, 'new.bin': Uint8Array.of(2) } },
    });
    const revert = prepareProjectDelta(base, base, first);
    expect(revert.deletePaths).toEqual(['runtime/new.bin']);
    expect(revert.upsertEntries.map((entry) => entry.path)).toEqual([
      'runtime/old.bin',
      'studio.meta.json',
    ]);
    expect(revert.upsertEntries[0].base64).toBe('AQ==');
  });

  async function openAutoSaveFixture(page: import('playwright').Page, url: string) {
    const { dirPath } = saveBrowserProject(makeTempDir('studio-page-exit-'), 'exit');
    await page.route('**/__studio_fs/status', (route) =>
      route.fulfill({ json: { ok: true, available: true, startupProjectDir: dirPath } }),
    );
    await page.goto(url);
    await page.getByTestId('screen-tab-exit').waitFor();
    const readName = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dirPath, 'studio.meta.json'), 'utf8')).projectName;
      } catch {
        return undefined; // The transaction may be replacing the file.
      }
    };
    return { readName, name: page.getByTestId('project-name-input') };
  }

  it.skipIf(!hasBrowserStudio)('advances the bound revision across pagehide and pageshow', async () => {
    await withBrowserStudio(async (page, url) => {
      const { name, readName } = await openAutoSaveFixture(page, url);
      await name.fill('Before suspension');
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      await expect.poll(readName).toBe('Before suspension');
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await name.fill('After resuming');
      await expect.poll(readName).toBe('After resuming');
    });
  });

  it.skipIf(!hasBrowserStudio)('retries a failed background autosave at the next lifecycle flush', async () => {
    await withBrowserStudio(async (page, url) => {
      const { name, readName } = await openAutoSaveFixture(page, url);
      await page.context().route('**/__studio_fs/{save,save-delta}', (route) =>
        route.fulfill({ status: 500, json: { error: 'Temporary write failure' } }), { times: 1 });
      await name.fill('Retry this draft');
      await page.locator('[data-testid="project-save-status"].error').waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await expect.poll(readName).toBe('Retry this draft');
      await expect.poll(() => page.evaluate(() =>
        Object.keys(localStorage).some((k) => k.startsWith('brookesia_ui_studio_disk_recovery_v1:')),
      )).toBe(false);
    });
  });

  it('does not poison the Service Worker revision chain on pre-fetch or transport failure and allows long chains', async () => {
    const workerCode = fs.readFileSync(
      path.resolve(process.cwd(), 'public', 'studio-save-worker.js'),
      'utf8',
    );
    const runWorkerHarness = (fetchImpl: (url: string, init: RequestInit) => Promise<unknown>) => {
      let messageListener: ((ev: unknown) => void) | undefined;
      const waits: Promise<unknown>[] = [];
      const selfObj = {
        location: { origin: 'http://127.0.0.1:5178' },
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          if (type === 'message') messageListener = fn;
        },
      };
      vm.runInNewContext(workerCode, {
        self: selfObj,
        fetch: fetchImpl,
        AbortSignal,
        setTimeout,
        clearTimeout,
      });
      const dispatch = (request: Record<string, unknown>, previous?: MessagePort, priorWaitMs?: number) => {
        const reply = new MessageChannel();
        const receipt = new MessageChannel();
        const started = Promise.withResolvers<void>();
        const result = Promise.withResolvers<{ status: number; data: Record<string, unknown> }>();
        reply.port1.onmessage = ({ data }) => {
          if (data?.type === 'started') {
            started.resolve();
            return;
          }
          reply.port1.close();
          result.resolve(data?.type === 'result' ? data.result : data);
        };
        messageListener!({
          origin: 'http://127.0.0.1:5178',
          data: { type: 'save-delta', request, priorWaitMs },
          ports: [reply.port2, receipt.port2, ...(previous ? [previous] : [])],
          waitUntil: (p: Promise<unknown>) => waits.push(p),
        });
        return { started: started.promise, result: result.promise, receipt: receipt.port1 };
      };
      return { dispatch, flush: () => Promise.all(waits) };
    };

    // Case 1: Job 1 succeeds (R0 -> R1). Job 2 times out waiting on Job 1 (pre-fetch failure).
    // Job 2 must NOT write back stale R0 to Job 3 and trigger a false 409 conflict.
    const seenRevisions: string[] = [];
    const releaseJob1 = Promise.withResolvers<void>();
    const harness1 = runWorkerHarness(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      seenRevisions.push(body.expectedRevision);
      if (seenRevisions.length === 1) {
        await releaseJob1.promise;
        return { status: 200, ok: true, json: async () => ({ ok: true, revision: 'rev-1' }) };
      }
      return { status: 409, ok: false, json: async () => ({ ok: false, code: 'DISK_CONFLICT' }) };
    });
    const j1 = harness1.dispatch({ dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] });
    const j2 = harness1.dispatch(
      { dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] },
      j1.receipt,
      25,
    );
    const j3 = harness1.dispatch(
      { dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] },
      j2.receipt,
      1000,
    );
    const r2 = await j2.result;
    const r3 = await j3.result;
    releaseJob1.resolve();
    const r1 = await j1.result;
    await harness1.flush();
    expect(r1).toMatchObject({ status: 200, data: { ok: true, revision: 'rev-1' } });
    expect(r2.status).toBe(503);
    // Job 3 received retryable 503 instead of firing fetch with stale rev-0 and getting a false 409.
    expect(r3.status).toBe(503);
    expect(seenRevisions).toEqual(['rev-0']);

    // Case 2: Explicit non-409 server rejection (500) preserves confirmed prior revision for Job 3.
    const seen2: string[] = [];
    const harness2 = runWorkerHarness(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      seen2.push(body.expectedRevision);
      if (seen2.length === 1) return { status: 200, ok: true, json: async () => ({ ok: true, revision: 'rev-1' }) };
      if (seen2.length === 2) return { status: 500, ok: false, json: async () => ({ ok: false, error: 'Disk busy' }) };
      return { status: 200, ok: true, json: async () => ({ ok: true, revision: 'rev-2' }) };
    });
    const a1 = harness2.dispatch({ dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] });
    const a2 = harness2.dispatch({ dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] }, a1.receipt, 5000);
    const a3 = harness2.dispatch({ dirPath: '/proj', expectedRevision: 'rev-0', upsertEntries: [], deletePaths: [] }, a2.receipt, 5000);
    expect((await a1.result).status).toBe(200);
    expect((await a2.result).status).toBe(500);
    expect(await a3.result).toMatchObject({ status: 200, data: { ok: true, revision: 'rev-2' } });
    await a3.started;
    await harness2.flush();
    expect(seen2).toEqual(['rev-0', 'rev-1', 'rev-1']);
  });

  it('computes reference-fast project deltas identical to full archive diffing', () => {
    const sharedScreen = { version: '0.1.1', type: 'viewScreen', id: 'home', children: [] };
    const editedBefore = { version: '0.1.1', type: 'viewScreen', id: 'detail', props: { text: 'a' } };
    const editedAfter = { version: '0.1.1', type: 'viewScreen', id: 'detail', props: { text: 'b' } };
    const bigPng = new Uint8Array(4096).fill(0x5a);
    const meta = {
      schemaVersion: '1.0',
      projectName: 'FastDelta',
      canvasResolution: { width: 480, height: 480, density: 1 },
      screenShape: 'rect',
    } as const;
    const base = {
      projectName: 'FastDelta',
      meta: meta as never,
      bundle: {
        version: '0.1.1',
        root: { version: '0.1.1', assets: ['screens/home.json', 'screens/detail.json'] },
        files: {
          'root.json': { version: '0.1.1', assets: ['screens/home.json', 'screens/detail.json'] },
          'screens/home.json': sharedScreen,
          'screens/detail.json': editedBefore,
        },
        binaryAssets: { 'images/bg.png': bigPng },
      } as never,
    };
    const next = {
      projectName: 'FastDelta',
      meta: meta as never,
      bundle: {
        ...base.bundle,
        files: {
          ...base.bundle.files,
          'screens/detail.json': editedAfter,
        },
      } as never,
    };
    const delta = prepareProjectDelta(base, next);
    expect(delta.deletePaths).toEqual([]);
    expect(delta.upsertEntries.map((e) => e.path)).toEqual(['runtime/screens/detail.json']);
    const fullEntries = bundleToArchiveEntries(next.bundle, { ...next.meta, projectName: next.projectName }, 'full-studio');
    const detailEntry = fullEntries.find((e) => e.path === 'runtime/screens/detail.json')!;
    expect(Buffer.from(delta.upsertEntries[0].base64, 'base64')).toEqual(Buffer.from(detailEntry.data));
  });

  it.skipIf(!hasBrowserStudio)(
    'warns, blocks beforeunload, and writes recovery snapshot when Service Worker is unavailable for >60 KiB deltas',
    async () => {
      await withBrowserStudio(async (page, url) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'serviceWorker', {
            get() {
              throw new DOMException('Disabled by browser policy', 'SecurityError');
            },
          });
          const schedule = window.setTimeout.bind(window);
          window.setTimeout = (handler, delay, ...args) =>
            schedule(handler, delay === 350 ? 60_000 : delay, ...args);
        });
        const { name } = await openAutoSaveFixture(page, url);
        await page.context().route('**/__studio_fs/save-delta', async () => {
          await new Promise(() => undefined);
        });
        await name.fill('Oversized ' + '文'.repeat(24000));
        const prevented = await page.evaluate(() => {
          const ev = new Event('beforeunload', { cancelable: true });
          window.dispatchEvent(ev);
          return ev.defaultPrevented;
        });
        expect(prevented).toBe(true);
        await page.locator('[data-testid="project-save-status"].error').waitFor();
        const hasRecovery = await page.evaluate(() =>
          Object.keys(localStorage).some((k) => k.startsWith('brookesia_ui_studio_disk_recovery_v1:')),
        );
        expect(hasRecovery).toBe(true);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)('keeps saving when the browser denies Service Worker access', async () => {
    await withBrowserStudio(async (page, url) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'serviceWorker', {
          get() {
            throw new DOMException('Disabled by browser policy', 'SecurityError');
          },
        });
      });
      const { name, readName } = await openAutoSaveFixture(page, url);
      await name.fill('Fallback save');
      await expect.poll(readName).toBe('Fallback save');
    });
  });

  it.skipIf(!hasBrowserStudio).each(['autosave', 'manual save'])(
    'finishes an oversized delta behind a pending %s after the editor tab closes',
    async (mode) => {
      await withBrowserStudio(async (page, url) => {
        if (mode === 'manual save') {
          await page.addInitScript(() => {
            const schedule = window.setTimeout.bind(window);
            window.setTimeout = (handler, delay, ...args) =>
              schedule(handler, delay === 350 ? 60_000 : delay, ...args);
          });
        }
        const { name, readName } = await openAutoSaveFixture(page, url);
        const release = Promise.withResolvers<void>();
        const writes: { size: number; endpoint: string }[] = [];
        await page.context().route('**/__studio_fs/{save,save-delta}', async (route) => {
          const request = route.request();
          writes.push({
            endpoint: new URL(request.url()).pathname,
            size: request.postDataBuffer()!.length,
          });
          if (writes.length === 1) await release.promise;
          await route.continue();
        });
        const latest = 'Latest ' + '文'.repeat(24000);
        try {
          await name.fill('First edit');
          if (mode === 'manual save') {
            await page.getByTestId('btn-open-export').click();
            await page.getByTestId('btn-save-dir-full').click();
            await page.locator('.modal-backdrop').getByRole('button', { name: '关闭', exact: true }).click();
          }
          await expect.poll(() => writes.length).toBe(1);
          await name.fill(latest);
          const closed = page.waitForEvent('close');
          await page.close({ runBeforeUnload: true });
          await closed;
        } finally {
          release.resolve();
        }
        await expect.poll(() => readName() === latest, { timeout: 8000 }).toBe(true);
        expect(writes).toHaveLength(2);
        expect(writes[1].endpoint).toBe('/__studio_fs/save-delta');
        expect(writes[1].size).toBeGreaterThan(65536);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'drains the debounced disk save before reopening the bound directory',
    async () => {
      const original = saveBrowserProject(makeTempDir('studio-browser-reopen-'), 'reopen');
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: { ok: true, available: true, startupProjectDir: original.dirPath },
          }),
        );
        await page.addInitScript(() => {
          const setTimeout = window.setTimeout.bind(window);
          window.setTimeout = (handler, delay, ...args) =>
            setTimeout(
              handler,
              delay === 350 && !sessionStorage.getItem('resume-autosave') ? 60_000 : delay,
              ...args,
            );
        });
        await page.goto(url);
        await page.getByTestId('screen-tab-reopen').waitFor();
        const calls: string[] = [];
        let finishSave!: () => void;
        const allowSave = new Promise<void>((resolve) => {
          finishSave = resolve;
        });
        await page.route('**/__studio_fs/save', async (route) => {
          calls.push('save');
          await allowSave;
          await route.continue();
        });
        await page.route('**/__studio_fs/open', (route) => {
          calls.push('open');
          return route.continue();
        });
        const name = page.getByTestId('project-name-input');
        await name.fill('Edit still in debounce');
        await page.getByTestId('btn-open-import').click();
        try {
          await page.getByTestId('btn-confirm-open-local-dir').click();
          await expect.poll(() => calls[0]).toBe('save');
          expect(calls).toEqual(['save']);
        } finally {
          finishSave();
        }
        await page.getByTestId('btn-confirm-open-local-dir').waitFor({ state: 'hidden' });
        expect(calls).toEqual(['save', 'open']);
        expect(await name.inputValue()).toBe('Edit still in debounce');
        const reopened = openLocalProjectDirectory(original.dirPath);
        await page.evaluate(() => sessionStorage.setItem('resume-autosave', '1'));
        const saved = page.context().waitForEvent('response', (response) =>
          response.url().endsWith('/__studio_fs/save-delta'),
        );
        await name.fill('Edit after reopening');
        const response = await saved;
        expect(response.ok()).toBe(true);
        expect(response.request().postDataJSON()).toMatchObject({
          expectedRevision: reopened.revision,
        });
      });
    },
  );

  it.skipIf(!hasBrowserStudio).each([500, 409])(
    'keeps the active canvas and its recovery when flushing a bound reopen fails with HTTP %i',
    async (status) => {
      const original = saveBrowserProject(
        makeTempDir('studio-browser-reopen-failure-'),
        'original',
      );
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: { ok: true, available: true, startupProjectDir: original.dirPath },
          }),
        );
        await page.addInitScript(() => {
          const schedule = window.setTimeout.bind(window);
          window.setTimeout = (handler, delay, ...args) => {
            if (delay === 300 && typeof handler === 'function') {
              Object.assign(window, { fireBrowserBackup: () => handler(...args) });
            }
            return schedule(handler, delay === 300 || delay === 350 ? 60_000 : delay, ...args);
          };
        });
        await page.goto(url);
        await page.getByTestId('screen-tab-original').waitFor();
        const error = `Injected save failure (${status})`;
        let finishSave!: () => void;
        const allowSave = new Promise<void>((resolve) => {
          finishSave = resolve;
        });
        await page.route('**/__studio_fs/save', async (route) => {
          await allowSave;
          await route.fulfill({
            status,
            json: { error, code: status === 409 ? 'DISK_CONFLICT' : '' },
          });
        });
        const recoveries = () =>
          page.evaluate(() =>
            Object.keys(localStorage)
              .filter((key) => key.startsWith('brookesia_ui_studio_disk_recovery_v1:'))
              .map((key) => JSON.parse(localStorage.getItem(key)!)),
          );
        const opened: string[] = [];
        await page.route('**/__studio_fs/open', (route) => {
          opened.push(route.request().postDataJSON().dirPath);
          return route.continue();
        });
        const name = page.getByTestId('project-name-input');
        await name.fill('Unsaved changes to retain');
        await page.getByTestId('btn-open-import').click();
        const saving = page.waitForRequest('**/__studio_fs/save');
        try {
          await page.getByTestId('btn-confirm-open-local-dir').click();
          await saving;
          await page.evaluate(() => {
            (window as unknown as { fireBrowserBackup: () => void }).fireBrowserBackup();
          });
          expect(await recoveries()).toEqual([]);
        } finally {
          finishSave();
        }
        await page.getByText('重新打开前自动保存失败：' + error, { exact: true }).waitFor();
        expect(opened).toEqual([]);
        expect(await name.inputValue()).toBe('Unsaved changes to retain');
        expect(await page.getByTestId('screen-tab-original').count()).toBe(1);
        expect(openLocalProjectDirectory(original.dirPath).revision).toBe(original.revision);
        expect(await recoveries()).toEqual([
          expect.objectContaining({
            projectName: 'Unsaved changes to retain',
            linkedDirPath: original.dirPath,
            baseDiskRevision: original.revision,
            pendingDiskChanges: true,
          }),
        ]);
        await page.reload();
        await page.getByText(/检测到可恢复的浏览器备份/).waitFor();
        expect(await name.inputValue()).toBe(original.dirName);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'cancels a discarded browser backup and ignores its callback during disk reload',
    async () => {
      const original = saveBrowserProject(makeTempDir('studio-browser-discard-timer-'), 'original');
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: { ok: true, available: true, startupProjectDir: original.dirPath },
          }),
        );
        await page.goto(url);
        await page.getByTestId('screen-tab-original').waitFor();
        await page.evaluate(() => {
          const schedule = window.setTimeout.bind(window);
          const cancel = window.clearTimeout.bind(window);
          const backup = { timer: 0, cancelled: false, fire: () => {} };
          Object.assign(window, { pendingTestBackup: backup });
          window.setTimeout = (handler, delay, ...args) => {
            if (delay !== 300 || typeof handler !== 'function')
              return schedule(handler, delay, ...args);
            backup.fire = () => handler(...args);
            backup.timer = schedule(handler, 60_000, ...args);
            backup.cancelled = false;
            return backup.timer;
          };
          window.clearTimeout = (timer) => {
            if (timer === backup.timer) backup.cancelled = true;
            cancel(timer);
          };
        });
        await page.context().route('**/__studio_fs/save-delta', (route) =>
          route.fulfill({ status: 409, json: { code: 'DISK_CONFLICT', error: 'Disk changed' } }),
        );
        const name = page.getByTestId('project-name-input');
        await name.fill('Draft to discard');
        const discard = page.getByRole('button', { name: '丢弃备份并从磁盘重新加载' });
        await discard.waitFor();
        const recoveryKeys = () =>
          page.evaluate(() =>
            Object.keys(localStorage).filter((key) =>
              key.startsWith('brookesia_ui_studio_disk_recovery_v1:'),
            ),
          );
        expect(await recoveryKeys()).toHaveLength(1);
        let resumeReload!: () => void;
        const allowReload = new Promise<void>((resolve) => {
          resumeReload = resolve;
        });
        await page.route('**/__studio_fs/open', async (route) => {
          await allowReload;
          await route.continue();
        });
        const reload = page.waitForRequest('**/__studio_fs/open');
        page.once('dialog', (dialog) => void dialog.accept());
        try {
          await discard.click();
          await reload;
          const timer = await page.evaluate(() => {
            const backup = (
              window as unknown as {
                pendingTestBackup: { timer: number; fire: () => void; cancelled: boolean };
              }
            ).pendingTestBackup;
            // Model a callback already dispatched when the timer was cancelled.
            backup.fire();
            return { id: backup.timer, cancelled: backup.cancelled };
          });
          expect(timer.id).toBeGreaterThan(0);
          expect(timer.cancelled).toBe(true);
          expect(await recoveryKeys()).toEqual([]);
        } finally {
          resumeReload();
        }
        await expect.poll(() => name.inputValue()).toBe(original.dirName);
        expect(await page.getByText(/检测到可恢复的浏览器备份/).count()).toBe(0);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'allows edits to a newly imported ZIP while a superseded directory open is still pending',
    async () => {
      const parent = makeTempDir('studio-browser-directory-then-zip-');
      const directory = saveBrowserProject(path.join(parent, 'slow-directory'), 'slow_directory');
      const imported = saveBrowserProject(path.join(parent, 'zip-source'), 'zip_wins');
      const zip = zipBrowserProject(imported.dirPath);
      await withBrowserStudio(async (page, url) => {
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        let finishOpen!: () => void;
        const allowOpen = new Promise<void>((resolve) => {
          finishOpen = resolve;
        });
        await page.route('**/__studio_fs/open', async (route) => {
          await allowOpen;
          await route.continue();
        });
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-open-local-dir').fill(directory.dirPath);
        const opening = page.waitForRequest('**/__studio_fs/open');
        const name = page.getByTestId('project-name-input');
        try {
          await page.getByTestId('btn-confirm-open-local-dir').click();
          expect((await opening).postDataJSON()).toMatchObject({ dirPath: directory.dirPath });
          await page.getByTestId('input-import-zip').setInputFiles({
            name: 'newer.zip',
            mimeType: 'application/zip',
            buffer: zip,
          });
          await page.getByTestId('screen-tab-zip_wins').waitFor();
          await name.fill('Edited while directory open is pending');
          expect(await name.inputValue()).toBe('Edited while directory open is pending');
        } finally {
          finishOpen();
        }
      });
    },
  );

  it.skipIf(!hasBrowserStudio).each([
    ['starter template', 'starter-card-blank_starter'],
    ['custom blank', 'btn-create-custom-blank'],
  ])('keeps a late %s directory when a newer ZIP import wins the canvas', async (_kind, action) => {
    const parent = makeTempDir('studio-browser-new-then-import-');
    const createdDir = path.join(parent, 'late-project');
    const imported = saveBrowserProject(path.join(parent, 'zip-source'), 'zip_wins');
    const zip = zipBrowserProject(imported.dirPath);
    await withBrowserStudio(async (page, url) => {
      page.once('dialog', (dialog) => void dialog.accept());
      await page.goto(url);
      await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
      let finishSave!: () => void;
      const allowSave = new Promise<void>((resolve) => {
        finishSave = resolve;
      });
      await page.route('**/__studio_fs/save', async (route) => {
        await allowSave;
        await route.continue();
      });
      await page.getByTestId('btn-open-starter-templates').click();
      await page.getByTestId('input-new-project-name').fill(path.basename(createdDir));
      await page.getByTestId('input-new-project-dir').fill(parent);
      const creation = page.waitForRequest('**/__studio_fs/save');
      try {
        await page.getByTestId(action).click();
        expect((await creation).postDataJSON()).toMatchObject({ exclusiveCreate: true });
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-import-zip').setInputFiles({
          name: 'newer.zip',
          mimeType: 'application/zip',
          buffer: zip,
        });
      } finally {
        finishSave();
      }
      await page.getByText(/工程已创建在.*late-project/).waitFor();
      await page.getByTestId('screen-tab-zip_wins').waitFor();
      expect(await page.getByTestId('project-name-input').inputValue()).toBe('导入工程');
      expect(openLocalProjectDirectory(createdDir).detectedLayout).toBe('full-studio');
    });
  });

  it.skipIf(!hasBrowserStudio)(
    'creates a template and a custom blank without pending backups, and locks edits during recovery',
    async () => {
      await withBrowserStudio(async (page, url) => {
        const parent = makeTempDir('studio-browser-projects-');
        page.on('dialog', (dialog) => void dialog.accept());
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        for (const [name, action] of [
          ['template-demo', 'starter-card-blank_starter'],
          ['custom-demo', 'btn-create-custom-blank'],
        ]) {
          await page.getByTestId('btn-open-starter-templates').click();
          await page.getByTestId('input-new-project-name').fill(name);
          await page.getByTestId('input-new-project-dir').fill(parent);
          await page.getByTestId(action).click();
          await expect
            .poll(() => page.getByTestId('project-save-status').textContent())
            .toContain(name);
          // Let the 300 ms browser backup debounce observe the newly bound project.
          await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 450)));
          expect(
            await page.evaluate(() =>
              Object.keys(localStorage).filter((key) =>
                key.startsWith('brookesia_ui_studio_disk_recovery_v1:'),
              ),
            ),
          ).toEqual([]);
        }

        const dirPath = path.join(parent, 'custom-demo');
        const opened = openLocalProjectDirectory(dirPath);
        const files = Object.fromEntries(
          opened.entries
            .filter(({ path }) => path.startsWith('runtime/'))
            .map(({ path, base64 }) => [
              path.slice('runtime/'.length),
              JSON.parse(Buffer.from(base64, 'base64').toString()),
            ]),
        );
        const meta = JSON.parse(fs.readFileSync(path.join(dirPath, 'studio.meta.json'), 'utf8'));
        await page.evaluate(
          ({ dirPath, files, meta }) => {
            localStorage.setItem(
              'brookesia_ui_studio_disk_snapshot_v1:' + dirPath,
              JSON.stringify({
                version: 1,
                linkedDirPath: dirPath,
                projectName: 'Other tab draft',
                savedAt: Date.now(),
                files,
                meta,
              }),
            );
          },
          { dirPath: opened.dirPath, files, meta },
        );
        await page.reload();
        await page.getByText(/检测到可恢复的浏览器备份/).waitFor();
        const name = page.getByTestId('project-name-input');
        expect(await name.inputValue()).toBe('custom-demo');
        expect(await name.getAttribute('readonly')).not.toBeNull();
        await page.getByTestId('left-tab-widgets').click();
        await page.getByTestId('widget-insert-label').click();
        await page
          .getByTestId('studio-statusbar')
          .getByText(/请先恢复或丢弃待处理的浏览器备份/)
          .waitFor();
        expect(openLocalProjectDirectory(dirPath).revision).toBe(opened.revision);
        await page.getByRole('button', { name: '忽略并丢弃备份' }).click();
        await name.fill('Recovered editing');
        await expect
          .poll(
            () =>
              JSON.parse(fs.readFileSync(path.join(dirPath, 'studio.meta.json'), 'utf8'))
                .projectName,
          )
          .toBe('Recovered editing');
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'never sends a Save As write after a failed inspect-only request',
    async () => {
      const target = makeTempDir('studio-browser-save-as-target-');
      saveLocalProjectDirectory({ dirPath: target, entries: projectEntries('existing') });
      const journal = path.join(target, '.studio-tx.json');
      fs.writeFileSync(journal, '{}');
      await withBrowserStudio(async (page, url) => {
        const saves: unknown[] = [];
        page.on('request', (request) => {
          if (new URL(request.url()).pathname === '/__studio_fs/save')
            saves.push(request.postDataJSON());
        });
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('project-save-status').click();
        await page.getByTestId('input-project-save-directory').fill(target);
        await page.getByTestId('btn-save-project-directory').click();
        await page.getByText(/目录写入失败.*incomplete save/).waitFor();
        expect(saves).toEqual([]);
        expect(fs.readFileSync(journal, 'utf8')).toBe('{}');
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'shows project location details and keeps ZIP copies detached until explicitly saved',
    async () => {
      const parent = makeTempDir('studio-browser-project-location-');
      const { bundle, meta } = STARTER_TEMPLATES.find(({ id }) => id === 'desktop_hub')!.create();
      for (const id of ['room_lights', 'scenes', 'settings']) {
        const file = `screens/${id}.json`;
        bundle.files[file] = browserScreen(id);
        (bundle.files['root.json'] as { assets: string[] }).assets.push(file);
      }
      const saved = saveLocalProjectDirectory({
        dirPath: path.join(parent, 'home-control'),
        entries: bundleToArchiveEntries(bundle, { ...meta, projectName: '横屏桌面中控' }).map(
          ({ path: name, data }) => ({ path: name, base64: Buffer.from(data).toString('base64') }),
        ),
      });
      const zip = zipBrowserProject(saved.dirPath);
      const original = new Map(
        fs
          .readdirSync(saved.dirPath, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const file = path.join(entry.parentPath, entry.name);
            const oldDate = new Date('2026-11-20T15:05:00');
            fs.utimesSync(file, oldDate, oldDate);
            return [file, fs.readFileSync(file)] as const;
          }),
      );
      const unchanged = () => {
        for (const [file, bytes] of original) expect(fs.readFileSync(file)).toEqual(bytes);
      };
      await withBrowserStudio(async (page, url) => {
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('btn-open-import').click();
        expect(await page.getByTestId('import-tab-directory').getAttribute('aria-selected')).toBe(
          'true',
        );
        expect(await page.getByTestId('input-import-json').isVisible()).toBe(false);
        await page.getByTestId('import-tab-json').click();
        expect(await page.getByTestId('input-import-json').inputValue()).toBe('');
        await page.getByTestId('import-tab-directory').click();
        await page.getByTestId('input-open-local-dir').fill(saved.dirPath);
        await page.getByTestId('btn-confirm-open-local-dir').click();
        await page.getByTestId('screen-tab-desktop_home').waitFor();
        expect(await page.getByTestId(/^screen-tab-/).count()).toBe(5);
        const badge = page.getByTestId('project-save-status');
        expect(await badge.innerText()).toContain('目录: home-control');
        expect(await badge.getAttribute('title')).toContain('2026-11-20 15:05:00');
        unchanged();

        await badge.click();
        const location = page.getByTestId('project-location-dialog');
        await location.waitFor();
        expect(await location.getByTestId('project-location-path').innerText()).toBe(saved.dirPath);
        expect(await location.getByTestId('project-location-saved-at').innerText()).toContain(
          '2026-11-20 15:05:00',
        );
        await location.getByTestId('project-location-files').waitFor();
        const files = openLocalProjectDirectory(saved.dirPath, { inspectOnly: true }).entries;
        expect(await location.getByTestId('project-location-files').locator('li').count()).toBe(
          files.length,
        );
        expect(await location.getByTestId('project-location-files').innerText()).toContain(
          'studio.meta.json',
        );
        await page.route('**/__studio_fs/reveal-directory', async (route) => {
          expect(route.request().postDataJSON()).toEqual({ dirPath: saved.dirPath });
          await route.fulfill({ json: { ok: true } });
        });
        await location.getByTestId('btn-reveal-project-directory').click();
        await location.getByText('已请求系统打开文件夹。').waitFor();
        await location.getByRole('button', { name: '关闭', exact: true }).click();

        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('import-tab-zip').click();
        await page
          .getByTestId('input-import-zip')
          .setInputFiles({ name: 'home-control.zip', mimeType: 'application/zip', buffer: zip });
        const notice = page.getByTestId('workspace-unlinked-notice');
        await notice.waitFor();
        expect(await notice.innerText()).toContain('后续修改仅保存在浏览器中');
        const name = page.getByTestId('project-name-input');
        await name.fill('ZIP detached copy');
        await expect
          .poll(async () =>
            page.evaluate(() => localStorage.getItem('brookesia_ui_studio_workspace_v1')),
          )
          .toContain('ZIP detached copy');
        unchanged();
        await page.reload();
        await page.getByTestId('workspace-unlinked-notice').waitFor();
        expect(await name.inputValue()).toBe('ZIP detached copy');
        expect(await badge.innerText()).toContain('临时备份');
        unchanged();

        await page
          .getByTestId('workspace-unlinked-notice')
          .getByRole('button', { name: '选择保存位置' })
          .click();
        const newDir = path.join(parent, 'zip-copy');
        await page.getByTestId('input-project-save-directory').fill(newDir);
        await page.getByTestId('btn-save-project-directory').click();
        await expect.poll(() => badge.innerText()).toContain('目录: zip-copy');
        expect(await page.getByTestId('workspace-unlinked-notice').count()).toBe(0);
        await page
          .getByTestId('project-location-dialog')
          .getByRole('button', { name: '关闭', exact: true })
          .click();
        await name.fill('Saved ZIP copy');
        await expect
          .poll(
            () =>
              JSON.parse(fs.readFileSync(path.join(newDir, 'studio.meta.json'), 'utf8'))
                .projectName,
          )
          .toBe('Saved ZIP copy');
        unchanged();
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'reports rejected Runtime exports as errors and lists the directory management file separately',
    async () => {
      const parent = makeTempDir('studio-browser-export-notice-');
      const project = saveBrowserProject(path.join(parent, 'full-project'), 'home');
      const runtimeDir = path.join(parent, 'runtime-export');
      const manifestName = '.brookesia-studio-files.json';
      await withBrowserStudio(async (page, url) => {
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-open-local-dir').fill(project.dirPath);
        await page.getByTestId('btn-confirm-open-local-dir').click();
        await page.getByTestId('screen-tab-home').waitFor();
        await page.getByTestId('btn-open-export').click();
        await page.getByTestId('input-export-runtime-dir').fill(project.dirPath);
        await page.getByTestId('btn-confirm-export-runtime-dir').click();

        const notice = page.getByTestId('export-notice');
        await page.getByText(/目录写入失败.*完整工程目录受到保护/).waitFor();
        expect(await notice.getAttribute('role')).toBe('alert');
        expect(await notice.getAttribute('class')).toBe('metric-err');
        expect(await notice.innerText()).not.toContain('✓');
        expect(fs.existsSync(path.join(project.dirPath, 'root.json'))).toBe(false);

        await page.getByTestId('input-export-runtime-dir').fill(runtimeDir);
        const saving = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/__studio_fs/save' &&
            response.request().postDataJSON().layout === 'runtime-only',
        );
        await page.getByTestId('btn-confirm-export-runtime-dir').click();
        const response = await saving;
        expect(response.ok()).toBe(true);
        const saved = await response.json();
        expect(saved.auxiliaryFiles).toEqual([manifestName]);
        await expect.poll(() => notice.innerText()).toContain(manifestName);
        expect(await notice.getAttribute('role')).toBe('status');
        expect(await notice.getAttribute('class')).toBe('metric-ok');
        expect(await notice.innerText()).toMatch(/^✓/);
        expect(await notice.innerText()).toContain(`${saved.fileCount} 个资源文件`);
        expect(await notice.innerText()).toContain('1 个目录管理文件');

        const runtime = openLocalProjectDirectory(runtimeDir);
        expect(runtime.entries).toHaveLength(saved.fileCount);
        expect(runtime.entries.some(({ path }: { path: string }) => path === manifestName)).toBe(
          false,
        );
        const diskFiles = fs
          .readdirSync(runtimeDir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile());
        expect(diskFiles).toHaveLength(saved.fileCount + 1);

        const downloading = page.waitForEvent('download');
        await page.getByTestId('btn-export-runtime-zip').click();
        const downloaded = await downloading;
        const archive = await parseZipArchive(fs.readFileSync((await downloaded.path())!));
        expect(archive.map(({ path }) => path).sort()).toEqual(
          runtime.entries.map(({ path }: { path: string }) => path).sort(),
        );
        expect(archive.some(({ path }) => path === manifestName)).toBe(false);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'copies the project path independently of a pending folder launch and handles clipboard failures',
    async () => {
      const project = saveBrowserProject(
        path.join(makeTempDir('studio-browser-clipboard-'), 'project'),
        'home',
      );
      await withBrowserStudio(async (page, url) => {
        await page
          .context()
          .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-open-local-dir').fill(project.dirPath);
        await page.getByTestId('btn-confirm-open-local-dir').click();
        await page.getByTestId('screen-tab-home').waitFor();
        await page.getByTestId('project-save-status').click();
        const location = page.getByTestId('project-location-dialog');
        await location.getByTestId('project-location-files').waitFor();
        const copy = location.getByTestId('btn-copy-project-path');
        const reveal = location.getByTestId('btn-reveal-project-directory');
        const feedback = location.getByTestId('project-location-feedback');
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route('**/__studio_fs/reveal-directory', async (route) => {
          await gate;
          await route.fulfill({ json: { ok: true } });
        });
        try {
          await reveal.click();
          await expect.poll(() => reveal.getAttribute('aria-busy')).toBe('true');
          expect(await copy.isEnabled()).toBe(true);
          await copy.click();
          await expect.poll(() => feedback.innerText()).toContain('已复制保存路径');
          expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(project.dirPath);
        } finally {
          release();
        }
        await expect.poll(() => reveal.isEnabled()).toBe(true);
        expect(await feedback.innerText()).toContain('已复制保存路径');

        await page.evaluate(async () => {
          Reflect.set(
            window,
            'writeClipboardForTest',
            navigator.clipboard.writeText.bind(navigator.clipboard),
          );
          await navigator.clipboard.writeText('before clipboard fallback');
          Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: () => new Promise<void>(() => {}),
          });
        });
        await copy.click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 4000 })
          .toBe(project.dirPath);
        await expect.poll(() => copy.isEnabled()).toBe(true);
        expect(await feedback.innerText()).toContain('已复制保存路径');

        await page.evaluate(async () => {
          await Reflect.get(window, 'writeClipboardForTest')('before manual clipboard copy');
          Reflect.set(document, 'copyCommandForTest', document.execCommand.bind(document));
          Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
          });
          document.execCommand = () => false;
        });
        await copy.click();
        await expect.poll(() => feedback.innerText()).toContain('无法自动复制');
        expect(
          await location.getByTestId('project-location-feedback-copy').getAttribute('role'),
        ).toBe('alert');
        expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(project.dirPath);
        expect(await copy.isEnabled()).toBe(true);
        expect(await reveal.isEnabled()).toBe(true);
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C');
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()))
          .toBe(project.dirPath);

        await page.evaluate(() => {
          document.execCommand = Reflect.get(document, 'copyCommandForTest');
          Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: () => new Promise<void>(() => {}),
          });
        });
        await location.getByRole('button', { name: '关闭', exact: true }).click();
        await page.getByTestId('btn-agent-popover').click();
        const code = await page.getByTestId('agent-pairing-code-value').innerText();
        const copyCode = page.getByTitle('复制 6 位配对码', { exact: true });
        await copyCode.click();
        await expect.poll(() => copyCode.innerText(), { timeout: 4000 }).toContain('已复制');
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
        await page.evaluate(async () => {
          await Reflect.get(window, 'writeClipboardForTest')('before code rotation');
        });
        await copyCode.click();
        await page.getByTitle('刷新配对码（旧链接立即失效）', { exact: true }).click();
        await expect
          .poll(() => page.getByTestId('agent-pairing-code-value').innerText())
          .not.toBe(code);
        await page.waitForTimeout(1200);
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
          'before code rotation',
        );
        expect(await copyCode.innerText()).not.toContain('已复制');
        expect(await page.getByTestId('agent-copy-fallback').count()).toBe(0);
        const refreshedCode = await page.getByTestId('agent-pairing-code-value').innerText();
        await copyCode.click();
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 4000 })
          .toBe(refreshedCode);
      });
    },
    15000,
  );

  it.skipIf(!hasBrowserStudio)(
    'finishes a pending path copy when opening the folder after the copy starts',
    async () => {
      const project = saveBrowserProject(
        path.join(makeTempDir('studio-copy-then-reveal-'), 'project'),
        'home',
      );
      await withBrowserStudio(async (page, url) => {
        await page
          .context()
          .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('btn-open-import').click();
        await page.getByTestId('input-open-local-dir').fill(project.dirPath);
        await page.getByTestId('btn-confirm-open-local-dir').click();
        await page.getByTestId('screen-tab-home').waitFor();
        await page.getByTestId('project-save-status').click();
        const location = page.getByTestId('project-location-dialog');
        await location.getByTestId('project-location-files').waitFor();
        await page.evaluate(async () => {
          await navigator.clipboard.writeText('before reverse actions');
          Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: () => new Promise<void>(() => {}),
          });
        });
        await page.route('**/__studio_fs/reveal-directory', (route) =>
          route.fulfill({ json: { ok: true } }),
        );
        await location.getByTestId('btn-copy-project-path').click();
        await location.getByTestId('btn-reveal-project-directory').click();
        await expect
          .poll(() => location.getByTestId('project-location-feedback-reveal').innerText())
          .toContain('已请求系统打开文件夹');
        await expect
          .poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 4000 })
          .toBe(project.dirPath);
        expect(await location.getByTestId('project-location-feedback-copy').innerText()).toContain(
          '已复制保存路径',
        );
        expect(await location.getByTestId('btn-copy-project-path').isEnabled()).toBe(true);
        expect(await location.getByTestId('btn-reveal-project-directory').isEnabled()).toBe(true);
      });
    },
    15000,
  );

  it.skipIf(!hasBrowserStudio).each(['success', 'failure', 'same workspace'] as const)(
    'ignores a stale native picker result after closing its save dialog (%s)',
    async (scenario) => {
      const parent = makeTempDir('studio-stale-location-picker-');
      const oldProject = saveBrowserProject(path.join(parent, 'old-project'), 'old_home');
      const newProject = saveBrowserProject(path.join(parent, 'new-project'), 'new_home');
      const metadata = path.join(oldProject.dirPath, 'studio.meta.json');
      const original = fs.readFileSync(metadata);
      await withBrowserStudio(async (page, url) => {
        let release!: () => void;
        let requested!: () => void;
        const started = new Promise<void>((resolve) => {
          requested = resolve;
        });
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route('**/__studio_fs/pick-directory', async (route) => {
          requested();
          await gate;
          await route.fulfill({
            json:
              scenario === 'failure'
                ? { ok: false, error: 'stale picker failure' }
                : { ok: true, path: oldProject.dirPath, name: 'old-project' },
          });
        });
        try {
          await page.goto(url);
          await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
          await page.getByTestId('project-save-status').click();
          const location = page.getByTestId('project-location-dialog');
          await location.getByRole('button', { name: '选择目录', exact: true }).click();
          await started;
          await location.getByRole('button', { name: '关闭', exact: true }).click();
          if (scenario !== 'same workspace') {
            await page.getByTestId('btn-open-import').click();
            await page.getByTestId('import-tab-zip').click();
            await page.getByTestId('input-import-zip').setInputFiles({
              name: 'new.zip',
              mimeType: 'application/zip',
              buffer: zipBrowserProject(newProject.dirPath),
            });
            await page.getByTestId('screen-tab-new_home').waitFor();
          }
          await page.getByTestId('project-save-status').click();
          const intended = path.join(parent, 'intended');
          const input = location.getByTestId('input-project-save-directory');
          await input.fill(intended);
          const response = page.waitForResponse('**/__studio_fs/pick-directory');
          release();
          await (await response).finished();
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          );
          expect(await input.inputValue()).toBe(intended);
          expect(await page.getByText(/stale picker failure/).count()).toBe(0);
          expect(fs.readFileSync(metadata)).toEqual(original);
        } finally {
          release();
        }
      });
    },
    15000,
  );

  it.skipIf(!hasBrowserStudio)(
    'accepts the current picker and keeps a newer manually typed save destination',
    async () => {
      const parent = makeTempDir('studio-current-location-picker-');
      await withBrowserStudio(async (page, url) => {
        let calls = 0;
        let release!: () => void;
        let requested!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const started = new Promise<void>((resolve) => {
          requested = resolve;
        });
        await page.route('**/__studio_fs/pick-directory', async (route) => {
          if (++calls === 1) {
            await route.fulfill({ json: { ok: true, path: parent } });
            return;
          }
          requested();
          await gate;
          await route.fulfill({ json: { ok: true, path: parent } });
        });
        try {
          await page.goto(url);
          await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
          await page.getByTestId('project-save-status').click();
          const location = page.getByTestId('project-location-dialog');
          const pick = location.getByRole('button', { name: '选择目录', exact: true });
          const input = location.getByTestId('input-project-save-directory');
          await pick.click();
          await expect.poll(() => input.inputValue()).toBe(parent);
          await expect.poll(() => pick.isEnabled()).toBe(true);
          await pick.click();
          await started;
          const intended = path.join(parent, 'manual-destination');
          await input.fill(intended);
          expect(await location.getByTestId('btn-save-project-directory').isEnabled()).toBe(true);
          const response = page.waitForResponse('**/__studio_fs/pick-directory');
          release();
          await (await response).finished();
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          );
          expect(await input.inputValue()).toBe(intended);
        } finally {
          release();
        }
      });
    },
    15000,
  );

  it.skipIf(!hasBrowserStudio)(
    'keeps a Runtime derivative export registered until the browser commits its canvas',
    async () => {
      const parent = makeTempDir('studio-browser-runtime-open-');
      const original = saveBrowserProject(path.join(parent, 'original'), 'original');
      const entries = openLocalProjectDirectory(original.dirPath)
        .entries.filter(({ path }: { path: string }) => path.startsWith('runtime/'))
        .map(({ path, base64 }: { path: string; base64: string }) => ({
          path: path.slice('runtime/'.length),
          base64,
        }));
      const runtimeDir = path.join(parent, 'derivative');
      const options = { dirPath: runtimeDir, layout: 'runtime-only', entries };
      const exported = saveLocalProjectDirectory(options);
      const invalid = saveLocalProjectDirectory({
        ...options,
        dirPath: path.join(parent, 'no-screens'),
        entries: [
          {
            path: 'root.json',
            base64: Buffer.from('{"version":"0.1.1","assets":[]}').toString('base64'),
          },
        ],
      });
      const sourceMarker = (dir: string) => path.join(dir, '.brookesia-studio-runtime-source');
      await withBrowserStudio(async (page, url) => {
        await page.route('**/__studio_fs/status', (route) =>
          route.fulfill({
            json: { ok: true, available: true, startupProjectDir: original.dirPath },
          }),
        );
        await page.addInitScript(() => {
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === 'brookesia_ui_studio_backup_v1') {
              throw new DOMException('Backup quota exceeded', 'QuotaExceededError');
            }
            setItem.call(this, key, value);
          };
        });
        await page.goto(url);
        await page.getByTestId('screen-tab-original').waitFor();
        // The worker can finish an autosave before the foreground flush on project switch.
        const writes = '**/__studio_fs/{save,save-delta}';
        await page.context().route(writes, (route) =>
          route.fulfill({ status: 500, json: { error: 'Failed to flush current edits' } }),
        );
        const name = page.getByTestId('project-name-input');
        const autosave = page.context().waitForEvent('response', (response) =>
          response.url().endsWith('/__studio_fs/save-delta'),
        );
        await name.fill('Unsaved edit blocks the switch');
        expect((await autosave).status()).toBe(500);
        expect(openLocalProjectDirectory(original.dirPath).revision).toBe(original.revision);
        await page.getByTestId('btn-open-import').click();
        const open = async (dir: string) => {
          await page.getByTestId('input-open-local-dir').fill(dir);
          await page.getByTestId('btn-confirm-open-local-dir').click();
        };
        await open(invalid.dirPath);
        await page.getByText('工程中没有可加载的页面。', { exact: true }).waitFor();
        expect(fs.existsSync(sourceMarker(invalid.dirPath))).toBe(false);
        await open(runtimeDir);
        await page.getByText(/切换工程前备份失败.*Backup quota exceeded/).waitFor();
        expect(await name.inputValue()).toBe('Unsaved edit blocks the switch');
        expect(fs.existsSync(sourceMarker(runtimeDir))).toBe(false);
        expect(
          saveLocalProjectDirectory({ ...options, expectedRevision: exported.revision }).ok,
        ).toBe(true);

        await page.context().unroute(writes);
        let finishMark!: () => void;
        const allowMark = new Promise<void>((resolve) => {
          finishMark = resolve;
        });
        await page.route('**/__studio_fs/mark-runtime-source', async (route) => {
          await allowMark;
          await route.continue();
        });
        const marked = page.waitForResponse('**/__studio_fs/mark-runtime-source');
        try {
          await open(runtimeDir);
          await page.getByText(/当前内容来自只读 Runtime/).waitFor();
          expect(fs.existsSync(sourceMarker(runtimeDir))).toBe(false);
        } finally {
          finishMark();
        }
        const response = await marked;
        expect(response.ok()).toBe(true);
        expect(response.request().postDataJSON()).toEqual({
          dirPath: exported.dirPath,
          expectedRevision: exported.revision,
        });
        expect(fs.existsSync(sourceMarker(runtimeDir))).toBe(true);
        expect(() =>
          saveLocalProjectDirectory({ ...options, expectedRevision: exported.revision }),
        ).toThrow(expect.objectContaining({ statusCode: 409, code: 'RUNTIME_SOURCE_PROTECTED' }));
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'allows a revision-checked Runtime overwrite after source registration fails in the same tab',
    async () => {
      const parent = makeTempDir('studio-browser-runtime-mark-conflict-');
      const project = saveBrowserProject(path.join(parent, 'full-project'), 'full_project');
      const exported = saveLocalProjectDirectory({
        dirPath: path.join(parent, 'derivative'),
        layout: 'runtime-only',
        entries: Object.entries({
          'root.json': { version: '0.1.1', assets: ['home.json'] },
          'home.json': browserScreen('runtime_source'),
        }).map(([file, contents]) => ({
          path: file,
          base64: Buffer.from(JSON.stringify(contents)).toString('base64'),
        })),
      });
      await withBrowserStudio(async (page, url) => {
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        const open = async (dir: string) => {
          await page.getByTestId('btn-open-import').click();
          await page.getByTestId('input-open-local-dir').fill(dir);
          await page.getByTestId('btn-confirm-open-local-dir').click();
        };
        await page.route('**/__studio_fs/mark-runtime-source', (route) => {
          fs.appendFileSync(path.join(exported.dirPath, 'root.json'), '\n');
          return route.continue();
        });
        const marking = page.waitForResponse('**/__studio_fs/mark-runtime-source');
        await open(exported.dirPath);
        const mark = await marking;
        expect(mark.status()).toBe(409);
        expect(await mark.json()).toMatchObject({ code: 'DISK_CONFLICT' });
        await page.getByText(/磁盘目录登记转换失败/).waitFor();
        expect(
          await page.getByTestId('project-name-input').getAttribute('readonly'),
        ).not.toBeNull();
        const currentRevision = openLocalProjectDirectory(exported.dirPath).revision;
        expect(currentRevision).not.toBe(exported.revision);

        await open(project.dirPath);
        await page.getByTestId('screen-tab-full_project').waitFor();
        await page.getByTestId('btn-open-export').click();
        await page.getByTestId('input-export-runtime-dir').fill(exported.dirPath);
        const confirmations: string[] = [];
        page.once('dialog', async (dialog) => {
          confirmations.push(dialog.message());
          await dialog.accept();
        });
        const [inspecting, saving] = await Promise.all([
          page.waitForResponse('**/__studio_fs/open'),
          page.waitForResponse('**/__studio_fs/save'),
          page.getByTestId('btn-confirm-export-runtime-dir').click(),
        ]);
        expect(inspecting.ok()).toBe(true);
        expect(inspecting.request().postDataJSON()).toMatchObject({
          dirPath: exported.dirPath,
          inspectOnly: true,
        });
        expect(confirmations).toEqual([expect.stringContaining('确认覆盖已有Runtime 导出')]);
        expect(saving.request().postDataJSON()).toMatchObject({
          dirPath: exported.dirPath,
          layout: 'runtime-only',
          expectedRevision: currentRevision,
        });
        expect(saving.ok()).toBe(true);
      });
    },
  );

  it.skipIf(!hasBrowserStudio)(
    'uses the inspected revision when confirming a Runtime derivative overwrite',
    async () => {
      const dirPath = makeTempDir('studio-browser-runtime-overwrite-');
      const file = path.join(dirPath, 'root.json');
      const layout = 'runtime-only';
      const source = JSON.stringify({ version: '0.1.1', assets: [], name: 'first' });
      const external = source.replace('first', 'external');
      const { revision } = saveLocalProjectDirectory({
        dirPath,
        layout,
        entries: [{ path: 'root.json', base64: Buffer.from(source).toString('base64') }],
      });
      await withBrowserStudio(async (page, url) => {
        await page.goto(url);
        await page.getByTestId('studio-statusbar').filter({ hasText: /Kernel Ready|内核就绪/ }).waitFor();
        await page.getByTestId('btn-open-export').click();
        await page.getByTestId('input-export-runtime-dir').fill(dirPath);
        page.once('dialog', async (dialog) => {
          fs.writeFileSync(file, external);
          await dialog.accept();
        });
        const saved = page.waitForResponse('**/__studio_fs/save');
        await page.getByTestId('btn-confirm-export-runtime-dir').click();
        const response = await saved;
        expect(response.request().postDataJSON()).toMatchObject({
          layout,
          expectedRevision: revision,
        });
        expect(response.status()).toBe(409);
        expect(await response.json()).toMatchObject({ code: 'DISK_CONFLICT' });
        expect(fs.readFileSync(file, 'utf8')).toBe(external);
      });
    },
  );

  it('remembers an explicit workspace across loopback launcher ports', async () => {
    const selectionStoreDir = makeTempDir('studio-workspace-selection-');
    const startupProjectDir = path.join(selectionStoreDir, 'cli-project');
    const chosenDir = path.join(selectionStoreDir, 'chosen-project');
    const handler = () =>
      createStudioWorkspaceFsHandler({ allowLocalFs: true, startupProjectDir, selectionStoreDir });
    const stop: Array<() => Promise<void>> = [];
    async function serve() {
      const workspace = handler();
      const server = createServer((req, res) => workspace.handleHttpRequest(req, res));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      stop.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
      return `http://127.0.0.1:${address.port}`;
    }
    const remember = (origin: string, dirPath: string, updatedAt?: number) =>
      fetch(`${origin}/__studio_fs/workspace-selection`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath, updatedAt }),
      });
    const status = async (origin: string) => (await fetch(`${origin}/__studio_fs/status`)).json();
    try {
      const first = await serve();
      expect(await status(first)).not.toHaveProperty('selectedWorkspacePath');
      const updatedAt = Date.now();
      expect((await remember(first, chosenDir, updatedAt)).status).toBe(200);
      const next = await serve();
      expect(next).not.toBe(first);
      expect(await status(next)).toMatchObject({
        startupProjectDir,
        selectedWorkspacePath: chosenDir,
        selectedWorkspaceUpdatedAt: updatedAt,
      });
      const newerDir = path.join(selectionStoreDir, 'newer-project');
      expect((await remember(next, newerDir, updatedAt + 1)).status).toBe(200);
      expect((await remember(first, chosenDir, updatedAt)).status).toBe(200);
      expect(await status(first)).toMatchObject({
        selectedWorkspacePath: newerDir,
        selectedWorkspaceUpdatedAt: updatedAt + 1,
      });
      expect((await remember(next, '')).status).toBe(200);
      expect(await status(first)).toMatchObject({ selectedWorkspacePath: '' });
      expect((await remember(next, newerDir, Number.MAX_SAFE_INTEGER)).status).toBe(200);
      expect((await remember(first, '')).status).toBe(200);
      expect(await status(next)).toMatchObject({
        selectedWorkspacePath: '',
        selectedWorkspaceUpdatedAt: Number.MAX_SAFE_INTEGER,
      });
    } finally {
      await Promise.all(stop.map((close) => close()));
    }
  });

  it('serializes selection writes across launchers without regressing the timestamp', async () => {
    const selectionStoreDir = makeTempDir('studio-concurrent-selection-');
    const control = makeTempDir('studio-concurrent-selection-control-');
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const olderDir = path.join(control, 'older');
    const newerDir = path.join(control, 'newer');
    const startLauncher = (dirPath: string, updatedAt: number, holdRename: boolean) =>
      startWorkspaceProcess(
        [
          "import fs from 'node:fs';",
          "import path from 'node:path';",
          "import { createServer } from 'node:http';",
          "import { syncBuiltinESMExports } from 'node:module';",
          'const options = JSON.parse(process.argv[1]);',
          'const rename = fs.renameSync;',
          'if (options.holdRename) {',
          '  fs.renameSync = function (from, to) {',
          "    if (path.extname(to) === '.json') {",
          "      fs.writeFileSync(options.paused, '');",
          '      const sleeper = new Int32Array(new SharedArrayBuffer(4));',
          '      while (!fs.existsSync(options.resume)) Atomics.wait(sleeper, 0, 0, 10);',
          '    }',
          '    return rename(from, to);',
          '  };',
          '}',
          'syncBuiltinESMExports();',
          'const { createStudioWorkspaceFsHandler } = await import(' +
            JSON.stringify(workspaceFsUrl) +
            ');',
          'const { selectionStoreDir, dirPath, updatedAt } = options;',
          'const workspace = createStudioWorkspaceFsHandler({ allowLocalFs: true, selectionStoreDir });',
          'const server = createServer((req, res) => workspace.handleHttpRequest(req, res));',
          "await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));",
          'const origin = "http://127.0.0.1:" + server.address().port;',
          'try {',
          '  const response = await fetch(origin + "/__studio_fs/workspace-selection", {',
          '    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },',
          '    body: JSON.stringify({ dirPath, updatedAt }),',
          '  });',
          '  console.log(JSON.stringify({ status: response.status, ...(await response.json()) }));',
          '} finally { server.close(); }',
        ].join('\n'),
        JSON.stringify({
          selectionStoreDir,
          dirPath,
          updatedAt,
          holdRename,
          paused,
          resume,
        }),
      );
    const older = startLauncher(olderDir, 100, true);
    let newer: ReturnType<typeof startLauncher> | undefined;
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      newer = startLauncher(newerDir, 200, false);
      await expect
        .poll(
          () =>
            fs.readdirSync(selectionStoreDir).filter((name) => name.startsWith('.studio-lock-'))
              .length,
        )
        .toBe(2);
      fs.writeFileSync(resume, '');
      await expect(older.result()).resolves.toMatchObject({ status: 200, ok: true });
      await expect(newer.result()).resolves.toMatchObject({ status: 200, ok: true });
      const [file] = fs.readdirSync(selectionStoreDir);
      expect(JSON.parse(fs.readFileSync(path.join(selectionStoreDir, file), 'utf8'))).toEqual({
        dirPath: newerDir,
        updatedAt: 200,
      });
    } finally {
      older.child.kill();
      newer?.child.kill();
      await Promise.all([older.exited, newer?.exited]);
    }
  });

  it('parses CLI flags including --auto-exit-on-idle, formats IPv6 URLs, and validates inputs', () => {
    expect(parseStudioCliArgs([])).toEqual({
      host: '127.0.0.1',
      port: 5178,
      strictPort: false,
      open: true,
      dir: '',
      project: '',
      mcp: false,
      requirePairingCode: false,
      autoExitIdleMs: 0,
      trustedProxyPeers: '',
      accessToken: '',
      help: false,
    });
    expect(
      parseStudioCliArgs([
        '--port',
        '6100',
        '--host=::1',
        '--no-open',
        '--strict-port',
        '--require-pairing-code',
        '--trusted-proxy-ips=172.17.0.0/16',
        '--access-token',
        'secret-tok',
        '--auto-exit-on-idle=15',
        '--project=./my-app',
        '--mcp',
        '-d',
        './out',
      ]),
    ).toEqual({
      host: '::1',
      port: 6100,
      strictPort: true,
      open: false,
      dir: './out',
      project: './my-app',
      mcp: true,
      requirePairingCode: true,
      autoExitIdleMs: 15000,
      trustedProxyPeers: '172.17.0.0/16',
      accessToken: 'secret-tok',
      help: false,
    });
    expect(parseStudioCliArgs(['--auto-exit-on-idle']).autoExitIdleMs).toBe(30000);
    expect(formatHttpUrl('127.0.0.1', 5178)).toBe('http://127.0.0.1:5178/');
    expect(formatHttpUrl('::1', 5178)).toBe('http://[::1]:5178/');
    expect(() => parseStudioCliArgs(['--port', '99999'])).toThrow(/Invalid port/);
    expect(() => parseStudioCliArgs(['--host='])).toThrow(/empty value/);
    expect(() => parseStudioCliArgs(['--auto-exit-on-idle=0'])).toThrow(/Invalid --auto-exit/);
    expect(parseStudioCliArgs(['--auto-exit-on-idle=2592000']).autoExitIdleMs).toBe(2592000000);
    expect(() => parseStudioCliArgs(['--auto-exit-on-idle=1e40'])).toThrow(/Invalid --auto-exit/);
    expect(() => parseStudioCliArgs(['--bogus'])).toThrow(/Unknown option/);
    for (const args of [
      ['--project'],
      ['--project='],
      ['--project', '--no-open'],
      ['--project=--no-open'],
      ['--dir'],
      ['--dir='],
      ['-d', '--no-open'],
      ['--dir=-x'],
    ]) {
      expect(() => parseStudioCliArgs(args)).toThrow(
        /Expected a directory path for --(?:project|dir)/,
      );
    }
    for (const args of [
      ['--access-token'],
      ['--access-token', '--mcp'],
      ['--trusted-proxy-ips'],
      ['--trusted-proxy-ips', '--no-open'],
    ]) {
      expect(() => parseStudioCliArgs(args)).toThrow(
        /Expected a value for --(?:access-token|trusted-proxy-ips)/,
      );
    }
  });

  it('exits before startup when the standalone launcher receives a nonexistent project path', () => {
    const missing = path.join(makeTempDir('studio-missing-project-'), 'missing');
    const cli = path.join(import.meta.dirname, '../bin/brookesia-ui-studio.mjs');
    for (const mode of [[], ['--mcp']]) {
      const result = spawnSync(
        process.execPath,
        [cli, '--project', missing, '--no-open', ...mode],
        {
          encoding: 'utf8',
          timeout: 5000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'Explicit UI Studio --project directory not found: ' + missing,
      );
    }
  });

  it('renews an authenticated HTTP MCP lease on activity and exits after it expires', async () => {
    let exits = 0;
    const srv = await startStudioStaticServer({
      distDir: makeFakeStudioDist(),
      host: '127.0.0.1',
      port: 0,
      autoExitIdleMs: 300,
      onIdleExit: () => {
        exits += 1;
      },
    });
    try {
      const ws = await connectRawWs(srv.port);
      const send = (method: string, session?: string, notification = false) =>
        fetch(srv.url + 'mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(session ? { 'Mcp-Session-Id': session } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id: 1 }), method }),
        });
      const id = (await send('initialize')).headers.get('Mcp-Session-Id')!;
      expect(id).toBeTruthy();
      await ws.close();
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect((await send('notifications/initialized', id, true)).status).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 160));
      expect(srv.agentHub.getIdleState()).toMatchObject({ activeMcpAgent: true, connectedTabs: 0 });
      expect(exits).toBe(0);
      await expect.poll(() => exits, { timeout: 2000 }).toBe(1);
      expect((await send('ping', id)).status).toBe(404);
      expect((await fetch(srv.url + 'mcp', { headers: { 'Mcp-Session-Id': id } })).status).toBe(
        404,
      );
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
  });

  it('rejects unpaired HTTP MCP initialization without allocating an agent session', async () => {
    const srv = await startStudioStaticServer({
      distDir: makeFakeStudioDist(),
      host: '127.0.0.1',
      port: 0,
      autoExitIdleMs: 250,
      requirePairingCode: true,
    });
    try {
      const send = (method: string, session?: string, code?: string) =>
        fetch(srv.url + 'mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(session ? { 'Mcp-Session-Id': session } : {}),
            ...(code ? { 'X-Studio-Pairing-Code': code } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }),
        });
      for (const code of [undefined, 'AAAAAA']) {
        const response = await send('initialize', undefined, code);
        expect(response.status).toBe(401);
        expect(response.headers.get('Mcp-Session-Id')).toBeNull();
        expect(await response.json()).toMatchObject({
          error: { message: expect.stringMatching(/pairing code/i) },
        });
      }
      expect(srv.agentHub.getIdleState()).toMatchObject({
        mcpHttpSessionCount: 0,
        activeMcpAgent: false,
      });
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
  });

  it('does not silently fall back when explicit --dir does not exist and rejects incomplete dist', () => {
    const missing = path.join(os.tmpdir(), 'definitely-missing-ui-studio-dist-xyz');
    expect(resolveStudioDistDir(missing)).toBe(path.resolve(missing));
    expect(() => startStudioStaticServer({ distDir: missing })).toThrow(/not found/);

    const incomplete = fs.mkdtempSync(path.join(os.tmpdir(), 'brookesia-studio-incomplete-'));
    tempDirs.push(incomplete);
    fs.writeFileSync(path.join(incomplete, 'index.html'), '<html></html>');
    expect(() => startStudioStaticServer({ distDir: incomplete })).toThrow(/incomplete/);
  });

  it('blocks directory traversal and maps root to index.html', () => {
    const fakeDist = makeFakeStudioDist();
    const realDist = fs.realpathSync(fakeDist);
    expect(resolveSafeStaticFile(fakeDist, '/')).toBe(path.join(realDist, 'index.html'));
    expect(resolveSafeStaticFile(fakeDist, '/wasm/brookesia_gui_wasm.wasm')).toBe(
      path.join(realDist, 'wasm', 'brookesia_gui_wasm.wasm'),
    );
    expect(resolveSafeStaticFile(fakeDist, '/../package.json')).toBeNull();
    expect(resolveSafeStaticFile(fakeDist, '/%2e%2e/secret.txt')).toBeNull();
  });

  it('serves HTML/WASM/MJS/DATA with proper MIME types and auto-increments busy ports', async () => {
    const fakeDist = makeFakeStudioDist();
    const first = await startStudioStaticServer({
      distDir: fakeDist,
      host: '127.0.0.1',
      port: 0,
      strictPort: true,
    });
    try {
      const htmlRes = await fetch(first.url);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-type')).toContain('text/html');
      expect(await htmlRes.text()).toContain('Studio');

      const wasmRes = await fetch(`${first.url}wasm/brookesia_gui_wasm.wasm`);
      expect(wasmRes.status).toBe(200);
      expect(wasmRes.headers.get('content-type')).toBe('application/wasm');

      const mjsRes = await fetch(`${first.url}wasm/brookesia_gui_wasm.mjs`);
      expect(mjsRes.status).toBe(200);
      expect(mjsRes.headers.get('content-type')).toContain('application/javascript');

      const dataRes = await fetch(`${first.url}wasm/brookesia_gui_wasm.data`);
      expect(dataRes.status).toBe(200);
      expect(dataRes.headers.get('content-type')).toBe('application/octet-stream');

      const missingRes = await fetch(`${first.url}nonexistent.png`);
      expect(missingRes.status).toBe(404);

      // Starting a second server on the occupied port auto-increments when strictPort is false
      const second = await startStudioStaticServer({
        distDir: fakeDist,
        host: '127.0.0.1',
        port: first.port,
        strictPort: false,
      });
      try {
        expect(second.port).toBeGreaterThan(first.port);
      } finally {
        await new Promise<void>((r) => second.server.close(() => r()));
      }
    } finally {
      await new Promise<void>((r) => first.server.close(() => r()));
    }
  });

  it('reads/writes Full Studio & Runtime directories safely via /__studio_fs while blocking cross-origin and preserving unrelated files', async () => {
    const fakeDist = makeFakeStudioDist();
    const projectDir = makeTempDir('brookesia-studio-proj-');
    fs.writeFileSync(path.join(projectDir, 'CMakeLists.txt'), '# keep user firmware cmake\n');

    // Direct helper round-trip: save full-studio, verify stale managed file pruning keeps CMakeLists.txt
    const saved = saveLocalProjectDirectory({
      dirPath: projectDir,
      layout: 'full-studio',
      entries: [
        {
          path: 'studio.meta.json',
          base64: Buffer.from(
            JSON.stringify({
              schemaVersion: '0.1.0',
              projectName: 'Demo',
              canvasResolution: { width: 480, height: 320, density: 1 },
            }),
          ).toString('base64'),
        },
        {
          path: 'runtime/root.json',
          base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: [] })).toString('base64'),
        },
        {
          path: 'runtime/screens/old.json',
          base64: Buffer.from(JSON.stringify({ type: 'viewScreen', id: 'old' })).toString('base64'),
        },
      ],
    });
    expect(saved.ok).toBe(true);
    expect(saved.layout).toBe('full-studio');

    // Save again without old.json -> old.json pruned, CMakeLists.txt preserved!
    fs.writeFileSync(path.join(projectDir, 'runtime', 'branding.png'), 'keep');
    const revision = openLocalProjectDirectory(projectDir).revision;
    saveLocalProjectDirectory({
      dirPath: projectDir,
      expectedRevision: revision,
      layout: 'full-studio',
      entries: [
        {
          path: 'studio.meta.json',
          base64: Buffer.from(
            JSON.stringify({
              schemaVersion: '0.1.0',
              projectName: 'Demo',
              canvasResolution: { width: 480, height: 320, density: 1 },
            }),
          ).toString('base64'),
        },
        {
          path: 'runtime/root.json',
          base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: [] })).toString('base64'),
        },
      ],
    });
    expect(fs.existsSync(path.join(projectDir, 'CMakeLists.txt'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'runtime', 'screens', 'old.json'))).toBe(false);

    const openedFull = openLocalProjectDirectory(projectDir);
    expect(openedFull.detectedLayout).toBe('full-studio');
    expect(openedFull.latestMtimeMs).toBeGreaterThan(0);
    expect(openedFull.entries.map((e) => e.path)).toEqual([
      'runtime/branding.png',
      'runtime/root.json',
      'studio.meta.json',
    ]);

    // Saving with subfolderName creates a dedicated child project folder instead of polluting parent
    const parentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'brookesia-studio-parent-'));
    tempDirs.push(parentRoot);
    const subSaved = saveLocalProjectDirectory({
      dirPath: parentRoot,
      subfolderName: 'coffee-panel',
      layout: 'full-studio',
      entries: [
        {
          path: 'studio.meta.json',
          base64: Buffer.from(
            JSON.stringify({
              schemaVersion: '0.1.0',
              projectName: 'Coffee',
              canvasResolution: { width: 480, height: 320, density: 1 },
            }),
          ).toString('base64'),
        },
        {
          path: 'runtime/root.json',
          base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: [] })).toString('base64'),
        },
      ],
    });
    expect(subSaved.dirName).toBe('coffee-panel');
    expect(fs.existsSync(path.join(parentRoot, 'coffee-panel', 'runtime', 'root.json'))).toBe(true);
    expect(fs.existsSync(path.join(parentRoot, 'runtime', 'root.json'))).toBe(false);

    // detectAppProjectContext auto-detects Brookesia app projects about to convert to C
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brookesia-app-project-'));
    tempDirs.push(appDir);
    fs.writeFileSync(path.join(appDir, 'brookesia.json'), '{}');
    fs.mkdirSync(path.join(appDir, 'ui-studio', 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'ui-studio', 'runtime', 'root.json'), '{"version":"0.1.1"}');
    fs.writeFileSync(
      path.join(appDir, 'ui-studio', 'studio.meta.json'),
      '{"canvasResolution":{"width":480,"height":320,"density":1}}',
    );
    expect(detectAppProjectContext(appDir)).toMatchObject({
      startupProjectDir: path.join(appDir, 'ui-studio'),
      startupProjectKind: 'full-studio',
      appProjectRoot: appDir,
    });

    const appRuntimeOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brookesia-app-rt-'));
    tempDirs.push(appRuntimeOnlyDir);
    fs.writeFileSync(
      path.join(appRuntimeOnlyDir, 'CMakeLists.txt'),
      'cmake_minimum_required(VERSION 3.16)\n',
    );
    fs.mkdirSync(path.join(appRuntimeOnlyDir, 'ui'), { recursive: true });
    fs.writeFileSync(path.join(appRuntimeOnlyDir, 'ui', 'root.json'), '{"version":"0.1.1"}');
    expect(detectAppProjectContext(appRuntimeOnlyDir)).toMatchObject({
      startupProjectDir: path.join(appRuntimeOnlyDir, 'ui'),
      startupProjectKind: 'runtime-only',
      appProjectRoot: appRuntimeOnlyDir,
    });

    // Also supports opening a Figma/AI pure runtime directory (root.json at top)
    const runtimeOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brookesia-figma-json-'));
    tempDirs.push(runtimeOnlyDir);
    fs.writeFileSync(
      path.join(runtimeOnlyDir, 'root.json'),
      JSON.stringify({ version: '0.1.1', assets: [] }),
    );
    expect(openLocalProjectDirectory(runtimeOnlyDir).detectedLayout).toBe('runtime-only');

    // Reject exporting Runtime derivative directly into a Full Studio project root
    expect(() =>
      saveLocalProjectDirectory({
        dirPath: projectDir,
        layout: 'runtime-only',
        entries: [
          {
            path: 'root.json',
            base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: [] })).toString(
              'base64',
            ),
          },
        ],
      }),
    ).toThrow(/Full Studio project root/);

    // Reject path traversal
    expect(() =>
      saveLocalProjectDirectory({
        dirPath: projectDir,
        layout: 'full-studio',
        entries: [{ path: '../escape.txt', base64: Buffer.from('bad').toString('base64') }],
      }),
    ).toThrow(/Unsafe entry path/);

    // HTTP endpoint checks (loopback allowed, cross-origin forbidden)
    const srv = await startStudioStaticServer({
      distDir: fakeDist,
      host: '127.0.0.1',
      port: 0,
      strictPort: true,
    });
    try {
      const statusRes = await fetch(`${srv.url}__studio_fs/status`);
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toMatchObject({ ok: true, available: true });

      const crossOriginRes = await fetch(`${srv.url}__studio_fs/status`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      expect(crossOriginRes.status).toBe(403);
      const requestOpen = (headers: Record<string, string>) =>
        fetch(`${srv.url}__studio_fs/open`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ dirPath: projectDir }),
        });
      expect((await requestOpen({ 'Content-Type': 'application/json' })).status).toBe(403);
      expect((await requestOpen({ Origin: new URL(srv.url).origin })).status).toBe(415);

      const openRes = await fetch(`${srv.url}__studio_fs/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: new URL(srv.url).origin },
        body: JSON.stringify({ dirPath: projectDir }),
      });
      expect(openRes.status).toBe(200);
      expect(await openRes.json()).toMatchObject({ ok: true, detectedLayout: 'full-studio' });
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((r) => srv.server.close(() => r()));
    }
  });

  it('requires the current revision and preserves disk content on unsafe writes', () => {
    const parent = makeTempDir('studio-workspace-fence-');
    const outside = makeTempDir('studio-workspace-outside-');
    const encode = (name: string, value: string) => ({
      path: name,
      base64: Buffer.from(value).toString('base64'),
    });
    const entries = [
      encode('studio.meta.json', '{"canvasResolution":{"width":480,"height":320,"density":1}}'),
      encode('runtime/root.json', '{"version":"0.1.1","assets":[]}'),
    ];
    const create = { dirPath: parent, subfolderName: 'demo', entries, exclusiveCreate: true };
    const saved = saveLocalProjectDirectory(create);
    const current = { dirPath: saved.dirPath, entries, createIfMissing: false };
    expect(() => saveLocalProjectDirectory(create)).toThrow(/already exists/);
    expect(() =>
      saveLocalProjectDirectory({
        ...current,
        dirPath: path.join(parent, 'removed'),
        expectedRevision: saved.revision,
      }),
    ).toThrow(/no longer exists/);
    const diskRoot = path.join(saved.dirPath, 'runtime', 'root.json');
    const updated = '{"version":"0.1.1","assets":[],"name":"external"}';
    fs.writeFileSync(diskRoot, updated);
    expect(() =>
      saveLocalProjectDirectory({ ...current, expectedRevision: saved.revision }),
    ).toThrow(/changed on disk/);
    const revision = openLocalProjectDirectory(saved.dirPath).revision;
    fs.symlinkSync(outside, path.join(saved.dirPath, 'runtime', 'linked'), 'junction');
    expect(() =>
      saveLocalProjectDirectory({
        ...current,
        expectedRevision: revision,
        entries: [...entries, encode('runtime/linked/new/image.png', 'payload')],
      }),
    ).toThrow(/symlink directory/);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readFileSync(diskRoot, 'utf8')).toBe(updated);
    const newRuntimeDir = path.join(saved.dirPath, 'runtime', 'not-created');
    expect(() =>
      saveLocalProjectDirectory({
        dirPath: newRuntimeDir,
        layout: 'runtime-only',
        entries: [encode('root.json', updated)],
      }),
    ).toThrow(/managed runtime directory/);
    expect(fs.existsSync(newRuntimeDir)).toBe(false);
  });

  it('reports explicit inspect-only outcomes and only permits uninitialized Save As targets', async () => {
    const empty = makeTempDir('studio-inspect-empty-');
    const invalid = makeTempDir('studio-inspect-invalid-');
    fs.writeFileSync(path.join(invalid, 'studio.meta.json'), '{}');
    const incomplete = makeTempDir('studio-inspect-interrupted-');
    const journal = path.join(incomplete, '.studio-tx.json');
    fs.writeFileSync(journal, '{}');
    const staleLock = '.studio-lock-2147483647-' + crypto.randomUUID();
    fs.writeFileSync(path.join(incomplete, staleLock), '1');
    const srv = await startStudioStaticServer({
      distDir: makeFakeStudioDist(),
      host: '127.0.0.1',
      port: 0,
    });
    try {
      vi.stubGlobal('window', { location: new URL(srv.url) });
      const nativeFetch = fetch;
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set('Origin', new URL(srv.url).origin);
        return nativeFetch(input, { ...init, headers });
      });
      const missing = path.join(empty, 'missing');
      const inspect = async (dirPath: string) => {
        const response = await fetch(new URL('/__studio_fs/open', srv.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dirPath, inspectOnly: true }),
        });
        return [response.status, (await response.json()).code];
      };
      expect(await inspect(missing)).toEqual([404, 'DIR_NOT_FOUND']);
      expect(await inspect(empty)).toEqual([400, 'NO_PROJECT_FOUND']);
      expect(await inspect(invalid)).toEqual([400, 'INCOMPLETE_PROJECT']);
      expect(await inspect(incomplete)).toEqual([409, 'INCOMPLETE_TX']);
      await expect(inspectLocalProjectForSave(missing)).resolves.toMatchObject({
        existing: undefined,
      });
      await expect(inspectLocalProjectForSave(empty)).resolves.toMatchObject({
        existing: undefined,
      });
      await expect(inspectLocalProjectForSave(invalid)).rejects.toMatchObject({
        code: 'INCOMPLETE_PROJECT',
      });
      await expect(inspectLocalProjectForSave(incomplete)).rejects.toMatchObject({
        code: 'INCOMPLETE_TX',
      });
      expect(fs.readFileSync(journal, 'utf8')).toBe('{}');
      expect(fs.readdirSync(incomplete).sort()).toEqual([staleLock, '.studio-tx.json']);
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
  });

  it('rolls back a Full Studio save when the written project fails its final read', () => {
    const dirPath = makeTempDir('studio-runtime-rollback-');
    fs.mkdirSync(path.join(dirPath, 'runtime'));
    const large = path.join(dirPath, 'runtime', 'large.asset');
    fs.closeSync(fs.openSync(large, 'w'));
    fs.truncateSync(large, 16 * 1024 * 1024 + 1);
    expect(() =>
      saveLocalProjectDirectory({
        dirPath,
        layout: 'full-studio',
        entries: [
          {
            path: 'studio.meta.json',
            base64: Buffer.from(
              '{"canvasResolution":{"width":480,"height":320,"density":1}}',
            ).toString('base64'),
          },
          {
            path: 'runtime/root.json',
            base64: Buffer.from('{"version":"0.1.1","assets":["new/a.json"]}').toString('base64'),
          },
          { path: 'runtime/new/a.json', base64: Buffer.from('{}').toString('base64') },
        ],
      }),
    ).toThrow(/single-file limit/);
    expect(fs.readdirSync(dirPath)).toEqual(['runtime']);
    expect(fs.readdirSync(path.join(dirPath, 'runtime'))).toEqual(['large.asset']);
  });

  it('removes a failed exclusive first save so the same project name can be retried', async () => {
    const dirPath = makeTempDir('studio-exclusive-retry-');
    const options = {
      dirPath,
      subfolderName: 'demo',
      exclusiveCreate: true,
      entries: projectEntries('first', 'runtime/icons/logo.json'),
    };
    const writer = startProjectWriter(options, { failBeforeJournal: true });
    expect(await writer.result()).toMatchObject({ error: 'Injected journal publication failure' });
    expect(fs.readdirSync(dirPath)).toEqual([]);
    expect(saveLocalProjectDirectory(options).ok).toBe(true);
  });

  it.each(['create', 'journal', 'install'] as const)(
    'reclaims a Studio-owned first save after a process is killed at %s',
    async (phase) => {
      const dirPath = makeTempDir('studio-exclusive-crash-');
      const control = makeTempDir('studio-exclusive-control-');
      const options = {
        dirPath,
        subfolderName: 'demo',
        exclusiveCreate: true,
        entries: projectEntries('interrupted', 'runtime/icons/logo.json'),
      };
      const paused = path.join(control, 'paused');
      const writer = startProjectWriter(options, {
        phase,
        paused,
        resume: path.join(control, 'never'),
      });
      try {
        await expect.poll(() => fs.existsSync(paused)).toBe(true);
        const target = path.join(dirPath, 'demo');
        expect(fs.existsSync(path.join(target, '.studio-create.json'))).toBe(true);
        writer.child.kill('SIGKILL');
        await writer.exited;

        const saved = saveLocalProjectDirectory({ ...options, entries: projectEntries('retried') });
        expect(saved).toMatchObject({ ok: true, dirPath: fs.realpathSync.native(target) });
        expect(openLocalProjectDirectory(target).revision).toBe(saved.revision);
        expect(fs.readdirSync(dirPath)).toEqual(['demo']);
        expect(fs.readdirSync(target).filter((name) => name.startsWith('.studio-'))).toEqual([]);
        expect(fs.readdirSync(path.join(target, 'runtime'))).toEqual(['root.json']);
        expect(() => saveLocalProjectDirectory(options)).toThrow(
          expect.objectContaining({ statusCode: 409, code: 'PROJECT_DIR_EXISTS' }),
        );

        const userDir = path.join(dirPath, 'user');
        fs.mkdirSync(userDir);
        expect(() => saveLocalProjectDirectory({ ...options, subfolderName: 'user' })).toThrow(
          expect.objectContaining({ statusCode: 409, code: 'PROJECT_DIR_EXISTS' }),
        );
        expect(fs.readdirSync(userDir)).toEqual([]);
      } finally {
        writer.child.kill();
        await writer.exited;
      }
    },
  );

  it('rolls back an external in-place edit after the bound revision was validated', async () => {
    const dirPath = makeTempDir('studio-in-place-project-');
    const control = makeTempDir('studio-in-place-control-');
    const original = projectEntries('before', 'runtime/old.json');
    const { revision } = saveLocalProjectDirectory({ dirPath, entries: original });
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const writer = startProjectWriter(
      {
        dirPath,
        expectedRevision: revision,
        entries: projectEntries('studio', 'runtime/new.json'),
      },
      { phase: 'journal', paused, resume },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      const file = path.join(dirPath, 'runtime', 'root.json');
      const ino = fs.statSync(file, { bigint: true }).ino;
      const oldBytes = fs.readFileSync(file);
      const edited = oldBytes.toString().replace('before', 'editor');
      const timestamps = fs.statSync(file);
      fs.writeFileSync(file, edited);
      fs.utimesSync(file, timestamps.atime, timestamps.mtime);
      expect(fs.statSync(file, { bigint: true }).ino).toBe(ino);

      fs.writeFileSync(resume, 'resume');
      expect(await writer.result()).toMatchObject({ statusCode: 409, code: 'DISK_CONFLICT' });
      expect(fs.readFileSync(file, 'utf8')).toBe(edited);
      expect(openLocalProjectDirectory(dirPath).entries).toEqual(
        original
          .map((entry) =>
            entry.path === 'runtime/root.json'
              ? { ...entry, base64: Buffer.from(edited).toString('base64') }
              : entry,
          )
          .sort((a, b) => a.path.localeCompare(b.path)),
      );
      expect(fs.readdirSync(dirPath).filter((name) => name.startsWith('.studio-'))).toEqual([]);
    } finally {
      writer.child.kill();
      await writer.exited;
    }
  });

  it('does not record activity for an unauthorized browser RPC', async () => {
    const hub = createStudioAgentHub({ requirePairingCode: true });
    await expect(hub.invokeSessionRpc('get_context')).rejects.toMatchObject({ httpStatus: 401 });
    expect(hub.getIdleState().lastMcpActivityAt).toBe(0);
    hub.closeAll();
  });

  it('serializes two processes saving from the same revision', async () => {
    const dirPath = makeTempDir('studio-concurrent-project-');
    const control = makeTempDir('studio-concurrent-control-');
    const { revision } = saveLocalProjectDirectory({ dirPath, entries: projectEntries('before') });
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const options = { dirPath, expectedRevision: revision, createIfMissing: false };
    const srv = await startStudioStaticServer({ distDir: makeFakeStudioDist(), port: 0 });
    const first = startProjectWriter(
      { ...options, entries: projectEntries('first') },
      { paused, resume },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      const next = { ...options, entries: projectEntries('second') };
      expect(() => saveLocalProjectDirectory(next)).toThrow(
        expect.objectContaining({ statusCode: 423, code: 'PROJECT_BUSY' }),
      );
      const second = fetch(`${srv.url}__studio_fs/save`, {
        method: 'POST',
        headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      await expect
        .poll(
          () =>
            fs
              .readdirSync(dirPath)
              .filter((name) => name.startsWith('.studio-lock-') && !name.endsWith('.ticket'))
              .length,
        )
        .toBe(2);
      fs.writeFileSync(resume, 'resume');
      expect(await first.result()).toMatchObject({ ok: true });
      const conflict = await second;
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: 'DISK_CONFLICT' });
      expect(
        JSON.parse(fs.readFileSync(path.join(dirPath, 'runtime', 'root.json'), 'utf8')).name,
      ).toBe('first');
    } finally {
      first.child.kill();
      await first.exited;
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
  });

  it('recovers the original revision after a Studio process is killed mid-commit', async () => {
    const dirPath = makeTempDir('studio-crash-project-');
    const control = makeTempDir('studio-crash-control-');
    const { revision } = saveLocalProjectDirectory({
      dirPath,
      entries: projectEntries('before', 'runtime/old.json'),
    });
    const paused = path.join(control, 'paused');
    const writer = startProjectWriter(
      { dirPath, expectedRevision: revision, entries: projectEntries('after', 'runtime/new.json') },
      { paused, resume: path.join(control, 'never') },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      expect(fs.existsSync(path.join(dirPath, '.studio-tx.json'))).toBe(true);
      expect(fs.existsSync(path.join(dirPath, 'runtime', 'root.json'))).toBe(false);
      writer.child.kill('SIGKILL');
      await writer.exited;
      expect(detectAppProjectContext(control, dirPath)).toMatchObject({
        startupProjectDir: dirPath,
      });
      const runtimeDir = path.join(dirPath, 'runtime');
      expect(detectAppProjectContext(control, runtimeDir)).toMatchObject({
        startupProjectDir: runtimeDir,
        startupProjectKind: 'runtime-only',
      });
      expect(() => openLocalProjectDirectory(runtimeDir, { inspectOnly: true })).toThrow(
        expect.objectContaining({ statusCode: 409, code: 'INCOMPLETE_TX' }),
      );
      expect(fs.existsSync(path.join(dirPath, '.studio-tx.json'))).toBe(true);
      expect(fs.existsSync(path.join(runtimeDir, 'root.json'))).toBe(false);
      expect(openLocalProjectDirectory(runtimeDir).entries.map((entry) => entry.path)).toEqual([
        'old.json',
        'root.json',
      ]);
      expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
      expect(fs.readdirSync(path.join(dirPath, 'runtime')).sort()).toEqual([
        'old.json',
        'root.json',
      ]);
      expect(fs.readdirSync(dirPath).filter((name) => name.startsWith('.studio-'))).toEqual([]);
      expect(
        saveLocalProjectDirectory({
          dirPath,
          expectedRevision: revision,
          entries: projectEntries('completed'),
        }).revision,
      ).not.toBe(revision);
    } finally {
      writer.child.kill();
      await writer.exited;
    }
  });

  it.each([
    { phase: 'link', noHardlinks: false },
    { phase: undefined, noHardlinks: true },
  ] as const)('preserves a file inserted into the install gap ($noHardlinks)', async (fault) => {
    const dirPath = makeTempDir('studio-install-gap-');
    const control = makeTempDir('studio-install-gap-control-');
    const { revision } = saveLocalProjectDirectory({ dirPath, entries: projectEntries('before') });
    const file = path.join(dirPath, 'runtime', 'root.json');
    const journal = path.join(dirPath, '.studio-tx.json');
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const writer = startProjectWriter(
      { dirPath, expectedRevision: revision, entries: projectEntries('after') },
      { ...fault, paused, resume },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      const external = JSON.stringify({ version: '0.1.1', assets: [], name: 'external' });
      const replacement = path.join(control, 'replacement.json');
      fs.writeFileSync(replacement, external);
      fs.renameSync(replacement, file);
      fs.writeFileSync(resume, '');
      await expect(writer.result()).resolves.toMatchObject({
        statusCode: 409,
        code: 'PROJECT_RECOVERY_CONFLICT',
      });
      expect(fs.readFileSync(file, 'utf8')).toBe(external);
      expect(fs.existsSync(journal)).toBe(true);
      expect(() => openLocalProjectDirectory(dirPath)).toThrow(
        expect.objectContaining({ code: 'PROJECT_RECOVERY_CONFLICT' }),
      );
      expect(fs.readFileSync(file, 'utf8')).toBe(external);
      fs.unlinkSync(file);
      expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
      expect(fs.existsSync(journal)).toBe(false);
    } finally {
      writer.child.kill();
      await writer.exited;
    }
  });

  it.each([false, true])(
    'preserves an external edit to installed bytes (later install fails: %s)',
    async (failAfterInstall) => {
      const dirPath = makeTempDir('studio-rollback-external-edit-');
      const control = makeTempDir('studio-rollback-control-');
      const { revision } = saveLocalProjectDirectory({
        dirPath,
        entries: projectEntries('before'),
      });
      const journal = path.join(dirPath, '.studio-tx.json');
      const file = path.join(dirPath, 'runtime', 'root.json');
      const paused = path.join(control, 'paused');
      const resume = path.join(control, 'resume');
      const entries = projectEntries('after', 'runtime/later.json');
      const writer = startProjectWriter(
        { dirPath, expectedRevision: revision, entries },
        { paused, resume, phase: 'install', failAfterInstall },
      );
      try {
        await expect.poll(() => fs.existsSync(paused)).toBe(true);
        const savedJournal = fs.readFileSync(journal, 'utf8');
        const tx = JSON.parse(savedJournal);
        for (const { path, base64 } of entries) {
          expect(
            tx.operations.find((operation: { relative: string }) => operation.relative === path),
          ).toMatchObject({
            nextDigest: crypto
              .createHash('sha256')
              .update(Buffer.from(base64, 'base64'))
              .digest('hex'),
          });
        }
        const installed = fs.readFileSync(file);
        const external = installed.toString().replace('"after"', '"other"');
        expect(external).not.toEqual(installed.toString());
        fs.writeFileSync(file, external);
        fs.writeFileSync(resume, '');
        await expect(writer.result()).resolves.toMatchObject({
          statusCode: 409,
          code: 'PROJECT_RECOVERY_CONFLICT',
          error: expect.stringContaining(fs.realpathSync.native(file)),
        });
        expect(() => openLocalProjectDirectory(dirPath)).toThrow(
          expect.objectContaining({ statusCode: 409, code: 'PROJECT_RECOVERY_CONFLICT' }),
        );
        expect(fs.readFileSync(file, 'utf8')).toBe(external);
        expect(fs.readFileSync(journal, 'utf8')).toBe(savedJournal);
        fs.writeFileSync(file, installed);
        expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
        expect(fs.existsSync(journal)).toBe(false);
      } finally {
        writer.child.kill();
        await writer.exited;
      }
    },
  );

  it('preserves an atomic external replacement of a newly installed file and its journal', async () => {
    const dirPath = makeTempDir('studio-rollback-new-file-');
    const control = makeTempDir('studio-rollback-replacement-');
    const journal = path.join(dirPath, '.studio-tx.json');
    const file = path.join(dirPath, 'runtime', 'root.json');
    const replacement = path.join(control, 'replacement.json');
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const writer = startProjectWriter(
      { dirPath, entries: projectEntries('new', 'runtime/later.json') },
      { paused, resume, phase: 'install', failAfterInstall: true },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      const savedJournal = fs.readFileSync(journal, 'utf8');
      const external = '{"name":"external"}';
      fs.writeFileSync(replacement, external);
      fs.renameSync(replacement, file);
      fs.writeFileSync(resume, '');
      await expect(writer.result()).resolves.toMatchObject({
        statusCode: 409,
        code: 'PROJECT_RECOVERY_CONFLICT',
        error: expect.stringContaining(fs.realpathSync.native(file)),
      });
      expect(fs.readFileSync(file, 'utf8')).toBe(external);
      expect(fs.readFileSync(journal, 'utf8')).toBe(savedJournal);
    } finally {
      writer.child.kill();
      await writer.exited;
    }
  });

  it.each(['atomic replacement', 'in-place edit'])(
    'detects an %s to an installed root already read by the final scan',
    async (kind) => {
      const dirPath = makeTempDir('studio-final-scan-');
      const control = makeTempDir('studio-final-scan-control-');
      const file = path.join(dirPath, 'runtime', 'root.json');
      const journal = path.join(dirPath, '.studio-tx.json');
      const paused = path.join(control, 'paused');
      const resume = path.join(control, 'resume');
      const { revision } = saveLocalProjectDirectory({
        dirPath,
        entries: projectEntries('before'),
      });
      const options = { dirPath, expectedRevision: revision, entries: projectEntries('after') };
      const writer = startProjectWriter(options, { phase: 'final-scan', paused, resume });
      try {
        await Promise.race([
          expect.poll(() => fs.existsSync(paused)).toBe(true),
          writer.result().then((result) => {
            throw new Error('Writer exited before the final scan: ' + JSON.stringify(result));
          }),
        ]);
        const savedJournal = fs.readFileSync(journal, 'utf8');
        const installed = fs.readFileSync(file, 'utf8');
        const external = installed.replace('"after"', '"other"');
        expect(external).not.toBe(installed);
        if (kind === 'atomic replacement') {
          const replacement = path.join(control, 'replacement.json');
          fs.writeFileSync(replacement, external);
          fs.renameSync(replacement, file);
        } else {
          fs.writeFileSync(file, external);
        }
        fs.writeFileSync(resume, '');
        await expect(writer.result()).resolves.toMatchObject({
          statusCode: 409,
          code: 'PROJECT_RECOVERY_CONFLICT',
          error: expect.stringContaining(fs.realpathSync.native(file)),
        });
        expect(fs.readFileSync(file, 'utf8')).toBe(external);
        expect(fs.readFileSync(journal, 'utf8')).toBe(savedJournal);
      } finally {
        writer.child.kill();
        await writer.exited;
      }
    },
  );

  it('waits on the Full Studio lock when directly opening its Runtime during a live save', async () => {
    const dirPath = makeTempDir('studio-runtime-parent-lock-');
    const control = makeTempDir('studio-runtime-parent-control-');
    const { revision } = saveLocalProjectDirectory({ dirPath, entries: projectEntries('before') });
    const paused = path.join(control, 'paused');
    const resume = path.join(control, 'resume');
    const srv = await startStudioStaticServer({ distDir: makeFakeStudioDist(), port: 0 });
    const writer = startProjectWriter(
      { dirPath, expectedRevision: revision, entries: projectEntries('after') },
      { paused, resume },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      const runtime = path.join(dirPath, 'runtime');
      expect(() => openLocalProjectDirectory(runtime)).toThrow(
        expect.objectContaining({ statusCode: 423, code: 'PROJECT_BUSY' }),
      );
      const reader = fetch(`${srv.url}__studio_fs/open`, {
        method: 'POST',
        headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath: runtime }),
      });
      await expect
        .poll(
          () => fs.readdirSync(dirPath).filter((name) => name.startsWith('.studio-lock-')).length,
        )
        .toBe(2);
      expect(fs.readdirSync(runtime)).toEqual([]);
      fs.writeFileSync(resume, 'resume');
      expect(await writer.result()).toMatchObject({ ok: true });
      const response = await reader;
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({
        detectedLayout: 'runtime-only',
        dirPath: fs.realpathSync.native(runtime),
      });
      expect(JSON.parse(Buffer.from(result.entries[0].base64, 'base64').toString()).name).toBe(
        'after',
      );
    } finally {
      writer.child.kill();
      await writer.exited;
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
  });

  it('refuses to commit, prune or roll back into a swapped parent directory', async () => {
    const dirPath = makeTempDir('studio-swap-project-');
    const outside = makeTempDir('studio-swap-outside-');
    const { revision } = saveLocalProjectDirectory({
      dirPath,
      entries: projectEntries('before', 'runtime/old.json'),
    });
    fs.writeFileSync(path.join(outside, 'old.json'), 'outside old');
    fs.writeFileSync(path.join(outside, 'root.json'), 'outside root');
    const writer = startProjectWriter(
      { dirPath, expectedRevision: revision, entries: projectEntries('after') },
      { outside },
    );
    expect(await writer.result()).toMatchObject({
      error: expect.stringMatching(/directory identity changed/i),
    });
    expect(fs.readFileSync(path.join(outside, 'old.json'), 'utf8')).toBe('outside old');
    expect(fs.readFileSync(path.join(outside, 'root.json'), 'utf8')).toBe('outside root');
    expect(fs.existsSync(path.join(dirPath, '.studio-tx.json'))).toBe(true);
    const runtime = path.join(dirPath, 'runtime');
    fs.unlinkSync(runtime);
    fs.renameSync(path.join(dirPath, 'runtime-original'), runtime);
    expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
  });

  it('prunes the old spelling of a managed file after a case-only rename', () => {
    const dirPath = makeTempDir('studio-case-project-');
    const first = saveLocalProjectDirectory({
      dirPath,
      entries: projectEntries('before', 'runtime/Logo.json'),
    });
    const next = saveLocalProjectDirectory({
      dirPath,
      expectedRevision: first.revision,
      entries: projectEntries('after', 'runtime/logo.json'),
    });
    expect(fs.readdirSync(path.join(dirPath, 'runtime')).sort()).toEqual([
      'logo.json',
      'root.json',
    ]);
    const opened = openLocalProjectDirectory(dirPath);
    expect(opened.revision).toBe(next.revision);
    expect(() =>
      saveLocalProjectDirectory({
        dirPath,
        expectedRevision: next.revision,
        entries: opened.entries,
      }),
    ).not.toThrow();
  });

  it('handles case-only changes in managed parent paths', () => {
    const dirPath = makeTempDir('studio-case-directory-');
    saveLocalProjectDirectory({
      dirPath,
      entries: projectEntries('before', 'runtime/Icons/Brand/logo.json'),
    });
    const keep = path.join(dirPath, 'runtime', 'Icons', 'Brand', 'keep.txt');
    fs.writeFileSync(keep, 'unmanaged');
    const next = saveLocalProjectDirectory({
      dirPath,
      expectedRevision: openLocalProjectDirectory(dirPath).revision,
      entries: projectEntries('after', 'runtime/icons/brand/logo.json'),
    });
    expect(fs.readdirSync(path.join(dirPath, 'runtime')).sort()).toEqual(['icons', 'root.json']);
    expect(fs.readdirSync(path.join(dirPath, 'runtime', 'icons'))).toEqual(['brand']);
    expect(
      fs.readFileSync(path.join(dirPath, 'runtime', 'icons', 'brand', 'keep.txt'), 'utf8'),
    ).toBe('unmanaged');
    const opened = openLocalProjectDirectory(dirPath);
    expect(opened.revision).toBe(next.revision);
    expect(
      opened.entries.filter((entry: { path: string }) => entry.path.endsWith('logo.json')),
    ).toMatchObject([{ path: 'runtime/icons/brand/logo.json' }]);
    expect(() =>
      saveLocalProjectDirectory({
        dirPath,
        expectedRevision: next.revision,
        entries: opened.entries,
      }),
    ).not.toThrow();
  });

  it.each([
    ['full-studio', 'runtime/', 'Images/a.png', 'images/b.png', 'Images', 'images'],
    ['full-studio', 'runtime/', 'Images/icons/a.png', 'images/photos/b.png', 'Images', 'images'],
    [
      'full-studio',
      'runtime/',
      'assets/Images/a.png',
      'assets/images/b.png',
      'assets/Images',
      'assets/images',
    ],
    [
      'runtime-only',
      '',
      'assets/Images/a.png',
      'assets/images/b.png',
      'assets/Images',
      'assets/images',
    ],
  ])(
    'rejects conflicting directory casing up front in %s (%s%s, %s)',
    (layout, prefix, a, b, firstParent, secondParent) => {
      const parent = makeTempDir('studio-directory-casing-collision-');
      const dirPath = path.join(parent, 'project');
      const full = projectEntries('case-collision');
      const entries = prefix ? full : [{ ...full[1], path: 'root.json' }];
      const addFile = (file: string) => ({
        path: prefix + file,
        base64: Buffer.from('image').toString('base64'),
      });
      expect(() =>
        saveLocalProjectDirectory({
          dirPath,
          layout,
          entries: [...entries, addFile(a), addFile(b)],
        }),
      ).toThrow(
        expect.objectContaining({
          statusCode: 400,
          message: `Conflicting project directory casing: '${prefix + firstParent}' and '${prefix + secondParent}'.`,
        }),
      );
      expect(fs.existsSync(dirPath)).toBe(false);
    },
  );

  it.each([false, true])(
    'recases manifest-owned ZIP imports while preserving unrelated files (shared directory: %s)',
    (sharedDirectory) => {
      const dirPath = makeTempDir('studio-imported-case-');
      const oldPath = 'runtime/icons/brand/logo.png';
      const newPath = 'runtime/Icons/Brand/Logo.png';
      const docs = (name: string, image: string) => [
        projectEntries(name)[0],
        {
          path: 'runtime/root.json',
          base64: Buffer.from(
            JSON.stringify({
              version: '0.1.1',
              assets: [],
              variants: [{ assets: ['images.json'] }],
            }),
          ).toString('base64'),
        },
        {
          path: 'runtime/images.json',
          base64: Buffer.from(
            JSON.stringify({ type: 'imageSet', images: [{ src: image.slice('runtime/'.length) }] }),
          ).toString('base64'),
        },
        { path: image, base64: Buffer.from('image bytes').toString('base64') },
      ];
      for (const entry of docs('imported', oldPath)) {
        const file = path.join(dirPath, entry.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(entry.base64, 'base64'));
      }
      const insensitive = fs.existsSync(path.join(dirPath, 'runtime', 'Icons'));
      const relativeNote = sharedDirectory ? 'runtime/icons/brand/keep.txt' : 'runtime/keep.txt';
      const note = path.join(dirPath, relativeNote);
      fs.writeFileSync(note, 'untouched');
      fs.writeFileSync(path.join(dirPath, 'README.md'), 'outside Runtime');
      const opened = openLocalProjectDirectory(dirPath);
      const saved = saveLocalProjectDirectory({
        dirPath,
        expectedRevision: opened.revision,
        entries: docs('saved', newPath),
      });
      const again = openLocalProjectDirectory(dirPath);
      expect(again.revision).toBe(saved.revision);
      expect(
        again.entries.filter((entry) => entry.path.toLowerCase().endsWith('logo.png')),
      ).toEqual([{ path: newPath, base64: Buffer.from('image bytes').toString('base64') }]);
      expect(fs.readFileSync(note, 'utf8')).toBe('untouched');
      expect(fs.readFileSync(path.join(dirPath, 'README.md'), 'utf8')).toBe('outside Runtime');
      if (!insensitive && !sharedDirectory) {
        expect(fs.existsSync(path.join(dirPath, 'runtime', 'icons'))).toBe(false);
      }
    },
  );

  it('restores the original directory casing after a process is killed during a rename', async () => {
    const dirPath = makeTempDir('studio-case-crash-');
    const control = makeTempDir('studio-case-crash-control-');
    const { revision } = saveLocalProjectDirectory({
      dirPath,
      entries: projectEntries('before', 'runtime/Icons/Brand/logo.json'),
    });
    const paused = path.join(control, 'paused');
    const writer = startProjectWriter(
      {
        dirPath,
        expectedRevision: revision,
        entries: projectEntries('after', 'runtime/icons/brand/logo.json'),
      },
      { paused, resume: path.join(control, 'never'), phase: 'recase' },
    );
    try {
      await expect.poll(() => fs.existsSync(paused)).toBe(true);
      writer.child.kill('SIGKILL');
      await writer.exited;
      expect(openLocalProjectDirectory(dirPath).revision).toBe(revision);
      expect(fs.readdirSync(path.join(dirPath, 'runtime')).sort()).toEqual(['Icons', 'root.json']);
      expect(fs.readdirSync(path.join(dirPath, 'runtime', 'Icons'))).toEqual(['Brand']);
    } finally {
      writer.child.kill();
      await writer.exited;
    }
  });

  it('allows re-export across processes and protects Runtime sources across processes', async () => {
    const dirPath = makeTempDir('studio-export-target-');
    const options = {
      dirPath,
      layout: 'runtime-only',
      entries: projectEntries('export')
        .filter((entry) => entry.path === 'runtime/root.json')
        .map((entry) => ({ ...entry, path: 'root.json' })),
    };
    const initial = saveLocalProjectDirectory(options);
    expect(initial.ok).toBe(true);
    expect(
      await startProjectWriter({ ...options, expectedRevision: initial.revision }).result(),
    ).toMatchObject({ ok: true });
    const srv = await startStudioStaticServer({
      distDir: makeFakeStudioDist(),
      host: '127.0.0.1',
      port: 0,
      strictPort: true,
    });
    const open = (inspectOnly: boolean) =>
      fetch(`${srv.url}__studio_fs/open`, {
        method: 'POST',
        headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath, inspectOnly }),
      });
    const mark = (expectedRevision?: string) =>
      fetch(`${srv.url}__studio_fs/mark-runtime-source`, {
        method: 'POST',
        headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath, expectedRevision }),
      });
    try {
      const inspected = await open(false);
      expect(inspected.status).toBe(200);
      const inspectedProject = await inspected.json();
      expect(inspectedProject).toMatchObject({
        detectedLayout: 'runtime-only',
        revision: initial.revision,
        runtimeDerivativeExport: true,
      });
      expect((await mark()).status).toBe(400);
      expect(() =>
        saveLocalProjectDirectory({ dirPath, entries: projectEntries('invalid') }),
      ).toThrow(expect.objectContaining({ statusCode: 409, code: 'RUNTIME_SOURCE_PROTECTED' }));
      const file = path.join(dirPath, 'root.json');
      const original = fs.readFileSync(file, 'utf8');
      const external = original.replace('export', 'external');
      fs.writeFileSync(file, external);
      const save = (expectedRevision: string) =>
        fetch(`${srv.url}__studio_fs/save`, {
          method: 'POST',
          headers: { Origin: new URL(srv.url).origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...options, expectedRevision }),
        });
      const conflict = await save(inspectedProject.revision);
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: 'DISK_CONFLICT' });
      const markConflict = await mark(inspectedProject.revision);
      expect(markConflict.status).toBe(409);
      expect(await markConflict.json()).toMatchObject({ code: 'DISK_CONFLICT' });
      expect(fs.readFileSync(file, 'utf8')).toBe(external);
      expect(fs.existsSync(path.join(dirPath, '.studio-tx.json'))).toBe(false);
      const revised = await (await open(true)).json();
      expect(await (await save(revised.revision)).json()).toMatchObject({
        ok: true,
        revision: initial.revision,
      });
      const opened = await open(false);
      expect(opened.status).toBe(200);
      expect(await opened.json()).toMatchObject({
        detectedLayout: 'runtime-only',
        runtimeDerivativeExport: true,
      });
      expect((await mark(initial.revision)).status).toBe(200);
      expect((await mark(initial.revision)).status).toBe(200);
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }
    expect(() => saveLocalProjectDirectory(options)).toThrow(/separate empty directory/i);
    const root = Buffer.from(options.entries[0].base64, 'base64');
    const different = [
      {
        path: 'root.json',
        base64: Buffer.from(root.toString('utf8').replace('export', 'overwrite')).toString(
          'base64',
        ),
      },
    ];
    expect(await startProjectWriter({ ...options, entries: different }).result()).toMatchObject({
      code: 'RUNTIME_SOURCE_PROTECTED',
    });
    expect(fs.readFileSync(path.join(dirPath, 'root.json'))).toEqual(root);

    const existing = makeTempDir('studio-runtime-source-');
    fs.writeFileSync(path.join(existing, 'root.json'), root);
    expect(
      await startProjectWriter({ ...options, dirPath: existing, entries: different }).result(),
    ).toMatchObject({ code: 'RUNTIME_SOURCE_PROTECTED' });
    expect(fs.readdirSync(existing)).toEqual(['root.json']);
    expect(fs.readFileSync(path.join(existing, 'root.json'))).toEqual(root);
    const occupied = makeTempDir('studio-export-occupied-');
    fs.writeFileSync(path.join(occupied, '.studio-lock-user-notes'), 'keep');
    expect(() => saveLocalProjectDirectory({ ...options, dirPath: occupied })).toThrow(
      /separate empty directory/i,
    );
  });

  it('auto-exits only when --auto-exit-on-idle is set AND both last tab and MCP Agent are idle', async () => {
    const fakeDist = makeFakeStudioDist();
    let idleExitCalls = 0;
    const srv = await startStudioStaticServer({
      distDir: fakeDist,
      host: '127.0.0.1',
      port: 0,
      strictPort: true,
      autoExitIdleMs: 180,
      onIdleExit: () => {
        idleExitCalls += 1;
      },
    });
    try {
      // Before any tab connects, stays alive
      await new Promise((r) => setTimeout(r, 240));
      expect(idleExitCalls).toBe(0);

      const rpc = (method: string, id?: string) =>
        fetch(`${srv.url}mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(id ? { 'Mcp-Session-Id': id } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }),
        });
      const ws = await connectRawWs(srv.port);
      const pending = srv.agentHub.invokeSessionRpc('get_context').catch((error: Error) => error);
      expect(srv.agentHub.getIdleState()).toMatchObject({ inflightRpcs: 1, activeMcpAgent: true });
      expect(srv.agentHub.getIdleState().lastMcpActivityAt).toBeGreaterThan(0);
      const stdioSessionId = crypto.randomUUID();
      const stdioRpc = fetch(`${srv.url}__studio_agent/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'get_context', stdioSessionId }),
      });
      await expect.poll(() => srv.agentHub.getIdleState().inflightRpcs).toBe(2);
      const response = await rpc('initialize');
      const id = response.headers.get('Mcp-Session-Id')!;
      expect(id).toBeTruthy();
      expect((await (await fetch(`${srv.url}__studio_agent/config`)).json()).autoExitIdleMs).toBe(
        180,
      );
      await ws.close();
      expect(await pending).toBeInstanceOf(Error);
      expect(await (await stdioRpc).json()).toMatchObject({ ok: false });

      await new Promise((r) => setTimeout(r, 260));
      expect(idleExitCalls).toBe(0);
      expect((await rpc('ping', id)).status).toBe(404);
      expect(
        (
          await fetch(`${srv.url}mcp`, {
            method: 'DELETE',
            headers: { 'Mcp-Session-Id': id },
          })
        ).status,
      ).toBe(404);
      expect((await rpc('initialize', id)).status).toBe(404);

      const lease = (method: string) =>
        fetch(`${srv.url}__studio_agent/stdio`, {
          method,
          headers: { 'X-Studio-Stdio-Session': stdioSessionId },
        });
      expect(srv.agentHub.getIdleState().activeMcpAgent).toBe(true);
      expect((await lease('POST')).status).toBe(200);
      expect((await lease('DELETE')).status).toBe(200);
      expect((await lease('POST')).status).toBe(404);

      await new Promise((r) => setTimeout(r, 65));
      expect(idleExitCalls).toBe(0);
      await new Promise((r) => setTimeout(r, 145));
      expect(idleExitCalls).toBe(1);
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((r) => srv.server.close(() => r()));
    }
  });

  it('packages the portable release and enforces standalone size and license for the host Node', async () => {
    const outDir = makeTempDir('brookesia-studio-release-');
    const runtimeDir = makeTempDir('brookesia-node-');
    const platform =
      (process.platform === 'win32'
        ? 'win'
        : process.platform === 'darwin'
          ? 'macos'
          : process.platform) +
      '-' +
      process.arch;
    const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
    expect(() => smokeTestBundledNode(process.execPath)).not.toThrow();
    const broken = path.join(runtimeDir, 'broken-' + nodeName);
    fs.writeFileSync(broken, 'not an executable');
    expect(() => smokeTestBundledNode(broken)).toThrow(/node -v/);

    const options = { version: '0.2.0', distDir: makeFakeStudioDist(), outDir };
    const bundled = { ...options, platform, bundleNode: true, nodeBinary: process.execPath };
    const license = path.join(runtimeDir, 'LICENSE');
    const realisticLicense = nodeLicenseFixture();
    const smallHost = fs.statSync(process.execPath).size < 16 * 1024 * 1024;
    if (smallHost) {
      fs.writeFileSync(license, realisticLicense);
      expect(() => buildOfflineReleaseBundle({ ...bundled, nodeLicense: license })).toThrow(
        /16 MiB standalone minimum/,
      );
      expect(() =>
        buildOfflineReleaseBundle({ ...bundled, nodeBinary: undefined, nodeLicense: license }),
      ).toThrow(/16 MiB standalone minimum/);
    } else {
      const missing = path.join(runtimeDir, 'missing-LICENSE');
      expect(() => buildOfflineReleaseBundle({ ...bundled, nodeLicense: missing })).toThrow(
        /complete Node.js distribution LICENSE/,
      );
      for (const incomplete of [
        'Node.js is licensed under MIT.',
        realisticLicense.slice(0, realisticLicense.indexOf('- icu')).trimEnd(),
        realisticLicense.replace('Copyright Node.js contributors. All rights reserved.', 'MIT'),
      ]) {
        fs.writeFileSync(license, incomplete);
        expect(() => buildOfflineReleaseBundle({ ...bundled, nodeLicense: license })).toThrow(
          /complete Node.js distribution LICENSE/,
        );
      }
      expect(() => buildOfflineReleaseBundle({ ...bundled, nodeSha256: '0'.repeat(64) })).toThrow(
        /SHA-256 mismatch/,
      );
    }
    expect(fs.readdirSync(outDir)).toEqual([]);

    const res = buildOfflineReleaseBundle({ ...options, platform: 'portable' });
    expect(res.ok).toBe(true);
    expect(res.bundledRuntime).toBe(false);
    expect(path.basename(res.offlineZip)).toBe('brookesia-ui-studio-v0.2.0-portable.zip');
    expect(fs.existsSync(res.offlineZip)).toBe(true);
    for (const file of [
      'bin/brookesia-ui-studio.mjs',
      'bin/studio-agent-hub.mjs',
      'bin/studio-workspace-fs.mjs',
      'start-studio.bat',
      'start-studio.command',
      'start-studio.sh',
    ]) {
      expect(fs.existsSync(path.join(res.offlineDir, file))).toBe(true);
    }
    expect(fs.readFileSync(path.join(res.offlineDir, 'start-studio.bat'), 'utf8')).toContain(
      '--require-pairing-code',
    );
    expect(fs.readFileSync(res.checksumFile, 'utf8')).toContain(path.basename(res.offlineZip));

    const archived = await parseZipArchive(fs.readFileSync(res.offlineZip));
    for (const asset of [
      'index.html',
      'studio-save-worker.js',
      'assets/entry.js',
      'assets/entry.css',
      'wasm/brookesia_gui_wasm.mjs',
      'wasm/brookesia_gui_wasm.wasm',
      'wasm/brookesia_gui_wasm.data',
    ]) {
      const entry = archived.find(
        (entry) => entry.path === `brookesia-ui-studio-v0.2.0-portable/dist/${asset}`,
      );
      expect(entry && Buffer.from(entry.data)).toEqual(
        fs.readFileSync(path.join(options.distDir, asset)),
      );
    }

    if (smallHost) return;
    fs.writeFileSync(license, realisticLicense);
    const packaged = buildOfflineReleaseBundle({ ...bundled, nodeLicense: license });
    expect(packaged.bundledRuntime).toBe(true);
    expect(fs.readFileSync(path.join(packaged.offlineDir, 'runtime', 'LICENSE'), 'utf8')).toBe(
      realisticLicense,
    );
    expect(fs.existsSync(path.join(packaged.offlineDir, 'runtime', nodeName))).toBe(true);
  }, 20_000);

  it('requires the dynamically registered save worker even when index.html does not link it', async () => {
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-release-worker-');
    const options = { version: '1.2.3', platform: 'portable', distDir, outDir };
    const worker = path.join(distDir, 'studio-save-worker.js');
    fs.unlinkSync(worker);
    expect(() => buildOfflineReleaseBundle(options)).toThrow(/Missing required dist assets: studio-save-worker\.js/);
    expect(fs.readdirSync(outDir)).toEqual([]);
    fs.writeFileSync(worker, '// restored');
    const result = buildOfflineReleaseBundle(options);
    const entries = await parseZipArchive(fs.readFileSync(result.offlineZip));
    const saved = entries.find((e) => e.path.endsWith('/dist/studio-save-worker.js'));
    expect(saved && Buffer.from(saved.data)).toEqual(fs.readFileSync(worker));
  });

  it('rejects missing or non-file HTML entry assets before creating an offline ZIP', () => {
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-release-missing-entry-');
    const options = { version: '1.2.3', platform: 'portable', distDir, outDir };
    const index = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    expect(
      listLocalStudioAssets(
        index +
          `
      <!-- <script src="/commented.js"></script> -->
      <script src="//cdn.example.com/external.js"></script>
      <link rel="preload" href="/preload.js">
      <LINK REL=stylesheet HREF=/assets/extra%20style.css>
    `,
      ),
    ).toEqual(['assets/entry.js', 'assets/entry.css', 'preload.js', 'assets/extra style.css']);
    fs.unlinkSync(path.join(distDir, 'assets', 'entry.js'));
    expect(() => buildOfflineReleaseBundle(options)).toThrow(
      /Missing required dist assets: assets\/entry.js/,
    );
    fs.writeFileSync(path.join(distDir, 'assets', 'entry.js'), 'export default {};');
    fs.unlinkSync(path.join(distDir, 'assets', 'entry.css'));
    fs.mkdirSync(path.join(distDir, 'assets', 'entry.css'));
    expect(() => buildOfflineReleaseBundle(options)).toThrow(
      /Missing required dist assets: assets\/entry.css/,
    );
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it.each([
    ['modulepreload', '<link rel="modulepreload" href="/assets/chunk.js">', 'assets/chunk.js'],
    [
      'script preload',
      '<link rel="preload" as="script" href="./assets/pre.js?v=1">',
      'assets/pre.js',
    ],
    ['style preload', '<LINK AS=STYLE HREF="/assets/theme.css" REL=PRELOAD>', 'assets/theme.css'],
    [
      'font preload',
      '<link rel="preload" as="font" href="/assets/ui.woff2" crossorigin>',
      'assets/ui.woff2',
    ],
    [
      'fetch preload',
      '<link rel="preload" as="fetch" href="/assets/data.json">',
      'assets/data.json',
    ],
    [
      'image preload',
      '<link rel="preload" as="image" href="/assets/cover.png">',
      'assets/cover.png',
    ],
  ])('rejects a missing %s target before packaging', (_kind, tag, asset) => {
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-release-missing-preload-');
    fs.appendFileSync(path.join(distDir, 'index.html'), tag);
    expect(listLocalStudioAssets(tag)).toEqual([asset]);
    expect(() =>
      buildOfflineReleaseBundle({ version: '1.2.3', platform: 'portable', distDir, outDir }),
    ).toThrow('Missing required dist assets: ' + asset);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('checks every local imagesrcset candidate before packaging', () => {
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-release-missing-imagesrcset-');
    const options = { version: '1.2.3', platform: 'portable', distDir, outDir };
    const html = `
      <script>const text = '<link rel="preload" as="image" imagesrcset="/ignored.png">';</script>
      <link rel="preload" as="font" imagesrcset="/ignored.png">
      <LINK AS=IMAGE REL=PreLoad IMAGESRCSET='
        ./assets/cover%20small.png?v=1&amp;size=1,  /assets/cover-large.png?crop=1,2 2x,
        data:image/png;base64,AAAA 3x, https://cdn.example.com/cover.png 4x,
        /assets/invalid.png 1x 2x, /assets/invalid-parentheses.png bad(1,2),
        /assets/cover-wide.png 480w 240h' imagesizes="100vw">
    `;
    const assets = ['assets/cover small.png', 'assets/cover-large.png', 'assets/cover-wide.png'];
    expect(listLocalStudioAssets(html)).toEqual(assets);
    fs.appendFileSync(path.join(distDir, 'index.html'), html);
    for (const asset of assets) {
      expect(() => buildOfflineReleaseBundle(options)).toThrow(
        expect.objectContaining({ message: expect.stringContaining(asset) }),
      );
      expect(fs.readdirSync(outDir)).toEqual([]);
      fs.writeFileSync(path.join(distDir, asset), 'image');
    }
    expect(fs.existsSync(buildOfflineReleaseBundle(options).offlineZip)).toBe(true);
  });

  it('packages relative preload candidates and other assets under the effective HTML base', () => {
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-release-html-base-');
    const options = { version: '1.2.3', platform: 'portable', distDir, outDir };
    const html = `<!doctype html><html><head>
      <!-- <base href="/commented/"> -->
      <template><base href="/inert/"></template>
      <base target="_blank">
      <base href="/assets/">
      <base href="/ignored/">
      <script type="module" src="entry.js"></script>
      <link rel="stylesheet" href="entry.css">
      <link rel="preload" as="image" imagesrcset="cover.png 1x, cover@2x.png 2x">
    </head></html>`;
    expect(listLocalStudioAssets(html)).toEqual([
      'assets/entry.js',
      'assets/entry.css',
      'assets/cover.png',
      'assets/cover@2x.png',
    ]);
    fs.writeFileSync(path.join(distDir, 'index.html'), html);
    fs.writeFileSync(path.join(distDir, 'assets', 'cover.png'), 'image');
    expect(() => buildOfflineReleaseBundle(options)).toThrow(
      'Missing required dist assets: assets/cover@2x.png',
    );
    fs.writeFileSync(path.join(distDir, 'assets', 'cover@2x.png'), 'image');
    expect(fs.existsSync(buildOfflineReleaseBundle(options).offlineZip)).toBe(true);
  });

  it('classifies base-resolved asset URLs against the Studio document origin', () => {
    const assets = `
      <link rel="preload" as="image" imagesrcset="cover.png, /root.png 2x">
      <script src="http://studio.invalid/local.js"></script>
    `;
    expect(listLocalStudioAssets(`<base href="https://cdn.example.com/assets/">${assets}`)).toEqual(
      ['local.js'],
    );
    expect(listLocalStudioAssets(`<base href="http://["><base href="/ignored/">${assets}`)).toEqual(
      ['cover.png', 'root.png', 'local.js'],
    );
  });

  it('rejects a linked dist asset before creating an offline ZIP', () => {
    const distDir = makeFakeStudioDist();
    const externalDist = makeFakeStudioDist();
    const wasm = 'brookesia_gui_wasm.wasm';
    const linked = path.join(distDir, 'wasm', wasm);
    fs.unlinkSync(linked);
    try {
      fs.symlinkSync(path.join(externalDist, 'wasm', wasm), linked, 'file');
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        throw error;
      }
      // Directory junctions also cover transitive asset links on Windows hosts without file-symlink privileges.
      fs.renameSync(path.join(distDir, 'wasm'), path.join(distDir, 'original-wasm'));
      fs.symlinkSync(path.join(externalDist, 'wasm'), path.join(distDir, 'wasm'), 'junction');
    }
    expect(fs.statSync(linked).isFile()).toBe(true);
    const outDir = makeTempDir('studio-release-linked-dist-');
    expect(() =>
      buildOfflineReleaseBundle({ version: '1.2.3', platform: 'portable', distDir, outDir }),
    ).toThrow(/Refusing a symlink or special file in dist/);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('rejects unsafe release inputs before touching the output directory', () => {
    const outDir = path.join(makeTempDir('brookesia-release-inputs-'), 'release');
    const options = {
      version: '1.2.3',
      platform: 'portable',
      distDir: makeFakeStudioDist(),
      outDir,
    };
    for (const version of ['../1.2.3', '1.2.3\n', '1.2.3-01', '1.2.3$(id)', '01.2.3']) {
      expect(() => parsePackageOfflineArgs(['--version', version])).toThrow(/SemVer/);
      expect(() => buildOfflineReleaseBundle({ ...options, version })).toThrow(/SemVer/);
    }
    for (const platform of ['../linux-x64', 'win32-x64', 'linux-x64\n', 'linux-riscv64']) {
      expect(() => parsePackageOfflineArgs(['--platform', platform])).toThrow(/supported platform/);
      expect(() => buildOfflineReleaseBundle({ ...options, platform })).toThrow(
        /supported platform/,
      );
    }
    expect(() => parsePackageOfflineArgs(['--bundle-node', '--platform', 'portable'])).toThrow(
      /supported platform/,
    );
    expect(parsePackageOfflineArgs(['--version', 'v1.2.3-rc.1+build'])).toMatchObject({
      version: '1.2.3-rc.1+build',
      platform: 'portable',
    });
    expect(fs.existsSync(outDir)).toBe(false);
  });

  it('validates runtime architecture and rejects truncated and undersized PE, ELF, and Mach-O binaries', () => {
    const file = path.join(makeTempDir('studio-cross-runtime-'), 'node-fixture');
    const imageSize = 16 * 1024 * 1024;
    const elf = Buffer.alloc(120);
    elf.writeUInt32BE(0x7f454c46, 0);
    elf.set([2, 1, 1], 4);
    elf.writeUInt16LE(3, 16);
    elf.writeUInt16LE(183, 18);
    elf.writeBigUInt64LE(64n, 32);
    elf.writeUInt16LE(56, 54);
    elf.writeUInt16LE(1, 56);
    elf.writeUInt32LE(1, 64);
    elf.writeUInt32LE(5, 68);
    elf.writeBigUInt64LE(BigInt(imageSize), 96);

    const mach = Buffer.alloc(104);
    mach.writeUInt32LE(0xfeedfacf, 0);
    mach.writeUInt32LE(0x0100000c, 4);
    mach.writeUInt32LE(2, 12);
    mach.writeUInt32LE(1, 16);
    mach.writeUInt32LE(72, 20);
    mach.writeUInt32LE(0x19, 32);
    mach.writeUInt32LE(72, 36);
    mach.writeBigUInt64LE(BigInt(imageSize), 80);
    mach.writeUInt32LE(5, 92);

    const pe = Buffer.alloc(240);
    pe.write('MZ');
    pe.writeUInt32LE(64, 0x3c);
    pe.writeUInt32LE(0x4550, 64);
    pe.writeUInt16LE(0xaa64, 68);
    pe.writeUInt16LE(1, 70);
    pe.writeUInt16LE(112, 84);
    pe.writeUInt16LE(2, 86);
    pe.writeUInt16LE(0x20b, 88);
    pe.writeUInt32LE(imageSize - 512, 216);
    pe.writeUInt32LE(512, 220);
    pe.writeUInt32LE(0x20000000, 236);

    for (const [os, header] of [
      ['win', pe],
      ['linux', elf],
      ['macos', mach],
    ] as const) {
      fs.writeFileSync(file, header);
      expect(matchesRuntimePlatform(file, os + '-arm64')).toBe(false);
      fs.truncateSync(file, imageSize);
      expect(matchesRuntimePlatform(file, os + '-arm64')).toBe(true);
      expect(matchesRuntimePlatform(file, os + '-x64')).toBe(false);
    }

    pe.writeUInt32LE(1, 216);
    elf.writeBigUInt64LE(513n, 96);
    mach.writeBigUInt64LE(513n, 80);
    if (process.arch === 'x64') {
      pe.writeUInt16LE(0x8664, 68);
      elf.writeUInt16LE(62, 18);
      mach.writeUInt32LE(0x01000007, 4);
    }
    for (const [os, header] of [
      ['win', pe],
      ['linux', elf],
      ['macos', mach],
    ] as const) {
      fs.writeFileSync(file, header);
      fs.truncateSync(file, 513);
      expect(matchesRuntimePlatform(file, os + '-' + process.arch)).toBe(false);
    }

    const [hostOs, hostHeader] =
      process.platform === 'win32'
        ? ['win', pe]
        : process.platform === 'darwin'
          ? ['macos', mach]
          : ['linux', elf];
    fs.writeFileSync(file, hostHeader);
    fs.truncateSync(file, 513);
    const platform = hostOs + '-' + process.arch;
    const distDir = makeFakeStudioDist();
    const outDir = makeTempDir('studio-small-host-node-');
    const host = process.execPath;
    try {
      process.execPath = file;
      expect(matchesRuntimePlatform(file, platform)).toBe(false);
      expect(() =>
        buildOfflineReleaseBundle({
          version: '1.2.3',
          distDir,
          outDir,
          platform,
          bundleNode: true,
        }),
      ).toThrow(/16 MiB standalone minimum/);
      expect(fs.readdirSync(outDir)).toEqual([]);
    } finally {
      process.execPath = host;
    }
  });

  it('refuses linked release outputs', () => {
    const outDir = makeTempDir('brookesia-release-fence-');
    const untouched = makeTempDir('brookesia-release-outside-');
    const marker = path.join(untouched, 'keep.txt');
    fs.writeFileSync(marker, 'keep');
    fs.symlinkSync(untouched, path.join(outDir, 'brookesia-ui-studio-v1.2.3-portable'), 'junction');
    expect(() =>
      buildOfflineReleaseBundle({
        version: '1.2.3',
        platform: 'portable',
        distDir: makeFakeStudioDist(),
        outDir,
      }),
    ).toThrow(/linked file or directory/);
    expect(fs.readFileSync(marker, 'utf8')).toBe('keep');
  });

  it('dispatches through launchers in the source bin and in a packaged bundle', () => {
    const res = buildOfflineReleaseBundle({
      version: '1.2.3',
      platform: 'portable',
      distDir: makeFakeStudioDist(),
      outDir: makeTempDir('brookesia-launcher-layout-'),
    });
    const dirs = [path.join(import.meta.dirname, '..', 'bin'), res.offlineDir];
    for (const cwd of dirs) {
      const windows = process.platform === 'win32';
      const launchers = windows
        ? ['start-studio.bat']
        : ['start-studio.sh', 'start-studio.command'];
      for (const launcher of launchers) {
        const result = spawnSync(
          windows ? process.env.ComSpec || 'cmd.exe' : path.join(cwd, launcher),
          windows ? ['/d', '/c', launcher, '--help'] : ['--help'],
          { cwd, encoding: 'utf8', env: { ...process.env, CI: 'true' }, timeout: 5000 },
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain('--require-pairing-code');
      }
    }
  });

  it('refuses Full Studio save without baseline when target directory already contains a colliding file', () => {
    const dirWithUserFile = makeTempDir('brookesia-full-save-collision-');
    const existingScreenPath = path.join(dirWithUserFile, 'runtime', 'screens', 'climate_hub.json');
    fs.mkdirSync(path.dirname(existingScreenPath), { recursive: true });
    const originalContent = JSON.stringify({ type: 'viewScreen', id: 'user_copy', children: [] });
    fs.writeFileSync(existingScreenPath, originalContent, 'utf8');

    const entries = [
      {
        path: 'studio.meta.json',
        base64: Buffer.from(
          JSON.stringify({
            schemaVersion: '0.1.0',
            projectName: 'Climate Hub',
            canvasResolution: { width: 480, height: 480, density: 1 },
          }),
        ).toString('base64'),
      },
      {
        path: 'runtime/root.json',
        base64: Buffer.from(
          JSON.stringify({ version: '0.1.1', assets: ['screens/climate_hub.json'] }),
        ).toString('base64'),
      },
      {
        path: 'runtime/screens/climate_hub.json',
        base64: Buffer.from(
          JSON.stringify({ type: 'viewScreen', id: 'climate_hub', children: [] }),
        ).toString('base64'),
      },
    ];

    expect(() =>
      saveLocalProjectDirectory({
        dirPath: dirWithUserFile,
        layout: 'full-studio',
        entries,
        createIfMissing: true,
      }),
    ).toThrow(expect.objectContaining({ statusCode: 409, code: 'DISK_CONFLICT' }));
    expect(fs.readFileSync(existingScreenPath, 'utf8')).toBe(originalContent);
    expect(fs.existsSync(path.join(dirWithUserFile, 'studio.meta.json'))).toBe(false);

    // Empty directory creation succeeds, and updating with matching revision also succeeds
    const emptyDir = makeTempDir('brookesia-full-save-empty-');
    const created = saveLocalProjectDirectory({
      dirPath: emptyDir,
      layout: 'full-studio',
      entries,
      createIfMissing: true,
    });
    expect(created.ok).toBe(true);
    expect(created.revision).toBeTruthy();

    const updated = saveLocalProjectDirectory({
      dirPath: emptyDir,
      layout: 'full-studio',
      entries,
      createIfMissing: false,
      expectedRevision: created.revision,
    });
    expect(updated.ok).toBe(true);
  });

  it('quarantines malformed/out-of-range/stale bakery lock entries, enforces canvasResolution bounds, and rejects symlinks in skills/', () => {
    const jsonEntry = (relPath: string, value: unknown) => ({
      path: relPath,
      base64: Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8').toString('base64'),
    });
    const projectDir = makeTempDir('brookesia-lock-hardening-');
    const validEntries = [
      jsonEntry('runtime/root.json', { version: '0.1.1', assets: [] }),
      jsonEntry('studio.meta.json', {
        schemaVersion: '0.1.0',
        canvasResolution: { width: 480, height: 480, density: 1 },
      }),
    ];
    const created = saveLocalProjectDirectory({
      dirPath: projectDir,
      layout: 'full-studio',
      entries: validEntries,
      createIfMissing: true,
    });
    expect(created.ok).toBe(true);

    // 1. Out-of-range PID (4294967296), PID 0, same-PID residual ticket-0 lock, directory lock entry, >24-byte lock file, and stale lock (>60s)
    const badPidFile = path.join(projectDir, `.studio-lock-4294967296-${crypto.randomUUID()}`);
    const zeroPidFile = path.join(projectDir, `.studio-lock-0-${crypto.randomUUID()}`);
    const samePidResidual = path.join(projectDir, `.studio-lock-${process.pid}-${crypto.randomUUID()}`);
    const dirLockEntry = path.join(projectDir, `.studio-lock-${process.pid}-${crypto.randomUUID()}`);
    const hugeLockEntry = path.join(projectDir, `.studio-lock-${process.pid}-${crypto.randomUUID()}`);
    const staleLockEntry = path.join(projectDir, `.studio-lock-1-${crypto.randomUUID()}`);
    fs.writeFileSync(badPidFile, '1');
    fs.writeFileSync(zeroPidFile, '1');
    fs.writeFileSync(samePidResidual, '');
    fs.mkdirSync(dirLockEntry);
    fs.writeFileSync(hugeLockEntry, 'x'.repeat(64));
    fs.writeFileSync(staleLockEntry, '1');
    const staleMtime = new Date(Date.now() - 120_000);
    fs.utimesSync(staleLockEntry, staleMtime, staleMtime);

    const t0 = Date.now();
    const reopened = openLocalProjectDirectory(projectDir);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(reopened.detectedLayout).toBe('full-studio');
    expect(fs.existsSync(badPidFile)).toBe(false);
    expect(fs.existsSync(zeroPidFile)).toBe(false);
    expect(fs.existsSync(samePidResidual)).toBe(false);
    expect(fs.existsSync(dirLockEntry)).toBe(false);
    expect(fs.existsSync(hugeLockEntry)).toBe(false);
    expect(fs.existsSync(staleLockEntry)).toBe(false);

    // 1b. Quarantined .invalid-* entries do NOT block runtime-only export in an otherwise empty directory
    const rtDir = makeTempDir('brookesia-rt-quarantined-');
    fs.writeFileSync(
      path.join(rtDir, `.studio-lock-0-${crypto.randomUUID()}.invalid-${Date.now()}-deadbeef`),
      '1',
    );
    const rtExport = saveLocalProjectDirectory({
      dirPath: rtDir,
      layout: 'runtime-only',
      entries: [jsonEntry('root.json', { version: '0.1.1', assets: [] })],
      createIfMissing: true,
    });
    expect(rtExport.ok).toBe(true);

    // 2. canvasResolution integer & range bounds in workspace-fs
    const badResDir = makeTempDir('brookesia-bad-res-');
    expect(() =>
      saveLocalProjectDirectory({
        dirPath: badResDir,
        layout: 'full-studio',
        entries: [
          jsonEntry('runtime/root.json', { version: '0.1.1', assets: [] }),
          jsonEntry('studio.meta.json', {
            schemaVersion: '0.1.0',
            canvasResolution: { width: 100000, height: 100000, density: 1 },
          }),
        ],
        createIfMissing: true,
      }),
    ).toThrow(/120\.\.2048/);

    // 3. package-offline rejects symlinks in skills/ just like dist/
    const fakeDist = makeFakeStudioDist();
    const fakeSkills = makeTempDir('brookesia-skills-symlink-');
    const outsideTarget = path.join(makeTempDir('brookesia-skills-outside-'), 'secret.md');
    fs.writeFileSync(outsideTarget, 'secret', 'utf8');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideTarget, path.join(fakeSkills, 'linked.md'));
      symlinkCreated = true;
    } catch {
      // On Windows without Developer Mode/admin, symlinks may require elevated privileges; skip only symlink assertion
    }
    if (symlinkCreated) {
      const outDir = makeTempDir('brookesia-skills-out-');
      expect(() =>
        buildOfflineReleaseBundle({
          version: '1.2.3',
          platform: 'portable',
          distDir: fakeDist,
          skillsDir: fakeSkills,
          outDir,
        }),
      ).toThrow(/symlink/i);
    }
  });

  it('requires pre-shared accessToken on non-loopback static server before issuing WS bootstrap tokens and reclaims empty build locks', async () => {
    const fakeDist = makeFakeStudioDist();
    // 1. Empty orphaned SHA256SUMS.txt.lock older than 500ms is reclaimed immediately
    const relOut = makeTempDir('brookesia-empty-lock-');
    const emptyLock = path.join(relOut, 'SHA256SUMS.txt.lock');
    fs.writeFileSync(emptyLock, '', 'utf8');
    const oldTs = new Date(Date.now() - 2000);
    fs.utimesSync(emptyLock, oldTs, oldTs);
    const t0 = Date.now();
    const pkgRes = buildOfflineReleaseBundle({
      version: '1.2.3',
      platform: 'portable',
      distDir: fakeDist,
      outDir: relOut,
    });
    expect(pkgRes.ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);

    // 2. Non-loopback static server requires ?accessToken=... (or cookie) before injecting WS bootstrap token
    const srv = await startStudioStaticServer({
      distDir: fakeDist,
      host: '0.0.0.0',
      port: 0,
    });
    try {
      expect(srv.remoteAccessToken).toBeTruthy();
      const base = `http://127.0.0.1:${srv.port}`;
      const unauthHtml = await (await fetch(`${base}/`)).text();
      expect(unauthHtml).not.toContain('studio-ws-bootstrap');

      const authRes = await fetch(
        `${base}/?accessToken=${encodeURIComponent(srv.remoteAccessToken)}`,
      );
      const authHtml = await authRes.text();
      expect(authHtml).toContain('studio-ws-bootstrap');
      const setCookie = authRes.headers.get('set-cookie') || '';
      expect(setCookie).toContain('brookesia_studio_access=');
      expect(setCookie).toContain('HttpOnly');

      // Cookie alone authorizes subsequent reconnect page fetch without repeating query token
      const cookiePair = setCookie.split(';')[0];
      const cookieHtml = await (
        await fetch(`${base}/`, { headers: { Cookie: cookiePair } })
      ).text();
      expect(cookieHtml).toContain('studio-ws-bootstrap');
    } finally {
      srv.agentHub.closeAll();
      await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    }

    // 3. Delta save endpoint (/__studio_fs/save-delta) saves small JSON edits on a >150 KiB project with tiny payload,
    // and async HTTP lock wait yields the event loop instead of freezing timers.
    const bigProjDir = makeTempDir('brookesia-delta-and-async-lock-');
    const bigBinary = Buffer.alloc(150 * 1024, 0xab).toString('base64');
    const initialSaved = saveLocalProjectDirectory({
      dirPath: bigProjDir,
      layout: 'full-studio',
      entries: [
        {
          path: 'runtime/root.json',
          base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: ['screens/home.json'] })).toString('base64'),
        },
        {
          path: 'runtime/screens/home.json',
          base64: Buffer.from(JSON.stringify({ type: 'viewScreen', id: 'home', children: [] })).toString('base64'),
        },
        { path: 'runtime/images/hero.png', base64: bigBinary },
        {
          path: 'studio.meta.json',
          base64: Buffer.from(
            JSON.stringify({ schemaVersion: '0.1.0', canvasResolution: { width: 480, height: 480, density: 1 } }),
          ).toString('base64'),
        },
      ],
      createIfMissing: true,
    });
    expect(initialSaved.ok).toBe(true);

    const localSrv = await startStudioStaticServer({ distDir: fakeDist, host: '127.0.0.1', port: 0 });
    try {
      const base = `http://127.0.0.1:${localSrv.port}`;
      const deltaPayload = JSON.stringify({
        dirPath: bigProjDir,
        expectedRevision: initialSaved.revision,
        upsertEntries: [
          {
            path: 'runtime/screens/home.json',
            base64: Buffer.from(
              JSON.stringify({ type: 'viewScreen', id: 'home', children: [{ type: 'label', id: 't' }] }),
            ).toString('base64'),
          },
        ],
        deletePaths: [],
      });
      expect(Buffer.byteLength(deltaPayload, 'utf8')).toBeLessThan(2048);
      const deltaRes = await fetch(`${base}/__studio_fs/save-delta`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: deltaPayload,
      });
      expect(deltaRes.status).toBe(200);
      const deltaJson = await deltaRes.json();
      expect(deltaJson.ok).toBe(true);
      expect(deltaJson.revision).not.toBe(initialSaved.revision);
      const afterDelta = openLocalProjectDirectory(bigProjDir);
      expect(afterDelta.entries.find((e) => e.path === 'runtime/images/hero.png')?.base64).toBe(bigBinary);
      expect(
        Buffer.from(
          afterDelta.entries.find((e) => e.path === 'runtime/screens/home.json')!.base64,
          'base64',
        ).toString('utf8'),
      ).toContain('"id":"t"');

      // Spawn a live child process holding a fresh lock for ~350ms, verify HTTP /__studio_fs/open yields event loop
      const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' });
      const liveLockPath = path.join(bigProjDir, `.studio-lock-${sleeper.pid}-${crypto.randomUUID()}`);
      try {
        fs.writeFileSync(liveLockPath, '1', 'utf8');
        let ticks = 0;
        const tickTimer = setInterval(() => {
          ticks += 1;
        }, 25);
        setTimeout(() => {
          try {
            fs.rmSync(liveLockPath, { force: true });
          } catch {
            // ignore
          }
        }, 350);
        const openRes = await fetch(`${base}/__studio_fs/open`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ dirPath: bigProjDir }),
        });
        clearInterval(tickTimer);
        expect(openRes.status).toBe(200);
        expect(ticks).toBeGreaterThanOrEqual(4);
      } finally {
        try {
          sleeper.kill();
        } catch {
          // ignore
        }
        try {
          fs.rmSync(liveLockPath, { force: true });
        } catch {
          // ignore
        }
      }
    } finally {
      localSrv.agentHub.closeAll();
      await new Promise<void>((resolve) => localSrv.server.close(() => resolve()));
    }
  });
});
