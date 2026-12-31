import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  diagnoseBundleCompatibility,
  ensurePlaceholderImageInBundle,
  insertNodeIntoBundle,
} from '../src/ir/bundle-ops.ts';
import {
  archiveEntriesToBundle,
  buildZipArchive,
  bundleToArchiveEntries,
  decodeStudioSidecar,
  parseZipArchive,
} from '../src/ir/package-archive.ts';
import { STARTER_TEMPLATES } from '../src/ir/starter-templates.ts';
import {
  discardLinkedWorkspaceSnapshot,
  loadLinkedWorkspaceRecoveries,
  saveWorkspaceSnapshot,
} from '../src/ir/workspace-storage.ts';
import { getBuiltInPlaceholderPng, getWidgetPreset } from '../src/ir/widget-catalog.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const handoffRoot = path.resolve(__dirname, '../handoff');

describe('Standard Directory & ZIP Package Archive (V1 0.1.1)', () => {
  it('round-trips full-studio and runtime-only ZIP archives preserving PNG binaries and sidecar separation', async () => {
    const { bundle: baseBundle, meta } = createClimateHubBenchmarkBundle();
    let bundle = ensurePlaceholderImageInBundle(baseBundle);
    const imgPreset = getWidgetPreset('image');
    bundle = insertNodeIntoBundle(bundle, '/freeform_canvas', (id) =>
      imgPreset.buildNode(id, { inFlexParent: false, x: 40, y: 40 }),
    ).bundle;

    // 1. Runtime-only archive must contain NO studio.meta.json and put root.json at top level
    const runtimeEntries = bundleToArchiveEntries(bundle, meta, 'runtime-only');
    expect(runtimeEntries.some((e) => e.path === 'root.json')).toBe(true);
    expect(runtimeEntries.some((e) => e.path.includes('studio.meta.json'))).toBe(false);

    const runtimeZip = buildZipArchive(runtimeEntries);
    expect(Array.from(runtimeZip.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04
    const parsedRuntime = await parseZipArchive(runtimeZip);
    const roundTrippedRuntime = archiveEntriesToBundle(parsedRuntime);
    expect(roundTrippedRuntime.studioMeta).toBeUndefined();
    expect(diagnoseBundleCompatibility(roundTrippedRuntime.bundle)).toEqual([]);
    expect(
      Array.from(
        roundTrippedRuntime.bundle.binaryAssets?.['images/studio_placeholder.png'] as Uint8Array,
      ),
    ).toEqual(Array.from(getBuiltInPlaceholderPng()));

    // 2. Full-studio archive isolates runtime/ from studio.meta.json and preserves projectName & node metadata
    const customMeta = {
      ...meta,
      projectName: 'Home Control UX Trial',
      nodes: {
        ...meta.nodes,
        '/climate_hub': { displayName: '客厅总控' },
      },
    };
    const fullEntries = bundleToArchiveEntries(bundle, customMeta, 'full-studio');
    expect(fullEntries.some((e) => e.path === 'runtime/root.json')).toBe(true);
    expect(fullEntries.some((e) => e.path === 'studio.meta.json')).toBe(true);

    const fullZip = buildZipArchive(fullEntries);
    const parsedFull = await parseZipArchive(fullZip);
    const roundTrippedFull = archiveEntriesToBundle(parsedFull);
    expect(roundTrippedFull.studioMeta?.projectName).toBe('Home Control UX Trial');
    expect(roundTrippedFull.studioMeta?.nodes['/climate_hub']?.displayName).toBe('客厅总控');
    expect(roundTrippedFull.studioMeta?.canvasResolution).toEqual(meta.canvasResolution);
    expect(diagnoseBundleCompatibility(roundTrippedFull.bundle)).toEqual([]);
  });

  it('validates generated handoff golden ZIP archives on disk', async () => {
    const runtimeZipPath = path.join(handoffRoot, 'golden-climate-hub-runtime.zip');
    const fullZipPath = path.join(handoffRoot, 'golden-climate-hub-full.zip');
    expect(fs.existsSync(runtimeZipPath)).toBe(true);
    expect(fs.existsSync(fullZipPath)).toBe(true);

    const runtimeEntries = await parseZipArchive(new Uint8Array(fs.readFileSync(runtimeZipPath)));
    expect(runtimeEntries.some((e) => e.path === 'root.json')).toBe(true);
    expect(runtimeEntries.some((e) => e.path === 'studio.meta.json')).toBe(false);
    const { bundle: rtBundle } = archiveEntriesToBundle(runtimeEntries);
    expect(diagnoseBundleCompatibility(rtBundle)).toEqual([]);

    const fullEntries = await parseZipArchive(new Uint8Array(fs.readFileSync(fullZipPath)));
    expect(fullEntries.some((e) => e.path === 'runtime/root.json')).toBe(true);
    const { bundle: fullBundle, studioMeta } = archiveEntriesToBundle(fullEntries);
    expect(studioMeta?.schemaVersion).toBe('0.1.0');
    expect(diagnoseBundleCompatibility(fullBundle)).toEqual([]);
  });

  const unsafePaths = [
    'CONOUT$.json', 'assets/conin$.png', 'CLOCK$', 'a/ClOcK$.txt', 'CoNiN$/dir.json',
    'foo/../../evil.json', 'foo/../root.json', 'images\\..\\root.json',
    '../', 'a//b.png', 'a/./b.png', 'dir/.. /file.json',
    '/root.json', 'C:\\root.json', 'file\0.png', '',
  ];

  it.each(unsafePaths)('rejects unsafe package entry %j at import and export boundaries', (name) => {
    const data = new TextEncoder().encode('{}');
    const entries = [{ path: 'root.json', data }, { path: name, data }];
    expect(() => archiveEntriesToBundle(entries)).toThrow(/path|路径/i);
    expect(() => buildZipArchive(entries)).toThrow(/path|路径/i);
    for (const layout of ['runtime-only', 'full-studio'] as const) {
      const files = { 'root.json': {} };
      expect(() => bundleToArchiveEntries({ files: { ...files, [name]: {} } }, undefined, layout))
        .toThrow(/path|路径/i);
      expect(() => bundleToArchiveEntries({ files, binaryAssets: { [name]: data } }, undefined, layout))
        .toThrow(/path|路径/i);
    }
  });

  it.each([
    ['images', 'images/icon.json'],
    ['Images', 'images\\nested\\icon.json'],
    ['a/b', 'A/B/child.json'],
    ['resources', 'resources/'],
    ['resources', 'resources/sub/'],
  ])('rejects a file occupying a directory: %s and %s, in either order', (file, child) => {
    const data = new TextEncoder().encode('{}');
    for (const pair of [[file, child], [child, file]]) {
      const entries = ['root.json', 'images-old', 'images.png', ...pair].map((path) => ({ path, data }));
      expect(() => archiveEntriesToBundle(entries)).toThrow(/conflict|冲突/i);
      expect(() => buildZipArchive(entries)).toThrow(/conflict|冲突/i);
    }
  });

  it.each(['a\uD800.json', 'b\uDC00.png', 'a\uD801/b.json'])(
    'rejects an unpaired surrogate before encoding %j', (path) => {
      const data = Uint8Array.of(1);
      const files = { 'root.json': {} };
      expect(() => buildZipArchive([{ path, data }])).toThrow(/path|路径/i);
      expect(() => bundleToArchiveEntries({ files: { ...files, [path]: {} } })).toThrow(/path|路径/i);
      expect(() => bundleToArchiveEntries({ files, binaryAssets: { [path]: data } })).toThrow(/path|路径/i);
    },
  );

  it('compares canonical Unicode equivalents but preserves the original path in a round trip', async () => {
    const data = new TextEncoder().encode('{}');
    const entries = ['root.json', 'cafe\u0301/🌡️.json', 'CONOUT$extra.png', 'a\uFFFD.txt', '\uFEFFname.txt']
      .map((path) => ({ path, data }));
    const parsed = await parseZipArchive(buildZipArchive(entries));
    expect(parsed.map((e) => e.path).sort()).toEqual(entries.map((e) => e.path).sort());
    expect(() => buildZipArchive([...entries, { path: 'CAFÉ/🌡️.json', data }])).toThrow(/duplicate|重复/i);
    expect(() => archiveEntriesToBundle([...entries, { path: 'café', data }])).toThrow(/conflict|冲突/i);
    expect(() => bundleToArchiveEntries({
      files: { 'root.json': {}, 'café.json': {} }, binaryAssets: { 'CAFE\u0301.json': data },
    })).toThrow(/duplicate|重复/i);
  });

  it.each(['signature', 'length', 'name', 'data bounds'])(
    'checks the local header of directory records before skipping them (%s)', async (field) => {
      const zip = buildZipArchive([
        { path: 'dir/', data: new Uint8Array() },
        { path: 'root.json', data: new TextEncoder().encode('{}') },
      ]);
      const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
      const cd = view.getUint32(zip.length - 6, true);
      const offset = view.getUint32(cd + 42, true);
      expect(new TextDecoder().decode(zip.subarray(offset + 30, offset + 34))).toBe('dir/');
      if (field === 'signature') view.setUint32(offset, 0, true);
      if (field === 'length') view.setUint16(offset + 26, 3, true);
      if (field === 'name') zip[offset + 30] = 120;
      if (field === 'data bounds') view.setUint16(offset + 28, 65535, true);
      await expect(parseZipArchive(zip)).rejects.toThrow(/header|path|bounds|路径|边界/i);
    },
  );

  it('validates export paths across JSON, binary and generated font files', () => {
    const data = Uint8Array.of(1);
    for (const layout of ['runtime-only', 'full-studio'] as const) {
      const files = { 'root.json': {} };
      for (const invalid of [
        { files: { ...files, 'images/icon.json': {} }, binaryAssets: { images: data } },
        { files: { ...files, 'theme.json': {} }, binaryAssets: { 'THEME.JSON/sub/icon': data } },
        { files: { ...files, 'theme.json/icon.json': {}, 'theme.json': {} } },
        { files, binaryAssets: { assets: data, 'assets/nested/icon.png': data } },
        { files: { 'root.json': { font: '${font.default}' }, 'fontSet.json/child.json': {} } },
      ]) {
        expect(() => bundleToArchiveEntries(invalid, undefined, layout)).toThrow(/conflict|冲突/i);
      }
    }
  });

  it('keeps safe wrapped directories and converts Windows separators once', async () => {
    const data = new TextEncoder().encode('{}');
    const zip = buildZipArchive([
      { path: '工程/runtime/', data: new Uint8Array() },
      { path: '工程\\runtime\\root.json', data },
      { path: '工程/runtime/images/1.png', data },
      { path: '工程/runtime/images/2.png', data },
      { path: '工程/runtime/images/', data: new Uint8Array() },
      { path: '工程/runtime/image', data },
    ]);
    const { bundle } = archiveEntriesToBundle(await parseZipArchive(zip));
    expect(bundle.files).toEqual({ 'root.json': {} });
    expect(bundle.binaryAssets).toEqual({ 'images/1.png': data, 'images/2.png': data, image: data });
  });

  it('ignores repeated directory markers when reading but does not generate duplicates', () => {
    const directory = { path: 'runtime/', data: new Uint8Array() };
    const root = { path: 'runtime/root.json', data: new TextEncoder().encode('{}') };
    const entries = [directory, root, directory];
    expect(archiveEntriesToBundle(entries).bundle.files).toEqual({ 'root.json': {} });
    expect(() => buildZipArchive(entries)).toThrow(/duplicate|重复/i);
    expect(() => archiveEntriesToBundle([...entries, { ...directory, path: 'RUNTIME' }]))
      .toThrow(/conflict|冲突/i);
  });

  it('rejects corrupted CRC32 and size mismatches for both STORE and DEFLATE ZIP archives', async () => {
    const encoder = new TextEncoder();
    const buildTestZip = (
      entries: Array<{ path: string; data: Uint8Array; method: 0 | 8 }>,
      mutateCd?: (cdView: DataView, cdOffset: number) => void,
    ) => {
      const localParts: Uint8Array[] = [];
      const cdParts: Uint8Array[] = [];
      let offset = 0;
      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[i] = c >>> 0;
      }
      const crc32 = (buf: Uint8Array) => {
        let c = 0xffffffff;
        for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };
      for (const entry of entries) {
        const nameBytes = encoder.encode(entry.path);
        const payload =
          entry.method === 8 ? new Uint8Array(zlib.deflateRawSync(entry.data)) : entry.data;
        const crc = crc32(entry.data);
        const lfh = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(lfh.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(8, entry.method, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, payload.length, true);
        lv.setUint32(22, entry.data.length, true);
        lv.setUint16(26, nameBytes.length, true);
        lfh.set(nameBytes, 30);
        localParts.push(lfh, payload);

        const cd = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(cd.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(10, entry.method, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, payload.length, true);
        cv.setUint32(24, entry.data.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        cd.set(nameBytes, 46);
        cdParts.push(cd);
        offset += lfh.length + payload.length;
      }
      const cdOffset = offset;
      const cdSize = cdParts.reduce((s, b) => s + b.length, 0);
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, entries.length, true);
      ev.setUint16(10, entries.length, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, cdOffset, true);
      const total = cdOffset + cdSize + eocd.length;
      const out = new Uint8Array(total);
      let pos = 0;
      for (const p of [...localParts, ...cdParts, eocd]) {
        out.set(p, pos);
        pos += p.length;
      }
      if (mutateCd) mutateCd(new DataView(out.buffer), cdOffset);
      return out;
    };

    for (const name of unsafePaths) {
      const unsafe = buildTestZip([
        { path: 'root.json', data: encoder.encode('{}'), method: 0 },
        { path: name, data: encoder.encode('{}'), method: 0 },
      ]);
      await expect(parseZipArchive(unsafe)).rejects.toThrow(/path|路径/i);
    }
    for (const pair of [['images', 'images/icon.json'], ['images\\a/b.png', 'IMAGES'], ['images/', 'images']]) {
      const paths = ['root.json', ...pair].map((name) => 'wrapper/runtime/' + name);
      const zip = buildTestZip(paths.map((path) => ({ path, data: encoder.encode('{}'), method: 0 })));
      await expect(parseZipArchive(zip)).rejects.toThrow(/conflict|冲突/i);
    }
    const mismatched = buildTestZip([{ path: 'app/root.json', data: encoder.encode('{}'), method: 0 }]);
    mismatched[30] = 'b'.charCodeAt(0);
    await expect(parseZipArchive(mismatched)).rejects.toThrow(/path|路径/i);
    const aliases = buildTestZip(['café.json', 'CAFE\u0301.json'].map((path) => ({
      path, data: encoder.encode('{}'), method: 0,
    })));
    await expect(parseZipArchive(aliases)).rejects.toThrow(/duplicate|重复/i);

    const jsonBytes = encoder.encode(JSON.stringify({ bindings: { 'labelProps.text': 'roomTitle' } }));
    const tamperedJsonBytes = encoder.encode(
      JSON.stringify({ bindings: { 'labelProps.text': 'boomTitle' } }),
    );

    for (const method of [0, 8] as const) {
      // 1. Valid round-trip
      const okZip = buildTestZip([{ path: 'screens/climate_hub.json', data: jsonBytes, method }]);
      const parsed = await parseZipArchive(okZip);
      expect(new TextDecoder().decode(parsed[0].data)).toContain('roomTitle');

      // 2. Corrupted content (still valid JSON) with original CRC32 must be rejected naming the file
      const validZip = buildTestZip([{ path: 'screens/climate_hub.json', data: jsonBytes, method }]);
      const tamperedZip = buildTestZip([
        { path: 'screens/climate_hub.json', data: tamperedJsonBytes, method },
      ]);
      // Copy original CRC32 from validZip's central directory onto tamperedZip's central directory
      const findCd = (buf: Uint8Array) => {
        const v = new DataView(buf.buffer);
        return v.getUint32(buf.length - 6, true);
      };
      const origCrc = new DataView(validZip.buffer).getUint32(findCd(validZip) + 16, true);
      new DataView(tamperedZip.buffer).setUint32(findCd(tamperedZip) + 16, origCrc, true);
      await expect(parseZipArchive(tamperedZip)).rejects.toThrow(/CRC32.*screens\/climate_hub\.json/);

      // 3. Uncompressed size mismatch in central directory must be rejected naming the file
      const badLenZip = buildTestZip(
        [{ path: 'screens/climate_hub.json', data: jsonBytes, method }],
        (view, cdOff) => {
          view.setUint32(cdOff + 24, jsonBytes.length + 5, true);
        },
      );
      await expect(parseZipArchive(badLenZip)).rejects.toThrow(/screens\/climate_hub\.json/);
    }

    // 4. DEFLATE zip-bomb with spoofed tiny uncompressedSize in CD aborts during streaming inflation
    const bombData = new Uint8Array(256 * 1024); // compresses to < 300 bytes
    const bombZip = buildTestZip([{ path: 'bomb.json', data: bombData, method: 8 }], (view, cdOff) => {
      view.setUint32(cdOff + 24, 10, true); // lie that uncompressedSize is 10 bytes
    });
    await expect(parseZipArchive(bombZip)).rejects.toThrow(/bomb\.json/);

    // 5. EOCD count tampering (2 -> 1) and fake EOCD signature inside ZIP comment must be rejected
    const twoFileZip = buildTestZip([
      { path: 'a.json', data: encoder.encode('{}'), method: 0 },
      { path: 'b.json', data: encoder.encode('{}'), method: 0 },
    ]);
    const tamperedCountZip = new Uint8Array(twoFileZip);
    const tcView = new DataView(tamperedCountZip.buffer);
    tcView.setUint16(tamperedCountZip.length - 12, 1, true); // total entries = 1 while CD has 2
    tcView.setUint16(tamperedCountZip.length - 14, 1, true); // disk entries = 1
    await expect(parseZipArchive(tamperedCountZip)).rejects.toThrow(/Central Directory/);

    const fakeEocdComment = new Uint8Array(22);
    new DataView(fakeEocdComment.buffer).setUint32(0, 0x06054b50, true);
    const withFakeComment = new Uint8Array(twoFileZip.length + fakeEocdComment.length);
    withFakeComment.set(twoFileZip, 0);
    withFakeComment.set(fakeEocdComment, twoFileZip.length);
    new DataView(withFakeComment.buffer).setUint16(twoFileZip.length - 2, fakeEocdComment.length, true);
    // Genuine EOCD still matches because fake comment EOCD fails cdOffset + cdSize === pos
    const parsedWithFakeComment = await parseZipArchive(withFakeComment);
    expect(parsedWithFakeComment.map((e) => e.path)).toEqual(['a.json', 'b.json']);

    // 6. Duplicate entries rejected by archiveEntriesToBundle and buildZipArchive
    expect(() =>
      archiveEntriesToBundle([
        { path: 'root.json', data: encoder.encode('{"version":"0.1.1","assets":[]}') },
        { path: 'root.json', data: encoder.encode('{"version":"0.1.1","assets":[]}') },
      ]),
    ).toThrow(/duplicate|重复/i);
    expect(() =>
      buildZipArchive([
        { path: 'a.json', data: encoder.encode('{}') },
        { path: 'a.json', data: encoder.encode('{}') },
      ]),
    ).toThrow(/Duplicate|重复/i);

    // 7. Non-UTF-8 (GBK) filename with EFS bit unset & invalid UTF-8 JSON content are rejected
    const gbkNameZip = buildTestZip([{ path: 'screens/xxxx.json', data: encoder.encode('{}'), method: 0 }]);
    const gbkView = new DataView(gbkNameZip.buffer);
    const gbkCdOff = gbkView.getUint32(gbkNameZip.length - 6, true);
    // Clear bit 11 (EFS) and write GBK bytes for "屏幕" (0xc6 0xc1 0xc4 0xbb) over "xxxx"
    gbkView.setUint16(gbkCdOff + 8, 0, true);
    gbkNameZip.set([0xc6, 0xc1, 0xc4, 0xbb], gbkCdOff + 46 + 'screens/'.length);
    await expect(parseZipArchive(gbkNameZip)).rejects.toThrow(/UTF-8/);

    expect(() =>
      archiveEntriesToBundle([
        { path: 'root.json', data: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) },
      ]),
    ).toThrow(/UTF-8/);

    // 8. buildZipArchive rejects oversized filenames (>65535 bytes)
    expect(() =>
      buildZipArchive([{ path: 'a'.repeat(65536), data: new Uint8Array([1]) }]),
    ).toThrow(/65535/);

    // 9. Uniform archive limits across buildZipArchive, parseZipArchive, and archiveEntriesToBundle
    const tooManyEntries = Array.from({ length: 501 }, (_, idx) => ({
      path: `f_${idx}.txt`,
      data: new Uint8Array([1]),
    }));
    expect(() => buildZipArchive(tooManyEntries)).toThrow(/500|limit|上限/);
    expect(() => archiveEntriesToBundle(tooManyEntries)).toThrow(/500|limit|上限/);

    // 10. decodeStudioSidecar rejects out-of-range or non-integer canvasResolution and accepts valid fractional density
    const makeMetaEntries = (canvasResolution: Record<string, unknown>) => [
      { path: 'runtime/root.json', data: encoder.encode(JSON.stringify({ version: '0.1.1', assets: [] })) },
      { path: 'studio.meta.json', data: encoder.encode(JSON.stringify({ schemaVersion: '0.1.0', canvasResolution })) },
    ];
    expect(() => archiveEntriesToBundle(makeMetaEntries({ width: 100000, height: 100000, density: 1 }))).toThrow(
      /canvas resolution|画布分辨率/i,
    );
    expect(() => archiveEntriesToBundle(makeMetaEntries({ width: 480.5, height: 480, density: 1 }))).toThrow(
      /canvas resolution|画布分辨率/i,
    );
    expect(() => archiveEntriesToBundle(makeMetaEntries({ width: 64, height: 480, density: 1 }))).toThrow(
      /canvas resolution|画布分辨率/i,
    );
    expect(() => archiveEntriesToBundle(makeMetaEntries({ width: 480, height: 480, density: 99 }))).toThrow(
      /canvas resolution|画布分辨率/i,
    );
    const validMeta = archiveEntriesToBundle(
      makeMetaEntries({ width: 480, height: 480, density: 1.875 }),
    );
    expect(validMeta.studioMeta?.canvasResolution).toEqual({ width: 480, height: 480, density: 1.875 });

    // 11. Directory entries do not consume the 500-file limit in parseZipArchive, and header overhead fits under MAX_ARCHIVE_INPUT_BYTES
    const dirPlusFiles = [
      { path: 'runtime/', data: new Uint8Array(0), method: 0 as const },
      ...Array.from({ length: 500 }, (_, idx) => ({
        path: `runtime/f_${idx}.txt`,
        data: new Uint8Array([idx & 0xff]),
        method: 0 as const,
      })),
    ];
    const parsedDirPlus500 = await parseZipArchive(buildTestZip([...dirPlusFiles, dirPlusFiles[0]]));
    expect(parsedDirPlus500).toHaveLength(500);

    // 64 MiB payload (4 x 16 MiB entries) exported via STORE + ZIP headers must re-import cleanly
    const sixteenMiB = new Uint8Array(16 * 1024 * 1024);
    const maxPayloadZip = buildZipArchive([
      { path: 'a.bin', data: sixteenMiB },
      { path: 'b.bin', data: sixteenMiB },
      { path: 'c.bin', data: sixteenMiB },
      { path: 'd.bin', data: sixteenMiB },
    ]);
    expect(maxPayloadZip.byteLength).toBeGreaterThan(64 * 1024 * 1024);
    const reparsedMax = await parseZipArchive(maxPayloadZip);
    expect(reparsedMax).toHaveLength(4);
  });

  it('produces byte-identical ZIP archives with deterministic DOS timestamps', () => {
    const entries = [
      { path: 'runtime/root.json', data: new TextEncoder().encode('{"version":"0.1.1"}\n') },
      { path: 'runtime/screens/home.json', data: new TextEncoder().encode('{"id":"home"}\n') },
    ];
    const z1 = buildZipArchive(entries);
    const z2 = buildZipArchive(entries);
    expect(Buffer.from(z1)).toEqual(Buffer.from(z2));
  });

  it('tolerates corrupted binary assets in recovery snapshots and discards missing-savedAt entries safely', () => {
    const store = new Map<string, string>();
    const fakeWindow = {
      localStorage: {
        get length() {
          return store.size;
        },
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    };
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const dir = '/tmp/proj-recovery-test';
      const legacyKey = `brookesia_ui_studio_disk_snapshot_v1:${dir}`;
      // Missing savedAt AND one corrupted binary asset alongside a valid binary asset + JSON screens.
      store.set(
        legacyKey,
        JSON.stringify({
          version: 1,
          projectName: 'Recovered',
          activeScreenId: 'home',
          linkedDirPath: dir,
          pendingDiskChanges: true,
          files: { 'root.json': { version: '0.1.1', assets: [] } },
          binaryAssets: {
            'images/good.png': Buffer.from([1, 2, 3, 4]).toString('base64'),
            'images/bad.png': '!!!not-valid-base64!!!',
          },
          meta: {
            schemaVersion: '0.1.0',
            canvasResolution: { width: 480, height: 480, density: 1 },
            nodes: {},
          },
        }),
      );
      const loaded = loadLinkedWorkspaceRecoveries(dir);
      expect(loaded).toHaveLength(1);
      expect(loaded[0].projectName).toBe('Recovered');
      expect(loaded[0].savedAt).toBe(0);
      expect(loaded[0].bundle.files['root.json']).toEqual({ version: '0.1.1', assets: [] });
      expect(loaded[0].bundle.binaryAssets?.['images/good.png']).toEqual(new Uint8Array([1, 2, 3, 4]));
      expect(loaded[0].bundle.binaryAssets?.['images/bad.png']).toBeUndefined();
      expect(loaded[0].skippedBinaryAssets).toEqual(['images/bad.png']);

      // Discarding a snapshot without savedAt must succeed instead of failing on fabricated Date.now().
      discardLinkedWorkspaceSnapshot(loaded[0]);
      expect(loadLinkedWorkspaceRecoveries(dir)).toEqual([]);

      // Two saves within the same millisecond must not accidentally delete a newer snapshot.
      const res1 = saveWorkspaceSnapshot(
        'First',
        { files: { 'root.json': { version: '0.1.1', assets: ['a.json'] } } },
        { schemaVersion: '0.1.0', canvasResolution: { width: 480, height: 480, density: 1 }, nodes: {} },
        'home',
        { linkedDirPath: dir, pendingDiskChanges: true },
      );
      const loadedFirst = loadLinkedWorkspaceRecoveries(dir)[0];
      expect(loadedFirst.recoveryKey).toBe(res1.recoveryKey);
      // Overwrite the same key with a newer payload that shares the exact same savedAt millisecond.
      const newerPayload = JSON.stringify({
        ...JSON.parse(store.get(res1.recoveryKey!)!),
        projectName: 'SecondSameMs',
      });
      store.set(res1.recoveryKey!, newerPayload);
      discardLinkedWorkspaceSnapshot(loadedFirst);
      const remaining = loadLinkedWorkspaceRecoveries(dir);
      expect(remaining).toHaveLength(1);
      expect(remaining[0].projectName).toBe('SecondSameMs');
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('persists targetBoard in studio.meta.json for S31 projects and leaves legacy projects undefined', () => {
    const s31Preset = STARTER_TEMPLATES.find((t) => t.id === 'smart_home_launcher_s31');
    expect(s31Preset).toBeDefined();
    const { bundle, meta } = s31Preset!.create();
    expect(meta.targetBoard).toBe('esp32_s31_korvo1');

    const entries = bundleToArchiveEntries(bundle, meta, 'full-studio');
    const reopened = archiveEntriesToBundle(entries);
    expect(reopened.studioMeta?.targetBoard).toBe('esp32_s31_korvo1');

    // Legacy studio.meta.json without targetBoard decodes with undefined (falls back to default P4 board)
    const legacy = decodeStudioSidecar({
      schemaVersion: '0.1.0',
      canvasResolution: { width: 480, height: 480, density: 1 },
      nodes: {},
    });
    expect(legacy.targetBoard).toBeUndefined();

    // Unknown board identifiers are dropped cleanly
    const invalidBoard = decodeStudioSidecar({
      schemaVersion: '0.1.0',
      canvasResolution: { width: 480, height: 480, density: 1 },
      targetBoard: 'unknown_board_xyz',
      nodes: {},
    });
    expect(invalidBoard.targetBoard).toBeUndefined();
  });
});
