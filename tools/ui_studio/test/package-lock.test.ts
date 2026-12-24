import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it, type TestContext } from 'vitest';
import { buildOfflineReleaseBundle } from '../scripts/package-offline.mjs';

function fixture(ctx: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-package-lock-')));
  ctx.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const distDir = path.join(root, 'dist');
  const outDir = path.join(root, 'release');
  fs.mkdirSync(path.join(distDir, 'wasm'), { recursive: true });
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(distDir, 'studio-save-worker.js'), '// worker\n');
  for (const ext of ['mjs', 'wasm', 'data']) {
    fs.writeFileSync(path.join(distDir, 'wasm', `brookesia_gui_wasm.${ext}`), 'test');
  }
  const bundle = path.join(outDir, 'brookesia-ui-studio-v1.2.3-portable');
  return {
    opts: {
      version: '1.2.3',
      platform: 'portable',
      distDir,
      outDir,
      skillsDir: path.join(root, 'skills'),
    },
    lock: `${bundle}.build.lock`,
    zip: `${bundle}.zip`,
    sums: path.join(outDir, 'SHA256SUMS.txt'),
  };
}

// Exercise the real synchronous packager and its Worker in a fresh Node process.
// The hooks that pin race windows affect the main thread only.
function run(input: ReturnType<typeof fixture>, action: string, esm = false) {
  const script = `
    (async () => {
      const { default: assert } = await import('node:assert/strict');
      const { default: fs } = await import('node:fs');
      const { syncBuiltinESMExports } = await import('node:module');
      const { buildOfflineReleaseBundle } = await import('./scripts/package-offline.mjs');
      const { opts, lock, zip, sums } = JSON.parse(process.argv[1]);
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      const block = ms => Atomics.wait(sleeper, 0, 0, ms);
      function duringCopy(callback) {
        const cp = fs.cpSync;
        fs.cpSync = (src, dst, options) => cp(src, dst, {
          ...options,
          filter(...args) {
            if (args[0] === opts.distDir) callback();
            return options.filter(...args);
          },
        });
      }
      function build() {
        syncBuiltinESMExports();
        return buildOfflineReleaseBundle(opts);
      }
      ${action}
    })();
  `;
  const args = [...(esm ? ['--input-type=module'] : []), '-e', script, JSON.stringify(input)];
  return new Promise<void>((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { cwd: path.resolve(import.meta.dirname, '..'), timeout: 20_000, windowsHide: true },
      (error, _stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve()),
    );
  });
}

it.concurrent('renews the lock twice inside a blocked cpSync without a checkpoint', async (ctx) => {
  const input = fixture(ctx);
  await run(input, `
    let pulses = 0;
    duringCopy(() => {
      let last = fs.statSync(lock).mtimeMs;
      const deadline = Date.now() + 12_500;
      while (pulses < 2 && Date.now() < deadline) {
        block(25);
        const next = fs.statSync(lock).mtimeMs;
        if (next > last) pulses++;
        last = next;
      }
    });
    assert.equal(build().ok, true);
    assert.equal(pulses, 2, 'expected two independent lock mtime updates during cpSync');
  `);
  expect(fs.existsSync(input.lock)).toBe(false);
});

it.concurrent('runs from node --input-type=module without a late Worker error', async (ctx) => {
  await run(fixture(ctx), `
    duringCopy(() => block(400));
    assert.equal(build().ok, true);
    await new Promise(resolve => setTimeout(resolve, 100));
  `, true);
});

it.concurrent('remembers a token change restored before the next checkpoint', async (ctx) => {
  const input = fixture(ctx);
  await run(input, `
    duringCopy(() => {
      const original = fs.readFileSync(lock);
      fs.writeFileSync(lock, 'other owner');
      block(6_000);
      fs.writeFileSync(lock, original);
    });
    assert.throws(build, /lock ownership lost/i);
  `);
  expect(fs.existsSync(input.zip)).toBe(false);
  expect(fs.existsSync(input.sums)).toBe(false);
});

it.concurrent('fails closed if the Worker crashes before signalling readiness', async (ctx) => {
  const input = fixture(ctx);
  await run(input, `
    const { default: threads } = await import('node:worker_threads');
    threads.Worker = class extends threads.Worker {
      constructor() { super('throw new Error("failed startup")', { eval: true }); }
    };
    assert.throws(build, /lock ownership lost/i);
    await new Promise(resolve => setTimeout(resolve, 100));
  `);
  expect(fs.readdirSync(input.opts.outDir)).toEqual([]);
});

it.concurrent('detects a terminated Worker before the main event loop resumes', async (ctx) => {
  const input = fixture(ctx);
  await run(input, `
    const { default: threads } = await import('node:worker_threads');
    let heartbeat;
    threads.Worker = class extends threads.Worker {
      constructor(...args) { super(...args); heartbeat = this; }
    };
    duringCopy(() => {
      void heartbeat.terminate();
      block(150);
    });
    assert.throws(build, /lock ownership lost/i);
  `);
  expect(fs.existsSync(input.lock)).toBe(false);
  expect(fs.existsSync(input.zip)).toBe(false);
});

it('does not revive an expired lease at a checkpoint', async (ctx) => {
  await run(fixture(ctx), `
    duringCopy(() => fs.utimesSync(lock, 1, 1));
    assert.throws(build, /lock ownership lost/i);
    assert.ok(!fs.existsSync(zip));
  `);
});

it.for(['zip', 'sums'])('checks ownership before publishing %s', async (name, ctx) => {
  const input = fixture(ctx);
  await run(input, `
    const { writeFileSync } = fs;
    fs.writeFileSync = (file, ...args) => {
      writeFileSync(file, ...args);
      if (typeof file === 'string' && file.startsWith(${name} + '.') && file.endsWith('.tmp')) {
        writeFileSync(lock, 'successor');
      }
    };
    assert.throws(build, /lock ownership lost/i);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'successor');
    assert.ok(!fs.existsSync(${name}), 'published after losing the build lock');
  `);
  expect(fs.existsSync(`${input.sums}.lock`)).toBe(false);
  expect(fs.readdirSync(input.opts.outDir).filter((file) => file.endsWith('.tmp'))).toEqual([]);
});

it.for(['reclaim', 'release'])('does not overwrite a third owner during %s', async (phase, ctx) => {
  await run(fixture(ctx), `
    const reclaim = ${phase === 'reclaim'};
    if (reclaim) fs.writeFileSync(lock, '4294967296:dead');
    const { renameSync, openSync } = fs;
    let moved = false;
    fs.renameSync = (from, to) => {
      if (from !== lock || moved) return renameSync(from, to);
      renameSync(lock, lock + '.old');
      fs.writeFileSync(lock, process.pid + ':second');
      renameSync(from, to);
      fs.writeFileSync(lock, process.pid + ':third', { flag: 'wx' });
      moved = true;
    };
    fs.openSync = (file, flags, ...rest) => {
      if (moved && file === lock && flags === 'wx') throw new Error('stop waiting');
      return openSync(file, flags, ...rest);
    };
    if (reclaim) assert.throws(build, /stop waiting/);
    else build();
    assert.ok(moved);
    assert.equal(fs.readFileSync(lock, 'utf8'), process.pid + ':third');
  `);
});

it('does not release a replacement inode even with the same token', async (ctx) => {
  await run(fixture(ctx), `
    const { renameSync } = fs;
    let replacement;
    fs.renameSync = (from, to) => {
      if (from === lock) {
        renameSync(lock, lock + '.old');
        fs.copyFileSync(lock + '.old', lock);
        replacement = fs.statSync(lock, { bigint: true }).ino;
      }
      return renameSync(from, to);
    };
    build();
    assert.equal(fs.statSync(lock, { bigint: true }).ino, replacement);
  `);
});

it('restores a live lock refreshed in the reclaim window', async (ctx) => {
  await run(fixture(ctx), `
    fs.writeFileSync(lock, process.pid + ':live');
    fs.utimesSync(lock, 1, 1);
    const { renameSync, openSync } = fs;
    let moved = false;
    fs.renameSync = (from, to) => {
      if (from === lock) {
        moved = true;
        const now = new Date();
        fs.utimesSync(lock, now, now);
      }
      return renameSync(from, to);
    };
    fs.openSync = (file, flags, ...rest) => {
      if (moved && file === lock && flags === 'wx') throw new Error('stop waiting');
      return openSync(file, flags, ...rest);
    };
    assert.throws(build, /stop waiting/);
    assert.equal(fs.readFileSync(lock, 'utf8'), process.pid + ':live');
  `);
});

it('recovers a dead owner and an empty checksum lock past its write grace', (ctx) => {
  const input = fixture(ctx);
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  expect(dead.status).toBe(0);
  fs.writeFileSync(input.lock, `${dead.pid}:dead`);
  fs.writeFileSync(`${input.sums}.lock`, '');
  const orphaned = new Date(Date.now() - 2000);
  fs.utimesSync(`${input.sums}.lock`, orphaned, orphaned);
  const started = Date.now();
  expect(buildOfflineReleaseBundle(input.opts).ok).toBe(true);
  expect(Date.now() - started).toBeLessThan(5000);
  expect(fs.readdirSync(input.opts.outDir).filter((file) => file.includes('.lock'))).toEqual([]);
});

it('serializes two processes building the same version', async (ctx) => {
  const input = fixture(ctx);
  const action = `
    const { openSync } = fs;
    const waiting = zip + '.waiting';
    fs.openSync = (file, flags, ...rest) => {
      try {
        return openSync(file, flags, ...rest);
      } catch (err) {
        if (file === lock && flags === 'wx' && err.code === 'EEXIST') fs.writeFileSync(waiting, '');
        throw err;
      }
    };
    duringCopy(() => {
      fs.writeFileSync(lock + '.copying', '', { flag: 'wx' });
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(waiting) && Date.now() < deadline) block(10);
      assert.ok(fs.existsSync(waiting), 'second build never contended for the lock');
      fs.unlinkSync(lock + '.copying');
    });
    assert.ok(build().ok);
  `;
  await Promise.all([run(input, action), run(input, action)]);
  const sha = createHash('sha256').update(fs.readFileSync(input.zip)).digest('hex');
  expect(fs.readFileSync(input.sums, 'utf8')).toBe(`${sha}  ${path.basename(input.zip)}\n`);
  expect(fs.readdirSync(input.opts.outDir).filter((file) => file.includes('.lock'))).toEqual([]);
});

it('preserves executable bits on bin/*.mjs and launchers and produces byte-identical reproducible ZIPs', () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-pack-repro-1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-pack-repro-2-'));
  const distDir = path.join(dir1, 'dist');
  fs.mkdirSync(path.join(distDir, 'wasm'), { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  fs.writeFileSync(path.join(distDir, 'studio-save-worker.js'), '// worker\n');
  for (const asset of ['brookesia_gui_wasm.mjs', 'brookesia_gui_wasm.wasm', 'brookesia_gui_wasm.data']) {
    fs.writeFileSync(path.join(distDir, 'wasm', asset), `fixture:${asset}`);
  }
  try {
    const r1 = buildOfflineReleaseBundle({ version: '0.1.0', platform: 'portable', distDir, outDir: path.join(dir1, 'out') });
    const r2 = buildOfflineReleaseBundle({ version: '0.1.0', platform: 'portable', distDir, outDir: path.join(dir2, 'out') });
    expect(r1.sha256).toBe(r2.sha256);

    const zip = fs.readFileSync(r1.offlineZip);
    const end = zip.length - 22;
    let cursor = zip.readUInt32LE(end + 16);
    const count = zip.readUInt16LE(end + 10);
    const modes = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const nameLen = zip.readUInt16LE(cursor + 28);
      const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLen);
      modes.set(name, (zip.readUInt32LE(cursor + 38) >>> 16) & 0o177777);
      cursor += 46 + nameLen + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
    }
    const prefix = 'brookesia-ui-studio-v0.1.0-portable';
    expect(modes.get(`${prefix}/bin/brookesia-ui-studio.mjs`)).toBe(0o100755);
    expect(modes.get(`${prefix}/bin/brookesia-ui-studio-mcp.mjs`)).toBe(0o100755);
    expect(modes.get(`${prefix}/start-studio.sh`)).toBe(0o100755);
    expect(modes.get(`${prefix}/start-studio.command`)).toBe(0o100755);
    expect(modes.get(`${prefix}/bin/studio-agent-hub.mjs`)).toBe(0o100644);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});
