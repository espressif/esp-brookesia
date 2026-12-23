/**
 * Zero-dependency Local Directory Workspace HTTP handler for Brookesia UI Studio.
 *
 * Mounted at `/__studio_fs/*` ONLY on loopback servers (127.0.0.1 / ::1 / localhost) so
 * Studio treats a local Full Studio project directory (`studio.meta.json` + `runtime/root.json`)
 * as the primary source of truth while browser localStorage stays strictly a crash-recovery backup.
 *
 * Security & durability invariants:
 * - Disabled entirely when the server is not bound to loopback or when proxy headers are present.
 * - Enforces loopback socket, loopback Host header, same-origin Origin on browser writes,
 *   and JSON Content-Type on POST endpoints.
 * - Rejects symlinks/junctions escaping or inside target paths BEFORE creating any directory/file.
 * - Validates Full Studio vs Runtime layout strictly on both open and save.
 * - Uses staged temporary writes with all-or-nothing commit and rollback on failure.
 * - Supports optimistic concurrency (`expectedRevision`) and `createIfMissing: false` for auto-save,
 *   plus `exclusiveCreate: true` for new project subfolder creation so sibling projects are never clobbered.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

const MAX_PROJECT_FILES = 500;
const MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_PROJECT_BYTES = 64 * 1024 * 1024;
// Base64 expands 64 MiB to ~85.3 MiB; allow 96 MiB JSON request body so any openable project can be saved.
const MAX_BODY_BYTES = 96 * 1024 * 1024;

const IGNORED_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.svn', '.hg', '.brookesia']);
const MANAGED_OUTPUTS_FILE = '.brookesia-studio-files.json';
const RUNTIME_SOURCE_FILE = '.brookesia-studio-runtime-source';
const TRANSACTION_FILE = '.studio-tx.json';
const CREATION_FILE = '.studio-create.json';
const LOCK_ENTRY = /^\.studio-lock-(\d+)-[0-9a-f-]{36}$/;
const QUARANTINED_LOCK_ENTRY = /^\.studio-lock-\d+-[0-9a-f-]{36}\.invalid-\d+-[0-9a-f]{8}$/;
const STAGING_ENTRY = /^\.studio-tmp-[0-9a-f-]{36}$/;
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', MANAGED_OUTPUTS_FILE]);

function isStudioInternal(name) {
  const lower = name.toLowerCase();
  return (
    lower === MANAGED_OUTPUTS_FILE ||
    lower === RUNTIME_SOURCE_FILE ||
    lower === TRANSACTION_FILE ||
    lower === CREATION_FILE ||
    lower.startsWith('.studio-create-') ||
    lower.startsWith('.studio-tmp-') ||
    lower.startsWith('.studio-lock-')
  );
}

function isLoopbackHostString(rawHost) {
  if (!rawHost) return false;
  let host = String(rawHost).trim().toLowerCase();
  if (!host) return false;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end < 0) return false;
    host = host.slice(1, end);
  } else {
    const colon = host.indexOf(':');
    if (colon >= 0) host = host.slice(0, colon);
  }
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function isLoopbackRemoteAddress(addr) {
  if (!addr) return false;
  const clean = String(addr)
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/, '');
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

function isSameOriginLoopbackRequest(req) {
  // Never serve local filesystem APIs through a reverse proxy.
  if (
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers['forwarded']
  ) {
    return false;
  }
  if (
    !isLoopbackRemoteAddress(req.socket?.remoteAddress) ||
    !isLoopbackRemoteAddress(req.socket?.localAddress) ||
    !isLoopbackRemoteAddress(req.socket?.server?.address()?.address)
  ) {
    return false;
  }
  const hostHeader = String(req.headers.host || '').trim();
  if (!hostHeader || !isLoopbackHostString(hostHeader)) {
    return false;
  }
  const fetchSite = String(req.headers['sec-fetch-site'] || '')
    .trim()
    .toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false;
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsedOrigin = new URL(String(origin));
      const expectedProto = req.socket?.encrypted ? 'https:' : 'http:';
      const expectedOrigin = new URL(`${expectedProto}//${hostHeader}`).origin;
      if (parsedOrigin.origin !== expectedOrigin || parsedOrigin.origin !== origin) return false;
    } catch {
      return false;
    }
  } else if (req.method === 'POST') {
    return false;
  }
  return true;
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.split(';', 1)[0].trim() !== 'application/json') {
      req.resume();
      reject(
        Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 }),
      );
      return;
    }
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(
          Object.assign(
            new Error(`Request body exceeds ${MAX_BODY_BYTES / (1024 * 1024)} MiB limit.`),
            { statusCode: 413 },
          ),
        );
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function normalizeRelativeEntryPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length > 4096) return null;
  const parts = rawPath.split('/');
  if (
    parts.some(
      (part) =>
        !isSafePathSegment(part) ||
        IGNORED_DIRS.has(part) ||
        IGNORED_FILES.has(part) ||
        isStudioInternal(part),
    )
  )
    return null;
  return rawPath;
}

function isSafePathSegment(part) {
  return (
    Boolean(part) &&
    !/[\x00-\x1f\uD800-\uDFFF<>:"/\\|?*]|[. ]$/u.test(part) &&
    !/^(?:CON|CONIN\$|CONOUT\$|CLOCK\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(part)
  );
}

function portablePathKey(name) {
  return name.normalize('NFC').toLowerCase().normalize('NFC');
}

function assertInsideRoot(realRoot, candidatePath) {
  const rel = path.relative(realRoot, candidatePath);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw Object.assign(new Error(`Path escapes project directory: ${candidatePath}`), {
      statusCode: 400,
    });
  }
}

function isRegularFileNoSymlink(filePath) {
  try {
    const lst = fs.lstatSync(filePath);
    return lst.isFile() && !lst.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealDirectoryNoSymlink(dirPath) {
  try {
    const lst = fs.lstatSync(dirPath);
    return lst.isDirectory() && !lst.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Walk every path segment under `realRoot` and verify no existing component is a symlink/junction,
 * creating missing intermediate directories safely only after validation.
 */
function ensureSafeSubdirsNoSymlink(realRoot, relDirParts, createdDirs = null) {
  let cursor = realRoot;
  for (const part of relDirParts) {
    cursor = path.join(cursor, part);
    assertInsideRoot(realRoot, cursor);
    const lst = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink()) {
        throw Object.assign(new Error(`Refusing to traverse symlink directory '${part}'.`), {
          statusCode: 400,
        });
      }
      if (!lst.isDirectory()) {
        throw Object.assign(
          new Error(`Path conflict: '${part}' exists as a file, not a directory.`),
          {
            statusCode: 409,
          },
        );
      }
    } else if (createdDirs) {
      const guard = createDirectoryGuard(path.dirname(cursor));
      try {
        guard.mutate([cursor], (target) => fs.mkdirSync(target));
        createdDirs.push(cursor);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        guard.verify(cursor);
      }
    } else {
      return null;
    }
  }
  return cursor;
}

const projectLockScope = new AsyncLocalStorage();

function readRegularFileBounded(realRoot, absPath, relPosix, acc) {
  projectLockScope.getStore()?.guard?.onActivity?.();
  let lst;
  try {
    lst = fs.lstatSync(absPath);
  } catch {
    return null;
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return null;
  }
  const realFull = fs.realpathSync(absPath);
  assertInsideRoot(realRoot, realFull);
  if (acc.files.length >= MAX_PROJECT_FILES) {
    throw Object.assign(
      new Error(`Project directory exceeds file limit (${MAX_PROJECT_FILES} files).`),
      { statusCode: 413 },
    );
  }
  if (lst.size > MAX_SINGLE_FILE_BYTES) {
    throw Object.assign(
      new Error(
        `File '${relPosix}' exceeds single-file limit (${MAX_SINGLE_FILE_BYTES / (1024 * 1024)} MiB).`,
      ),
      { statusCode: 413 },
    );
  }
  acc.totalBytes += lst.size;
  if (acc.totalBytes > MAX_TOTAL_PROJECT_BYTES) {
    throw Object.assign(
      new Error(
        `Project directory exceeds total size limit (${MAX_TOTAL_PROJECT_BYTES / (1024 * 1024)} MiB).`,
      ),
      { statusCode: 413 },
    );
  }
  const buf = acc.readInstalledFile?.(relPosix) ?? fs.readFileSync(realFull);
  acc.files.push({
    path: relPosix,
    base64: buf.toString('base64'),
  });
  if (lst.mtimeMs > acc.latestMtimeMs) {
    acc.latestMtimeMs = lst.mtimeMs;
  }
  return buf;
}

function readFilesUnderDir(realRoot, subDir, prefix, acc) {
  const entries = fs.readdirSync(subDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_FILES.has(entry.name) || isStudioInternal(entry.name)) continue;
    const full = path.join(subDir, entry.name);
    const relPosix = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!normalizeRelativeEntryPath(relPosix) || (!prefix && entry.name === 'runtime')) continue;
    let lst;
    try {
      lst = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;
    if (lst.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const realSub = fs.realpathSync(full);
      assertInsideRoot(realRoot, realSub);
      readFilesUnderDir(realRoot, realSub, relPosix, acc);
    } else if (lst.isFile()) {
      readRegularFileBounded(realRoot, full, relPosix, acc);
    }
  }
}

function projectRevision(realRoot, entries) {
  const stat = fs.statSync(realRoot, { bigint: true });
  const hash = createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}\n`);
  for (const { path: name, base64 } of entries) {
    hash.update(JSON.stringify(name)).update('\n').update(base64).update('\n');
  }
  return hash.digest('hex');
}

function contentDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function diskFileChanged(relative) {
  return Object.assign(new Error('Project file changed during save: ' + relative), {
    statusCode: 409,
    code: 'DISK_CONFLICT',
  });
}

function readFileWithIdentity(file, id, relative) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || fileIdentity(stat) !== id || stat.size > MAX_SINGLE_FILE_BYTES) {
      throw diskFileChanged(relative);
    }
    // Read at most one byte above the cap even if an external writer grows the file.
    const contents = Buffer.alloc(Number(stat.size) + 1);
    let length = 0;
    while (length < contents.length) {
      const count = fs.readSync(fd, contents, length, contents.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== Number(stat.size)) throw diskFileChanged(relative);
    return contents.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}

function digestRegularFile(file, id, relative) {
  return contentDigest(readFileWithIdentity(file, id, relative));
}

function installedFileStamp(stat) {
  if (stat?.isFile()) {
    return `${fileIdentity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  }
}

function parseProjectObject(data, name) {
  try {
    const value = data && JSON.parse(data.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Report the failing project file below.
  }
  throw Object.assign(new Error(`Invalid ${name}: expected a JSON object.`), { statusCode: 400 });
}

function validateProjectDocuments(layout, entries) {
  const isFull = layout === 'full-studio';
  const rootName = isFull ? 'runtime/root.json' : 'root.json';
  const root = parseProjectObject(entries.get(rootName), rootName);
  if (
    typeof root.version !== 'string' ||
    (root.assets !== undefined && !Array.isArray(root.assets))
  ) {
    throw Object.assign(new Error(`Invalid ${rootName}: expected a Runtime package manifest.`), {
      statusCode: 400,
    });
  }
  if (!isFull) return;
  const { canvasResolution } = parseProjectObject(
    entries.get('studio.meta.json'),
    'studio.meta.json',
  );
  if (
    !canvasResolution ||
    !Number.isInteger(canvasResolution.width) ||
    !Number.isInteger(canvasResolution.height) ||
    canvasResolution.width < 120 ||
    canvasResolution.width > 2048 ||
    canvasResolution.height < 120 ||
    canvasResolution.height > 2048 ||
    !Number.isFinite(canvasResolution.density) ||
    canvasResolution.density < 0.25 ||
    canvasResolution.density > 8
  ) {
    throw Object.assign(
      new Error(
        'Invalid studio.meta.json: canvasResolution width/height must be integers in 120..2048 and density in 0.25..8.',
      ),
      {
        statusCode: 400,
      },
    );
  }
}

function isFullStudioProjectRoot(dirAbs) {
  return (
    isRegularFileNoSymlink(path.join(dirAbs, 'studio.meta.json')) &&
    isRealDirectoryNoSymlink(path.join(dirAbs, 'runtime')) &&
    isRegularFileNoSymlink(path.join(dirAbs, 'runtime', 'root.json'))
  );
}

function isInsideFullStudioWorkspace(realTarget) {
  if (isFullStudioProjectRoot(realTarget)) return true;
  if (
    isRegularFileNoSymlink(path.join(realTarget, 'studio.meta.json')) ||
    isRegularFileNoSymlink(path.join(realTarget, 'runtime', 'root.json'))
  ) {
    return true;
  }
  // Protect `<FullStudioProject>/runtime` and any nested subdirectory inside it!
  let cursor = realTarget;
  for (;;) {
    const parent = path.dirname(cursor);
    if (!parent || parent === cursor) break;
    if (enclosingRuntimeProject(cursor)) return true;
    cursor = parent;
  }
  return false;
}

function enclosingRuntimeProject(dir) {
  if (path.basename(dir).toLowerCase() !== 'runtime') return null;
  const parent = path.dirname(dir);
  // The journal remains present while studio.meta.json or runtime/root.json is staged.
  return isRegularFileNoSymlink(path.join(parent, 'studio.meta.json')) ||
    lstat(path.join(parent, TRANSACTION_FILE))
    ? parent
    : null;
}

function fileIdentity(stat) {
  return stat && [stat.dev, stat.ino].join(':');
}

function lstat(file) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function directoryChanged(dir) {
  return Object.assign(new Error('Studio directory identity changed: ' + dir), {
    statusCode: 409,
    code: 'DIRECTORY_CHANGED',
  });
}

function createDirectoryGuard(root) {
  const identities = new Map();
  function verify(dir, expected = identities.get(dir)) {
    assertInsideRoot(root, dir);
    if (dir !== root) verify(path.dirname(dir));
    const stat = lstat(dir);
    if (!expected && stat?.isSymbolicLink()) {
      throw Object.assign(new Error('Refusing to traverse symlink directory: ' + dir), {
        statusCode: 400,
      });
    }
    if (!stat?.isDirectory()) throw directoryChanged(dir);
    const actual = { id: fileIdentity(stat), real: fs.realpathSync.native(dir) };
    if (
      expected &&
      (actual.id !== expected.id || (expected.real !== undefined && actual.real !== expected.real))
    ) {
      throw directoryChanged(dir);
    }
    assertInsideRoot(identities.get(root)?.real ?? actual.real, actual.real);
    identities.set(dir, actual);
    return actual;
  }

  verify(root);
  const guard = {
    root,
    onActivity: null,
    verify(dir) {
      if (typeof guard.onActivity === 'function') guard.onActivity();
      return verify(dir);
    },
    removeEmptyDirectory(dir) {
      guard.verify(dir);
      guard.mutate([dir], (target) => fs.rmdirSync(target));
      identities.delete(dir);
    },
    mutate(targets, action) {
      if (typeof guard.onActivity === 'function') guard.onActivity();
      const handles = new Map();
      try {
        for (const target of targets) {
          const parent = path.dirname(target);
          if (handles.has(parent)) continue;
          const identity = verify(parent);
          // Linux exposes descriptor-relative paths. Keep the checked parent pinned through the syscall.
          let fd;
          if (process.platform === 'linux' && fs.existsSync('/proc/self/fd')) {
            fd = fs.openSync(
              parent,
              fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
            );
            handles.set(parent, fd);
            if (fileIdentity(fs.fstatSync(fd, { bigint: true })) !== identity.id) {
              throw directoryChanged(parent);
            }
          } else {
            handles.set(parent, fd);
          }
        }
        for (const parent of handles.keys()) verify(parent);
        return action(
          ...targets.map((target) => {
            const fd = handles.get(path.dirname(target));
            return fd === undefined
              ? target
              : path.join('/proc/self/fd', String(fd), path.basename(target));
          }),
        );
      } finally {
        for (const fd of handles.values()) if (fd !== undefined) fs.closeSync(fd);
      }
    },
  };
  return guard;
}

function writeDurable(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function syncDirectory(guard, dir) {
  if (process.platform === 'win32') return;
  guard.mutate([path.join(dir, '.studio-sync')], (probe) => {
    const fd = fs.openSync(path.dirname(probe), 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  });
}

const LOCK_WAIT_TIMEOUT_MS = 10_000;
const MAX_VALID_LOCK_PID = 2147483647;
// Active holders refresh their claim independently of the main event loop.
const STALE_LOCK_MAX_AGE_MS = 30_000;
const LOCK_HEARTBEAT_INTERVAL_MS = 2_000;
const QUARANTINE_TTL_MS = 5 * 60 * 1000;
const activeLocalLockNames = new Set();

const WS_FS_HEARTBEAT_WORKER_CODE = `
const fs = require('node:fs');
const { parentPort } = require('node:worker_threads');
const watched = new Map();
// The main thread may still be in a synchronous save when this worker exits.
process.on('exit', () => {
  for (const { lost } of watched.values()) Atomics.store(lost, 0, 1);
});
parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.op === 'watch' && typeof msg.claim === 'string') {
    watched.set(msg.claim, { dev: BigInt(msg.dev), ino: BigInt(msg.ino), lost: msg.lost });
  } else if (msg.op === 'unwatch' && typeof msg.claim === 'string') {
    watched.delete(msg.claim);
  }
});
const timer = setInterval(() => {
  const now = new Date();
  for (const [claim, identity] of watched.entries()) {
    try {
      const st = fs.lstatSync(claim, { bigint: true });
      if (st.dev === identity.dev && st.ino === identity.ino) {
        fs.utimesSync(claim, now, now);
        continue;
      }
    } catch {
      // A failed refresh must also invalidate this claim.
    }
    Atomics.store(identity.lost, 0, 1);
    watched.delete(claim);
  }
}, ${LOCK_HEARTBEAT_INTERVAL_MS});
timer.unref();
`;

let sharedHeartbeatWorker = null;
function getSharedHeartbeatWorker() {
  if (sharedHeartbeatWorker) return sharedHeartbeatWorker;
  try {
    // The eval script is CommonJS even when the launcher uses --input-type=module.
    const worker = new Worker(WS_FS_HEARTBEAT_WORKER_CODE, { eval: true, execArgv: [] });
    const invalidate = () => {
      if (sharedHeartbeatWorker === worker) sharedHeartbeatWorker = null;
    };
    worker.on('error', invalidate);
    worker.on('exit', invalidate);
    worker.unref();
    sharedHeartbeatWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

let cachedLinuxBootTimeMs;
function getLinuxBootTimeMs() {
  if (cachedLinuxBootTimeMs !== undefined) return cachedLinuxBootTimeMs;
  try {
    const statText = fs.readFileSync('/proc/stat', 'utf8');
    const m = /^btime\s+(\d+)/m.exec(statText);
    if (m) cachedLinuxBootTimeMs = Number(m[1]) * 1000;
  } catch {
    // Retry on the next check if /proc was temporarily unavailable.
  }
  return cachedLinuxBootTimeMs;
}

let cachedLinuxClockTicks;
let linuxClockProbePending = false;
function probeLinuxClockTicks() {
  if (process.platform !== 'linux' || cachedLinuxClockTicks || linuxClockProbePending) return;
  linuxClockProbePending = true;
  queueMicrotask(() => {
    try {
      execFile('getconf', ['CLK_TCK'], { timeout: 2000 }, (error, stdout) => {
        linuxClockProbePending = false;
        const hz = Number(stdout);
        if (!error && Number.isSafeInteger(hz) && hz > 0) cachedLinuxClockTicks = hz;
      });
    } catch {
      linuxClockProbePending = false;
    }
  });
}

function isLinuxPidReusedAfterLock(pid, lockMtimeMs) {
  if (process.platform !== 'linux' || !cachedLinuxClockTicks) return false;
  const btimeMs = getLinuxBootTimeMs();
  if (!btimeMs) return false;
  try {
    const statLine = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rparen = statLine.lastIndexOf(')');
    if (rparen < 0) return false;
    const fields = statLine.slice(rparen + 2).trim().split(/\s+/);
    // Field 22 (starttime in clock ticks after boot) is index 19 after ')'.
    const startTicks = Number(fields[19]);
    if (!Number.isFinite(startTicks) || startTicks < 0) return false;
    const procStartMs = btimeMs + (startTicks / cachedLinuxClockTicks) * 1000;
    return procStartMs > lockMtimeMs + 1000;
  } catch {
    return false;
  }
}

function isValidLockPid(pid) {
  return Number.isInteger(pid) && pid >= 1 && pid <= MAX_VALID_LOCK_PID;
}

function processIsAlive(pid) {
  if (!isValidLockPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error.code === 'ESRCH' ||
      error.code === 'EINVAL' ||
      error.code === 'ERR_INVALID_ARG_TYPE' ||
      error.code === 'ERR_OUT_OF_RANGE'
    ) {
      return false;
    }
    if (error.code === 'EPERM') return true;
    return false;
  }
}

// A bakery lock gives each contender its own immutable name. Recovery of a dead
// contender cannot accidentally unlink the lock of a process that took its place.
function withProjectLock(guard, operation) {
  const { root } = guard;
  const parent = projectLockScope.getStore();
  // A delta request reads and saves synchronously under one already acquired claim.
  if (parent?.guard?.root === root) {
    parent.assertHeld();
    parent.guard.verify(root);
    guard.onActivity = parent.guard.onActivity;
    return operation();
  }
  const mine = '.studio-lock-' + process.pid + '-' + randomUUID();
  const claim = path.join(root, mine);
  const publication = claim + '.ticket';
  function quarantineLockEntry(file, reason) {
    const quarantined = `${file}.invalid-${Date.now()}-${randomUUID().slice(0, 8)}`;
    try {
      guard.mutate([file, quarantined], (from, to) => fs.renameSync(from, to));
      console.warn(`[studio-workspace-fs] Quarantined ${reason}: ${path.basename(file)} -> ${path.basename(quarantined)}`);
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        try {
          guard.mutate([file], (target) => fs.rmSync(target, { recursive: true, force: true }));
        } catch {
          // ignore concurrent removal
        }
      }
    }
    try {
      guard.mutate([file + '.ticket'], (target) => fs.rmSync(target, { force: true }));
    } catch {
      // ignore missing ticket
    }
  }
  function contenders() {
    guard.verify(root);
    return fs.readdirSync(root).flatMap((name) => {
      if (QUARANTINED_LOCK_ENTRY.test(name)) {
        const qFile = path.join(root, name);
        const qStat = lstat(qFile);
        if (qStat && Date.now() - Number(qStat.mtimeMs) > QUARANTINE_TTL_MS) {
          try {
            guard.mutate([qFile], (target) => fs.rmSync(target, { recursive: true, force: true }));
          } catch {
            // ignore concurrent removal
          }
        }
        return [];
      }
      const match = LOCK_ENTRY.exec(name);
      if (!match || name === mine) return [];
      const file = path.join(root, name);
      const stat = lstat(file);
      if (!stat) return [];
      const pid = Number(match[1]);
      if (!isValidLockPid(pid) || !stat.isFile() || stat.size > 24n) {
        quarantineLockEntry(file, 'invalid Studio lock entry');
        return [];
      }
      const lockMtimeMs = Number(stat.mtimeMs);
      const ageMs = Date.now() - lockMtimeMs;
      const isResidualSamePid = pid === process.pid && !activeLocalLockNames.has(name);
      if (
        isResidualSamePid ||
        !processIsAlive(pid) ||
        isLinuxPidReusedAfterLock(pid, lockMtimeMs) ||
        (pid !== process.pid && ageMs > STALE_LOCK_MAX_AGE_MS)
      ) {
        guard.mutate([file], (target) => fs.rmSync(target, { force: true }));
        guard.mutate([file + '.ticket'], (target) => fs.rmSync(target, { force: true }));
        return [];
      }
      try {
        const value = fs.readFileSync(file, 'utf8');
        const ticket = value === '' ? 0 : Number(value);
        if (!Number.isSafeInteger(ticket) || ticket < 0) {
          quarantineLockEntry(file, 'invalid Studio lock ticket');
          return [];
        }
        return [{ name, ticket }];
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        // A Windows sharing violation during publication is not an abandoned claim.
        if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) return [{ name, ticket: 0 }];
        throw error;
      }
    });
  }

  const owned = new Map();
  const lost = new Int32Array(new SharedArrayBuffer(4));
  let heartbeatWorker;
  function lockLost() {
    Atomics.store(lost, 0, 1);
    return Object.assign(new Error('Studio project lock was lost during operation: ' + root), {
      statusCode: 409,
      code: 'PROJECT_LOCK_LOST',
    });
  }
  function createClaimFile(file, value) {
    guard.mutate([file], (target) => {
      const fd = fs.openSync(target, 'wx', 0o600);
      try {
        owned.set(file, fs.fstatSync(fd, { bigint: true }));
        if (value) fs.writeFileSync(fd, value);
      } finally {
        fs.closeSync(fd);
      }
    });
  }
  function owns(file, target = file) {
    return fileIdentity(lstat(target)) === fileIdentity(owned.get(file));
  }
  function publish() {
    activeLocalLockNames.add(mine);
    createClaimFile(claim, '');
    const ticket = 1 + Math.max(0, ...contenders().map((entry) => entry.ticket));
    createClaimFile(publication, String(ticket));
    guard.mutate([publication, claim], (from, to) => {
      if (!owns(publication, from) || !owns(claim, to)) throw lockLost();
      fs.renameSync(from, to);
      owned.set(claim, owned.get(publication));
      owned.delete(publication);
    });
    return ticket;
  }
  function blocked(ticket) {
    parent?.assertHeld?.();
    if (!owns(claim)) throw lockLost();
    return contenders().some(
      (other) =>
        other.ticket === 0 ||
        other.ticket < ticket ||
        (other.ticket === ticket && other.name < mine),
    );
  }
  function checkHeartbeat() {
    // A replacement worker does not own the previous worker's watches.
    if (heartbeatWorker !== sharedHeartbeatWorker || Atomics.load(lost, 0)) throw lockLost();
  }
  function assertHeld() {
    parent?.assertHeld?.();
    checkHeartbeat();
    if (!owns(claim)) throw lockLost();
  }
  function enter() {
    const claimStat = owned.get(claim);
    heartbeatWorker = getSharedHeartbeatWorker();
    if (!heartbeatWorker) throw lockLost();
    try {
      heartbeatWorker.postMessage({
        op: 'watch',
        claim,
        dev: String(claimStat.dev),
        ino: String(claimStat.ino),
        lost,
      });
    } catch {
      throw lockLost();
    }
    assertHeld();
    let lastHeartbeatAt = Date.now();
    guard.onActivity = () => {
      parent?.guard?.onActivity?.();
      checkHeartbeat();
      const now = Date.now();
      if (now - lastHeartbeatAt >= LOCK_HEARTBEAT_INTERVAL_MS) {
        lastHeartbeatAt = now;
        if (!owns(claim)) throw lockLost();
        try {
          const ts = new Date(now);
          fs.utimesSync(claim, ts, ts);
        } catch {
          throw lockLost();
        }
      }
    };
    return projectLockScope.run({ guard, assertHeld, deadline: parent?.deadline }, operation);
  }
  function finish(result) {
    assertHeld();
    return result;
  }
  function release() {
    guard.onActivity = null;
    activeLocalLockNames.delete(mine);
    try {
      heartbeatWorker?.postMessage({ op: 'unwatch', claim });
    } catch {
      // The worker may have exited.
    }
    for (const file of owned.keys()) {
      guard.mutate([file], (target) => {
        if (owns(file, target)) fs.rmSync(target, { force: true });
      });
    }
  }

  // HTTP callers keep their ticket and the parent lock. Only admission is retried,
  // never an operation that may already have created a folder or published a journal.
  async function waitAndRun(deadline) {
    try {
      const ticket = publish();
      let nextProbe = 0;
      while (blocked(ticket)) {
        const now = performance.now();
        if (now >= deadline) {
          throw Object.assign(new Error('Timed out waiting for the Studio project lock: ' + root), {
            statusCode: 423,
            code: 'PROJECT_LOCKED',
          });
        }
        if (now >= nextProbe) {
          probeLinuxClockTicks();
          nextProbe = now + 1000;
        }
        await delay(Math.min(20, deadline - now));
      }
      return finish(await enter());
    } finally {
      release();
    }
  }
  if (parent?.deadline !== undefined) return waitAndRun(parent.deadline);
  try {
    if (blocked(publish())) {
      probeLinuxClockTicks();
      throw Object.assign(new Error('Studio project is busy: ' + root), {
        statusCode: 423,
        code: 'PROJECT_BUSY',
      });
    }
    return finish(enter());
  } finally {
    release();
  }
}

function dispatchProjectRequest(req, operation) {
  return readJsonBody(req).then((body) =>
    projectLockScope.run({ deadline: performance.now() + LOCK_WAIT_TIMEOUT_MS }, operation, body),
  );
}

function catchProjectError(operation, onError) {
  try {
    const result = operation();
    return result instanceof Promise ? result.catch(onError) : result;
  } catch (error) {
    return onError(error);
  }
}

function transactionPath(root, relative) {
  return path.join(root, ...relative.split('/'));
}

function readTransaction(guard) {
  const file = path.join(guard.root, TRANSACTION_FILE);
  guard.verify(guard.root);
  const stat = lstat(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 16n * 1024n * 1024n)
    throw new Error('Invalid Studio transaction journal.');
  const tx = parseProjectObject(fs.readFileSync(file), TRANSACTION_FILE);
  if (
    tx.version !== 1 ||
    !STAGING_ENTRY.test(tx.staging) ||
    !tx.directories ||
    !Array.isArray(tx.createdDirs) ||
    !Array.isArray(tx.operations) ||
    tx.operations.length > MAX_PROJECT_FILES * 2 + 1 ||
    !['full-studio', 'runtime-only'].includes(tx.layout)
  )
    throw new Error('Invalid Studio transaction journal.');
  for (const [name, identity] of Object.entries(tx.directories)) {
    if (
      (name !== '' && name !== tx.staging && !normalizeRelativeEntryPath(name)) ||
      typeof identity?.id !== 'string' ||
      typeof identity.real !== 'string'
    ) {
      throw new Error('Invalid Studio transaction directory.');
    }
  }
  if (!Object.hasOwn(tx.directories, '') || !Object.hasOwn(tx.directories, tx.staging)) {
    throw new Error('Incomplete Studio transaction directory identities.');
  }
  if (
    tx.createdDirs.some(
      (name) => !normalizeRelativeEntryPath(name) || !Object.hasOwn(tx.directories, name),
    )
  ) {
    throw new Error('Invalid Studio transaction directory cleanup.');
  }
  for (const entry of tx.operations) {
    if (
      (entry.relative !== MANAGED_OUTPUTS_FILE && !normalizeRelativeEntryPath(entry.relative)) ||
      typeof entry.old !== 'string' ||
      typeof entry.next !== 'string' ||
      (entry.nextDigest !== undefined &&
        (!entry.next ||
          typeof entry.nextDigest !== 'string' ||
          !/^[a-f0-9]{64}$/.test(entry.nextDigest))) ||
      !Object.hasOwn(tx.directories, path.posix.dirname(entry.relative).replace(/^\.$/, ''))
    ) {
      throw new Error('Invalid Studio transaction operation.');
    }
  }
  if (
    tx.recasedDirs !== undefined &&
    (!Array.isArray(tx.recasedDirs) ||
      tx.recasedDirs.some(
        ({ relative, basename }) =>
          !normalizeRelativeEntryPath(relative) ||
          !Object.hasOwn(tx.directories, relative) ||
          typeof basename !== 'string' ||
          basename === path.posix.basename(relative) ||
          basename.toLowerCase() !== path.posix.basename(relative).toLowerCase(),
      ))
  ) {
    throw new Error('Invalid Studio transaction directory rename.');
  }
  return tx;
}

function recaseDirectory(guard, tx, index, rollback) {
  const { relative, basename } = tx.recasedDirs[index];
  const original = transactionPath(guard.root, relative);
  const parent = path.dirname(original);
  const staging = path.join(guard.root, tx.staging);
  const intermediate = path.join(staging, 'case-' + index);
  const renamed = path.join(parent, basename);
  guard.verify(parent);
  guard.verify(staging);
  const siblings = fs.readdirSync(parent);
  const candidates = [
    ...(siblings.includes(path.basename(original)) ? [original] : []),
    ...(siblings.includes(basename) ? [renamed] : []),
    ...(lstat(intermediate) ? [intermediate] : []),
  ];
  if (candidates.length !== 1) throw directoryChanged(original);
  const [current] = candidates;
  guard.verify(current, { id: tx.directories[relative].id });
  const destination = rollback ? original : renamed;
  if (current === destination) return;
  // An intermediate name forces the new directory entry even on case-insensitive volumes.
  if (current !== intermediate) {
    guard.mutate([current, intermediate], (from, to) => fs.renameSync(from, to));
    syncDirectory(guard, parent);
    syncDirectory(guard, staging);
  }
  guard.mutate([intermediate, destination], (from, to) => fs.renameSync(from, to));
  syncDirectory(guard, staging);
  syncDirectory(guard, parent);
}

function removeStaging(guard, staging) {
  guard.verify(staging);
  for (const name of fs.readdirSync(staging)) {
    if (!/^(?:new-\d+|old-\d+|journal)$/.test(name)) {
      throw new Error('Unexpected file in Studio staging directory: ' + name);
    }
    guard.mutate([path.join(staging, name)], (file) => fs.unlinkSync(file));
  }
  guard.verify(staging);
  guard.mutate([staging], (dir) => fs.rmdirSync(dir));
}

function finishTransaction(guard, staging) {
  guard.mutate([path.join(guard.root, TRANSACTION_FILE)], (file) => fs.unlinkSync(file));
  syncDirectory(guard, guard.root);
  try {
    removeStaging(guard, staging);
  } catch (error) {
    console.warn('Could not remove Studio staging directory ' + staging + ':', error.message);
  }
}

function removeCreatedDirectories(guard, dirs) {
  for (const relative of [...dirs].reverse()) {
    const dir = transactionPath(guard.root, relative);
    try {
      guard.removeEmptyDirectory(dir);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) {
        console.warn('Could not remove empty Studio directory ' + dir + ':', error.message);
      }
    }
  }
}

function recoverTransaction(guard) {
  const tx = readTransaction(guard);
  if (!tx) return;
  const { root } = guard;
  const staging = path.join(root, tx.staging);
  function verifyDirectory(relative) {
    if (relative) verifyDirectory(path.posix.dirname(relative).replace(/^\.$/, ''));
    const identity = Object.hasOwn(tx.directories, relative) && tx.directories[relative];
    if (!identity) throw new Error('Missing Studio transaction directory identity: ' + relative);
    guard.verify(transactionPath(root, relative), identity);
  }
  verifyDirectory(tx.staging);
  // Restore parent names before checking and rolling back file paths from the journal.
  for (let i = (tx.recasedDirs?.length ?? 0) - 1; i >= 0; i--) {
    recaseDirectory(guard, tx, i, true);
  }
  // Validate the entire rollback plan before touching any live path.
  for (const { relative } of tx.operations) {
    verifyDirectory(path.posix.dirname(relative).replace(/^\.$/, ''));
  }
  for (let i = tx.operations.length - 1; i >= 0; i--) {
    const { relative, old, next, nextDigest } = tx.operations[i];
    const dest = transactionPath(root, relative);
    const backup = path.join(staging, 'old-' + i);
    guard.verify(path.dirname(dest));
    guard.verify(staging);
    const backupStat = lstat(backup);
    const current = fileIdentity(lstat(dest));
    if (backupStat && fileIdentity(backupStat) !== old) {
      throw recoveryConflict(dest, new Error('The original file in staging was replaced.'));
    }
    // Identity makes recovery safe to retry, including case-only renames where
    // a destination can resolve to the already restored file on some volumes.
    if (next && current === next) {
      guard.mutate([dest], (file) => {
        try {
          if (!nextDigest) throw new Error('The transaction journal has no SHA-256 for this file.');
          if (digestRegularFile(file, next, relative) !== nextDigest) {
            throw new Error('The file contents changed after installation.');
          }
          if (fileIdentity(lstat(file)) !== next) {
            throw new Error('The file was replaced after installation.');
          }
        } catch (cause) {
          throw recoveryConflict(dest, cause);
        }
        fs.unlinkSync(file);
      });
    } else if (
      next &&
      current &&
      current !== old &&
      !lstat(path.join(staging, 'new-' + i)) &&
      !tx.operations.some(
        (entry) =>
          !entry.next &&
          entry.old === current &&
          entry.relative.toLowerCase() === relative.toLowerCase(),
      )
    ) {
      throw recoveryConflict(dest, new Error('The file was replaced after installation.'));
    }
    if (backupStat && current !== old) {
      try {
        guard.mutate([backup, dest], moveFileToVacantPath);
      } catch (cause) {
        if (cause.code === 'EEXIST') throw recoveryConflict(dest, cause);
        throw cause;
      }
    }
    syncDirectory(guard, path.dirname(dest));
  }
  syncDirectory(guard, staging);
  finishTransaction(guard, staging);
  removeCreatedDirectories(guard, tx.createdDirs);
}

function recoveryConflict(file, cause) {
  return Object.assign(
    new Error('Studio recovery conflict at ' + file + '. ' + cause.message, { cause }),
    { statusCode: 409, code: 'PROJECT_RECOVERY_CONFLICT' },
  );
}

function moveFileToVacantPath(from, to) {
  try {
    fs.linkSync(from, to);
  } catch (error) {
    if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EPERM'].includes(error.code)) throw error;
    // Some filesystems cannot hard-link. A rename there needs a last-moment lstat.
    if (lstat(to)) {
      throw Object.assign(new Error('An unexpected file already exists.'), { code: 'EEXIST' });
    }
    fs.renameSync(from, to);
    return;
  }
  fs.unlinkSync(from);
}

function removeAbandonedStaging(guard) {
  guard.verify(guard.root);
  for (const name of fs.readdirSync(guard.root)) {
    if (STAGING_ENTRY.test(name)) removeStaging(guard, path.join(guard.root, name));
  }
}

function absoluteProjectPath(trimmed) {
  const expanded = trimmed.startsWith('~') ? path.join(os.homedir(), trimmed.slice(1)) : trimmed;
  const absolute = path.resolve(expanded);
  // macOS exposes /tmp and /var as system aliases for their canonical locations.
  return process.platform === 'darwin' && /^\/(tmp|var)(\/|$)/.test(absolute)
    ? '/private' + absolute
    : absolute;
}

function withLocalProjectDirectory(rawDirPath, operation) {
  const trimmed = String(rawDirPath || '').trim();
  if (!trimmed) {
    throw Object.assign(new Error('Directory path must not be empty.'), {
      statusCode: 400,
      code: 'INVALID_DIR_PATH',
    });
  }
  const resolved = absoluteProjectPath(trimmed);
  const stat = lstat(resolved);
  if (!stat) {
    throw Object.assign(new Error(`Directory not found: ${resolved}`), {
      statusCode: 404,
      code: 'DIR_NOT_FOUND',
      dirPath: resolved,
    });
  }
  if (!stat.isDirectory() && !(stat.isSymbolicLink() && fs.statSync(resolved).isDirectory())) {
    throw Object.assign(new Error(`Path is not a directory: ${resolved}`), {
      statusCode: 400,
      code: 'NOT_A_DIRECTORY',
      dirPath: resolved,
    });
  }
  const realRoot = fs.realpathSync.native(resolved);
  const lockRoot = enclosingRuntimeProject(realRoot) ?? realRoot;
  const guard = createDirectoryGuard(lockRoot);
  function readProject() {
    guard.verify(realRoot);
    const opened = readLocalProjectDirectory(realRoot);
    guard.verify(realRoot);
    return opened;
  }
  return catchProjectError(
    () => {
      guard.verify(realRoot);
      return operation(realRoot, guard, readProject);
    },
    (error) => {
      error.dirPath = realRoot;
      throw error;
    },
  );
}

export function openLocalProjectDirectory(rawDirPath, { inspectOnly = false } = {}) {
  return withLocalProjectDirectory(rawDirPath, (realRoot, guard, readProject) => {
    const lockRoot = guard.root;
    if (inspectOnly) {
      const checkJournal = () => {
        guard.verify(lockRoot);
        if (lstat(path.join(lockRoot, TRANSACTION_FILE))) {
          throw Object.assign(new Error('Open the project to recover its incomplete save first.'), {
            statusCode: 409,
            code: 'INCOMPLETE_TX',
          });
        }
      };
      // Save As inspection must leave the target alone, including stale locks.
      checkJournal();
      try {
        return readProject();
      } finally {
        checkJournal();
      }
    }
    // An unmanaged Runtime source cannot be a save target. It can be read even
    // on read-only media without creating a lock file in the source.
    if (
      lockRoot === realRoot &&
      isRegularFileNoSymlink(path.join(realRoot, 'root.json')) &&
      !lstat(path.join(realRoot, TRANSACTION_FILE)) &&
      !lstat(path.join(realRoot, MANAGED_OUTPUTS_FILE)) &&
      !isInsideFullStudioWorkspace(realRoot)
    ) {
      return readProject();
    }
    return withProjectLock(guard, () => {
      recoverTransaction(guard);
      removeAbandonedStaging(guard);
      const opened = readProject();
      if (
        lockRoot === realRoot &&
        opened.detectedLayout === 'runtime-only' &&
        isRegisteredRuntimeExport(realRoot)
      ) {
        // The client commits this registration after activating its staged canvas.
        opened.runtimeDerivativeExport = true;
      }
      return opened;
    });
  });
}

function markRuntimeSource(rawDirPath, expectedRevision) {
  if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    throw Object.assign(new Error('Marking a Runtime source requires its opened revision.'), {
      statusCode: 400,
    });
  }
  return withLocalProjectDirectory(rawDirPath, (realRoot, guard, readProject) =>
    withProjectLock(guard, () => {
      recoverTransaction(guard);
      const opened = readProject();
      if (opened.detectedLayout !== 'runtime-only' || opened.revision !== expectedRevision) {
        throw Object.assign(new Error('The Runtime project changed on disk. Open it again.'), {
          statusCode: 409,
          code: 'DISK_CONFLICT',
        });
      }
      if (guard.root === realRoot && isRegisteredRuntimeExport(realRoot)) {
        guard.mutate(
          [path.join(realRoot, MANAGED_OUTPUTS_FILE), path.join(realRoot, RUNTIME_SOURCE_FILE)],
          (from, to) => fs.renameSync(from, to),
        );
        syncDirectory(guard, realRoot);
      }
      return { ok: true };
    }),
  );
}

function readLocalProjectDirectory(realRoot, readInstalledFile) {
  const hasStudioMeta = isRegularFileNoSymlink(path.join(realRoot, 'studio.meta.json'));
  const hasRuntimeRoot =
    isRealDirectoryNoSymlink(path.join(realRoot, 'runtime')) &&
    isRegularFileNoSymlink(path.join(realRoot, 'runtime', 'root.json'));
  const hasTopRoot = isRegularFileNoSymlink(path.join(realRoot, 'root.json'));

  const acc = { files: [], totalBytes: 0, latestMtimeMs: 0, readInstalledFile };
  let detectedLayout;

  if (hasRuntimeRoot && hasStudioMeta) {
    detectedLayout = 'full-studio';
    readRegularFileBounded(
      realRoot,
      path.join(realRoot, 'studio.meta.json'),
      'studio.meta.json',
      acc,
    );
    readFilesUnderDir(realRoot, path.join(realRoot, 'runtime'), 'runtime', acc);
  } else if (hasRuntimeRoot && !hasStudioMeta) {
    throw Object.assign(
      new Error(
        `Incomplete Full Studio project in "${realRoot}": found runtime/root.json but studio.meta.json is missing. Open "${path.join(realRoot, 'runtime')}" as a read-only Runtime source instead, or restore studio.meta.json.`,
      ),
      { statusCode: 400, code: 'INCOMPLETE_PROJECT' },
    );
  } else if (hasTopRoot) {
    detectedLayout = 'runtime-only';
    readFilesUnderDir(realRoot, realRoot, '', acc);
  } else {
    const hasProjectMarkers = [
      'studio.meta.json',
      'runtime/root.json',
      'root.json',
      MANAGED_OUTPUTS_FILE,
      RUNTIME_SOURCE_FILE,
      CREATION_FILE,
    ].some((name) => lstat(path.join(realRoot, name)));
    if (hasProjectMarkers) {
      throw Object.assign(new Error(`Incomplete or invalid Studio project in "${realRoot}".`), {
        statusCode: 400,
        code: 'INCOMPLETE_PROJECT',
      });
    }
    throw Object.assign(
      new Error(
        `No Brookesia UI project found in "${realRoot}". Expected either a Full Studio project (studio.meta.json + runtime/root.json) or a Brookesia JSON UI runtime directory (root.json).`,
      ),
      { statusCode: 400, code: 'NO_PROJECT_FOUND' },
    );
  }

  acc.files.sort((a, b) => a.path.localeCompare(b.path));
  const documentPaths =
    detectedLayout === 'full-studio'
      ? new Set(['studio.meta.json', 'runtime/root.json'])
      : new Set(['root.json']);
  validateProjectDocuments(
    detectedLayout,
    new Map(
      acc.files
        .filter(({ path: name }) => documentPaths.has(name))
        .map(({ path: name, base64 }) => [name, Buffer.from(base64, 'base64')]),
    ),
  );
  return {
    ok: true,
    dirPath: realRoot,
    dirName: path.basename(realRoot) || realRoot,
    detectedLayout,
    latestMtimeMs: Math.round(acc.latestMtimeMs),
    revision: projectRevision(realRoot, acc.files),
    fileCount: acc.files.length,
    entries: acc.files,
  };
}

export function getLocalProjectInfo(rawDirPath) {
  const project = openLocalProjectDirectory(rawDirPath, { inspectOnly: true });
  return {
    ok: true,
    dirPath: project.dirPath,
    latestMtimeMs: project.latestMtimeMs,
    files: project.entries.map(({ path: name, base64 }) => ({
      path: name,
      size: Buffer.byteLength(base64, 'base64'),
    })),
  };
}

export function startProjectFolderOpener(
  command,
  args,
  { waitForStartup = true, windowsHide = false } = {},
) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const child = spawn(command, args, { detached: true, windowsHide, stdio: 'ignore' });
    const finish = (error) => {
      if (settled) {
        if (error && waitForStartup) console.warn('Project folder opener failed:', error.message);
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.unref();
      if (error) reject(error);
      else resolve();
    };
    child.once('error', finish);
    child.once('exit', (code, signal) => {
      finish(
        waitForStartup && code !== 0
          ? new Error(
              `File manager exited with ${signal || `code ${code}`}. Copy the path to open it manually.`,
            )
          : undefined,
      );
    });
    child.once('spawn', () => {
      // Detect immediate launcher errors without waiting for the file manager window to close.
      if (waitForStartup) timer = setTimeout(() => finish(), 300);
      else finish();
    });
  });
}

export async function revealLocalProjectDirectory(rawDirPath) {
  // Keep folder access available when the project documents need repair.
  const dirPath = withLocalProjectDirectory(rawDirPath, (realRoot) => realRoot);
  if (process.platform === 'win32') {
    const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
    // Explorer can hand off to an existing process and exit with a nonzero code.
    await startProjectFolderOpener(explorer, [dirPath], { waitForStartup: false });
  } else {
    await startProjectFolderOpener(process.platform === 'darwin' ? 'open' : 'xdg-open', [dirPath]);
  }
  return { ok: true };
}

function listManagedOutputs(realRoot, layout) {
  const manifestPath = path.join(realRoot, MANAGED_OUTPUTS_FILE);
  const stat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!stat) return { files: [], derivativeExport: false, digest: '' };
  if (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES) {
    throw Object.assign(new Error('Invalid Studio managed file manifest.'), { statusCode: 400 });
  }
  const bytes = fs.readFileSync(manifestPath);
  const manifest = parseProjectObject(bytes, MANAGED_OUTPUTS_FILE);
  if (
    manifest.layout !== layout ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > MAX_PROJECT_FILES
  ) {
    throw Object.assign(new Error('Invalid Studio managed file manifest.'), { statusCode: 400 });
  }
  const files = manifest.files.filter(
    (relative) =>
      normalizeRelativeEntryPath(relative) &&
      (layout === 'full-studio'
        ? relative.startsWith('runtime/') || relative === 'studio.meta.json'
        : relative !== 'studio.meta.json' && !relative.startsWith('runtime/')),
  );
  return {
    files,
    derivativeExport: manifest.derivativeExport === true && files.includes('root.json'),
    digest: contentDigest(bytes),
  };
}

function importedManagedPaths(baseline) {
  const managed = new Set(['studio.meta.json', 'runtime/root.json']);
  function resolveReference(document, reference) {
    if (typeof reference !== 'string' || reference.startsWith('/')) return null;
    const relative = path.posix.normalize(path.posix.join(path.posix.dirname(document), reference));
    return relative.startsWith('runtime/') && baseline.has(relative) ? relative : null;
  }
  function addSources(asset, document) {
    const sources = asset?.type === 'imageSet' ? asset.images : asset?.fonts;
    if (asset?.type !== 'imageSet' && asset?.type !== 'fontSet') return;
    if (!Array.isArray(sources)) return;
    for (const source of sources) {
      const relative = resolveReference(document, source?.src);
      if (relative) managed.add(relative);
    }
  }
  function addAsset(relative) {
    managed.add(relative);
    if (!relative.toLowerCase().endsWith('.json')) return;
    try {
      addSources(JSON.parse(baseline.get(relative)), relative);
    } catch {
      // The manifest owns this file even if its asset contents cannot be parsed.
    }
  }
  const root = 'runtime/root.json';
  const manifest = JSON.parse(baseline.get(root));
  for (const scope of [manifest, ...(Array.isArray(manifest.variants) ? manifest.variants : [])]) {
    if (!Array.isArray(scope?.assets)) continue;
    for (const asset of scope.assets) {
      const relative = resolveReference(root, asset);
      if (relative) addAsset(relative);
      else addSources(asset, root);
    }
  }
  if (baseline.has('runtime/fontSet.json')) addAsset('runtime/fontSet.json');
  return managed;
}

function isRegisteredRuntimeExport(realRoot) {
  try {
    return listManagedOutputs(realRoot, 'runtime-only').derivativeExport;
  } catch (error) {
    // An invalid registration cannot authorize an export or prevent a project from being read.
    if (error.statusCode !== 400) throw error;
    return false;
  }
}

function runtimeExportTargetRequired(dir) {
  return Object.assign(
    new Error(
      'Runtime export requires a separate empty directory or a previously registered Runtime export target: ' +
        dir,
    ),
    { statusCode: 409, code: 'RUNTIME_SOURCE_PROTECTED' },
  );
}

function validateEntriesForLayout(layout, normalizedEntries) {
  const pathSet = new Set(normalizedEntries.map((e) => e.relPath));
  // Use case-insensitive collision checks so archives have the same meaning on all platforms.
  const portablePaths = new Set(normalizedEntries.map(({ relPath }) => portablePathKey(relPath)));
  if (
    portablePaths.size !== normalizedEntries.length ||
    [...portablePaths].some((rel) => {
      const parts = rel.split('/');
      return parts.slice(1).some((_, i) => portablePaths.has(parts.slice(0, i + 1).join('/')));
    })
  ) {
    throw Object.assign(new Error('Duplicate or conflicting project entry paths.'), {
      statusCode: 400,
    });
  }
  // Distinct files can still disagree about the spelling of a shared ancestor.
  const directorySpellings = new Map();
  for (const { relPath } of normalizedEntries) {
    for (let slash = relPath.indexOf('/'); slash !== -1; slash = relPath.indexOf('/', slash + 1)) {
      const directory = relPath.slice(0, slash);
      const folded = portablePathKey(directory);
      const previous = directorySpellings.get(folded);
      if (previous !== undefined && previous !== directory) {
        throw Object.assign(
          new Error(`Conflicting project directory casing: '${previous}' and '${directory}'.`),
          { statusCode: 400 },
        );
      }
      directorySpellings.set(folded, directory);
    }
  }
  if (layout === 'full-studio') {
    if (!pathSet.has('studio.meta.json') || !pathSet.has('runtime/root.json')) {
      throw Object.assign(
        new Error(
          'Full Studio save requires both studio.meta.json and runtime/root.json in entries.',
        ),
        { statusCode: 400 },
      );
    }
    for (const { relPath } of normalizedEntries) {
      if (relPath !== 'studio.meta.json' && !relPath.startsWith('runtime/')) {
        throw Object.assign(
          new Error(
            `Entry '${relPath}' is outside Full Studio layout (only studio.meta.json and runtime/** are permitted).`,
          ),
          { statusCode: 400 },
        );
      }
    }
  } else {
    if (!pathSet.has('root.json')) {
      throw Object.assign(new Error('Runtime export requires root.json in entries.'), {
        statusCode: 400,
      });
    }
    for (const { relPath } of normalizedEntries) {
      if (relPath === 'studio.meta.json' || relPath.startsWith('runtime/')) {
        throw Object.assign(
          new Error(
            `Entry '${relPath}' is not allowed in Runtime derivative export (strip studio.meta.json and runtime/ prefix).`,
          ),
          { statusCode: 400 },
        );
      }
    }
  }
}

function projectDirectoryExists(target) {
  return Object.assign(new Error('Project folder already exists: ' + target), {
    statusCode: 409,
    code: 'PROJECT_DIR_EXISTS',
  });
}

function creationOwner(stat, target) {
  return JSON.stringify([path.basename(target), fileIdentity(stat), String(stat.birthtimeNs)]);
}

function ownsCreation(dir, target, stat = lstat(dir)) {
  if (!stat?.isDirectory()) return false;
  const marker = path.join(dir, CREATION_FILE);
  const markerStat = lstat(marker);
  return Boolean(
    markerStat?.isFile() &&
    markerStat.size < 4096n &&
    fs.readFileSync(marker, 'utf8') === creationOwner(stat, target),
  );
}

function prepareExclusiveCreation(guard, target) {
  const { root } = guard;
  if (!ownsCreation(root, target)) throw projectDirectoryExists(target);
  const emptyDirectories = [];
  function checkEmpty(dir) {
    guard.verify(dir);
    for (const name of fs.readdirSync(dir)) {
      if (
        dir === root &&
        (name === CREATION_FILE || LOCK_ENTRY.test(name) || QUARANTINED_LOCK_ENTRY.test(name))
      )
        continue;
      const child = path.join(dir, name);
      if (!lstat(child)?.isDirectory()) throw projectDirectoryExists(target);
      checkEmpty(child);
      emptyDirectories.push(child);
    }
  }
  // Before a save journal is published, only empty output directories can remain.
  checkEmpty(root);
  for (const dir of emptyDirectories) guard.removeEmptyDirectory(dir);
}

function saveExclusiveProject(parentGuard, target, save) {
  return withProjectLock(parentGuard, () => {
    const temporary = path.join(parentGuard.root, '.studio-create-' + randomUUID());
    let stat = lstat(target);
    if (stat && !ownsCreation(target, target, stat)) throw projectDirectoryExists(target);
    if (!stat) {
      // Publish the ownership record together with the directory entry. A crash
      // can never leave an unmarked target indistinguishable from a user folder.
      parentGuard.mutate([temporary], (dir) => fs.mkdirSync(dir, { mode: 0o700 }));
      const stagingGuard = createDirectoryGuard(temporary);
      stat = lstat(temporary);
      stagingGuard.mutate([path.join(temporary, CREATION_FILE)], (file) =>
        writeDurable(file, creationOwner(stat, target)),
      );
      syncDirectory(stagingGuard, temporary);
      parentGuard.mutate([temporary, target], (from, to) => {
        if (lstat(to)) throw projectDirectoryExists(target);
        fs.renameSync(from, to);
      });
      syncDirectory(parentGuard, parentGuard.root);
    }
    return catchProjectError(() => save(stat, true), (error) => {
      // Without ownership, leave the creation marker for recovery under a new lock.
      if (error.code === 'PROJECT_LOCK_LOST') throw error;
      try {
        parentGuard.mutate([target, temporary], (from, to) => {
          if (
            fileIdentity(lstat(from)) === fileIdentity(stat) &&
            ownsCreation(from, target) &&
            fs.readdirSync(from).every((name) => name === CREATION_FILE)
          ) {
            fs.renameSync(from, to);
            fs.unlinkSync(path.join(to, CREATION_FILE));
            fs.rmdirSync(to);
          }
        });
      } catch (cleanupError) {
        console.warn('Could not remove new Studio directory ' + target + ':', cleanupError.message);
      }
      throw error;
    });
  });
}

/**
 * Save a Brookesia UI Studio project into a local directory with staged commit + rollback.
 *
 * - `layout: 'full-studio'`: writes `studio.meta.json` + `runtime/**`, prunes stale non-symlink
 *   files inside `runtime/` only, preserving `.git`, `CMakeLists.txt`, docs, etc.
 * - `layout: 'runtime-only'`: derivative export ONLY; refuses to write into any Full Studio root
 *   or `<FullStudio>/runtime` subtree, and NEVER deletes pre-existing unrelated files.
 * - `exclusiveCreate: true`: reserves a new subfolder and can retry its interrupted first save.
 * - `expectedRevision`: optimistic concurrency guard for existing projects.
 */
export function saveLocalProjectDirectory({
  dirPath,
  subfolderName = '',
  layout = 'full-studio',
  entries = [],
  createIfMissing = true,
  exclusiveCreate = false,
  expectedRevision = '',
}) {
  if (layout !== 'runtime-only' && layout !== 'full-studio') {
    throw Object.assign(new Error('Unknown project layout.'), { statusCode: 400 });
  }
  const cleanLayout = layout;
  const trimmed = String(dirPath || '').trim();
  if (!trimmed) {
    throw Object.assign(new Error('Target directory path must not be empty.'), { statusCode: 400 });
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw Object.assign(new Error('entries must be a non-empty array.'), { statusCode: 400 });
  }
  if (entries.length > MAX_PROJECT_FILES) {
    throw Object.assign(new Error(`Too many files (${entries.length} > ${MAX_PROJECT_FILES}).`), {
      statusCode: 400,
    });
  }

  // Validate all entries BEFORE touching the filesystem
  const normalizedEntries = [];
  let totalBytes = 0;
  for (const item of entries) {
    const relPath = normalizeRelativeEntryPath(item?.path);
    if (!relPath) {
      throw Object.assign(new Error(`Unsafe entry path: ${String(item?.path ?? '')}`), {
        statusCode: 400,
      });
    }
    const buf = Buffer.from(String(item?.base64 ?? ''), 'base64');
    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw Object.assign(
        new Error(`File '${relPath}' exceeds ${MAX_SINGLE_FILE_BYTES / (1024 * 1024)} MiB cap.`),
        { statusCode: 413 },
      );
    }
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_TOTAL_PROJECT_BYTES) {
      throw Object.assign(
        new Error(`Total project size exceeds ${MAX_TOTAL_PROJECT_BYTES / (1024 * 1024)} MiB cap.`),
        { statusCode: 413 },
      );
    }
    normalizedEntries.push({ relPath, buf });
  }
  validateEntriesForLayout(cleanLayout, normalizedEntries);
  validateProjectDocuments(
    cleanLayout,
    new Map(normalizedEntries.map(({ relPath, buf }) => [relPath, buf])),
  );
  if (!createIfMissing && (!expectedRevision || cleanLayout !== 'full-studio' || subfolderName)) {
    throw Object.assign(
      new Error('Bound saves require the Full Studio revision used to open the project.'),
      {
        statusCode: 409,
        code: 'DISK_CONFLICT',
      },
    );
  }

  const parent = absoluteProjectPath(trimmed);
  if ((subfolderName || exclusiveCreate) && !isSafePathSegment(subfolderName)) {
    throw Object.assign(new Error('Invalid project folder name.'), { statusCode: 400 });
  }
  const targetDir = subfolderName ? path.join(parent, subfolderName) : parent;
  const volume = path.parse(targetDir).root;
  const targetParts = path.relative(volume, targetDir).split(path.sep).filter(Boolean);
  const save = (originalTarget, creating = false) =>
    saveToProjectRoot({
      targetDir,
      volume,
      targetParts,
      originalTarget,
      realRoot: fs.realpathSync.native(targetDir),
      cleanLayout,
      expectedRevision,
      normalizedEntries,
      creating,
    });
  if (exclusiveCreate) {
    if (!lstat(targetDir) && isInsideFullStudioWorkspace(targetDir)) {
      throw Object.assign(new Error('Cannot create a project in a managed runtime directory.'), {
        statusCode: 409,
      });
    }
    const realParent = ensureSafeSubdirsNoSymlink(volume, targetParts.slice(0, -1), []);
    return saveExclusiveProject(createDirectoryGuard(realParent), targetDir, save);
  }
  const existingDir = ensureSafeSubdirsNoSymlink(volume, targetParts);
  const originalTarget = existingDir ? lstat(existingDir) : undefined;
  if (existingDir && !originalTarget?.isDirectory()) throw directoryChanged(targetDir);
  if (!existingDir && (!createIfMissing || expectedRevision)) {
    throw Object.assign(new Error(`Bound project directory no longer exists: ${targetDir}`), {
      statusCode: 404,
      code: 'PROJECT_DIR_MISSING',
    });
  }
  if (!existingDir && isInsideFullStudioWorkspace(targetDir)) {
    throw Object.assign(
      new Error(
        'Cannot write to a Full Studio project root or its managed runtime directory: ' + targetDir,
      ),
      { statusCode: 409 },
    );
  }

  if (!existingDir) ensureSafeSubdirsNoSymlink(volume, targetParts, []);
  return save(originalTarget);
}

export function saveDeltaLocalProjectDirectory({
  dirPath,
  expectedRevision,
  upsertEntries = [],
  deletePaths = [],
}) {
  if (typeof expectedRevision !== 'string' || !expectedRevision.trim()) {
    throw Object.assign(new Error('Delta save requires expectedRevision.'), {
      statusCode: 400,
      code: 'REVISION_REQUIRED',
    });
  }
  const invalidDelta = () =>
    Object.assign(new Error('Invalid or duplicate project delta entry.'), {
      statusCode: 400,
      code: 'INVALID_DELTA',
    });
  if (
    !Array.isArray(upsertEntries) ||
    !Array.isArray(deletePaths) ||
    upsertEntries.length > MAX_PROJECT_FILES ||
    deletePaths.length > MAX_PROJECT_FILES
  ) {
    throw invalidDelta();
  }

  // Reject the whole edit before merging. A map must not mask duplicate or malformed changes.
  const touched = new Set();
  const validatePath = (value) => {
    const relative = normalizeRelativeEntryPath(value);
    if (!relative || touched.has(relative.toLowerCase())) throw invalidDelta();
    touched.add(relative.toLowerCase());
  };
  for (const relative of deletePaths) validatePath(relative);
  for (const item of upsertEntries) {
    validatePath(item?.path);
    if (typeof item.base64 !== 'string') throw invalidDelta();
    if (item.base64.length > Math.ceil(MAX_SINGLE_FILE_BYTES / 3) * 4) {
      throw Object.assign(new Error('Delta entry exceeds the file size limit.'), { statusCode: 413 });
    }
    if (Buffer.from(item.base64, 'base64').toString('base64') !== item.base64) throw invalidDelta();
  }

  // Keep the read, merge and revision-checked save under one claim for both HTTP and direct calls.
  return withLocalProjectDirectory(dirPath, (realRoot, guard, readProject) =>
    withProjectLock(guard, () => {
      recoverTransaction(guard);
      removeAbandonedStaging(guard);
      const current = readProject();
      if (current.detectedLayout !== 'full-studio') {
        throw Object.assign(new Error('Delta save only supports Full Studio projects.'), {
          statusCode: 400,
          code: 'UNSUPPORTED_LAYOUT',
        });
      }
      if (current.revision !== expectedRevision) {
        throw Object.assign(
          new Error('Disk files changed outside this Studio tab since the project was last loaded.'),
          { statusCode: 409, code: 'DISK_CONFLICT', latestMtimeMs: current.latestMtimeMs },
        );
      }
      return saveLocalProjectDirectory({
        dirPath: realRoot,
        layout: 'full-studio',
        entries: [
          ...current.entries.filter((entry) => !touched.has(entry.path.toLowerCase())),
          ...upsertEntries,
        ],
        createIfMissing: false,
        expectedRevision,
      });
    }),
  );
}

function saveToProjectRoot({
  targetDir,
  volume,
  targetParts,
  originalTarget,
  realRoot,
  cleanLayout,
  expectedRevision,
  normalizedEntries,
  creating,
}) {
  const guard = createDirectoryGuard(realRoot);
  if (
    !ensureSafeSubdirsNoSymlink(volume, targetParts) ||
    fs.realpathSync.native(targetDir) !== realRoot ||
    (originalTarget && guard.verify(realRoot).id !== fileIdentity(originalTarget))
  ) {
    throw directoryChanged(targetDir);
  }
  if (
    cleanLayout === 'runtime-only' &&
    (lstat(path.join(realRoot, RUNTIME_SOURCE_FILE)) ||
      (lstat(path.join(realRoot, 'root.json')) &&
        !lstat(path.join(realRoot, TRANSACTION_FILE)) &&
        !lstat(path.join(realRoot, MANAGED_OUTPUTS_FILE))))
  ) {
    throw runtimeExportTargetRequired(realRoot);
  }
  return withProjectLock(guard, () => {
    recoverTransaction(guard);
    removeAbandonedStaging(guard);
    guard.verify(realRoot);
    if (creating) prepareExclusiveCreation(guard, targetDir);
    if (
      isInsideFullStudioWorkspace(realRoot) &&
      (cleanLayout === 'runtime-only' || !isFullStudioProjectRoot(realRoot))
    ) {
      throw Object.assign(
        new Error(
          'Cannot write to a Full Studio project root or its managed runtime directory: ' +
            realRoot,
        ),
        { statusCode: 409 },
      );
    }
    if (cleanLayout === 'full-studio' && isRegularFileNoSymlink(path.join(realRoot, 'root.json'))) {
      throw Object.assign(
        new Error('Refusing to write Full Studio into a Runtime-only directory: ' + realRoot),
        { statusCode: 409, code: 'RUNTIME_SOURCE_PROTECTED' },
      );
    }

    const managed = listManagedOutputs(realRoot, cleanLayout);
    if (
      cleanLayout === 'runtime-only' &&
      (lstat(path.join(realRoot, RUNTIME_SOURCE_FILE)) ||
        (!creating &&
          !managed.derivativeExport &&
          fs.readdirSync(realRoot).some(
            (name) =>
              !LOCK_ENTRY.test(name.replace(/\.ticket$/, '')) &&
              !QUARANTINED_LOCK_ENTRY.test(name),
          )))
    ) {
      throw runtimeExportTargetRequired(realRoot);
    }
    let baselineDigests;
    const imported = cleanLayout === 'full-studio' && !managed.digest;
    if (
      expectedRevision ||
      (cleanLayout === 'full-studio' ? isFullStudioProjectRoot(realRoot) : managed.derivativeExport)
    ) {
      let current;
      try {
        current = readLocalProjectDirectory(realRoot);
      } catch (error) {
        throw Object.assign(
          new Error('The target is no longer a readable Studio project.', {
            cause: error,
          }),
          { statusCode: 409, code: 'DISK_CONFLICT' },
        );
      }
      if (current.detectedLayout !== cleanLayout || current.revision !== expectedRevision) {
        throw Object.assign(
          new Error(
            'The target project already exists or changed on disk. Open it again before saving.',
          ),
          { statusCode: 409, code: 'DISK_CONFLICT' },
        );
      }
      const baseline = new Map(
        current.entries.map(({ path: name, base64 }) => [name, Buffer.from(base64, 'base64')]),
      );
      baselineDigests = new Map([...baseline].map(([name, bytes]) => [name, contentDigest(bytes)]));
      if (imported) managed.files = importedManagedPaths(baseline);
    }

    const retained = new Set(normalizedEntries.map(({ relPath }) => relPath));
    const retainedByFoldedPath = new Map(
      normalizedEntries.map(({ relPath }) => [relPath.toLowerCase(), relPath]),
    );
    const stagingName = '.studio-tmp-' + randomUUID();
    const staging = path.join(realRoot, stagingName);
    const directories = Object.create(null);
    const createdDirs = [];
    const managedParents = new Set();
    const requestedParents = new Set();
    const parentSpellings = new Map();
    directories[''] = guard.verify(realRoot);

    for (const relative of retained) {
      for (let dir = path.posix.dirname(relative); dir !== '.'; dir = path.posix.dirname(dir)) {
        requestedParents.add(dir);
      }
    }

    const relativeToRoot = (file) => path.relative(realRoot, file).split(path.sep).join('/');

    if (!baselineDigests) {
      // Creating a project into a directory without an existing project baseline must never
      // silently overwrite pre-existing user files at any target path (e.g. runtime/screens/*.json).
      const checkNewTargetCollision = (relative) => {
        let cursor = realRoot;
        const segments = relative.split('/');
        for (let i = 0; i < segments.length; i++) {
          const segment = segments[i];
          const isLeaf = i === segments.length - 1;
          const siblings = fs.readdirSync(cursor);
          const match =
            siblings.find((name) => name === segment) ??
            siblings.find((name) => portablePathKey(name) === portablePathKey(segment));
          if (!match) return;
          const existingPath = path.join(cursor, match);
          const st = lstat(existingPath);
          if (!st) return;
          if (isLeaf || !st.isDirectory()) {
            throw Object.assign(
              new Error(
                `Target directory already contains conflicting file or entry: ${relative}`,
              ),
              { statusCode: 409, code: 'DISK_CONFLICT' },
            );
          }
          cursor = existingPath;
        }
      };
      for (const { relPath } of normalizedEntries) {
        checkNewTargetCollision(relPath);
      }
      if (!managed.digest) {
        checkNewTargetCollision(MANAGED_OUTPUTS_FILE);
      }
    }

    function expectedDigest(file, stat, siblings) {
      const relative = relativeToRoot(file);
      if (relative === MANAGED_OUTPUTS_FILE) {
        if (Boolean(stat) !== Boolean(managed.digest)) throw diskFileChanged(relative);
        return managed.digest;
      }
      if (!baselineDigests) {
        if (stat) throw diskFileChanged(relative);
        return '';
      }
      const basename = path.basename(file);
      const actualName =
        stat && !siblings.includes(basename)
          ? siblings.find((name) => name.toLowerCase() === basename.toLowerCase())
          : basename;
      const baselinePath = path.posix.join(path.posix.dirname(relative), actualName ?? basename);
      const digest = baselineDigests.get(baselinePath);
      if (Boolean(stat) !== Boolean(digest)) throw diskFileChanged(relative);
      return digest ?? '';
    }

    function resolveDestination(relative, createParents) {
      let cursor = realRoot;
      let logicalParent = '';
      for (const segment of relative.split('/').slice(0, -1)) {
        logicalParent = logicalParent ? logicalParent + '/' + segment : segment;
        guard.verify(cursor);
        let dir = path.join(cursor, segment);
        const stat = lstat(dir);
        const siblings = fs.readdirSync(cursor);
        if (!siblings.includes(segment)) {
          const folded = segment.toLowerCase();
          const alternatives = siblings.filter((name) => {
            if (name.toLowerCase() !== folded) return false;
            const candidate = path.join(cursor, name);
            if (stat) return fileIdentity(lstat(candidate)) === fileIdentity(stat);
            const logicalAlternative = path.posix.join(path.posix.dirname(logicalParent), name);
            return (
              createParents &&
              !imported &&
              managedParents.has(candidate) &&
              !requestedParents.has(logicalAlternative)
            );
          });
          if (alternatives.length === 1) dir = path.join(cursor, alternatives[0]);
        }
        if (!lstat(dir)) {
          if (!createParents) return null;
          guard.mutate([dir], (target) => fs.mkdirSync(target));
          createdDirs.push(relativeToRoot(dir));
        }
        const name = relativeToRoot(dir);
        directories[name] = guard.verify(dir);
        if (createParents) {
          if (parentSpellings.has(name) && parentSpellings.get(name) !== segment) {
            throw Object.assign(new Error('Conflicting project directory casing: ' + relative), {
              statusCode: 400,
            });
          }
          parentSpellings.set(name, segment);
        } else {
          managedParents.add(dir);
        }
        cursor = dir;
      }
      return path.join(cursor, path.posix.basename(relative));
    }

    const stale = new Map();
    for (const relative of managed.files) {
      const file = resolveDestination(relative, false);
      if (!file || retained.has(relative)) continue;
      const physical = relativeToRoot(file);
      const siblings = fs.readdirSync(path.dirname(file));
      if (stale.has(physical) || !siblings.includes(path.basename(file))) continue;
      const stat = lstat(file);
      if (stat?.isFile()) {
        stale.set(physical, {
          id: fileIdentity(stat),
          digest: expectedDigest(file, stat, siblings),
          parentId: guard.verify(path.dirname(file)).id,
        });
      }
    }
    const writes = [
      ...normalizedEntries,
      {
        relPath: MANAGED_OUTPUTS_FILE,
        buf: JSON.stringify({
          layout: cleanLayout,
          files: normalizedEntries.map(({ relPath }) => relPath),
          ...(cleanLayout === 'runtime-only' ? { derivativeExport: true } : {}),
        }),
      },
    ];
    guard.mutate([staging], (target) => fs.mkdirSync(target, { mode: 0o700 }));
    directories[stagingName] = guard.verify(staging);
    let journalPublished = false;
    let journalRetired = false;
    try {
      const operations = [...stale].map(([relative, { id, digest }]) => ({
        relative,
        old: id,
        digest,
        next: '',
      }));
      const physicalPaths = new Map();
      for (const { relPath, buf } of writes) {
        const dest = resolveDestination(relPath, true);
        const relative = relativeToRoot(dest);
        physicalPaths.set(relPath, relative);
        const stat = lstat(dest);
        if (stat && !stat.isFile()) {
          throw Object.assign(
            new Error('Refusing to replace a linked or non-regular file: ' + dest),
            { statusCode: 409 },
          );
        }
        let old = fileIdentity(stat) || '';
        const siblings = fs.readdirSync(path.dirname(dest));
        const digest = expectedDigest(dest, stat, siblings);
        // On a case-insensitive volume a new spelling can resolve to the file
        // already scheduled for pruning. On a case-sensitive volume both can exist.
        if (old) {
          const parentDir = path.dirname(dest);
          const parent = guard.verify(parentDir);
          const basename = path.basename(dest);
          const exactSpelling = siblings.includes(basename);
          const prior = [...stale].find(
            ([name, identity]) =>
              name.toLowerCase() === relative.toLowerCase() &&
              identity.id === old &&
              identity.parentId === parent.id &&
              (path.posix.basename(name) === basename || !exactSpelling),
          );
          if (prior) old = '';
        }
        const temp = path.join(staging, 'new-' + operations.length);
        guard.mutate([temp], (file) => writeDurable(file, buf));
        operations.push({
          relative,
          old,
          digest,
          next: fileIdentity(lstat(temp)),
          nextDigest: contentDigest(buf),
        });
      }

      const journal = path.join(staging, 'journal');
      const recasedDirs = [...parentSpellings]
        .filter(([relative, basename]) => path.posix.basename(relative) !== basename)
        .map(([relative, basename]) => ({ relative, basename }))
        .sort((a, b) => b.relative.length - a.relative.length);
      const tx = {
        version: 1,
        layout: cleanLayout,
        staging: stagingName,
        directories,
        createdDirs,
        operations,
        recasedDirs,
      };
      guard.mutate([journal], (file) => writeDurable(file, JSON.stringify(tx)));
      for (const relative of Object.keys(directories)) {
        syncDirectory(guard, transactionPath(realRoot, relative));
      }
      guard.mutate([journal, path.join(realRoot, TRANSACTION_FILE)], (from, to) =>
        fs.renameSync(from, to),
      );
      journalPublished = true;
      syncDirectory(guard, realRoot);
      syncDirectory(guard, staging);

      for (const [i, { relative, old, digest, next }] of operations.entries()) {
        const dest = transactionPath(realRoot, relative);
        guard.verify(path.dirname(dest));
        if ((fileIdentity(lstat(dest)) || '') !== old) {
          throw diskFileChanged(relative);
        }
        if (old) {
          guard.mutate([dest, path.join(staging, 'old-' + i)], (from, to) => {
            fs.renameSync(from, to);
            if (digestRegularFile(to, old, relative) !== digest) throw diskFileChanged(relative);
          });
          syncDirectory(guard, staging);
          syncDirectory(guard, path.dirname(dest));
        }
        if (next) {
          try {
            guard.mutate([path.join(staging, 'new-' + i), dest], moveFileToVacantPath);
          } catch (cause) {
            if (cause.code === 'EEXIST') throw recoveryConflict(dest, cause);
            throw cause;
          }
          syncDirectory(guard, staging);
          syncDirectory(guard, path.dirname(dest));
        }
      }

      for (let i = 0; i < recasedDirs.length; i++) recaseDirectory(guard, tx, i, false);
      const installed = new Map(
        writes.map(({ relPath }, i) => [relPath, operations[stale.size + i]]),
      );
      const scanned = new Map();
      const readInstalledFile = (relative) => {
        const expected = installed.get(relative);
        if (!expected) return undefined;
        const { next, nextDigest } = expected;
        const dest = transactionPath(realRoot, relative);
        try {
          return guard.mutate([dest], (file) => {
            const stamp = installedFileStamp(lstat(file));
            const bytes = readFileWithIdentity(file, next, relative);
            if (
              !stamp ||
              contentDigest(bytes) !== nextDigest ||
              installedFileStamp(lstat(file)) !== stamp
            ) {
              throw diskFileChanged(relative);
            }
            scanned.set(relative, stamp);
            return bytes;
          });
        } catch (cause) {
          throw recoveryConflict(dest, cause);
        }
      };
      const verifyInstalledFiles = () => {
        // The managed manifest is excluded from the revision. Check it and any installed
        // paths skipped by the walk, then detect changes to files read earlier in the scan.
        for (const relative of installed.keys()) {
          if (!scanned.has(relative)) readInstalledFile(relative);
        }
        for (const [relative, stamp] of scanned) {
          const dest = transactionPath(realRoot, relative);
          try {
            guard.verify(path.dirname(dest));
            if (installedFileStamp(lstat(dest)) !== stamp) throw diskFileChanged(relative);
          } catch (cause) {
            throw recoveryConflict(dest, cause);
          }
        }
      };
      let saved;
      try {
        saved = readLocalProjectDirectory(realRoot, readInstalledFile);
      } catch (error) {
        if (error.code !== 'PROJECT_RECOVERY_CONFLICT') verifyInstalledFiles();
        throw error;
      }
      verifyInstalledFiles();
      finishTransaction(guard, staging);
      journalRetired = true;
      if (creating) {
        guard.mutate([path.join(realRoot, CREATION_FILE)], (file) => fs.unlinkSync(file));
        syncDirectory(guard, realRoot);
      }
      const recasedParents = new Set();
      for (const old of stale.keys()) {
        const replacement = retainedByFoldedPath.get(old.toLowerCase());
        if (!replacement) continue;
        let oldParent = path.posix.dirname(old);
        let newParent = path.posix.dirname(physicalPaths.get(replacement));
        while (oldParent !== newParent) {
          recasedParents.add(oldParent);
          oldParent = path.posix.dirname(oldParent);
          newParent = path.posix.dirname(newParent);
        }
      }
      removeCreatedDirectories(
        guard,
        [...recasedParents].sort((a, b) => a.length - b.length),
      );
      return {
        ok: true,
        dirPath: saved.dirPath,
        dirName: saved.dirName,
        layout: cleanLayout,
        fileCount: normalizedEntries.length,
        auxiliaryFiles: [MANAGED_OUTPUTS_FILE],
        savedAt: Date.now(),
        latestMtimeMs: saved.latestMtimeMs,
        revision: saved.revision,
      };
    } catch (error) {
      if (journalPublished && !journalRetired) {
        // A conflicting external file and the rollback data must remain available for recovery.
        if (error.code === 'PROJECT_RECOVERY_CONFLICT') throw error;
        try {
          recoverTransaction(guard);
        } catch (rollbackError) {
          throw Object.assign(
            new AggregateError(
              [error, rollbackError],
              'Project rollback failed. ' + rollbackError.message + ' Recovery files: ' + staging,
              { cause: error },
            ),
            {
              statusCode: 409,
              code:
                rollbackError.code === 'PROJECT_RECOVERY_CONFLICT'
                  ? rollbackError.code
                  : 'PROJECT_RECOVERY_REQUIRED',
            },
          );
        }
      } else if (!journalPublished) {
        try {
          removeStaging(guard, staging);
        } catch (cleanupError) {
          console.warn(
            'Could not remove Studio staging directory ' + staging + ':',
            cleanupError.message,
          );
        }
        removeCreatedDirectories(guard, createdDirs);
      }
      throw error;
    }
  });
}

function pickDirectoryNative({ title = 'Select Brookesia UI Project Folder', defaultPath = '' }) {
  return new Promise((resolve) => {
    const safeTitle = String(title || 'Select Folder')
      .replaceAll(String.fromCharCode(0), ' ')
      .replace(/[\r\n]+/g, ' ')
      .trim();
    const fallbackDir =
      defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir();

    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || 'C:\\Windows';
      const psExe = path.join(
        systemRoot,
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe',
      );
      const psScript = [
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
        'Add-Type -AssemblyName System.Windows.Forms',
        '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$dlg.Description = $env:STUDIO_PICKER_TITLE',
        'if ($env:STUDIO_PICKER_INIT -and (Test-Path -LiteralPath $env:STUDIO_PICKER_INIT)) { $dlg.SelectedPath = $env:STUDIO_PICKER_INIT }',
        '$dlg.ShowNewFolderButton = $true',
        '$top = New-Object System.Windows.Forms.Form',
        '$top.TopMost = $true',
        '$res = $dlg.ShowDialog($top)',
        '$top.Dispose()',
        'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }',
      ].join('; ');
      execFile(
        psExe,
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
        {
          windowsHide: true,
          timeout: 120000,
          env: {
            ...process.env,
            STUDIO_PICKER_TITLE: safeTitle,
            STUDIO_PICKER_INIT: fallbackDir,
          },
        },
        (err, stdout) => {
          if (err) {
            resolve({
              ok: false,
              nativePickerUnavailable: true,
              error: err.message || 'Native folder picker unavailable',
            });
            return;
          }
          const picked = String(stdout || '').trim();
          if (!picked) {
            resolve({ ok: true, cancelled: true });
            return;
          }
          resolve({ ok: true, path: picked, name: path.basename(picked) || picked });
        },
      );
      return;
    }

    if (process.platform === 'darwin') {
      const script =
        'on run argv\nreturn POSIX path of (choose folder with prompt (item 1 of argv))\nend run';
      execFile('osascript', ['-e', script, safeTitle], { timeout: 120000 }, (err, stdout) => {
        if (err) {
          if (/User canceled|-128/i.test(String(err.stderr || err.message))) {
            resolve({ ok: true, cancelled: true });
            return;
          }
          resolve({
            ok: false,
            nativePickerUnavailable: true,
            error: err.message || 'osascript folder picker unavailable',
          });
          return;
        }
        const picked = String(stdout || '')
          .trim()
          .replace(/\/+$/, '');
        if (!picked) {
          resolve({ ok: true, cancelled: true });
          return;
        }
        resolve({ ok: true, path: picked, name: path.basename(picked) || picked });
      });
      return;
    }

    // Linux: try zenity, then kdialog
    execFile(
      'zenity',
      ['--file-selection', '--directory', `--title=${safeTitle}`, `--filename=${fallbackDir}/`],
      { timeout: 120000 },
      (err, stdout) => {
        if (!err) {
          const picked = String(stdout || '').trim();
          resolve(
            picked
              ? { ok: true, path: picked, name: path.basename(picked) || picked }
              : { ok: true, cancelled: true },
          );
          return;
        }
        if (err.code === 1) {
          resolve({ ok: true, cancelled: true });
          return;
        }
        execFile(
          'kdialog',
          ['--getexistingdirectory', fallbackDir, '--title', safeTitle],
          { timeout: 120000 },
          (kErr, kOut) => {
            if (!kErr) {
              const picked = String(kOut || '').trim();
              resolve(
                picked
                  ? { ok: true, path: picked, name: path.basename(picked) || picked }
                  : { ok: true, cancelled: true },
              );
              return;
            }
            if (kErr.code === 1) {
              resolve({ ok: true, cancelled: true });
              return;
            }
            resolve({
              ok: false,
              nativePickerUnavailable: true,
              error: 'Neither zenity nor kdialog is available on this Linux host.',
            });
          },
        );
      },
    );
  });
}

function classifyProjectDir(dirAbs) {
  if (!dirAbs || !isRealDirectoryNoSymlink(dirAbs)) return null;
  if (isFullStudioProjectRoot(dirAbs)) return 'full-studio';
  if (isRegularFileNoSymlink(path.join(dirAbs, 'root.json'))) return 'runtime-only';
  // A process can stop while a manifest is staged. Keep --project pointing at
  // this directory so the normal open endpoint can recover it under the lock.
  const realRoot = fs.realpathSync.native(dirAbs);
  try {
    const enclosingRoot = enclosingRuntimeProject(realRoot);
    if (
      enclosingRoot &&
      readTransaction(createDirectoryGuard(enclosingRoot))?.layout === 'full-studio'
    ) {
      return 'runtime-only';
    }
    return readTransaction(createDirectoryGuard(realRoot))?.layout ?? null;
  } catch {
    return null;
  }
}

function readManifestResourceDir(appRoot, sourceRoot) {
  for (const full of [
    path.join(sourceRoot, 'manifest.json'),
    path.join(appRoot, 'manifest.json'),
  ]) {
    if (!isRegularFileNoSymlink(full)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      const resDir = parsed?.runtime?.resource_dir;
      if (typeof resDir === 'string' && resDir.trim()) {
        return path.resolve(path.dirname(full), resDir.trim());
      }
    } catch {
      // ignore invalid manifest
    }
  }
  return '';
}

function detectInsideAppRoot(appRoot, sourceRoot = path.join(appRoot, 'src')) {
  // 1. Prefer Full Studio workspace subdirs
  for (const rel of ['ui-studio', 'studio', 'design', 'ui']) {
    const candidate = path.join(appRoot, rel);
    if (classifyProjectDir(candidate) === 'full-studio') {
      return {
        startupProjectDir: candidate,
        startupProjectKind: 'full-studio',
        appProjectRoot: appRoot,
        defaultRootDir: appRoot,
      };
    }
  }

  // 2. Check Toolkit manifest `runtime.resource_dir` (e.g. `src/res`)
  const manifestResDir = readManifestResourceDir(appRoot, sourceRoot);
  if (manifestResDir) {
    const kind = classifyProjectDir(manifestResDir);
    if (kind) {
      return {
        startupProjectDir: manifestResDir,
        startupProjectKind: kind,
        appProjectRoot: appRoot,
        defaultRootDir: appRoot,
      };
    }
  }

  // 3. Common Runtime resource subdirs (including Toolkit's `js-gui` template `src/res`)
  for (const candidate of [
    path.join(sourceRoot, 'res'),
    ...['res/ui', 'res', 'ui', 'package/res', 'assets/ui'].map((rel) => path.join(appRoot, rel)),
  ]) {
    const kind = classifyProjectDir(candidate);
    if (kind) {
      return {
        startupProjectDir: candidate,
        startupProjectKind: kind,
        appProjectRoot: appRoot,
        defaultRootDir: appRoot,
      };
    }
  }

  return {
    startupProjectDir: '',
    startupProjectKind: '',
    appProjectRoot: appRoot,
    defaultRootDir: appRoot,
  };
}

function looksLikeBrookesiaAppDir(dirAbs) {
  const markers = [
    'brookesia.config.ts',
    'brookesia.config.mjs',
    'brookesia.config.cjs',
    '.brookesiarc',
    '.brookesiarc.json',
    'brookesia.config.js',
    'brookesia.config.json',
    'brookesia.json',
    'app.json',
    'src/manifest.json',
    'manifest.json',
    'CMakeLists.txt',
    'package/res',
  ];
  return markers.some((rel) => fs.existsSync(path.join(dirAbs, rel)));
}

/**
 * Inspect an explicit `--project` path or a Toolkit app working directory to find
 * the UI Studio project (or target Brookesia app root about to be converted to C).
 */
export function detectAppProjectContext(
  cwd = process.cwd(),
  explicitProjectDir = '',
  appSourceRoot,
) {
  const defaultFallbackRoot = path.join(os.homedir(), 'BrookesiaProjects');
  if (explicitProjectDir && String(explicitProjectDir).trim()) {
    const resolved = path.resolve(String(explicitProjectDir).trim());
    if (!fs.existsSync(resolved)) {
      throw new Error(`Explicit UI Studio --project directory not found: ${resolved}`);
    }
    if (!isRealDirectoryNoSymlink(resolved)) {
      throw new Error(`Explicit UI Studio --project path is not a real directory: ${resolved}`);
    }
    const directKind = classifyProjectDir(resolved);
    if (directKind) {
      return {
        startupProjectDir: resolved,
        startupProjectKind: directKind,
        appProjectRoot: path.dirname(resolved),
        defaultRootDir: path.dirname(resolved),
      };
    }
    return detectInsideAppRoot(resolved, appSourceRoot);
  }

  const resolvedCwd = path.resolve(cwd);
  const directKind = classifyProjectDir(resolvedCwd);
  if (directKind) {
    return {
      startupProjectDir: resolvedCwd,
      startupProjectKind: directKind,
      appProjectRoot: resolvedCwd,
      defaultRootDir: path.dirname(resolvedCwd),
    };
  }

  if (looksLikeBrookesiaAppDir(resolvedCwd)) {
    return detectInsideAppRoot(resolvedCwd, appSourceRoot);
  }

  return {
    startupProjectDir: '',
    startupProjectKind: '',
    appProjectRoot: '',
    defaultRootDir: defaultFallbackRoot,
  };
}

export function createStudioWorkspaceFsHandler({
  allowLocalFs = false,
  defaultRootDir,
  startupProjectDir = '',
  startupProjectKind = '',
  appProjectRoot = '',
  selectionStoreDir = path.join(os.homedir(), '.brookesia', 'studio-workspaces'),
} = {}) {
  const effectiveDefaultRootDir =
    defaultRootDir && String(defaultRootDir).trim()
      ? path.resolve(String(defaultRootDir).trim())
      : path.join(os.homedir(), 'BrookesiaProjects');
  const selectionKey = createHash('sha256')
    .update(JSON.stringify([effectiveDefaultRootDir, startupProjectDir, appProjectRoot]))
    .digest('hex');
  const selectionFile = path.join(selectionStoreDir, `${selectionKey}.json`);

  function readSelection(file = selectionFile) {
    try {
      const { dirPath, updatedAt } = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof dirPath === 'string') {
        return {
          dirPath,
          updatedAt: Number.isSafeInteger(updatedAt) && updatedAt > 0 ? updatedAt : 0,
        };
      }
    } catch (err) {
      if (err.code !== 'ENOENT')
        console.warn('Could not read Studio workspace selection:', err.message);
      return undefined;
    }
  }

  function handleHttpRequest(req, res) {
    let urlObj;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      return false;
    }
    if (!urlObj.pathname.startsWith('/__studio_fs/')) {
      return false;
    }

    if (!allowLocalFs) {
      sendJson(res, 403, {
        ok: false,
        error: 'Local project directory API is only available when UI Studio runs on loopback.',
      });
      return true;
    }

    if (!isSameOriginLoopbackRequest(req)) {
      sendJson(res, 403, {
        ok: false,
        error: 'Forbidden: local project directory API only accepts same-origin loopback requests.',
      });
      return true;
    }

    if (urlObj.pathname === '/__studio_fs/status' && req.method === 'GET') {
      const selection = readSelection();
      sendJson(res, 200, {
        ok: true,
        available: true,
        platform: process.platform,
        defaultRootDir: effectiveDefaultRootDir,
        ...(startupProjectDir ? { startupProjectDir, startupProjectKind } : {}),
        ...(appProjectRoot ? { appProjectRoot } : {}),
        selectedWorkspacePath: selection?.dirPath,
        selectedWorkspaceUpdatedAt: selection?.updatedAt,
        nativePickerAvailable:
          process.platform === 'win32' ||
          process.platform === 'darwin' ||
          process.platform === 'linux',
      });
      return true;
    }

    if (urlObj.pathname === '/__studio_fs/workspace-selection' && req.method === 'POST') {
      void dispatchProjectRequest(
        req,
        ({ dirPath, updatedAt }) => {
          if (typeof dirPath !== 'string' || (dirPath && !path.isAbsolute(dirPath))) {
            throw Object.assign(new Error('Expected an absolute workspace path.'), {
              statusCode: 400,
            });
          }
          if (updatedAt !== undefined && (!Number.isSafeInteger(updatedAt) || updatedAt <= 0)) {
            throw Object.assign(new Error('Expected a valid workspace selection timestamp.'), {
              statusCode: 400,
            });
          }
          fs.mkdirSync(selectionStoreDir, { recursive: true, mode: 0o700 });
          const guard = createDirectoryGuard(fs.realpathSync.native(selectionStoreDir));
          return withProjectLock(guard, () => {
            const file = path.join(guard.root, `${selectionKey}.json`);
            const previous = guard.mutate([file], readSelection);
            if (updatedAt !== undefined && previous && updatedAt <= previous.updatedAt) return;
            const selection = {
              dirPath,
              updatedAt:
                updatedAt ??
                Math.min(
                  Number.MAX_SAFE_INTEGER,
                  Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
                ),
            };
            const temporary = path.join(guard.root, `.${selectionKey}-${randomUUID()}.tmp`);
            guard.mutate([temporary, file], (from, to) => {
              try {
                fs.writeFileSync(from, JSON.stringify(selection), { mode: 0o600, flag: 'wx' });
                fs.renameSync(from, to);
              } finally {
                fs.rmSync(from, { force: true });
              }
            });
          });
        },
      )
        .then(() => sendJson(res, 200, { ok: true }))
        .catch((err) =>
          sendJson(res, err.statusCode || 500, { ok: false, code: err.code, error: err.message }),
        );
      return true;
    }

    if (urlObj.pathname === '/__studio_fs/pick-directory' && req.method === 'POST') {
      void readJsonBody(req)
        .then((body) =>
          pickDirectoryNative({
            title: typeof body?.title === 'string' ? body.title : undefined,
            defaultPath:
              typeof body?.defaultPath === 'string' && body.defaultPath.trim()
                ? body.defaultPath
                : effectiveDefaultRootDir,
          }),
        )
        .then((result) => sendJson(res, 200, result))
        .catch((err) =>
          sendJson(res, err?.statusCode || 500, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    if (
      (urlObj.pathname === '/__studio_fs/open' ||
        urlObj.pathname === '/__studio_fs/mark-runtime-source') &&
      req.method === 'POST'
    ) {
      void dispatchProjectRequest(req, (body) =>
        urlObj.pathname === '/__studio_fs/open'
          ? openLocalProjectDirectory(body?.dirPath, { inspectOnly: body?.inspectOnly === true })
          : markRuntimeSource(body?.dirPath, body?.expectedRevision),
      )
        .then((result) => sendJson(res, 200, result))
        .catch((err) =>
          sendJson(res, err?.statusCode || 500, {
            ok: false,
            ...(err?.dirPath ? { dirPath: err.dirPath } : {}),
            code: err?.code || 'PROJECT_OPEN_FAILED',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    if (
      (urlObj.pathname === '/__studio_fs/project-info' ||
        urlObj.pathname === '/__studio_fs/reveal-directory') &&
      req.method === 'POST'
    ) {
      void readJsonBody(req)
        .then((body) =>
          urlObj.pathname === '/__studio_fs/project-info'
            ? getLocalProjectInfo(body?.dirPath)
            : revealLocalProjectDirectory(body?.dirPath),
        )
        .then((result) => sendJson(res, 200, result))
        .catch((error) =>
          sendJson(res, error?.statusCode || 500, { ok: false, error: error.message }),
        );
      return true;
    }

    if (urlObj.pathname === '/__studio_fs/save' && req.method === 'POST') {
      void dispatchProjectRequest(
        req,
        (body) =>
          saveLocalProjectDirectory({
            dirPath: body?.dirPath,
            subfolderName: body?.subfolderName,
            layout: body?.layout,
            entries: body?.entries,
            createIfMissing: body?.createIfMissing !== false,
            exclusiveCreate: body?.exclusiveCreate === true,
            expectedRevision:
              typeof body?.expectedRevision === 'string' ? body.expectedRevision : '',
          }),
      )
        .then((result) => sendJson(res, 200, result))
        .catch((err) =>
          sendJson(res, err?.statusCode || 500, {
            ok: false,
            ...(err?.code ? { code: err.code } : {}),
            ...(err?.latestMtimeMs ? { latestMtimeMs: err.latestMtimeMs } : {}),
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    if (urlObj.pathname === '/__studio_fs/save-delta' && req.method === 'POST') {
      void dispatchProjectRequest(
        req,
        (body) =>
          saveDeltaLocalProjectDirectory({
            dirPath: body?.dirPath,
            expectedRevision:
              typeof body?.expectedRevision === 'string' ? body.expectedRevision : '',
            upsertEntries: body?.upsertEntries,
            deletePaths: body?.deletePaths,
          }),
      )
        .then((result) => sendJson(res, 200, result))
        .catch((err) =>
          sendJson(res, err?.statusCode || 500, {
            ok: false,
            ...(err?.code ? { code: err.code } : {}),
            ...(err?.latestMtimeMs ? { latestMtimeMs: err.latestMtimeMs } : {}),
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    }

    sendJson(res, 404, { ok: false, error: 'Unknown /__studio_fs endpoint.' });
    return true;
  }

  return { handleHttpRequest };
}
