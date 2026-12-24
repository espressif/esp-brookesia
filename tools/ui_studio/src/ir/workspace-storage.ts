import { tr } from '../i18n/index.ts';
import { base64ToUint8Array, uint8ArrayToBase64 } from './bundle-ops.ts';
import type { JsonUiPackageBundle, StudioSidecarMeta } from './types.ts';

const WORKSPACE_STORAGE_KEY = 'brookesia_ui_studio_workspace_v1';
const LEGACY_LINKED_SNAPSHOT_PREFIX = 'brookesia_ui_studio_disk_snapshot_v1:';
const LINKED_SNAPSHOT_PREFIX = 'brookesia_ui_studio_disk_snapshot_v2:';
const LINKED_RECOVERY_PREFIX = 'brookesia_ui_studio_disk_recovery_v1:';
const BACKUP_STORAGE_KEY = 'brookesia_ui_studio_backup_v1';
// Generate this per document. A duplicated tab can inherit sessionStorage.
let editorSessionId: string | undefined;

export interface SavedWorkspaceSnapshot {
  version: 1;
  projectName: string;
  activeScreenId: string;
  savedAt: number;
  linkedDirPath?: string;
  baseDiskRevision?: string;
  pendingDiskChanges?: boolean;
  runtimeSource?: string;
  files: Record<string, unknown>;
  binaryAssets?: Record<string, string>;
  meta: StudioSidecarMeta;
}

export interface HydratedWorkspace {
  recoveryKey?: string;
  /** Exact raw storage payload read from localStorage, used as stable discard identity. */
  snapshotRaw?: string;
  /** Binary asset keys skipped during decode due to corrupted base64 data. */
  skippedBinaryAssets?: string[];
  projectName: string;
  activeScreenId: string;
  savedAt: number;
  linkedDirPath?: string;
  baseDiskRevision?: string;
  pendingDiskChanges?: boolean;
  runtimeSource?: string;
  bundle: JsonUiPackageBundle;
  meta: StudioSidecarMeta;
}

type SnapshotDiskContext = {
  appProjectRoot?: string;
  linkedDirPath?: string;
  baseDiskRevision?: string;
  pendingDiskChanges?: boolean;
  runtimeSource?: string | null;
};

function encodeSnapshot(
  projectName: string,
  bundle: JsonUiPackageBundle,
  meta: StudioSidecarMeta,
  activeScreenId: string,
  diskContext?: SnapshotDiskContext,
): SavedWorkspaceSnapshot {
  const encodedBin: Record<string, string> = {};
  if (bundle.binaryAssets) {
    for (const [k, v] of Object.entries(bundle.binaryAssets)) {
      encodedBin[k] = typeof v === 'string' ? v : uint8ArrayToBase64(v);
    }
  }
  return {
    version: 1,
    projectName: projectName.trim() || tr('未命名工程', 'Untitled Project'),
    activeScreenId,
    savedAt: Date.now(),
    ...(diskContext?.linkedDirPath ? { linkedDirPath: diskContext.linkedDirPath } : {}),
    ...(diskContext?.baseDiskRevision ? { baseDiskRevision: diskContext.baseDiskRevision } : {}),
    pendingDiskChanges: diskContext?.pendingDiskChanges,
    ...(diskContext?.runtimeSource ? { runtimeSource: diskContext.runtimeSource } : {}),
    files: bundle.files,
    ...(Object.keys(encodedBin).length > 0 ? { binaryAssets: encodedBin } : {}),
    meta: { ...meta, projectName: projectName.trim() || tr('未命名工程', 'Untitled Project') },
  };
}

function decodeSnapshot(raw: string | null): HydratedWorkspace | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SavedWorkspaceSnapshot>;
    if (
      parsed.version !== 1 ||
      !parsed.files ||
      typeof parsed.files !== 'object' ||
      !parsed.meta ||
      !parsed.meta.canvasResolution
    ) {
      return null;
    }
    let binaryAssets: Record<string, Uint8Array> | undefined;
    const skippedBinaryAssets: string[] = [];
    if (parsed.binaryAssets && typeof parsed.binaryAssets === 'object' && !Array.isArray(parsed.binaryAssets)) {
      const decoded: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(parsed.binaryAssets)) {
        try {
          if (typeof v !== 'string') throw new Error('Non-string binary asset payload');
          decoded[k] = base64ToUint8Array(v);
        } catch (err) {
          skippedBinaryAssets.push(k);
          console.warn(`[UI Studio] Skipped corrupted binary asset "${k}" in recovery snapshot:`, err);
        }
      }
      if (Object.keys(decoded).length > 0) binaryAssets = decoded;
    }
    const savedAt =
      typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0;
    return {
      snapshotRaw: raw,
      ...(skippedBinaryAssets.length > 0 ? { skippedBinaryAssets } : {}),
      projectName: parsed.projectName || parsed.meta.projectName || tr('未命名工程', 'Untitled Project'),
      activeScreenId: parsed.activeScreenId || '',
      savedAt,
      ...(typeof parsed.linkedDirPath === 'string' && parsed.linkedDirPath.trim()
        ? { linkedDirPath: parsed.linkedDirPath.trim() }
        : {}),
      ...(typeof parsed.baseDiskRevision === 'string'
        ? { baseDiskRevision: parsed.baseDiskRevision }
        : {}),
      ...(typeof parsed.runtimeSource === 'string' ? { runtimeSource: parsed.runtimeSource } : {}),
      pendingDiskChanges: parsed.pendingDiskChanges,
      bundle: {
        files: parsed.files,
        ...(binaryAssets ? { binaryAssets } : {}),
      },
      meta: parsed.meta,
    };
  } catch {
    return null;
  }
}

function workspaceStorageKey(appProjectRoot?: string): string {
  return appProjectRoot ? WORKSPACE_STORAGE_KEY + ':' + appProjectRoot : WORKSPACE_STORAGE_KEY;
}

export function loadSavedWorkspace(appProjectRoot?: string): HydratedWorkspace | null {
  try {
    const storage = window.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(LINKED_SNAPSHOT_PREFIX)) storage.removeItem(key);
    }
    return decodeSnapshot(storage.getItem(workspaceStorageKey(appProjectRoot)));
  } catch {
    return null;
  }
}

function recoveryDirectoryPrefix(dirPath: string): string {
  return LINKED_RECOVERY_PREFIX + JSON.stringify(dirPath) + ':';
}

export function loadLinkedWorkspaceRecoveries(dirPath: string): HydratedWorkspace[] {
  try {
    const storage = window.localStorage;
    const prefix = recoveryDirectoryPrefix(dirPath);
    const keys = [LEGACY_LINKED_SNAPSHOT_PREFIX + dirPath];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    return keys
      .flatMap((recoveryKey) => {
        const snap = decodeSnapshot(storage.getItem(recoveryKey));
        return snap?.linkedDirPath === dirPath && snap.pendingDiskChanges !== false
          ? [{ ...snap, recoveryKey }]
          : [];
      })
      .sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function discardLinkedWorkspaceSnapshot(backup: HydratedWorkspace): void {
  if (!backup.recoveryKey) return;
  const storage = window.localStorage;
  const currentRaw = storage.getItem(backup.recoveryKey);
  if (currentRaw === null) return;
  if (backup.snapshotRaw !== undefined) {
    if (currentRaw === backup.snapshotRaw) {
      storage.removeItem(backup.recoveryKey);
    }
    return;
  }
  const current = decodeSnapshot(currentRaw);
  if (current && current.savedAt === backup.savedAt) {
    storage.removeItem(backup.recoveryKey);
  }
}

export function saveWorkspaceSnapshot(
  projectName: string,
  bundle: JsonUiPackageBundle,
  meta: StudioSidecarMeta,
  activeScreenId: string,
  diskContext?: SnapshotDiskContext,
): { ok: boolean; savedAt: number; recoveryKey?: string } {
  try {
    const storage = window.localStorage;
    const dirPath = diskContext?.linkedDirPath;
    if (!dirPath) {
      const snap = encodeSnapshot(projectName, bundle, meta, activeScreenId, diskContext);
      storage.setItem(workspaceStorageKey(diskContext?.appProjectRoot), JSON.stringify(snap));
      return { ok: true, savedAt: snap.savedAt };
    }
    storage.removeItem(LINKED_SNAPSHOT_PREFIX + dirPath);
    const prefix = recoveryDirectoryPrefix(dirPath);
    if (diskContext.pendingDiskChanges === false) {
      if (editorSessionId) storage.removeItem(prefix + editorSessionId);
      return { ok: true, savedAt: Date.now() };
    }
    const recoveryKey = prefix + (editorSessionId ??= crypto.randomUUID());
    const snap = encodeSnapshot(projectName, bundle, meta, activeScreenId, diskContext);
    storage.setItem(recoveryKey, JSON.stringify(snap));
    return { ok: true, savedAt: snap.savedAt, recoveryKey };
  } catch {
    return { ok: false, savedAt: Date.now() };
  }
}

export function savePreSwitchBackup(
  projectName: string,
  bundle: JsonUiPackageBundle,
  meta: StudioSidecarMeta,
  activeScreenId: string,
  runtimeSource?: string | null,
): { ok: boolean; error?: string } {
  if (
    Object.keys(bundle.files).length === 0 &&
    Object.keys(bundle.binaryAssets ?? {}).length === 0
  ) {
    return { ok: true };
  }
  try {
    const storage = typeof window === 'undefined' ? undefined : window.localStorage;
    if (!storage) return { ok: true };
    const snap = encodeSnapshot(projectName, bundle, meta, activeScreenId, { runtimeSource });
    storage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(snap));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function loadPreSwitchBackup(): HydratedWorkspace | null {
  try {
    return decodeSnapshot(window.localStorage.getItem(BACKUP_STORAGE_KEY));
  } catch {
    return null;
  }
}
