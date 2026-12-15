import { describe, expect, it } from 'vitest';
import { remapSidecarPathMetadata } from '../src/agent/studio-agent-engine.ts';
import {
  computeCanvasDrawBoxDp,
  computeDistanceMeasurements,
  computeFlexReorderTarget,
  computeResizedRect,
  pickCanvasNodeWithScope,
  snapMovingRect,
} from '../src/canvas/snap-and-measure.ts';
import { createClimateHubBenchmarkBundle } from '../src/ir/benchmark-climate-hub.ts';
import {
  applyFreeMoveToBundle,
  applyResizeToBundle,
  buildLayerPathMap,
  buildScreenLayerTree,
  convertContainerLayoutMode,
  deleteNodesFromBundle,
  duplicateNodeInBundle,
  listScreensInBundle,
  reorderChildInBundle,
} from '../src/ir/bundle-ops.ts';
import type { StudioSidecarMeta, WasmResolvedFrame } from '../src/ir/types.ts';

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

describe('Direct manipulation IR transforms & Snap/Measure engine', () => {
  it('moves free-layout nodes while preserving dp units and relative anchors', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const moved = applyFreeMoveToBundle(bundle, [
      {
        path: '/freeform_canvas/thermo_widget',
        nextLocalX: 42,
        nextLocalY: 110,
        deltaX: 26,
        deltaY: 28,
      },
    ]);

    const freeScreen = listScreensInBundle(moved).find((s) => s.screen.id === 'freeform_canvas')!;
    const thermo = freeScreen.screen.children!.find((c) => c.id === 'thermo_widget')!;
    expect(thermo.placement?.mode).toBe('absolute');
    expect(thermo.placement?.x).toBe('42dp');
    expect(thermo.placement?.y).toBe('110dp');
  });

  it('applies 8-way resize on West/North edges and clears flexGrow when resizing along Flex main axis', () => {
    const { bundle } = createClimateHubBenchmarkBundle();

    // Free layout NW resize updates x/y/width/height
    const resizedFree = applyResizeToBundle(bundle, {
      path: '/freeform_canvas/energy_widget',
      parentLayoutType: 'none',
      nextLocalX: 220,
      nextLocalY: 70,
      nextWidth: 212,
      nextHeight: 180,
      deltaCenterX: -8,
      deltaCenterY: -6,
      changeX: true,
      changeY: true,
      changeWidth: true,
      changeHeight: true,
    });
    const freeScreen = listScreensInBundle(resizedFree).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    const energy = freeScreen.screen.children!.find((c) => c.id === 'energy_widget')!;
    expect(energy.placement?.x).toBe('220dp');
    expect(energy.placement?.y).toBe('70dp');
    expect(energy.placement?.width).toBe('212dp');
    expect(energy.placement?.height).toBe('180dp');

    // Flex child resize keeps placement.mode: 'flow' and resets flexGrow on row main axis
    const resizedFlex = applyResizeToBundle(bundle, {
      path: '/climate_hub/mode_bar/mode_comfort',
      parentLayoutType: 'flex',
      parentFlexFlow: 'row',
      nextLocalX: 0,
      nextLocalY: 0,
      nextWidth: 160,
      nextHeight: 40,
      deltaCenterX: 0,
      deltaCenterY: 0,
      changeX: false,
      changeY: false,
      changeWidth: true,
      changeHeight: false,
    });
    const hub = listScreensInBundle(resizedFlex).find((s) => s.screen.id === 'climate_hub')!;
    const modeBar = hub.screen.children!.find((c) => c.id === 'mode_bar')!;
    const comfortBtn = modeBar.children!.find((c) => c.id === 'mode_comfort')!;
    expect(comfortBtn.placement?.mode).toBe('flow');
    expect(comfortBtn.placement?.flexGrow).toBe(0);
    expect(comfortBtn.placement?.width).toBe('160dp');
  });

  it('snaps moving and resizing rectangles to sibling edges and parent centers', () => {
    const parent = makeFrame({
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
    const sibling = makeFrame({
      path: '/freeform_canvas/energy_widget',
      x: 252,
      y: 98,
      width: 196,
      height: 168,
    });

    // Moving box bottom edge (260+100=360?) Let's test aligning top edge to sibling y=98 when proposed y=101
    const snappedMove = snapMovingRect(
      { x: 30, y: 101, width: 196, height: 168 },
      parent,
      [sibling],
      5,
    );
    expect(snappedMove.rect.y).toBe(98);
    expect(
      snappedMove.guides.some((g) => g.orientation === 'horizontal' && g.position === 98),
    ).toBe(true);

    // Resizing east edge near sibling left edge (252) snaps cleanly
    const snappedResize = computeResizedRect({
      startRect: { x: 32, y: 98, width: 196, height: 168 },
      handle: 'e',
      dx: 21, // right edge moves from 228 -> 249, within 3px of sibling.x=252
      dy: 0,
      parentFrame: parent,
      siblingFrames: [sibling],
      snapThresholdPx: 5,
    });
    expect(snappedResize.rect.width).toBe(220);
    expect(
      snappedResize.guides.some((g) => g.orientation === 'vertical' && g.position === 252),
    ).toBe(true);
  });

  it('computes Alt red-line distances between siblings and to enclosing container padding box', () => {
    const parentContent = { x: 16, y: 16, width: 448, height: 448 };
    const cardA = { x: 32, y: 98, width: 196, height: 168 };
    const cardB = { x: 252, y: 98, width: 196, height: 168 };

    const siblingMeasure = computeDistanceMeasurements(cardA, cardB);
    expect(siblingMeasure).toHaveLength(1);
    expect(siblingMeasure[0]).toMatchObject({
      orientation: 'horizontal',
      x1: 228,
      x2: 252,
      distance: 24,
    });

    const parentMeasure = computeDistanceMeasurements(cardA, parentContent);
    expect(parentMeasure).toHaveLength(4);
    expect(parentMeasure.map((l) => l.distance)).toEqual([16, 236, 82, 198]);
  });

  it('computes Flex drag insertion slot and reorders children without breaking flow mode', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const hubScreen = listScreensInBundle(bundle).find(
      (s) => s.screen.id === 'climate_hub',
    )!.screen;
    const layerMap = buildLayerPathMap(buildScreenLayerTree(hubScreen));
    const metricsRowItem = layerMap.get('/climate_hub/metrics_row')!;

    const metricsRowFrame = makeFrame({
      path: '/climate_hub/metrics_row',
      x: 16,
      y: 276,
      width: 448,
      height: 88,
      contentX: 16,
      contentY: 276,
      contentWidth: 448,
      contentHeight: 88,
      layoutType: 'flex',
      flexFlow: 'row',
    });

    const frameByPath = new Map<string, WasmResolvedFrame>([
      ['/climate_hub/metrics_row', metricsRowFrame],
      [
        '/climate_hub/metrics_row/humidity_tile',
        makeFrame({
          path: '/climate_hub/metrics_row/humidity_tile',
          x: 16,
          y: 276,
          width: 142,
          height: 86,
        }),
      ],
      [
        '/climate_hub/metrics_row/aqi_tile',
        makeFrame({
          path: '/climate_hub/metrics_row/aqi_tile',
          x: 168,
          y: 276,
          width: 142,
          height: 86,
        }),
      ],
      [
        '/climate_hub/metrics_row/power_tile',
        makeFrame({
          path: '/climate_hub/metrics_row/power_tile',
          x: 320,
          y: 276,
          width: 144,
          height: 86,
        }),
      ],
    ]);

    // Dragging humidity_tile past power_tile center (x=420)
    const calc = computeFlexReorderTarget({
      parentItem: metricsRowItem,
      parentFrame: metricsRowFrame,
      draggedPath: '/climate_hub/metrics_row/humidity_tile',
      frameByPath,
      pointerX: 420,
      pointerY: 310,
    });

    expect(calc).not.toBeNull();
    expect(calc!.isNoOp).toBe(false);
    expect(calc!.insertIndex).toBe(3);

    const reordered = reorderChildInBundle(
      bundle,
      calc!.parentPath,
      calc!.draggedId,
      calc!.insertIndex,
    );
    const updatedHub = listScreensInBundle(reordered).find((s) => s.screen.id === 'climate_hub')!;
    const updatedMetrics = updatedHub.screen.children!.find((c) => c.id === 'metrics_row')!;
    expect(updatedMetrics.children!.map((c) => c.id)).toEqual([
      'aqi_tile',
      'power_tile',
      'humidity_tile',
    ]);
  });

  it('supports scope-aware hierarchical click, double-click drill-down, and Ctrl+click deep select', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const freeScreen = listScreensInBundle(bundle).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!.screen;
    const layerMap = buildLayerPathMap(buildScreenLayerTree(freeScreen));

    const frames: WasmResolvedFrame[] = [
      makeFrame({ path: '/freeform_canvas', x: 0, y: 0, width: 480, height: 480 }),
      makeFrame({ path: '/freeform_canvas/thermo_widget', x: 32, y: 98, width: 196, height: 168 }),
      makeFrame({
        path: '/freeform_canvas/thermo_widget/thermo_big',
        x: 46,
        y: 155,
        width: 92,
        height: 34,
      }),
    ];

    // 1. First click inside thermo_big picks top-level container thermo_widget
    const first = pickCanvasNodeWithScope({
      canvasX: 60,
      canvasY: 165,
      frames,
      layerMap,
      selectedPaths: ['/freeform_canvas'],
      screenRootPath: '/freeform_canvas',
    });
    expect(first).toBe('/freeform_canvas/thermo_widget');

    // 2. Double click drills into child thermo_big
    const drilled = pickCanvasNodeWithScope({
      canvasX: 60,
      canvasY: 165,
      frames,
      layerMap,
      selectedPaths: ['/freeform_canvas/thermo_widget'],
      screenRootPath: '/freeform_canvas',
      drillDown: true,
    });
    expect(drilled).toBe('/freeform_canvas/thermo_widget/thermo_big');

    // 3. Ctrl+click directly deep-selects thermo_big even from root
    const deep = pickCanvasNodeWithScope({
      canvasX: 60,
      canvasY: 165,
      frames,
      layerMap,
      selectedPaths: ['/freeform_canvas'],
      screenRootPath: '/freeform_canvas',
      deepSelect: true,
    });
    expect(deep).toBe('/freeform_canvas/thermo_widget/thermo_big');
  });

  it('losslessly converts Flex <-> Free layout, duplicates, and deletes nodes', () => {
    const { bundle } = createClimateHubBenchmarkBundle();
    const frameByPath = new Map<string, WasmResolvedFrame>([
      [
        '/climate_hub/mode_bar/mode_comfort',
        makeFrame({
          path: '/climate_hub/mode_bar/mode_comfort',
          localX: 0,
          localY: 0,
          width: 138,
          height: 40,
        }),
      ],
      [
        '/climate_hub/mode_bar/mode_sleep',
        makeFrame({
          path: '/climate_hub/mode_bar/mode_sleep',
          localX: 146,
          localY: 0,
          width: 138,
          height: 40,
        }),
      ],
      [
        '/climate_hub/mode_bar/mode_away',
        makeFrame({
          path: '/climate_hub/mode_bar/mode_away',
          localX: 292,
          localY: 0,
          width: 138,
          height: 40,
        }),
      ],
    ]);

    const converted = convertContainerLayoutMode(
      bundle,
      '/climate_hub/mode_bar',
      'none',
      frameByPath,
    );
    const hub = listScreensInBundle(converted).find((s) => s.screen.id === 'climate_hub')!;
    const modeBar = hub.screen.children!.find((c) => c.id === 'mode_bar')!;
    expect(modeBar.layout?.type).toBe('none');
    expect(modeBar.children![1].placement).toMatchObject({
      mode: 'absolute',
      x: 146,
      y: 0,
      width: '138dp',
      height: '40dp',
    });

    const dup = duplicateNodeInBundle(converted, '/freeform_canvas/thermo_widget', 'none', 20);
    expect(dup.newPath).toBe('/freeform_canvas/thermo_widget_copy');
    const afterDelete = deleteNodesFromBundle(dup.bundle, ['/freeform_canvas/thermo_widget_copy']);
    const freeAfter = listScreensInBundle(afterDelete).find(
      (s) => s.screen.id === 'freeform_canvas',
    )!;
    expect(freeAfter.screen.children!.some((c) => c.id === 'thermo_widget_copy')).toBe(false);
  });

  it('remaps sidecar metadata paths when moving nodes and scales canvas draw coordinates by density', () => {
    const bundle = {
      files: {
        'root.json': { type: 'root', version: '0.1.1', assets: ['screens/home.json'] },
        'screens/home.json': {
          type: 'viewScreen',
          id: 'home',
          node: {
            type: 'container',
            id: 'home',
            children: [
              {
                type: 'container',
                id: 'panel',
                children: [{ type: 'label', id: 'temp', labelProps: { text: '24' } }],
              },
            ],
          },
        },
      },
    };
    const meta: StudioSidecarMeta = {
      schemaVersion: 1,
      projectName: 'Demo',
      canvasResolution: {
        width: 480,
        height: 480,
        density: 2,
        fontScale: 1,
        language: 'zh_CN',
        theme: 'default',
      },
      bindingFormats: {
        '/home/temp': { suffix: '°C' },
      },
      nodes: {
        '/home/temp': { displayName: '室内温度', locked: true },
      },
    };

    const remapped = remapSidecarPathMetadata(bundle, meta, '/home/temp', '/home/panel/temp');
    expect(remapped.bindingFormats?.['/home/panel/temp']).toEqual({ suffix: '°C' });
    expect(remapped.bindingFormats?.['/home/temp']).toBeUndefined();
    expect(remapped.nodes?.['/home/panel/temp']).toEqual({ displayName: '室内温度', locked: true });
    expect(remapped.nodes?.['/home/temp']).toBeUndefined();

    const dragged = computeCanvasDrawBoxDp({
      canvasBox: { x: 20, y: 40, width: 100, height: 80 },
      cx: 0,
      cy: 0,
      wasDragged: true,
      parentContentX: 0,
      parentContentY: 0,
      defaultWidth: 120,
      defaultHeight: 40,
      density: 2,
    });
    expect(dragged).toEqual({ x: 10, y: 20, width: 50, height: 40 });

    const clicked = computeCanvasDrawBoxDp({
      canvasBox: { x: 0, y: 0, width: 0, height: 0 },
      cx: 200,
      cy: 100,
      wasDragged: false,
      parentContentX: 40,
      parentContentY: 20,
      defaultWidth: 80,
      defaultHeight: 40,
      density: 2,
    });
    expect(clicked).toEqual({ x: 40, y: 20, width: 80, height: 40 });
  });

  it('keeps flex reorder insertIndex in full sibling index space when a sibling lacks a frame', () => {
    const child = (id: string) => ({
      id,
      path: `/screen/row/${id}`,
      type: 'container' as const,
      node: { type: 'container' as const, id },
      children: [],
    });
    const parentItem = {
      id: 'row',
      path: '/screen/row',
      type: 'container' as const,
      node: { type: 'container' as const, id: 'row' },
      children: [child('a'), child('b'), child('c'), child('d')],
    };
    const parentFrame = makeFrame({
      path: '/screen/row',
      x: 0,
      y: 0,
      width: 400,
      height: 80,
      contentX: 0,
      contentY: 0,
      contentWidth: 400,
      contentHeight: 80,
      layoutType: 'flex',
      flexFlow: 'row',
    });
    // Sibling 'b' has no resolved frame (e.g. hidden/unmounted).
    const frameByPath = new Map<string, WasmResolvedFrame>([
      ['/screen/row/a', makeFrame({ path: '/screen/row/a', x: 10, y: 10, width: 60, height: 60 })],
      ['/screen/row/c', makeFrame({ path: '/screen/row/c', x: 100, y: 10, width: 60, height: 60 })],
      ['/screen/row/d', makeFrame({ path: '/screen/row/d', x: 200, y: 10, width: 60, height: 60 })],
    ]);

    // Drag 'a' past the right midpoint of 'd' (230): must target end of siblings (4), not orderedFrames.length (3).
    const toEnd = computeFlexReorderTarget({
      parentItem,
      parentFrame,
      draggedPath: '/screen/row/a',
      frameByPath,
      pointerX: 350,
      pointerY: 40,
    });
    expect(toEnd).not.toBeNull();
    expect(toEnd!.insertIndex).toBe(4);
    expect(toEnd!.isNoOp).toBe(false);
    expect(toEnd!.indicatorLine.x1).toBeGreaterThan(260);
  });
});
