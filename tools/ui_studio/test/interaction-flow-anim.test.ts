import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  collectOutOfBoundsFrames,
  createScreenInBundle,
  diagnoseBundleCompatibility,
  ensureMainScreenFlow,
  findActionSourcesInBundle,
  importJsonUiPayload,
  listScreenFlowsInBundle,
  removeScreenFlowTransition,
  repairMissingConstantRefInBundle,
  updateNodeInBundle,
  updateScreenFlowInitial,
  upsertScreenFlowTransition,
  wireWidgetNavigateToScreen,
} from '../src/ir/bundle-ops.ts';
import { applySemanticThemeToBundle, SEMANTIC_THEME_PRESETS } from '../src/ir/theme-presets.ts';
import type { WasmResolvedFrame } from '../src/ir/types.ts';

describe('Interaction, ScreenFlow & Animation Authoring', () => {
  it('wires a widget click directly into screenFlow and validates unique routes', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // Wire boost_cta_btn on freeform_canvas -> scene_settings
    const wired = wireWidgetNavigateToScreen(
      bundle,
      '/freeform_canvas/boost_cta_btn',
      'scene_settings',
    );
    expect(wired.action).toBe('nav_freeform_canvas_to_scene_settings');
    expect(diagnoseBundleCompatibility(wired.bundle)).toEqual([]);

    const flows = listScreenFlowsInBundle(wired.bundle);
    expect(
      flows[0].flow.transitions?.some(
        (t) => t.action === wired.action && t.to === 'scene_settings',
      ),
    ).toBe(true);

    // Updating initial & removing transitions stays compliant
    const updatedInit = updateScreenFlowInitial(wired.bundle, 'main', 'freeform_canvas');
    expect(listScreenFlowsInBundle(updatedInit)[0].flow.initial).toBe('freeform_canvas');
    expect(diagnoseBundleCompatibility(updatedInit)).toEqual([]);

    const removed = removeScreenFlowTransition(updatedInit, 'main', 2);
    expect(listScreenFlowsInBundle(removed)[0].flow.transitions?.length).toBe(2);
  });

  it('creates flows/main.json from scratch if missing and catches animation/flow contract violations', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withoutFlow = { files: { ...bundle.files } };
    delete withoutFlow.files['flows/main.json'];
    const rootCopy = structuredClone(withoutFlow.files['root.json']) as { assets: string[] };
    rootCopy.assets = rootCopy.assets.filter((a) => a !== 'flows/main.json');
    withoutFlow.files['root.json'] = rootCopy;

    const ensured = ensureMainScreenFlow(withoutFlow, 'climate_hub');
    expect(ensured.flowId).toBe('main');
    expect(listScreenFlowsInBundle(ensured.bundle)[0].flow.initial).toBe('climate_hub');

    // Duplicate transition (same from + action) triggers diagnostic error
    const dupRoute = upsertScreenFlowTransition(
      upsertScreenFlowTransition(ensured.bundle, 'main', {
        from: ['climate_hub'],
        action: 'go_settings',
        to: 'scene_settings',
      }),
      'main',
      { from: ['climate_hub'], action: 'go_settings', to: 'freeform_canvas' },
    );
    const diags = diagnoseBundleCompatibility(dupRoute);
    expect(diags.some((d) => d.severity === 'error' && d.path.includes('screenFlow'))).toBe(true);

    // Illegal animation fromMode='relative' / negative duration triggers diagnostic error
    const badAnimBundle = updateNodeInBundle(
      ensured.bundle,
      '/climate_hub/hero_climate_card',
      (n) => ({
        ...n,
        animations: [
          {
            id: 'bad_anim',
            trigger: 'mount',
            property: 'x',
            fromMode: 'relative' as 'absolute',
            to: 100,
            duration: -10,
          },
        ],
      }),
    );
    const animDiags = diagnoseBundleCompatibility(badAnimBundle);
    expect(animDiags.some((d) => d.message.includes('fromMode'))).toBe(true);
    expect(animDiags.some((d) => d.message.includes('非负整数'))).toBe(true);
  });

  it('avoids dangling constant refs when creating screens in constant-less bundles and detects/repairs missing refs', () => {
    const legacySingleScreen = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'legacy_home',
        style: { bgColor: '#090E17' },
        children: [],
      }),
    );

    // 1. Newly created screen should resolve to concrete #090E17 without referencing missing ${constant.colors.bgCanvas}
    const created = createScreenInBundle(legacySingleScreen, 'free_screen', 'none');
    expect(diagnoseBundleCompatibility(created.bundle)).toEqual([]);

    // 2. If an imported screen explicitly carries a dangling ${constant.colors.bgCanvas}, diagnostics catch it & repair fixes it
    const broken = updateNodeInBundle(created.bundle, '/free_screen', (n) => ({
      ...n,
      style: { ...n.style, bgColor: '${constant.colors.bgCanvas}' },
    }));
    const diags = diagnoseBundleCompatibility(broken);
    expect(
      diags.some(
        (d) =>
          d.severity === 'error' &&
          d.nodePath === '/free_screen' &&
          d.fixKind === 'replace-missing-constant',
      ),
    ).toBe(true);

    const repaired = repairMissingConstantRefInBundle(
      broken,
      '/free_screen',
      '${constant.colors.bgCanvas}',
      '#090E17',
    );
    expect(diagnoseBundleCompatibility(repaired)).toEqual([]);
  });

  it('detects out-of-bounds frames after viewport resize and indexes action sources for multi-screen maintenance', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const sources = findActionSourcesInBundle(bundle);
    expect(sources.get('open_scenes')?.[0]).toMatchObject({
      screenId: 'climate_hub',
      nodePath: '/climate_hub/top_bar/scene_nav_btn',
      labelText: '场景设置',
    });

    const mockFrames: WasmResolvedFrame[] = [
      {
        path: '/home',
        parentPath: '',
        id: 'home',
        type: 'viewScreen',
        localX: 0,
        localY: 0,
        x: 0,
        y: 0,
        width: 320,
        height: 480,
        contentX: 16,
        contentY: 16,
        contentWidth: 288,
        contentHeight: 448,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
      {
        path: '/home/wide_card',
        parentPath: '/home',
        id: 'wide_card',
        type: 'container',
        localX: 24,
        localY: 24,
        x: 40,
        y: 40,
        width: 360,
        height: 200,
        contentX: 52,
        contentY: 52,
        contentWidth: 336,
        contentHeight: 176,
        layoutType: 'none',
        flexFlow: 'column',
        placementMode: 'absolute',
      },
    ];
    const overflows = collectOutOfBoundsFrames(mockFrames, 320, 480);
    expect(overflows).toHaveLength(1);
    expect(overflows[0]).toMatchObject({
      path: '/home/wide_card',
      overflowRight: 80,
      overflowBottom: 0,
    });
  });

  it('applies all semantic theme presets cleanly without leaving missing constant references', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const constantless = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'plain_home',
        style: { bgColor: '#090E17' },
        children: [
          {
            type: 'label',
            id: 'title',
            labelProps: { text: 'Hello' },
            style: { textColor: '#F8FAFC' },
          },
        ],
      }),
    );

    for (const preset of SEMANTIC_THEME_PRESETS) {
      const res1 = applySemanticThemeToBundle(bundle, preset);
      expect(diagnoseBundleCompatibility(res1.bundle)).toEqual([]);

      const res2 = applySemanticThemeToBundle(constantless, preset);
      expect(res2.updatedScreens).toBe(1);
      expect(diagnoseBundleCompatibility(res2.bundle)).toEqual([]);
    }
  });
});
