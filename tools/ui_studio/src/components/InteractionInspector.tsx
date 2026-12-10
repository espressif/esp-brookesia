import { useEffect, useState } from 'react';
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
  type ProjectBindingEntry,
  type ScreenAnimationEntry,
  type ScreenStaggerPresetStyle,
} from '../ir/bundle-ops.ts';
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

const ANIM_TRIGGERS: Array<{ value: JsonUiAnimationTrigger; label: string }> = [
  { value: 'mount', label: '进页面自动播 (mount)' },
  { value: 'manual', label: '手动或点击触发 (manual)' },
  { value: 'show', label: '控件显示时播 (show)' },
  { value: 'hide', label: '控件隐藏时播 (hide)' },
];

const ANIM_PROPERTIES: Array<{
  value: JsonUiAnimationProperty;
  label: string;
  unitHint: string;
}> = [
  { value: 'opacity', label: '透明度 (opacity)', unitHint: '0 全透明 ~ 255 不透明' },
  { value: 'scale', label: '缩放比例 (scale)', unitHint: '256 = 100%，205 ≈ 80%' },
  { value: 'angle', label: '旋转角度 (angle)', unitHint: '单位：度（360 = 转一圈）' },
  { value: 'x', label: '水平位置 (x)', unitHint: '自由布局 X 像素坐标' },
  { value: 'y', label: '垂直位置 (y)', unitHint: '自由布局 Y 像素坐标' },
  { value: 'width', label: '宽度 (width)', unitHint: '像素宽度' },
  { value: 'height', label: '高度 (height)', unitHint: '像素高度' },
  { value: 'offsetX', label: '图片内横移 (offsetX)', unitHint: '仅 Image 控件生效' },
  { value: 'offsetY', label: '图片内纵移 (offsetY)', unitHint: '仅 Image 控件生效' },
];

const ANIM_EASINGS: Array<{ value: JsonUiAnimationEasing; label: string }> = [
  { value: 'easeOut', label: '自然减速 (推荐)' },
  { value: 'easeInOut', label: '柔和起止 (easeInOut)' },
  { value: 'overshoot', label: '弹性回弹 (overshoot)' },
  { value: 'bounce', label: '俏皮弹跳 (bounce)' },
  { value: 'linear', label: '匀速运动 (linear)' },
  { value: 'easeIn', label: '渐快加速 (easeIn)' },
  { value: 'step', label: '瞬间跳变 (step)' },
];

const ANIM_SPEED_PRESETS = [
  { label: '极快', ms: 180 },
  { label: '轻快', ms: 320 },
  { label: '舒缓', ms: 550 },
  { label: '慢速', ms: 900 },
] as const;

function describeAnimationSummary(anim: JsonUiAnimation): string {
  const propLabelMap: Record<JsonUiAnimationProperty, string> = {
    opacity: '透明度',
    scale: '缩放',
    angle: '旋转',
    x: '横移 X',
    y: '纵移 Y',
    width: '宽度',
    height: '高度',
    offsetX: '图偏 X',
    offsetY: '图偏 Y',
  };
  const p = propLabelMap[anim.property ?? 'opacity'] ?? anim.property;
  const durSec = ((anim.duration ?? 250) / 1000).toFixed(2).replace(/0$/, '');
  const triggerTag =
    anim.trigger === 'manual' ? '点击/手动' : anim.trigger === 'mount' ? '入场' : anim.trigger;
  return `${triggerTag} · ${p} (${durSec}s)`;
}

const BINDING_FIELD_LABELS: Record<string, string> = {
  'labelProps.text': 'labelProps.text（显示文字）',
  'rangeProps.value': 'rangeProps.value（数值/进度）',
  'toggleProps.checked': 'toggleProps.checked（开关状态）',
  'textInputProps.text': 'textInputProps.text（输入文本）',
  'dropdownProps.selectedIndex': 'dropdownProps.selectedIndex（选中序号）',
  'imageProps.src': 'imageProps.src（图片源）',
  'commonProps.hidden': 'commonProps.hidden（隐藏）',
  'commonProps.disabled': 'commonProps.disabled（禁用）',
  'style.bgColor': 'style.bgColor（背景色）',
  'style.textColor': 'style.textColor（文字色）',
  'style.borderColor': 'style.borderColor（边框色）',
  'style.arcColor': 'style.arcColor（圆弧色）',
};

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
  onCommit,
}: {
  testId: string;
  value: string;
  placeholder: string;
  onCommit: (nextValue: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const flush = () => {
    if (draft !== value) {
      onCommit(draft);
    }
  };

  return (
    <input
      data-testid={testId}
      className='prop-input'
      placeholder={placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={flush}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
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
          请在画布或图层树选择任意控件以配置事件、页面跳转、动画与数据绑定。
        </div>
      </div>
    );
  }

  const isTemplateRef = selectedNode.type === 'templateRef';
  if (isTemplateRef) {
    return (
      <div className='inspector-scroll'>
        <div style={{ padding: 14, fontSize: 12, color: 'var(--text-purple)', lineHeight: 1.55 }}>
          当前选中节点是复用组件实例（<code>templateRef</code>
          ）。为避免意外修改其他副本，实例节点暂不单独绑定事件与动画；如需独立配置跳转或动画，可点击下方按钮转为独立节点：
          {onDetachTemplate && (
            <div style={{ marginTop: 10 }}>
              <button
                type='button'
                data-testid='btn-interaction-detach-template'
                className='studio-btn purple'
                onClick={() => onDetachTemplate(selectedPath)}
              >
                转为独立节点并配置交互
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
      label: '淡入显现',
      hint: '打开页面时从透明柔和浮现',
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
      label: '弹性弹出',
      hint: '轻微放大并带过冲回弹，适合卡片与主按钮',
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
      label: '上滑入场',
      hint:
        selectedNode.type === 'image'
          ? '图片内部从下往上滑入'
          : selectedParentLayout === 'none' && selectedFrame
            ? '自由布局控件从下方 28px 顺滑上移就位'
            : '自动排队容器下使用柔和浮现放大，不破坏 Flex 排版',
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
      label: '轻盈转入',
      hint: '小角度旋正入场，适合图标或徽章',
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
      label: '点击轻弹',
      hint: '自动绑定点击事件，实测模式下点它立即回弹',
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
      label: '提醒抖动',
      hint: '左右轻抖提醒，适合错误提示或报警图标',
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
      label: '柔和呼吸',
      hint: '透明度明暗呼吸，适合待机或运行状态指示',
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
      label: '旋转加载',
      hint: '顺时针旋转，适合风扇、刷新图标或等待态',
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
    const nextAnim = recipe.build(animations.length + 1);
    onMutateSelectedNode((n) => {
      const nextAnimations = [...(n.animations ?? []), nextAnim];
      if (!recipe.wireClick) {
        return { ...n, animations: nextAnimations };
      }
      const prevEvents = Array.isArray(n.events) ? [...n.events] : [];
      const clickIdx = prevEvents.findIndex((e) => e.type === 'clicked');
      const newEff: JsonUiEventEffect = {
        type: 'startAnimation',
        target: 'self',
        animationId: nextAnim.id,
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
    }, `为 ${selectedNode.id} 添加「${recipe.label}」动画`);
    window.setTimeout(() => {
      onPlayAnimationPreview(selectedPath, nextAnim);
    }, 60);
  };

  const formatScreenName = (screenId: string) => {
    const alias = sidecarMeta?.nodes[`/${screenId}`]?.displayName;
    return alias ? `${alias} (/${screenId})` : `/${screenId}`;
  };

  const currentScreenId = screenRootPath.replace(/^\//, '');
  const mainTransitions = flows[0]?.flow?.transitions ?? [];
  const wiredNavigations = events
    .map((ev) => {
      const act = typeof ev.action === 'string' ? ev.action.trim() : '';
      if (!act) return null;
      const tr = mainTransitions.find(
        (t) =>
          t.action === act && (!t.from || t.from.length === 0 || t.from.includes(currentScreenId)),
      );
      return tr ? { action: act, toScreen: tr.to, eventType: ev.type } : null;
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
            <strong style={{ color: 'var(--accent-amber)' }}>当前为「配置区」</strong>
            ：下方可编辑事件/绑定结构（会修改工程）；如只需<strong>操作画布</strong>或
            <strong>推送模拟值</strong>，建议回到实测控制台。
          </div>
          {onReturnToLiveConsole && (
            <button
              type='button'
              data-testid='btn-return-to-live-console'
              className='mini-pill-btn active'
              style={{ alignSelf: 'flex-start' }}
              onClick={onReturnToLiveConsole}
            >
              ← 回到「⚡ 实测控制台」
            </button>
          )}
        </div>
      )}
      <div className='inspector-hint-box' style={{ margin: '10px 10px 0 10px' }}>
        <strong>交互说明：</strong>
        开关、滑条、输入框在「交互实测」中自带状态变化；下方配置用于在操作时
        <strong>跳转页面</strong>或触发<strong>设备端动作</strong>。
      </div>

      {/* Quick Screen Navigation Wiring */}
      {!isRootScreen && screens.length > 0 && (
        <div className='inspector-group'>
          <div className='inspector-group-title'>
            <span>
              <Navigation size={11} style={{ verticalAlign: 'text-bottom' }} /> 点击跳转页面
            </span>
            {onOpenFlowPanel && (
              <button
                type='button'
                className='mini-pill-btn'
                onClick={onOpenFlowPanel}
                title='在左侧页面流查看全部页面连接图'
              >
                查看流转图 →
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
                    点击 <strong>{selectedNode.id}</strong> (<code>{nav.action}</code>) →{' '}
                    <strong>{formatScreenName(nav.toScreen)}</strong>
                  </span>
                  {onSelectScreen && (
                    <button
                      type='button'
                      className='mini-pill-btn'
                      onClick={() => onSelectScreen(nav.toScreen)}
                    >
                      去目标页
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 6 }}>
            选定目标页后点击「绑定跳转」，在「交互实测」模式下点击该控件即可切换页面。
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
                  跳转到 {formatScreenName(screen.id)}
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
              title='自动绑定点击事件并在页面流中添加跳转连线'
            >
              <Link2 size={12} /> 绑定跳转
            </button>
          </div>
        </div>
      )}

      {/* Events & Effects */}
      <div className='inspector-group'>
        <div className='inspector-group-title'>
          <span>
            <Zap size={11} style={{ verticalAlign: 'text-bottom' }} /> 事件与效果 (events)
          </span>
          <button
            type='button'
            data-testid='btn-add-event'
            className='mini-pill-btn'
            onClick={() =>
              onMutateSelectedNode((n) => {
                const prev = n.events ?? [];
                const suffix = prev.length + 1;
                const cleanId = (n.id || 'node').replace(/[^a-zA-Z0-9_]/g, '_');
                return {
                  ...n,
                  events: [
                    ...prev,
                    {
                      type: 'clicked',
                      action: `${cleanId}_action_${suffix}`,
                      effects: [],
                    },
                  ],
                };
              })
            }
          >
            <Plus size={10} /> 添加事件
          </button>
        </div>

        {events.length === 0 ? (
          <div style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.45 }}>
            {selectedNode.type === 'switch' ||
            selectedNode.type === 'slider' ||
            selectedNode.type === 'textInput' ||
            selectedNode.type === 'checkbox'
              ? '当前控件仅启用自带交互（拨动/滑动/输入），尚未绑定页面跳转或业务动作。'
              : '暂无自定义事件；点击右上角「+ 添加事件」或上方「绑定跳转」。'}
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
                        {et}
                      </option>
                    ))}
                  </select>
                  <BufferedActionInput
                    testId={`event-action-${eIdx}`}
                    placeholder='内部动作标识 (回车或失焦生效)'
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
                      ev.action && mainTransitions.some((t) => t.action === ev.action)
                        ? '删除事件（将同步清理关联的页面流转规则）'
                        : '删除事件'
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
                    const linked = mainTransitions.filter((t) => t.action === ev.action);
                    if (linked.length === 0) return null;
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
                          已关联页面跳转 → {linked.map((l) => `/${l.to}`).join(', ')}
                          （改名或删除会同步维护）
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
                          <option value='emitAction'>emitAction</option>
                          <option value='setProperty'>setProperty</option>
                          <option value='startAnimation'>startAnimation</option>
                          <option value='stopAnimation'>stopAnimation</option>
                        </select>
                        <button
                          type='button'
                          className='layer-icon-btn'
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
                          <span className='prop-label'>target</span>
                          <input
                            className='prop-input'
                            value={eff.target ?? 'self'}
                            onChange={(e) => {
                              const nextEffects = [...effects];
                              nextEffects[fIdx] = { ...eff, target: e.target.value };
                              updateEventAt(eIdx, { effects: nextEffects });
                            }}
                          />
                          <span className='prop-label'>field/val</span>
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
                              <span className='prop-label'>快捷选择</span>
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
                                <option value=''>选择页面内已有动画...</option>
                                {screenAnimations.map((sa, si) => {
                                  const aid = sa.animation.id || '';
                                  if (!aid) return null;
                                  const isSelf = sa.nodePath === selectedPath;
                                  return (
                                    <option key={`sa-opt-${si}`} value={`${sa.nodePath}::${aid}`}>
                                      {isSelf ? '当前控件' : sa.nodeId} · {aid} (
                                      {describeAnimationSummary(sa.animation)})
                                    </option>
                                  );
                                })}
                              </select>
                            </>
                          )}
                          <span className='prop-label'>目标 / ID</span>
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
                              placeholder='animationId'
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
                          <span className='prop-label'>action</span>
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
                    + 本地效果 (Effect)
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
            <Sparkles size={11} style={{ verticalAlign: 'text-bottom' }} /> 动效编排
          </span>
          <div className='mini-pill-group'>
            {onPlayScreenEntrance && (
              <button
                type='button'
                data-testid='btn-play-screen-entrance'
                className='mini-pill-btn active'
                onClick={onPlayScreenEntrance}
                title='重新挂载当前页面，一次性预览整页所有控件的入场动效'
              >
                <Play size={10} /> 试播整页入场
              </button>
            )}
            <button
              type='button'
              data-testid='btn-add-animation'
              className='mini-pill-btn'
              onClick={() =>
                onMutateSelectedNode((n) => {
                  const prev = n.animations ?? [];
                  return {
                    ...n,
                    animations: [
                      ...prev,
                      {
                        id: `anim_${prev.length + 1}`,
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
                }, `为 ${selectedNode.id} 添加自定义动画`)
              }
            >
              + 自定义
            </button>
          </div>
        </div>

        {/* One-Click Whole-Page Stagger Choreography */}
        {onApplyScreenStagger && (
          <div className='anim-stagger-bar'>
            <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
              整页一键顺次入场（自动错开每张卡片出场时间）：
            </div>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <button
                type='button'
                data-testid='btn-stagger-fade'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('fade')}
              >
                ✨ 顺次淡入
              </button>
              <button
                type='button'
                data-testid='btn-stagger-pop'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('pop')}
              >
                ✨ 顺次弹出
              </button>
              <button
                type='button'
                data-testid='btn-stagger-slide'
                className='mini-pill-btn'
                onClick={() => onApplyScreenStagger('slide')}
              >
                ✨ 顺次上滑
              </button>
            </div>
          </div>
        )}

        {/* Categorized Non-Designer Animation Recipes for Selected Widget */}
        {!isRootScreen && (
          <div className='anim-recipes-section'>
            {(
              [
                { cat: 'entrance', title: '进场出现（点即添加并试播）' },
                { cat: 'feedback', title: '点击反馈（自动帮您绑好点击事件）' },
                { cat: 'loop', title: '持续状态' },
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
                  <span>本页动效时间线 ({screenAnimations.length} 条)</span>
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
                    return (
                      <div
                        key={`tl-${sa.nodePath}-${sa.animation.id ?? idx}-${idx}`}
                        className={`anim-timeline-row ${isSelectedRow ? 'is-selected' : ''}`}
                        onClick={() => onSelectNodePath?.(sa.nodePath)}
                        title={`点击选中 ${sa.nodeId} · ${describeAnimationSummary(sa.animation)}`}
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
                          title='单独试播这一条'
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

        {/* Selected Widget's Animation Cards (Plain Chinese first, fine-tune numbers collapsible) */}
        {animations.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
            {isRootScreen
              ? '当前选中页面本身；可点上方「✨ 顺次淡入/弹出」为整页卡片一键编排入场，或点击画布中的单个控件添加动效。'
              : '当前控件暂无动画，点上方任意动效即可添加并在画布上实时预览。'}
          </div>
        ) : (
          animations.map((anim, aIdx) => {
            const propMeta =
              ANIM_PROPERTIES.find((p) => p.value === (anim.property ?? 'opacity')) ??
              ANIM_PROPERTIES[0];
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
                    title='在画布 LVGL 内核立即播放此动画'
                  >
                    <Play size={10} /> 试播
                  </button>
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title='删除动画'
                    onClick={() =>
                      onMutateSelectedNode(
                        (n) => ({
                          ...n,
                          animations: (n.animations ?? []).filter((_, i) => i !== aIdx),
                        }),
                        `删除 ${selectedNode.id} 动画`,
                      )
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                </div>

                <div className='prop-grid' style={{ marginTop: 7 }}>
                  <span className='prop-label'>何时播放</span>
                  <select
                    className='prop-select'
                    value={anim.trigger ?? 'mount'}
                    onChange={(e) =>
                      updateAnimationAt(aIdx, {
                        trigger: e.target.value as JsonUiAnimationTrigger,
                      })
                    }
                  >
                    {ANIM_TRIGGERS.map((tr) => (
                      <option key={tr.value} value={tr.value}>
                        {tr.label}
                      </option>
                    ))}
                  </select>

                  <span className='prop-label'>快慢节奏</span>
                  <div className='anim-speed-row'>
                    {ANIM_SPEED_PRESETS.map((sp) => (
                      <button
                        key={sp.label}
                        type='button'
                        className={`mini-pill-btn ${(anim.duration ?? 320) === sp.ms ? 'active' : ''}`}
                        onClick={() => updateAnimationAt(aIdx, { duration: sp.ms })}
                        title={`${sp.ms}ms`}
                      >
                        {sp.label}
                      </button>
                    ))}
                  </div>

                  <span className='prop-label'>延迟出场</span>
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

                  <span className='prop-label'>动效手感</span>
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
                      {ANIM_EASINGS.map((es) => (
                        <option key={es.value} value={es.value}>
                          {es.label}
                        </option>
                      ))}
                    </select>
                    <EasingCurvePreview easing={anim.easing ?? 'easeOut'} />
                  </div>

                  <span className='prop-label'>循环方式</span>
                  <div className='mini-pill-group'>
                    <button
                      type='button'
                      className={`mini-pill-btn ${loopMode === 'once' ? 'active' : ''}`}
                      onClick={() => updateAnimationAt(aIdx, { repeat: 0, playback: false })}
                    >
                      播一次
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
                      往返呼吸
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
                      连续循环
                    </button>
                  </div>
                </div>

                {/* Collapsible Fine-Tune Engineering Values */}
                <details className='advanced-details' style={{ marginTop: 7, paddingTop: 6 }}>
                  <summary>精细参数与起止数值 ({propMeta.unitHint})</summary>
                  <div className='prop-grid' style={{ marginTop: 6 }}>
                    <span className='prop-label'>动画 ID</span>
                    <input
                      data-testid={`anim-id-${aIdx}`}
                      className='prop-input'
                      value={anim.id ?? ''}
                      placeholder='anim_1'
                      onChange={(e) => updateAnimationAt(aIdx, { id: e.target.value })}
                    />

                    <span className='prop-label'>变化属性</span>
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
                      {ANIM_PROPERTIES.map((pr) => (
                        <option key={pr.value} value={pr.value}>
                          {pr.label}
                        </option>
                      ))}
                    </select>

                    <span className='prop-label'>起始值</span>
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
                        <option value='absolute'>固定值 (absolute)</option>
                        <option value='current'>当前值 (current)</option>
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

                    <span className='prop-label'>目标值</span>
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
                        <option value='absolute'>目标值 (absolute)</option>
                        <option value='relative'>相对偏移 (relative)</option>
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

                    <span className='prop-label'>时长 / 延迟(ms)</span>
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

                    <span className='prop-label'>重复次数</span>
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
                        往返播放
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
            <Activity size={11} style={{ verticalAlign: 'text-bottom' }} /> 动态数据绑定与状态调试
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            {onRefreshAllSimVariables && Object.keys(appliedSimVariables).length > 0 && (
              <button
                type='button'
                data-testid='btn-refresh-all-sim-vars'
                className='mini-pill-btn'
                onClick={onRefreshAllSimVariables}
                title='重新向全工程画布广播全部模拟变量，确保当前渲染态与模拟值完全一致'
              >
                <RefreshCw size={10} /> 刷新画布
              </button>
            )}
            {Object.keys(appliedSimVariables).length > 0 && onResetAllSimVariables && (
              <button
                type='button'
                data-testid='btn-reset-all-sim-vars'
                className='mini-pill-btn'
                onClick={onResetAllSimVariables}
                title='清空所有模拟变量，恢复画布按保存默认值显示'
              >
                <RotateCcw size={10} /> 重置模拟
              </button>
            )}
          </div>
        </div>
        <div className='inspector-hint-box' style={{ fontSize: 10.5, lineHeight: 1.5 }}>
          <div>
            <strong>保存默认</strong>：写入 JSON 的初始值，导出后永久保留，不受模拟调试影响。
          </div>
          <div>
            <strong>已推模拟</strong>
            ：当前调试会话向全工程（含常驻页/按需页与实测流转）同步推送的临时值。
          </div>
          <div>
            <strong>画布渲染</strong>：LVGL
            模拟器此刻实际渲染状态（已推送时显示模拟值，未推送时显示保存默认）。
          </div>
        </div>

        {Object.entries(bindings).map(([fieldPath, storeKey]) => {
          const matchedEntry = allBindings.find(
            (b) => b.nodePath === selectedPath && b.fieldPath === fieldPath,
          );
          const savedDefault = matchedEntry?.defaultValue ?? '(未设默认值)';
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
                      (全工程 {sharedCount} 处共享)
                    </span>
                  )}
                </span>
                <button
                  type='button'
                  className='layer-icon-btn'
                  title='移除绑定'
                  onClick={() =>
                    onMutateSelectedNode((n) => {
                      const next = { ...n.bindings };
                      delete next[fieldPath];
                      return { ...n, bindings: next };
                    }, `移除 ${selectedNode.id} 绑定 ${storeKey}`)
                  }
                >
                  <Trash2 size={10} />
                </button>
              </div>

              <div className='binding-state-trio' data-testid={`binding-state-${storeKey}`}>
                <span title='写入 JSON 文件的控件默认值，导出时保存此值'>
                  保存默认: <strong>{savedDefault}</strong>
                </span>
                <span title='当前会话通过模拟按钮推送给全工程运行时的值'>
                  已推模拟: <strong>{appliedSim ? appliedSim.value : '未推送'}</strong>
                </span>
                <span
                  title='LVGL 画布此刻实际渲染的值（有模拟值优先显示模拟值，否则显示保存默认）'
                  style={{
                    color: appliedSim ? 'var(--accent-emerald)' : 'var(--text-muted)',
                  }}
                >
                  画布渲染: <strong>{appliedSim ? appliedSim.value : savedDefault}</strong>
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
                        ⚠ <strong>{selectedNode.type}</strong> 控件不支持绑定字段{' '}
                        <code>{fieldPath}</code>，推送 <code>{storeKey}</code> 时该控件不会刷新！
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
                              ? `将 ${selectedNode.id} 绑定字段改绑为 ${availableField}`
                              : `移除 ${selectedNode.id} 无效绑定 ${fieldPath}`,
                          );
                        }}
                      >
                        {availableField
                          ? `一键改绑为 ${availableField}`
                          : `移除无效绑定 ${fieldPath}`}
                      </button>
                    </div>
                  );
                })()}
              {hasUnpushedDraft && (
                <div
                  data-testid={`binding-unpushed-hint-${storeKey}`}
                  style={{ fontSize: 10, color: 'var(--accent-amber)', marginBottom: 4 }}
                >
                  输入框草稿「{draftVal}」尚未推送到画布，点击右侧「推送」生效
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
                      ✓ 实测交互回写已就绪：拖动/操作时自动把实时值写回 <code>{storeKey}</code>{' '}
                      并联动同变量控件（本地预览辅助）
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
                        本地实测操作需先挂载 <code>valueChanged</code> 动作才会回写变量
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
                              `为 ${selectedNode.id} 启用实测拖动回写`,
                            );
                          }
                        }}
                      >
                        一键启用拖动联动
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
                          格式：<code>{`${curPrefix}{值}${curSuffix}`}</code> →{' '}
                          <strong>{previewFormatted}</strong>
                        </span>
                        {curSuffix && onWrapLabelWithUnit && (
                          <button
                            type='button'
                            data-testid={`btn-split-unit-label-${storeKey}`}
                            className='mini-pill-btn'
                            title='把文字拆为「动态数值 + 静态单位」横向行，ESP32 真机无需额外格式化代码即可原样显示单位'
                            onClick={() => onWrapLabelWithUnit(selectedPath, curSuffix)}
                          >
                            拆成 数值+单位 行
                          </button>
                        )}
                      </div>
                      <div className='mini-pill-group' style={{ flexWrap: 'wrap' }}>
                        {[
                          { label: '无', suffix: '' },
                          { label: '%', suffix: '%' },
                          { label: '°C', suffix: '°C' },
                          { label: 'lux', suffix: ' lux' },
                          { label: '档', suffix: '档' },
                          { label: 'W', suffix: 'W' },
                        ].map((u) => (
                          <button
                            key={u.label}
                            type='button'
                            data-testid={`btn-unit-${u.label}-${storeKey}`}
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
                          placeholder='前缀 (如 开度 )'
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
                          placeholder='单位后缀 (如 % / °C)'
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
                        一句话区分：<strong>保存默认</strong>是写进工程文件的初始文字，
                        <strong>当前模拟值</strong>
                        是临时推送或拖动时的预览值，不覆盖原文件。真机零代码带单位可点右上「拆成
                        数值+单位 行」。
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
                      数值联动：把本页文字的 <code>labelProps.text</code> 绑定为{' '}
                      <code>{deriveCompanionTextBindingKey(storeKey)}</code>（与数值键{' '}
                      <code>{storeKey}</code> 分离以兼容 AOT 转 C，本地推送与拖动自动联动）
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
                            {lbl.id}「{lbl.text.slice(0, 12)}」
                            {lbl.boundKey &&
                            (lbl.boundKey === storeKey ||
                              isCompanionTextBindingKey(storeKey, lbl.boundKey))
                              ? ' ✓已联动'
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
                        一键同绑文字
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
                      模拟 true (开)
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
                      模拟 false (关)
                    </button>
                  </div>
                ) : (
                  <>
                    <input
                      data-testid={`binding-sim-input-${storeKey}`}
                      className='prop-input'
                      placeholder='输入模拟值实时推给画布...'
                      value={draftVal}
                      onChange={(e) => writeSimDraft(storeKey, e.target.value)}
                    />
                    <button
                      type='button'
                      data-testid={`binding-sim-push-${storeKey}`}
                      className='mini-pill-btn active'
                      onClick={() => pushSim(storeKey, draftVal)}
                    >
                      <Send size={10} /> 推送
                    </button>
                  </>
                )}
                {appliedSim && onResetSimVariable && (
                  <button
                    type='button'
                    className='layer-icon-btn'
                    title='清除此变量的模拟值，恢复显示保存默认值'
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
            title={`仅列出当前 ${selectedNode.type} 控件支持的合法绑定字段`}
          >
            {compatibleBindFields.map((f) => (
              <option key={f} value={f}>
                {BINDING_FIELD_LABELS[f] ?? f}
              </option>
            ))}
          </select>
          <input
            data-testid='input-new-binding-key'
            className='prop-input'
            placeholder='变量名 (如 demo_curtain_open)'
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
                `为 ${selectedNode.id} 绑定 ${resolvedField} ← ${cleanKey}`,
              );
              setNewBindKey('');
            }}
          >
            + 绑定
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
                  <span>全工程模拟变量面板 ({grouped.size} 个变量)</span>
                  <span style={{ color: 'var(--text-muted)' }}>跨页共享生效</span>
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
                            {info.entries.length} 控件 · {screenList.map((s) => `/${s}`).join(', ')}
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
                                placeholder='模拟值...'
                                value={draftVal}
                                onChange={(e) => writeSimDraft(storeKey, e.target.value)}
                              />
                              <button
                                type='button'
                                className='mini-pill-btn active'
                                onClick={() => pushSim(storeKey, draftVal)}
                              >
                                推送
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
                            {applied ? `已推: ${applied.value}` : '默认值'}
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
