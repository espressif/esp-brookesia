import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  batchApplyStyleColorInBundle,
  collectOutOfBoundsFrames,
  createScreenInBundle,
  detachTemplateAndUnbindInBundle,
  detachTemplateInstanceInBundle,
  detachTemplateWithPaths,
  diagnoseBundleCompatibility,
  ensureMainScreenFlow,
  extractTemplateFromNode,
  findActionSourcesInBundle,
  findNodeInBundle,
  importJsonUiPayload,
  listActiveTemplatesInBundle,
  listScreenFlowsInBundle,
  listTemplateInstanceTargets,
  listTemplatesInBundle,
  pushInstanceOverridesToTemplateInBundle,
  removeScreenFlowTransition,
  renameAnimationIdInBundle,
  repairMissingConstantRefInBundle,
  resetTemplateOverrideInBundle,
  updateNodeInBundle,
  updateScreenFlowInitial,
  updateTemplateOverrideInBundle,
  upsertScreenFlowTransition,
  wireWidgetNavigateToScreen,
} from '../src/ir/bundle-ops.ts';
import { applySemanticThemeToBundle, SEMANTIC_THEME_PRESETS } from '../src/ir/theme-presets.ts';
import type { JsonUiNode, JsonUiPackageBundle, WasmResolvedFrame } from '../src/ir/types.ts';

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

  it('renames animation IDs and updates both self and cross-node start/stopAnimation effects', () => {
    const bundle = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'anim_screen',
        children: [
          {
            type: 'button',
            id: 'card',
            animations: [
              {
                id: 'anim_1',
                trigger: 'manual',
                property: 'opacity',
                fromMode: 'absolute',
                from: 100,
                toMode: 'absolute',
                to: 255,
                duration: 240,
                delay: 0,
                easing: 'easeOut',
                repeat: 0,
                playback: false,
              },
            ],
            events: [
              {
                type: 'clicked',
                effects: [{ type: 'startAnimation', target: 'self', animationId: 'anim_1' }],
              },
            ],
          },
          {
            type: 'button',
            id: 'trigger_btn',
            events: [
              {
                type: 'clicked',
                effects: [
                  { type: 'startAnimation', target: '/anim_screen/card', animationId: 'anim_1' },
                  { type: 'stopAnimation', target: '/anim_screen/card', animationId: 'anim_1' },
                ],
              },
            ],
          },
        ],
      }),
    );

    const renamed = renameAnimationIdInBundle(bundle, '/anim_screen/card', 'anim_1', 'card_fade', 0);
    expect(renamed.updatedEffects).toBe(3);
    const screen = Object.values(renamed.bundle.files).find(
      (f) => (f as { type?: string }).type === 'viewScreen',
    ) as { children: Array<{ id: string; animations?: Array<{ id: string }>; events?: Array<{ effects?: Array<{ animationId?: string }> }> }> };
    expect(screen.children[0].animations?.[0].id).toBe('card_fade');
    expect(screen.children[0].events?.[0].effects?.[0].animationId).toBe('card_fade');
    expect(screen.children[1].events?.[0].effects?.[0].animationId).toBe('card_fade');
    expect(screen.children[1].events?.[0].effects?.[1].animationId).toBe('card_fade');

    // Duplicate target ID must be rejected by the helper itself, and a mismatched animIndex must not rename the wrong item.
    const dupScreen = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'dup_screen',
        children: [
          {
            type: 'button',
            id: 'card',
            animations: [
              { id: 'anim_1', trigger: 'manual', property: 'opacity', fromMode: 'absolute', from: 100, toMode: 'absolute', to: 255, duration: 200, delay: 0, easing: 'easeOut', repeat: 0, playback: false },
              { id: 'anim_2', trigger: 'manual', property: 'opacity', fromMode: 'absolute', from: 100, toMode: 'absolute', to: 255, duration: 200, delay: 0, easing: 'easeOut', repeat: 0, playback: false },
            ],
          },
        ],
      }),
    );
    const dupRes = renameAnimationIdInBundle(dupScreen, '/dup_screen/card', 'anim_1', 'anim_2', 0);
    expect(dupRes.renamed).toBe(false);
    expect(dupRes.error).toMatch(/already exists/i);
    // Passing wrong animIndex=1 when renaming anim_1 must still target anim_1, not anim_2.
    const safeIdx = renameAnimationIdInBundle(dupScreen, '/dup_screen/card', 'anim_1', 'anim_renamed', 1);
    expect(safeIdx.renamed).toBe(true);
    const safeScreen = Object.values(safeIdx.bundle.files).find(
      (f) => (f as { type?: string }).type === 'viewScreen',
    ) as { children: Array<{ animations?: Array<{ id: string }> }> };
    expect(safeScreen.children[0].animations?.map((a) => a.id)).toEqual(['anim_renamed', 'anim_2']);

    // Effects inside slots and templateRef.overrides[].events, plus target animation inside slots, are all updated.
    const slotBundle = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'slot_screen',
        children: [
          {
            type: 'templateRef',
            id: 'shell',
            templateId: 'shell_tpl',
            overrides: {
              header_btn: {
                events: [
                  {
                    type: 'clicked',
                    effects: [{ type: 'startAnimation', target: '/slot_screen/shell/slotted_card', animationId: 'pulse_1' }],
                  },
                ],
              },
            },
            slots: {
              body: [
                {
                  type: 'button',
                  id: 'slotted_card',
                  animations: [
                    { id: 'pulse_1', trigger: 'manual', property: 'opacity', fromMode: 'absolute', from: 120, toMode: 'absolute', to: 255, duration: 200, delay: 0, easing: 'easeOut', repeat: 0, playback: false },
                  ],
                  events: [
                    {
                      type: 'clicked',
                      effects: [{ type: 'startAnimation', target: 'self', animationId: 'pulse_1' }],
                    },
                  ],
                },
                {
                  type: 'button',
                  id: 'slotted_trigger',
                  events: [
                    {
                      type: 'clicked',
                      effects: [{ type: 'stopAnimation', target: '/slot_screen/shell/slotted_card', animationId: 'pulse_1' }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
    );
    const slotRes = renameAnimationIdInBundle(slotBundle, '/slot_screen/shell/slotted_card', 'pulse_1', 'pulse_v2');
    expect(slotRes.renamed).toBe(true);
    expect(slotRes.updatedEffects).toBe(3);
    const slotOut = JSON.stringify(slotRes.bundle.files);
    expect(slotOut).not.toContain('pulse_1');
    expect(slotOut).toContain('pulse_v2');

    // Missing / template-master-inherited animation returns explicit error instead of silent no-op.
    const missingRes = renameAnimationIdInBundle(slotBundle, '/slot_screen/shell/inherited_child', 'master_anim', 'master_anim_v2');
    expect(missingRes.renamed).toBe(false);
    expect(missingRes.error).toMatch(/not found/i);

    // Trimmed animationId matching and legacy templateRef.overrides + override children events are rewritten.
    const legacyBundle = importJsonUiPayload(
      JSON.stringify({
        type: 'viewScreen',
        id: 'legacy_screen',
        children: [
          {
            type: 'button',
            id: 'target_btn',
            animations: [
              { id: 'fade_1', trigger: 'manual', property: 'opacity', fromMode: 'absolute', from: 100, toMode: 'absolute', to: 255, duration: 200, delay: 0, easing: 'easeOut', repeat: 0, playback: false },
            ],
          },
          {
            type: 'templateRef',
            id: 'legacy_ref',
            templateId: 'some_tpl',
            templateRef: {
              overrides: {
                inner: {
                  events: [
                    {
                      type: 'clicked',
                      effects: [{ type: 'startAnimation', target: '/legacy_screen/target_btn', animationId: ' fade_1 ' }],
                    },
                  ],
                  children: [
                    {
                      type: 'button',
                      id: 'nested_btn',
                      events: [
                        {
                          type: 'clicked',
                          effects: [{ type: 'stopAnimation', target: '/legacy_screen/target_btn', animationId: 'fade_1' }],
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
      }),
    );
    const legacyRes = renameAnimationIdInBundle(legacyBundle, '/legacy_screen/target_btn', 'fade_1', 'fade_v2');
    expect(legacyRes.renamed).toBe(true);
    expect(legacyRes.updatedEffects).toBe(2);
    expect(JSON.stringify(legacyRes.bundle.files)).not.toContain('fade_1');
  });

  it('detaches a template instance preserving slots, handles root/nested templates, and throws on missing template', () => {
    const bundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['templates/inner.json', 'templates/card.json', 'templates/root_lbl.json', 'screens/home.json'],
        },
        'templates/inner.json': {
          type: 'viewTemplate',
          id: 'inner_tpl',
          node: {
            type: 'container',
            children: [
              {
                type: 'label',
                id: 'nested_val',
                labelProps: { text: '0' },
                bindings: { 'labelProps.text': 'nested_temp' },
              },
            ],
          },
        },
        'templates/card.json': {
          type: 'viewTemplate',
          id: 'card',
          node: {
            type: 'container',
            children: [
              {
                type: 'label',
                id: 'val',
                labelProps: { text: '0' },
                bindings: { 'labelProps.text': 'temp_val' },
              },
              {
                type: 'slot',
                id: 'actions',
                children: [{ type: 'label', id: 'default_placeholder', labelProps: { text: 'Placeholder' } }],
              },
              { type: 'templateRef', id: 'nested', templateId: 'inner_tpl' },
            ],
          },
        },
        'templates/root_lbl.json': {
          type: 'viewTemplate',
          id: 'root_lbl',
          node: {
            type: 'label',
            labelProps: { text: 'Root' },
            bindings: { 'labelProps.text': 'root_store_key' },
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'card_a',
              templateId: 'card',
              slots: {
                actions: [{ type: 'button', id: 'custom_slot_btn', children: [{ type: 'label', id: 'btn_lbl', labelProps: { text: 'OK' } }] }],
              },
            },
            { type: 'templateRef', id: 'card_b', templateId: 'card' },
            { type: 'templateRef', id: 'root_inst', templateId: 'root_lbl' },
          ],
        },
      },
    };
    // 1. Detach & unbind preserves supplied slot children instead of dropping them back to template placeholder.
    const next = detachTemplateAndUnbindInBundle(bundle, '/home/card_a', 'val', 'labelProps.text');
    expect(diagnoseBundleCompatibility(next)).toEqual([]);
    const home = next.files['screens/home.json'] as {
      children: Array<{ id: string; type: string; bindings?: Record<string, string>; children?: Array<{ id: string; type: string; bindings?: Record<string, string> }> }>;
    };
    expect(home.children[0].type).toBe('container');
    expect(home.children[0].children?.find((c) => c.id === 'val')?.bindings).toBeUndefined();
    expect(home.children[0].children?.some((c) => c.id === 'custom_slot_btn')).toBe(true);
    expect(home.children[0].children?.some((c) => c.id === 'default_placeholder')).toBe(false);
    expect(home.children[1].type).toBe('templateRef');

    // 2. Detach & unbind works on template root binding (relativePath === '.') and nested templateRef descendants.
    const rootUnbound = detachTemplateAndUnbindInBundle(bundle, '/home/root_inst', '.', 'labelProps.text');
    const rootHome = rootUnbound.files['screens/home.json'] as { children: Array<{ id: string; type: string; bindings?: Record<string, string> }> };
    expect(rootHome.children[2].type).toBe('label');
    expect(rootHome.children[2].bindings).toBeUndefined();

    const nestedUnbound = detachTemplateAndUnbindInBundle(bundle, '/home/card_a', 'nested/nested_val', 'labelProps.text');
    expect(diagnoseBundleCompatibility(nestedUnbound)).toEqual([]);
    expect(JSON.stringify(nestedUnbound.files['screens/home.json'])).not.toContain('nested_temp');

    // 3. Missing master template or missing target binding field throws explicit error (both detach & detach+unbind).
    const brokenBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['screens/home.json'] },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [{ type: 'templateRef', id: 'broken_inst', templateId: 'does_not_exist' }],
        },
      },
    };
    expect(() => detachTemplateInstanceInBundle(brokenBundle, '/home/broken_inst')).toThrow(
      /could not be found/i,
    );
    expect(() =>
      detachTemplateAndUnbindInBundle(brokenBundle, '/home/broken_inst', 'val', 'labelProps.text'),
    ).toThrow(/could not be found/i);
    expect(() =>
      detachTemplateAndUnbindInBundle(bundle, '/home/card_a', 'val', 'nonexistent.field'),
    ).toThrow(/Binding field "nonexistent\.field" was not found/i);

    // 4. listTemplatesInBundle enumerates nested template descendants with fromNestedTemplate metadata.
    const cardCatalog = listTemplatesInBundle(bundle).find((t) => t.id === 'card');
    expect(cardCatalog?.descendants.find((d) => d.relativePath === 'nested/nested_val')).toMatchObject({
      fromNestedTemplate: true,
      nestedTemplateId: 'inner_tpl',
    });

    // 5. Detach preserves direct placement/style on templateRef, merges legacy+top overrides deeply, and expands root-slot templates.
    const richBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['templates/card.json', 'templates/root_slot.json', 'screens/home.json'],
        },
        'templates/card.json': {
          type: 'viewTemplate',
          id: 'card',
          node: {
            type: 'container',
            style: { bgColor: '#111111', radius: '8dp' },
            children: [{ type: 'label', id: 'val', labelProps: { text: 'Init' }, style: { textColor: '#ffffff' } }],
          },
        },
        'templates/root_slot.json': {
          type: 'viewTemplate',
          id: 'root_slot_tpl',
          node: {
            type: 'slot',
            id: 'main',
            children: [{ type: 'label', id: 'fallback', labelProps: { text: 'Fallback' } }],
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'styled_card',
              templateId: 'card',
              placement: { x: '16dp', y: '24dp' },
              style: { borderColor: '#22c55e' },
              templateRef: { overrides: { val: { style: { textColor: '#38bdf8' } } } },
              overrides: { val: { labelProps: { text: 'Merged' } } },
            },
            {
              type: 'templateRef',
              id: 'slot_root_inst',
              templateId: 'root_slot_tpl',
              slots: { main: [{ type: 'button', id: 'supplied_root', children: [{ type: 'label', id: 't', labelProps: { text: 'Hi' } }] }] },
            },
          ],
        },
      },
    };
    const detachedRich = detachTemplateInstanceInBundle(richBundle, '/home/styled_card');
    const richHome = detachedRich.files['screens/home.json'] as {
      children: Array<{
        id: string;
        type: string;
        placement?: Record<string, unknown>;
        style?: Record<string, unknown>;
        children?: Array<{ id: string; labelProps?: Record<string, unknown>; style?: Record<string, unknown> }>;
      }>;
    };
    expect(richHome.children[0].placement).toEqual({ x: '16dp', y: '24dp' });
    expect(richHome.children[0].style).toMatchObject({ bgColor: '#111111', borderColor: '#22c55e' });
    // Both legacy style and top-level labelProps survived on the same relPath 'val'!
    expect(richHome.children[0].children?.[0].labelProps?.text).toBe('Merged');
    expect(richHome.children[0].children?.[0].style?.textColor).toBe('#38bdf8');

    const detachedSlotRoot = detachTemplateInstanceInBundle(richBundle, '/home/slot_root_inst');
    const slotRootHome = detachedSlotRoot.files['screens/home.json'] as {
      children: Array<{ id: string; type: string; children?: Array<{ id: string; type: string }> }>;
    };
    expect(slotRootHome.children[1].type).toBe('button');
    expect(slotRootHome.children[1].id).toBe('slot_root_inst');
    expect(slotRootHome.children[1].children?.[0]).toMatchObject({
      type: 'label', id: 't', labelProps: { text: 'Hi' },
    });

    // 6. Reject prototype pollution keys in direct props, overrides, and updateTemplateOverrideInBundle.
    const protoBundle = {
      files: {
        'root.json': { version: '0.1.1', assets: ['templates/card.json', 'screens/home.json'] },
        'templates/card.json': {
          type: 'viewTemplate',
          id: 'card',
          node: { type: 'container', style: { bgColor: '#111111' }, children: [{ type: 'label', id: 'val', labelProps: { text: 'A' } }] },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'pollute_direct',
              templateId: 'card',
              style: JSON.parse('{"__proto__":{"pollutedStyle":"yes"}}'),
            },
            {
              type: 'templateRef',
              id: 'pollute_ov',
              templateId: 'card',
              overrides: { val: JSON.parse('{"style":{"__proto__":{"pollutedOv":"yes"}}}') },
            },
            {
              type: 'templateRef',
              id: 'whitelisted_only',
              templateId: 'card',
              labelProps: { text: 'shouldNotAttachToContainer' },
              templateRef: { placement: { x: '4dp', y: '8dp' }, style: { radius: '12dp' } },
            },
          ],
        },
      },
    };
    expect(() => detachTemplateInstanceInBundle(protoBundle, '/home/pollute_direct')).toThrow(
      /Forbidden property key "__proto__"/i,
    );
    expect(({} as Record<string, unknown>).pollutedStyle).toBeUndefined();
    expect(() => detachTemplateInstanceInBundle(protoBundle, '/home/pollute_ov')).toThrow(
      /Forbidden property key "__proto__"/i,
    );
    expect(({} as Record<string, unknown>).pollutedOv).toBeUndefined();
    expect(() =>
      updateTemplateOverrideInBundle(
        protoBundle,
        '/home/whitelisted_only',
        'val',
        JSON.parse('{"style":{"__proto__":{"pollutedUpd":"yes"}}}'),
      ),
    ).toThrow(/Forbidden property key "__proto__"/i);
    expect(({} as Record<string, unknown>).pollutedUpd).toBeUndefined();

    // Non-whitelisted props (labelProps on container) are dropped, while legacy templateRef.{placement,style} survive.
    const cleanDetached = detachTemplateInstanceInBundle(protoBundle, '/home/whitelisted_only');
    const cleanHome = cleanDetached.files['screens/home.json'] as {
      children: Array<{ id: string; labelProps?: unknown; placement?: Record<string, unknown>; style?: Record<string, unknown> }>;
    };
    expect(cleanHome.children[2].labelProps).toBeUndefined();
    expect(cleanHome.children[2].placement).toEqual({ x: '4dp', y: '8dp' });
    expect(cleanHome.children[2].style).toMatchObject({ bgColor: '#111111', radius: '12dp' });

    // 7. Slot-wrapped nested template uses expanded relative path (without slot segment) and root-slot keeps own style/bindings.
    const slotNestedBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['templates/inner.json', 'templates/host.json', 'screens/home.json'],
        },
        'templates/inner.json': {
          type: 'viewTemplate',
          id: 'inner_tpl',
          node: {
            type: 'container',
            children: [{ type: 'label', id: 'iv', labelProps: { text: '0' }, bindings: { 'labelProps.text': 'slot_nested_key' } }],
          },
        },
        'templates/host.json': {
          type: 'viewTemplate',
          id: 'host_tpl',
          node: {
            type: 'container',
            children: [
              {
                type: 'slot',
                id: 'actions',
                children: [{ type: 'templateRef', id: 'nested', templateId: 'inner_tpl' }],
              },
            ],
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [{ type: 'templateRef', id: 'host_inst', templateId: 'host_tpl' }],
        },
      },
    };
    const hostCatalog = listTemplatesInBundle(slotNestedBundle).find((t) => t.id === 'host_tpl');
    expect(hostCatalog?.descendants.find((d) => d.relativePath === 'nested/iv')).toMatchObject({
      fromNestedTemplate: true,
      nestedTemplateId: 'inner_tpl',
      defaultSlotId: 'actions',
    });
    expect(hostCatalog?.descendants.some((d) => d.relativePath.startsWith('actions/'))).toBe(false);
    const slotNestedUnbound = detachTemplateAndUnbindInBundle(
      slotNestedBundle,
      '/home/host_inst',
      'nested/iv',
      'labelProps.text',
    );
    expect(diagnoseBundleCompatibility(slotNestedUnbound)).toEqual([]);
    expect(JSON.stringify(slotNestedUnbound.files['screens/home.json'])).not.toContain('slot_nested_key');

    const rootSlotBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['templates/root_slot_bound.json', 'screens/home.json'],
        },
        'templates/root_slot_bound.json': {
          type: 'viewTemplate',
          id: 'root_slot_bound',
          node: {
            type: 'slot',
            id: 'main',
            style: { bgColor: '#222222' },
            placement: { x: '6dp', y: '10dp' },
            bindings: { 'style.bgColor': 'root_slot_bind' },
            children: [{ type: 'label', id: 'lbl', labelProps: { text: 'Default' } }],
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'root_slot_inst',
              templateId: 'root_slot_bound',
              slots: { main: [{ type: 'label', id: 'supplied_lbl', labelProps: { text: 'Supplied' } }] },
              overrides: { '.': { labelProps: { text: 'OverriddenRoot' } } },
            },
          ],
        },
      },
    };
    // 8. Root-type-matched direct props (labelProps, rangeProps, mountMode, interactionRefs), slot-in-slot flattening,
    // legacy slot-prefixed paths (actions/nested/iv, main/supplied_lbl), and nested template whose root is a slot.
    const fullCompatBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            'templates/lbl_tpl.json',
            'templates/slider_tpl.json',
            'templates/nested_root_slot.json',
            'templates/slot_in_slot_host.json',
            'screens/home.json',
          ],
        },
        'templates/lbl_tpl.json': {
          type: 'viewTemplate',
          id: 'lbl_tpl',
          node: { type: 'label', labelProps: { text: 'DefaultLbl' } },
        },
        'templates/slider_tpl.json': {
          type: 'viewTemplate',
          id: 'slider_tpl',
          node: { type: 'slider', rangeProps: { value: 10, min: 0, max: 100 } },
        },
        'templates/nested_root_slot.json': {
          type: 'viewTemplate',
          id: 'nested_root_slot',
          node: {
            type: 'slot',
            id: 'inner_main',
            children: [{ type: 'label', id: 'iv', labelProps: { text: '0' }, bindings: { 'labelProps.text': 'deep_slot_key' } }],
          },
        },
        'templates/slot_in_slot_host.json': {
          type: 'viewTemplate',
          id: 'slot_in_slot_host',
          node: {
            type: 'container',
            children: [
              {
                type: 'slot',
                id: 'outer_slot',
                children: [
                  {
                    type: 'slot',
                    id: 'inner_slot',
                    children: [{ type: 'templateRef', id: 'nested', templateId: 'nested_root_slot' }],
                  },
                ],
              },
            ],
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'templateRef',
              id: 'lbl_inst',
              templateId: 'lbl_tpl',
              mountMode: 'dynamic',
              interactionRefs: ['tap_act'],
              labelProps: { text: 'DirectLabel' },
            },
            {
              type: 'templateRef',
              id: 'slider_inst',
              templateId: 'slider_tpl',
              rangeProps: { value: 55 },
            },
            {
              type: 'templateRef',
              id: 'sis_inst',
              templateId: 'slot_in_slot_host',
            },
          ],
        },
      },
    };
    const detachedLbl = detachTemplateInstanceInBundle(fullCompatBundle, '/home/lbl_inst');
    const lblNode = (detachedLbl.files['screens/home.json'] as { children: Array<Record<string, unknown>> }).children[0];
    expect(lblNode.labelProps).toEqual({ text: 'DirectLabel' });
    expect(lblNode.mountMode).toBe('dynamic');
    expect(lblNode.interactionRefs).toEqual(['tap_act']);

    const detachedSlider = detachTemplateInstanceInBundle(fullCompatBundle, '/home/slider_inst');
    const sliderNode = (detachedSlider.files['screens/home.json'] as { children: Array<Record<string, unknown>> }).children[1];
    expect(sliderNode.rangeProps).toMatchObject({ value: 55, min: 0, max: 100 });

    // Slot-in-slot expands completely (zero stray slot nodes) and supports BOTH canonical `nested/iv`
    // AND legacy slot-prefixed `outer_slot/inner_slot/nested/iv`!
    const detachedSis = detachTemplateInstanceInBundle(fullCompatBundle, '/home/sis_inst');
    expect(JSON.stringify((detachedSis.files['screens/home.json'] as { children: unknown[] }).children[2])).not.toContain('"type":"slot"');
    const unboundCanonical = detachTemplateAndUnbindInBundle(fullCompatBundle, '/home/sis_inst', 'nested/iv', 'labelProps.text');
    expect(JSON.stringify((unboundCanonical.files['screens/home.json'] as { children: unknown[] }).children[2])).not.toContain('deep_slot_key');
    const unboundSlotPrefixed = detachTemplateAndUnbindInBundle(
      fullCompatBundle,
      '/home/sis_inst',
      'outer_slot/inner_slot/nested/iv',
      'labelProps.text',
    );
    expect(JSON.stringify((unboundSlotPrefixed.files['screens/home.json'] as { children: unknown[] }).children[2])).not.toContain('deep_slot_key');

    // Root-slot catalog tags default children with defaultSlotId, and slot-prefixed override `main/supplied_lbl` applies cleanly.
    const rootSlotCatalog = listTemplatesInBundle(rootSlotBundle).find((t) => t.id === 'root_slot_bound');
    expect(rootSlotCatalog?.descendants.find((d) => d.id === 'lbl')?.defaultSlotId).toBe('main');
    const rootSlotWithPrefixedOv = structuredClone(rootSlotBundle);
    (
      rootSlotWithPrefixedOv.files['screens/home.json'] as {
        children: Array<{ overrides?: Record<string, unknown> }>;
      }
    ).children[0].overrides = {
      'main/supplied_lbl': { labelProps: { text: 'PrefixedOverride' } },
    };
    const detachedPrefixedOv = detachTemplateInstanceInBundle(rootSlotWithPrefixedOv, '/home/root_slot_inst');
    expect(JSON.stringify(detachedPrefixedOv.files['screens/home.json'])).toContain('PrefixedOverride');

    const rootSlotUnbound = detachTemplateAndUnbindInBundle(
      rootSlotBundle,
      '/home/root_slot_inst',
      '.',
      'style.bgColor',
    );
    const rootSlot = findNodeInBundle(rootSlotUnbound, '/home/root_slot_inst');
    expect(rootSlot?.type).toBe('label');
    expect(rootSlot?.style).toMatchObject({ bgColor: '#222222' });
    expect(rootSlot?.placement).toEqual({ x: '6dp', y: '10dp' });
    expect(rootSlot?.labelProps?.text).toBe('OverriddenRoot');
    expect(rootSlot?.bindings).toBeUndefined();
  });
});

describe('Edits on screens with multiple variant definitions', () => {
  const wide = { width: 800, height: 480, density: 1 };
  const narrow = { ...wide, width: 320 };
  const path = '/home/card';
  const screen = (id: string) => ({
    type: 'viewScreen', id: 'home', children: [
      { type: 'templateRef', id: 'card', templateId: id, overrides: { '.': { style: { radius: 3 } } } },
      {
        type: 'button', id: 'play',
        animations: [{ id: 'pulse', property: 'opacity', from: 10, to: 255, duration: 300 }],
        events: [{ type: 'clicked', effects: [{ type: 'startAnimation', target: 'self', animationId: 'pulse' }] }],
      },
      { type: 'button', id: 'stop', events: [{ type: 'clicked', effects: [
        { type: 'stopAnimation', target: '/home/play', animationId: 'pulse' },
      ] }] },
    ],
  });
  function fixture(inline = false): JsonUiPackageBundle {
    const master = (id: string, type: string) => ({
      type: 'viewTemplate', id, node: { type: 'container', children: [{ id: 'val', type }] },
    });
    return { files: {
      'narrow.json': screen('small'),
      ...(inline ? {} : { 'wide.json': screen('large') }),
      'root.json': { version: '0.1.1', assets: [], variants: [
        { when: '${expr(${env.widthPx} < 400)}', assets: [master('small', 'label'), 'narrow.json'] },
        { when: '${expr(${env.widthPx} >= 400)}', assets: [master('large', 'button'), inline ? screen('large') : 'wide.json'] },
      ] },
    } };
  }

  it.each([false, true])('requires a canvas when a screen ID is ambiguous (inline=%s)', (inline) => {
    const bundle = fixture(inline);
    const original = structuredClone(bundle);
    const patch = { labelProps: { text: 'New' } };
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'val', patch)).toThrow(/resolution/i);
    expect(() => resetTemplateOverrideInBundle(bundle, path, '.')).toThrow(/resolution/i);
    expect(() => batchApplyStyleColorInBundle(bundle, [path], 'bgColor', '#123456')).toThrow(/resolution/i);
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'val', patch, wide)).toThrow(/button.*labelProps/i);
    const edited = updateTemplateOverrideInBundle(bundle, path, 'val', patch, narrow);
    expect(findNodeInBundle(edited, path, narrow)?.overrides?.val).toEqual(patch);
    expect(resetTemplateOverrideInBundle(edited, path, 'val', narrow)).toEqual(bundle);
    expect(bundle).toEqual(original);
  });

  it.each([false, true])('rejects ambiguous edits after resolving variant screen IDs (inline=%s)', (inline) => {
    const bundle = fixture(inline);
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    const assets = manifest.variants[1].assets;
    const wideScreen = (inline ? assets[1] : bundle.files['wide.json']) as { id: string };
    wideScreen.id = '${constant.wideId}';
    assets.unshift({ type: 'constant', data: { wideId: 'home' } });
    const original = structuredClone(bundle);
    const patch = { labelProps: { text: 'New' } };
    expect(findNodeInBundle(bundle, path, narrow)?.templateId).toBe('small');
    expect(findNodeInBundle(bundle, path, wide)?.templateId).toBe('large');
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'val', patch)).toThrow(/resolution/i);
    expect(() => resetTemplateOverrideInBundle(bundle, path, '.')).toThrow(/resolution/i);
    expect(() => resetTemplateOverrideInBundle(bundle, path)).toThrow(/resolution/i);
    expect(() => batchApplyStyleColorInBundle(bundle, [path], 'bgColor', '#123456')).toThrow(/resolution/i);
    expect(() => detachTemplateInstanceInBundle(bundle, path)).toThrow(/resolution/i);
    expect(() => extractTemplateFromNode(bundle, '/home/play')).toThrow(/resolution/i);
    expect(() => pushInstanceOverridesToTemplateInBundle(bundle, path)).toThrow(/resolution/i);
    expect(() => renameAnimationIdInBundle(bundle, '/home/play', 'pulse', 'steady')).toThrow(/resolution/i);
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'val', patch, wide)).toThrow(/button.*labelProps/);
    const colored = batchApplyStyleColorInBundle(bundle, [path], 'bgColor', '#123456', wide).bundle;
    expect(colored.files['narrow.json']).toEqual(original.files['narrow.json']);
    expect(findNodeInBundle(colored, path, wide)?.overrides?.['.'].style)
      .toEqual({ radius: 3, bgColor: '#123456' });
    const owner = inline
      ? (colored.files['root.json'] as typeof manifest).variants[1].assets[2]
      : colored.files['wide.json'];
    expect(owner).toMatchObject({ id: '${constant.wideId}' });
    expect(bundle).toEqual(original);
  });

  it('deduplicates registrations of a shared file, including aliases and constant IDs', () => {
    const bundle = fixture();
    const manifest = bundle.files['root.json'] as { assets: unknown[]; variants: { assets: unknown[] }[] };
    const shared = { ...screen('small'), id: '${constant.screenId}' };
    manifest.assets = [{ type: 'constant', data: { screenId: 'home' } }, manifest.variants[0].assets[0]];
    manifest.variants[0].assets = ['./shared.json'];
    manifest.variants[1].assets = ['shared.json'];
    bundle.files = { 'root.json': manifest, 'shared.json': shared };
    const patch = { labelProps: { text: 'Shared' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'val', patch);
    expect(edited.files['shared.json']).toMatchObject({ id: shared.id });
    for (const canvas of [narrow, wide]) {
      expect(findNodeInBundle(edited, path, canvas)?.overrides?.val).toEqual(patch);
    }
    expect(resetTemplateOverrideInBundle(edited, path, 'val')).toEqual(bundle);
  });

  it('allows a literal screen when a variant constant resolves to a different ID', () => {
    const bundle = fixture();
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    manifest.variants[1].assets.unshift({ type: 'constant', data: { wideId: 'other' } });
    Object.assign(bundle.files['wide.json'] as object, { id: '${constant.wideId}' });
    const result = resetTemplateOverrideInBundle(bundle, path, '.');
    expect(findNodeInBundle(result, path, narrow)?.overrides).toBeUndefined();
    expect(result.files['wide.json']).toEqual(bundle.files['wide.json']);
  });

  it('only checks templates loaded with a unique inline screen when its ID is a constant', () => {
    const bundle = fixture(true);
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    const narrowAssets = manifest.variants[0].assets;
    const wideAssets = manifest.variants[1].assets;
    narrowAssets[1] = { ...screen('small'), id: '${constant.page}' };
    narrowAssets.unshift({ type: 'constant', data: { page: 'home' } });
    delete bundle.files['narrow.json'];
    Object.assign(wideAssets[0] as object, { id: 'small' });
    wideAssets[1] = { ...screen('small'), id: 'other' };
    const original = structuredClone(bundle);
    const patch = { labelProps: { text: 'Local' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'val', patch);
    expect(findNodeInBundle(edited, path, narrow)?.overrides?.val).toEqual(patch);
    expect(resetTemplateOverrideInBundle(edited, path, 'val')).toEqual(original);
    const detached = detachTemplateInstanceInBundle(edited, path);
    expect(findNodeInBundle(detached, path + '/val', narrow)?.labelProps).toEqual(patch.labelProps);
    const pushed = pushInstanceOverridesToTemplateInBundle(edited, path);
    expect(pushed.templateId).toBe('small');
    for (const result of [edited, detached, pushed.bundle]) {
      expect((result.files['root.json'] as typeof manifest).variants[1].assets).toEqual(wideAssets);
    }
    expect(bundle).toEqual(original);
  });

  it('does not edit a master registered only in another screen variant', () => {
    const bundle = fixture();
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    const narrowAssets = manifest.variants[0].assets;
    const wideAssets = manifest.variants[1].assets;
    bundle.files['small.json'] = narrowAssets.shift();
    wideAssets.push('small.json');
    Object.assign(bundle.files['wide.json'] as object, { id: 'other' });
    const original = structuredClone(bundle);
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'val', { labelProps: { text: 'New' } }))
      .toThrow(/not found/);
    expect(() => detachTemplateInstanceInBundle(bundle, path)).toThrow(/not be found/);
    expect(pushInstanceOverridesToTemplateInBundle(bundle, path).instanceCount).toBe(0);
    expect(bundle).toEqual(original);
  });

  it('requires a canvas if a single shared file changes its resolved ID across variants', () => {
    const bundle = fixture();
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    Object.assign(bundle.files['narrow.json'] as object, { id: '${constant.page}' });
    delete bundle.files['wide.json'];
    manifest.variants[0].assets.unshift({ type: 'constant', data: { page: 'home' } });
    manifest.variants[1].assets = [
      { type: 'constant', data: { page: 'other' } }, manifest.variants[0].assets[1], 'narrow.json',
    ];
    expect(() => resetTemplateOverrideInBundle(bundle, path)).toThrow(/resolution/i);
    expect(() => resetTemplateOverrideInBundle(bundle, '/other/card')).toThrow(/resolution/i);
  });

  it.each([false, true])('projects raw bundles for batch color edits (inline=%s)', (inline) => {
    const original = fixture(inline);
    const result = batchApplyStyleColorInBundle(original, [path, '/home/play'], 'bgColor', '#123456', wide);
    expect(result.updatedCount).toBe(2);
    expect(result.bundle.files['narrow.json']).toEqual(original.files['narrow.json']);
    expect(findNodeInBundle(result.bundle, path, wide)?.overrides?.['.'].style)
      .toEqual({ radius: 3, bgColor: '#123456' });
    expect(findNodeInBundle(result.bundle, '/home/play', wide)?.style?.bgColor).toBe('#123456');
    expect(Object.keys(result.bundle.files).sort()).toEqual(Object.keys(original.files).sort());
  });

  it.each([false, true])('renames only the active animation and its effects (inline=%s)', (inline) => {
    const original = fixture(inline);
    const result = renameAnimationIdInBundle(original, '/home/play', 'pulse', 'steady', 0, wide);
    expect(result).toMatchObject({ renamed: true, updatedEffects: 2 });
    expect(result.bundle.files['narrow.json']).toEqual(original.files['narrow.json']);
    for (const [canvas, id] of [[narrow, 'pulse'], [wide, 'steady']] as const) {
      expect(findNodeInBundle(result.bundle, '/home/play', canvas)?.animations?.[0].id).toBe(id);
      for (const button of ['play', 'stop']) {
        expect(findNodeInBundle(result.bundle, '/home/' + button, canvas)?.events?.[0].effects?.[0].animationId)
          .toBe(id);
      }
    }
  });
});

describe('Template slot targets', () => {
  const path = '/home/item';
  const resolution = { width: 480, height: 480, density: 1 };
  const label: JsonUiNode = {
    type: 'label', id: 'value', labelProps: { text: 'Provided' },
    bindings: { 'labelProps.text': 'reading' },
  };
  const slot: JsonUiNode = {
    type: 'slot', id: 'main', style: { bgColor: '#111111' },
    bindings: { 'style.bgColor': 'background' },
    children: [{ type: 'label', id: 'fallback', labelProps: { text: 'Fallback' } }],
  };

  function fixture(
    node: JsonUiNode,
    instance: Partial<JsonUiNode> = {},
    nested?: JsonUiNode,
  ): JsonUiPackageBundle {
    return {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['master.json', ...(nested ? ['nested.json'] : []), 'home.json'],
        },
        'master.json': { type: 'viewTemplate', id: 'master', node },
        ...(nested ? { 'nested.json': { type: 'viewTemplate', id: 'inner', node: nested } } : {}),
        'home.json': {
          type: 'viewScreen', id: 'home',
          children: [{ type: 'templateRef', id: 'item', templateId: 'master', ...instance }],
        },
      },
    };
  }

  function withVariants(alternate: JsonUiNode = label) {
    const bundle = fixture({ type: 'container', children: [label] }, {
      overrides: { '.': { placement: { x: 15 } } },
    });
    bundle.files['wide.json'] = {
      type: 'viewTemplate', id: 'master', node: { type: 'container', children: [alternate] },
    };
    bundle.files['root.json'] = {
      version: '0.1.1', assets: ['home.json'],
      variants: [
        { when: '${expr(${env.widthPx} < 400)}', assets: ['master.json'] },
        { when: '${expr(${env.widthPx} >= 400)}', assets: ['wide.json'] },
      ],
    };
    return bundle;
  }

  it('edits a shared override across same-ID template variants without a canvas', () => {
    const bundle = withVariants();
    const before = structuredClone(bundle);
    const patch = { labelProps: { text: 'Updated' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', patch);
    const recolored = batchApplyStyleColorInBundle(edited, [path], 'bgColor', '#abcdef');
    expect(recolored.updatedCount).toBe(1);
    expect(findNodeInBundle(recolored.bundle, path)?.overrides).toEqual({
      '.': { placement: { x: 15 }, style: { bgColor: '#abcdef' } }, value: patch,
    });
    expect(bundle).toEqual(before);
    const conflict = withVariants({ id: 'value', type: 'button' });
    expect(() => updateTemplateOverrideInBundle(conflict, path, 'value', patch))
      .toThrow(/button.*labelProps/);
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'missing', patch)).toThrow(/missing/);
  });

  it('applies a batch color to same-ID variants and keeps existing root overrides', () => {
    const result = batchApplyStyleColorInBundle(withVariants(), [path], 'textColor', '#334455');
    expect(findNodeInBundle(result.bundle, path)?.overrides?.['.']).toEqual({
      placement: { x: 15 }, style: { textColor: '#334455' },
    });
  });

  it.each(['base', 'variant'])('resolves a legacy standalone template using %s constants', (scope) => {
    const bundle = fixture({ type: 'container', children: [{ ...slot, children: [label] }] }, {
      templateId: '${constant.tpl}',
      overrides: {
        '.': { style: { radius: 4 } },
        'main/value': { labelProps: { text: 'Old' }, style: { textColor: '#ffffff' } },
      },
    });
    const assets = [{ type: 'constant', data: { tpl: 'master' } }, 'home.json'];
    bundle.files['root.json'] = scope === 'base'
      ? { version: '0.1.1', assets }
      : { version: '0.1.1', assets: [], variants: [{ when: '${expr(${env.widthPx} >= 400)}', assets }] };
    const original = structuredClone(bundle);
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', { labelProps: { text: 'New' } });
    const ref = findNodeInBundle(edited, path)!;
    expect(ref.templateId).toBe('${constant.tpl}');
    expect(ref.overrides).toEqual({
      '.': { style: { radius: 4 } },
      value: { labelProps: { text: 'New' }, style: { textColor: '#ffffff' } },
    });
    const reset = resetTemplateOverrideInBundle(edited, path, 'main/value');
    expect(findNodeInBundle(reset, path)?.overrides).toEqual({ '.': { style: { radius: 4 } } });
    const detached = detachTemplateInstanceInBundle(edited, path);
    expect(findNodeInBundle(detached, path + '/value')?.labelProps?.text).toBe('New');
    const pushed = pushInstanceOverridesToTemplateInBundle(edited, path);
    expect(pushed.bundle.files['master.json']).toMatchObject({ node: { style: { radius: 4 } } });
    expect(bundle).toEqual(original);
  });

  it.each(['standalone', 'unresolved file', 'unresolved inline', 'unresolved standalone'])(
    'removes only the shared fields after pushing to a unique %s master',
    (kind) => {
      const id = kind === 'standalone' ? 'master' : '${constant.missing}';
      const local = { placement: { x: 12 }, bindings: { 'commonProps.hidden': 'hidden' } };
      const text = { labelProps: { text: 'Custom' } };
      const bundle = fixture({ type: 'container', children: [label] }, {
        templateId: id,
        overrides: {
          '.': { ...local, style: { radius: '8dp' } },
          value: { ...text, style: { textColor: '#abcdef' } },
          stale: { style: { opacity: 200 } },
        },
      });
      const master = { type: 'viewTemplate', id, node: { type: 'container', children: [label] } };
      const manifest = bundle.files['root.json'] as { assets: unknown[] };
      if (kind === 'unresolved inline') {
        delete bundle.files['master.json'];
        manifest.assets[0] = master;
      } else {
        bundle.files['master.json'] = master;
        if (kind.endsWith('standalone')) manifest.assets = ['home.json'];
      }
      const before = structuredClone(bundle);
      const pushed = pushInstanceOverridesToTemplateInBundle(bundle, path);
      expect(pushed.templateId).toBe(id);
      const updated = kind === 'unresolved inline'
        ? (pushed.bundle.files['root.json'] as typeof manifest).assets[0]
        : pushed.bundle.files['master.json'];
      expect(updated).toMatchObject({
        id, node: { style: { radius: '8dp' }, children: [{ style: { textColor: '#abcdef' } }] },
      });
      expect(findNodeInBundle(pushed.bundle, path)?.overrides).toEqual({
        '.': local, value: text, stale: { style: { opacity: 200 } },
      });
      const again = pushInstanceOverridesToTemplateInBundle(pushed.bundle, path);
      expect(again.instanceCount).toBe(0);
      expect(again.bundle).toBe(pushed.bundle);
      expect(bundle).toEqual(before);
    },
  );

  it('lets subsequent master changes reach a standalone instance after pushing its last override', () => {
    const bundle = fixture({ type: 'container' }, {
      templateId: '${constant.tpl}', overrides: { '.': { style: { radius: '8dp' } } },
    });
    bundle.files['root.json'] = {
      version: '0.1.1', assets: [{ type: 'constant', data: { tpl: 'master' } }, 'home.json'],
    };
    const pushed = pushInstanceOverridesToTemplateInBundle(bundle, path).bundle;
    expect(findNodeInBundle(pushed, path)?.overrides).toBeUndefined();
    const master = pushed.files['master.json'] as { node: JsonUiNode };
    master.node.style = { radius: '12dp' };
    const detached = detachTemplateInstanceInBundle(pushed, path);
    expect(findNodeInBundle(detached, path)?.style?.radius).toBe('12dp');
  });

  it('resets only normalized literal keys when two standalone masters compete', () => {
    const root = { style: { radius: 3 } };
    const sibling = { labelProps: { text: 'Keep' } };
    const bundle = fixture({ type: 'container', children: [slot] }, {
      overrides: { '.': root, 'main//value': root, 'main/value/': root, value: sibling },
    });
    bundle.files['root.json'] = {
      version: '0.1.1', assets: ['home.json'],
      variants: [{ when: '${expr(${env.widthPx} > 400)}', assets: [{ type: 'constant', data: { flag: 1 } }] }],
    };
    bundle.files['other.json'] = structuredClone(bundle.files['master.json']);
    const before = structuredClone(bundle);
    const cleaned = resetTemplateOverrideInBundle(bundle, path, 'main/value');
    expect(findNodeInBundle(cleaned, path)?.overrides).toEqual({ '.': root, value: sibling });
    expect(resetTemplateOverrideInBundle(cleaned, path, 'main/value')).toEqual(cleaned);
    const last = resetTemplateOverrideInBundle(cleaned, path, '.');
    expect(findNodeInBundle(last, path)?.overrides).toEqual({ value: sibling });
    expect(findNodeInBundle(resetTemplateOverrideInBundle(last, path, 'value'), path)?.overrides)
      .toBeUndefined();
    expect(findNodeInBundle(resetTemplateOverrideInBundle(bundle, path), path)?.overrides).toBeUndefined();
    expect(() => updateTemplateOverrideInBundle(bundle, path, '.', root)).toThrow(/multiple standalone/i);
    expect(() => pushInstanceOverridesToTemplateInBundle(bundle, path)).toThrow(/multiple standalone/i);
    expect(() => detachTemplateInstanceInBundle(bundle, path)).toThrow(/multiple standalone/i);
    expect(bundle).toEqual(before);
  });

  it('uses the same physical master when only one variant defines its ID token', () => {
    const id = '${constant.tpl}';
    const bundle = fixture({ type: 'container', children: [{ ...label, id: '${constant.leaf}' }] }, {
      templateId: id, overrides: { '.': { style: { radius: 7 } } },
    });
    Object.assign(bundle.files['master.json'] as object, { id });
    Object.assign(bundle.files['root.json'] as object, { variants: [{
      when: '${expr(${env.widthPx} >= 400)}', assets: [{ type: 'constant', data: { tpl: 'wide', leaf: 'value' } }],
    }] });
    const patch = { labelProps: { text: 'Updated' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', patch);
    expect(findNodeInBundle(edited, path)?.overrides?.value).toEqual(patch);
    for (const canvas of [undefined, resolution]) {
      const pushed = pushInstanceOverridesToTemplateInBundle(bundle, path, canvas);
      expect(pushed.templateId).toBe('wide');
      expect(pushed.bundle.files['master.json']).toMatchObject({ id, node: { style: { radius: 7 } } });
      expect(findNodeInBundle(pushed.bundle, path)?.overrides).toBeUndefined();
    }
  });

  it('prefers a registered template and rejects conflicting standalone definitions', () => {
    const bundle = fixture({ type: 'container', children: [label] }, { templateId: '${constant.tpl}' });
    const manifest = bundle.files['root.json'] as { assets: unknown[] };
    manifest.assets.unshift({ type: 'constant', data: { tpl: 'master' } });
    bundle.files['orphan.json'] = {
      type: 'viewTemplate', id: 'master', node: { type: 'container', children: [{ type: 'button', id: 'value' }] },
    };
    const edit = () => updateTemplateOverrideInBundle(bundle, path, 'value', { labelProps: { text: 'New' } });
    expect(findNodeInBundle(edit(), path)?.overrides?.value.labelProps).toEqual({ text: 'New' });
    manifest.assets = manifest.assets.filter((entry) => entry !== 'master.json');
    expect(edit).toThrow(/multiple|ambiguous|not found/i);
  });

  it.each([false, true])('prefers a registered variant over a standalone file across scopes (inline=%s)', (inline) => {
    const bundle = fixture({ type: 'container', children: [{ type: 'button', id: 'value' }] }, {
      overrides: { '.': { style: { radius: 4 } }, 'main/value': { style: { textColor: '#ffffff' } } },
    });
    const wide = {
      type: 'viewTemplate', id: 'master',
      node: { type: 'container', children: [{ ...slot, children: [label] }] },
    };
    if (!inline) bundle.files['wide.json'] = wide;
    bundle.files['root.json'] = {
      version: '0.1.1', assets: ['home.json'],
      variants: [{ when: '${expr(${env.widthPx} >= 400)}', assets: [inline ? wide : 'wide.json'] }],
    };
    const before = structuredClone(bundle);
    const plain = detachTemplateInstanceInBundle(bundle, path);
    expect(findNodeInBundle(plain, path + '/value')?.type).toBe('label');
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', { labelProps: { text: 'Edited' } });
    expect(findNodeInBundle(edited, path)?.overrides?.value).toEqual({
      style: { textColor: '#ffffff' }, labelProps: { text: 'Edited' },
    });
    const reset = resetTemplateOverrideInBundle(edited, path, 'main/value');
    expect(findNodeInBundle(reset, path)?.overrides).toEqual({ '.': { style: { radius: 4 } } });
    const detached = detachTemplateAndUnbindInBundle(edited, path, 'value', 'labelProps.text');
    expect(findNodeInBundle(detached, path + '/value')?.labelProps?.text).toBe('Edited');
    expect(findNodeInBundle(detached, path + '/value')?.bindings).toBeUndefined();
    const pushed = pushInstanceOverridesToTemplateInBundle(edited, path);
    expect(listActiveTemplatesInBundle(pushed.bundle, resolution)[0].asset.node.style?.radius).toBe(4);
    expect(pushed.bundle.files['master.json']).toEqual(before.files['master.json']);
    expect(findNodeInBundle(pushed.bundle, path)?.overrides?.['.']).toEqual({ style: { radius: 4 } });
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'value', { buttonProps: {} }))
      .toThrow(/label.*buttonProps/);
    expect(() => detachTemplateInstanceInBundle(bundle, path, { ...resolution, width: 320 }))
      .toThrow(/could not be found/);
    expect(bundle).toEqual(before);
  });

  it('uses the constants of the selected registration for detach and push even when the base lacks them', () => {
    const bundle = fixture({ type: 'button' }, {
      templateId: '${constant.tpl}', overrides: {
        '.': { style: { radius: 8 } }, value: { labelProps: { text: 'Local' } },
      },
    });
    bundle.files['wide.json'] = {
      type: 'viewTemplate', id: 'master',
      node: { type: 'container', children: [{ ...label, id: '${constant.leaf}', type: '${constant.kind}' }] },
    };
    bundle.files['root.json'] = {
      version: '0.1.1', assets: ['home.json'], variants: [{
        when: '${expr(${env.widthPx} >= 400)}',
        assets: [{ type: 'constant', data: { tpl: 'master', leaf: 'value', kind: 'label' } }, 'wide.json'],
      }],
    };
    const pushed = pushInstanceOverridesToTemplateInBundle(bundle, path);
    expect(pushed.templateId).toBe('master');
    expect(pushed.bundle.files['wide.json']).toMatchObject({ node: { style: { radius: 8 } } });
    const detached = detachTemplateAndUnbindInBundle(bundle, path, 'value', 'labelProps.text');
    const [child] = findNodeInBundle(detached, path)!.children!;
    expect(child).toMatchObject({ id: '${constant.leaf}', type: '${constant.kind}', labelProps: { text: 'Local' } });
    expect(child.bindings).toBeUndefined();
  });

  it.each([false, true])('matches identical unresolved IDs literally without hiding diagnostics (registered=%s)', (registered) => {
    const id = '${constant.missing}';
    const bundle = fixture({ type: 'container', children: [label] }, { templateId: id });
    Object.assign(bundle.files['master.json'] as object, { id });
    if (!registered) bundle.files['root.json'] = { version: '0.1.1', assets: ['home.json'] };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', { labelProps: { text: 'Changed' } });
    expect(findNodeInBundle(edited, path)?.templateId).toBe(id);
    expect(diagnoseBundleCompatibility(edited).some((d) => d.message.includes(id))).toBe(true);
    expect(findNodeInBundle(detachTemplateInstanceInBundle(edited, path), path + '/value')?.labelProps)
      .toEqual({ text: 'Changed' });
    const different = updateNodeInBundle(bundle, path, (ref) => ({ ...ref, templateId: '${constant.other}' }));
    expect(() => updateTemplateOverrideInBundle(different, path, 'value', { style: {} })).toThrow(/not found/);
  });

  it('rejects distinct standalone files selected by different scopes even for a compatible patch', () => {
    const bundle = withVariants();
    const manifest = bundle.files['root.json'] as { variants: { assets: unknown[] }[] };
    manifest.variants[0].assets = [{ type: 'constant', data: { tpl: 'master' } }];
    manifest.variants[1].assets = [{ type: 'constant', data: { tpl: 'other' } }];
    Object.assign(bundle.files['wide.json'] as object, { id: 'other' });
    const shared = updateNodeInBundle(bundle, path, (node) => ({ ...node, templateId: '${constant.tpl}' }));
    const original = structuredClone(shared);
    expect(() => updateTemplateOverrideInBundle(shared, path, '.', { style: { radius: 3 } }))
      .toThrow(/multiple standalone/);
    expect(() => detachTemplateInstanceInBundle(shared, path)).toThrow(/multiple standalone/);
    expect(shared).toEqual(original);
  });

  it('deduplicates a repeated registration but requires a canvas to choose between distinct masters', () => {
    const bundle = withVariants();
    expect(() => detachTemplateInstanceInBundle(bundle, path)).toThrow(/multiple definitions/i);
    expect(() => pushInstanceOverridesToTemplateInBundle(bundle, path)).toThrow(/multiple definitions/i);
    const manifest = bundle.files['root.json'] as { variants: { assets: string[] }[] };
    manifest.variants[1].assets = ['./master.json'];
    expect(findNodeInBundle(detachTemplateInstanceInBundle(bundle, path), path + '/value')?.type).toBe('label');
  });

  it('uses a constant template ID for lookup without replacing it in the instance', () => {
    const bundle = fixture({ type: 'container', children: [label] }, { templateId: '${constant.tpl}' });
    (bundle.files['root.json'] as { assets: unknown[] }).assets.unshift({
      type: 'constant', data: { tpl: 'master' },
    });
    const patch = { labelProps: { text: 'Updated' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', patch);
    const { bundle: colored } = batchApplyStyleColorInBundle(edited, [path], 'bgColor', '#abcdef');
    const ref = findNodeInBundle(colored, path)!;
    expect(ref.templateId).toBe('${constant.tpl}');
    expect(ref.overrides).toEqual({ '.': { style: { bgColor: '#abcdef' } }, value: patch });
    for (const catalog of [listTemplatesInBundle(colored), listActiveTemplatesInBundle(colored, resolution)]) {
      expect(listTemplateInstanceTargets(catalog, ref)[1]).toMatchObject({
        relativePath: 'value', override: patch,
      });
    }
    expect(findNodeInBundle(detachTemplateInstanceInBundle(colored, path), path + '/value')?.labelProps)
      .toEqual(patch.labelProps);
  });

  it('checks and merges constant widget types without freezing the resolved type', () => {
    const token = '${constant.kind}' as JsonUiNode['type'];
    const bundle = fixture({ type: 'container', children: [{ ...label, type: token }] });
    const data = { kind: 'label' };
    (bundle.files['root.json'] as { assets: unknown[] }).assets.unshift({ type: 'constant', data });
    const patch = { labelProps: { text: 'Updated' } };
    for (const canvas of [undefined, resolution]) {
      const edited = updateTemplateOverrideInBundle(bundle, path, 'value', patch, canvas);
      const detached = detachTemplateInstanceInBundle(edited, path, canvas);
      expect(findNodeInBundle(detached, path + '/value')).toMatchObject({ type: token, ...patch });
      expect(diagnoseBundleCompatibility(edited, canvas)).toEqual([]);
    }
    data.kind = 'button';
    expect(() => updateTemplateOverrideInBundle(bundle, path, 'value', patch, resolution))
      .toThrow(/button.*labelProps/);
  });

  it('preserves preexisting widget overrides on detach when the type comes from a constant', () => {
    const token = '${constant.kind}' as JsonUiNode['type'];
    const bundle = fixture({ type: token }, {
      labelProps: { text: 'Direct', longMode: 'clip' },
      overrides: { '.': { labelProps: { text: 'Updated' } } },
    });
    (bundle.files['root.json'] as { assets: unknown[] }).assets.unshift({
      type: 'constant', data: { kind: 'label' },
    });
    expect(findNodeInBundle(detachTemplateInstanceInBundle(bundle, path, resolution), path))
      .toMatchObject({ type: token, labelProps: { text: 'Updated', longMode: 'clip' } });
  });

  it('updates and resets the same active instance with or without a leading slash', () => {
    const bundle = fixture({ type: 'container', children: [label] });
    const patch = { labelProps: { text: 'Updated' } };
    const expected = updateTemplateOverrideInBundle(bundle, path, 'value', patch, resolution);
    for (const input of ['home/item', '//home//item/']) {
      expect(updateTemplateOverrideInBundle(bundle, input, 'value', patch, resolution)).toEqual(expected);
      expect(resetTemplateOverrideInBundle(expected, input, 'value', resolution)).toEqual(bundle);
    }
  });

  it('does not expose a raw slot or invent a target path beneath an unnamed container', () => {
    const bundle = fixture({
      type: 'container', children: [{ type: 'container', children: [slot] }],
    }, { slots: { main: [label] } });
    const entries = listTemplateInstanceTargets(listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!);
    expect(entries.map((d) => d.relativePath)).toEqual(['.']);
    expect(entries[0].defaultNode.children).toEqual([{ type: 'container', children: [label] }]);
  });

  it('expands nested refs under unnamed parents and looks up constant-defined template IDs', () => {
    const child = { type: 'templateRef' as const, templateId: 'inner', id: 'child', slots: { main: [label] } };
    const bundle = fixture({
      type: 'container', children: [{ type: 'container', children: [child] }],
    }, {}, { type: 'container', children: [slot] });
    const manifest = bundle.files['root.json'] as { assets: unknown[] };
    manifest.assets.unshift({ type: 'constant', data: { tpl: 'master' } });
    Object.assign(bundle.files['master.json'] as object, { id: '${constant.tpl}' });
    const original = structuredClone(bundle);
    const targets = listTemplateInstanceTargets(listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!);
    expect(targets.map((t) => t.relativePath)).toEqual(['.']);
    expect(targets[0].defaultNode.children?.[0].children).toEqual([
      { type: 'container', id: 'child', children: [label] },
    ]);
    expect(bundle).toEqual(original);
  });

  it('diagnoses snake-case interaction references behind an undefined canonical field', () => {
    const bundle = fixture({ type: 'button', interactionRefs: undefined, interaction_refs: ['missing'] });
    expect(diagnoseBundleCompatibility(bundle).some((d) => d.path.endsWith('.interactionRefs'))).toBe(true);
  });

  it('reports only uncovered scopes when interaction templates come from variants', () => {
    const bundle = fixture({ type: 'button', interactionRefs: ['tap'] });
    const tap = { type: 'interactionTemplate', id: 'tap', commonProps: { clickable: true } };
    const variants = [{ when: '${expr(${env.widthPx} >= 400)}', assets: [tap] }];
    Object.assign(bundle.files['root.json'] as object, { variants });
    const warnings = () => diagnoseBundleCompatibility(bundle, resolution)
      .filter((d) => d.path.endsWith('.interactionRefs'));
    expect(warnings()).toHaveLength(1);
    variants.push({ when: '${expr(${env.widthPx} < 400)}', assets: [tap] });
    expect(warnings()).toEqual([]);
  });

  it('checks legacy and current overrides against constant slot content and scoped interaction IDs', () => {
    const bundle = fixture({ type: 'container', children: [slot] }, {
      templateRef: { overrides: { button: { label_props: { text: 'legacy' } } } },
      overrides: { button: { rangeProps: { value: 4 }, interaction_refs: ['missing'] } },
    });
    const data = {
      supplied: { main: [{ id: 'button', type: 'button', interaction_refs: ['${constant.use}'] }] },
      use: 'tap',
    };
    (bundle.files['root.json'] as { assets: unknown[] }).assets.unshift(
      { type: 'constant', data }, { type: 'interactionTemplate', id: 'tap' },
    );
    Object.assign(findNodeInBundle(bundle, path)!, { slots: '${constant.supplied}' });
    const diagnostics = diagnoseBundleCompatibility(bundle, resolution);
    expect(diagnostics.map((d) => d.path)).toEqual(expect.arrayContaining([
      path + '.templateRef.overrides.button.labelProps',
      path + '.overrides.button.rangeProps',
      path + '.overrides.button.interactionRefs',
    ]));
    expect(diagnostics.filter((d) => d.path.endsWith('.interactionRefs'))).toHaveLength(1);
  });

  it('promotes the only replacement before applying direct widget properties and root overrides', () => {
    const supplied = { ...label, style: { textColor: '#ffffff' }, events: [{ type: 'clicked' as const, action: 'tap' }] };
    const bundle = fixture(slot, {
      slots: { main: [supplied] },
      templateRef: { labelProps: { text: 'Legacy', longMode: 'clip' } },
      labelProps: { text: 'Direct' },
    });
    expect(findNodeInBundle(detachTemplateInstanceInBundle(bundle, path), path)).toMatchObject({
      id: 'item', type: 'label', labelProps: { text: 'Direct', longMode: 'clip' },
      style: { bgColor: '#111111', textColor: '#ffffff' },
      bindings: { 'style.bgColor': 'background', 'labelProps.text': 'reading' },
      events: supplied.events,
    });
    for (const alias of ['.', 'main', 'value', 'main/value']) {
      const edited = updateTemplateOverrideInBundle(bundle, path, alias, { labelProps: { text: alias } });
      expect(findNodeInBundle(edited, path)?.overrides).toEqual({ '.': { labelProps: { text: alias } } });
      const result = detachTemplateAndUnbindInBundle(edited, path, alias, 'labelProps.text', resolution);
      expect(findNodeInBundle(result, path)).toEqual({
        type: 'label', id: 'item', labelProps: { text: alias, longMode: 'clip' },
        style: { bgColor: '#111111', textColor: '#ffffff' }, events: supplied.events,
        bindings: { 'style.bgColor': 'background' },
      });
    }
    expect(findNodeInBundle(bundle, path)?.slots?.main).toEqual([supplied]);
  });

  it('detaches button roots without copying label-only properties or losing the actual text child', () => {
    const button: JsonUiNode = { type: 'button', children: [label] };
    const bundle = fixture(button, {
      labelProps: { text: 'Wrong' }, templateRef: { labelProps: { text: 'Also wrong' } },
    });
    const detached = detachTemplateInstanceInBundle(bundle, path);
    expect(diagnoseBundleCompatibility(detached)).toEqual([]);
    expect(findNodeInBundle(detached, path)).toEqual({ ...button, id: 'item' });
  });

  it('flattens unnamed defaults and their unambiguous replacements in the same location', () => {
    const master: JsonUiNode = { type: 'container', children: [{ type: 'slot', children: [label] }] };
    const defaults = fixture(master);
    expect(listTemplatesInBundle(defaults)[0].descendants.map((d) => d.relativePath)).toEqual(['value']);
    for (const key of ['', 'content']) {
      const supplied = { ...label, id: 'provided' };
      const bundle = fixture(master, { slots: { [key]: [supplied] } });
      const detached = detachTemplateInstanceInBundle(bundle, path);
      const [root, child] = listTemplateInstanceTargets(
        listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!,
      );
      expect(root.defaultNode).toEqual(findNodeInBundle(detached, path));
      expect(root.defaultNode.children).toEqual([child.defaultNode]);
      expect(master.children?.[0].type).toBe('slot');
      expect(findNodeInBundle(detached, path)?.children).toEqual([supplied]);
      const unbound = detachTemplateAndUnbindInBundle(bundle, path, 'provided', 'labelProps.text');
      expect(findNodeInBundle(unbound, path)?.children).toEqual([
        { type: 'label', id: 'provided', labelProps: label.labelProps },
      ]);
    }
    const fallback = detachTemplateAndUnbindInBundle(defaults, path, 'value', 'labelProps.text');
    expect(findNodeInBundle(fallback, path)?.children?.[0]?.id).toBe('value');
  });

  it('uses the innermost default slot for nested roots and resolves both root and original child paths', () => {
    const nested: JsonUiNode = { type: 'templateRef', id: 'nested', templateId: 'inner' };
    const bundle = fixture(
      { type: 'container', children: [{ type: 'slot', id: 'outer', children: [nested] }] },
      {}, { ...slot, children: [label] },
    );
    for (const catalog of [listTemplatesInBundle(bundle), listActiveTemplatesInBundle(bundle, resolution)]) {
      const entries = catalog.find((item) => item.id === 'master')!.descendants;
      expect(entries.find((d) => d.relativePath === 'nested')?.defaultSlotId).toBe('outer');
      expect(entries.find((d) => d.relativePath === 'nested')?.type).toBe('label');
      expect(entries.find((d) => d.relativePath === 'nested/value')).toMatchObject({
        defaultSlotId: 'main', nestedTemplateId: 'inner',
      });
    }
    const { bundle: detached, remappedPaths } = detachTemplateWithPaths(bundle, path);
    expect(findNodeInBundle(detached, path + '/nested')).toMatchObject({
      type: 'label', id: 'nested', bindings: { ...label.bindings, ...slot.bindings },
    });
    expect(remappedPaths).toEqual([{ oldPath: path + '/nested/value', newPath: path + '/nested' }]);
    for (const alias of ['nested', 'nested/value', 'outer/nested/main/value']) {
      const next = detachTemplateAndUnbindInBundle(bundle, path, alias, 'labelProps.text', resolution);
      const target = findNodeInBundle(next, `${path}/nested`);
      expect(target?.type).toBe('label');
      expect(target?.bindings).toEqual({ 'style.bgColor': 'background' });
    }
  });

  it('keeps zero/multiple replacement roots and does not skip a slot name in an unrelated branch', () => {
    for (const main of [[], [label, { ...label, id: 'other' }]]) {
      const detached = detachTemplateInstanceInBundle(fixture(slot, { slots: { main } }), path);
      const root = findNodeInBundle(detached, path);
      expect(root?.type).toBe('container');
      expect(root?.children ?? []).toEqual(main);
      expect(root?.bindings).toEqual(slot.bindings);
    }
    const unrelated = fixture({
      type: 'container', children: [
        { type: 'container', id: 'left', children: [slot] },
        { type: 'container', id: 'right', children: [label] },
      ],
    });
    expect(() => detachTemplateAndUnbindInBundle(unrelated, path, 'right/main/value', 'labelProps.text'))
      .toThrow(/target.*not found/i);
  });

  it('prefers the real nested child over an identically named promoted root alias', () => {
    const field = 'commonProps.hidden';
    const bundle = fixture(
      { type: 'slot' },
      { slots: { main: [{ type: 'templateRef', id: 'component', templateId: 'inner' }] } },
      {
        type: 'container', bindings: { [field]: 'parent' },
        children: [{ ...label, id: 'main', bindings: { [field]: 'child' } }],
      },
    );
    const targets = listTemplateInstanceTargets(listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!);
    expect(targets.map((d) => d.relativePath)).toEqual(['.', 'main']);
    for (const key of ['main', 'main/component/main']) {
      const edited = detachTemplateAndUnbindInBundle(bundle, path, key, field);
      expect(findNodeInBundle(edited, path)?.bindings).toEqual({ [field]: 'parent' });
      expect(findNodeInBundle(edited, `${path}/main`)?.bindings).toBeUndefined();
    }
  });

  it('reads, edits and resets legacy aliases of the same override without losing siblings', () => {
    const instance = fixture(slot, {
      slots: { main: [label] },
      overrides: {
        'main/value': { bindings: { 'labelProps.text': 'manual' }, style: { textColor: '#ffffff' } },
        '.': { labelProps: { text: 'Other' } },
      },
    });
    const [target] = listTemplateInstanceTargets(
      listTemplatesInBundle(instance), findNodeInBundle(instance, path)!,
    );
    expect(target.relativePath).toBe('.');
    expect(target.defaultNode.bindings?.['labelProps.text']).toBe('reading');
    expect(target.override).toEqual({
      bindings: { 'labelProps.text': 'manual' }, style: { textColor: '#ffffff' },
      labelProps: { text: 'Other' },
    });
    const edited = updateTemplateOverrideInBundle(instance, path, '.', { bindings: {} }, resolution);
    const detached = detachTemplateInstanceInBundle(edited, path);
    expect(findNodeInBundle(detached, path)).toMatchObject({
      bindings: { 'labelProps.text': 'reading' }, style: { textColor: '#ffffff' },
      labelProps: { text: 'Other' },
    });
    const reset = resetTemplateOverrideInBundle(instance, path, '.', resolution);
    expect(findNodeInBundle(reset, path)?.overrides ?? {}).toEqual({});

    const sibling = { style: { opacity: 120 } };
    const children = fixture(
      { type: 'container', children: [slot, { type: 'button', id: 'other' }] },
      { slots: { main: [label] }, overrides: { 'main/value': target.override!, other: sibling } },
    );
    const cleared = resetTemplateOverrideInBundle(children, path, 'value', resolution);
    expect(findNodeInBundle(cleared, path)?.overrides).toEqual({ other: sibling });
    const editedChild = updateTemplateOverrideInBundle(children, path, 'main//value', {
      labelProps: { text: 'Changed' },
    });
    expect(findNodeInBundle(editedChild, path)?.overrides).toEqual({
      value: { ...target.override, labelProps: { text: 'Changed' } }, other: sibling,
    });
    expect(findNodeInBundle(resetTemplateOverrideInBundle(editedChild, path, ''), path)?.overrides)
      .toBeUndefined();
  });

  it('rejects outer overrides at nested template boundaries before writing an unusable path', () => {
    const nested: JsonUiNode = { type: 'templateRef', id: 'nested', templateId: 'inner' };
    const host: JsonUiNode = { type: 'container', id: 'host', children: [nested] };
    const bundle = fixture({ type: 'container', children: [host] }, {}, {
      type: 'container', children: [label],
    });
    const targets = listTemplateInstanceTargets(listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!);
    expect(targets.filter((d) => d.fromNestedTemplate).map((d) => d.relativePath))
      .toEqual(['host/nested', 'host/nested/value']);
    expect(targets.find((d) => d.relativePath === 'host/nested')?.type).toBe('templateRef');
    for (const key of ['host/nested', 'host/nested/value']) {
      expect(() => updateTemplateOverrideInBundle(bundle, path, key, { style: { radius: 3 } }))
        .toThrow(/nested template/i);
    }
    for (const key of ['host/missing', '/host']) {
      expect(() => updateTemplateOverrideInBundle(bundle, path, key, { style: { radius: 3 } }))
        .toThrow(/target|relative/i);
    }
    const detached = detachTemplateInstanceInBundle(bundle, path);
    expect(findNodeInBundle(detached, path + '/host/nested')).toEqual(nested);
    expect(findNodeInBundle(bundle, path)?.overrides).toBeUndefined();
  });

  it('checks widget properties against the actual override target including promoted roots', () => {
    const button: JsonUiNode = { type: 'button', id: 'btn', children: [label] };
    for (const bundle of [fixture(button), fixture(slot, { slots: { main: [button] } })]) {
      for (const patch of [{ labelProps: { text: 'Wrong' } }, { bindings: label.bindings }]) {
        expect(() => updateTemplateOverrideInBundle(bundle, path, '.', patch)).toThrow(/button.*labelProps/i);
      }
      const edited = updateTemplateOverrideInBundle(bundle, path, 'value', { labelProps: { text: 'OK' } });
      expect(findNodeInBundle(detachTemplateInstanceInBundle(edited, path), path + '/value')?.labelProps)
        .toEqual({ text: 'OK' });
    }
  });

  it('skips obsolete legacy overrides with a warning and preserves valid layers and current errors', () => {
    const bundle = fixture({ type: 'container', children: [slot] }, {
      templateRef: {
        slots: { main: [{ ...label, id: 'old' }] },
        overrides: { old: { labelProps: { text: 'Stale' } }, '.': { style: { radius: 5 } } },
      },
      slots: { main: [label] },
      overrides: { value: { labelProps: { text: 'Current' } } },
    });
    const [root, child] = listTemplateInstanceTargets(listTemplatesInBundle(bundle), findNodeInBundle(bundle, path)!);
    expect(root.defaultNode.style).toEqual({ radius: 5 });
    expect(child.override).toEqual({ labelProps: { text: 'Current' } });
    const result = detachTemplateWithPaths(bundle, path);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('old');
    expect(findNodeInBundle(result.bundle, path)?.children).toEqual([
      { ...label, labelProps: { text: 'Current' } },
    ]);
    const broken = updateNodeInBundle(bundle, path, (ref) => ({
      ...ref, overrides: { old: { style: { radius: 3 } } },
    }));
    expect(() => detachTemplateInstanceInBundle(broken, path)).toThrow(/old.*not found/);
  });

  it('normalizes legacy node properties per layer using the SDK lookup order', () => {
    const bundle = fixture({ type: 'container', style_refs: ['master'], children: [label] }, {
      templateRef: { mount_mode: 'dynamic', style_refs: ['legacy'] },
      style_refs: ['direct'], styleRefs: ['shadowed'],
      overrides: { '.': { interaction_refs: ['shadowed'], interactionRefs: ['actions'] } },
    });
    const detached = findNodeInBundle(detachTemplateInstanceInBundle(bundle, path), path);
    expect(detached).toEqual({
      id: 'item', type: 'container', children: [label], mountMode: 'dynamic',
      styleRefs: ['direct'], interactionRefs: ['actions'],
    });
    const edited = updateTemplateOverrideInBundle(bundle, path, '.', { style_refs: ['edited'] });
    expect(findNodeInBundle(edited, path)?.overrides).toEqual({
      '.': { styleRefs: ['edited'], interactionRefs: ['actions'] },
    });
    expect(() => updateTemplateOverrideInBundle(bundle, path, '.', { mount_mode: 'dynamic' }))
      .toThrow(/mountMode/);
    expect(diagnoseBundleCompatibility(detachTemplateInstanceInBundle(bundle, path))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: path + '.mountMode', severity: 'error' }),
        expect.objectContaining({ path: path + '.styleRefs', severity: 'warning' }),
      ]),
    );
  });

  it('diagnoses incompatible imported overrides on the effective widget before detach', () => {
    const bundle = fixture({ type: 'container', children: [slot] }, {
      slots: { main: [{ type: 'button', id: 'btn' }] },
      overrides: { btn: { label_props: { text: 'Wrong' } } },
    });
    expect(diagnoseBundleCompatibility(bundle)).toContainEqual(
      expect.objectContaining({ path: path + '.overrides.btn.labelProps', severity: 'error' }),
    );
  });

  it('preserves references to a promoted input and does not rewrite sibling instances', () => {
    const input: JsonUiNode = { type: 'textInput', id: 'field', textInputProps: { text: 'Sample' } };
    const base = fixture({ type: 'slot' }, { slots: { main: [input] } });
    const bundle = updateNodeInBundle(base, '/home', (home) => ({
      ...home,
      children: [
        ...home.children!,
        { type: 'keyboard', id: 'kb', keyboardProps: { targetTextInput: '/home/item/field' } },
        { type: 'label', id: 'hint', placement: { relativeTo: '${view.item.field}' } },
        { type: 'templateRef', id: 'other', templateId: 'master', slots: { main: [input] } },
      ],
    }));
    const detached = detachTemplateInstanceInBundle(bundle, path);
    expect(findNodeInBundle(detached, '/home/kb')?.keyboardProps?.targetTextInput).toBe(path);
    expect(findNodeInBundle(detached, '/home/hint')?.placement?.relativeTo).toBe('${view.item}');
    expect(findNodeInBundle(detached, '/home/other')).toEqual(findNodeInBundle(bundle, '/home/other'));
    expect(diagnoseBundleCompatibility(detached)).toEqual([]);
  });

  it('remaps promoted paths in wrapped screens, both slot and override maps, and view references', () => {
    const input: JsonUiNode = { type: 'textInput', id: 'field' };
    const bundle = fixture({ type: 'slot' }, { slots: { main: [input] } });
    const kb = { type: 'keyboard', id: 'kb', keyboardProps: { targetTextInput: '${view.item.field}' } };
    const events = [{ type: 'clicked', effects: [{ type: 'setProperties', updates: [{ target: path + '/field' }] }] }];
    const other = {
      type: 'templateRef', templateId: 'master', id: 'other',
      slots: { main: [kb] },
      overrides: { '.': { keyboardProps: kb.keyboardProps }, local: { keyboardProps: { targetTextInput: 'item.field' } } },
      templateRef: {
        slots: { main: [{ ...kb, id: 'old', events }] },
        overrides: { '.': { placement: { relativeTo: path + '/field' }, keyboardProps: kb.keyboardProps } },
      },
    };
    bundle.files['home.json'] = {
      type: 'viewScreen', id: 'home', events, children: [kb],
      node: { type: 'container', children: [findNodeInBundle(bundle, path), other] },
    };
    const original = structuredClone(bundle);
    const detached = detachTemplateInstanceInBundle(bundle, path);
    const keyboardProps = { targetTextInput: '${view.item}' };
    const rewritten = [{ effects: [{ updates: [{ target: path }] }] }];
    expect(detached.files['home.json']).toMatchObject({ events: rewritten, children: [{ keyboardProps }] });
    expect(findNodeInBundle(detached, '/home/other')).toMatchObject({
      slots: { main: [{ keyboardProps }] },
      overrides: { '.': { keyboardProps }, local: other.overrides.local },
      templateRef: {
        slots: { main: [{ keyboardProps, events: rewritten }] },
        overrides: { '.': { placement: { relativeTo: path }, keyboardProps } },
      },
    });
    expect(bundle).toEqual(original);
  });

  it('edits only the inline screen and template variant selected on the canvas', () => {
    const bundle = fixture({ type: 'button' });
    const active = fixture({ type: 'slot', children: [label] });
    bundle.files['root.json'] = {
      version: '0.1.1',
      assets: [],
      variants: [
        { when: '${expr(${env.widthPx} < 400)}', assets: ['master.json', 'home.json'] },
        {
          when: '${expr(${env.widthPx} >= 400)}',
          assets: [active.files['master.json'], active.files['home.json']],
        },
      ],
    };
    const override = { labelProps: { text: 'Only on the wide canvas' } };
    const edited = updateTemplateOverrideInBundle(bundle, path, 'value', override, resolution);
    expect(findNodeInBundle(edited, path, resolution)?.overrides).toEqual({ '.': override });
    expect(edited.files['home.json']).toEqual(bundle.files['home.json']);
    const reset = resetTemplateOverrideInBundle(edited, path, '.', resolution);
    expect(reset).toEqual(bundle);
    const next = detachTemplateAndUnbindInBundle(bundle, path, '.', 'labelProps.text', resolution);
    expect(findNodeInBundle(next, path, resolution)).toEqual({
      type: 'label', id: 'item', labelProps: label.labelProps,
    });
    expect(findNodeInBundle(next, path, { ...resolution, width: 320 })?.type).toBe('templateRef');
    expect(next.files['home.json']).toEqual(bundle.files['home.json']);
    expect(next.files['master.json']).toEqual(bundle.files['master.json']);
    expect(Object.keys(next.files).sort()).toEqual(Object.keys(bundle.files).sort());
  });

  it('resolves constant-backed target IDs and slot supplies for edits without inlining the references', () => {
    const master: JsonUiNode = {
      type: 'container', children: [{ ...label, id: '${constant.id}' }, slot],
    };
    const bundle = fixture(master, { slots: '${constant.supplies}' } as unknown as JsonUiNode);
    const manifest = bundle.files['root.json'] as { assets: unknown[] };
    manifest.assets.unshift({
      type: 'constant', data: { id: 'title', supplies: { main: [label] } },
    });
    let edited = bundle;
    const patch = { labelProps: { text: 'Updated' } };
    for (const key of ['title', 'main/value']) {
      edited = updateTemplateOverrideInBundle(edited, path, key, patch, resolution);
    }
    expect(findNodeInBundle(edited, path)?.overrides).toEqual({ title: patch, value: patch });
    const targets = listTemplateInstanceTargets(
      listActiveTemplatesInBundle(edited, resolution), findNodeInBundle(edited, path)!,
    );
    expect(targets.map((target) => target.relativePath)).toEqual(['.', 'title', 'value']);
    expect(targets.slice(1).map((target) => target.override)).toEqual([patch, patch]);
    expect(() => detachTemplateInstanceInBundle(edited, path, resolution)).toThrow(/slots/);
    const literal = updateNodeInBundle(edited, path, (ref) => ({ ...ref, slots: { main: [label] } }));
    const detached = detachTemplateAndUnbindInBundle(literal, path, 'title', 'labelProps.text', resolution);
    const [title, other] = findNodeInBundle(detached, path)!.children!;
    expect(title.id).toBe('${constant.id}');
    expect(title.labelProps).toEqual(patch.labelProps);
    expect(title.bindings).toBeUndefined();
    expect(other.bindings).toEqual(label.bindings);
    expect(findNodeInBundle(edited, path)?.slots).toBe('${constant.supplies}');
    expect(edited.files['master.json']).toEqual(bundle.files['master.json']);
  });

  it('refuses structural overrides and ambiguous supplies without committing a partial detach', () => {
    const badPatch = fixture({ type: 'button', children: [label] }, {
      overrides: { '.': { children: [] } },
    });
    const ambiguous = fixture({
      type: 'container', children: [{ type: 'slot' }, { type: 'slot' }],
    }, { slots: { body: [label] } });
    for (const key of ['id', 'type', 'children', 'node', 'templateId', 'template_id', 'overrides', 'slots']) {
      expect(() => updateTemplateOverrideInBundle(fixture(label), path, '.', { [key]: undefined }))
        .toThrow(/cannot replace field/i);
    }
    expect(() => detachTemplateInstanceInBundle(badPatch, path)).toThrow(/cannot replace.*children/i);
    expect(findNodeInBundle(badPatch, path)?.overrides).toEqual({ '.': { children: [] } });
    expect(() => detachTemplateInstanceInBundle(ambiguous, path)).toThrow(/cannot match supplied slot/i);
    expect(findNodeInBundle(ambiguous, path)?.slots).toEqual({ body: [label] });
  });

  it('does not discard a constant-backed slot or override map when detaching', () => {
    for (const key of ['slots', 'overrides']) {
      const instance = { [key]: '${constant.properties}' };
      const bundle = fixture({ type: 'container', children: [slot] }, instance);
      expect(() => detachTemplateInstanceInBundle(bundle, path)).toThrow(new RegExp(key));
      expect(findNodeInBundle(bundle, path)).toMatchObject(instance);
    }
  });
});
