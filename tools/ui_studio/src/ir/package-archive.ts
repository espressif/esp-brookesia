import { tr } from '../i18n/index.ts';
import type { JsonUiPackageBundle, StudioSidecarMeta } from './types.ts';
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
const textDecoder = new TextDecoder('utf-8');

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

function toDosTimeDate(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Zero-dependency standard PKZIP builder (STORE method 0, UTF-8 filenames enabled).
 * Compatible with Windows Explorer, macOS Archive Utility, unzip, Python zipfile, and browsers.
 */
export function buildZipArchive(entries: ArchiveEntry[]): Uint8Array {
  const normalized = entries
    .map((e) => ({
      path: e.path.replace(/\\/g, '/').replace(/^\/+/, ''),
      data: e.data,
    }))
    .filter((e) => e.path.length > 0)
    .sort((a, b) => a.path.localeCompare(b.path));

  const { dosTime, dosDate } = toDosTimeDate();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of normalized) {
    const nameBytes = textEncoder.encode(entry.path);
    const crc = computeCrc32(entry.data);
    const size = entry.data.length;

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
  const output = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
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
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Standard PKZIP reader supporting both STORE (0) and DEFLATE (8) entries.
 */
export async function parseZipArchive(zipBytes: Uint8Array): Promise<ArchiveEntry[]> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  if (zipBytes.length < 22) {
    throw new Error(tr('ZIP 文件过小或损坏', 'ZIP archive is too small or corrupted.'));
  }

  // Locate EOCD signature 0x06054b50 from the end (max 64KB comment)
  const searchMin = Math.max(0, zipBytes.length - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = zipBytes.length - 22; pos >= searchMin; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error(
      tr(
        '未找到有效的 ZIP End-of-Central-Directory 记录',
        'Valid ZIP End-of-Central-Directory record not found.',
      ),
    );
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  let cursor = cdOffset;
  const entries: ArchiveEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > zipBytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error(
        tr(
          `ZIP Central Directory 第 ${i} 项解析失败`,
          `Failed to parse ZIP Central Directory entry #${i}.`,
        ),
      );
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const fileName = textDecoder.decode(zipBytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) {
      continue;
    }

    if (
      localHeaderOffset + 30 > zipBytes.length ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new Error(
        tr(`ZIP Local File Header 无效: ${fileName}`, `Invalid ZIP Local File Header: ${fileName}`),
      );
    }
    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    if (dataStart > zipBytes.length || dataStart + compressedSize > zipBytes.length) {
      throw new Error(
        tr(
          `ZIP 条目数据超出文件边界（可能已截断）: ${fileName}`,
          `ZIP entry data exceeds archive bounds (archive may be truncated): ${fileName}`,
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

    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      data = await inflateRawBytes(rawSlice);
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

    entries.push({ path: fileName.replace(/\\/g, '/'), data });
  }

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
  let hasSiblingFontSet = false;
  for (const [relPath, jsonContent] of Object.entries(bundle.files)) {
    const cleanPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const isSiblingFontSet = cleanPath === 'fontSet.json';
    if (isSiblingFontSet) hasSiblingFontSet = true;
    const content =
      isSiblingFontSet && autoFontSet
        ? mergeMissingBuiltinFonts(jsonContent, autoFontSet)
        : jsonContent;
    const serialized =
      typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;
    entries.push({
      path: `${prefix}${cleanPath}`,
      data: textEncoder.encode(serialized),
    });
  }

  if (bundle.binaryAssets) {
    for (const [relPath, rawBinary] of Object.entries(bundle.binaryAssets)) {
      const cleanPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const bytes = typeof rawBinary === 'string' ? base64ToUint8Array(rawBinary) : rawBinary;
      entries.push({
        path: `${prefix}${cleanPath}`,
        data: bytes,
      });
    }
  }

  // Emit sibling `fontSet.json` next to `root.json` when built-in `${font.default}`/`${font.zh_CN}`
  // are referenced so esp-brookesia MR !135 `jsonui_codegen export` auto-discovers it.
  if (autoFontSet && !hasSiblingFontSet) {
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
    ![resolution.width, resolution.height, resolution.density].every(
      (dimension) => Number.isFinite(dimension) && dimension > 0,
    )
  ) {
    throw new Error(
      tr(
        '无效的 studio.meta.json，缺少有效画布分辨率。',
        'Invalid studio.meta.json: missing a valid canvas resolution.',
      ),
    );
  }
  return {
    ...meta,
    schemaVersion: '0.1.0',
    canvasResolution: resolution,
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
  const normalized = rawEntries.map((e) => ({
    path: e.path.replace(/\\/g, '/').replace(/^\/+/, ''),
    data: e.data,
  }));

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
  const metaEntry = normalized.find((e) => e.path === `${studioOuterPrefix}studio.meta.json`);
  if (metaEntry) {
    studioMeta = decodeStudioSidecar(JSON.parse(textDecoder.decode(metaEntry.data)));
  }

  const files: Record<string, unknown> = {};
  const binaryAssets: Record<string, Uint8Array> = {};

  for (const entry of normalized) {
    if (!entry.path.startsWith(runtimePrefix)) continue;
    const relPath = entry.path.slice(runtimePrefix.length);
    if (!relPath || relPath.startsWith('.') || entry === metaEntry) continue;

    if (relPath.toLowerCase().endsWith('.json')) {
      const text = textDecoder.decode(entry.data);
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
