import { useState } from 'react';
import { GitBranch, Play, Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n/index.ts';
import type { ActionSourceMeta } from '../ir/bundle-ops.ts';
import type {
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  JsonUiScreenFlowTransition,
  StudioSidecarMeta,
} from '../ir/types.ts';

interface ScreenFlowPanelProps {
  screens: Array<{ filePath: string; screen: JsonUiScreenAsset }>;
  flows: Array<{ filePath: string; flow: JsonUiScreenFlow }>;
  activeScreenId: string;
  sidecarMeta?: StudioSidecarMeta;
  actionSources?: Map<string, ActionSourceMeta[]>;
  onSelectScreen: (screenId: string) => void;
  onNavigateToSourceNode?: (screenId: string, nodePath: string) => void;
  onEnsureMainFlow: () => void;
  onUpdateInitial: (flowId: string, initialId: string) => void;
  onAddTransition: (flowId: string, transition: JsonUiScreenFlowTransition) => void;
  onRemoveTransition: (flowId: string, index: number) => void;
  onTestTriggerFlow: (flowId: string, action: string) => void;
}

export function ScreenFlowPanel({
  screens,
  flows,
  activeScreenId,
  sidecarMeta,
  actionSources,
  onSelectScreen,
  onNavigateToSourceNode,
  onEnsureMainFlow,
  onUpdateInitial,
  onAddTransition,
  onRemoveTransition,
  onTestTriggerFlow,
}: ScreenFlowPanelProps) {
  const { tr } = useI18n();
  const formatScreenLabel = (sid: string) => {
    const alias = sidecarMeta?.nodes[`/${sid}`]?.displayName;
    return alias ? `${alias} (${sid})` : `/${sid}`;
  };
  const mainFlow = flows[0]?.flow ?? null;
  const screenIds = screens.map((s) => s.screen.id);

  const [fromScreen, setFromScreen] = useState<string>(screenIds[0] ?? '*');
  const [actionName, setActionName] = useState<string>('next_screen');
  const [toScreen, setToScreen] = useState<string>(screenIds[1] ?? screenIds[0] ?? '');

  if (!mainFlow) {
    return (
      <div className='palette-scroll' data-testid='screenflow-panel'>
        <div className='panel-section-header' style={{ paddingLeft: 0, paddingRight: 0 }}>
          <span>{tr('页面流转状态机 (screenFlow)', 'Screen Flow (screenFlow)')}</span>
        </div>
        <div style={{ padding: '14px 4px', fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
          {tr('当前工程还没有定义 ', 'This project has no ')}
          <code>screenFlow</code>
          {tr(
            '。创建一个主流程即可在「交互实测」模式中支持按钮真跳转。',
            ' yet. Create a main flow to enable real screen navigation in Interactive Preview.',
          )}
        </div>
        <button
          type='button'
          data-testid='btn-init-screenflow'
          className='studio-btn active'
          onClick={onEnsureMainFlow}
        >
          <Plus size={13} /> {tr('初始化 flows/main.json', 'Initialize flows/main.json')}
        </button>
      </div>
    );
  }

  const transitions = mainFlow.transitions ?? [];

  // Build simple layered SVG node coordinates for visual screen flow topology
  const svgWidth = 264;
  const nodeW = 112;
  const nodeH = 38;
  const cols = screenIds.length <= 2 ? screenIds.length : 2;
  const nodePositions = new Map<string, { x: number; y: number }>();
  screenIds.forEach((id, idx) => {
    const col = idx % Math.max(1, cols);
    const row = Math.floor(idx / Math.max(1, cols));
    const x = cols === 1 ? (svgWidth - nodeW) / 2 : 12 + col * 128;
    const y = 14 + row * 72;
    nodePositions.set(id, { x, y });
  });
  const totalRows = Math.max(1, Math.ceil(screenIds.length / Math.max(1, cols)));
  const svgHeight = Math.max(88, 22 + totalRows * 72);

  return (
    <div className='palette-scroll' data-testid='screenflow-panel'>
      <div
        className='widget-group-title'
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <span>
          <GitBranch size={11} style={{ verticalAlign: 'text-bottom' }} /> {tr('流程:', 'Flow:')}{' '}
          {mainFlow.id}
        </span>
        <span style={{ fontSize: 10, color: '#38bdf8' }}>
          {tr(
            `${transitions.length} 跳转`,
            `${transitions.length} ${transitions.length === 1 ? 'transition' : 'transitions'}`,
          )}
        </span>
      </div>

      {/* Initial Screen Picker */}
      <div className='asset-card'>
        <div className='prop-grid'>
          <span className='prop-label'>{tr('入口页', 'Initial')}</span>
          <select
            data-testid='screenflow-initial-select'
            className='prop-select'
            value={mainFlow.initial}
            onChange={(e) => onUpdateInitial(mainFlow.id, e.target.value)}
          >
            {screenIds.map((sid) => (
              <option key={sid} value={sid}>
                /{sid}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Visual Node-Link Topology Diagram */}
      <div className='flow-graph-box'>
        <svg width={svgWidth} height={svgHeight} viewBox={`0 0 ${svgWidth} ${svgHeight}`}>
          <defs>
            <marker
              id='flow-arrow'
              markerWidth='6'
              markerHeight='6'
              refX='5'
              refY='3'
              orient='auto'
            >
              <path d='M0,0 L6,3 L0,6 Z' fill='#38bdf8' />
            </marker>
          </defs>

          {/* Edges */}
          {transitions.map((transition, tIdx) => {
            const sources =
              transition.from && transition.from.length > 0 ? transition.from : [mainFlow.initial];
            const dstPos = nodePositions.get(transition.to);
            if (!dstPos) return null;
            return sources.map((src, sIdx) => {
              const srcPos = nodePositions.get(src);
              if (!srcPos) return null;
              const x1 = srcPos.x + nodeW / 2;
              const y1 = srcPos.y + nodeH / 2;
              const x2 = dstPos.x + nodeW / 2;
              const y2 = dstPos.y + nodeH / 2;
              const curveOffset = tIdx % 2 === 0 ? -16 : 16;
              const cx = (x1 + x2) / 2 + (y1 === y2 ? 0 : curveOffset);
              const cy = (y1 + y2) / 2 + (x1 === x2 ? 0 : curveOffset);
              return (
                <path
                  key={`edge-${tIdx}-${sIdx}`}
                  d={`M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`}
                  fill='none'
                  stroke='#38bdf8'
                  strokeOpacity={0.65}
                  strokeWidth={1.5}
                  markerEnd='url(#flow-arrow)'
                />
              );
            });
          })}

          {/* Screen Nodes */}
          {screenIds.map((sid) => {
            const pos = nodePositions.get(sid);
            if (!pos) return null;
            const isActive = sid === activeScreenId;
            const isInit = sid === mainFlow.initial;
            return (
              <g key={sid} style={{ cursor: 'pointer' }} onClick={() => onSelectScreen(sid)}>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={nodeW}
                  height={nodeH}
                  rx={6}
                  fill={isActive ? 'var(--flow-node-active-bg)' : 'var(--bg-panel-elevated)'}
                  stroke={isActive ? 'var(--accent-primary)' : 'var(--border-strong)'}
                  strokeWidth={isActive ? 1.6 : 1}
                />
                <text
                  x={pos.x + 8}
                  y={pos.y + 16}
                  fill='var(--text-primary)'
                  fontSize={10.5}
                  fontFamily='Consolas, monospace'
                >
                  {(() => {
                    const label = sidecarMeta?.nodes[`/${sid}`]?.displayName || sid;
                    return label.length > 12 ? `${label.slice(0, 11)}…` : label;
                  })()}
                </text>
                <text
                  x={pos.x + 8}
                  y={pos.y + 29}
                  fill={isInit ? 'var(--accent-emerald)' : 'var(--text-muted)'}
                  fontSize={9}
                >
                  {isInit
                    ? tr('● 入口页', '● INITIAL')
                    : isActive
                      ? tr('当前页', 'ACTIVE')
                      : tr('页面', 'SCREEN')}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Transition List */}
      <div className='widget-group-title'>{tr('路由跳转规则', 'Transitions')}</div>
      {transitions.length === 0 ? (
        <div style={{ fontSize: 11, color: '#64748b', marginBottom: 10 }}>
          {tr(
            '暂无跳转规则，请在下方新增规则或在控件交互面板绑定页面跳转。',
            "No transitions yet. Add one below or bind navigation in a widget's Interaction panel.",
          )}
        </div>
      ) : (
        transitions.map((transition, idx) => {
          const sources = actionSources?.get(transition.action) ?? [];
          return (
            <div key={`tr-${idx}`} className='asset-card' data-testid={`flow-transition-${idx}`}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span style={{ fontSize: 11, color: 'var(--text-primary)' }}>
                  {transition.from && transition.from.length > 0
                    ? transition.from.map(formatScreenLabel).join(', ')
                    : tr('* (任意页)', '* (Any screen)')}{' '}
                  → <strong>{formatScreenLabel(transition.to)}</strong>
                </span>
                <div className='mini-pill-group'>
                  <button
                    type='button'
                    data-testid={`btn-test-flow-${idx}`}
                    className='mini-pill-btn active'
                    title={tr('在画布测试触发此流程跳转', 'Test this transition on the canvas')}
                    onClick={() => onTestTriggerFlow(mainFlow.id, transition.action)}
                  >
                    <Play size={9} /> {tr('触发', 'Trigger')}
                  </button>
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title={tr('删除规则', 'Delete transition')}
                    onClick={() => onRemoveTransition(mainFlow.id, idx)}
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: 'var(--accent-primary)',
                  fontFamily: 'Consolas, monospace',
                }}
              >
                action: {transition.action}
              </div>
              {sources.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                  {sources.map((src) => (
                    <button
                      key={src.nodePath}
                      type='button'
                      className='mini-pill-btn'
                      style={{ fontSize: 10 }}
                      title={tr(
                        `点击跳转到 /${src.screenId} 并选中 ${src.nodePath}`,
                        `Jump to /${src.screenId} and select ${src.nodePath}`,
                      )}
                      onClick={() => onNavigateToSourceNode?.(src.screenId, src.nodePath)}
                    >
                      {tr('触发源:', 'Source:')} /{src.screenId} ·{' '}
                      {src.labelText ? `${src.labelText} (${src.nodeId})` : src.nodeId}
                    </button>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 10, color: '#fbbf24', marginTop: 2 }}>
                  {tr(
                    '未检测到绑定此 action 的控件（请在控件「交互」面板绑定）',
                    "No widget bound to this action yet (bind it in a widget's Interaction panel)",
                  )}
                </div>
              )}
            </div>
          );
        })
      )}

      {/* Add Transition Form */}
      <div className='widget-group-title'>{tr('+ 新增跳转连线', '+ Add Transition')}</div>
      <div className='asset-card'>
        <div className='prop-grid'>
          <span className='prop-label'>{tr('来源页', 'From')}</span>
          <select
            data-testid='flow-new-from'
            className='prop-select'
            value={fromScreen}
            onChange={(e) => setFromScreen(e.target.value)}
          >
            <option value='*'>{tr('* (任意当前屏)', '* (Any screen)')}</option>
            {screenIds.map((sid) => (
              <option key={sid} value={sid}>
                /{sid}
              </option>
            ))}
          </select>

          <span className='prop-label'>{tr('动作名', 'Action')}</span>
          <input
            data-testid='flow-new-action'
            className='prop-input'
            value={actionName}
            onChange={(e) => setActionName(e.target.value)}
          />

          <span className='prop-label'>{tr('目标页', 'To')}</span>
          <select
            data-testid='flow-new-to'
            className='prop-select'
            value={toScreen || screenIds[0] || ''}
            onChange={(e) => setToScreen(e.target.value)}
          >
            {screenIds.map((sid) => (
              <option key={sid} value={sid}>
                /{sid}
              </option>
            ))}
          </select>
        </div>

        <button
          type='button'
          data-testid='btn-add-flow-transition'
          className='studio-btn active'
          style={{ width: '100%', justifyContent: 'center', marginTop: 4 }}
          disabled={!actionName.trim() || !(toScreen || screenIds[0])}
          onClick={() => {
            onAddTransition(mainFlow.id, {
              from: fromScreen === '*' ? [] : [fromScreen],
              action: actionName.trim(),
              to: toScreen || screenIds[0],
            });
          }}
        >
          <Plus size={12} /> {tr('添加跳转规则', 'Add Transition')}
        </button>
      </div>
    </div>
  );
}
