import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  buildScreenLayerTree,
  diagnoseBundleCompatibility,
  importJsonUiPayload,
  listScreensInBundle,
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
});
