import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.ts';

interface CanvasRulersProps {
  artboardWidth: number;
  artboardHeight: number;
  panX: number;
  panY: number;
  zoom: number;
  guideCount: number;
  onStartDragGuide: (axis: 'x' | 'y', clientX: number, clientY: number) => void;
  onClearGuides: () => void;
}

function chooseTickStep(zoom: number): { major: number; minor: number } {
  if (zoom >= 2) return { major: 50, minor: 10 };
  if (zoom >= 0.85) return { major: 100, minor: 20 };
  if (zoom >= 0.45) return { major: 200, minor: 50 };
  return { major: 400, minor: 100 };
}

export function CanvasRulers({
  artboardWidth,
  artboardHeight,
  panX,
  panY,
  zoom,
  guideCount,
  onStartDragGuide,
  onClearGuides,
}: CanvasRulersProps) {
  const { tr } = useI18n();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 800, height: 600 });

  useEffect(() => {
    const el = hostRef.current?.parentElement;
    if (!el) return;
    const update = () => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const RULER_THICKNESS = 20;
  // Artboard stage is flex-centered inside canvas-viewport with transform-origin: center center
  const originX = size.width / 2 - (artboardWidth * zoom) / 2 + panX;
  const originY = size.height / 2 - (artboardHeight * zoom) / 2 + panY;

  const { major, minor } = chooseTickStep(zoom);

  // Build visible horizontal ticks (canvas X coordinates)
  const minCanvasX = Math.floor((RULER_THICKNESS - originX) / zoom / minor) * minor;
  const maxCanvasX = Math.ceil((size.width - originX) / zoom / minor) * minor;
  const hTicks: Array<{ val: number; pos: number; isMajor: boolean }> = [];
  for (let v = minCanvasX; v <= maxCanvasX; v += minor) {
    const pos = originX + v * zoom;
    if (pos >= RULER_THICKNESS && pos <= size.width) {
      hTicks.push({ val: v, pos, isMajor: v % major === 0 });
    }
  }

  // Build visible vertical ticks (canvas Y coordinates)
  const minCanvasY = Math.floor((RULER_THICKNESS - originY) / zoom / minor) * minor;
  const maxCanvasY = Math.ceil((size.height - originY) / zoom / minor) * minor;
  const vTicks: Array<{ val: number; pos: number; isMajor: boolean }> = [];
  for (let v = minCanvasY; v <= maxCanvasY; v += minor) {
    const pos = originY + v * zoom;
    if (pos >= RULER_THICKNESS && pos <= size.height) {
      vTicks.push({ val: v, pos, isMajor: v % major === 0 });
    }
  }

  const artLeftClamped = Math.max(RULER_THICKNESS, originX);
  const artRightClamped = Math.min(size.width, originX + artboardWidth * zoom);
  const artTopClamped = Math.max(RULER_THICKNESS, originY);
  const artBottomClamped = Math.min(size.height, originY + artboardHeight * zoom);

  return (
    <div ref={hostRef} className='canvas-rulers-layer' aria-hidden='true'>
      {/* Top Horizontal Ruler -> drag down to create horizontal ('y') guide */}
      <svg
        data-testid='ruler-horizontal'
        className='canvas-ruler-h'
        width={size.width}
        height={RULER_THICKNESS}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onStartDragGuide('y', e.clientX, e.clientY);
        }}
      >
        <rect x={0} y={0} width={size.width} height={RULER_THICKNESS} fill='var(--ruler-bg)' />
        {artRightClamped > artLeftClamped && (
          <rect
            x={artLeftClamped}
            y={0}
            width={artRightClamped - artLeftClamped}
            height={RULER_THICKNESS}
            fill='var(--ruler-artboard-band)'
          />
        )}
        {hTicks.map((t) => (
          <g key={`hx-${t.val}`}>
            <line
              x1={t.pos}
              y1={t.isMajor ? 5 : 13}
              x2={t.pos}
              y2={RULER_THICKNESS}
              stroke={t.isMajor ? 'var(--ruler-tick-major)' : 'var(--ruler-tick-minor)'}
              strokeWidth={1}
            />
            {t.isMajor && (
              <text
                x={t.pos + 3}
                y={12}
                fill='var(--ruler-text)'
                fontSize={9}
                fontFamily='ui-monospace, SFMono-Regular, Consolas, monospace'
              >
                {t.val}
              </text>
            )}
          </g>
        ))}
        <line
          x1={0}
          y1={RULER_THICKNESS - 0.5}
          x2={size.width}
          y2={RULER_THICKNESS - 0.5}
          stroke='var(--border-subtle)'
        />
      </svg>

      {/* Left Vertical Ruler -> drag right to create vertical ('x') guide */}
      <svg
        data-testid='ruler-vertical'
        className='canvas-ruler-v'
        width={RULER_THICKNESS}
        height={size.height}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onStartDragGuide('x', e.clientX, e.clientY);
        }}
      >
        <rect x={0} y={0} width={RULER_THICKNESS} height={size.height} fill='var(--ruler-bg)' />
        {artBottomClamped > artTopClamped && (
          <rect
            x={0}
            y={artTopClamped}
            width={RULER_THICKNESS}
            height={artBottomClamped - artTopClamped}
            fill='var(--ruler-artboard-band)'
          />
        )}
        {vTicks.map((t) => (
          <g key={`vy-${t.val}`}>
            <line
              x1={t.isMajor ? 5 : 13}
              y1={t.pos}
              x2={RULER_THICKNESS}
              y2={t.pos}
              stroke={t.isMajor ? 'var(--ruler-tick-major)' : 'var(--ruler-tick-minor)'}
              strokeWidth={1}
            />
            {t.isMajor && (
              <text
                x={10}
                y={t.pos - 3}
                fill='var(--ruler-text)'
                fontSize={9}
                fontFamily='ui-monospace, SFMono-Regular, Consolas, monospace'
                transform={`rotate(-90 10 ${t.pos - 3})`}
              >
                {t.val}
              </text>
            )}
          </g>
        ))}
        <line
          x1={RULER_THICKNESS - 0.5}
          y1={0}
          x2={RULER_THICKNESS - 0.5}
          y2={size.height}
          stroke='var(--border-subtle)'
        />
      </svg>

      {/* Top-Left Corner Box (Click to clear custom guides) */}
      <button
        type='button'
        data-testid='ruler-corner-clear'
        className='canvas-ruler-corner'
        title={
          guideCount > 0
            ? tr(
                `清空 ${guideCount} 条参考线`,
                `Clear ${guideCount} ${guideCount === 1 ? 'guide' : 'guides'}`,
              )
            : tr(
                '从顶/左标尺向画布拖拽可拉出参考线',
                'Drag from the top or left ruler onto the canvas to create a guide',
              )
        }
        onClick={(e) => {
          e.stopPropagation();
          if (guideCount > 0) onClearGuides();
        }}
      >
        {guideCount > 0 ? '×' : 'px'}
      </button>
    </div>
  );
}
