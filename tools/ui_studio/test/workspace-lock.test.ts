import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createStudioWorkspaceFsHandler,
  openLocalProjectDirectory,
} from '../bin/studio-workspace-fs.mjs';

let root: string;
let peer: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'studio-lock-'));
  peer = path.join(root, `.studio-lock-${process.ppid}-${randomUUID()}`);
  fs.mkdirSync(path.join(root, 'runtime'));
  fs.writeFileSync(path.join(root, 'runtime', 'root.json'), '{"version":"0.1.1","assets":[]}');
  fs.writeFileSync(
    path.join(root, 'studio.meta.json'),
    '{"canvasResolution":{"width":480,"height":320,"density":1}}',
  );
  vi.spyOn(Atomics, 'wait').mockImplementation(() => {
    throw new Error('Lock contention blocked the event loop');
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  fs.rmSync(root, { recursive: true, force: true });
});

async function post(endpoint: string, body: object) {
  const handler = createStudioWorkspaceFsHandler({ allowLocalFs: true, selectionStoreDir: root });
  const server = createServer((req, res) => handler.handleHttpRequest(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
    const origin = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${origin}/__studio_fs/${endpoint}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function claims(dir: string) {
  return fs.readdirSync(dir).filter((name) => name.startsWith('.studio-lock-'));
}

// Introduce a live contender *after* publication, too late for any directory preflight.
function contestTicket(dir = root, ticket = 1, beforeRelease?: () => void) {
  const rename = fs.renameSync;
  const other = path.join(dir, path.basename(peer));
  const state = { published: 0, waiting: false, parentHeld: false };
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    if (!String(from).endsWith('.ticket') || ++state.published !== ticket) return;
    const mine = path.join(dir, path.basename(String(to)));
    fs.writeFileSync(other, '');
    setImmediate(() => {
      state.waiting = fs.existsSync(mine);
      state.parentHeld = claims(root).some((name) =>
        name.startsWith(`.studio-lock-${process.pid}-`),
      );
      beforeRelease?.();
      fs.rmSync(other, { force: true });
    });
  });
  syncBuiltinESMExports();
  return state;
}

it('probes CLK_TCK asynchronously, retries a failed probe and caches only success', async () => {
  const platform = process.platform;
  const syncProbe = vi.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
    throw new Error('Synchronous getconf');
  });
  let probes = 0;
  const asyncProbe = vi
    .spyOn(childProcess, 'execFile')
    .mockImplementation((_file, _args, _options, callback) => {
      probes++;
      queueMicrotask(() =>
        callback?.(probes === 1 ? new Error('Transient failure') : null, '100\n', ''),
      );
      return new childProcess.ChildProcess();
    });
  syncBuiltinESMExports();
  fs.writeFileSync(peer, '1');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() => openLocalProjectDirectory(root)).toThrow(
        expect.objectContaining({ code: 'PROJECT_BUSY' }),
      );
      if (!attempt) expect(probes).toBe(0);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(syncProbe).not.toHaveBeenCalled();
    expect(asyncProbe.mock.calls[0].slice(0, 2)).toEqual(['getconf', ['CLK_TCK']]);
    expect(probes).toBe(2);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('returns PROJECT_BUSY immediately from a contended synchronous open and releases only its claim', () => {
  fs.writeFileSync(peer, '1');
  expect(() => openLocalProjectDirectory(root)).toThrow(
    expect.objectContaining({ code: 'PROJECT_BUSY', statusCode: 423 }),
  );
  expect(claims(root)).toEqual([path.basename(peer)]);
  fs.unlinkSync(peer);
  expect(openLocalProjectDirectory(root).detectedLayout).toBe('full-studio');
});

it.each(['open', 'workspace-selection', 'mark-runtime-source', 'save', 'save-delta'])(
  'yields at the real %s claim when a competitor arrives after preflight',
  async (endpoint) => {
    const dirPath = endpoint === 'mark-runtime-source' ? path.join(root, 'runtime') : root;
    const { revision, entries } = openLocalProjectDirectory(dirPath);
    const state = contestTicket();
    const result = await post(endpoint, {
      dirPath,
      expectedRevision: revision,
      ...(endpoint === 'save' ? { entries } : {}),
      ...(endpoint === 'save-delta' ? { upsertEntries: [entries[0]], deletePaths: [] } : {}),
    });
    expect(result).toMatchObject({ status: 200, body: { ok: true } });
    expect(state.waiting).toBe(true);
    expect(claims(root)).toEqual([]);
  },
);

it('keeps the parent claim while waiting on a nested exclusive save without replaying creation', async () => {
  const { entries } = openLocalProjectDirectory(root);
  const target = path.join(root, 'demo');
  const state = contestTicket(target, 2);
  const result = await post('save', {
    dirPath: root,
    subfolderName: 'demo',
    exclusiveCreate: true,
    entries,
  });
  expect(result).toMatchObject({ status: 200, body: { ok: true } });
  expect(state).toEqual({ published: 2, waiting: true, parentHeld: true });
  expect(claims(root)).toEqual([]);
  expect(claims(target)).toEqual([]);
});

it('times out a queued HTTP request without removing its live competitor', async () => {
  fs.writeFileSync(peer, '1');
  const pending = post('open', { dirPath: root });
  await expect.poll(() => claims(root).length).toBe(2);
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + 11_000);
  expect(await pending).toMatchObject({ status: 423, body: { code: 'PROJECT_LOCKED' } });
  expect(claims(root)).toEqual([path.basename(peer)]);
});

it('keeps concurrent requests from the same process in ticket order', async () => {
  const { revision } = openLocalProjectDirectory(root);
  fs.writeFileSync(peer, '1');
  const save = (name: string) =>
    post('save-delta', {
      dirPath: root,
      expectedRevision: revision,
      upsertEntries: [
        {
          path: 'runtime/root.json',
          base64: Buffer.from(JSON.stringify({ version: '0.1.1', assets: [], name })).toString(
            'base64',
          ),
        },
      ],
    });
  const first = save('first');
  await expect.poll(() => claims(root).length).toBe(2);
  const second = save('second');
  await expect.poll(() => claims(root).length).toBe(3);
  fs.unlinkSync(peer);
  expect(await first).toMatchObject({ status: 200 });
  expect(await second).toMatchObject({ status: 409, body: { code: 'DISK_CONFLICT' } });
  expect(claims(root)).toEqual([]);
});

it.each(['exit', 'error'])(
  'rejects the final result if its heartbeat worker reports %s during publication',
  async (event) => {
    let failed: Worker | undefined;
    const send = Worker.prototype.postMessage;
    vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (
      this: Worker,
      message,
    ) {
      failed = this;
      send.call(this, message);
    });
    const rename = fs.renameSync;
    let publications = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to);
      if (String(to).endsWith('.json')) {
        publications++;
        failed?.emit(event, event === 'exit' ? 1 : new Error('heartbeat failed'));
      }
    });
    syncBuiltinESMExports();
    try {
      expect(await post('workspace-selection', { dirPath: root })).toMatchObject({
        status: 409,
        body: { code: 'PROJECT_LOCK_LOST' },
      });
      expect(publications).toBe(1);
      expect(claims(root)).toEqual([]);
      expect(openLocalProjectDirectory(root).detectedLayout).toBe('full-studio');
    } finally {
      await failed?.terminate();
    }
  },
);

it('does not save under a lost parent lock or remove its replacement claim', async () => {
  const { entries } = openLocalProjectDirectory(root);
  const target = path.join(root, 'demo');
  let replacement = '';
  contestTicket(target, 2, () => {
    replacement = path.join(root, claims(root)[0]);
    fs.renameSync(replacement, replacement + '.previous');
    fs.writeFileSync(replacement, '99');
  });
  const result = await post('save', {
    dirPath: root,
    subfolderName: 'demo',
    exclusiveCreate: true,
    entries,
  });
  expect(result).toMatchObject({ status: 409, body: { code: 'PROJECT_LOCK_LOST' } });
  expect(fs.readFileSync(replacement, 'utf8')).toBe('99');
  expect(fs.readdirSync(target)).toEqual(['.studio-create.json']);
});
