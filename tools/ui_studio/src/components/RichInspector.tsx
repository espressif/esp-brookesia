import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Component as ComponentIcon,
  Palette,
  RotateCcw,
  Unlink,
  Upload,
  Zap,
} from 'lucide-react';
import {
  type AlignmentKind,
  assertObjectPatchPreservesReferences,
  hasFontGlyphMismatch,
  type InteractionCompletenessReport,
  mergeObjectPatch,
  type OverflowFrameInfo,
  type OverflowRepairOption,
  patchStyleObject,
  type StudioConstantToken,
  type StudioTemplateCatalogItem,
  type StudioTreeItem,
  type TemplateMasterPatch,
  type ValidationDiagnostic,
} from '../ir/bundle-ops.ts';
import type {
  JsonUiImageEntry,
  JsonUiNode,
  JsonUiScreenAsset,
  JsonUiStyle,
  StudioSidecarMeta,
  WasmResolvedFrame,
} from '../ir/types.ts';

type StyleTargetScope =
  | 'normal'
  | 'state:pressed'
  | 'state:checked'
  | 'state:disabled'
  | 'state:focused'
  | 'part:indicator'
  | 'part:knob';

const STYLE_SCOPES: Array<{ id: StyleTargetScope; label: string }> = [
  { id: 'normal', label: '默认' },
  { id: 'state:pressed', label: '按下' },
  { id: 'state:checked', label: '选中' },
  { id: 'state:disabled', label: '禁用' },
  { id: 'state:focused', label: '聚焦' },
  { id: 'part:indicator', label: '指示条' },
  { id: 'part:knob', label: '滑块钮' },
];

const PLACEMENT_ALIGNS = [
  'topLeft',
  'topMid',
  'topRight',
  'leftMid',
  'center',
  'rightMid',
  'bottomLeft',
  'bottomMid',
  'bottomRight',
];

function isValidScalarInput(raw: string, allowEmpty = false): boolean {
  const s = raw.trim();
  if (!s) return allowEmpty;
  if (s === 'match' || s === 'wrap') return true;
  if (/^\$\{[^}]+\}$/.test(s)) return true;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return true;
  if (/^-?\d+(?:\.\d+)?(dp|sp|px|%)$/i.test(s)) return true;
  return false;
}

function isValidColorInput(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  return /^#[0-9a-fA-F]{6}$/.test(s) || /^\$\{[^}]+\}$/.test(s);
}

/**
 * Buffered input wrapper so character-by-character typing (both human and browser automation)
 * never loses cursor focus or emits incomplete intermediate tokens like "200d" or "#38B" to WASM.
 */
function BufferedInput({
  testId,
  value,
  placeholder,
  title,
  className = 'prop-input',
  validate,
  debounceMs = 180,
  onCommit,
}: {
  testId?: string;
  value: string;
  placeholder?: string;
  title?: string;
  className?: string;
  validate?: (val: string) => boolean;
  debounceMs?: number;
  onCommit: (next: string, sessionId?: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const prevValueRef = useRef(value);
  const lastCommittedRef = useRef(value);
  const focusedRef = useRef(false);
  const focusSessionRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const latestCommitRef = useRef(onCommit);
  latestCommitRef.current = onCommit;

  if (!focusedRef.current && value !== prevValueRef.current) {
    prevValueRef.current = value;
    lastCommittedRef.current = value;
    setDraft(value);
  }

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const commitNow = (raw: string) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!validate || validate(raw)) {
      if (raw !== lastCommittedRef.current) {
        lastCommittedRef.current = raw;
        prevValueRef.current = raw;
        latestCommitRef.current(raw, focusSessionRef.current);
      }
      return true;
    }
    return false;
  };

  return (
    <input
      data-testid={testId}
      className={className}
      placeholder={placeholder}
      title={title}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
        focusSessionRef.current += 1;
      }}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        // Avoid committing a cleared empty string mid-typing before the user finishes entering a new value
        if (next === '' && lastCommittedRef.current !== '') {
          return;
        }
        if (validate && !validate(next)) {
          return;
        }
        const sessionAtChange = focusSessionRef.current;
        if (debounceMs > 0) {
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            if (next !== lastCommittedRef.current) {
              lastCommittedRef.current = next;
              prevValueRef.current = next;
              latestCommitRef.current(next, sessionAtChange);
            }
          }, debounceMs);
        } else if (next !== lastCommittedRef.current) {
          lastCommittedRef.current = next;
          prevValueRef.current = next;
          latestCommitRef.current(next, sessionAtChange);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitNow(draft);
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          setDraft(value);
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        if (!commitNow(draft)) {
          setDraft(value);
        }
      }}
    />
  );
}

function ColorTokenInput({
  testId,
  value,
  placeholder,
  colorTokens,
  defaultThemeToken,
  onChange,
}: {
  testId?: string;
  value: string;
  placeholder?: string;
  colorTokens: StudioConstantToken[];
  defaultThemeToken?: string;
  onChange: (next: string, coalesceSuffix?: string) => void;
}) {
  const trimmed = value.trim();
  const isThemeRef = trimmed.startsWith('${constant.colors.') || trimmed.startsWith('${color.');
  const isManualHex = /^#[0-9a-fA-F]{6}$/.test(trimmed);
  const matchingResetToken = defaultThemeToken
    ? colorTokens.find((t) => t.ref === defaultThemeToken)?.ref
    : undefined;

  // Resolve color token value for the native color picker preview
  const resolvedHex = (() => {
    if (isManualHex) return trimmed;
    const hit = colorTokens.find((t) => t.ref === trimmed);
    if (hit && /^#[0-9a-fA-F]{6}$/.test(String(hit.value))) return String(hit.value);
    return '#1e293b';
  })();

  const themeTokenShortName = isThemeRef
    ? trimmed.replace(/^\$\{(?:constant\.colors|color)\./, '').replace(/\}$/, '')
    : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <div className='color-field-row'>
        <input
          type='color'
          aria-label={testId ? `${testId}-picker` : 'color-picker'}
          className='color-picker-chip'
          value={resolvedHex}
          onChange={(e) => onChange(e.target.value.toUpperCase(), 'picker')}
        />
        <BufferedInput
          testId={testId}
          placeholder={placeholder ?? '#RRGGBB 或 ${constant.*}'}
          value={value}
          validate={isValidColorInput}
          onCommit={(next, sessionId) =>
            onChange(next, sessionId !== undefined ? `input:${sessionId}` : undefined)
          }
        />
        {colorTokens.length > 0 && (
          <select
            aria-label='Color token preset'
            className='mini-pill-btn'
            style={{ width: 22, padding: 0, textAlign: 'center' }}
            value=''
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
            title='选择工程颜色 Token'
          >
            <option value=''>T</option>
            {colorTokens.map((t) => (
              <option key={t.ref} value={t.ref}>
                {t.keyPath} ({String(t.value)})
              </option>
            ))}
          </select>
        )}
      </div>
      {(isThemeRef || isManualHex) && (
        <div className='color-source-row' data-testid={testId ? `${testId}-source` : undefined}>
          {isThemeRef ? (
            <span className='color-source-badge is-theme'>
              跟随主题{themeTokenShortName ? ` · ${themeTokenShortName}` : ''}
            </span>
          ) : (
            <>
              <span className='color-source-badge is-manual'>手动覆盖</span>
              {matchingResetToken && (
                <button
                  type='button'
                  data-testid={testId ? `${testId}-follow-theme` : undefined}
                  className='color-reset-theme-btn'
                  title={`恢复为语义主题引用 ${matchingResetToken}`}
                  onClick={() => onChange(matchingResetToken)}
                >
                  恢复跟随主题
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface RichInspectorProps {
  selectedPaths: string[];
  primarySelectedPath: string;
  screenRootPath: string;
  selectedTreeItem: StudioTreeItem | null;
  primarySelectedFrame: WasmResolvedFrame | null;
  selectedParentFrame: WasmResolvedFrame | null;
  templates: StudioTemplateCatalogItem[];
  templateUsageCounts: Map<string, number>;
  images: JsonUiImageEntry[];
  colorTokens: StudioConstantToken[];
  styleRefs: string[];
  diagnostics: ValidationDiagnostic[];
  completeness: InteractionCompletenessReport;
  onCleanupOrphanedFlows: () => void;
  kernelError: string;
  overflowFrames: OverflowFrameInfo[];
  overflowRepairsByPath: Map<string, OverflowRepairOption[]>;
  onPreviewRepairBox: (box: { x: number; y: number; width: number; height: number } | null) => void;
  onApplyOverflowRepair: (ov: OverflowFrameInfo, option: OverflowRepairOption) => void;
  canvasResolution: { width: number; height: number };
  onSelectNodeLocation: (screenId: string, nodePath: string) => void;
  onRepairMissingConstant: (nodePath: string, badToken: string) => void;
  onRepairNodeFontToZh: (nodePath: string) => void;
  onRepairIncompatibleBindingField?: (nodePath: string, badFieldPath: string) => void;
  onRepairAotBindingTypeConflict?: (nodePath: string, fieldPath: string) => void;
  onBatchApplyColor: (prop: 'bgColor' | 'textColor' | 'borderColor', colorValue: string) => void;
  onGroupSelected?: () => void;
  onHighlightLayoutRegion?: (kind: 'padding' | 'gap' | null) => void;
  screens: Array<{ filePath: string; screen: JsonUiScreenAsset }>;
  sidecarMeta: StudioSidecarMeta;
  onWireNavigateToScreen: (widgetPath: string, targetScreenId: string) => void;
  onAlignGrid: (h: 'left' | 'centerX' | 'right', v: 'top' | 'centerY' | 'bottom') => void;
  onApplyPresetFeedback: (summary: string) => void;
  onMutateSelectedNode: (
    mutator: (node: JsonUiNode) => JsonUiNode,
    actionLabel?: string,
    coalesceKey?: string,
  ) => void;
  onFastSetBinding: (path: string, key: string, val: string) => void;
  onConvertLayoutMode: (
    targetPath: string,
    nextType: 'none' | 'flex' | 'grid',
    postMutator?: (node: JsonUiNode) => JsonUiNode,
    actionLabel?: string,
  ) => void;
  onAlignSelected: (kind: AlignmentKind) => void;
  onExtractTemplate: (path: string) => void;
  onUpdateTemplateOverride: (
    instancePath: string,
    relPath: string,
    patch: Record<string, unknown>,
    actionLabel?: string,
    coalesceKey?: string,
  ) => void;
  onInspectorEditError: (message: string) => void;
  onResetTemplateOverride: (instancePath: string, relPath?: string) => void;
  onPushOverridesToTemplate: (instancePath: string) => void;
  onUpdateTemplateMaster?: (
    templateId: string,
    relPath: string,
    patch: TemplateMasterPatch,
  ) => void;
  onDetachTemplate: (instancePath: string) => void;
  onUploadImageAndBind: (file: File, targetPath: string) => void;
  onResetToBenchmark: () => void;
  rightTab: 'design' | 'interaction';
  onChangeRightTab: (tab: 'design' | 'interaction') => void;
  interactionPanel: ReactNode;
}

export function RichInspector({
  selectedPaths,
  primarySelectedPath,
  screenRootPath,
  selectedTreeItem,
  primarySelectedFrame,
  selectedParentFrame,
  templates,
  templateUsageCounts,
  images,
  colorTokens,
  styleRefs,
  diagnostics,
  completeness,
  onCleanupOrphanedFlows,
  kernelError,
  overflowFrames,
  overflowRepairsByPath,
  onPreviewRepairBox,
  onApplyOverflowRepair,
  canvasResolution,
  onSelectNodeLocation,
  onRepairMissingConstant,
  onRepairNodeFontToZh,
  onRepairIncompatibleBindingField,
  onRepairAotBindingTypeConflict,
  onBatchApplyColor,
  onGroupSelected,
  onHighlightLayoutRegion,
  screens,
  sidecarMeta,
  onWireNavigateToScreen,
  onAlignGrid,
  onApplyPresetFeedback,
  onMutateSelectedNode,
  onFastSetBinding,
  onConvertLayoutMode,
  onAlignSelected,
  onExtractTemplate,
  onUpdateTemplateOverride,
  onInspectorEditError,
  onResetTemplateOverride,
  onPushOverridesToTemplate,
  onUpdateTemplateMaster,
  onDetachTemplate,
  onUploadImageAndBind,
  onResetToBenchmark,
  rightTab,
  onChangeRightTab,
  interactionPanel,
}: RichInspectorProps) {
  const [inspectorMode, setInspectorMode] = useState<'basic' | 'pro'>('basic');
  const [styleScope, setStyleScope] = useState<StyleTargetScope>('normal');
  const [showSpacingDetails, setShowSpacingDetails] = useState(false);
  const [showUnderlyingParams, setShowUnderlyingParams] = useState(false);
  const [templateEditScope, setTemplateEditScope] = useState<'instance' | 'master'>('instance');
  useEffect(() => {
    setTemplateEditScope('instance');
  }, [primarySelectedPath]);
  const [batchColorDraft, setBatchColorDraft] = useState<string>(
    () => colorTokens[0]?.ref ?? '#38BDF8',
  );
  useEffect(() => {
    if (
      batchColorDraft.startsWith('${constant.') &&
      colorTokens.length > 0 &&
      !colorTokens.some((t) => t.ref === batchColorDraft)
    ) {
      setBatchColorDraft(colorTokens[0].ref);
    }
  }, [batchColorDraft, colorTokens]);
  const [btnNavTarget, setBtnNavTarget] = useState<string>('');
  const imageUploadRef = useRef<HTMLInputElement | null>(null);
  const isPro = inspectorMode === 'pro';
  const showEngineeringSections = isPro || showUnderlyingParams;
  const effectiveScope: StyleTargetScope = isPro ? styleScope : 'normal';
  const effectiveBtnNavTarget =
    screens.find((s) => s.screen.id === btnNavTarget)?.screen.id ??
    screens.find((s) => `/${s.screen.id}` !== screenRootPath)?.screen.id ??
    screens[0]?.screen.id ??
    '';

  const selectedNode = selectedTreeItem?.node ?? null;
  const isRoot = primarySelectedPath === screenRootPath;
  const isTemplateRef = selectedNode?.type === 'templateRef';
  const matchedTemplate = isTemplateRef
    ? (templates.find((t) => t.id === selectedNode.templateId) ?? null)
    : null;

  // Effective node view (for templateRef, merge template root with overrides['.'])
  const rootOverride = isTemplateRef
    ? ((selectedNode.overrides?.['.'] ?? selectedNode.overrides?.[''] ?? {}) as Partial<JsonUiNode>)
    : {};
  const effectiveNode: JsonUiNode | null = selectedNode
    ? isTemplateRef && matchedTemplate
      ? {
          ...matchedTemplate.asset.node,
          ...rootOverride,
          id: selectedNode.id,
          placement:
            typeof rootOverride.placement === 'string' ||
            typeof matchedTemplate.asset.node.placement === 'string'
              ? typeof rootOverride.placement === 'string'
                ? rootOverride.placement
                : matchedTemplate.asset.node.placement
              : { ...matchedTemplate.asset.node.placement, ...rootOverride.placement },
          style: {
            ...matchedTemplate.asset.node.style,
            ...rootOverride.style,
          },
          stateStyles: {
            ...matchedTemplate.asset.node.stateStyles,
            ...rootOverride.stateStyles,
          },
          partStyles: (() => {
            const baseParts = matchedTemplate.asset.node.partStyles ?? {};
            const ovParts = rootOverride.partStyles ?? {};
            const mergedParts: NonNullable<JsonUiNode['partStyles']> = { ...baseParts };
            for (const [pKey, ovPart] of Object.entries(ovParts)) {
              const basePart = baseParts[pKey];
              mergedParts[pKey] = {
                ...basePart,
                ...ovPart,
                style: { ...basePart?.style, ...ovPart?.style },
                stateStyles: { ...basePart?.stateStyles, ...ovPart?.stateStyles },
              };
            }
            return mergedParts;
          })(),
        }
      : selectedNode
    : null;

  const canAlign =
    !isRoot &&
    selectedPaths.length >= 1 &&
    (selectedParentFrame?.layoutType === 'none' || selectedPaths.length > 1);

  // Resolve current style object based on selected scope (Normal / State / Part)
  const readActiveStyle = (): JsonUiStyle => {
    if (!effectiveNode) return {};
    if (effectiveScope === 'normal') return effectiveNode.style ?? {};
    if (effectiveScope.startsWith('state:')) {
      const stateName = effectiveScope.slice('state:'.length);
      return effectiveNode.stateStyles?.[stateName] ?? {};
    }
    const partName = effectiveScope.slice('part:'.length);
    const partEntry = effectiveNode.partStyles?.[partName];
    return partEntry?.style ?? (partEntry as unknown as JsonUiStyle) ?? {};
  };

  const describeStylePatchLabel = (nodeId: string, patch: Partial<JsonUiStyle>): string => {
    const keys = Object.keys(patch).filter((k) => patch[k as keyof JsonUiStyle] !== undefined);
    const map: Record<string, string> = {
      bgColor: '背景色',
      bgGradientColor: '渐变色',
      bgGradientDirection: '渐变方向',
      borderColor: '边框色',
      borderWidth: '边框宽',
      radius: '圆角',
      opacity: '透明度',
      padding: '内边距',
      paddingTop: '上边距',
      paddingRight: '右边距',
      paddingBottom: '下边距',
      paddingLeft: '左边距',
      font: '字体',
      fontSize: '字号',
      textColor: '文字颜色',
      textAlign: '文字对齐',
      arcColor: '圆弧颜色',
      arcGradientColor: '圆弧渐变色',
      arcWidth: '圆弧线宽',
      lineColor: '折线颜色',
      lineWidth: '折线线宽',
      shadowColor: '阴影颜色',
      shadowWidth: '阴影宽度',
      clipCorner: '圆角裁切',
    };
    if (keys.length === 1) {
      return `修改 ${nodeId} ${map[keys[0]] ?? keys[0]}`;
    }
    if (keys.length > 0 && keys[0] in map) {
      return `修改 ${nodeId} ${map[keys[0]]}`;
    }
    return `修改 ${nodeId} 外观样式`;
  };

  const patchActiveStyle = (patch: Partial<JsonUiStyle>, coalesceSuffix?: string) => {
    if (!selectedNode) return;
    const nodeId = selectedNode.id || selectedNode.type;
    const actionLabel = describeStylePatchLabel(nodeId, patch);
    const coalesceKey = coalesceSuffix
      ? `style:${primarySelectedPath}:${effectiveScope}:${Object.keys(patch).join(',')}:${coalesceSuffix}`
      : undefined;

    if (isTemplateRef) {
      try {
        if (effectiveScope === 'normal') {
          onUpdateTemplateOverride(
            primarySelectedPath,
            '.',
            {
              style: patchStyleObject(rootOverride.style, patch),
            },
            actionLabel,
            coalesceKey,
          );
        } else if (effectiveScope.startsWith('state:')) {
          const stateName = effectiveScope.slice('state:'.length);
          assertObjectPatchPreservesReferences(rootOverride, {
            stateStyles: { [stateName]: patch },
          });
          onUpdateTemplateOverride(
            primarySelectedPath,
            '.',
            {
              stateStyles: {
                [stateName]: patchStyleObject(rootOverride.stateStyles?.[stateName], patch),
              },
            },
            actionLabel,
            coalesceKey,
          );
        } else {
          const partName = effectiveScope.slice('part:'.length);
          assertObjectPatchPreservesReferences(rootOverride, {
            partStyles: { [partName]: { style: patch } },
          });
          const existingOverridePart = rootOverride.partStyles?.[partName];
          onUpdateTemplateOverride(
            primarySelectedPath,
            '.',
            {
              partStyles: {
                [partName]: {
                  ...existingOverridePart,
                  style: patchStyleObject(existingOverridePart?.style, patch),
                },
              },
            },
            actionLabel,
            coalesceKey,
          );
        }
      } catch (error) {
        onInspectorEditError(error instanceof Error ? error.message : String(error));
      }
      return;
    }

    onMutateSelectedNode(
      (n) => {
        if (effectiveScope === 'normal') {
          return { ...n, style: patchStyleObject(n.style, patch) };
        }
        if (effectiveScope.startsWith('state:')) {
          const stateName = effectiveScope.slice('state:'.length);
          assertObjectPatchPreservesReferences(n, { stateStyles: { [stateName]: patch } });
          return {
            ...n,
            stateStyles: {
              ...n.stateStyles,
              [stateName]: patchStyleObject(n.stateStyles?.[stateName], patch),
            },
          };
        }
        const partName = effectiveScope.slice('part:'.length);
        assertObjectPatchPreservesReferences(n, { partStyles: { [partName]: { style: patch } } });
        const prevPart = n.partStyles?.[partName];
        const prevStyle = prevPart?.style ?? (prevPart as unknown as JsonUiStyle | undefined);
        return {
          ...n,
          partStyles: {
            ...n.partStyles,
            [partName]: {
              ...(prevPart?.stateStyles ? { stateStyles: prevPart.stateStyles } : {}),
              style: patchStyleObject(prevStyle, patch),
            },
          },
        };
      },
      actionLabel,
      coalesceKey,
    );
  };

  const patchPlacement = (
    patch: Partial<NonNullable<JsonUiNode['placement']>>,
    coalesceSuffix?: string,
  ) => {
    if (!selectedNode) return;
    const label = `调整 ${selectedNode.id || selectedNode.type} 位置尺寸`;
    const coalesceKey = coalesceSuffix
      ? `placement:${primarySelectedPath}:${Object.keys(patch).join(',')}:${coalesceSuffix}`
      : undefined;
    if (isTemplateRef) {
      try {
        const placement = mergeObjectPatch(effectiveNode?.placement, patch, 'placement');
        onUpdateTemplateOverride(primarySelectedPath, '.', { placement }, label, coalesceKey);
      } catch (error) {
        onInspectorEditError(error instanceof Error ? error.message : String(error));
      }
    } else {
      onMutateSelectedNode(
        (n) => ({
          ...n,
          placement: mergeObjectPatch(n.placement, patch, 'placement'),
        }),
        label,
        coalesceKey,
      );
    }
  };

  const activeStyle = readActiveStyle();
  const effectiveType = effectiveNode?.type ?? selectedNode?.type ?? 'container';

  return (
    <aside className='side-panel right'>
      <div className='right-mode-tabs'>
        <button
          type='button'
          data-testid='right-tab-design'
          className={`left-mode-tab ${rightTab === 'design' ? 'active' : ''}`}
          onClick={() => onChangeRightTab('design')}
        >
          <Palette size={12} /> 设计样式
        </button>
        <button
          type='button'
          data-testid='right-tab-interaction'
          className={`left-mode-tab ${rightTab === 'interaction' ? 'active' : ''}`}
          onClick={() => onChangeRightTab('interaction')}
        >
          <Zap size={12} /> 交互·动画·绑定
        </button>
      </div>

      <div className='panel-section-header'>
        <span>{rightTab === 'design' ? '属性与样式' : '交互 · 动画 · 绑定'}</span>
        {rightTab === 'design' ? (
          <div className='segmented-pill-track'>
            <button
              type='button'
              data-testid='inspector-mode-basic'
              className={`segmented-pill-item ${!isPro ? 'active' : ''}`}
              onClick={() => setInspectorMode('basic')}
              title='基础属性：围绕任务与常用外观，清爽少干扰'
            >
              基础
            </button>
            <button
              type='button'
              data-testid='inspector-mode-pro'
              className={`segmented-pill-item ${isPro ? 'active' : ''}`}
              onClick={() => setInspectorMode('pro')}
              title='专业模式：直接展开全部 LVGL 状态样式、布局与路径详情'
            >
              专业
            </button>
          </div>
        ) : (
          selectedNode && (
            <span className={`layer-type-tag ${isTemplateRef ? 'purple' : ''}`}>
              {isTemplateRef ? `◇ ${selectedNode.templateId}` : selectedNode.type}
            </span>
          )
        )}
      </div>

      {rightTab === 'interaction' ? (
        interactionPanel
      ) : (
        <div className='inspector-scroll'>
          {selectedPaths.length > 1 &&
            (() => {
              const memberMeta = selectedPaths
                .filter((p) => p !== screenRootPath)
                .map((p) => {
                  const segs = p.split('/').filter(Boolean);
                  return {
                    path: p,
                    id: segs[segs.length - 1] ?? p,
                    parentPath: `/${segs.slice(0, -1).join('/')}`,
                  };
                });
              const uniqueParents = new Set(memberMeta.map((m) => m.parentPath));
              const canGroupCleanly = memberMeta.length >= 2 && uniqueParents.size === 1;
              return (
                <div className='inspector-group' data-testid='batch-color-panel'>
                  <div className='inspector-group-title'>
                    <span>多选操作（已选 {memberMeta.length} 个控件）</span>
                    {onGroupSelected && (
                      <button
                        type='button'
                        data-testid='btn-inspector-group-selected'
                        className={`mini-pill-btn ${canGroupCleanly ? 'active' : ''}`}
                        disabled={!canGroupCleanly}
                        onClick={onGroupSelected}
                        title={
                          canGroupCleanly
                            ? '将下方高亮的同级成员编组到一个新容器中 (Ctrl+G)'
                            : '仅同一父容器下的同级控件可直接编组'
                        }
                      >
                        编组 (Ctrl+G)
                      </button>
                    )}
                  </div>
                  <div
                    data-testid='multi-select-members-preview'
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 4,
                      marginBottom: 6,
                      fontSize: 10.5,
                    }}
                  >
                    {memberMeta.map((m) => (
                      <span
                        key={m.path}
                        style={{
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: 'rgba(56, 189, 248, 0.14)',
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          fontFamily: 'Consolas, monospace',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {m.id}
                      </span>
                    ))}
                    {uniqueParents.size > 1 && (
                      <div style={{ width: '100%', color: 'var(--accent-amber)', marginTop: 2 }}>
                        ⚠ 当前选区跨越了 {uniqueParents.size}{' '}
                        个不同父容器，仅同级控件可直接编组；图层树中 Shift+点击可连续全选区间成员。
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <ColorTokenInput
                      testId='batch-color-token-input'
                      value={batchColorDraft}
                      colorTokens={colorTokens}
                      onChange={(val) => setBatchColorDraft(val)}
                    />
                    <div className='mini-pill-group' style={{ flexWrap: 'wrap' }}>
                      <button
                        type='button'
                        data-testid='btn-batch-apply-bg'
                        className='mini-pill-btn active'
                        onClick={() => onBatchApplyColor('bgColor', batchColorDraft)}
                      >
                        统一背景色
                      </button>
                      <button
                        type='button'
                        data-testid='btn-batch-apply-text'
                        className='mini-pill-btn'
                        onClick={() => onBatchApplyColor('textColor', batchColorDraft)}
                      >
                        统一文字色
                      </button>
                      <button
                        type='button'
                        data-testid='btn-batch-apply-border'
                        className='mini-pill-btn'
                        onClick={() => onBatchApplyColor('borderColor', batchColorDraft)}
                      >
                        统一边框色
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

          {selectedNode && effectiveNode ? (
            <>
              {/* Task-Oriented Quick Layout Actions (Primary in Basic Mode) */}
              {!isPro && (
                <div className='inspector-group' data-testid='basic-task-actions'>
                  <div className='inspector-group-title'>
                    <span>常用排版任务</span>
                    <div className='mini-pill-group'>
                      {!isRoot && !isTemplateRef && (
                        <button
                          type='button'
                          data-testid='btn-basic-extract-template'
                          className='mini-pill-btn purple'
                          onClick={() => onExtractTemplate(primarySelectedPath)}
                          title='抽离为可复用组件模板，多页共享统一样式'
                        >
                          <ComponentIcon size={10} /> 存为复用组件
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-muted)',
                      marginBottom: 6,
                      lineHeight: 1.4,
                    }}
                  >
                    {isRoot
                      ? `当前作用对象：整页容器 /${selectedNode.id}（调整页内直接子控件排布）`
                      : effectiveType === 'container'
                        ? `当前作用对象：容器 ${selectedNode.id}（上方改自身大小位置，下方改内部子控件）`
                        : `当前作用对象：子控件 ${selectedNode.id}（父容器：${selectedParentFrame?.layoutType === 'flex' ? '自动排队' : selectedParentFrame?.layoutType === 'grid' ? '网格' : '自由布局'}）`}
                  </div>
                  <div className='task-chip-grid'>
                    {!isRoot && (
                      <>
                        <button
                          type='button'
                          data-testid='task-fill-row'
                          className='mini-pill-btn'
                          title='让当前控件横向铺满父容器整行 (width: match)'
                          onClick={() => {
                            const inFree = selectedParentFrame?.layoutType === 'none';
                            const inFlexRow =
                              selectedParentFrame?.layoutType === 'flex' &&
                              (selectedParentFrame.flexFlow === 'row' ||
                                selectedParentFrame.flexFlow === 'rowWrap');
                            patchPlacement({
                              width: 'match',
                              ...(inFree ? { x: '0dp' } : {}),
                              ...(inFlexRow ? { flexGrow: 1 } : {}),
                            });
                            onApplyPresetFeedback(
                              `已将 ${selectedNode.id} 铺满这一行 (width: match)`,
                            );
                          }}
                        >
                          铺满这一行
                        </button>
                        <button
                          type='button'
                          data-testid='task-center-x'
                          className='mini-pill-btn'
                          title='在父容器中水平居中'
                          onClick={() => {
                            if (selectedParentFrame?.layoutType === 'none') {
                              onAlignSelected('centerX');
                            } else {
                              patchPlacement({ alignSelf: 'center' });
                            }
                            onApplyPresetFeedback(`已将 ${selectedNode.id} 水平居中`);
                          }}
                        >
                          水平居中
                        </button>
                        <button
                          type='button'
                          data-testid='task-center-both'
                          className='mini-pill-btn'
                          disabled={!canAlign}
                          title='同时水平和垂直居中贴合父容器'
                          onClick={() => onAlignGrid('centerX', 'centerY')}
                        >
                          居中摆放
                        </button>
                        <button
                          type='button'
                          data-testid='task-wrap-content'
                          className='mini-pill-btn'
                          title='宽高随文字/子元素内容自动收缩 (wrap)'
                          onClick={() => {
                            patchPlacement({ width: 'wrap', height: 'wrap' });
                            onApplyPresetFeedback(`已将 ${selectedNode.id} 设为自适应内容尺寸`);
                          }}
                        >
                          自适应内容
                        </button>
                      </>
                    )}

                    {!isTemplateRef &&
                      (effectiveType === 'container' || effectiveType === 'viewScreen') &&
                      (() => {
                        const directChildren = selectedNode.children ?? [];
                        const childPreview = directChildren
                          .slice(0, 5)
                          .map((c) => c.id || c.type)
                          .join('、');
                        const moreCount = Math.max(0, directChildren.length - 5);
                        return (
                          <div
                            data-testid='layout-impact-preview'
                            style={{
                              width: '100%',
                              fontSize: 10.5,
                              color: 'var(--text-muted)',
                              margin: '2px 0 4px',
                              lineHeight: 1.4,
                            }}
                          >
                            调整容器排版将作用于内部 <strong>{directChildren.length}</strong>{' '}
                            个直接子控件
                            {directChildren.length > 0
                              ? `（${childPreview}${moreCount > 0 ? ` 等共 ${directChildren.length} 项` : ''}）`
                              : '（当前为空容器）'}
                          </div>
                        );
                      })()}

                    {!isTemplateRef &&
                      (effectiveType === 'container' || effectiveType === 'viewScreen') && (
                        <>
                          <button
                            type='button'
                            data-testid='task-flex-row'
                            className='mini-pill-btn'
                            title='让容器内子控件横向等距排开 (flex row + spaceBetween)'
                            onClick={() => {
                              onConvertLayoutMode(
                                primarySelectedPath,
                                'flex',
                                (n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      type: 'flex',
                                      flexFlow: 'row',
                                      mainAlign: 'spaceBetween',
                                      crossAlign: 'center',
                                      gap: n.layout?.gap || '10dp',
                                    },
                                    'layout',
                                  ),
                                }),
                                `设置 ${selectedNode.id} 横向等距排开`,
                              );
                              onApplyPresetFeedback(`已将 ${selectedNode.id} 设为「横向等距排开」`);
                            }}
                          >
                            横向等距排开
                          </button>
                          <button
                            type='button'
                            data-testid='task-flex-col'
                            className='mini-pill-btn'
                            title='让容器内子控件竖向依次排开 (flex column)'
                            onClick={() => {
                              onConvertLayoutMode(
                                primarySelectedPath,
                                'flex',
                                (n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      type: 'flex',
                                      flexFlow: 'column',
                                      mainAlign: 'start',
                                      crossAlign: 'stretch',
                                      gap: n.layout?.gap || '10dp',
                                    },
                                    'layout',
                                  ),
                                }),
                                `设置 ${selectedNode.id} 纵向依次排开`,
                              );
                              onApplyPresetFeedback(`已将 ${selectedNode.id} 设为「纵向依次排开」`);
                            }}
                          >
                            纵向依次排开
                          </button>
                          <button
                            type='button'
                            data-testid='task-children-center'
                            className='mini-pill-btn'
                            title='让容器内所有子控件居中排布'
                            onClick={() => {
                              onMutateSelectedNode(
                                (n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      type: n.layout?.type === 'grid' ? 'grid' : 'flex',
                                      flexFlow: n.layout?.flexFlow ?? 'column',
                                      mainAlign: 'center',
                                      crossAlign: 'center',
                                      gap: n.layout?.gap || '8dp',
                                    },
                                    'layout',
                                  ),
                                }),
                                `设置 ${selectedNode.id} 子控件居中`,
                              );
                              onApplyPresetFeedback(`已将 ${selectedNode.id} 子控件设为居中`);
                            }}
                          >
                            子控件居中
                          </button>
                          <button
                            type='button'
                            data-testid='task-free-layout'
                            className='mini-pill-btn'
                            title='切换为自由画布，可在任意位置拖拽摆放子控件'
                            onClick={() => onConvertLayoutMode(primarySelectedPath, 'none')}
                          >
                            自由拖拽摆放
                          </button>
                          <button
                            type='button'
                            data-testid='task-preset-control-row'
                            className='mini-pill-btn'
                            title='设备控制行：左标题 + 右开关/按钮，横向两端对齐居中'
                            onClick={() => {
                              onConvertLayoutMode(
                                primarySelectedPath,
                                'flex',
                                (n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      type: 'flex',
                                      flexFlow: 'row',
                                      mainAlign: 'spaceBetween',
                                      crossAlign: 'center',
                                      gap: '10dp',
                                    },
                                    'layout',
                                  ),
                                  style: patchStyleObject(n.style, {
                                    padding: n.style?.padding || '12dp',
                                  }),
                                }),
                                `套用「设备控制行」排版到 ${selectedNode.id}`,
                              );
                              onApplyPresetFeedback(
                                `已将 ${selectedNode.id} 设为「设备控制行」（左字右控、两端对齐）`,
                              );
                            }}
                          >
                            设备控制行
                          </button>
                          <button
                            type='button'
                            data-testid='task-preset-two-col-grid'
                            className='mini-pill-btn'
                            title='两列卡片网格：子卡片自动平分两列，不挤成一团'
                            onClick={() => {
                              onConvertLayoutMode(
                                primarySelectedPath,
                                'grid',
                                (n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      type: 'grid',
                                      gridTemplateColumns: ['match', 'match'],
                                      gridTemplateRows: ['wrap'],
                                      gap: '12dp',
                                    },
                                    'layout',
                                  ),
                                }),
                                `套用「两列卡片网格」排版到 ${selectedNode.id}`,
                              );
                              onApplyPresetFeedback(
                                `已将 ${selectedNode.id} 设为「两列卡片网格」(2 列等宽)`,
                              );
                            }}
                          >
                            两列卡片网格
                          </button>
                        </>
                      )}
                  </div>
                </div>
              )}

              {/* Screen mountMode selector (Pro mode or when underlying params expanded) */}
              {isRoot && showEngineeringSections && (
                <div className='inspector-group'>
                  <div className='inspector-group-title'>
                    <span>页面内存策略 (mountMode)</span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>
                      {canvasResolution.width}×{canvasResolution.height}
                    </span>
                  </div>
                  <div className='mini-pill-group'>
                    <button
                      type='button'
                      data-testid='btn-mountmode-eager'
                      className={`mini-pill-btn ${(selectedNode.mountMode ?? 'eager') === 'eager' ? 'active' : ''}`}
                      title='页面随工程启动常驻内存并保留交互状态，适合高频切换首页'
                      onClick={() => {
                        onMutateSelectedNode(
                          (n) => ({ ...n, mountMode: 'eager' }),
                          `设置页面 /${selectedNode.id} 为常驻 (eager)`,
                        );
                        onApplyPresetFeedback('已将当前页面设为常驻 (eager)');
                      }}
                    >
                      常驻保留 (eager)
                    </button>
                    <button
                      type='button'
                      data-testid='btn-mountmode-dynamic'
                      className={`mini-pill-btn ${selectedNode.mountMode === 'dynamic' ? 'active' : ''}`}
                      title='切出此页时释放 LVGL 节点树以节省 RAM，适合设置页或二级弹窗'
                      onClick={() => {
                        onMutateSelectedNode(
                          (n) => ({ ...n, mountMode: 'dynamic' }),
                          `设置页面 /${selectedNode.id} 为按需加载 (dynamic)`,
                        );
                        onApplyPresetFeedback('已将当前页面设为按需加载 (dynamic)');
                      }}
                    >
                      按需创建 (dynamic)
                    </button>
                  </div>
                  <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 5, lineHeight: 1.4 }}>
                    {selectedNode.mountMode === 'dynamic'
                      ? '切出此页时释放 LVGL 节点树以节省 RAM，适合设置页或二级弹窗。'
                      : '页面随工程启动常驻内存并保留交互状态，适合高频切换首页。'}
                  </div>
                </div>
              )}

              {/* Direct content & presets for Buttons */}
              {!isTemplateRef &&
                selectedNode.type === 'button' &&
                (() => {
                  const lblIdx = (selectedNode.children ?? []).findIndex((c) => c.type === 'label');
                  const lblNode = lblIdx >= 0 ? selectedNode.children![lblIdx] : null;
                  return (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>
                        <span>按钮设置</span>
                        <button
                          type='button'
                          className='mini-pill-btn active'
                          onClick={() => onChangeRightTab('interaction')}
                        >
                          <Zap size={10} /> 更多交互 →
                        </button>
                      </div>
                      <div className='prop-grid'>
                        {lblNode && (
                          <>
                            <span className='prop-label'>按钮文案</span>
                            <BufferedInput
                              testId='inspector-button-label-text'
                              debounceMs={120}
                              value={lblNode.labelProps?.text ?? ''}
                              onCommit={(text, sessionId) => {
                                onMutateSelectedNode(
                                  (n) => {
                                    const children = [...(n.children ?? [])];
                                    const target = children[lblIdx];
                                    if (target) {
                                      children[lblIdx] = {
                                        ...target,
                                        labelProps: { ...target.labelProps, text },
                                      };
                                    }
                                    return { ...n, children };
                                  },
                                  `修改 ${selectedNode.id} 按钮文案`,
                                  sessionId !== undefined
                                    ? `btn-text:${primarySelectedPath}:${sessionId}`
                                    : undefined,
                                );
                              }}
                            />
                            {hasFontGlyphMismatch(
                              lblNode.labelProps?.text,
                              lblNode.style?.font,
                            ) && (
                              <div
                                className='diag-card warning'
                                data-testid='cjk-font-warning'
                                style={{ gridColumn: '1 / -1', margin: '2px 0' }}
                              >
                                <div style={{ marginBottom: 4 }}>
                                  ⚠ 按钮文案包含中文，但当前字体（
                                  {lblNode.style?.font || '默认英文字体'}）不含中文字形
                                </div>
                                <button
                                  type='button'
                                  data-testid='btn-fix-cjk-font'
                                  className='mini-pill-btn active'
                                  onClick={() => {
                                    onMutateSelectedNode((n) => {
                                      const children = [...(n.children ?? [])];
                                      const target = children[lblIdx];
                                      if (target) {
                                        children[lblIdx] = {
                                          ...target,
                                          style: patchStyleObject(target.style, {
                                            font: '${font.zh_CN}',
                                          }),
                                        };
                                      }
                                      return { ...n, children };
                                    }, `将 ${selectedNode.id} 字体切为中英混排 (Noto)`);
                                    onApplyPresetFeedback('已将按钮文字切换为中英混排 (Noto)');
                                  }}
                                >
                                  一键切换为中英混排 (Noto)
                                </button>
                              </div>
                            )}
                          </>
                        )}
                        <span className='prop-label'>外观预设</span>
                        <div className='mini-pill-group' style={{ flexWrap: 'wrap' }}>
                          {(
                            [
                              {
                                id: 'primary',
                                label: '主按钮',
                                bg: '#0284C7',
                                bd: '#38BDF8',
                                bw: '1dp',
                                txt: '#F8FAFC',
                              },
                              {
                                id: 'outline',
                                label: '描边',
                                bg: '#121B2B',
                                bd: '#38BDF8',
                                bw: '1dp',
                                txt: '#38BDF8',
                              },
                              {
                                id: 'ghost',
                                label: '透明',
                                bg: '',
                                bd: '',
                                bw: '0dp',
                                txt: '#E2E8F0',
                              },
                              {
                                id: 'danger',
                                label: '警示',
                                bg: '#DC2626',
                                bd: '#F87171',
                                bw: '1dp',
                                txt: '#FFFFFF',
                              },
                            ] as const
                          ).map((bp) => (
                            <button
                              key={bp.id}
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                onMutateSelectedNode((n) => {
                                  const nextStyle = patchStyleObject(n.style, {
                                    bgColor: bp.bg || undefined,
                                    borderColor: bp.bd || undefined,
                                    borderWidth: bp.bw,
                                  });
                                  const nextChildren = Array.isArray(n.children)
                                    ? n.children.map((ch) =>
                                        ch.type === 'label'
                                          ? {
                                              ...ch,
                                              style: patchStyleObject(ch.style, {
                                                textColor: bp.txt,
                                              }),
                                            }
                                          : ch,
                                      )
                                    : n.children;
                                  return { ...n, style: nextStyle, children: nextChildren };
                                });
                                onApplyPresetFeedback(`已将按钮切换为「${bp.label}」外观`);
                              }}
                            >
                              {bp.label}
                            </button>
                          ))}
                        </div>
                        <span className='prop-label'>触控尺寸</span>
                        <div className='mini-pill-group' style={{ flexWrap: 'wrap' }}>
                          {(
                            [
                              { label: '紧凑', w: '96dp', h: '34dp' },
                              { label: '标准', w: '132dp', h: '42dp' },
                              { label: '大触控', w: '180dp', h: '50dp' },
                              { label: '通栏', w: 'match', h: '44dp' },
                            ] as const
                          ).map((sz) => (
                            <button
                              key={sz.label}
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                patchPlacement({ width: sz.w, height: sz.h });
                                onApplyPresetFeedback(
                                  `已调整按钮为「${sz.label}」(${sz.w}×${sz.h})`,
                                );
                              }}
                            >
                              {sz.label}
                            </button>
                          ))}
                        </div>
                        {screens.length > 0 && (
                          <>
                            <span className='prop-label'>点击跳转</span>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <select
                                className='prop-select'
                                value={effectiveBtnNavTarget}
                                onChange={(e) => setBtnNavTarget(e.target.value)}
                              >
                                {screens.map(({ screen }) => {
                                  const alias = sidecarMeta.nodes[`/${screen.id}`]?.displayName;
                                  return (
                                    <option key={screen.id} value={screen.id}>
                                      {alias ? `${alias} (/${screen.id})` : `/${screen.id}`}
                                    </option>
                                  );
                                })}
                              </select>
                              <button
                                type='button'
                                className='mini-pill-btn active'
                                style={{ flexShrink: 0 }}
                                onClick={() => {
                                  if (effectiveBtnNavTarget) {
                                    onWireNavigateToScreen(
                                      primarySelectedPath,
                                      effectiveBtnNavTarget,
                                    );
                                    onApplyPresetFeedback(
                                      `已绑定点击跳转到 /${effectiveBtnNavTarget}`,
                                    );
                                  }
                                }}
                              >
                                绑定
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })()}

              {/* Alignment Quick Bar + 3x3 Matrix (Pro mode or underlying params expanded) */}
              {!isRoot && showEngineeringSections && (
                <div className='inspector-group'>
                  <div className='inspector-group-title'>
                    <span>快速对齐</span>
                    <span style={{ fontSize: 10, color: '#64748b' }}>
                      {selectedPaths.length > 1 ? '按选区外框' : '按父容器内框'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <div className='align-bar' style={{ flex: 1 }}>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='左对齐'
                        onClick={() => onAlignSelected('left')}
                      >
                        <AlignStartVertical size={13} />
                      </button>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='水平居中'
                        onClick={() => onAlignSelected('centerX')}
                      >
                        <AlignCenterVertical size={13} />
                      </button>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='右对齐'
                        onClick={() => onAlignSelected('right')}
                      >
                        <AlignEndVertical size={13} />
                      </button>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='顶对齐'
                        onClick={() => onAlignSelected('top')}
                      >
                        <AlignStartHorizontal size={13} />
                      </button>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='垂直居中'
                        onClick={() => onAlignSelected('centerY')}
                      >
                        <AlignCenterHorizontal size={13} />
                      </button>
                      <button
                        type='button'
                        className='align-btn'
                        disabled={!canAlign}
                        title='底对齐'
                        onClick={() => onAlignSelected('bottom')}
                      >
                        <AlignEndHorizontal size={13} />
                      </button>
                    </div>
                    <div className='align-dot-grid' title='九宫格一键贴合父容器/选区位置'>
                      {(['top', 'centerY', 'bottom'] as const).map((v) =>
                        (['left', 'centerX', 'right'] as const).map((h) => (
                          <button
                            key={`${v}-${h}`}
                            type='button'
                            data-testid={`align-grid-${v}-${h}`}
                            className='align-dot-btn'
                            disabled={!canAlign}
                            title={`对齐到 ${v === 'top' ? '上' : v === 'centerY' ? '中' : '下'}${h === 'left' ? '左' : h === 'centerX' ? '中' : '右'}`}
                            onClick={() => onAlignGrid(h, v)}
                          />
                        )),
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Identity & Component Extraction / Instance Actions (Pro Mode) */}
              {isPro && (
                <div className='inspector-group'>
                  <div className='inspector-group-title'>
                    <span>节点信息</span>
                    <div className='mini-pill-group'>
                      {!isRoot && !isTemplateRef && (
                        <button
                          type='button'
                          data-testid='btn-extract-template'
                          className='mini-pill-btn purple'
                          onClick={() => onExtractTemplate(primarySelectedPath)}
                          title='将此节点及子树抽离为可复用的组件模板'
                        >
                          <ComponentIcon size={10} /> 抽离为组件
                        </button>
                      )}
                      {!isRoot && !isTemplateRef && selectedNode.type !== 'button' && (
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => onChangeRightTab('interaction')}
                          title='为该控件添加点击事件、动画或数据绑定'
                        >
                          <Zap size={10} /> 交互
                        </button>
                      )}
                    </div>
                  </div>
                  <div className='prop-grid'>
                    <span className='prop-label'>路径</span>
                    <span
                      data-testid='inspector-path'
                      style={{
                        fontSize: 11,
                        wordBreak: 'break-all',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      {primarySelectedPath}
                    </span>
                    <span className='prop-label'>实测像素</span>
                    <span
                      data-testid='inspector-frame'
                      style={{ fontSize: 11, fontFamily: 'Consolas, monospace' }}
                    >
                      {primarySelectedFrame
                        ? `x:${primarySelectedFrame.x} y:${primarySelectedFrame.y} w:${primarySelectedFrame.width} h:${primarySelectedFrame.height}`
                        : 'unmounted'}
                    </span>
                    {selectedParentFrame && (
                      <>
                        <span className='prop-label'>父容器</span>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>
                          {selectedParentFrame.layoutType === 'flex'
                            ? `自动排队 (${selectedParentFrame.flexFlow === 'row' ? '横向' : '纵向'})`
                            : selectedParentFrame.layoutType === 'grid'
                              ? '网格布局'
                              : '自由定位'}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* TemplateRef Instance Overrides Editor */}
              {isTemplateRef &&
                matchedTemplate &&
                (() => {
                  const totalUsages = templateUsageCounts.get(matchedTemplate.id) ?? 1;
                  const hasSharedOverrides = Boolean(
                    selectedNode.overrides &&
                    Object.entries(selectedNode.overrides).some(([k, v]) => {
                      if (!v || typeof v !== 'object') return false;
                      const ignored =
                        k === '.' || k === ''
                          ? new Set(['placement', 'events', 'bindings', 'labelProps'])
                          : new Set(['events', 'bindings', 'labelProps']);
                      return Object.keys(v as Record<string, unknown>).some(
                        (fk) => !ignored.has(fk),
                      );
                    }),
                  );
                  return (
                    <div className='inspector-group' data-testid='template-overrides-panel'>
                      <div className='inspector-group-title'>
                        <span style={{ color: 'var(--text-purple)' }}>
                          ◇ 组件实例 ({matchedTemplate.id})
                        </span>
                        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          共 {totalUsages} 处
                        </span>
                      </div>
                      {onUpdateTemplateMaster && (
                        <div
                          className='mini-pill-group'
                          data-testid='template-edit-scope-toggle'
                          style={{ marginBottom: 8 }}
                        >
                          <button
                            type='button'
                            data-testid='btn-template-scope-instance'
                            className={`mini-pill-btn ${templateEditScope === 'instance' ? 'active' : ''}`}
                            style={{ flex: 1 }}
                            onClick={() => setTemplateEditScope('instance')}
                          >
                            仅改此副本
                          </button>
                          <button
                            type='button'
                            data-testid='btn-template-scope-master'
                            className={`mini-pill-btn ${templateEditScope === 'master' ? 'purple active' : 'purple'}`}
                            style={{ flex: 1 }}
                            onClick={() => setTemplateEditScope('master')}
                          >
                            改组件母版 (全部 {totalUsages} 处)
                          </button>
                        </div>
                      )}
                      {templateEditScope === 'master' && onUpdateTemplateMaster ? (
                        (() => {
                          const masterStyle = matchedTemplate.asset.node.style ?? {};
                          const masterLayout = matchedTemplate.asset.node.layout ?? {};
                          const masterPlacement = matchedTemplate.asset.node.placement ?? {};
                          const labelDescs = matchedTemplate.descendants.filter(
                            (d) => d.type === 'label',
                          );
                          return (
                            <div
                              data-testid='inspector-template-master-panel'
                              style={{
                                padding: '8px 9px',
                                borderRadius: 8,
                                background: 'rgba(168, 85, 247, 0.08)',
                                border: '1px solid rgba(168, 85, 247, 0.34)',
                                marginBottom: 8,
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 11,
                                  color: 'var(--text-purple)',
                                  marginBottom: 8,
                                  lineHeight: 1.45,
                                  fontWeight: 600,
                                }}
                              >
                                正在编辑母版源「{matchedTemplate.id}
                                」：尺寸、排版与外观修改会实时同步到全部 {totalUsages}{' '}
                                个实例，保留各实例自己的文案、位置与设备绑定。
                              </div>
                              <div className='prop-grid'>
                                <span className='prop-label'>宽 / 行高</span>
                                <div
                                  style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr 1fr',
                                    gap: 4,
                                  }}
                                >
                                  <BufferedInput
                                    testId='inspector-master-width'
                                    value={String(masterPlacement.width ?? '')}
                                    placeholder='宽 (match)'
                                    validate={(v) => isValidScalarInput(v, true)}
                                    onCommit={(val) =>
                                      onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                        placement: { width: val },
                                      })
                                    }
                                  />
                                  <BufferedInput
                                    testId='inspector-master-height'
                                    value={String(masterPlacement.height ?? '')}
                                    placeholder='行高 (56dp)'
                                    validate={(v) => isValidScalarInput(v, true)}
                                    onCommit={(val) =>
                                      onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                        placement: { height: val },
                                      })
                                    }
                                  />
                                </div>
                                <span className='prop-label'>内边距</span>
                                <BufferedInput
                                  testId='inspector-master-padding'
                                  value={String(masterStyle.padding ?? '')}
                                  placeholder='如 12dp'
                                  validate={(v) => isValidScalarInput(v, true)}
                                  onCommit={(val) =>
                                    onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                      style: { padding: val },
                                    })
                                  }
                                />
                                {(masterLayout.type === 'flex' || masterLayout.type === 'grid') && (
                                  <>
                                    <span className='prop-label'>子项间距</span>
                                    <BufferedInput
                                      testId='inspector-master-gap'
                                      value={String(masterLayout.gap ?? '')}
                                      placeholder='如 10dp'
                                      validate={(v) => isValidScalarInput(v, true)}
                                      onCommit={(val) =>
                                        onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                          layout: { gap: val },
                                        })
                                      }
                                    />
                                  </>
                                )}
                                {masterLayout.type === 'flex' && (
                                  <>
                                    <span className='prop-label'>内部对齐</span>
                                    <div
                                      style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr 1fr',
                                        gap: 4,
                                      }}
                                    >
                                      <select
                                        data-testid='inspector-master-main-align'
                                        className='prop-select'
                                        value={masterLayout.mainAlign ?? 'start'}
                                        onChange={(e) =>
                                          onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                            layout: {
                                              mainAlign: e.target.value as
                                                | 'start'
                                                | 'center'
                                                | 'end'
                                                | 'spaceBetween'
                                                | 'spaceAround'
                                                | 'spaceEvenly',
                                            },
                                          })
                                        }
                                        title='主轴对齐'
                                      >
                                        <option value='start'>靠前 (start)</option>
                                        <option value='center'>居中 (center)</option>
                                        <option value='end'>靠后 (end)</option>
                                        <option value='spaceBetween'>两端对齐</option>
                                        <option value='spaceAround'>均分留白</option>
                                      </select>
                                      <select
                                        data-testid='inspector-master-cross-align'
                                        className='prop-select'
                                        value={masterLayout.crossAlign ?? 'center'}
                                        onChange={(e) =>
                                          onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                            layout: {
                                              crossAlign: e.target.value as
                                                | 'start'
                                                | 'center'
                                                | 'end'
                                                | 'stretch',
                                            },
                                          })
                                        }
                                        title='交叉轴对齐'
                                      >
                                        <option value='center'>垂直居中</option>
                                        <option value='start'>顶部对齐</option>
                                        <option value='end'>底部对齐</option>
                                        <option value='stretch'>拉伸铺满</option>
                                      </select>
                                    </div>
                                  </>
                                )}
                                <span className='prop-label'>背景填充</span>
                                <ColorTokenInput
                                  testId='inspector-master-bg'
                                  value={masterStyle.bgColor ?? ''}
                                  colorTokens={colorTokens}
                                  defaultThemeToken='${constant.colors.surfaceCard}'
                                  onChange={(val) =>
                                    onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                      style: { bgColor: val },
                                    })
                                  }
                                />
                                <span className='prop-label'>边框颜色</span>
                                <ColorTokenInput
                                  testId='inspector-master-border'
                                  value={masterStyle.borderColor ?? ''}
                                  colorTokens={colorTokens}
                                  defaultThemeToken='${constant.colors.borderSubtle}'
                                  onChange={(val) =>
                                    onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                      style: { borderColor: val },
                                    })
                                  }
                                />
                                <span className='prop-label'>边宽 / 圆角</span>
                                <div
                                  style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr 1fr',
                                    gap: 4,
                                  }}
                                >
                                  <BufferedInput
                                    testId='inspector-master-border-width'
                                    value={String(masterStyle.borderWidth ?? '')}
                                    placeholder='边宽 1dp'
                                    validate={(v) => isValidScalarInput(v, true)}
                                    onCommit={(val) =>
                                      onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                        style: { borderWidth: val },
                                      })
                                    }
                                  />
                                  <BufferedInput
                                    testId='inspector-master-radius'
                                    value={String(masterStyle.radius ?? '')}
                                    placeholder='圆角 14dp'
                                    validate={(v) => isValidScalarInput(v, true)}
                                    onCommit={(val) =>
                                      onUpdateTemplateMaster(matchedTemplate.id, '.', {
                                        style: { radius: val },
                                      })
                                    }
                                  />
                                </div>
                                {labelDescs.map((ld) => (
                                  <Fragment key={ld.relativePath}>
                                    <span className='prop-label'>{ld.id} 色</span>
                                    <ColorTokenInput
                                      testId={`inspector-master-text-${ld.relativePath}`}
                                      value={ld.defaultNode.style?.textColor ?? ''}
                                      colorTokens={colorTokens}
                                      defaultThemeToken='${constant.colors.textPrimary}'
                                      onChange={(val) =>
                                        onUpdateTemplateMaster(
                                          matchedTemplate.id,
                                          ld.relativePath,
                                          { style: { textColor: val } },
                                        )
                                      }
                                    />
                                    <span className='prop-label'>{ld.id} 字号</span>
                                    <BufferedInput
                                      testId={`inspector-master-fontsize-${ld.relativePath}`}
                                      value={String(ld.defaultNode.style?.fontSize ?? 16)}
                                      placeholder='16'
                                      validate={(v) => /^\d+$/.test(v.trim())}
                                      onCommit={(val) => {
                                        const n = Number(val.trim());
                                        if (!Number.isFinite(n)) return;
                                        onUpdateTemplateMaster(
                                          matchedTemplate.id,
                                          ld.relativePath,
                                          {
                                            style: {
                                              fontSize: Math.max(8, Math.min(96, Math.round(n))),
                                            },
                                          },
                                        );
                                      }}
                                    />
                                  </Fragment>
                                ))}
                              </div>
                            </div>
                          );
                        })()
                      ) : (
                        <>
                          <div className='template-action-bar'>
                            {hasSharedOverrides && (
                              <button
                                type='button'
                                data-testid='btn-push-to-template'
                                className='mini-pill-btn active'
                                onClick={() => onPushOverridesToTemplate(primarySelectedPath)}
                                title={`将当前副本的样式修改同步回组件母版，批量更新全部 ${totalUsages} 个副本（保留各自坐标、文案、事件动作与设备绑定）`}
                              >
                                同步样式到全部副本
                              </button>
                            )}
                            <button
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => onResetTemplateOverride(primarySelectedPath)}
                              title='重置该实例的所有定制修改'
                            >
                              恢复默认
                            </button>
                            <button
                              type='button'
                              data-testid='btn-detach-template'
                              className='mini-pill-btn purple'
                              onClick={() => onDetachTemplate(primarySelectedPath)}
                              title='断开与组件母版的关联，转为普通独立节点'
                            >
                              <Unlink size={10} /> 转为独立节点
                            </button>
                          </div>
                          <div
                            style={{
                              fontSize: 11,
                              color: 'var(--text-purple-soft)',
                              marginBottom: 8,
                              lineHeight: 1.45,
                            }}
                          >
                            正在编辑复用组件「{matchedTemplate.id}
                            」的单个副本，下方修改仅作用于当前卡片；如需一次更新全部 {
                              totalUsages
                            }{' '}
                            个实例，请点上方「改组件母版」。
                          </div>

                          {matchedTemplate.descendants.length === 0 ? (
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              模板无子节点；下方 Placement 与 Style 修改将写入 overrides['.']。
                            </div>
                          ) : (
                            matchedTemplate.descendants.map((desc) => {
                              const ov = (selectedNode.overrides?.[desc.relativePath] ??
                                {}) as Partial<JsonUiNode>;
                              const hasOv = Boolean(selectedNode.overrides?.[desc.relativePath]);
                              const curText =
                                ov.labelProps?.text ?? desc.defaultNode.labelProps?.text;
                              const curTextColor =
                                ov.style?.textColor ?? desc.defaultNode.style?.textColor ?? '';

                              return (
                                <div key={desc.relativePath} className='override-card'>
                                  <div
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      marginBottom: 5,
                                    }}
                                  >
                                    <span
                                      style={{
                                        fontSize: 11,
                                        fontFamily: 'Consolas, monospace',
                                        color: 'var(--text-purple)',
                                      }}
                                    >
                                      {desc.relativePath}{' '}
                                      <span style={{ color: '#94a3b8' }}>({desc.type})</span>
                                    </span>
                                    {hasOv && (
                                      <button
                                        type='button'
                                        className='mini-pill-btn'
                                        onClick={() =>
                                          onResetTemplateOverride(
                                            primarySelectedPath,
                                            desc.relativePath,
                                          )
                                        }
                                      >
                                        恢复
                                      </button>
                                    )}
                                  </div>
                                  <div className='prop-grid'>
                                    {desc.type === 'label' && (
                                      <>
                                        <span className='prop-label'>text</span>
                                        <input
                                          data-testid={`override-text-${desc.relativePath}`}
                                          className='prop-input'
                                          value={curText ?? ''}
                                          onChange={(e) =>
                                            onUpdateTemplateOverride(
                                              primarySelectedPath,
                                              desc.relativePath,
                                              { labelProps: { text: e.target.value } },
                                            )
                                          }
                                        />
                                        <span className='prop-label'>textColor</span>
                                        <ColorTokenInput
                                          value={curTextColor}
                                          colorTokens={colorTokens}
                                          defaultThemeToken='${constant.colors.textPrimary}'
                                          onChange={(val, coalesceSuffix) =>
                                            onUpdateTemplateOverride(
                                              primarySelectedPath,
                                              desc.relativePath,
                                              { style: { textColor: val } },
                                              `修改 ${selectedNode.id}.${desc.id} 文字颜色`,
                                              coalesceSuffix
                                                ? `tpl:${primarySelectedPath}:${desc.relativePath}:textColor:${coalesceSuffix}`
                                                : undefined,
                                            )
                                          }
                                        />
                                      </>
                                    )}
                                    {desc.type !== 'label' && (
                                      <>
                                        <span className='prop-label'>bgColor</span>
                                        <ColorTokenInput
                                          value={
                                            ov.style?.bgColor ??
                                            desc.defaultNode.style?.bgColor ??
                                            ''
                                          }
                                          colorTokens={colorTokens}
                                          defaultThemeToken='${constant.colors.surfaceCard}'
                                          onChange={(val, coalesceSuffix) =>
                                            onUpdateTemplateOverride(
                                              primarySelectedPath,
                                              desc.relativePath,
                                              { style: { bgColor: val } },
                                              `修改 ${selectedNode.id}.${desc.id} 背景色`,
                                              coalesceSuffix
                                                ? `tpl:${primarySelectedPath}:${desc.relativePath}:bgColor:${coalesceSuffix}`
                                                : undefined,
                                            )
                                          }
                                        />
                                      </>
                                    )}
                                    {(desc.type === 'switch' ||
                                      desc.type === 'checkbox' ||
                                      desc.type === 'slider' ||
                                      desc.type === 'arc' ||
                                      desc.type === 'progressBar' ||
                                      desc.type === 'label') &&
                                      (() => {
                                        const bindField =
                                          desc.type === 'switch' || desc.type === 'checkbox'
                                            ? 'toggleProps.checked'
                                            : desc.type === 'slider' ||
                                                desc.type === 'arc' ||
                                                desc.type === 'progressBar'
                                              ? 'rangeProps.value'
                                              : 'labelProps.text';
                                        const curBindVal =
                                          ov.bindings?.[bindField] ??
                                          desc.defaultNode.bindings?.[bindField] ??
                                          '';
                                        return (
                                          <>
                                            <span className='prop-label'>绑定变量</span>
                                            <input
                                              data-testid={`override-binding-${desc.relativePath}`}
                                              className='prop-input'
                                              placeholder={`如 device_${desc.id}`}
                                              value={curBindVal}
                                              onChange={(e) => {
                                                const nextKey = e.target.value.trim();
                                                const nextBindings: Record<string, string> = {
                                                  ...ov.bindings,
                                                };
                                                if (nextKey) nextBindings[bindField] = nextKey;
                                                else delete nextBindings[bindField];
                                                onUpdateTemplateOverride(
                                                  primarySelectedPath,
                                                  desc.relativePath,
                                                  { bindings: nextBindings },
                                                  `修改 ${selectedNode.id}.${desc.id} 绑定变量`,
                                                );
                                              }}
                                            />
                                          </>
                                        );
                                      })()}
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </>
                      )}
                    </div>
                  );
                })()}

              {/* Typed Widget Props (Non-templateRef or root of template) */}
              {!isTemplateRef && (
                <>
                  {(selectedNode.type === 'label' || selectedNode.type === 'checkbox') && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>文本内容</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>显示文字</span>
                        <BufferedInput
                          testId='inspector-input-label-text'
                          debounceMs={120}
                          value={selectedNode.labelProps?.text ?? ''}
                          onCommit={(text, sessionId) =>
                            onMutateSelectedNode(
                              (n) => ({
                                ...n,
                                labelProps: { ...n.labelProps, text },
                              }),
                              `修改 ${selectedNode.id} 文字内容`,
                              sessionId !== undefined
                                ? `lbl-text:${primarySelectedPath}:${sessionId}`
                                : undefined,
                            )
                          }
                        />
                        {hasFontGlyphMismatch(
                          selectedNode.labelProps?.text,
                          selectedNode.style?.font,
                        ) && (
                          <div
                            className='diag-card warning'
                            data-testid='cjk-font-warning'
                            style={{ gridColumn: '1 / -1', margin: '2px 0' }}
                          >
                            <div style={{ marginBottom: 4 }}>
                              ⚠ 文本包含中文，但当前字体（
                              {selectedNode.style?.font || '默认英文字体'}
                              ）不含中文字形，可能无法显示
                            </div>
                            <button
                              type='button'
                              data-testid='btn-fix-cjk-font'
                              className='mini-pill-btn active'
                              onClick={() => {
                                patchActiveStyle({ font: '${font.zh_CN}' });
                                onApplyPresetFeedback(
                                  `已将 ${selectedNode.id} 字体切换为中英混排 (Noto)`,
                                );
                              }}
                            >
                              一键切换为中英混排 (Noto)
                            </button>
                          </div>
                        )}
                        {selectedNode.type === 'label' && (
                          <>
                            <span className='prop-label'>字号预设</span>
                            <div className='mini-pill-group'>
                              {(
                                [
                                  { label: '小字', size: 12 },
                                  { label: '正文', size: 16 },
                                  { label: '标题', size: 22 },
                                  { label: '大数字', size: 34 },
                                ] as const
                              ).map((fp) => (
                                <button
                                  key={fp.label}
                                  type='button'
                                  className={`mini-pill-btn ${selectedNode.style?.fontSize === fp.size ? 'active' : ''}`}
                                  onClick={() => {
                                    onMutateSelectedNode((n) => ({
                                      ...n,
                                      style: patchStyleObject(n.style, { fontSize: fp.size }),
                                    }));
                                    onApplyPresetFeedback(
                                      `已将字号设为「${fp.label}」(${fp.size}px)`,
                                    );
                                  }}
                                >
                                  {fp.label}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {selectedNode.type === 'image' && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>
                        <span>Image (imageProps)</span>
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => imageUploadRef.current?.click()}
                        >
                          <Upload size={10} /> 替换本地图
                        </button>
                        <input
                          ref={imageUploadRef}
                          type='file'
                          accept='image/png,image/jpeg'
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) onUploadImageAndBind(f, primarySelectedPath);
                            e.currentTarget.value = '';
                          }}
                        />
                      </div>
                      <div className='prop-grid'>
                        <span className='prop-label'>src</span>
                        <select
                          className='prop-select'
                          value={selectedNode.imageProps?.src ?? ''}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              imageProps: { ...n.imageProps, src: e.target.value },
                            }))
                          }
                        >
                          {images.map((img) => (
                            <option key={img.id} value={`\${image.${img.id}}`}>
                              {`\${image.${img.id}}`}
                            </option>
                          ))}
                        </select>

                        <span className='prop-label'>innerAlign</span>
                        <select
                          className='prop-select'
                          value={selectedNode.imageProps?.innerAlign ?? 'default'}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              imageProps: {
                                src: n.imageProps?.src ?? '${image.studio_placeholder}',
                                ...n.imageProps,
                                innerAlign: e.target.value,
                              },
                            }))
                          }
                        >
                          <option value='default'>default</option>
                          <option value='contain'>contain</option>
                          <option value='cover'>cover</option>
                          <option value='center'>center</option>
                          <option value='stretch'>stretch</option>
                          <option value='tile'>tile</option>
                        </select>

                        <span className='prop-label'>recolor</span>
                        <ColorTokenInput
                          value={selectedNode.imageProps?.recolor ?? ''}
                          colorTokens={colorTokens}
                          onChange={(val) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              imageProps: {
                                src: n.imageProps?.src ?? '${image.studio_placeholder}',
                                ...n.imageProps,
                                recolor: val,
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {(selectedNode.type === 'arc' ||
                    selectedNode.type === 'slider' ||
                    selectedNode.type === 'progressBar') && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>
                        <span>数值与刻度</span>
                        <span
                          style={{
                            fontSize: 10.5,
                            color: 'var(--accent-primary)',
                            fontFamily: 'Consolas, monospace',
                          }}
                        >
                          {selectedNode.rangeProps?.value ?? 0} /{' '}
                          {selectedNode.rangeProps?.max ?? 100}
                        </span>
                      </div>
                      <div className='prop-grid'>
                        <span className='prop-label'>当前进度</span>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input
                            type='range'
                            style={{ flex: 1, accentColor: '#38bdf8' }}
                            value={selectedNode.rangeProps?.value ?? 0}
                            min={selectedNode.rangeProps?.min ?? 0}
                            max={selectedNode.rangeProps?.max ?? 100}
                            step={Math.max(1, selectedNode.rangeProps?.step ?? 1)}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              const bindingKey = selectedNode.bindings?.['rangeProps.value'];
                              if (bindingKey) {
                                onFastSetBinding(primarySelectedPath, bindingKey, String(val));
                              }
                              onMutateSelectedNode((n) => ({
                                ...n,
                                rangeProps: { ...n.rangeProps, value: val },
                              }));
                            }}
                          />
                          <input
                            type='number'
                            className='prop-input'
                            style={{ width: 58 }}
                            value={selectedNode.rangeProps?.value ?? 0}
                            min={selectedNode.rangeProps?.min ?? 0}
                            max={selectedNode.rangeProps?.max ?? 100}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              const bindingKey = selectedNode.bindings?.['rangeProps.value'];
                              if (bindingKey) {
                                onFastSetBinding(primarySelectedPath, bindingKey, String(val));
                              }
                              onMutateSelectedNode((n) => ({
                                ...n,
                                rangeProps: { ...n.rangeProps, value: val },
                              }));
                            }}
                          />
                        </div>
                        <span className='prop-label'>长度预设</span>
                        <div className='mini-pill-group'>
                          {(
                            [
                              { label: '半宽', w: '50%' },
                              { label: '标准', w: '180dp' },
                              { label: '铺满', w: 'match' },
                            ] as const
                          ).map((sz) => (
                            <button
                              key={sz.label}
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                patchPlacement({ width: sz.w });
                                onApplyPresetFeedback(`已将进度控件设为「${sz.label}」(${sz.w})`);
                              }}
                            >
                              {sz.label}
                            </button>
                          ))}
                        </div>
                        <span className='prop-label'>范围 min/max</span>
                        <div className='prop-row-split'>
                          <input
                            type='number'
                            className='prop-input'
                            value={selectedNode.rangeProps?.min ?? 0}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                rangeProps: { ...n.rangeProps, min: Number(e.target.value) },
                              }))
                            }
                          />
                          <input
                            type='number'
                            className='prop-input'
                            value={selectedNode.rangeProps?.max ?? 100}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                rangeProps: { ...n.rangeProps, max: Number(e.target.value) },
                              }))
                            }
                          />
                        </div>
                        <span className='prop-label'>步长 step</span>
                        <input
                          data-testid='inspector-range-step'
                          type='number'
                          min={1}
                          className='prop-input'
                          // Native AOT codegen rejects step < 1 (E055)
                          title='步长须大于或等于 1'
                          value={selectedNode.rangeProps?.step ?? 1}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              rangeProps: {
                                ...n.rangeProps,
                                step: Math.max(1, Number(e.target.value) || 1),
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {selectedNode.type === 'frameView' && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>FrameView (frameViewProps)</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>format</span>
                        <select
                          className='prop-select'
                          value={selectedNode.frameViewProps?.colorFormat ?? 'RGB565'}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              frameViewProps: {
                                ...n.frameViewProps,
                                colorFormat: e.target.value as 'RGB565' | 'RGB888',
                              },
                            }))
                          }
                        >
                          <option value='RGB565'>RGB565</option>
                          <option value='RGB888'>RGB888</option>
                        </select>
                        <span className='prop-label'>outputName</span>
                        <input
                          className='prop-input'
                          placeholder='optional'
                          value={selectedNode.frameViewProps?.outputName ?? ''}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              frameViewProps: { ...n.frameViewProps, outputName: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {(selectedNode.type === 'switch' || selectedNode.type === 'checkbox') && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>Toggle (toggleProps)</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>checked</span>
                        <label
                          style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}
                        >
                          <input
                            type='checkbox'
                            checked={Boolean(selectedNode.toggleProps?.checked)}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                toggleProps: { ...n.toggleProps, checked: e.target.checked },
                              }))
                            }
                          />
                          <span>
                            {selectedNode.toggleProps?.checked ? '开启 (checked)' : '关闭'}
                          </span>
                        </label>
                      </div>
                    </div>
                  )}

                  {selectedNode.type === 'textInput' && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>输入框设置</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>默认文本</span>
                        <input
                          className='prop-input'
                          value={selectedNode.textInputProps?.text ?? ''}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              textInputProps: { ...n.textInputProps, text: e.target.value },
                            }))
                          }
                        />
                        <span className='prop-label'>占位提示</span>
                        <input
                          className='prop-input'
                          value={selectedNode.textInputProps?.placeholder ?? ''}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              textInputProps: { ...n.textInputProps, placeholder: e.target.value },
                            }))
                          }
                        />
                        <span className='prop-label'>框体风格</span>
                        <div className='mini-pill-group'>
                          <button
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => {
                              onMutateSelectedNode((n) => ({
                                ...n,
                                style: patchStyleObject(n.style, {
                                  bgColor: '#1E293B',
                                  borderColor: '#334155',
                                  borderWidth: '1dp',
                                }),
                              }));
                              onApplyPresetFeedback('已将输入框设为「填充」风格');
                            }}
                          >
                            填充
                          </button>
                          <button
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => {
                              onMutateSelectedNode((n) => ({
                                ...n,
                                style: patchStyleObject(n.style, {
                                  bgColor: undefined,
                                  borderColor: '#38BDF8',
                                  borderWidth: '1dp',
                                }),
                              }));
                              onApplyPresetFeedback('已将输入框设为「描边」风格');
                            }}
                          >
                            描边
                          </button>
                        </div>
                        <span className='prop-label'>flags</span>
                        <div style={{ display: 'flex', gap: 10, fontSize: 11 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <input
                              type='checkbox'
                              checked={Boolean(selectedNode.textInputProps?.password)}
                              onChange={(e) =>
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  textInputProps: {
                                    ...n.textInputProps,
                                    password: e.target.checked,
                                  },
                                }))
                              }
                            />
                            密码
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <input
                              type='checkbox'
                              checked={Boolean(selectedNode.textInputProps?.multiline)}
                              onChange={(e) =>
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  textInputProps: {
                                    ...n.textInputProps,
                                    multiline: e.target.checked,
                                  },
                                }))
                              }
                            />
                            多行
                          </label>
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedNode.type === 'dropdown' && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>Dropdown (dropdownProps)</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>options</span>
                        <input
                          className='prop-input'
                          value={
                            Array.isArray(selectedNode.dropdownProps?.options)
                              ? selectedNode.dropdownProps.options.join(', ')
                              : (selectedNode.dropdownProps?.options ?? '')
                          }
                          onChange={(e) => {
                            const options = e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                            onMutateSelectedNode((n) => ({
                              ...n,
                              dropdownProps: {
                                options: options.length > 0 ? options : ['Option 1'],
                                selectedIndex: Math.min(
                                  n.dropdownProps?.selectedIndex ?? 0,
                                  Math.max(0, options.length - 1),
                                ),
                              },
                            }));
                          }}
                        />
                        <span className='prop-label'>selected</span>
                        <input
                          type='number'
                          min={0}
                          max={
                            Array.isArray(selectedNode.dropdownProps?.options)
                              ? Math.max(0, selectedNode.dropdownProps.options.length - 1)
                              : undefined
                          }
                          className='prop-input'
                          value={selectedNode.dropdownProps?.selectedIndex ?? 0}
                          onChange={(e) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              dropdownProps: {
                                ...n.dropdownProps,
                                selectedIndex: Math.max(0, Number(e.target.value) || 0),
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {selectedNode.type === 'table' &&
                    (() => {
                      const rowCnt = Math.max(1, Math.min(8, selectedNode.tableProps?.rows ?? 2));
                      const colCnt = Math.max(
                        1,
                        Math.min(6, selectedNode.tableProps?.columns ?? 2),
                      );
                      const cells = selectedNode.tableProps?.cells ?? [];
                      const readCellText = (r: number, c: number) =>
                        cells.find((item) => item.row === r && item.column === c)?.text ?? '';
                      const writeCellText = (r: number, c: number, text: string) => {
                        onMutateSelectedNode((n) => {
                          const prevCells = (n.tableProps?.cells ?? []).filter(
                            (item) => !(item.row === r && item.column === c),
                          );
                          return {
                            ...n,
                            tableProps: {
                              rows: n.tableProps?.rows ?? 2,
                              columns: n.tableProps?.columns ?? 2,
                              cells: [...prevCells, { row: r, column: c, text }],
                            },
                          };
                        });
                      };
                      return (
                        <div className='inspector-group'>
                          <div className='inspector-group-title'>表格设置 (tableProps)</div>
                          <div className='prop-grid'>
                            <span className='prop-label'>行 / 列数</span>
                            <div className='prop-row-split'>
                              <input
                                type='number'
                                min={1}
                                max={16}
                                className='prop-input'
                                value={selectedNode.tableProps?.rows ?? 2}
                                onChange={(e) =>
                                  onMutateSelectedNode((n) => ({
                                    ...n,
                                    tableProps: {
                                      ...n.tableProps,
                                      rows: Math.max(1, Number(e.target.value) || 1),
                                    },
                                  }))
                                }
                              />
                              <input
                                type='number'
                                min={1}
                                max={12}
                                className='prop-input'
                                value={selectedNode.tableProps?.columns ?? 2}
                                onChange={(e) =>
                                  onMutateSelectedNode((n) => ({
                                    ...n,
                                    tableProps: {
                                      ...n.tableProps,
                                      columns: Math.max(1, Number(e.target.value) || 1),
                                    },
                                  }))
                                }
                              />
                            </div>
                          </div>
                          <div
                            style={{
                              fontSize: 10.5,
                              color: '#94a3b8',
                              marginTop: 8,
                              marginBottom: 4,
                            }}
                          >
                            单元格内容（显示前 {rowCnt}×{colCnt}）
                          </div>
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: `repeat(${colCnt}, minmax(0, 1fr))`,
                              gap: 4,
                            }}
                          >
                            {Array.from({ length: rowCnt }).map((_, r) =>
                              Array.from({ length: colCnt }).map((__, c) => (
                                <input
                                  key={`cell-${r}-${c}`}
                                  data-testid={`table-cell-${r}-${c}`}
                                  className='prop-input'
                                  style={{ height: 24, fontSize: 11 }}
                                  placeholder={`R${r}C${c}`}
                                  value={readCellText(r, c)}
                                  onChange={(e) => writeCellText(r, c, e.target.value)}
                                />
                              )),
                            )}
                          </div>
                        </div>
                      );
                    })()}

                  {selectedNode.type === 'line' &&
                    (() => {
                      const pts = selectedNode.lineProps?.points ?? [
                        { x: 0, y: 20 },
                        { x: 80, y: 20 },
                      ];
                      return (
                        <div className='inspector-group'>
                          <div className='inspector-group-title'>
                            <span>折线顶点 (lineProps.points)</span>
                            <button
                              type='button'
                              data-testid='btn-add-line-point'
                              className='mini-pill-btn'
                              onClick={() => {
                                const last = pts[pts.length - 1] ?? { x: 0, y: 0 };
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  lineProps: {
                                    points: [...pts, { x: last.x + 24, y: last.y }],
                                  },
                                }));
                              }}
                            >
                              + 顶点
                            </button>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                            {pts.map((pt, pIdx) => (
                              <div
                                key={`pt-${pIdx}`}
                                style={{ display: 'flex', gap: 4, alignItems: 'center' }}
                              >
                                <span style={{ fontSize: 10.5, color: '#94a3b8', width: 22 }}>
                                  #{pIdx + 1}
                                </span>
                                <input
                                  type='number'
                                  className='prop-input'
                                  style={{ height: 24 }}
                                  value={pt.x}
                                  onChange={(e) => {
                                    const nextPts = pts.map((p, i) =>
                                      i === pIdx ? { ...p, x: Number(e.target.value) || 0 } : p,
                                    );
                                    onMutateSelectedNode((n) => ({
                                      ...n,
                                      lineProps: { points: nextPts },
                                    }));
                                  }}
                                />
                                <input
                                  type='number'
                                  className='prop-input'
                                  style={{ height: 24 }}
                                  value={pt.y}
                                  onChange={(e) => {
                                    const nextPts = pts.map((p, i) =>
                                      i === pIdx ? { ...p, y: Number(e.target.value) || 0 } : p,
                                    );
                                    onMutateSelectedNode((n) => ({
                                      ...n,
                                      lineProps: { points: nextPts },
                                    }));
                                  }}
                                />
                                {pts.length > 2 && (
                                  <button
                                    type='button'
                                    className='mini-pill-btn'
                                    onClick={() => {
                                      const nextPts = pts.filter((_, i) => i !== pIdx);
                                      onMutateSelectedNode((n) => ({
                                        ...n,
                                        lineProps: { points: nextPts },
                                      }));
                                    }}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}

                  {selectedNode.type === 'keyboard' &&
                    (() => {
                      const activeScreenId = screenRootPath.replace(/^\//, '');
                      const curScreen = screens.find((s) => s.screen.id === activeScreenId)?.screen;
                      const textInputs: Array<{ path: string; id: string }> = [];
                      const collectTextInputs = (node: JsonUiNode, prefix: string) => {
                        if (node.type === 'textInput' && node.id) {
                          textInputs.push({ path: `${prefix}/${node.id}`, id: node.id });
                        }
                        if (Array.isArray(node.children)) {
                          for (const ch of node.children) {
                            collectTextInputs(ch, `${prefix}/${node.id || 'unnamed'}`);
                          }
                        }
                      };
                      const rootKids = curScreen?.node?.children ?? curScreen?.children ?? [];
                      for (const ch of rootKids) collectTextInputs(ch, `/${activeScreenId}`);

                      const curTarget = selectedNode.keyboardProps?.targetTextInput ?? '';
                      const hasMatchingOption = textInputs.some((ti) => ti.path === curTarget);

                      return (
                        <div className='inspector-group'>
                          <div className='inspector-group-title'>键盘设置 (keyboardProps)</div>
                          <div className='prop-grid'>
                            <span className='prop-label'>键盘模式</span>
                            <select
                              className='prop-select'
                              value={selectedNode.keyboardProps?.mode ?? 'text'}
                              onChange={(e) =>
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  keyboardProps: {
                                    ...n.keyboardProps,
                                    mode: e.target.value as 'text' | 'upper' | 'number' | 'special',
                                  },
                                }))
                              }
                            >
                              <option value='text'>英文小写 (text)</option>
                              <option value='upper'>英文大写 (upper)</option>
                              <option value='number'>数字键盘 (number)</option>
                              <option value='special'>符号键盘 (special)</option>
                            </select>
                            <span className='prop-label'>绑定输入框</span>
                            <select
                              data-testid='inspector-keyboard-target'
                              className='prop-select'
                              value={curTarget}
                              onChange={(e) =>
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  keyboardProps: {
                                    ...n.keyboardProps,
                                    targetTextInput: e.target.value || undefined,
                                  },
                                }))
                              }
                            >
                              <option value=''>未绑定 (自动/手动指定)</option>
                              {curTarget && !hasMatchingOption && (
                                <option value={curTarget}>{curTarget} (自定义/未匹配)</option>
                              )}
                              {textInputs.map((ti) => (
                                <option key={ti.path} value={ti.path}>
                                  {ti.id} ({ti.path})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })()}

                  {selectedNode.type === 'canvas' && (
                    <div className='inspector-group'>
                      <div className='inspector-group-title'>Canvas (canvasProps)</div>
                      <div className='prop-grid'>
                        <span className='prop-label'>fillColor</span>
                        <ColorTokenInput
                          value={
                            selectedNode.canvasProps?.commands?.find((c) => c.type === 'fill')
                              ?.color ?? '#1E293B'
                          }
                          colorTokens={colorTokens}
                          onChange={(color) =>
                            onMutateSelectedNode((n) => ({
                              ...n,
                              canvasProps: {
                                commands: [
                                  { type: 'fill', color },
                                  ...(n.canvasProps?.commands ?? []).filter(
                                    (c) => c.type !== 'fill',
                                  ),
                                ],
                              },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Placement (Pro mode or when Basic underlying params expanded) */}
              {showEngineeringSections && (!isRoot || isPro) && (
                <div className='inspector-group'>
                  <div className='inspector-group-title'>
                    <span>位置与尺寸</span>
                    {selectedTreeItem?.parentPath &&
                      (selectedParentFrame?.layoutType === 'flex' ||
                        selectedParentFrame?.layoutType === 'grid') && (
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => onConvertLayoutMode(selectedTreeItem.parentPath, 'none')}
                          title='将父容器切换为自由定位，之后即可在画布任意拖拽坐标'
                        >
                          父容器转自由定位
                        </button>
                      )}
                  </div>
                  {!isRoot &&
                    (selectedParentFrame?.layoutType === 'flex' ||
                      selectedParentFrame?.layoutType === 'grid') && (
                      <div className='inspector-hint-box'>
                        当前位于自动排版容器中，在画布拖动将调整排列顺序；如需自由拖拽位置，可点击右上角「父容器转自由定位」。
                      </div>
                    )}
                  <div className='prop-grid'>
                    {isPro && (
                      <>
                        <span className='prop-label'>定位模式</span>
                        <div className='mini-pill-group'>
                          {(
                            [
                              { id: 'absolute', label: '自由坐标' },
                              { id: 'flow', label: '自动排队' },
                              { id: 'relative', label: '相对锚点' },
                            ] as const
                          ).map((m) => (
                            <button
                              key={m.id}
                              type='button'
                              className={`mini-pill-btn ${(effectiveNode.placement?.mode ?? 'flow') === m.id ? 'active' : ''}`}
                              onClick={() => patchPlacement({ mode: m.id })}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {(effectiveNode.placement?.mode === 'absolute' ||
                      effectiveNode.placement?.mode === 'relative' ||
                      selectedParentFrame?.layoutType === 'none') && (
                      <>
                        <span className='prop-label'>坐标 X / Y</span>
                        <div className='prop-row-split'>
                          <BufferedInput
                            testId='inspector-input-x'
                            value={String(effectiveNode.placement?.x ?? 0)}
                            validate={(v) => isValidScalarInput(v, false)}
                            onCommit={(raw, sessionId) => {
                              const num = Number(raw);
                              patchPlacement(
                                { x: raw !== '' && !Number.isNaN(num) ? num : raw },
                                sessionId !== undefined ? `x:${sessionId}` : undefined,
                              );
                            }}
                          />
                          <BufferedInput
                            testId='inspector-input-y'
                            value={String(effectiveNode.placement?.y ?? 0)}
                            validate={(v) => isValidScalarInput(v, false)}
                            onCommit={(raw, sessionId) => {
                              const num = Number(raw);
                              patchPlacement(
                                { y: raw !== '' && !Number.isNaN(num) ? num : raw },
                                sessionId !== undefined ? `y:${sessionId}` : undefined,
                              );
                            }}
                          />
                        </div>
                      </>
                    )}

                    {effectiveNode.placement?.mode === 'relative' && (
                      <>
                        <span className='prop-label'>对齐锚点</span>
                        <select
                          className='prop-select'
                          value={effectiveNode.placement?.align ?? 'topLeft'}
                          onChange={(e) => patchPlacement({ align: e.target.value })}
                        >
                          {PLACEMENT_ALIGNS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </>
                    )}

                    <span className='prop-label'>宽 / 高</span>
                    <div>
                      <div className='prop-row-split'>
                        <BufferedInput
                          testId='inspector-input-width'
                          title='支持固定数字(如 120dp)、百分比(50%)、match(铺满) 或 wrap(自适应)'
                          value={String(effectiveNode.placement?.width ?? 'wrap')}
                          validate={(v) => isValidScalarInput(v, false)}
                          onCommit={(raw, sessionId) => {
                            const num = Number(raw);
                            patchPlacement(
                              { width: raw !== '' && !Number.isNaN(num) ? num : raw },
                              sessionId !== undefined ? `w:${sessionId}` : undefined,
                            );
                          }}
                        />
                        <BufferedInput
                          testId='inspector-input-height'
                          title='支持固定数字(如 48dp)、百分比(50%)、match(铺满) 或 wrap(自适应)'
                          value={String(effectiveNode.placement?.height ?? 'wrap')}
                          validate={(v) => isValidScalarInput(v, false)}
                          onCommit={(raw, sessionId) => {
                            const num = Number(raw);
                            patchPlacement(
                              { height: raw !== '' && !Number.isNaN(num) ? num : raw },
                              sessionId !== undefined ? `h:${sessionId}` : undefined,
                            );
                          }}
                        />
                      </div>
                      <div className='size-presets-row'>
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => patchPlacement({ width: 'match' })}
                          title='宽度铺满父容器 (match)'
                        >
                          宽铺满
                        </button>
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => patchPlacement({ width: 'wrap' })}
                          title='宽度随内容自适应 (wrap)'
                        >
                          宽自动
                        </button>
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => patchPlacement({ height: 'match' })}
                          title='高度铺满父容器 (match)'
                        >
                          高铺满
                        </button>
                        <button
                          type='button'
                          className='mini-pill-btn'
                          onClick={() => patchPlacement({ height: 'wrap' })}
                          title='高度随内容自适应 (wrap)'
                        >
                          高自动
                        </button>
                      </div>
                    </div>

                    {isPro && selectedParentFrame?.layoutType === 'flex' && (
                      <>
                        <span className='prop-label'>拉伸权重</span>
                        <input
                          type='number'
                          min={0}
                          max={255}
                          className='prop-input'
                          value={effectiveNode.placement?.flexGrow ?? 0}
                          onChange={(e) =>
                            patchPlacement({
                              flexGrow: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                        />
                      </>
                    )}

                    {isPro && selectedParentFrame?.layoutType === 'grid' && (
                      <>
                        <span className='prop-label'>col / row</span>
                        <div className='prop-row-split'>
                          <input
                            data-testid='inspector-grid-col'
                            type='number'
                            min={0}
                            className='prop-input'
                            title='起始列索引 gridColumn'
                            value={effectiveNode.placement?.gridColumn ?? 0}
                            onChange={(e) =>
                              patchPlacement({
                                gridColumn: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                          />
                          <input
                            data-testid='inspector-grid-row'
                            type='number'
                            min={0}
                            className='prop-input'
                            title='起始行索引 gridRow'
                            value={effectiveNode.placement?.gridRow ?? 0}
                            onChange={(e) =>
                              patchPlacement({
                                gridRow: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                          />
                        </div>

                        <span className='prop-label'>span C / R</span>
                        <div className='prop-row-split'>
                          <input
                            data-testid='inspector-grid-col-span'
                            type='number'
                            min={1}
                            className='prop-input'
                            title='跨列数 gridColumnSpan'
                            value={effectiveNode.placement?.gridColumnSpan ?? 1}
                            onChange={(e) =>
                              patchPlacement({
                                gridColumnSpan: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                          />
                          <input
                            data-testid='inspector-grid-row-span'
                            type='number'
                            min={1}
                            className='prop-input'
                            title='跨行数 gridRowSpan'
                            value={effectiveNode.placement?.gridRowSpan ?? 1}
                            onChange={(e) =>
                              patchPlacement({
                                gridRowSpan: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                          />
                        </div>

                        <span className='prop-label'>alignSelf</span>
                        <select
                          className='prop-select'
                          value={effectiveNode.placement?.alignSelf ?? 'stretch'}
                          onChange={(e) =>
                            patchPlacement({
                              alignSelf: e.target.value as 'start' | 'center' | 'end' | 'stretch',
                            })
                          }
                        >
                          <option value='stretch'>stretch</option>
                          <option value='start'>start</option>
                          <option value='center'>center</option>
                          <option value='end'>end</option>
                        </select>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Auto Layout (Children) — Pro mode or when underlying params expanded */}
              {!isTemplateRef &&
                showEngineeringSections &&
                (effectiveType === 'container' ||
                  effectiveType === 'viewScreen' ||
                  effectiveType === 'button') && (
                  <div className='inspector-group'>
                    <div className='inspector-group-title'>
                      <span>子元素排版</span>
                      <button
                        type='button'
                        className='mini-pill-btn'
                        onClick={() =>
                          onConvertLayoutMode(
                            primarySelectedPath,
                            selectedNode.layout?.type === 'flex' ? 'none' : 'flex',
                          )
                        }
                      >
                        {selectedNode.layout?.type === 'flex' ? '转为自由定位' : '转为自动排队'}
                      </button>
                    </div>
                    <div className='prop-grid'>
                      <span className='prop-label'>排布方式</span>
                      <select
                        className='prop-select'
                        value={selectedNode.layout?.type ?? 'none'}
                        onChange={(e) =>
                          onConvertLayoutMode(
                            primarySelectedPath,
                            e.target.value as 'none' | 'flex' | 'grid',
                          )
                        }
                      >
                        <option value='none'>自由定位 (none)</option>
                        <option value='flex'>自动排队 (flex)</option>
                        <option value='grid'>网格排版 (grid)</option>
                      </select>

                      {selectedNode.layout?.type === 'flex' && (
                        <>
                          <span className='prop-label'>排列方向</span>
                          <select
                            className='prop-select'
                            value={selectedNode.layout?.flexFlow ?? 'column'}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                layout: mergeObjectPatch(
                                  n.layout,
                                  {
                                    flexFlow: e.target.value as
                                      | 'row'
                                      | 'column'
                                      | 'rowWrap'
                                      | 'columnWrap',
                                  },
                                  'layout',
                                ),
                              }))
                            }
                          >
                            <option value='row'>横向排开 →</option>
                            <option value='column'>纵向排开 ↓</option>
                            <option value='rowWrap'>横向自动换行</option>
                            <option value='columnWrap'>纵向自动换行</option>
                          </select>

                          {isPro && (
                            <>
                              <span className='prop-label'>对齐方式</span>
                              <div className='prop-row-split'>
                                <select
                                  className='prop-select'
                                  value={selectedNode.layout?.mainAlign ?? 'start'}
                                  onChange={(e) =>
                                    onMutateSelectedNode((n) => ({
                                      ...n,
                                      layout: mergeObjectPatch(
                                        n.layout,
                                        {
                                          mainAlign: e.target.value as NonNullable<
                                            JsonUiNode['layout']
                                          >['mainAlign'],
                                        },
                                        'layout',
                                      ),
                                    }))
                                  }
                                  title='主轴对齐 mainAlign'
                                >
                                  <option value='start'>主轴: 靠前</option>
                                  <option value='center'>主轴: 居中</option>
                                  <option value='end'>主轴: 靠后</option>
                                  <option value='spaceBetween'>主轴: 两端对齐</option>
                                  <option value='spaceAround'>主轴: 均分留白</option>
                                  <option value='spaceEvenly'>主轴: 等距分布</option>
                                </select>
                                <select
                                  className='prop-select'
                                  value={selectedNode.layout?.crossAlign ?? 'start'}
                                  onChange={(e) =>
                                    onMutateSelectedNode((n) => ({
                                      ...n,
                                      layout: mergeObjectPatch(
                                        n.layout,
                                        {
                                          crossAlign: e.target.value as NonNullable<
                                            JsonUiNode['layout']
                                          >['crossAlign'],
                                        },
                                        'layout',
                                      ),
                                    }))
                                  }
                                  title='交叉轴对齐 crossAlign'
                                >
                                  <option value='start'>副轴: 靠前</option>
                                  <option value='center'>副轴: 居中</option>
                                  <option value='end'>副轴: 靠后</option>
                                  <option value='stretch'>副轴: 拉伸铺满</option>
                                </select>
                              </div>
                            </>
                          )}

                          <span className='prop-label'>间距</span>
                          <input
                            data-testid='inspector-layout-gap'
                            className='prop-input'
                            value={String(selectedNode.layout?.gap ?? '0dp')}
                            onFocus={() => onHighlightLayoutRegion?.('gap')}
                            onBlur={() => onHighlightLayoutRegion?.(null)}
                            onMouseEnter={() => onHighlightLayoutRegion?.('gap')}
                            onMouseLeave={() => onHighlightLayoutRegion?.(null)}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                layout: mergeObjectPatch(
                                  n.layout,
                                  { gap: e.target.value },
                                  'layout',
                                ),
                              }))
                            }
                          />
                        </>
                      )}

                      <span className='prop-label'>间距密度</span>
                      <div
                        className='mini-pill-group'
                        onMouseEnter={() => onHighlightLayoutRegion?.('padding')}
                        onMouseLeave={() => onHighlightLayoutRegion?.(null)}
                      >
                        {(
                          [
                            { label: '紧凑', pad: '8dp', gap: '6dp' },
                            { label: '标准', pad: '14dp', gap: '10dp' },
                            { label: '宽松', pad: '20dp', gap: '16dp' },
                          ] as const
                        ).map((dp) => (
                          <button
                            key={dp.label}
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => {
                              onMutateSelectedNode((n) => ({
                                ...n,
                                style: patchStyleObject(n.style, { padding: dp.pad }),
                                layout: mergeObjectPatch(n.layout, { gap: dp.gap }, 'layout'),
                              }));
                              onApplyPresetFeedback(
                                `已将 ${selectedNode.id} 设为「${dp.label}」间距 (内距 ${dp.pad} / 间距 ${dp.gap})`,
                              );
                            }}
                          >
                            {dp.label}
                          </button>
                        ))}
                      </div>

                      {selectedNode.type === 'container' && (
                        <>
                          <span className='prop-label'>容器外观</span>
                          <div className='mini-pill-group'>
                            <button
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                const hasCard = colorTokens.some(
                                  (t) => t.keyPath === 'colors.surfaceCard',
                                );
                                const hasBorder = colorTokens.some(
                                  (t) => t.keyPath === 'colors.borderSubtle',
                                );
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  style: patchStyleObject(n.style, {
                                    bgColor: hasCard ? '${constant.colors.surfaceCard}' : '#121B2B',
                                    borderColor: hasBorder
                                      ? '${constant.colors.borderSubtle}'
                                      : '#263654',
                                    borderWidth: '1dp',
                                    radius: '14dp',
                                  }),
                                }));
                                onApplyPresetFeedback('已将容器设为「卡片」样式');
                              }}
                            >
                              卡片
                            </button>
                            <button
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  style: patchStyleObject(n.style, {
                                    bgColor: undefined,
                                    borderColor: undefined,
                                    borderWidth: '0dp',
                                  }),
                                }));
                                onApplyPresetFeedback('已将容器设为「透明分组」');
                              }}
                            >
                              透明分组
                            </button>
                            <button
                              type='button'
                              className='mini-pill-btn'
                              onClick={() => {
                                const hasAccent = colorTokens.some(
                                  (t) => t.keyPath === 'colors.accentCyan',
                                );
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  style: patchStyleObject(n.style, {
                                    bgColor: undefined,
                                    borderColor: hasAccent
                                      ? '${constant.colors.accentCyan}'
                                      : '#38BDF8',
                                    borderWidth: '1dp',
                                    radius: '12dp',
                                  }),
                                }));
                                onApplyPresetFeedback('已将容器设为「描边容器」');
                              }}
                            >
                              描边
                            </button>
                          </div>
                        </>
                      )}

                      {isPro && selectedNode.layout?.type === 'grid' && (
                        <>
                          <span className='prop-label'>cols</span>
                          <div className='grid-tracks-editor' data-testid='grid-cols-editor'>
                            {(selectedNode.layout?.gridTemplateColumns ?? ['match', 'match']).map(
                              (colVal, cIdx, arr) => (
                                <div key={`gc-${cIdx}`} className='grid-track-chip'>
                                  <input
                                    data-testid={`grid-col-input-${cIdx}`}
                                    className='prop-input'
                                    value={String(colVal)}
                                    title='支持 match / wrap / Ndp / N% / 像素数字'
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const num = Number(raw);
                                      const parsed = raw !== '' && !Number.isNaN(num) ? num : raw;
                                      const nextCols = [...arr];
                                      nextCols[cIdx] = parsed;
                                      onMutateSelectedNode((n) => ({
                                        ...n,
                                        layout: mergeObjectPatch(
                                          n.layout,
                                          { gridTemplateColumns: nextCols },
                                          'layout',
                                        ),
                                      }));
                                    }}
                                  />
                                  {arr.length > 1 && (
                                    <button
                                      type='button'
                                      className='mini-pill-btn'
                                      onClick={() => {
                                        const nextCols = arr.filter((_, i) => i !== cIdx);
                                        onMutateSelectedNode((n) => ({
                                          ...n,
                                          layout: mergeObjectPatch(
                                            n.layout,
                                            { gridTemplateColumns: nextCols },
                                            'layout',
                                          ),
                                        }));
                                      }}
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              ),
                            )}
                            <button
                              type='button'
                              data-testid='btn-add-grid-col'
                              className='mini-pill-btn'
                              onClick={() => {
                                const prev = selectedNode.layout?.gridTemplateColumns ?? [
                                  'match',
                                  'match',
                                ];
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      gridTemplateColumns: [...prev, 'match'],
                                    },
                                    'layout',
                                  ),
                                }));
                              }}
                            >
                              + 列
                            </button>
                          </div>

                          <span className='prop-label'>rows</span>
                          <div className='grid-tracks-editor' data-testid='grid-rows-editor'>
                            {(selectedNode.layout?.gridTemplateRows ?? ['wrap']).map(
                              (rowVal, rIdx, arr) => (
                                <div key={`gr-${rIdx}`} className='grid-track-chip'>
                                  <input
                                    data-testid={`grid-row-input-${rIdx}`}
                                    className='prop-input'
                                    value={String(rowVal)}
                                    title='支持 match / wrap / Ndp / N% / 像素数字'
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const num = Number(raw);
                                      const parsed = raw !== '' && !Number.isNaN(num) ? num : raw;
                                      const nextRows = [...arr];
                                      nextRows[rIdx] = parsed;
                                      onMutateSelectedNode((n) => ({
                                        ...n,
                                        layout: mergeObjectPatch(
                                          n.layout,
                                          { gridTemplateRows: nextRows },
                                          'layout',
                                        ),
                                      }));
                                    }}
                                  />
                                  {arr.length > 1 && (
                                    <button
                                      type='button'
                                      className='mini-pill-btn'
                                      onClick={() => {
                                        const nextRows = arr.filter((_, i) => i !== rIdx);
                                        onMutateSelectedNode((n) => ({
                                          ...n,
                                          layout: mergeObjectPatch(
                                            n.layout,
                                            { gridTemplateRows: nextRows },
                                            'layout',
                                          ),
                                        }));
                                      }}
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              ),
                            )}
                            <button
                              type='button'
                              data-testid='btn-add-grid-row'
                              className='mini-pill-btn'
                              onClick={() => {
                                const prev = selectedNode.layout?.gridTemplateRows ?? ['wrap'];
                                onMutateSelectedNode((n) => ({
                                  ...n,
                                  layout: mergeObjectPatch(
                                    n.layout,
                                    {
                                      gridTemplateRows: [...prev, 'wrap'],
                                    },
                                    'layout',
                                  ),
                                }));
                              }}
                            >
                              + 行
                            </button>
                          </div>

                          <span className='prop-label'>gap</span>
                          <input
                            data-testid='inspector-grid-gap'
                            className='prop-input'
                            value={String(selectedNode.layout?.gap ?? '8dp')}
                            onFocus={() => onHighlightLayoutRegion?.('gap')}
                            onBlur={() => onHighlightLayoutRegion?.(null)}
                            onMouseEnter={() => onHighlightLayoutRegion?.('gap')}
                            onMouseLeave={() => onHighlightLayoutRegion?.(null)}
                            onChange={(e) =>
                              onMutateSelectedNode((n) => ({
                                ...n,
                                layout: mergeObjectPatch(
                                  n.layout,
                                  { gap: e.target.value },
                                  'layout',
                                ),
                              }))
                            }
                          />
                        </>
                      )}
                    </div>
                    <div
                      style={{ fontSize: 10.5, color: '#64748b', marginTop: 6, lineHeight: 1.4 }}
                    >
                      {selectedNode.layout?.type === 'flex'
                        ? '自动排队：新增子控件会按方向依次排开，拖动控件可调整顺序。'
                        : selectedNode.layout?.type === 'grid'
                          ? '网格排版：子控件按行列网格格子放置（切换到右上「专业」可编辑行列轨）。'
                          : '自由定位：子控件可拖到容器内任意坐标位置。'}
                    </div>
                  </div>
                )}

              {/* Fine Visual Style Editor with State & Part Scope Switcher */}
              <div className='inspector-group'>
                <div className='inspector-group-title'>
                  <span>{isPro ? '外观样式 (含状态与部件)' : '常用外观'}</span>
                  {!isPro && (
                    <button
                      type='button'
                      className='mini-pill-btn'
                      onClick={() => setInspectorMode('pro')}
                      title='展开渐变、按下/选中状态、指示条与高级样式'
                    >
                      更多专业样式 →
                    </button>
                  )}
                </div>

                {isPro && (
                  <div className='state-pill-tabs'>
                    {STYLE_SCOPES.map((sc) => (
                      <button
                        key={sc.id}
                        type='button'
                        data-testid={`style-scope-${sc.id}`}
                        className={`mini-pill-btn ${styleScope === sc.id ? 'active' : ''}`}
                        onClick={() => setStyleScope(sc.id)}
                      >
                        {sc.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className='prop-grid'>
                  <span className='prop-label'>背景填充</span>
                  <ColorTokenInput
                    testId='inspector-style-bgColor'
                    value={activeStyle.bgColor ?? ''}
                    colorTokens={colorTokens}
                    defaultThemeToken={
                      isRoot ? '${constant.colors.bgCanvas}' : '${constant.colors.surfaceCard}'
                    }
                    onChange={(val, coalesceSuffix) =>
                      patchActiveStyle({ bgColor: val }, coalesceSuffix)
                    }
                  />

                  {isPro && (
                    <>
                      <span className='prop-label'>渐变色</span>
                      <div className='prop-row-split'>
                        <ColorTokenInput
                          testId='inspector-style-bgGradientColor'
                          value={activeStyle.bgGradientColor ?? ''}
                          placeholder='#渐变终点'
                          colorTokens={colorTokens}
                          onChange={(val, coalesceSuffix) =>
                            patchActiveStyle(
                              {
                                bgGradientColor: val,
                                ...(val && !activeStyle.bgGradientDirection
                                  ? { bgGradientDirection: 'vertical' }
                                  : {}),
                              },
                              coalesceSuffix,
                            )
                          }
                        />
                        <select
                          data-testid='inspector-style-bgGradientDirection'
                          className='prop-select'
                          value={activeStyle.bgGradientDirection ?? 'none'}
                          onChange={(e) =>
                            patchActiveStyle({
                              bgGradientDirection: e.target.value as
                                | 'none'
                                | 'horizontal'
                                | 'vertical',
                            })
                          }
                        >
                          <option value='none'>无渐变</option>
                          <option value='horizontal'>横向渐变</option>
                          <option value='vertical'>纵向渐变</option>
                        </select>
                      </div>
                    </>
                  )}

                  {showEngineeringSections && (
                    <>
                      <span className='prop-label'>边框色/宽</span>
                      <div className='prop-row-split'>
                        <ColorTokenInput
                          testId='inspector-style-borderColor'
                          value={activeStyle.borderColor ?? ''}
                          placeholder='#边框色'
                          colorTokens={colorTokens}
                          defaultThemeToken='${constant.colors.borderSubtle}'
                          onChange={(val, coalesceSuffix) =>
                            patchActiveStyle({ borderColor: val }, coalesceSuffix)
                          }
                        />
                        <BufferedInput
                          testId='inspector-style-borderWidth'
                          placeholder='0dp'
                          value={String(activeStyle.borderWidth ?? '')}
                          validate={(v) => isValidScalarInput(v, true)}
                          onCommit={(val, sessionId) =>
                            patchActiveStyle(
                              { borderWidth: val },
                              sessionId !== undefined ? `bw:${sessionId}` : undefined,
                            )
                          }
                        />
                      </div>
                    </>
                  )}

                  {(!isRoot || showEngineeringSections) && (
                    <>
                      <span className='prop-label'>{isPro ? '圆角/透明' : '圆角'}</span>
                      <div className={isPro ? 'prop-row-split' : undefined}>
                        <BufferedInput
                          testId='inspector-style-radius'
                          placeholder='0dp'
                          value={String(activeStyle.radius ?? '')}
                          validate={(v) => isValidScalarInput(v, true)}
                          onCommit={(val, sessionId) =>
                            patchActiveStyle(
                              { radius: val },
                              sessionId !== undefined ? `rad:${sessionId}` : undefined,
                            )
                          }
                        />
                        {isPro && (
                          <input
                            data-testid='inspector-style-opacity'
                            type='number'
                            min={0}
                            max={255}
                            className='prop-input'
                            value={activeStyle.opacity ?? 255}
                            onChange={(e) =>
                              patchActiveStyle({
                                opacity: Math.max(0, Math.min(255, Number(e.target.value) || 0)),
                              })
                            }
                          />
                        )}
                      </div>
                    </>
                  )}

                  {showEngineeringSections && (
                    <>
                      <span className='prop-label'>
                        内边距{' '}
                        <button
                          type='button'
                          className='mini-pill-btn'
                          style={{ marginLeft: 2, height: 16, fontSize: 9 }}
                          onClick={() => setShowSpacingDetails((v) => !v)}
                        >
                          {showSpacingDetails ? '-' : '4边'}
                        </button>
                      </span>
                      <div
                        onMouseEnter={() => onHighlightLayoutRegion?.('padding')}
                        onMouseLeave={() => onHighlightLayoutRegion?.(null)}
                        onFocus={() => onHighlightLayoutRegion?.('padding')}
                        onBlur={() => onHighlightLayoutRegion?.(null)}
                      >
                        <BufferedInput
                          testId='inspector-style-padding'
                          placeholder='0dp'
                          value={String(activeStyle.padding ?? '')}
                          validate={(v) => isValidScalarInput(v, true)}
                          onCommit={(val, sessionId) =>
                            patchActiveStyle(
                              { padding: val },
                              sessionId !== undefined ? `pad:${sessionId}` : undefined,
                            )
                          }
                        />
                      </div>
                    </>
                  )}

                  {showEngineeringSections && showSpacingDetails && (
                    <>
                      <span className='prop-label'>上/右/下/左</span>
                      <div className='prop-row-4'>
                        <input
                          className='prop-input'
                          placeholder='上'
                          value={String(activeStyle.paddingTop ?? '')}
                          onChange={(e) => patchActiveStyle({ paddingTop: e.target.value })}
                        />
                        <input
                          className='prop-input'
                          placeholder='右'
                          value={String(activeStyle.paddingRight ?? '')}
                          onChange={(e) => patchActiveStyle({ paddingRight: e.target.value })}
                        />
                        <input
                          className='prop-input'
                          placeholder='下'
                          value={String(activeStyle.paddingBottom ?? '')}
                          onChange={(e) => patchActiveStyle({ paddingBottom: e.target.value })}
                        />
                        <input
                          className='prop-input'
                          placeholder='左'
                          value={String(activeStyle.paddingLeft ?? '')}
                          onChange={(e) => patchActiveStyle({ paddingLeft: e.target.value })}
                        />
                      </div>
                    </>
                  )}

                  {/* Typography (shown only on text-bearing widgets in Basic mode, or always in Pro mode) */}
                  {(isPro ||
                    ['label', 'button', 'checkbox', 'textInput', 'dropdown', 'table'].includes(
                      effectiveType,
                    )) && (
                    <>
                      {effectiveScope === 'normal' && (
                        <>
                          <span className='prop-label'>字体/字号</span>
                          <div className='prop-row-split'>
                            <select
                              className='prop-select'
                              value={activeStyle.font ?? '${font.zh_CN}'}
                              onChange={(e) => patchActiveStyle({ font: e.target.value })}
                            >
                              <option value='${font.zh_CN}'>中英混排 (Noto)</option>
                              <option value='${font.default}'>英文数字 (Telex)</option>
                            </select>
                            <input
                              type='number'
                              min={8}
                              max={72}
                              className='prop-input'
                              value={
                                typeof activeStyle.fontSize === 'number'
                                  ? activeStyle.fontSize
                                  : Number.parseInt(String(activeStyle.fontSize ?? '16'), 10) || 16
                              }
                              onChange={(e) =>
                                patchActiveStyle({
                                  fontSize: Math.max(8, Number(e.target.value) || 16),
                                })
                              }
                            />
                          </div>
                        </>
                      )}

                      <span className='prop-label'>文字颜色</span>
                      <ColorTokenInput
                        testId='inspector-style-textColor'
                        value={activeStyle.textColor ?? ''}
                        colorTokens={colorTokens}
                        defaultThemeToken='${constant.colors.textPrimary}'
                        onChange={(val, coalesceSuffix) =>
                          patchActiveStyle({ textColor: val }, coalesceSuffix)
                        }
                      />

                      <span className='prop-label'>文字对齐</span>
                      <select
                        className='prop-select'
                        value={activeStyle.textAlign ?? 'auto'}
                        onChange={(e) =>
                          patchActiveStyle({
                            textAlign: e.target.value as 'auto' | 'left' | 'center' | 'right',
                          })
                        }
                      >
                        <option value='auto'>默认 (auto)</option>
                        <option value='left'>左对齐</option>
                        <option value='center'>居中</option>
                        <option value='right'>右对齐</option>
                      </select>
                    </>
                  )}

                  {(effectiveType === 'arc' || effectiveType === 'spinner') && (
                    <>
                      <span className='prop-label'>圆弧颜色</span>
                      <ColorTokenInput
                        value={activeStyle.arcColor ?? ''}
                        colorTokens={colorTokens}
                        defaultThemeToken='${constant.colors.accentCyan}'
                        onChange={(val, coalesceSuffix) =>
                          patchActiveStyle({ arcColor: val }, coalesceSuffix)
                        }
                      />
                      <span className='prop-label'>圆弧渐变</span>
                      <ColorTokenInput
                        value={activeStyle.arcGradientColor ?? ''}
                        colorTokens={colorTokens}
                        onChange={(val, coalesceSuffix) =>
                          patchActiveStyle({ arcGradientColor: val }, coalesceSuffix)
                        }
                      />
                      <span className='prop-label'>圆弧线宽</span>
                      <div className='prop-row-split'>
                        <input
                          className='prop-input'
                          placeholder='10dp'
                          value={String(activeStyle.arcWidth ?? '')}
                          onChange={(e) => patchActiveStyle({ arcWidth: e.target.value })}
                        />
                        <label
                          style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}
                        >
                          <input
                            type='checkbox'
                            checked={activeStyle.arcRounded !== false}
                            onChange={(e) => patchActiveStyle({ arcRounded: e.target.checked })}
                          />
                          圆角端点
                        </label>
                      </div>
                    </>
                  )}

                  {effectiveType === 'line' && (
                    <>
                      <span className='prop-label'>线条样式</span>
                      <div className='prop-row-split'>
                        <ColorTokenInput
                          value={activeStyle.lineColor ?? ''}
                          colorTokens={colorTokens}
                          defaultThemeToken='${constant.colors.accentCyan}'
                          onChange={(val, coalesceSuffix) =>
                            patchActiveStyle({ lineColor: val }, coalesceSuffix)
                          }
                        />
                        <input
                          className='prop-input'
                          placeholder='3dp'
                          value={String(activeStyle.lineWidth ?? '')}
                          onChange={(e) => patchActiveStyle({ lineWidth: e.target.value })}
                        />
                      </div>
                    </>
                  )}
                </div>

                {isPro && (
                  <details className='advanced-details'>
                    <summary>更多进阶样式 (阴影 / 圆角裁剪 / 样式引用)</summary>
                    <div className='prop-grid' style={{ marginTop: 8 }}>
                      <span className='prop-label'>阴影</span>
                      <div className='prop-row-split'>
                        <input
                          className='prop-input'
                          placeholder='宽度 (dp)'
                          value={String(activeStyle.shadowWidth ?? '')}
                          onChange={(e) => patchActiveStyle({ shadowWidth: e.target.value })}
                        />
                        <ColorTokenInput
                          value={activeStyle.shadowColor ?? ''}
                          placeholder='#阴影色'
                          colorTokens={colorTokens}
                          onChange={(val, coalesceSuffix) =>
                            patchActiveStyle({ shadowColor: val }, coalesceSuffix)
                          }
                        />
                      </div>

                      <span className='prop-label'>裁剪溢出</span>
                      <label
                        style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}
                      >
                        <input
                          type='checkbox'
                          checked={Boolean(activeStyle.clipCorner)}
                          onChange={(e) =>
                            patchActiveStyle({ clipCorner: e.target.checked ? true : undefined })
                          }
                        />
                        <span>按圆角裁剪子元素</span>
                      </label>
                    </div>

                    {styleRefs.length > 0 && !isTemplateRef && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ fontSize: 10, color: '#64748b', marginBottom: 4 }}>
                          复用样式表 (styleRefs)
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {styleRefs.map((sr) => {
                            const active = (selectedNode.styleRefs ?? []).includes(sr);
                            return (
                              <button
                                key={sr}
                                type='button'
                                className={`mini-pill-btn ${active ? 'active' : ''}`}
                                onClick={() =>
                                  onMutateSelectedNode((n) => {
                                    const prev = n.styleRefs ?? [];
                                    return {
                                      ...n,
                                      styleRefs: active
                                        ? prev.filter((x) => x !== sr)
                                        : [...prev, sr],
                                    };
                                  })
                                }
                              >
                                {sr}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </details>
                )}
              </div>

              {!isPro && (
                <div className='inspector-group'>
                  <button
                    type='button'
                    data-testid='btn-toggle-underlying-params'
                    className={`studio-btn ${showUnderlyingParams ? 'active' : ''}`}
                    style={{ width: '100%', justifyContent: 'space-between', fontSize: 11.5 }}
                    onClick={() => setShowUnderlyingParams((v) => !v)}
                  >
                    <span>
                      {showUnderlyingParams
                        ? '收起底层参数（坐标 / 尺寸 / 对齐 / 排版）'
                        : '查看/微调底层参数（坐标 / 尺寸 / 边框 / 挂载）'}
                    </span>
                    <span style={{ fontSize: 10, opacity: 0.7 }}>
                      {showUnderlyingParams ? '▲' : '▼'}
                    </span>
                  </button>
                </div>
              )}

              {isPro && (
                <div className='inspector-group'>
                  <button
                    type='button'
                    className='studio-btn'
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={onResetToBenchmark}
                  >
                    <RotateCcw size={13} /> 恢复默认示例工程
                  </button>
                </div>
              )}
            </>
          ) : (
            <div style={{ padding: 16, fontSize: 12, color: '#64748b' }}>
              点击画布或左侧图层中的控件以编辑属性
            </div>
          )}

          {/* Two-Layer Local Pre-Check: Layer 1 (Structure/Refs/Overflow) vs Layer 2 (Interaction Completeness) */}
          {(() => {
            const structCount =
              diagnostics.filter(
                (d) =>
                  (d.category ?? 'structure') === 'structure' || d.category === 'compatibility',
              ).length + (kernelError ? 1 : 0);
            const refCount = diagnostics.filter((d) => d.category === 'reference').length;
            const errorCount =
              diagnostics.filter((d) => d.severity === 'error').length + (kernelError ? 1 : 0);
            const warnCount =
              diagnostics.filter((d) => d.severity === 'warning').length + overflowFrames.length;
            const totalCount = errorCount + warnCount;

            const completenessCount =
              completeness.unreachableScreens.length +
              completeness.orphanedTransitions.length +
              completeness.unwiredControls.length +
              completeness.unverifiedBindings.length;

            const summaryLabel =
              errorCount > 0
                ? `${errorCount} 错误${warnCount > 0 ? ` · ${warnCount} 警告` : ''}`
                : warnCount > 0
                  ? `${warnCount} 警告`
                  : completenessCount > 0
                    ? `结构通过 · ${completenessCount} 项交互待补`
                    : '结构与本地交互均已就绪';
            return (
              <div className='inspector-group' data-testid='delivery-diagnostics-panel'>
                <div className='inspector-group-title'>
                  <span>本地预检 ({summaryLabel})</span>
                </div>

                <div
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    marginBottom: 4,
                  }}
                >
                  第 1 层 · 结构与渲染检查
                </div>
                <div className='diag-scope-grid' data-testid='diag-scope-summary'>
                  <span className={`diag-scope-pill ${structCount > 0 ? 'fail' : 'pass'}`}>
                    {structCount > 0 ? `✕ 结构合法 (${structCount})` : '✓ 结构合法'}
                  </span>
                  <span className={`diag-scope-pill ${refCount > 0 ? 'warn' : 'pass'}`}>
                    {refCount > 0 ? `⚠ 引用异常 (${refCount})` : '✓ 引用可解析'}
                  </span>
                  <span
                    className={`diag-scope-pill ${overflowFrames.length > 0 ? 'warn' : 'pass'}`}
                  >
                    {overflowFrames.length > 0
                      ? `⚠ 布局越界 (${overflowFrames.length})`
                      : '✓ 布局无越界'}
                  </span>
                  <span
                    className='diag-scope-pill pending'
                    title='网页画布无法代替真机实测：以下维度需在目标设备与业务代码中验证'
                  >
                    ○ 设备端未验证
                  </span>
                </div>

                <div
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: 'var(--text-muted)',
                    margin: '6px 0 4px',
                  }}
                >
                  第 2 层 · 交互完整性提示
                </div>
                <div className='diag-scope-grid' data-testid='diag-completeness-summary'>
                  <span
                    className={`diag-scope-pill ${completeness.unreachableScreens.length > 0 ? 'warn' : 'pass'}`}
                  >
                    {completeness.unreachableScreens.length > 0
                      ? `⚠ 不可达页 (${completeness.unreachableScreens.length})`
                      : '✓ 全页可达'}
                  </span>
                  <span
                    className={`diag-scope-pill ${completeness.orphanedTransitions.length > 0 ? 'warn' : 'pass'}`}
                  >
                    {completeness.orphanedTransitions.length > 0
                      ? `⚠ 孤立流转 (${completeness.orphanedTransitions.length})`
                      : '✓ 流转无残留'}
                  </span>
                  <span
                    className={`diag-scope-pill ${completeness.unwiredControls.length > 0 ? 'pending' : 'pass'}`}
                  >
                    {completeness.unwiredControls.length > 0
                      ? `○ 未接逻辑控件 (${completeness.unwiredControls.length})`
                      : '✓ 交互均已接线'}
                  </span>
                  <span
                    className={`diag-scope-pill ${completeness.unverifiedBindings.length > 0 ? 'pending' : 'pass'}`}
                  >
                    {completeness.unverifiedBindings.length > 0
                      ? `○ 未模拟绑定 (${completeness.unverifiedBindings.length})`
                      : '✓ 绑定均已模拟'}
                  </span>
                </div>

                {completeness.unreachableScreens.length > 0 && (
                  <div className='diag-card warning' data-testid='diag-unreachable-screens'>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        [未接入导航] 以下页面无法从入口页到达：
                        {completeness.unreachableScreens.map((u) => `/${u.screenId}`).join(', ')}
                      </span>
                      <button
                        type='button'
                        className='mini-pill-btn'
                        onClick={() =>
                          onSelectNodeLocation(
                            completeness.unreachableScreens[0].screenId,
                            `/${completeness.unreachableScreens[0].screenId}`,
                          )
                        }
                      >
                        去首个页面
                      </button>
                    </div>
                  </div>
                )}

                {completeness.orphanedTransitions.length > 0 && (
                  <div className='diag-card warning' data-testid='diag-orphaned-flows'>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>
                        [残留流转] {completeness.orphanedTransitions.length}{' '}
                        条页面跳转对应的动作已无触发控件（如{' '}
                        <code>{completeness.orphanedTransitions[0].action}</code>）
                      </span>
                      <button
                        type='button'
                        data-testid='btn-cleanup-orphaned-flows'
                        className='mini-pill-btn active'
                        style={{ flexShrink: 0 }}
                        onClick={onCleanupOrphanedFlows}
                      >
                        一键清理
                      </button>
                    </div>
                  </div>
                )}

                {(completeness.unwiredControls.length > 0 ||
                  completeness.unverifiedBindings.length > 0) && (
                  <details className='advanced-details' style={{ marginTop: 4, paddingTop: 5 }}>
                    <summary>
                      查看交互待办明细（{completeness.unwiredControls.length} 控件 ·{' '}
                      {completeness.unverifiedBindings.length} 绑定未模拟）
                    </summary>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 }}>
                      {completeness.unwiredControls.slice(0, 8).map((u) => (
                        <div
                          key={`unwired-${u.nodePath}`}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 10.5,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <span>
                            未接跳转/绑定：{u.nodeId} ({u.nodeType} · /{u.screenId})
                          </span>
                          <button
                            type='button'
                            className='mini-pill-btn'
                            onClick={() => onSelectNodeLocation(u.screenId, u.nodePath)}
                          >
                            定位
                          </button>
                        </div>
                      ))}
                      {completeness.unverifiedBindings.map((ub) => (
                        <div
                          key={`unver-${ub.storeKey}`}
                          style={{ fontSize: 10.5, color: 'var(--text-muted)' }}
                        >
                          未在模拟面板推送验证：<code>{ub.storeKey}</code>（{ub.usageCount} 控件，
                          {ub.screens.map((s) => `/${s}`).join(', ')}）
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                <div className='diag-scope-note' style={{ marginTop: 6 }}>
                  未覆盖范围：真机字库缺字、设备端业务代码绑定、目标板卡内存/帧率与触控外设兼容。
                </div>

                {kernelError && (
                  <div className='diag-card error' data-testid='diag-runtime-error'>
                    <div style={{ fontWeight: 600 }}>✕ 运行解析失败（画布渲染已拦截）</div>
                    <div style={{ marginTop: 3, wordBreak: 'break-word' }}>{kernelError}</div>
                  </div>
                )}

                {totalCount > 0 && (
                  <>
                    {diagnostics.map((d, idx) => (
                      <div
                        key={`diag-${idx}`}
                        className={`diag-card ${d.severity === 'error' ? 'error' : 'warning'}`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'flex-start',
                            gap: 6,
                          }}
                        >
                          <span style={{ wordBreak: 'break-word' }}>
                            [{d.severity === 'error' ? '错误' : '提示'}] {d.path}: {d.message}
                          </span>
                          {d.screenId && d.nodePath && (
                            <button
                              type='button'
                              className='mini-pill-btn'
                              style={{ flexShrink: 0 }}
                              onClick={() => onSelectNodeLocation(d.screenId!, d.nodePath!)}
                            >
                              定位
                            </button>
                          )}
                        </div>
                        {d.fixKind === 'replace-missing-constant' && d.nodePath && d.fixToken && (
                          <button
                            type='button'
                            data-testid={`btn-fix-missing-const-${idx}`}
                            className='mini-pill-btn active'
                            style={{ marginTop: 5 }}
                            onClick={() => onRepairMissingConstant(d.nodePath!, d.fixToken!)}
                          >
                            一键替换为默认深色 #090E17
                          </button>
                        )}
                        {d.fixKind === 'switch-to-zh-font' && d.nodePath && (
                          <button
                            type='button'
                            data-testid={`btn-fix-zh-font-${idx}`}
                            className='mini-pill-btn active'
                            style={{ marginTop: 5 }}
                            onClick={() => onRepairNodeFontToZh(d.nodePath!)}
                          >
                            一键切换为中英混排 (Noto)
                          </button>
                        )}
                        {d.fixKind === 'fix-binding-field' &&
                          d.nodePath &&
                          d.fixToken &&
                          onRepairIncompatibleBindingField && (
                            <button
                              type='button'
                              data-testid={`btn-fix-binding-diag-${idx}`}
                              className='mini-pill-btn active'
                              style={{ marginTop: 5 }}
                              onClick={() =>
                                onRepairIncompatibleBindingField(d.nodePath!, d.fixToken!)
                              }
                            >
                              一键改绑为合法字段
                            </button>
                          )}
                        {d.fixKind === 'split-aot-binding-key' &&
                          d.nodePath &&
                          d.fixToken &&
                          onRepairAotBindingTypeConflict && (
                            <button
                              type='button'
                              data-testid={`btn-fix-aot-key-diag-${idx}`}
                              className='mini-pill-btn active'
                              style={{ marginTop: 5 }}
                              onClick={() =>
                                onRepairAotBindingTypeConflict(d.nodePath!, d.fixToken!)
                              }
                            >
                              拆分为独立文字键 (兼容 AOT 转 C)
                            </button>
                          )}
                      </div>
                    ))}

                    {overflowFrames.map((ov) => {
                      const screenId = ov.path.split('/').filter(Boolean)[0] ?? '';
                      const parts: string[] = [];
                      if (ov.overflowRight > 0) parts.push(`右超 ${ov.overflowRight}px`);
                      if (ov.overflowBottom > 0) parts.push(`下超 ${ov.overflowBottom}px`);
                      if (ov.overflowLeft > 0) parts.push(`左超 ${ov.overflowLeft}px`);
                      if (ov.overflowTop > 0) parts.push(`上超 ${ov.overflowTop}px`);
                      const repairs = overflowRepairsByPath.get(ov.path) ?? [];
                      return (
                        <div
                          key={`ov-${ov.path}`}
                          className='diag-card warning'
                          data-testid={`diag-overflow-${ov.path}`}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <span>
                              [裁切风险] {ov.id} 超出 {canvasResolution.width}×
                              {canvasResolution.height} 屏 ({parts.join(' / ')})
                            </span>
                            <button
                              type='button'
                              className='mini-pill-btn'
                              style={{ flexShrink: 0 }}
                              onClick={() => onSelectNodeLocation(screenId, ov.path)}
                            >
                              定位
                            </button>
                          </div>
                          {repairs.length > 0 && (
                            <div className='repair-suggestions-box'>
                              <div className='repair-suggestions-hint'>
                                修复建议（悬停画布预览，点击应用后可撤销）：
                              </div>
                              <div className='repair-suggestions-row'>
                                {repairs.map((opt) => (
                                  <button
                                    key={opt.id}
                                    type='button'
                                    data-testid={`btn-repair-overflow-${ov.id}-${opt.id}`}
                                    className='mini-pill-btn'
                                    title={opt.detail}
                                    onMouseEnter={() => onPreviewRepairBox(opt.previewBox)}
                                    onMouseLeave={() => onPreviewRepairBox(null)}
                                    onClick={() => {
                                      onPreviewRepairBox(null);
                                      onApplyOverflowRepair(ov, opt);
                                    }}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </aside>
  );
}
