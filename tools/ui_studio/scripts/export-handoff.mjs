import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  diagnoseBundleCompatibility,
  ensurePlaceholderImageInBundle,
  insertNodeIntoBundle,
} from '../src/ir/bundle-ops.ts';
import { buildZipArchive, bundleToArchiveEntries } from '../src/ir/package-archive.ts';
import { getWidgetPreset } from '../src/ir/widget-catalog.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const handoffRoot = path.join(pkgRoot, 'handoff');
const goldenDir = path.join(handoffRoot, 'golden-climate-hub');

function writeEntriesToDir(targetDir, entries) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  for (const entry of entries) {
    const outPath = path.join(targetDir, entry.path);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, entry.data);
  }
}

function main() {
  const { bundle: baseBundle, meta } = createClimateHubBenchmarkBundle();

  // Enrich Golden Handoff bundle with an imageSet + PNG binary asset + image widget on freeform_canvas
  // so C generator & runtime exercise image assets alongside templates, flex, arc, slider, and bindings.
  let goldenBundle = ensurePlaceholderImageInBundle(baseBundle);
  const imagePreset = getWidgetPreset('image');
  const inserted = insertNodeIntoBundle(goldenBundle, '/freeform_canvas/status_pill', (id) =>
    imagePreset.buildNode(id, { inFlexParent: true, width: 28, height: 28 }),
  );
  goldenBundle = inserted.bundle;

  const diagnostics = diagnoseBundleCompatibility(goldenBundle);
  if (diagnostics.length > 0) {
    console.error('Golden handoff diagnostics failed:', diagnostics);
    process.exit(1);
  }

  fs.mkdirSync(handoffRoot, { recursive: true });

  // 1. Physical directory (`runtime/` + `studio.meta.json`)
  const fullEntries = bundleToArchiveEntries(goldenBundle, meta, 'full-studio');
  writeEntriesToDir(goldenDir, fullEntries);

  // 2. Standard ZIPs (`runtime-only` for generator + `full-studio` for round-trip)
  const runtimeEntries = bundleToArchiveEntries(goldenBundle, meta, 'runtime-only');
  const runtimeZip = buildZipArchive(runtimeEntries);
  const fullZip = buildZipArchive(fullEntries);

  const runtimeZipPath = path.join(handoffRoot, 'golden-climate-hub-runtime.zip');
  const fullZipPath = path.join(handoffRoot, 'golden-climate-hub-full.zip');
  fs.writeFileSync(runtimeZipPath, runtimeZip);
  fs.writeFileSync(fullZipPath, fullZip);

  console.log(
    JSON.stringify(
      {
        ok: true,
        goldenDir,
        runtimeFiles: runtimeEntries.map((e) => e.path),
        runtimeZipPath,
        runtimeZipBytes: runtimeZip.length,
        fullZipPath,
        fullZipBytes: fullZip.length,
      },
      null,
      2,
    ),
  );
}

main();
