import { describe, expect, it } from 'vitest';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  collectOutOfBoundsFrames,
  createScreenInBundle,
  detachTemplateAndUnbindInBundle,
  detachTemplateInstanceInBundle,
  diagnoseBundleCompatibility,
  ensureMainScreenFlow,
  findActionSourcesInBundle,
  importJsonUiPayload,
  listScreenFlowsInBundle,
  listTemplatesInBundle,
  removeScreenFlowTransition,
  renameAnimationIdInBundle,
  repairMissingConstantRefInBundle,
  updateNodeInBundle,
  updateScreenFlowInitial,
  updateTemplateOverrideInBundle,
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
    expect(slotRootHome.children[1].type).toBe('container');
    expect(slotRootHome.children[1].id).toBe('slot_root_inst');
    expect(slotRootHome.children[1].children?.[0]).toMatchObject({ type: 'button', id: 'supplied_root' });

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
    const rootSlotHome = rootSlotUnbound.files['screens/home.json'] as {
      children: Array<{ id: string; style?: Record<string, unknown>; placement?: Record<string, unknown>; bindings?: unknown; children?: Array<{ id: string; labelProps?: Record<string, unknown> }> }>;
    };
    expect(rootSlotHome.children[0].style).toMatchObject({ bgColor: '#222222' });
    expect(rootSlotHome.children[0].placement).toEqual({ x: '6dp', y: '10dp' });
    expect(rootSlotHome.children[0].bindings).toBeUndefined();
    expect(rootSlotHome.children[0].children?.[0].id).toBe('supplied_lbl');
  });
});
