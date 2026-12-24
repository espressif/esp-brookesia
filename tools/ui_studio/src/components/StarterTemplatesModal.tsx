import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  FolderOpen,
  Monitor,
  Package,
  Plus,
  Sparkles,
  Watch,
} from 'lucide-react';
import { useI18n } from '../i18n/index.ts';
import { sanitizeArchiveSlug } from '../ir/package-archive.ts';
import { STARTER_TEMPLATES, type StarterTemplatePreset } from '../ir/starter-templates.ts';

export interface NewProjectSaveLocation {
  parentDir: string;
  folderName: string;
  projectName?: string;
}

interface StarterTemplatesModalProps {
  open: boolean;
  onClose: () => void;
  initialIntent?: 'default' | 'guided' | 'blank';
  onSelectTemplate: (
    preset: StarterTemplatePreset,
    saveLocation?: NewProjectSaveLocation,
    options?: { guided?: boolean },
  ) => void;
  onCreateBlankCustom: (
    width: number,
    height: number,
    shape: 'rect' | 'circle',
    saveLocation?: NewProjectSaveLocation,
  ) => void;
  hasBackup: boolean;
  backupProjectName?: string;
  onRestoreBackup: () => void;
  localFsAvailable?: boolean;
  defaultRootDir?: string;
  onPickDirectory?: (title: string) => Promise<string | null>;
  onOpenExistingDirectory?: () => void;
  onOpenExistingZip?: () => void;
}

export function StarterTemplatesModal({
  open,
  onClose,
  initialIntent = 'default',
  onSelectTemplate,
  onCreateBlankCustom,
  hasBackup,
  backupProjectName,
  onRestoreBackup,
  localFsAvailable = false,
  defaultRootDir = '',
  onPickDirectory,
  onOpenExistingDirectory,
  onOpenExistingZip,
}: StarterTemplatesModalProps) {
  const { tr } = useI18n();
  const [customW, setCustomW] = useState('480');
  const [customH, setCustomH] = useState('480');
  const [customShape, setCustomShape] = useState<'rect' | 'circle'>('rect');
  const [parentDir, setParentDir] = useState('');
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [dirError, setDirError] = useState('');

  useEffect(() => {
    if (open) setDirError('');
  }, [open]);

  if (!open) return null;

  const title = newProjectTitle.trim();
  const quickstartTemplate = STARTER_TEMPLATES.find((t) => t.id === 'blank_starter');
  const quickstartName =
    initialIntent === 'guided' ? 'my-first-brookesia-ui' : quickstartTemplate?.name;
  const folderFor = (name: string) => sanitizeArchiveSlug(name) || 'brookesia-ui-project';
  const sep = parentDir.includes('\\') ? '\\' : '/';
  const targetFor = (name: string) =>
    `${parentDir.trim().replace(/[\\/]+$/, '')}${sep}${folderFor(name)}`;

  const buildSaveLocation = (fallbackName: string): NewProjectSaveLocation | undefined => {
    if (!localFsAvailable) return undefined;
    const cleanParent = parentDir.trim();
    if (!cleanParent) {
      setDirError(
        tr(
          '请先选择新建工程的本地保存父目录（将自动在该目录下创建独立工程子目录）。',
          'Please choose a parent directory for the new project (a dedicated project subfolder will be created inside it).',
        ),
      );
      return undefined;
    }
    if (!/^(?:[A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(cleanParent)) {
      setDirError(
        tr(
          '请选择父目录或输入完整的绝对路径。',
          'Please choose a parent folder or enter a full absolute path.',
        ),
      );
      return undefined;
    }
    setDirError('');
    const displayTitle = title || fallbackName;
    if (
      !window.confirm(
        tr(
          `在此位置创建完整工程？\n${targetFor(displayTitle)}`,
          `Create full project at this location?\n${targetFor(displayTitle)}`,
        ),
      )
    )
      return undefined;
    return {
      parentDir: cleanParent,
      folderName: folderFor(displayTitle),
      projectName: displayTitle,
    };
  };

  const previewName =
    title || (initialIntent === 'blank' || initialIntent === 'guided' ? quickstartName : '');
  const previewPath = parentDir.trim() && previewName ? targetFor(previewName) : '';

  return (
    <div className='modal-backdrop' data-testid='starter-templates-modal' onClick={onClose}>
      <div className='modal-card starter-modal-card' onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong style={{ fontSize: 15 }}>
              {tr('新建工程或打开已有项目', 'New Project or Open Existing')}
            </strong>
            <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>
              {tr(
                '从空白画布新建，或直接打开本地完整工程 / Figma · AI 导出的 Brookesia JSON。正式工程以本地目录为准，浏览器缓存仅作崩溃恢复备份。',
                'Start from a blank canvas or open an existing local project / Brookesia JSON exported from Figma or AI. Local folders are the source of truth; browser storage is only a crash-recovery backup.',
              )}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {hasBackup && (
              <button
                type='button'
                data-testid='btn-restore-backup'
                className='studio-btn'
                onClick={() => {
                  onRestoreBackup();
                  onClose();
                }}
              >
                {tr('↩ 恢复备份', '↩ Restore Backup')}
                {backupProjectName ? ` (${backupProjectName})` : ''}
              </button>
            )}
            <button type='button' className='studio-btn' onClick={onClose}>
              {tr('关闭', 'Close')}
            </button>
          </div>
        </div>

        {/* Equal-weight Entry 1: Open existing local project or Figma/AI Brookesia JSON */}
        {(onOpenExistingDirectory || onOpenExistingZip) && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid rgba(56, 189, 248, 0.28)',
              background: 'rgba(56, 189, 248, 0.07)',
            }}
          >
            <div style={{ minWidth: 220, flex: 1 }}>
              <strong style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                {tr(
                  '打开已有工程 / Figma · AI 生成的 Brookesia JSON',
                  'Open Existing Project / Figma & AI Brookesia JSON',
                )}
              </strong>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                {tr('完整工程目录（', 'Full project folders (')}
                <code>runtime/</code> + <code>studio.meta.json</code>
                {tr(
                  '）打开后直接绑定本地工作区；纯 ',
                  ') bind directly to the local workspace; plain ',
                )}
                <code>root.json</code>
                {tr(
                  ' Runtime 目录仅只读导入，不会自动覆盖源目录。',
                  ' Runtime folders open read-only and will not overwrite source files.',
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onOpenExistingDirectory && (
                <button
                  type='button'
                  data-testid='btn-starter-open-dir'
                  className='studio-btn active'
                  onClick={() => {
                    onClose();
                    onOpenExistingDirectory();
                  }}
                >
                  <FolderOpen size={12} /> {tr('打开本地目录', 'Open Local Folder')}
                </button>
              )}
              {onOpenExistingZip && (
                <button
                  type='button'
                  data-testid='btn-starter-open-zip'
                  className='studio-btn'
                  onClick={() => {
                    onClose();
                    onOpenExistingZip();
                  }}
                >
                  <Package size={12} /> {tr('导入 .zip 工程包', 'Import .zip Archive')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Required local save location + automatic subfolder creation for new projects */}
        {localFsAvailable && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 11px',
              borderRadius: 8,
              border: dirError
                ? '1px solid rgba(248, 113, 113, 0.6)'
                : '1px solid rgba(52, 211, 153, 0.3)',
              background: 'rgba(16, 185, 129, 0.06)',
              fontSize: 11.5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                {tr(
                  '新建工程本地保存位置（必填，自动创建工程子目录）',
                  'Local Save Location for New Project (required; creates a project subfolder)',
                )}
              </strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <input
                type='text'
                data-testid='input-new-project-name'
                className='prop-input'
                style={{ width: 170, fontSize: 11.5 }}
                placeholder={tr('工程名称（留空用模板名）', 'Project name (defaults to template)')}
                value={newProjectTitle}
                onChange={(e) => setNewProjectTitle(e.target.value)}
              />
              <input
                type='text'
                data-testid='input-new-project-dir'
                className='prop-input'
                style={{ flex: 1, minWidth: 200, fontFamily: 'Consolas, monospace', fontSize: 11 }}
                placeholder={
                  defaultRootDir
                    ? tr(`例如 ${defaultRootDir}`, `e.g. ${defaultRootDir}`)
                    : tr('输入或选择工程保存父目录', 'Enter or pick parent directory')
                }
                value={parentDir}
                onChange={(e) => {
                  setParentDir(e.target.value);
                  if (dirError) setDirError('');
                }}
              />
              {onPickDirectory && (
                <button
                  type='button'
                  data-testid='btn-pick-new-project-dir'
                  className='studio-btn'
                  onClick={() => {
                    void onPickDirectory(
                      tr('选择新建工程的保存父目录', 'Select Parent Directory for New Project'),
                    ).then((picked) => {
                      if (picked) {
                        setParentDir(picked);
                        setDirError('');
                      }
                    });
                  }}
                >
                  <FolderOpen size={12} /> {tr('选择父目录', 'Choose Folder')}
                </button>
              )}
            </div>
            {previewPath && (
              <div
                style={{
                  fontSize: 10.5,
                  color: 'var(--text-secondary)',
                  fontFamily: 'Consolas, monospace',
                }}
              >
                {tr(
                  `将新建完整工程目录：${previewPath}（含 runtime/ 与 studio.meta.json）`,
                  `Will create full project folder: ${previewPath} (with runtime/ and studio.meta.json)`,
                )}
              </div>
            )}
            {(initialIntent === 'guided' || initialIntent === 'blank') && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
                <button
                  type='button'
                  data-testid='btn-confirm-quickstart-create'
                  className='studio-btn active'
                  onClick={() => {
                    if (!quickstartTemplate || !quickstartName) return;
                    const saveLoc = buildSaveLocation(quickstartName);
                    if (!saveLoc) return;
                    onSelectTemplate(quickstartTemplate, saveLoc, {
                      guided: initialIntent === 'guided',
                    });
                    onClose();
                  }}
                >
                  <Plus size={12} />{' '}
                  {initialIntent === 'guided'
                    ? tr(
                        '确认保存位置并开始：跟着做第一个界面',
                        'Confirm Location & Start Guided First UI',
                      )
                    : tr('确认保存位置并创建空白工程', 'Confirm Location & Create Blank Project')}
                </button>
              </div>
            )}
            {dirError && <div style={{ fontSize: 11, color: '#f87171' }}>{dirError}</div>}
          </div>
        )}

        <div className='starter-grid'>
          {STARTER_TEMPLATES.map((tpl) => {
            const isCircle = tpl.id === 'smart_watch';
            const isWide =
              tpl.id === 'desktop_hub' ||
              tpl.id === 'smart_home_launcher' ||
              tpl.id === 'smart_home_launcher_s31';
            return (
              <button
                key={tpl.id}
                type='button'
                data-testid={`starter-card-${tpl.id}`}
                className='starter-card'
                onClick={() => {
                  const saveLoc = buildSaveLocation(tpl.name);
                  if (localFsAvailable && !saveLoc) return;
                  onSelectTemplate(tpl, saveLoc);
                  onClose();
                }}
              >
                <div className='starter-card-head'>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {isCircle ? (
                      <Watch size={15} color='#38bdf8' />
                    ) : isWide ? (
                      <Monitor size={15} color='#34d399' />
                    ) : tpl.id === 'blank_starter' ? (
                      <Circle size={15} color='#fbbf24' />
                    ) : (
                      <Sparkles size={15} color='#a855f7' />
                    )}
                    <strong style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                      {tpl.name}
                    </strong>
                  </span>
                  <span className='starter-badge'>{tpl.badge}</span>
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--accent-primary)',
                    fontFamily: 'Consolas, monospace',
                  }}
                >
                  {tpl.resolutionLabel}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  {tpl.description}
                </div>
                <div className='starter-tags'>
                  {tpl.highlights.map((h) => (
                    <span key={h} className='starter-tag'>
                      <CheckCircle2 size={10} color='#34d399' /> {h}
                    </span>
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        <div className='starter-custom-box'>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 12 }}>
              {tr('或新建指定分辨率的空白工程：', 'Or create a blank project with custom resolution:')}
            </strong>
            <input
              type='number'
              min={120}
              max={2048}
              className='prop-input'
              style={{ width: 76 }}
              value={customW}
              onChange={(e) => setCustomW(e.target.value)}
              aria-label={tr('自定义工程宽度', 'Custom project width')}
            />
            <span style={{ fontSize: 12, color: '#94a3b8' }}>×</span>
            <input
              type='number'
              min={120}
              max={2048}
              className='prop-input'
              style={{ width: 76 }}
              value={customH}
              onChange={(e) => setCustomH(e.target.value)}
              aria-label={tr('自定义工程高度', 'Custom project height')}
            />
            <select
              className='prop-select'
              style={{ width: 92 }}
              value={customShape}
              onChange={(e) => setCustomShape(e.target.value as 'rect' | 'circle')}
              aria-label={tr('自定义屏幕形状', 'Custom screen shape')}
            >
              <option value='rect'>{tr('方屏', 'Rect')}</option>
              <option value='circle'>{tr('圆屏', 'Circle')}</option>
            </select>
            <button
              type='button'
              data-testid='btn-create-custom-blank'
              className='studio-btn active'
              onClick={() => {
                const w = Math.max(120, Math.min(2048, Number(customW) || 480));
                const h = Math.max(120, Math.min(2048, Number(customH) || 480));
                const saveLoc = buildSaveLocation(`blank-${w}x${h}`);
                if (localFsAvailable && !saveLoc) return;
                onCreateBlankCustom(w, h, customShape, saveLoc);
                onClose();
              }}
            >
              <Plus size={12} /> {tr('立即创建空白工程', 'Create Blank Project')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
