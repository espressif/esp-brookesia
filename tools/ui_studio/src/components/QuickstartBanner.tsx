import { Check, Compass, Download, MousePointerClick, Play, Sparkles, X, Zap } from 'lucide-react';
import { type LocalizedText, useI18n } from '../i18n/index.ts';

export interface QuickstartProgress {
  placedWidget: boolean;
  placedWidgetReason?: LocalizedText | string;
  styledOrTextEdited: boolean;
  styledOrTextEditedReason?: LocalizedText | string;
  wiredInteraction: boolean;
  wiredInteractionReason?: LocalizedText | string;
  testedAndExported: boolean;
  testedAndExportedReason?: LocalizedText | string;
}

interface QuickstartBannerProps {
  visible: boolean;
  progress: QuickstartProgress;
  onDismiss: () => void;
  onOpenTemplates: () => void;
  onOpenWidgets: () => void;
  onOpenInteractionTab: () => void;
  onEnterInteractive: () => void;
  onOpenExport: () => void;
}

export function QuickstartBanner({
  visible,
  progress,
  onDismiss,
  onOpenTemplates,
  onOpenWidgets,
  onOpenInteractionTab,
  onEnterInteractive,
  onOpenExport,
}: QuickstartBannerProps) {
  const { tr, pick } = useI18n();
  if (!visible) return null;

  const placedReason = progress.placedWidgetReason ? pick(progress.placedWidgetReason) : '';
  const editedReason = progress.styledOrTextEditedReason
    ? pick(progress.styledOrTextEditedReason)
    : '';
  const wiredReason = progress.wiredInteractionReason ? pick(progress.wiredInteractionReason) : '';
  const testedReason = progress.testedAndExportedReason
    ? pick(progress.testedAndExportedReason)
    : '';

  const doneCount = [
    progress.placedWidget,
    progress.styledOrTextEdited,
    progress.wiredInteraction,
    progress.testedAndExported,
  ].filter(Boolean).length;

  // Auto-weaken once all onboarding steps are finished so the user focuses on the canvas
  if (doneCount === 4) {
    return (
      <div className='quickstart-strip is-completed' data-testid='quickstart-banner'>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Check size={12} color='#34d399' />
          <span style={{ fontSize: 11, color: '#94a3b8' }}>
            {tr(
              '入门向导已完成 (4/4)，可随时导出工程或继续细调控件',
              'Quickstart completed (4/4). Export your project anytime or keep refining widgets.',
            )}
          </span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button type='button' className='mini-pill-btn' onClick={onOpenExport}>
            <Download size={10} /> {tr('导出工程', 'Export Project')}
          </button>
          <button
            type='button'
            data-testid='btn-dismiss-quickstart'
            className='layer-icon-btn'
            title={tr(
              '收起向导（随时可从顶部“向导”重新打开）',
              'Dismiss guide (reopen anytime from "Guide" in the top bar)',
            )}
            onClick={onDismiss}
          >
            <X size={12} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className='quickstart-strip' data-testid='quickstart-banner'>
      <div className='quickstart-title'>
        <Compass size={13} color='#38bdf8' />
        <span>{tr(`入门实战 (${doneCount}/4)`, `Quickstart (${doneCount}/4)`)}</span>
      </div>

      <div className='quickstart-steps'>
        <button
          type='button'
          className='quickstart-step'
          onClick={onOpenTemplates}
          title={tr(
            '切换内置示例或创建指定尺寸的空白工程',
            'Switch built-in templates or create a blank project with custom size',
          )}
        >
          <Sparkles size={11} color='#a855f7' />
          <span>{tr('选模板/空白', 'Templates / Blank')}</span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-1'
          className={`quickstart-step ${progress.placedWidget ? 'done' : ''}`}
          onClick={onOpenWidgets}
          title={
            progress.placedWidget
              ? tr(
                  `已完成：${placedReason || '已放入新控件到画布'}`,
                  `Completed: ${placedReason || 'Placed a widget on canvas'}`,
                )
              : tr(
                  '完成条件：从左侧「控件」或底部工具栏放入任意 1 个控件到画布',
                  'Goal: Add any widget to the canvas from the left "Widgets" tab or bottom toolbar',
                )
          }
        >
          {progress.placedWidget ? (
            <Check size={11} color='#34d399' />
          ) : (
            <MousePointerClick size={11} color='#38bdf8' />
          )}
          <span>
            {tr('1. 放控件/按钮', '1. Add Widget')}
            {progress.placedWidget && placedReason ? ` (${placedReason})` : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-2'
          className={`quickstart-step ${progress.styledOrTextEdited ? 'done' : ''}`}
          onClick={onOpenWidgets}
          title={
            progress.styledOrTextEdited
              ? tr(
                  `已完成：${editedReason || '已修改文字或外观样式'}`,
                  `Completed: ${editedReason || 'Edited text or appearance'}`,
                )
              : tr(
                  '完成条件：双击画布改文字，或在右侧「设计样式」调整文字/颜色/圆角',
                  'Goal: Double-click text on canvas, or adjust text/colors/radius in the right "Design" panel',
                )
          }
        >
          {progress.styledOrTextEdited ? (
            <Check size={11} color='#34d399' />
          ) : (
            <MousePointerClick size={11} color='#38bdf8' />
          )}
          <span>
            {tr('2. 改文字/调配色', '2. Edit Text & Style')}
            {progress.styledOrTextEdited && editedReason ? ` (${editedReason})` : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-3'
          className={`quickstart-step ${progress.wiredInteraction ? 'done' : ''}`}
          onClick={onOpenInteractionTab}
          title={
            progress.wiredInteraction
              ? tr(
                  `已完成：${wiredReason || '已配置交互动作或数据绑定'}`,
                  `Completed: ${wiredReason || 'Configured interaction or binding'}`,
                )
              : tr(
                  '完成条件：在右侧「交互·动画·绑定」绑定页面跳转、动画或数据变量',
                  'Goal: Wire a screen transition, animation, or data binding in the right "Interact" panel',
                )
          }
        >
          {progress.wiredInteraction ? (
            <Check size={11} color='#34d399' />
          ) : (
            <Zap size={11} color='#fbbf24' />
          )}
          <span>
            {tr('3. 绑动作/跳转', '3. Wire Action')}
            {progress.wiredInteraction && wiredReason ? ` (${wiredReason})` : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-4'
          className={`quickstart-step ${progress.testedAndExported ? 'done' : ''}`}
          onClick={progress.testedAndExported ? onOpenExport : onEnterInteractive}
          title={
            progress.testedAndExported
              ? tr(
                  `已完成：${testedReason || '已体验实测交互或打开导出'}`,
                  `Completed: ${testedReason || 'Tested interaction or opened export'}`,
                )
              : tr(
                  '完成条件：点顶部「实测」在画布上操作控件，或点击「导出」检查工程包',
                  'Goal: Click "Preview" in the top bar to test interactions, or click "Export" to inspect the bundle',
                )
          }
        >
          {progress.testedAndExported ? (
            <Check size={11} color='#34d399' />
          ) : (
            <Play size={11} color='#38bdf8' />
          )}
          <span>
            {tr('4. 交互试玩并导出', '4. Preview & Export')}
            {progress.testedAndExported && testedReason ? ` (${testedReason})` : ''}
          </span>
        </button>
      </div>

      <button
        type='button'
        data-testid='btn-dismiss-quickstart'
        className='layer-icon-btn'
        title={tr(
          '收起向导（随时可从顶部“向导”重新打开）',
          'Dismiss guide (reopen anytime from "Guide" in the top bar)',
        )}
        onClick={onDismiss}
      >
        <X size={13} />
      </button>
    </div>
  );
}
