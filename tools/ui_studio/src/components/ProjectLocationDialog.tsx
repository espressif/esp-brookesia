import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../browser-clipboard.ts';
import {
  getLocalProjectInfoViaServer,
  revealLocalProjectViaServer,
  type LocalProjectInfo,
} from '../ir/local-directory-workspace.ts';

export function formatWorkspaceSavedAt(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '尚未保存';
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '尚未保存';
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
      throw new Error('无法自动复制，已选中保存路径，请按 Ctrl+C 或 Cmd+C 复制。');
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
        aria-label='工程保存位置'
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') props.onClose();
        }}
      >
        <div className='project-location-heading'>
          <strong>工程保存位置</strong>
          <button type='button' className='studio-btn' onClick={props.onClose}>
            关闭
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
                ? '正在保存修改…'
                : props.saveStatus === 'error'
                  ? '自动保存失败，请先导出备份，再检查目录。'
                  : '修改会自动保存到此目录。'}
            </div>
            <div data-testid='project-location-saved-at'>
              最后保存：{formatWorkspaceSavedAt(savedAt)}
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
                    '已请求系统打开文件夹。',
                  )
                }
              >
                {actions.reveal?.pending ? '正在打开…' : '打开文件夹'}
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
                    '已复制保存路径。',
                  )
                }
              >
                {actions.copy?.pending ? '正在复制…' : '复制路径'}
              </button>
            </div>
            <div className='project-location-files'>
              <strong>工程文件{info ? `（${info.files.length}）` : ''}</strong>
              {infoError ? (
                <p role='alert' className='metric-err'>
                  无法读取文件列表：{infoError}
                </p>
              ) : !info ? (
                <p>正在读取文件列表…</p>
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
                ? '当前内容以只读方式打开。保存为本地完整工程后即可编辑。'
                : props.saveStatus === 'error'
                  ? '当前工程未关联本地目录，浏览器备份保存失败。请立即保存到本地或导出备份。'
                  : '当前工程未关联本地目录，修改仅保存在浏览器中。'}
            </p>
            {props.localFsAvailable ? (
              <>
                <label htmlFor='project-save-directory'>选择本地保存位置</label>
                <div className='project-location-actions'>
                  <input
                    id='project-save-directory'
                    data-testid='input-project-save-directory'
                    className='prop-input'
                    placeholder='选择文件夹或输入完整目录路径'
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
                    选择目录
                  </button>
                </div>
                <button
                  type='button'
                  className='studio-btn active'
                  data-testid='btn-save-project-directory'
                  disabled={saving || !props.savePath.trim()}
                  onClick={() => void runAction('save', props.onSave)}
                >
                  保存完整工程并自动保存后续修改
                </button>
              </>
            ) : (
              <p>当前连接不支持直接写入本地目录，请导出完整工程 ZIP 保存。</p>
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
            导出工程备份…
          </button>
        </div>
      </div>
    </div>
  );
}
