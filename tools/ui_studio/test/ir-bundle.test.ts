import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  allocateUniqueImageId,
  buildScreenLayerTree,
  convertContainerLayoutMode,
  countImageUsagesInBundle,
  deleteImageAssetFromBundle,
  diagnoseBundleCompatibility,
  duplicateNodeInBundle,
  duplicateScreenInBundle,
  groupNodesIntoContainer,
  importJsonUiPayload,
  listImageAssetsInBundle,
  listScreensInBundle,
  registerImageAssetInBundle,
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
});
