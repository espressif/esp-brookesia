import { CheckCircle2, Copy, Edit3, Flag, GitBranch, Plus, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n/index.ts';
import type { ScreenSkeletonPreset } from '../ir/bundle-ops.ts';
import { resolveScreenFlowTransitionForSource } from '../ir/bundle-ops.ts';
import type {
  JsonUiNode,
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  StudioSidecarMeta,
} from '../ir/types.ts';

interface ScreenOverviewGridProps {
  screens: Array<{ filePath: string; screen: JsonUiScreenAsset }>;
  flows: Array<{ filePath: string; flow: JsonUiScreenFlow }>;
  activeScreenId: string;
  sidecarMeta: StudioSidecarMeta;
  thumbnails: Record<string, string>;
  capturing: boolean;
  onRefreshThumbnails: () => void;
  onEnterEditScreen: (screenId: string) => void;
  onDuplicateScreen: (screenId: string) => void;
  onSetInitialScreen: (screenId: string) => void;
  onRenameScreenDisplayName: (screenId: string, displayName: string) => void;
  onCreateScreen: (skeleton: ScreenSkeletonPreset) => void;
}

function countWidgets(node: JsonUiNode): number {
  const children = Array.isArray(node.children) ? node.children : [];
  let count = children.length;
  for (const ch of children) count += countWidgets(ch);
  return count;
}

export function ScreenOverviewGrid({
  screens,
  flows,
  activeScreenId,
  sidecarMeta,
  thumbnails,
  capturing,
  onRefreshThumbnails,
  onEnterEditScreen,
  onDuplicateScreen,
  onSetInitialScreen,
  onRenameScreenDisplayName,
  onCreateScreen,
}: ScreenOverviewGridProps) {
  const { tr } = useI18n();
  const mainFlow = flows[0]?.flow;
  const initialId = mainFlow?.initial ?? screens[0]?.screen.id;
  const transitions = mainFlow?.transitions ?? [];

  return (
    <div className='overview-workspace' data-testid='screen-overview-grid'>
      <div className='overview-header'>
        <div>
          <strong style={{ fontSize: 15 }}>
            {tr(
              `多页面一致性总览 (${screens.length} 页)`,
              `Screen Overview (${screens.length} ${screens.length === 1 ? 'screen' : 'screens'})`,
            )}
          </strong>
          <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
            {tr(
              '并排对比各页面的真实 LVGL 渲染效果、配色统一性与入口流转，点击任意卡片即可进入单页精调。',
              'Compare real LVGL renders, color consistency, and screen flows side by side. Click any card to edit that screen.',
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='studio-btn'
            disabled={capturing}
            onClick={onRefreshThumbnails}
          >
            <RefreshCw size={13} />{' '}
            {capturing
              ? tr('正在抓取渲染快照…', 'Capturing thumbnails...')
              : tr('刷新全部缩略图', 'Refresh All Thumbnails')}
          </button>
          <button
            type='button'
            className='studio-btn'
            onClick={() => onCreateScreen('detail')}
            title={tr(
              '新建带标题栏和返回首页按钮的标准详情页骨架',
              'Create a standard detail screen with header bar and back button',
            )}
          >
            <Plus size={13} /> {tr('详情页骨架', 'Detail Screen')}
          </button>
          <button
            type='button'
            className='studio-btn active'
            onClick={() => onCreateScreen('none')}
          >
            <Plus size={13} /> {tr('新建空白页', 'New Blank Screen')}
          </button>
        </div>
      </div>

      <div className='overview-cards-grid'>
        {screens.map(({ screen }) => {
          const isInitial = screen.id === initialId;
          const isActive = screen.id === activeScreenId;
          const displayName = sidecarMeta.nodes[`/${screen.id}`]?.displayName ?? '';
          const thumb = thumbnails[screen.id];
          const rootNode = screen.node ?? (screen as unknown as JsonUiNode);
          const widgetCount = countWidgets(rootNode);
          const flowList = flows.map((f) => f.flow);
          const candidateActions = new Set<string>();
          for (const f of flowList) {
            if (!Array.isArray(f.screens) || !f.screens.includes(screen.id)) continue;
            for (const t of f.transitions ?? []) {
              if (t?.action) candidateActions.add(t.action);
            }
          }
          const outgoing = [...candidateActions]
            .map((act) => resolveScreenFlowTransitionForSource(flowList, screen.id, act))
            .filter((t): t is NonNullable<typeof t> => Boolean(t));
          const incoming = transitions.filter((t) => t.to === screen.id);

          return (
            <div
              key={screen.id}
              data-testid={`overview-card-${screen.id}`}
              className={`overview-card ${isActive ? 'is-active' : ''}`}
            >
              <div className='overview-card-head'>
                <span className='overview-card-id'>/{screen.id}</span>
                {isInitial ? (
                  <span className='overview-initial-pill'>
                    <Flag size={10} /> {tr('入口页', 'Initial')}
                  </span>
                ) : (
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {tr(
                      `${widgetCount} 控件`,
                      `${widgetCount} ${widgetCount === 1 ? 'widget' : 'widgets'}`,
                    )}
                  </span>
                )}
              </div>

              <div
                className='overview-thumb-box'
                style={{
                  borderRadius: sidecarMeta.screenShape === 'circle' ? '50%' : 10,
                }}
                onClick={() => onEnterEditScreen(screen.id)}
                title={tr('点击进入编辑此页面', 'Click to edit this screen')}
              >
                {thumb ? (
                  <img
                    src={thumb}
                    alt={screen.id}
                    className='overview-thumb-img'
                    style={{
                      borderRadius: sidecarMeta.screenShape === 'circle' ? '50%' : 8,
                    }}
                  />
                ) : (
                  <div className='overview-thumb-placeholder'>
                    {capturing ? tr('渲染中…', 'Rendering...') : `/${screen.id}`}
                  </div>
                )}
              </div>

              <div className='overview-card-meta'>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className='prop-input'
                    style={{ height: 26, fontSize: 12, fontWeight: 600 }}
                    placeholder={tr('设置显示名称...', 'Set display name...')}
                    value={displayName}
                    onChange={(e) => onRenameScreenDisplayName(screen.id, e.target.value)}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 11,
                    color: 'var(--text-muted)',
                  }}
                >
                  <span>
                    {screen.layout?.type === 'flex'
                      ? tr('自动排队', 'Auto Flex')
                      : tr('自由布局', 'Free Layout')}
                  </span>
                  <span>
                    {tr(
                      `${widgetCount} 控件`,
                      `${widgetCount} ${widgetCount === 1 ? 'widget' : 'widgets'}`,
                    )}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--accent-primary)', minHeight: 16 }}>
                  <GitBranch size={10} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {outgoing.length > 0
                    ? tr(
                        `跳出 → ${outgoing.map((t) => `/${t.to}`).join(', ')}`,
                        `Out → ${outgoing.map((t) => `/${t.to}`).join(', ')}`,
                      )
                    : incoming.length > 0
                      ? tr(
                          `由 ${incoming.map((t) => (t.from?.length ? t.from.map((f) => `/${f}`).join(',') : '任意页')).join(', ')} 跳入`,
                          `In from ${incoming.map((t) => (t.from?.length ? t.from.map((f) => `/${f}`).join(',') : 'Any')).join(', ')}`,
                        )
                      : tr('暂无页面转场连线', 'No screen transitions')}
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                  <button
                    type='button'
                    data-testid={`overview-edit-${screen.id}`}
                    className='studio-btn active'
                    style={{ flex: 1, justifyContent: 'center' }}
                    onClick={() => onEnterEditScreen(screen.id)}
                  >
                    <Edit3 size={12} /> {tr('进入编辑', 'Edit Screen')}
                  </button>
                  <button
                    type='button'
                    data-testid={`overview-duplicate-${screen.id}`}
                    className='studio-btn'
                    onClick={() => onDuplicateScreen(screen.id)}
                    title={tr(
                      '整页复制为新页面（自动去重动作 ID 并延续返回导航）',
                      'Duplicate as a new screen (auto-deduplicates action IDs and keeps back navigation)',
                    )}
                  >
                    <Copy size={12} /> {tr('复制', 'Duplicate')}
                  </button>
                  {!isInitial ? (
                    <button
                      type='button'
                      className='studio-btn'
                      onClick={() => onSetInitialScreen(screen.id)}
                      title={tr(
                        '将该页面设为启动时首先显示的入口页',
                        'Set this screen as the initial entry screen on launch',
                      )}
                    >
                      {tr('设为入口', 'Set Initial')}
                    </button>
                  ) : (
                    <span
                      className='mini-pill-btn active'
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                    >
                      <CheckCircle2 size={10} /> {tr('入口', 'Initial')}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
