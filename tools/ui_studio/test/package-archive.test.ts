import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    const { bundle: fullBundle, studioMeta } = archiveEntriesToBundle(fullEntries);
    expect(studioMeta?.schemaVersion).toBe('0.1.0');
    expect(diagnoseBundleCompatibility(fullBundle)).toEqual([]);
  });
});
