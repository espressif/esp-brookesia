import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../browser-clipboard.ts';
import { tr, useI18n } from '../i18n/index.ts';
import {
  getLocalProjectInfoViaServer,
  revealLocalProjectViaServer,
  type LocalProjectInfo,
} from '../ir/local-directory-workspace.ts';

export function formatWorkspaceSavedAt(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return tr('尚未保存', 'Not saved yet');
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return tr('尚未保存', 'Not saved yet');
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

type LocationAction = 'reveal' | 'copy' | 'pick' | 'save';
type LocationActionState = {
  pending: boolean;
  feedback?: { kind: 'success' | 'error'; message: string };
};

interface ProjectLocationDialogProps {
  open: boolean;
  projectName: string;
  workspaceGeneration: number;
  dirPath?: string;
  runtimeSource: string | null;
  savedAt: number;
  saveStatus: 'saved' | 'saving' | 'error';
  localFsAvailable: boolean;
  savePath: string;
  notice: { kind: 'success' | 'error' | 'info'; message: string } | null;
  onSavePathChange: (value: string) => void;
  onPickDirectory: (canCommit: () => boolean) => Promise<string | null>;
  onSave: () => Promise<void>;
  onExportBackup: () => void;
  onClose: () => void;
}

export function ProjectLocationDialog(props: ProjectLocationDialogProps) {
  const { tr } = useI18n();
  const { open, dirPath, savedAt, workspaceGeneration } = props;
  const [info, setInfo] = useState<LocalProjectInfo | null>(null);
  const [infoError, setInfoError] = useState('');
  const [actions, setActions] = useState<Partial<Record<LocationAction, LocationActionState>>>({});
  const actionGeneration = useRef(0);
  const actionSequences = useRef<Record<LocationAction, number>>({
    reveal: 0,
    copy: 0,
    pick: 0,
    save: 0,
  });
  const pathElement = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setInfo(null);
    setInfoError('');
    if (open && dirPath) {
      void getLocalProjectInfoViaServer(dirPath).then(
        (result) => {
          if (active) setInfo(result);
        },
        (error: unknown) => {
          if (active) setInfoError(error instanceof Error ? error.message : String(error));
        },
      );
    }
    return () => {
      active = false;
    };
  }, [open, dirPath, savedAt, workspaceGeneration]);

  useEffect(() => {
    actionGeneration.current += 1;
    setActions({});
    return () => {
      actionGeneration.current += 1;
    };
  }, [open, dirPath, workspaceGeneration]);

  if (!open) return null;

  async function runAction(
    kind: LocationAction,
    action: (isCurrent: () => boolean) => Promise<void>,
    message?: string,
  ) {
    const generation = actionGeneration.current;
    const sequence = ++actionSequences.current[kind];
    const isCurrent = () =>
      generation === actionGeneration.current && sequence === actionSequences.current[kind];
    setActions((previous) => ({ ...previous, [kind]: { pending: true } }));
    try {
      await action(isCurrent);
      if (isCurrent())
        setActions((previous) => ({
          ...previous,
          [kind]: {
            pending: false,
            ...(message ? { feedback: { kind: 'success' as const, message } } : {}),
          },
        }));
    } catch (error) {
      if (isCurrent())
        setActions((previous) => ({
          ...previous,
          [kind]: {
            pending: false,
            feedback: {
              kind: 'error',
              message: error instanceof Error ? error.message : String(error),
            },
          },
        }));
    }
  }

  async function copyProjectPath(path: string, isCurrent: () => boolean) {
    const copied = await copyTextToClipboard(path, isCurrent);
    if (!isCurrent()) return;
    if (!copied) {
      const selection = window.getSelection();
      if (selection && pathElement.current) {
        pathElement.current.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(pathElement.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      throw new Error(
        tr(
          '无法自动复制，已选中保存路径，请按 Ctrl+C 或 Cmd+C 复制。',
          'Could not copy automatically. The path is selected — press Ctrl+C or Cmd+C to copy.',
        ),
      );
    }
  }

  const feedback = Object.entries(actions).flatMap(([kind, state]) =>
    state?.feedback ? [{ action: kind, ...state.feedback }] : [],
  );
  const saving = actions.pick?.pending || actions.save?.pending;

  return (
    <div className='modal-backdrop' onClick={props.onClose}>
      <div
        className='modal-card project-location-card'
        data-testid='project-location-dialog'
        role='dialog'
        aria-label={tr('工程保存位置', 'Project Save Location')}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') props.onClose();
        }}
      >
        <div className='project-location-heading'>
          <strong>{tr('工程保存位置', 'Project Save Location')}</strong>
          <button type='button' className='studio-btn' onClick={props.onClose}>
            {tr('关闭', 'Close')}
          </button>
        </div>
        <div>{props.projectName}</div>
        {dirPath ? (
          <>
            <div
              ref={pathElement}
              tabIndex={-1}
              className='project-location-path'
              data-testid='project-location-path'
            >
              {dirPath}
            </div>
            <div>
              {props.saveStatus === 'saving'
                ? tr('正在保存修改…', 'Saving changes...')
                : props.saveStatus === 'error'
                  ? tr(
                      '自动保存失败，请先导出备份，再检查目录。',
                      'Auto-save failed. Export a backup first, then check the directory.',
                    )
                  : tr('修改会自动保存到此目录。', 'Changes are automatically saved to this directory.')}
            </div>
            <div data-testid='project-location-saved-at'>
              {tr('最后保存：', 'Last saved: ')}
              {formatWorkspaceSavedAt(savedAt)}
            </div>
            <div className='project-location-actions'>
              <button
                type='button'
                className='studio-btn'
                data-testid='btn-reveal-project-directory'
                disabled={actions.reveal?.pending}
                aria-busy={Boolean(actions.reveal?.pending)}
                onClick={() =>
                  void runAction(
                    'reveal',
                    () => revealLocalProjectViaServer(dirPath),
                    tr('已请求系统打开文件夹。', 'Requested the system to open the folder.'),
                  )
                }
              >
                {actions.reveal?.pending
                  ? tr('正在打开…', 'Opening...')
                  : tr('打开文件夹', 'Open Folder')}
              </button>
              <button
                type='button'
                className='studio-btn active'
                data-testid='btn-copy-project-path'
                disabled={actions.copy?.pending}
                aria-busy={Boolean(actions.copy?.pending)}
                onClick={() =>
                  void runAction(
                    'copy',
                    (isCurrent) => copyProjectPath(dirPath, isCurrent),
                    tr('已复制保存路径。', 'Save path copied.'),
                  )
                }
              >
                {actions.copy?.pending
                  ? tr('正在复制…', 'Copying...')
                  : tr('复制路径', 'Copy Path')}
              </button>
            </div>
            <div className='project-location-files'>
              <strong>
                {tr('工程文件', 'Project Files')}
                {info ? tr(`（${info.files.length}）`, ` (${info.files.length})`) : ''}
              </strong>
              {infoError ? (
                <p role='alert' className='metric-err'>
                  {tr('无法读取文件列表：', 'Failed to read file list: ')}
                  {infoError}
                </p>
              ) : !info ? (
                <p>{tr('正在读取文件列表…', 'Loading file list...')}</p>
              ) : (
                <ul data-testid='project-location-files'>
                  {info.files.map((file) => (
                    <li key={file.path}>
                      <code>{file.path}</code>
                      <span>{file.size.toLocaleString()} B</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <>
            <p>
              {props.runtimeSource
                ? tr(
                    '当前内容以只读方式打开。保存为本地完整工程后即可编辑。',
                    'Opened in read-only mode. Save as a full local project to edit.',
                  )
                : props.saveStatus === 'error'
                  ? tr(
                      '当前工程未关联本地目录，浏览器备份保存失败。请立即保存到本地或导出备份。',
                      'This project is not linked to a local directory, and browser backup failed. Save locally or export a backup now.',
                    )
                  : tr(
                      '当前工程未关联本地目录，修改仅保存在浏览器中。',
                      'This project is not linked to a local directory; changes are only stored in the browser.',
                    )}
            </p>
            {props.localFsAvailable ? (
              <>
                <label htmlFor='project-save-directory'>
                  {tr('选择本地保存位置', 'Choose Local Save Directory')}
                </label>
                <div className='project-location-actions'>
                  <input
                    id='project-save-directory'
                    data-testid='input-project-save-directory'
                    className='prop-input'
                    placeholder={tr(
                      '选择文件夹或输入完整目录路径',
                      'Choose a folder or enter full directory path',
                    )}
                    value={props.savePath}
                    onChange={(event) => {
                      actionSequences.current.pick += 1;
                      setActions((previous) => ({ ...previous, pick: { pending: false } }));
                      props.onSavePathChange(event.target.value);
                    }}
                  />
                  <button
                    type='button'
                    className='studio-btn'
                    disabled={saving}
                    onClick={() =>
                      void runAction('pick', async (isCurrent) => {
                        const chosen = await props.onPickDirectory(isCurrent);
                        if (chosen && isCurrent()) props.onSavePathChange(chosen);
                      })
                    }
                  >
                    {tr('选择目录', 'Choose Folder')}
                  </button>
                </div>
                <button
                  type='button'
                  className='studio-btn active'
                  data-testid='btn-save-project-directory'
                  disabled={saving || !props.savePath.trim()}
                  onClick={() => void runAction('save', props.onSave)}
                >
                  {tr('保存完整工程并自动保存后续修改', 'Save Full Project & Enable Auto-Save')}
                </button>
              </>
            ) : (
              <p>
                {tr(
                  '当前连接不支持直接写入本地目录，请导出完整工程 ZIP 保存。',
                  'Direct local folder writing is unavailable in this session. Export a full project ZIP to save.',
                )}
              </p>
            )}
          </>
        )}
        {(feedback.length > 0 || props.notice) && (
          <div data-testid='project-location-feedback'>
            {feedback.map((item) => (
              <div
                key={item.action}
                data-testid={`project-location-feedback-${item.action}`}
                role={item.kind === 'error' ? 'alert' : 'status'}
                className={item.kind === 'error' ? 'metric-err' : 'metric-ok'}
              >
                {item.message}
              </div>
            ))}
            {feedback.length === 0 && props.notice && (
              <div
                role={props.notice.kind === 'error' ? 'alert' : 'status'}
                className={
                  props.notice.kind === 'error'
                    ? 'metric-err'
                    : props.notice.kind === 'success'
                      ? 'metric-ok'
                      : undefined
                }
              >
                {props.notice.message}
              </div>
            )}
          </div>
        )}
        <div className='project-location-actions'>
          <button type='button' className='studio-btn' onClick={props.onExportBackup}>
            {tr('导出工程备份…', 'Export Project Backup...')}
          </button>
        </div>
      </div>
    </div>
  );
}
