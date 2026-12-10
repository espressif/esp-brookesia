import { Check, Compass, Download, MousePointerClick, Play, Sparkles, X, Zap } from 'lucide-react';

export interface QuickstartProgress {
  placedWidget: boolean;
  placedWidgetReason?: string;
  styledOrTextEdited: boolean;
  styledOrTextEditedReason?: string;
  wiredInteraction: boolean;
  wiredInteractionReason?: string;
  testedAndExported: boolean;
  testedAndExportedReason?: string;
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
  if (!visible) return null;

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
            入门向导已完成 (4/4)，可随时导出工程或继续细调控件
          </span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button type='button' className='mini-pill-btn' onClick={onOpenExport}>
            <Download size={10} /> 导出工程
          </button>
          <button
            type='button'
            data-testid='btn-dismiss-quickstart'
            className='layer-icon-btn'
            title='收起向导（随时可从顶部“向导”重新打开）'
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
        <span>入门实战 ({doneCount}/4)</span>
      </div>

      <div className='quickstart-steps'>
        <button
          type='button'
          className='quickstart-step'
          onClick={onOpenTemplates}
          title='切换内置示例或创建指定尺寸的空白工程'
        >
          <Sparkles size={11} color='#a855f7' />
          <span>选模板/空白</span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-1'
          className={`quickstart-step ${progress.placedWidget ? 'done' : ''}`}
          onClick={onOpenWidgets}
          title={
            progress.placedWidget
              ? `已完成：${progress.placedWidgetReason || '已放入新控件到画布'}`
              : '完成条件：从左侧「控件」或底部工具栏放入任意 1 个控件到画布'
          }
        >
          {progress.placedWidget ? (
            <Check size={11} color='#34d399' />
          ) : (
            <MousePointerClick size={11} color='#38bdf8' />
          )}
          <span>
            1. 放控件/按钮
            {progress.placedWidget && progress.placedWidgetReason
              ? ` (${progress.placedWidgetReason})`
              : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-2'
          className={`quickstart-step ${progress.styledOrTextEdited ? 'done' : ''}`}
          onClick={onOpenWidgets}
          title={
            progress.styledOrTextEdited
              ? `已完成：${progress.styledOrTextEditedReason || '已修改文字或外观样式'}`
              : '完成条件：双击画布改文字，或在右侧「设计样式」调整文字/颜色/圆角'
          }
        >
          {progress.styledOrTextEdited ? (
            <Check size={11} color='#34d399' />
          ) : (
            <MousePointerClick size={11} color='#38bdf8' />
          )}
          <span>
            2. 改文字/调配色
            {progress.styledOrTextEdited && progress.styledOrTextEditedReason
              ? ` (${progress.styledOrTextEditedReason})`
              : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-3'
          className={`quickstart-step ${progress.wiredInteraction ? 'done' : ''}`}
          onClick={onOpenInteractionTab}
          title={
            progress.wiredInteraction
              ? `已完成：${progress.wiredInteractionReason || '已配置交互动作或数据绑定'}`
              : '完成条件：在右侧「交互·动画·绑定」绑定页面跳转、动画或数据变量'
          }
        >
          {progress.wiredInteraction ? (
            <Check size={11} color='#34d399' />
          ) : (
            <Zap size={11} color='#fbbf24' />
          )}
          <span>
            3. 绑动作/跳转
            {progress.wiredInteraction && progress.wiredInteractionReason
              ? ` (${progress.wiredInteractionReason})`
              : ''}
          </span>
        </button>

        <button
          type='button'
          data-testid='quickstart-step-4'
          className={`quickstart-step ${progress.testedAndExported ? 'done' : ''}`}
          onClick={progress.testedAndExported ? onOpenExport : onEnterInteractive}
          title={
            progress.testedAndExported
              ? `已完成：${progress.testedAndExportedReason || '已体验实测交互或打开导出'}`
              : '完成条件：点顶部「实测」在画布上操作控件，或点击「导出」检查工程包'
          }
        >
          {progress.testedAndExported ? (
            <Check size={11} color='#34d399' />
          ) : (
            <Play size={11} color='#38bdf8' />
          )}
          <span>
            4. 交互试玩并导出
            {progress.testedAndExported && progress.testedAndExportedReason
              ? ` (${progress.testedAndExportedReason})`
              : ''}
          </span>
        </button>
      </div>

      <button
        type='button'
        data-testid='btn-dismiss-quickstart'
        className='layer-icon-btn'
        title='收起向导（随时可从顶部“向导”重新打开）'
        onClick={onDismiss}
      >
        <X size={13} />
      </button>
    </div>
  );
}
