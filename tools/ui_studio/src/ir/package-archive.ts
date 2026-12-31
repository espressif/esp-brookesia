import { tr } from '../i18n/index.ts';
import {
  EXPORT_TARGET_BOARD_IDS,
  type ExportTargetBoardId,
  type JsonUiPackageBundle,
  type StudioSidecarMeta,
} from './types.ts';
import {
  base64ToUint8Array,
  buildAutoFontSetForBundle,
  mergeMissingBuiltinFonts,
} from './bundle-ops.ts';

export interface ArchiveEntry {
  path: string;
  data: Uint8Array;
}

export type ArchiveExportLayout = 'full-studio' | 'runtime-only';

export function sanitizeArchiveSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildExportArchiveFileName(
  layout: ArchiveExportLayout,
  projectName: string | undefined,
  fallbackScreenId: string | undefined,
): string {
  const slug =
    sanitizeArchiveSlug(projectName ?? '') ||
    sanitizeArchiveSlug(fallbackScreenId ?? '') ||
    'project';
  return layout === 'runtime-only'
    ? `brookesia-json-ui-v011-${slug}.zip`
    : `brookesia-studio-project-${slug}.zip`;
}

const textEncoder = new TextEncoder();
const fatalTextDecoder = new TextDecoder('utf-8', { fatal: true });
// A leading U+FEFF is part of a file name. JSON content may still have a BOM.
const fileNameDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export const MAX_ZIP_ENTRY_COUNT = 500;
export const MAX_ZIP_SINGLE_ENTRY_BYTES = 16 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_HEADER_OVERHEAD_BYTES = 2 * 1024 * 1024;
export const MAX_ARCHIVE_INPUT_BYTES = MAX_ZIP_TOTAL_BYTES + MAX_ZIP_HEADER_OVERHEAD_BYTES;
const MAX_ZIP_RAW_CD_ENTRIES = MAX_ZIP_ENTRY_COUNT * 4;
export const MIN_CANVAS_RESOLUTION_PX = 120;
export const MAX_CANVAS_RESOLUTION_PX = 2048;
export const MIN_CANVAS_DENSITY = 0.25;
export const MAX_CANVAS_DENSITY = 8;
const MAX_ZIP32_UINT16 = 0xffff;
const MAX_ZIP32_UINT32 = 0xffffffff;

// These are file names, not relative references inside JSON. Resolving a
// parent segment could silently alias another entry, including root.json.
function normalizeEntryPath(raw: string, allowDirectory = false): string {
  const path = raw.replace(/\\/g, '/');
  const name = allowDirectory && path.endsWith('/') ? path.slice(0, -1) : path;
  if (name.split('/').some((part) =>
    !part || /[\x00-\x1f\uD800-\uDFFF<>:"|?*]|[. ]$/u.test(part) ||
    /^(?:CON|CONIN\$|CONOUT\$|CLOCK\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(part)
  )) {
    throw new Error(tr(`无效的工程文件路径：${raw}`, `Invalid package file path: ${raw}`));
  }
  return path;
}

class PackagePaths {
  private readonly seen = new Set<string>();

  add(raw: string, directoryMode: 'ignore' | 'emit' | 'reject' = 'reject'): string {
    const path = normalizeEntryPath(raw, directoryMode !== 'reject');
    // Compare portable spellings without changing names referenced by JSON.
    const key = path.normalize('NFC').toLowerCase().normalize('NFC');
    // Readers skip directory records, which older writers may repeat.
    // Keep one marker so a file occupying that directory still conflicts.
    if (this.seen.has(key) && !(directoryMode === 'ignore' && key.endsWith('/'))) {
      throw new Error(tr(`工程文件路径重复：${path}`, `Duplicate package file path: ${path}`));
    }
    this.seen.add(key);
    return path;
  }

  assertNoFileParents(): void {
    // Sort on a segment boundary so "img-old" cannot separate "img" from
    // "img/a". A file with descendants must then precede one of them.
    // This keeps one key per entry even for very deep ZIP paths.
    const keys = Array.from(this.seen, (key) => key.endsWith('/') ? key : key + '/').sort();
    for (let i = 1; i < keys.length; i++) {
      const parent = keys[i - 1];
      if (!keys[i].startsWith(parent)) continue;
      const conflict = parent.slice(0, -1);
      if (this.seen.has(conflict)) {
        throw new Error(tr(
          `文件与目录路径冲突：${conflict}`,
          `Conflicting file and directory paths: ${conflict}`,
        ));
      }
    }
  }
}

/** Validate the full file set before exporting or replacing the current MEMFS project. */
export function checkedBundleEntries(bundle: JsonUiPackageBundle, generatedFiles: readonly string[] = []) {
  const paths = new PackagePaths();
  for (const name of generatedFiles) paths.add(name);
  function entries<T>(files: Record<string, T>): [string, T][] {
    return Object.entries(files).map(([key, value]) => [paths.add(key), value]);
  }
  const files = entries(bundle.files);
  const binaries = entries(bundle.binaryAssets ?? {});
  paths.assertNoFileParents();
  const binaryAssets = binaries.map(([path, data]): [string, Uint8Array] => {
    if (data instanceof Uint8Array) return [path, data];
    if (typeof data !== 'string') {
      throw new Error(tr(`无效的二进制资源：${path}`, `Invalid binary asset: ${path}`));
    }
    try {
      return [path, base64ToUint8Array(data)];
    } catch (cause) {
      throw new Error(tr(`无效的 Base64 数据：${path}`, `Invalid Base64 data: ${path}`), { cause });
    }
  });
  return { files, binaryAssets };
}

export function serializePackageJson(path: string, content: unknown): string {
  if (typeof content === 'string') return content;
  try {
    const json = JSON.stringify(content, null, 2);
    if (json === undefined) throw new TypeError('Missing JSON value');
    return json;
  } catch (cause) {
    throw new Error(tr(`无法序列化 JSON 文件：${path}`, `Cannot serialize JSON file: ${path}`), { cause });
  }
}

function assertArchiveEntriesWithinLimits(entries: ArchiveEntry[]): void {
  if (entries.length > MAX_ZIP_ENTRY_COUNT) {
    throw new Error(
      tr(
        `归档条目数量 (${entries.length}) 超过安全上限 (${MAX_ZIP_ENTRY_COUNT})`,
        `Archive entry count (${entries.length}) exceeds limit (${MAX_ZIP_ENTRY_COUNT}).`,
      ),
    );
  }
  let totalBytes = 0;
  for (const entry of entries) {
    const size = entry.data.byteLength;
    if (size > MAX_ZIP_SINGLE_ENTRY_BYTES) {
      throw new Error(
        tr(
          `归档单文件体积超过上限 (${MAX_ZIP_SINGLE_ENTRY_BYTES} 字节): ${entry.path}`,
          `Archive entry exceeds single-file size limit (${MAX_ZIP_SINGLE_ENTRY_BYTES} bytes): ${entry.path}`,
        ),
      );
    }
    totalBytes += size;
    if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(
        tr(
          `归档总大小超过上限 (${MAX_ZIP_TOTAL_BYTES} 字节): ${entry.path}`,
          `Archive total size exceeds limit (${MAX_ZIP_TOTAL_BYTES} bytes) at: ${entry.path}`,
        ),
      );
    }
  }
}

function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  try {
    return fatalTextDecoder.decode(bytes);
  } catch {
    throw new Error(
      tr(
        `检测到非 UTF-8 或已损坏的文本编码: ${label}`,
        `Invalid or non-UTF-8 text encoding detected in: ${label}`,
      ),
    );
  }
}

// Standard IEEE 802.3 CRC-32 table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Fixed UTC DOS epoch (2020-01-01 00:00:00 UTC) so identical archive inputs produce
// byte-identical ZIPs and SHA-256 digests across machines and timezones.
const DETERMINISTIC_ZIP_DATE = new Date(Date.UTC(2020, 0, 1, 0, 0, 0));

function toDosTimeDate(date: Date = DETERMINISTIC_ZIP_DATE): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Zero-dependency standard PKZIP builder (STORE method 0, UTF-8 filenames enabled).
 * Compatible with Windows Explorer, macOS Archive Utility, unzip, Python zipfile, and browsers.
 */
export function buildZipArchive(
  entries: ArchiveEntry[],
  opts?: { mtime?: Date },
): Uint8Array {
  if (entries.length > MAX_ZIP32_UINT16) {
    throw new Error(
      tr(
        `ZIP 条目数量超过标准 ZIP32 上限 (${MAX_ZIP32_UINT16}): ${entries.length}`,
        `ZIP entry count (${entries.length}) exceeds standard ZIP32 limit (${MAX_ZIP32_UINT16}).`,
      ),
    );
  }
  assertArchiveEntriesWithinLimits(entries);
  const paths = new PackagePaths();
  const normalized = entries
    .map((e) => ({ path: paths.add(e.path, 'emit'), data: e.data }))
    .sort((a, b) => a.path.localeCompare(b.path));
  paths.assertNoFileParents();

  const { dosTime, dosDate } = toDosTimeDate(opts?.mtime);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of normalized) {
    const nameBytes = textEncoder.encode(entry.path);
    if (nameBytes.length > MAX_ZIP32_UINT16) {
      throw new Error(
        tr(
          `ZIP 文件名长度超过 65535 字节上限: ${entry.path}`,
          `ZIP entry filename exceeds 65535-byte ZIP32 limit: ${entry.path}`,
        ),
      );
    }
    const crc = computeCrc32(entry.data);
    const size = entry.data.length;
    if (size > MAX_ZIP32_UINT32) {
      throw new Error(
        tr(
          `ZIP 单文件体积超过 4 GiB ZIP32 上限: ${entry.path}`,
          `ZIP entry exceeds 4 GiB ZIP32 size limit: ${entry.path}`,
        ),
      );
    }
    if (offset > MAX_ZIP32_UINT32 || offset + 30 + nameBytes.length + size > MAX_ZIP32_UINT32) {
      throw new Error(
        tr(
          `ZIP 归档总偏移超过 4 GiB ZIP32 上限: ${entry.path}`,
          `ZIP archive offset exceeds 4 GiB ZIP32 limit at: ${entry.path}`,
        ),
      );
    }

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // local file header signature
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // general purpose bit 11: UTF-8
    lv.setUint16(8, 0, true); // compression method: 0 (STORE)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true); // compressed size
    lv.setUint32(22, size, true); // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // extra field length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, entry.data);

    // Central Directory Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // central directory signature
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8
    cv.setUint16(10, 0, true); // method 0 (STORE)
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra len
    cv.setUint16(32, 0, true); // comment len
    cv.setUint16(34, 0, true); // disk number start
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true); // relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + size;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;
  if (
    centralOffset > MAX_ZIP32_UINT32 ||
    centralSize > MAX_ZIP32_UINT32 ||
    centralOffset + centralSize + 22 > MAX_ZIP32_UINT32
  ) {
    throw new Error(
      tr(
        'ZIP 归档总大小超过 4 GiB ZIP32 上限',
        'ZIP archive total size exceeds 4 GiB ZIP32 limit.',
      ),
    );
  }

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true); // disk number
  ev.setUint16(6, 0, true); // central dir start disk
  ev.setUint16(8, normalized.length, true);
  ev.setUint16(10, normalized.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true); // comment length

  const totalSize = centralOffset + centralSize + eocd.length;
  if (totalSize > MAX_ARCHIVE_INPUT_BYTES) {
    throw new Error(
      tr(
        `生成的 ZIP 归档体积 (${totalSize} 字节) 超过输入安全上限 (${MAX_ARCHIVE_INPUT_BYTES} 字节)`,
        `Generated ZIP archive size (${totalSize} bytes) exceeds archive input limit (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
      ),
    );
  }
  const output = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

async function inflateRawBytes(
  compressed: Uint8Array,
  maxBytes: number,
  fileName: string,
): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      tr(
        '当前运行环境不支持 DEFLATE 解压',
        'DEFLATE decompression is not supported in this runtime environment.',
      ),
    );
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy.buffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          tr(
            `ZIP 条目解压体积超过安全上限 (${maxBytes} 字节): ${fileName}`,
            `ZIP entry decompressed size exceeds limit (${maxBytes} bytes): ${fileName}`,
          ),
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

/**
 * Standard PKZIP reader supporting both STORE (0) and DEFLATE (8) entries,
 * with strict EOCD/Central Directory cross-validation, streaming DEFLATE caps,
 * strict UTF-8 filename checking, duplicate rejection, and CRC32 checks.
 */
export async function parseZipArchive(zipBytes: Uint8Array): Promise<ArchiveEntry[]> {
  if (zipBytes.byteLength > MAX_ARCHIVE_INPUT_BYTES) {
    throw new Error(
      tr(
        `ZIP 文件体积 (${zipBytes.byteLength} 字节) 超过上限 (${MAX_ARCHIVE_INPUT_BYTES} 字节)`,
        `ZIP file size (${zipBytes.byteLength} bytes) exceeds limit (${MAX_ARCHIVE_INPUT_BYTES} bytes).`,
      ),
    );
  }
  if (zipBytes.length < 22) {
    throw new Error(tr('ZIP 文件过小或损坏', 'ZIP archive is too small or corrupted.'));
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate EOCD signature 0x06054b50 from the end whose comment length reaches EOF cleanly
  // AND whose Central Directory bounds match `cdOffset + cdSize === eocdOffset`.
  const searchMin = Math.max(0, zipBytes.length - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = zipBytes.length - 22; pos >= searchMin; pos--) {
    if (view.getUint32(pos, true) !== 0x06054b50) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + 22 + commentLen !== zipBytes.length) continue;
    const cdSize = view.getUint32(pos + 12, true);
    const cdOffset = view.getUint32(pos + 16, true);
    if (cdOffset + cdSize !== pos) continue;
    eocdOffset = pos;
    break;
  }
  if (eocdOffset < 0) {
    throw new Error(
      tr(
        '未找到有效的 ZIP End-of-Central-Directory 记录（目录边界或注释长度不合法）',
        'Valid ZIP End-of-Central-Directory record not found (invalid central directory bounds or comment length).',
      ),
    );
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntryCount = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntryCount !== entryCount) {
    throw new Error(
      tr(
        '不支持多卷 ZIP 或中央目录条目数不一致',
        'Multi-disk ZIP archives or mismatched central directory entry counts are not supported.',
      ),
    );
  }
  if (entryCount > MAX_ZIP_RAW_CD_ENTRIES) {
    throw new Error(
      tr(
        `ZIP 条目数量 (${entryCount}) 超过安全上限 (${MAX_ZIP_RAW_CD_ENTRIES})`,
        `ZIP entry count (${entryCount}) exceeds limit (${MAX_ZIP_RAW_CD_ENTRIES}).`,
      ),
    );
  }

  const cdEnd = cdOffset + cdSize;
  let cursor = cdOffset;
  let totalUncompressedBytes = 0;
  const entries: ArchiveEntry[] = [];
  const paths = new PackagePaths();

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error(
        tr(
          `ZIP Central Directory 第 ${i} 项解析失败`,
          `Failed to parse ZIP Central Directory entry #${i}.`,
        ),
      );
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error(
        tr(
          `ZIP Central Directory 第 ${i} 项长度越界`,
          `ZIP Central Directory entry #${i} exceeds central directory bounds.`,
        ),
      );
    }

    const nameBytes = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const hasUtf8Flag = (flags & 0x0800) !== 0;
    const hasNonAscii = nameBytes.some((b) => b >= 0x80);
    let fileName: string;
    try {
      fileName = fileNameDecoder.decode(nameBytes);
    } catch {
      throw new Error(
        tr(
          `ZIP 第 ${i} 项文件名不是有效的 UTF-8 编码${hasUtf8Flag ? '' : '（缺少 EFS/UTF-8 标志位，可能为旧式 GBK/本地编码）'}`,
          `ZIP entry #${i} filename is not valid UTF-8${hasUtf8Flag ? '' : ' (UTF-8 flag unset; archive may use legacy local encoding)'}.`,
        ),
      );
    }
    if (!hasUtf8Flag && hasNonAscii && fileName.includes('\uFFFD')) {
      throw new Error(
        tr(
          `ZIP 第 ${i} 项文件名编码异常`,
          `ZIP entry #${i} has invalid non-UTF-8 filename encoding.`,
        ),
      );
    }
    cursor = recordEnd;

    // Directories share the same local-header requirements as files, even
    // though their payloads are skipped and do not consume the file limit.
    if (
      localHeaderOffset + 30 > cdOffset ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new Error(
        tr(`ZIP Local File Header 无效: ${fileName}`, `Invalid ZIP Local File Header: ${fileName}`),
      );
    }
    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    if (dataStart > cdOffset || dataStart + compressedSize > cdOffset) {
      throw new Error(
        tr(
          `ZIP 条目数据超出文件边界（可能已截断）: ${fileName}`,
          `ZIP entry data exceeds archive bounds (archive may be truncated): ${fileName}`,
        ),
      );
    }
    if (lNameLen !== nameLen || nameBytes.some((byte, j) => byte !== zipBytes[localHeaderOffset + 30 + j])) {
      throw new Error(tr('ZIP 本地文件路径与中央目录不一致', 'ZIP local file path differs from central directory.'));
    }
    const normalizedPath = paths.add(fileName, 'ignore');
    if (normalizedPath.endsWith('/')) {
      continue;
    }

    if (entries.length >= MAX_ZIP_ENTRY_COUNT) {
      throw new Error(
        tr(
          `ZIP 文件条目数量超过安全上限 (${MAX_ZIP_ENTRY_COUNT})`,
          `ZIP file entry count exceeds limit (${MAX_ZIP_ENTRY_COUNT}).`,
        ),
      );
    }

    if (uncompressedSize > MAX_ZIP_SINGLE_ENTRY_BYTES) {
      throw new Error(
        tr(
          `ZIP 条目体积超过单文件上限 (${MAX_ZIP_SINGLE_ENTRY_BYTES} 字节): ${fileName}`,
          `ZIP entry exceeds single-file limit (${MAX_ZIP_SINGLE_ENTRY_BYTES} bytes): ${fileName}`,
        ),
      );
    }
    if (totalUncompressedBytes + uncompressedSize > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(
        tr(
          `ZIP 解压总体积超过安全上限 (${MAX_ZIP_TOTAL_BYTES} 字节): ${fileName}`,
          `ZIP total uncompressed size exceeds limit (${MAX_ZIP_TOTAL_BYTES} bytes) at: ${fileName}`,
        ),
      );
    }

    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new Error(
        tr(
          `ZIP 条目长度不一致（文件可能已损坏）: ${fileName}`,
          `ZIP entry size mismatch (archive may be corrupted): ${fileName}`,
        ),
      );
    }
    const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);

    const remainingBudget = Math.min(
      MAX_ZIP_SINGLE_ENTRY_BYTES,
      MAX_ZIP_TOTAL_BYTES - totalUncompressedBytes,
      uncompressedSize,
    );
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      data = await inflateRawBytes(rawSlice, remainingBudget, fileName);
    } else {
      throw new Error(
        tr(
          `不支持的 ZIP 压缩算法 (${method}): ${fileName}`,
          `Unsupported ZIP compression method (${method}): ${fileName}`,
        ),
      );
    }

    if (data.length !== uncompressedSize) {
      throw new Error(
        tr(
          `ZIP 条目解压长度不匹配（预期 ${uncompressedSize} 字节，实际 ${data.length} 字节）: ${fileName}`,
          `ZIP entry uncompressed size mismatch (expected ${uncompressedSize} bytes, got ${data.length} bytes): ${fileName}`,
        ),
      );
    }
    const actualCrc = computeCrc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        tr(
          `ZIP 条目 CRC32 校验失败（文件可能已损坏）: ${fileName}`,
          `ZIP entry CRC32 mismatch (archive may be corrupted): ${fileName}`,
        ),
      );
    }

    totalUncompressedBytes += data.length;
    entries.push({ path: normalizedPath, data });
  }

  if (cursor !== cdEnd) {
    throw new Error(
      tr(
        'ZIP Central Directory 条目数与目录总大小不匹配（可能存在截断或伪造目录项）',
        'ZIP Central Directory entry count does not match central directory size.',
      ),
    );
  }

  paths.assertNoFileParents();
  return entries;
}

/**
 * Convert a Studio bundle into physical file entries.
 * - `runtime-only`: pure Brookesia JSON UI 0.1.1 directory at root (zero editor metadata).
 * - `full-studio`: `runtime/` contains pure JSON UI 0.1.1; root keeps `studio.meta.json` separate.
 */
export function bundleToArchiveEntries(
  bundle: JsonUiPackageBundle,
  sidecarMeta?: StudioSidecarMeta,
  layout: ArchiveExportLayout = 'full-studio',
): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const prefix = layout === 'full-studio' ? 'runtime/' : '';

  const autoFontSet = buildAutoFontSetForBundle(bundle);
  const emitFontSet = autoFontSet && !Object.hasOwn(bundle.files, 'fontSet.json');
  const { files, binaryAssets } = checkedBundleEntries(bundle, emitFontSet ? ['fontSet.json'] : []);
  for (const [cleanPath, jsonContent] of files) {
    const isSiblingFontSet = cleanPath === 'fontSet.json';
    const content =
      isSiblingFontSet && autoFontSet
        ? mergeMissingBuiltinFonts(jsonContent, autoFontSet)
        : jsonContent;
    const serialized = serializePackageJson(cleanPath, content);
    entries.push({
      path: `${prefix}${cleanPath}`,
      data: textEncoder.encode(typeof content === 'string' ? serialized : serialized + '\n'),
    });
  }

  for (const [cleanPath, bytes] of binaryAssets) {
    entries.push({ path: `${prefix}${cleanPath}`, data: bytes });
  }

  // Emit sibling `fontSet.json` next to `root.json` when built-in `${font.default}`/`${font.zh_CN}`
  // are referenced so esp-brookesia MR !135 `jsonui_codegen export` auto-discovers it.
  if (emitFontSet) {
    entries.push({
      path: `${prefix}fontSet.json`,
      data: textEncoder.encode(`${JSON.stringify(autoFontSet, null, 2)}\n`),
    });
  }

  if (layout === 'full-studio' && sidecarMeta) {
    const cleanedMeta: Record<string, unknown> = { ...sidecarMeta };
    if (
      cleanedMeta.nodes &&
      typeof cleanedMeta.nodes === 'object' &&
      !Array.isArray(cleanedMeta.nodes) &&
      Object.keys(cleanedMeta.nodes as Record<string, unknown>).length === 0
    ) {
      delete cleanedMeta.nodes;
    }
    if (
      cleanedMeta.bindingFormats &&
      typeof cleanedMeta.bindingFormats === 'object' &&
      !Array.isArray(cleanedMeta.bindingFormats) &&
      Object.keys(cleanedMeta.bindingFormats as Record<string, unknown>).length === 0
    ) {
      delete cleanedMeta.bindingFormats;
    }
    entries.push({
      path: 'studio.meta.json',
      data: textEncoder.encode(`${JSON.stringify(cleanedMeta, null, 2)}\n`),
    });
  }

  return entries;
}

export function decodeStudioSidecar(value: unknown): StudioSidecarMeta {
  const meta = value as Partial<StudioSidecarMeta> | null;
  const resolution = meta?.canvasResolution;
  if (
    !resolution ||
    !Number.isInteger(resolution.width) ||
    !Number.isInteger(resolution.height) ||
    resolution.width < MIN_CANVAS_RESOLUTION_PX ||
    resolution.width > MAX_CANVAS_RESOLUTION_PX ||
    resolution.height < MIN_CANVAS_RESOLUTION_PX ||
    resolution.height > MAX_CANVAS_RESOLUTION_PX ||
    !Number.isFinite(resolution.density) ||
    resolution.density < MIN_CANVAS_DENSITY ||
    resolution.density > MAX_CANVAS_DENSITY
  ) {
    throw new Error(
      tr(
        `无效的 studio.meta.json：画布分辨率必须为 ${MIN_CANVAS_RESOLUTION_PX}–${MAX_CANVAS_RESOLUTION_PX} 整数像素且 density 位于 ${MIN_CANVAS_DENSITY}–${MAX_CANVAS_DENSITY}。`,
        `Invalid studio.meta.json: canvas resolution must use integer width/height in ${MIN_CANVAS_RESOLUTION_PX}–${MAX_CANVAS_RESOLUTION_PX} px and density in ${MIN_CANVAS_DENSITY}–${MAX_CANVAS_DENSITY}.`,
      ),
    );
  }
  const rawTargetBoard = (meta as { targetBoard?: unknown } | null)?.targetBoard;
  const targetBoard =
    typeof rawTargetBoard === 'string' &&
    (EXPORT_TARGET_BOARD_IDS as readonly string[]).includes(rawTargetBoard)
      ? (rawTargetBoard as ExportTargetBoardId)
      : undefined;
  const restMeta = { ...(meta ?? {}) } as Record<string, unknown>;
  delete restMeta.targetBoard;
  return {
    ...(restMeta as Partial<StudioSidecarMeta>),
    schemaVersion: '0.1.0',
    canvasResolution: resolution,
    ...(targetBoard ? { targetBoard } : {}),
    viewport: meta?.viewport ?? { panX: 0, panY: 0, zoom: 1 },
    guides: Array.isArray(meta?.guides) ? meta.guides : [],
    nodes:
      meta?.nodes && typeof meta.nodes === 'object' && !Array.isArray(meta.nodes) ? meta.nodes : {},
  };
}

/**
 * Reconstructs a Studio or Runtime package from disk or ZIP entries, including archives
 * with a wrapper directory.
 */
export function archiveEntriesToBundle(rawEntries: ArchiveEntry[]): {
  bundle: JsonUiPackageBundle;
  studioMeta?: StudioSidecarMeta;
} {
  const paths = new PackagePaths();
  const normalized = rawEntries
    .map((e) => ({ path: paths.add(e.path, 'ignore'), data: e.data }))
    .filter((e) => !e.path.endsWith('/'));
  assertArchiveEntriesWithinLimits(normalized);
  paths.assertNoFileParents();

  // Locate `root.json` to determine runtime root prefix
  const rootJsonEntry =
    normalized.find((e) => e.path === 'runtime/root.json') ??
    normalized.find((e) => e.path === 'root.json') ??
    normalized.find((e) => e.path.endsWith('/runtime/root.json')) ??
    normalized.find((e) => e.path.endsWith('/root.json'));

  if (!rootJsonEntry) {
    throw new Error(
      tr(
        '目录或 ZIP 包内未找到 root.json（或 runtime/root.json）',
        'root.json (or runtime/root.json) was not found in the directory or ZIP archive.',
      ),
    );
  }

  const runtimePrefix = rootJsonEntry.path.slice(0, rootJsonEntry.path.length - 'root.json'.length);
  const studioOuterPrefix = runtimePrefix.endsWith('runtime/')
    ? runtimePrefix.slice(0, runtimePrefix.length - 'runtime/'.length)
    : runtimePrefix;

  let studioMeta: StudioSidecarMeta | undefined;
  const metaPath = `${studioOuterPrefix}studio.meta.json`;
  const metaEntry = normalized.find((e) => e.path === metaPath);
  if (metaEntry) {
    studioMeta = decodeStudioSidecar(JSON.parse(decodeUtf8Strict(metaEntry.data, metaEntry.path)));
  }

  const files: Record<string, unknown> = {};
  const binaryAssets: Record<string, Uint8Array> = {};

  for (const entry of normalized) {
    if (!entry.path.startsWith(runtimePrefix)) continue;
    const relPath = entry.path.slice(runtimePrefix.length);
    if (!relPath || relPath.startsWith('.') || entry.path === metaPath) continue;

    if (relPath.toLowerCase().endsWith('.json')) {
      const text = decodeUtf8Strict(entry.data, entry.path);
      files[relPath] = JSON.parse(text);
    } else {
      binaryAssets[relPath] = entry.data;
    }
  }

  return {
    bundle: {
      files,
      ...(Object.keys(binaryAssets).length > 0 ? { binaryAssets } : {}),
    },
    ...(studioMeta ? { studioMeta } : {}),
  };
}
