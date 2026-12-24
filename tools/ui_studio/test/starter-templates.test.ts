import { describe, expect, it } from 'vitest';
import { diagnoseBundleCompatibility, listScreensInBundle } from '../src/ir/bundle-ops.ts';
import { STARTER_TEMPLATES } from '../src/ir/starter-templates.ts';

describe('Starter Templates', () => {
  it('validates all built-in starter templates with zero schema diagnostics', () => {
    expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(4);

    for (const preset of STARTER_TEMPLATES) {
      const { bundle, meta } = preset.create();
      expect(meta.canvasResolution.width).toBeGreaterThanOrEqual(120);
      expect(meta.canvasResolution.height).toBeGreaterThanOrEqual(120);
      expect(listScreensInBundle(bundle).length).toBeGreaterThanOrEqual(1);
      expect(diagnoseBundleCompatibility(bundle)).toEqual([]);
    }
  });
});
