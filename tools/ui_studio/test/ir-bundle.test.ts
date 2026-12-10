import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  buildScreenLayerTree,
  countImageUsagesInBundle,
  deleteImageAssetFromBundle,
  diagnoseBundleCompatibility,
  importJsonUiPayload,
  listScreensInBundle,
  replaceImageAssetInBundle,
  updateNodeInBundle,
} from '../src/ir/bundle-ops.ts';

describe('Brookesia UI Studio IR operations', () => {
  it('validates the Climate Hub complex benchmark with 0 compatibility issues', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const screens = listScreensInBundle(bundle);
    expect(screens.map((s) => s.screen.id)).toEqual([
      'climate_hub',
      'scene_settings',
      'freeform_canvas',
    ]);

    const diagnostics = diagnoseBundleCompatibility(bundle);
    expect(diagnostics).toEqual([]);
  });

  it('updates nested nodes losslessly while preserving custom / unknown fields', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withCustom = updateNodeInBundle(bundle, '/climate_hub/hero_climate_card', (node) => ({
      ...node,
      futureGeneratorHint: { keepAlive: true },
      style: { ...node.style, radius: '24dp' },
    }));

    const serialized = JSON.stringify({ files: withCustom.files });
    const roundTripped = importJsonUiPayload(serialized);
    const tree = buildScreenLayerTree(listScreensInBundle(roundTripped)[0].screen);
    const hero = tree.children.find((c) => c.id === 'hero_climate_card');

    expect(hero).toBeDefined();
    expect(hero!.node.style?.radius).toBe('24dp');
    expect((hero!.node as Record<string, unknown>).futureGeneratorHint).toEqual({
      keepAlive: true,
    });
  });

  it('surfaces explicit diagnostics when button violates property whitelist', () => {
    const badScreen = JSON.stringify({
      type: 'viewScreen',
      id: 'bad_demo',
      children: [
        {
          type: 'button',
          id: 'illegal_btn',
          labelProps: { text: 'Direct text on button' },
        },
      ],
    });
    const imported = importJsonUiPayload(badScreen);
    const diagnostics = diagnoseBundleCompatibility(imported);
    expect(diagnostics.some((d) => d.severity === 'error' && d.path.includes('illegal_btn'))).toBe(
      true,
    );
  });

  it('preserves other image binaries when replacing an image with a colliding filename', () => {
    const bytesA = new Uint8Array([1, 2, 3]);
    const bytesB = new Uint8Array([4, 5, 6]);
    const replacementBytes = new Uint8Array([7, 8, 9]);
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: ['images/index.json'],
        },
        'images/index.json': {
          type: 'imageSet',
          images: [
            { id: 'img_a', src: 'a.png', width: 10, height: 10, preload: true },
            { id: 'img_b', src: 'b.png', width: 20, height: 20, preload: true },
          ],
        },
      },
      binaryAssets: {
        'images/a.png': bytesA,
        'images/b.png': bytesB,
      },
    };

    const res = replaceImageAssetInBundle(bundle, 'img_a', {
      fileName: 'b.png',
      bytes: replacementBytes,
      width: 30,
      height: 40,
    });
    expect(res.error).toBeUndefined();
    expect(res.bundle.binaryAssets?.['images/b.png']).toEqual(bytesB);
    const imgSet = res.bundle.files['images/index.json'] as {
      images: Array<{ id: string; src: string; width?: number; height?: number }>;
    };
    const nextA = imgSet.images.find((i) => i.id === 'img_a')!;
    expect(nextA.src).not.toBe('b.png');
    expect(nextA.width).toBe(30);
    expect(nextA.height).toBe(40);
    expect(res.bundle.binaryAssets?.[`images/${nextA.src}`]).toEqual(replacementBytes);
  });

  it('blocks deleting images referenced by inline root.json screens or templates', () => {
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: [
            'images/index.json',
            {
              type: 'viewScreen',
              id: 'inline_home',
              children: [{ type: 'image', id: 'logo', imageProps: { src: '${image.logo}' } }],
            },
            {
              type: 'viewTemplate',
              id: 'inline_card',
              node: {
                type: 'container',
                children: [{ type: 'image', id: 'icon', imageProps: { src: '${image.icon}' } }],
              },
            },
          ],
        },
        'images/index.json': {
          type: 'imageSet',
          images: [
            { id: 'logo', src: 'logo.png', width: 16, height: 16, preload: true },
            { id: 'icon', src: 'icon.png', width: 16, height: 16, preload: true },
            { id: 'unused', src: 'unused.png', width: 16, height: 16, preload: true },
          ],
        },
      },
      binaryAssets: {
        'images/logo.png': new Uint8Array([1]),
        'images/icon.png': new Uint8Array([2]),
        'images/unused.png': new Uint8Array([3]),
      },
    };

    const counts = countImageUsagesInBundle(bundle);
    expect(counts.get('logo')).toBe(1);
    expect(counts.get('icon')).toBe(1);
    expect(deleteImageAssetFromBundle(bundle, 'logo').error).toBeTruthy();
    expect(deleteImageAssetFromBundle(bundle, 'icon').error).toBeTruthy();
    const deleted = deleteImageAssetFromBundle(bundle, 'unused');
    expect(deleted.error).toBeUndefined();
    expect(deleted.bundle.binaryAssets?.['images/unused.png']).toBeUndefined();
  });
});
