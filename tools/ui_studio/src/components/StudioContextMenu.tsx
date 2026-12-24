import { useEffect } from 'react';
import { useI18n } from '../i18n/index.ts';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ClipboardPaste,
  Component as ComponentIcon,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FolderPlus,
  FolderX,
  Lock,
  Trash2,
  Unlock,
} from 'lucide-react';

export interface ContextMenuState {
  x: number;
  y: number;
  targetPath: string;
}

interface StudioContextMenuProps {
  menu: ContextMenuState | null;
  isRootScreen: boolean;
  canUngroup: boolean;
  canExtractTemplate: boolean;
  hasClipboard: boolean;
  isLocked: boolean;
  isHidden: boolean;
  onClose: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onStartRename: () => void;
  onToggleLock: () => void;
  onToggleHidden: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onExtractTemplate: () => void;
  onDelete: () => void;
}

export function StudioContextMenu({
  menu,
  isRootScreen,
  canUngroup,
  canExtractTemplate,
  hasClipboard,
  isLocked,
  isHidden,
  onClose,
  onGroup,
  onUngroup,
  onCopy,
  onPaste,
  onDuplicate,
  onStartRename,
  onToggleLock,
  onToggleHidden,
  onBringToFront,
  onSendToBack,
  onExtractTemplate,
  onDelete,
}: StudioContextMenuProps) {
  const { tr } = useI18n();
  useEffect(() => {
    if (!menu) return;
    const handleGlobalClose = () => onClose();
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handleGlobalClose);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('pointerdown', handleGlobalClose);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const clampedX = Math.min(menu.x, window.innerWidth - 228);
  const clampedY = Math.min(menu.y, window.innerHeight - 360);

  const run = (fn: () => void) => {
    fn();
    onClose();
  };

  return (
    <div
      data-testid='studio-context-menu'
      className='studio-context-menu'
      style={{ left: clampedX, top: clampedY }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type='button'
        data-testid='ctx-group'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onGroup)}
      >
        <span>
          <FolderPlus size={12} /> {tr('编组为容器', 'Group into Container')}
        </span>
        <kbd>Ctrl+G</kbd>
      </button>
      <button
        type='button'
        data-testid='ctx-ungroup'
        className='ctx-menu-item'
        disabled={!canUngroup}
        onClick={() => run(onUngroup)}
      >
        <span>
          <FolderX size={12} /> {tr('解散容器编组', 'Ungroup Container')}
        </span>
        <kbd>Ctrl+Shift+G</kbd>
      </button>

      <div className='ctx-menu-sep' />

      <button
        type='button'
        data-testid='ctx-copy'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onCopy)}
      >
        <span>
          <Copy size={12} /> {tr('复制节点', 'Copy Node')}
        </span>
        <kbd>Ctrl+C</kbd>
      </button>
      <button
        type='button'
        data-testid='ctx-paste'
        className='ctx-menu-item'
        disabled={!hasClipboard}
        onClick={() => run(onPaste)}
      >
        <span>
          <ClipboardPaste size={12} /> {tr('粘贴到当前容器', 'Paste into Container')}
        </span>
        <kbd>Ctrl+V</kbd>
      </button>
      <button
        type='button'
        data-testid='ctx-duplicate'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onDuplicate)}
      >
        <span>
          <Copy size={12} /> {tr('创建副本', 'Duplicate')}
        </span>
        <kbd>Ctrl+D</kbd>
      </button>

      <div className='ctx-menu-sep' />

      <button
        type='button'
        data-testid='ctx-rename'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onStartRename)}
      >
        <span>
          <Edit3 size={12} /> {tr('重命名节点 ID', 'Rename Node ID')}
        </span>
        <kbd>F2</kbd>
      </button>
      <button
        type='button'
        data-testid='ctx-toggle-lock'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onToggleLock)}
      >
        <span>
          {isLocked ? <Unlock size={12} /> : <Lock size={12} />}{' '}
          {isLocked ? tr('解锁图层', 'Unlock Layer') : tr('锁定图层', 'Lock Layer')}
        </span>
      </button>
      <button
        type='button'
        data-testid='ctx-toggle-hidden'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onToggleHidden)}
      >
        <span>
          {isHidden ? <Eye size={12} /> : <EyeOff size={12} />}{' '}
          {isHidden ? tr('显示节点', 'Show Node') : tr('隐藏节点', 'Hide Node')}
        </span>
      </button>

      <div className='ctx-menu-sep' />

      <button
        type='button'
        data-testid='ctx-bring-front'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onBringToFront)}
      >
        <span>
          <ArrowUpToLine size={12} /> {tr('移至顶层', 'Bring to Front')}
        </span>
        <kbd>]</kbd>
      </button>
      <button
        type='button'
        data-testid='ctx-send-back'
        className='ctx-menu-item'
        disabled={isRootScreen}
        onClick={() => run(onSendToBack)}
      >
        <span>
          <ArrowDownToLine size={12} /> {tr('移至底层', 'Send to Back')}
        </span>
        <kbd>[</kbd>
      </button>

      {canExtractTemplate && (
        <>
          <div className='ctx-menu-sep' />
          <button
            type='button'
            data-testid='ctx-extract-template'
            className='ctx-menu-item'
            onClick={() => run(onExtractTemplate)}
          >
            <span style={{ color: '#d8b4fe' }}>
              <ComponentIcon size={12} /> {tr('抽离为组件模板', 'Extract Component')}
            </span>
          </button>
        </>
      )}

      <div className='ctx-menu-sep' />

      <button
        type='button'
        data-testid='ctx-delete'
        className='ctx-menu-item danger'
        disabled={isRootScreen}
        onClick={() => run(onDelete)}
      >
        <span>
          <Trash2 size={12} /> {tr('删除节点', 'Delete Node')}
        </span>
        <kbd>Del</kbd>
      </button>
    </div>
  );
}
