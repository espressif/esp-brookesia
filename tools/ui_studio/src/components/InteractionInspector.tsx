import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Link2,
  Navigation,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  deriveCompanionTextBindingKey,
  getCompatibleBindingFields,
  getRecommendedBindingField,
  isBindingFieldCompatible,
  isCompanionTextBindingKey,
  resolveScreenFlowTransitionForSource,
  type ProjectBindingEntry,
  type ScreenAnimationEntry,
  type ScreenStaggerPresetStyle,
} from '../ir/bundle-ops.ts';
import { tr as translate, useI18n } from '../i18n/index.ts';
import type {
  JsonUiAnimation,
  JsonUiAnimationEasing,
  JsonUiAnimationProperty,
  JsonUiAnimationTrigger,
  JsonUiEventBinding,
  JsonUiEventEffect,
  JsonUiEventEffectType,
  JsonUiEventType,
  JsonUiNode,
  JsonUiScreenAsset,
  JsonUiScreenFlow,
  StudioSidecarMeta,
  WasmResolvedFrame,
} from '../ir/types.ts';

const EVENT_TYPES: JsonUiEventType[] = [
  'clicked',
  'pressed',
  'pressing',
  'pressLost',
  'released',
  'longPressed',
  'longPressedRepeat',
  'valueChanged',
  'focused',
  'defocused',
  'ready',
  'cancel',
  'scroll',
  'gesture',
];

function getEventTypeLabel(eventType: JsonUiEventType): string {
  switch (eventType) {
    case 'clicked':
      return translate('点击', 'Clicked');
    case 'pressed':
      return translate('按下', 'Pressed');
    case 'pressing':
      return translate('按住中', 'Pressing');
    case 'pressLost':
      return translate('移出取消按压', 'Press Lost');
    case 'released':
      return translate('松开', 'Released');
    case 'longPressed':
      return translate('长按', 'Long Pressed');
    case 'longPressedRepeat':
      return translate('长按连发', 'Long Press Repeat');
    case 'valueChanged':
      return translate('数值变化', 'Value Changed');
    case 'focused':
      return translate('获得焦点', 'Focused');
    case 'defocused':
      return translate('失去焦点', 'Defocused');
    case 'ready':
      return translate('确认完成', 'Ready');
    case 'cancel':
      return translate('取消', 'Cancel');
    case 'scroll':
      return translate('滚动', 'Scroll');
    case 'gesture':
      return translate('手势', 'Gesture');
    default:
      return eventType;
  }
}

function getEffectTypeLabel(effectType: JsonUiEventEffectType): string {
  switch (effectType) {
    case 'emitAction':
      return translate('触发动作', 'Emit Action');
    case 'setProperty':
      return translate('设置属性', 'Set Property');
    case 'startAnimation':
      return translate('启动动画', 'Start Animation');
    case 'stopAnimation':
      return translate('停止动画', 'Stop Animation');
    default:
      return effectType;
  }
}

function getAnimTriggers(): Array<{ value: JsonUiAnimationTrigger; label: string }> {
  return [
    { value: 'mount', label: translate('进页面自动播', 'On Page Enter') },
    { value: 'manual', label: translate('手动或点击触发', 'Manual / On Click') },
    { value: 'show', label: translate('控件显示时播', 'When Shown') },
    { value: 'hide', label: translate('控件隐藏时播', 'When Hidden') },
  ];
}

function getAnimProperties(): Array<{
  value: JsonUiAnimationProperty;
  label: string;
  unitHint: string;
}> {
  return [
    {
      value: 'opacity',
      label: translate('透明度', 'Opacity'),
      unitHint: translate('0 全透明 ~ 255 不透明', '0 transparent – 255 opaque'),
    },
    {
      value: 'scale',
      label: translate('缩放比例', 'Scale'),
      unitHint: translate('256 = 100%，205 ≈ 80%', '256 = 100%, 205 ≈ 80%'),
    },
    {
      value: 'angle',
      label: translate('旋转角度', 'Rotation Angle'),
      unitHint: translate('单位：度（360 = 转一圈）', 'Degrees (360 = full turn)'),
    },
    {
      value: 'x',
      label: translate('水平位置 X', 'Position X'),
      unitHint: translate('自由布局 X 像素坐标', 'Free-layout X coordinate (px)'),
    },
    {
      value: 'y',
      label: translate('垂直位置 Y', 'Position Y'),
      unitHint: translate('自由布局 Y 像素坐标', 'Free-layout Y coordinate (px)'),
    },
    {
      value: 'width',
      label: translate('宽度', 'Width'),
      unitHint: translate('像素宽度', 'Width in pixels'),
    },
    {
      value: 'height',
      label: translate('高度', 'Height'),
      unitHint: translate('像素高度', 'Height in pixels'),
    },
    {
      value: 'offsetX',
      label: translate('图片内横移', 'Image Offset X'),
      unitHint: translate('仅图片控件生效', 'Image widgets only'),
    },
    {
      value: 'offsetY',
      label: translate('图片内纵移', 'Image Offset Y'),
      unitHint: translate('仅图片控件生效', 'Image widgets only'),
    },
  ];
}

function getAnimEasings(): Array<{ value: JsonUiAnimationEasing; label: string }> {
  return [
    { value: 'easeOut', label: translate('自然减速（推荐）', 'Ease Out (Recommended)') },
    { value: 'easeInOut', label: translate('柔和起止', 'Ease In-Out') },
    { value: 'overshoot', label: translate('弹性回弹', 'Overshoot') },
    { value: 'bounce', label: translate('俏皮弹跳', 'Bounce') },
    { value: 'linear', label: translate('匀速运动', 'Linear') },
    { value: 'easeIn', label: translate('渐快加速', 'Ease In') },
    { value: 'step', label: translate('瞬间跳变', 'Step') },
  ];
}

function getAnimSpeedPresets(): Array<{ label: string; ms: number }> {
  return [
    { label: translate('极快', 'Snappy'), ms: 180 },
    { label: translate('轻快', 'Quick'), ms: 320 },
    { label: translate('舒缓', 'Smooth'), ms: 550 },
    { label: translate('慢速', 'Slow'), ms: 900 },
  ];
}

function describeAnimationSummary(anim: JsonUiAnimation): string {
  const propLabelMap: Record<JsonUiAnimationProperty, string> = {
    opacity: translate('透明度', 'Opacity'),
    scale: translate('缩放', 'Scale'),
    angle: translate('旋转', 'Rotate'),
    x: translate('横移 X', 'Move X'),
    y: translate('纵移 Y', 'Move Y'),
    width: translate('宽度', 'Width'),
    height: translate('高度', 'Height'),
    offsetX: translate('图偏 X', 'Img Offset X'),
    offsetY: translate('图偏 Y', 'Img Offset Y'),
  };
  const p = propLabelMap[anim.property ?? 'opacity'] ?? anim.property;
  const durSec = ((anim.duration ?? 250) / 1000).toFixed(2).replace(/0$/, '');
  const triggerTag =
    anim.trigger === 'manual'
      ? translate('点击/手动', 'Click/Manual')
      : anim.trigger === 'mount'
        ? translate('入场', 'Mount')
        : anim.trigger === 'show'
          ? translate('显示', 'Show')
          : anim.trigger === 'hide'
            ? translate('隐藏', 'Hide')
            : anim.trigger;
  return `${triggerTag} · ${p} (${durSec}s)`;
}

function getBindingFieldLabels(): Record<string, string> {
  return {
    'labelProps.text': translate('labelProps.text（显示文字）', 'labelProps.text (Display text)'),
    'rangeProps.value': translate(
      'rangeProps.value（数值/进度）',
      'rangeProps.value (Value / progress)',
    ),
    'toggleProps.checked': translate(
      'toggleProps.checked（开关状态）',
      'toggleProps.checked (Toggle state)',
    ),
    'textInputProps.text': translate(
      'textInputProps.text（输入文本）',
      'textInputProps.text (Input text)',
    ),
    'dropdownProps.selectedIndex': translate(
      'dropdownProps.selectedIndex（选中序号）',
      'dropdownProps.selectedIndex (Selected index)',
    ),
    'imageProps.src': translate('imageProps.src（图片源）', 'imageProps.src (Image source)'),
    'commonProps.hidden': translate('commonProps.hidden（隐藏）', 'commonProps.hidden (Hidden)'),
    'commonProps.disabled': translate(
      'commonProps.disabled（禁用）',
      'commonProps.disabled (Disabled)',
    ),
    'style.bgColor': translate('style.bgColor（背景色）', 'style.bgColor (Background color)'),
    'style.textColor': translate('style.textColor（文字色）', 'style.textColor (Text color)'),
    'style.borderColor': translate('style.borderColor（边框色）', 'style.borderColor (Border color)'),
    'style.arcColor': translate('style.arcColor（圆弧色）', 'style.arcColor (Arc color)'),
  };
}

function sampleEasing(easing: JsonUiAnimationEasing, t: number): number {
  switch (easing) {
    case 'easeIn':
      return t * t * t;
    case 'easeOut': {
      const inv = 1 - t;
      return 1 - inv * inv * inv;
    }
    case 'easeInOut':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'overshoot': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    case 'bounce': {
      const n1 = 7.5625;
      const d1 = 2.75;
      if (t < 1 / d1) return n1 * t * t;
      if (t < 2 / d1) {
        const u = t - 1.5 / d1;
        return n1 * u * u + 0.75;
      }
      if (t < 2.5 / d1) {
        const u = t - 2.25 / d1;
        return n1 * u * u + 0.9375;
      }
      const u = t - 2.625 / d1;
      return n1 * u * u + 0.984375;
    }
    case 'step':
      return t >= 1 ? 1 : 0;
    case 'linear':
    default:
      return t;
  }
}

function EasingCurvePreview({ easing }: { easing: JsonUiAnimationEasing }) {
  const w = 64;
  const h = 28;
  const padX = 4;
  const padY = 5;
  const pts: string[] = [];
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const yNorm = sampleEasing(easing, t);
    const px = padX + t * (w - padX * 2);
    const py = h - padY - yNorm * (h - padY * 2);
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return (
    <svg width={w} height={h} className='easing-curve-svg' aria-hidden='true'>
      <line
        x1={padX}
        y1={h - padY}
        x2={w - padX}
        y2={h - padY}
        stroke='var(--border-strong)'
        strokeWidth={0.8}
      />
      <line
        x1={padX}
        y1={padY}
        x2={w - padX}
        y2={padY}
        stroke='var(--border-strong)'
        strokeDasharray='2 2'
        strokeWidth={0.8}
      />
      <polyline
        fill='none'
        stroke='var(--accent-primary)'
        strokeWidth={1.6}
        points={pts.join(' ')}
      />
    </svg>
  );
}

interface InteractionInspectorProps {
  selectedPath: string;
  screenRootPath: string;
  selectedNode: JsonUiNode | null;
  selectedFrame?: WasmResolvedFrame | null;
  selectedParentLayout?: 'none' | 'flex' | 'grid';
  screens: Array<{ filePath: string; screen: JsonUiScreenAsset }>;
  flows?: Array<{ filePath: string; flow: JsonUiScreenFlow }>;
  screenAnimations?: ScreenAnimationEntry[];
  allBindings?: ProjectBindingEntry[];
  simVariables?: Record<string, string>;
  appliedSimVariables?: Record<string, { value: string; pushedAt: number }>;
  onDraftSimVariable?: (storeKey: string, draftValue: string) => void;
  onPushSimVariable?: (storeKey: string, value: string) => void;
  onResetSimVariable?: (storeKey: string) => void;
  onResetAllSimVariables?: () => void;
  onRefreshAllSimVariables?: () => void;
  screenLabels?: Array<{ path: string; id: string; text: string; boundKey?: string }>;
  onBindLabelToStoreKey?: (labelPath: string, storeKey: string) => void;
  sidecarMeta?: StudioSidecarMeta;
  onSelectScreen?: (screenId: string) => void;
  onSelectNodePath?: (nodePath: string) => void;
  onOpenFlowPanel?: () => void;
  onDetachTemplate?: (instancePath: string) => void;
  onMutateSelectedNode: (mutator: (node: JsonUiNode) => JsonUiNode, actionLabel?: string) => void;
  onRenameEventAction?: (eventIdx: number, oldAction: string, newAction: string) => void;
  onRenameAnimationId?: (animIdx: number, oldId: string, newId: string) => boolean | void;
  usedActions?: Set<string>;
  onRemoveEvent?: (eventIdx: number, removedAction?: string) => void;
  onWireNavigateToScreen: (widgetPath: string, targetScreenId: string) => void;
  onPlayAnimationPreview: (targetPath: string, anim: JsonUiAnimation) => void;
  onPlayScreenEntrance?: () => void;
  onApplyScreenStagger?: (style: ScreenStaggerPresetStyle) => void;
  onFastSetBinding: (absolutePath: string, key: string, value: string) => void;
  onSetBindingFormat?: (nodePath: string, fmt: { prefix?: string; suffix?: string } | null) => void;
  onWrapLabelWithUnit?: (labelPath: string, unitText: string) => void;
  onEnableLiveWriteback?: (nodePath: string) => void;
  isInteractiveMode?: boolean;
  onReturnToLiveConsole?: () => void;
}

function BufferedActionInput({
  testId,
  value,
  placeholder,
  validate,
  onCommit,
}: {
  testId: string;
  value: string;
  placeholder: string;
  validate?: (nextValue: string) => string | null;
  onCommit: (nextValue: string) => boolean | void;
}) {
  const [draft, setDraft] = useState(value);
  const [validationError, setValidationError] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  useEffect(() => {
    setDraft(value);
    setValidationError(null);
  }, [value]);

  const flush = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      setDraft(value);
      setValidationError(null);
      return;
    }
    if (draft !== value) {
      if (validate) {
        const err = validate(draft);
        if (err) {
          setDraft(value);
          setValidationError(err);
          return;
        }
      }
      setValidationError(null);
      const ok = onCommit(draft);
      if (ok === false) {
        setDraft(value);
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, width: '100%' }}>
      <input
        data-testid={testId}
        className='prop-input'
        placeholder={placeholder}
        value={draft}
        onFocus={() => {
          cancelledRef.current = false;
          setValidationError(null);
        }}
        onChange={(e) => {
          cancelledRef.current = false;
          setValidationError(null);
          setDraft(e.target.value);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelledRef.current = true;
            setDraft(value);
            setValidationError(null);
            e.currentTarget.blur();
          }
        }}
      />
      {validationError && (
        <span
          data-testid={`${testId}-error`}
          style={{ fontSize: 10, color: '#f87171', lineHeight: 1.3 }}
        >
          {validationError}
        </span>
      )}
    </div>
  );
}

function nextUniqueIdWithPrefix(used: Set<string>, prefix: string): string {
  let n = 1;
  while (used.has(`${prefix}_${n}`)) n += 1;
  return `${prefix}_${n}`;
}

function collectUsedAnimationIds(animations: JsonUiAnimation[] | undefined): Set<string> {
  const ids = new Set<string>();
  for (const a of animations ?? []) {
    const id = (a.id ?? '').trim();
    if (id) ids.add(id);
  }
  return ids;
}

export function InteractionInspector({
  selectedPath,
  screenRootPath,
  selectedNode,
  selectedFrame = null,
  selectedParentLayout = 'none',
  screens,
  flows = [],
  screenAnimations = [],
  allBindings = [],
  simVariables = {},
  appliedSimVariables = {},
  onDraftSimVariable,
  onPushSimVariable,
  onResetSimVariable,
  onResetAllSimVariables,
  onRefreshAllSimVariables,
  screenLabels = [],
  onBindLabelToStoreKey,
  sidecarMeta,
  onSelectScreen,
  onSelectNodePath,
  onOpenFlowPanel,
  onDetachTemplate,
  onMutateSelectedNode,
  onRenameEventAction,
  onRenameAnimationId,
  usedActions,
  onRemoveEvent,
  onWireNavigateToScreen,
  onPlayAnimationPreview,
  onPlayScreenEntrance,
  onApplyScreenStagger,
  onFastSetBinding,
  onSetBindingFormat,
  onWrapLabelWithUnit,
  onEnableLiveWriteback,
  isInteractiveMode = false,
  onReturnToLiveConsole,
}: InteractionInspectorProps) {
  const { tr } = useI18n();
  const animTriggers = getAnimTriggers();
  const animProperties = getAnimProperties();
  const animEasings = getAnimEasings();
  const animSpeedPresets = getAnimSpeedPresets();
  const bindingFieldLabels = getBindingFieldLabels();

  const [navTargetScreen, setNavTargetScreen] = useState<string>(screens[0]?.screen.id ?? '');
  const [newBindField, setNewBindField] = useState<string>(() =>
    getRecommendedBindingField(selectedNode?.type ?? 'label'),
  );
  const [newBindKey, setNewBindKey] = useState<string>('');
  const [linkLabelTarget, setLinkLabelTarget] = useState<string>('');
  const [localSimDrafts, setLocalSimDrafts] = useState<Record<string, string>>({});

  const compatibleBindFields = getCompatibleBindingFields(selectedNode?.type ?? 'label');
  const effectiveLabelTarget = screenLabels.some((l) => l.path === linkLabelTarget)
    ? linkLabelTarget
    : (screenLabels[0]?.path ?? '');

  useEffect(() => {
    const recommended = getRecommendedBindingField(selectedNode?.type ?? 'label');
    setNewBindField(recommended);
    setLinkLabelTarget('');
  }, [selectedPath, selectedNode?.type]);

  const readSimDraft = (storeKey: string) =>
    simVariables[storeKey] ??
    localSimDrafts[storeKey] ??
    appliedSimVariables[storeKey]?.value ??
    '';
  const writeSimDraft = (storeKey: string, val: string) => {
    if (onDraftSimVariable) onDraftSimVariable(storeKey, val);
    else setLocalSimDrafts((prev) => ({ ...prev, [storeKey]: val }));
  };
  const pushSim = (storeKey: string, val: string) => {
    if (onPushSimVariable) {
      onPushSimVariable(storeKey, val);
    } else {
      onFastSetBinding(selectedPath, storeKey, val);
    }
  };

  if (!selectedNode) {
    return (
      <div className='inspector-scroll'>
        <div style={{ padding: 16, fontSize: 12, color: '#64748b' }}>
          {tr(
            '请在画布或图层树选择任意控件以配置事件、页面跳转、动画与数据绑定。',
            'Select any widget on the canvas or layer tree to configure events, navigation, animations, and data bindings.',
          )}
        </div>
      </div>
    );
  }

  const isTemplateRef = selectedNode.type === 'templateRef';
  if (isTemplateRef) {
    return (
      <div className='inspector-scroll'>
        <div style={{ padding: 14, fontSize: 12, color: 'var(--text-purple)', lineHeight: 1.55 }}>
          {tr(
            '当前选中节点是复用组件实例（',
            'The selected node is a reusable component instance (',
          )}
          <code>templateRef</code>
          {tr(
            '）。为避免意外修改其他副本，实例节点暂不单独绑定事件与动画；如需独立配置跳转或动画，可点击下方按钮转为独立节点：',
            '). To avoid modifying other instances unintentionally, events and animations cannot be bound directly. Detach it into a standalone node to configure independently:',
          )}
          {onDetachTemplate && (
            <div style={{ marginTop: 10 }}>
              <button
                type='button'
                data-testid='btn-interaction-detach-template'
                className='studio-btn purple'
                onClick={() => onDetachTemplate(selectedPath)}
              >
                {tr('转为独立节点并配置交互', 'Detach to Configure Interactions')}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const events = Array.isArray(selectedNode.events) ? selectedNode.events : [];
  const animations = Array.isArray(selectedNode.animations) ? selectedNode.animations : [];
  const bindings = selectedNode.bindings ?? {};
  const isRootScreen = selectedPath === screenRootPath;
  const effectiveNavTarget =
    screens.find((s) => s.screen.id === navTargetScreen)?.screen.id ??
    screens.find((s) => `/${s.screen.id}` !== screenRootPath)?.screen.id ??
    screens[0]?.screen.id ??
    '';

  const updateEventAt = (idx: number, patch: Partial<JsonUiEventBinding>) => {
    onMutateSelectedNode((n) => {
      const next = [...(n.events ?? [])];
      next[idx] = { ...next[idx], ...patch };
      return { ...n, events: next };
    });
  };

  const updateAnimationAt = (idx: number, patch: Partial<JsonUiAnimation>) => {
    onMutateSelectedNode((n) => {
      const next = [...(n.animations ?? [])];
      next[idx] = { ...next[idx], ...patch };
      return { ...n, animations: next };
    });
  };

  interface AnimationRecipe {
    id: string;
    category: 'entrance' | 'feedback' | 'loop';
    label: string;
    hint: string;
    wireClick?: boolean;
    build: (idx: number) => JsonUiAnimation;
  }

  const ANIM_RECIPES: AnimationRecipe[] = [
    {
      id: 'fade_in',
      category: 'entrance',
      label: tr('淡入显现', 'Fade In'),
      hint: tr('打开页面时从透明柔和浮现', 'Smoothly fade in from transparent on page enter'),
      build: (idx) => ({
        id: `fade_in_${idx}`,
        trigger: 'mount',
        property: 'opacity',
        fromMode: 'absolute',
        from: 0,
        toMode: 'absolute',
        to: 255,
        duration: 320,
        delay: 0,
        easing: 'easeOut',
        repeat: 0,
        playback: false,
      }),
    },
    {
      id: 'pop_scale',
      category: 'entrance',
      label: tr('弹性弹出', 'Pop Scale'),
      hint: tr(
        '轻微放大并带过冲回弹，适合卡片与主按钮',
        'Scale up with overshoot bounce — ideal for cards and primary buttons',
      ),
      build: (idx) => ({
        id: `pop_scale_${idx}`,
        trigger: 'mount',
        property: 'scale',
        fromMode: 'absolute',
        from: 205,
        toMode: 'absolute',
        to: 256,
        duration: 360,
        delay: 0,
        easing: 'overshoot',
        repeat: 0,
        playback: false,
      }),
    },
    {
      id: 'slide_up',
      category: 'entrance',
      label: tr('上滑入场', 'Slide Up'),
      hint:
        selectedNode.type === 'image'
          ? tr('图片内部从下往上滑入', 'Slide image content upward from below')
          : selectedParentLayout === 'none' && selectedFrame
            ? tr(
                '自由布局控件从下方 28px 顺滑上移就位',
                'Slide free-layout widget up smoothly by 28px into place',
              )
            : tr(
                '自动排队容器下使用柔和浮现放大，不破坏 Flex 排版',
                'Use a subtle scale-in inside auto-layout containers without breaking Flex layout',
              ),
      build: (idx) => {
        if (selectedNode.type === 'image') {
          return {
            id: `slide_up_${idx}`,
            trigger: 'mount',
            property: 'offsetY',
            fromMode: 'absolute',
            from: 32,
            toMode: 'absolute',
            to: 0,
            duration: 340,
            delay: 0,
            easing: 'easeOut',
            repeat: 0,
            playback: false,
          };
        }
        if (selectedParentLayout === 'none' && selectedFrame) {
          return {
            id: `slide_up_${idx}`,
            trigger: 'mount',
            property: 'y',
            fromMode: 'absolute',
            from: Math.round(selectedFrame.localY + 28),
            toMode: 'absolute',
            to: Math.round(selectedFrame.localY),
            duration: 340,
            delay: 0,
            easing: 'easeOut',
            repeat: 0,
            playback: false,
          };
        }
        return {
          id: `slide_up_${idx}`,
          trigger: 'mount',
          property: 'scale',
          fromMode: 'absolute',
          from: 232,
          toMode: 'absolute',
          to: 256,
          duration: 320,
          delay: 0,
          easing: 'easeOut',
          repeat: 0,
          playback: false,
        };
      },
    },
    {
      id: 'tilt_in',
      category: 'entrance',
      label: tr('轻盈转入', 'Tilt In'),
      hint: tr('小角度旋正入场，适合图标或徽章', 'Rotate slightly into place — great for icons and badges'),
      build: (idx) => ({
        id: `tilt_in_${idx}`,
        trigger: 'mount',
        property: 'angle',
        fromMode: 'absolute',
        from: -14,
        toMode: 'absolute',
        to: 0,
        duration: 340,
        delay: 0,
        easing: 'easeOut',
        repeat: 0,
        playback: false,
      }),
    },
    {
      id: 'tap_bounce',
      category: 'feedback',
      label: tr('点击轻弹', 'Tap Bounce'),
      hint: tr(
        '自动绑定点击事件，实测模式下点它立即回弹',
        'Automatically binds a click event; bounces immediately when tapped in Live Play',
      ),
      wireClick: true,
      build: (idx) => ({
        id: `tap_bounce_${idx}`,
        trigger: 'manual',
        property: 'scale',
        fromMode: 'absolute',
        from: 230,
        toMode: 'absolute',
        to: 256,
        duration: 220,
        delay: 0,
        easing: 'overshoot',
        repeat: 0,
        playback: false,
      }),
    },
    {
      id: 'alert_shake',
      category: 'feedback',
      label: tr('提醒抖动', 'Alert Shake'),
      hint: tr(
        '左右轻抖提醒，适合错误提示或报警图标',
        'Subtle side-to-side shake for warnings or alert icons',
      ),
      wireClick: true,
      build: (idx) => ({
        id: `alert_shake_${idx}`,
        trigger: 'manual',
        property: 'angle',
        fromMode: 'absolute',
        from: -9,
        toMode: 'absolute',
        to: 0,
        duration: 340,
        delay: 0,
        easing: 'bounce',
        repeat: 0,
        playback: false,
      }),
    },
    {
      id: 'breath_pulse',
      category: 'loop',
      label: tr('柔和呼吸', 'Breath Pulse'),
      hint: tr(
        '透明度明暗呼吸，适合待机或运行状态指示',
        'Gentle opacity breathing pulse for standby or active status indicators',
      ),
      build: (idx) => ({
        id: `pulse_${idx}`,
        trigger: 'mount',
        property: 'opacity',
        fromMode: 'absolute',
        from: 255,
        toMode: 'absolute',
        to: 115,
        duration: 800,
        delay: 0,
        easing: 'easeInOut',
        repeat: 2,
        playback: true,
      }),
    },
    {
      id: 'spin_loop',
      category: 'loop',
      label: tr('旋转加载', 'Spin Loop'),
      hint: tr(
        '顺时针旋转，适合风扇、刷新图标或等待态',
        'Clockwise rotation for fans, refresh icons, or loading states',
      ),
      build: (idx) => ({
        id: `spin_${idx}`,
        trigger: 'mount',
        property: 'angle',
        fromMode: 'absolute',
        from: 0,
        toMode: 'absolute',
        to: 360,
        duration: 1200,
        delay: 0,
        easing: 'linear',
        repeat: 3,
        playback: false,
      }),
    },
  ];

  const applyAnimationRecipe = (recipe: AnimationRecipe) => {
    const usedIds = collectUsedAnimationIds(animations);
    let candidateIdx = 1;
    let nextAnim = recipe.build(candidateIdx);
    while (nextAnim.id && usedIds.has(nextAnim.id)) {
      candidateIdx += 1;
      nextAnim = recipe.build(candidateIdx);
    }
    onMutateSelectedNode(
      (n) => {
        const currentUsed = collectUsedAnimationIds(n.animations);
        let uniqueAnim = nextAnim;
        if (uniqueAnim.id && currentUsed.has(uniqueAnim.id)) {
          let k = candidateIdx + 1;
          uniqueAnim = recipe.build(k);
          while (uniqueAnim.id && currentUsed.has(uniqueAnim.id)) {
            k += 1;
            uniqueAnim = recipe.build(k);
          }
        }
        const nextAnimations = [...(n.animations ?? []), uniqueAnim];
        if (!recipe.wireClick) {
          return { ...n, animations: nextAnimations };
        }
        const prevEvents = Array.isArray(n.events) ? [...n.events] : [];
        const clickIdx = prevEvents.findIndex((e) => e.type === 'clicked');
        const newEff: JsonUiEventEffect = {
          type: 'startAnimation',
          target: 'self',
          animationId: uniqueAnim.id,
        };
        if (clickIdx >= 0) {
          const prevEffs = Array.isArray(prevEvents[clickIdx].effects)
            ? [...prevEvents[clickIdx].effects!]
            : [];
          prevEvents[clickIdx] = {
            ...prevEvents[clickIdx],
            effects: [...prevEffs, newEff],
          };
        } else {
          prevEvents.push({
            type: 'clicked',
            effects: [newEff],
          });
        }
        return { ...n, animations: nextAnimations, events: prevEvents };
      },
      tr(
        `为 ${selectedNode.id} 添加「${recipe.label}」动画`,
        `Add "${recipe.label}" animation to ${selectedNode.id}`,
      ),
    );
    window.setTimeout(() => {
      onPlayAnimationPreview(selectedPath, nextAnim);
    }, 60);
  };

  const formatScreenName = (screenId: string) => {
    const alias = sidecarMeta?.nodes[`/${screenId}`]?.displayName;
    return alias ? `${alias} (/${screenId})` : `/${screenId}`;
  };

  const currentScreenId = screenRootPath.replace(/^\//, '');
  const wiredNavigations = events
    .map((ev) => {
      const act = typeof ev.action === 'string' ? ev.action.trim() : '';
      if (!act) return null;
      const matchedTransition = resolveScreenFlowTransitionForSource(flows, currentScreenId, act);
      return matchedTransition
        ? { action: act, toScreen: matchedTransition.to, eventType: ev.type }
        : null;
    })
    .filter((x): x is { action: string; toScreen: string; eventType: JsonUiEventType } =>
      Boolean(x),
    );

  return (
    <div className='inspector-scroll' data-testid='interaction-inspector'>
      {isInteractiveMode && (
        <div
          data-testid='interactive-config-mode-notice'
          style={{
            margin: '8px 10px 0',
            padding: '7px 9px',
            borderRadius: 7,
            background: 'rgba(245, 158, 11, 0.12)',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            fontSize: 10.5,
            lineHeight: 1.45,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div>
            <strong style={{ color: 'var(--accent-amber)' }}>
              {tr('当前为「配置区」', 'Config Area Active')}
            </strong>
            {tr(
              '：下方可编辑事件/绑定结构（会修改工程）；如只需',
              ': edits below modify project events/bindings. To simply ',
            )}
            <strong>{tr('操作画布', 'interact with the canvas')}</strong>
            {tr('或', ' or ')}
            <strong>{tr('推送模拟值', 'push simulated values')}</strong>
            {tr('，建议回到实测控制台。', ', return to the Live Play console.')}
          </div>
          {onReturnToLiveConsole && (
            <button
              type='button'
              data-testid='btn-return-to-live-console'
              className='mini-pill-btn active'
              style={{ alignSelf: 'flex-start' }}
              onClick={onReturnToLiveConsole}
            >
              {tr('← 回到「⚡ 实测控制台」', '← Back to "⚡ Live Play Console"')}
            </button>
          )}
        </div>
      )}
      <div className='inspector-hint-box' style={{ margin: '10px 10px 0 10px' }}>
        <strong>{tr('交互说明：', 'Interaction Note: ')}</strong>
        {tr(
          '开关、滑条、输入框在「交互实测」中自带状态变化；下方配置用于在操作时',
          'Switches, sliders, and text inputs update state automatically in Live Play. Configure below to ',
        )}
        <strong>{tr('跳转页面', 'navigate screens')}</strong>
        {tr('或触发', ' or trigger ')}
        <strong>{tr('设备端动作', 'device actions')}</strong>
        {tr('。', '.')}
      </div>

      {/* Quick Screen Navigation Wiring */}
      {!isRootScreen && screens.length > 0 && (
        <div className='inspector-group'>
          <div className='inspector-group-title'>
            <span>
              <Navigation size={11} style={{ verticalAlign: 'text-bottom' }} />{' '}
              {tr('点击跳转页面', 'Click-to-Navigate')}
            </span>
            {onOpenFlowPanel && (
              <button
                type='button'
                className='mini-pill-btn'
                onClick={onOpenFlowPanel}
                title={tr(
                  '在左侧页面流查看全部页面连接图',
                  'View full screen flow graph in the left Flow panel',
                )}
              >
                {tr('查看流转图 →', 'View Flow →')}
              </button>
            )}
          </div>
          {wiredNavigations.length > 0 && (
            <div className='inspector-hint-box' style={{ marginBottom: 7 }}>
              {wiredNavigations.map((nav, idx) => (
                <div
                  key={`${nav.action}-${idx}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span>
                    {tr('点击 ', 'Click ')}
                    <strong>{selectedNode.id}</strong> (<code>{nav.action}</code>) →{' '}
                    <strong>{formatScreenName(nav.toScreen)}</strong>
                  </span>
                  {onSelectScreen && (
                    <button
                      type='button'
                      className='mini-pill-btn'
                      onClick={() => onSelectScreen(nav.toScreen)}
                    >
                      {tr('去目标页', 'Open Target')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 6 }}>
            {tr(
              '选定目标页后点击「绑定跳转」，在「交互实测」模式下点击该控件即可切换页面。',
              'Pick a target screen and click "Bind Navigation" to switch screens when clicking this widget in Live Play.',
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <select
              data-testid='quick-nav-target-select'
              className='prop-select'
              value={effectiveNavTarget}
              onChange={(e) => setNavTargetScreen(e.target.value)}
            >
              {screens.map(({ screen }) => (
                <option key={screen.id} value={screen.id}>
                  {tr(
                    `跳转到 ${formatScreenName(screen.id)}`,
                    `Navigate to ${formatScreenName(screen.id)}`,
                  )}
                </option>
              ))}
            </select>
            <button
              type='button'
              data-testid='btn-quick-wire-nav'
              className='studio-btn active'
              onClick={() => {
                if (effectiveNavTarget) {
                  onWireNavigateToScreen(selectedPath, effectiveNavTarget);
                }
              }}
              title={tr(
                '自动绑定点击事件并在页面流中添加跳转连线',
                'Auto-bind click event and add a transition in the screen flow',
              )}
            >
              <Link2 size={12} /> {tr('绑定跳转', 'Bind Navigation')}
            </button>
          </div>
        </div>
      )}

      {/* Events & Effects */}
      <div className='inspector-group'>
        <div className='inspector-group-title'>
          <span>
            <Zap size={11} style={{ verticalAlign: 'text-bottom' }} />{' '}
            {tr('事件与效果', 'Events & Effects')}
          </span>
          <button
            type='button'
            data-testid='btn-add-event'
            className='mini-pill-btn'
            onClick={() =>
              onMutateSelectedNode((n) => {
                const prev = n.events ?? [];
                const cleanId = (n.id || 'node').replace(/[^a-zA-Z0-9_]/g, '_');
                const taken = new Set<string>(usedActions ?? []);
                for (const ev of prev) {
                  if (ev.action?.trim()) taken.add(ev.action.trim());
                }
                for (const f of flows) {
                  for (const t of f.flow.transitions ?? []) {
                    if (t.action?.trim()) taken.add(t.action.trim());
                  }
                }
                const action = nextUniqueIdWithPrefix(taken, `${cleanId}_action`);
                return {
                  ...n,
                  events: [
                    ...prev,
                    {
                      type: 'clicked',
                      action,
                      effects: [],
                    },
                  ],
                };
              })
            }
          >
            <Plus size={10} /> {tr('添加事件', 'Add Event')}
          </button>
        </div>

        {events.length === 0 ? (
          <div style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.45 }}>
            {selectedNode.type === 'switch' ||
            selectedNode.type === 'slider' ||
            selectedNode.type === 'textInput' ||
            selectedNode.type === 'checkbox'
              ? tr(
                  '当前控件仅启用自带交互（拨动/滑动/输入），尚未绑定页面跳转或业务动作。',
                  'This widget only uses its built-in interaction (toggle/slide/input). No navigation or custom action is bound yet.',
                )
              : tr(
                  '暂无自定义事件；点击右上角「+ 添加事件」或上方「绑定跳转」。',
                  'No custom events yet. Click "+ Add Event" above or "Bind Navigation" to wire a transition.',
                )}
          </div>
        ) : (
          events.map((ev, eIdx) => {
            const effects = Array.isArray(ev.effects) ? ev.effects : [];
            return (
              <div
                key={`ev-${eIdx}`}
                className='interaction-card'
                data-testid={`event-card-${eIdx}`}
              >
                <div className='interaction-card-head'>
                  <select
                    data-testid={`event-type-${eIdx}`}
                    className='prop-select'
                    style={{ width: 124 }}
                    value={ev.type}
                    onChange={(e) =>
                      updateEventAt(eIdx, { type: e.target.value as JsonUiEventType })
                    }
                  >
                    {EVENT_TYPES.map((et) => (
                      <option key={et} value={et}>
                        {getEventTypeLabel(et)}
                      </option>
                    ))}
                  </select>
                  <BufferedActionInput
                    testId={`event-action-${eIdx}`}
                    placeholder={tr(
                      '内部动作标识（回车或失焦生效）',
                      'Action ID (Enter or blur to apply)',
                    )}
                    value={ev.action ?? ''}
                    onCommit={(nextAction) => {
                      const prevAction = ev.action ?? '';
                      if (onRenameEventAction) {
                        onRenameEventAction(eIdx, prevAction, nextAction);
                      } else {
                        updateEventAt(eIdx, { action: nextAction });
                      }
                    }}
                  />
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title={
                      ev.action &&
                      resolveScreenFlowTransitionForSource(flows, currentScreenId, ev.action)
                        ? tr(
                            '删除事件（将同步清理关联的页面流转规则）',
                            'Delete event (also cleans up linked flow transitions)',
                          )
                        : tr('删除事件', 'Delete event')
                    }
                    onClick={() => {
                      if (onRemoveEvent) {
                        onRemoveEvent(eIdx, ev.action);
                      } else {
                        onMutateSelectedNode((n) => ({
                          ...n,
                          events: (n.events ?? []).filter((_, i) => i !== eIdx),
                        }));
                      }
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>

                {ev.action &&
                  (() => {
                    const effective = resolveScreenFlowTransitionForSource(
                      flows,
                      currentScreenId,
                      ev.action,
                    );
                    if (!effective) return null;
                    const targets = `/${effective.to}`;
                    return (
                      <div
                        style={{
                          fontSize: 10,
                          color: 'var(--accent-primary)',
                          marginTop: 4,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <Link2 size={10} />
                        <span>
                          {tr(
                            `已关联页面跳转 → ${targets}（改名或删除会同步维护）`,
                            `Linked navigation → ${targets} (renaming or deleting stays synced)`,
                          )}
                        </span>
                      </div>
                    );
                  })()}

                {/* Local Effects inside Event */}
                <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {effects.map((eff, fIdx) => (
                    <div key={`eff-${fIdx}`} className='effect-subcard'>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <select
                          className='prop-select'
                          value={eff.type}
                          onChange={(e) => {
                            const nextType = e.target.value as JsonUiEventEffectType;
                            const nextEffects = [...effects];
                            if (nextType === 'setProperty') {
                              nextEffects[fIdx] = {
                                type: 'setProperty',
                                target: 'self',
                                field: 'style.opacity',
                                value: 180,
                              };
                            } else if (
                              nextType === 'startAnimation' ||
                              nextType === 'stopAnimation'
                            ) {
                              nextEffects[fIdx] = {
                                type: nextType,
                                target: 'self',
                                animationId: animations[0]?.id ?? 'anim_1',
                              };
                            } else {
                              nextEffects[fIdx] = {
                                type: 'emitAction',
                                action: ev.action || 'custom.action',
                                requireValidPress: true,
                              };
                            }
                            updateEventAt(eIdx, { effects: nextEffects });
                          }}
                        >
                          <option value='emitAction'>{getEffectTypeLabel('emitAction')}</option>
                          <option value='setProperty'>{getEffectTypeLabel('setProperty')}</option>
                          <option value='startAnimation'>
                            {getEffectTypeLabel('startAnimation')}
                          </option>
                          <option value='stopAnimation'>
                            {getEffectTypeLabel('stopAnimation')}
                          </option>
                        </select>
                        <button
                          type='button'
                          className='layer-icon-btn'
                          title={tr('删除效果', 'Delete effect')}
                          onClick={() =>
                            updateEventAt(eIdx, {
                              effects: effects.filter((_, i) => i !== fIdx),
                            })
                          }
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>

                      {eff.type === 'setProperty' && (
                        <div className='prop-grid' style={{ marginTop: 4 }}>
                          <span className='prop-label'>{tr('目标', 'Target')}</span>
                          <input
                            className='prop-input'
                            value={eff.target ?? 'self'}
                            onChange={(e) => {
                              const nextEffects = [...effects];
                              nextEffects[fIdx] = { ...eff, target: e.target.value };
                              updateEventAt(eIdx, { effects: nextEffects });
                            }}
                          />
                          <span className='prop-label'>{tr('字段 / 值', 'Field / Value')}</span>
                          <div className='prop-row-split'>
                            <input
                              className='prop-input'
                              value={eff.field ?? ''}
                              placeholder='style.opacity'
                              onChange={(e) => {
                                const nextEffects = [...effects];
                                nextEffects[fIdx] = { ...eff, field: e.target.value };
                                updateEventAt(eIdx, { effects: nextEffects });
                              }}
                            />
                            <input
                              className='prop-input'
                              value={String(eff.value ?? '')}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const num = Number(raw);
                                const val =
                                  raw === 'true'
                                    ? true
                                    : raw === 'false'
                                      ? false
                                      : raw !== '' && !Number.isNaN(num)
                                        ? num
                                        : raw;
                                const nextEffects = [...effects];
                                nextEffects[fIdx] = { ...eff, value: val };
                                updateEventAt(eIdx, { effects: nextEffects });
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {(eff.type === 'startAnimation' || eff.type === 'stopAnimation') && (
                        <div className='prop-grid' style={{ marginTop: 4 }}>
                          {screenAnimations.length > 0 && (
                            <>
                              <span className='prop-label'>{tr('快捷选择', 'Quick Pick')}</span>
                              <select
                                className='prop-select'
                                value={
                                  eff.target && eff.animationId
                                    ? `${eff.target === 'self' ? selectedPath : eff.target}::${eff.animationId}`
                                    : ''
                                }
                                onChange={(e) => {
                                  if (!e.target.value) return;
                                  const [tPath, animId] = e.target.value.split('::');
                                  const nextEffects = [...effects];
                                  nextEffects[fIdx] = {
                                    ...eff,
                                    target: tPath === selectedPath ? 'self' : tPath,
                                    animationId: animId,
                                  };
                                  updateEventAt(eIdx, { effects: nextEffects });
                                }}
                              >
                                <option value=''>
                                  {tr('选择页面内已有动画...', 'Select an animation on this screen...')}
                                </option>
                                {screenAnimations.map((sa, si) => {
                                  const aid = sa.animation.id || '';
                                  if (!aid) return null;
                                  const isSelf = sa.nodePath === selectedPath;
                                  return (
                                    <option key={`sa-opt-${si}`} value={`${sa.nodePath}::${aid}`}>
                                      {isSelf ? tr('当前控件', 'This widget') : sa.nodeId} · {aid} (
                                      {describeAnimationSummary(sa.animation)})
                                    </option>
                                  );
                                })}
                              </select>
                            </>
                          )}
                          <span className='prop-label'>{tr('目标 / ID', 'Target / ID')}</span>
                          <div className='prop-row-split'>
                            <input
                              className='prop-input'
                              value={eff.target ?? 'self'}
                              onChange={(e) => {
                                const nextEffects = [...effects];
                                nextEffects[fIdx] = { ...eff, target: e.target.value };
                                updateEventAt(eIdx, { effects: nextEffects });
                              }}
                            />
                            <input
                              className='prop-input'
                              value={eff.animationId ?? ''}
                              placeholder={tr('动画 ID', 'Animation ID')}
                              onChange={(e) => {
                                const nextEffects = [...effects];
                                nextEffects[fIdx] = { ...eff, animationId: e.target.value };
                                updateEventAt(eIdx, { effects: nextEffects });
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {eff.type === 'emitAction' && (
                        <div className='prop-grid' style={{ marginTop: 4 }}>
                          <span className='prop-label'>{tr('动作标识', 'Action')}</span>
                          <input
                            className='prop-input'
                            value={eff.action ?? ''}
                            onChange={(e) => {
                              const nextEffects = [...effects];
                              nextEffects[fIdx] = { ...eff, action: e.target.value };
                              updateEventAt(eIdx, { effects: nextEffects });
                            }}
                          />
                        </div>
                      )}
                    </div>
                  ))}

                  <button
                    type='button'
                    data-testid={`btn-add-effect-${eIdx}`}
                    className='mini-pill-btn'
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => {
                      const nextEffects: JsonUiEventEffect[] = [
                        ...effects,
                        animations[0]?.id
                          ? {
                              type: 'startAnimation',
                              target: 'self',
                              animationId: animations[0].id,
                            }
                          : {
                              type: 'setProperty',
                              target: 'self',
                              field: 'style.opacity',
                              value: 180,
                            },
                      ];
                      updateEventAt(eIdx, { effects: nextEffects });
                    }}
                  >
                    {tr('+ 本地效果', '+ Local Effect')}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Animations Studio: Whole-Screen Stagger + Plain-Language Recipes + Mini Visual Timeline */}
      <div className='inspector-group'>
        <div className='inspector-group-title'>
          <span>
            <Sparkles size={11} style={{ verticalAlign: 'text-bottom' }} />{' '}
            {tr('动效编排', 'Motion Choreography')}
          </span>
          <div className='mini-pill-group'>
            {onPlayScreenEntrance && (
              <button
                type='button'
                data-testid='btn-play-screen-entrance'
                className='mini-pill-btn active'
                onClick={onPlayScreenEntrance}
                title={tr(
                  '重新挂载当前页面，一次性预览整页所有控件的入场动效',
                  'Remount this screen to preview all entrance animations together',
                )}
              >
                <Play size={10} /> {tr('试播整页入场', 'Preview Entrance')}
              </button>
            )}
            <button
              type='button'
              data-testid='btn-add-animation'
              className='mini-pill-btn'
              onClick={() =>
                onMutateSelectedNode(
                  (n) => {
                    const prev = n.animations ?? [];
                    const nextId = nextUniqueIdWithPrefix(collectUsedAnimationIds(prev), 'anim');
                    return {
                      ...n,
                      animations: [
                        ...prev,
                        {
                          id: nextId,
                          trigger: 'mount',
                          property: 'opacity',
                          fromMode: 'absolute',
                          from: 80,
                          toMode: 'absolute',
                          to: 255,
                          duration: 320,
                          delay: 0,
                          easing: 'easeOut',
                          repeat: 0,
                          playback: false,
                        },
                      ],
                    };
                  },
                  tr(
                    `为 ${selectedNode.id} 添加自定义动画`,
                    `Add custom animation to ${selectedNode.id}`,
                  ),
                )
              }
            >
              {tr('+ 自定义', '+ Custom')}
            </button>
          </div>
        </div>

        {/* One-Click Whole-Page Stagger Choreography */}
        {onApplyScreenStagger && (
          <div className='anim-stagger-bar'>
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
              {tr(
                '整页一键顺次入场（自动错开每张卡片出场时间）：',
                'One-click staggered page entrance (auto-delays each card):',
              )}
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <button
                type='button'
                data-testid='btn-stagger-fade'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('fade')}
              >
                {tr('✨ 顺次淡入', '✨ Stagger Fade')}
              </button>
              <button
                type='button'
                data-testid='btn-stagger-pop'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('pop')}
              >
                {tr('✨ 顺次弹出', '✨ Stagger Pop')}
              </button>
              <button
                type='button'
                data-testid='btn-stagger-slide'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('slide')}
              >
                {tr('✨ 顺次上滑', '✨ Stagger Slide')}
              </button>
            </div>
          </div>
        )}

        {/* Categorized Non-Designer Animation Recipes for Selected Widget */}
        {!isRootScreen && (
          <div className='anim-recipes-section'>
            {(
              [
                {
                  cat: 'entrance',
                  title: tr('进场出现（点即添加并试播）', 'Entrance (click to add & preview)'),
                },
                {
                  cat: 'feedback',
                  title: tr('点击反馈（自动帮您绑好点击事件）', 'Tap Feedback (auto-wires click)'),
                },
                { cat: 'loop', title: tr('持续状态', 'Ambient Loop') },
              ] as const
            ).map(({ cat, title }) => (
              <div key={cat} style={{ marginBottom: 6 }}>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
                  {title}
                </div>
                <div className='anim-recipe-grid'>
                  {ANIM_RECIPES.filter((r) => r.category === cat).map((recipe) => (
                    <button
                      key={recipe.id}
                      type='button'
                      data-testid={`anim-recipe-${recipe.id}`}
                      className='mini-pill-btn'
                      title={recipe.hint}
                      onClick={() => applyAnimationRecipe(recipe)}
                    >
                      + {recipe.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Mini Visual Screen Timeline */}
        {screenAnimations.length > 0 &&
          (() => {
            const maxSpan = Math.max(
              400,
              ...screenAnimations.map(
                (sa) =>
                  (sa.animation.delay ?? 0) +
                  (sa.animation.duration ?? 250) * (sa.animation.playback ? 2 : 1),
              ),
            );
            return (
              <div className='anim-timeline-box' data-testid='screen-anim-timeline'>
                <div className='anim-timeline-head'>
                  <span>
                    {tr(
                      `本页动效时间线 (${screenAnimations.length} 条)`,
                      `Screen Motion Timeline (${screenAnimations.length})`,
                    )}
                  </span>
                  <span className='tabular-num'>{(maxSpan / 1000).toFixed(2)}s</span>
                </div>
                <div className='anim-timeline-rows'>
                  {screenAnimations.map((sa, idx) => {
                    const delay = sa.animation.delay ?? 0;
                    const dur = Math.max(40, sa.animation.duration ?? 250);
                    const totalDur = dur * (sa.animation.playback ? 2 : 1);
                    const leftPct = Math.min(92, (delay / maxSpan) * 100);
                    const widthPct = Math.max(
                      8,
                      Math.min(100 - leftPct, (totalDur / maxSpan) * 100),
                    );
                    const isSelectedRow = sa.nodePath === selectedPath;
                    const isManual = sa.animation.trigger === 'manual';
                    const summary = describeAnimationSummary(sa.animation);
                    return (
                      <div
                        key={`tl-${sa.nodePath}-${sa.animation.id ?? idx}-${idx}`}
                        className={`anim-timeline-row ${isSelectedRow ? 'is-selected' : ''}`}
                        onClick={() => onSelectNodePath?.(sa.nodePath)}
                        title={tr(
                          `点击选中 ${sa.nodeId} · ${summary}`,
                          `Click to select ${sa.nodeId} · ${summary}`,
                        )}
                      >
                        <span className='anim-tl-name'>{sa.nodeId}</span>
                        <div className='anim-tl-track'>
                          <div
                            className={`anim-tl-bar ${isManual ? 'is-manual' : ''}`}
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          />
                        </div>
                        <button
                          type='button'
                          className='layer-icon-btn'
                          title={tr('单独试播这一条', 'Preview this animation')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayAnimationPreview(sa.nodePath, sa.animation);
                          }}
                        >
                          <Play size={9} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

        {/* Selected Widget's Animation Cards (Friendly copy first, fine-tune numbers collapsible) */}
        {animations.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            {isRootScreen
              ? tr(
                  '当前选中页面本身；可点上方「✨ 顺次淡入/弹出」为整页卡片一键编排入场，或点击画布中的单个控件添加动效。',
                  'The screen itself is selected. Use "✨ Stagger Fade/Pop" above to choreograph cards, or select a widget on the canvas to add motion.',
                )
              : tr(
                  '当前控件暂无动画，点上方任意动效即可添加并在画布上实时预览。',
                  'No animations on this widget yet. Pick any preset above to add and preview live.',
                )}
          </div>
        ) : (
          animations.map((anim, aIdx) => {
            const propMeta =
              animProperties.find((p) => p.value === (anim.property ?? 'opacity')) ??
              animProperties[0];
            const loopMode: 'once' | 'pingpong' | 'repeat' = anim.playback
              ? 'pingpong'
              : (anim.repeat ?? 0) > 0
                ? 'repeat'
                : 'once';
            return (
              <div
                key={`anim-${aIdx}`}
                className='interaction-card'
                data-testid={`anim-card-${aIdx}`}
              >
                <div className='interaction-card-head'>
                  <span
                    style={{
                      flex: 1,
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={anim.id || `anim_${aIdx + 1}`}
                  >
                    {describeAnimationSummary(anim)}
                  </span>
                  <button
                    type='button'
                    data-testid={`btn-play-anim-${aIdx}`}
                    className='mini-pill-btn active'
                    onClick={() => onPlayAnimationPreview(selectedPath, anim)}
                    title={tr(
                      '在画布 LVGL 内核立即播放此动画',
                      'Play this animation immediately in the LVGL canvas',
                    )}
                  >
                    <Play size={10} /> {tr('试播', 'Play')}
                  </button>
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title={tr('删除动画', 'Delete animation')}
                    onClick={() =>
                      onMutateSelectedNode(
                        (n) => ({
                          ...n,
                          animations: (n.animations ?? []).filter((_, i) => i !== aIdx),
                        }),
                        tr(
                          `删除 ${selectedNode.id} 动画`,
                          `Delete animation on ${selectedNode.id}`,
                        ),
                      )
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                </div>

                <div className='prop-grid' style={{ marginTop: 7 }}>
                  <span className='prop-label'>{tr('何时播放', 'Trigger')}</span>
                  <select
                    className='prop-select'
                    value={anim.trigger ?? 'mount'}
                    onChange={(e) =>
                      updateAnimationAt(aIdx, {
                        trigger: e.target.value as JsonUiAnimationTrigger,
                      })
                    }
                  >
                    {animTriggers.map((trig) => (
                      <option key={trig.value} value={trig.value}>
                        {trig.label}
                      </option>
                    ))}
                  </select>

                  <span className='prop-label'>{tr('快慢节奏', 'Pace')}</span>
                  <div className='anim-speed-row'>
                    {animSpeedPresets.map((sp) => (
                      <button
                        key={sp.ms}
                        type='button'
                        className={`mini-pill-btn ${(anim.duration ?? 320) === sp.ms ? 'active' : ''}`}
                        onClick={() => updateAnimationAt(aIdx, { duration: sp.ms })}
                        title={`${sp.ms}ms`}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>

                  <span className='prop-label'>{tr('延迟出场', 'Delay')}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type='range'
                      min={0}
                      max={1000}
                      step={20}
                      style={{ flex: 1, accentColor: 'var(--accent-primary)' }}
                      value={Math.min(1000, anim.delay ?? 0)}
                      onChange={(e) =>
                        updateAnimationAt(aIdx, { delay: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                    <span
                      className='tabular-num'
                      style={{ fontSize: 10.5, color: 'var(--text-secondary)', minWidth: 38 }}
                    >
                      {((anim.delay ?? 0) / 1000).toFixed(2)}s
                    </span>
                  </div>

                  <span className='prop-label'>{tr('动效手感', 'Easing')}</span>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <select
                      data-testid={`anim-easing-${aIdx}`}
                      className='prop-select'
                      value={anim.easing ?? 'easeOut'}
                      onChange={(e) =>
                        updateAnimationAt(aIdx, {
                          easing: e.target.value as JsonUiAnimationEasing,
                        })
                      }
                    >
                      {animEasings.map((es) => (
                        <option key={es.value} value={es.value}>
                          {es.label}
                        </option>
                      ))}
                    </select>
                    <EasingCurvePreview easing={anim.easing ?? 'easeOut'} />
                  </div>

                  <span className='prop-label'>{tr('循环方式', 'Loop')}</span>
                  <div className='mini-pill-group'>
                    <button
                      type='button'
                      className={`mini-pill-btn ${loopMode === 'once' ? 'active' : ''}`}
                      onClick={() => updateAnimationAt(aIdx, { repeat: 0, playback: false })}
                    >
                      {tr('播一次', 'Once')}
                    </button>
                    <button
                      type='button'
                      className={`mini-pill-btn ${loopMode === 'pingpong' ? 'active' : ''}`}
                      onClick={() =>
                        updateAnimationAt(aIdx, {
                          repeat: Math.max(1, anim.repeat ?? 1),
                          playback: true,
                        })
                      }
                    >
                      {tr('往返呼吸', 'Ping-Pong')}
                    </button>
                    <button
                      type='button'
                      className={`mini-pill-btn ${loopMode === 'repeat' ? 'active' : ''}`}
                      onClick={() =>
                        updateAnimationAt(aIdx, {
                          repeat: Math.max(2, anim.repeat ?? 2),
                          playback: false,
                        })
                      }
                    >
                      {tr('连续循环', 'Repeat')}
                    </button>
                  </div>
                </div>

                {/* Collapsible Fine-Tune Engineering Values */}
                <details className='advanced-details' style={{ marginTop: 7, paddingTop: 6 }}>
                  <summary>
                    {tr(
                      `精细参数与起止数值（${propMeta.unitHint}）`,
                      `Fine-tune values (${propMeta.unitHint})`,
                    )}
                  </summary>
                  <div className='prop-grid' style={{ marginTop: 6 }}>
                    <span className='prop-label'>{tr('动画 ID', 'Animation ID')}</span>
                    <BufferedActionInput
                      testId={`anim-id-${aIdx}`}
                      value={anim.id ?? ''}
                      placeholder='anim_1'
                      validate={(nextRaw) => {
                        const trimmedNew = nextRaw.trim();
                        if (!trimmedNew) {
                          return tr('动画 ID 不能为空', 'Animation ID cannot be empty');
                        }
                        const duplicate = animations.some(
                          (a, idx) => idx !== aIdx && (a.id ?? '').trim() === trimmedNew,
                        );
                        if (duplicate) {
                          return tr(
                            `动画 ID "${trimmedNew}" 已存在，请换一个唯一名称`,
                            `Animation ID "${trimmedNew}" already exists on this widget`,
                          );
                        }
                        return null;
                      }}
                      onCommit={(nextRaw) => {
                        const trimmedNew = nextRaw.trim();
                        const trimmedOld = (anim.id ?? '').trim();
                        if (!trimmedNew || trimmedNew === trimmedOld) return;
                        const otherIds = new Set(
                          animations
                            .filter((_, idx) => idx !== aIdx)
                            .map((a) => (a.id ?? '').trim())
                            .filter(Boolean),
                        );
                        if (otherIds.has(trimmedNew)) return;
                        if (onRenameAnimationId) {
                          return onRenameAnimationId(aIdx, trimmedOld, trimmedNew);
                        }
                        onMutateSelectedNode((n) => {
                          const nextAnims = [...(n.animations ?? [])];
                          if (!nextAnims[aIdx]) return n;
                          nextAnims[aIdx] = { ...nextAnims[aIdx], id: trimmedNew };
                          const nextEvents = Array.isArray(n.events)
                            ? n.events.map((ev) =>
                                Array.isArray(ev.effects)
                                  ? {
                                      ...ev,
                                      effects: ev.effects.map((eff) =>
                                        (eff.type === 'startAnimation' ||
                                          eff.type === 'stopAnimation') &&
                                        eff.animationId === trimmedOld &&
                                        (!eff.target ||
                                          eff.target === 'self' ||
                                          eff.target === selectedPath)
                                          ? { ...eff, animationId: trimmedNew }
                                          : eff,
                                      ),
                                    }
                                  : ev,
                              )
                            : n.events;
                          return { ...n, animations: nextAnims, events: nextEvents };
                        });
                      }}
                    />

                    <span className='prop-label'>{tr('变化属性', 'Property')}</span>
                    <select
                      data-testid={`anim-prop-${aIdx}`}
                      className='prop-select'
                      value={anim.property ?? 'opacity'}
                      onChange={(e) =>
                        updateAnimationAt(aIdx, {
                          property: e.target.value as JsonUiAnimationProperty,
                        })
                      }
                    >
                      {animProperties.map((pr) => (
                        <option key={pr.value} value={pr.value}>
                          {pr.label}
                        </option>
                      ))}
                    </select>

                    <span className='prop-label'>{tr('起始值', 'From')}</span>
                    <div className='prop-row-split'>
                      <select
                        className='prop-select'
                        value={anim.fromMode ?? 'absolute'}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, {
                            fromMode: e.target.value as 'absolute' | 'current',
                          })
                        }
                      >
                        <option value='absolute'>{tr('固定值', 'Absolute')}</option>
                        <option value='current'>{tr('当前值', 'Current')}</option>
                      </select>
                      <input
                        type='number'
                        className='prop-input'
                        value={anim.from ?? 0}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, { from: Number(e.target.value) || 0 })
                        }
                      />
                    </div>

                    <span className='prop-label'>{tr('目标值', 'To')}</span>
                    <div className='prop-row-split'>
                      <select
                        className='prop-select'
                        value={anim.toMode ?? 'absolute'}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, {
                            toMode: e.target.value as 'absolute' | 'relative',
                          })
                        }
                      >
                        <option value='absolute'>{tr('目标值', 'Absolute')}</option>
                        <option value='relative'>{tr('相对偏移', 'Relative')}</option>
                      </select>
                      <input
                        type='number'
                        className='prop-input'
                        value={anim.to ?? 255}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, { to: Number(e.target.value) || 0 })
                        }
                      />
                    </div>

                    <span className='prop-label'>
                      {tr('时长 / 延迟 (ms)', 'Duration / Delay (ms)')}
                    </span>
                    <div className='prop-row-split'>
                      <input
                        type='number'
                        min={0}
                        className='prop-input'
                        value={anim.duration ?? 320}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, {
                            duration: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                      <input
                        type='number'
                        min={0}
                        className='prop-input'
                        value={anim.delay ?? 0}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, {
                            delay: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                    </div>

                    <span className='prop-label'>{tr('重复次数', 'Repeats')}</span>
                    <div className='prop-row-split'>
                      <input
                        type='number'
                        min={0}
                        className='prop-input'
                        value={anim.repeat ?? 0}
                        onChange={(e) =>
                          updateAnimationAt(aIdx, {
                            repeat: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                      <label
                        style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}
                      >
                        <input
                          type='checkbox'
                          checked={Boolean(anim.playback)}
                          onChange={(e) => updateAnimationAt(aIdx, { playback: e.target.checked })}
                        />
                        {tr('往返播放', 'Playback')}
                      </label>
                    </div>
                  </div>
                </details>
              </div>
            );
          })
        )}
      </div>

      {/* Data Bindings & Unified Cross-Screen Simulated Variables */}
      <div className='inspector-group'>
        <div className='inspector-group-title'>
          <span>
            <Activity size={11} style={{ verticalAlign: 'text-bottom' }} />{' '}
            {tr('动态数据绑定与状态调试', 'Data Bindings & State Debug')}
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            {onRefreshAllSimVariables && Object.keys(appliedSimVariables).length > 0 && (
              <button
                type='button'
                data-testid='btn-refresh-all-sim-vars'
                className='mini-pill-btn'
                onClick={onRefreshAllSimVariables}
                title={tr(
                  '重新向全工程画布广播全部模拟变量，确保当前渲染态与模拟值完全一致',
                  'Re-broadcast all simulated variables across the project canvas to keep rendering in sync',
                )}
              >
                <RefreshCw size={10} /> {tr('刷新画布', 'Refresh Canvas')}
              </button>
            )}
            {Object.keys(appliedSimVariables).length > 0 && onResetAllSimVariables && (
              <button
                type='button'
                data-testid='btn-reset-all-sim-vars'
                className='mini-pill-btn'
                onClick={onResetAllSimVariables}
                title={tr(
                  '清空所有模拟变量，恢复画布按保存默认值显示',
                  'Clear all simulated variables and restore saved defaults on the canvas',
                )}
              >
                <RotateCcw size={10} /> {tr('重置模拟', 'Reset Sim')}
              </button>
            )}
          </div>
        </div>
        <div className='inspector-hint-box' style={{ fontSize: 10.5, lineHeight: 1.5 }}>
          <div>
            <strong>{tr('保存默认', 'Saved Default')}</strong>
            {tr(
              '：写入 JSON 的初始值，导出后永久保留，不受模拟调试影响。',
              ': initial value written to JSON; persisted on export and unaffected by simulation.',
            )}
          </div>
          <div>
            <strong>{tr('已推模拟', 'Pushed Sim')}</strong>
            {tr(
              '：当前调试会话向全工程（含常驻页/按需页与实测流转）同步推送的临时值。',
              ': temporary value pushed across the project (persistent/on-demand screens and live flows) in this session.',
            )}
          </div>
          <div>
            <strong>{tr('画布渲染', 'Canvas Render')}</strong>
            {tr(
              '：LVGL 模拟器此刻实际渲染状态（已推送时显示模拟值，未推送时显示保存默认）。',
              ': live state rendered by LVGL right now (shows pushed sim value when set, otherwise saved default).',
            )}
          </div>
        </div>

        {Object.entries(bindings).map(([fieldPath, storeKey]) => {
          const matchedEntry = allBindings.find(
            (b) => b.nodePath === selectedPath && b.fieldPath === fieldPath,
          );
          const savedDefault = matchedEntry?.defaultValue ?? tr('(未设默认值)', '(no default)');
          const appliedSim = appliedSimVariables[storeKey];
          const isBoolField =
            fieldPath === 'toggleProps.checked' ||
            fieldPath === 'commonProps.hidden' ||
            fieldPath === 'commonProps.disabled';
          const draftVal = readSimDraft(storeKey);
          const hasUnpushedDraft =
            !isBoolField &&
            draftVal.trim() !== '' &&
            draftVal !== (appliedSim ? appliedSim.value : '');
          const sharedCount = allBindings.filter((b) => b.storeKey === storeKey).length;

          return (
            <div
              key={fieldPath}
              className='interaction-card'
              data-testid={`binding-row-${fieldPath}`}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 4,
                }}
              >
                <span
                  style={{
                    fontSize: 11,
                    fontFamily: 'Consolas, monospace',
                    color: 'var(--accent-primary)',
                  }}
                >
                  {fieldPath} ← <strong>{storeKey}</strong>
                  {sharedCount > 1 && (
                    <span style={{ color: 'var(--text-muted)', marginLeft: 4 }}>
                      {tr(
                        `(全工程 ${sharedCount} 处共享)`,
                        `(${sharedCount} shared in project)`,
                      )}
                    </span>
                  )}
                </span>
                <button
                  type='button'
                  className='layer-icon-btn'
                  title={tr('移除绑定', 'Remove binding')}
                  onClick={() =>
                    onMutateSelectedNode(
                      (n) => {
                        const next = { ...n.bindings };
                        delete next[fieldPath];
                        return { ...n, bindings: next };
                      },
                      tr(
                        `移除 ${selectedNode.id} 绑定 ${storeKey}`,
                        `Remove binding ${storeKey} from ${selectedNode.id}`,
                      ),
                    )
                  }
                >
                  <Trash2 size={10} />
                </button>
              </div>

              <div className='binding-state-trio' data-testid={`binding-state-${storeKey}`}>
                <span
                  title={tr(
                    '写入 JSON 文件的控件默认值，导出时保存此值',
                    'Widget default value written to JSON on export',
                  )}
                >
                  {tr('保存默认: ', 'Saved: ')}
                  <strong>{savedDefault}</strong>
                </span>
                <span
                  title={tr(
                    '当前会话通过模拟按钮推送给全工程运行时的值',
                    'Value pushed to project runtime during this debug session',
                  )}
                >
                  {tr('已推模拟: ', 'Pushed: ')}
                  <strong>{appliedSim ? appliedSim.value : tr('未推送', 'Not pushed')}</strong>
                </span>
                <span
                  title={tr(
                    'LVGL 画布此刻实际渲染的值（有模拟值优先显示模拟值，否则显示保存默认）',
                    'Actual value rendered in LVGL right now (pushed sim takes precedence over saved default)',
                  )}
                  style={{
                    color: appliedSim ? 'var(--accent-emerald)' : 'var(--text-muted)',
                  }}
                >
                  {tr('画布渲染: ', 'Rendered: ')}
                  <strong>{appliedSim ? appliedSim.value : savedDefault}</strong>
                </span>
              </div>
              {!isBindingFieldCompatible(selectedNode.type, fieldPath) &&
                (() => {
                  const availableField = getCompatibleBindingFields(selectedNode.type).find(
                    (f) => !(f in bindings),
                  );
                  return (
                    <div
                      className='diag-card warning'
                      data-testid={`binding-incompatible-warning-${fieldPath}`}
                      style={{ margin: '4px 0' }}
                    >
                      <div style={{ marginBottom: 4 }}>
                        ⚠ <strong>{selectedNode.type}</strong>{' '}
                        {tr('控件不支持绑定字段 ', 'widget does not support binding field ')}
                        <code>{fieldPath}</code>
                        {tr('，推送 ', '; pushing ')}
                        <code>{storeKey}</code>
                        {tr(' 时该控件不会刷新！', ' will not update this widget!')}
                      </div>
                      <button
                        type='button'
                        data-testid={`btn-fix-binding-field-${fieldPath}`}
                        className='mini-pill-btn active'
                        onClick={() => {
                          onMutateSelectedNode(
                            (n) => {
                              const next = { ...n.bindings };
                              delete next[fieldPath];
                              const targetField = getCompatibleBindingFields(n.type).find(
                                (f) => !(f in next),
                              );
                              if (targetField) {
                                next[targetField] = storeKey;
                              }
                              return { ...n, bindings: next };
                            },
                            availableField
                              ? tr(
                                  `将 ${selectedNode.id} 绑定字段改绑为 ${availableField}`,
                                  `Rebind ${selectedNode.id} field to ${availableField}`,
                                )
                              : tr(
                                  `移除 ${selectedNode.id} 无效绑定 ${fieldPath}`,
                                  `Remove invalid binding ${fieldPath} from ${selectedNode.id}`,
                                ),
                          );
                        }}
                      >
                        {availableField
                          ? tr(`一键改绑为 ${availableField}`, `Rebind to ${availableField}`)
                          : tr(`移除无效绑定 ${fieldPath}`, `Remove invalid binding ${fieldPath}`)}
                      </button>
                    </div>
                  );
                })()}
              {hasUnpushedDraft && (
                <div
                  data-testid={`binding-unpushed-hint-${storeKey}`}
                  style={{ fontSize: 10, color: 'var(--accent-amber)', marginBottom: 4 }}
                >
                  {tr(
                    `输入框草稿「${draftVal}」尚未推送到画布，点击右侧「推送」生效`,
                    `Draft value "${draftVal}" is not pushed yet — click "Push" to apply`,
                  )}
                </div>
              )}
              {(fieldPath === 'rangeProps.value' ||
                fieldPath === 'toggleProps.checked' ||
                fieldPath === 'dropdownProps.selectedIndex' ||
                fieldPath === 'textInputProps.text') &&
                (() => {
                  const hasValueChangedAction = Boolean(
                    selectedNode.events?.some(
                      (ev) => ev.type === 'valueChanged' && Boolean(ev.action?.trim()),
                    ),
                  );
                  return hasValueChangedAction ? (
                    <div
                      data-testid={`live-writeback-ready-${storeKey}`}
                      style={{
                        fontSize: 10,
                        color: 'var(--accent-emerald)',
                        marginBottom: 4,
                        lineHeight: 1.4,
                      }}
                    >
                      ✓{' '}
                      {tr(
                        '实测交互回写已就绪：拖动/操作时自动把实时值写回 ',
                        'Live writeback ready: interacting writes live values back to ',
                      )}
                      <code>{storeKey}</code>
                      {tr(
                        ' 并联动同变量控件（本地预览辅助）',
                        ' and syncs widgets bound to the same variable (local preview helper)',
                      )}
                    </div>
                  ) : (
                    <div
                      data-testid={`live-writeback-prompt-${storeKey}`}
                      style={{
                        marginBottom: 4,
                        padding: '4px 6px',
                        borderRadius: 5,
                        background: 'rgba(245, 158, 11, 0.1)',
                        border: '1px solid rgba(245, 158, 11, 0.28)',
                        fontSize: 10,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {tr('本地实测操作需先挂载 ', 'Local Live Play requires a ')}
                        <code>valueChanged</code>
                        {tr(' 动作才会回写变量', ' action to write back variable changes')}
                      </span>
                      <button
                        type='button'
                        data-testid={`btn-enable-live-writeback-${storeKey}`}
                        className='mini-pill-btn active'
                        onClick={() => {
                          if (onEnableLiveWriteback) {
                            onEnableLiveWriteback(selectedPath);
                          } else {
                            const baseAction = `${selectedNode.id || selectedNode.type}_changed`;
                            onMutateSelectedNode(
                              (n) => ({
                                ...n,
                                events: [
                                  ...(n.events ?? []),
                                  { type: 'valueChanged', action: baseAction },
                                ],
                              }),
                              tr(
                                `为 ${selectedNode.id} 启用实测拖动回写`,
                                `Enable live writeback on ${selectedNode.id}`,
                              ),
                            );
                          }
                        }}
                      >
                        {tr('一键启用拖动联动', 'Enable Live Sync')}
                      </button>
                    </div>
                  );
                })()}
              {fieldPath === 'labelProps.text' &&
                onSetBindingFormat &&
                (() => {
                  const fmt = sidecarMeta?.bindingFormats?.[selectedPath] ?? {};
                  const curPrefix = fmt.prefix ?? '';
                  const curSuffix = fmt.suffix ?? '';
                  const sampleRaw = appliedSim?.value ?? '65';
                  const previewFormatted = `${curPrefix}${sampleRaw}${curSuffix}`;
                  const unitPresets = [
                    { id: '无', label: tr('无', 'None'), suffix: '' },
                    { id: '%', label: '%', suffix: '%' },
                    { id: '°C', label: '°C', suffix: '°C' },
                    { id: 'lux', label: 'lux', suffix: ' lux' },
                    { id: '档', label: tr('档', 'Lv'), suffix: tr('档', ' Lv') },
                    { id: 'W', label: 'W', suffix: 'W' },
                  ];
                  return (
                    <div
                      data-testid={`binding-format-bar-${storeKey}`}
                      style={{
                        marginTop: 4,
                        marginBottom: 4,
                        padding: '5px 7px',
                        borderRadius: 6,
                        background: 'rgba(16, 185, 129, 0.08)',
                        border: '1px solid rgba(16, 185, 129, 0.24)',
                        fontSize: 10.5,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                          {tr('格式：', 'Format: ')}
                          <code>{`${curPrefix}${tr('{值}', '{val}')}${curSuffix}`}</code> →{' '}
                          <strong>{previewFormatted}</strong>
                        </span>
                        {curSuffix && onWrapLabelWithUnit && (
                          <button
                            type='button'
                            data-testid={`btn-split-unit-label-${storeKey}`}
                            className='mini-pill-btn'
                            title={tr(
                              '把文字拆为「动态数值 + 静态单位」横向行，ESP32 真机无需额外格式化代码即可原样显示单位',
                              'Split text into a "dynamic value + static unit" row so ESP32 firmware displays the unit without formatting code',
                            )}
                            onClick={() => onWrapLabelWithUnit(selectedPath, curSuffix)}
                          >
                            {tr('拆成 数值+单位 行', 'Split Value + Unit Row')}
                          </button>
                        )}
                      </div>
                      <div className='mini-pill-group' style={{ flexWrap: 'wrap' }}>
                        {unitPresets.map((u) => (
                          <button
                            key={u.id}
                            type='button'
                            data-testid={`btn-unit-${u.id}-${storeKey}`}
                            className={`mini-pill-btn ${curSuffix === u.suffix ? 'active' : ''}`}
                            onClick={() =>
                              onSetBindingFormat(
                                selectedPath,
                                curPrefix || u.suffix
                                  ? { prefix: curPrefix, suffix: u.suffix }
                                  : null,
                              )
                            }
                          >
                            {u.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                        <input
                          data-testid={`input-format-prefix-${storeKey}`}
                          className='prop-input'
                          placeholder={tr('前缀（如 开度 ）', 'Prefix (e.g. Level )')}
                          value={curPrefix}
                          onChange={(e) => {
                            const nextPre = e.target.value;
                            onSetBindingFormat(
                              selectedPath,
                              nextPre || curSuffix ? { prefix: nextPre, suffix: curSuffix } : null,
                            );
                          }}
                        />
                        <input
                          data-testid={`input-format-suffix-${storeKey}`}
                          className='prop-input'
                          placeholder={tr('单位后缀（如 % / °C）', 'Unit suffix (e.g. % / °C)')}
                          value={curSuffix}
                          onChange={(e) => {
                            const nextSuf = e.target.value;
                            onSetBindingFormat(
                              selectedPath,
                              curPrefix || nextSuf ? { prefix: curPrefix, suffix: nextSuf } : null,
                            );
                          }}
                        />
                      </div>
                      <div style={{ fontSize: 9.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                        {tr('一句话区分：', 'Quick note: ')}
                        <strong>{tr('保存默认', 'Saved Default')}</strong>
                        {tr(
                          '是写进工程文件的初始文字，',
                          ' is the initial text saved in the project file, while ',
                        )}
                        <strong>{tr('当前模拟值', 'Current Sim Value')}</strong>
                        {tr(
                          '是临时推送或拖动时的预览值，不覆盖原文件。真机零代码带单位可点右上「拆成 数值+单位 行」。',
                          ' is a temporary preview value when pushing or dragging and never overwrites the file. Click "Split Value + Unit Row" above for zero-code units on device.',
                        )}
                      </div>
                    </div>
                  );
                })()}
              {fieldPath === 'rangeProps.value' &&
                onBindLabelToStoreKey &&
                screenLabels.length > 0 && (
                  <div
                    data-testid={`slider-label-sync-helper-${storeKey}`}
                    style={{
                      marginTop: 4,
                      marginBottom: 4,
                      padding: '5px 7px',
                      borderRadius: 6,
                      background: 'rgba(56, 189, 248, 0.08)',
                      border: '1px solid rgba(56, 189, 248, 0.22)',
                      fontSize: 10.5,
                    }}
                  >
                    <div style={{ marginBottom: 4, color: 'var(--text-secondary)' }}>
                      {tr('数值联动：把本页文字的 ', "Value sync: bind this screen label's ")}
                      <code>labelProps.text</code>
                      {tr(' 绑定为 ', ' to ')}
                      <code>{deriveCompanionTextBindingKey(storeKey)}</code>
                      {tr('（与数值键 ', ' (separate from numeric key ')}
                      <code>{storeKey}</code>
                      {tr(
                        ' 分离以兼容 AOT 转 C，本地推送与拖动自动联动）',
                        ' for AOT-to-C compatibility; local pushes and drags sync automatically)',
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <select
                        data-testid={`select-sync-label-${storeKey}`}
                        className='prop-select'
                        style={{ flex: 1 }}
                        value={effectiveLabelTarget}
                        onChange={(e) => setLinkLabelTarget(e.target.value)}
                      >
                        {screenLabels.map((lbl) => (
                          <option key={lbl.path} value={lbl.path}>
                            {tr(
                              `${lbl.id}「${lbl.text.slice(0, 12)}」`,
                              `${lbl.id} "${lbl.text.slice(0, 12)}"`,
                            )}
                            {lbl.boundKey &&
                            (lbl.boundKey === storeKey ||
                              isCompanionTextBindingKey(storeKey, lbl.boundKey))
                              ? tr(' ✓已联动', ' ✓ Synced')
                              : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type='button'
                        data-testid={`btn-sync-label-${storeKey}`}
                        className='mini-pill-btn active'
                        onClick={() => {
                          if (effectiveLabelTarget) {
                            onBindLabelToStoreKey(effectiveLabelTarget, storeKey);
                          }
                        }}
                      >
                        {tr('一键同绑文字', 'Sync Label')}
                      </button>
                    </div>
                  </div>
                )}

              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                {isBoolField ? (
                  <div className='mini-pill-group' style={{ flex: 1 }}>
                    <button
                      type='button'
                      data-testid={`binding-sim-bool-true-${storeKey}`}
                      className={`mini-pill-btn ${appliedSim?.value === 'true' ? 'active' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => {
                        writeSimDraft(storeKey, 'true');
                        pushSim(storeKey, 'true');
                      }}
                    >
                      {tr('模拟 true (开)', 'Sim true (On)')}
                    </button>
                    <button
                      type='button'
                      data-testid={`binding-sim-bool-false-${storeKey}`}
                      className={`mini-pill-btn ${appliedSim?.value === 'false' ? 'active' : ''}`}
                      style={{ flex: 1 }}
                      onClick={() => {
                        writeSimDraft(storeKey, 'false');
                        pushSim(storeKey, 'false');
                      }}
                    >
                      {tr('模拟 false (关)', 'Sim false (Off)')}
                    </button>
                  </div>
                ) : (
                  <>
                    <input
                      data-testid={`binding-sim-input-${storeKey}`}
                      className='prop-input'
                      placeholder={tr(
                        '输入模拟值实时推给画布...',
                        'Enter simulated value to push live...',
                      )}
                      value={draftVal}
                      onChange={(e) => writeSimDraft(storeKey, e.target.value)}
                    />
                    <button
                      type='button'
                      data-testid={`binding-sim-push-${storeKey}`}
                      className='mini-pill-btn active'
                      onClick={() => pushSim(storeKey, draftVal)}
                    >
                      <Send size={10} /> {tr('推送', 'Push')}
                    </button>
                  </>
                )}
                {appliedSim && onResetSimVariable && (
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title={tr(
                      '清除此变量的模拟值，恢复显示保存默认值',
                      'Clear this simulated value and restore saved default',
                    )}
                    onClick={() => onResetSimVariable(storeKey)}
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 4, marginTop: 6 }}>
          <select
            data-testid='select-new-binding-field'
            className='prop-select'
            value={
              compatibleBindFields.includes(newBindField)
                ? newBindField
                : (compatibleBindFields[0] ?? 'commonProps.hidden')
            }
            onChange={(e) => setNewBindField(e.target.value)}
            title={tr(
              `仅列出当前 ${selectedNode.type} 控件支持的合法绑定字段`,
              `Only compatible binding fields for ${selectedNode.type} widgets are listed`,
            )}
          >
            {compatibleBindFields.map((f) => (
              <option key={f} value={f}>
                {bindingFieldLabels[f] ?? f}
              </option>
            ))}
          </select>
          <input
            data-testid='input-new-binding-key'
            className='prop-input'
            placeholder={tr(
              '变量名（如 demo_curtain_open）',
              'Variable key (e.g. demo_curtain_open)',
            )}
            value={newBindKey}
            onChange={(e) => setNewBindKey(e.target.value)}
          />
          <button
            type='button'
            data-testid='btn-add-binding'
            className='mini-pill-btn'
            disabled={!newBindKey.trim()}
            onClick={() => {
              const cleanKey = newBindKey.trim();
              if (!cleanKey) return;
              const resolvedField = compatibleBindFields.includes(newBindField)
                ? newBindField
                : (compatibleBindFields[0] ?? 'commonProps.hidden');
              onMutateSelectedNode(
                (n) => ({
                  ...n,
                  bindings: { ...n.bindings, [resolvedField]: cleanKey },
                }),
                tr(
                  `为 ${selectedNode.id} 绑定 ${resolvedField} ← ${cleanKey}`,
                  `Bind ${selectedNode.id} ${resolvedField} ← ${cleanKey}`,
                ),
              );
              setNewBindKey('');
            }}
          >
            {tr('+ 绑定', '+ Bind')}
          </button>
        </div>

        {/* Project-wide Unified Simulated Variables Overview */}
        {allBindings.length > 0 &&
          (() => {
            const grouped = new Map<string, { entries: ProjectBindingEntry[]; isBool: boolean }>();
            for (const b of allBindings) {
              const prev = grouped.get(b.storeKey) ?? { entries: [], isBool: false };
              prev.entries.push(b);
              if (
                b.fieldPath === 'toggleProps.checked' ||
                b.fieldPath === 'commonProps.hidden' ||
                b.fieldPath === 'commonProps.disabled'
              ) {
                prev.isBool = true;
              }
              grouped.set(b.storeKey, prev);
            }
            return (
              <div className='sim-vars-overview' data-testid='sim-variables-panel'>
                <div className='anim-timeline-head'>
                  <span>
                    {tr(
                      `全工程模拟变量面板 (${grouped.size} 个变量)`,
                      `Project Simulated Variables (${grouped.size})`,
                    )}
                  </span>
                  <span style={{ color: 'var(--text-muted)' }}>
                    {tr('跨页共享生效', 'Shared across screens')}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {Array.from(grouped.entries()).map(([storeKey, info]) => {
                    const applied = appliedSimVariables[storeKey];
                    const screenList = Array.from(new Set(info.entries.map((e) => e.screenId)));
                    const draftVal = readSimDraft(storeKey);
                    return (
                      <div key={`simvar-${storeKey}`} className='sim-var-row'>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontSize: 10.5,
                          }}
                        >
                          <strong
                            style={{
                              fontFamily: 'Consolas, monospace',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {storeKey}
                          </strong>
                          <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                            {tr(
                              `${info.entries.length} 控件`,
                              `${info.entries.length} ${info.entries.length === 1 ? 'widget' : 'widgets'}`,
                            )}{' '}
                            · {screenList.map((s) => `/${s}`).join(', ')}
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                          {info.isBool ? (
                            <>
                              <button
                                type='button'
                                className={`mini-pill-btn ${applied?.value === 'true' ? 'active' : ''}`}
                                onClick={() => {
                                  writeSimDraft(storeKey, 'true');
                                  pushSim(storeKey, 'true');
                                }}
                              >
                                true
                              </button>
                              <button
                                type='button'
                                className={`mini-pill-btn ${applied?.value === 'false' ? 'active' : ''}`}
                                onClick={() => {
                                  writeSimDraft(storeKey, 'false');
                                  pushSim(storeKey, 'false');
                                }}
                              >
                                false
                              </button>
                            </>
                          ) : (
                            <>
                              <input
                                className='prop-input'
                                style={{ height: 22, fontSize: 11 }}
                                placeholder={tr('模拟值...', 'Sim value...')}
                                value={draftVal}
                                onChange={(e) => writeSimDraft(storeKey, e.target.value)}
                              />
                              <button
                                type='button'
                                className='mini-pill-btn active'
                                onClick={() => pushSim(storeKey, draftVal)}
                              >
                                {tr('推送', 'Push')}
                              </button>
                            </>
                          )}
                          <span
                            style={{
                              marginLeft: 'auto',
                              fontSize: 10,
                              color: applied ? 'var(--accent-emerald)' : 'var(--text-muted)',
                            }}
                          >
                            {applied
                              ? tr(`已推: ${applied.value}`, `Pushed: ${applied.value}`)
                              : tr('默认值', 'Default')}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
      </div>
    </div>
  );
}
