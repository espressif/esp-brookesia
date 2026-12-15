import { tr } from '../i18n/index.ts';
import { base64ToUint8Array, uint8ArrayToBase64 } from './bundle-ops.ts';
import {
  archiveEntriesToBundle,
  bundleToArchiveEntries,
  type ArchiveEntry,
  type ArchiveExportLayout,
} from './package-archive.ts';
import type { JsonUiPackageBundle, StudioSidecarMeta } from './types.ts';

const LINKED_DIR_STORAGE_KEY = 'brookesia_ui_studio_linked_dir_v1';
const WORKSPACE_SELECTION_PREFIX = 'brookesia_ui_studio_workspace_selection_v2:';

export function sameLocalDirectory(left: string, right: string, platform?: string): boolean {
  function normalize(value: string) {
    const pathname = platform === 'win32' ? value.replace(/\\/g, '/').toLowerCase() : value;
    const parts: string[] = [];
    for (const part of pathname.split('/')) {
      if (part === '.') continue;
      if (part === '..' && parts.length > 1 && parts.at(-1) !== '..') parts.pop();
      else parts.push(part);
    }
    return parts.join('/').replace(/\/+$/, '');
  }
  return normalize(left) === normalize(right);
}

export interface LinkedLocalDirectory {
  dirPath: string;
  dirName: string;
  layout: 'full-studio';
  savedAt: number;
}

export interface LocalFsServerStatus {
  available: boolean;
  platform?: string;
  defaultRootDir?: string;
  startupProjectDir?: string;
  startupProjectKind?: 'full-studio' | 'runtime-only' | '';
  selectedWorkspacePath?: string;
  selectedWorkspaceUpdatedAt?: number;
  appProjectRoot?: string;
  nativePickerAvailable?: boolean;
}

function loadLinkedLocalDirectory(): LinkedLocalDirectory | null {
  try {
    const raw = window.localStorage.getItem(LINKED_DIR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LinkedLocalDirectory>;
    if (typeof parsed.dirPath !== 'string' || !parsed.dirPath.trim()) return null;
    // Only Full Studio project directories are editable auto-save workspaces;
    // Runtime directories are read-only imports or derivative export outputs.
    if (parsed.layout && parsed.layout !== 'full-studio') return null;
    return {
      dirPath: parsed.dirPath.trim(),
      dirName:
        typeof parsed.dirName === 'string' && parsed.dirName.trim()
          ? parsed.dirName.trim()
          : parsed.dirPath.trim(),
      layout: 'full-studio',
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function workspaceSelectionKey(status: LocalFsServerStatus): string {
  return (
    WORKSPACE_SELECTION_PREFIX +
    JSON.stringify([status.appProjectRoot || '', status.startupProjectDir || ''])
  );
}

function readWorkspaceSelection(
  status: LocalFsServerStatus,
): { dirPath: string; updatedAt: number } | undefined {
  try {
    const raw = window.localStorage.getItem(workspaceSelectionKey(status));
    if (raw === null) return undefined;
    if (!raw.startsWith('{')) return { dirPath: raw, updatedAt: 0 };
    const { dirPath, updatedAt } = JSON.parse(raw);
    if (
      typeof dirPath === 'string' &&
      typeof updatedAt === 'number' &&
      Number.isSafeInteger(updatedAt) &&
      updatedAt > 0
    ) {
      return { dirPath, updatedAt };
    }
  } catch {
    // Browser storage can be unavailable.
  }
}

export function resolveStartupWorkspacePath(status: LocalFsServerStatus): string {
  const selection = readWorkspaceSelection(status);
  if (
    selection &&
    (status.selectedWorkspacePath === undefined ||
      selection.updatedAt > (status.selectedWorkspaceUpdatedAt ?? 0))
  ) {
    return selection.dirPath;
  }
  if (status.selectedWorkspacePath !== undefined) return status.selectedWorkspacePath;
  try {
    const storage = window.localStorage;
    if (!status.appProjectRoot && !status.startupProjectDir) {
      return (
        (storage.getItem('brookesia_ui_studio_cli_startup_applied_v1') === ''
          ? storage.getItem('brookesia_ui_studio_workspace_selection_v1')
          : null) ??
        loadLinkedLocalDirectory()?.dirPath ??
        ''
      );
    }
  } catch {
    // The explicit startup path is available even when browser storage is blocked.
  }
  return status.startupProjectDir || '';
}

export function persistWorkspaceSelection(status: LocalFsServerStatus, dirPath: string): number {
  const previous = readWorkspaceSelection(status);
  const updatedAt = Math.max(
    Date.now(),
    (previous?.updatedAt ?? 0) + 1,
    (status.selectedWorkspaceUpdatedAt ?? 0) + 1,
  );
  try {
    window.localStorage.setItem(
      workspaceSelectionKey(status),
      JSON.stringify({ dirPath, updatedAt }),
    );
  } catch {
    // Browser storage can be unavailable.
  }
  return updatedAt;
}

function apiUrl(suffix: string): string {
  return new URL(suffix.replace(/^\/+/, ''), window.location.origin + '/').href;
}

export async function probeLocalFsServer(): Promise<LocalFsServerStatus> {
  try {
    const res = await fetch(apiUrl('/__studio_fs/status'), { method: 'GET' });
    if (!res.ok) return { available: false };
    const data = (await res.json()) as Partial<LocalFsServerStatus> & { ok?: boolean };
    return {
      available: Boolean(data.ok && data.available),
      platform: data.platform,
      defaultRootDir: data.defaultRootDir,
      startupProjectDir: data.startupProjectDir,
      startupProjectKind: data.startupProjectKind,
      selectedWorkspacePath: data.selectedWorkspacePath,
      selectedWorkspaceUpdatedAt: data.selectedWorkspaceUpdatedAt,
      appProjectRoot: data.appProjectRoot,
      nativePickerAvailable: data.nativePickerAvailable,
    };
  } catch {
    return { available: false };
  }
}

export async function rememberLocalWorkspaceViaServer(
  dirPath: string,
  updatedAt: number,
): Promise<void> {
  const res = await fetch(apiUrl('/__studio_fs/workspace-selection'), {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirPath, updatedAt }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function pickLocalDirectoryViaServer(opts?: {
  title?: string;
  defaultPath?: string;
}): Promise<
  | { ok: true; cancelled?: boolean; path?: string; name?: string }
  | { ok: false; nativePickerUnavailable?: boolean; error: string }
> {
  try {
    const res = await fetch(apiUrl('/__studio_fs/pick-directory'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      cancelled?: boolean;
      path?: string;
      name?: string;
      nativePickerUnavailable?: boolean;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        nativePickerUnavailable: data.nativePickerUnavailable,
        error: data.error || `HTTP ${res.status}`,
      };
    }
    return { ok: true, cancelled: data.cancelled, path: data.path, name: data.name };
  } catch (err) {
    return {
      ok: false,
      nativePickerUnavailable: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function openLocalProjectViaServer(
  dirPath: string,
  { inspectOnly = false } = {},
): Promise<{
  dirPath: string;
  dirName: string;
  detectedLayout: ArchiveExportLayout;
  latestMtimeMs: number;
  revision: string;
  runtimeDerivativeExport: boolean;
  bundle: JsonUiPackageBundle;
  meta?: StudioSidecarMeta;
  warnings: string[];
}> {
  const res = await fetch(apiUrl('/__studio_fs/open'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirPath, inspectOnly }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    code?: string;
    dirPath?: string;
    dirName?: string;
    detectedLayout?: ArchiveExportLayout;
    latestMtimeMs?: number;
    revision?: string;
    runtimeDerivativeExport?: boolean;
    entries?: Array<{ path: string; base64: string }>;
  };
  if (!res.ok || !data.ok || !Array.isArray(data.entries) || !data.revision) {
    throw Object.assign(
      new Error(
        data.error || tr(`无法打开本地目录 (${res.status})`, `Failed to open local directory (${res.status})`),
      ),
      {
      dirPath: data.dirPath,
      code: data.code,
      status: res.status,
    });
  }
  const archiveEntries: ArchiveEntry[] = data.entries.map((item) => ({
    path: item.path,
    data: base64ToUint8Array(item.base64),
  }));
  const imported = archiveEntriesToBundle(archiveEntries);
  return {
    dirPath: data.dirPath || dirPath,
    dirName: data.dirName || dirPath,
    detectedLayout: data.detectedLayout === 'runtime-only' ? 'runtime-only' : 'full-studio',
    latestMtimeMs: typeof data.latestMtimeMs === 'number' ? data.latestMtimeMs : 0,
    revision: data.revision,
    runtimeDerivativeExport: data.runtimeDerivativeExport === true,
    bundle: imported.bundle,
    meta: imported.studioMeta,
    warnings: [],
  };
}

export async function markRuntimeSourceViaServer(dirPath: string, expectedRevision: string) {
  const res = await fetch(apiUrl('/__studio_fs/mark-runtime-source'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirPath, expectedRevision }),
  });
  const data = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export interface LocalProjectInfo {
  dirPath: string;
  latestMtimeMs: number;
  files: Array<{ path: string; size: number }>;
}

export async function getLocalProjectInfoViaServer(dirPath: string): Promise<LocalProjectInfo> {
  const response = await fetch(apiUrl('/__studio_fs/project-info'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirPath }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(
      result.error ||
        tr(`无法读取工程文件 (${response.status})`, `Failed to read project files (${response.status})`),
    );
  }
  return result as LocalProjectInfo;
}

export async function revealLocalProjectViaServer(dirPath: string): Promise<void> {
  const response = await fetch(apiUrl('/__studio_fs/reveal-directory'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dirPath }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(
      result.error ||
        tr(`无法打开文件夹 (${response.status})`, `Failed to reveal folder (${response.status})`),
    );
  }
}

export async function inspectLocalProjectForSave(dirPath: string) {
  try {
    const existing = await openLocalProjectViaServer(dirPath, { inspectOnly: true });
    return { existing, dirPath: existing.dirPath };
  } catch (error) {
    const failure = error as { code?: string; status?: number; dirPath?: string };
    if (
      !(failure?.status === 404 && failure.code === 'DIR_NOT_FOUND') &&
      !(failure?.status === 400 && failure.code === 'NO_PROJECT_FOUND')
    ) {
      throw error;
    }
    return { existing: undefined, dirPath: failure.dirPath ?? dirPath };
  }
}

function sameUint8Array(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export type LocalProjectSnapshot = {
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
  projectName?: string;
};

export type ProjectDelta = {
  upsertEntries: Array<{ path: string; base64: string }>;
  deletePaths: string[];
};

const baseArchives = new WeakMap<LocalProjectSnapshot, ArchiveEntry[]>();

function snapshotEntries(snapshot: LocalProjectSnapshot) {
  const { bundle, meta, projectName } = snapshot;
  return bundleToArchiveEntries(
    bundle,
    projectName === undefined ? meta : { ...meta, projectName },
    'full-studio',
  );
}

export function prepareProjectDelta(
  base: LocalProjectSnapshot,
  next: LocalProjectSnapshot,
  inFlight?: ProjectDelta,
): ProjectDelta {
  let entries = baseArchives.get(base);
  if (!entries) {
    entries = snapshotEntries(base);
    baseArchives.set(base, entries);
  }
  const remaining = new Map(entries.map((e) => [e.path.toLowerCase(), e.path]));
  const unchanged = new Map(entries.map((e) => [e.path.toLowerCase(), e]));
  // Include paths touched by the unacknowledged save, even if this edit reverts them.
  // The delta is then valid against either the confirmed or the in-flight snapshot.
  if (inFlight) {
    for (const path of [...inFlight.deletePaths, ...inFlight.upsertEntries.map((e) => e.path)]) {
      remaining.set(path.toLowerCase(), path);
      unchanged.delete(path.toLowerCase());
    }
  }
  const upsertEntries: ProjectDelta['upsertEntries'] = [];
  for (const entry of snapshotEntries(next)) {
    const key = entry.path.toLowerCase();
    remaining.delete(key);
    const prev = unchanged.get(key);
    if (!prev || prev.path !== entry.path || !sameUint8Array(prev.data, entry.data)) {
      upsertEntries.push({ path: entry.path, base64: uint8ArrayToBase64(entry.data) });
    }
  }
  return { upsertEntries, deletePaths: [...remaining.values()] };
}

type SaveResponse = {
  status: number;
  data: {
    ok?: boolean;
    error?: string;
    code?: string;
    latestMtimeMs?: number;
    revision?: string;
    dirPath?: string;
    dirName?: string;
    layout?: ArchiveExportLayout;
    fileCount?: number;
    auxiliaryFiles?: string[];
    savedAt?: number;
  };
};

function savedProject(
  { status, data }: SaveResponse,
  dirPath: string,
  layout: ArchiveExportLayout,
  keepaliveUsed = false,
) {
  if (status < 200 || status >= 300 || !data.ok || (layout === 'full-studio' && !data.revision)) {
    throw Object.assign(
      new Error(
        data.error || tr(`写入本地目录失败 (${status})`, `Failed to write to local directory (${status})`),
      ),
      { statusCode: status, code: data.code, latestMtimeMs: data.latestMtimeMs },
    );
  }
  const savedAt = data.latestMtimeMs ?? data.savedAt ?? Date.now();
  return {
    dirPath: data.dirPath || dirPath,
    dirName: data.dirName || dirPath,
    layout: data.layout ?? layout,
    fileCount: data.fileCount ?? 0,
    auxiliaryFiles: data.auxiliaryFiles ?? [],
    savedAt,
    latestMtimeMs: savedAt,
    revision: data.revision || '',
    keepaliveUsed,
  };
}

async function postSave(
  endpoint: string,
  request: { dirPath: string },
  layout: ArchiveExportLayout,
  keepalive: boolean,
) {
  const body = JSON.stringify(request);
  const keepaliveUsed = keepalive && new TextEncoder().encode(body).byteLength <= 60 * 1024;
  const res = await fetch(apiUrl(endpoint), {
    method: 'POST',
    keepalive: keepaliveUsed,
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  return savedProject(
    { status: res.status, data: await res.json() },
    request.dirPath,
    layout,
    keepaliveUsed,
  );
}

let saveRegistration: ServiceWorkerRegistration | undefined;

export async function startLocalSaveWorker() {
  try {
    // No page control or fetch interception. Some browsers deny even reading serviceWorker.
    saveRegistration = await navigator.serviceWorker?.register('/studio-save-worker.js', {
      scope: '/__studio_fs/',
    });
  } catch {
    saveRegistration = undefined;
  }
}

export function submitProjectDelta(
  dirPath: string,
  expectedRevision: string,
  delta: ProjectDelta,
  previous?: MessagePort,
): { saved: Promise<ReturnType<typeof savedProject>>; receipt?: MessagePort } {
  const request = { dirPath, expectedRevision, ...delta };
  const worker = saveRegistration?.active;
  if (!worker || worker.state === 'redundant') {
    if (previous) throw new Error('The background save worker stopped during a write.');
    return { saved: postSave('/__studio_fs/save-delta', request, 'full-studio', true) };
  }

  // Pass the preceding revision directly between worker jobs. It must not depend on a
  // continuation in a tab which may have closed or been put into the back/forward cache.
  const reply = new MessageChannel();
  const receipt = new MessageChannel();
  try {
    worker.postMessage({ type: 'save-delta', request }, [
      reply.port2,
      receipt.port2,
      ...(previous ? [previous] : []),
    ]);
  } catch (error) {
    reply.port1.close();
    receipt.port1.close();
    if (previous) throw error;
    return { saved: postSave('/__studio_fs/save-delta', request, 'full-studio', true) };
  }
  const saved = new Promise<SaveResponse>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reply.port1.close();
      reject(new Error('Timed out waiting for background save.'));
    }, 60000);
    reply.port1.onmessage = ({ data }) => {
      window.clearTimeout(timeout);
      reply.port1.close();
      resolve(data);
    };
  }).then((response) => savedProject(response, dirPath, 'full-studio'));
  return { saved, receipt: receipt.port1 };
}

export async function saveLocalProjectViaServer(opts: {
  dirPath: string;
  subfolderName?: string;
  layout?: ArchiveExportLayout;
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
  createIfMissing?: boolean;
  exclusiveCreate?: boolean;
  expectedRevision?: string;
  keepalive?: boolean;
  baseSnapshot?: LocalProjectSnapshot | null;
}) {
  const layout = opts.layout === 'runtime-only' ? 'runtime-only' : 'full-studio';
  if (
    opts.keepalive &&
    layout === 'full-studio' &&
    opts.expectedRevision &&
    opts.baseSnapshot &&
    opts.createIfMissing === false
  ) {
    const delta = prepareProjectDelta(opts.baseSnapshot, opts);
    return submitProjectDelta(opts.dirPath, opts.expectedRevision, delta).saved;
  }
  const request = {
    dirPath: opts.dirPath,
    subfolderName: opts.subfolderName || '',
    layout,
    entries: bundleToArchiveEntries(opts.bundle, opts.meta, layout).map((entry) => ({
      path: entry.path,
      base64: uint8ArrayToBase64(entry.data),
    })),
    createIfMissing: opts.createIfMissing !== false,
    exclusiveCreate: opts.exclusiveCreate === true,
    expectedRevision: opts.expectedRevision,
  };
  return postSave('/__studio_fs/save', request, layout, opts.keepalive === true);
}
