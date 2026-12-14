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
  parseZipArchive,
} from '../src/ir/package-archive.ts';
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
  });
});
