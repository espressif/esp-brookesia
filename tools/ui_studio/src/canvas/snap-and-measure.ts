import type { StudioSidecarMeta, WasmResolvedFrame } from '../ir/types.ts';
import { resolveAuthoredPath, type StudioTreeItem } from '../ir/bundle-ops.ts';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface SnapGuideLine {
  orientation: 'vertical' | 'horizontal';
  /** Canvas X for vertical line, Canvas Y for horizontal line */
  position: number;
  /** Span start along the perpendicular axis */
  start: number;
  /** Span end along the perpendicular axis */
  end: number;
  kind: 'parent-edge' | 'parent-center' | 'sibling-edge' | 'sibling-center' | 'custom-guide';
}

export interface DistanceGuideLine {
  orientation: 'horizontal' | 'vertical';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  distance: number;
  /** Optional dashed helper projection lines connecting offset edges */
  projections?: Array<{ x1: number; y1: number; x2: number; y2: number }>;
}

export interface FlexReorderCalculation {
  parentPath: string;
  draggedId: string;
  draggedPath: string;
  originalIndex: number;
  /** Insertion index BEFORE removing dragged item (0 .. siblings.length) */
  insertIndex: number;
  isNoOp: boolean;
  /** Visual blue insertion bar in canvas coordinates */
  indicatorLine: {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    orientation: 'vertical' | 'horizontal';
  };
}

interface CandidateSnapLine {
  position: number;
  spanMin: number;
  spanMax: number;
  kind: SnapGuideLine['kind'];
}

export function buildSnapCandidates(
  parentFrame: WasmResolvedFrame | null,
  siblingFrames: WasmResolvedFrame[],
  customGuides: Array<{ axis: 'x' | 'y'; offset: number }> = [],
): {
  vertical: CandidateSnapLine[];
  horizontal: CandidateSnapLine[];
} {
  const vertical: CandidateSnapLine[] = [];
  const horizontal: CandidateSnapLine[] = [];

  for (const g of customGuides) {
    if (g.axis === 'x') {
      vertical.push({
        position: Math.round(g.offset),
        spanMin: 0,
        spanMax: parentFrame ? Math.max(parentFrame.height, 480) : 480,
        kind: 'custom-guide',
      });
    } else {
      horizontal.push({
        position: Math.round(g.offset),
        spanMin: 0,
        spanMax: parentFrame ? Math.max(parentFrame.width, 480) : 480,
        kind: 'custom-guide',
      });
    }
  }

  if (parentFrame) {
    // Parent inner content box (padding edges + content center)
    const cx1 = parentFrame.contentX;
    const cx2 = parentFrame.contentX + parentFrame.contentWidth;
    const cy1 = parentFrame.contentY;
    const cy2 = parentFrame.contentY + parentFrame.contentHeight;
    const cmx = Math.round(cx1 + parentFrame.contentWidth / 2);
    const cmy = Math.round(cy1 + parentFrame.contentHeight / 2);

    vertical.push(
      { position: cx1, spanMin: cy1, spanMax: cy2, kind: 'parent-edge' },
      { position: cx2, spanMin: cy1, spanMax: cy2, kind: 'parent-edge' },
      { position: cmx, spanMin: cy1, spanMax: cy2, kind: 'parent-center' },
    );
    horizontal.push(
      { position: cy1, spanMin: cx1, spanMax: cx2, kind: 'parent-edge' },
      { position: cy2, spanMin: cx1, spanMax: cx2, kind: 'parent-edge' },
      { position: cmy, spanMin: cx1, spanMax: cx2, kind: 'parent-center' },
    );
  }

  for (const sib of siblingFrames) {
    const sx1 = sib.x;
    const sx2 = sib.x + sib.width;
    const smx = Math.round(sx1 + sib.width / 2);
    const sy1 = sib.y;
    const sy2 = sib.y + sib.height;
    const smy = Math.round(sy1 + sib.height / 2);

    vertical.push(
      { position: sx1, spanMin: sy1, spanMax: sy2, kind: 'sibling-edge' },
      { position: sx2, spanMin: sy1, spanMax: sy2, kind: 'sibling-edge' },
      { position: smx, spanMin: sy1, spanMax: sy2, kind: 'sibling-center' },
    );
    horizontal.push(
      { position: sy1, spanMin: sx1, spanMax: sx2, kind: 'sibling-edge' },
      { position: sy2, spanMin: sx1, spanMax: sx2, kind: 'sibling-edge' },
      { position: smy, spanMin: sx1, spanMax: sx2, kind: 'sibling-center' },
    );
  }

  return { vertical, horizontal };
}

/**
 * Snap a moving bounding box's left/center/right and top/middle/bottom against parent & sibling edges.
 */
export function snapMovingRect(
  proposed: RectBox,
  parentFrame: WasmResolvedFrame | null,
  siblingFrames: WasmResolvedFrame[],
  thresholdPx = 5,
  customGuides: Array<{ axis: 'x' | 'y'; offset: number }> = [],
): {
  rect: RectBox;
  deltaSnapX: number;
  deltaSnapY: number;
  guides: SnapGuideLine[];
} {
  const { vertical, horizontal } = buildSnapCandidates(parentFrame, siblingFrames, customGuides);
  const guides: SnapGuideLine[] = [];

  const anchorXs = [
    { offset: 0, value: proposed.x },
    { offset: proposed.width / 2, value: Math.round(proposed.x + proposed.width / 2) },
    { offset: proposed.width, value: proposed.x + proposed.width },
  ];

  let bestDx: number | null = null;
  let bestAbsDx = thresholdPx + 0.001;
  let matchedVertical: CandidateSnapLine[] = [];

  for (const anchor of anchorXs) {
    for (const cand of vertical) {
      const diff = cand.position - anchor.value;
      const absDiff = Math.abs(diff);
      if (absDiff < bestAbsDx - 0.01) {
        bestAbsDx = absDiff;
        bestDx = diff;
        matchedVertical = [cand];
      } else if (bestDx !== null && Math.abs(diff - bestDx) < 0.01 && absDiff <= thresholdPx) {
        matchedVertical.push(cand);
      }
    }
  }

  const anchorYs = [
    { offset: 0, value: proposed.y },
    { offset: proposed.height / 2, value: Math.round(proposed.y + proposed.height / 2) },
    { offset: proposed.height, value: proposed.y + proposed.height },
  ];

  let bestDy: number | null = null;
  let bestAbsDy = thresholdPx + 0.001;
  let matchedHorizontal: CandidateSnapLine[] = [];

  for (const anchor of anchorYs) {
    for (const cand of horizontal) {
      const diff = cand.position - anchor.value;
      const absDiff = Math.abs(diff);
      if (absDiff < bestAbsDy - 0.01) {
        bestAbsDy = absDiff;
        bestDy = diff;
        matchedHorizontal = [cand];
      } else if (bestDy !== null && Math.abs(diff - bestDy) < 0.01 && absDiff <= thresholdPx) {
        matchedHorizontal.push(cand);
      }
    }
  }

  const snapX = bestDx !== null ? Math.round(proposed.x + bestDx) : Math.round(proposed.x);
  const snapY = bestDy !== null ? Math.round(proposed.y + bestDy) : Math.round(proposed.y);
  const finalRect: RectBox = {
    x: snapX,
    y: snapY,
    width: Math.round(proposed.width),
    height: Math.round(proposed.height),
  };

  if (bestDx !== null && matchedVertical.length > 0) {
    const pos = matchedVertical[0].position;
    let start = finalRect.y;
    let end = finalRect.y + finalRect.height;
    let kind = matchedVertical[0].kind;
    for (const m of matchedVertical) {
      start = Math.min(start, m.spanMin);
      end = Math.max(end, m.spanMax);
      if (m.kind.startsWith('sibling')) kind = m.kind;
    }
    guides.push({ orientation: 'vertical', position: pos, start, end, kind });
  }

  if (bestDy !== null && matchedHorizontal.length > 0) {
    const pos = matchedHorizontal[0].position;
    let start = finalRect.x;
    let end = finalRect.x + finalRect.width;
    let kind = matchedHorizontal[0].kind;
    for (const m of matchedHorizontal) {
      start = Math.min(start, m.spanMin);
      end = Math.max(end, m.spanMax);
      if (m.kind.startsWith('sibling')) kind = m.kind;
    }
    guides.push({ orientation: 'horizontal', position: pos, start, end, kind });
  }

  return {
    rect: finalRect,
    deltaSnapX: finalRect.x - Math.round(proposed.x),
    deltaSnapY: finalRect.y - Math.round(proposed.y),
    guides,
  };
}

/**
 * 8-way resize geometry with edge snapping, minimum dimension clamp,
 * Shift (aspect ratio lock), and Alt (symmetric resize from center).
 */
export function computeResizedRect(params: {
  startRect: RectBox;
  handle: ResizeHandle;
  dx: number;
  dy: number;
  lockAspectRatio?: boolean;
  fromCenter?: boolean;
  minWidth?: number;
  minHeight?: number;
  parentFrame?: WasmResolvedFrame | null;
  siblingFrames?: WasmResolvedFrame[];
  customGuides?: Array<{ axis: 'x' | 'y'; offset: number }>;
  snapThresholdPx?: number;
}): {
  rect: RectBox;
  guides: SnapGuideLine[];
  changeX: boolean;
  changeY: boolean;
  changeWidth: boolean;
  changeHeight: boolean;
} {
  const {
    startRect,
    handle,
    dx,
    dy,
    lockAspectRatio = false,
    fromCenter = false,
    minWidth = 8,
    minHeight = 8,
    parentFrame = null,
    siblingFrames = [],
    customGuides = [],
    snapThresholdPx = 5,
  } = params;

  const hasWest = handle.includes('w');
  const hasEast = handle.includes('e');
  const hasNorth = handle.includes('n');
  const hasSouth = handle.includes('s');

  let left = startRect.x;
  let right = startRect.x + startRect.width;
  let top = startRect.y;
  let bottom = startRect.y + startRect.height;

  if (hasWest) {
    left = Math.min(right - minWidth, startRect.x + dx);
    if (fromCenter) {
      const actualDelta = startRect.x - left;
      right = Math.max(left + minWidth, startRect.x + startRect.width + actualDelta);
    }
  } else if (hasEast) {
    right = Math.max(left + minWidth, startRect.x + startRect.width + dx);
    if (fromCenter) {
      const actualDelta = right - (startRect.x + startRect.width);
      left = Math.min(right - minWidth, startRect.x - actualDelta);
    }
  }

  if (hasNorth) {
    top = Math.min(bottom - minHeight, startRect.y + dy);
    if (fromCenter) {
      const actualDelta = startRect.y - top;
      bottom = Math.max(top + minHeight, startRect.y + startRect.height + actualDelta);
    }
  } else if (hasSouth) {
    bottom = Math.max(top + minHeight, startRect.y + startRect.height + dy);
    if (fromCenter) {
      const actualDelta = bottom - (startRect.y + startRect.height);
      top = Math.min(bottom - minHeight, startRect.y - actualDelta);
    }
  }

  const guides: SnapGuideLine[] = [];
  if (snapThresholdPx > 0 && (parentFrame || siblingFrames.length > 0 || customGuides.length > 0)) {
    const { vertical, horizontal } = buildSnapCandidates(parentFrame, siblingFrames, customGuides);

    if (hasWest || hasEast) {
      const movingX = hasWest ? left : right;
      let bestCand: CandidateSnapLine | null = null;
      let bestDist = snapThresholdPx + 0.001;
      for (const cand of vertical) {
        const d = Math.abs(cand.position - movingX);
        if (d < bestDist) {
          bestDist = d;
          bestCand = cand;
        }
      }
      if (bestCand) {
        if (hasWest && right - bestCand.position >= minWidth) {
          left = bestCand.position;
        } else if (hasEast && bestCand.position - left >= minWidth) {
          right = bestCand.position;
        }
        guides.push({
          orientation: 'vertical',
          position: bestCand.position,
          start: Math.min(top, bestCand.spanMin),
          end: Math.max(bottom, bestCand.spanMax),
          kind: bestCand.kind,
        });
      }
    }

    if (hasNorth || hasSouth) {
      const movingY = hasNorth ? top : bottom;
      let bestCand: CandidateSnapLine | null = null;
      let bestDist = snapThresholdPx + 0.001;
      for (const cand of horizontal) {
        const d = Math.abs(cand.position - movingY);
        if (d < bestDist) {
          bestDist = d;
          bestCand = cand;
        }
      }
      if (bestCand) {
        if (hasNorth && bottom - bestCand.position >= minHeight) {
          top = bestCand.position;
        } else if (hasSouth && bestCand.position - top >= minHeight) {
          bottom = bestCand.position;
        }
        guides.push({
          orientation: 'horizontal',
          position: bestCand.position,
          start: Math.min(left, bestCand.spanMin),
          end: Math.max(right, bestCand.spanMax),
          kind: bestCand.kind,
        });
      }
    }
  }

  let width = Math.max(minWidth, right - left);
  let height = Math.max(minHeight, bottom - top);

  if (lockAspectRatio && startRect.width > 0 && startRect.height > 0) {
    const ratio = startRect.width / startRect.height;
    if ((hasWest || hasEast) && !(hasNorth || hasSouth)) {
      height = Math.max(minHeight, Math.round(width / ratio));
      bottom = top + height;
    } else if ((hasNorth || hasSouth) && !(hasWest || hasEast)) {
      width = Math.max(minWidth, Math.round(height * ratio));
      right = left + width;
    } else {
      if (Math.abs(dx) >= Math.abs(dy)) {
        height = Math.max(minHeight, Math.round(width / ratio));
        if (hasNorth) top = bottom - height;
        else bottom = top + height;
      } else {
        width = Math.max(minWidth, Math.round(height * ratio));
        if (hasWest) left = right - width;
        else right = left + width;
      }
    }
  }

  return {
    rect: {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(right - left),
      height: Math.round(bottom - top),
    },
    guides,
    changeX: hasWest || (fromCenter && hasEast),
    changeY: hasNorth || (fromCenter && hasSouth),
    changeWidth: hasWest || hasEast || lockAspectRatio,
    changeHeight: hasNorth || hasSouth || lockAspectRatio,
  };
}

/**
 * Figma-style Alt red-line distance measurement between a selected `source` box
 * and a hovered `target` box (either a sibling/other node or the parent's content box).
 */
export function computeDistanceMeasurements(source: RectBox, target: RectBox): DistanceGuideLine[] {
  const lines: DistanceGuideLine[] = [];

  const srcLeft = source.x;
  const srcRight = source.x + source.width;
  const srcTop = source.y;
  const srcBottom = source.y + source.height;
  const srcMidX = Math.round(source.x + source.width / 2);
  const srcMidY = Math.round(source.y + source.height / 2);

  const tgtLeft = target.x;
  const tgtRight = target.x + target.width;
  const tgtTop = target.y;
  const tgtBottom = target.y + target.height;

  const targetContainsSource =
    srcLeft >= tgtLeft &&
    srcRight <= tgtRight &&
    srcTop >= tgtTop &&
    srcBottom <= tgtBottom &&
    (source.width < target.width || source.height < target.height);

  if (targetContainsSource) {
    // 4-sided distance to enclosing container
    const dLeft = Math.round(srcLeft - tgtLeft);
    const dRight = Math.round(tgtRight - srcRight);
    const dTop = Math.round(srcTop - tgtTop);
    const dBottom = Math.round(tgtBottom - srcBottom);

    if (dLeft > 0) {
      lines.push({
        orientation: 'horizontal',
        x1: tgtLeft,
        y1: srcMidY,
        x2: srcLeft,
        y2: srcMidY,
        distance: dLeft,
      });
    }
    if (dRight > 0) {
      lines.push({
        orientation: 'horizontal',
        x1: srcRight,
        y1: srcMidY,
        x2: tgtRight,
        y2: srcMidY,
        distance: dRight,
      });
    }
    if (dTop > 0) {
      lines.push({
        orientation: 'vertical',
        x1: srcMidX,
        y1: tgtTop,
        x2: srcMidX,
        y2: srcTop,
        distance: dTop,
      });
    }
    if (dBottom > 0) {
      lines.push({
        orientation: 'vertical',
        x1: srcMidX,
        y1: srcBottom,
        x2: srcMidX,
        y2: tgtBottom,
        distance: dBottom,
      });
    }
    return lines;
  }

  // Disjoint or partially offset boxes
  if (srcRight <= tgtLeft) {
    const dist = Math.round(tgtLeft - srcRight);
    const overlapTop = Math.max(srcTop, tgtTop);
    const overlapBottom = Math.min(srcBottom, tgtBottom);
    const measureY =
      overlapTop <= overlapBottom ? Math.round((overlapTop + overlapBottom) / 2) : srcMidY;
    const projections: DistanceGuideLine['projections'] = [];
    if (measureY < tgtTop || measureY > tgtBottom) {
      projections.push({
        x1: tgtLeft,
        y1: measureY,
        x2: tgtLeft,
        y2: measureY < tgtTop ? tgtTop : tgtBottom,
      });
    }
    if (dist > 0) {
      lines.push({
        orientation: 'horizontal',
        x1: srcRight,
        y1: measureY,
        x2: tgtLeft,
        y2: measureY,
        distance: dist,
        projections,
      });
    }
  } else if (tgtRight <= srcLeft) {
    const dist = Math.round(srcLeft - tgtRight);
    const overlapTop = Math.max(srcTop, tgtTop);
    const overlapBottom = Math.min(srcBottom, tgtBottom);
    const measureY =
      overlapTop <= overlapBottom ? Math.round((overlapTop + overlapBottom) / 2) : srcMidY;
    const projections: DistanceGuideLine['projections'] = [];
    if (measureY < tgtTop || measureY > tgtBottom) {
      projections.push({
        x1: tgtRight,
        y1: measureY,
        x2: tgtRight,
        y2: measureY < tgtTop ? tgtTop : tgtBottom,
      });
    }
    if (dist > 0) {
      lines.push({
        orientation: 'horizontal',
        x1: tgtRight,
        y1: measureY,
        x2: srcLeft,
        y2: measureY,
        distance: dist,
        projections,
      });
    }
  }

  if (srcBottom <= tgtTop) {
    const dist = Math.round(tgtTop - srcBottom);
    const overlapLeft = Math.max(srcLeft, tgtLeft);
    const overlapRight = Math.min(srcRight, tgtRight);
    const measureX =
      overlapLeft <= overlapRight ? Math.round((overlapLeft + overlapRight) / 2) : srcMidX;
    const projections: DistanceGuideLine['projections'] = [];
    if (measureX < tgtLeft || measureX > tgtRight) {
      projections.push({
        x1: measureX,
        y1: tgtTop,
        x2: measureX < tgtLeft ? tgtLeft : tgtRight,
        y2: tgtTop,
      });
    }
    if (dist > 0) {
      lines.push({
        orientation: 'vertical',
        x1: measureX,
        y1: srcBottom,
        x2: measureX,
        y2: tgtTop,
        distance: dist,
        projections,
      });
    }
  } else if (tgtBottom <= srcTop) {
    const dist = Math.round(srcTop - tgtBottom);
    const overlapLeft = Math.max(srcLeft, tgtLeft);
    const overlapRight = Math.min(srcRight, tgtRight);
    const measureX =
      overlapLeft <= overlapRight ? Math.round((overlapLeft + overlapRight) / 2) : srcMidX;
    const projections: DistanceGuideLine['projections'] = [];
    if (measureX < tgtLeft || measureX > tgtRight) {
      projections.push({
        x1: measureX,
        y1: tgtBottom,
        x2: measureX < tgtLeft ? tgtLeft : tgtRight,
        y2: tgtBottom,
      });
    }
    if (dist > 0) {
      lines.push({
        orientation: 'vertical',
        x1: measureX,
        y1: tgtBottom,
        x2: measureX,
        y2: srcTop,
        distance: dist,
        projections,
      });
    }
  }

  return lines;
}

/**
 * Compute Flex drag-and-drop insertion slot + Figma-style glowing blue indicator line
 * from the pointer's current canvas position `(pointerX, pointerY)`.
 */
export function computeFlexReorderTarget(params: {
  parentItem: StudioTreeItem;
  parentFrame: WasmResolvedFrame;
  draggedPath: string;
  frameByPath: Map<string, WasmResolvedFrame>;
  pointerX: number;
  pointerY: number;
}): FlexReorderCalculation | null {
  const { parentItem, parentFrame, draggedPath, frameByPath, pointerX, pointerY } = params;
  const siblings = parentItem.children;
  const originalIndex = siblings.findIndex((c) => c.path === draggedPath);
  if (originalIndex < 0 || siblings.length <= 1) {
    return null;
  }

  const orderedFrames = siblings
    .map((item, idx) => ({
      idx,
      item,
      frame: frameByPath.get(item.path),
    }))
    .filter((entry): entry is { idx: number; item: StudioTreeItem; frame: WasmResolvedFrame } =>
      Boolean(entry.frame),
    );

  if (orderedFrames.length <= 1) {
    return null;
  }

  const isHorizontal = parentFrame.flexFlow === 'row' || parentFrame.flexFlow === 'rowWrap';

  let insertIndex = siblings.length;
  for (let i = 0; i < orderedFrames.length; i++) {
    const f = orderedFrames[i].frame;
    const mid = isHorizontal ? f.x + f.width / 2 : f.y + f.height / 2;
    const cursor = isHorizontal ? pointerX : pointerY;
    if (cursor < mid) {
      insertIndex = orderedFrames[i].idx;
      break;
    }
  }

  // Compute exact visual line coordinates in the gap
  const findPrevFramed = () => {
    for (let i = orderedFrames.length - 1; i >= 0; i--) {
      if (orderedFrames[i].idx < insertIndex) return orderedFrames[i];
    }
    return undefined;
  };
  let indicatorLine: FlexReorderCalculation['indicatorLine'];
  if (isHorizontal) {
    const y1 = parentFrame.contentY + 2;
    const y2 = parentFrame.contentY + Math.max(8, parentFrame.contentHeight - 2);
    let lineX: number;
    if (insertIndex === 0) {
      lineX = Math.max(parentFrame.contentX, orderedFrames[0].frame.x - 4);
    } else if (insertIndex >= siblings.length) {
      const last = orderedFrames[orderedFrames.length - 1].frame;
      lineX = Math.min(parentFrame.contentX + parentFrame.contentWidth, last.x + last.width + 4);
    } else {
      const prevEntry = findPrevFramed();
      const nextEntry = orderedFrames.find((e) => e.idx === insertIndex);
      if (prevEntry && nextEntry) {
        lineX = Math.round((prevEntry.frame.x + prevEntry.frame.width + nextEntry.frame.x) / 2);
      } else if (nextEntry) {
        lineX = nextEntry.frame.x - 3;
      } else if (prevEntry) {
        lineX = Math.min(
          parentFrame.contentX + parentFrame.contentWidth,
          prevEntry.frame.x + prevEntry.frame.width + 3,
        );
      } else {
        lineX = parentFrame.contentX;
      }
    }
    indicatorLine = { x1: lineX, y1, x2: lineX, y2, orientation: 'vertical' };
  } else {
    const x1 = parentFrame.contentX + 2;
    const x2 = parentFrame.contentX + Math.max(8, parentFrame.contentWidth - 2);
    let lineY: number;
    if (insertIndex === 0) {
      lineY = Math.max(parentFrame.contentY, orderedFrames[0].frame.y - 4);
    } else if (insertIndex >= siblings.length) {
      const last = orderedFrames[orderedFrames.length - 1].frame;
      lineY = Math.min(parentFrame.contentY + parentFrame.contentHeight, last.y + last.height + 4);
    } else {
      const prevEntry = findPrevFramed();
      const nextEntry = orderedFrames.find((e) => e.idx === insertIndex);
      if (prevEntry && nextEntry) {
        lineY = Math.round((prevEntry.frame.y + prevEntry.frame.height + nextEntry.frame.y) / 2);
      } else if (nextEntry) {
        lineY = nextEntry.frame.y - 3;
      } else if (prevEntry) {
        lineY = Math.min(
          parentFrame.contentY + parentFrame.contentHeight,
          prevEntry.frame.y + prevEntry.frame.height + 3,
        );
      } else {
        lineY = parentFrame.contentY;
      }
    }
    indicatorLine = { x1, y1: lineY, x2, y2: lineY, orientation: 'horizontal' };
  }

  const isNoOp = insertIndex === originalIndex || insertIndex === originalIndex + 1;
  return {
    parentPath: parentItem.path,
    draggedId: siblings[originalIndex].id,
    draggedPath,
    originalIndex,
    insertIndex,
    isNoOp,
    indicatorLine,
  };
}

/**
 * Figma-grade hierarchical hit-testing:
 * - `deepSelect` (Ctrl/Cmd+Click): immediately picks the deepest authored node at `(x, y)`.
 * - `drillDown` (Double-Click): steps one level deeper inside the currently selected container.
 * - Normal single-click:
 *   - If `(x, y)` hits inside an already-selected node, keeps that selected node so mousedown+drag
 *     immediately drags the selected group/card without accidentally diving into a child label!
 *   - Otherwise selects the child within the current active container scope (defaulting to direct
 *     children of the screen root).
 */
export function pickCanvasNodeWithScope(params: {
  canvasX: number;
  canvasY: number;
  frames: WasmResolvedFrame[];
  layerMap: Map<string, StudioTreeItem>;
  sidecarMeta?: StudioSidecarMeta;
  selectedPaths: string[];
  screenRootPath: string;
  deepSelect?: boolean;
  drillDown?: boolean;
}): string | null {
  const {
    canvasX,
    canvasY,
    frames,
    layerMap,
    sidecarMeta,
    selectedPaths,
    screenRootPath,
    deepSelect = false,
    drillDown = false,
  } = params;

  // Collect all authored paths hit at (canvasX, canvasY) from shallowest to deepest
  const hitPathsOrdered: string[] = [];
  const seen = new Set<string>();
  for (const f of frames) {
    if (canvasX >= f.x && canvasX <= f.x + f.width && canvasY >= f.y && canvasY <= f.y + f.height) {
      const authored = resolveAuthoredPath(f.path, layerMap, sidecarMeta);
      if (authored && !seen.has(authored)) {
        seen.add(authored);
        hitPathsOrdered.push(authored);
      }
    }
  }

  if (hitPathsOrdered.length === 0) {
    return null;
  }

  // Deepest leaf node
  const deepest = hitPathsOrdered[hitPathsOrdered.length - 1];
  if (deepSelect) {
    return deepest;
  }

  const primarySelected = selectedPaths[0] ?? '';

  if (drillDown && primarySelected) {
    // Find primarySelected in the hit chain, and pick the next child down
    const idx = hitPathsOrdered.indexOf(primarySelected);
    if (idx >= 0 && idx + 1 < hitPathsOrdered.length) {
      return hitPathsOrdered[idx + 1];
    }
    return deepest;
  }

  // If clicking directly inside ANY currently selected non-screen node, keep it for immediate drag!
  for (const sel of selectedPaths) {
    if (sel !== screenRootPath && hitPathsOrdered.includes(sel)) {
      return sel;
    }
  }

  // Determine current active scope container (parent of primarySelected if hit is inside that parent)
  if (primarySelected && primarySelected !== screenRootPath) {
    const lastSlash = primarySelected.lastIndexOf('/');
    const activeScopeParent = lastSlash > 0 ? primarySelected.slice(0, lastSlash) : screenRootPath;
    const scopeIdx = hitPathsOrdered.indexOf(activeScopeParent);
    if (scopeIdx >= 0 && scopeIdx + 1 < hitPathsOrdered.length) {
      return hitPathsOrdered[scopeIdx + 1];
    }
  }

  // Default: direct child of screen root (index 1 if index 0 is screenRootPath)
  if (hitPathsOrdered[0] === screenRootPath && hitPathsOrdered.length >= 2) {
    return hitPathsOrdered[1];
  }
  return hitPathsOrdered[0];
}

export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function computeCanvasDrawBoxDp(params: {
  canvasBox: { x: number; y: number; width: number; height: number };
  cx: number;
  cy: number;
  wasDragged: boolean;
  parentContentX?: number;
  parentContentY?: number;
  defaultWidth: number;
  defaultHeight: number;
  density: number;
}): { x: number; y: number; width: number; height: number } {
  const scale = params.density > 0 ? params.density : 1;
  const toDp = (px: number) => Math.round(px / scale);
  const contentX = params.parentContentX ?? 0;
  const contentY = params.parentContentY ?? 0;
  const width = params.wasDragged ? Math.max(16, toDp(params.canvasBox.width)) : params.defaultWidth;
  const height = params.wasDragged
    ? Math.max(12, toDp(params.canvasBox.height))
    : params.defaultHeight;
  const localX = params.wasDragged
    ? toDp(params.canvasBox.x - contentX)
    : Math.round(toDp(params.cx - contentX) - width / 2);
  const localY = params.wasDragged
    ? toDp(params.canvasBox.y - contentY)
    : Math.round(toDp(params.cy - contentY) - height / 2);
  return {
    x: Math.max(0, localX),
    y: Math.max(0, localY),
    width,
    height,
  };
}
