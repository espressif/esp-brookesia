import { CheckCircle2, Copy, Edit3, Flag, GitBranch, Plus, RefreshCw } from 'lucide-react';
import type { ScreenSkeletonPreset } from '../ir/bundle-ops.ts';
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
  const mainFlow = flows[0]?.flow;
  const initialId = mainFlow?.initial ?? screens[0]?.screen.id;
  const transitions = mainFlow?.transitions ?? [];

  return (
    <div className='overview-workspace' data-testid='screen-overview-grid'>
      <div className='overview-header'>
        <div>
          <strong style={{ fontSize: 15 }}>多页面一致性总览 ({screens.length} 页)</strong>
          <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
            并排对比各页面的真实 LVGL 渲染效果、配色统一性与入口流转，点击任意卡片即可进入单页精调。
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='studio-btn'
            disabled={capturing}
            onClick={onRefreshThumbnails}
          >
            <RefreshCw size={13} /> {capturing ? '正在抓取渲染快照…' : '刷新全部缩略图'}
          </button>
          <button
            type='button'
            className='studio-btn'
            onClick={() => onCreateScreen('detail')}
            title='新建带标题栏和返回首页按钮的标准详情页骨架'
          >
            <Plus size={13} /> 详情页骨架
          </button>
          <button
            type='button'
            className='studio-btn active'
            onClick={() => onCreateScreen('none')}
          >
            <Plus size={13} /> 新建空白页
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
          const outgoing = transitions.filter(
            (t) => !t.from || t.from.length === 0 || t.from.includes(screen.id),
          );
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
                    <Flag size={10} /> 入口页
                  </span>
                ) : (
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {widgetCount} 控件
                  </span>
                )}
              </div>

              <div
                className='overview-thumb-box'
                style={{
                  borderRadius: sidecarMeta.screenShape === 'circle' ? '50%' : 10,
                }}
                onClick={() => onEnterEditScreen(screen.id)}
                title='点击进入编辑此页面'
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
                    {capturing ? '渲染中…' : `/${screen.id}`}
                  </div>
                )}
              </div>

              <div className='overview-card-meta'>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className='prop-input'
                    style={{ height: 26, fontSize: 12, fontWeight: 600 }}
                    placeholder='设置中文显示名...'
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
                  <span>{screen.layout?.type === 'flex' ? '自动排队' : '自由布局'}</span>
                  <span>{widgetCount} 控件</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--accent-primary)', minHeight: 16 }}>
                  <GitBranch size={10} style={{ verticalAlign: 'text-bottom' }} />{' '}
                  {outgoing.length > 0
                    ? `跳出 → ${outgoing.map((t) => `/${t.to}`).join(', ')}`
                    : incoming.length > 0
                      ? `由 ${incoming.map((t) => (t.from?.length ? t.from.map((f) => `/${f}`).join(',') : '任意页')).join(', ')} 跳入`
                      : '暂无页面转场连线'}
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                  <button
                    type='button'
                    data-testid={`overview-edit-${screen.id}`}
                    className='studio-btn active'
                    style={{ flex: 1, justifyContent: 'center' }}
                    onClick={() => onEnterEditScreen(screen.id)}
                  >
                    <Edit3 size={12} /> 进入编辑
                  </button>
                  <button
                    type='button'
                    data-testid={`overview-duplicate-${screen.id}`}
                    className='studio-btn'
                    onClick={() => onDuplicateScreen(screen.id)}
                    title='整页复制为新页面（自动去重动作 ID 并延续返回导航）'
                  >
                    <Copy size={12} /> 复制
                  </button>
                  {!isInitial ? (
                    <button
                      type='button'
                      className='studio-btn'
                      onClick={() => onSetInitialScreen(screen.id)}
                      title='将该页面设为启动时首先显示的入口页'
                    >
                      设为入口
                    </button>
                  ) : (
                    <span
                      className='mini-pill-btn active'
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}
                    >
                      <CheckCircle2 size={10} /> 入口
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
