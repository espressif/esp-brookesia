import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Component as ComponentIcon,
  Copy,
  Edit2,
  Eye,
  EyeOff,
  GitBranch,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Lock,
  Plus,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import {
  canNodeAcceptChildren,
  type ColorTokenUsage,
  type LayerDropPosition,
  type ScreenSkeletonPreset,
  type StudioConstantToken,
  type StudioTemplateCatalogItem,
  type StudioTreeItem,
  type TemplateMasterPatch,
} from '../ir/bundle-ops.ts';
import type { JsonUiImageEntry, JsonUiScreenAsset, StudioSidecarMeta } from '../ir/types.ts';
import { useI18n } from '../i18n/index.ts';
import {
  WIDGET_PALETTE,
  type WidgetPaletteCategory,
  type WidgetPresetId,
} from '../ir/widget-catalog.ts';

export type LeftSidebarTab = 'layers' | 'widgets' | 'assets' | 'flows';

const CATEGORY_LABELS: Array<{ id: WidgetPaletteCategory; zh: string; en: string }> = [
  { id: 'layout', zh: '布局与容器', en: 'Layout & Containers' },
  { id: 'basic', zh: '基础图文', en: 'Basic Primitives' },
  { id: 'input', zh: '交互输入', en: 'Interactive Controls' },
  { id: 'data', zh: '仪表与数据', en: 'Data & Canvas' },
];

interface CreationSidebarProps {
  activeTab: LeftSidebarTab;
  onChangeTab: (tab: LeftSidebarTab) => void;
  screens: Array<{ filePath: string; screen: JsonUiScreenAsset }>;
  activeScreenId: string;
  isInteractiveMode?: boolean;
  liveScreenId?: string;
  onSelectScreen: (screenId: string) => void;
  onCreateScreen: (skeleton: ScreenSkeletonPreset) => void;
  onDuplicateScreen: (screenId: string) => void;
  onRenameScreenId: (oldId: string, newId: string) => { error?: string };
  onDeleteScreen: (screenId: string) => void;
  layerTree: StudioTreeItem | null;
  selectedPaths: string[];
  sidecarMeta: StudioSidecarMeta;
  totalFrameCount: number;
  renamingPath: string | null;
  renameError: string;
  onStartRename: (path: string | null) => void;
  onCommitRename: (path: string, nextId: string) => void;
  onToggleCollapse: (path: string) => void;
  onToggleLock: (path: string) => void;
  onToggleHidden: (path: string) => void;
  onMoveNodeInTree: (sourcePath: string, targetPath: string, position: LayerDropPosition) => void;
  onOpenContextMenu: (clientX: number, clientY: number, path: string) => void;
  onSelectLayerPath: (path: string, mode: 'replace' | 'toggle' | 'range') => void;
  onHoverLayerPath: (path: string | null) => void;
  activeDrawPreset: WidgetPresetId | null;
  onActivateDrawTool: (presetId: WidgetPresetId | null) => void;
  defaultInsertContainerPath?: string;
  onHoverInsertTarget?: (containerPath: string | null) => void;
  onQuickInsertWidget: (presetId: WidgetPresetId, targetContainerPath?: string) => void;
  templates: StudioTemplateCatalogItem[];
  templateUsageCounts: Map<string, number>;
  onInstantiateTemplate: (
    templateId: string,
    targetContainerPath?: string,
    insertPosition?: 'after-selected' | 'end' | 'start',
  ) => void;
  onUpdateTemplateMaster?: (
    templateId: string,
    relPath: string,
    patch: TemplateMasterPatch,
  ) => void;
  onDeleteTemplate: (templateId: string) => { error?: string };
  images: JsonUiImageEntry[];
  imageUsageCounts: Map<string, number>;
  onUploadImageFile: (file: File) => void;
  onReplaceImageAsset: (imageId: string, file: File) => void;
  onDeleteImageAsset: (imageId: string) => { error?: string };
  tokens: StudioConstantToken[];
  colorTokenUsages: Map<string, ColorTokenUsage[]>;
  onBatchApplyColorToken: (prop: 'bgColor' | 'textColor' | 'borderColor', tokenRef: string) => void;
  onLocateNode: (screenId: string, nodePath: string) => void;
  styleRefs: string[];
  flowsPanel: ReactNode;
}

const MASTER_SCALAR_RE = /^(?:-?\d+(?:\.\d+)?(?:dp|sp|px|%)?|match|wrap|\$\{[^}]+\})$/;
const MASTER_COLOR_RE = /^(?:#[0-9a-fA-F]{6}|\$\{[^}]+\})$/;

function BufferedMasterInput({
  testId,
  value,
  placeholder,
  kind,
  style,
  onCommit,
}: {
  testId: string;
  value: string;
  placeholder: string;
  kind: 'scalar' | 'color' | 'fontSize';
  style?: CSSProperties;
  onCommit: (nextValue: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const isValid = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (kind === 'fontSize') return /^\d+$/.test(trimmed);
    if (!trimmed) return true;
    return kind === 'color' ? MASTER_COLOR_RE.test(trimmed) : MASTER_SCALAR_RE.test(trimmed);
  };

  const cancelledRef = useRef(false);

  const commit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setDraft(value);
      return;
    }
    const trimmed = draft.trim();
    if (trimmed === value.trim()) return;
    if (!isValid(trimmed)) {
      setDraft(value);
      return;
    }
    onCommit(trimmed);
  };

  return (
    <input
      data-testid={testId}
      className='prop-input'
      style={style}
      value={draft}
      placeholder={placeholder}
      onFocus={() => {
        cancelledRef.current = false;
      }}
      onChange={(e) => {
        cancelledRef.current = false;
        setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelledRef.current = true;
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function CreationSidebar({
  activeTab,
  onChangeTab,
  screens,
  activeScreenId,
  isInteractiveMode = false,
  liveScreenId,
  onSelectScreen,
  onCreateScreen,
  onDuplicateScreen,
  onRenameScreenId,
  onDeleteScreen,
  layerTree,
  selectedPaths,
  sidecarMeta,
  totalFrameCount,
  renamingPath,
  renameError,
  onStartRename,
  onCommitRename,
  onToggleCollapse,
  onToggleLock,
  onToggleHidden,
  onMoveNodeInTree,
  onOpenContextMenu,
  onSelectLayerPath,
  onHoverLayerPath,
  activeDrawPreset,
  onActivateDrawTool,
  defaultInsertContainerPath,
  onHoverInsertTarget,
  onQuickInsertWidget,
  templates,
  templateUsageCounts,
  onInstantiateTemplate,
  onUpdateTemplateMaster,
  onDeleteTemplate,
  images,
  imageUsageCounts,
  onUploadImageFile,
  onReplaceImageAsset,
  onDeleteImageAsset,
  tokens,
  colorTokenUsages,
  onBatchApplyColorToken,
  onLocateNode,
  styleRefs,
  flowsPanel,
}: CreationSidebarProps) {
  const { tr } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceImageInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingImageId, setReplacingImageId] = useState<string | null>(null);
  const [expandedTokenRef, setExpandedTokenRef] = useState<string | null>(null);
  const [editingMasterTplId, setEditingMasterTplId] = useState<string | null>(null);
  const [tplInsertContainer, setTplInsertContainer] = useState<string>('');
  const [widgetInsertContainer, setWidgetInsertContainer] = useState<string>('');
  const [tplInsertPosition, setTplInsertPosition] = useState<'after-selected' | 'end' | 'start'>(
    'after-selected',
  );

  // List all containers on the active screen for explicit template instantiation target selection
  const containerOptions: Array<{ path: string; label: string }> = [];
  const walkContainers = (item: StudioTreeItem | null, depth: number) => {
    if (!item) return;
    if (item.type === 'viewScreen' || item.type === 'container') {
      const layoutTag =
        item.node.layout?.type === 'flex'
          ? item.node.layout.flexFlow === 'row'
            ? tr('横向排队', 'Row Flex')
            : tr('纵向排队', 'Column Flex')
          : item.node.layout?.type === 'grid'
            ? tr('网格', 'Grid')
            : tr('自由', 'Free');
      const indent = depth === 0 ? '' : `${'·'.repeat(depth)} `;
      containerOptions.push({
        path: item.path,
        label: `${indent}${item.id} (${layoutTag})`,
      });
    }
    for (const ch of item.children) walkContainers(ch, depth + 1);
  };
  walkContainers(layerTree, 0);
  const effectiveTplContainer = containerOptions.some((c) => c.path === tplInsertContainer)
    ? tplInsertContainer
    : '';
  const effectiveWidgetContainer = containerOptions.some((c) => c.path === widgetInsertContainer)
    ? widgetInsertContainer
    : '';
  const resolvedWidgetTargetPath =
    effectiveWidgetContainer || defaultInsertContainerPath || containerOptions[0]?.path || '';
  const resolvedWidgetTargetOption = containerOptions.find(
    (c) => c.path === resolvedWidgetTargetPath,
  );
  const resolvedWidgetTargetName = resolvedWidgetTargetOption
    ? resolvedWidgetTargetOption.label.replace(/^·+\s*/, '')
    : resolvedWidgetTargetPath.split('/').filter(Boolean).pop() || tr('当前页', 'Current Screen');
  const colorTokens = tokens.filter((t) => t.isColor);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const skipScreenRenameBlurRef = useRef(false);
  const [newScreenLayout, setNewScreenLayout] = useState<ScreenSkeletonPreset>('none');
  const [renamingScreenId, setRenamingScreenId] = useState<string | null>(null);
  const [screenIdDraft, setScreenIdDraft] = useState('');
  const [screenActionError, setScreenActionError] = useState('');
  const [assetActionError, setAssetActionError] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [draggedTreePath, setDraggedTreePath] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{
    targetPath: string;
    position: LayerDropPosition;
  } | null>(null);

  useEffect(() => {
    if (renamingPath) {
      const segs = renamingPath.split('/').filter(Boolean);
      setRenameDraft(segs[segs.length - 1] ?? '');
      window.setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 0);
    }
  }, [renamingPath]);

  const computeDropPosition = (
    e: React.DragEvent<HTMLDivElement>,
    item: StudioTreeItem,
  ): LayerDropPosition | null => {
    if (!draggedTreePath || draggedTreePath === item.path) return null;
    if (item.path.startsWith(`${draggedTreePath}/`)) return null;

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const acceptsInside = canNodeAcceptChildren(item.type);

    if (item.depth === 0) {
      return acceptsInside ? 'inside' : null;
    }
    if (acceptsInside) {
      if (relY < 0.3) return 'before';
      if (relY > 0.7) return 'after';
      return 'inside';
    }
    return relY < 0.5 ? 'before' : 'after';
  };

  const renderTreeRows = (item: StudioTreeItem) => {
    const isSelected = selectedPaths.includes(item.path);
    const meta = sidecarMeta.nodes[item.path];
    const isCollapsed = Boolean(meta?.collapsed);
    const isLocked = Boolean(meta?.locked);
    const isHidden = Boolean(item.node.commonProps?.hidden);
    const isTplRef = item.type === 'templateRef';
    const hasChildren = item.children.length > 0;
    const isRenaming = renamingPath === item.path;

    const dropState = dropIndicator?.targetPath === item.path ? dropIndicator.position : null;

    return (
      <div key={item.path}>
        <div
          data-testid={`layer-row-${item.path}`}
          draggable={item.depth > 0 && !isRenaming}
          className={[
            'layer-row',
            isSelected ? 'selected' : '',
            isTplRef ? 'is-template-ref' : '',
            isHidden ? 'is-hidden-layer' : '',
            dropState ? `drop-${dropState}` : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ paddingLeft: `${4 + item.depth * 13}px` }}
          onClick={(e) =>
            onSelectLayerPath(
              item.path,
              e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'replace',
            )
          }
          onDoubleClick={(e) => {
            if (item.depth === 0) return;
            e.stopPropagation();
            onStartRename(item.path);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!selectedPaths.includes(item.path)) {
              onSelectLayerPath(item.path, 'replace');
            }
            onOpenContextMenu(e.clientX, e.clientY, item.path);
          }}
          onMouseEnter={() => onHoverLayerPath(item.path)}
          onMouseLeave={() => onHoverLayerPath(null)}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', item.path);
            setDraggedTreePath(item.path);
          }}
          onDragOver={(e) => {
            const pos = computeDropPosition(e, item);
            if (!pos) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dropIndicator?.targetPath !== item.path || dropIndicator?.position !== pos) {
              setDropIndicator({ targetPath: item.path, position: pos });
            }
          }}
          onDragLeave={() => {
            if (dropIndicator?.targetPath === item.path) {
              setDropIndicator(null);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            const src = draggedTreePath || e.dataTransfer.getData('text/plain');
            const pos = computeDropPosition(e, item);
            setDraggedTreePath(null);
            setDropIndicator(null);
            if (src && pos) {
              onMoveNodeInTree(src, item.path, pos);
            }
          }}
          onDragEnd={() => {
            setDraggedTreePath(null);
            setDropIndicator(null);
          }}
        >
          {/* Collapse chevron */}
          <button
            type='button'
            className='layer-chevron-btn'
            style={{ visibility: hasChildren ? 'visible' : 'hidden' }}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(item.path);
            }}
            aria-label={isCollapsed ? tr('展开图层', 'Expand layer') : tr('折叠图层', 'Collapse layer')}
          >
            {isCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
          </button>

          <span className={`layer-type-tag ${isTplRef ? 'purple' : ''}`}>
            {isTplRef ? `◇ ${item.node.templateId ?? 'tpl'}` : item.type}
          </span>

          {isRenaming ? (
            <input
              ref={renameInputRef}
              data-testid={`layer-rename-input-${item.path}`}
              className='layer-rename-input'
              value={renameDraft}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onCommitRename(item.path, renameDraft);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onStartRename(null);
                }
              }}
              onBlur={() => onCommitRename(item.path, renameDraft)}
            />
          ) : (
            <span
              className='layer-row-title'
              title={meta?.displayName ? `${meta.displayName} (id: ${item.id})` : item.path}
            >
              {meta?.displayName ? `${meta.displayName} (${item.id})` : item.id}
            </span>
          )}

          {dropState && (
            <span className={`layer-drop-badge is-${dropState}`} data-testid='layer-drop-badge'>
              {dropState === 'inside'
                ? tr(`↳ 放入「${item.id}」内部（子级）`, `↳ Inside "${item.id}" (child)`)
                : dropState === 'before'
                  ? tr(`↑ 插到「${item.id}」上方（同级）`, `↑ Before "${item.id}" (sibling)`)
                  : tr(`↓ 插到「${item.id}」下方（同级）`, `↓ After "${item.id}" (sibling)`)}
            </span>
          )}

          {item.depth > 0 && !isRenaming && (
            <span className='layer-row-actions'>
              <button
                type='button'
                data-testid={`layer-lock-${item.path}`}
                className={`layer-icon-btn ${isLocked ? 'is-active' : ''}`}
                title={isLocked ? tr('解锁图层', 'Unlock layer') : tr('锁定图层', 'Lock layer')}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleLock(item.path);
                }}
              >
                {isLocked ? <Lock size={11} /> : <Unlock size={11} />}
              </button>
              <button
                type='button'
                data-testid={`layer-hide-${item.path}`}
                className={`layer-icon-btn ${isHidden ? 'is-active' : ''}`}
                title={isHidden ? tr('显示节点', 'Show node') : tr('隐藏节点', 'Hide node')}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleHidden(item.path);
                }}
              >
                {isHidden ? <EyeOff size={11} /> : <Eye size={11} />}
              </button>
            </span>
          )}
        </div>
        {!isCollapsed && item.children.map((c) => renderTreeRows(c))}
      </div>
    );
  };

  return (
    <aside className='side-panel left'>
      <div className='left-mode-tabs'>
        <button
          type='button'
          data-testid='left-tab-layers'
          className={`left-mode-tab ${activeTab === 'layers' ? 'active' : ''}`}
          onClick={() => onChangeTab('layers')}
        >
          <Layers size={12} /> {tr('图层', 'Layers')}
        </button>
        <button
          type='button'
          data-testid='left-tab-widgets'
          className={`left-mode-tab ${activeTab === 'widgets' ? 'active' : ''}`}
          onClick={() => onChangeTab('widgets')}
        >
          <LayoutGrid size={12} /> {tr('控件', 'Widgets')}
        </button>
        <button
          type='button'
          data-testid='left-tab-assets'
          className={`left-mode-tab ${activeTab === 'assets' ? 'active' : ''}`}
          onClick={() => onChangeTab('assets')}
        >
          <ComponentIcon size={12} /> {tr('组件', 'Assets')}
        </button>
        <button
          type='button'
          data-testid='left-tab-flows'
          className={`left-mode-tab ${activeTab === 'flows' ? 'active' : ''}`}
          onClick={() => onChangeTab('flows')}
        >
          <GitBranch size={12} /> {tr('页面流', 'Flows')}
        </button>
      </div>

      {activeTab === 'flows' && flowsPanel}

      {activeTab === 'layers' && (
        <>
          <div className='panel-section-header'>
            <span>{tr(`页面 (${screens.length})`, `Screens (${screens.length})`)}</span>
            <div className='mini-pill-group'>
              <select
                aria-label={tr('新建页面布局', 'New screen layout')}
                className='mini-pill-btn'
                value={newScreenLayout}
                onChange={(e) => setNewScreenLayout(e.target.value as ScreenSkeletonPreset)}
                title={tr(
                  '选择新建页面的空白布局或带返回导航的标准页面骨架',
                  'Choose a blank layout or starter preset for the new screen',
                )}
              >
                <option value='none'>{tr('自由布局', 'Free Layout')}</option>
                <option value='flex'>{tr('自动排队', 'Auto Flex')}</option>
                <option value='detail'>{tr('详情页骨架', 'Detail Screen')}</option>
                <option value='cards'>{tr('双列控制卡', '2-Col Cards')}</option>
              </select>
              <button
                type='button'
                data-testid='btn-create-screen'
                className='mini-pill-btn'
                onClick={() => onCreateScreen(newScreenLayout)}
                title={tr('新建一个页面', 'Create a new screen')}
              >
                {tr('+ 新建', '+ New')}
              </button>
            </div>
          </div>

          {screenActionError && (
            <div className='layer-rename-error' role='alert'>
              {screenActionError}
            </div>
          )}
          <div className='screen-tabs'>
            {screens.map(({ screen }) => {
              const screenDisplay = sidecarMeta.nodes[`/${screen.id}`]?.displayName;
              const isEditingThisScreen = renamingScreenId === screen.id;
              return isEditingThisScreen ? (
                <div key={screen.id} className='screen-tab-item active'>
                  <input
                    autoFocus
                    data-testid={`screen-rename-input-${screen.id}`}
                    className='layer-rename-input'
                    value={screenIdDraft}
                    onChange={(e) => setScreenIdDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        skipScreenRenameBlurRef.current = true;
                        const res = onRenameScreenId(screen.id, screenIdDraft);
                        if (res.error) {
                          setScreenActionError(res.error);
                          skipScreenRenameBlurRef.current = false;
                        } else {
                          setScreenActionError('');
                          setRenamingScreenId(null);
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        skipScreenRenameBlurRef.current = true;
                        setScreenActionError('');
                        setRenamingScreenId(null);
                      }
                    }}
                    onBlur={() => {
                      if (skipScreenRenameBlurRef.current) {
                        skipScreenRenameBlurRef.current = false;
                        return;
                      }
                      const res = onRenameScreenId(screen.id, screenIdDraft);
                      if (res.error) {
                        setScreenActionError(res.error);
                      } else {
                        setScreenActionError('');
                      }
                      setRenamingScreenId(null);
                    }}
                  />
                </div>
              ) : (
                <div
                  key={screen.id}
                  role='button'
                  tabIndex={0}
                  data-testid={`screen-tab-${screen.id}`}
                  className={`screen-tab-item ${screen.id === activeScreenId ? 'active' : ''}`}
                  onClick={() => onSelectScreen(screen.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') onSelectScreen(screen.id);
                  }}
                  title={
                    screenDisplay
                      ? tr(
                          `页面 ID: ${screen.id} · 显示名: ${screenDisplay}`,
                          `Screen ID: ${screen.id} · Display Name: ${screenDisplay}`,
                        )
                      : tr(`页面 ID: ${screen.id}`, `Screen ID: ${screen.id}`)
                  }
                >
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    {screenDisplay ? `${screenDisplay} (${screen.id})` : screen.id}
                  </span>
                  <span
                    className='screen-tab-actions'
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      flexShrink: 0,
                      paddingLeft: 6,
                      borderLeft: '1px solid var(--border-subtle)',
                    }}
                  >
                    {isInteractiveMode && (liveScreenId || activeScreenId) === screen.id && (
                      <span
                        data-testid={`screen-live-badge-${screen.id}`}
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          color: 'var(--accent-emerald)',
                          background: 'rgba(16, 185, 129, 0.14)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          borderRadius: 4,
                          padding: '0 4px',
                        }}
                      >
                        {tr('运行中', 'Live')}
                      </span>
                    )}
                    <span style={{ fontSize: 10, opacity: 0.7 }}>
                      {screen.layout?.type === 'none'
                        ? tr('自由', 'Free')
                        : screen.layout?.type === 'flex'
                          ? tr('自动排队', 'Auto Flex')
                          : screen.layout?.type === 'grid'
                            ? tr('网格', 'Grid')
                            : (screen.layout?.type ?? tr('自由', 'Free'))}
                    </span>
                    <button
                      type='button'
                      data-testid={`btn-duplicate-screen-${screen.id}`}
                      className='layer-icon-btn'
                      title={tr(
                        '复制整个页面（自动生成唯一动作 ID 并保留跳转规则）',
                        'Duplicate screen (auto-deduplicates action IDs and keeps navigation rules)',
                      )}
                      onClick={(e) => {
                        e.stopPropagation();
                        setScreenActionError('');
                        onDuplicateScreen(screen.id);
                      }}
                    >
                      <Copy size={10} />
                    </button>
                    <button
                      type='button'
                      data-testid={`btn-rename-screen-${screen.id}`}
                      className='layer-icon-btn'
                      title={tr('重命名页面 ID', 'Rename screen ID')}
                      onClick={(e) => {
                        e.stopPropagation();
                        skipScreenRenameBlurRef.current = false;
                        setScreenActionError('');
                        setScreenIdDraft(screen.id);
                        setRenamingScreenId(screen.id);
                      }}
                    >
                      <Edit2 size={10} />
                    </button>
                    {screens.length > 1 && (
                      <button
                        type='button'
                        data-testid={`btn-delete-screen-${screen.id}`}
                        className='layer-icon-btn'
                        title={tr('删除页面', 'Delete screen')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setScreenActionError('');
                          onDeleteScreen(screen.id);
                        }}
                      >
                        <Trash2 size={10} />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className='panel-section-header'>
            <span>{tr('图层树 (可拖拽调整层级)', 'Layer Tree (drag to reorder)')}</span>
            <span>{tr(`${totalFrameCount} 个`, `${totalFrameCount}`)}</span>
          </div>
          {renameError && (
            <div className='layer-rename-error' role='alert'>
              {renameError}
            </div>
          )}
          <div className='layer-tree-scroll'>{layerTree && renderTreeRows(layerTree)}</div>
        </>
      )}

      {activeTab === 'widgets' && (
        <>
          <div className='panel-section-header'>
            <span>{tr('JSON UI 控件库 (17 类)', 'JSON UI Widgets (17 Types)')}</span>
            {activeDrawPreset && (
              <button
                type='button'
                className='mini-pill-btn'
                onClick={() => onActivateDrawTool(null)}
              >
                {tr('取消绘制', 'Cancel Draw')}
              </button>
            )}
          </div>
          <div className='palette-scroll'>
            <div
              data-testid='widget-insert-target-banner'
              onMouseEnter={() => onHoverInsertTarget?.(resolvedWidgetTargetPath || null)}
              onMouseLeave={() => onHoverInsertTarget?.(null)}
              style={{
                marginBottom: 8,
                padding: '6px 8px',
                borderRadius: 7,
                border: '1px solid rgba(56, 189, 248, 0.34)',
                background: 'rgba(56, 189, 248, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                fontSize: 10.5,
              }}
            >
              <div style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
                {tr(
                  `将插入到：${resolvedWidgetTargetName}`,
                  `Insert into: ${resolvedWidgetTargetName}`,
                )}
              </div>
              {containerOptions.length > 1 && (
                <select
                  data-testid='select-widget-target-container'
                  className='prop-select'
                  value={effectiveWidgetContainer}
                  onChange={(e) => {
                    const next = e.target.value;
                    setWidgetInsertContainer(next);
                    onHoverInsertTarget?.(next || defaultInsertContainerPath || null);
                  }}
                >
                  <option value=''>
                    {tr(
                      `自动跟随选中（当前：${resolvedWidgetTargetName}）`,
                      `Follow selection (current: ${resolvedWidgetTargetName})`,
                    )}
                  </option>
                  {containerOptions.map((opt) => (
                    <option key={opt.path} value={opt.path}>
                      {tr(`放入：${opt.label}`, `Into: ${opt.label}`)}
                    </option>
                  ))}
                </select>
              )}
              <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.35 }}>
                {tr(
                  '页面包含容器，容器里放控件；点「+ 插入」直接放入上方目标，悬停按钮可在画布高亮落点。',
                  'Screens hold containers, and containers hold widgets. Click "+ Insert" to place into the target above; hover to highlight the drop target on canvas.',
                )}
              </div>
            </div>

            {CATEGORY_LABELS.map((cat) => {
              const presets = WIDGET_PALETTE.filter((p) => p.category === cat.id);
              return (
                <div key={cat.id}>
                  <div className='widget-group-title'>{tr(cat.zh, cat.en)}</div>
                  <div className='widget-grid'>
                    {presets.map((preset) => {
                      const isDrawing = activeDrawPreset === preset.presetId;
                      return (
                        <div
                          key={preset.presetId}
                          data-testid={`widget-card-${preset.presetId}`}
                          className={`widget-card ${isDrawing ? 'active-draw' : ''}`}
                          onClick={() => onActivateDrawTool(isDrawing ? null : preset.presetId)}
                          title={preset.description}
                        >
                          <div className='widget-card-top'>
                            <span>{preset.label}</span>
                            {preset.shortcut && (
                              <span style={{ fontSize: 10, color: '#64748b' }}>
                                {preset.shortcut}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 10, color: '#94a3b8' }}>
                            {preset.defaultWidth}×{preset.defaultHeight} · {preset.nodeType}
                          </div>
                          <div className='widget-card-actions'>
                            <button
                              type='button'
                              data-testid={`widget-insert-${preset.presetId}`}
                              className='mini-pill-btn'
                              style={{ flex: 1 }}
                              onMouseEnter={() =>
                                onHoverInsertTarget?.(resolvedWidgetTargetPath || null)
                              }
                              onMouseLeave={() => onHoverInsertTarget?.(null)}
                              onClick={(e) => {
                                e.stopPropagation();
                                onHoverInsertTarget?.(null);
                                onQuickInsertWidget(
                                  preset.presetId,
                                  effectiveWidgetContainer || undefined,
                                );
                              }}
                            >
                              {tr('+ 插入', '+ Insert')}
                            </button>
                            <button
                              type='button'
                              className={`mini-pill-btn ${isDrawing ? 'active' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onActivateDrawTool(isDrawing ? null : preset.presetId);
                              }}
                            >
                              {isDrawing ? tr('绘制中', 'Drawing') : tr('画框', 'Draw')}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {activeTab === 'assets' && (
        <>
          <div className='panel-section-header'>
            <span>{tr('组件、图片与 Token', 'Components, Images & Tokens')}</span>
            <span>{tr(`${templates.length} 个组件`, `${templates.length} tpl`)}</span>
          </div>
          <div className='palette-scroll'>
            {assetActionError && (
              <div
                className='layer-rename-error'
                style={{ marginBottom: 8, borderRadius: 6 }}
                role='alert'
              >
                {assetActionError}
              </div>
            )}
            <div className='widget-group-title'>
              {tr('可复用组件 (viewTemplate)', 'Reusable Components (viewTemplate)')}
            </div>
            {templates.length > 0 && containerOptions.length > 0 && (
              <div
                data-testid='template-insert-target-bar'
                style={{
                  marginBottom: 8,
                  padding: '6px 7px',
                  borderRadius: 6,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  fontSize: 10.5,
                }}
              >
                <div style={{ color: 'var(--text-muted)', fontWeight: 600 }}>
                  {tr(
                    '实例化落点（插入前可指定容器与位置）',
                    'Instance Target (choose container & position)',
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 4 }}>
                  <select
                    data-testid='select-template-target-container'
                    className='prop-select'
                    value={effectiveTplContainer}
                    onChange={(e) => setTplInsertContainer(e.target.value)}
                    title={tr(
                      '选择新实例要插入到哪个容器中',
                      'Choose which container receives the new instance',
                    )}
                  >
                    <option value=''>
                      {tr('自动：跟随当前选中容器', 'Auto: follow selected container')}
                    </option>
                    {containerOptions.map((opt) => (
                      <option key={opt.path} value={opt.path}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <select
                    data-testid='select-template-insert-position'
                    className='prop-select'
                    value={tplInsertPosition}
                    onChange={(e) =>
                      setTplInsertPosition(e.target.value as 'after-selected' | 'end' | 'start')
                    }
                    title={tr(
                      '选择在目标容器内的插入顺序',
                      'Choose insertion position inside the target container',
                    )}
                  >
                    <option value='after-selected'>{tr('紧跟选中', 'After selected')}</option>
                    <option value='end'>{tr('容器末尾', 'At end')}</option>
                    <option value='start'>{tr('容器开头', 'At start')}</option>
                  </select>
                </div>
              </div>
            )}
            {templates.length === 0 ? (
              <div style={{ fontSize: 11, color: '#64748b', marginBottom: 10 }}>
                {tr(
                  '暂无组件。选中任意容器并在右侧点击「抽离为组件」即可创建。',
                  'No components yet. Select any container and click "Extract Component" in the right panel.',
                )}
              </div>
            ) : (
              templates.map((tpl) => {
                const usageCount = templateUsageCounts.get(tpl.id) ?? 0;
                const isEditingMaster = editingMasterTplId === tpl.id;
                const firstLabelDesc = tpl.descendants.find((d) => d.type === 'label');
                const rootStyle = tpl.asset.node.style ?? {};
                const rootLayout = tpl.asset.node.layout ?? {};
                const rootPlacement = tpl.asset.node.placement ?? {};
                const lblStyle = firstLabelDesc?.defaultNode.style ?? {};
                return (
                  <div key={tpl.id} className='asset-card' data-testid={`template-card-${tpl.id}`}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-purple)' }}>
                        ◇ {tpl.id}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {onUpdateTemplateMaster && (
                          <button
                            type='button'
                            data-testid={`btn-edit-template-master-${tpl.id}`}
                            className={`mini-pill-btn ${isEditingMaster ? 'active' : ''}`}
                            title={tr(
                              `直接修改组件母版尺寸、布局与外观，同步更新全部 ${usageCount} 个实例`,
                              `Edit component master size, layout & style across all ${usageCount} ${usageCount === 1 ? 'instance' : 'instances'}`,
                            )}
                            onClick={() => setEditingMasterTplId(isEditingMaster ? null : tpl.id)}
                          >
                            {tr('改母版', 'Edit Master')}
                          </button>
                        )}
                        <button
                          type='button'
                          data-testid={`instantiate-template-${tpl.id}`}
                          className='studio-btn purple'
                          onClick={() => {
                            setAssetActionError('');
                            onInstantiateTemplate(
                              tpl.id,
                              effectiveTplContainer || undefined,
                              tplInsertPosition,
                            );
                          }}
                        >
                          <Plus size={12} /> {tr('实例化', 'Insert')}
                        </button>
                        <button
                          type='button'
                          data-testid={`btn-delete-template-${tpl.id}`}
                          className='layer-icon-btn'
                          title={tr('删除未被引用的组件模板', 'Delete unused component template')}
                          onClick={() => {
                            const res = onDeleteTemplate(tpl.id);
                            setAssetActionError(res.error ?? '');
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {tr(
                        `被引用 ${usageCount} 处 · ${tpl.descendants.length} 个可覆写槽点`,
                        `${usageCount} ${usageCount === 1 ? 'instance' : 'instances'} · ${tpl.descendants.length} overridable ${tpl.descendants.length === 1 ? 'slot' : 'slots'}`,
                      )}
                    </div>
                    {isEditingMaster && onUpdateTemplateMaster && (
                      <div
                        data-testid={`template-master-editor-${tpl.id}`}
                        style={{
                          marginTop: 6,
                          padding: '6px 7px',
                          borderRadius: 6,
                          background: 'rgba(168, 85, 247, 0.08)',
                          border: '1px solid rgba(168, 85, 247, 0.3)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                          fontSize: 10.5,
                        }}
                      >
                        <div style={{ color: 'var(--text-purple)', fontWeight: 600 }}>
                          {tr(
                            `编辑组件母版（同步全部 ${usageCount} 个实例，保留各自文案与绑定）`,
                            `Edit Master (syncs all ${usageCount} ${usageCount === 1 ? 'instance' : 'instances'}, preserving overrides & bindings)`,
                          )}
                        </div>
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '56px 1fr',
                            gap: 4,
                            alignItems: 'center',
                          }}
                        >
                          <span style={{ color: 'var(--text-muted)' }}>
                            {tr('宽 / 行高', 'W / H')}
                          </span>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 3 }}>
                            <BufferedMasterInput
                              testId={`master-width-${tpl.id}`}
                              kind='scalar'
                              value={String(rootPlacement.width ?? '')}
                              placeholder={tr('宽 match', 'W match')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  placement: { width: val },
                                })
                              }
                            />
                            <BufferedMasterInput
                              testId={`master-height-${tpl.id}`}
                              kind='scalar'
                              value={String(rootPlacement.height ?? '')}
                              placeholder={tr('行高 56dp', 'H 56dp')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  placement: { height: val },
                                })
                              }
                            />
                          </div>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {tr('边距 / 间距', 'Pad / Gap')}
                          </span>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 3 }}>
                            <BufferedMasterInput
                              testId={`master-padding-${tpl.id}`}
                              kind='scalar'
                              value={String(rootStyle.padding ?? '')}
                              placeholder={tr('内边距 12dp', 'Pad 12dp')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  style: { padding: val },
                                })
                              }
                            />
                            <BufferedMasterInput
                              testId={`master-gap-${tpl.id}`}
                              kind='scalar'
                              value={String(rootLayout.gap ?? '')}
                              placeholder={tr('子间距 8dp', 'Gap 8dp')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  layout: { gap: val },
                                })
                              }
                            />
                          </div>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {tr('背景色', 'Bg Color')}
                          </span>
                          <div style={{ display: 'flex', gap: 3 }}>
                            <BufferedMasterInput
                              testId={`master-bg-${tpl.id}`}
                              kind='color'
                              style={{ flex: 1 }}
                              value={rootStyle.bgColor ?? ''}
                              placeholder={tr('#1E293B 或 Token', '#1E293B or Token')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  style: { bgColor: val },
                                })
                              }
                            />
                            {colorTokens.length > 0 && (
                              <select
                                className='prop-select'
                                style={{ width: 62 }}
                                value=''
                                onChange={(e) => {
                                  if (e.target.value) {
                                    onUpdateTemplateMaster(tpl.id, '.', {
                                      style: { bgColor: e.target.value },
                                    });
                                  }
                                }}
                                title={tr('从颜色常量选择', 'Pick from color tokens')}
                              >
                                <option value=''>{tr('色板', 'Tokens')}</option>
                                {colorTokens.map((ct) => (
                                  <option key={ct.keyPath} value={ct.ref}>
                                    {ct.keyPath.replace(/^colors\./, '')}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {tr('边框 / 圆角', 'Border / R')}
                          </span>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 60px', gap: 3 }}>
                            <BufferedMasterInput
                              testId={`master-border-${tpl.id}`}
                              kind='color'
                              value={rootStyle.borderColor ?? ''}
                              placeholder={tr('#38BDF8 或 Token', '#38BDF8 or Token')}
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  style: { borderColor: val },
                                })
                              }
                            />
                            <BufferedMasterInput
                              testId={`master-radius-${tpl.id}`}
                              kind='scalar'
                              value={String(rootStyle.radius ?? '')}
                              placeholder='14dp'
                              onCommit={(val) =>
                                onUpdateTemplateMaster(tpl.id, '.', {
                                  style: { radius: val },
                                })
                              }
                            />
                          </div>
                          {firstLabelDesc && (
                            <>
                              <span style={{ color: 'var(--text-muted)' }}>
                                {tr('字色 / 字号', 'Text / Size')}
                              </span>
                              <div
                                style={{ display: 'grid', gridTemplateColumns: '1fr 54px', gap: 3 }}
                              >
                                <BufferedMasterInput
                                  testId={`master-text-color-${tpl.id}`}
                                  kind='color'
                                  value={lblStyle.textColor ?? ''}
                                  placeholder={tr('#F8FAFC 或 Token', '#F8FAFC or Token')}
                                  onCommit={(val) =>
                                    onUpdateTemplateMaster(tpl.id, firstLabelDesc.relativePath, {
                                      style: { textColor: val },
                                    })
                                  }
                                />
                                <BufferedMasterInput
                                  testId={`master-font-size-${tpl.id}`}
                                  kind='fontSize'
                                  value={String(lblStyle.fontSize ?? 16)}
                                  placeholder='16'
                                  onCommit={(val) => {
                                    const n = Number(val);
                                    if (!Number.isFinite(n)) return;
                                    onUpdateTemplateMaster(tpl.id, firstLabelDesc.relativePath, {
                                      style: {
                                        fontSize: Math.max(8, Math.min(96, Math.round(n))),
                                      },
                                    });
                                  }}
                                />
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            <div
              className='widget-group-title'
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
            >
              <span>{tr('图片资源 (imageSet)', 'Image Assets (imageSet)')}</span>
              <button
                type='button'
                className='mini-pill-btn'
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={10} /> {tr('上传图片 (转PNG)', 'Upload (to PNG)')}
              </button>
            </div>
            <input
              ref={fileInputRef}
              type='file'
              accept='image/png,image/jpeg'
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadImageFile(f);
                e.currentTarget.value = '';
              }}
            />
            <input
              ref={replaceImageInputRef}
              type='file'
              accept='image/png,image/jpeg'
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && replacingImageId) {
                  onReplaceImageAsset(replacingImageId, f);
                }
                setReplacingImageId(null);
                e.currentTarget.value = '';
              }}
            />
            {images.length === 0 ? (
              <div style={{ fontSize: 11, color: '#64748b', marginBottom: 10 }}>
                {tr(
                  '暂无图片资源，拖入图片控件或点击右上角上传（自动规范为非交错 8-bit PNG）。',
                  'No image assets yet. Drop an Image widget or click Upload above (auto-normalized to non-interlaced 8-bit PNG).',
                )}
              </div>
            ) : (
              images.map((img) => {
                const usageCount = imageUsageCounts.get(img.id) ?? 0;
                return (
                  <div key={img.id} className='token-swatch-row'>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minWidth: 0,
                        overflow: 'hidden',
                      }}
                    >
                      <ImageIcon size={12} color='#38bdf8' style={{ flexShrink: 0 }} />
                      <span
                        style={{
                          fontFamily: 'Consolas, monospace',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={tr(
                          `${img.id} (${img.src}) · 引用 ${usageCount} 处`,
                          `${img.id} (${img.src}) · ${usageCount} ${usageCount === 1 ? 'use' : 'uses'}`,
                        )}
                      >
                        {img.id}
                      </span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 10, color: '#94a3b8' }}>
                        {img.width ?? '?'}×{img.height ?? '?'} ·{' '}
                        {tr(`${usageCount}用`, `${usageCount}x`)}
                      </span>
                      <button
                        type='button'
                        data-testid={`btn-replace-image-${img.id}`}
                        className='mini-pill-btn'
                        style={{ height: 18, padding: '0 5px', fontSize: 9.5 }}
                        title={tr(
                          '原地替换图片文件（保留所有控件中的引用关系）',
                          'Replace image in place (preserves all widget references)',
                        )}
                        onClick={() => {
                          setAssetActionError('');
                          setReplacingImageId(img.id);
                          replaceImageInputRef.current?.click();
                        }}
                      >
                        {tr('替换', 'Replace')}
                      </button>
                      <button
                        type='button'
                        data-testid={`btn-delete-image-${img.id}`}
                        className='layer-icon-btn'
                        title={tr('删除未被引用的图片资源', 'Delete unused image asset')}
                        onClick={() => {
                          const res = onDeleteImageAsset(img.id);
                          setAssetActionError(res.error ?? '');
                        }}
                      >
                        <Trash2 size={10} />
                      </button>
                    </span>
                  </div>
                );
              })
            )}

            <div className='widget-group-title'>
              {tr('命名样式 (styleRefs)', 'Named Styles (styleRefs)')}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
              {styleRefs.map((sr) => (
                <span key={sr} className='layer-type-tag'>
                  {sr}
                </span>
              ))}
            </div>

            <div className='widget-group-title'>
              {tr('颜色 Token (${constant.*})', 'Color Tokens (${constant.*})')}
            </div>
            {tokens
              .filter((t) => t.isColor)
              .map((t) => {
                const usages = colorTokenUsages.get(t.ref) ?? [];
                const isExpanded = expandedTokenRef === t.ref;
                const hasSelectedWidgets = selectedPaths.length > 0;
                return (
                  <div
                    key={t.ref}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      marginBottom: 5,
                    }}
                  >
                    <div className='token-swatch-row' style={{ marginBottom: 0 }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          className='token-swatch'
                          style={{ backgroundColor: String(t.value) }}
                        />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontFamily: 'Consolas, monospace',
                          }}
                          title={`${t.ref} = ${String(t.value)}`}
                        >
                          {t.keyPath.replace(/^colors\./, '')}
                        </span>
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type='button'
                          data-testid={`btn-token-usages-${t.keyPath}`}
                          className={`mini-pill-btn ${isExpanded ? 'active' : ''}`}
                          style={{ height: 18, padding: '0 5px', fontSize: 9.5 }}
                          title={tr(
                            '查看正在引用此颜色 Token 的全部控件',
                            'View all widgets referencing this color token',
                          )}
                          onClick={() => setExpandedTokenRef(isExpanded ? null : t.ref)}
                        >
                          {tr(`${usages.length}用`, `${usages.length}x`)}
                        </button>
                        {hasSelectedWidgets && (
                          <button
                            type='button'
                            data-testid={`btn-apply-token-bg-${t.keyPath}`}
                            className='mini-pill-btn'
                            style={{ height: 18, padding: '0 5px', fontSize: 9.5 }}
                            title={tr(
                              `将该颜色应用为当前已选 ${selectedPaths.length} 个控件的背景填充`,
                              `Apply this color as background fill for ${selectedPaths.length} selected ${selectedPaths.length === 1 ? 'widget' : 'widgets'}`,
                            )}
                            onClick={() => onBatchApplyColorToken('bgColor', t.ref)}
                          >
                            {tr('套背景', 'Set Bg')}
                          </button>
                        )}
                      </span>
                    </div>
                    {isExpanded && (
                      <div
                        className='theme-preserved-detail-list'
                        data-testid={`token-usage-list-${t.keyPath}`}
                        style={{ marginTop: 0 }}
                      >
                        {usages.length === 0 ? (
                          <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: 2 }}>
                            {tr(
                              `暂未被页面控件引用（值：${String(t.value)}）`,
                              `Not referenced by any widget yet (value: ${String(t.value)})`,
                            )}
                          </div>
                        ) : (
                          usages.map((u, ui) => (
                            <div
                              key={`tu-${u.location}-${u.prop}-${ui}`}
                              className='theme-preserved-detail-row'
                            >
                              <span
                                style={{
                                  flex: 1,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={`${u.location} (${u.prop})`}
                              >
                                {u.location}{' '}
                                <span style={{ color: 'var(--text-muted)' }}>({u.prop})</span>
                              </span>
                              {u.screenId && u.nodePath && (
                                <button
                                  type='button'
                                  className='mini-pill-btn'
                                  style={{ height: 17, padding: '0 5px', fontSize: 9.5 }}
                                  onClick={() => onLocateNode(u.screenId!, u.nodePath!)}
                                >
                                  {tr('定位', 'Locate')}
                                </button>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </>
      )}
    </aside>
  );
}
