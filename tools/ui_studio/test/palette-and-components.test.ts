import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  alignSelectedNodesInBundle,
  createScreenInBundle,
  detachTemplateInstanceInBundle,
  diagnoseBundleCompatibility,
  extractTemplateFromNode,
  importJsonUiPayload,
  insertNodeIntoBundle,
  instantiateTemplateInBundle,
  listConstantsTokens,
  listImageAssetsInBundle,
  listScreensInBundle,
  listTemplatesInBundle,
  resetTemplateOverrideInBundle,
  serializeBundleForExport,
  updateTemplateOverrideInBundle,
} from '../src/ir/bundle-ops.ts';
import type { JsonUiTemplateAsset, WasmResolvedFrame } from '../src/ir/types.ts';
import { getBuiltInPlaceholderPng, WIDGET_PALETTE } from '../src/ir/widget-catalog.ts';

function makeFrame(partial: Partial<WasmResolvedFrame> & { path: string }): WasmResolvedFrame {
  const parts = partial.path.split('/').filter(Boolean);
  const id = parts[parts.length - 1] ?? '';
  const parentPath = parts.length > 1 ? `/${parts.slice(0, -1).join('/')}` : '';
  const x = partial.x ?? 0;
  const y = partial.y ?? 0;
  const width = partial.width ?? 100;
  const height = partial.height ?? 100;
  return {
    path: partial.path,
    parentPath: partial.parentPath ?? parentPath,
    id: partial.id ?? id,
    type: partial.type ?? 'container',
    localX: partial.localX ?? x,
    localY: partial.localY ?? y,
    x,
    y,
    width,
    height,
    contentX: partial.contentX ?? x,
    contentY: partial.contentY ?? y,
    contentWidth: partial.contentWidth ?? width,
    contentHeight: partial.contentHeight ?? height,
    layoutType: partial.layoutType ?? 'none',
    flexFlow: partial.flexFlow ?? 'column',
    placementMode: partial.placementMode ?? 'absolute',
  };
}

describe('Widget Palette, Image Assets, Alignment & Component Workflow', () => {
  it('generates schema-compliant JSON UI nodes for all 19 widget presets including placeholder PNG', () => {
    let { bundle } = createClimateHubBenchmarkBundle();

    for (const preset of WIDGET_PALETTE) {
      const res = insertNodeIntoBundle(bundle, '/freeform_canvas', (id) =>
        preset.buildNode(id, { inFlexParent: false, x: 20, y: 20 }),
      );
      expect(res.newPath).toBeTruthy();
      bundle = res.bundle;
    }

    const diagnostics = diagnoseBundleCompatibility(bundle);
    expect(diagnostics).toEqual([]);

    // Image preset automatically registers studio_placeholder in images/index.json + binaryAssets
    const images = listImageAssetsInBundle(bundle);
    expect(images.some((i) => i.id === 'studio_placeholder')).toBe(true);
    const pngBytes = bundle.binaryAssets?.['images/studio_placeholder.png'] as Uint8Array;
    expect(pngBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(getBuiltInPlaceholderPng().length).toBe(pngBytes.length);

    // Export + Re-import roundtrip preserves binaryAssets cleanly
    const exportedText = serializeBundleForExport(bundle);
    const reimported = importJsonUiPayload(exportedText);
    expect(reimported.binaryAssets?.['images/studio_placeholder.png']).toBeInstanceOf(Uint8Array);
  });

  it('extracts a container into viewTemplate (no root id), instantiates, overrides, resets, and detaches', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // 1. Extract thermo_widget into a reusable viewTemplate
    const extracted = extractTemplateFromNode(
      bundle,
      '/freeform_canvas/thermo_widget',
      'thermo_card',
    );
    expect(extracted.templateId).toBe('thermo_card');

    const tplAsset = extracted.bundle.files['templates/thermo_card.json'] as JsonUiTemplateAsset;
    expect(tplAsset.type).toBe('viewTemplate');
    expect(tplAsset.id).toBe('thermo_card');
    expect('id' in tplAsset.node).toBe(false); // critical parser rule!

    const templates = listTemplatesInBundle(extracted.bundle);
    expect(templates.some((t) => t.id === 'thermo_card')).toBe(true);
    expect(diagnoseBundleCompatibility(extracted.bundle)).toEqual([]);

    // 2. Instantiate a second instance of thermo_card
    const inst = instantiateTemplateInBundle(extracted.bundle, 'thermo_card', '/freeform_canvas', {
      inFlexParent: false,
      x: 240,
      y: 300,
    });
    expect(inst.newPath).toBe('/freeform_canvas/thermo_card_1');

    // 3. Apply child override on thermo_big label text & style
    const overridden = updateTemplateOverrideInBundle(
      inst.bundle,
      '/freeform_canvas/thermo_card_1',
      'thermo_big',
      { labelProps: { text: '19.5°C' }, style: { textColor: '#34D399' } },
    );
    const scr = listScreensInBundle(overridden).find((s) => s.screen.id === 'freeform_canvas')!;
    const refNode = scr.screen.children!.find((c) => c.id === 'thermo_card_1')!;
    expect(refNode.type).toBe('templateRef');
    expect(refNode.overrides?.thermo_big).toEqual({
      labelProps: { text: '19.5°C' },
      style: { textColor: '#34D399' },
    });

    // 4. Detach instance folds overrides into a standalone container
    const detached = detachTemplateInstanceInBundle(overridden, '/freeform_canvas/thermo_card_1');
    const detachedScr = listScreensInBundle(detached).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const standalone = detachedScr.screen.children!.find((c) => c.id === 'thermo_card_1')!;
    expect(standalone.type).toBe('container');
    expect(standalone.children!.find((c) => c.id === 'thermo_big')?.labelProps?.text).toBe(
      '19.5°C',
    );

    // 5. Reset override clears overrides map cleanly
    const reset = resetTemplateOverrideInBundle(
      overridden,
      '/freeform_canvas/thermo_card_1',
      'thermo_big',
    );
    const resetScr = listScreensInBundle(reset).find((s) => s.screen.id === 'freeform_canvas')!;
    expect(
      resetScr.screen.children!.find((c) => c.id === 'thermo_card_1')!.overrides?.thermo_big,
    ).toBeUndefined();
  });

  it('creates new screens, extracts color tokens, and aligns selected free-layout nodes', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    const tokens = listConstantsTokens(bundle);
    expect(tokens.some((t) => t.ref === '${constant.colors.accentCyan}' && t.isColor)).toBe(true);

    const created = createScreenInBundle(bundle, 'air_quality_detail', 'flex');
    expect(created.screenId).toBe('air_quality_detail');
    expect(diagnoseBundleCompatibility(created.bundle)).toEqual([]);

    const parentFrame = makeFrame({
      path: '/freeform_canvas',
      x: 0,
      y: 0,
      width: 480,
      height: 480,
      contentX: 16,
      contentY: 16,
      contentWidth: 448,
      contentHeight: 448,
    });
    const frameByPath = new Map<string, WasmResolvedFrame>([
      ['/freeform_canvas', parentFrame],
      [
        '/freeform_canvas/boost_cta_btn',
        makeFrame({
          path: '/freeform_canvas/boost_cta_btn',
          x: 320,
          y: 290,
          localX: 304,
          localY: 274,
          width: 128,
          height: 132,
        }),
      ],
    ]);

    const centered = alignSelectedNodesInBundle(
      bundle,
      ['/freeform_canvas/boost_cta_btn'],
      'centerX',
      frameByPath,
      parentFrame,
      1,
    );
    const free = listScreensInBundle(centered).find((s) => s.screen.id === 'freeform_canvas')!;
    const btn = free.screen.children!.find((c) => c.id === 'boost_cta_btn')!;
    // Parent content [16 .. 464], center = 240, button width=128 => targetX = 176 => localX = 160dp
    expect(btn.placement?.x).toBe('160dp');
  });
});
