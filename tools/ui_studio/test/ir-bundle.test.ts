import { describe, expect, it } from 'vitest';
import { listStudioImages } from '../src/agent/studio-asset-resolution.ts';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  allocateUniqueImageId,
  buildScreenLayerTree,
  collectUsedActionsInBundle,
  convertContainerLayoutMode,
  countImageUsagesInBundle,
  deleteImageAssetFromBundle,
  deleteNodesFromBundle,
  diagnoseBundleCompatibility,
  duplicateNodeInBundle,
  duplicateScreenInBundle,
  findNodeInBundle,
  groupNodesIntoContainer,
  importJsonUiPayload,
  listImageAssetsInBundle,
  listScreensInBundle,
  registerImageAssetInBundle,
  renameNodeInBundle,
  renameScreenInBundle,
  replaceImageAssetInBundle,
  resolveScreenFlowTransitionForSource,
  ungroupContainerNode,
  updateNodeInBundle,
} from '../src/ir/bundle-ops.ts';
import type { JsonUiScreenAsset, JsonUiScreenFlow, WasmResolvedFrame } from '../src/ir/types.ts';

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

  it('allocates non-colliding IDs and binary paths when uploading new images', () => {
    const existingBytes = new Uint8Array([1, 2, 3]);
    const uploadedBytes = new Uint8Array([9, 8, 7]);
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: ['images/index.json'],
        },
        'images/index.json': {
          type: 'imageSet',
          images: [{ id: 'banner', src: 'logo.png', width: 20, height: 20, preload: true }],
        },
      },
      binaryAssets: {
        'images/logo.png': existingBytes,
      },
    };

    const nextId = allocateUniqueImageId(bundle, 'banner');
    expect(nextId).toBe('banner_2');

    const uploaded = registerImageAssetInBundle(bundle, {
      id: 'banner',
      fileName: 'logo.png',
      bytes: uploadedBytes,
      width: 40,
      height: 40,
    });
    expect(uploaded.binaryAssets?.['images/logo.png']).toEqual(existingBytes);
    const imgSet = uploaded.files['images/index.json'] as {
      images: Array<{ id: string; src: string }>;
    };
    const added = imgSet.images.find((i) => i.id === 'banner_2')!;
    expect(added).toBeDefined();
    expect(added.src).not.toBe('logo.png');
    expect(uploaded.binaryAssets?.[`images/${added.src}`]).toEqual(uploadedBytes);
  });

  it('resolves replacement and deletion binary paths relative to the imageSet directory', () => {
    const oldBytes = new Uint8Array([1, 1, 1]);
    const newBytes = new Uint8Array([2, 2, 2]);
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: ['assets/icons.json'],
        },
        'assets/icons.json': {
          type: 'imageSet',
          images: [{ id: 'gear', src: 'gear.png', width: 16, height: 16, preload: true }],
        },
      },
      binaryAssets: {
        'assets/gear.png': oldBytes,
      },
    };

    const replaced = replaceImageAssetInBundle(bundle, 'gear', {
      fileName: 'gear_v2.png',
      bytes: newBytes,
      width: 24,
      height: 24,
    });
    expect(replaced.error).toBeUndefined();
    expect(replaced.bundle.binaryAssets?.['assets/gear_v2.png']).toEqual(newBytes);
    expect(replaced.bundle.binaryAssets?.['assets/gear.png']).toBeUndefined();
    expect(replaced.bundle.binaryAssets?.['images/gear_v2.png']).toBeUndefined();

    const deleted = deleteImageAssetFromBundle(replaced.bundle, 'gear');
    expect(deleted.error).toBeUndefined();
    expect(deleted.bundle.binaryAssets?.['assets/gear_v2.png']).toBeUndefined();
  });

  it('strips relativeTo on direct children and templateRef overrides when converting to flow layout', () => {
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: ['templates/badge.json', 'screens/home.json'],
        },
        'templates/badge.json': {
          type: 'viewTemplate',
          id: 'badge',
          node: {
            type: 'label',
            placement: { mode: 'relative', relativeTo: '${view.anchor}', align: 'rightMid' },
            labelProps: { text: 'Badge' },
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          node: {
            type: 'container',
            id: 'home',
            layout: { type: 'none' },
            children: [
              {
                type: 'container',
                id: 'panel',
                layout: { type: 'none' },
                children: [
                  { type: 'label', id: 'anchor', labelProps: { text: 'A' } },
                  {
                    type: 'label',
                    id: 'direct_rel',
                    placement: { mode: 'relative', relativeTo: '${view.anchor}', align: 'bottomMid' },
                    labelProps: { text: 'B' },
                  },
                  {
                    type: 'templateRef',
                    id: 'tpl_rel',
                    templateId: 'badge',
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const converted = convertContainerLayoutMode(
      bundle,
      '/home/panel',
      'flex',
      new Map<string, WasmResolvedFrame>(),
      1,
      'column',
    );
    const panel = (converted.files['screens/home.json'] as JsonUiScreenAsset).node!.children![0];
    const directRel = panel.children!.find((c) => c.id === 'direct_rel')!;
    const tplRel = panel.children!.find((c) => c.id === 'tpl_rel')!;
    expect(directRel.placement?.mode).toBe('flow');
    expect(directRel.placement?.relativeTo).toBeUndefined();
    expect(tplRel.overrides?.['.']?.placement?.mode).toBe('flow');
    expect(tplRel.overrides?.['.']?.placement?.relativeTo).toBe('');
  });

  it('rewrites nested setProperties targets and event targets on duplicate, rename, group, and ungroup', () => {
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: ['screens/home.json'],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          node: {
            type: 'container',
            id: 'home',
            layout: { type: 'none' },
            children: [
              { type: 'label', id: 'caption', labelProps: { text: 'Hi' } },
              {
                type: 'textInput',
                id: 'input_a',
                placement: { mode: 'relative', relativeTo: '/home/caption' },
              },
              {
                type: 'keyboard',
                id: 'kb',
                keyboardProps: { targetTextInput: '/home/input_a' },
              },
              {
                type: 'button',
                id: 'btn',
                events: [
                  {
                    trigger: 'clicked',
                    action: 'go_hi',
                    effects: [
                      {
                        type: 'setProperties',
                        updates: [{ target: '/home/caption', property: 'text', value: 'Yo' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    };

    const dup = duplicateScreenInBundle(bundle, 'home');
    expect(dup.newScreenId).toBe('home_2');
    const dupScreen = dup.bundle.files['screens/home_2.json'] as JsonUiScreenAsset;
    const dupBtn = dupScreen.node!.children!.find((c) => c.id === 'btn')!;
    expect(dupBtn.events?.[0].effects?.[0].updates?.[0].target).toBe('/home_2/caption');

    const renamed = renameScreenInBundle(bundle, 'home', 'main');
    expect(renamed.newScreenId).toBe('main');
    const renamedScreen = renamed.bundle.files['screens/main.json'] as JsonUiScreenAsset;
    const renamedBtn = renamedScreen.node!.children!.find((c) => c.id === 'btn')!;
    const renamedInput = renamedScreen.node!.children!.find((c) => c.id === 'input_a')!;
    expect(renamedBtn.events?.[0].effects?.[0].updates?.[0].target).toBe('/main/caption');
    expect(renamedInput.placement?.relativeTo).toBe('/main/caption');

    const grouped = groupNodesIntoContainer(
      bundle,
      ['/home/caption', '/home/input_a'],
      new Map<string, WasmResolvedFrame>(),
    );
    expect(grouped.groupPath).toBe('/home/group_1');
    const groupedScreen = grouped.bundle.files['screens/home.json'] as JsonUiScreenAsset;
    const groupedBtn = groupedScreen.node!.children!.find((c) => c.id === 'btn')!;
    const groupedKb = groupedScreen.node!.children!.find((c) => c.id === 'kb')!;
    expect(groupedBtn.events?.[0].effects?.[0].updates?.[0].target).toBe('/home/group_1/caption');
    expect(groupedKb.keyboardProps?.targetTextInput).toBe('/home/group_1/input_a');

    const ungrouped = ungroupContainerNode(
      grouped.bundle,
      '/home/group_1',
      new Map<string, WasmResolvedFrame>(),
    );
    const ungroupedScreen = ungrouped.bundle.files['screens/home.json'] as JsonUiScreenAsset;
    const ungroupedBtn = ungroupedScreen.node!.children!.find((c) => c.id === 'btn')!;
    const ungroupedKb = ungroupedScreen.node!.children!.find((c) => c.id === 'kb')!;
    expect(ungroupedBtn.events?.[0].effects?.[0].updates?.[0].target).toBe('/home/caption');
    expect(ungroupedKb.keyboardProps?.targetTextInput).toBe('/home/input_a');
  });

  it('replaces and deletes images defined in inline root.json assets and variants', () => {
    const oldRootBytes = new Uint8Array([1, 2]);
    const newRootBytes = new Uint8Array([3, 4]);
    const oldVarBytes = new Uint8Array([5, 6]);
    const newVarBytes = new Uint8Array([7, 8]);
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: [
            {
              type: 'imageSet',
              images: [{ id: 'inline_logo', src: 'logo.png', width: 16, height: 16, preload: true }],
            },
          ],
          variants: [
            {
              when: { widthDp: { min: 600 } },
              assets: [
                {
                  type: 'imageSet',
                  images: [
                    { id: 'var_banner', src: 'banner.png', width: 32, height: 16, preload: true },
                  ],
                },
              ],
            },
          ],
        },
      },
      binaryAssets: {
        'logo.png': oldRootBytes,
        'banner.png': oldVarBytes,
      },
    };

    expect(listImageAssetsInBundle(bundle).map((img) => img.id)).toEqual([
      'inline_logo',
      'var_banner',
    ]);

    const repRoot = replaceImageAssetInBundle(bundle, 'inline_logo', {
      fileName: 'logo_v2.png',
      bytes: newRootBytes,
      width: 24,
      height: 24,
    });
    expect(repRoot.error).toBeUndefined();
    expect(repRoot.bundle.binaryAssets?.['logo_v2.png']).toEqual(newRootBytes);
    expect(repRoot.bundle.binaryAssets?.['logo.png']).toBeUndefined();

    const repVar = replaceImageAssetInBundle(repRoot.bundle, 'var_banner', {
      fileName: 'banner_v2.png',
      bytes: newVarBytes,
      width: 64,
      height: 32,
    });
    expect(repVar.error).toBeUndefined();
    expect(repVar.bundle.binaryAssets?.['banner_v2.png']).toEqual(newVarBytes);
    expect(repVar.bundle.binaryAssets?.['banner.png']).toBeUndefined();

    const delRoot = deleteImageAssetFromBundle(repVar.bundle, 'inline_logo');
    expect(delRoot.error).toBeUndefined();
    expect(delRoot.bundle.binaryAssets?.['logo_v2.png']).toBeUndefined();
    const rootAfter = delRoot.bundle.files['root.json'] as {
      assets: Array<{ images?: Array<{ id: string }> }>;
      variants: Array<{ assets: Array<{ images?: Array<{ id: string }> }> }>;
    };
    // Removing the last image must drop the empty imageSet rather than leaving images: []
    expect(rootAfter.assets).toEqual([]);

    const delVar = deleteImageAssetFromBundle(delRoot.bundle, 'var_banner');
    expect(delVar.error).toBeUndefined();
    expect(delVar.bundle.binaryAssets?.['banner_v2.png']).toBeUndefined();
    const rootFinal = delVar.bundle.files['root.json'] as {
      variants: Array<{ assets: Array<{ images?: Array<{ id: string }> }> }>;
    };
    expect(rootFinal.variants[0].assets).toEqual([]);
    expect(listImageAssetsInBundle(delVar.bundle)).toEqual([]);
  });

  it('preserves root image binary when replacing or deleting a same-named image in a subdirectory and removes empty standalone imageSets', () => {
    const rootLogoBytes = new Uint8Array([10, 11, 12]);
    const subLogoBytes = new Uint8Array([20, 21, 22]);
    const replacementBytes = new Uint8Array([30, 31, 32]);
    const bundle = {
      files: {
        'root.json': {
          type: 'root',
          version: '0.1.1',
          assets: [
            {
              type: 'imageSet',
              images: [{ id: 'root_logo', src: 'logo.png', width: 16, height: 16, preload: true }],
            },
            'images/index.json',
          ],
        },
        'images/index.json': {
          type: 'imageSet',
          images: [{ id: 'sub_logo', src: 'logo.png', width: 32, height: 32, preload: true }],
        },
      },
      binaryAssets: {
        'logo.png': rootLogoBytes,
        'images/logo.png': subLogoBytes,
      },
    };

    expect(listImageAssetsInBundle(bundle).map((img) => img.id)).toEqual(['sub_logo', 'root_logo']);

    // Replacing sub_logo with new.png must NOT delete root 'logo.png'
    const replaced = replaceImageAssetInBundle(bundle, 'sub_logo', {
      fileName: 'new.png',
      bytes: replacementBytes,
      width: 48,
      height: 48,
    });
    expect(replaced.error).toBeUndefined();
    expect(replaced.bundle.binaryAssets?.['logo.png']).toEqual(rootLogoBytes);
    expect(replaced.bundle.binaryAssets?.['images/logo.png']).toBeUndefined();
    expect(replaced.bundle.binaryAssets?.['images/new.png']).toEqual(replacementBytes);

    // Deleting sub_logo (original bundle) must preserve root 'logo.png' AND drop empty images/index.json + root registration
    const deleted = deleteImageAssetFromBundle(bundle, 'sub_logo');
    expect(deleted.error).toBeUndefined();
    expect(deleted.bundle.binaryAssets?.['logo.png']).toEqual(rootLogoBytes);
    expect(deleted.bundle.binaryAssets?.['images/logo.png']).toBeUndefined();
    expect(deleted.bundle.files['images/index.json']).toBeUndefined();
    const nextRoot = deleted.bundle.files['root.json'] as { assets: unknown[] };
    expect(nextRoot.assets).not.toContain('images/index.json');
    expect(listImageAssetsInBundle(deleted.bundle).map((img) => img.id)).toEqual(['root_logo']);
  });

  it.each([
    ['literal.png', 'shared.png'],
    ['shared.png', 'shared.png'],
    ['shared.png', '../images/shared.png'],
    ['shared.png', '${constant.sharedSrc}'],
  ])(
    'deletes only the literal logo when a shared imageSet has variant-specific IDs (%s, %s)',
    (logoSrc, sharedSrc) => {
      const bundle = {
        files: {
          'root.json': {
            version: '0.1.1',
            assets: [{ type: 'constant', data: { sharedSrc: 'shared.png' } }],
            variants: [
              {
                when: '${expr(${env.widthPx} < 700)}',
                assets: [
                  { type: 'constant', data: { imageId: 'banner' } },
                  'images/shared.json',
                  'images/literal.json',
                  {
                    type: 'viewScreen',
                    id: 'home',
                    children: [{ type: 'image', id: 'hero', imageProps: { src: '${image.banner}' } }],
                  },
                ],
              },
              {
                when: '${expr(${env.widthPx} >= 700)}',
                assets: [
                  { type: 'constant', data: { imageId: 'logo' } },
                  'images/shared.json',
                  { type: 'viewScreen', id: 'home', children: [] },
                ],
              },
            ],
          },
          'images/shared.json': {
            type: 'imageSet',
            images: [{ id: '${constant.imageId}', src: sharedSrc, width: 64, height: 64 }],
          },
          'images/literal.json': {
            type: 'imageSet',
            images: [{ id: 'logo', src: logoSrc, width: 64, height: 64 }],
          },
        },
        binaryAssets: {
          [`images/${logoSrc}`]: new Uint8Array([1]),
          'images/shared.png': new Uint8Array([2]),
        },
      };

      const { bundle: next, error } = deleteImageAssetFromBundle(bundle, 'logo');
      expect(error).toBeUndefined();
      expect(next.files['images/literal.json']).toBeUndefined();
      const root = next.files['root.json'] as typeof bundle.files['root.json'];
      expect(root.variants[0].assets).not.toContain('images/literal.json');
      expect(next.files['images/shared.json']).toEqual(bundle.files['images/shared.json']);
      expect(next.binaryAssets).toEqual({ 'images/shared.png': new Uint8Array([2]) });
      expect(listStudioImages(next, { width: 480, height: 480, density: 1 })).toMatchObject([
        { id: 'banner', src: 'images/shared.png' },
      ]);
      expect(listStudioImages(next, { width: 960, height: 480, density: 1 })).toMatchObject([
        { id: 'logo', src: 'images/shared.png' },
      ]);
      expect(deleteImageAssetFromBundle(next, 'banner').error).toMatch(/referenced|引用/i);

      for (const id of ['logo', '${constant.imageId}']) {
        const blocked = deleteImageAssetFromBundle(next, id);
        expect(blocked.error).toMatch(/ambiguous|歧义/i);
        expect(blocked.bundle).toBe(next);
      }
    },
  );

  it('requires the same resolved image ID in every reachable scope, including constant chains', () => {
    const wide = { type: 'constant', data: { imageId: '${constant.alias}', alias: 'logo' } };
    const bundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['images/shared.json'],
          variants: [
            {
              when: '${expr(${env.widthPx} < 700)}',
              assets: [{ type: 'constant', data: { imageId: 'logo' } }],
            },
            { when: '${expr(${env.widthPx} >= 700)}', assets: [wide] },
          ],
        },
        'images/shared.json': {
          type: 'imageSet',
          images: [{ id: '${constant.imageId}', src: 'shared.png' }],
        },
      },
    };

    const deleted = deleteImageAssetFromBundle(bundle, 'logo');
    expect(deleted.error).toBeUndefined();
    expect(deleted.bundle.files['images/shared.json']).toBeUndefined();

    wide.data.alias = '${constant.missing}';
    const blocked = deleteImageAssetFromBundle(bundle, 'logo');
    expect(blocked.error).toBeTruthy();
    expect(blocked.bundle).toBe(bundle);
  });

  it('checks a resolved image reference when the asset panel passes its authored ID', () => {
    const bundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { imageId: 'banner', picture: '${image.banner}' } },
            'images.json',
            {
              type: 'viewScreen',
              id: 'home',
              children: [{ type: 'image', id: 'hero', imageProps: { src: '${constant.picture}' } }],
            },
          ],
        },
        'images.json': {
          type: 'imageSet',
          images: [{ id: '${constant.imageId}', src: 'banner.png', width: 64, height: 64 }],
        },
      },
    };
    const [authored] = listImageAssetsInBundle(bundle);
    const blocked = deleteImageAssetFromBundle(bundle, authored.id);
    expect(blocked.error).toMatch(/referenced|引用/i);
    expect(blocked.bundle).toBe(bundle);
  });

  it.each(['missing from', 'empty from'] as const)(
    'prefers explicit screenFlow route over wildcard (%s) in resolution and screen/node duplication',
    (wildcardKind) => {
      const wildcardTr =
        wildcardKind === 'empty from'
          ? { from: [] as string[], action: 'go', to: 'first' }
          : { action: 'go', to: 'first' };
      const flow: JsonUiScreenFlow = {
        type: 'screenFlow',
        id: 'main',
        initial: 'home',
        screens: ['home', 'first', 'second'],
        transitions: [wildcardTr, { from: ['home'], action: 'go', to: 'second' }],
      };
      const bundle = {
        files: {
          'root.json': {
            version: '0.1.1',
            assets: [
              'screens/home.json',
              'screens/first.json',
              'screens/second.json',
              'flows/main.json',
            ],
          },
          'screens/home.json': {
            type: 'viewScreen',
            id: 'home',
            children: [
              {
                type: 'button',
                id: 'open',
                events: [{ type: 'clicked', action: 'go' }],
              },
            ],
          },
          'screens/first.json': { type: 'viewScreen', id: 'first', children: [] },
          'screens/second.json': { type: 'viewScreen', id: 'second', children: [] },
          'flows/main.json': flow,
        },
      };

      // Explicit `home -> second` wins for `home`; other screens still resolve wildcard `-> first`
      expect(resolveScreenFlowTransitionForSource([flow], 'home', 'go')?.to).toBe('second');
      expect(resolveScreenFlowTransitionForSource([flow], 'first', 'go')?.to).toBe('first');
      expect(resolveScreenFlowTransitionForSource([flow], 'second', 'go')?.to).toBe('first');

      // Duplicating `home` must emit ONLY ONE transition for the remapped action pointing to `second`
      const dupScreen = duplicateScreenInBundle(bundle, 'home');
      expect(dupScreen.newScreenId).toBe('home_2');
      const dupFlow = dupScreen.bundle.files['flows/main.json'] as JsonUiScreenFlow;
      const home2Routes = (dupFlow.transitions ?? []).filter(
        (tr) => Array.isArray(tr.from) && tr.from.includes('home_2'),
      );
      expect(home2Routes).toEqual([{ from: ['home_2'], action: 'go_2', to: 'second' }]);
      // Wildcard route remains intact for other screens
      expect(resolveScreenFlowTransitionForSource([dupFlow], 'first', 'go')?.to).toBe('first');
      expect(diagnoseBundleCompatibility(dupScreen.bundle)).toEqual([]);

      // Duplicating `/home/open` reports only the effective target `second`
      const dupNode = duplicateNodeInBundle(bundle, '/home/open');
      expect(dupNode.skippedFlowRoutes).toEqual([
        {
          sourceScreenId: 'home',
          oldAction: 'go',
          newAction: 'go_2',
          targetScreenId: 'second',
        },
      ]);
    },
  );

  it('handles templateRef.slots traversal, constant screen/image refs, global explicit-first flow lookup, plain dot relativeTo, and normalized file collisions', () => {
    // 1. templateRef.slots visibility across actions, duplication, rename, delete, and static-action diagnostics
    const slotBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['templates/card.json', 'screens/home.json'],
        },
        'templates/card.json': {
          type: 'viewTemplate',
          id: 'card',
          node: { type: 'container', children: [] },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'my_card',
              templateId: 'card',
              slots: {
                content: [
                  {
                    type: 'button',
                    id: 'goBtn',
                    events: [{ type: 'clicked', action: 'go' }],
                  },
                ],
              },
            },
          ],
        },
      },
    };
    expect(collectUsedActionsInBundle(slotBundle).has('go')).toBe(true);
    expect(findNodeInBundle(slotBundle, '/home/my_card/goBtn')?.id).toBe('goBtn');

    const dupSlots = duplicateScreenInBundle(slotBundle, 'home');
    expect(dupSlots.newScreenId).toBe('home_2');
    const dupSlotBtn = findNodeInBundle(dupSlots.bundle, '/home_2/my_card/goBtn');
    expect(dupSlotBtn?.events?.[0].action).toBe('go_2');

    const renamedSlot = renameNodeInBundle(slotBundle, '/home/my_card/goBtn', 'renamedBtn');
    expect(renamedSlot.error).toBeUndefined();
    expect(renamedSlot.newPath).toBe('/home/my_card/renamedBtn');
    expect(findNodeInBundle(renamedSlot.bundle, '/home/my_card/renamedBtn')?.id).toBe('renamedBtn');
    expect(findNodeInBundle(renamedSlot.bundle, '/home/my_card/goBtn')).toBeNull();

    const deletedSlot = deleteNodesFromBundle(slotBundle, ['/home/my_card/goBtn']);
    expect(findNodeInBundle(deletedSlot, '/home/my_card/goBtn')).toBeNull();

    // 2. duplicateScreenInBundle avoids colliding with constant-resolved screen ID
    const constIdBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { ids: { b: 'home_2' } } },
            'screens/home.json',
            'screens/other.json',
          ],
        },
        'screens/home.json': { type: 'viewScreen', id: 'home', children: [] },
        'screens/other.json': { type: 'viewScreen', id: '${constant.ids.b}', children: [] },
      },
    };
    expect(duplicateScreenInBundle(constIdBundle, 'home').newScreenId).toBe('home_3');

    // 3. deleteImageAssetFromBundle detects constant-indirect image references
    const constImgBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { logoRef: '${image.logo}', logoId: 'logo' } },
            {
              type: 'imageSet',
              images: [{ id: '${constant.logoId}', src: 'logo.png', width: 16, height: 16 }],
            },
            'screens/home.json',
          ],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [{ type: 'image', id: 'pic', imageProps: { src: '${constant.logoRef}' } }],
        },
      },
      binaryAssets: { 'logo.png': new Uint8Array([1, 2, 3]) },
    };
    expect(deleteImageAssetFromBundle(constImgBundle, 'logo').error).toBeTruthy();

    // 4. resolveScreenFlowTransitionForSource is globally explicit-first and respects owning flow
    const flowA: JsonUiScreenFlow = {
      type: 'screenFlow',
      id: 'a',
      initial: 'home',
      screens: ['home', 'first'],
      transitions: [{ from: [], action: 'go', to: 'first' }],
    };
    const flowB: JsonUiScreenFlow = {
      type: 'screenFlow',
      id: 'b',
      initial: 'home',
      screens: ['home', 'second'],
      transitions: [{ from: ['home'], action: 'go', to: 'second' }],
    };
    expect(resolveScreenFlowTransitionForSource([flowA, flowB], 'home', 'go')?.to).toBe('second');
    expect(resolveScreenFlowTransitionForSource([flowA], 'unowned_screen', 'go')).toBeUndefined();

    // 5. renameNodeInBundle remaps plain dot-path placement.relativeTo
    const relBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['screens/home.json'] },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'container',
              id: 'panel',
              children: [
                { type: 'label', id: 'anchor', labelProps: { text: 'A' } },
                {
                  type: 'label',
                  id: 'follower',
                  labelProps: { text: 'B' },
                  placement: { mode: 'relative', relativeTo: 'panel.anchor' },
                },
              ],
            },
          ],
        },
      },
    };
    const renamedAnchor = renameNodeInBundle(relBundle, '/home/panel/anchor', 'anchor2');
    expect(findNodeInBundle(renamedAnchor.bundle, '/home/panel/follower')?.placement?.relativeTo).toBe(
      'panel.anchor2',
    );

    // 6. Duplicate normalized file paths are reported as structure error
    const dupNormPathBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['screens/home.json'] },
        'screens/home.json': { type: 'viewScreen', id: 'home', children: [] },
        './screens/home.json': { type: 'viewScreen', id: 'other', children: [] },
      },
    };
    expect(
      diagnoseBundleCompatibility(dupNormPathBundle).some(
        (d) => d.severity === 'error' && /duplicate normalized|归一化后重复/i.test(d.message),
      ),
    ).toBe(true);
  });

  it('handles root templateRef slots, constant-resolved duplicateNode/orphan screen IDs, multi-hop/variant-scoped image deletion, and multi-variant screenFlow cloning', () => {
    // 1. Root templateRef slots: tree, find, rename, duplicate, delete all work on root slot children
    const rootSlotBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['templates/shell.json', 'screens/home.json'] },
        'templates/shell.json': {
          type: 'viewTemplate',
          id: 'shell',
          node: { type: 'container', id: 'root', children: [] },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          node: {
            type: 'templateRef',
            id: 'home_root',
            templateId: 'shell',
            slots: {
              body: [{ type: 'button', id: 'goBtn', events: [{ trigger: 'clicked', action: 'go' }] }],
            },
          },
        },
      },
    };
    const rootScreen = rootSlotBundle.files['screens/home.json'] as JsonUiScreenAsset;
    expect(buildScreenLayerTree(rootScreen).children.map((c) => c.path)).toEqual(['/home/goBtn']);
    expect(findNodeInBundle(rootSlotBundle, '/home/goBtn')?.id).toBe('goBtn');
    const dupSlotNode = duplicateNodeInBundle(rootSlotBundle, '/home/goBtn');
    expect(dupSlotNode.newPath).toBe('/home/goBtn_copy');
    expect(findNodeInBundle(dupSlotNode.bundle, '/home/goBtn_copy')?.id).toBe('goBtn_copy');
    const renRootSlot = renameNodeInBundle(rootSlotBundle, '/home/goBtn', 'okBtn');
    expect(renRootSlot.error).toBeUndefined();
    expect(findNodeInBundle(renRootSlot.bundle, '/home/okBtn')?.id).toBe('okBtn');
    const delRootSlot = deleteNodesFromBundle(rootSlotBundle, ['/home/goBtn']);
    expect(findNodeInBundle(delRootSlot, '/home/goBtn')).toBeNull();

    // 2. duplicateNodeInBundle avoids constant-resolved sibling IDs; duplicateScreenInBundle checks orphan screen files
    const constSibBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { copyId: 'panel_copy', orphanId: 'home_2' } },
            'screens/home.json',
          ],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            { type: 'container', id: 'panel', children: [] },
            { type: 'container', id: '${constant.copyId}', children: [] },
          ],
        },
        // Orphan screen file not listed in root.json assets
        'screens/orphan.json': {
          type: 'viewScreen',
          id: '${constant.orphanId}',
          children: [],
        },
      },
    };
    expect(duplicateNodeInBundle(constSibBundle, '/home/panel').newPath).toBe('/home/panel_copy_2');
    expect(duplicateScreenInBundle(constSibBundle, 'home').newScreenId).toBe('home_3');

    // 3a. Multi-hop constant image reference chain is detected by deleteImageAssetFromBundle
    const twoHopImgBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { inner: '${image.logo}', outer: '${constant.inner}' } },
            { type: 'imageSet', images: [{ id: 'logo', src: 'logo.png', width: 16, height: 16 }] },
            'screens/home.json',
          ],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [{ type: 'image', id: 'pic', imageProps: { src: '${constant.outer}' } }],
        },
      },
      binaryAssets: { 'logo.png': new Uint8Array([1, 2, 3]) },
    };
    expect(deleteImageAssetFromBundle(twoHopImgBundle, 'logo').error).toBeTruthy();

    // 3b. N2 regression: deleting 'logo' in variant 1 must NOT delete variant 2's 'banner' via shared constant name
    const variantImgBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/home.json'],
          variants: [
            {
              when: 'theme == "light"',
              assets: [
                { type: 'constant', data: { targetId: 'logo' } },
                'images/light.json',
              ],
            },
            {
              when: 'theme == "dark"',
              assets: [
                { type: 'constant', data: { targetId: 'banner' } },
                'images/dark.json',
              ],
            },
          ],
        },
        'images/light.json': {
          type: 'imageSet',
          images: [{ id: '${constant.targetId}', src: 'logo.png', width: 16, height: 16 }],
        },
        'images/dark.json': {
          type: 'imageSet',
          images: [{ id: '${constant.targetId}', src: 'banner.png', width: 16, height: 16 }],
        },
        'screens/home.json': { type: 'viewScreen', id: 'home', children: [] },
      },
      binaryAssets: {
        'images/logo.png': new Uint8Array([1, 2, 3]),
        'images/banner.png': new Uint8Array([4, 5, 6]),
      },
    };
    const delVarRes = deleteImageAssetFromBundle(variantImgBundle, 'logo');
    expect(delVarRes.error).toBeUndefined();
    expect(delVarRes.bundle.files['images/light.json']).toBeUndefined();
    expect(delVarRes.bundle.binaryAssets?.['images/logo.png']).toBeUndefined();
    expect(delVarRes.bundle.binaryAssets?.['images/banner.png']).toEqual(new Uint8Array([4, 5, 6]));
    expect(delVarRes.bundle.files['images/dark.json']).toBeDefined();

    // 4. N1 regression: cloning a screen emits remapped transitions for EVERY mutually exclusive variant flow
    const multiVariantFlowBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/home.json', 'screens/dest_a.json', 'screens/dest_b.json'],
          variants: [
            { when: 'theme == "light"', assets: ['flows/light.json'] },
            { when: 'theme == "dark"', assets: ['flows/dark.json'] },
          ],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [{ type: 'button', id: 'b', events: [{ trigger: 'clicked', action: 'go' }] }],
        },
        'screens/dest_a.json': { type: 'viewScreen', id: 'dest_a', children: [] },
        'screens/dest_b.json': { type: 'viewScreen', id: 'dest_b', children: [] },
        'flows/light.json': {
          type: 'screenFlow',
          id: 'light',
          initial: 'home',
          screens: ['home', 'dest_a'],
          transitions: [{ from: ['home'], action: 'go', to: 'dest_a' }],
        },
        'flows/dark.json': {
          type: 'screenFlow',
          id: 'dark',
          initial: 'home',
          screens: ['home', 'dest_b'],
          transitions: [{ from: ['home'], action: 'go', to: 'dest_b' }],
        },
      },
    };
    const dupMultiFlow = duplicateScreenInBundle(multiVariantFlowBundle, 'home');
    expect(dupMultiFlow.newScreenId).toBe('home_2');
    const lightFlow = dupMultiFlow.bundle.files['flows/light.json'] as JsonUiScreenFlow;
    const darkFlow = dupMultiFlow.bundle.files['flows/dark.json'] as JsonUiScreenFlow;
    expect(lightFlow.transitions?.some((t) => t.from?.includes('home_2') && t.to === 'dest_a')).toBe(true);
    expect(darkFlow.transitions?.some((t) => t.from?.includes('home_2') && t.to === 'dest_b')).toBe(true);

    // 5. Orphan/unregistered imageSets: single unambiguous constant deletes cleanly; ambiguous multi-variant errors loudly
    const singleScopeOrphanBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            { type: 'constant', data: { targetId: 'logo' } },
            'screens/home.json',
          ],
        },
        'screens/home.json': { type: 'viewScreen', id: 'home', children: [] },
        'images/orphan_single.json': {
          type: 'imageSet',
          images: [{ id: '${constant.targetId}', src: 'logo.png', width: 16, height: 16 }],
        },
      },
      binaryAssets: { 'images/logo.png': new Uint8Array([1, 2, 3]) },
    };
    const delSingleOrphan = deleteImageAssetFromBundle(singleScopeOrphanBundle, 'logo');
    expect(delSingleOrphan.error).toBeUndefined();
    expect(delSingleOrphan.bundle.files['images/orphan_single.json']).toBeUndefined();
    expect(delSingleOrphan.bundle.binaryAssets?.['images/logo.png']).toBeUndefined();

    const ambiguousOrphanBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/home.json'],
          variants: [
            { when: 'theme == "light"', assets: [{ type: 'constant', data: { targetId: 'logo' } }] },
            { when: 'theme == "dark"', assets: [{ type: 'constant', data: { targetId: 'banner' } }] },
          ],
        },
        'screens/home.json': { type: 'viewScreen', id: 'home', children: [] },
        'images/orphan_ambiguous.json': {
          type: 'imageSet',
          images: [{ id: '${constant.targetId}', src: 'banner.png', width: 16, height: 16 }],
        },
      },
      binaryAssets: { 'images/banner.png': new Uint8Array([9, 8, 7]) },
    };
    const delAmbiguousOrphan = deleteImageAssetFromBundle(ambiguousOrphanBundle, 'logo');
    expect(delAmbiguousOrphan.error).toBeTruthy();
    expect(delAmbiguousOrphan.bundle.files['images/orphan_ambiguous.json']).toBeDefined();
    expect(delAmbiguousOrphan.bundle.binaryAssets?.['images/banner.png']).toEqual(new Uint8Array([9, 8, 7]));

    // 5b. Orphan screen referencing constant protects BOTH variant targets (no last-writer-wins overwrite)
    const orphanScreenRefBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [],
          variants: [
            {
              when: 'theme == "light"',
              assets: [
                { type: 'constant', data: { targetImg: '${image.logo}' } },
                { type: 'imageSet', images: [{ id: 'logo', src: 'logo.png', width: 16, height: 16 }] },
              ],
            },
            {
              when: 'theme == "dark"',
              assets: [
                { type: 'constant', data: { targetImg: '${image.banner}' } },
                { type: 'imageSet', images: [{ id: 'banner', src: 'banner.png', width: 16, height: 16 }] },
              ],
            },
          ],
        },
        'screens/orphan_viewer.json': {
          type: 'viewScreen',
          id: 'orphan_viewer',
          children: [{ type: 'image', id: 'pic', imageProps: { src: '${constant.targetImg}' } }],
        },
      },
      binaryAssets: { 'logo.png': new Uint8Array([1]), 'banner.png': new Uint8Array([2]) },
    };
    expect(deleteImageAssetFromBundle(orphanScreenRefBundle, 'logo').error).toBeTruthy();
    expect(deleteImageAssetFromBundle(orphanScreenRefBundle, 'banner').error).toBeTruthy();

    // 6. Hybrid screen with both `node` and legacy top-level `children` preserves unique legacy children and deduplicates by ID
    const hybridScreen: JsonUiScreenAsset = {
      type: 'viewScreen',
      id: 'hybrid',
      node: {
        type: 'container',
        id: 'root',
        children: [{ type: 'label', id: 'dup_lbl', labelProps: { text: 'New' } }],
      },
      children: [
        { type: 'label', id: 'dup_lbl', labelProps: { text: 'Old Clone' } },
        { type: 'label', id: 'legacy_lbl', labelProps: { text: 'Hi' } },
      ],
    };
    expect(buildScreenLayerTree(hybridScreen).children.map((c) => c.path)).toEqual([
      '/hybrid/dup_lbl',
      '/hybrid/legacy_lbl',
    ]);
  });
});
