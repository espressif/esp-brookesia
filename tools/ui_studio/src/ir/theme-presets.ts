import { tr } from '../i18n/index.ts';
import type {
  JsonUiNode,
  JsonUiPackageBundle,
  JsonUiScreenAsset,
  JsonUiTemplateAsset,
} from './types.ts';

export interface SemanticThemePreset {
  id: string;
  name: string;
  mode: 'dark' | 'light';
  colors: {
    bgCanvas: string;
    surfaceCard: string;
    surfaceElevated: string;
    borderSubtle: string;
    accentCyan: string;
    accentEmerald: string;
    accentAmber: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
  };
}

export const SEMANTIC_THEME_PRESETS: SemanticThemePreset[] = [
  {
    id: 'dark_cyan',
    get name() {
      return tr('海湾深蓝', 'Deep Bay Blue');
    },
    mode: 'dark',
    colors: {
      bgCanvas: '#090E17',
      surfaceCard: '#121B2B',
      surfaceElevated: '#1A263C',
      borderSubtle: '#263654',
      accentCyan: '#38BDF8',
      accentEmerald: '#34D399',
      accentAmber: '#FBBF24',
      textPrimary: '#F8FAFC',
      textSecondary: '#94A3B8',
      textMuted: '#64748B',
    },
  },
  {
    id: 'light_clean',
    get name() {
      return tr('极简浅灰', 'Minimal Light Gray');
    },
    mode: 'light',
    colors: {
      bgCanvas: '#F1F5F9',
      surfaceCard: '#FFFFFF',
      surfaceElevated: '#E2E8F0',
      borderSubtle: '#CBD5E1',
      accentCyan: '#0284C7',
      accentEmerald: '#059669',
      accentAmber: '#D97706',
      textPrimary: '#0F172A',
      textSecondary: '#475569',
      textMuted: '#64748B',
    },
  },
  {
    id: 'emerald_dark',
    get name() {
      return tr('工业墨绿', 'Industrial Emerald');
    },
    mode: 'dark',
    colors: {
      bgCanvas: '#07110E',
      surfaceCard: '#0F221C',
      surfaceElevated: '#17332A',
      borderSubtle: '#244C40',
      accentCyan: '#34D399',
      accentEmerald: '#10B981',
      accentAmber: '#FBBF24',
      textPrimary: '#ECFDF5',
      textSecondary: '#A7F3D0',
      textMuted: '#6EE7B7',
    },
  },
  {
    id: 'amber_night',
    get name() {
      return tr('暖琥珀夜', 'Warm Amber Night');
    },
    mode: 'dark',
    colors: {
      bgCanvas: '#130E09',
      surfaceCard: '#211811',
      surfaceElevated: '#2E2218',
      borderSubtle: '#4A3626',
      accentCyan: '#F59E0B',
      accentEmerald: '#34D399',
      accentAmber: '#FB923C',
      textPrimary: '#FFFBEB',
      textSecondary: '#FDE68A',
      textMuted: '#D97706',
    },
  },
  {
    id: 'violet_dusk',
    get name() {
      return tr('极光紫韵', 'Aurora Violet');
    },
    mode: 'dark',
    colors: {
      bgCanvas: '#0F0B1A',
      surfaceCard: '#1A142D',
      surfaceElevated: '#251D40',
      borderSubtle: '#3B2F63',
      accentCyan: '#A855F7',
      accentEmerald: '#34D399',
      accentAmber: '#FBBF24',
      textPrimary: '#FAF5FF',
      textSecondary: '#C4B5FD',
      textMuted: '#8B5CF6',
    },
  },
  {
    id: 'high_contrast',
    get name() {
      return tr('高对比护眼', 'High Contrast');
    },
    mode: 'dark',
    colors: {
      bgCanvas: '#000000',
      surfaceCard: '#111111',
      surfaceElevated: '#1F1F1F',
      borderSubtle: '#52525B',
      accentCyan: '#22D3EE',
      accentEmerald: '#4ADE80',
      accentAmber: '#FACC15',
      textPrimary: '#FFFFFF',
      textSecondary: '#E4E4E7',
      textMuted: '#A1A1AA',
    },
  },
];

const STARTER_CANVAS_HEXES = new Set(['#090E17', '#050810', '#0B1120']);
const STARTER_CARD_HEXES = new Set(['#121B2B', '#111A2C', '#152036']);
const STARTER_PRIMARY_TEXT_HEXES = new Set(['#F8FAFC']);
const STARTER_SECONDARY_TEXT_HEXES = new Set(['#94A3B8']);

export interface SemanticThemeTokenDiff {
  key: keyof SemanticThemePreset['colors'];
  label: string;
  before: string | null;
  after: string;
  changed: boolean;
}

export interface PreservedCustomColorEntry {
  location: string;
  prop: string;
  color: string;
}

export interface SemanticThemeImpact {
  preset: SemanticThemePreset;
  tokenDiffs: SemanticThemeTokenDiff[];
  changedTokenCount: number;
  followingRefCount: number;
  migratedStarterColorCount: number;
  preservedCustomColors: PreservedCustomColorEntry[];
  screenCount: number;
  templateCount: number;
}

const TOKEN_LABELS: Array<{ key: keyof SemanticThemePreset['colors']; zh: string; en: string }> = [
  { key: 'bgCanvas', zh: '画布背景', en: 'Canvas Background' },
  { key: 'surfaceCard', zh: '卡片表面', en: 'Card Surface' },
  { key: 'surfaceElevated', zh: '浮层表面', en: 'Elevated Surface' },
  { key: 'borderSubtle', zh: '边框线', en: 'Subtle Border' },
  { key: 'accentCyan', zh: '主强调色', en: 'Primary Accent' },
  { key: 'textPrimary', zh: '主文字', en: 'Primary Text' },
  { key: 'textSecondary', zh: '次文字', en: 'Secondary Text' },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function migrateThemeNodes(
  bundle: JsonUiPackageBundle,
  inspect?: (path: string, before: JsonUiNode, after: JsonUiNode['style']) => void,
) {
  const mapNode = (
    node: JsonUiNode,
    path: string,
    isRootScreen: boolean,
    onAccentSurface = false,
  ): JsonUiNode => {
    // Node values can be constant references that the SDK expands during loading.
    if (!isPlainObject(node)) return node;
    const style = isPlainObject(node.style) ? { ...node.style } : undefined;
    let currentOnAccent = onAccentSurface;
    if (style) {
      const bgUpper = typeof style.bgColor === 'string' ? style.bgColor.toUpperCase() : '';
      if (isRootScreen && (!bgUpper || STARTER_CANVAS_HEXES.has(bgUpper))) {
        style.bgColor = '${constant.colors.bgCanvas}';
        currentOnAccent = false;
      } else if (!isRootScreen && STARTER_CARD_HEXES.has(bgUpper)) {
        style.bgColor = '${constant.colors.surfaceCard}';
        currentOnAccent = false;
      } else if (bgUpper && !bgUpper.startsWith('${CONSTANT.')) {
        // Preserve caption contrast on explicitly colored surfaces.
        currentOnAccent = true;
      }
      if (!currentOnAccent && node.type !== 'button') {
        const txtUpper = typeof style.textColor === 'string' ? style.textColor.toUpperCase() : '';
        if (STARTER_PRIMARY_TEXT_HEXES.has(txtUpper)) {
          style.textColor = '${constant.colors.textPrimary}';
        } else if (STARTER_SECONDARY_TEXT_HEXES.has(txtUpper)) {
          style.textColor = '${constant.colors.textSecondary}';
        }
      }
    }
    inspect?.(path, node, style);

    return {
      ...node,
      ...(style ? { style } : {}),
      ...(Array.isArray(node.children)
        ? {
            children: node.children.map((child) =>
              isPlainObject(child)
                ? mapNode(
                    child,
                    `${path}/${child.id || child.type}`,
                    false,
                    currentOnAccent || node.type === 'button',
                  )
                : child,
            ),
          }
        : {}),
    };
  };

  let screenCount = 0;
  let templateCount = 0;
  const mapAsset = (raw: unknown, source: string): unknown => {
    if (!isPlainObject(raw)) return raw;
    const asset = raw as JsonUiScreenAsset | JsonUiTemplateAsset | undefined;
    if (asset?.type === 'viewScreen' && typeof asset.id === 'string') {
      screenCount++;
      const path = `/${asset.id}`;
      return asset.node !== undefined
        ? { ...asset, node: mapNode(asset.node, path, true) }
        : mapNode(asset as JsonUiNode, path, true);
    }
    if (asset?.type === 'viewTemplate' && asset.node !== undefined) {
      templateCount++;
      return { ...asset, node: mapNode(asset.node, `templates/${asset.id || source}`, false) };
    }
    return raw;
  };

  const files = Object.fromEntries(
    Object.entries(bundle.files).map(([filePath, raw]) => [filePath, mapAsset(raw, filePath)]),
  );
  type ManifestScope = { assets?: unknown[] };
  const root = bundle.files['root.json'] as
    | (ManifestScope & { variants?: ManifestScope[] })
    | undefined;
  const mapInlineAssets = (scope: ManifestScope, source: string) =>
    Array.isArray(scope.assets)
      ? { ...scope, assets: scope.assets.map((asset, i) => mapAsset(asset, `${source}[${i}]`)) }
      : scope;
  if (root && typeof root === 'object' && !Array.isArray(root)) {
    files['root.json'] = {
      ...mapInlineAssets(root, 'root.json.assets'),
      ...(Array.isArray(root.variants) && {
        variants: root.variants.map((variant, i) =>
          variant ? mapInlineAssets(variant, `root.json.variants[${i}].assets`) : variant,
        ),
      }),
    };
  }

  return { files, screenCount, templateCount };
}

/**
 * Computes an exact dry-run preview of what `applySemanticThemeToBundle` will update vs preserve:
 * - "跟随主题的属性": `constants/default.json` tokens + `${constant.colors.*}` refs + initial starter defaults
 * - "保持原样（手动固定颜色）": explicit fixed hex colors authored by the user or button-contrast captions
 */
export function previewSemanticThemeImpact(
  bundle: JsonUiPackageBundle,
  preset: SemanticThemePreset,
): SemanticThemeImpact {
  const existingConst =
    (bundle.files['constants/default.json'] as {
      type?: string;
      data?: { colors?: Record<string, unknown> };
    }) ?? {};
  const existingColors = existingConst.data?.colors ?? {};

  const tokenDiffs: SemanticThemeTokenDiff[] = TOKEN_LABELS.map(({ key, zh, en }) => {
    const rawBefore = existingColors[key];
    const before = typeof rawBefore === 'string' ? rawBefore : null;
    const after = preset.colors[key];
    return {
      key,
      label: tr(zh, en),
      before,
      after,
      changed: !before || before.toUpperCase() !== after.toUpperCase(),
    };
  });

  let followingRefCount = 0;
  let migratedStarterColorCount = 0;
  const preservedCustomColors: PreservedCustomColorEntry[] = [];
  const seenPreserved = new Set<string>();

  const pushPreserved = (location: string, prop: string, color: string) => {
    const key = `${location}|${prop}|${color.startsWith('#') ? color.toUpperCase() : color}`;
    if (seenPreserved.has(key)) return;
    seenPreserved.add(key);
    preservedCustomColors.push({ location, prop, color });
  };

  const inspectStyleObj = (location: string, prefix: string, before: unknown, after = before) => {
    if (typeof after === 'string' && /^\$\{.+\}$/s.test(after.trim())) {
      pushPreserved(location, prefix, after);
      return;
    }
    if (!isPlainObject(after)) return;
    const beforeStyle = isPlainObject(before) ? before : undefined;
    for (const [key, value] of Object.entries(after)) {
      if (!key.toLowerCase().includes('color') || typeof value !== 'string') continue;
      if (value !== beforeStyle?.[key]) {
        migratedStarterColorCount++;
      } else if (value.trim().toUpperCase().startsWith('${CONSTANT.COLORS.')) {
        followingRefCount++;
      } else if (/^#[0-9A-F]{6}$/i.test(value.trim())) {
        pushPreserved(location, `${prefix}.${key}`, value.trim());
      }
    }
  };

  const inspectStyleFields = (
    path: string,
    node: { style?: unknown; stateStyles?: unknown; partStyles?: unknown },
    style = node.style,
  ) => {
    inspectStyleObj(path, 'style', node.style, style);
    const inspectStates = (prefix: string, states: unknown) => {
      if (!isPlainObject(states)) {
        inspectStyleObj(path, prefix, states);
        return;
      }
      for (const [state, stateStyle] of Object.entries(states)) {
        inspectStyleObj(path, `${prefix}.${state}`, stateStyle);
      }
    };
    inspectStates('stateStyles', node.stateStyles);
    if (!isPlainObject(node.partStyles)) {
      inspectStyleObj(path, 'partStyles', node.partStyles);
      return;
    }
    for (const [part, partStyle] of Object.entries(node.partStyles)) {
      const prefix = `partStyles.${part}`;
      if (!isPlainObject(partStyle)) {
        inspectStyleObj(path, prefix, partStyle);
        continue;
      }
      inspectStyleObj(path, `${prefix}.style`, partStyle.style);
      inspectStates(`${prefix}.stateStyles`, partStyle.stateStyles);
    }
  };

  const { screenCount, templateCount } = migrateThemeNodes(bundle, (path, node, style) => {
    inspectStyleFields(path, node, style);
  });

  for (const raw of Object.values(bundle.files)) {
    const asset = raw as { type?: string; styles?: Record<string, unknown> } | undefined;
    if (asset?.type !== 'styleSet' || !asset.styles) continue;
    for (const [name, entry] of Object.entries(asset.styles)) {
      inspectStyleObj(`styles/${name}`, 'style', entry);
      if (isPlainObject(entry)) inspectStyleFields(`styles/${name}`, entry);
    }
  }

  return {
    preset,
    tokenDiffs,
    changedTokenCount: tokenDiffs.filter((d) => d.changed).length,
    followingRefCount,
    migratedStarterColorCount,
    preservedCustomColors,
    screenCount,
    templateCount,
  };
}

/**
 * Applies a semantic color theme to `constants/default.json` (creating and registering it if missing)
 * and keeps root screen background + common default text/card roles synchronized so light/dark switches
 * immediately update every screen while staying 100% compliant with Brookesia JSON UI 0.1.1.
 */
export function applySemanticThemeToBundle(
  bundle: JsonUiPackageBundle,
  preset: SemanticThemePreset,
): { bundle: JsonUiPackageBundle; updatedScreens: number } {
  const { files: nextFiles, screenCount } = migrateThemeNodes({
    files: structuredClone(bundle.files),
  });
  const constPath = 'constants/default.json';
  const existingConst =
    (nextFiles[constPath] as { type?: string; data?: Record<string, unknown> }) ?? {};
  const existingData =
    existingConst.data && typeof existingConst.data === 'object' ? existingConst.data : {};

  nextFiles[constPath] = {
    type: 'constant',
    data: {
      ...existingData,
      colors: {
        ...(existingData.colors && typeof existingData.colors === 'object'
          ? (existingData.colors as Record<string, unknown>)
          : {}),
        ...preset.colors,
      },
    },
  };

  // Ensure root.json references constants/default.json before screens
  const rootObj = nextFiles['root.json'] as { version?: string; assets?: unknown[] } | undefined;
  if (
    rootObj &&
    typeof rootObj === 'object' &&
    !Array.isArray(rootObj) &&
    (rootObj.assets === undefined || Array.isArray(rootObj.assets))
  ) {
    const assets = rootObj.assets ?? [];
    if (!assets.includes(constPath)) {
      nextFiles['root.json'] = { ...rootObj, assets: [constPath, ...assets] };
    }
  }

  return {
    bundle: {
      files: nextFiles,
      ...(bundle.binaryAssets ? { binaryAssets: { ...bundle.binaryAssets } } : {}),
    },
    updatedScreens: screenCount,
  };
}
