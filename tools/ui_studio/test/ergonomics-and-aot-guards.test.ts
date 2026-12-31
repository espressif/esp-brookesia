import { describe, expect, it } from 'vitest';
import {
  analyzeScreenGeometryHealth,
  normalizeShorthandNode,
} from '../src/agent/studio-agent-engine.ts';
import { snapMovingRect } from '../src/canvas/snap-and-measure.ts';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  alignSelectedNodes2DInBundle,
  analyzeInteractionCompleteness,
  applyStaggerEntranceToScreen,
  areBundlesEqual,
  batchApplyStyleColorInBundle,
  buildAutoFontSetForBundle,
  buildLayerPathMap,
  buildScreenLayerTree,
  cleanupOrphanedFlowTransitions,
  computeOverflowRepairOptions,
  convertContainerLayoutMode,
  countImageUsagesInBundle,
  countTemplateUsagesInBundle,
  createScreenFromSkeletonInBundle,
  createScreenInBundle,
  deleteImageAssetFromBundle,
  deleteNodesFromBundle,
  deleteScreenFromBundle,
  deleteTemplateFromBundle,
  deriveCompanionTextBindingKey,
  diagnoseBundleCompatibility,
  duplicateNodeInBundle,
  duplicateScreenInBundle,
  extractNumericLabelFormat,
  extractTemplateFromNode,
  findEditableTextTargetPath,
  findNodeInBundle,
  groupNodesIntoContainer,
  hasFontGlyphMismatch,
  instantiateTemplateInBundle,
  isBindingFieldCompatible,
  isCompanionTextBindingKey,
  listAllBindingsInBundle,
  listColorTokenUsagesInBundle,
  listImageAssetsInBundle,
  listScreenAnimationsInBundle,
  listScreenFlowsInBundle,
  listScreensInBundle,
  listTemplatesInBundle,
  moveNodeInTree,
  pasteNodesIntoBundle,
  patchTemplateMasterInBundle,
  pushInstanceOverridesToTemplateInBundle,
  registerImageAssetInBundle,
  renameNodeInBundle,
  renameScreenInBundle,
  reorderLayerZIndex,
  repairAotBindingTypeConflictInBundle,
  repairIncompatibleBindingFieldInBundle,
  repairNodeFontToZhInBundle,
  replaceImageAssetInBundle,
  syncActionRenameInFlows,
  ungroupContainerNode,
  updateNodeInBundle,
  updateTemplateOverrideInBundle,
  wrapLabelWithUnitSiblingInBundle,
} from '../src/ir/bundle-ops.ts';
import {
  applySemanticThemeToBundle,
  previewSemanticThemeImpact,
  SEMANTIC_THEME_PRESETS,
} from '../src/ir/theme-presets.ts';
import {
  archiveEntriesToBundle,
  buildZipArchive,
  bundleToArchiveEntries,
  parseZipArchive,
} from '../src/ir/package-archive.ts';
import type { JsonUiNode, WasmResolvedFrame } from '../src/ir/types.ts';
import { encodeRgbaToPng, inspectPngHeader } from '../src/ir/widget-catalog.ts';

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

describe('Studio Ergonomics: Tree Reparenting, Grouping, Clipboard, Rename & Grid', () => {
  it('groups sibling nodes into a container and ungroups them preserving absolute canvas coordinates', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const frameByPath = new Map<string, WasmResolvedFrame>([
      [
        '/freeform_canvas',
        makeFrame({
          path: '/freeform_canvas',
          x: 0,
          y: 0,
          width: 480,
          height: 480,
          contentX: 16,
          contentY: 16,
          contentWidth: 448,
          contentHeight: 448,
        }),
      ],
      [
        '/freeform_canvas/thermo_widget',
        makeFrame({
          path: '/freeform_canvas/thermo_widget',
          x: 32,
          y: 98,
          localX: 16,
          localY: 82,
          width: 196,
          height: 168,
        }),
      ],
      [
        '/freeform_canvas/energy_widget',
        makeFrame({
          path: '/freeform_canvas/energy_widget',
          x: 252,
          y: 98,
          localX: 236,
          localY: 82,
          width: 196,
          height: 168,
        }),
      ],
    ]);

    const grouped = groupNodesIntoContainer(
      bundle,
      ['/freeform_canvas/thermo_widget', '/freeform_canvas/energy_widget'],
      frameByPath,
    );
    expect(grouped.groupPath).toBe('/freeform_canvas/group_1');

    const free = listScreensInBundle(grouped.bundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const grp = free.screen.children!.find((c) => c.id === 'group_1')!;
    expect(grp.placement).toMatchObject({
      mode: 'absolute',
      x: '16dp',
      y: '82dp',
      width: '416dp',
      height: '168dp',
    });
    expect(grp.children!.map((c) => c.id)).toEqual(['thermo_widget', 'energy_widget']);
    expect(grp.children![0].placement?.x).toBe('0dp');
    expect(grp.children![1].placement?.x).toBe('220dp');

    // Ungroup back into /freeform_canvas
    const frameByPathWithGroup = new Map(frameByPath);
    frameByPathWithGroup.set(
      '/freeform_canvas/group_1',
      makeFrame({
        path: '/freeform_canvas/group_1',
        x: 32,
        y: 98,
        localX: 16,
        localY: 82,
        width: 416,
        height: 168,
      }),
    );
    frameByPathWithGroup.set(
      '/freeform_canvas/group_1/thermo_widget',
      makeFrame({
        path: '/freeform_canvas/group_1/thermo_widget',
        x: 32,
        y: 98,
        width: 196,
        height: 168,
      }),
    );
    frameByPathWithGroup.set(
      '/freeform_canvas/group_1/energy_widget',
      makeFrame({
        path: '/freeform_canvas/group_1/energy_widget',
        x: 252,
        y: 98,
        width: 196,
        height: 168,
      }),
    );

    const ungrouped = ungroupContainerNode(
      grouped.bundle,
      '/freeform_canvas/group_1',
      frameByPathWithGroup,
    );
    expect(ungrouped.releasedPaths).toEqual([
      '/freeform_canvas/thermo_widget',
      '/freeform_canvas/energy_widget',
    ]);
    const freeAfter = listScreensInBundle(ungrouped.bundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    expect(freeAfter.screen.children!.find((c) => c.id === 'energy_widget')?.placement?.x).toBe(
      '236dp',
    );
  });

  it('reparents nodes across containers, renames IDs safely, dedupes pasted actions, and resolves inline text', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const frameByPath = new Map<string, WasmResolvedFrame>([
      [
        '/freeform_canvas/quick_action_box',
        makeFrame({
          path: '/freeform_canvas/quick_action_box',
          x: 32,
          y: 290,
          contentX: 46,
          contentY: 304,
          layoutType: 'flex',
        }),
      ],
      [
        '/freeform_canvas/boost_cta_btn',
        makeFrame({
          path: '/freeform_canvas/boost_cta_btn',
          x: 320,
          y: 290,
          width: 128,
          height: 132,
        }),
      ],
    ]);

    // Move boost_cta_btn into flex container quick_action_box -> automatically converts to flow
    const moved = moveNodeInTree(
      bundle,
      '/freeform_canvas/boost_cta_btn',
      '/freeform_canvas/quick_action_box',
      'inside',
      frameByPath,
    );
    expect(moved.newPath).toBe('/freeform_canvas/quick_action_box/boost_cta_btn');
    const freeAfterMove = listScreensInBundle(moved.bundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const qaBox = freeAfterMove.screen.children!.find((c) => c.id === 'quick_action_box')!;
    const movedBtn = qaBox.children!.find((c) => c.id === 'boost_cta_btn')!;
    expect(movedBtn.placement?.mode).toBe('flow');

    // Inline editable text resolves button -> child label
    const editable = findEditableTextTargetPath(
      moved.bundle,
      '/freeform_canvas/quick_action_box/boost_cta_btn',
    );
    expect(editable).toEqual({
      path: '/freeform_canvas/quick_action_box/boost_cta_btn/boost_cta_lbl',
      currentText: '强力速冷',
    });

    // Rename validation rejects '.' and duplicates
    const badRename = renameNodeInBundle(
      moved.bundle,
      '/freeform_canvas/quick_action_box/boost_cta_btn',
      'bad.id',
    );
    expect(badRename.error).toBeTruthy();
    const okRename = renameNodeInBundle(
      moved.bundle,
      '/freeform_canvas/quick_action_box/boost_cta_btn',
      'turbo_btn',
    );
    expect(okRename.newPath).toBe('/freeform_canvas/quick_action_box/turbo_btn');

    // Paste node with events[].action into another screen dedupes action automatically
    const copiedButton: JsonUiNode = {
      type: 'button',
      id: 'scene_nav_btn',
      events: [{ type: 'clicked', action: 'open_scenes' }],
      children: [{ type: 'label', id: 'lbl', labelProps: { text: 'Go' } }],
    };
    const pasted = pasteNodesIntoBundle(okRename.bundle, [copiedButton], '/freeform_canvas');
    expect(pasted.pastedPaths).toEqual(['/freeform_canvas/scene_nav_btn']);
    const freeAfterPaste = listScreensInBundle(pasted.bundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const pastedBtn = freeAfterPaste.screen.children!.find((c) => c.id === 'scene_nav_btn')!;
    expect((pastedBtn.events![0] as { action: string }).action).toBe('open_scenes_2');
    expect(diagnoseBundleCompatibility(pasted.bundle)).toEqual([]);

    // Z-order reorder moves node to back / front
    const reordered = reorderLayerZIndex(pasted.bundle, '/freeform_canvas/scene_nav_btn', 'back');
    const freeReordered = listScreensInBundle(reordered).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    expect(freeReordered.screen.children![0].id).toBe('scene_nav_btn');
  });

  it('converts container to Grid layout, snaps to custom ruler guides, and skips hidden nodes in tree map', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const converted = convertContainerLayoutMode(
      bundle,
      '/climate_hub/metrics_row',
      'grid',
      new Map(),
    );
    const hub = listScreensInBundle(converted).find((s) => s.screen.id === 'climate_hub')!;
    const metricsRow = hub.screen.children!.find((c) => c.id === 'metrics_row')!;
    expect(metricsRow.layout?.type).toBe('grid');
    expect(metricsRow.layout?.gridTemplateColumns).toEqual(['match', 'match']);

    const layerMap = buildLayerPathMap(buildScreenLayerTree(hub.screen));
    expect(layerMap.has('/climate_hub/metrics_row')).toBe(true);

    const snapped = snapMovingRect({ x: 117, y: 198, width: 100, height: 60 }, null, [], 5, [
      { axis: 'x', offset: 120 },
      { axis: 'y', offset: 200 },
    ]);
    expect(snapped.rect.x).toBe(120);
    expect(snapped.rect.y).toBe(200);
    expect(snapped.guides.some((g) => g.kind === 'custom-guide')).toBe(true);
  });
});

describe('AOT V1 Hard Rules & Sidecar Passthrough', () => {
  it('enforces non-interlaced 8-bit PNG, step>=1, frameView autoRegisterOutput, and unique actions', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // Multi-block RGBA PNG encoder produces valid non-interlaced 8-bit PNG
    const rgba = new Uint8Array(32 * 32 * 4).fill(200);
    const pngBytes = encodeRgbaToPng(rgba, 32, 32);
    const hdr = inspectPngHeader(pngBytes);
    expect(hdr).toEqual({
      isPng: true,
      width: 32,
      height: 32,
      bitDepth: 8,
      interlaceMethod: 0,
    });

    // Rejects JPEG entry in imageSet
    const jpegBundle = registerImageAssetInBundle(bundle, {
      id: 'photo_jpg',
      fileName: 'photo.jpg',
      bytes: new Uint8Array([0xff, 0xd8, 0xff]),
      width: 32,
      height: 32,
    });
    const jpgDiags = diagnoseBundleCompatibility(jpegBundle);
    expect(jpgDiags.some((d) => d.severity === 'error' && d.message.includes('8-bit PNG'))).toBe(
      true,
    );

    // Rejects frameView.autoRegisterOutput=false (E011) and rangeProps.step<1 (E055)
    const badBundle = structuredClone(bundle);
    const free = badBundle.files['screens/freeform_canvas.json'] as { children: JsonUiNode[] };
    free.children.push(
      {
        type: 'frameView',
        id: 'cam_view',
        frameViewProps: { autoRegisterOutput: false, outputName: '', colorFormat: 'RGB565' },
      },
      {
        type: 'slider',
        id: 'fine_slider',
        rangeProps: { min: 0, max: 10, value: 5, step: 0 },
      },
    );
    const ruleDiags = diagnoseBundleCompatibility(badBundle);
    expect(
      ruleDiags.some((d) => d.message.includes('frameViewProps.autoRegisterOutput=false')),
    ).toBe(true);
    expect(ruleDiags.some((d) => d.message.includes('rangeProps.step'))).toBe(true);
  });

  it('preserves *.aot.json sidecar files across ZIP export and re-import', async () => {
    const { bundle, meta } = createClimateHubBenchmarkBundle();
    const withAot = {
      files: {
        ...bundle.files,
        'root.aot.json': {
          aot: {
            preload: { default: 'eager' },
          },
        },
      },
    };
    const entries = bundleToArchiveEntries(withAot, meta, 'runtime-only');
    expect(entries.some((e) => e.path === 'root.aot.json')).toBe(true);

    const zip = buildZipArchive(entries);
    const parsed = await parseZipArchive(zip);
    const roundTripped = archiveEntriesToBundle(parsed);
    expect(roundTripped.bundle.files['root.aot.json']).toEqual({
      aot: { preload: { default: 'eager' } },
    });
    expect(diagnoseBundleCompatibility(roundTripped.bundle)).toEqual([]);
  });
});

describe('Review Remediation Guards: 2D Grid Align, Screen/Asset Lifecycle, Theme & Template Deep-Merge', () => {
  it('aligns 3x3 grid horizontal and vertical axes in a single pass without overwriting X', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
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
        '/freeform_canvas/thermo_widget',
        makeFrame({
          path: '/freeform_canvas/thermo_widget',
          x: 32,
          y: 98,
          localX: 16,
          localY: 82,
          width: 196,
          height: 168,
        }),
      ],
    ]);

    const aligned = alignSelectedNodes2DInBundle(
      bundle,
      ['/freeform_canvas/thermo_widget'],
      { horizontal: 'right', vertical: 'bottom' },
      frameByPath,
      parentFrame,
      1,
    );

    const free = listScreensInBundle(aligned).find((s) => s.screen.id === 'freeform_canvas')!;
    const thermo = free.screen.children!.find((c) => c.id === 'thermo_widget')!;
    // Expected right-bottom inside 448x448 content box: x = 16 + (464 - (32 + 196)) = 252, y = 82 + (464 - (98 + 168)) = 280
    expect(thermo.placement?.x).toBe('252dp');
    expect(thermo.placement?.y).toBe('280dp');
  });

  it('renames and deletes screens atomically across root.json, screens/*.json, and flows/*.json', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const created = createScreenInBundle(bundle, 'extra_panel', 'none');
    expect(created.screenId).toBe('extra_panel');

    const renamed = renameScreenInBundle(created.bundle, 'extra_panel', 'ops_panel');
    expect(renamed.error).toBeUndefined();
    expect(renamed.newScreenId).toBe('ops_panel');
    expect(renamed.bundle.files['screens/extra_panel.json']).toBeUndefined();
    expect(renamed.bundle.files['screens/ops_panel.json']).toBeDefined();

    const rootAssets = (renamed.bundle.files['root.json'] as { assets: string[] }).assets;
    expect(rootAssets).toContain('screens/ops_panel.json');
    expect(rootAssets).not.toContain('screens/extra_panel.json');

    const flow = listScreenFlowsInBundle(renamed.bundle)[0].flow;
    expect(flow.screens).toContain('ops_panel');
    expect(flow.screens).not.toContain('extra_panel');

    // Deleting ops_panel cleans up root.json and flows
    const deleted = deleteScreenFromBundle(renamed.bundle, 'ops_panel');
    expect(deleted.error).toBeUndefined();
    expect(deleted.bundle.files['screens/ops_panel.json']).toBeUndefined();
    expect(listScreensInBundle(deleted.bundle).some((s) => s.screen.id === 'ops_panel')).toBe(
      false,
    );

    // Enforces at least 1 screen remaining
    let minimal = deleted.bundle;
    for (const s of listScreensInBundle(minimal).slice(1)) {
      minimal = deleteScreenFromBundle(minimal, s.screen.id).bundle;
    }
    const blockedDelete = deleteScreenFromBundle(
      minimal,
      listScreensInBundle(minimal)[0].screen.id,
    );
    expect(blockedDelete.error).toBeTruthy();
  });

  it('guards referenced image assets and viewTemplates before allowing unused deletion', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // Active template cannot be deleted while referenced
    const blockedTpl = deleteTemplateFromBundle(bundle, 'metric_tile');
    expect(blockedTpl.error).toBeTruthy();

    // Remove templateRef usages, then template deletion succeeds
    let cleared = deleteNodesFromBundle(bundle, [
      '/climate_hub/metrics_row/humidity_tile',
      '/climate_hub/metrics_row/aqi_tile',
      '/climate_hub/metrics_row/power_tile',
    ]);
    const okTpl = deleteTemplateFromBundle(cleared, 'metric_tile');
    expect(okTpl.error).toBeUndefined();
    expect(listTemplatesInBundle(okTpl.bundle).some((t) => t.id === 'metric_tile')).toBe(false);
    cleared = okTpl.bundle;

    // Register an active image and an unused image and verify active vs unused deletion
    const validPng = encodeRgbaToPng(new Uint8Array(8 * 8 * 4).fill(255), 8, 8);
    let withImages = registerImageAssetInBundle(cleared, {
      id: 'active_badge',
      fileName: 'active_badge.png',
      bytes: validPng,
      width: 8,
      height: 8,
    });
    withImages = updateNodeInBundle(withImages, '/freeform_canvas', (root) => ({
      ...root,
      children: [
        ...(root.children ?? []),
        {
          type: 'image',
          id: 'badge_img',
          imageProps: { src: '${image.active_badge}' },
        },
      ],
    }));
    const withUnused = registerImageAssetInBundle(withImages, {
      id: 'unused_badge',
      fileName: 'unused_badge.png',
      bytes: validPng,
      width: 8,
      height: 8,
    });
    const blockedImg = deleteImageAssetFromBundle(withUnused, 'active_badge');
    expect(blockedImg.error).toBeTruthy();

    const okImg = deleteImageAssetFromBundle(withUnused, 'unused_badge');
    expect(okImg.error).toBeUndefined();
    expect(listImageAssetsInBundle(okImg.bundle).some((i) => i.id === 'unused_badge')).toBe(false);
  });

  it('syncs semantic themes into templates/*.json without overwriting custom user colors', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withCustom = updateNodeInBundle(
      {
        ...bundle,
        files: {
          ...bundle.files,
          'templates/custom_card_tpl.json': {
            type: 'viewTemplate',
            id: 'custom_card_tpl',
            node: {
              type: 'container',
              style: { bgColor: '#121B2B' },
              children: [{ type: 'label', id: 'ttl', style: { textColor: '#F8FAFC' } }],
            },
          },
        },
      },
      '/freeform_canvas/thermo_widget',
      (n) => ({
        ...n,
        style: { ...n.style, bgColor: '#AA11CC' },
      }),
    );

    const lightPreset = SEMANTIC_THEME_PRESETS.find((p) => p.id === 'light_clean')!;
    const themed = applySemanticThemeToBundle(withCustom, lightPreset);

    const constColors = (
      themed.bundle.files['constants/default.json'] as { data: { colors: Record<string, string> } }
    ).data.colors;
    expect(constColors.bgCanvas).toBe(lightPreset.colors.bgCanvas);

    // Custom hex on thermo_widget stays intact
    const free = listScreensInBundle(themed.bundle).find((s) => s.screen.id === 'freeform_canvas')!;
    const thermo = free.screen.children!.find((c) => c.id === 'thermo_widget')!;
    expect(thermo.style?.bgColor).toBe('#AA11CC');

    // Button label on accent blue button keeps white contrast instead of turning dark textPrimary
    const hub = listScreensInBundle(themed.bundle).find((s) => s.screen.id === 'climate_hub')!;
    const modeBar = hub.screen.children!.find((c) => c.id === 'mode_bar')!;
    const comfortBtn = modeBar.children!.find((c) => c.id === 'mode_comfort')!;
    expect(comfortBtn.children![0].style?.textColor).toBe('#F8FAFC');

    // Template asset in templates/*.json also gets tokenized for starter card surface
    const tpl = listTemplatesInBundle(themed.bundle).find((t) => t.id === 'custom_card_tpl')!;
    expect(tpl.asset.node.style?.bgColor).toBe('${constant.colors.surfaceCard}');
    expect(tpl.asset.node.children![0].style?.textColor).toBe('${constant.colors.textPrimary}');
  });

  it('deep-merges templateRef partStyles overrides without dropping existing stateStyles', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withTpl = {
      ...bundle,
      files: {
        ...bundle.files,
        'templates/switch_tpl.json': {
          type: 'viewTemplate',
          id: 'switch_tpl',
          node: {
            type: 'switch',
            partStyles: {
              indicator: {
                style: { bgColor: '#334155', radius: '14dp' },
                stateStyles: { checked: { bgColor: '#34D399' } },
              },
              knob: { style: { bgColor: '#F8FAFC' } },
            },
          },
        },
      },
    };
    const withInst = updateNodeInBundle(withTpl, '/freeform_canvas', (root) => ({
      ...root,
      children: [
        ...(root.children ?? []),
        {
          type: 'templateRef',
          id: 'sw_inst',
          templateId: 'switch_tpl',
          overrides: {
            '.': {
              partStyles: {
                indicator: {
                  stateStyles: { checked: { bgColor: '#FBBF24' } },
                },
              },
            },
          },
        },
      ],
    }));

    const patched = updateTemplateOverrideInBundle(withInst, '/freeform_canvas/sw_inst', '.', {
      partStyles: {
        indicator: {
          style: { radius: '8dp' },
        },
      },
    });

    const free = listScreensInBundle(patched).find((s) => s.screen.id === 'freeform_canvas')!;
    const inst = free.screen.children!.find((c) => c.id === 'sw_inst')!;
    const indOverride = inst.overrides?.['.']?.partStyles?.indicator;
    expect(indOverride?.style?.radius).toBe('8dp');
    expect(indOverride?.stateStyles?.checked?.bgColor).toBe('#FBBF24');
  });

  it('updates keyboardProps.targetTextInput on both node ID rename and screen ID rename', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withKb = updateNodeInBundle(bundle, '/freeform_canvas', (root) => ({
      ...root,
      children: [
        ...(root.children ?? []),
        {
          type: 'container',
          id: 'login_box',
          children: [{ type: 'textInput', id: 'textInput_1', textInputProps: { text: '' } }],
        },
        {
          type: 'keyboard',
          id: 'kb_abs',
          keyboardProps: {
            mode: 'text',
            targetTextInput: '/freeform_canvas/login_box/textInput_1',
          },
        },
        {
          type: 'keyboard',
          id: 'kb_dot',
          keyboardProps: { mode: 'number', targetTextInput: 'login_box.textInput_1' },
        },
      ],
    }));

    // 1. Rename leaf textInput node
    const afterLeafRename = renameNodeInBundle(
      withKb,
      '/freeform_canvas/login_box/textInput_1',
      'pwd_input',
    );
    expect(afterLeafRename.error).toBeUndefined();

    // 2. Rename parent container node
    const afterParentRename = renameNodeInBundle(
      afterLeafRename.bundle,
      '/freeform_canvas/login_box',
      'auth_box',
    );
    expect(afterParentRename.error).toBeUndefined();

    // 3. Rename screen ID
    const afterScreenRename = renameScreenInBundle(
      afterParentRename.bundle,
      'freeform_canvas',
      'wifi_login',
    );
    expect(afterScreenRename.error).toBeUndefined();

    const wifiScreen = listScreensInBundle(afterScreenRename.bundle).find(
      (s) => s.screen.id === 'wifi_login',
    )!;
    const kbAbs = wifiScreen.screen.children!.find((c) => c.id === 'kb_abs')!;
    const kbDot = wifiScreen.screen.children!.find((c) => c.id === 'kb_dot')!;
    expect(kbAbs.keyboardProps?.targetTextInput).toBe('/wifi_login/auth_box/pwd_input');
    expect(kbDot.keyboardProps?.targetTextInput).toBe('auth_box.pwd_input');
  });

  it('computes accurate pre-apply theme diff (following tokens vs preserved fixed hexes)', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const withCustom = updateNodeInBundle(bundle, '/freeform_canvas/thermo_widget', (n) => ({
      ...n,
      style: { ...n.style, bgColor: '#AA11CC' },
    }));
    const lightPreset = SEMANTIC_THEME_PRESETS.find((p) => p.id === 'light_clean')!;
    const impact = previewSemanticThemeImpact(withCustom, lightPreset);

    expect(impact.followingRefCount).toBeGreaterThan(0);
    expect(
      impact.preservedCustomColors.some(
        (c) => c.color.toUpperCase() === '#AA11CC' && c.location.includes('thermo_widget'),
      ),
    ).toBe(true);
    expect(impact.tokenDiffs.find((d) => d.key === 'bgCanvas')?.after).toBe('#F1F5F9');
  });

  it('counts only starter colors actually changed by the theme and preserves named style colors', () => {
    const bundle: JsonUiPackageBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['styles/palette.json', 'screens/home.json', 'screens/blank.json'],
        },
        'styles/palette.json': {
          type: 'styleSet',
          styles: {
            'fixture.card': { bgColor: '#121B2B', textColor: '${constant.colors.textPrimary}' },
          },
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          style: { bgColor: '#090E17' },
          children: [
            { type: 'container', id: 'styled', styleRefs: ['fixture.card'] },
            { type: 'container', id: 'starter', style: { bgColor: '#121B2B' } },
            {
              type: 'button',
              id: 'press',
              stateStyles: { pressed: { bgColor: '#121B2B' } },
            },
          ],
        },
        'screens/blank.json': { type: 'viewScreen', id: 'blank' },
      },
    };
    const preset = SEMANTIC_THEME_PRESETS.find(({ id }) => id === 'light_clean')!;
    const impact = previewSemanticThemeImpact(bundle, preset);
    const { bundle: themed } = applySemanticThemeToBundle(bundle, preset);
    expect(impact.migratedStarterColorCount).toBe(2);
    expect(impact.followingRefCount).toBe(1);
    expect(impact.preservedCustomColors).toEqual([
      { location: '/home/press', prop: 'stateStyles.pressed.bgColor', color: '#121B2B' },
      { location: 'styles/fixture.card', prop: 'style.bgColor', color: '#121B2B' },
    ]);
    expect(themed.files['styles/palette.json']).toEqual(bundle.files['styles/palette.json']);
    expect(themed.files['screens/blank.json']).toEqual(bundle.files['screens/blank.json']);
    expect(findNodeInBundle(themed, '/home')?.style?.bgColor).toBe('${constant.colors.bgCanvas}');
    expect(findNodeInBundle(themed, '/home/starter')?.style?.bgColor).toBe(
      '${constant.colors.surfaceCard}',
    );
    expect(previewSemanticThemeImpact(themed, preset).migratedStarterColorCount).toBe(0);
  });

  it('previews and applies semantic themes to file and inline screens and templates', () => {
    const card = { type: 'container', style: { bgColor: '#121B2B' } };
    const canvasStyle = { bgColor: '#090E17' };
    const bundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            'screens/file.json',
            {
              type: 'viewScreen',
              id: 'home',
              style: canvasStyle,
              children: [{ ...card, id: 'card' }],
            },
            { type: 'viewTemplate', id: 'tile', node: card },
          ],
          variants: [
            {
              id: 'wide',
              when: '${expr(${env.widthPx} >= 600)}',
              assets: [
                {
                  type: 'viewScreen',
                  id: 'wide',
                  node: {
                    type: 'viewScreen',
                    id: 'wide',
                    style: canvasStyle,
                    children: [{ type: 'label', id: 'custom', style: { textColor: '#123456' } }],
                  },
                },
                { type: 'viewTemplate', id: 'wideTile', node: card },
              ],
            },
          ],
        },
        'screens/file.json': { type: 'viewScreen', id: 'file', style: canvasStyle },
      },
    };
    const original = structuredClone(bundle);
    const preset = SEMANTIC_THEME_PRESETS.find(({ id }) => id === 'light_clean')!;
    expect(previewSemanticThemeImpact(bundle, preset)).toMatchObject({
      screenCount: 3,
      templateCount: 2,
      migratedStarterColorCount: 6,
      preservedCustomColors: [
        { location: '/wide/custom', prop: 'style.textColor', color: '#123456' },
      ],
    });
    const { bundle: themed, updatedScreens } = applySemanticThemeToBundle(bundle, preset);
    expect(updatedScreens).toBe(3);
    const canvas = { bgColor: '${constant.colors.bgCanvas}' };
    const surface = { bgColor: '${constant.colors.surfaceCard}' };
    expect(themed.files['root.json']).toMatchObject({
      assets: [
        'constants/default.json',
        'screens/file.json',
        { id: 'home', style: canvas, children: [{ style: surface }] },
        { id: 'tile', node: { style: surface } },
      ],
      variants: [
        {
          id: 'wide',
          when: '${expr(${env.widthPx} >= 600)}',
          assets: [
            {
              id: 'wide',
              node: { style: canvas, children: [{ style: { textColor: '#123456' } }] },
            },
            { id: 'wideTile', node: { style: surface } },
          ],
        },
      ],
    });
    expect(themed.files['screens/file.json']).toMatchObject({ style: canvas });
    expect(previewSemanticThemeImpact(themed, preset).migratedStarterColorCount).toBe(0);
    expect(bundle).toEqual(original);
  });

  it('preserves whole-style constant references when previewing and applying a theme', () => {
    const layoutStyle = { bgColor: '#090E17', padAll: '24dp' };
    const style = '${constant.layoutStyle}';
    const base = {
      type: 'viewScreen',
      id: 'home',
      style,
      stateStyles: { pressed: style },
      partStyles: { main: { style, stateStyles: { disabled: style } } },
    };
    const wide = { type: 'viewScreen', id: 'wide', node: { type: 'container', style } };
    const bundle = {
      files: {
        'root.json': {
          assets: ['constants/default.json', base],
          variants: [{ when: '${expr(${env.widthPx} >= 600)}', assets: [wide] }],
        },
        'constants/default.json': { type: 'constant', data: { layoutStyle } },
      },
    };
    const preset = SEMANTIC_THEME_PRESETS.find(({ id }) => id === 'light_clean')!;
    expect(previewSemanticThemeImpact(bundle, preset)).toMatchObject({
      migratedStarterColorCount: 0,
      preservedCustomColors: [
        { location: '/home', prop: 'style', color: style },
        { location: '/home', prop: 'stateStyles.pressed', color: style },
        { location: '/home', prop: 'partStyles.main.style', color: style },
        { location: '/home', prop: 'partStyles.main.stateStyles.disabled', color: style },
        { location: '/wide', prop: 'style', color: style },
      ],
    });
    const { bundle: themed } = applySemanticThemeToBundle(bundle, preset);
    expect(themed.files['root.json']).toEqual(bundle.files['root.json']);
    expect(themed.files['constants/default.json']).toMatchObject({
      data: { layoutStyle, colors: preset.colors },
    });
  });

  it('preserves non-object node values in file and inline theme assets', () => {
    const heading = '${constant.heading}';
    const rootNode = '${constant.rootNode}';
    const children = '${constant.children}';
    const plain = { type: 'container', id: 'panel', style: { bgColor: '#121B2B' }, children };
    const inline = { type: 'viewScreen', id: 'home', children: [heading, null, [], plain] };
    const template = { type: 'viewTemplate', id: 'card', node: rootNode };
    const wide = { type: 'viewScreen', id: 'wide', node: rootNode };
    const fileScreen = { type: 'viewScreen', id: 'list', children: [heading] };
    const fileTemplate = {
      type: 'viewTemplate',
      id: 'row',
      node: { type: 'container', children: [heading] },
    };
    const bundle = {
      files: {
        'root.json': {
          assets: [
            'constants/default.json',
            'screens/list.json',
            'templates/row.json',
            inline,
            template,
          ],
          variants: [{ when: '${expr(${env.widthPx} >= 600)}', assets: [wide] }],
        },
        'constants/default.json': {
          type: 'constant',
          data: {
            heading: { type: 'label', id: 'heading', labelProps: { text: 'Ready' } },
            rootNode: { type: 'container' },
            children: [],
          },
        },
        'screens/list.json': fileScreen,
        'templates/row.json': fileTemplate,
      },
    };
    const original = structuredClone(bundle);
    const preset = SEMANTIC_THEME_PRESETS.find(({ id }) => id === 'light_clean')!;
    expect(previewSemanticThemeImpact(bundle, preset)).toMatchObject({
      screenCount: 3,
      templateCount: 2,
      migratedStarterColorCount: 1,
    });
    const { bundle: themed } = applySemanticThemeToBundle(bundle, preset);
    expect(bundle).toEqual(original);
    expect(themed.files['root.json']).toEqual({
      ...original.files['root.json'],
      assets: [
        ...original.files['root.json'].assets.slice(0, 3),
        {
          ...inline,
          children: [
            heading,
            null,
            [],
            { ...plain, style: { bgColor: '${constant.colors.surfaceCard}' } },
          ],
        },
        template,
      ],
    });
    expect(themed.files['screens/list.json']).toEqual(fileScreen);
    expect(themed.files['templates/row.json']).toEqual(fileTemplate);
  });

  it('serializes dropdown binding defaults as SDK string arrays', () => {
    const options = ['First, second', '"quoted"', 'Literal ${text}'];
    const bundle = {
      files: {
        'root.json': { assets: ['screens/home.json', { type: 'constant', data: { options } }] },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            {
              type: 'dropdown',
              id: 'array',
              dropdownProps: { options },
              bindings: { 'dropdownProps.options': 'array' },
            },
            {
              type: 'dropdown',
              id: 'constant',
              dropdownProps: { options: '${constant.options}' },
              bindings: { 'dropdownProps.options': 'constant' },
            },
            { type: 'dropdown', id: 'empty', bindings: { 'dropdownProps.options': 'empty' } },
          ],
        },
      },
    };
    expect(listAllBindingsInBundle(bundle, { width: 480, height: 480, density: 1 })).toMatchObject([
      { storeKey: 'array', defaultValue: JSON.stringify(options) },
      { storeKey: 'constant', defaultValue: JSON.stringify(options) },
      { storeKey: 'empty', defaultValue: '[]' },
    ]);
  });

  it('produces non-destructive overflow repair options (match, fit width, reduce parent padding)', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    // Freeform canvas card thermo_widget (x=16dp, width=196dp) + energy_widget (x=236dp, width=196dp)
    // On 320x480 screen (contentX=16, contentWidth=288), energy_widget overflows right by 128px.
    const frames: WasmResolvedFrame[] = [
      makeFrame({
        path: '/freeform_canvas',
        x: 0,
        y: 0,
        width: 320,
        height: 480,
        contentX: 16,
        contentY: 16,
        contentWidth: 288,
        contentHeight: 448,
        layoutType: 'none',
      }),
      makeFrame({
        path: '/freeform_canvas/energy_widget',
        x: 252,
        y: 98,
        localX: 236,
        localY: 82,
        width: 196,
        height: 168,
      }),
    ];
    const repairs = computeOverflowRepairOptions(
      bundle,
      {
        path: '/freeform_canvas/energy_widget',
        id: 'energy_widget',
        type: 'container',
        x: 252,
        y: 98,
        width: 196,
        height: 168,
        overflowLeft: 0,
        overflowTop: 0,
        overflowRight: 128,
        overflowBottom: 0,
      },
      frames,
      320,
      480,
      1,
    );

    expect(repairs.some((r) => r.id === 'match-width')).toBe(true);
    expect(repairs.some((r) => r.id === 'shift-in-bounds')).toBe(true);
    expect(repairs.some((r) => r.id === 'reduce-parent-padding')).toBe(true);

    // Verify shift-in-bounds places energy_widget back within 288px content box
    const shiftOpt = repairs.find((r) => r.id === 'shift-in-bounds')!;
    const repairedBundle = shiftOpt.apply(bundle);
    const free = listScreensInBundle(repairedBundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const energy = free.screen.children!.find((c) => c.id === 'energy_widget')!;
    expect(energy.placement?.x).toBe('92dp');
  });

  it('maintains consistency across complex-project ops: event-widget duplication, referenced screen deletion, bulk template sync, in-place image replacement, and locatable broken-ref diagnostics', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // 1. Structural equality dedupes cloned bundles without real change
    expect(areBundlesEqual(bundle, structuredClone(bundle))).toBe(true);

    // 2. Duplicating a button with events dedupes actions & passes diagnostics cleanly
    const dupRes = duplicateNodeInBundle(bundle, '/climate_hub/top_bar/scene_nav_btn', 'flex');
    expect(dupRes.newPath).toBe('/climate_hub/top_bar/scene_nav_btn_copy');
    expect(diagnoseBundleCompatibility(dupRes.bundle)).toEqual([]);

    // 3. Deleting a screen referenced in screenFlow cleans up all referencing transitions and reports count
    const delScreenRes = deleteScreenFromBundle(dupRes.bundle, 'scene_settings');
    expect(delScreenRes.error).toBeUndefined();
    expect(delScreenRes.removedTransitionsCount).toBe(2);
    expect(diagnoseBundleCompatibility(delScreenRes.bundle)).toEqual([]);

    // 4. Bulk-pushing templateRef overrides to master viewTemplate updates all instances while preserving instance placements
    expect(countTemplateUsagesInBundle(delScreenRes.bundle).get('metric_tile')).toBe(3);
    const customizedInstance = updateTemplateOverrideInBundle(
      delScreenRes.bundle,
      '/climate_hub/metrics_row/humidity_tile',
      '.',
      {
        placement: { mode: 'flow', width: 'match', height: '92dp', flexGrow: 1 },
        style: { borderColor: '#38BDF8', borderWidth: '2dp' },
      },
    );
    const pushed = pushInstanceOverridesToTemplateInBundle(
      customizedInstance,
      '/climate_hub/metrics_row/humidity_tile',
    );
    expect(pushed.templateId).toBe('metric_tile');
    expect(pushed.instanceCount).toBe(3);
    const masterTpl = listTemplatesInBundle(pushed.bundle).find((t) => t.id === 'metric_tile')!;
    expect(masterTpl.asset.node.id).toBeUndefined();
    expect(masterTpl.asset.node.style?.borderColor).toBe('#38BDF8');
    // Instance placement override was preserved while shared style override was folded into master
    const hub = listScreensInBundle(pushed.bundle).find((s) => s.screen.id === 'climate_hub')!;
    const metricsRow = hub.screen.children!.find((c) => c.id === 'metrics_row')!;
    const humidityInst = metricsRow.children!.find((c) => c.id === 'humidity_tile')!;
    expect(humidityInst.overrides?.['.']?.placement?.height).toBe('92dp');
    expect(humidityInst.overrides?.['.']?.style).toBeUndefined();
    expect(diagnoseBundleCompatibility(pushed.bundle)).toEqual([]);

    // 5. In-place image asset replacement preserves ${image.<id>} refs and updates dimensions cleanly
    const png16 = encodeRgbaToPng(new Uint8Array(16 * 16 * 4).fill(180), 16, 16);
    const png32 = encodeRgbaToPng(new Uint8Array(32 * 24 * 4).fill(210), 32, 24);
    let withImg = registerImageAssetInBundle(pushed.bundle, {
      id: 'status_icon',
      fileName: 'status_icon.png',
      bytes: png16,
      width: 16,
      height: 16,
    });
    withImg = updateNodeInBundle(withImg, '/freeform_canvas', (root) => ({
      ...root,
      children: [
        ...(root.children ?? []),
        { type: 'image', id: 'img_a', imageProps: { src: '${image.status_icon}' } },
        { type: 'image', id: 'img_b', imageProps: { src: '${image.status_icon}' } },
      ],
    }));
    expect(countImageUsagesInBundle(withImg).get('status_icon')).toBe(2);
    const replacedImg = replaceImageAssetInBundle(withImg, 'status_icon', {
      fileName: 'status_icon_v2.png',
      bytes: png32,
      width: 32,
      height: 24,
    });
    expect(replacedImg.error).toBeUndefined();
    expect(replacedImg.updatedRefs).toBe(2);
    const updatedImgEntry = listImageAssetsInBundle(replacedImg.bundle).find(
      (i) => i.id === 'status_icon',
    )!;
    expect(updatedImgEntry.width).toBe(32);
    expect(updatedImgEntry.height).toBe(24);
    expect(diagnoseBundleCompatibility(replacedImg.bundle)).toEqual([]);

    // 6. Broken references (styleRefs, relativeTo, keyboard target, missing image) are detected once with locatable screenId & nodePath
    const withBrokenRefs = updateNodeInBundle(replacedImg.bundle, '/freeform_canvas', (root) => ({
      ...root,
      children: [
        ...(root.children ?? []),
        {
          type: 'keyboard',
          id: 'kb_broken',
          styleRefs: ['nonexistent.style'],
          placement: { mode: 'relative', relativeTo: '${view.deleted_sibling}' },
          keyboardProps: { mode: 'text', targetTextInput: '/freeform_canvas/deleted_input' },
        },
      ],
    }));
    const refDiags = diagnoseBundleCompatibility(withBrokenRefs);
    expect(refDiags.filter((d) => d.nodePath === '/freeform_canvas/kb_broken')).toHaveLength(3);
    expect(
      refDiags.every(
        (d) =>
          d.category === 'reference' &&
          d.screenId === 'freeform_canvas' &&
          d.nodePath === '/freeform_canvas/kb_broken',
      ),
    ).toBe(true);
  });

  it('applies staggered whole-screen entrance choreography cleanly with ascending delays and zero diagnostics', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const res = applyStaggerEntranceToScreen(bundle, 'climate_hub', 'pop', new Map(), 75);
    expect(res.animatedCount).toBeGreaterThanOrEqual(3);
    expect(diagnoseBundleCompatibility(res.bundle)).toEqual([]);

    const entries = listScreenAnimationsInBundle(res.bundle, 'climate_hub').filter(
      (e) => e.animation.id === 'stagger_in',
    );
    expect(entries.length).toBe(res.animatedCount);
    expect(entries[0].animation.delay).toBe(0);
    expect(entries[1].animation.delay).toBe(75);
    expect(entries[2].animation.delay).toBe(150);
  });

  it('supports whole-screen duplication, detail skeletons, clean action deduping, flow cleanup, and Layer-2 interaction completeness checks', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // 1. Repeated button duplication creates clean numeric suffixes (_2, _3) instead of _2_2_2
    const d1 = duplicateNodeInBundle(bundle, '/climate_hub/top_bar/scene_nav_btn', 'flex');
    const d2 = duplicateNodeInBundle(d1.bundle, d1.newPath!, 'flex');
    const hub = listScreensInBundle(d2.bundle).find((s) => s.screen.id === 'climate_hub')!;
    const topBar = hub.screen.children!.find((c) => c.id === 'top_bar')!;
    const actions = topBar.children!.flatMap((c) => (c.events ?? []).map((e) => e.action));
    expect(actions).toContain('open_scenes');
    expect(actions).toContain('open_scenes_2');
    expect(actions).toContain('open_scenes_3');
    expect(diagnoseBundleCompatibility(d2.bundle)).toEqual([]);

    // 2. Detail skeleton creates a pre-wired back-to-home screen with zero errors
    const skel = createScreenFromSkeletonInBundle(d2.bundle, 'detail');
    expect(diagnoseBundleCompatibility(skel.bundle)).toEqual([]);
    const skelFlow = listScreenFlowsInBundle(skel.bundle)[0].flow;
    expect(
      skelFlow.transitions?.some((t) => t.from?.includes(skel.screenId) && t.to === 'climate_hub'),
    ).toBe(true);

    // 3. Whole-screen duplicate clones widgets & outgoing transitions with unique actions
    const dupScreen = duplicateScreenInBundle(skel.bundle, skel.screenId);
    expect(dupScreen.newScreenId).toBeTruthy();
    expect(diagnoseBundleCompatibility(dupScreen.bundle)).toEqual([]);
    const flowAfterDup = listScreenFlowsInBundle(dupScreen.bundle)[0].flow;
    expect(
      flowAfterDup.transitions?.some(
        (t) => t.from?.includes(dupScreen.newScreenId!) && t.to === 'climate_hub',
      ),
    ).toBe(true);

    // 4. Layer-2 completeness detects unreachable screens, unverified bindings, and orphaned flows
    const report = analyzeInteractionCompleteness(dupScreen.bundle, new Set());
    expect(report.unreachableScreens.some((u) => u.screenId === dupScreen.newScreenId)).toBe(true);
    expect(report.unverifiedBindings.length).toBeGreaterThan(0);

    // 5. Action rename sync & orphan cleanup keep flows consistent
    const renamedFlow = syncActionRenameInFlows(
      dupScreen.bundle,
      'open_scenes',
      'open_scenes_renamed',
    );
    expect(renamedFlow.updatedTransitions).toBe(1);
    const afterCleanup = cleanupOrphanedFlowTransitions(renamedFlow.bundle);
    expect(afterCleanup.removedCount).toBe(1);

    // 6. listAllBindingsInBundle indexes bindings with saved default values across screens
    const bindings = listAllBindingsInBundle(bundle);
    expect(
      bindings.some((b) => b.storeKey === 'roomTitle' && b.defaultValue.includes('客厅')),
    ).toBe(true);
  });

  it('extracts widgets containing static events[].action into viewTemplate without action collision, flags CJK font mismatch, tracks color token usages, and reports skipped routes on button copy', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // 1. Extracting a container whose child switch/button carries a static action lifts events to instance overrides
    const extracted = extractTemplateFromNode(bundle, '/climate_hub/top_bar');
    expect(extracted.templateId).toBeTruthy();
    expect(extracted.liftedActionCount).toBeGreaterThan(0);
    // Master template must contain NO static action so C++ validate_document does not collide
    const tpl = listTemplatesInBundle(extracted.bundle).find((t) => t.id === extracted.templateId)!;
    const tplJson = JSON.stringify(tpl.asset.node);
    expect(tplJson).not.toContain('"action"');
    expect(diagnoseBundleCompatibility(extracted.bundle)).toEqual([]);

    // Instantiating a 2nd copy of the extracted template also passes diagnostics with zero collisions
    const inst2 = instantiateTemplateInBundle(
      extracted.bundle,
      extracted.templateId!,
      '/freeform_canvas',
    );
    expect(inst2.newPath).toBeTruthy();
    expect(diagnoseBundleCompatibility(inst2.bundle)).toEqual([]);

    // 2. CJK text on Latin-only ${font.default} triggers compatibility warning + 1-click zh_CN repair
    expect(hasFontGlyphMismatch('我的家', '${font.default}')).toBe(true);
    expect(hasFontGlyphMismatch('17:45', '${font.default}')).toBe(false);
    expect(hasFontGlyphMismatch('我的家', '${font.zh_CN}')).toBe(false);

    const withCjkOnLatin = updateNodeInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({
        ...n,
        labelProps: { text: '我的家' },
        style: { ...n.style, font: '${font.default}' },
      }),
    );
    const fontDiags = diagnoseBundleCompatibility(withCjkOnLatin);
    expect(fontDiags.some((d) => d.fixKind === 'switch-to-zh-font')).toBe(true);
    const fixedFont = repairNodeFontToZhInBundle(
      withCjkOnLatin,
      '/climate_hub/top_bar/room_title_group/room_name',
    );
    expect(diagnoseBundleCompatibility(fixedFont)).toEqual([]);

    // 3. Multi-select batch color token binding & reverse token usage lookup
    const batched = batchApplyStyleColorInBundle(
      bundle,
      ['/climate_hub/mode_bar/mode_comfort', '/climate_hub/mode_bar/mode_sleep'],
      'bgColor',
      '${constant.colors.accentCyan}',
    );
    expect(batched.updatedCount).toBe(2);
    const usages =
      listColorTokenUsagesInBundle(batched.bundle).get('${constant.colors.accentCyan}') ?? [];
    expect(usages.some((u) => u.nodePath === '/climate_hub/mode_bar/mode_comfort')).toBe(true);
    expect(usages.some((u) => u.nodePath === '/climate_hub/mode_bar/mode_sleep')).toBe(true);

    // 4. Duplicating a button wired to screenFlow reports skippedFlowRoutes explicitly
    const dupNav = duplicateNodeInBundle(bundle, '/climate_hub/top_bar/scene_nav_btn', 'flex');
    expect(dupNav.skippedFlowRoutes).toHaveLength(1);
    expect(dupNav.skippedFlowRoutes[0]).toMatchObject({
      sourceScreenId: 'climate_hub',
      oldAction: 'open_scenes',
      newAction: 'open_scenes_2',
      targetScreenId: 'scene_settings',
    });

    // 5. Duplicating a templateRef with lifted overrides.events dedupes actions & preserves bindings on template style sync
    const dupTplRef = duplicateNodeInBundle(extracted.bundle, '/climate_hub/top_bar', 'flex');
    expect(dupTplRef.newPath).toBe('/climate_hub/top_bar_copy');
    expect(dupTplRef.dedupedActionsCount).toBeGreaterThan(0);
    expect(diagnoseBundleCompatibility(dupTplRef.bundle)).toEqual([]);

    // Bind distinct keys per template instance, tweak shared style, push style to template -> bindings stay instance-local!
    let multiInst = updateTemplateOverrideInBundle(
      dupTplRef.bundle,
      '/climate_hub/top_bar',
      'room_title_group/room_name',
      { bindings: { 'labelProps.text': 'room_a_title' }, labelProps: { text: '客厅' } },
    );
    multiInst = updateTemplateOverrideInBundle(
      multiInst,
      '/climate_hub/top_bar_copy',
      'room_title_group/room_name',
      { bindings: { 'labelProps.text': 'room_b_title' }, labelProps: { text: '卧室' } },
    );
    multiInst = updateTemplateOverrideInBundle(multiInst, '/climate_hub/top_bar', '.', {
      style: { bgColor: '#1E293B' },
    });
    const pushed = pushInstanceOverridesToTemplateInBundle(multiInst, '/climate_hub/top_bar');
    expect(pushed.instanceCount).toBe(2);
    const tplBindings = listAllBindingsInBundle(pushed.bundle);
    expect(
      tplBindings.some(
        (b) =>
          b.nodePath === '/climate_hub/top_bar/room_title_group/room_name' &&
          b.storeKey === 'room_a_title',
      ),
    ).toBe(true);
    expect(
      tplBindings.some(
        (b) =>
          b.nodePath === '/climate_hub/top_bar_copy/room_title_group/room_name' &&
          b.storeKey === 'room_b_title',
      ),
    ).toBe(true);

    // Verify direct master template editing updates size (height), padding, gap, and style across instances
    const masterUpdated = patchTemplateMasterInBundle(pushed.bundle, extracted.templateId!, '.', {
      style: { bgColor: '#0F172A', radius: '20dp', padding: '16dp' },
      layout: { gap: '14dp' },
      placement: { height: '72dp' },
    });
    expect(masterUpdated.instanceCount).toBe(2);
    const updatedTpl = listTemplatesInBundle(masterUpdated.bundle).find(
      (t) => t.id === extracted.templateId,
    )!;
    expect(updatedTpl.asset.node.style?.bgColor).toBe('#0F172A');
    expect(updatedTpl.asset.node.style?.padding).toBe('16dp');
    expect(updatedTpl.asset.node.layout?.gap).toBe('14dp');
    expect(updatedTpl.asset.node.placement?.height).toBe('72dp');
    // Also verify wrapLabelWithUnitSiblingInBundle creates a horizontal [value, unit] row
    const wrappedUnit = wrapLabelWithUnitSiblingInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      '°C',
    );
    expect(wrappedUnit.groupPath).toBeTruthy();
    expect(wrappedUnit.valueLabelPath).toBe(`${wrappedUnit.groupPath}/room_name`);
    const wrappedDiag = diagnoseBundleCompatibility(wrappedUnit.bundle);
    expect(wrappedDiag).toEqual([]);

    // Verify extractNumericLabelFormat preserves prefix/suffix (including hyphens & negatives)
    expect(extractNumericLabelFormat('当前亮度 50%')).toEqual({
      prefix: '当前亮度 ',
      suffix: '%',
    });
    expect(extractNumericLabelFormat('目标温度 24.5°C')).toEqual({
      prefix: '目标温度 ',
      suffix: '°C',
    });
    expect(extractNumericLabelFormat('Wi-Fi 50%')).toEqual({
      prefix: 'Wi-Fi ',
      suffix: '%',
    });
    expect(extractNumericLabelFormat('温度 -5°C')).toEqual({
      prefix: '温度 ',
      suffix: '°C',
    });
    expect(extractNumericLabelFormat('64')).toBeNull();
    expect(extractNumericLabelFormat('开度控制 · 示例')).toBeNull();

    // Verify wrapLabelWithUnitSiblingInBundle strips trailing unit so "50%" does not become "50%%"
    const labelWithPct = updateNodeInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({ ...n, labelProps: { text: '当前亮度 50%' } }),
    );
    const wrappedPct = wrapLabelWithUnitSiblingInBundle(
      labelWithPct,
      '/climate_hub/top_bar/room_title_group/room_name',
      '%',
    );
    expect(wrappedPct.valueLabelPath).toBeTruthy();
    const valueLabelAfterWrap = findNodeInBundle(wrappedPct.bundle, wrappedPct.valueLabelPath!);
    expect(valueLabelAfterWrap?.labelProps?.text).toBe('当前亮度 50');

    // Verify MR !135 AOT codegen guards: E031 int/string subject conflict (direct, suffix-key, and templateRef) & auto fontSet.json
    expect(deriveCompanionTextBindingKey('demo_curtain_open')).toBe('demo_curtain_open_text');
    expect(deriveCompanionTextBindingKey('demo_curtain_open_text')).toBe(
      'demo_curtain_open_text_label',
    );
    expect(
      deriveCompanionTextBindingKey('targetTemp', new Set(['targetTemp', 'targetTemp_text'])),
    ).toBe('targetTemp_text_2');
    expect(isCompanionTextBindingKey('demo_curtain_open', 'demo_curtain_open_text')).toBe(true);
    expect(isCompanionTextBindingKey('targetTemp', 'targetTempText')).toBe(true);

    const withAotConflict = updateNodeInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({
        ...n,
        bindings: { 'labelProps.text': 'targetTemp' },
      }),
    );
    const conflictDiags = diagnoseBundleCompatibility(withAotConflict);
    expect(conflictDiags.some((d) => d.fixKind === 'split-aot-binding-key')).toBe(true);
    const splitFixed = repairAotBindingTypeConflictInBundle(
      withAotConflict,
      '/climate_hub/top_bar/room_title_group/room_name',
      'labelProps.text',
    );
    expect(
      diagnoseBundleCompatibility(splitFixed).some((d) => d.fixKind === 'split-aot-binding-key'),
    ).toBe(false);

    // TemplateRef descendant E031 repair writes through overrides and clears diagnostic
    const tplConflictBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/home.json', 'templates/readout.json'],
        },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          children: [
            { type: 'slider', id: 'ctrl', bindings: { 'rangeProps.value': 'level_text' } },
            { type: 'templateRef', id: 'readout', templateId: 'readout' },
          ],
        },
        'templates/readout.json': {
          type: 'viewTemplate',
          id: 'readout',
          node: {
            type: 'container',
            children: [{ type: 'label', id: 'val', bindings: { 'labelProps.text': 'level_text' } }],
          },
        },
      },
    };
    const tplE031 = diagnoseBundleCompatibility(tplConflictBundle).find(
      (d) => d.fixKind === 'split-aot-binding-key',
    );
    expect(tplE031?.nodePath).toBe('/home/readout/val');
    const tplFixed = repairAotBindingTypeConflictInBundle(
      tplConflictBundle,
      tplE031!.nodePath!,
      tplE031!.fixToken!,
    );
    expect(
      diagnoseBundleCompatibility(tplFixed).some((d) => d.fixKind === 'split-aot-binding-key'),
    ).toBe(false);

    // E060 matches emit_flow.py::action_bindings: scoped by (sourceScreen, action)
    // 1. Different source screens sharing the same action name are valid (no E060)
    const crossSourceBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: [
            'screens/a.json',
            'screens/b.json',
            'screens/c.json',
            'screens/d.json',
            'flows/one.json',
            'flows/two.json',
          ],
        },
        'screens/a.json': { type: 'viewScreen', id: 'a', children: [] },
        'screens/b.json': { type: 'viewScreen', id: 'b', children: [] },
        'screens/c.json': { type: 'viewScreen', id: 'c', children: [] },
        'screens/d.json': { type: 'viewScreen', id: 'd', children: [] },
        'flows/one.json': {
          type: 'screenFlow',
          id: 'one',
          initial: 'a',
          screens: ['a', 'b'],
          transitions: [{ from: ['a'], action: 'go', to: 'b' }],
        },
        'flows/two.json': {
          type: 'screenFlow',
          id: 'two',
          initial: 'c',
          screens: ['c', 'd'],
          transitions: [{ from: ['c'], action: 'go', to: 'd' }],
        },
      },
    };
    expect(
      diagnoseBundleCompatibility(crossSourceBundle).some((d) => d.message.includes('E060')),
    ).toBe(false);

    // 2. Explicit `from` overriding a wildcard transition in the same flow is valid (no E060)
    const wildcardOverrideBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/a.json', 'screens/b.json', 'screens/c.json', 'flows/main.json'],
        },
        'screens/a.json': { type: 'viewScreen', id: 'a', children: [] },
        'screens/b.json': { type: 'viewScreen', id: 'b', children: [] },
        'screens/c.json': { type: 'viewScreen', id: 'c', children: [] },
        'flows/main.json': {
          type: 'screenFlow',
          id: 'main',
          initial: 'a',
          screens: ['a', 'b', 'c'],
          transitions: [
            { from: [], action: 'go', to: 'b' },
            { from: ['a'], action: 'go', to: 'c' },
          ],
        },
      },
    };
    expect(
      diagnoseBundleCompatibility(wildcardOverrideBundle).some((d) => d.message.includes('E060')),
    ).toBe(false);

    // 3. Same source screen + same action mapping to two different targets triggers E060
    const sameSourceConflictBundle = {
      files: {
        'root.json': {
          version: '0.1.1',
          assets: ['screens/a.json', 'screens/b.json', 'screens/c.json', 'flows/main.json'],
        },
        'screens/a.json': { type: 'viewScreen', id: 'a', children: [] },
        'screens/b.json': { type: 'viewScreen', id: 'b', children: [] },
        'screens/c.json': { type: 'viewScreen', id: 'c', children: [] },
        'flows/main.json': {
          type: 'screenFlow',
          id: 'main',
          initial: 'a',
          screens: ['a', 'b', 'c'],
          transitions: [
            { from: ['a'], action: 'go', to: 'b' },
            { from: ['a'], action: 'go', to: 'c' },
          ],
        },
      },
    };
    expect(
      diagnoseBundleCompatibility(sameSourceConflictBundle).some((d) =>
        d.message.includes('E060'),
      ),
    ).toBe(true);

    // 4. E030 flags runtime-only binding fields unsupported by jsonui_codegen (e.g. style.textColor)
    const withUnsupportedAotBinding = updateNodeInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({
        ...n,
        bindings: { ...n.bindings, 'style.textColor': 'roomColor' },
      }),
    );
    expect(
      diagnoseBundleCompatibility(withUnsupportedAotBinding).some(
        (d) =>
          d.message.includes('E030') &&
          d.path === '/climate_hub/top_bar/room_title_group/room_name.bindings.style.textColor',
      ),
    ).toBe(true);

    // Auto fontSet recomputes referenced fonts even when an unreferenced sibling fontSet.json was re-imported
    const withStaleSiblingFontSet = {
      ...bundle,
      files: {
        ...bundle.files,
        'fontSet.json': {
          type: 'fontSet',
          fonts: [
            {
              id: 'zh_CN',
              kind: 'file',
              src: 'NotoSansSC-Regular.subset.ttf',
              languages: ['zh_CN'],
            },
          ],
        },
      },
    };
    const addedDefaultFont = updateNodeInBundle(
      withStaleSiblingFontSet,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({ ...n, style: { ...n.style, font: '${font.default}' } }),
    );
    const autoFonts = buildAutoFontSetForBundle(addedDefaultFont);
    expect(autoFonts?.type).toBe('fontSet');
    expect(autoFonts?.fonts.map((f) => f.id).sort()).toEqual(['default', 'zh_CN']);
    // Both instances still retain their distinct bindings
    const afterMasterBindings = listAllBindingsInBundle(masterUpdated.bundle);
    expect(
      afterMasterBindings.some(
        (b) =>
          b.nodePath === '/climate_hub/top_bar/room_title_group/room_name' &&
          b.storeKey === 'room_a_title',
      ),
    ).toBe(true);
    expect(
      afterMasterBindings.some(
        (b) =>
          b.nodePath === '/climate_hub/top_bar_copy/room_title_group/room_name' &&
          b.storeKey === 'room_b_title',
      ),
    ).toBe(true);

    // Verify instantiateTemplateInBundle respects explicit insertIndex
    const insertedAtZero = instantiateTemplateInBundle(
      masterUpdated.bundle,
      extracted.templateId!,
      '/climate_hub',
      { inFlexParent: true, insertIndex: 0 },
    );
    expect(insertedAtZero.newPath).toBeTruthy();
    const hubChildren = listScreensInBundle(insertedAtZero.bundle).find(
      (s) => s.screen.id === 'climate_hub',
    )!.screen.children!;
    expect(`/${'climate_hub'}/${hubChildren[0].id}`).toBe(insertedAtZero.newPath);

    // Verify clearing a template descendant binding actually deletes it (P0-1 regression)
    const clearedTplBinding = updateTemplateOverrideInBundle(
      pushed.bundle,
      '/climate_hub/top_bar_copy',
      'room_title_group/room_name',
      { bindings: {} },
    );
    expect(
      listAllBindingsInBundle(clearedTplBinding).some(
        (b) =>
          b.nodePath === '/climate_hub/top_bar_copy/room_title_group/room_name' &&
          b.storeKey === 'room_b_title',
      ),
    ).toBe(false);

    // 6. Incompatible binding field (label bound to rangeProps.value) is flagged & auto-repaired without clobbering existing bindings (P0-6)
    expect(isBindingFieldCompatible('label', 'rangeProps.value')).toBe(false);
    expect(isBindingFieldCompatible('label', 'labelProps.text')).toBe(true);
    const withBadBinding = updateNodeInBundle(
      bundle,
      '/climate_hub/top_bar/room_title_group/room_name',
      (n) => ({
        ...n,
        bindings: { 'labelProps.text': 'keep_me', 'rangeProps.value': 'demo_curtain_open' },
      }),
    );
    const badBindDiags = diagnoseBundleCompatibility(withBadBinding);
    expect(badBindDiags.some((d) => d.fixKind === 'fix-binding-field')).toBe(true);
    const fixedBind = repairIncompatibleBindingFieldInBundle(
      withBadBinding,
      '/climate_hub/top_bar/room_title_group/room_name',
      'rangeProps.value',
    );
    expect(
      diagnoseBundleCompatibility(fixedBind).some((d) => d.fixKind === 'fix-binding-field'),
    ).toBe(false);
    const fixedEntries = listAllBindingsInBundle(fixedBind).filter(
      (b) => b.nodePath === '/climate_hub/top_bar/room_title_group/room_name',
    );
    expect(
      fixedEntries.some((b) => b.fieldPath === 'labelProps.text' && b.storeKey === 'keep_me'),
    ).toBe(true);
    expect(
      fixedEntries.some(
        (b) => b.fieldPath === 'style.textColor' && b.storeKey === 'demo_curtain_open',
      ),
    ).toBe(true);
  });

  it('exempts composite vector line icons from overlap warnings while still flagging independent freeform lines', () => {
    const mkFrame = (
      path: string,
      parentPath: string,
      id: string,
      type: string,
      x: number,
      y: number,
      width: number,
      height: number,
      placementMode: 'flow' | 'absolute' = 'absolute',
    ) => ({
      path,
      parentPath,
      id,
      type,
      localX: x,
      localY: y,
      x,
      y,
      width,
      height,
      contentX: x,
      contentY: y,
      contentWidth: width,
      contentHeight: height,
      layoutType: 'none' as const,
      flexFlow: 'row' as const,
      placementMode,
    });

    // 1. Composite multi-stroke icon box (20x20 container with overlapping absolute line strokes at origin) -> 0 overlaps
    const iconFrames = [
      mkFrame('/home', '', 'home', 'screen', 0, 0, 480, 480, 'flow'),
      mkFrame('/home/ico', '/home', 'ico', 'container', 16, 16, 20, 20, 'flow'),
      mkFrame('/home/ico/s1', '/home/ico', 's1', 'line', 16, 16, 20, 20, 'absolute'),
      mkFrame('/home/ico/s2', '/home/ico', 's2', 'line', 16, 16, 20, 20, 'absolute'),
    ];
    const iconReport = analyzeScreenGeometryHealth(iconFrames, 480, 480);
    expect(iconReport.siblingOverlaps).toHaveLength(0);

    // 2. Two independent offset/partially intersecting freeform lines -> 1 overlap warning
    const independentFrames = [
      mkFrame('/home', '', 'home', 'screen', 0, 0, 480, 480, 'flow'),
      mkFrame('/home/l1', '/home', 'l1', 'line', 16, 20, 100, 14, 'absolute'),
      mkFrame('/home/l2', '/home', 'l2', 'line', 48, 24, 100, 14, 'absolute'),
    ];
    const lineReport = analyzeScreenGeometryHealth(independentFrames, 480, 480);
    expect(lineReport.siblingOverlaps).toHaveLength(1);
    expect(lineReport.siblingOverlaps[0].pathA).toBe('/home/l1');
    expect(lineReport.siblingOverlaps[0].pathB).toBe('/home/l2');
  });

  it('writes rangeProps.draggable only for progressBar and omits it for slider and arc', () => {
    const mkCtx = () => ({
      inStructuredParent: false,
      usedIdsInParent: new Set<string>(),
      usedActionsGlobal: new Set<string>(),
      notes: [] as string[],
      needsPlaceholderImage: false,
    });
    const pbar = normalizeShorthandNode(
      {
        type: 'progressBar',
        id: 'pbar',
        rangeProps: { min: 0, max: 100, value: 40, draggable: true },
      },
      mkCtx(),
    );
    const sld = normalizeShorthandNode(
      {
        type: 'slider',
        id: 'sld',
        rangeProps: { min: 0, max: 100, value: 40, draggable: true },
      },
      mkCtx(),
    );
    const dial = normalizeShorthandNode(
      {
        type: 'arc',
        id: 'dial',
        rangeProps: { min: 0, max: 100, value: 40, draggable: true },
      },
      mkCtx(),
    );
    expect(pbar.rangeProps?.draggable).toBe(true);
    expect(sld.rangeProps?.draggable).toBeUndefined();
    expect(dial.rangeProps?.draggable).toBeUndefined();
  });
});
